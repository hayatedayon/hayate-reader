//! 目次。EPUB 3 はナビゲーション文書に、EPUB 2 は NCX に置き、どちらも無い本もある。
//! [`EpubParser::parse_toc`] はこの順に試し、最後はスパインで代わりにする。
//!
//! どちらの文書も項目を入れ子にするので、どちらも [`TocBuilder`] で読む。始まりと終わりの
//! イベントの流れを、画面が出す木に変え、項目のリンクと名前を子の間も保つ。

use quick_xml::events::Event;
use quick_xml::reader::Reader;

use super::types::{TocItem, ValidationSeverity};
use super::xml::{attribute_value, collapse_whitespace, reference_text, text_content};
use super::EpubParser;

/// 終わりのタグをまだ見ていない目次の項目。
#[derive(Default)]
struct OpenTocEntry {
    href: String,
    label: String,
    children: Vec<TocItem>,
}

/// 項目の始まりと終わり (ナビゲーション文書の `<li>`、NCX の `<navPoint>`) から、入れ子の
/// 目次を組む。開いている項目は積み重ねで持つので、項目のリンクと名前は入れ子の子を越えて
/// 残る。
#[derive(Default)]
struct TocBuilder {
    open: Vec<OpenTocEntry>,
    items: Vec<TocItem>,
    count: usize,
}

impl TocBuilder {
    fn open(&mut self) {
        self.open.push(OpenTocEntry::default());
    }

    /// いちばん内側の開いている項目 (あれば)。
    fn current(&mut self) -> Option<&mut OpenTocEntry> {
        self.open.last_mut()
    }

    /// いちばん内側の項目を閉じる。リンクも名前も無いもの (`<li><span>Part I</span><ol>...`
    /// のような見出し) へは移動できないので、失わずに子がその場所を継ぐ。
    fn close(&mut self) {
        let Some(entry) = self.open.pop() else {
            return;
        };
        let label = collapse_whitespace(&entry.label);
        let items = if entry.href.is_empty() || label.is_empty() {
            entry.children
        } else {
            self.count += 1;
            vec![TocItem {
                id: format!("nav_{}", self.count),
                label,
                href: entry.href,
                children: entry.children,
            }]
        };
        match self.open.last_mut() {
            Some(parent) => parent.children.extend(items),
            None => self.items.extend(items),
        }
    }

    fn finish(mut self) -> Vec<TocItem> {
        while !self.open.is_empty() {
            self.close();
        }
        self.items
    }
}

impl EpubParser {
    /// EPUB RS: 目次を解析する。NCX よりナビゲーション文書を優先する
    pub(super) fn parse_toc(&mut self) -> Result<Vec<TocItem>, String> {
        // EPUB RS: EPUB のナビゲーション文書があれば処理しなければならない (MUST)
        if let Some(nav_href) = &self.nav_href.clone() {
            let nav_path = format!("{}{}", self.root_path, nav_href);
            if let Ok(nav_content) = self.read_file(&nav_path) {
                if let Ok(toc) = self.parse_nav_document(&nav_content) {
                    if !toc.is_empty() {
                        return Ok(toc);
                    }
                }
            }
        }

        // EPUB 2 との互換のため NCX で代わりにする
        if let Some(ncx_item) = self.manifest.values().find(|item| {
            item.media_type == "application/x-dtbncx+xml" || item.href.ends_with(".ncx")
        }) {
            let ncx_path = format!("{}{}", self.root_path, ncx_item.href);
            if let Ok(ncx_content) = self.read_file(&ncx_path) {
                return self.parse_ncx(&ncx_content);
            }
        }

        // 最後の手段: スパインから作る
        self.add_validation_message(
            ValidationSeverity::Warning,
            "NAV-001",
            "No navigation document or NCX found, generating TOC from spine",
        );

        Ok(self
            .manifest
            .values()
            .filter(|item| {
                item.media_type == "application/xhtml+xml"
                    || item.href.ends_with(".xhtml")
                    || item.href.ends_with(".html")
            })
            .enumerate()
            .map(|(i, item)| TocItem {
                id: item.id.clone(),
                label: format!("Chapter {}", i + 1),
                href: item.href.clone(),
                children: vec![],
            })
            .collect())
    }

    /// EPUB のナビゲーション文書 (epub:type="toc" の nav 要素) を解析する
    fn parse_nav_document(&self, html: &str) -> Result<Vec<TocItem>, String> {
        // trim_text はしない。名前は断片ごとに集める (reference_text を参照)
        let mut reader = Reader::from_str(html);

        let mut toc = TocBuilder::default();
        // <nav> 要素の入れ子の深さと、目次の nav の中にいる間のその深さ
        let mut nav_depth = 0usize;
        let mut toc_nav_depth: Option<usize> = None;
        let mut in_a = false;

        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e)) => match e.name().as_ref() {
                    "nav" => {
                        nav_depth += 1;
                        let is_toc = e.attributes().flatten().any(|attr| {
                            attr.key.as_ref().ends_with(":type") && attr.value.contains("toc")
                        });
                        if is_toc && toc_nav_depth.is_none() {
                            toc_nav_depth = Some(nav_depth);
                        }
                    }
                    "li" if toc_nav_depth.is_some() => toc.open(),
                    "a" if toc_nav_depth.is_some() => {
                        // 項目の最初のリンクがその項目
                        if let Some(entry) = toc.current().filter(|entry| entry.href.is_empty()) {
                            entry.href = attribute_value(e, "href").unwrap_or_default();
                            in_a = true;
                        }
                    }
                    _ => {}
                },
                Ok(Event::Text(ref e)) if in_a => {
                    if let Some(entry) = toc.current() {
                        entry.label.push_str(&text_content(e));
                    }
                }
                Ok(Event::GeneralRef(ref e)) if in_a => {
                    if let Some(entry) = toc.current() {
                        entry.label.push_str(&reference_text(e));
                    }
                }
                Ok(Event::End(ref e)) => match e.name().as_ref() {
                    "a" => in_a = false,
                    "li" if toc_nav_depth.is_some() => toc.close(),
                    "nav" => {
                        if toc_nav_depth == Some(nav_depth) {
                            toc_nav_depth = None;
                        }
                        nav_depth = nav_depth.saturating_sub(1);
                    }
                    _ => {}
                },
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("Nav document parse error: {}", e)),
                _ => {}
            }
        }

        Ok(toc.finish())
    }

    fn parse_ncx(&self, xml: &str) -> Result<Vec<TocItem>, String> {
        // trim_text はしない。名前は断片ごとに集める (reference_text を参照)
        let mut reader = Reader::from_str(xml);

        let mut toc = TocBuilder::default();
        let mut in_text = false;

        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e)) => match e.name().as_ref() {
                    "navPoint" => toc.open(),
                    // navPoint は言語ごとに navLabel を持つことがある。最初のものを使う
                    "text" => {
                        in_text = toc.current().is_some_and(|entry| entry.label.is_empty());
                    }
                    "content" => set_ncx_href(&mut toc, e),
                    _ => {}
                },
                Ok(Event::Empty(ref e)) if e.name().as_ref() == "content" => {
                    set_ncx_href(&mut toc, e);
                }
                Ok(Event::Text(ref e)) if in_text => {
                    if let Some(entry) = toc.current() {
                        entry.label.push_str(&text_content(e));
                    }
                }
                Ok(Event::GeneralRef(ref e)) if in_text => {
                    if let Some(entry) = toc.current() {
                        entry.label.push_str(&reference_text(e));
                    }
                }
                Ok(Event::End(ref e)) => match e.name().as_ref() {
                    "text" => in_text = false,
                    "navPoint" => toc.close(),
                    _ => {}
                },
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("NCX parse error: {}", e)),
                _ => {}
            }
        }

        fn set_ncx_href(toc: &mut TocBuilder, e: &quick_xml::events::BytesStart) {
            if let Some(entry) = toc.current().filter(|entry| entry.href.is_empty()) {
                entry.href = attribute_value(e, "src").unwrap_or_default();
            }
        }

        Ok(toc.finish())
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::{codes, package, sample_book, toc_entries, TempEpub, NCX};
    use super::super::types::*;

    #[test]
    fn toc_comes_from_the_navigation_document() {
        let book = sample_book();
        let (info, _) = book.parser().open().unwrap();

        // landmarks の nav は目次の一部ではない
        assert_eq!(
            toc_entries(&info.toc),
            [
                ("第一章", "text/ch1.xhtml"),
                ("第二章", "text/ch%202.xhtml#s2")
            ]
        );
    }

    #[test]
    fn nav_document_keeps_nested_sections() {
        let book = sample_book();
        let parser = book.parser();
        let nav = r#"<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
  <li><a href="ch1.xhtml">第一章</a><ol><li><a href="ch1.xhtml#s1">第一節</a></li></ol></li>
  <li><a href="ch2.xhtml">第二章</a></li>
</ol></nav></body></html>"#;
        let toc = parser.parse_nav_document(nav).unwrap();

        assert_eq!(
            toc_entries(&toc),
            [("第一章", "ch1.xhtml"), ("第二章", "ch2.xhtml")]
        );
        assert_eq!(toc_entries(&toc[0].children), [("第一節", "ch1.xhtml#s1")]);
        assert!(toc[1].children.is_empty());
    }

    #[test]
    fn nav_entries_without_a_link_pass_their_children_up() {
        let book = sample_book();
        let parser = book.parser();
        let nav = r#"<html><body><nav epub:type="toc"><ol>
  <li><span>第一部</span><ol><li><a href="ch1.xhtml">第一章</a></li></ol></li>
  <li><a href="ch2.xhtml">第二章</a></li>
</ol></nav></body></html>"#;
        let toc = parser.parse_nav_document(nav).unwrap();

        assert_eq!(
            toc_entries(&toc),
            [("第一章", "ch1.xhtml"), ("第二章", "ch2.xhtml")]
        );
    }

    #[test]
    fn nav_labels_expand_entities() {
        let book = sample_book();
        let parser = book.parser();
        let nav = r#"<html><body><nav epub:type="toc"><ol><li><a href="a.xhtml">
      A &amp; B&#x3042;&nbsp;<span>C</span> &unknown;
    </a></li></ol></nav></body></html>"#;
        let toc = parser.parse_nav_document(nav).unwrap();

        assert_eq!(toc_entries(&toc), [("A & Bあ\u{a0}C &unknown;", "a.xhtml")]);
    }

    #[test]
    fn ncx_keeps_nested_nav_points() {
        let book = sample_book();
        let parser = book.parser();
        let ncx = r#"<ncx><docTitle><text>Book</text></docTitle><navMap>
  <navPoint id="p1">
    <navLabel><text>Q &amp; A</text></navLabel>
    <navLabel xml:lang="en"><text>Questions</text></navLabel>
    <content src="ch1.xhtml"/>
    <navPoint id="p1-1"><navLabel><text>第一節</text></navLabel><content src="ch1.xhtml#s1"/></navPoint>
  </navPoint>
  <navPoint id="p2"><navLabel><text>第二章</text></navLabel><content src="ch2.xhtml"/></navPoint>
</navMap></ncx>"#;
        let toc = parser.parse_ncx(ncx).unwrap();

        assert_eq!(
            toc_entries(&toc),
            [("Q & A", "ch1.xhtml"), ("第二章", "ch2.xhtml")]
        );
        assert_eq!(toc_entries(&toc[0].children), [("第一節", "ch1.xhtml#s1")]);
        assert!(toc[1].children.is_empty());
    }

    #[test]
    fn metadata_text_expands_entities() {
        let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:0000</dc:identifier>
    <dc:title>Bread &amp; Butter</dc:title>
    <dc:creator>
      山田&#12288;太郎
    </dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest/>
  <spine/>
</package>"#;
        let book = TempEpub::new(&[("OEBPS/content.opf", opf.as_bytes())]);
        let (info, _) = book.parser().open().unwrap();

        assert_eq!(info.metadata.title, "Bread & Butter");
        // 和文の空白は名前の一部で、改行は違う
        assert_eq!(info.metadata.author, "山田\u{3000}太郎");
        assert_eq!(info.metadata.identifier, "urn:uuid:0000");
    }

    #[test]
    fn toc_falls_back_to_ncx_without_a_navigation_document() {
        let opf = package(
            "",
            r#"<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>"#,
            r#"<itemref idref="ch1"/>"#,
        );
        let book = TempEpub::new(&[
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/toc.ncx", NCX.as_bytes()),
        ]);
        let (info, _) = book.parser().open().unwrap();

        assert_eq!(
            toc_entries(&info.toc),
            [
                ("はじめに", "text/ch1.xhtml"),
                ("おわりに", "text/ch2.xhtml")
            ]
        );
        assert!(info.validation_messages.is_empty());
    }

    #[test]
    fn toc_is_generated_when_the_book_has_no_navigation() {
        let opf = package(
            "",
            r#"<item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>"#,
            r#"<itemref idref="ch1"/>"#,
        );
        let book = TempEpub::new(&[("OEBPS/content.opf", opf.as_bytes())]);
        let (info, _) = book.parser().open().unwrap();

        assert_eq!(toc_entries(&info.toc), [("Chapter 1", "text/ch1.xhtml")]);
        assert_eq!(
            codes(&info.validation_messages),
            [(ValidationSeverity::Warning, "NAV-001")]
        );
    }
}
