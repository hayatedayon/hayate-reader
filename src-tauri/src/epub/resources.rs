//! アーカイブの中のパスとメディアタイプ。
//!
//! 本文の文書の href はその文書からの相対で、文書自身はパッケージのディレクトリからの相対。
//! パーセントエンコードされていることもある。[`EpubParser::resolve_path`] はそうした
//! href を、ZIP の索引が実際に持つアーカイブのパスに変える。[`EpubParser::resolve_from`] は
//! スタイルシートの中の href (スタイルシートからの相対) について同じことをする。

use std::path::Path;

use super::EpubParser;

impl EpubParser {
    pub(super) fn resolve_path(&self, chapter_dir: &str, src: &str) -> String {
        self.resolve_from(&self.archive_dir(chapter_dir), src)
    }

    /// `chapter_dir` のアーカイブのパス。スパインの項目の href と同じく、パッケージの
    /// ディレクトリからの相対で渡したフォルダ。
    pub(super) fn archive_dir(&self, chapter_dir: &str) -> String {
        if chapter_dir.is_empty() {
            self.root_path.trim_end_matches('/').to_string()
        } else {
            format!("{}{}", self.root_path, chapter_dir)
        }
    }

    /// `dir` (スタイルシートのあるフォルダなど、それ自体アーカイブのパス) からの相対の
    /// `src` を、アーカイブのパスにしたもの。スラッシュで始まるパスは、本文の文書と
    /// 同じくパッケージのディレクトリからとる。
    pub(super) fn resolve_from(&self, dir: &str, src: &str) -> String {
        let path = if let Some(rooted) = src.strip_prefix('/') {
            format!("{}{}", self.root_path, rooted)
        } else if dir.is_empty() {
            src.to_string()
        } else {
            format!("{dir}/{src}")
        };
        self.normalize_path(&path)
    }

    /// EPUB RS: 中心的なメディアタイプを見分ける
    pub(super) fn get_mime_type(&self, path: &str) -> &'static str {
        media_type(path)
    }

    pub(super) fn normalize_path(&self, path: &str) -> String {
        let decoded = percent_encoding::percent_decode_str(path)
            .decode_utf8_lossy()
            .to_string();

        let parts: Vec<&str> = decoded.split('/').collect();
        let mut result: Vec<&str> = Vec::new();

        for part in parts {
            match part {
                ".." => {
                    result.pop();
                }
                "." | "" => {}
                _ => result.push(part),
            }
        }

        result.join("/")
    }
}

/// アーカイブの項目のメディアタイプ。拡張子から決める (EPUB RS: 中心的なメディアタイプ)。
/// `book-resource` プロトコルがどの項目を返すかも、これで決まる (crate::resources)。
pub fn media_type(path: &str) -> &'static str {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return "application/octet-stream";
    };
    if ext.len() > 5 || !ext.is_ascii() {
        return "application/octet-stream";
    }
    let mut lower = [0u8; 5];
    for (dst, &src) in lower.iter_mut().zip(ext.as_bytes()) {
        *dst = src.to_ascii_lowercase();
    }

    match &lower[..ext.len()] {
        // 中心的な画像の型
        b"jpg" | b"jpeg" => "image/jpeg",
        b"png" => "image/png",
        b"gif" => "image/gif",
        b"svg" => "image/svg+xml",
        b"webp" => "image/webp",
        // 中心的なフォントの型
        b"woff" => "font/woff",
        b"woff2" => "font/woff2",
        b"ttf" => "font/ttf",
        b"otf" => "font/otf",
        // 中心的なスタイルの型
        b"css" => "text/css",
        // 中心的な音声の型
        b"mp3" => "audio/mpeg",
        b"m4a" | b"aac" => "audio/mp4",
        // 中心的なスクリプトの型
        b"js" => "text/javascript",
        // 本文の型
        b"xhtml" | b"html" | b"htm" => "application/xhtml+xml",
        b"ncx" => "application/x-dtbncx+xml",
        b"smil" => "application/smil+xml",
        _ => "application/octet-stream",
    }
}
