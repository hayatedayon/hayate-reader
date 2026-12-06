//! Aozora Bunko plain text, read as if it were a book.
//!
//! The archive publishes its works as one .txt file per work, written in a
//! notation of its own. Nothing about it resembles an EPUB - there is no
//! package document, no spine and no chapters - so this module invents the
//! parts a reader needs and hands back the same types the EPUB side does,
//! which is what lets the rest of the app stay unaware of the format.
//!
//! | Module      | Layer                                                    |
//! | ----------- | -------------------------------------------------------- |
//! | [`text`]    | The file: its encoding, and where the work begins and ends |
//! | [`markup`]  | The notation (ruby, 注記, page breaks) → XHTML            |
//! | here        | Cutting the work into chapters, and the book info         |
//!
//! The work is converted once, when the file is opened: it is a few megabytes
//! at most, and doing it up front is what makes a chapter cost nothing to
//! reach.

mod images;
mod jisx0213;
mod markup;
mod text;

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use std::collections::HashMap;
use std::path::Path;

use crate::epub::types::{
    ChapterContent, Creator, EpubBookInfo, EpubMetadata, RenditionLayout, SpineItem, TocItem,
};
use markup::Piece;
pub use text::{looks_like_aozora, MAX_TEXT_BYTES};

/// 章は、ページを数える前にまるごと組むので、改ページの無い作品も、
/// 章がこの大きさになったら切る。文庫でおよそ 20 ページ。
const MAX_CHAPTER_BYTES: usize = 48 * 1024;

/// 目次が持てる項目の数。すべての行が見出しの作品でも、サイドバーを埋め尽くさないように
const MAX_TOC_ENTRIES: usize = 2000;

/// 挿絵の URL のトークンが決まる前に仮で埋めておく接頭辞。
/// 本文の文字は `<` がエスケープされるので、この属性付きタグの形で衝突することはない。
const IMAGE_BASE_PLACEHOLDER: &str = "\x00hayate-aozora-base\x00/";
const IMAGE_SRC_PLACEHOLDER_PREFIX: &str =
    "<img class=\"aozora-illustration\" src=\"\x00hayate-aozora-base\x00/";

/// 開いた青空文庫のテキスト。作品全体を変換し終えたもの。
pub struct AozoraBook {
    /// 各章の本文。周りの文書は含まない
    chapters: Vec<String>,
    /// 注記の名前 → ZIP の中で確かめた名前。配信してよい画像の一覧にもなる。
    image_names: HashMap<String, String>,
}

/// 組んでいる途中の章 1 つ。
#[derive(Default)]
struct Chapter {
    html: String,
    horizontal: bool,
    /// 拡張した注記を適用する前の HTML の大きさ。章を切る基準は変えない。
    original_bytes: usize,
    /// この章で見つけた見出し。出てきた順
    headings: Vec<Heading>,
}

struct ChapterLine {
    html: String,
    horizontal: bool,
    newline: bool,
}

impl Chapter {
    /// 横組みの段落をひとまとめにする。タグの間に新しい空白を足さない。
    fn push_line(&mut self, line: ChapterLine) {
        if self.horizontal != line.horizontal {
            self.end_horizontal();
            if line.horizontal {
                self.html
                    .push_str("<div class=\"aozora-horizontal aozora-horizontal-block\">");
                self.horizontal = true;
            }
        }
        self.html.push_str(&line.html);
        if line.newline {
            self.html.push('\n');
        }
    }

    fn extend_lines(&mut self, lines: impl IntoIterator<Item = ChapterLine>) {
        for line in lines {
            self.push_line(line);
        }
    }

    fn end_horizontal(&mut self) {
        if std::mem::take(&mut self.horizontal) {
            self.html.push_str("</div>");
        }
    }
}

/// A heading, and the id its element carries so that the table of contents
/// can point at it rather than at the chapter it happens to be in: a chapter
/// is cut at page breaks, and holds as many headings as fall between two of
/// them - 『こころ』 has 一 to 九 in its first.
struct Heading {
    level: u8,
    label: String,
    anchor: String,
}

impl AozoraBook {
    /// ファイルを読み、本がどんな形かを求める。
    pub fn open(path: &str) -> Result<(EpubBookInfo, Self), String> {
        let document = text::read(Path::new(path))?;
        Ok(Self::from_document(path, document, &mut |_| None))
    }

    /// zip の中の単独のテキスト (`zip_book.rs` が見分けて読んだバイト列) を、青空文庫の印が
    /// 無くても直接の `.txt` と同じ変換で開く。本として
    /// 扱うのは zip のファイルそのもので、題名が無いときの名前も zip の名前から付ける。
    pub fn open_zip_text(path: &str, text: crate::zip_book::ZipText) -> (EpubBookInfo, Self) {
        let document = text::document_of(&text.bytes);
        let mut images = images::ZipImages::new(text.archive, &text.name);
        // 開くときに 1 度だけ変換し、確認できた挿絵には仮の URL 接頭辞を入れておく。
        // トークンが決まったら `serve_resources_from` で挿絵のある章だけ差し替える。
        let (info, mut book) = Self::from_document(path, document, &mut |name| {
            images.check(name).map(|entry| {
                format!(
                    "{IMAGE_BASE_PLACEHOLDER}{}",
                    utf8_percent_encode(&entry, NON_ALPHANUMERIC)
                )
            })
        });
        book.image_names = images.into_names();
        (info, book)
    }

    fn from_document(
        path: &str,
        document: text::Document,
        images: &mut dyn FnMut(&str) -> Option<String>,
    ) -> (EpubBookInfo, Self) {
        let chapters = split(markup::convert_with_images(&document.lines, images));

        let title = if document.title.trim().is_empty() {
            Path::new(path)
                .file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
                .unwrap_or_else(|| "Untitled".to_string())
        } else {
            document.title.clone()
        };

        let spine: Vec<SpineItem> = (0..chapters.len())
            .map(|index| SpineItem {
                id: format!("aozora-{}", index),
                href: href(index),
                linear: true,
                properties: Vec::new(),
            })
            .collect();

        let info = EpubBookInfo {
            metadata: EpubMetadata {
                title,
                author: document.author.clone(),
                // 表示用。原著者と翻訳者 (識別子は、上の `author` だけから作る)
                authors: document
                    .authors
                    .iter()
                    .map(|name| Creator {
                        name: name.clone(),
                        role: String::new(),
                    })
                    .collect(),
                language: "ja".to_string(),
                // 青空文庫は縦書きで組み、縦書きはページを右から左へめくる。
                direction: "rtl".to_string(),
                writing_mode: "vertical-rl".to_string(),
                identifier: identifier(&document.title, &document.author),
                layout: RenditionLayout::Reflowable,
                ..Default::default()
            },
            toc: toc(&chapters),
            total_chapters: spine.len(),
            spine: spine.clone(),
            validation_messages: Vec::new(),
            fingerprint: String::new(),
            open_id: 0,
        };

        (
            info,
            Self {
                chapters: chapters.into_iter().map(|chapter| chapter.html).collect(),
                image_names: HashMap::new(),
            },
        )
    }

    pub fn load_chapter(&self, index: usize) -> Result<ChapterContent, String> {
        let body = self
            .chapters
            .get(index)
            .ok_or_else(|| format!("Chapter index {} out of range", index))?;
        Ok(ChapterContent {
            id: format!("aozora-{}", index),
            href: href(index),
            content: document(body),
        })
    }
}

impl AozoraBook {
    pub fn serve_resources_from(&mut self, base: String) {
        if self.image_names.is_empty() {
            return;
        }
        let target = format!(
            "<img class=\"aozora-illustration\" src=\"{}",
            markup::attribute(&base)
        );
        for chapter in &mut self.chapters {
            if chapter.contains(IMAGE_SRC_PLACEHOLDER_PREFIX) {
                *chapter = chapter.replace(IMAGE_SRC_PLACEHOLDER_PREFIX, &target);
            }
        }
    }

    pub fn resources(&self, path: &str) -> Option<crate::resources::ArchiveResources> {
        (!self.image_names.is_empty()).then(|| {
            crate::resources::ArchiveResources::new(
                path,
                crate::resources::Servable::Illustrations(
                    self.image_names.values().cloned().collect(),
                ),
            )
        })
    }

    /// 章 1 つの本文のマークアップ。検索のため。
    pub fn chapter_markup(&self, index: usize) -> Result<&str, String> {
        self.chapters
            .get(index)
            .map(String::as_str)
            .ok_or_else(|| format!("Chapter index {} out of range", index))
    }

    pub fn chapter_count(&self) -> usize {
        self.chapters.len()
    }
}

fn href(index: usize) -> String {
    format!("aozora-{:04}.xhtml", index)
}

/// 移動したファイルは、見出しが言うことで見分ける。テキストのファイルは自分の識別子を
/// 持たないため。見出しが何も言わなければ空で、共有の読書位置のファイルはそれを「パスで
/// 合わせる」と読む。
fn identifier(title: &str, author: &str) -> String {
    if title.trim().is_empty() {
        return String::new();
    }
    format!("aozora:{}:{}", title.trim(), author.trim())
}

/// 作品を章に切る。
///
/// 自分で改ページを示す作品は、そこでだけ切る。示さない作品は代わりに見出しで切る。
/// どちらでも、[`MAX_CHAPTER_BYTES`] を超えた章は次の行で切る。長編 1 冊をまるごと持つ章は、
/// 最初のページを出す前に全体を組まなければならなくなる。
///
/// 章の最初と最後に続く空行は、章に入れない (途中の空行はそのまま)。最後の空行は、最後の
/// ページが行でちょうど埋まったとき、それだけを次のページに送り、本文の無い空白のページを
/// 作る。最初の空行は、ページの頭に余白を作るだけで、改ページの後の空きは利用者が書いたもの
/// ではない。章を切る場所は変えず、切った章の両端から取り除く。
fn split(pieces: Vec<Piece>) -> Vec<Chapter> {
    let has_page_breaks = pieces.iter().any(|piece| matches!(piece, Piece::PageBreak));
    let mut chapters: Vec<Chapter> = Vec::new();
    let mut current = Chapter::default();
    // 章の中にある、まだ章に入れていない空行。後ろに本文が続けば入れ、章が終われば捨てる
    let mut blanks = Vec::new();
    let mut blank_bytes = 0;
    // 章の端の空行は改行ごと取り除くが、その行に挿絵があれば文字を持たない要素だけ残す。
    let mut edge_images = Vec::new();
    let mut headings = 0;

    for piece in pieces {
        match piece {
            Piece::PageBreak => {
                current.extend_lines(edge_images.drain(..));
                current.end_horizontal();
                if current.original_bytes > 0 {
                    chapters.push(std::mem::take(&mut current));
                }
                blanks.clear();
                blank_bytes = 0;
            }
            Piece::Paragraph(paragraph) => {
                let original = paragraph.original();
                let starts_section = !has_page_breaks
                    && original.heading.is_some_and(|level| level <= 2)
                    && current.original_bytes > 0;
                if starts_section || current.original_bytes >= MAX_CHAPTER_BYTES {
                    current.extend_lines(edge_images.drain(..));
                    current.end_horizontal();
                    chapters.push(std::mem::take(&mut current));
                    blanks.clear();
                    blank_bytes = 0;
                }
                if original.is_blank() {
                    if original.omitted() && paragraph.is_blank() {
                        continue;
                    }
                    if !paragraph.is_blank() {
                        edge_images.push(ChapterLine {
                            html: paragraph.html(None),
                            horizontal: paragraph.horizontal,
                            newline: false,
                        });
                    }
                    if current.original_bytes > 0 {
                        blanks.push(ChapterLine {
                            html: paragraph.html(None),
                            horizontal: paragraph.horizontal,
                            newline: !original.omitted(),
                        });
                        if !original.omitted() {
                            blank_bytes += original.html(None).len() + 1;
                        }
                    }
                    continue;
                }
                if current.original_bytes == 0 {
                    current.extend_lines(edge_images.drain(..));
                }
                edge_images.clear();
                current.extend_lines(blanks.drain(..));
                current.original_bytes += std::mem::take(&mut blank_bytes);
                let mut anchor = None;
                if let Some(level) = paragraph.heading {
                    let label = paragraph
                        .heading_label
                        .as_deref()
                        .unwrap_or(&paragraph.text)
                        .trim()
                        .to_string();
                    if !label.is_empty() {
                        let heading = Heading {
                            level,
                            label,
                            anchor: format!("heading-{}", headings),
                        };
                        headings += 1;
                        anchor = Some(heading.anchor.clone());
                        current.headings.push(heading);
                    }
                }
                current.push_line(ChapterLine {
                    html: paragraph.html(anchor.as_deref()),
                    horizontal: paragraph.horizontal,
                    newline: true,
                });
                current.original_bytes += original.html(anchor.as_deref()).len() + 1;
            }
        }
    }
    current.extend_lines(edge_images);
    current.end_horizontal();
    if current.original_bytes > 0 {
        chapters.push(current);
    } else if let Some(last) = chapters.last_mut() {
        last.html.push_str(&current.html);
    } else if !current.html.is_empty() {
        chapters.push(current);
    }
    if chapters.is_empty() {
        chapters.push(Chapter::default());
    }
    chapters
}

/// The headings of every chapter, nested by their level.
///
/// The levels a work uses are its own business - one may go straight to a
/// 中見出し and never write a 大見出し - so nesting follows the headings
/// seen so far rather than the level numbers: `open` holds the level of each
/// heading on the path to the last one, and a heading goes under those that
/// are still above it.
fn toc(chapters: &[Chapter]) -> Vec<TocItem> {
    let mut root: Vec<TocItem> = Vec::new();
    let mut open: Vec<u8> = Vec::new();
    let mut count = 0;
    for (index, chapter) in chapters.iter().enumerate() {
        for heading in &chapter.headings {
            if count >= MAX_TOC_ENTRIES {
                return root;
            }
            while open.last().is_some_and(|last| *last >= heading.level) {
                open.pop();
            }
            let item = TocItem {
                id: format!("nav-{}", count),
                label: heading.label.clone(),
                href: format!("{}#{}", href(index), heading.anchor),
                children: Vec::new(),
            };
            insert(&mut root, &open, item);
            open.push(heading.level);
            count += 1;
        }
    }
    root
}

/// `open` が示す深さに見出しを足す。途中の段ごとに、最後の見出しの下に。
fn insert(list: &mut Vec<TocItem>, open: &[u8], item: TocItem) {
    match open.split_first() {
        Some((_, rest)) => match list.last_mut() {
            Some(parent) => insert(&mut parent.children, rest, item),
            None => list.push(item),
        },
        None => list.push(item),
    }
}

/// 変換した章が持つスタイル。わざと少なくしてある。リーダーはこの後に自分の
/// テーマ・フォント・ページ分けの CSS を差し込む (`src/reader/chapterHtml.ts` を参照)。
/// ここにあるのは、そちらが言わないこと (見出しや傍点の見え方) か、書字方向なら、縦書きの
/// 本だとそちらに伝えるものだけ。見出しの余白と行の高さは書かない（クラスの規則はリーダーの
/// 規則に勝ってしまい、見出しが行の格子から外れる。リーダーが行送りの整数倍で決める）。
const STYLES: &str = "\
html { writing-mode: vertical-rl; }
body { writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; text-orientation: mixed; }
body p.line { margin: 0; }
body .heading { margin-inline: 0; font-weight: bold; }
body h1.heading { font-size: 1.6em; }
body h2.heading { font-size: 1.3em; }
body h3.heading { font-size: 1.1em; }
body .sesame { font-style: normal; -webkit-text-emphasis: filled sesame; text-emphasis: filled sesame; }
body .underline { text-decoration: underline; }
body .aozora-dots { font-style: normal; }
body .aozora-dots-left { text-emphasis-position: under left; }
body .aozora-line:not(.aozora-line-chain) { text-decoration-line: underline; text-underline-position: under right; text-underline-offset: 0.14em; }
body .aozora-line-double { text-decoration-style: double; }
body .aozora-line-dashed { text-decoration-style: dashed; }
body .aozora-line-wavy { text-decoration-style: wavy; }
body .aozora-line-left:not(.aozora-line-chain) { text-underline-position: under left; }
body .italic { font-style: italic; }
body .aozora-tcy { text-combine-upright: all; }
/* 字を動かすのは配置だけ。vertical-align の sub/super で行の厚みを変えない。 */
body .aozora-script, body .aozora-small-kana { font-size: 0.7em; line-height: 0; vertical-align: baseline; position: relative; }
body sup.aozora-script { inset-block-start: -0.45em; }
body sub.aozora-script { inset-block-start: 0.3em; }
body .aozora-caption { font-size: 0.85em; line-height: 0; }
body .aozora-inline-frame { border: 1px solid currentColor; padding-inline: 0.12em; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
body .gaiji { font-size: 0.85em; }
/* 罫囲み。行 (p) ごとに、行の向きの両端 (縦書きは上と下) に罫を引き、最初の行は前の側、最後の行は後ろの側にも引く。\
   罫は行の厚みを増やすので、最初と最後の行は同じ太さの負の余白で打ち消し、行の格子をずらさない。\
   字詰めと重ねると、囲みも同じ字数になる。 */
body .aozora-frame { border-inline: 1px solid currentColor; padding-inline: 0.5em; }
body p.line.aozora-frame-first { border-block-start: 1px solid currentColor; margin-block-start: -1px; }
body p.line.aozora-frame-last { border-block-end: 1px solid currentColor; margin-block-end: -1px; }
/* 同行見出しは本文と同じ行に続く太字。窓見出しは段落の頭に置いて、本文を回り込ませる。行の高さを変えないよう、\
   字の大きさは変えない。 */
body .aozora-inline-heading { font-weight: bold; }
body .aozora-window-heading { float: inline-start; font-weight: bold; margin-inline-end: 0.5em; margin-block-end: 0.5em; }
";

fn document(body: &str) -> String {
    format!(
        "<!DOCTYPE html>\n<html lang=\"ja\">\n<head>\n<meta charset=\"utf-8\" />\n<style>\n{}</style>\n</head>\n<body>\n{}</body>\n</html>",
        STYLES, body
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn images_and_labels_preserve_chapter_boundaries_and_every_text_node() {
        fn text(html: &str) -> String {
            let mut reader = quick_xml::Reader::from_str(html);
            let mut out = String::new();
            loop {
                match reader.read_event().unwrap() {
                    quick_xml::events::Event::Text(text) => out.push_str(&text),
                    quick_xml::events::Event::Eof => return out,
                    _ => {}
                }
            }
        }
        let image = "［＃挿絵（fig.png）入る］";
        let caption = "［＃「山と川」のキャプション付きの図（fig.png、横321×縦456）入る］";
        for lines in [
            vec![
                image.into(),
                "前𠮷".into(),
                image.into(),
                "後".into(),
                caption.into(),
            ],
            vec![format!("前{image}後{caption}末尾")],
            vec![
                "写真の前".into(),
                "［＃写真（a.jpg）入る］".into(),
                "写真の後".into(),
            ],
            vec![
                "前".into(),
                "［＃挿絵（中見出し.png）入る］".into(),
                "後".into(),
            ],
            vec![
                "山と川".into(),
                "［＃「山と川」のキャプション付きの図（中見出し.png）入る］".into(),
                "後".into(),
            ],
            vec![image.into(), "［＃改ページ］".into(), image.into()],
            vec!["前".into(), "［＃改ページ］".into(), image.into()],
            (0..2000).map(|i| format!("{i}本文{image}続き")).collect(),
        ] {
            let original = split(markup::convert(&lines));
            for found in [false, true] {
                let actual = split(markup::convert_with_images(&lines, &mut |_| {
                    found.then(|| "book-resource://localhost/token/fig.png".into())
                }));
                assert_eq!(actual.len(), original.len());
                for (actual, original) in actual.iter().zip(&original) {
                    assert_eq!(text(&actual.html), text(&original.html));
                }
                assert!(actual
                    .iter()
                    .any(|chapter| chapter.html.contains("aozora-")));
            }
        }
    }

    #[test]
    fn additional_notation_does_not_move_chapter_boundaries_or_newline_offsets() {
        let mut lines = vec![
            "前𠮷".to_string(),
            "［＃縦中横］".into(),
            "20".into(),
            "［＃縦中横終わり］".into(),
            "後".into(),
        ];
        lines.extend(
            (0..2000)
                .map(|i| format!("{i}［＃「{i}」は縦中横］春［＃「春」は２段階大きな文字］の文")),
        );
        let after = split(markup::convert_with_images(&lines, &mut |_| None));
        assert!(after[0].html.contains("</p>\n\n<p"));
        assert!(after[0].html.contains("aozora-size"));
        let plain = split(markup::convert(
            &lines
                .iter()
                .enumerate()
                .map(|(i, line)| match i {
                    1 => String::new(),
                    3 => "［＃縦中横終わり］".into(),
                    5.. => format!("{}春の文", i - 5),
                    _ => line.to_owned(),
                })
                .collect::<Vec<_>>(),
        ));
        assert_eq!(after.len(), plain.len());
        for (annotated, undecorated) in after.iter().zip(&plain) {
            assert_eq!(annotated.original_bytes, undecorated.original_bytes);
            let text = |html: &str| {
                let mut reader = quick_xml::Reader::from_str(html);
                let mut value = String::new();
                while let Ok(event) = reader.read_event() {
                    match event {
                        quick_xml::events::Event::Text(text) => value.push_str(&text),
                        quick_xml::events::Event::Eof => break,
                        _ => {}
                    }
                }
                value
            };
            assert_eq!(text(&annotated.html), text(&undecorated.html));
        }
    }

    #[test]
    fn horizontal_paragraphs_share_a_block_that_closes_at_chapter_boundaries() {
        let lines = [
            "前",
            "［＃横組み］",
            "一行目",
            "",
            "二行目",
            "［＃改ページ］",
            "三行目",
            "［＃ここで横組み終わり］",
            "後",
        ];
        let chapters = split(markup::convert_with_images(
            &lines.map(str::to_string),
            &mut |_| None,
        ));
        let open = "<div class=\"aozora-horizontal aozora-horizontal-block\">";
        assert!(chapters[0]
            .html
            .contains(&format!("\n\n{open}<p class=\"line\">一行目")));
        assert!(chapters[0].html.ends_with("二行目</p>\n</div>"));
        assert!(chapters[1].html.starts_with(open));
        assert!(chapters[1]
            .html
            .contains("三行目</p>\n</div><p class=\"line\">後"));
    }

    fn write_file(text: &str) -> tempfile::NamedTempFile {
        let mut file = tempfile::NamedTempFile::new().expect("temp file");
        file.write_all(text.as_bytes()).expect("write");
        file
    }

    const WORK: &str = concat!(
        "銀河鉄道の夜\n",
        "宮沢賢治\n",
        "\n",
        "-------------------------------------------------------\n",
        "【テキスト中に現れる記号について】\n",
        "-------------------------------------------------------\n",
        "\n",
        "一、午后《ごご》の授業［＃「一、午后の授業」は中見出し］\n",
        "\n",
        "　ではみなさんは。\n",
        "［＃改ページ］\n",
        "二、活版所［＃「二、活版所」は中見出し］\n",
        "\n",
        "　ジョバンニが。\n",
        "\n",
        "底本：「銀河鉄道の夜」\n",
    );

    #[test]
    fn a_work_becomes_a_book_with_one_chapter_per_page_break() {
        let file = write_file(WORK);
        let (info, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");

        assert_eq!(info.metadata.title, "銀河鉄道の夜");
        assert_eq!(info.metadata.author, "宮沢賢治");
        assert_eq!(info.metadata.writing_mode, "vertical-rl");
        assert_eq!(info.total_chapters, 2);
        assert_eq!(info.toc.len(), 2);
        assert_eq!(info.toc[0].label, "一、午后の授業");
        assert_eq!(
            info.toc[1].href,
            format!("{}#heading-1", info.spine[1].href)
        );

        let chapter = book.load_chapter(0).expect("chapter");
        assert!(chapter.content.contains("writing-mode: vertical-rl"));
        assert!(chapter.content.contains("<ruby>午后<rt>ごご</rt></ruby>"));
        assert!(chapter.content.contains("ではみなさんは。"));
        assert!(!chapter.content.contains("ジョバンニ"));
    }

    #[test]
    fn a_translated_work_lists_both_names_but_keeps_its_identifier() {
        let file = write_file(concat!(
            "貧しき人々\nBEDNYE LYUDI\nフョードル・ドストエフスキー\n神西清訳\n\n",
            "　本文。\n",
        ));
        let (info, _) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        let m = &info.metadata;
        // 表示用の一覧は、原著者と翻訳者
        let names: Vec<&str> = m.authors.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["フョードル・ドストエフスキー", "神西清訳"]);
        // 識別子に使う著者は、これまでどおり原著者 1 人だけ。識別子の形も変わらない
        assert_eq!(m.author, "フョードル・ドストエフスキー");
        assert_eq!(
            m.identifier,
            "aozora:貧しき人々:フョードル・ドストエフスキー"
        );
        // 青空文庫の本の識別子は固定した見本どおり (shared-format の見本の著者は 1 人のものだけなので、ここで直接)
        assert_eq!(identifier("貧しき人々", &m.author), m.identifier);
    }

    #[test]
    fn every_heading_in_a_chapter_can_be_pointed_at() {
        let text = concat!(
            "題名\n著者\n\n",
            "一［＃「一」は小見出し］\n",
            "　本文。\n",
            "二［＃「二」は小見出し］\n",
            "　本文。\n",
        );
        let file = write_file(text);
        let (info, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        assert_eq!(info.total_chapters, 1);

        let hrefs: Vec<&str> = info.toc.iter().map(|item| item.href.as_str()).collect();
        assert_eq!(
            hrefs,
            ["aozora-0000.xhtml#heading-0", "aozora-0000.xhtml#heading-1"]
        );
        let chapter = book.load_chapter(0).expect("chapter");
        assert!(chapter
            .content
            .contains("<h3 id=\"heading-1\" class=\"heading\""));
    }

    const BLANK: &str = "<p class=\"line blank\"><br /></p>\n";

    /// 本文と空行からできた作品を開いて、章ごとの本文を返す
    fn chapters_of(lines: &[&str]) -> Vec<String> {
        let text = format!("題名\n著者\n\n{}\n", lines.join("\n"));
        let file = write_file(&text);
        let (_, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        (0..book.chapter_count())
            .map(|index| book.chapter_markup(index).expect("chapter").to_string())
            .collect()
    }

    #[test]
    fn blank_lines_at_the_ends_of_a_chapter_are_left_out_and_those_inside_are_kept() {
        let chapters = chapters_of(&[
            "　一章の始め。",
            "",
            "　一章の中。",
            "",
            "",
            "［＃改ページ］",
            "",
            "",
            "　二章の始め。",
            "",
        ]);
        assert_eq!(chapters.len(), 2);
        assert_eq!(
            chapters[0],
            format!(
                "<p class=\"line\">\u{3000}一章の始め。</p>\n{BLANK}<p class=\"line\">\u{3000}一章の中。</p>\n"
            )
        );
        // 改ページの後の空行も、最後の空行も無い
        assert_eq!(chapters[1], "<p class=\"line\">\u{3000}二章の始め。</p>\n");
    }

    #[test]
    fn blank_lines_before_the_first_line_of_the_work_are_left_out() {
        let chapters = chapters_of(&["", "", "　本文。", "", "　つづき。"]);
        assert_eq!(chapters.len(), 1);
        assert!(chapters[0].starts_with("<p class=\"line\">"));
        assert_eq!(chapters[0].matches(BLANK).count(), 1);
    }

    #[test]
    fn a_chapter_of_only_a_heading_has_no_blank_lines_around_it() {
        let chapters = chapters_of(&[
            "一［＃「一」は大見出し］",
            "",
            "",
            "二［＃「二」は大見出し］",
            "",
            "　本文。",
        ]);
        assert_eq!(chapters.len(), 2);
        assert_eq!(
            chapters[0],
            "<h1 id=\"heading-0\" class=\"heading\">一</h1>\n"
        );
        assert!(chapters[1].starts_with("<h1 id=\"heading-1\""));
        // 見出しと本文の間の空行は、章の途中なので残る
        assert_eq!(chapters[1].matches(BLANK).count(), 1);
    }

    #[test]
    fn a_work_that_ends_in_a_page_break_has_no_empty_last_chapter() {
        for tail in [&["［＃改ページ］"][..], &["［＃改ページ］", "", ""][..]] {
            let mut lines = vec!["　本文。", "", "［＃改ページ］", "　つづき。"];
            lines.extend_from_slice(tail);
            let chapters = chapters_of(&lines);
            assert_eq!(chapters.len(), 2, "tail {tail:?}");
            assert!(!chapters[1].contains("blank"));
        }
    }

    #[test]
    fn a_chapter_of_only_blank_lines_is_not_a_chapter() {
        let chapters = chapters_of(&[
            "　一。",
            "［＃改ページ］",
            "",
            "",
            "［＃改ページ］",
            "　三。",
        ]);
        assert_eq!(chapters.len(), 2);
        assert!(chapters.iter().all(|chapter| !chapter.contains("blank")));
    }

    #[test]
    fn a_work_of_only_blank_lines_still_opens_as_one_empty_chapter() {
        let file = write_file("題名\n著者\n\n\n\n\n");
        let (info, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        assert_eq!(info.total_chapters, 1);
        assert_eq!(book.chapter_markup(0).unwrap(), "");
        assert!(book.load_chapter(0).is_ok());
    }

    #[test]
    fn end_blank_lines_add_no_text_to_a_chapter_so_the_positions_of_its_characters_stay() {
        // 位置は本文の文字の数で持つ (src/reader/textPosition.ts)。空行は文字を持たないので、
        // 章の終わりの空行を取り除いても、本文の文字の位置は動かない
        fn text(html: &str) -> String {
            let mut out = String::new();
            let mut in_tag = false;
            for ch in html.chars() {
                match ch {
                    '<' => in_tag = true,
                    '>' => in_tag = false,
                    _ if !in_tag => out.push(ch),
                    _ => {}
                }
            }
            out
        }
        let with = chapters_of(&["　一。", "", "　二。", "", ""]);
        let without = chapters_of(&["　一。", "", "　二。"]);
        assert_eq!(text(&with[0]), text(&without[0]));
        assert_eq!(text(&with[0]), "\u{3000}一。\n\n\u{3000}二。\n");
    }

    #[test]
    fn a_chapter_index_past_the_end_is_an_error() {
        let file = write_file(WORK);
        let (_, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        assert!(book.load_chapter(9).is_err());
    }

    #[test]
    fn a_work_without_page_breaks_is_cut_at_its_headings() {
        let text = concat!(
            "題名\n著者\n\n",
            "第一章［＃「第一章」は大見出し］\n",
            "　本文。\n",
            "第二章［＃「第二章」は大見出し］\n",
            "　本文。\n",
        );
        let file = write_file(text);
        let (info, _) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        assert_eq!(info.total_chapters, 2);
    }

    #[test]
    fn a_long_work_is_cut_even_without_any_marks() {
        let mut text = String::from("題名\n著者\n\n");
        for _ in 0..4000 {
            text.push_str("　吾輩は猫である。名前はまだ無い。\n");
        }
        let file = write_file(&text);
        let (info, _) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        assert!(info.total_chapters > 1, "a long work should be split");
    }

    #[test]
    fn the_frame_styles_cancel_the_borders_thickness_so_the_line_grid_stays() {
        assert!(STYLES
            .contains("border-block-start: 1px solid currentColor; margin-block-start: -1px;"));
        assert!(
            STYLES.contains("border-block-end: 1px solid currentColor; margin-block-end: -1px;")
        );
        assert!(STYLES.contains("border-inline: 1px solid currentColor;"));
    }

    #[test]
    fn a_same_line_or_window_heading_goes_into_the_contents_by_its_own_text() {
        let text = concat!(
            "題\n著者\n\n",
            "一　本文が続く［＃「一」は同行中見出し］\n",
            "二　別の本文［＃「二」は窓大見出し］\n",
        );
        let file = write_file(text);
        let (info, book) = AozoraBook::open(file.path().to_str().unwrap()).expect("open");
        let labels: Vec<&str> = info.toc.iter().map(|item| item.label.as_str()).collect();
        // 「二」は大見出しなので、「一」の上の階層になる。名前は行全体ではなく見出しの字
        assert_eq!(labels, vec!["一", "二"]);
        let html = book.chapter_markup(0).unwrap();
        assert!(
            html.contains("<p id=\"heading-0\" class=\"line\">"),
            "{html}"
        );
    }

    #[test]
    fn headings_of_the_same_level_are_siblings_and_deeper_ones_are_children() {
        let chapters = vec![Chapter {
            horizontal: false,
            html: String::new(),
            original_bytes: 0,
            headings: [(1, "第一部"), (2, "一章"), (2, "二章"), (1, "第二部")]
                .into_iter()
                .enumerate()
                .map(|(index, (level, label))| Heading {
                    level,
                    label: label.to_string(),
                    anchor: format!("heading-{}", index),
                })
                .collect(),
        }];
        let toc = toc(&chapters);
        assert_eq!(toc.len(), 2);
        assert_eq!(toc[0].label, "第一部");
        assert_eq!(
            toc[0]
                .children
                .iter()
                .map(|item| item.label.clone())
                .collect::<Vec<_>>(),
            vec!["一章", "二章"]
        );
        assert_eq!(toc[1].label, "第二部");
        assert!(toc[1].children.is_empty());
    }

    #[test]
    fn a_file_the_header_says_nothing_about_is_named_after_itself() {
        assert_eq!(identifier("", ""), "");
        assert_eq!(identifier("題名", "著者"), "aozora:題名:著者");
        // 前後の空白は取る。著者が無ければ末尾が空のまま
        assert_eq!(identifier(" 題名 ", " 著者 "), "aozora:題名:著者");
        assert_eq!(identifier("題名", ""), "aozora:題名:");
    }

    /// 識別子は、題名と著者の読み方 (見本 aozora-header.json) から決まる。読み方を変えると、
    /// 保存した記録が結び付かなくなるので、見本の `identifier` で固める
    #[test]
    fn the_identifier_of_a_text_is_the_shared_one() {
        use crate::shared_format::{array, from_hex, string, vectors};
        let file = vectors("aozora-header");
        for case in array(&file["cases"], "cases") {
            let name = string(&case["name"], "name");
            let doc = text::parse(&text::decode(&from_hex(string(&case["hex"], "hex"))));
            assert_eq!(
                identifier(&doc.title, &doc.author),
                string(&case["identifier"], "identifier"),
                "aozora-header.json: {name}: identifier"
            );
        }
    }
}

#[cfg(test)]
mod scratch {
    #[test]
    fn dump() {
        let path = std::env::var("AOZORA_DUMP").unwrap_or_default();
        if path.is_empty() {
            return;
        }
        let (info, _) = super::AozoraBook::open(&path).expect("open");
        println!("CHAPTERS {}", info.total_chapters);
        fn walk(items: &[crate::epub::types::TocItem], depth: usize) {
            for item in items {
                println!("{}TOC {} -> {}", "  ".repeat(depth), item.label, item.href);
                walk(&item.children, depth + 1);
            }
        }
        walk(&info.toc, 0);
    }
}
