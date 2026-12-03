//! パッケージ・ナビゲーション・NCX の解析が共有する quick-xml の小道具。

/// quick-xml は古い `BytesText::unescape()` を、改行の正規化 (`xml10_content`) と実体の
/// 展開に分けた。これで呼び出す側を前と同じ短さに保つ。
pub(super) fn text_content(e: &quick_xml::events::BytesText) -> String {
    let content = e.xml10_content();
    quick_xml::escape::unescape(&content)
        .map(|u| u.into_owned())
        .unwrap_or_default()
}

/// 実体参照か文字参照が表す文字。quick-xml は `&amp;` や `&#x3042;` を、その周りの文字の
/// 間の専用のイベントとして伝えるので、文字を集めるどの解析もこれを戻す必要がある。XML の
/// 5 つの実体のほか、`&nbsp;` も解く。本は XHTML の DTD を宣言せずに使うため。ほかの名前は
/// 書かれたまま残す。
pub(super) fn reference_text(e: &quick_xml::events::BytesRef) -> String {
    if let Ok(Some(ch)) = e.resolve_char_ref() {
        return ch.to_string();
    }
    let name: &str = e.as_ref();
    match quick_xml::escape::resolve_xml_entity(name) {
        Some(text) => text.to_string(),
        None if name == "nbsp" => "\u{a0}".to_string(),
        None => format!("&{};", name),
    }
}

/// XML の空白の連なりを 1 つの空白に詰め、両端を除く。文字の描かれ方と同じ。ほかの空白
/// (日本語の題名の U+3000) は残す。
pub(super) fn collapse_whitespace(text: &str) -> String {
    text.split([' ', '\t', '\r', '\n'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn attribute_value(e: &quick_xml::events::BytesStart, key: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|attr| attr.key.as_ref() == key)
        .map(|attr| attr.value.into_owned())
}
