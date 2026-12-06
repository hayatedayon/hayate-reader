# Hayate Reader の速度測定

Linux で Node.js 26 を使い、リポジトリのルートで `npm run tauri build -- --no-bundle --features tauri/devtools` を実行して測定用のリリースビルドを作ります。

```sh
xvfb-run -a -s "-screen 0 1440x900x24" \
  node scripts/measure/measure-reader.mjs src-tauri/target/release/hayate-reader \
  /path/to/hokusai-225mb.cbz /path/to/neko-30.epub /path/to/work
```

各操作は準備の 1 回を除く 5 回の中央値を出し、通し確認では末尾に `--smoke` を付けると準備回と測定 1 回で終わります。
アプリの設定とログは、指定した作業フォルダの下に実行ごとに作るフォルダへ保存します。

## 測定用の本

`hokusai-225mb.cbz` は、手元にあったパブリックドメインの『北斎漫画』第 12 編の JPEG 画像 12 枚を順に繰り返し、全 611 ページを無圧縮の ZIP にまとめた約 225 MB の CBZ です。
`neko-30.epub` は、夏目漱石『吾輩は猫である』の冒頭の抜粋を同じ本文で 30 章に並べた縦書き EPUB です。
この 2 ファイルと生成スクリプト `make-reader-fixtures.py` は、引き継ぎ資料の `work/landing-redesign/measure/` にあります。
