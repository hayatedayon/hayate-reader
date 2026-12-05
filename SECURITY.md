# セキュリティポリシー / Security Policy

Hayate Reader と利用者の安全を守るためのご協力に感謝します。

Thank you for helping keep Hayate Reader and its users safe.

## サポート対象のバージョン / Supported versions

セキュリティ修正は最新のリリースに対して提供します。古いバージョンをお使いの場合は、最新版でも再現するかを確認してください。

Security fixes are provided for the latest release. If you are using an older version, please check whether the issue still reproduces with the latest one.

## 脆弱性の報告 / Reporting a vulnerability

脆弱性を見つけた場合は、ほかの利用者を危険にさらさないよう、公開の Issue には書かず、GitHub の [Private vulnerability reporting](https://github.com/hayatedayon/hayate-reader/security/advisories/new) から非公開で報告してください。

If you find a vulnerability, please do not open a public issue, so that other users are not put at risk. Use [GitHub private vulnerability reporting](https://github.com/hayatedayon/hayate-reader/security/advisories/new) instead.

次のような情報があると確認しやすくなります。 / Details that make a report easier to check:

- 影響と、想定される攻撃の流れ / The impact and how an attacker could exploit it
- 再現手順と、可能であれば再現に使う EPUB（購入した本ではなく、自分で作った最小限の本） / Steps to reproduce, and an EPUB that triggers it if possible (a minimal one you made yourself, not a book you bought)
- 確認したバージョンと OS / The version and operating system you tested

修正版のリリース後、報告者と調整したうえで、報告された脆弱性を GitHub Security Advisory として公開します。クレジットへの掲載を希望される場合は、報告の際にお知らせください。

Once a fixed release is available, the issue is disclosed as a GitHub Security Advisory in coordination with the reporter. If you would like to be credited, please mention it in your report.

## 設計方針 / Design goals

Hayate Reader は、細工された本（EPUB・コミック・青空文庫形式のテキスト）を開いても次のことが起きないように設計しています。

Hayate Reader is designed so that opening a crafted book (EPUB, comic or Aozora Bunko text) cannot do any of the following.

- 本文中の JavaScript が実行される / Script inside the book runs
- 本文から外部のネットワークへ接続する / Book content reaches the network
- 本文から、本の外にあるファイルを読む / Book content reads files outside the book
- 圧縮爆弾などでメモリが使い果たされる / A zip bomb or similar exhausts memory

## 検証済みのリリース / Verifying releases

リリースのファイルには、GitHub Actions でビルドしたことを示す署名付きの証明（build provenance）と `SHA256SUMS.txt` を添付しています。

Release files come with signed build provenance from GitHub Actions and a `SHA256SUMS.txt`.

```sh
# チェックサムを確認する（ダウンロードしたファイルと同じフォルダで実行） / Check checksums (run next to the downloaded files)
sha256sum --check --ignore-missing SHA256SUMS.txt

# GitHub Actions でビルドされたことを確認する / Confirm the file was built by GitHub Actions
gh attestation verify hayate-reader-0.1.1-linux-x64.deb --repo hayatedayon/hayate-reader
```

Windows では `Get-FileHash <ファイル名>` で表示される値を `SHA256SUMS.txt` と比べてください。

On Windows, compare the output of `Get-FileHash <file>` with the entry in `SHA256SUMS.txt`.

SBOM（部品表）も、インストーラと同じ証明で確認できます。リリースの `hayate-reader-<版>-<プラットフォーム>.cdx.json` は、そのプラットフォームのインストーラと Portable 版に結び付けた SBOM の証明（`https://cyclonedx.org/bom`）を持ち、SBOM のファイル自体にも build provenance があります。

The SBOM can be checked with the same kind of attestation. The release's `hayate-reader-<version>-<platform>.cdx.json` is attested (predicate type `https://cyclonedx.org/bom`) for that platform's installers and portable build, and the SBOM file itself has build provenance.

```sh
# このファイルの SBOM を GitHub Actions が証明していることを確認する / Confirm GitHub Actions attested an SBOM for this file
gh attestation verify hayate-reader-0.1.1-linux-x64.deb --repo hayatedayon/hayate-reader --predicate-type https://cyclonedx.org/bom

# 添付の SBOM がビルドの成果物であることを確認する / Confirm the attached SBOM is a build output
gh attestation verify hayate-reader-0.1.1-linux-x64.cdx.json --repo hayatedayon/hayate-reader
```
