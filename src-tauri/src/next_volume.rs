// シリーズの次の巻。Hayate Library が言うとおりに。
//
// リーダーはシリーズについて何も知らない。本はただのファイル。Hayate Library は知っていて、
// リーダーで巻を開くとき、2 つのアプリが共有するフォルダに書き置き (`library-next.json`) を
// 残す。どの本がその後に来て、さらにその後に何が来るかを、シリーズの終わりまで。最後の
// ページで、リーダーは開いている本をそこで探し、次の本を開くかを勧める。そうして開いた巻も、
// 同じように探す。
//
// 読書位置とは逆の向き。書くのは Library で、リーダーは読むだけ。読んだものは勧める前に
// 確かめる (リーダーが開く形式の通常のファイルの絶対パス)。本を開くのは利用者が
// クリックしたときだけで、ほかの本と同じ経路を通る。

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "library-next.json";
/// Library が持つ項目は 200 ほど。それより大きいものは Library のものではない
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// Library が書くファイルの版 (Library の next_volume.rs の `stored.version`)
const FORMAT_VERSION: u32 = 1;
/// 勧める題名の最大の長さ (文字数)
const MAX_TITLE_CHARS: usize = 200;

#[derive(Default, Deserialize)]
#[serde(default)]
struct NextFile {
    /// 鍵は Library が開いた本のパス
    books: BTreeMap<String, Entry>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Entry {
    next_path: String,
    next_title: String,
}

/// `path` の本の次の巻。勧めるばかりになったもの。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextVolume {
    pub path: String,
    pub title: String,
}

/// `path` の本の次の巻。Library が、開けるものとしてそこにある本を指していれば。ファイルが
/// 無いか読めなければ、次の巻は無い。
pub fn find(shared_dir: &Path, path: &str) -> Option<NextVolume> {
    let file = shared_dir.join(FILE_NAME);
    let meta = fs::symlink_metadata(&file).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let data = fs::read(&file).ok()?;
    // Library のこれより新しい版のファイルは、形が変わっているかもしれないので使わない
    if crate::shared_file::newer_version(&data, FORMAT_VERSION).is_some() {
        return None;
    }
    let parsed: NextFile = serde_json::from_slice(&data).ok()?;
    // Library は、渡したパスをリンクを解いて記録する。リーダーは同じ本を別の道で
    // 渡されているかもしれない
    let entry = parsed.books.get(path).or_else(|| {
        let real = fs::canonicalize(path).ok()?;
        parsed.books.get(real.to_str()?)
    })?;

    let next = Path::new(&entry.next_path);
    if !next.is_absolute()
        || !crate::book::is_supported(&entry.next_path)
        || next == Path::new(path)
    {
        return None;
    }
    // 通常のファイル (開くときと同じくリンクを辿る)
    if !fs::metadata(next).is_ok_and(|meta| meta.is_file()) {
        return None;
    }
    let title: String = entry
        .next_title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_TITLE_CHARS)
        .collect();
    Some(NextVolume {
        path: entry.next_path.clone(),
        title: title.trim().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, books: serde_json::Value) {
        let json = serde_json::json!({ "version": 1, "books": books });
        fs::write(dir.join(FILE_NAME), json.to_string()).unwrap();
    }

    #[test]
    fn offers_the_volume_the_library_named() {
        let dir = tempfile::tempdir().unwrap();
        let next = dir.path().join("vol2.epub");
        fs::write(&next, b"PK").unwrap();
        write(
            dir.path(),
            serde_json::json!({
                "/books/vol1.epub": { "nextPath": next, "nextTitle": "風の旅人 2\n" }
            }),
        );

        assert_eq!(
            find(dir.path(), "/books/vol1.epub"),
            Some(NextVolume {
                path: next.to_string_lossy().into_owned(),
                title: "風の旅人 2".into(),
            })
        );
        assert_eq!(find(dir.path(), "/books/other.epub"), None);
    }

    #[test]
    fn offers_nothing_it_could_not_open() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("run.sh");
        fs::write(&script, b"#!/bin/sh").unwrap();
        write(
            dir.path(),
            serde_json::json!({
                "/b/missing.epub": { "nextPath": dir.path().join("gone.epub"), "nextTitle": "x" },
                "/b/script.epub": { "nextPath": script, "nextTitle": "x" },
                "/b/relative.epub": { "nextPath": "vol2.epub", "nextTitle": "x" },
                "/b/folder.epub": { "nextPath": dir.path(), "nextTitle": "x" },
            }),
        );

        for book in [
            "/b/missing.epub",
            "/b/script.epub",
            "/b/relative.epub",
            "/b/folder.epub",
        ] {
            assert_eq!(find(dir.path(), book), None, "{book}");
        }
    }

    #[test]
    fn a_missing_or_broken_file_is_no_next_volume() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(find(dir.path(), "/b/a.epub"), None);
        fs::write(dir.path().join(FILE_NAME), b"{ not json").unwrap();
        assert_eq!(find(dir.path(), "/b/a.epub"), None);
    }
}

/// Hayate Library と共有する形 (shared-format/)
#[cfg(test)]
mod shared_format_tests {
    use super::*;

    #[test]
    fn reads_the_next_volume_the_library_writes() {
        let file: NextFile = crate::shared_format::read("library-next.json");
        let entry = &file.books["/home/user/Books/Series/Vol1.epub"];
        assert_eq!(entry.next_path, "/home/user/Books/Series/Vol2.epub");
        assert_eq!(entry.next_title, "第2巻");
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の next_volume.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{number, string, vectors};

    #[test]
    fn names_and_limits_are_the_shared_ones() {
        let c = vectors("constants");
        assert_eq!(FILE_NAME, string(&c["files"]["libraryNext"], "libraryNext"));
        assert_eq!(
            MAX_FILE_BYTES,
            number(&c["limits"]["libraryNextBytes"], "libraryNextBytes")
        );
        assert_eq!(
            MAX_TITLE_CHARS as u64,
            number(
                &c["limits"]["libraryNextTitleChars"],
                "libraryNextTitleChars"
            )
        );
    }

    #[test]
    fn a_file_from_a_newer_version_is_not_used() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("next.epub");
        fs::write(&target, b"x").unwrap();
        let write = |version: u32| {
            let body = serde_json::json!({
                "version": version,
                "books": {"/books/a.epub": {"nextPath": target, "nextTitle": "第2巻"}}
            });
            fs::write(dir.path().join(FILE_NAME), body.to_string()).unwrap();
        };
        write(FORMAT_VERSION);
        assert!(find(dir.path(), "/books/a.epub").is_some());
        write(FORMAT_VERSION + 1);
        assert!(find(dir.path(), "/books/a.epub").is_none());
        // 見本の「新しい版」は、形も変わっているので、どのみち読めない
        fs::write(
            dir.path().join(FILE_NAME),
            crate::shared_format::newer_file("libraryNext"),
        )
        .unwrap();
        assert!(find(dir.path(), "/books/a.epub").is_none());
    }

    #[test]
    fn the_version_read_is_the_shared_one() {
        let c = vectors("constants");
        assert_eq!(
            u64::from(FORMAT_VERSION),
            number(&c["formatVersions"]["libraryNext"], "libraryNext")
        );
    }
}
