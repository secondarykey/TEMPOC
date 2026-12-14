# TODO

状態: ⬜ 未着手 / 🔧 作業中(済んだら行を消す)

| | 課題 | 資料 |
|---|---|---|
| ⬜ | `desktop/main.go` が gofmt に通らない:`application.Options` の `Mac: ...},` と `Services:` が1行につながっている(82fdfd0 から)。`gofmt -w main.go` で直す | |
| ⬜ | `desktop/_cmd/version.go` が `frontend/package-lock.json` の `version` を書き換えない:`package.json` だけ上がり、lock は次に `npm install` したときまで古い版のまま(0.2.7 のまま残っていた)。lock の2か所も一緒に書き換える | |
