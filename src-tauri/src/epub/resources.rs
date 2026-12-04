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
    let ext = Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        // 中心的な画像の型
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        // 中心的なフォントの型
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        // 中心的なスタイルの型
        "css" => "text/css",
        // 中心的な音声の型
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        // 中心的なスクリプトの型
        "js" => "text/javascript",
        // 本文の型
        "xhtml" | "html" | "htm" => "application/xhtml+xml",
        "ncx" => "application/x-dtbncx+xml",
        "smil" => "application/smil+xml",
        _ => "application/octet-stream",
    }
}
