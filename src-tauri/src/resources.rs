// `book-resource` プロトコル。開いている本から画像とフォントを返す。
//
// 以前は、章の画像は HTML の中に base64 の `data:` URI で入れて運んでいた。画像の本では
// ページごとに数 MB を IPC に通し、その 3 分の 1 は水増し分だった。本に
// 埋め込まれたフォントも同じで、スタイルシートでそれを宣言する章ごとに運んでいた。今は章が
// 画像とフォントでここを指し (epub/chapters.rs)、webview がページに要るときに 1 つずつ、
// アーカイブから直接取る。
//
// アーカイブは、開いている本のものではなく自分で開いたハンドルで読む (`ArchiveResources`)。
// 章を展開している間に画像が待たされることはなく、漫画の見開きの 2 枚の画像は並んで読める。
//
// 届く範囲はわざと狭くしてある。
//   - URL は本をパスではなく、開いたときに渡したトークンで指す。トークンは本とともに
//     無くなる (閉じるか開き直したとき)
//   - 読むのはその本のアーカイブの項目だけで、画像とフォントだけ (`is_served`)。漫画は
//     ページだけ
//   - 応答は `nosniff` で、何も動かさない CSP を付ける。SVG を単独で開いても、スクリプトは
//     動かない
// アプリ自身の CSP は、画像とフォントがここから来るのを許す (tauri.conf.json の img-src と
// font-src)。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::hash::{BuildHasher, Hasher};
use std::io::BufReader;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::http::{header, Request, Response, StatusCode};
use zip::ZipArchive;

use crate::epub::archive::read_zip_entry_capped;

/// webview に登録する URI のスキーム
pub const SCHEME: &str = "book-resource";

/// 本ごとに、要求の間も開いておくアーカイブのハンドルの数。見開きは 2 枚の画像を同時に求め、
/// 先読みがもう少し求める。これより多いときは要るときに開き、後で閉じる。
const MAX_IDLE_HANDLES: usize = 4;

/// このメディアタイプの項目を返すかどうか。画像と、本のスタイルシートが宣言するフォント。
/// 本の文書やスクリプトを、この経路で読み込ませる理由は無い。
pub fn is_served(media_type: &str) -> bool {
    media_type.starts_with("image/") || media_type.starts_with("font/")
}

/// プロトコルが返す、本のアーカイブの項目
pub enum Servable {
    /// EPUB の画像とフォント。拡張子で見分ける
    Epub,
    /// 漫画のページ。アーカイブのほかのものは返さない
    Pages(HashSet<String>),
    /// 青空文庫の本文が指し、開いたときに中身を確かめた挿絵だけ。返すときも形式を確かめる。
    Illustrations(HashSet<String>),
}

/// 青空文庫の注記から選べる ZIP の名前。OS のパスとしては使わないが、危険な形は断る。
pub(crate) fn safe_image_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && name.split('/').all(|part| !part.is_empty() && part != ".")
}

/// 拡張子や ZIP の宣言ではなく先頭のバイトから、実行できない 4 種の画像だけを見分ける。
pub(crate) fn raster_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// プロトコルが読む形の、開いている本のアーカイブ。
pub struct ArchiveResources {
    path: PathBuf,
    servable: Servable,
    /// 前の要求のために開いて、今使っていないハンドル
    idle: Mutex<Vec<ZipArchive<BufReader<File>>>>,
}

impl ArchiveResources {
    pub fn new(path: impl Into<PathBuf>, servable: Servable) -> Self {
        Self {
            path: path.into(),
            servable,
            idle: Mutex::new(Vec::new()),
        }
    }

    fn media_type(&self, name: &str) -> Option<&'static str> {
        match &self.servable {
            Servable::Epub => Some(crate::epub::media_type(name)).filter(|mime| is_served(mime)),
            Servable::Pages(pages) if pages.contains(name) => crate::comic::image_mime(name),
            Servable::Pages(_) => None,
            Servable::Illustrations(_) => None,
        }
    }

    /// WebView に返す `Cache-Control`。
    /// コミックのページ画像 (`Servable::Pages`) は 1 ページ限りで章をまたいで共有されないため、
    /// WebView の HTTP キャッシュに数百 MB 溜め込まないよう `no-store` にする。
    /// EPUB・青空文庫のフォントや共通画像はトークン単位で不変なのでキャッシュして共有する
    fn cache_control(&self) -> &'static str {
        match &self.servable {
            Servable::Pages(_) => "no-store",
            Servable::Epub | Servable::Illustrations(_) => "private, max-age=86400, immutable",
        }
    }

    /// 返す項目なら、項目 `name` とそのメディアタイプ。
    pub fn read(&self, name: &str) -> Result<(Vec<u8>, &'static str), String> {
        let not_served = || format!("Not served: {name}");
        let mime = match &self.servable {
            Servable::Illustrations(names) => {
                if !safe_image_name(name) || !names.contains(name) {
                    return Err(not_served());
                }
                None
            }
            _ => Some(self.media_type(name).ok_or_else(not_served)?),
        };
        let mut archive = match self.idle.lock().ok().and_then(|mut idle| idle.pop()) {
            Some(archive) => archive,
            None => {
                let file = File::open(&self.path).map_err(|e| format!("{name}: {e}"))?;
                ZipArchive::new(BufReader::new(file)).map_err(|e| format!("{name}: {e}"))?
            }
        };
        let bytes = match archive.by_name(name) {
            Ok(mut entry) => read_zip_entry_capped(&mut entry, name),
            Err(e) => Err(format!("{name}: {e}")),
        };
        if let Ok(mut idle) = self.idle.lock() {
            if idle.len() < MAX_IDLE_HANDLES {
                idle.push(archive);
            }
        }
        let bytes = bytes?;
        let mime = mime
            .or_else(|| raster_image_mime(&bytes))
            .ok_or_else(not_served)?;
        Ok((bytes, mime))
    }
}

/// 返している本。開いたときのパスと、そのアーカイブ
struct Served {
    path: String,
    resources: Arc<ArchiveResources>,
}

/// 開いている本のトークンと、それぞれが返すもの。
#[derive(Default)]
pub struct ResourceTokens(Mutex<HashMap<String, Served>>);

impl ResourceTokens {
    /// `path` の本の新しいトークン。前に持っていたものは置き換える。
    pub fn issue(&self, path: &str, resources: ArchiveResources) -> Option<String> {
        let token = new_token();
        let mut tokens = self.0.lock().ok()?;
        tokens.retain(|_, served| served.path != path);
        tokens.insert(
            token.clone(),
            Served {
                path: path.to_string(),
                resources: Arc::new(resources),
            },
        );
        Some(token)
    }

    pub fn revoke(&self, path: &str) {
        if let Ok(mut tokens) = self.0.lock() {
            tokens.retain(|_, served| served.path != path);
        }
    }

    fn resources(&self, token: &str) -> Option<Arc<ArchiveResources>> {
        let tokens = self.0.lock().ok()?;
        tokens
            .get(token)
            .map(|served| Arc::clone(&served.resources))
    }
}

/// トークンから決まる、本のリソースを返す場所。Windows の WebView2 (と Android) は、独自の
/// スキームを http://<scheme>.localhost の形でしか受け付けない。
pub fn base_url(token: &str) -> String {
    if cfg!(any(windows, target_os = "android")) {
        format!("http://{SCHEME}.localhost/{token}/")
    } else {
        format!("{SCHEME}://localhost/{token}/")
    }
}

/// 誰にも推測できない 128 ビット。標準ライブラリのハッシャーは OS の乱数で鍵を決め、
/// ここではそれで足りる。
fn new_token() -> String {
    let random = std::collections::hash_map::RandomState::new();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut parts = [0u64; 2];
    for (i, part) in parts.iter_mut().enumerate() {
        let mut hasher = random.build_hasher();
        hasher.write_u128(nanos);
        hasher.write_usize(i);
        *part = hasher.finish();
    }
    format!("{:016x}{:016x}", parts[0], parts[1])
}

/// `/<トークン>/<アーカイブのパス>` の要求に答える。
pub fn respond(tokens: &ResourceTokens, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = request.uri().path().trim_start_matches('/');
    let Some((token, encoded)) = path.split_once('/') else {
        return status(StatusCode::NOT_FOUND);
    };
    let name = percent_encoding::percent_decode_str(encoded)
        .decode_utf8_lossy()
        .into_owned();
    let Some(resources) = tokens.resources(token) else {
        return status(StatusCode::NOT_FOUND);
    };
    match resources.read(&name) {
        Ok((bytes, mime)) => {
            let mut response = Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                .header(
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; style-src 'unsafe-inline'",
                )
                // コミックのページ画像は no-store、EPUB のフォントや共通リソースはトークン単位で共有する
                .header(header::CACHE_CONTROL, resources.cache_control());
            // フォントは CORS のモードで取られ、章のオリジンはこのスキームではなくアプリの
            // もの。本を守るのはトークン
            if mime.starts_with("font/") {
                response = response.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
            }
            response
                .body(bytes)
                .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
        }
        Err(err) => {
            log::warn!("No resource {name}: {err}");
            status(StatusCode::NOT_FOUND)
        }
    }
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = code;
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::testing_book;

    #[test]
    fn illustration_names_and_raster_signatures_are_checked_without_paths() {
        for name in [
            "",
            "../a.png",
            "a/../b.png",
            "a..png",
            "/a.png",
            "//host/a",
            "a\\b.png",
            "C:a.png",
            "a\0.png",
            "a\n.png",
            "a\u{7f}.png",
            "a//b.png",
            "./a.png",
        ] {
            assert!(!safe_image_name(name), "{name:?}");
        }
        for name in ["fig01.png", "画像/図 &\"'.png", "a%2f.png"] {
            assert!(safe_image_name(name), "{name}");
        }
        for (bytes, mime) in [
            (b"\x89PNG\r\n\x1a\n".as_slice(), "image/png"),
            (b"\xff\xd8\xff".as_slice(), "image/jpeg"),
            (b"GIF87a".as_slice(), "image/gif"),
            (b"GIF89a".as_slice(), "image/gif"),
            (b"RIFF\x00\x00\x00\x00WEBP".as_slice(), "image/webp"),
        ] {
            assert_eq!(raster_image_mime(bytes), Some(mime));
        }
        for bytes in [
            b"<svg/>".as_slice(),
            b"\x89PNG",
            b"RIFF0000WAVE",
            b"text",
            b"wOF2",
        ] {
            assert_eq!(raster_image_mime(bytes), None);
        }
    }

    #[test]
    fn an_aozora_token_serves_only_its_verified_illustrations_and_is_revoked() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let tokens = ResourceTokens::default();
        let mut issued = Vec::new();
        for (index, picture_name) in ["fig &\"'.png", "other.png"].iter().enumerate() {
            let path = dir.path().join(format!("{index}.zip"));
            let picture = crate::comic::testing::png(100, 150);
            let text = format!("題名\n著者\n\n前［＃挿絵（{picture_name}）入る］後\n［＃図（fake.png）入る］\n底本：見本\n");
            let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
            for (name, bytes) in [
                ("book.txt", text.as_bytes()),
                (*picture_name, picture.as_slice()),
                ("unreferenced.png", picture.as_slice()),
                ("fake.png", b"<html>text</html>"),
                ("font.woff2", b"wOF2"),
            ] {
                zip.start_file(name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(bytes).unwrap();
            }
            zip.finish().unwrap();
            let path = path.to_str().unwrap();
            let (_, mut book) = crate::book::OpenBook::open(path).unwrap();
            let token = tokens.issue(path, book.resources(path).unwrap()).unwrap();
            book.serve_resources_from(base_url(&token));
            let url = format!(
                "{}{}",
                base_url(&token),
                percent_encoding::utf8_percent_encode(
                    picture_name,
                    percent_encoding::NON_ALPHANUMERIC
                )
            );
            let response = get(&tokens, &url);
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.body(), &picture);
            assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
            assert_eq!(
                response.headers()[header::X_CONTENT_TYPE_OPTIONS],
                "nosniff"
            );
            assert_eq!(
                response.headers()[header::CONTENT_SECURITY_POLICY],
                "default-src 'none'; style-src 'unsafe-inline'"
            );
            for name in [
                "book.txt",
                "unreferenced.png",
                "fake.png",
                "font.woff2",
                "../escape.png",
            ] {
                let url = format!(
                    "{}{}",
                    base_url(&token),
                    percent_encoding::utf8_percent_encode(name, percent_encoding::NON_ALPHANUMERIC)
                );
                assert_eq!(get(&tokens, &url).status(), StatusCode::NOT_FOUND, "{name}");
            }
            issued.push((path.to_string(), token, url));
        }
        assert_ne!(issued[0].1, issued[1].1);
        let cross = issued[0].2.replace(&issued[0].1, &issued[1].1);
        assert_eq!(get(&tokens, &cross).status(), StatusCode::NOT_FOUND);
        tokens.revoke(&issued[0].0);
        assert_eq!(get(&tokens, &issued[0].2).status(), StatusCode::NOT_FOUND);
        assert_eq!(get(&tokens, &issued[1].2).status(), StatusCode::OK);
    }

    #[test]
    fn illustration_responses_recheck_bytes_and_obey_the_entry_limit() {
        use std::io::{Read, Write};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.zip");
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("large.png", options).unwrap();
        zip.write_all(b"\x89PNG\r\n\x1a\n").unwrap();
        std::io::copy(&mut std::io::repeat(0).take(64 * 1024 * 1024), &mut zip).unwrap();
        zip.start_file("fake.png", options).unwrap();
        zip.write_all(b"<html>not an image</html>").unwrap();
        zip.finish().unwrap();
        let resources = ArchiveResources::new(
            &path,
            Servable::Illustrations(HashSet::from(["large.png".into(), "fake.png".into()])),
        );
        assert!(resources
            .read("large.png")
            .unwrap_err()
            .contains("per-entry limit"));
        assert!(resources
            .read("fake.png")
            .unwrap_err()
            .contains("Not served"));
    }

    fn get(tokens: &ResourceTokens, url: &str) -> Response<Vec<u8>> {
        let request = Request::builder().uri(url).body(Vec::new()).unwrap();
        respond(tokens, &request)
    }

    #[test]
    fn serves_a_picture_of_the_book_the_token_names() {
        let (_file, path, book) = testing_book();
        let tokens = ResourceTokens::default();
        let token = tokens.issue(&path, book.resources(&path).unwrap()).unwrap();

        let ok = get(
            &tokens,
            &format!("{}OEBPS/images/cover.png", base_url(&token)),
        );
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers()[header::CONTENT_TYPE], "image/png");
        assert!(!ok.body().is_empty());
        assert!(!ok
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));

        // 知らないトークン、画像でもフォントでもないもの、無い項目
        for url in [
            format!("{}OEBPS/images/cover.png", base_url("0000")),
            format!("{}OEBPS/text/ch1.xhtml", base_url(&token)),
            format!("{}OEBPS/css/style.css", base_url(&token)),
            format!("{}OEBPS/images/none.png", base_url(&token)),
            base_url(&token).trim_end_matches('/').to_string(),
        ] {
            assert_eq!(get(&tokens, &url).status(), StatusCode::NOT_FOUND, "{url}");
        }

        // 本を閉じると、そのトークンは無くなる
        tokens.revoke(&path);
        let gone = get(
            &tokens,
            &format!("{}OEBPS/images/cover.png", base_url(&token)),
        );
        assert_eq!(gone.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn requests_are_answered_side_by_side_from_handles_of_their_own() {
        let (_file, path, book) = testing_book();
        let resources = Arc::new(book.resources(&path).unwrap());
        // 本そのものはずっとロックしている。画像はそれを待たない
        let book = Mutex::new(book);
        let _loading_a_chapter = book.lock().unwrap();
        let reads: Vec<_> = (0..8)
            .map(|_| {
                let resources = Arc::clone(&resources);
                std::thread::spawn(move || resources.read("OEBPS/images/cover.png"))
            })
            .collect();
        for read in reads {
            assert_eq!(read.join().unwrap().unwrap().1, "image/png");
        }
        let idle = resources.idle.lock().unwrap().len();
        assert!((1..=MAX_IDLE_HANDLES).contains(&idle), "{idle}");
    }

    #[test]
    fn fonts_are_served_for_a_page_of_another_origin() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.epub");
        let file = File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.start_file(
            "OEBPS/fonts/a.woff2",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        std::io::Write::write_all(&mut zip, b"wOF2").unwrap();
        zip.finish().unwrap();

        let tokens = ResourceTokens::default();
        let path = path.to_string_lossy().into_owned();
        let token = tokens
            .issue(&path, ArchiveResources::new(&path, Servable::Epub))
            .unwrap();
        let font = get(&tokens, &format!("{}OEBPS/fonts/a.woff2", base_url(&token)));
        assert_eq!(font.status(), StatusCode::OK);
        assert_eq!(font.headers()[header::CONTENT_TYPE], "font/woff2");
        assert_eq!(font.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(
            font.headers()[header::CACHE_CONTROL],
            "private, max-age=86400, immutable"
        );
    }

    #[test]
    fn a_comic_serves_its_pages_only() {
        let resources = ArchiveResources::new(
            "/nonexistent.cbz",
            Servable::Pages(HashSet::from(["p1.png".to_string()])),
        );
        assert_eq!(resources.media_type("p1.png"), Some("image/png"));
        assert_eq!(resources.media_type("p2.png"), None);
        assert_eq!(resources.media_type("ComicInfo.xml"), None);
        assert_eq!(resources.cache_control(), "no-store");
        assert!(!is_served("application/xhtml+xml"));
        assert!(is_served("font/otf") && is_served("image/svg+xml"));
    }

    #[test]
    fn tokens_are_new_each_time() {
        let tokens = ResourceTokens::default();
        let served = || ArchiveResources::new("/books/a.epub", Servable::Epub);
        let first = tokens.issue("/books/a.epub", served()).unwrap();
        let second = tokens.issue("/books/a.epub", served()).unwrap();
        assert_ne!(first, second);
        assert_eq!(first.len(), 32);
        // 本を開き直すと、古いトークンは使えなくなる
        assert!(tokens.resources(&first).is_none());
        assert!(tokens.resources(&second).is_some());
    }
}
