---
name: tempoc-desktop-window
description: TEMPOCデスクトップ版のウィンドウとタスクトレイの挙動の詳細（Framelessのタイトルバー、位置・幅の保存と復元、最前面、透明化、トレイとタスクバー非表示、ディスプレイが外れたときの復帰、WebViewが0×0に縮む問題）。ウィンドウの表示・移動・終了・トレイを変える・不具合を調べるときに使う。
---

# TEMPOC desktop のウィンドウとタスクトレイ

常に守る制約だけを `desktop/AGENTS.md` の「常に守る制約」に要約してある。ここはそれを触るときに読む詳細。パスは特に断りがなければ `desktop/` からの相対。

バーの表示とウィンドウの高さはスキル [`tempoc-desktop-ui`](../tempoc-desktop-ui/SKILL.md)、傍受ウィンドウの表示制御は [`tempoc-desktop-intercept`](../tempoc-desktop-intercept/SKILL.md)。

## Frameless + カスタムタイトルバー

ネイティブ枠なし（`Frameless: true`）。タイトルバーは React で描画。
- 左: 歯車アイコン → 設定ウィンドウを開く（`Events.Emit('tempoc:open-settings')` → Go が `Show()` + メインの現在のピン状態を `SetAlwaysOnTop` で追従させる）
- 右: 最前面トグル（ピン）｜最小化｜閉じる
- ヘッダー全体が `--wails-draggable: drag`、ボタン類は `no-drag`
- `#root` に 5px パディング（リサイズハンドル領域確保。`wails3` skill 準拠）
- **✕ は `Window.Close()` ではなく `Events.Emit('tempoc:quit')`**（タスクトレイ利用中は終了せず `Window.Hide()`。下記「タスクトレイ・タスクバー非表示」） — Frameless は `WindowClosing` 時点で `Position()` が不正値を返すことがあるため、ウィンドウが生きているうちに Go が位置を保存してから `app.Quit()` する（下記「ウィンドウ位置・幅の保存・復元」）

## ウィンドウ位置・幅の保存・復元

メインウィンドウの位置と幅は終了時に保存し、次回起動時に復元する（高さはコンテンツ追従のため保存しない）。保存先は `%APPDATA%\TEMPOC\windowstate.json`（`settings/windowstate.go`）。**settings.json とは別ファイル** — ウィンドウ状態はユーザーが編集する設定ではなく、Settings に含めると設定ウィンドウのドラフト/Apply が古い座標で上書きし得るため分離している。

- **保存**: タイトルバー ✕ → `tempoc:quit` → Go が `mainWin.Position()`/`Size()` を保存して終了（正経路）。Alt+F4 / OS シャットダウンは `WindowClosing` でのベストエフォート保存（Frameless では不正値の可能性あり）。`sync.Once` で1回だけ。最小化中（約 -32000）は保存しない
- **復元は二段階**: (1) 起動時に保存座標を `X`/`Y` + `InitialPosition: application.WindowXY` で渡す（`WindowXY` を明示しないとゼロ値 `WindowCentered` が勝ち X/Y が無視される）。保存が無ければ従来どおり中央。幅は MinWidth 未満・4000 超なら既定 520 に戻す。(2) `WindowRuntimeReady` で `ScreenNearestDipPoint` により最寄りモニタの `WorkArea` へ位置をクランプ（モニタ取り外し対策。スクリーン情報は `Run()` 前は取れない）。幅が WorkArea より広い場合もここで既定 520 に戻す（クランプではなくデフォルト復帰）
- 未保存の判定は、位置はセンチネル `settings.UnsetPos`（-9999。負の座標はマルチモニタで正当なため `0`/`<0` では判定しない）、幅は `0`（幅 0 はあり得ないため）

## セカンダリウィンドウの初回表示位置

設定ウィンドウ・傍受ウィンドウは**初回 Show 時にメインウィンドウと同じモニタ**に配置する（`placeOnMainScreen`: メイン位置 +48,+48 をそのモニタの WorkArea にクランプ）。2回目以降の Show ではユーザーが動かした位置を尊重する（`sync.Once`）。

## 最前面表示（always on top）

タイトルバーのピンボタン → `settings.alwaysOnTop` をトグル（`updateSettings` で永続化）。`MainWindow` の `useEffect` が `settingsLoaded` 後に `Window.SetAlwaysOnTop(settings.alwaysOnTop)` を適用するため、**設定として保存され次回起動時も復元**される。

## 透明ウィンドウ（On/Off）

ネイティブウィンドウは常に完全透明対応（`BackgroundTypeTransparent`, alpha 0, backdrop なし）にしておき、**フロント側で不透明背景を出し入れ**して On/Off する（ランタイムで `BackgroundType` を切り替えられない制約の回避）。
- 設定ウィンドウの General セクションの「Transparent window」チェックボックスでドラフト編集 → Apply で確定（`settings.transparent`、永続化）
- `settings.transparent` に応じて `MainWindow` の `useEffect` が `document.documentElement` に `is-transparent` クラスを付け外し
- CSS: 既定 `html { background: var(--ink) }`（不透明）、`html.is-transparent { background: transparent }`（素通し）
- 設定なので次回起動時も維持
- 完全透明時は背景次第で文字が読みづらくなることがある

## タスクトレイ・タスクバー非表示

トレイアイコンは常に出す（`tray.go`）。左クリック/ダブルクリックでメインウィンドウを戻し（最小化・Hide のどちらからでも）、右クリックのメニューは **表示/非表示・更新・設定・終了**。表示/非表示は画面に出ていれば Hide、隠れている・最小化中なら戻す（`toggleMain`）。残りはタイトルバーと同じ経路を通る: 更新 = `tempoc:refresh` と同じ ExecJS、設定 = `tempoc:open-settings` を Go から Emit（設定ウィンドウのフロントがドラフトを読み直すため、直接 `Show()` しない）、終了 = `tempoc:quit` と同じ `quitApp`（位置保存してから終了）。

- **ラベルはフロントが渡す**: Go はロケールを解決しない（スキル [`tempoc-i18n`](../tempoc-i18n/SKILL.md) の「ネイティブウィンドウタイトル」と同じ方針）ので、メインウィンドウが UI 言語の変わるたびに `tempoc:tray-labels`（`TrayLabels`、登録済みイベント）を Emit し、Go が `MenuItem.SetLabel` する。受け取るまでは英語
- **アイコン**: Windows は未指定にして exe のアイコンリソースを使わせる（小サイズが綺麗）。mac/Linux は `build/appicon.png` を埋め込んで渡す。リソースを持たない素の `go build` exe では Wails の既定アイコンになる

設定 `hideFromTaskbar`（**Windows のみ**）はメインウィンドウを `WS_EX_TOOLWINDOW` にしてタスクバーと Alt+Tab から外す。画面上の表示名は「タスクトレイを利用する」（文言キー `useSystemTray`）— 外れるものではなく、トレイに置かれることで説明している。設定キーは保存済みの値を引き継ぐため変えていない。

- 起動時は Wails の `WindowsWindow.HiddenOnTaskbar` で渡す。**Wails は生成時オプションしか持たない**ので、Apply 後の切り替えは `setHiddenOnTaskbar`（`taskbar_windows.go`）が拡張スタイルを書き換える。タスクバーは表示時にしかスタイルを読み直さないため、表示中なら非アクティブのまま隠して出し直す。Go は `tempoc:settings-applied` を購読してこれを呼ぶ
- オンの間はウィンドウがトレイに住む: タイトルバーの**最小化も ✕ も `Window.Hide()`** にする（ツールウィンドウを最小化するとスタートボタンの上に小さな残骸として置かれ、戻す場所が無い）。戻すのはトレイのクリックか表示/非表示、終了はトレイメニューの役目
- **ディスプレイが外れたら自前で画面内へ戻す**: 通常のウィンドウは Windows が残りの画面へ移すが、ツールウィンドウは元の座標に残って画面外になる（ユーザーの実機で確認。公式の記述は見つかっていない）。`WndProcInterceptor` で `WM_DISPLAYCHANGE` を拾い、500ms 落ち着いてから `rescueOffscreen` が最寄りの画面の作業領域へ移す。一部でも画面に載っていれば動かさない。隠れている間は動かさず、トレイから戻すとき（`showMain`）に同じ確認をする。ディスプレイをつなぎ直しても元の位置には戻さない
- mac/Linux は対象外: Wails のオプションが Windows 専用で、mac の相当機能（Dock アイコンを消す）はウィンドウ単位ではなくアプリ全体になる。設定ウィンドウは `System.IsWindows()` のときだけ項目を出す

## WebView のゼロサイズ化（自己修復）

`wails3 dev` で `hideFromTaskbar` オンのとき、メインウィンドウの **WebView だけが 0×0 に縮んだまま**になる現象を実機で確認した（起動のたびではなく、ときどき）。ページは動き続けて DOM も描かれているが画面には何も出ず、透けた窓枠だけが見える（ツールウィンドウなので枠と × だけの空箱に見え、アクティブ時は灰色・赤い ×）。F5 では直らず、何も縮み直さない。原因は Wails が `WM_SIZE` の値で WebView の bounds を決めることで、**0×0 の `WM_SIZE` を送ると同じ見た目を再現できる**。どこから 0 が来るかは特定できていない。

- ページから縮みは**サイズでは見えない**（`innerWidth`/`innerHeight` は直前の値のまま、`resize` も来ない）。見えるのは `document.visibilityState` が `hidden` になること
- そこでメインのフロントは `hidden` に変わるたび（とマウント時）`tempoc:resync-webview` を Emit し、Go の `resyncWebviewBounds` が実際のクライアントサイズで `WM_SIZE` を Post して当て直す
- `hidden` は正当な理由でも起きる。窓が非表示・最小化なら Go が何もしない（`IsWindowVisible` / `IsMinimised`）。他の窓に完全に覆われたときは同じサイズを当て直すだけで無害
- 当て直したときは Info ログ（`re-applying window size to the webview`）が出る。`-log info` で起動すれば発生を確かめられる
