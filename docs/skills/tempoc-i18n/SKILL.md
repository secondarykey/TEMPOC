---
name: tempoc-i18n
description: TEMPOCに言語（ロケール）や文言キーを追加する手順（デスクトップ版とChrome拡張の両方にまたがる）と、デスクトップ版のi18nの構成（ロケール解決、文言の組み立て、ネイティブウィンドウタイトル）。翻訳・UI文字列・対応言語を増やす／変えるときに使う。
---

# TEMPOC の言語・文言キーの追加

仕組みと制約（マスターとコピー、`locale_impact.py` によるリリース判定）はルートの `AGENTS.md` の「Shared locale resources」、desktop の i18n の構造は下記「desktop の i18n の構成」、拡張のものは `chrome-extension/AGENTS.md` を参照。パスはリポジトリのルートからの相対。

共通の前提:

- 編集するのは**ルートの `locales/` だけ**。`desktop/frontend/src/locales/` と `chrome-extension/src/locales/` は `python3 scripts/sync_locales.py` が書き出すコピーで、直接編集すると CI（`check-locales.yml`）が落ちる
- ロケールコードは Claude 公式のコード（地域サブタグ付き。例: `en-US` / `ja-JP` / `es-419`）
- **各モジュールのソースは自分が使うキーだけを宣言する**。拡張だけが使うキーを desktop の `RawMessages` に足したり、その逆をしたりしない（`locale_impact.py` の判定が崩れ、共有文言の変更が両方のリリースになる）

## 言語を追加する

1. `locales/<code>.json` を新規作成する。既存の `en-US.json` をコピーして全キーを翻訳するのが安全（キーや `{token}` が `en-US.json` と揃っていないと `sync_locales.py` が落ちる）
2. `python3 scripts/sync_locales.py` で両モジュールへ同期する
3. desktop（`desktop/frontend/src/i18n.ts`）:
   - JSON の `import` を1行足す
   - `SUPPORTED_LOCALES` に `<code>` を足す
   - メッセージ表に `'<code>': build(<変数>)` を1行足す
4. desktop（`desktop/frontend/src/SettingsWindow.tsx`）: Language セレクタに `<option value="<code>">` を足す。表示名はその言語の自称表記（例: `日本語 (日本)` / `español (España)`）
5. 拡張（`chrome-extension/src/i18n.js`）: `TEMPOC_LOCALES` に `<code>` を足す。desktop の `SUPPORTED_LOCALES` と一致させること。拡張には言語セレクタは無い（claude.ai のアカウント言語に従う）

## 文言キーを追加する

1. `locales/` の**全ファイル**に同じキーを足す。パラメータ付きの文言は `{token}` プレースホルダで書き、全ロケールで同じ token を使う
2. `python3 scripts/sync_locales.py` で同期する
3. そのキーを使うモジュール側だけを変更する:
   - **desktop**: `i18n.ts` の `RawMessages` にフィールドを足す（あるロケールで欠けると `tsc` が落ちる）。パラメータ付きなら `Messages` 側の関数シグネチャと `build()` の組み立ても足す
   - **拡張**: `options.html` の要素に `data-i18n="<key>"` を付け、要素内の英語テキストを `en-US.json` と同じ文面にする（JSON の読み込み前に見えるフォールバック）。JS から使うなら `t.<key>`。参照したキーが `en-US.json` に無いと `sync_locales.py` が落ちる
4. `python3 scripts/locale_impact.py` で、どちらのモジュールがリリース対象になるかを確認する

## desktop の i18n の構成

UI 文言と日時・残り時間の表記をロケール対応にする仕組み。メイン・設定ウィンドウの両方が使う。

### 構成

| 要素 | 役割 |
|---|---|
| `desktop/frontend/src/locales/<code>.json` | **翻訳文字列の実体**。ロケールごとに1ファイル（`en-US.json` / `ja-JP.json` など）。UI ロジックからは分離されている。**ルート `locales/`（マスター）の同期コピーなので直接編集しない** — ルートを編集して `python3 scripts/sync_locales.py` を実行する（ルートの `AGENTS.md` の「Shared locale resources」参照） |
| `desktop/frontend/src/i18n.ts` | ロジック。JSON を import し、`resolveLocale()`・`getMessages()`・型定義（`Messages` / `RawMessages`）を提供 |

### ロケールコード

内部で持つのは **Claude 公式のロケールコード（地域サブタグ付き: `en-US` / `ja-JP`）**。`SUPPORTED_LOCALES`（`i18n.ts`）が一覧で、将来は公式の全コードへ拡張する前提。設定 `locale` の空値（Auto）は `resolveLocale()` が `navigator.language` を最寄りのサポートコードへ解決する（完全一致 → 主言語一致 `ja`→`ja-JP` / `en-GB`→`en-US` → 既定 `en-US`）。**解決済みの1コードを UI 文言と Intl 日時整形の両方に渡す**ため、言語と日付書式がズレない。

### JSON の中身と組み立て

`getMessages(locale)` が JSON（`RawMessages`）を消費側 API（`Messages`）へ組み立てる。3 種類ある:

- **プレーン文字列**（大多数）— そのまま `Messages` のフィールドになる（例: `"settings": "設定"`）
- **パラメータ付き**（`updated` / `elapsed` / `resetsIn` / `resetsTooltip`）— JSON では `{token}` プレースホルダ入りテンプレート（例: `"updated": "{when}に更新"`）。`i18n.ts` の `interpolate()` が `{key}` を埋め、`Messages` では**関数**として公開される（`t.updated("2分前")` → `"2分前に更新"`）。言語ごとに token の位置を変えられるのが要点
- **Intl フォールバック用データ**（`durationUnits` / `ago`）— `Intl.DurationFormat` / `Intl.RelativeTimeFormat` が使えない環境（WebView2 では基本的に発生しない保険）向け。組み立てロジック（どの単位を出すか、複数形の選択）は言語非依存なので `i18n.ts` に置き、**単位ラベルだけ** JSON に持つ。`ago` は CLDR 準拠で `one`/`other` の複数形を持ち、`value === 1` で選択

### 型安全（キー欠落はビルドで落ちる）

各 JSON を `RawMessages` 型へ代入しているため、**あるロケールでキーが欠けると `tsc`（＝ビルド）が失敗する**。ランタイムで undefined 文字列が出ることはない。消費側は `Messages` 型経由なので、文言の追加時に `App.tsx` / `SettingsWindow.tsx` のどこで使うかも型で導かれる。

### ネイティブウィンドウタイトル（タスクバー / Alt-Tab）

Frameless のタイトルバーは React 描画だが、**タスクバー・Alt-Tab に出るネイティブタイトルは Wails が持つ**。これを **Go にロケール解決を持たせず**ローカライズするため、設定ウィンドウ自身の JS コンテキストが `Window.SetTitle(\`TEMPOC ${t.settingsTitle}\`)` を `useEffect` で呼び、**ドラフト言語（プレビュー中の UI 言語）に追従**させる。`desktop/main.go` 側の `Title: "TEMPOC Settings"` は **React マウント前のフォールバックだけ**（マウント後に上書きされる）。`Locale` が空（Auto）でもフロントは `navigator.language` を解決済みなので、Go 側の言語判定は不要。メインウィンドウのタイトルは `TEMPOC`（ブランド名）でローカライズ対象外。**傍受ウィンドウのタイトル（`… — TEMPOC interceptor`）は Go が動的に組み立てる**（claude.ai を読むため React 不在で `SetTitle` できない）ので現状は英語のまま — 必要ならローカライズ語をフロントから Go へ渡す方式にする。
