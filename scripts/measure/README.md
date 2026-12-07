# Hayate Reader の速度測定

Linux で Node.js 26 を使います。
測定用のリリースビルドは、リポジトリのルートで `npm run tauri build -- --no-bundle --features tauri/devtools` を実行して作ります。

```sh
xvfb-run -a -s "-screen 0 1440x900x24" \
  node scripts/measure/measure-reader.mjs src-tauri/target/release/hayate-reader \
  /path/to/hokusai-225mb.cbz /path/to/neko-30.epub /path/to/work
```

各操作の時間は、準備の 1 回を除く 5 回の中央値を表示します。
通し確認だけなら、コマンドの末尾に `--smoke` を付けると、準備と測定を 1 回ずつ行います。
アプリの設定とログは、指定した作業フォルダに実行ごとのフォルダを作って保存します。

## 測定した環境の記録

測定記録には、OS、CPU、メモリ、対象のコミット、ビルドの条件（コマンドと機能）、実際に使った描画方式を残します。

## 測定用の本

`hokusai-225mb.cbz` は、パブリックドメインの『北斎漫画』第 12 編の JPEG 画像 12 枚を順に繰り返し、611 ページを無圧縮 ZIP にまとめた約 225 MB の CBZ です。
`neko-30.epub` は、夏目漱石『吾輩は猫である』の冒頭を 30 章に繰り返した縦書き EPUB です。
