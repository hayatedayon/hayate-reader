//! コミックのアーカイブ (.cbz)。ページの画像の ZIP で、固定レイアウトの本として読む。
//!
//! パッケージ文書もスパインも目次も無く、名前の順に並ぶ画像と、コミックが何かを言う
//! `ComicInfo.xml` があるかもしれないだけ。青空文庫の側と同じく、このモジュールはリーダーに
//! 要る部品をこしらえ、EPUB と同じ型を返す。
//!
//!   - どの画像も、画像自身の大きさの固定レイアウトのページにする。画面は固定レイアウトの
//!     EPUB とまったく同じように組み、ページを見開きにまとめ、めくる
//!   - ページは漫画と同じく右から左にめくる。ただし ComicInfo.xml が漫画ではないと言えば
//!     (`<Manga>No</Manga>`) 左から右
//!   - 画像そのものは、EPUB と同じく `book-resource` プロトコルが返す (crate::resources を
//!     参照)。返すのはページとして並べたものだけ

mod image_size;

use std::borrow::Cow;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use quick_xml::events::Event;
use zip::ZipArchive;

use crate::epub::archive::read_zip_entry_capped;
use crate::epub::types::{
    ChapterContent, Creator, EpubBookInfo, EpubMetadata, RenditionLayout, RenditionSpread,
    SpineItem,
};
use image_size::image_size;

/// 1 つのアーカイブから読むページの最大の数
pub(crate) const MAX_PAGES: usize = 10_000;
/// ComicInfo.xml はフィールドをいくつか持つだけ。これより大きいものは
/// ComicInfo.xml ではない
const MAX_COMIC_INFO_BYTES: u64 = 1024 * 1024;
/// 最初に試す大きさの読み込み量。PNG・GIF・WebP や通常の JPEG はここに収まる
const INITIAL_PROBE_BYTES: usize = 4 * 1024;
/// 大きさを知るために画像を読む最大量。JPEG の EXIF の塊 (縮小画像を含む) は大きさより前にあり、
/// この長さになることがある
const SIZE_PROBE_BYTES: u64 = 256 * 1024;
/// 画像自身の大きさを読めなかったときのページの大きさ。文庫のページ
const FALLBACK_SIZE: (u32, u32) = (1000, 1500);

/// 項目の名前をリソースの URL に入れるときにパーセントエンコードするもの。EPUB の画像と同じ
/// (epub/chapters.rs)
const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

/// 開いたコミックのアーカイブ。
pub struct ComicBook {
    archive: ZipArchive<BufReader<File>>,
    /// 各ページの画像の項目の名前。読む順
    pages: Vec<String>,
    /// 一度調べた各ページの画素の大きさ。同じページを読み直すたびに先頭を展開し直さない
    page_sizes: Vec<Option<(u32, u32)>>,
    /// アプリが画像を返す場所。無ければ (テスト) data URI で埋め込む
    resource_base: Option<String>,
}

/// ComicInfo.xml が言うこと。リーダーに関係のある範囲で。
#[derive(Debug, Default, PartialEq)]
struct ComicInfo {
    title: String,
    series: String,
    number: String,
    writer: String,
    penciller: String,
    publisher: String,
    summary: String,
    language: String,
    manga: String,
}

impl ComicBook {
    pub fn open(path: &str) -> Result<(EpubBookInfo, Self), String> {
        Self::from_archive(path, open_archive(path)?)
    }

    /// 開いた ZIP をコミックとして読む。`.zip` の中身がコミックと分かったとき
    /// (`zip_book.rs`) に、中央ディレクトリを読み直さずに使う。`path` は題名が無いときの名前と、
    /// 本の場所
    pub fn from_archive(
        path: &str,
        archive: ZipArchive<BufReader<File>>,
    ) -> Result<(EpubBookInfo, Self), String> {
        // 名前が UTF-8 でも CP437 でも読めないエントリは、名前で引けないので飛ばす
        let pages = page_names(archive.file_names().filter_map(Result::ok));
        if pages.is_empty() {
            return Err("The archive holds no pictures".to_string());
        }
        let page_sizes = vec![None; pages.len()];
        let mut book = Self {
            archive,
            pages,
            page_sizes,
            resource_base: None,
        };
        let info = book.comic_info();
        let (width, height) = book.page_size(0);

        let title = [info.title.as_str(), &series_title(&info)]
            .into_iter()
            .find(|title| !title.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                Path::new(path)
                    .file_stem()
                    .map(|stem| stem.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
        let author = if info.writer.is_empty() {
            info.penciller.clone()
        } else {
            info.writer.clone()
        };

        let spine: Vec<SpineItem> = book
            .pages
            .iter()
            .enumerate()
            .map(|(index, name)| SpineItem {
                id: format!("page-{index}"),
                href: name.clone(),
                linear: true,
                properties: Vec::new(),
            })
            .collect();

        let info = EpubBookInfo {
            metadata: EpubMetadata {
                title,
                authors: if author.is_empty() {
                    Vec::new()
                } else {
                    vec![Creator {
                        name: author.clone(),
                        role: String::new(),
                    }]
                },
                author,
                language: info.language.clone(),
                publisher: info.publisher.clone(),
                description: info.summary.clone(),
                direction: if is_left_to_right(&info.manga) {
                    "ltr"
                } else {
                    "rtl"
                }
                .to_string(),
                layout: RenditionLayout::PrePaginated,
                spread: RenditionSpread::Auto,
                viewport_width: Some(width),
                viewport_height: Some(height),
                ..Default::default()
            },
            toc: Vec::new(),
            total_chapters: spine.len(),
            spine,
            validation_messages: Vec::new(),
            fingerprint: String::new(),
            open_id: 0,
        };
        Ok((info, book))
    }

    pub fn serve_resources_from(&mut self, base: String) {
        self.resource_base = Some(base);
    }

    pub fn chapter_count(&self) -> usize {
        self.pages.len()
    }

    /// 各ページの画像の項目の名前。読む順
    pub fn pages(&self) -> &[String] {
        &self.pages
    }

    /// 1 ページ。画像の大きさの固定レイアウトの文書。
    pub fn load_chapter(&mut self, index: usize) -> Result<ChapterContent, String> {
        let name = self
            .pages
            .get(index)
            .cloned()
            .ok_or_else(|| format!("Chapter index {index} out of range"))?;
        let (width, height) = self.page_size(index);
        let src = match &self.resource_base {
            Some(base) => format!("{base}{}", utf8_percent_encode(&name, PATH_SEGMENT)),
            None => {
                use base64::Engine as _;
                let (bytes, mime) = self.read_image(&name)?;
                format!(
                    "data:{mime};base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(bytes)
                )
            }
        };
        Ok(ChapterContent {
            id: format!("page-{index}"),
            href: name,
            content: page_document(index, width, height, &src),
        })
    }

    /// ページの画像。`book-resource` プロトコルが無いとき (テスト) に埋め込む。読むのは
    /// ページとして並べた画像だけ。
    pub fn read_image(&mut self, name: &str) -> Result<(Vec<u8>, &'static str), String> {
        if !self.pages.iter().any(|page| page == name) {
            return Err(format!("Not a page: {name}"));
        }
        let mime = image_mime(name).ok_or_else(|| format!("Not an image: {name}"))?;
        let mut entry = self
            .archive
            .by_name(name)
            .map_err(|e| format!("{name}: {e}"))?;
        Ok((read_zip_entry_capped(&mut entry, name)?, mime))
    }

    /// ページの画像の大きさ。先頭のバイトから段階的に読み、一度分かった値は覚えておく。
    fn page_size(&mut self, index: usize) -> (u32, u32) {
        if let Some(Some(size)) = self.page_sizes.get(index) {
            return *size;
        }
        let Some(name) = self.pages.get(index) else {
            return FALLBACK_SIZE;
        };
        let size = probe_page_size(&mut self.archive, name).unwrap_or(FALLBACK_SIZE);
        if let Some(slot) = self.page_sizes.get_mut(index) {
            *slot = Some(size);
        }
        size
    }

    fn comic_info(&mut self) -> ComicInfo {
        let name = self
            .archive
            .file_names()
            .filter_map(Result::ok)
            .find(|name| name.eq_ignore_ascii_case("ComicInfo.xml"))
            .map(Cow::into_owned);
        let Some(name) = name else {
            return ComicInfo::default();
        };
        let Ok(entry) = self.archive.by_name(&name) else {
            return ComicInfo::default();
        };
        let mut data = Vec::new();
        if entry
            .take(MAX_COMIC_INFO_BYTES + 1)
            .read_to_end(&mut data)
            .is_err()
            || data.len() as u64 > MAX_COMIC_INFO_BYTES
        {
            return ComicInfo::default();
        }
        parse_comic_info(&String::from_utf8_lossy(&data))
    }
}

/// ページの画像の先頭から画素の大きさを読む。まず小さく読み、EXIF の大きな JPEG だけ
/// `SIZE_PROBE_BYTES` まで段階的に読み進める。
fn probe_page_size(archive: &mut ZipArchive<BufReader<File>>, name: &str) -> Option<(u32, u32)> {
    let entry = archive.by_name(name).ok()?;
    let mut limited = entry.take(SIZE_PROBE_BYTES);
    let mut head = Vec::with_capacity(INITIAL_PROBE_BYTES);
    let mut chunk = [0u8; INITIAL_PROBE_BYTES];
    let mut target = INITIAL_PROBE_BYTES;
    loop {
        while head.len() < target {
            let need = (target - head.len()).min(chunk.len());
            let read = limited.read(&mut chunk[..need]).ok()?;
            if read == 0 {
                return image_size(&head);
            }
            head.extend_from_slice(&chunk[..read]);
        }
        if let Some(size) = image_size(&head) {
            return Some(size);
        }
        // JPEG 以外の形式は先頭数十バイトに大きさがあるので、続きを読んでも見つからない
        if !head.starts_with(&[0xFF, 0xD8]) || head.len() as u64 >= SIZE_PROBE_BYTES {
            return None;
        }
        target = (target * 2).min(SIZE_PROBE_BYTES as usize);
    }
}

/// コミックとして開く ZIP のファイルを開く
pub(crate) fn open_archive(path: &str) -> Result<ZipArchive<BufReader<File>>, String> {
    let file = File::open(path).map_err(|e| format!("Failed to open file: {e}"))?;
    ZipArchive::new(BufReader::new(file)).map_err(|e| format!("Failed to read ZIP archive: {e}"))
}

/// コミックのページとして数える項目か。フォルダ・隠しファイル・macOS のリソースフォークは除く。
pub(crate) fn is_page_entry(name: &str) -> bool {
    !name.ends_with('/')
        && image_mime(name).is_some()
        && !name
            .split('/')
            .any(|part| part.starts_with('.') || part == "__MACOSX")
}

/// アーカイブの画像を読む順に。名前の順で、名前の中の数は数として比べ、`page2` が
/// `page10` より前に来るようにする。
pub(crate) fn page_names<S: AsRef<str>>(names: impl Iterator<Item = S>) -> Vec<String> {
    let mut pages: Vec<String> = names
        .filter(|name| is_page_entry(name.as_ref()))
        .map(|name| name.as_ref().to_string())
        .collect();
    pages.sort_by_cached_key(|name| natural_key(name));
    pages.truncate(MAX_PAGES);
    pages
}

/// 人が読むように名前を並べる鍵。大文字・小文字を区別せず、数字の連なりはその値で比べる。
fn natural_key(name: &str) -> Vec<(u8, u64, String)> {
    let mut key = Vec::new();
    let mut chars = name.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_ascii_digit() {
            let mut digits = String::new();
            while let Some(&d) = chars.peek().filter(|d| d.is_ascii_digit()) {
                digits.push(d);
                chars.next();
            }
            let value = digits.parse().unwrap_or(u64::MAX);
            key.push((0, value, digits));
        } else {
            let mut text = String::new();
            while let Some(&t) = chars.peek().filter(|t| !t.is_ascii_digit()) {
                text.extend(t.to_lowercase());
                chars.next();
            }
            key.push((1, 0, text));
        }
    }
    key
}

/// ページになれる画像の形式。拡張子で見る
pub(crate) fn image_mime(name: &str) -> Option<&'static str> {
    let extension = Path::new(name).extension()?.to_str()?;
    if extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg") {
        Some("image/jpeg")
    } else if extension.eq_ignore_ascii_case("png") {
        Some("image/png")
    } else if extension.eq_ignore_ascii_case("gif") {
        Some("image/gif")
    } else if extension.eq_ignore_ascii_case("webp") {
        Some("image/webp")
    } else {
        None
    }
}

/// シリーズと番号しか書いていないコミックの "Series 3"。
fn series_title(info: &ComicInfo) -> String {
    match (info.series.trim(), info.number.trim()) {
        ("", _) => String::new(),
        (series, "") => series.to_string(),
        (series, number) => format!("{series} {number}"),
    }
}

/// 漫画は右から左にめくる。そうでないコミックは ComicInfo.xml が `No` と言う
fn is_left_to_right(manga: &str) -> bool {
    manga.trim().eq_ignore_ascii_case("no")
}

/// ページを出す文書。画像はそれ自身の大きさのページを埋め、画面がページをウィンドウに
/// 合わせて縮める。
fn page_document(index: usize, width: u32, height: u32, src: &str) -> String {
    let src = quick_xml::escape::escape(src);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title>{number}</title>
<meta name="viewport" content="width={width}, height={height}"/>
<style>html, body {{ margin: 0; padding: 0; }} img {{ display: block; width: {width}px; height: {height}px; }}</style>
</head>
<body><img src="{src}" alt=""/></body>
</html>"#,
        number = index + 1,
    )
}

fn parse_comic_info(xml: &str) -> ComicInfo {
    // DTD は読まない。ComicInfo.xml が実体を宣言する理由は無い
    if xml.to_ascii_lowercase().contains("<!entity") {
        return ComicInfo::default();
    }
    let mut info = ComicInfo::default();
    let mut reader = quick_xml::Reader::from_str(xml);
    // 読んでいるフィールド (ルート要素の子) と、ここまでの文字
    let mut current: Option<String> = None;
    let mut text = String::new();
    let mut depth = 0usize;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                depth += 1;
                if depth == 2 {
                    current = Some(e.local_name().as_ref().to_string());
                    text.clear();
                }
            }
            Ok(Event::End(_)) => {
                if depth == 2 {
                    if let Some(name) = current.take() {
                        let value: String = text
                            .trim()
                            .chars()
                            .filter(|c| !c.is_control() || *c == '\n')
                            .take(2000)
                            .collect();
                        assign(&mut info, &name, value);
                    }
                }
                depth = depth.saturating_sub(1);
            }
            // 文字は文字参照 (&amp;) の前後で分かれて届く
            Ok(Event::Text(piece)) if depth == 2 && current.is_some() => {
                text.push_str(&piece);
            }
            Ok(Event::GeneralRef(reference)) if depth == 2 && current.is_some() => {
                if let Ok(Some(c)) = reference.resolve_char_ref() {
                    text.push(c);
                } else if let Some(resolved) =
                    quick_xml::escape::resolve_xml_entity(reference.as_ref())
                {
                    text.push_str(resolved);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    info
}

fn assign(info: &mut ComicInfo, name: &str, value: String) {
    let field = match name {
        "Title" => &mut info.title,
        "Series" => &mut info.series,
        "Number" => &mut info.number,
        "Writer" => &mut info.writer,
        "Penciller" => &mut info.penciller,
        "Publisher" => &mut info.publisher,
        "Summary" => &mut info.summary,
        "LanguageISO" => &mut info.language,
        "Manga" => &mut info.manga,
        _ => return,
    };
    *field = value;
}

#[cfg(test)]
pub(crate) mod testing {
    use std::io::Write;

    /// `pages` (名前とバイト) と、あれば ComicInfo.xml を持つコミックのアーカイブ。
    pub fn comic(pages: &[(&str, Vec<u8>)], comic_info: Option<&str>) -> tempfile::NamedTempFile {
        let file = tempfile::Builder::new().suffix(".cbz").tempfile().unwrap();
        let mut zip = zip::ZipWriter::new(std::fs::File::create(file.path()).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in pages {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        if let Some(xml) = comic_info {
            zip.start_file("ComicInfo.xml", options).unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        file
    }

    /// この大きさの PNG の先頭のバイト。ページに要るのはそれだけ
    pub fn png(width: u32, height: u32) -> Vec<u8> {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&width.to_be_bytes());
        png.extend_from_slice(&height.to_be_bytes());
        png
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{comic, png};
    use super::*;

    #[test]
    fn pages_are_the_pictures_in_the_order_a_person_reads_them() {
        let names = [
            "vol/page10.png",
            "vol/Page2.jpg",
            "vol/page1.png",
            "vol/",
            "ComicInfo.xml",
            "vol/.thumb.png",
            "__MACOSX/vol/._page1.png",
            "notes.txt",
        ];
        assert_eq!(
            page_names(names.into_iter()),
            ["vol/page1.png", "vol/Page2.jpg", "vol/page10.png"]
        );
    }

    #[test]
    fn opens_a_comic_as_a_fixed_layout_book() {
        let file = comic(
            &[("002.png", png(800, 1200)), ("001.png", png(1000, 1500))],
            Some(
                "<?xml version=\"1.0\"?><ComicInfo><Series>はやて図書室</Series><Number>3</Number>\
                 <Writer>はやて</Writer><Manga>YesAndRightToLeft</Manga><LanguageISO>ja</LanguageISO></ComicInfo>",
            ),
        );
        let (info, mut book) = ComicBook::open(file.path().to_str().unwrap()).unwrap();
        assert_eq!(info.metadata.title, "はやて図書室 3");
        assert_eq!(info.metadata.author, "はやて");
        assert_eq!(info.metadata.direction, "rtl");
        assert_eq!(info.metadata.layout, RenditionLayout::PrePaginated);
        assert_eq!(
            (info.metadata.viewport_width, info.metadata.viewport_height),
            (Some(1000), Some(1500))
        );
        assert_eq!(info.total_chapters, 2);
        assert!(info.toc.is_empty());

        let page = book.load_chapter(1).unwrap();
        assert_eq!(page.href, "002.png");
        assert!(page.content.contains(r#"content="width=800, height=1200""#));
        assert!(page.content.contains("data:image/png;base64,"));
        assert!(book.load_chapter(2).is_err());
    }

    #[test]
    fn pictures_are_served_from_the_resource_protocol_and_only_pages_are_served() {
        let file = comic(&[("a b/1.png", png(10, 20))], Some("<ComicInfo/>"));
        let (_, mut book) = ComicBook::open(file.path().to_str().unwrap()).unwrap();
        book.serve_resources_from("book-resource://localhost/token/".into());
        let page = book.load_chapter(0).unwrap();
        assert!(page
            .content
            .contains(r#"src="book-resource://localhost/token/a%20b/1.png""#));

        let (bytes, mime) = book.read_image("a b/1.png").unwrap();
        assert_eq!((bytes, mime), (png(10, 20), "image/png"));
        assert!(book.read_image("ComicInfo.xml").is_err());
        assert!(book.read_image("../secret.png").is_err());
    }

    #[test]
    fn a_comic_that_is_not_manga_turns_left_to_right_and_one_without_info_is_named_by_its_file() {
        let file = comic(
            &[("1.png", png(10, 20))],
            Some("<ComicInfo><Manga>No</Manga></ComicInfo>"),
        );
        let (info, _) = ComicBook::open(file.path().to_str().unwrap()).unwrap();
        assert_eq!(info.metadata.direction, "ltr");

        let file = comic(&[("1.png", b"not a png".to_vec())], None);
        let (info, mut book) = ComicBook::open(file.path().to_str().unwrap()).unwrap();
        let stem = file
            .path()
            .file_stem()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(info.metadata.title, stem);
        assert_eq!(info.metadata.direction, "rtl");
        // 大きさを読めない画像は文庫のページになる
        assert!(book
            .load_chapter(0)
            .unwrap()
            .content
            .contains("width=1000, height=1500"));
    }

    #[test]
    fn an_archive_without_pictures_is_not_a_comic() {
        let file = comic(&[("readme.txt", b"hello".to_vec())], None);
        assert!(ComicBook::open(file.path().to_str().unwrap()).is_err());
    }

    #[test]
    fn comic_info_with_entities_is_ignored() {
        let info = parse_comic_info(
            r#"<!DOCTYPE c [<!ENTITY x "x">]><ComicInfo><Title>&x;</Title></ComicInfo>"#,
        );
        assert_eq!(info, ComicInfo::default());
        // 入れ子の要素はフィールドではなく、参照は解く
        let info = parse_comic_info(
            "<ComicInfo><Pages><Page><Title>no</Title></Page></Pages><Title>Tom &amp; Jerry &#x31;</Title></ComicInfo>",
        );
        assert_eq!(info.title, "Tom & Jerry 1");
    }

    #[test]
    fn page_sizes_are_probed_incrementally_and_cached() {
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&320u16.to_le_bytes());
        gif.extend_from_slice(&240u16.to_le_bytes());
        gif.extend_from_slice(&vec![0u8; 8192]);

        let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
        webp.extend_from_slice(b"VP8X");
        webp.extend_from_slice(&[0; 8]);
        webp.extend_from_slice(&[0xFF, 0x03, 0x00, 0xFF, 0x05, 0x00]); // 1024x1536
        webp.extend_from_slice(&vec![0u8; 8192]);

        // 最初の 4 KiB を超える大きな EXIF の後ろに SOF0 がある JPEG
        let mut large_exif_jpeg = vec![0xFF, 0xD8];
        let exif_payload = 12 * 1024usize;
        let seg_len = (exif_payload + 2) as u16;
        large_exif_jpeg.extend_from_slice(&[0xFF, 0xE1]);
        large_exif_jpeg.extend_from_slice(&seg_len.to_be_bytes());
        large_exif_jpeg.extend_from_slice(&vec![0u8; exif_payload]);
        large_exif_jpeg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
        large_exif_jpeg.extend_from_slice(&1800u16.to_be_bytes()); // height
        large_exif_jpeg.extend_from_slice(&1200u16.to_be_bytes()); // width

        let mut png_large = png(600, 900);
        png_large.extend_from_slice(&vec![0u8; 8192]);

        let file = comic(
            &[
                ("01.png", png_large),
                ("02.gif", gif),
                ("03.webp", webp),
                ("04.jpg", large_exif_jpeg),
            ],
            None,
        );
        let (_, mut book) = ComicBook::open(file.path().to_str().unwrap()).unwrap();
        // open 時に 0 ページ目だけがキャッシュされる
        assert_eq!(book.page_sizes[0], Some((600, 900)));
        assert_eq!(book.page_sizes[1], None);
        assert_eq!(book.page_sizes[2], None);
        assert_eq!(book.page_sizes[3], None);

        assert_eq!(book.page_size(1), (320, 240));
        assert_eq!(book.page_size(2), (1024, 1536));
        assert_eq!(book.page_size(3), (1200, 1800));
        assert_eq!(
            book.page_sizes,
            vec![
                Some((600, 900)),
                Some((320, 240)),
                Some((1024, 1536)),
                Some((1200, 1800)),
            ]
        );
        // 2 回目もキャッシュから同じ大きさを返す
        assert_eq!(book.page_size(3), (1200, 1800));
    }
}
