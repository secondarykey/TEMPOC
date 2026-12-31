---
name: tempoc-desktop-release
description: TEMPOCデスクトップ版のバージョン管理・ビルドアセット（build/config.yml, Taskfile, アイコン）・リリースワークフロー・macOS署名・exeのバージョン情報の詳細。desktop のバージョンを上げる、ビルド設定やアセットを変える、リリースや配布物の不具合を調べるときに使う。
---

# TEMPOC desktop のバージョン管理・リリース

常に守る制約だけを `desktop/AGENTS.md` の「常に守る制約」に要約してある。ここはそれを触るときに読む詳細。パスは特に断りがなければ `desktop/` からの相対。

`wails3` skill（`references/*.md`）への言及は、リポジトリ外にある Wails v3 全般の資料を指す。

## バージョンの同期（`_cmd/build.go`）

バージョンの**唯一の正は `desktop/version`**（テキスト1行）。`build/config.yml` の `info.version`・`frontend/package.json`・`frontend/package-lock.json` の `version` と各 OS のビルド情報（`build/windows/info.json`・`build/darwin/Info.plist`・`build/linux/nfpm/nfpm.yaml` など）はその写しで、**手で編集しない**。書き換えは `_cmd/build.go`（wails3 スキルの標準の `templates/build.go` を desktop 向けにしたもの）が行う。`desktop/` から実行する（中でリポジトリルートに移るので、build.go の中のパスはルートからの相対）:

```bash
go run ./_cmd/build.go version -all     # 今の版・desktop-v タグの有無・上がる先
go run ./_cmd/build.go versionup        # desktop-v<今の版> のタグがあれば patch +1、無ければ今の版のまま反映してコミット
go run ./_cmd/build.go versionup minor  # minor を上げる（major・1.2.3 も書ける）
go run ./_cmd/build.go sync             # 版を上げずにビルド情報を反映（コミットしない）
go run ./_cmd/build.go check            # ビルド情報が version にそろっているか（CI がタグの前に使う）
go run ./_cmd/build.go install          # wails3 build LOCAL=true → 起動中の tempoc を止める → DEPLOY_DEST へコピー
go run ./_cmd/build.go dist             # 配布物の zip を desktop/dist/ に作る（CI と同じ手順）
go run ./_cmd/build.go audit            # npm audit fix → package.json・lock だけコミット（-check は見るだけ）
```

`versionup` は `version`・`config.yml`・`package.json`・`package-lock.json`（先頭と `packages[""]` の 2 行だけ。npm を使わない）を書き、`wails3 update build-assets -name tempoc -binaryname tempoc` で各 OS のファイルを作り直し、**ビルド情報のファイルだけ**を `chore(desktop): bump version to X.Y.Z` でコミットする。タグは打たない（CI が打つ。下記「リリース」）。ビルド情報のファイルに未コミットの変更があれば止まる。

- **途中で失敗したら書き換えたビルド情報を元に戻す**（build-assets の失敗・コミットのフックなど。始める前に変更が無いことを確かめてあるので安全）
- **`minor`・`major` は最後に出した版（`desktop-v*` のタグがある版）から数える**。まだ出していない版がもうそこまで上がっていれば今の版のまま（0.3.0 を出したあと `minor` を 2 回動かしても 0.4.0）。その先にしたいなら版を書く（`versionup 0.5.0`）
- ひな形にある `deploy` のロールバック（失敗したら版上げのコミットを `git reset --keep` で取り消す）も build.go に入っているが、`ciTags = true` なので `deploy` 自体がエラーになり、使われない。`install` はコミットもタグも作らないので対象外
- **`package-lock.json` がビルドで書き換わっていたら `versionup`・`audit` が止まる**。意図した変更ならコミット、そうでなければ `git checkout -- <パス>`
- タグ・アプリ・CI がタグを打つかは、`build.go` の先頭の表（★）で決める

ひな形（wails3 スキルの `templates/build.go`）が更新されたら、前に取り込んだ時点のひな形を基準に `git merge-file` で 3-way マージする。TEMPOC だけの差は ★ の表・`tagPrefix`・`localEnvFile`・`distDir`・`dist` の `-mactask` と `KEY=VALUE`。最後に取り込んだのは skills リポジトリの eaa784e。

`config.yml` の書き換えは**行頭が空白だけの最初の 1 行の値の所だけ**。テンプレートの config.yml にはコメントアウトされた ios の `version: "0.0.1"` があり、行頭を縛らないとそこまで書き換えて `info` のキーが重複する（以前の `_cmd/version.go` でも同じ理由で行頭を縛っていた）。

`_cmd/` はアンダースコア始まりなので go ツールが `./...` から除外し、さらに `//go:build ignore` が付いているので `go build ./...` の対象外だが `go run ./_cmd/build.go` では動く（標準ライブラリだけ）。`main.go` の `//go:embed version` は **version ファイルが main.go と同じディレクトリにある必要がある**（ルートの `chrome-extension/version` は参照できない）。

### exe に埋め込む版（`+DEV` / `+Local`）

| ビルド | 呼び方 | 表示（`version` 0.3.0、`desktop-v0.3.0` あり） |
|---|---|---|
| 開発 | `wails3 dev` | `0.3.1+DEV` |
| ローカル | `build.go install`（`wails3 build LOCAL=true`） | `0.3.1+Local`（コミットもログに出す） |
| リリース | 素の `wails3 build`・`build.go dist`・CI | `0.3.0` |

各 OS の `build/<OS>/Taskfile.yml` の `build:native` で、`BUILD_INFO`（`sh:` で `go run ./_cmd/build.go ldflags ...`）が `-X main.buildVersion=… -X main.buildLabel=… -X main.buildCommit=…` を出し、`LDFLAGS` にまとめて `go build` にだけ渡す。`main.go` の `displayVersion()` がそれを組み立て、起動ログ（`level=INFO msg=starting version=0.3.1+DEV commit=…`。正規ビルドのログ既定は Warn なので `-log info` で見える — `desktop/AGENTS.md` の「開発・ビルド」のログ方針参照）に出る。

- ⚠️ **`-ldflags` を `BUILD_FLAGS` に戻さない**。`BUILD_FLAGS` は bindings の生成にも渡り、`go build` に `-ldflags` を 2 回渡すと後ろだけが効く（版の埋め込みか `-w -s -H windowsgui` が消える）
- `BUILD_INFO` の `GOOS= GOARCH=` を消さない。`build:native` の `env:` の `GOOS`・`GOARCH` が `go run` にも効き、クロスビルドのとき build.go 自身が別 OS 向けに作られて動かない
- Taskfile は `update build-assets` では上書きされない。Wails を上げて Taskfile を作り直したら足し直す

### インストール（`install`）と個人の値

`go run ./_cmd/build.go install` は `wails3 build LOCAL=true` → 起動中の `tempoc` を止める（`taskkill`/`pkill`。動いていなくても続ける）→ `desktop/bin/*` を `DEPLOY_DEST` へコピーする。コピー先は Git 管理外の `desktop/_cmd/local.env`:

```
DEPLOY_DEST=D:/Tools/tempoc
```

アプリごとに分けるなら `DEPLOY_DEST_TEMPOC=` と書く。

worktree に無ければメインのチェックアウトの `desktop/_cmd/local.env` を読む。`install`・`dist`・`audit` は worktree では止まる（`wails3 build`・npm が node_modules のジャンクションを実ディレクトリに置き換えて壊すため。`worktreeBuild = false`）。

## exe 名（`APP_NAME`）

exe 名は `Taskfile.yml` の `APP_NAME`（= `tempoc`）が決める。`config.yml` の `info:` には**バイナリ名を指定するキーが無い**ため（`name:` / `binary:` は存在しない）、`update build-assets` へは `-name` / `-binaryname` として渡される。よって `APP_NAME` を変えたら `wails3 task common:update:build-assets` → 再ビルドまでやらないと、生成済みアセット（NSIS の `INFO_PROJECTNAME`、Linux の `Exec`/`Icon`/`StartupWMClass`、darwin の `CFBundleExecutable`）が古い名前のまま残る。

⚠️ **`APP_NAME` の変更は WebView2 のユーザーデータフォルダ（`%APPDATA%\<exe名>\EBWebView`）を変える**。旧フォルダのセッションは引き継がれないため、改名後の初回起動では claude.ai が未ログイン状態になり、一度ログインし直すことになる（`desktop` → `tempoc` の改名時も同様）。この挙動は `tempoc-desktop-verify` スキルにも別名 exe のスモークテスト手段として記載がある。

## exe のメタデータ（`info:` → 各アセット）

`build/config.yml` の `info:` が一元ソース。値の対応と「ユーザーに何として見えるか」は `wails3` skill の `references/build-assets.md` を参照。**Windows のタスクバー／タスクマネージャの表示名は `description`（FileDescription）であって ProductName ではない**ため、`description` にはアプリの表示名を入れてある。

再生成は**必ず Taskfile 経由**で行う:

```bash
wails3 task common:update:build-assets   # -name/-binaryname/-config/-dir を APP_NAME 込みで渡してくれる
```

**素の `wails3 update build-assets` を叩いてはいけない** — フラグが無いと全項目がテンプレート既定値で上書きされ、`windows/wails.exe.manifest` の `com.github.secondarykey.tempoc.desktop`（`productIdentifier` 由来）も失われる。

## アイコン（`appicon.png` 一本。Assets.car は使わない）

アイコンの正は **`build/appicon.png`（TEMPOC 独自アイコン）だけ**。`common:generate:icons` がここから `darwin/icons.icns` と `windows/icon.ico` を作る。

⚠️ **`-iconcomposerinput` / `-macassetdir` を復活させてはいけない**（`build/Taskfile.yml` の `generate:icons`）。このフラグは Icon Composer 形式の `.icon` から `Assets.car`（アセットカタログ）を生成するが、**`Assets.car` が存在すると `update build-assets` が Info.plist に `CFBundleIconName` を書き込み**（`internal/commands/build-assets.go`）、macOS は**それを `CFBundleIconFile`（= `icons.icns`）より優先する**。テンプレート既定の `appicon.icon` は中身が **Wails のロゴ（`wails_icon_vector.svg`）のまま**だったため、macOS だけ TEMPOC ではなく Wails ロゴが表示されていた（2026-07 に `appicon.icon` と `Assets.car` を削除して解消）。

- Info.plist の `CFBundleIconName` は**テンプレート側で条件付き**（`{{- if .CFBundleIconName}}`）で、`Assets.car` が無ければ書かれない。よって `update build-assets` を再実行しても**この修正は巻き戻らない**
- Taskfile は `update build-assets` の再生成対象外（`updatable_build_assets` に含まれない）なので、`generate:icons` の編集も残る
- 副次効果として **`actool` は一切呼ばれなくなった**（`-iconcomposerinput` 指定時のみ実行されるため）。skill pitfalls #11 の macOS CI クラッシュ要因も消えている
- トレードオフ: **macOS 26 の Liquid Glass 階層アイコンには非対応**（従来形式）。対応したくなったら、Wails 既定ではなく **TEMPOC 用に作った `.icon` バンドル**を用意してからフラグを戻すこと

## ⚠️ macOS の .app バンドルは毎回作り直す（codesign の detritus エラー）

`build/darwin/Taskfile.yml` の `run`（= `wails3 dev` の起動段）と `create:app:bundle`（= `package`）は、テンプレート既定では**既存バンドルに上書きコピーするだけ**だった。そのため2回目以降は**すでに署名済みのバンドルを再署名**することになり、`codesign` が

```
replacing existing signature
<bundle>: resource fork, Finder information, or similar detritus not allowed
```

で **exit 1** し、`run` の最終行（アプリの起動）に到達せず**起動しなくなる**（`wails3 dev` はその後 Vite を起動するので、一見動いているように見えるのが厄介）。

対策として両タスクの先頭に **`rm -rf` でバンドルを消してから組み立て直す**のと、署名直前の **`xattr -cr`** を入れてある（`cp` は macOS で拡張属性を引き継ぐため）。**この2行を消さないこと。** 副次的に、生成されなくなったファイル（旧 `Assets.car` 等）がバンドル内に残り続ける問題も同時に防いでいる。`rm -rf` の対象は `bin/<name>.app` / `bin/<name>.dev.app` であって**ビルド成果物の `bin/<name>` 本体ではない**。

**`build/windows/msix/` だけは例外で、`wails3 init` 時にしか生成されず update でも再生成されない**（＝手で直すと恒久的に残る一方、`config.yml` や `APP_NAME` を変えても自動追従しない）。`app_manifest.xml` / `template.xml` の表示名・exe 名・`Version="0.1.0.0"` は手で同期させてある。**バージョン番号は `_cmd/build.go` の同期対象外なので、MSIX で配布するなら bump のたびに手で直すこと**。現状の既定パッケージ形式は NSIS（`wails3 task windows:package`）で MSIX は使っていない。

exe への焼き込みは `wails3 generate syso`（`windows:build` タスクが毎回実行）→ `.syso` を go build がリンク、という順で起こる。したがって `config.yml` を直しただけでは何も変わらず、`update build-assets` → 再ビルドまでやって初めて反映される。

## リリース（PR のマージでタグ、`release` のラベルでリリース）

wails3 スキルの標準（`references/build-go.md`・`templates/release.yml`）に、desktop の構成（`desktop/` 下・`desktop-v*` タグ・macOS の署名）を合わせたもの。拡張・mods の自動版上げ（ルートの `AGENTS.md` の Versioning）とは別の流れ。

```
手元: go run ./_cmd/build.go versionup → PR
PR をマージ ─┬─ desktop-v<版> がもうある → 何もしない（release のラベルがあればエラー）
             └─ 無い → build.go check → desktop-v<版> を打つ（GITHUB_TOKEN）
                   └─ release のラベルがある → build（3 OS）→ build.go dist → リリースの下書き
手で動かす（workflow_dispatch、タグを指定）→ そのタグでビルド → リリースの下書き
```

- **CI は版を上げない**。以前の `versionup-desktop.yml`（push ごとに CI が版を上げ、bump の PR を PAT でマージしてタグを打つ）は廃止した。wails3 を入れて `update build-assets` を回すだけで時間がかかり、bump のために 2 周目の PR が要ったため。版上げのコミットを手元で作るのでレビューもできる
- **PAT は要らない**。`GITHUB_TOKEN` で push したタグはほかのワークフローを起動しないが、ビルドを同じワークフローで続けるので起動させる必要がない
- **リリースするかは PR のラベルで決める**。版を上げてもラベルが無ければタグだけ。GitHub のリポジトリに `release` のラベルが要る
- `paths: desktop/**` で、desktop に触れない PR では動かない（版上げは必ず `desktop/version` に触れる）
- 共有の翻訳だけが変わった PR を出すかどうかは、`python3 scripts/locale_impact.py --module desktop` を見て手で決める（`versionup` するかどうか）
- `release-desktop.yml` の中身: `tag`（版の判定・`build.go check`・タグ・署名 secrets の有無）→ `build`（`windows-latest` / `macos-latest` / `ubuntu-24.04` のマトリクスで `build.go dist`）→ `release`（3 つの zip を 1 つの **draft** リリースへ。本文は PR の本文 → [`desktop/INSTALL.md`](../../../desktop/INSTALL.md) へのリンク → 署名していなければ macOS の `xattr` の案内 → GitHub が作る変更の一覧）
- 成果物は `tempoc-desktop-<版>_<os>_<arch>.zip`（windows_amd64 / darwin_arm64 / linux_amd64）。macOS は `darwin:package` か、署名 secrets がある場合は `build.go dist -mactask darwin:sign:notarize SIGN_IDENTITY=… KEYCHAIN_PROFILE=…`（下記「macOS の署名」）。`.app` は `ditto` で固める。`macos-latest`=Apple Silicon のネイティブ arm64。Intel は非対応 — universal 化するなら amd64 の CGO クロスが要る。Linux は裸バイナリの zip（以前は tar.gz）
- **macOS ランナーは `macos-latest`**（以前は `macos-15` 固定。macos-26 で `failed to run actool` になったためだが、原因は Xcode ではなく存在しない `appicon.icon` を渡していたこと＝wails3 skill pitfalls #11 で、上記「アイコン」のとおり今は actool 自体が呼ばれないので固定する理由がない。macOS のビルドが急に壊れたら、まず `macos-latest` の指す版が変わっていないか見る）
- **Linux ランナーは `ubuntu-24.04` 固定**（`ubuntu-latest` は 2026-10-19 から 26.04 = glibc 2.43。cgo のバイナリはビルド環境の glibc 以上を要求するので、対応をうたう最古のディストリで作る。wails3 skill pitfalls #16）。Linux ビルドは `WAILS_LINUX_DEPS`（GTK4/WebKitGTK）が必要
- wails3 の CLI は `actions/cache` に版ごとに取っておく（キーは OS・`WAILS_VERSION`・`desktop/go.mod` のハッシュ）

CI のツールの版は `.github/variables` に固定する（wails3 スキルの `references/versioning.md`）。**`KEY=VALUE` の行だけでコメントは書かない** — ワークフローが `cat .github/variables >> "$GITHUB_ENV"` で読むので、`#` の行があるとランナーが `Invalid format` で落ちる。各値の理由はファイルではなくここに書く:

| キー | 値の決め方 |
|---|---|
| `GO_VERSION` | ローカルの `go version` に合わせ、パッチまで書く（`1.27` だと setup-go がその時点の最新パッチを入れてローカルとずれる）。**`go-version-file: desktop/go.mod` は使わない** — go.mod の `go` 行は「このモジュールに最低限要る版」で、CI がビルドに使う版とは役目が違う |
| `WAILS_VERSION` | **`go.mod` の `wails/v3` と一致させる**（CLI が bindings と .syso を生成するため、プレリリース間のズレは壊れる）。`@latest` は使わない |
| `NODE_VERSION` | 理由が無ければ最新の LTS のメジャーだけ（2026-12 時点で 26。setup-node がその LTS の最新を入れる）。古い版に留めるならその理由を書いておく（以前は理由の分からない `22` の直書きだった） |
| `WAILS_LINUX_DEPS` | 下記。`WAILS_VERSION` とセットで見直す |

Windows のランナーでも読むステップには `shell: bash` を付ける（既定の pwsh は `$GITHUB_ENV` を未定義の PowerShell 変数と読み、何も書かない）。setup-go より前に読み込む（後ろだと `env.GO_VERSION` が空のまま動く）。

⚠️ **Linux で wails/v3 を import する物をコンパイルするには GTK4/WebKitGTK の開発パッケージが要る**。`internal/operatingsystem` が `#cgo linux pkg-config: gtk4 webkitgtk-6.0` を宣言しているため、**GUI をビルドしない用途でも `go install .../cmd/wails3` の時点で失敗する**（以前の `versionup-desktop` がそうだった）（`Package gtk4 was not found`）。パッケージ名は `.github/variables` の `WAILS_LINUX_DEPS` に `WAILS_VERSION` と並べて置いてある — **この2つは常にセットで更新すること**。alpha.84 で既定が GTK3/WebKit2（`libgtk-3-dev` / `webkit2gtk-4.1-dev`）から GTK4/WebKitGTK 6.0 に変わった前例がある（`wails3` skill の `references/pitfalls.md` の 6）。

## ⚠️ macOS の署名（未設定なら「壊れているため開けません」になる）

`darwin:package` が最後に打つのは **ad-hoc 署名**（`codesign --sign -`）で、**ビルドしたマシンでしか通らない**。GitHub Releases からダウンロードすると macOS が `com.apple.quarantine` を付け、Gatekeeper が ad-hoc かつ未 notarize の `.app` を拒否して

> 「"tempoc"は壊れているため開けません。ゴミ箱に入れる必要があります。」

と出す。**バイナリは壊れていない**（`wails3` skill の `references/macos-distribution.md` §1）。このメッセージが出たら真っ先に署名を疑うこと。

`release-desktop.yml` は **secrets が揃っているときだけ Developer ID 署名 + notarize + staple** を行い、無ければ ad-hoc にフォールバックする（証明書が無い間もリリースを止めないため）。判定は `tag` ジョブの `macos_signing` output に一本化してあり、これは **macOS レグと `release` ジョブの両方が同じ答えを要る**ため（署名されていない回だけリリースノートに `xattr` の回避手順を出す）。必要な secrets:

| Secret | 内容 |
|---|---|
| `MACOS_CERT_P12` | Developer ID Application 証明書（`.p12`）の base64 |
| `MACOS_CERT_PASSWORD` | `.p12` 書き出し時のパスワード |
| `MACOS_SIGN_IDENTITY` | `Developer ID Application: name (TEAMID)` |
| `MACOS_NOTARY_APPLE_ID` / `MACOS_NOTARY_TEAM_ID` / `MACOS_NOTARY_PASSWORD` | notarytool の資格情報（password は **app-specific password**） |

⚠️ **`build/darwin/Taskfile.yml` の `sign` / `sign:notarize` は `SIGN_IDENTITY` / `KEYCHAIN_PROFILE` を task 変数で受け取る**ように変更してある（テンプレート既定は `-- --identity ...` だった）。**`wails3 task` は CLI_ARGS を実装しておらず**、`--` で解析を打ち切って `KEY=VALUE` だけを変数にするため（`internal/commands/task.go`）、既定のままでは `{{.CLI_ARGS}}` が常に空に展開されて `wails3 tool sign` が `--identity is required` で落ちる。値は**呼び出しごとに渡す**こと（Taskfile に直書きしない）。Taskfile は `updatable_build_assets` に含まれないのでこの変更は `update build-assets` で巻き戻らない。

CI は署名後に `codesign -dv` / `stapler validate` / `spctl -a -t exec` まで検証してからアーカイブする。**`codesign` が通っても `spctl` が reject することがある**（notarize 漏れ）ので、確認は必ず `spctl` まで。

タグを打つ前に `build.go check` が **`desktop/version` とビルド情報（`config.yml`・`build/windows/info.json`・`Info.plist`・`nfpm.yaml`・`package.json`）の一致**を確かめる。exe のバージョンはタグではなく `info.json`（`config.yml` 由来）から焼かれるため、`versionup` / `sync` を通さずに `version` を書き換えると中身が旧版のまま配布されうる。ズレていれば `::error file=…` を出してタグを打たずに落ちる（CI ではビルド情報を作り直さない）。

## ⚠️ exe のバージョン情報の確認方法

wails3 の syso はバージョンリソースを**言語ニュートラル（`0000`）**で埋め込む。このため .NET 経由（`(Get-Item x.exe).VersionInfo` / `[System.Diagnostics.FileVersionInfo]`）では**文字列が全て空に見えるが、壊れているわけではない**（FixedFileInfo の `FileMajorPart` 等だけは読める）。エクスプローラ・タスクバーが使うシェルプロパティでは正しく読めるので、検証はシェル経由で行う:

```powershell
$shell = New-Object -ComObject Shell.Application
$folder = $shell.Namespace("<絶対パス>\desktop\bin")
$item = $folder.ParseName("tempoc.exe")
$folder.GetDetailsOf($item, 34)   # File description
$folder.GetDetailsOf($item, 306)  # Product version
```

さらに Windows は FileDescription を exe のフルパス単位でキャッシュする（MuiCache / PCA）ため、更新しても古い表示名が残る。詳細と対処は `wails3` skill の `references/pitfalls.md` の 14 を参照。
