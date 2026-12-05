//! `META-INF/container.xml` と OPF のパッケージ文書。どのルートファイルを読むかと、そこに
//! 宣言された書誌・マニフェスト・スパイン。

use once_cell::sync::Lazy;
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use regex::Regex;
use std::collections::HashMap;

use super::types::{
    normalize_role, Creator, EpubMetadata, ManifestItem, RenditionFlow, RenditionLayout,
    RenditionSpread, SpineItem, ValidationSeverity, MAX_CREATORS, MAX_CREATOR_CHARS,
};
use super::xml::{collapse_whitespace, reference_text, text_content};
use super::EpubParser;

/// OPF のパッケージ文書から得るもの。本の書誌、項目の id を鍵にしたマニフェスト、読む順。
pub(super) type ParsedOpf = (EpubMetadata, HashMap<String, ManifestItem>, Vec<SpineItem>);

/// ビューポートの宣言の `width=W` と `height=H` の組。パッケージの `rendition:viewport` も、
/// 本文の文書の `<meta name="viewport">` もこの書き方で、区切りはどちらでもよい
/// (`width=1024, height=768` か `width=600;height=800`)。数でない値
/// (`width=device-width`) はその辺を決めず、同じ辺は最後に読めた値が勝つ。
fn viewport_pair(viewport: &str) -> (Option<u32>, Option<u32>) {
    let mut width = None;
    let mut height = None;
    for part in viewport.split([',', ';']) {
        let part = part.trim();
        if let Some(value) = part.strip_prefix("width=") {
            if let Ok(w) = value.trim().parse::<u32>() {
                width = Some(w);
            }
        } else if let Some(value) = part.strip_prefix("height=") {
            if let Ok(h) = value.trim().parse::<u32>() {
                height = Some(h);
            }
        }
    }
    (width, height)
}

/// `<manifest><item>` を読み、id を鍵にして `manifest` に入れる。`properties` のうち
/// 2 つはほかで尋ねられることにも答えるので、ここで拾っておく。`nav` はナビゲーション文書
/// ([`super::toc`])、`cover-image` は表紙を指す。
///
/// id と href の両方が無い項目は、参照も読み出しもできないので落とす。
fn add_manifest_item(
    e: &quick_xml::events::BytesStart,
    manifest: &mut HashMap<String, ManifestItem>,
    nav_href: &mut Option<String>,
    metadata: &mut EpubMetadata,
) {
    let mut id = String::new();
    let mut href = String::new();
    let mut media_type = String::new();
    let mut properties: Vec<String> = Vec::new();
    let mut fallback: Option<String> = None;

    for attr in e.attributes().flatten() {
        let value = || attr.value.to_string();
        match attr.key.as_ref() {
            "id" => id = value(),
            "href" => href = value(),
            "media-type" => media_type = value(),
            "properties" => {
                properties = value().split_whitespace().map(|s| s.to_string()).collect()
            }
            "fallback" => fallback = Some(value()),
            _ => {}
        }
    }

    if properties.iter().any(|p| p == "nav") {
        *nav_href = Some(href.clone());
    }
    if properties.iter().any(|p| p == "cover-image") {
        metadata.cover_id = Some(id.clone());
    }

    if !id.is_empty() && !href.is_empty() {
        manifest.insert(
            id.clone(),
            ManifestItem {
                id,
                href,
                media_type,
                properties,
                fallback,
            },
        );
    }
}

/// `<spine><itemref>` を (idref, linear, properties) として読む。`linear` の既定は true で、
/// `linear="no"` だけが項目を既定の読む順から外す。idref の無い itemref は何も指さないので、
/// `None` を返し、呼び出し側が落とす。
fn parse_itemref(e: &quick_xml::events::BytesStart) -> Option<(String, bool, Vec<String>)> {
    let mut idref = String::new();
    let mut linear = true;
    let mut properties: Vec<String> = Vec::new();

    for attr in e.attributes().flatten() {
        let value = attr.value.to_string();
        match attr.key.as_ref() {
            "idref" => idref = value,
            "linear" => linear = value != "no",
            "properties" => properties = value.split_whitespace().map(|s| s.to_string()).collect(),
            _ => {}
        }
    }

    (!idref.is_empty()).then_some((idref, linear, properties))
}

/// 集めた itemref を読む順にする。どれも出来上がったマニフェストで解決するので、文書を
/// 読み終えてから行う。スパインは後で宣言する項目を指すことがある。どのマニフェストの
/// 項目にも当たらない idref は落とす。
fn build_spine(
    spine_refs: Vec<(String, bool, Vec<String>)>,
    manifest: &HashMap<String, ManifestItem>,
) -> Vec<SpineItem> {
    spine_refs
        .into_iter()
        .filter_map(|(idref, linear, properties)| {
            manifest.get(&idref).map(|item| SpineItem {
                id: idref,
                href: item.href.clone(),
                linear,
                properties,
            })
        })
        .collect()
}

/// 名前空間の接頭辞を除いた要素の名前。パッケージ文書は要素に接頭辞を付けることも
/// 付けないこともあり (`<dc:title>` と `<title>`)、quick-xml は書かれたとおりの名前を返す。
fn local_name(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

impl EpubParser {
    /// EPUB RS §3.5.2: container.xml を解析し、最初のルートファイルのパスを返す
    pub(super) fn parse_container(&mut self, xml: &str) -> Result<String, String> {
        let mut reader = Reader::from_str(xml);
        reader.config_mut().trim_text(true);

        let mut rootfiles: Vec<(String, String)> = Vec::new(); // (full-path, media-type)

        loop {
            match reader.read_event() {
                Ok(Event::Empty(ref e)) | Ok(Event::Start(ref e))
                    if e.name().as_ref() == "rootfile" =>
                {
                    let mut full_path = String::new();
                    let mut media_type = String::new();

                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            "full-path" => {
                                full_path = attr.value.to_string();
                            }
                            "media-type" => {
                                media_type = attr.value.to_string();
                            }
                            _ => {}
                        }
                    }

                    if !full_path.is_empty() {
                        rootfiles.push((full_path, media_type));
                    }
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("XML parse error: {}", e)),
                _ => {}
            }
        }

        // EPUB RS: 「既定では、最初の rootfile 要素が参照するパッケージ文書を
        // 使わなければならない (MUST)」
        if let Some((path, media_type)) = rootfiles.first() {
            // media-type を確かめる
            if media_type != "application/oebps-package+xml" && !media_type.is_empty() {
                self.add_validation_message(
                    ValidationSeverity::Warning,
                    "OCF-005",
                    &format!(
                        "rootfile media-type SHOULD be 'application/oebps-package+xml', found: '{}'",
                        media_type
                    ),
                );
            }
            return Ok(path.clone());
        }

        Err("Could not find rootfile in container.xml".to_string())
    }

    pub(super) fn parse_opf(&mut self, xml: &str) -> Result<ParsedOpf, String> {
        #[derive(Clone, Copy, PartialEq, Eq)]
        enum MetaElement {
            None,
            Title,
            Creator,
            Language,
            Publisher,
            Description,
            Identifier,
            Meta,
        }

        // trim_text はしない。要素の文字は実体参照で分かれた断片で届き、断片ごとに
        // 切り詰めると間の空白が消える
        let mut reader = Reader::from_str(xml);

        // どのフィールドも空から始め、文書を読みながら埋める
        let mut metadata = EpubMetadata::default();
        let mut manifest: HashMap<String, ManifestItem> = HashMap::new();
        // 先にスパインの参照を集め、マニフェストが出来上がってからスパインを組む
        let mut spine_refs: Vec<(String, bool, Vec<String>)> = Vec::new(); // (idref, linear, properties)
        let mut current_element = MetaElement::None;
        let mut in_metadata = false;
        let mut current_id = String::new();
        let mut current_text = String::new();
        // 読んでいる dc:creator の (id, 役割)。`creator_ids` は metadata.authors と同じ順の id
        // (EPUB 3 の `<meta refines="#id" property="role">` が、役割をあとから足すときの宛先)
        let mut current_creator = (String::new(), String::new());
        let mut creator_ids: Vec<String> = Vec::new();
        // `<package>` が指す主な dc:identifier の id。識別子より前に来るので同じ一巡りで拾う
        let mut unique_identifier_id = String::new();
        // EPUB 3 の `<meta property="...">値</meta>`。1 回の走査で集め、ループ後に当てて
        // 従来の属性型 `<meta>` との優先順および `refines` 参照を保つ
        let mut meta_property = String::new();
        let mut meta_refines = String::new();
        let mut pending_roles: Vec<(String, String)> = Vec::new();
        let mut pending_text_metas: Vec<(String, String)> = Vec::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e)) => {
                    if e.name().as_ref() == "package" && unique_identifier_id.is_empty() {
                        if let Some(attr) = e
                            .attributes()
                            .flatten()
                            .find(|attr| attr.key.as_ref() == "unique-identifier")
                        {
                            unique_identifier_id = attr.value.to_string();
                        }
                    }

                    match local_name(e.name().as_ref()) {
                        "metadata" => in_metadata = true,
                        "identifier" if in_metadata => {
                            current_element = MetaElement::Identifier;
                            current_id.clear();
                            for attr in e.attributes().flatten() {
                                if attr.key.as_ref() == "id" {
                                    current_id = attr.value.to_string();
                                }
                            }
                        }
                        "creator" if in_metadata => {
                            current_element = MetaElement::Creator;
                            current_creator = (String::new(), String::new());
                            for attr in e.attributes().flatten() {
                                match attr.key.as_ref() {
                                    "id" => current_creator.0 = attr.value.to_string(),
                                    // EPUB 2 の opf:role (接頭辞は何でもよい)
                                    key if key.rsplit(':').next() == Some("role") => {
                                        current_creator.1 = normalize_role(&attr.value);
                                    }
                                    _ => {}
                                }
                            }
                        }
                        "title" if in_metadata => current_element = MetaElement::Title,
                        "language" if in_metadata => current_element = MetaElement::Language,
                        "publisher" if in_metadata => current_element = MetaElement::Publisher,
                        "description" if in_metadata => current_element = MetaElement::Description,
                        "meta" if in_metadata => {
                            current_element = MetaElement::Meta;
                            meta_property.clear();
                            meta_refines.clear();
                            for attr in e.attributes().flatten() {
                                match attr.key.as_ref() {
                                    "property" => meta_property = attr.value.to_string(),
                                    "refines" => meta_refines = attr.value.to_string(),
                                    _ => {}
                                }
                            }
                        }
                        "spine" => {
                            // page-progression-direction を調べる
                            for attr in e.attributes().flatten() {
                                if attr.key.as_ref() == "page-progression-direction" {
                                    let dir = attr.value.to_string();
                                    metadata.direction = dir;
                                    // 注意: 右綴じ (RTL) だからといって縦書きとは限らない。
                                    // RTL はアラビア語・ヘブライ語 (横書きの右から左) か、
                                    // 日本語の縦書き。writing_mode は、はっきりした書誌の
                                    // 指定か言語からだけ決める
                                }
                            }
                        }
                        // マニフェストの項目とスパインの itemref は、自分で閉じる形 (下の
                        // Event::Empty) でも、別に終わりのタグを付けても書ける。どちらも
                        // 同じ属性を持つ。
                        "item" => {
                            add_manifest_item(e, &mut manifest, &mut self.nav_href, &mut metadata);
                        }
                        "itemref" => {
                            spine_refs.extend(parse_itemref(e));
                        }
                        _ => {}
                    }
                }
                Ok(Event::Empty(ref e)) => {
                    if e.name().as_ref() == "package" && unique_identifier_id.is_empty() {
                        if let Some(attr) = e
                            .attributes()
                            .flatten()
                            .find(|attr| attr.key.as_ref() == "unique-identifier")
                        {
                            unique_identifier_id = attr.value.to_string();
                        }
                    }

                    let tag = e.name();
                    let name = local_name(tag.as_ref());

                    if name == "item" {
                        add_manifest_item(e, &mut manifest, &mut self.nav_href, &mut metadata);
                    } else if name == "itemref" {
                        spine_refs.extend(parse_itemref(e));
                    } else if name == "meta" && in_metadata {
                        // rendition のプロパティと、そのほかの meta 要素を解析する
                        let mut property = String::new();
                        let mut content = String::new();
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                "property" | "name" => property = attr.value.to_string(),
                                "content" => content = attr.value.to_string(),
                                _ => {}
                            }
                        }

                        Self::apply_meta_property(&mut metadata, &property, &content);
                        // 古い形の表紙の meta
                        if property == "cover" && metadata.cover_id.is_none() {
                            metadata.cover_id = Some(content);
                        }
                    }
                }
                Ok(Event::Text(ref e)) if in_metadata && current_element != MetaElement::None => {
                    current_text.push_str(&text_content(e));
                }
                Ok(Event::GeneralRef(ref e))
                    if in_metadata && current_element != MetaElement::None =>
                {
                    current_text.push_str(&reference_text(e));
                }
                Ok(Event::End(ref e)) => {
                    if current_element == MetaElement::Meta {
                        let text = current_text.trim();
                        if !text.is_empty() {
                            if meta_property == "role" {
                                if let Some(id) = meta_refines.strip_prefix('#') {
                                    pending_roles.push((id.to_string(), text.to_string()));
                                }
                            } else if meta_property == "dcterms:modified" {
                                metadata.modified = text.to_string();
                            } else if !meta_property.is_empty() {
                                pending_text_metas
                                    .push((std::mem::take(&mut meta_property), text.to_string()));
                            }
                        }
                        meta_property.clear();
                        meta_refines.clear();
                    } else if current_element != MetaElement::None {
                        // 要素の文字はここで初めてそろう
                        let text = collapse_whitespace(&current_text);
                        if !text.is_empty() {
                            match current_element {
                                MetaElement::Title if metadata.title.is_empty() => {
                                    metadata.title = text;
                                }
                                MetaElement::Creator => {
                                    if metadata.author.is_empty() {
                                        metadata.author = text.clone();
                                    }
                                    if metadata.authors.len() < MAX_CREATORS {
                                        metadata.authors.push(Creator {
                                            name: text.chars().take(MAX_CREATOR_CHARS).collect(),
                                            role: std::mem::take(&mut current_creator.1),
                                        });
                                        creator_ids.push(std::mem::take(&mut current_creator.0));
                                    }
                                }
                                MetaElement::Language if metadata.language.is_empty() => {
                                    metadata.language = text;
                                }
                                MetaElement::Publisher if metadata.publisher.is_empty() => {
                                    metadata.publisher = text;
                                }
                                MetaElement::Description if metadata.description.is_empty() => {
                                    metadata.description = text;
                                }
                                // unique-identifier に合えば、主な識別子にする
                                MetaElement::Identifier
                                    if current_id == unique_identifier_id
                                        || metadata.identifier.is_empty() =>
                                {
                                    metadata.identifier = text;
                                }
                                _ => {}
                            }
                        }
                    }

                    if local_name(e.name().as_ref()) == "metadata" {
                        in_metadata = false;
                    }
                    current_element = MetaElement::None;
                    current_id.clear();
                    current_text.clear();
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("OPF parse error: {}", e)),
                _ => {}
            }
        }

        // 著者の役割 (EPUB 3)。`refines="#id"` が指す dc:creator の役割にする。
        // opf:role と両方あれば、こちらが優先
        for (id, role_text) in pending_roles {
            if let Some(at) = creator_ids.iter().position(|c| !c.is_empty() && c == &id) {
                if let Some(creator) = metadata.authors.get_mut(at) {
                    creator.role = normalize_role(&role_text);
                }
            }
        }
        for (property, value) in pending_text_metas {
            Self::apply_meta_property(&mut metadata, &property, &value);
        }

        let spine = build_spine(spine_refs, &manifest);

        Ok((metadata, manifest, spine))
    }

    /// EPUB RS: 必須の書誌を確かめる
    pub(super) fn validate_metadata(&mut self, metadata: &EpubMetadata) {
        // dc:identifier は必須で、空であってはならない
        if metadata.identifier.trim().is_empty() {
            self.add_validation_message(
                ValidationSeverity::Error,
                "OPF-001",
                "dc:identifier is required and MUST be at least one character",
            );
        }

        // dc:title は必須で、空であってはならない
        if metadata.title.trim().is_empty() {
            self.add_validation_message(
                ValidationSeverity::Error,
                "OPF-002",
                "dc:title is required and MUST be at least one character",
            );
        }

        // dc:language は必須で、BCP 47 に従わなければならない
        if metadata.language.trim().is_empty() {
            self.add_validation_message(
                ValidationSeverity::Error,
                "OPF-003",
                "dc:language is required",
            );
        }

        // EPUB 3 では dcterms:modified があるべき (SHOULD)
        if metadata.modified.trim().is_empty() {
            self.add_validation_message(
                ValidationSeverity::Warning,
                "OPF-004",
                "dcterms:modified is recommended for EPUB 3.x",
            );
        }
    }

    /// パッケージの <meta> を書誌に当てる。EPUB 2 の形 (`name`・`content` 属性) と EPUB
    /// 3 の形 (`property` 属性と、要素の文字の値) の両方を扱う。呼び出し側は見つけた方を
    /// 渡す。
    fn apply_meta_property(metadata: &mut EpubMetadata, property: &str, content: &str) {
        let content = content.trim();
        // EPUB 3.3 の rendition のプロパティ
        match property {
            "rendition:layout" => {
                metadata.layout = match content {
                    "pre-paginated" => RenditionLayout::PrePaginated,
                    _ => RenditionLayout::Reflowable,
                };
            }
            "rendition:spread" => {
                metadata.spread = match content {
                    "none" => RenditionSpread::None,
                    "landscape" => RenditionSpread::Landscape,
                    "portrait" => RenditionSpread::Portrait,
                    "both" => RenditionSpread::Both,
                    _ => RenditionSpread::Auto,
                };
            }
            "rendition:flow" => {
                metadata.flow = match content {
                    "paginated" => RenditionFlow::Paginated,
                    "scrolled-continuous" => RenditionFlow::ScrolledDoc,
                    "scrolled-doc" => RenditionFlow::ScrolledDoc,
                    "scrolled" => RenditionFlow::Scrolled,
                    _ => RenditionFlow::Auto,
                };
            }
            // 固定レイアウトのビューポート (古い形式: viewport)
            "viewport" | "rendition:viewport" => {
                // "width=X, height=Y" の形を解析する
                Self::parse_viewport(content, metadata);
            }
            // 古い形 (EPUB 3 の rendition:layout より前の、各社独自の書き方) の固定レイアウトの印
            "fixed-layout" if content == "true" => {
                metadata.layout = RenditionLayout::PrePaginated;
            }
            _ => {}
        }

        // 書字方向のプロパティ
        if property.contains("writing-mode") || property.contains("primary-writing-mode") {
            metadata.writing_mode = content.to_string();
        }
    }

    /// ビューポートの宣言を書誌に読み込む。宣言が与えない辺はそのままにする。
    fn parse_viewport(viewport: &str, metadata: &mut EpubMetadata) {
        let (width, height) = viewport_pair(viewport);
        if width.is_some() {
            metadata.viewport_width = width;
        }
        if height.is_some() {
            metadata.viewport_height = height;
        }
    }

    /// 本文の文書の meta タグからビューポートを取り出す
    pub fn extract_viewport_from_content(content: &str) -> Option<(u32, u32)> {
        // <meta name="viewport" content="width=X, height=Y"> を探す
        static VIEWPORT_REGEX: Lazy<Regex> = Lazy::new(|| {
            Regex::new(
                r#"<meta\s+[^>]*name\s*=\s*["']viewport["'][^>]*content\s*=\s*["']([^"']+)["']"#,
            )
            .unwrap()
        });
        static VIEWPORT_REGEX_ALT: Lazy<Regex> = Lazy::new(|| {
            Regex::new(
                r#"<meta\s+[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']viewport["']"#,
            )
            .unwrap()
        });

        let viewport_str = VIEWPORT_REGEX
            .captures(content)
            .or_else(|| VIEWPORT_REGEX_ALT.captures(content))
            .and_then(|cap| cap.get(1))
            .map(|m| m.as_str())?;

        // ビューポートとして使えるのは、両方の辺を与えるページだけ
        match viewport_pair(viewport_str) {
            (Some(w), Some(h)) => Some((w, h)),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::{codes, package, sample_book, TempEpub};
    use super::super::types::*;
    use super::super::EpubParser;

    #[test]
    fn open_reads_package_metadata() {
        let book = sample_book();
        let (info, _) = book.parser().open().unwrap();
        let m = &info.metadata;

        assert_eq!(m.title, "吾輩は猫である");
        assert_eq!(m.author, "夏目漱石");
        assert_eq!(m.language, "ja");
        assert_eq!(m.publisher, "テスト出版");
        assert_eq!(m.modified, "2026-01-01T00:00:00Z");
        assert_eq!(m.direction, "rtl");
        assert_eq!(m.writing_mode, "vertical-rl");
        assert_eq!(m.cover_id.as_deref(), Some("cover"));
        assert_eq!(m.layout, RenditionLayout::Reflowable);
        assert_eq!(m.spread, RenditionSpread::Landscape);
        assert_eq!(m.flow, RenditionFlow::ScrolledDoc);
        assert!(
            info.validation_messages.is_empty(),
            "{:?}",
            info.validation_messages
        );
    }

    #[test]
    fn primary_identifier_is_the_one_unique_identifier_names() {
        let book = sample_book();
        let (info, _) = book.parser().open().unwrap();
        assert_eq!(info.metadata.identifier, "urn:uuid:12345678");
    }

    #[test]
    fn spine_keeps_reading_order_and_drops_unknown_items() {
        let book = sample_book();
        let (info, spine) = book.parser().open().unwrap();
        let ids: Vec<&str> = spine.iter().map(|item| item.id.as_str()).collect();

        assert_eq!(ids, ["ch1", "ch2"]);
        assert_eq!(info.total_chapters, 2);
        assert!(spine[0].linear);
        assert!(spine[0].properties.is_empty());
        assert_eq!(spine[1].href, "text/ch%202.xhtml");
        assert!(!spine[1].linear);
        assert_eq!(spine[1].properties, ["page-spread-left"]);
    }

    #[test]
    fn missing_required_metadata_is_reported() {
        let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="ch1"/></spine>
</package>"#;
        let book = TempEpub::new(&[("OEBPS/content.opf", opf.as_bytes())]);
        let (info, _) = book.parser().open().unwrap();

        assert_eq!(
            codes(&info.validation_messages),
            [
                (ValidationSeverity::Error, "OPF-001"),
                (ValidationSeverity::Error, "OPF-002"),
                (ValidationSeverity::Error, "OPF-003"),
                (ValidationSeverity::Warning, "OPF-004"),
                (ValidationSeverity::Warning, "NAV-001"),
            ]
        );
    }

    #[test]
    fn legacy_epub2_meta_elements_are_understood() {
        let opf = package(
            r#"<meta name="cover" content="cover-img"/>
    <meta name="fixed-layout" content="true"/>
    <meta name="viewport" content="width=1024; height=768"/>"#,
            "",
            "",
        );
        let book = TempEpub::new(&[("OEBPS/content.opf", opf.as_bytes())]);
        let (info, _) = book.parser().open().unwrap();
        let m = &info.metadata;

        assert_eq!(m.cover_id.as_deref(), Some("cover-img"));
        assert_eq!(m.layout, RenditionLayout::PrePaginated);
        assert_eq!(
            (m.viewport_width, m.viewport_height),
            (Some(1024), Some(768))
        );
    }

    fn creators_of(extra_meta: &str) -> (String, Vec<(String, String)>) {
        let opf = package(extra_meta, "", "");
        let book = TempEpub::new(&[("OEBPS/content.opf", opf.as_bytes())]);
        let (info, _) = book.parser().open().unwrap();
        (
            info.metadata.author,
            info.metadata
                .authors
                .into_iter()
                .map(|c| (c.name, c.role))
                .collect(),
        )
    }

    fn pair(name: &str, role: &str) -> (String, String) {
        (name.to_string(), role.to_string())
    }

    #[test]
    fn every_creator_is_kept_in_order_and_the_first_is_still_the_author() {
        let (author, authors) = creators_of(
            r#"<dc:creator>フョードル・ドストエフスキー</dc:creator>
    <dc:creator>  神西清  </dc:creator>
    <dc:creator></dc:creator>
    <dc:creator>Third</dc:creator>"#,
        );
        // 識別子や記録に使う 1 人は、これまでどおり最初の 1 人
        assert_eq!(author, "フョードル・ドストエフスキー");
        assert_eq!(
            authors,
            [
                pair("フョードル・ドストエフスキー", ""),
                pair("神西清", ""),
                pair("Third", "")
            ]
        );
    }

    #[test]
    fn a_creator_role_is_read_from_opf_role_or_from_a_refining_meta() {
        let (author, authors) = creators_of(
            r##"<dc:creator opf:role="aut">John Doe</dc:creator>
    <dc:creator opf:role="TRL">Jane Roe</dc:creator>
    <dc:creator id="c3">Third</dc:creator>
    <meta refines="#c3" property="role" scheme="marc:relators">ill</meta>
    <dc:creator id="c4" opf:role="aut">Fourth</dc:creator>
    <meta refines="#c4" property="role" scheme="marc:relators">edt</meta>
    <meta refines="#nobody" property="role">trl</meta>
    <dc:creator opf:role="Translator of the second edition">Fifth</dc:creator>"##,
        );
        assert_eq!(author, "John Doe");
        assert_eq!(
            authors,
            [
                pair("John Doe", "aut"),
                pair("Jane Roe", "trl"),
                pair("Third", "ill"),
                // EPUB 3 の refines は opf:role より優先
                pair("Fourth", "edt"),
                // 役割として読めない値は、役割無し
                pair("Fifth", "")
            ]
        );
    }

    #[test]
    fn a_book_without_creators_has_none() {
        let (author, authors) = creators_of("");
        assert_eq!(author, "");
        assert!(authors.is_empty());
    }

    /// 著者・訳者の読み方の見本 (shared-format/vectors/creators.json)。Hayate Library の
    /// scanner/opf.rs も同じ見本を読む。表示 (`display`) は reader/authors.test.ts が確かめる
    #[test]
    fn creators_follow_the_shared_vectors() {
        use crate::shared_format::{array, string, vectors};
        let found = vectors("creators");
        for case in array(&found["cases"], "cases") {
            let name = string(&case["name"], "name");
            let (author, authors) = creators_of(string(&case["metadata"], "metadata"));
            assert_eq!(
                author,
                string(&case["author"], "author"),
                "creators.json: {name}: author"
            );
            let expected: Vec<(String, String)> = array(&case["authors"], "authors")
                .iter()
                .map(|c| {
                    (
                        string(&c["name"], "name").to_string(),
                        string(&c["role"], "role").to_string(),
                    )
                })
                .collect();
            assert_eq!(authors, expected, "creators.json: {name}: authors");
        }
    }

    #[test]
    fn the_list_of_creators_is_bounded() {
        let many: String = (0..150)
            .map(|i| format!("<dc:creator>Name {i}</dc:creator>"))
            .collect();
        let (_, authors) = creators_of(&many);
        assert_eq!(authors.len(), MAX_CREATORS);
        let (_, long) = creators_of(&format!("<dc:creator>{}</dc:creator>", "あ".repeat(1000)));
        assert_eq!(long[0].0.chars().count(), MAX_CREATOR_CHARS);
    }

    #[test]
    fn fixed_layout_viewport_falls_back_to_the_first_body_page() {
        let opf = package(
            r#"<meta property="rendition:layout">pre-paginated</meta>"#,
            r#"<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/>"#,
            r#"<itemref idref="cover"/><itemref idref="p1" properties="rendition:page-spread-right"/>"#,
        );
        let cover = r#"<html><head><meta name="viewport" content="width=600, height=900"/></head><body/></html>"#;
        let page = r#"<html><head><meta content="width=1072, height=1448" name="viewport"/></head><body/></html>"#;
        let book = TempEpub::new(&[
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/cover.xhtml", cover.as_bytes()),
            ("OEBPS/p1.xhtml", page.as_bytes()),
        ]);
        let (info, _) = book.parser().open().unwrap();
        let m = &info.metadata;

        assert_eq!(m.layout, RenditionLayout::PrePaginated);
        // 表紙は飛ばす。大きさが本文のページと違うことが多い
        assert_eq!(
            (m.viewport_width, m.viewport_height),
            (Some(1072), Some(1448))
        );
    }

    #[test]
    fn rendition_properties_map_to_their_values() {
        let mut m = EpubMetadata::default();

        for (value, expected) in [
            ("none", RenditionSpread::None),
            ("both", RenditionSpread::Both),
            ("portrait", RenditionSpread::Portrait),
            ("landscape", RenditionSpread::Landscape),
            ("bogus", RenditionSpread::Auto),
        ] {
            EpubParser::apply_meta_property(&mut m, "rendition:spread", value);
            assert_eq!(m.spread, expected, "rendition:spread {value}");
        }

        for (value, expected) in [
            ("paginated", RenditionFlow::Paginated),
            ("scrolled-continuous", RenditionFlow::ScrolledDoc),
            ("scrolled-doc", RenditionFlow::ScrolledDoc),
            ("scrolled", RenditionFlow::Scrolled),
            ("auto", RenditionFlow::Auto),
        ] {
            EpubParser::apply_meta_property(&mut m, "rendition:flow", value);
            assert_eq!(m.flow, expected, "rendition:flow {value}");
        }

        EpubParser::apply_meta_property(&mut m, "rendition:layout", " pre-paginated ");
        assert_eq!(m.layout, RenditionLayout::PrePaginated);
        EpubParser::apply_meta_property(&mut m, "rendition:layout", "reflowable");
        assert_eq!(m.layout, RenditionLayout::Reflowable);

        EpubParser::apply_meta_property(&mut m, "rendition:viewport", "width=1200,height=1600");
        assert_eq!(
            (m.viewport_width, m.viewport_height),
            (Some(1200), Some(1600))
        );
    }

    #[test]
    fn viewport_is_read_from_content_documents() {
        assert_eq!(
            EpubParser::extract_viewport_from_content(
                r#"<meta name="viewport" content="width=1072, height=1448"/>"#
            ),
            Some((1072, 1448))
        );
        assert_eq!(
            EpubParser::extract_viewport_from_content(
                r#"<meta content='width=600;height=800' name='viewport'>"#
            ),
            Some((600, 800))
        );
        assert_eq!(
            EpubParser::extract_viewport_from_content(
                r#"<meta name="viewport" content="width=device-width"/>"#
            ),
            None
        );
        assert_eq!(
            EpubParser::extract_viewport_from_content("<p>no meta</p>"),
            None
        );
    }
}
