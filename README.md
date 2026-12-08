<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" height="180" alt="Hayate Reader">
  </picture>
</h1>

Hayate Reader は縦書きの EPUB や青空文庫のテキスト、コミックを手元の端末で読めるアプリです。

[![CI](https://github.com/hayatedayon/hayate-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/hayatedayon/hayate-reader/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/hayatedayon/hayate-reader?sort=semver&display_name=tag)](https://github.com/hayatedayon/hayate-reader/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/hayatedayon/hayate-reader/total)](https://github.com/hayatedayon/hayate-reader/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
<br>
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-1.96%2B-DEA584?logo=rust&logoColor=white)](https://www.rust-lang.org)

**日本語** | [English](README.en.md)

[インストール](#-インストール) · [使い方](#-使い方) · [特長](#-特長) · [利用ガイド](docs/usage.md) · [紹介ページ](https://hayatedayon.github.io/hayate-reader/) · [開発](#%EF%B8%8F-開発)

## 📦 インストール

[リリースページ](https://github.com/hayatedayon/hayate-reader/releases/latest)から、お使いの OS に合うファイルをダウンロードしてください。

0.1.1 以降の配布ファイル名には、アプリ名、バージョン、OS、CPU の順に情報が並びます。Windows のインストーラには `-setup`、ポータブル版には `-portable` が付きます。Mac は Apple シリコン向けが `macos-arm64`、Intel 向けが `macos-x64` です。ポータブル版は Windows なら `-portable.zip`、Linux なら `-portable.tar.gz` を選びます。

| OS | ファイル | 必要環境 |
| --- | --- | --- |
| Windows（x64） | `.msi` または `.exe`（NSIS インストーラ） | Windows 10 以降 |
| Windows（32 ビット） | 名前に `x86` が付いた `.msi` または `.exe` | Windows 10（32 ビット版） |
| macOS（Apple Silicon / Intel） | `.dmg` | macOS 10.15 以降 |
| Linux（x64） | `.deb` / `.rpm` / `.AppImage` | glibc 2.35 以降（Ubuntu 22.04 相当）、WebKitGTK 4.1 |
| Windows / Linux（インストール不要） | `…-portable.zip` / `…-portable.tar.gz` | 上と同じ |

> [!NOTE]
> 配布物にコード署名がないため、macOS と Windows では初回起動時に確認画面が表示されます。
>
> - macOS では「システム設定」の「プライバシーとセキュリティ」（macOS 12 以前では「システム環境設定」の「セキュリティとプライバシー」）を開き、「このまま開く」を選んでください。
> - Windows では確認画面の「詳細情報」を開き、「実行」を選んでください。

<details>
<summary>動作確認の状況</summary>

- Linux（Wayland）と Windows（64 ビット・32 ビット）で動作を確認しました。
- macOS 版は GitHub Actions でビルドとテストを行っていますが、実機での動作は未確認です。
- macOS で試した方は、[Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose) から動作結果をお知らせください。

</details>

<details>
<summary>配布形式ごとの補足</summary>

インストールせずに使いたいときは、Portable 版を展開し、中にある実行ファイルを起動してください。
Portable 版の書庫には実行ファイルが 1 つだけ入っており、レジストリへの書き込みやファイルの関連付けは行わず、設定と読書位置は[インストーラ版と同じ場所](docs/usage.md#読書の記録と設定)に保存します。
ファイルマネージャーから `.epub` や `.cbz` をダブルクリックで開きたいときは、次の表から関連付けが自動で登録される配布形式を選んでください。

| OS | 挙動 |
| --- | --- |
| Windows（`.msi` / `.exe`） | インストール時に登録されます |
| macOS（`.dmg`） | アプリを一度起動すると登録されます |
| Linux（`.deb` / `.rpm`） | インストール時に登録されます。反映されない場合は `sudo update-desktop-database /usr/share/applications` を実行してください |
| Linux（`.AppImage`） | 自動では登録されません。「別のアプリで開く」から手動で指定するか、`.desktop` ファイルを自分で配置してください |

</details>

## 🚀 使い方

EPUB、コミック（`.cbz`）、青空文庫などのテキスト（`.txt`）、[対応する ZIP](docs/usage.md#zip-の中身の見分け方)を開くには、ウィンドウにドロップするか、最初の画面の「ファイルを開く」（読書中はツールバーの「開く」）から選びます。
ほかのアプリでも扱う `.txt` と `.zip` は関連付けを登録しないため、Hayate Reader の画面から開いてください。

設定パネルのいちばん下でバージョンを確認し、「報告用にコピー」で報告に必要な情報をコピーできます。

### [利用ガイド](docs/usage.md)

<details>
<summary>利用ガイドの目次</summary>

- [読書中の操作](docs/usage.md#読書中の操作)
- [読書の記録と設定](docs/usage.md#読書の記録と設定)
- [端末間の同期](docs/usage.md#端末間の同期)
- [セキュリティとプライバシー](docs/usage.md#-セキュリティとプライバシー)
- [♿ アクセシビリティ](docs/usage.md#-アクセシビリティ)
- [配布ファイルと SBOM の検証](docs/usage.md#配布ファイルと-sbom-の検証)

</details>

## ✨ 特長

<img src="docs/screenshot-dark.png" alt="縦書き表示（ダークテーマ・見開き）" width="860">

<details>
<summary>セピアテーマとマーカー・横書きの本</summary>

![セピアテーマ。本文に引いたマーカーと、サイドバーのマーカーの一覧](docs/screenshot-sepia.png)

![横書きの英語の本（ライトテーマ・見開き）](docs/screenshot-light.png)

</details>

<sub>スクリーンショットにはパブリックドメインの作品である夏目漱石『吾輩は猫である』とルイス・キャロル『不思議の国のアリス』を使っています。</sub>

### 📖 縦書きをそのまま

EPUB のメタデータから縦書き・右綴じを自動で判定します。ルビ、縦中横、縦書き用の括弧や句読点にも対応しています。青空文庫のテキスト（`.txt`と、それを入れた `.zip`）も、ルビや見出し、傍点、字下げを読み取って縦書きで表示します。

注の番号を押すと、ページを離れずにその場で注を読めます。ツールバーの **Aa**（表示）か <kbd>v</kbd> キーで、縦書きの本を横書きで、横書きの本を縦書きで読むこともできます（本ごとに覚えます）。

### ⚡ 軽くて速い

Tauri と Rust によるデスクトップアプリです。

章は必要になったときに読み込み、次のページを裏で先読みするので、ページ送りが滑らかです。先読みの量はページ数で決めるので、長い章なら次の章だけを用意し、何章も先まで描いておくことはありません。数百 MB の漫画でも、ZIP の中央ディレクトリ（書庫の中のファイルの一覧）だけを読んで開きます。

### 🎨 読みやすさを自分好みに

ライト / ダーク / セピア（既定は「自動」で、システムの設定に合わせてライトかダークになります）に加えて、背景色・文字色・リンク色を選んで自分だけのテーマを作れます。

文字サイズ（12〜32px）、行間、ページの幅（本の形 / ウィンドウの幅）、余白（0px まで）、見開きの中央の余白（0px まで）、文字間、ルビの表示・非表示、フォント、見開き / 1 ページ表示も選べます。設定は次回の起動時に復元されます。

<details>
<summary>表示設定とフォントの詳細</summary>

**Aa** のパネルの先頭の「保存した表示」で、今の書体・文字サイズ・行間・文字間・余白・見開きの中央の余白・ページの幅・見開き / 1 ページ・ルビの表示に名前を付けて保存でき（20 件まで）、一覧から 1 回押すだけで切り替えられます（たとえば「小説」は明朝・見開き・狭い余白、「技術書」はゴシック・1 ページ・広い行間）。名前の変更・今の表示での上書き・削除（確認つき）もできます。テーマと、本ごとに覚える縦書き・横書き・見開きのずれは含みません。

- ウィンドウが低くて本の形では細すぎるときは（400x300 など）、ページの幅を自動で 360px まで（ウィンドウの幅を超えずに）広げます。
- ページの幅をウィンドウの幅にしても、横書きは 1 行 40 字ほどまでです。
- 見開きの中央の余白を 0px にすると、縦書きは見開き全体を 1 ページとして続けて組みます。横書きは行がつながって見えないよう、少なくとも 2 字分空けます。
- 表示の既定は見開きで、2 ページを並べるのは横長で十分に広いウィンドウのときだけです。

これらはツールバーの **Aa**（表示）のパネルにまとまっています。パネルはページを暗くせずに開くので、本文を見比べながら決められます。

フォントは読書 UD明朝（既定）・読書 UDゴシック・[倫明朝](https://rinmincho.pages.dev/)に加えて、**この端末にインストールされているフォントから好きなものを選べます**。選んだ端末のフォントは、ほかのフォントに切り替えても覚えていて、タイルを押せばすぐに戻せます。読書 UD明朝・読書 UDゴシックと倫明朝はアプリに同梱しているので、どの端末でも同じ字形で読めます。

[読書 UD明朝・読書 UDゴシック](https://github.com/hayatedayon/dokusho-ud-fonts)は、モリサワの BIZ UD明朝・BIZ UDゴシックを元に、欧字だけを同じデザインのプロポーショナルな BIZ UDP の字にした、本を読むためのフォントです。仮名と約物は全角のマス目に並び、欧字は字幅に応じて組まれます。

</details>

### ⌨️ キーボードで快適に

矢印キー、<kbd>Space</kbd>・<kbd>PageUp</kbd>・<kbd>PageDown</kbd>、Vim 配列（`hjkl`・`gg`・`G`）、画面端のクリック、タッチ画面のスワイプでページを送れます。

- `b` でしおり、`m` でメモ、<kbd>Backspace</kbd> で直前の位置への移動、<kbd>Ctrl</kbd>+<kbd>F</kbd> で本文の検索ができます。`f` で今のページのリンクと注の番号をキーだけで選んで開け、`?` で操作の一覧を開けます。
- 目次（読んでいる章に印が付きます）、位置スライダー（章の残りページと読み終えるまでの目安つき）、フルスクリーン表示も備えています。読んでいる間はツールバーのボタンが隠れ、マウスを動かすと戻ります。本文の下の余白には、今の章と残りページ、本全体での位置（%）がいつも出ています（余白を 20px 未満にしたときと、挿絵だけのページ・コミックでは出ません）。
  <kbd>F11</kbd> でフルスクリーンを切り替えられ、パネルやダイアログなどを閉じていれば <kbd>Esc</kbd> で解除できます。
  通常のフルスクリーンでは、読書領域が画面全体に広がり、ツールバーは本文の上に重なって表示されます。
  OS の「コントラストを高く」を有効にすると、フルスクリーンでもツールバーの下に本文を表示します。

### 🖍️ マーカーと読書メモ

本文をマウスでなぞると、4 色のマーカーを引いたり、コピーしたりできます。マーカーとしおりにはメモを添えられ、サイドバーから一覧で読み返せます。しおり・メモ・マーカーはまとめて Markdown に書き出せます。書いたものは、ほかの本をたくさん読んでも消えず、本のファイルを移動しても付いていきます。

同じ本の読了は、日ごとに 1 回まで記録します。

### 📚 コミック (CBZ) も

画像を ZIP にまとめたコミック（`.cbz`）も開けます。ページは右から左へめくり、横長のウィンドウでは見開きで表示します。`ComicInfo.xml` があれば題名・著者・綴じ方向を読み取ります。

コミックとして開いた ZIP・CBZ のページ送りは、<kbd>d</kbd> キーか **Aa**（表示）の「ページをめくる方向」で切り替えられます。本ごとに選んだ方向は、次に開いたときも使います。

### 🔒 プライバシーを守る

アプリはネットワーク通信を行いません。更新確認や利用統計の送信はなく、本文の JavaScript も実行しません。

### 🖥️ Windows・macOS・Linux

Windows・macOS・Linux 向けのインストーラを配布しています。Hayate Reader に関連付けた EPUB・CBZ は、ダブルクリックで開けます。ウィンドウは前回閉じたときの大きさと位置で開きます。画面は日本語と英語に対応しています。

同期に使うフォルダを選ぶと、アプリはそこに記録を書き、利用中の同期サービスがほかの端末にコピーします。Hayate 専用の同期サーバーはありません。同期の対象は読書位置・しおり・メモ・マーカーなどです。

### 対応フォーマット

<details>
<summary>形式ごとの条件を表示</summary>

| 形式 | 対応 |
| --- | :---: |
| コピー保護（DRM）のない EPUB 3（Navigation Document） | ✅ |
| コピー保護（DRM）のない EPUB 2（NCX 目次） | ✅ |
| リフロー型 / 固定レイアウト（pre-paginated） | ✅ |
| 縦書き（vertical-rl）・右綴じ | ✅ |
| 縦書きと横書きの切り替え（固定レイアウトとコミックを除く） | ✅ |
| テキスト（`.txt`、または `.txt` が 1 つの `.zip`。青空文庫の凡例や底本の記載がなくても可。Shift_JIS / UTF-8 / UTF-16） | ✅ |
| コミック（`.cbz`、または画像を入れた `.zip`。説明の `.txt` があれば画像 10 枚以上、どれも青空文庫形式ではないもの。JPEG / PNG / WebP / GIF） | ✅ |
| DRM 付き EPUB | ❌ |
| PDF、`.azw`・`.mobi`、`.cbr`（RAR） | ❌ |

</details>

## 🛠️ 開発

ソースからのビルド、開発手順、アプリの構成、CI の検査項目、紹介ページ（`site/`）の作り方は [CONTRIBUTING.md](CONTRIBUTING.md) にまとめています。

## 🤝 コントリビューション

不具合の報告や機能の要望は、[Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose) のテンプレートからお寄せください。
macOS での動作結果や、表示が崩れる EPUB の情報も歓迎します。

コード変更のプルリクエストは、コラボレーターからのみ受け付けています。
詳しくは [CONTRIBUTING.md](CONTRIBUTING.md) をご覧ください。

## 🧩 Hayate シリーズ

| | アプリ | できること |
| :---: | --- | --- |
| <img src="src-tauri/icons/128x128.png" width="40" alt=""> | **Hayate Reader**（このリポジトリ） | 縦書き対応の EPUB・コミックリーダー。本を読む |
| <img src="https://raw.githubusercontent.com/hayatedayon/hayate-library/main/icons/128x128.png" width="40" alt=""> | **[Hayate Library](https://github.com/hayatedayon/hayate-library)** | 電子書籍のライブラリや本のフォルダの本棚。本を探して、お使いのリーダーで開く |

## 📄 ライセンス

ソースコードは [MIT ライセンス](LICENSE)で提供しています（© hayatedayon）。

アプリの名称・ロゴ・アイコンは、MIT ライセンスの対象外です。
機能や見た目を変えた版を配布するとき、公式の名称やアイコンを使う許可がない場合は、名称・アイコン・アプリの識別子を変えてください。
詳しい条件は、インストーラと Portable 版にも同梱している [TRADEMARKS.md](TRADEMARKS.md) にあります。

<details>
<summary>同梱ソフトウェアとライセンス</summary>

主な依存ライブラリの [Tauri](https://github.com/tauri-apps/tauri)、[Preact](https://github.com/preactjs/preact)、[zip](https://github.com/zip-rs/zip2)、[quick-xml](https://github.com/tafia/quick-xml)、[rayon](https://github.com/rayon-rs/rayon)、[serde](https://github.com/serde-rs/serde) は、MIT または Apache-2.0 ライセンスで配布されています。

同梱ソフトウェアの著作権表示とライセンス条文は、[THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) またはアプリの「ライセンス」画面で確認できます。
このファイルはインストーラと Portable 版に同梱しています。
配布形式ごとのファイルの場所は次のとおりです。

- Windows：アプリのインストール先
- macOS：`Hayate Reader.app/Contents/Resources`
- Linux（deb・rpm）：`/usr/lib/Hayate Reader`
- Portable 版：実行ファイルと同じフォルダ

Linux の AppImage には WebKitGTK などのシステムライブラリが含まれ、ライセンスは AppImage 内とリリースの `BUNDLED_LIBRARIES.txt` に、ソースコードはリリースの `*_linux-x64-appimage-sources.tar` にあります。

</details>

このページに記載した OS やソフトウェアの名称は、それぞれの権利者の商標または登録商標です。
