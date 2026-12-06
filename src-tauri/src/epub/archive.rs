//! OCF の ZIP コンテナ。上限を決めて項目を読み出すことと、EPUB RS 3.3 §3.5.1 が求める検証。
//!
//! アーカイブの中のものはすべて信頼できないファイルから来るので、宣言された展開後の大きさは
//! 信じない。項目は [`read_entry_capped`] を通して読み、[`MAX_ENTRY_BYTES`] で止める。

use std::borrow::Cow;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use zip::CompressionMethod;

use super::types::{ConformanceLevel, ValidationSeverity};
use super::EpubParser;

/// ZIP の項目 1 つを展開した大きさの上限。本物の EPUB のリソースはこれよりずっと小さい。
/// この上限で、作り込んだアーカイブ (宣言された大きさは信じられない) が際限なくメモリに
/// 広がるのを止める。
pub(crate) const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
/// 展開前に事前確保する容量の上限。宣言された大きさは細工され得るのでここまでで頭打ちにする。
const MAX_PREALLOC_BYTES: u64 = 4 * 1024 * 1024;
/// mimetype の項目は 20 バイトの文字列 "application/epub+zip" を持つ。
const MIMETYPE_READ_LIMIT: u64 = 1024;

/// 項目の圧縮方式を知るために読む中央ディレクトリの最大の量。画像が 1,000 枚ある本の
/// ディレクトリは約 100 KiB。
const MAX_CENTRAL_DIRECTORY_BYTES: u64 = 16 * 1024 * 1024;
/// EPUB が許す圧縮方式 (OCF 3.3 §4.2)。ZIP の番号で
const STORED: u16 = 0;
const DEFLATED: u16 = 8;

/// `start` の中央ディレクトリから、EPUB が許さない圧縮方式の項目だけを 1 回で読む。
/// アーカイブに項目を尋ねるとその項目のローカルヘッダを読みに行き、画像が 1,000
/// 枚ある本ではファイル全体に散らばった 1,000 回の読み出しになる。
/// ページキャッシュにまだ無い本を開く時間のほとんどがこれだった (200 ms 以上、
/// ネットワークの上ではずっと長い)。許される方式の項目は名前を文字列に写さない。
/// ディレクトリがアーカイブの言うとおりでなければ None で、そのときは項目を 1 つずつ尋ねる。
fn invalid_compression_methods(
    path: &Path,
    start: u64,
    count: usize,
) -> Option<Vec<(String, u16)>> {
    /// 可変長のフィールドの前までの、中央ディレクトリのヘッダ
    const HEADER_BYTES: usize = 46;
    const SIGNATURE: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];

    let mut file = File::open(path).ok()?;
    let size = file
        .metadata()
        .ok()?
        .len()
        .checked_sub(start)?
        .min(MAX_CENTRAL_DIRECTORY_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut directory = Vec::with_capacity(size as usize);
    file.take(size).read_to_end(&mut directory).ok()?;

    let mut invalid = Vec::new();
    let mut at: usize = 0;
    for _ in 0..count {
        let header = directory.get(at..at + HEADER_BYTES)?;
        if header[..4] != SIGNATURE {
            return None;
        }
        let field =
            |offset: usize| usize::from(u16::from_le_bytes([header[offset], header[offset + 1]]));
        let method = u16::from_le_bytes([header[10], header[11]]);
        let name_len = field(28);
        let name_start = at + HEADER_BYTES;
        let name = directory.get(name_start..name_start + name_len)?;
        if method != STORED && method != DEFLATED {
            invalid.push((String::from_utf8_lossy(name).into_owned(), method));
        }
        at = name_start + name_len + field(30) + field(32);
    }
    Some(invalid)
}

/// ZIP の項目を宣言サイズの上限付きヒントで事前確保してメモリに読む。MAX_ENTRY_BYTES を超えるものは断る。
pub(crate) fn read_zip_entry_capped<R: Read>(
    entry: &mut zip::read::ZipFile<'_, R>,
    path: &str,
) -> Result<Vec<u8>, String> {
    let hint = entry.size();
    read_entry_limited_with_hint(entry, path, MAX_ENTRY_BYTES, hint)
}

#[cfg(test)]
fn read_entry_capped(file: &mut impl Read, path: &str) -> Result<Vec<u8>, String> {
    read_entry_limited_with_hint(file, path, MAX_ENTRY_BYTES, 0)
}

/// ZIP の項目を、`limit` バイトまでメモリに読む。超えるものは、`limit` + 1 バイトより先を
/// 展開せずに断る。1 項目の上限より小さい、用途ごとの上限のため。
fn read_entry_limited_with_hint(
    file: &mut impl Read,
    path: &str,
    limit: u64,
    size_hint: u64,
) -> Result<Vec<u8>, String> {
    let cap = size_hint.min(limit).min(MAX_PREALLOC_BYTES) as usize;
    let mut content = Vec::with_capacity(cap);
    let read = file
        .take(limit + 1)
        .read_to_end(&mut content)
        .map_err(|e| format!("Failed to read file {}: {}", path, e))?;
    if read as u64 > limit {
        return Err(if limit == MAX_ENTRY_BYTES {
            format!(
                "File {} exceeds the {} MiB per-entry limit",
                path,
                MAX_ENTRY_BYTES / (1024 * 1024)
            )
        } else {
            format!("File {} exceeds the {} byte limit", path, limit)
        });
    }
    Ok(content)
}

fn read_entry_limited_string_with_hint(
    file: &mut impl Read,
    path: &str,
    limit: u64,
    size_hint: u64,
) -> Result<String, String> {
    let bytes = read_entry_limited_with_hint(file, path, limit, size_hint)?;
    String::from_utf8(bytes).map_err(|e| format!("Failed to read file {}: {}", path, e))
}

impl EpubParser {
    /// EPUB RS 3.3 §3.5.1: `path` のアーカイブの OCF の ZIP コンテナを検証する
    pub(super) fn validate_ocf_container(&mut self, path: &Path) -> Result<(), String> {
        // 借用が衝突しないよう、検証の知らせを集めておく
        let mut messages: Vec<(ValidationSeverity, &'static str, String)> = Vec::new();
        let mut strict_error: Option<String> = None;

        // mimetype のファイルを調べる (先頭にあって圧縮していないべき (SHOULD))。先に
        // 進む前に借用を放すため、別のスコープにする
        {
            let mimetype_result = self.archive.by_name("mimetype");
            match mimetype_result {
                Ok(mut mimetype_file) => {
                    // 圧縮方式を調べる (圧縮せずに格納しなければならない (MUST))
                    if mimetype_file.compression() != zip::CompressionMethod::Stored {
                        messages.push((
                            ValidationSeverity::Warning,
                            "OCF-001",
                            "mimetype file SHOULD be stored without compression".to_string(),
                        ));
                    }

                    // 中身を読んで確かめる
                    let mut content = String::new();
                    if (&mut mimetype_file)
                        .take(MIMETYPE_READ_LIMIT)
                        .read_to_string(&mut content)
                        .is_ok()
                    {
                        let content = content.trim();
                        if content != "application/epub+zip" {
                            messages.push((
                                ValidationSeverity::Error,
                                "OCF-002",
                                format!(
                                    "mimetype MUST be 'application/epub+zip', found: '{}'",
                                    content
                                ),
                            ));
                            if self.conformance == ConformanceLevel::Strict {
                                strict_error = Some("Invalid mimetype".to_string());
                            }
                        }
                    }
                }
                Err(_) => {
                    messages.push((
                        ValidationSeverity::Warning,
                        "OCF-003",
                        "mimetype file not found (recommended for compatibility)".to_string(),
                    ));
                }
            }
        } // mimetype_result はここで落ちる

        // アーカイブで使われている ZIP の圧縮方式を確かめる。中央ディレクトリから 1 回で
        // 読むか、できなければ項目ごとに
        let invalid_methods = invalid_compression_methods(
            path,
            self.archive.central_directory_start(),
            self.archive.len(),
        )
        .map(|entries| {
            entries
                .into_iter()
                .map(|(name, method)| (name, CompressionMethod::name_from_u16(method).to_string()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| self.invalid_compression_by_entry());
        for (file_name, method) in invalid_methods {
            messages.push((
                ValidationSeverity::Error,
                "OCF-004",
                format!(
                    "Invalid compression method {method} for file '{file_name}'. MUST use Stored or Deflate."
                ),
            ));
            if self.conformance == ConformanceLevel::Strict {
                strict_error = Some(format!("Invalid compression method: {method}"));
            }
        }

        // 集めた知らせをすべて足す
        for (severity, code, message) in messages {
            self.add_validation_message(severity, code, &message);
        }

        // 厳密なモードならエラーを返す
        if let Some(err) = strict_error {
            return Err(err);
        }

        Ok(())
    }

    /// EPUB が許さない圧縮方式の項目だけを、名前と方式の組で返す。アーカイブに項目を
    /// 1 つずつ尋ねる
    fn invalid_compression_by_entry(&mut self) -> Vec<(String, String)> {
        (0..self.archive.len())
            .filter_map(|i| {
                let file = self.archive.by_index(i).ok()?;
                let method = match file.compression() {
                    CompressionMethod::Stored | CompressionMethod::Deflated => return None,
                    other => format!("{other:?}"),
                };
                // 名前を読めなくても、圧縮方式の検証からは落とさない
                let name = file
                    .name()
                    .map(Cow::into_owned)
                    .unwrap_or_else(|_| String::from_utf8_lossy(file.name_raw()).into_owned());
                Some((name, method))
            })
            .collect()
    }

    pub(super) fn read_file(&mut self, path: &str) -> Result<String, String> {
        self.read_file_limited(path, MAX_ENTRY_BYTES)
    }

    /// [`Self::read_file`] を、`limit` バイトまでに絞ったもの。
    pub(super) fn read_file_limited(&mut self, path: &str, limit: u64) -> Result<String, String> {
        // まず書かれたままのパスで
        if let Ok(mut file) = self.archive.by_name(path) {
            let hint = file.size();
            return read_entry_limited_string_with_hint(&mut file, path, limit, hint);
        }

        // 次に URL デコードしたパスで
        let decoded = percent_encoding::percent_decode_str(path)
            .decode_utf8_lossy()
            .to_string();
        if let Ok(mut file) = self.archive.by_name(&decoded) {
            let hint = file.size();
            return read_entry_limited_string_with_hint(&mut file, &decoded, limit, hint);
        }

        Err(format!("Failed to find file: {}", path))
    }

    /// [`Self::read_file_bytes_limited`] と同じやり方 (書かれたまま、次にパーセントデコード) で
    /// 見つけた、アーカイブの中での項目の名前。中身は読まない。
    pub(super) fn entry_name(&self, path: &str) -> Option<String> {
        if self.archive.index_for_name(path).is_some() {
            return Some(path.to_string());
        }
        let decoded = percent_encoding::percent_decode_str(path)
            .decode_utf8_lossy()
            .to_string();
        self.archive.index_for_name(&decoded).map(|_| decoded)
    }

    /// `path` の項目のバイト列を、`limit` バイトまで読む。
    pub(super) fn read_file_bytes_limited(
        &mut self,
        path: &str,
        limit: u64,
    ) -> Result<Vec<u8>, String> {
        // まず書かれたままのパスで
        if let Ok(mut file) = self.archive.by_name(path) {
            let hint = file.size();
            return read_entry_limited_with_hint(&mut file, path, limit, hint);
        }

        // 次に URL デコードしたパスで
        let decoded = percent_encoding::percent_decode_str(path)
            .decode_utf8_lossy()
            .to_string();
        if let Ok(mut file) = self.archive.by_name(&decoded) {
            let hint = file.size();
            return read_entry_limited_with_hint(&mut file, &decoded, limit, hint);
        }

        Err(format!("Failed to find file: {}", path))
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::{codes, package, TempEpub, CONTAINER_XML, MIMETYPE};
    use super::super::types::*;
    use super::super::EpubParser;
    use super::{read_entry_capped, MAX_ENTRY_BYTES};
    use std::io::Read;
    use zip::CompressionMethod;

    #[test]
    fn missing_or_compressed_mimetype_is_only_a_warning() {
        let missing = TempEpub::zip(&[(
            "META-INF/container.xml",
            CompressionMethod::Deflated,
            CONTAINER_XML.as_bytes(),
        )]);
        let parser = missing.parser();
        assert_eq!(
            codes(&parser.validation_messages),
            [(ValidationSeverity::Warning, "OCF-003")]
        );

        let compressed = TempEpub::zip(&[("mimetype", CompressionMethod::Deflated, MIMETYPE)]);
        let parser = compressed.parser();
        assert_eq!(
            codes(&parser.validation_messages),
            [(ValidationSeverity::Warning, "OCF-001")]
        );
    }

    #[test]
    fn wrong_mimetype_fails_only_in_strict_mode() {
        let book = TempEpub::zip(&[(
            "mimetype",
            CompressionMethod::Stored,
            b"application/zip".as_slice(),
        )]);
        let parser = book.parser();

        assert_eq!(
            codes(&parser.validation_messages),
            [(ValidationSeverity::Error, "OCF-002")]
        );
        assert_eq!(
            EpubParser::with_conformance(book.path(), ConformanceLevel::Strict).err(),
            Some("Invalid mimetype".to_string())
        );
    }

    #[test]
    fn unsupported_compression_fails_only_in_strict_mode() {
        let book = TempEpub::zip(&[
            ("mimetype", CompressionMethod::Stored, MIMETYPE),
            (
                "OEBPS/content.opf",
                CompressionMethod::Bzip2,
                b"<package/>".as_slice(),
            ),
        ]);
        let parser = book.parser();

        assert_eq!(
            codes(&parser.validation_messages),
            [(ValidationSeverity::Error, "OCF-004")]
        );
        let strict = EpubParser::with_conformance(book.path(), ConformanceLevel::Strict).err();
        assert!(
            strict
                .as_deref()
                .is_some_and(|e| e.starts_with("Invalid compression method")),
            "{strict:?}"
        );
    }

    #[test]
    fn compression_is_read_from_the_central_directory_as_entry_by_entry() {
        let book = TempEpub::zip(&[
            ("mimetype", CompressionMethod::Stored, MIMETYPE),
            (
                "OEBPS/本文.xhtml",
                CompressionMethod::Deflated,
                b"<html/>".as_slice(),
            ),
            (
                "OEBPS/content.opf",
                CompressionMethod::Bzip2,
                b"<package/>".as_slice(),
            ),
        ]);
        let mut parser = book.parser();
        let start = parser.archive.central_directory_start();
        let count = parser.archive.len();
        let read =
            super::invalid_compression_methods(std::path::Path::new(book.path()), start, count)
                .expect("the central directory is where the archive says");
        assert_eq!(read, [("OEBPS/content.opf".to_string(), 12)]);
        assert_eq!(
            parser.invalid_compression_by_entry(),
            [("OEBPS/content.opf".to_string(), "Bzip2".to_string())]
        );

        // ほかの場所には読むディレクトリが無いので、代わりに項目を 1 つずつ尋ねる
        let path = std::path::Path::new(book.path());
        assert_eq!(super::invalid_compression_methods(path, 0, count), None);
        assert_eq!(
            super::invalid_compression_methods(path, start + 1, count),
            None
        );
        assert_eq!(
            super::invalid_compression_methods(path, start, count + 1),
            None
        );
        assert_eq!(
            super::invalid_compression_methods(path, u64::MAX, count),
            None
        );
    }

    #[test]
    fn unexpected_rootfile_media_type_is_a_warning() {
        let container = CONTAINER_XML.replace("application/oebps-package+xml", "text/xml");
        let opf = package("", "", "");
        let book = TempEpub::zip(&[
            ("mimetype", CompressionMethod::Stored, MIMETYPE),
            (
                "META-INF/container.xml",
                CompressionMethod::Deflated,
                container.as_bytes(),
            ),
            (
                "OEBPS/content.opf",
                CompressionMethod::Deflated,
                opf.as_bytes(),
            ),
        ]);
        let (info, _) = book.parser().open().unwrap();

        assert!(
            codes(&info.validation_messages).contains(&(ValidationSeverity::Warning, "OCF-005"))
        );
    }

    #[test]
    fn unreadable_files_fail_to_open() {
        assert!(EpubParser::new("/nonexistent/book.epub")
            .err()
            .is_some_and(|e| e.starts_with("Failed to open file")));

        let not_zip = TempEpub::from_bytes(b"plain text");
        assert!(EpubParser::new(not_zip.path())
            .err()
            .is_some_and(|e| e.starts_with("Failed to read ZIP archive")));
    }

    #[test]
    fn broken_containers_fail_to_open() {
        let no_container = TempEpub::zip(&[("mimetype", CompressionMethod::Stored, MIMETYPE)]);
        assert_eq!(
            no_container.parser().open().err(),
            Some("Failed to find file: META-INF/container.xml".to_string())
        );

        let no_rootfile = TempEpub::zip(&[
            ("mimetype", CompressionMethod::Stored, MIMETYPE),
            (
                "META-INF/container.xml",
                CompressionMethod::Deflated,
                b"<container><rootfiles/></container>".as_slice(),
            ),
        ]);
        assert_eq!(
            no_rootfile.parser().open().err(),
            Some("Could not find rootfile in container.xml".to_string())
        );
    }

    #[test]
    fn entries_over_the_size_cap_are_refused() {
        let mut small = std::io::Cursor::new(b"hello".to_vec());
        assert_eq!(read_entry_capped(&mut small, "small").unwrap(), b"hello");

        let mut huge = std::io::repeat(0).take(MAX_ENTRY_BYTES + 1);
        assert_eq!(
            read_entry_capped(&mut huge, "huge.bin").err(),
            Some("File huge.bin exceeds the 64 MiB per-entry limit".to_string())
        );
    }
}
