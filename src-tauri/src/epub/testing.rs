//! ほかのモジュールのテストが共有する見本。パッケージ・ナビゲーション・本文の
//! 文書をいくつかと、それを後始末する使い捨ての EPUB に ZIP する方法。

use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

use super::types::{TocItem, ValidationMessage, ValidationSeverity};
use super::EpubParser;

pub(super) const MIMETYPE: &[u8] = b"application/epub+zip";

pub(super) const CONTAINER_XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

pub(super) const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really an image";

pub(super) const OPF: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="isbn">urn:isbn:9780000000000</dc:identifier>
    <dc:identifier id="bookid">urn:uuid:12345678</dc:identifier>
    <dc:title>吾輩は猫である</dc:title>
    <dc:creator>夏目漱石</dc:creator>
    <dc:language>ja</dc:language>
    <dc:publisher>テスト出版</dc:publisher>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta property="rendition:spread">landscape</meta>
    <meta property="rendition:flow">scrolled-doc</meta>
    <meta name="primary-writing-mode" content="vertical-rl"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="css" href="css/style.css" media-type="text/css"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch%202.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine page-progression-direction="rtl">
    <itemref idref="ch1"/>
    <itemref idref="ch2" linear="no" properties="page-spread-left"/>
    <itemref idref="not-in-manifest"/>
  </spine>
</package>"#;

pub(super) const NAV: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>目次</title></head>
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="text/ch1.xhtml">第一章</a></li>
      <li><a href="text/ch%202.xhtml#s2">第二章</a></li>
    </ol>
  </nav>
  <nav epub:type="landmarks">
    <ol><li><a href="text/ch1.xhtml">本文</a></li></ol>
  </nav>
</body>
</html>"#;

pub(super) const CSS: &str = r#"body { background-image: url("../images/cover.png"); }"#;

pub(super) const CH1: &str = r#"<html xmlns="http://www.w3.org/1999/xhtml">
<head><link rel="stylesheet" type="text/css" href="../css/style.css"/></head>
<body>
  <p>本文</p>
  <img src="../images/cover.png" alt="表紙"/>
  <img src="data:image/png;base64,AAAA" alt="inline"/>
  <img src="../images/missing.png" alt="missing"/>
</body>
</html>"#;

pub(super) const CH2: &str = r#"<html xmlns="http://www.w3.org/1999/xhtml"><body>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">
  <image width="10" height="10" xlink:href="../images/cover.png"/>
</svg>
</body></html>"#;

pub(super) const NCX: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="p1" playOrder="1"><navLabel><text>はじめに</text></navLabel><content src="text/ch1.xhtml"/></navPoint>
    <navPoint id="p2" playOrder="2"><navLabel><text>おわりに</text></navLabel><content src="text/ch2.xhtml"/></navPoint>
  </navMap>
</ncx>"#;

/// 一時ディレクトリの使い捨てのファイル。落とすと消える。
pub(super) struct TempEpub(PathBuf);

impl TempEpub {
    pub(super) fn unique() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        Self(std::env::temp_dir().join(format!(
            "hayate-reader-test-{}-{}.epub",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        )))
    }

    pub(super) fn from_bytes(bytes: &[u8]) -> Self {
        let file = Self::unique();
        std::fs::write(&file.0, bytes).unwrap();
        file
    }

    /// `entries` を順に、それぞれの圧縮方式で ZIP にする。
    pub(super) fn zip(entries: &[(&str, CompressionMethod, &[u8])]) -> Self {
        let file = Self::unique();
        let mut writer = zip::ZipWriter::new(File::create(&file.0).unwrap());
        for (name, method, data) in entries {
            writer
                .start_file(
                    *name,
                    SimpleFileOptions::default().compression_method(*method),
                )
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
        file
    }

    /// 整ったコンテナ。格納した mimetype が先頭で、次に OEBPS/content.opf を指す
    /// container.xml、次に `files`。
    pub(super) fn new(files: &[(&str, &[u8])]) -> Self {
        let mut entries = vec![
            ("mimetype", CompressionMethod::Stored, MIMETYPE),
            (
                "META-INF/container.xml",
                CompressionMethod::Deflated,
                CONTAINER_XML.as_bytes(),
            ),
        ];
        entries.extend(
            files
                .iter()
                .map(|(name, data)| (*name, CompressionMethod::Deflated, *data)),
        );
        Self::zip(&entries)
    }

    pub(super) fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }

    pub(super) fn parser(&self) -> EpubParser {
        EpubParser::new(self.path()).unwrap()
    }
}

impl Drop for TempEpub {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(super) fn sample_book() -> TempEpub {
    TempEpub::new(&[
        ("OEBPS/content.opf", OPF.as_bytes()),
        ("OEBPS/nav.xhtml", NAV.as_bytes()),
        ("OEBPS/css/style.css", CSS.as_bytes()),
        ("OEBPS/text/ch1.xhtml", CH1.as_bytes()),
        ("OEBPS/text/ch 2.xhtml", CH2.as_bytes()),
        ("OEBPS/images/cover.png", PNG),
    ])
}

/// 書誌のそろったパッケージ文書。引数を書誌・マニフェスト・スパインの節に差し込む。
pub(super) fn package(extra_meta: &str, manifest: &str, spine: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:0000</dc:identifier>
    <dc:title>Test</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    {extra_meta}
  </metadata>
  <manifest>{manifest}</manifest>
  <spine>{spine}</spine>
</package>"#
    )
}

pub(super) fn codes(messages: &[ValidationMessage]) -> Vec<(ValidationSeverity, &str)> {
    messages
        .iter()
        .map(|m| (m.severity, m.code.as_str()))
        .collect()
}

pub(super) fn toc_entries(toc: &[TocItem]) -> Vec<(&str, &str)> {
    toc.iter()
        .map(|item| (item.label.as_str(), item.href.as_str()))
        .collect()
}
