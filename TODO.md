# TODO

状態: ⬜ 未着手 / 🔧 作業中(済んだら行を消す)

| | 課題 | 資料 |
|---|---|---|
| ⬜ | `desktop/main.go` が gofmt に通らない:`application.Options` の `Mac: ...},` と `Services:` が1行につながっている(82fdfd0 から)。`gofmt -w main.go` で直す | |
| ⬜ | `desktop/_cmd/version.go` が `frontend/package-lock.json` の `version` を書き換えない:`package.json` だけ上がり、lock は次に `npm install` したときまで古い版のまま(0.2.7 のまま残っていた)。lock の2か所も一緒に書き換える | |
| ⬜ | CI の Go・Node の版を `.github/variables` に移す:今は Go を `go-version-file: desktop/go.mod` で取り(wails3 スキルは go.mod から取らないとしている)、Node は `release-desktop.yml` に `"22"` の直書き。`GO_VERSION`(パッチまで。ローカルの `go version` に合わせる)と `NODE_VERSION` を足し、`versionup-desktop.yml`・`release-desktop.yml` を `${{ env.GO_VERSION }}`・`${{ env.NODE_VERSION }}` にする。今の variables はコメントと `WAILS_LINUX_DEPS` を持ち `grep` で読む形で、スキルの「KEY=VALUE の行だけ・`cat` で読む」と違うので、どちらに寄せるかも決める。Node は特に理由が無ければ最新の LTS にする(2026-12-19 時点で 26。22 にした理由はコミットにも workflow にも見当たらない) | wails3 スキル `references/versioning.md`(.github/variables でGo・Wailsのバージョンをピン留めする) |
| ⬜ | desktop の版上げ・ビルド・リリースを wails3 スキルの標準(`build.go` と `release` のラベルで動く release.yml)に寄せるか決める(2026-12-20):Wails が `desktop/` にあり、Chrome 拡張・claude-mods と workflow が 6 本ある形なので、そのままは当てはまらない。寄せるなら上の version.go の lock の件と CI の版の件もここで片付く | wails3 スキルの `references/build-go.md`(ひな形は `templates/`。実例は brender) |
