# desktop/AGENTS.md

TEMPOC のデスクトップ版（Wails v3）。Chrome 拡張（`chrome-extension/src/`。[`../chrome-extension/AGENTS.md`](../chrome-extension/AGENTS.md)）と同じ「claude.ai の使用量 API を傍受して 5時間 / 7日ウィンドウの進捗を表示する」機能を、スタンドアロンのデスクトップアプリとして提供する。

- Wails: `github.com/wailsapp/wails/v3` v3.0.0（Go 1.27）。CLI（`.github/variables` の `WAILS_VERSION`）も同じ版
- Go module 名: `changeme`（テンプレート既定のまま。変更していない）
- フロント: React + Vite + TypeScript、`@wailsio/runtime`（**Go 側と同じ版に固定**。`npm install @wailsio/runtime@<版> --save-exact`。`latest` と書いても `package-lock.json` の版で止まって上がらない。Wails を上げるときは Go・CLI・npm を一緒にそろえ、bindings を作り直す）
- 対象プラットフォーム: Windows（WebView2）/ macOS（WKWebView）/ Linux（WebKitGTK）。OS 差の実装メモは [`multios.md`](multios.md)
- Wails 全般の作法は `wails3` skill（リポジトリ外の資料）を参照

## 作業ごとに読む資料

このファイルには全体像・開発コマンド・常に守る制約だけを置く。**該当する作業の前に、対応するスキルを読むこと**（詳細・理由・経緯はそちらにある）。

| 触るもの | 読む資料 |
|---|---|
| `inject.js`、傍受ウィンドウ、再取得、ログイン検知、取得失敗、対象 API、cookie | [`tempoc-desktop-intercept`](../docs/skills/tempoc-desktop-intercept/SKILL.md) |
| タイトルバー、ウィンドウの位置・幅、最前面、透明、タスクトレイ、タスクバー非表示、空の WebView | [`tempoc-desktop-window`](../docs/skills/tempoc-desktop-window/SKILL.md) |
| 使用量バー（色分け・表示）、設定項目、設定ウィンドウ | [`tempoc-desktop-ui`](../docs/skills/tempoc-desktop-ui/SKILL.md) |
| 言語、文言、ロケール、ネイティブウィンドウタイトル | [`tempoc-i18n`](../docs/skills/tempoc-i18n/SKILL.md) |
| 版上げ、`_cmd/build.go`、ビルド設定・アセット、リリース、署名 | [`tempoc-desktop-release`](../docs/skills/tempoc-desktop-release/SKILL.md) |
| ビルドした exe での実機検証（CDP） | [`tempoc-desktop-verify`](../docs/skills/tempoc-desktop-verify/SKILL.md) |
| macOS / Linux の差、起動要件、配布 | [`multios.md`](multios.md) |

## 全体像

claude.ai には「いつ枠がリセットされるか（何日の何時か）」が表示されない。これを取得・表示するのが本アプリの主目的。

Chrome 拡張は claude.ai のページ内に content script を注入して `window.fetch` を傍受していた。デスクトップ版は **Wails の WebView 内に claude.ai を読み込み**、同じ fetch 傍受を行って結果を Go 経由で自前 UI に流す。

### 3 ウィンドウ構成

```
┌─ メインウィンドウ (Frameless, URL "/") ─────────────┐
│  React 製の自前 UI。傍受した使用量をプログレスバー表示 │
│  タイトルバー・ウィンドウ操作も React で描画          │
└────────────────────────────────────────────────────┘
        ▲ app.Event.Emit("tempoc:usage")
        │ (RawMessageHandler が中継)
┌─ Claude 傍受ウィンドウ (既定 Hidden) ───────────────┐
│  claude.ai/new#settings/usage を読み込む            │
│  inject.js が fetch を傍受 → chrome.webview.postMessage │
│  ログイン時・デバッグ時のみ表示                       │
└────────────────────────────────────────────────────┘

┌─ 設定ウィンドウ (Frameless, 既定 Hidden, URL "/?window=settings") ─┐
│  メインの歯車 → Events.Emit("tempoc:open-settings") で Show      │
│  ドラフト編集 → Apply で Set + "tempoc:settings-applied" 発行     │
│  ✕/Close → close フックで Hide（破棄しない。傍受ウィンドウと同型） │
└──────────────────────────────────────────────────────────────┘
```

## ファイル構成

| ファイル | 役割 |
|---|---|
| `main.go` | エントリポイント。3 ウィンドウ生成（メイン・Claude 傍受・設定）、`RawMessageHandler`、イベント登録、傍受ウィンドウ表示制御 |
| `inject.js` | claude.ai に注入される素の JS。`window.fetch` を monkeypatch し使用量を postMessage |
| `cookies_linux.go` / `cookies_other.go` | **Linux のみ**: WebKitGTK の cookie 保存先を `~/.config/TEMPOC/cookies.sqlite` に指定する cgo（`enableCookiePersistence()`）。Wails がこれを呼ばないため、無いと再起動のたびに claude.ai のログインが消える。Windows/macOS 版は no-op（スキル `tempoc-desktop-intercept`） |
| `tray.go` | タスクトレイ（`newAppTray`）。クリックでメインを戻す、メニューは更新・設定・終了。ラベルはフロントから `tempoc:tray-labels` で受ける |
| `taskbar_windows.go` / `taskbar_other.go` | **Windows のみ**: 生きているメインウィンドウをタスクバー非表示（ツールウィンドウ）と通常に切り替える `setHiddenOnTaskbar`。他 OS は no-op |
| `offscreen_windows.go` / `offscreen_other.go` | **Windows のみ**: ディスプレイ構成の変化を拾う `onDisplayChange` と、どの画面にも載っていないメインウィンドウを画面内へ戻す `rescueOffscreen`（スキル `tempoc-desktop-window`）。他 OS は no-op |
| `webview_bounds_windows.go` / `webview_bounds_other.go` | **Windows のみ**: 縮んだ WebView に窓の実サイズを当て直す `resyncWebviewBounds`（同上）。他 OS は no-op |
| `settings/settings.go` | 設定モデル（`Settings` 構造体 + `Default()`）。Wails 非依存 |
| `settings/paths.go` | `ConfigDir()`（`os.UserConfigDir()/TEMPOC`）。永続化するファイルの置き場を一本化 |
| `settings/repository.go` | 設定の永続化（`ConfigDir()/settings.json`） |
| `settings/windowstate.go` | ウィンドウ位置の永続化（`windowstate.json`）。Wails 非依存 |
| `settings_service.go` | `SettingsService`（`Get()` / `Set()`）。フロントにバインド |
| `frontend/src/App.tsx` | URL クエリルーター（`?window=settings` で分岐）+ メインウィンドウ UI（タイトルバー・使用量バー） |
| `frontend/src/SettingsWindow.tsx` | 設定ウィンドウ UI（`SettingsView`・ドラフト管理・Apply/Close） |
| `frontend/src/theme.ts` | 共有テーマ色（`COLORS`）。App.tsx と SettingsWindow.tsx の両方から import |
| `frontend/src/i18n.ts` | i18n ロジック。サポートロケール一覧（`SUPPORTED_LOCALES`）、設定値/`navigator.language` をサポートコードへ解決する `resolveLocale()`、JSON を読み込んで型付き `Messages` を組み立てる `getMessages()`。App.tsx と SettingsWindow.tsx の両方から import |
| `frontend/src/locales/*.json` | ロケール別の文言リソース（`en-US.json` / `ja-JP.json`）。翻訳文字列の実体。パラメータ付きは `{token}` プレースホルダ、`durationUnits`/`ago` は Intl フォールバック用のデータ。i18n.ts の `RawMessages` 型に代入して**キー欠落はビルドで検出**（型チェックが落ちる）。**ルート `locales/` の同期コピーで直接編集不可**（`python3 scripts/sync_locales.py` で同期） |
| `frontend/src/main.tsx` | React エントリ。`import '@wailsio/runtime'`（Frameless のドラッグに必須） |
| `frontend/public/style.css` | スタイル |
| `frontend/bindings/changeme/` | `wails3 generate bindings` の生成物（git 管理外。無ければ `desktop/` で `wails3 task common:generate:bindings` を実行して生成） |

## 常に守る制約

破ると無言で壊れるものだけを挙げる。理由は各スキル。

### 傍受（`tempoc-desktop-intercept`）

- **傍受ウィンドウ（claude.ai）への JS 注入に `ExecJS` は使えない**。HTML モードで生成したウィンドウの `JS:`（document-created 方式）だけが効き、あとから再注入もできない。そのため `refreshInterval` の変更は次回起動時に反映される
- `inject.js` が最初に送る生文字列 `"wails:runtime:ready"` を消さない・JSON にしない（Go から `__tempocClickRefresh` などを呼ぶ `ExecJS` がこれで解錠される）
- 傍受ウィンドウを**破棄させない**。close はフックで `Hide()` に置き換え、アプリ終了時（`appQuitting`）だけ通す
- Go 側は `originInfo.Origin` を検証してからメッセージを処理する
- 再取得は**サイト自身の更新ボタンのクリック**が正。API 直叩き（`__tempocRefetch`）は初回取得とフォールバックだけ
- **空の usage を post する経路を作らない**。取得の失敗はすべて `postFetchError()` に落とす（全バーが 0% になり、リセット直後と区別できなくなる）。フロントは失敗しても最後の値を消さない
- **`auth-required` の post は必ず `postAuthRequired()` 経由**（直接 `post` すると、ログイン前なのにリトライし続ける）。ネットワークエラーは未認証扱いにしない
- `/login` 上ではページを読み込み直さない（入力中の画面が消える）
- `enableCookiePersistence()` は `app.Run()` より前に呼ぶ（Linux でログインが消える）

### ウィンドウ（`tempoc-desktop-window`）

- メインの ✕ は `Window.Close()` ではなく `Events.Emit('tempoc:quit')`（Frameless は `WindowClosing` 時点の位置が不正になり得る）
- ウィンドウの位置・幅は `settings.json` に入れない（`windowstate.json`。設定の Apply が古い座標で上書きする）
- 透明の On/Off は CSS の背景で行う（`BackgroundType` は実行中に変えられない）
- `frontend/src/main.tsx` の `import '@wailsio/runtime'` を消さない（ドラッグできなくなる）

### 表示・設定（`tempoc-desktop-ui`）

- 色分けは Chrome 拡張の `content.js` の `redraw()` と**挙動を揃える**
- バーと一緒に出す要素は `.usage-bars` の**内側**に置く（ウィンドウの高さはその実測で決まり、外に出すと見切れる）
- 設定ウィンドウはドラフト方式。保存は Apply だけで、`alwaysOnTop` は直前に `Get()` した現在値を採用する
- API にデータが無いウィンドウの設定は**消さずに無効化**する（バー本体は描かない）

### 国際化（`tempoc-i18n`）

- `frontend/src/locales/` は直接編集しない。ルートの `locales/` を直して `python3 scripts/sync_locales.py`
- `RawMessages` には**デスクトップが使うキーだけ**を列挙する（拡張だけが使うキーは足さない）
- Go 側にロケール解決を持たせない。訳した文字列はフロントから渡す

### バージョン・ビルド・リリース（`tempoc-desktop-release`）

- バージョンの**唯一の正は `desktop/version`**。`build/config.yml` の `info.version`・`frontend/package.json`・`package-lock.json` の `version` と各 OS のビルド情報は写しなので手で編集しない — 版は `go run ./_cmd/build.go versionup`、反映だけなら `sync`
- **CI は版を上げない**（以前の `versionup-desktop.yml` は廃止）。拡張・mods と違い、desktop の版上げは手元の `versionup` だけ。`[skip versionup:desktop]` の印は意味を持たない
- ビルドアセットの再生成は **`build.go sync` か `wails3 task common:update:build-assets`**（どちらも `-name`/`-binaryname` に `tempoc` を渡す）。素の `wails3 update build-assets` はテンプレート既定値で全項目を上書きする
- `build/<OS>/Taskfile.yml` の `-ldflags` は `LDFLAGS` 変数にまとめて `go build` にだけ渡す（`BUILD_FLAGS` に戻さない。2 回渡すと後ろだけが効き、版の埋め込みか `-H windowsgui` が消える）。Wails を上げて Taskfile を作り直したら足し直す
- `config.yml` を直しただけでは exe に反映されない（update build-assets → 再ビルドが要る）。`APP_NAME` の変更は WebView2 のユーザーデータフォルダも変える（ログインが引き継がれない）
- `build/Taskfile.yml` の `generate:icons` に `-iconcomposerinput` / `-macassetdir` を戻さない（macOS で Wails ロゴが出る）
- `build/darwin/Taskfile.yml` の `rm -rf`（バンドル作り直し）と `xattr -cr` を消さない（2回目以降の codesign が落ちて起動しなくなる）
- `.github/variables` の `WAILS_VERSION` は `go.mod` の `wails/v3` と一致させ、`WAILS_LINUX_DEPS` とは常にセットで更新する。`GO_VERSION` はローカルの `go version`（パッチまで）、`NODE_VERSION` は最新の LTS。このファイルは `KEY=VALUE` の行だけでコメントを書かない（`cat` で `$GITHUB_ENV` に流すため）

## 開発・ビルド

```bash
cd desktop
wails3 dev               # 開発起動（GUI・ブロッキング）
wails3 task common:generate:bindings # Go の Service/型を変更したら（dev・build を使わない場合）
go build ./...           # Go のコンパイル確認
cd frontend && npx tsc --noEmit   # フロントの型チェック
```

- **`wails3 dev` と `wails3 build`（`build.go install`・`dist` も）は bindings を内部で自動再生成する**（`build/Taskfile.yml` の `generate:bindings`、`-clean=true -ts`）。その前に手動で generate する必要はない。bindings だけ欲しいとき（`npx tsc --noEmit` の前など）は同じタスクを `wails3 task common:generate:bindings` で呼ぶ
- `generate:bindings` は `sources:` が変わったときだけ動き、見ているのは `desktop/` の中の Go だけ。今は Go がすべてこの中にあるので足りる。**`desktop/` の外の Go を `replace` で読むようにしたら `sources:`・`generates:` を消して毎回作り直す**（外の変更が見えず、古い bindings のままビルドされる。wails3 スキルの `references/pitfalls.md` 12-2）
- `wails3 generate bindings` を直接叩く場合は **`-ts` を付ける**（dev と同一フォーマット＝TypeScript クラス）。**`-i` は付けない** — interface 生成になり、`new Settings()`（App.tsx）が `TS2693: 'Settings' only refers to a type` で壊れる。引数なし（JS 生成）でもコンパイルは通るが、dev と生成物が入れ替わり続けるので避ける
- Go の Service やバインド対象の型を変えたら bindings の再生成を忘れない。忘れると無言で壊れる
- **ログは slog 1本**（`slog.SetDefault` と `application.Options.Logger` に同一ロガー。渡さないと Wails は制御外の出力先に流す）。レベルは `production` ビルドタグで切り替え（`dev.go` / `production.go`）: 開発 = Info、正規ビルド（`wails3 task windows:build`）= Warn
- **`-log debug|info|warn` でファイル出力**: 指定時のみ、標準エラーの代わりに**実行位置（カレントディレクトリ）の `YYYY-MM-DD.log`** へ指定レベルで出力（同日は追記）。正規 exe（windowsgui でコンソール無し）からログを取る手段であり、`slog.Debug`（inject.js の debug 中継等）を見る手段でもある。フラグ無しの既定では Debug はどこにも出ない
- **`wails3 dev` にアプリ引数を渡すには環境変数 `TEMPOC_ARGS`**:

  ```bash
  TEMPOC_ARGS="-log debug" wails3 dev     # wails3 task run でも同じ
  ```

  dev は `build/config.yml` の `dev_mode.executes`（`type: primary`）にある **`wails3 task run` 経由でアプリを起動**し、そのコマンドラインは固定で拡張できない。そこで各 OS の `run` タスク（`build/<os>/Taskfile.yml`）の起動行末尾に `$TEMPOC_ARGS` を付けてある — **タスク変数ではなく環境変数**なのは、dev から渡す唯一の経路がこれだから（`wails3 task` の CLI_ARGS 非対応は スキル [`tempoc-desktop-release`](../docs/skills/tempoc-desktop-release/SKILL.md) の macOS 署名の項も参照）。未設定なら空に展開されるだけ。ログの出力先は起動時のカレントなので、dev では `desktop/YYYY-MM-DD.log` に出る
- バインディングの import パスはパッケージパス基準: `import { SettingsService } from '../bindings/changeme'`、`Settings` 型は `../bindings/changeme/settings`
- **実機検証**（ビルドした exe を CDP で駆動し、画面操作なしで DOM・ウィンドウ状態を確かめる）の手順はスキル [`tempoc-desktop-verify`](../docs/skills/tempoc-desktop-verify/SKILL.md)

## バージョン管理・リリース

`_cmd/build.go` 1 本でやる。`desktop/` から動かす。ビルド設定・アセット・リリースを触る前にスキル [`tempoc-desktop-release`](../docs/skills/tempoc-desktop-release/SKILL.md) を読むこと。

```bash
go run ./_cmd/build.go version -all     # 今の版・desktop-v タグの有無・versionup で上がる先
go run ./_cmd/build.go versionup        # 版上げ → ビルド情報の反映 → そのファイルだけコミット（minor・major・1.2.3 も書ける）
go run ./_cmd/build.go install          # ビルドして DEPLOY_DEST（_cmd/local.env）へコピー
```

- **タグは CI が打つ**: 版の上がった PR を main にマージすると `release-desktop.yml` が `desktop-v<版>` を打ち、PR に **`release` のラベル**があればビルドしてリリースの下書きを作る（リリースノートの先頭は PR の本文）
- `install`・`dist`・`audit` は worktree では動かない（node_modules のジャンクションを壊すため）
