# コントリビューションガイド / Contributing

Hayate Reader に関心を持っていただき、ありがとうございます。**不具合の報告と機能の要望を歓迎します。** 日本語・英語のどちらでも構いません。

コードの変更（Pull Request）は、コラボレーターからのみ受け付けています。コラボレーター以外からの Pull Request は、内容にかかわらずクローズします。直し方の案や翻訳の申し出は、Issue に書いてください。

Thank you for your interest in Hayate Reader! **Bug reports and feature requests are welcome.** Japanese or English is fine.

Code changes (pull requests) are accepted from collaborators only; pull requests from anyone else are closed regardless of their content. If you have an idea for a fix or would like to offer a translation, please describe it in an issue.

「開発環境」から先の節は、コラボレーター向けの手順です（ソースからビルドするときにも使えます）。 / The sections from Development setup on are for collaborators, and for building from source.

- [バグ報告・機能要望 / Bugs and feature requests](#バグ報告機能要望--bugs-and-feature-requests)
- [開発環境 / Development setup](#開発環境--development-setup)
- [チェック / Checks](#チェック--checks)
- [アーキテクチャ / Architecture](#アーキテクチャ--architecture)
- [CI](#ci)
- [翻訳 / Translations](#翻訳--translations)
- [Pull Request](#pull-request)
- [リリース / Releases](#リリース--releases)
- [ライセンス / License](#ライセンス--license)

## バグ報告・機能要望 / Bugs and feature requests

[Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose) のテンプレートから作成してください。表示崩れを報告する場合は、再現する EPUB か、本の作り（縦書きか、固定レイアウトか、制作ツールなど）を書いてください。Issue に添付したファイルは誰でも見られるので、添付できるのはパブリックドメインの作品や自分で作った本など、公開してよいものだけです。購入した本は添付しないでください。

Use the templates under [Issues](https://github.com/hayatedayon/hayate-reader/issues/new/choose). For rendering problems, include an EPUB that reproduces it, or describe how the book is built (vertical text, fixed layout, authoring tool). Files attached to an issue are public, so attach only books that may be shared, such as public-domain works or books you made yourself. Please do not attach books you bought.

脆弱性は公開 Issue ではなく、[SECURITY.md](SECURITY.md) の手順で報告してください。
Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not as public issues.

## 開発環境 / Development setup

| ツール / Tool | バージョン / Version |
| --- | --- |
| Node.js | 26 以上 / or later（`.node-version` も 26） |
| Rust | 1.96 以上 / or later |
| OS の依存パッケージ / System packages | [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) |

```sh
# Debian / Ubuntu
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
  libayatana-appindicator3-dev libxdo-dev libssl-dev \
  build-essential file patchelf xdg-utils

git clone https://github.com/hayatedayon/hayate-reader.git
cd hayate-reader
npm install
npm run tauri:dev
```

## チェック / Checks

CI と同じチェックは、次のコマンドでまとめて実行できます。
Run the same checks as CI with:

```sh
npm run check
```

| コマンド / Command | 内容 / What it does |
| --- | --- |
| `npm run lint` | ESLint（`no-unsanitized` を含む） / ESLint, including `no-unsanitized` |
| `npm test` | Vitest のユニットテスト / Vitest unit tests |
| `npm run test:agent` | インスペクタの命令を終えてから接続を閉じる単体テスト（check に含む） / Inspector lifecycle tests (included in check) |
| `npm run test:coverage` | カバレッジ付きのテスト（`coverage/` に出力） / Tests with a coverage report in `coverage/` |
| `npm run build` | 型チェックとフロントエンドのビルド / Type-check and build the frontend |
| `npm run lint:rust` | `cargo fmt --check` と `cargo clippy -D warnings` |
| `npm run test:rust` | Rust のユニットテスト / Rust unit tests |
| `npm run shared-format:check` | Hayate Library と共有するファイルの見本（`shared-format/`）が、隣にある Hayate Library のリポジトリのものと同じかを確かめる（無ければ飛ばす） / Checks that the shared file samples in `shared-format/` match the ones in a sibling checkout of Hayate Library (skipped when there is none) |
| `npm run secrets` | [betterleaks](https://github.com/betterleaks/betterleaks) で、全履歴（すべてのブランチ・タグ）とコミット前の変更に秘密情報が無いかを調べる。道具が無ければ入手のしかたを案内して止まる（`check` には `--optional` で入れてあり、無ければ飛ばす） / Scans the whole history (every branch and tag) and the uncommitted changes for secrets with betterleaks. Without the tool it explains how to get it and stops (`check` runs it with `--optional` and skips it when the tool is missing) |
| `npm run lint:workflows` | [actionlint](https://github.com/rhysd/actionlint)（shellcheck つき）と [zizmor](https://github.com/zizmorcore/zizmor) でワークフローを検査する（`GH_TOKEN` があれば、固定したコミットが本物かなども GitHub に問い合わせる） / Lints the workflows with actionlint (with shellcheck) and zizmor (with `GH_TOKEN`, zizmor also asks GitHub whether pinned commits are genuine) |
| `npm run sbom` | リリースと同じ SBOM（部品表）をプラットフォームごとに `sbom/` に作り、validate と中身の確認までする / Builds the release SBOMs for every platform into `sbom/`, validates them and checks their contents |
| `npm run test:e2e` | 開発版を起動して画面を通しで操作するテスト（Linux か Windows のデスクトップが必要。CI では Linux の仮想ディスプレイ（Xvfb）と Windows（64 bit と 32 bit）で動かす） / End-to-end tests that launch the dev build and drive it (a Linux or Windows desktop; CI runs them on Linux under Xvfb and on Windows, 64-bit and 32-bit) |
| `npm run deps:update` | 依存を範囲内で更新し、ライセンスを作り直して `npm run check` まで行う（[依存の更新](#依存の更新--updating-dependencies)） / Updates dependencies within their ranges, regenerates the licenses and runs `npm run check` ([Updating dependencies](#依存の更新--updating-dependencies)) |
| `npm run tauri:build` | インストーラの作成 / Build installers |

Rust のテストと clippy は Tauri をリンクするため、先に `npm run build` で `dist/` を作っておく必要があります（`npm run check` は順番に実行します）。

The Rust tests and clippy link Tauri, which needs `dist/` from `npm run build` first; `npm run check` runs them in that order.

インストーラは `src-tauri/target/release/bundle/` にできます。Linux で作るバンドルの種類は `--bundles` で選べます（例: `npm run tauri:build -- --bundles deb rpm`）。

The installers are written to `src-tauri/target/release/bundle/`. On Linux, pick which bundles to produce with `--bundles` (for example `npm run tauri:build -- --bundles deb rpm`).

依存ライブラリのライセンスと脆弱性は [cargo-deny](https://github.com/EmbarkStudios/cargo-deny) で確認しています。
Dependency licenses and advisories are checked with cargo-deny:

```sh
cargo deny --manifest-path src-tauri/Cargo.toml check
```

インストーラには、依存ライブラリの著作権表示とライセンス条文をまとめた `THIRD_PARTY_LICENSES.txt` を同梱しています。依存を足す・外す・更新したら作り直してコミットしてください（CI の **Third-party licenses** が、依存と合っているかを確かめます）。ライセンスのファイルを含まずに公開されているクレートがあると失敗するので、そのときはリポジトリから条文を `scripts/licenses/vendored/` に取ってきて、`scripts/licenses/generate.js` に書き足します。

The installers ship `THIRD_PARTY_LICENSES.txt`, the copyright notices and license texts of the dependencies. After adding, removing or updating a dependency, regenerate it and commit the result (the **Third-party licenses** CI job checks that it matches). If a crate was published without its license file, the script fails; copy the text from the crate's repository into `scripts/licenses/vendored/` and list it in `scripts/licenses/generate.js`.

```sh
npm run licenses
```

### 起動したアプリを外から操作する / Driving the running app

`scripts/agent/app.js` は、webview のリモートデバッグ（Linux は WebKitGTK のインスペクタ、Windows は WebView2 の DevTools Protocol）を有効にして開発版を起動し、本を開く・JS を評価する・クリックする・スクリーンショットを撮るといった操作を外から行う道具です（Linux と Windows）。主にコーディングエージェントが動作確認に使いますが、手で使うこともできます。データは `.agent-run/` に分かれるので、普段の設定や読書位置には触れません。使い方は [AGENTS.md](AGENTS.md#動作確認アプリを動かして確かめる) と `node scripts/agent/app.js help` を参照してください。

`scripts/agent/app.js` launches the dev build with the webview's debugging endpoint open (WebKitGTK's inspector on Linux, WebView2's DevTools Protocol on Windows) and lets you open books, evaluate JS, click, and take screenshots from outside (Linux and Windows). It is mainly for coding agents but works by hand too. Its data lives in `.agent-run/`, away from your own settings and reading positions. See [AGENTS.md](AGENTS.md#動作確認アプリを動かして確かめる) and `node scripts/agent/app.js help`.

```sh
node scripts/agent/app.js start --book vertical   # 縦書きの見本を開いて起動 / start with the vertical sample open
node scripts/agent/app.js screenshot
node scripts/agent/app.js stop
```

README のスクリーンショット（`docs/*.png`）は、`npm run screenshots` で撮り直せます。パブリックドメインの作品の冒頭を EPUB にして開発版で開き、決まった大きさのウィンドウで撮ります。画面を変えたときは撮り直し、差分を見てからコミットしてください。

The README screenshots (`docs/*.png`) are retaken with `npm run screenshots`: it writes the openings of public-domain works as EPUBs, opens them in the dev build, and captures a fixed-size window. Retake them when the UI changes, and look at the diff before committing.

## アーキテクチャ / Architecture

```mermaid
flowchart LR
  file["EPUB・CBZ・青空文庫<br/>EPUB, CBZ, Aozora Bunko"] --> epub
  subgraph rust["Rust（src-tauri）"]
    epub["book.rs → epub/・comic/・aozora/<br/>展開・解析 / unpack and parse"] --> html["スタイルを埋め込んだ章の HTML<br/>chapter HTML with inlined styles"]
    epub --> res["resources.rs<br/>book-resource プロトコル / protocol"]
  end
  subgraph ui["Preact + TypeScript（src）"]
    hook["reader/ + useEpub.ts<br/>章の読み込み・ページ分割・先読み<br/>chapter loading, pagination, pre-rendering"] --> frame["sandbox iframe<br/>JavaScript 無効・外部通信なし<br/>no JavaScript, no network"]
  end
  html -- "Tauri コマンド / command" --> hook
  res -- "画像 / pictures" --> frame
```

| パス / Path | 役割 / Role |
| --- | --- |
| `src-tauri/src/epub/` | EPUB の展開・解析、HTML の組み立て（OCF・OPF・目次・本文の層ごとにモジュール） / Unpacking and parsing the EPUB, assembling HTML (one module per layer: OCF, OPF, navigation, content) |
| `src-tauri/src/comic/`・`src-tauri/src/aozora/` | コミック（CBZ）と青空文庫のテキストを、EPUB と同じ形（章の HTML）にする / Turning comic archives (CBZ) and Aozora Bunko texts into the same shape an EPUB takes (chapter HTML) |
| `src-tauri/src/reading_state.rs`・`annotations.rs` | Hayate Library と共有する読書位置と、しおり・メモ・マーカーのファイル（移動した本は `book_record.rs` と `fingerprint.rs` で見つける） / The reading positions and the bookmarks, notes and highlights shared with Hayate Library (a moved book is found by `book_record.rs` and `fingerprint.rs`) |
| `src-tauri/src/lib.rs` | フロントエンドへ公開する Tauri コマンド、OS から渡されるファイルの受け取り / Tauri commands exposed to the frontend, and files handed over by the OS |
| `src/reader/` | 描画の仕組み（章の HTML の組み立て、ページ分割、iframe、縦書きの判定、文字の選択とマーカーの描画） / The rendering engine: chapter HTML, pagination, iframes, writing-mode detection, selecting text and painting highlights |
| `src/hooks/useEpub.ts` | 全体の進行役。表示中のビューと先読み（ビューを出すのは `useChapterDisplay.ts`、本を開く・閉じるのは `useBookSession.ts`、描き直しは `useRelayout.ts`、移動は `useNavigation.ts`、しおりとマーカーは `useBookmarks.ts`・`useHighlights.ts`） / The orchestrator: the visible view and the pre-rendered ones (showing a view is `useChapterDisplay.ts`; opening and closing a book is `useBookSession.ts`; re-rendering is `useRelayout.ts`; moving is `useNavigation.ts`; bookmarks and highlights are `useBookmarks.ts` and `useHighlights.ts`) |
| `src/hooks/useTheme.ts` | 表示設定・フォント・カスタムテーマの管理と保存（同梱したフォントは `src/theme/bundledFonts.ts`） / Display settings, fonts and custom themes, and their persistence (bundled fonts in `src/theme/bundledFonts.ts`) |
| `src/theme/colors.ts` | カスタムテーマの色の検証と、画面全体の配色の計算 / Validating custom theme colors and deriving the app palette |
| `src/i18n/` | 表示言語の判定と、言語ごとの文言（`messages/`） / Language detection and the strings for each language (`messages/`) |

モジュールごとの詳しい役割と、守るべき決まりは [AGENTS.md](AGENTS.md) にあります。
A module-by-module map and the rules the code relies on are in [AGENTS.md](AGENTS.md).

## CI

Pull Request と `main` への push で、GitHub Actions が次のチェックを行います。文書だけを変えた Pull Request では、ビルドとテストを省きます。
Every pull request and every push to `main` runs these checks on GitHub Actions. Pull requests that only touch documentation skip the builds and tests.

| ジョブ / Job | 内容 / What it does |
| --- | --- |
| **Frontend** | ESLint、型チェックとビルド、Vitest（カバレッジ付き） / ESLint, type-check and build, Vitest with coverage |
| **Rust** | rustfmt、`clippy -D warnings`、`cargo test` を Windows（64bit・32bit）・macOS・Linux で実行。通ったら、開発版を起動して縦書き・横書き・固定レイアウト・青空文庫・コミックの見本を通しで操作する End-to-end テストも実行（Windows（64bit・32bit）・Linux。Linux は仮想ディスプレイ（Xvfb）） / rustfmt, `clippy -D warnings`, and `cargo test` on Windows (64-bit and 32-bit), macOS and Linux. When they pass, end-to-end tests launch the dev build and drive it through vertical, horizontal, fixed-layout, Aozora Bunko and comic samples (Windows 64-bit and 32-bit, and Linux on a virtual display, Xvfb) |
| **Minimum Rust version** | `rust-version`（1.96）でビルドできることを確認 / Confirms the crate builds with its `rust-version` (1.96) |
| **Dependencies** | [cargo-deny](https://github.com/EmbarkStudios/cargo-deny) で脆弱性・ライセンス・取得元を検査、Pull Request の依存差分をレビュー / cargo-deny for advisories, licenses and sources, plus dependency review on pull requests |
| **Third-party licenses** | `THIRD_PARTY_LICENSES.txt` が `Cargo.lock`・`package-lock.json` の依存と合っているかを確認 / Checks that `THIRD_PARTY_LICENSES.txt` matches the dependencies in `Cargo.lock` and `package-lock.json` |
| **Secret scan** | betterleaks で全履歴とコミット前の変更を検査（push・Pull Request・週 1 回）。文書だけの変更にも動かす / betterleaks over the whole history and the uncommitted changes (push, pull request and weekly); it also runs for documentation-only changes |
| **Pages** | `main` の `site/` の変更で、紹介のページを GitHub Pages に出す。リポジトリが非公開の間は、ジョブを飛ばして何もしない / Publishes the project page (`site/`) to GitHub Pages when it changes on `main`. While the repository is private, the jobs are skipped and nothing happens |
| **Workflow lint** | actionlint と zizmor でワークフローを検査 / actionlint and zizmor over the workflows |
| **Landing page series** | 紹介ページのシリーズの欄が、`scripts/landing/shared/` の写しのとおりかを検査 / checks that the series section of the project page matches the copy in `scripts/landing/shared/` |
| **Dependabot auto-merge** | Dependabot の PR のうち minor と patch だけ（名前が `-review` で終わる確認用のグループを除く）に自動マージを有効にする。マージは `CI success` が通ってから。チェックアウトしないので、更新したパッケージのコードは動かさない / Enables auto-merge only for the minor and patch updates in Dependabot's pull requests (not for the groups whose name ends with `-review`, which are for review); the merge waits for `CI success`. It does not check out the code, so updated packages' code never runs there |
| **Release** | `v*` タグで CI を再実行し、5 ターゲットをビルド。インストーラと Portable 版（Windows / Linux）を、`SHA256SUMS.txt`・署名付きの build provenance・SBOM（とその証明）を添えて公開（[リリース / Releases](#リリース--releases)） / On a `v*` tag: reruns CI, builds all five targets, and publishes the installers plus the portable Windows and Linux builds, with `SHA256SUMS.txt` and signed build provenance |

Release のビルドと Release が呼び出す CI では、配布物と公開前の検査を守るために依存やビルドのキャッシュを使いません。単独で実行する CI では従来どおりキャッシュを使います。
The Release builds and the CI jobs called by Release disable dependency and build caches to protect the distributed files and the checks before publication. Standalone CI continues to use its caches.

GitHub Actions は commit SHA で固定し、Dependabot が毎週更新を提案します。minor と patch の更新は、CI が通ると自動でマージされます（npm・Cargo・GitHub Actions。メジャー更新は確認の要るプルリクエストとして届き、自動ではマージされません。[依存の更新](#依存の更新--updating-dependencies)）。
GitHub Actions are pinned by commit SHA, and Dependabot proposes updates weekly. Minor and patch updates are merged automatically once CI passes (npm, Cargo, GitHub Actions; major updates arrive as pull requests for review and are not merged automatically, see [Updating dependencies](#依存の更新--updating-dependencies)).

## 供給網の検査と SBOM / Supply-chain checks and the SBOM

秘密情報の検査・ワークフローの検査・SBOM の道具は npm の依存ではなく、**公式の GitHub のリリースの実行ファイル**です。版と SHA-256 は [`scripts/tools/tools.json`](scripts/tools/tools.json) にあり、CI も手元も同じ版を使います（betterleaks v1.10.0・actionlint v1.7.12・shellcheck v0.11.0・zizmor v1.32.0・cargo-cyclonedx 0.5.10・cyclonedx-cli v0.33.1）。第三者の GitHub Action は使いません。
The secret scanner, the workflow linters and the SBOM tools are not npm dependencies: they are the executables from each tool's official GitHub release. Versions and SHA-256 sums are in [`scripts/tools/tools.json`](scripts/tools/tools.json), and CI and your machine use the same ones (betterleaks v1.10.0, actionlint v1.7.12, shellcheck v0.11.0, zizmor v1.32.0, cargo-cyclonedx 0.5.10, cyclonedx-cli v0.33.1). No third-party GitHub Action is used.

```sh
node scripts/tools/install.js betterleaks actionlint shellcheck zizmor cargo-cyclonedx cyclonedx   # 公式のリリースを取り、SHA-256 を照合して .tools/bin/ に置く / downloads from the official releases, checks the SHA-256 and writes to .tools/bin/
npm run secrets
npm run lint:workflows        # GH_TOKEN=$(gh auth token) npm run lint:workflows で GitHub への問い合わせも / add GH_TOKEN for the checks that ask GitHub
npm run sbom                  # 結果は sbom/ (Git には入れない) / output goes to sbom/ (not committed)
```

道具は `.tools/bin/`・環境変数 `HAYATE_TOOLS_DIR`・`PATH` の順に探します。版が違うものは使わず、入手と照合のしかたを案内して止まります。上げるときは、`tools.json` の版・資産の名前・SHA-256 を一緒に直します（公式の `checksums` か、リリースの資産の digest と照合します）。
The tools are looked up in `.tools/bin/`, `HAYATE_TOOLS_DIR` and `PATH`, in that order. A tool of another version is not used: the script explains how to get and verify the right one and stops. To upgrade, change the version, asset name and SHA-256 in `tools.json` together (check them against the official `checksums` or the release asset digests).

- **秘密情報**: 設定は [`.betterleaks.toml`](.betterleaks.toml)。許可リストには、秘密情報ではないと確かめたものだけを、理由つきで足します。見つけたら、消したり履歴を書き換えたりする前に場所と種類を確かめ、本物なら失効させます（値は報告に書きません）。 / **Secrets**: configured in [`.betterleaks.toml`](.betterleaks.toml). Add to the allowlist only what you have confirmed is not a secret, with the reason. If something is found, identify its place and kind before touching it, and revoke it if it is real (never write the value into a report).
- **ワークフロー**: 直さない検出は [`.github/zizmor.yml`](.github/zizmor.yml) に理由を書いて除外します。GitHub Actions は commit SHA で固定します。 / **Workflows**: findings that are deliberately not fixed are excluded in [`.github/zizmor.yml`](.github/zizmor.yml) with the reason. GitHub Actions are pinned to commit SHAs.
- **SBOM**: Rust のクレート・画面の npm パッケージ（`npm sbom --omit dev`）・同梱のフォント（読書 UD・倫明朝）を、プラットフォームごとに CycloneDX 1.6 の JSON にします（`<アプリ>-<版>-<platform>.cdx.json`）。cargo-cyclonedx で作り、cyclonedx-cli の `merge` で 1 つにまとめ、`validate` にかけ、`cargo tree` で求めた実際にビルドする依存と突き合わせて、開発用の依存・ほかの OS だけの依存が入っていないことを確かめます。`THIRD_PARTY_LICENSES.txt` との食い違いは知らせます。 / **SBOM**: one CycloneDX 1.6 JSON per platform (`<app>-<version>-<platform>.cdx.json`) with the Rust crates, the npm packages of the user interface (`npm sbom --omit dev`) and the bundled fonts (Dokusho UD, RinMincho). It is built with cargo-cyclonedx, merged with cyclonedx-cli's `merge`, run through `validate`, and compared with the dependencies `cargo tree` says are actually built, so that development-only and other-OS-only dependencies are not in it. Differences from `THIRD_PARTY_LICENSES.txt` are reported.
- **証明**: リリースのワークフローが、プラットフォームごとの SBOM をそのプラットフォームの成果物に結び付けて [`actions/attest`](https://github.com/actions/attest) で証明します（`id-token`・`attestations` の権限は `attest-sbom` ジョブだけ）。確かめ方は [SECURITY.md](SECURITY.md#検証済みのリリース--verifying-releases)。 / **Attestation**: the release workflow attests each platform's SBOM for that platform's files with [`actions/attest`](https://github.com/actions/attest) (only the `attest-sbom` job has `id-token` and `attestations`). See [SECURITY.md](SECURITY.md#検証済みのリリース--verifying-releases) for how to verify.

## 依存の更新 / Updating dependencies

依存は、Dependabot が毎週開くプルリクエストの自動マージと、手元での更新の 2 つの方法で更新します。
Dependencies are updated in one of two ways: the pull requests Dependabot opens every week, which are merged automatically, or a local update.

**Dependabot** は、毎週月曜の 9 時（JST）に、npm・Cargo（`/src-tauri`）・GitHub Actions のそれぞれについて、minor と patch の更新を 1 つのプルリクエストにまとめて開きます（公開前の間、非公開のリポジトリでは CI を動かさず、Dependabot も今の依存を見られないので、下の手元の更新を使います）。メジャー更新は、同じ種類ごとに、名前が `-review` で終わるグループ（`npm-major-review` など）の 1 つのプルリクエストにまとめて開き、自動ではマージしません。メジャー更新ごとにプルリクエストが立つと、そのたびに CI が Windows・macOS を含めてまるごと動くためです。
Every Monday at 09:00 JST Dependabot opens one pull request per ecosystem (npm, Cargo in `/src-tauri`, GitHub Actions) that groups the minor and patch updates (while the repository is private, CI does not run and Dependabot cannot see the current dependencies, so use the local update below). Major updates are opened as one pull request per kind of dependency, in a group whose name ends with `-review` (such as `npm-major-review`), and are not merged automatically: a pull request per major update would run the whole CI, Windows and macOS included, each time.

1. **Dependabot のプルリクエストは、自動でマージされる。** minor と patch の更新は、`CI success`（E2E を含む）が通ると、**Dependabot auto-merge** が有効にした自動マージで `main` に入ります。落ちたプルリクエストは自動ではマージされません。CI の **Third-party licenses** が落ちたら、依存の組が変わって `THIRD_PARTY_LICENSES.txt` が古くなっています（Dependabot は作り直さないので、パッケージが増えた・減った・ライセンスが変わった週に起きます）。ジョブの要約に足りないパッケージが出ます。そのブランチで作り直して push すると、CI が通った時点で自動マージが進みます。それ以外の失敗は、人が原因を調べます。 / **Dependabot pull requests are merged automatically.** Once `CI success` (including the E2E tests) passes, the auto-merge enabled by **Dependabot auto-merge** brings the minor and patch updates into `main`. A pull request whose CI fails is not merged automatically. If **Third-party licenses** fails, the set of dependencies changed and `THIRD_PARTY_LICENSES.txt` is stale (Dependabot does not regenerate it; this happens in weeks when packages are added, removed or change license). The job summary lists what is missing. Regenerate it on that branch and push, and the auto-merge proceeds once CI passes. Investigate any other failure by hand:

   ```sh
   gh pr checkout <number>
   npm ci && npm run licenses
   git add THIRD_PARTY_LICENSES.txt && git commit -m "chore: THIRD_PARTY_LICENSES.txt を作り直す" && git push
   ```

   このチェックは、書き込みの権限を持たない（Dependabot が起こすワークフローのトークンは読み取りだけです）ので、自動では直しません。更新したパッケージのコードが動く場所に、書き込みの権限を渡さないためです。人が push すれば、CI が最初からやり直されます。自動マージを有効にするジョブは書き込みの権限を持ちますが、チェックアウトせず、コミットのメッセージを API で読むだけで、パッケージのコードは動かしません。 / The check has no write access (a workflow started by Dependabot gets a read-only token) and does not fix the file itself, so no write permission is ever handed to a place where freshly updated packages' code runs. Your push reruns CI. The job that enables auto-merge does have write access, but it does not check out the code and only reads the commit messages through the API, so no package code runs in it.

2. **手元で更新する。** CI の枠が無いときや、公開前はこちらを使います。 / **Updating locally**, for when there are no CI minutes and before the repositories are public:

   ```sh
   npm run deps:update              # --no-check で、最後の npm run check を飛ばす / skip the final npm run check
   ```

   `npm update --save`（範囲の中で最新にし、`package.json` の下限も上げる）、`cargo update`（`Cargo.lock`）、`npm run licenses`、`npm run check` の順に動かし、最後に次を表示します（失敗しても止まらず、確かめられなかったものはそう書きます）。 / It runs `npm update --save`, `cargo update`, `npm run licenses` and `npm run check`, then prints:
   - 範囲の外にある新しい版（`npm outdated`、`cargo update --dry-run` の `available`）。メジャー更新です / newer versions outside the ranges, that is, the major updates (`npm outdated` and the `available` lines of `cargo update --dry-run`)
   - `npm audit` と `cargo deny check` の結果 / the results of `npm audit` and `cargo deny check`
   - 同梱の読書 UD（`scripts/fonts/dokusho-ud.json`）より新しいリリースがあれば、更新の手順（`node scripts/fonts/dokusho-ud.js <tag>`）。GitHub に繋がらなければ「確かめられなかった」と出ます / when a newer Dokusho UD release exists, how to update it (`node scripts/fonts/dokusho-ud.js <tag>`); if GitHub cannot be reached it says so

   結果は 1 つのコミットにします（Tauri は npm と Rust の minor を揃える）。 / Commit the result as one commit (keep Tauri's npm and Rust minors aligned).

3. **メジャー更新は 1 つずつ。** Dependabot の `-review` のプルリクエストは、確認のために届くもので、マージしません。変更履歴を読んで、ここで 1 つずつ上げ、上げ終えたらプルリクエストを閉じます。上の一覧から、影響の小さいものから順に、1 つ上げるごとに別のコミットにします。 / **Major updates, one at a time.** The Dependabot pull request in a `-review` group is there for review and is not merged: read the changelogs, apply the updates here one at a time, and close the pull request when you are done. Take them from the list above, smallest impact first, one commit each:
   - 移行の手引きと CHANGELOG を読み（このアプリが使う機能に関わる破壊的変更だけでよい）、`npm install <package>@latest`（Rust は `Cargo.toml` の範囲を直して `cargo update -p <crate>`）で上げます。 / Read the migration guide and changelog (only the breaking changes that touch what the app uses), then install it (for Rust, edit the range in `Cargo.toml` and run `cargo update -p <crate>`).
   - `npm run licenses` と `npm run check` を通し、画面に関わるものは `npm run test:e2e` と見本のスクリーンショット（[AGENTS.md](AGENTS.md#動作確認アプリを動かして確かめる)）も確かめます。 / Run `npm run licenses` and `npm run check`; for anything that touches the UI also `npm run test:e2e` and the sample screenshots.
   - 直せない・直すのが大きすぎるときは、上げずに戻し、理由をコミットのメッセージに書きます。 / If it cannot be fixed cheaply, revert it and write the reason in the commit message.
   - `@types/node` は、`.node-version`（今は 26）と CI の Node に合う系統のままにします。 / Keep `@types/node` on the line that matches `.node-version` (26) and CI's Node.
   - TypeScript は、`tsc` を TypeScript 7（`@typescript/native`）に、`typescript` を TypeScript 6 の別名（`@typescript/typescript6`）にしています。7 には JS の API が無く、typescript-eslint が読めないためです。typescript-eslint が TypeScript 7 に対応したら、別名をやめて `typescript` を 7 にします。 / TypeScript is split: `tsc` is TypeScript 7 (`@typescript/native`) while `typescript` is an alias of TypeScript 6 (`@typescript/typescript6`), because 7 ships no JS API and typescript-eslint cannot load it. Drop the alias once typescript-eslint supports 7.

`rust-version`（Cargo.toml、CI の msrv ジョブ、README、CONTRIBUTING、AGENTS で揃える）は、更新に必要になったときだけ、必要な最小の値に上げます。
Raise `rust-version` (kept in step across `Cargo.toml`, the msrv job, the READMEs, CONTRIBUTING and AGENTS) only when an update needs it, and only to the smallest value that works.

## 翻訳 / Translations

新しい言語を希望する場合は、Issue でお知らせください。以下はコラボレーター向けの手順です。 / To ask for a new language, open an issue. The steps below are for collaborators.

画面の文言は `src/i18n/messages/` に言語ごとにまとめています。
UI strings live in `src/i18n/messages/`, one file per language.

1. `ja.ts` を `<言語コード>.ts`（例: `fr.ts`）にコピーして翻訳します。 / Copy `ja.ts` to `<code>.ts` (for example `fr.ts`) and translate it.
2. `src/i18n/core.ts` の `MESSAGES` に追加します。設定画面の言語の選択肢には自動で表示されます。 / Register it in `MESSAGES` in `src/i18n/core.ts`; it then appears in the language menu automatically.
3. 訳し漏れやキーの違いは、型チェック（`npm run build`）とテスト（`npm test`）で検出されます。 / Missing or extra keys fail the type check (`npm run build`) and the tests (`npm test`).

## Pull Request

Pull Request はコラボレーターからのみ受け付けています。コラボレーター以外からのものは、内容にかかわらずクローズします。新しい機能や大きな変更は、先に Issue で方針を決めてから始めます。 / Pull requests are accepted from collaborators only; others are closed regardless of their content. Settle the approach for new features and larger changes in an issue first.

1. `main` からブランチを作成します。 / Branch off `main`.
2. 変更に合わせてテストを追加・更新します。EPUB の解析は `src-tauri/src/epub/` の各モジュール、ページ分割や表示は `src/reader/*.test.ts` にテストがあります。 / Add or update tests: parsing is covered in the modules under `src-tauri/src/epub/`, pagination and rendering in `src/reader/*.test.ts`.
3. `npm run check` が通ることを確認します。 / Make sure `npm run check` passes.
4. 利用者に見える変更は、README（日本語・英語の両方）も更新します。 / Update both READMEs for user-visible changes.
5. コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) の形式（`feat:`・`fix:`・`docs:` など）でお願いします。 / Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …).

CI の `CI success` がすべてのチェックをまとめています。文書（README・CONTRIBUTING・AGENTS・SECURITY・`docs/`）だけを変えた Pull Request では、ビルドとテストを省きます。
The `CI success` check aggregates every job. Pull requests that only touch documentation (README, CONTRIBUTING, AGENTS, SECURITY, `docs/`) skip the builds and tests.

## 紹介のページ / Project page

`site/` は Hayate Reader の紹介のページ（日本語が `site/index.html`、英語が `site/en/index.html`）で、静的な HTML・CSS・画像だけです。`scripts/landing/build.py`（アプリごとの文言は `content.py`）が作り、生成した `site/` をコミットします。手で書き換えません。
`site/` is the project page for Hayate Reader (Japanese at `site/index.html`, English at `site/en/index.html`), made only of static HTML, CSS and images. `scripts/landing/build.py` (the wording is in `content.py`) generates it, and the generated `site/` is committed. Do not edit it by hand.

シリーズの欄（ページの上の行き来と、ページの最後のカード）は、hayate-shared リポジトリの `landing/` の写しが組みます。
写しは `scripts/landing/shared/` にあり、写した元のコミットを `SOURCE` に書いてあるので、手では直しません。
シリーズの一覧や印を変えるときは、hayate-shared の `main` で変えてから、そこで `python3 landing/sync.py put` に置き先として `scripts/landing/shared` を渡して写しと `SOURCE` を置き直し、`build.py` で `site/` を作り直します。
`python3 scripts/landing/check.py` は、写しが `SOURCE` の記録どおりであることと、`site/` のシリーズの欄が写しから組んだものと同じであることを確かめ、CI の **Landing page series** も同じ検査を動かします。
The series section (the row of links at the top of the page and the cards at the bottom) is built from a copy of `landing/` in the hayate-shared repository.
The copy is in `scripts/landing/shared/`, and `SOURCE` records the commit it was copied from, so do not edit it by hand.
To change the list of products or a mark, change it on `main` in hayate-shared, run `python3 landing/sync.py put` there with `scripts/landing/shared` as the destination to put the copy and `SOURCE` again, and regenerate `site/` with `build.py`.
`python3 scripts/landing/check.py` checks that the copy is as `SOURCE` records and that the series section in `site/` is the same as the one built from the copy, and **Landing page series** in CI runs the same check.

```sh
# ImageMagick の magick が要る (リポジトリの依存ではない)
python3 scripts/landing/build.py
```

- 文字は読書 UD で、字体のファイルは `site/` に置かず、dokusho-ud-fonts の GitHub Pages が配る、字ごとに分けた字体のファイル（以下、塊）を指す CSS を読み込みます。 / The page text is Dokusho UD; the font files are not kept in `site/`, and the page loads the CSS, served by the GitHub Pages of dokusho-ud-fonts, that points to font files split by character (hereafter "chunks").
- ページに出る字が増えたときは、dokusho-ud-fonts で塊を作るワークフロー `pages.yml` を動かして作り直すまで、増えた字のために余分な塊が読まれます。 / When the characters on the page increase, extra chunks are loaded for the new characters until `pages.yml`, the workflow in dokusho-ud-fonts that builds the chunks, is run to rebuild them.
- 字体の CSS が読めないときの表示は、代わりの字体です。 / When the font CSS cannot be loaded, the page is shown in a fallback font.
- リンクはすべて相対で、字体の CSS のほかに外から読むものは無いので、`/hayate-…/` のサブパスの下でも動きます。 / Every link is relative and nothing is loaded from outside except the font CSS, so the page works under the `/hayate-…/` subpath.
- スクリーンショットは `docs/` の PNG を WebP にして置きます。画面を変えて `npm run screenshots` で撮り直したら、`build.py` も動かします。 / Screenshots are the PNGs in `docs/`, converted to WebP. After retaking them with `npm run screenshots`, run `build.py` again.
- 確かめるには、`python3 -m http.server --bind 127.0.0.1` を `/hayate-reader/` のサブパスに見立てて置き、明・暗と 360px の幅で見ます。 / To check it, serve the folder under a `/hayate-reader/` subpath with `python3 -m http.server --bind 127.0.0.1` and look at it in light, dark and at 360px.
- [Pages ワークフロー](.github/workflows/pages.yml) は、`site/` をそのまま包んで GitHub Pages に出します。リポジトリが非公開の間は、どのジョブも飛ばされて何もしません。 / The [Pages workflow](.github/workflows/pages.yml) packages `site/` as is and deploys it. While the repository is private, every job is skipped.
- **公開するとき**: リポジトリを公開した後、Settings → Pages の Source を「GitHub Actions」にし、Actions の Pages を手動で 1 度動かします（以降は `site/` が `main` で変わるたびに動きます）。公開 URL は `https://hayatedayon.github.io/hayate-reader/` です。 / **When publishing**: after making the repository public, set Settings → Pages → Source to "GitHub Actions" and run the Pages workflow once by hand (after that it runs whenever `site/` changes on `main`). The public URL is `https://hayatedayon.github.io/hayate-reader/`.

## リリース / Releases

Hayate Reader と Hayate Library は、同じ日に同じ版を公開します。
公開前の確認と、メンテナーの確認を取ってマージ・タグ付けする手順は、[リリースの手順](docs/RELEASING.md) を参照してください。
ワークフローが作る本文は仮のもので、公開直後に tsuzuri で書いたリリースノートへ差し替えます。

Hayate Reader and Hayate Library release the same version on the same day. See the [release guide](docs/en/RELEASING.md) for pre-release checks and for getting the maintainer’s confirmation before merging and tagging. The workflow generates a temporary description, which is replaced with the release notes written with tsuzuri immediately after publication.

## ライセンス / License

コラボレーターによる変更は、このプロジェクトと同じ [MIT ライセンス](LICENSE)で提供されるものとします。名称とロゴ・アイコンは MIT ライセンスの対象外です（[TRADEMARKS.md](TRADEMARKS.md)）。

Changes contributed by collaborators are licensed under the project's [MIT License](LICENSE). The names, logos and icons are not covered by it (see [TRADEMARKS.md](TRADEMARKS.md)).
