//! 開いている本。どの形式で届いたものでも。
//!
//! [`crate`] のコマンドは形式の違いを知らない。パスを渡し、章を返してもらうだけ。どの解析を
//! 使うかは、ここでファイルの拡張子から 1 回だけ決める。EPUB のアーカイブ ([`crate::epub`])、
//! コミックのアーカイブ ([`crate::comic`])、青空文庫のテキスト ([`crate::aozora`]。
//! `.txt` と、それを 1 つ入れた `.zip`)。`.zip` は中身で青空文庫かコミックかを決める
//! ([`crate::zip_book`])。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::aozora::AozoraBook;
use crate::comic::ComicBook;
use crate::epub::types::{ChapterContent, EpubBookInfo};
use crate::epub::{EpubParser, OpenEpub};
use crate::error::UserError;
use crate::resources::{ArchiveResources, ResourceTokens, Servable};
use crate::search::ChapterTexts;
use crate::zip_book::{self, ZipBook, ZipError};

struct OpenEntry {
    open_id: u64,
    book: Arc<Mutex<OpenBook>>,
}

#[derive(Default)]
struct BookStoreInner {
    books: HashMap<String, OpenEntry>,
    /// 現在の WebView ページを識別する ID。WebView を再読み込みすると新しい ID に替わる
    active_client: Option<String>,
    /// 再読み込みなどで役目を終えた旧 WebView の ID。遅れて届いた旧要求を拒否するために覚える
    retired_clients: HashSet<String>,
    /// 現在の WebView 内でパスごとに最後に登録または明示終了を受け付けた要求番号。
    /// 先に出した `open_book` が後から完了しても、新しい登録や終了を上書きさせない
    latest_seq: HashMap<String, u64>,
}

/// アプリが開いている本。開いたときのパスごと。
///
/// 本はそれぞれ自分のロックを持ち、マップのロックは本を 1 冊見つける間だけ持つ。章の
/// 読み込み (展開し、画像を埋め込む) には時間がかかり、ほかの本を開いたり閉じたりするのを
/// 待たせてはならない。また開いた回ごとの `open_id` と WebView ごとの `(client_id, request_seq)`
/// を持ち、遅れて届いた古い `open_book` や `close_book` が新しい本やリソース用トークンを上書き・
/// 削除しないようにする一方、WebView 再読み込み後は新しい `client_id` で再び開けるようにする。
#[derive(Default)]
pub struct BookStore {
    next_id: AtomicU64,
    inner: Mutex<BookStoreInner>,
}

/// 画面側からの要求元 (WebView 識別子) とその中での連番。
/// WebView の再読み込みをまたいでも同じ本を開き直せるようにし、旧 WebView や逆順の古い要求を弾く
#[derive(Clone, Copy)]
pub struct ClientRequest<'a> {
    pub client_id: Option<&'a str>,
    pub seq: u64,
}

impl BookStore {
    pub fn get(&self, path: &str) -> Result<Option<Arc<Mutex<OpenBook>>>, UserError> {
        let inner = self.inner.lock().map_err(UserError::internal)?;
        Ok(inner.books.get(path).map(|entry| Arc::clone(&entry.book)))
    }

    /// 開いた本を登録し、発行した `open_id` を返す。退役済みの `client_id`、または同一
    /// `client_id` 内で登録・終了済みの `seq` 以下なら古い要求とみなして何も更新せず `0` を
    /// 返す。`tokens` / `texts` の更新も同じロックの内側で行い、競合しないようにする
    pub fn register(
        &self,
        path: String,
        mut book: OpenBook,
        resources: Option<ArchiveResources>,
        request: Option<ClientRequest<'_>>,
        tokens: &ResourceTokens,
        texts: &ChapterTexts,
    ) -> Result<u64, UserError> {
        let outcome = {
            let mut inner = self.inner.lock().map_err(UserError::internal)?;
            if let Some(req) = request {
                let cid = req.client_id.unwrap_or("");
                if inner.retired_clients.contains(cid) {
                    None
                } else {
                    if inner.active_client.as_deref() != Some(cid) {
                        if let Some(prev) = inner.active_client.replace(cid.to_string()) {
                            if inner.retired_clients.len() >= 64 {
                                inner.retired_clients.clear();
                            }
                            inner.retired_clients.insert(prev);
                        }
                        inner.latest_seq.clear();
                    }
                    if inner
                        .latest_seq
                        .get(&path)
                        .is_some_and(|&latest| req.seq <= latest)
                    {
                        None
                    } else {
                        inner.latest_seq.insert(path.clone(), req.seq);
                        Some(inner)
                    }
                }
            } else {
                Some(inner)
            }
        };
        let Some(mut inner) = outcome else {
            // 古い要求の OpenBook / ArchiveResources はロック外で解放する
            drop(resources);
            drop(book);
            return Ok(0);
        };
        let open_id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        texts.forget(&path);
        match resources {
            Some(served) => {
                let token = tokens
                    .issue(&path, served)
                    .ok_or_else(|| UserError::internal("resource tokens poisoned"))?;
                book.serve_resources_from(crate::resources::base_url(&token));
            }
            None => tokens.revoke(&path),
        }
        let previous = inner.books.insert(
            path,
            OpenEntry {
                open_id,
                book: Arc::new(Mutex::new(book)),
            },
        );
        drop(inner);
        if previous.is_some() {
            drop(previous);
            crate::memory::release_when_idle();
        }
        Ok(open_id)
    }

    /// `open_id` が指定されていれば、その世代の本だけを外す。すでに同じパスが開き直されて
    /// 別の `open_id` になっていれば何もせず `false` を返す。現在の `client_id` からの
    /// `request` があれば最新要求番号も進め、遅れて完了した古い `open_book` の登録も防ぐ
    pub fn close(
        &self,
        path: &str,
        open_id: Option<u64>,
        request: Option<ClientRequest<'_>>,
        tokens: &ResourceTokens,
        texts: &ChapterTexts,
    ) -> Result<bool, UserError> {
        let removed = {
            let mut inner = self.inner.lock().map_err(UserError::internal)?;
            if let Some(req) = request {
                let cid = req.client_id.unwrap_or("");
                if !inner.retired_clients.contains(cid)
                    && inner.active_client.as_deref() == Some(cid)
                {
                    let entry = inner.latest_seq.entry(path.to_string()).or_insert(0);
                    if req.seq > *entry {
                        *entry = req.seq;
                    }
                }
            }
            if let Some(expected) = open_id {
                if inner
                    .books
                    .get(path)
                    .is_none_or(|entry| entry.open_id != expected)
                {
                    return Ok(false);
                }
            }
            let removed = inner.books.remove(path);
            tokens.revoke(path);
            texts.forget(path);
            removed
        };
        let had = removed.is_some();
        drop(removed);
        if had {
            crate::memory::release_when_idle();
        }
        Ok(had)
    }
}

pub enum OpenBook {
    /// Box に入れる。解析は、青空文庫のテキストのいくつかのフィールドよりずっと大きい
    Epub(Box<OpenEpub>),
    Aozora(AozoraBook),
    Comic(ComicBook),
}

impl OpenBook {
    pub fn open(path: &str) -> Result<(EpubBookInfo, Self), UserError> {
        let invalid = |detail: String| UserError::with_detail("invalidBook", detail);
        if is_aozora(path) {
            let (info, book) = AozoraBook::open(path).map_err(invalid)?;
            return Ok((info, Self::Aozora(book)));
        }
        if is_zip(path) {
            // 中身で青空文庫・単独のテキスト・コミックを決める (zip_book.rs)。決めた後の読み方は、
            // `.txt` と `.cbz` を直接開くときと同じ
            return match zip_book::open(path) {
                Ok(ZipBook::Aozora(text) | ZipBook::Text(text)) => {
                    let (info, book) = AozoraBook::open_zip_text(path, text);
                    Ok((info, Self::Aozora(book)))
                }
                Ok(ZipBook::Comic(archive)) => {
                    let (info, book) = ComicBook::from_archive(path, archive).map_err(invalid)?;
                    Ok((info, Self::Comic(book)))
                }
                Err(ZipError::NoBook) => Err(UserError::new("zipHasNoBook")),
                Err(ZipError::ManyTexts) => Err(UserError::new("zipHasManyTexts")),
                Err(ZipError::TooLarge) => Err(UserError::new("zipTooLarge")),
                Err(ZipError::Failed(detail)) => Err(invalid(detail)),
            };
        }
        if is_comic(path) {
            let (info, book) = ComicBook::open(path).map_err(invalid)?;
            return Ok((info, Self::Comic(book)));
        }
        let mut parser = EpubParser::new(path).map_err(invalid)?;
        let (info, spine) = parser.open().map_err(invalid)?;
        Ok((info, Self::Epub(Box::new(OpenEpub { parser, spine }))))
    }

    pub fn load_chapter(&mut self, index: usize) -> Result<ChapterContent, String> {
        match self {
            Self::Epub(epub) => epub.parser.load_chapter(&epub.spine, index),
            Self::Aozora(book) => book.load_chapter(index),
            Self::Comic(book) => book.load_chapter(index),
        }
    }

    /// この本の画像を `base` の `book-resource` プロトコルから返す (crate::resources を参照)。
    /// 青空文庫は ZIP の中で確認できた挿絵だけを出す。
    pub fn serve_resources_from(&mut self, base: String) {
        match self {
            Self::Epub(epub) => epub.parser.serve_resources_from(base),
            Self::Comic(book) => book.serve_resources_from(base),
            Self::Aozora(book) => book.serve_resources_from(base),
        }
    }

    /// `path` から開いたこの本について、`book-resource` プロトコルが返すもの
    /// (crate::resources を参照)。直接の `.txt` には返すものが無い。
    pub fn resources(&self, path: &str) -> Option<ArchiveResources> {
        match self {
            Self::Epub(_) => Some(ArchiveResources::new(path, Servable::Epub)),
            Self::Comic(book) => Some(ArchiveResources::new(
                path,
                Servable::Pages(book.pages().iter().cloned().collect()),
            )),
            Self::Aozora(book) => book.resources(path),
        }
    }

    pub fn chapter_count(&self) -> usize {
        match self {
            Self::Epub(epub) => epub.spine.len(),
            Self::Aozora(book) => book.chapter_count(),
            Self::Comic(book) => book.chapter_count(),
        }
    }

    /// 本にあるままの章 1 つのマークアップ。本文を検索するため。漫画のページは画像で、
    /// 探す文字が無い。
    pub fn chapter_markup(&mut self, index: usize) -> Result<String, String> {
        match self {
            Self::Epub(epub) => epub.parser.content_document(&epub.spine, index),
            Self::Aozora(book) => book.chapter_markup(index).map(str::to_string),
            Self::Comic(_) => Ok(String::new()),
        }
    }
}

/// 青空文庫はただのテキストを公開するので、その作品をほかの .txt と見分けるのは中に
/// 書かれたものだけ。変換はふつうのテキストのファイルを記法の無い作品として読み、
/// それはもともとそう見えるべきもの。
fn is_aozora(path: &str) -> bool {
    has_extension(path, "txt")
}

/// `.zip` は青空文庫のテキストを入れたものも、画像を入れたコミックもある。中身を見て
/// 決める ([`zip_book`])。
fn is_zip(path: &str) -> bool {
    has_extension(path, "zip")
}

/// コミックのアーカイブは EPUB と同じ ZIP だが、パッケージ文書が無い。見分けられるのは
/// 拡張子だけ。
fn is_comic(path: &str) -> bool {
    has_extension(path, "cbz")
}

/// リーダーがそもそも開けるファイルか。起動時に OS が渡すパスに使う。そこには何が
/// 届いてもおかしくない。
pub fn is_supported(path: &str) -> bool {
    ["epub", "txt", "zip", "cbz"]
        .into_iter()
        .any(|extension| has_extension(path, extension))
}

fn has_extension(path: &str, extension: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|found| found.eq_ignore_ascii_case(extension))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    use crate::comic::testing::{comic, png};

    /// 拡張子を付けた一時ファイル
    fn temp_file(suffix: &str, bytes: &[u8]) -> tempfile::NamedTempFile {
        let mut file = tempfile::Builder::new().suffix(suffix).tempfile().unwrap();
        file.write_all(bytes).unwrap();
        file
    }

    /// 章が 2 つの小さな EPUB
    fn epub() -> tempfile::NamedTempFile {
        let file = tempfile::Builder::new().suffix(".epub").tempfile().unwrap();
        let mut zip = zip::ZipWriter::new(file.reopen().unwrap());
        let stored = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        let chapter = |text: &str| {
            format!(
                r#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>{text}</p></body></html>"#
            )
        };
        let entries = [
            ("mimetype", "application/epub+zip".to_string()),
            (
                "META-INF/container.xml",
                r#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#
                    .to_string(),
            ),
            (
                "content.opf",
                r#"<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:book</dc:identifier><dc:title>本</dc:title><dc:language>ja</dc:language>
  </metadata>
  <manifest>
    <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
    <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="a"/><itemref idref="b"/></spine>
</package>"#
                    .to_string(),
            ),
            ("a.xhtml", chapter("一つ目の章")),
            ("b.xhtml", chapter("二つ目の章")),
        ];
        for (name, data) in entries {
            zip.start_file(name, stored).unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        file
    }

    /// `entries` (名前とバイト) を入れた .zip
    fn zip_of(entries: &[(&str, &[u8])]) -> tempfile::NamedTempFile {
        let file = tempfile::Builder::new().suffix(".zip").tempfile().unwrap();
        let mut zip = zip::ZipWriter::new(file.reopen().unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        file
    }

    const WORK: &str = "銀河鉄道の夜\n宮沢賢治\n\n　ではみなさんは。\n\n底本：「銀河鉄道の夜」\n";

    fn open(file: &tempfile::NamedTempFile) -> Result<(EpubBookInfo, OpenBook), UserError> {
        OpenBook::open(file.path().to_str().unwrap())
    }

    #[test]
    fn opens_an_epub_and_serves_its_pictures() {
        let file = epub();
        let (info, mut book) = open(&file).unwrap();
        assert!(matches!(book, OpenBook::Epub(_)));
        assert_eq!(info.metadata.title, "本");
        assert_eq!((info.total_chapters, book.chapter_count()), (2, 2));
        assert!(book.load_chapter(1).unwrap().content.contains("二つ目の章"));
        assert!(book.chapter_markup(0).unwrap().contains("一つ目の章"));
        assert!(book.load_chapter(2).is_err());
        assert!(book.resources(file.path().to_str().unwrap()).is_some());
    }

    #[test]
    fn opens_an_aozora_text_which_has_no_pictures() {
        let text = "銀河鉄道の夜\n宮沢賢治\n\n　ではみなさんは。\n\n底本：「銀河鉄道の夜」\n";
        let file = temp_file(".txt", text.as_bytes());
        let (info, mut book) = open(&file).unwrap();
        assert!(matches!(book, OpenBook::Aozora(_)));
        assert_eq!(info.metadata.title, "銀河鉄道の夜");
        assert_eq!(book.chapter_count(), info.total_chapters);
        assert!(book.chapter_markup(0).unwrap().contains("ではみなさんは"));
        assert!(book
            .load_chapter(0)
            .unwrap()
            .content
            .contains("ではみなさんは"));
        assert!(book.resources(file.path().to_str().unwrap()).is_none());
        // 画像が無いので、出どころを教えても何もしない
        book.serve_resources_from("book-resource://localhost/x/".into());
    }

    #[test]
    fn opens_a_zip_holding_one_shift_jis_text_like_the_text_itself() {
        let (sjis, _, _) = encoding_rs::SHIFT_JIS.encode(WORK);
        // 青空文庫の zip は、ほかに画像などが入っていることがある。名前は見分けにだけ使い、パスとしては使わない
        // (`..` で始まる名前は隠しファイルと同じに数えない)
        let file = zip_of(&[("gingatetsudo.TXT", &sjis), ("fig001.png", b"\x89PNG")]);
        let path = file.path().to_str().unwrap();
        let (info, mut book) = OpenBook::open(path).unwrap();
        assert!(matches!(book, OpenBook::Aozora(_)));
        assert_eq!(info.metadata.title, "銀河鉄道の夜");
        assert_eq!(info.metadata.author, "宮沢賢治");
        assert_eq!(info.metadata.writing_mode, "vertical-rl");
        assert!(book
            .load_chapter(0)
            .unwrap()
            .content
            .contains("ではみなさんは"));
        assert!(book.resources(path).is_none());

        // .txt を直接開いたときと同じ本になる
        let (text_info, _) = open(&temp_file(".txt", WORK.as_bytes())).unwrap();
        assert_eq!(info.metadata.identifier, text_info.metadata.identifier);
        assert_eq!(info.total_chapters, text_info.total_chapters);
    }

    #[test]
    fn a_plain_text_zip_uses_the_direct_text_conversion_and_zip_identity() {
        let text = "短い作品\n作者\n\n　風が吹く。吾輩《わがはい》は猫である。<script>x</script>\n";
        let plain = temp_file(".txt", text.as_bytes());
        let file = zip_of(&[("nested/work.txt", text.as_bytes())]);
        let (direct_info, mut direct) = open(&plain).unwrap();
        let (zip_info, mut zipped) = open(&file).unwrap();
        assert!(matches!(zipped, OpenBook::Aozora(_)));
        assert_eq!(
            serde_json::to_value(&zip_info).unwrap(),
            serde_json::to_value(&direct_info).unwrap()
        );
        for index in 0..direct.chapter_count() {
            let content = zipped.load_chapter(index).unwrap().content;
            assert_eq!(content, direct.load_chapter(index).unwrap().content);
            assert!(!content.contains("<script>"));
            assert!(content.contains("&lt;script&gt;"));
        }
        // 指紋と読書位置の鍵は、開く引数の zip のパス・バイトから求める (lib.rs)。
        // 項目名は識別子や代用の題名にも使わない。
        let empty = zip_of(&[("nested/entry.txt", b"")]);
        let (info, _) = open(&empty).unwrap();
        assert_eq!(
            info.metadata.title,
            empty.path().file_stem().unwrap().to_str().unwrap()
        );
        assert!(info.metadata.identifier.is_empty());
        assert_ne!(
            crate::fingerprint::of_file(file.path()).unwrap(),
            crate::fingerprint::of_file(plain.path()).unwrap()
        );
    }

    #[test]
    fn opens_a_zip_holding_one_utf8_text_and_ignores_hidden_entries() {
        let file = zip_of(&[
            ("__MACOSX/._work.txt", b"junk"),
            (".hidden.txt", b"junk"),
            ("work/", b""),
            ("../escape.txt", b"junk"),
            ("work/work.txt", WORK.as_bytes()),
        ]);
        let (info, _) = open(&file).unwrap();
        assert_eq!(info.metadata.title, "銀河鉄道の夜");
    }

    #[test]
    fn a_zip_that_is_no_book_is_refused_with_a_code_that_says_why() {
        let none = open(&zip_of(&[("a.bmp", b"x"), ("readme.md", b"x")]));
        assert_eq!(none.err().unwrap().code, "zipHasNoBook");
        let empty = open(&zip_of(&[]));
        assert_eq!(empty.err().unwrap().code, "zipHasNoBook");
        let many = open(&zip_of(&[
            ("a.txt", WORK.as_bytes()),
            ("b/b.txt", WORK.as_bytes()),
        ]));
        assert_eq!(many.err().unwrap().code, "zipHasManyTexts");
        // 数の上限を超えた zip は、そのことが分かるエラーで断る
        let names: Vec<String> = (0..257).map(|n| format!("{n}.txt")).collect();
        let crowded: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b"x"[..])).collect();
        assert_eq!(open(&zip_of(&crowded)).err().unwrap().code, "zipTooLarge");
        let broken = open(&temp_file(".zip", b"not a zip")).err().unwrap();
        assert_eq!(broken.code, "invalidBook");
    }

    #[test]
    fn a_zip_of_pictures_opens_as_a_comic_through_the_same_path_as_a_cbz() {
        let pictures: Vec<(String, Vec<u8>)> = ["10", "2", "1"]
            .iter()
            .map(|n| (format!("vol/{n}.png"), png(100, 150)))
            .collect();
        let entries: Vec<(&str, &[u8])> = pictures
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .chain([(
                "ComicInfo.xml",
                br#"<ComicInfo><Title>zip</Title><Manga>No</Manga></ComicInfo>"#.as_slice(),
            )])
            .collect();
        let zip = zip_of(&entries);
        let path = zip.path().to_str().unwrap();
        let (info, mut book) = OpenBook::open(path).unwrap();
        assert!(matches!(book, OpenBook::Comic(_)));
        assert_eq!(info.metadata.title, "zip");
        assert_eq!(info.metadata.direction, "ltr");
        assert_eq!((info.total_chapters, book.chapter_count()), (3, 3));
        // 数字は数として並べる (.cbz と同じ)
        assert_eq!(book.load_chapter(2).unwrap().href, "vol/10.png");
        assert_eq!(book.chapter_markup(0).unwrap(), "");
        assert!(book.resources(path).is_some());

        // 同じ中身を .cbz として開いても、同じページが同じ順に並ぶ
        let cbz = temp_file(".cbz", &std::fs::read(zip.path()).unwrap());
        let (cbz_info, cbz_book) = open(&cbz).unwrap();
        assert_eq!(
            cbz_info.spine.iter().map(|s| &s.href).collect::<Vec<_>>(),
            info.spine.iter().map(|s| &s.href).collect::<Vec<_>>()
        );
        assert!(matches!(cbz_book, OpenBook::Comic(_)));
    }

    #[test]
    fn a_zip_of_pictures_with_a_plain_description_is_a_comic_from_ten_pictures() {
        let pictures: Vec<(String, Vec<u8>)> = (1..=10)
            .map(|n| (format!("{n:02}.jpg"), png(100, 150)))
            .collect();
        let mut entries: Vec<(&str, &[u8])> = pictures
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect();
        entries.push(("info.txt", "スキャン情報\n".as_bytes()));
        let (_, book) = open(&zip_of(&entries)).unwrap();
        assert!(matches!(book, OpenBook::Comic(_)));
        // 9 枚なら単独のテキストとして開く
        entries.remove(9);
        assert!(matches!(
            open(&zip_of(&entries)).unwrap().1,
            OpenBook::Aozora(_)
        ));
        // 説明が 2 つなら、9 枚では選べず、10 枚ならコミックになる
        entries.push(("license.txt", b"license"));
        assert_eq!(
            open(&zip_of(&entries)).err().unwrap().code,
            "zipHasManyTexts"
        );
        entries.push((pictures[9].0.as_str(), pictures[9].1.as_slice()));
        assert!(matches!(
            open(&zip_of(&entries)).unwrap().1,
            OpenBook::Comic(_)
        ));
    }

    #[test]
    fn an_aozora_zip_with_pictures_is_still_aozora() {
        let mut entries: Vec<(String, Vec<u8>)> = (1..=12)
            .map(|n| (format!("fig/{n}.png"), png(100, 150)))
            .collect();
        entries.push(("work.txt".into(), WORK.as_bytes().to_vec()));
        let entries: Vec<(&str, &[u8])> = entries
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect();
        let (info, book) = open(&zip_of(&entries)).unwrap();
        assert!(matches!(book, OpenBook::Aozora(_)));
        assert_eq!(info.metadata.title, "銀河鉄道の夜");
    }

    #[test]
    fn a_zipped_text_uses_its_own_directory_and_only_valid_raster_illustrations() {
        let picture = png(321, 456);
        let notes = [
            "挿絵（fig.png）入る",
            "図（data.bin、横321×縦456）入る",
            "「説明」のキャプション付きの図（fig.png）入る",
            "挿絵（missing.png）入る",
            "挿絵（fake.png）入る",
            "挿絵（script.svg）入る",
            "挿絵（../escape.png）入る",
            "挿絵（/abs.png）入る",
            "挿絵（C:drive.png）入る",
            "挿絵（back\\slash.png）入る",
            "挿絵（nul\0.png）入る",
            "挿絵（tab\t.png）入る",
        ]
        .map(|note| format!("前［＃{note}］後"))
        .join("\n");
        let text = format!("絵の本\n著者\n\n{notes}\n底本：見本\n");
        let file = zip_of(&[
            ("work/book.txt", text.as_bytes()),
            ("work/fig.png", &picture),
            ("work/data.bin", &picture),
            ("work/fake.png", b"<script>evil</script>"),
            ("work/script.svg", b"<svg/>"),
            ("escape.png", &picture),
            ("work/unreferenced.png", &picture),
        ]);
        let path = file.path().to_str().unwrap();
        let (info, mut book) = open(&file).unwrap();
        let resources = book.resources(path).unwrap();
        book.serve_resources_from("book-resource://localhost/token/".into());
        let html = book.load_chapter(0).unwrap().content;
        assert_eq!(html.matches("<img ").count(), 3);
        assert!(html.contains("book-resource://localhost/token/work%2Ffig%2Epng"));
        assert!(html.contains("data-label=\"説明\""));
        for name in [
            "missing.png",
            "fake.png",
            "script.svg",
            "../escape.png",
            "/abs.png",
            "C:drive.png",
            "back\\slash.png",
            "nul\0.png",
            "tab\t.png",
        ] {
            assert!(
                html.contains(&format!("data-label=\"［挿絵：{name}］\"")),
                "{name:?}"
            );
        }
        assert_eq!(resources.read("work/data.bin").unwrap().1, "image/png");
        for name in [
            "escape.png",
            "work/unreferenced.png",
            "work/book.txt",
            "work/fake.png",
            "work/script.svg",
        ] {
            assert!(resources.read(name).is_err(), "{name}");
        }
        // 同じ本文を直接開いても隣の画像は読まず、識別子と本文の文字は変わらない。
        let dir = tempfile::tempdir().unwrap();
        let direct = dir.path().join("book.txt");
        std::fs::write(&direct, text.as_bytes()).unwrap();
        std::fs::write(dir.path().join("fig.png"), &picture).unwrap();
        let (direct_info, mut direct_book) = OpenBook::open(direct.to_str().unwrap()).unwrap();
        assert!(direct_book.resources(direct.to_str().unwrap()).is_none());
        let direct_html = direct_book.load_chapter(0).unwrap().content;
        assert!(!direct_html.contains("<img "));
        assert_eq!(direct_info.metadata.identifier, info.metadata.identifier);
        assert_eq!(
            crate::search::visible_text(&html),
            crate::search::visible_text(&direct_html)
        );
    }

    #[test]
    fn a_text_over_the_size_limit_is_refused() {
        // 0 を 33 MiB。圧縮すれば小さい zip になる
        let big = vec![0u8; 33 * 1024 * 1024];
        let file = zip_of(&[("big.txt", &big)]);
        let error = open(&file).err().unwrap();
        assert_eq!(error.code, "invalidBook");
        assert!(error.detail.unwrap().contains("too large"));
    }

    #[test]
    fn opens_a_comic_whose_pages_have_no_text_to_search() {
        let file = comic(&[("1.png", png(100, 150)), ("2.png", png(100, 150))], None);
        let path = file.path().to_str().unwrap();
        let (info, mut book) = OpenBook::open(path).unwrap();
        assert!(matches!(book, OpenBook::Comic(_)));
        assert_eq!((info.total_chapters, book.chapter_count()), (2, 2));
        assert_eq!(book.chapter_markup(0).unwrap(), "");
        assert!(book.load_chapter(1).is_ok());
        assert!(book.load_chapter(2).is_err());
        assert!(book.resources(path).is_some());
    }

    #[test]
    fn a_file_that_is_not_what_its_name_says_is_an_error() {
        assert!(open(&temp_file(".epub", b"plain text, not a zip")).is_err());
        assert!(open(&temp_file(".cbz", b"plain text, not a zip")).is_err());
        // EPUB の中身でも、名前が .cbz ならコミックとして読む (ページが無い)
        let epub = epub();
        let named_cbz = epub.path().with_extension("cbz");
        std::fs::copy(epub.path(), &named_cbz).unwrap();
        let opened = OpenBook::open(named_cbz.to_str().unwrap());
        std::fs::remove_file(&named_cbz).unwrap();
        assert!(opened.is_err());
    }

    #[test]
    fn the_format_is_decided_by_the_extension() {
        assert!(is_supported("/books/猫.EPUB"));
        assert!(is_supported("/books/kokoro.txt"));
        assert!(is_supported("/comics/はやて 01.CBZ"));
        assert!(is_supported("/books/kokoro.ZIP"));
        assert!(is_zip("/books/kokoro.zip"));
        assert!(!is_comic("/books/kokoro.zip"));
        assert!(!is_aozora("/books/kokoro.zip"));
        assert!(is_comic("/comics/a.cbz"));
        assert!(!is_supported("/books/cover.png"));
        assert!(!is_supported("/books/epub"));
        assert!(is_aozora("/books/KOKORO.TXT"));
        assert!(!is_aozora("/books/猫.epub"));
    }

    #[test]
    fn a_stale_close_does_not_evict_a_reopened_book_or_its_resource_token() {
        let file = comic(&[("1.png", png(100, 150)), ("2.png", png(100, 150))], None);
        let path = file.path().to_str().unwrap().to_string();
        let store = BookStore::default();
        let tokens = ResourceTokens::default();
        let texts = ChapterTexts::default();

        let req = |client_id: &'static str, seq: u64| {
            Some(ClientRequest {
                client_id: Some(client_id),
                seq,
            })
        };

        // 1 回目のオープン
        let (_, book1) = OpenBook::open(&path).unwrap();
        let res1 = book1.resources(&path);
        let id1 = store
            .register(path.clone(), book1, res1, req("c1", 1), &tokens, &texts)
            .unwrap();

        // 同じパスを 2 回目として開き直す (1 回目の close より先に到着したケース)
        let (_, book2) = OpenBook::open(&path).unwrap();
        let res2 = book2.resources(&path);
        let id2 = store
            .register(path.clone(), book2, res2, req("c1", 2), &tokens, &texts)
            .unwrap();
        assert_ne!(id1, id2);

        // 遅れて届いた 1 回目の close は 2 回目の本もトークンも消さない
        assert!(!store
            .close(&path, Some(id1), None, &tokens, &texts)
            .unwrap());
        let active = store
            .get(&path)
            .unwrap()
            .expect("reopened book must remain");
        let chapter = active.lock().unwrap().load_chapter(0).unwrap();
        // 2 回目のトークン URL が引き続き有効であることを確かめる
        let prefix = if cfg!(any(windows, target_os = "android")) {
            "http://book-resource.localhost/"
        } else {
            "book-resource://localhost/"
        };
        let rest = chapter
            .content
            .split_once(prefix)
            .expect("resource URL present")
            .1;
        let url_path = rest.split('"').next().unwrap();
        let http_req = tauri::http::Request::builder()
            .uri(format!("http://book-resource.localhost/{url_path}"))
            .body(Vec::new())
            .unwrap();
        let resp = crate::resources::respond(&tokens, &http_req);
        assert_eq!(resp.status(), tauri::http::StatusCode::OK);

        // 2 回目の open_id による close は正しく本とトークンを閉じる
        assert!(store
            .close(&path, Some(id2), req("c1", 3), &tokens, &texts)
            .unwrap());
        assert!(store.get(&path).unwrap().is_none());
        let resp_after = crate::resources::respond(&tokens, &http_req);
        assert_eq!(resp_after.status(), tauri::http::StatusCode::NOT_FOUND);
    }

    #[test]
    fn an_out_of_order_open_does_not_overwrite_or_evict_a_newer_open() {
        let file = comic(&[("1.png", png(100, 150)), ("2.png", png(100, 150))], None);
        let path = file.path().to_str().unwrap().to_string();
        let store = BookStore::default();
        let tokens = ResourceTokens::default();
        let texts = ChapterTexts::default();
        let req = |client_id: &'static str, seq: u64| {
            Some(ClientRequest {
                client_id: Some(client_id),
                seq,
            })
        };

        // 先に出した要求 (seq = 1) より後に、新しい要求 (seq = 2) が先に登録を完了する
        let (_, newer_book) = OpenBook::open(&path).unwrap();
        let newer_res = newer_book.resources(&path);
        let newer_id = store
            .register(
                path.clone(),
                newer_book,
                newer_res,
                req("c1", 2),
                &tokens,
                &texts,
            )
            .unwrap();
        assert!(newer_id > 0);

        let active_before = store.get(&path).unwrap().unwrap();
        let chapter_before = active_before.lock().unwrap().load_chapter(0).unwrap();

        // 遅れて到着した古い要求 (seq = 1) は登録されず 0 を返し、新しい本もトークンも壊さない
        let (_, older_book) = OpenBook::open(&path).unwrap();
        let older_res = older_book.resources(&path);
        let older_id = store
            .register(
                path.clone(),
                older_book,
                older_res,
                req("c1", 1),
                &tokens,
                &texts,
            )
            .unwrap();
        assert_eq!(older_id, 0);

        // 仮に古い側が open_id = 0 で close を呼んでも新しい本は消えない
        assert!(!store
            .close(&path, Some(older_id), None, &tokens, &texts)
            .unwrap());
        let active_after = store.get(&path).unwrap().expect("newer book must remain");
        let chapter_after = active_after.lock().unwrap().load_chapter(0).unwrap();
        assert_eq!(chapter_before.content, chapter_after.content);

        let prefix = if cfg!(any(windows, target_os = "android")) {
            "http://book-resource.localhost/"
        } else {
            "book-resource://localhost/"
        };
        let url_path = chapter_after
            .content
            .split_once(prefix)
            .unwrap()
            .1
            .split('"')
            .next()
            .unwrap();
        let http_req = tauri::http::Request::builder()
            .uri(format!("http://book-resource.localhost/{url_path}"))
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            crate::resources::respond(&tokens, &http_req).status(),
            tauri::http::StatusCode::OK
        );
    }

    #[test]
    fn reopening_same_book_after_webview_reload_succeeds_and_retires_old_client() {
        let file = comic(&[("1.png", png(100, 150)), ("2.png", png(100, 150))], None);
        let path = file.path().to_str().unwrap().to_string();
        let store = BookStore::default();
        let tokens = ResourceTokens::default();
        let texts = ChapterTexts::default();
        let req = |client_id: &'static str, seq: u64| {
            Some(ClientRequest {
                client_id: Some(client_id),
                seq,
            })
        };

        // 再読み込み前の WebView (c1) で開いて閉じる (seq は 2 まで進む)
        let (_, book1) = OpenBook::open(&path).unwrap();
        let res1 = book1.resources(&path);
        let id1 = store
            .register(path.clone(), book1, res1, req("c1", 1), &tokens, &texts)
            .unwrap();
        assert!(store
            .close(&path, Some(id1), req("c1", 2), &tokens, &texts)
            .unwrap());

        // WebView 再読み込み後 (c2) は seq = 1 から始まるが、同じ本を問題なく開き直せる
        let (_, book2) = OpenBook::open(&path).unwrap();
        let res2 = book2.resources(&path);
        let id2 = store
            .register(path.clone(), book2, res2, req("c2", 1), &tokens, &texts)
            .unwrap();
        assert!(id2 > id1);
        assert!(store.get(&path).unwrap().is_some());

        // 再読み込み前の旧 WebView (c1) から遅れて届いたオープン要求は番号が大きくても拒否される
        let (_, stale_book) = OpenBook::open(&path).unwrap();
        let stale_res = stale_book.resources(&path);
        let stale_id = store
            .register(
                path.clone(),
                stale_book,
                stale_res,
                req("c1", 99),
                &tokens,
                &texts,
            )
            .unwrap();
        assert_eq!(stale_id, 0);
        assert!(store.get(&path).unwrap().is_some());
    }
}
