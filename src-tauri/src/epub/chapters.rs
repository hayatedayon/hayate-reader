//! 本文の文書。アーカイブから章を読み出し、それだけで成り立つ形にする。
//!
//! 章は 1 つの HTML の文字列として画面に渡し、画面はそれを blob URL からサンドボックスにし
//! た iframe に出す。iframe からはアーカイブの中の隣のファイルを取りに行けない。そこで
//! スタイルシートは `<style>` の塊にし、章やスタイルシートが参照する画像とフォントは、
//! アプリの `book-resource` プロトコル (crate::resources) を指すようにする。プロトコルは、
//! ページが求めたときにアーカイブから返す。代わりに `data:` URI で運ぶと (プロトコルが
//! 無いとき、テストなどでは今もそうする)、読み込むたびにすべての画像を base64 で IPC に
//! 通すことになる。3 分の 1 大きくなり、ページを用意する間はすべてをメモリに持つ。本に
//! 埋め込まれたフォントは数 MB になることが多く、それを宣言するスタイルシートはすべての
//! 章からリンクされる。
//!
//! 章が参照していてもアーカイブに無いものは、エラーにせず書かれたままにする。リンクが
//! 壊れた本も、その画像が無いだけで読める。

use std::borrow::Cow;

use base64::{engine::general_purpose::STANDARD, Engine};
use once_cell::sync::Lazy;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use regex::Regex;

use super::types::{ChapterContent, CoreMediaType, SpineItem};
use super::{media_type, EpubParser};

/// `<img src="...">`。グループ 1 が `src` の前の属性、グループ 2 が画像の場所、グループ
/// 3 が後ろの属性。[`EpubParser::inline_sources`] が渡されるパターンに求める形。
static IMG_REGEX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"<img\s+([^>]*?)src\s*=\s*["']([^"']+)["']([^>]*?)/?>"#).unwrap());
/// SVG の `<image xlink:href="...">`。EPUB 2 の時代の書き方。
static IMAGE_XLINK_REGEX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"<image\s+([^>]*?)xlink:href\s*=\s*["']([^"']+)["']([^>]*?)/?>"#).unwrap()
});
/// SVG の `<image href="...">`。SVG 2 の書き方。
static IMAGE_HREF_REGEX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"<image\s+([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*?)/?>"#).unwrap());
/// スタイルシートの中の `url(...)`。
static CSS_URL_REGEX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"url\s*\(\s*["']?([^"')]+)["']?\s*\)"#).unwrap());
/// `<link rel="stylesheet" href="...css">`。
static LINK_CSS_REGEX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"<link\s+([^>]*?)href\s*=\s*["']([^"']+\.css)["']([^>]*?)/?>"#).unwrap()
});

/// 章に残った `<link>` の開始タグ。タグ名の後ろが空白・`/`・`>` のものだけ (`<linkage>` などは
/// 別のタグ)。`[^>]*` は引用符の中の `>` で切れるが、残りは文字になるだけでタグにならない。
static LINK_TAG_REGEX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)<link(?:[\s/][^>]*)?>").unwrap());

/// CSP が読み込みを止める前に接続が始まることがあるため、埋め込み用のタグを
/// ブラウザーが読み込まない要素に変える。属性の値や引用符を解釈せずタグ名だけを見る。
/// 終了タグも変えて、埋め込みに続く本文を巻き込まないようにする。
static EMBEDDING_TAG_REGEX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)<(/?)(?:iframe|frame|frameset|fencedframe|object|embed|portal)([\t\n\x0c\r />])",
    )
    .unwrap()
});

/// スタイルシート 1 つの文字の大きさの上限。本物の CSS は数百 KB まで (手元の本は 1 KB 未満)。
/// 数 MB の base64 のフォントを書き込んだものも収まるように 4 MiB にする。
const MAX_STYLESHEET_BYTES: u64 = 4 * 1024 * 1024;
/// 本 1 冊が持ち続ける、書き換えたスタイルシートの大きさの合計の上限。ふつうは 1〜2 個の
/// スタイルシートをすべての章が使うので、数 MB あれば足りる。
const MAX_BOOK_STYLESHEET_BYTES: u64 = 16 * 1024 * 1024;
/// 章 1 つに `<style>` として入れるスタイルシートの大きさの合計の上限。同じスタイルシートを
/// 何度もリンクすると、そのたびに章の文字列へ写されるため、章ごとにも数える。
pub(super) const MAX_CHAPTER_STYLE_BYTES: u64 = 32 * 1024 * 1024;
/// 画像とフォントを `data:` URI (base64) にして 1 つのスタイルシートに埋め込める大きさの合計の上限。
/// アプリではリソースのプロトコルを使うので埋め込まない。プロトコルが無いとき (テスト) だけ働く。
const MAX_STYLESHEET_INLINE_BYTES: u64 = 16 * 1024 * 1024;
/// 同じく、章 1 つに `data:` URI にして埋め込める大きさの合計の上限。1 枚が 0.5 MB の画像
/// (手元で測った最大は 443 KB) でも 60 枚ほど入る。
pub(super) const MAX_CHAPTER_INLINE_BYTES: u64 = 32 * 1024 * 1024;

/// アーカイブのパスをリソースの URL に入れるときにパーセントエンコードするもの。
/// 予約されていない文字とパスの区切り以外すべて。
const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

/// ASCII の大文字・小文字を区別せず、`<tag` が含まれるか調べる。
fn contains_tag_prefix(content: &str, tag_lower: &[u8]) -> bool {
    let bytes = content.as_bytes();
    let mut from = 0;
    while let Some(rel) = content[from..].find('<') {
        let start = from + rel + 1;
        if bytes
            .get(start..start + tag_lower.len())
            .is_some_and(|candidate| candidate.eq_ignore_ascii_case(tag_lower))
        {
            return true;
        }
        from = start;
    }
    false
}

/// `content` から `<link>` の開始タグをすべて外す。外したあとの文字がつながって新しい
/// `<link` ができる (`<li<link>nk rel=…>`) こともあるので、無くなるまで繰り返す。
fn strip_links(content: &str) -> Cow<'_, str> {
    if !contains_tag_prefix(content, b"link") {
        return Cow::Borrowed(content);
    }
    let mut text = match LINK_TAG_REGEX.replace_all(content, "") {
        Cow::Borrowed(_) => return Cow::Borrowed(content),
        Cow::Owned(text) => text,
    };
    while let Cow::Owned(next) = LINK_TAG_REGEX.replace_all(&text, "") {
        text = next;
    }
    Cow::Owned(text)
}

fn disable_embedded_documents(content: &str) -> Cow<'_, str> {
    EMBEDDING_TAG_REGEX.replace_all(content, "<${1}hayate-disabled-embed${2}")
}

/// `pass` が書き換えた `text`。書き換えるものが無ければ `text` そのもの (写しではない)。
fn rewrite(text: String, pass: impl FnOnce(&str) -> Cow<'_, str>) -> String {
    let rewritten = match pass(&text) {
        Cow::Owned(rewritten) => Some(rewritten),
        Cow::Borrowed(_) => None,
    };
    rewritten.unwrap_or(text)
}

impl EpubParser {
    /// この本の画像を、埋め込まずに `base` (スラッシュで終わる) から返す。
    /// [`EpubParser::resource_base`] を参照。
    pub fn serve_resources_from(&mut self, base: String) {
        self.resource_base = Some(base);
    }

    /// 渡したスパインの項目を読み、それぞれをそれだけで成り立つ HTML にして返す。本文の
    /// 文書がどこにも見つからない項目は飛ばすので、結果は `spine` より短いことがある。
    pub(super) fn load_chapters(
        &mut self,
        spine: &[SpineItem],
    ) -> Result<Vec<ChapterContent>, String> {
        let mut chapters = Vec::new();

        for item in spine {
            let Some(content) = self.read_content_document(item) else {
                continue;
            };
            // 展開量の上限は章ごとに数え直す
            self.chapter_style_budget = MAX_CHAPTER_STYLE_BYTES;
            self.inline_budget = MAX_CHAPTER_INLINE_BYTES;

            // 文書の中の href は、文書自身からの相対
            let chapter_dir = std::path::Path::new(&item.href)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();

            // どの処理も、書き換えるものが無ければ渡されたものをそのまま返す。
            // ほとんどの章には画像が無く、長い章は数 MB あるので、処理のたびに
            // マークアップを写さない
            let content = rewrite(content, |c| self.inline_stylesheets(c, &chapter_dir));
            // スタイルシートにならずに残った `<link>` は取り除く。章の文書は blob URL で
            // 読むので、残ったスタイルシートの `<link>` は読めず、CSP が止める。ところが
            // `rel="preconnect"` は CSP の対象ではなく、本の指すホストの名前を引いて TCP の
            // 接続を開く (本文からの外部通信をしないという約束に反する)。属性の書き方
            // (引用符・大文字小文字・文字参照) に左右されないよう、rel を読まずにすべて外す。
            let content = rewrite(content, strip_links);
            let content = rewrite(content, |c| {
                if !c.contains("<img") {
                    return Cow::Borrowed(c);
                }
                self.inline_sources(c, &IMG_REGEX, &chapter_dir, "img", "src", |_| false)
            });
            let content = rewrite(content, |c| {
                if !c.contains("<image") || !c.contains("xlink:href") {
                    return Cow::Borrowed(c);
                }
                self.inline_sources(
                    c,
                    &IMAGE_XLINK_REGEX,
                    &chapter_dir,
                    "image",
                    "xlink:href",
                    |_| false,
                )
            });
            // xlink:href を持つ <image> は上の処理で書き換え済みで、その属性に data: URI を
            // 持っている。ふつうの href は予備でしかなく、それも書き換えるとバイトが 2
            // 重になる。
            let content = rewrite(content, |c| {
                if !c.contains("<image") {
                    return Cow::Borrowed(c);
                }
                self.inline_sources(
                    c,
                    &IMAGE_HREF_REGEX,
                    &chapter_dir,
                    "image",
                    "href",
                    |prefix| prefix.contains("xlink:href"),
                )
            });
            // 残った url() の参照。<style> の塊か、style 属性の中。章からの相対
            let content = rewrite(content, |c| {
                if !c.contains("url") {
                    return Cow::Borrowed(c);
                }
                let dir = self.archive_dir(&chapter_dir);
                self.inline_css_urls(c, &dir)
            });

            let content = rewrite(content, disable_embedded_documents);

            chapters.push(ChapterContent {
                id: item.id.clone(),
                href: item.href.clone(),
                content,
            });
        }

        Ok(chapters)
    }

    /// アーカイブにあるままの、スパインの項目 1 つのマークアップ。表示のときに
    /// 埋め込むスタイルシートと画像は入れない。検索のため。
    pub fn content_document(
        &mut self,
        spine: &[SpineItem],
        index: usize,
    ) -> Result<String, String> {
        let item = spine
            .get(index)
            .ok_or_else(|| format!("Chapter index {} out of range", index))?;
        self.read_content_document(item)
            .ok_or_else(|| format!("Missing content document: {}", item.href))
    }

    /// スパインの項目の本文の文書。書かれたままの href、次に正規化したもの (アーカイブは
    /// エスケープしたパスを違う形で書くことがある)、次にマニフェストの代わりの連なりが
    /// 示すもの。
    fn read_content_document(&mut self, item: &SpineItem) -> Option<String> {
        let file_path = format!("{}{}", self.root_path, item.href);
        if let Ok(content) = self.read_file(&file_path) {
            return Some(content);
        }
        let normalized = self.normalize_path(&file_path);
        if let Ok(content) = self.read_file(&normalized) {
            return Some(content);
        }
        self.try_fallback_chain(&item.id)
    }

    /// `pattern` に合うものをすべて書き換え、`attr` が、画像の場所が指す画像を
    /// 指すようにする。アプリが画像を返すならリソースの URL、そうでなければバイトを `data:`
    /// URI にしたもので、`<tag {before}{attr}="..."{after}>` の形にする。
    ///
    /// パターンは、画像の場所の前の属性 (1)、画像の場所 (2)、後ろの属性
    /// (3) をとらなければならない。すでに `data:` URI のもの、前にあるもので `skip` が
    /// 断ったもの、アーカイブに無いものは、どれも書かれたとおりに残す。
    fn inline_sources<'c>(
        &mut self,
        content: &'c str,
        pattern: &Regex,
        chapter_dir: &str,
        tag: &str,
        attr: &str,
        skip: impl Fn(&str) -> bool,
    ) -> Cow<'c, str> {
        pattern.replace_all(content, |caps: &regex::Captures| {
            let before = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let src = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let after = caps.get(3).map(|m| m.as_str()).unwrap_or("");

            if src.starts_with("data:") || skip(before) {
                return caps[0].to_string();
            }

            let path = self.resolve_path(chapter_dir, src);
            if let Some(base) = self.resource_base.as_deref() {
                return match self.entry_name(&path) {
                    Some(name) => format!(
                        r#"<{} {}{}="{}{}"{}>"#,
                        tag,
                        before,
                        attr,
                        base,
                        utf8_percent_encode(&name, PATH_SEGMENT),
                        after
                    ),
                    None => caps[0].to_string(),
                };
            }
            match self.read_inline_bytes(&path) {
                Some(bytes) => format!(
                    r#"<{} {}{}="data:{};base64,{}"{}>"#,
                    tag,
                    before,
                    attr,
                    self.get_mime_type(src),
                    STANDARD.encode(&bytes),
                    after
                ),
                None => caps[0].to_string(),
            }
        })
    }

    /// `data:` URI にするために、`path` の項目を読む。残りの埋め込みの上限 (`inline_budget`、
    /// base64 にした後の大きさ) に収まらないものは、展開の途中で止めて読まない (None)。
    fn read_inline_bytes(&mut self, path: &str) -> Option<Vec<u8>> {
        let raw_limit = self.inline_budget / 4 * 3;
        let bytes = self.read_file_bytes_limited(path, raw_limit).ok()?;
        self.inline_budget -= (bytes.len() as u64).div_ceil(3) * 4;
        Some(bytes)
    }

    /// `<link rel="stylesheet">` を、スタイルシート自身の文字を入れた `<style>` の塊に
    /// 置き換える。アーカイブに無いスタイルシートはリンクのまま。
    fn inline_stylesheets<'c>(&mut self, content: &'c str, chapter_dir: &str) -> Cow<'c, str> {
        if !content.contains("<link") {
            return Cow::Borrowed(content);
        }
        struct StylesheetReplacer<'a> {
            parser: &'a mut EpubParser,
            chapter_dir: &'a str,
        }
        impl regex::Replacer for StylesheetReplacer<'_> {
            fn replace_append(&mut self, caps: &regex::Captures<'_>, dst: &mut String) {
                let before = caps.get(1).map(|m| m.as_str()).unwrap_or("");
                let href = caps.get(2).map(|m| m.as_str()).unwrap_or("");
                let after = caps.get(3).map(|m| m.as_str()).unwrap_or("");

                let css_path = self.parser.resolve_path(self.chapter_dir, href);
                match self.parser.stylesheet(&css_path) {
                    Some(css) => {
                        dst.push_str("<style>");
                        dst.push_str(css);
                        dst.push_str("</style>");
                    }
                    None => {
                        dst.push_str("<link ");
                        dst.push_str(before);
                        dst.push_str("href=\"");
                        dst.push_str(href);
                        dst.push('"');
                        dst.push_str(after);
                        dst.push_str("/>");
                    }
                }
            }
        }
        LINK_CSS_REGEX.replace_all(
            content,
            StylesheetReplacer {
                parser: self,
                chapter_dir,
            },
        )
    }

    /// 章が持つ形の `css_path` のスタイルシート。`url()` はスタイルシート自身の
    /// フォルダから解決する。本ごとに 1 回だけ書き換え、キャッシュからは借用して返す。
    ///
    /// 大きさの上限 (`MAX_STYLESHEET_BYTES`・`MAX_BOOK_STYLESHEET_BYTES`・
    /// `MAX_CHAPTER_STYLE_BYTES`) を超えるものは None (リンクのまま残り、あとで取り除かれる。
    /// 読めないスタイルシートと同じ扱いで、本は読める)。超えたものは覚えておき、同じ
    /// 参照のたびに展開し直さない。
    fn stylesheet(&mut self, css_path: &str) -> Option<&str> {
        if !self.stylesheets.contains_key(css_path) {
            self.load_stylesheet(css_path)?;
        }
        let len = self.stylesheets.get(css_path)?.len() as u64;
        if len > self.chapter_style_budget {
            return None;
        }
        self.chapter_style_budget -= len;
        self.stylesheets.get(css_path).map(String::as_str)
    }

    /// `css_path` を読んで書き換え、本の持つスタイルシートに加える。上限を超えれば None。
    fn load_stylesheet(&mut self, css_path: &str) -> Option<()> {
        if self.refused_stylesheets.contains(css_path) {
            return None;
        }
        if self.read_stylesheet(css_path).is_none() {
            self.refused_stylesheets.insert(css_path.to_string());
            return None;
        }
        Some(())
    }

    fn read_stylesheet(&mut self, css_path: &str) -> Option<()> {
        let css = self
            .read_file_limited(css_path, MAX_STYLESHEET_BYTES)
            .ok()?;
        let dir = css_path.rsplit_once('/').map_or("", |(dir, _)| dir);
        // スタイルシートの中の埋め込みは、章とは別の上限で数える (書き換えた結果が本に残るため)
        let chapter_inline =
            std::mem::replace(&mut self.inline_budget, MAX_STYLESHEET_INLINE_BYTES);
        let css = self.inline_css_urls(&css, dir).into_owned();
        self.inline_budget = chapter_inline;
        let total = self.stylesheet_bytes + css.len() as u64;
        if total > MAX_BOOK_STYLESHEET_BYTES {
            return None;
        }
        self.stylesheet_bytes = total;
        self.stylesheets.insert(css_path.to_string(), css);
        Some(())
    }

    /// スタイルシートのすべての `url()` を、それが指すものに向ける。画像とフォントは
    /// リソースのプロトコルに、アーカイブにあるそのほかのものは `data:` URI にする
    /// (プロトコルが無ければすべて data: URI)。`dir` は参照の起点になるアーカイブのフォルダ。
    /// アーカイブの何も指さない参照 (よそのアドレス、`data:` URI、前に
    /// 埋め込んだスタイルシートがすでにプロトコルに向けたもの) は書かれたとおりに残す。
    fn inline_css_urls<'c>(&mut self, css: &'c str, dir: &str) -> Cow<'c, str> {
        if !css.contains("url") {
            return Cow::Borrowed(css);
        }
        CSS_URL_REGEX.replace_all(css, |caps: &regex::Captures| {
            let src = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            self.css_url(dir, src)
                .unwrap_or_else(|| caps[0].to_string())
        })
    }

    fn css_url(&mut self, dir: &str, src: &str) -> Option<String> {
        if src.starts_with("data:") || src.starts_with('#') || src.contains("://") {
            return None;
        }
        let path = self.resolve_from(dir, src);
        let name = self.entry_name(&path)?;
        let mime = media_type(&name);
        // 画像とフォントだけを指す。それ以外 (任意の項目) を `data:` URI にしても、章の CSP が
        // 読み込まないので使い道が無く、展開して持つだけになる。
        if !crate::resources::is_served(mime) {
            return None;
        }
        if let Some(base) = &self.resource_base {
            if crate::resources::is_served(mime) {
                return Some(format!(
                    r#"url("{base}{}")"#,
                    utf8_percent_encode(&name, PATH_SEGMENT)
                ));
            }
        }
        let bytes = self.read_inline_bytes(&name)?;
        Some(format!(
            "url(data:{mime};base64,{})",
            STANDARD.encode(&bytes)
        ))
    }

    /// EPUB RS: 中心的でないメディアタイプには、代わりの連なりをたどる
    fn try_fallback_chain(&mut self, item_id: &str) -> Option<String> {
        let mut visited = std::collections::HashSet::new();
        let mut current_id = item_id.to_string();

        while !visited.contains(&current_id) {
            visited.insert(current_id.clone());

            // 借用が衝突しないよう、先にマニフェストからデータを取り出す
            let item_data = self.manifest.get(&current_id).map(|item| {
                (
                    item.media_type.clone(),
                    item.href.clone(),
                    item.fallback.clone(),
                )
            });

            if let Some((media_type_str, href, fallback)) = item_data {
                let media_type = CoreMediaType::from_media_type(&media_type_str);

                // 描ける中心的なメディアタイプなら、読み込んでみる
                if media_type.is_core_media_type() {
                    let file_path = format!("{}{}", self.root_path, href);
                    if let Ok(content) = self.read_file(&file_path) {
                        return Some(content);
                    }
                }

                // 代わりの連なりをたどる
                if let Some(fallback_id) = fallback {
                    current_id = fallback_id;
                } else {
                    break;
                }
            } else {
                break;
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::{package, sample_book, TempEpub, CH1, PNG};
    use super::super::types::*;
    use super::STANDARD;
    use base64::Engine;
    use regex::Regex;

    #[test]
    fn chapters_inline_their_stylesheets_and_images() {
        let book = sample_book();
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        let chapter = parser.load_chapter(&spine, 0).unwrap();
        let png = format!("data:image/png;base64,{}", STANDARD.encode(PNG));

        assert_eq!(chapter.id, "ch1");
        assert_eq!(chapter.href, "text/ch1.xhtml");
        assert!(!chapter.content.contains("<link"), "{}", chapter.content);
        assert!(chapter.content.contains(&format!(
            "<style>body {{ background-image: url({png}); }}</style>"
        )));
        assert!(chapter
            .content
            .contains(&format!(r#"<img src="{png}" alt="表紙">"#)));
        // data URI と見つからないリソースには触らない
        assert!(chapter
            .content
            .contains(r#"<img src="data:image/png;base64,AAAA" alt="inline"/>"#));
        assert!(chapter
            .content
            .contains(r#"<img src="../images/missing.png" alt="missing"/>"#));
    }

    #[test]
    fn chapters_point_their_images_at_the_resource_protocol_when_it_is_set() {
        let book = sample_book();
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        parser.serve_resources_from("book-resource://localhost/t0k3n/".to_string());
        let chapter = parser.load_chapter(&spine, 0).unwrap();

        assert!(
            chapter.content.contains(
                r#"<img src="book-resource://localhost/t0k3n/OEBPS/images/cover.png" alt="表紙">"#
            ),
            "{}",
            chapter.content
        );
        // スタイルシートが参照する画像も同じ
        assert!(
            chapter.content.contains(
                r#"<style>body { background-image: url("book-resource://localhost/t0k3n/OEBPS/images/cover.png"); }</style>"#
            ),
            "{}",
            chapter.content
        );
        // 見つからない画像と data URI は、やはりそのまま
        assert!(chapter
            .content
            .contains(r#"<img src="../images/missing.png" alt="missing"/>"#));
    }

    #[test]
    fn a_stylesheet_points_its_fonts_at_the_protocol_relative_to_itself() {
        // 章から 2 つ下のフォルダのスタイルシートと、その隣のフォント
        let css = r#"@font-face { font-family: "Book"; src: url("fonts/本文.woff2"); }
            h1 { background: url('../../images/cover.png'); }
            .x { background: url(missing.png); }"#;
        let book = TempEpub::new(&[
            (
                "OEBPS/content.opf",
                package(
                    "",
                    r#"<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>"#,
                    r#"<itemref idref="ch1"/>"#,
                )
                .as_bytes(),
            ),
            (
                "OEBPS/ch1.xhtml",
                br#"<html><head><link rel="stylesheet" href="styles/book/main.css"/></head><body/></html>"#,
            ),
            ("OEBPS/styles/book/main.css", css.as_bytes()),
            ("OEBPS/styles/book/fonts/本文.woff2", b"wOF2 not really a font"),
            ("OEBPS/images/cover.png", PNG),
        ]);
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        parser.serve_resources_from("book-resource://localhost/t0k3n/".to_string());
        let chapter = parser.load_chapter(&spine, 0).unwrap();

        let base = "book-resource://localhost/t0k3n/";
        assert!(
            chapter.content.contains(&format!(
                r#"url("{base}OEBPS/styles/book/fonts/%E6%9C%AC%E6%96%87.woff2")"#
            )),
            "{}",
            chapter.content
        );
        assert!(chapter
            .content
            .contains(&format!(r#"url("{base}OEBPS/images/cover.png")"#)));
        assert!(chapter.content.contains("url(missing.png)"));
        assert!(!chapter.content.contains("base64"));

        // 本ごとに 1 回だけ作り、どの章でも同じもの
        assert_eq!(parser.stylesheets.len(), 1);
        assert_eq!(
            parser.load_chapter(&spine, 0).unwrap().content,
            chapter.content
        );
    }

    #[test]
    fn chapters_with_percent_encoded_hrefs_inline_svg_images() {
        let book = sample_book();
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        let chapter = parser.load_chapter(&spine, 1).unwrap();
        let png = format!("data:image/png;base64,{}", STANDARD.encode(PNG));

        assert_eq!(chapter.id, "ch2");
        assert!(
            chapter.content.contains(&format!(r#"xlink:href="{png}""#)),
            "{}",
            chapter.content
        );
    }

    #[test]
    fn chapters_lose_the_links_that_are_left_over_in_the_head() {
        // preconnect は CSP が止めない。どんな書き方でも、タグごと外す
        let head = concat!(
            r#"<link rel="preconnect" href="https://tracker.invalid"/>"#,
            r#"<LINK REL=dns-prefetch HREF=//tracker.invalid>"#,
            "<link\nrel='prefetch'\nhref='http://tracker.invalid/x'\n/>",
            r#"<link rel="&#112;reconnect" href="http://tracker.invalid">"#,
            r#"<link/rel=preconnect href=http://tracker.invalid>"#,
            r#"<link rel="stylesheet" href="../css/missing.css"/>"#,
            r#"<link title="a>b" rel="preconnect" href="http://tracker.invalid">"#,
        );
        let ch = format!(
            r#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>{head}</head><body><p>linkage <linked>x</linked> &lt;link rel="preconnect"&gt;</p></body></html>"#
        );
        let opf = package(
            "",
            r#"<item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>"#,
            r#"<itemref idref="ch1"/>"#,
        );
        let book = TempEpub::new(&[
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/text/ch1.xhtml", ch.as_bytes()),
        ]);
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        let chapter = parser.load_chapter(&spine, 0).unwrap();

        // どの `<link` も残らない (引用符の中の `>` で切れた残りは、タグにならない文字になるだけ)
        let tag = Regex::new(r"(?i)<link[\s/>]").unwrap();
        assert!(!tag.is_match(&chapter.content), "{}", chapter.content);
        // 本文の文字と、よく似た名前のタグ・文字参照は残る
        assert!(chapter
            .content
            .contains("<p>linkage <linked>x</linked> &lt;link rel=\"preconnect\"&gt;</p>"));
    }

    #[test]
    fn stripping_links_cannot_leave_a_new_one_behind() {
        assert_eq!(
            super::strip_links("<li<link>nk rel=preconnect href=http://h>x"),
            "x"
        );
        assert_eq!(
            super::strip_links(r#"<link title="<link rel=preconnect href=x>">y"#),
            r#"">y"#
        );
        // 何も無ければ写さない
        assert!(matches!(
            super::strip_links("<p>no links</p>"),
            std::borrow::Cow::Borrowed(_)
        ));
    }

    #[test]
    fn chapter_index_out_of_range_is_an_error() {
        let book = sample_book();
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();

        assert_eq!(
            parser.load_chapter(&spine, 2).err(),
            Some("Chapter index 2 out of range".to_string())
        );
    }

    #[test]
    fn missing_content_documents_use_their_manifest_fallback() {
        let opf = package(
            "",
            r#"<item id="broken" href="text/broken.xhtml" media-type="application/xhtml+xml" fallback="ch1"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="loop-a" href="text/a.xhtml" media-type="application/xhtml+xml" fallback="loop-b"/>
    <item id="loop-b" href="text/b.xhtml" media-type="application/xhtml+xml" fallback="loop-a"/>"#,
            r#"<itemref idref="broken"/><itemref idref="loop-a"/>"#,
        );
        let book = TempEpub::new(&[
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/text/ch1.xhtml", CH1.as_bytes()),
        ]);
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();

        let chapter = parser.load_chapter(&spine, 0).unwrap();
        assert_eq!(chapter.id, "broken");
        assert!(chapter.content.contains("<p>本文</p>"));

        // 代わりの連なりが輪になっていても、いつまでも回らずに終わる
        assert_eq!(
            parser.load_chapter(&spine, 1).err(),
            Some("Failed to load chapter".to_string())
        );
    }

    #[test]
    fn resource_paths_resolve_against_the_package_directory() {
        let book = sample_book();
        let mut parser = book.parser();
        parser.open().unwrap();

        assert_eq!(
            parser.resolve_path("text", "../images/a.png"),
            "OEBPS/images/a.png"
        );
        assert_eq!(
            parser.resolve_path("text", "/images/a.png"),
            "OEBPS/images/a.png"
        );
        assert_eq!(
            parser.resolve_path("", "images/a%20b.png"),
            "OEBPS/images/a b.png"
        );
        assert_eq!(parser.normalize_path("a/./b/../c//d"), "a/c/d");
        assert_eq!(parser.normalize_path("../../escape.png"), "escape.png");
    }

    #[test]
    fn mime_types_follow_the_file_extension() {
        let book = sample_book();
        let parser = book.parser();

        assert_eq!(parser.get_mime_type("images/COVER.JPG"), "image/jpeg");
        assert_eq!(parser.get_mime_type("fonts/a.woff2"), "font/woff2");
        assert_eq!(parser.get_mime_type("audio/a.m4a"), "audio/mp4");
        assert_eq!(
            parser.get_mime_type("no-extension"),
            "application/octet-stream"
        );
    }

    #[test]
    fn core_media_types_are_recognised() {
        assert_eq!(
            CoreMediaType::from_media_type("application/font-woff"),
            CoreMediaType::Woff
        );
        assert!(CoreMediaType::from_media_type("image/webp").is_core_media_type());
        assert!(!CoreMediaType::from_media_type("application/pdf").is_core_media_type());
    }

    /// 章 1 つ (`ch1.xhtml`、`head` を `<head>` に入れる) と、`files` だけの本。
    fn book_with(head: &str, files: &[(String, Vec<u8>)]) -> TempEpub {
        let opf = package(
            "",
            r#"<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>"#,
            r#"<itemref idref="ch1"/>"#,
        );
        let ch1 = format!("<html><head>{head}</head><body><p>本文</p></body></html>");
        let mut entries: Vec<(&str, &[u8])> = vec![
            ("OEBPS/content.opf", opf.as_bytes()),
            ("OEBPS/ch1.xhtml", ch1.as_bytes()),
        ];
        entries.extend(files.iter().map(|(n, d)| (n.as_str(), d.as_slice())));
        TempEpub::new(&entries)
    }

    fn first_chapter(book: &TempEpub) -> (super::EpubParser, String) {
        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        let chapter = parser.load_chapter(&spine, 0).unwrap();
        (parser, chapter.content)
    }

    const MIB: usize = 1024 * 1024;

    #[test]
    fn a_stylesheet_over_its_limit_is_dropped_without_being_kept() {
        // 展開すると 4 MiB を超える CSS。ZIP ではごく小さい
        let css = vec![b' '; super::MAX_STYLESHEET_BYTES as usize + 1];
        let book = book_with(
            r#"<link rel="stylesheet" href="big.css"/>"#,
            &[("OEBPS/big.css".to_string(), css)],
        );
        let (parser, content) = first_chapter(&book);

        assert!(!content.contains("<style>"), "{}", content.len());
        assert!(!content.contains("<link"));
        assert!(parser.stylesheets.is_empty());
        assert_eq!(parser.stylesheet_bytes, 0);
    }

    #[test]
    fn stylesheets_stop_being_kept_at_the_per_book_limit() {
        // 3 MiB のスタイルシート 8 つ (合計 24 MiB) をリンクする 1 つの章
        let files: Vec<(String, Vec<u8>)> = (0..8)
            .map(|i| (format!("OEBPS/s{i}.css"), vec![b' '; 3 * MIB]))
            .collect();
        let head: String = (0..8)
            .map(|i| format!(r#"<link rel="stylesheet" href="s{i}.css"/>"#))
            .collect();
        let (parser, content) = first_chapter(&book_with(&head, &files));

        assert_eq!(content.matches("<style>").count(), 5);
        assert!(parser.stylesheet_bytes <= super::MAX_BOOK_STYLESHEET_BYTES);
        assert_eq!(parser.stylesheets.len(), 5);
        assert!(content.len() <= 16 * MIB + 1024);
    }

    #[test]
    fn one_chapter_cannot_repeat_a_stylesheet_past_its_limit() {
        // 同じ 3 MiB のスタイルシートを 14 回リンクしても、章に入るのは 32 MiB まで
        let files = vec![("OEBPS/s.css".to_string(), vec![b' '; 3 * MIB])];
        let head = r#"<link rel="stylesheet" href="s.css"/>"#.repeat(14);
        let (parser, content) = first_chapter(&book_with(&head, &files));

        assert_eq!(content.matches("<style>").count(), 10);
        assert!(content.len() <= 32 * MIB + 1024);
        assert_eq!(parser.stylesheets.len(), 1);
    }

    #[test]
    fn css_does_not_inline_entries_that_are_not_images_or_fonts() {
        // 1 MiB の .bin を 40 個指す。読まず、書かれたままにする (プロトコルの有無によらない)
        let mut css = String::new();
        let mut files = vec![];
        for i in 0..40 {
            css.push_str(&format!(".c{i} {{ background: url(b{i}.bin); }}\n"));
            files.push((format!("OEBPS/b{i}.bin"), vec![0u8; MIB]));
        }
        files.push(("OEBPS/s.css".to_string(), css.into_bytes()));
        let book = book_with(r#"<link rel="stylesheet" href="s.css"/>"#, &files);

        let (_, content) = first_chapter(&book);
        assert!(!content.contains("base64"));
        assert!(content.contains("url(b39.bin)"));

        let mut parser = book.parser();
        let (_, spine) = parser.open().unwrap();
        parser.serve_resources_from("book-resource://localhost/t0k3n/".to_string());
        let content = parser.load_chapter(&spine, 0).unwrap().content;
        assert!(!content.contains("base64"));
        assert!(content.contains("url(b39.bin)"));
    }

    #[test]
    fn data_uris_in_a_stylesheet_stop_at_the_inline_limit() {
        // プロトコルが無いとき、1 MiB の画像 30 枚 (base64 で約 40 MiB) を指す CSS
        let mut css = String::new();
        let mut files = vec![];
        for i in 0..30 {
            css.push_str(&format!(".c{i} {{ background: url(../img/p{i}.png); }}\n"));
            files.push((format!("OEBPS/img/p{i}.png"), vec![0u8; MIB]));
        }
        files.push(("OEBPS/css/s.css".to_string(), css.into_bytes()));
        let book = book_with(r#"<link rel="stylesheet" href="css/s.css"/>"#, &files);

        let (parser, content) = first_chapter(&book);
        let inlined = content.matches("base64,").count();
        assert!(inlined > 0 && inlined < 30, "{inlined}");
        assert!(content.len() as u64 <= super::MAX_STYLESHEET_INLINE_BYTES + MIB as u64);
        assert!(content.contains("url(../img/p29.png)"));
        assert!(parser.stylesheet_bytes <= super::MAX_BOOK_STYLESHEET_BYTES);
    }

    #[test]
    fn img_data_uris_in_a_chapter_stop_at_the_inline_limit() {
        // プロトコルが無いとき、1 MiB の画像 40 枚を指す章
        let mut body = String::new();
        let mut files = vec![];
        for i in 0..40 {
            body.push_str(&format!(r#"<img src="p{i}.png" alt="{i}"/>"#));
            files.push((format!("OEBPS/p{i}.png"), vec![0u8; MIB]));
        }
        let book = book_with(&body, &files);

        let (_, content) = first_chapter(&book);
        let inlined = content.matches("base64,").count();
        assert!(inlined > 0 && inlined < 40, "{inlined}");
        assert!(content.len() as u64 <= super::MAX_CHAPTER_INLINE_BYTES + MIB as u64);
        assert!(content.contains(r#"<img src="p39.png" alt="39"/>"#));
    }
}
