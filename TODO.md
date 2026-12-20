# TODO

状態: ⬜ 未着手 / 🔧 作業中(済んだら行を消す)

| | 課題 | 資料 |
|---|---|---|
| ⬜ | `desktop/main.go` が gofmt に通らない:`application.Options` の `Mac: ...},` と `Services:` が1行につながっている(82fdfd0 から)。`gofmt -w main.go` で直す | |
| ⬜ | CI の Go・Node の版を `.github/variables` に移す:今は Go を `go-version-file: desktop/go.mod` で取り(wails3 スキルは go.mod から取らないとしている)、Node は `release-desktop.yml` に `"22"` の直書き。`GO_VERSION`(パッチまで。ローカルの `go version` に合わせる)と `NODE_VERSION` を足し、`release-desktop.yml`(tag・build の両ジョブと wails3 CLI のキャッシュのキー)を `${{ env.GO_VERSION }}`・`${{ env.NODE_VERSION }}` にする。今の variables はコメントと `WAILS_LINUX_DEPS` を持ち `grep` で読む形で、スキルの「KEY=VALUE の行だけ・`cat` で読む」と違うので、どちらに寄せるかも決める。Node は特に理由が無ければ最新の LTS にする(2026-12-19 時点で 26。22 にした理由はコミットにも workflow にも見当たらない) | wails3 スキル `references/versioning.md`(.github/variables でGo・Wailsのバージョンをピン留めする) |
