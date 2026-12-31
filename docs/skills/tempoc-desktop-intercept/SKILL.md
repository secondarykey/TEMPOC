---
name: tempoc-desktop-intercept
description: TEMPOCデスクトップ版がclaude.aiの使用量を傍受する仕組みの詳細（inject.jsの注入、ページとGoの通信、対象API、ログイン検知、自動・手動の再取得、取得失敗とリトライ、傍受ウィンドウの表示制御、cookieの永続化）。inject.jsや傍受ウィンドウ、再取得、ログインまわりを変える・不具合を調べるときに使う。
---

# TEMPOC desktop の使用量の傍受

常に守る制約だけを `desktop/AGENTS.md` の「常に守る制約」に要約してある。ここはそれを触るときに読む詳細。パスは特に断りがなければ `desktop/` からの相対。

傍受は使用量 API のパス・レスポンス形状に依存する（自前 DOM を描画するため、表示側に DOM セレクタ依存の脆さは無い）。OS ごとの差は [`multios.md`](../../../desktop/multios.md)。

## document-created スクリプト注入

claude.ai のような**第三者ページに JS を注入する**には、Wails の `WebviewWindow.ExecJS()` は使えない。`ExecJS` は `runtimeLoaded == true` の間しか実行されず、このフラグは `@wailsio/runtime` が送る `wails:runtime:ready` ハンドシェイクでのみ true になる。claude.ai はこれを送らないため、`ExecJS` は永久にキューに溜まり実行されない。

代わりに WebView2 の `AddScriptToExecuteOnDocumentCreated`（document-start で全ページに注入、クロスオリジン・リロードを横断して永続）を使う。Wails はこれを `chromium.Init(script)` として **HTML モードで生成したウィンドウのときだけ** 呼ぶ。そこで傍受ウィンドウは:

1. 極小の HTML（`claudeBootstrapHTML`）+ `JS: injectJS` で生成 → `injectJS` が document-created スクリプトとして登録される
2. その HTML が `location.replace("https://claude.ai/new#settings/usage")` で claude.ai へ遷移
3. 登録済みスクリプトが claude.ai の document-start（Claude 自身の JS より前）で走り、`window.fetch` を確実にパッチ

## ページ → Go の通信

`inject.js` から `sendToHost()` 経由で `postMessage(JSON.stringify(...))`（口は OS で違う。下記「マルチ OS」）。Go 側は `application.Options.RawMessageHandler(window, message, originInfo)` で受信（`wails:` で始まらない全メッセージが届く）。`originInfo.Origin` に `claude.ai` が含まれるか検証してから処理する。

postMessage の `type` で分岐:
- `usage` — `seven_day`/`five_hour`/`weekly_scoped` を `app.Event.Emit("tempoc:usage", ...)` でフロントへ。以後 `Events.On("tempoc:usage")` で受信
- `location` — href 変化時に送信。Go が傍受ウィンドウのネイティブタイトルに URL を反映（`SetTitle`）。これだけは claude.ai 以外のオリジンからも受け付ける（OAuth 中は accounts.google.com 等にいるため）。ただし**報告 URL がメッセージの実オリジン（`originInfo.Origin`）で始まる場合のみ**反映 — ページは自分の URL しかタイトルに出せない
- `auth-required` — 未認証を検知（`/login` にいる、または API が 401/403 を返した）→ `app.Event.Emit("tempoc:auth-required")` でフロントへ通知。フロントは usage データが残っていてもログイン前表示（「Log in to Claude」ボタン）に戻し、クリックで `Events.Emit('tempoc:login')` → Go が傍受ウィンドウを表示する（勝手には出さない）。このとき `/login` 以外の古い SPA 画面のままなら ExecJS で usage URL へ読み込み直し、claude.ai にログインページへ誘導させる
- `fetch-error` — **claude.ai が落ちている/読めなかった**ことの通知（下記「取得失敗の扱い」）→ `app.Event.Emit("tempoc:fetch-error", {msg})`。`auth-required` とは別物（ログインし直しても直らない）なので傍受ウィンドウは出さない
- `debug` — ログ出力用

## マルチ OS

`inject.js` の page→Go 送信は WebView ごとに口が違う（Windows=`window.chrome.webview` / macOS・Linux=`window.webkit.messageHandlers.external`）。`sendToHost()` が実行時に検出して切り替える（**WebView2 を先に判定するので Windows は無変更**）。受信・`wails:` ルーティング・`ExecJS` の `runtimeLoaded` ゲートは Wails の共通コードなので **Go 側は無改修**。⚠️ ただし **macOS は注入が document-END**（`options.JS` が `WebViewDidFinishNavigation` で `execJS` される）で Windows の document-START と異なり、初回の usage リクエストを取り逃しうる（能動取得 `__tempocRefetch` で埋める想定）。詳細・調査根拠・実機確認の状況は **[`multios.md`](../../../desktop/multios.md)**。

## ログイン遷移の検知（pathname ウォッチャー）

ログインの完了/失効は claude.ai 内の **SPA 遷移**（新しいドキュメントを作らない）なので、document-created 注入スクリプトは再実行されない。そこで `inject.js` は `location.pathname` を1秒間隔でポーリングし:

- `/login` に**入った** → `auth-required` を post（SPA 遷移でのセッション切れも拾える）
- `/login` から**出た** → ログイン成功。SPA は `/new` に着地してハッシュが失われるため、**usage URL（`/new#settings/usage`）を開き直してモーダルを復元**する。リロード後は再注入スクリプトの初回取得がデータを届け、以後の自動更新はサイトの更新ボタン経由になる。ハッシュが残っている稀なケースのみ `__tempocRefetch()`（成否 boolean の Promise を返す）で直接取得

同じ1秒ティックで**アドレスバー**も駆動する: `location.href` をページ最下部の読み取り専用オーバーレイ（最上部だと claude.ai の上部ナビに視覚的に被ってボタンが狙いにくい）（`pointer-events: none`、SPA が body を再描画しても `isConnected` チェックで再生成）に表示し、href 変化時は `location` メッセージでネイティブタイトルにも反映する。アプリ内描画は偽装可能なため厳密な証明にはならない — ユーザー向けの検証手段（F12 DevTools 等）は `README.md` の Trust 節に記載。

ページ遷移を伴わないログアウト（別ブラウザからのログアウト等でセッションだけ失効するケース）は pathname では検知できないため、**API レスポンスからも未認証を検知して `auth-required` を post** する:

- `__tempocRefetch` の `/api/organizations`・usage 取得、およびパッチ済み fetch が傍受するサイト自身の usage リクエストの **401/403**
- `/api/organizations` が **200 でも空/非配列**のとき（実測ではログアウト状態でこちらが返る。正規アカウントに組織ゼロは無い）
- `catch`（ネットワークエラー等の一時障害）は認証エラー扱いに**しない**

手動更新ボタン → `__tempocRefetch` が失敗 → ログイン前表示に戻る、という経路もこれでカバーされる。

これが無いと、ログインページ上で失敗した初回取得（1.5秒後の `__tempocRefetch`）以降、誰も usage API を叩かず、ユーザーが手動で usage ページを開くまで無反応になる。Google OAuth 等のフルページ遷移で戻るケースは新ドキュメントでスクリプト自体が再実行されるため、ウォッチャー無しでも初回取得が走る。

## 対象 API

`/api/organizations/{id}/usage`（正規表現 `^/api/organizations/[^/]+/usage$`）。各ウィンドウは `utilization`（%）と `resets_at`（ISO or null）を持つ。

- `seven_day` / `five_hour` — レスポンスのトップレベル。それぞれ 7日 / 5時間ウィンドウ
- `weekly_scoped` — トップレベルではなく `limits` 配列の要素（`kind === "weekly_scoped"`）。存在しない場合がある（新しめ・一時的な可能性あり）。group は "weekly" のため**時間枠は 7日**として扱う
- `inject.js` の `findLimit()` が `limits` から `kind` で抽出、`normalizeWindow()` が使用量を正規化する。`limits` 要素は使用量を `percent` で持つため `percent` → `utilization` に変換（トップレベルの `utilization` にもフォールバック）。5時間/7日もトップレベルが無ければ `limits` から拾う
- `extra_usage` — トップレベル。claude.ai の **Usage credits**（プラン上限到達後の従量課金）。他のウィンドウと**形が違う**ので `normalizeCredits()` で別扱いにする:
  - フィールドは `is_enabled` / `monthly_limit`（月額上限）/ `used_credits`（消費額）/ `utilization` / `currency` / `decimal_places`
  - **金額は通貨の最小単位の整数**。実額は `decimal_places` で割る（`5000` + `2` → $50.00）
  - **`resets_at` が無い**（レスポンス全体で `resets_at` を持つのは `five_hour` / `seven_day` / `limits[]` だけ）。claude.ai 自身の UI も "Resets Aug 1" としか出さない。よってリセット時刻は**フロントで UTC 月初として合成**する（App.tsx の `nextUtcMonthStart()`）
  - **`utilization` は実測で常に null**。使用率は `used_credits / monthly_limit` から自前計算する（API が値を入れてきたらそちらを優先）
  - 残高・プロモクレジット（claude.ai の "Current balance"）は**このAPIには無い**。`/api/organizations/{id}/prepaid/credits` と `/overage_credit_grant` という別エンドポイントなので、表示したくなったら傍受対象を増やす必要がある（サイトの更新ボタンでは再取得されず、モーダルを開いた時だけ飛ぶ点にも注意）

## 自動再取得（refreshInterval）

`inject.js` 内で `setInterval(__tempocClickRefresh, ms)`。`ms` は Go が起動時に `settings.RefreshInterval*60000` を `__TEMPOC_REFRESH_MS__` プレースホルダへ文字列置換して埋め込む。**傍受スクリプトは傍受ウィンドウに再注入できない**（上記 ExecJS の制約）ため、`refreshInterval` の変更は**次回起動時**に反映される。

繰り返しの再取得は API 直叩き（`__tempocRefetch`）ではなく、**サイト自身の更新ボタンをクリック**する `__tempocClickRefresh` を使う（下記「手動更新」と同じ経路）。ボタンは `findRefreshButton()` が **モーダル（`[role="dialog"]`）内の `aria-label="Refresh"`（または「更新」）** で構造的に探す — React の自動生成 ID（`_r_bb_` → `_r_h7_` と実際に変わった）には依存しない（旧 ID は最後の保険としてのみ参照）。通常利用と同じリクエストになり、ヘッダ/CSRF/エンドポイントの正しさをサイトに委ねられるため。**API 直叩きは極力使わない**方針: ボタンが無い場合、まず「usage モーダルが開いていない（SPA 遷移でハッシュ喪失）」を疑い、claude.ai 上でハッシュが `#settings/usage` でなければ **usage URL を開き直してモーダルを復元**する（リロード後の初回取得がデータを届け、以後はボタンが押せる）。ハッシュが正しいのにボタンが無い（ID 変更等）ときだけ `__tempocRefetch` にフォールバック — この分岐が再リロードしないことでリロードループを防ぐ。ただし**初回だけ**は、まだ更新ボタンが DOM に無い可能性が高いので `__tempocRefetch` の直叩き（下記「初回取得のリトライ」）。また **`/login` 上では `__tempocClickRefresh` は何もしない** — モーダル復元リロードが走るとログイン入力中のユーザーの画面が消えるため（ログイン完了後の復帰は watchAuthTransition が担う）。

## 取得失敗の扱い（`fetch-error`）

Claude 側の障害（5xx・レート制限・HTML のエラーページ・ネットワーク断）は**未認証とは別の失敗**として扱う。原則は2つ:

1. **失敗を成功として post しない**。以前は `handleUsageResponse` がステータスを見ずに本文を JSON として解釈していたため、障害時のエラー JSON（`{"error": ...}` や 200 のエラー応答）でも `usage` が飛び、全ウィンドウ `undefined` のペイロードがフロントに届いていた。フロントは `utilization ?? 0` / `resets_at` 無しで描くので、**全バーが 0% にリセットされたように見える**（障害がリセット直後の画面と区別できない）。よって inject.js は次をすべて `postFetchError()` に落とす: 使用量 API の非 2xx（401/403 を除く）/ JSON でない応答 / `five_hour` も `seven_day` も含まない応答 / `__tempocRefetch` の `catch`。**空の usage を post する経路を作らないこと。**
2. **最後に取れた値は消さない**。フロントは `tempoc:fetch-error` を受けても `usage` / `lastUpdated` を触らず、コンテンツ領域を覆う**モーダル**（`.error-modal-backdrop`、文言 + 中央の再取得ボタン。`t.fetchError` / `t.retry`）を被せるだけ。古い値を現在値と読み違えさせないのがモーダルの役目で、タイトルバーの「〜に更新」が古いままになることと合わせて「止まっている」ことが伝わる。モーダルは次に `usage` が届いた時点で自動的に消える。データがまだ一度も無い場合も同じモーダル（下は待機プレースホルダのまま）。再取得ボタンは手動更新と同じ `tempoc:refresh`。

   モーダルはタイトルバーの下（`top: var(--titlebar-h)`）から始める — 覆っている間もウィンドウの移動・ピン・クローズができるようにするため。再取得を押している間は `retrying` でボタンを無効化し、`usage` か次の `fetch-error` が届く（届かなければ 15 秒で）まで待機表示にする。押しても同じエラーが再報告されるだけだと画面が変わらず、ボタンが死んで見えるため。

`postFetchError()` は **claude.ai（と hostname 空のナビゲーション失敗ページ）以外では黙る** — OAuth 中の accounts.google.com 上でも相対 URL の取得は走り、そこでの失敗は Claude の障害ではないため。Go 側の origin ゲートも同じ理由で `fetch-error` に限り空/`null` オリジンを通す（到達できないときはエラーページのオリジンになり得るため）。

エラー帯は `.usage-bars` の**内側**に置く。ウィンドウ高はこのコンテナの実測値（`measureRef`）で決まるので、外に出すと帯のぶんだけ見切れる。

## 初回取得のリトライ（`refetchWithRetry`）

初回の能動取得は `setTimeout` で 1.5 秒待ってから `__tempocRefetch` を叩くが、**1回では足りない**。ページがまだ出来ていない・一時的なネットワークエラーで取り逃すと、次に何かが動くのは自動更新（既定5分）で、しかもそれはモーダル内の更新ボタンを押す経路なので**モーダルが開いていなければ空振り**し、フロントは「使用量を待っています」のまま無反応になる。

そこで `refetchWithRetry(attempt)` が **1.5s → 3s → 6s → 12s** の順に間隔を伸ばして再試行する。打ち切りは2つだけ:

- **取得成功**
- **未認証が確定**（何度叩いても同じ。ログイン完了の検知と再取得は `watchAuthTransition` の担当）

一時障害（`__tempocRefetch` の `catch`）だけがリトライに値する、という区別が肝。`__tempocRefetch` は**成否の boolean しか返さない**契約（Go 側・ExecJS 経路もこれを前提にしている）ので理由を返り値には載せられない。代わりに **`postAuthRequired()` を通した回数（`authSignals`）を呼び出し前後で比べて**「未認証だったのか」を判定する。**`auth-required` の post は必ず `postAuthRequired()` 経由にすること** — 直接 `post({type:"auth-required"})` を書くとこのカウンタから漏れ、ログイン前なのにリトライし続ける。

ログイン完了時（`watchAuthTransition` の `/login` から出た経路）も同じ `refetchWithRetry` を使う。挙動は `inject.test.mjs` が `setTimeout` を差し替えて固定している（バックオフの間隔・403 で止まること・打ち切ること）。

## 手動更新（タイトルバーの更新ボタン）

タイトルバーの歯車の隣の更新ボタン → `Events.Emit('tempoc:refresh')` → Go `app.Event.On("tempoc:refresh")` → `claude.win.ExecJS("window.__tempocClickRefresh && ...")`。`inject.js` の `__tempocClickRefresh()` が claude.ai の使用量更新ボタン（`findRefreshButton()` — モーダル内 `aria-label="Refresh"`）を `click()` して API を再リクエストさせ、パッチ済み fetch が最新レスポンスを傍受する。ボタンが無ければモーダル復元 → `__tempocRefetch()`（直接 API を叩く）の順にフォールバック（上記「自動再取得」参照）。

**ExecJS を効かせる仕掛け**: 通常 `ExecJS` は `runtimeLoaded`（`@wailsio/runtime` の `wails:runtime:ready` ハンドシェイクでのみ true）待ちで claude.ai では永久に実行されない。そこで `inject.js` が document-start で **生文字列 `"wails:runtime:ready"` を `chrome.webview.postMessage`** し、Wails 側の `HandleMessage` に `runtimeLoaded=true` を立てさせる（JSON ではなく生文字列でないと内部処理へルーティングされない）。副作用は `WindowRuntimeReady` イベント発火と `SetResizable`（ウィンドウスタイルのみ）だけで、claude.ai へ Wails ランタイム JS は注入されない。これにより Go→傍受ページの一方向 ExecJS が使えるようになる。

## 傍受ウィンドウの表示制御（`claudeCtl`）

既定は `Hidden: true`（傍受専用）。

- ログインが必要（`auth-required`）→ フロントが「Log in to Claude」ボタンを表示し、クリック（`tempoc:login`）で表示（ピン留めなし）。自動では表示しない
- 使用量データ受信（認証済み）→ 自動的に隠す（デバッグでピン留め中は維持）
- 設定ウィンドウの「Claude interceptor window」Toggle → 手動表示/非表示（`Events.Emit('tempoc:toggle-claude')` → Go `app.Event.On`）

### クローズ対策（破棄させない）

傍受ウィンドウを × で閉じて**破棄**すると、`inject.js` は再注入できない（上記「document-created スクリプト注入」）ため傍受が二度と復旧しない。これを防ぐため:

- `claude.win.RegisterHook(events.Common.WindowClosing, ...)` で close を**フック**し、`e.Cancel()` + `claudeCtl.hideOnClose()`（ピン解除 + `Hide()`）に置換 → 破棄されず非表示になるだけ。フックはリスナーより先に走るので、Wails 既定の破棄リスナーを先取りしてキャンセルできる。
- 例外はアプリ終了時。`main` は `appQuitting`（`atomic.Bool`）で判定し、真なら close を通す（`cleanup()` が全ウィンドウに `Close()` を呼ぶため）。
- **メインウィンドウを閉じたらアプリ全体を終了**する（`mainWin.OnWindowEvent(events.Common.WindowClosing, ...)` → `appQuitting.Store(true)` + `app.Quit()`）。これが無いと、hide-on-close の傍受ウィンドウだけが登録済みウィンドウとして残り、UI 不在のままプロセスが終了しない（`PostQuitMessage` が呼ばれない）。

## cookie の永続化（ログインの保持）

claude.ai のログインは傍受ウィンドウの cookie に載っているので、これが消えると毎回ログインし直しになる。**Windows/macOS は WebView が勝手に永続化する**（WebView2 は `%APPDATA%\tempoc\EBWebView`）が、**Linux は自前で面倒を見る必要がある**:

- Wails の Linux 実装は `webkit_network_session_get_default()` を取るだけで **`webkit_cookie_manager_set_persistent_storage()` を呼んでいない**（beta.16 の `linux_cgo.go:1241` 付近）。WebKitGTK は保存先ファイルの指定が無いと cookie をメモリにしか置かないため、**実機 Ubuntu で「再起動のたびにログインが必要」が発生していた**
- `LinuxOptions` にレバーは無く、環境変数でも有効化できない。**端末側の設定では直せない**
- そこで `cookies_linux.go` が同じデフォルトセッション（プロセス共通のシングルトン。Wails は webview 生成時に `network-session` を渡さないので全ウィンドウがこれを使う）を cgo で取り、`ConfigDir()/cookies.sqlite` を保存先に指定する

⚠️ **`enableCookiePersistence()` は `app.Run()` より前に呼ぶこと**（`main.go` の末尾）。Wails はネイティブ webview を GTK ループ開始後に作るので、`Run()` 前なら傍受ウィンドウの最初のリクエストより確実に早い。後から指定すると、ディスクに有効な cookie があるのに初回ロードが空のまま飛んで `/login` に落ちる。gtk_init 前になるが `WebKitNetworkSession` は GTK ウィジェットに触らないので問題ない（ヘッドレスでの実測は [`multios.md`](../../../desktop/multios.md) の「既知の制約」3）。
