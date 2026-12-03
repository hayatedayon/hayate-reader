// ファイルが移動した後に、本の記録を見つけ直す。
//
// 共有ファイルは各本をパスで鍵にする。記録の無いパスで本を開いても、本が前にあった場所の
// 下に記録があるかもしれない。本を管理するソフトは題名を直すと本のフォルダの名前を変えるし、人は本を
// 動かす。そうした記録は次のもので見分ける。
//
//   1. ファイルのバイトの指紋 (fingerprint.rs を参照)。ファイルがどこにあっても同じ。
//      無ければ
//   2. 本自身の識別子 (dc:identifier)。ただしファイルがもう元の場所に無い記録に限る。
//      出版社は識別子を使い回すことがあり、まだあるファイルの記録はそのファイルのもの。
//
// こうして見つけた記録は新しいパスの下に保存し、古いものは (ファイルが無くなっていれば)
// 落とす。履歴が 2 つの場所に分かれずに、本についていくように。

use std::collections::BTreeMap;
use std::path::Path;

/// 記録が、対象の本について知っていること。
pub trait Record {
    fn path(&self) -> &str;
    fn identifier(&self) -> &str;
    fn fingerprint(&self) -> &str;
}

/// 探している本。開いたばかりの形で。
#[derive(Clone, Copy, Debug, Default)]
pub struct BookId<'a> {
    /// 置くときの鍵 (リンクを解いたパス)
    pub key: &'a str,
    pub identifier: &'a str,
    pub fingerprint: &'a str,
}

/// 移動した本について見つけた記録。
#[derive(Debug, PartialEq)]
pub struct Moved<'a> {
    /// 記録を置いている鍵
    pub key: &'a str,
    /// ファイルがもう元の場所に無いので、記録は写さずに移せる
    pub gone: bool,
}

/// `book` の、前のパスの下にある記録 (あれば)。
pub fn find_moved<'m, R: Record>(
    books: &'m BTreeMap<String, R>,
    book: &BookId,
) -> Option<Moved<'m>> {
    let gone = |record: &R| !Path::new(record.path()).is_file();
    let others = || {
        books
            .iter()
            .filter(|(key, record)| key.as_str() != book.key && record.path() != book.key)
    };

    if !book.fingerprint.is_empty() {
        // ディスクで探すのは、同じ指紋を持つわずかなものだけ
        let same: Vec<(&String, &R)> = others()
            .filter(|(_, record)| record.fingerprint() == book.fingerprint)
            .collect();
        if let Some((key, _)) = same.iter().find(|(_, record)| gone(record)) {
            return Some(Moved { key, gone: true });
        }
        // 同じバイトが別の場所にある: 写し。その履歴は本の履歴だが、記録は写しのほうに残す
        if let Some((key, _)) = same.first() {
            return Some(Moved { key, gone: false });
        }
    }
    if !book.identifier.is_empty() {
        return others()
            .filter(|(_, record)| record.identifier() == book.identifier)
            .find(|(_, record)| gone(record))
            .map(|(key, _)| Moved { key, gone: true });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Entry {
        path: String,
        identifier: &'static str,
        fingerprint: &'static str,
    }

    impl Record for Entry {
        fn path(&self) -> &str {
            &self.path
        }
        fn identifier(&self) -> &str {
            self.identifier
        }
        fn fingerprint(&self) -> &str {
            self.fingerprint
        }
    }

    fn books(entries: Vec<Entry>) -> BTreeMap<String, Entry> {
        entries
            .into_iter()
            .map(|entry| (entry.path.clone(), entry))
            .collect()
    }

    #[test]
    fn a_moved_file_is_found_by_its_fingerprint_first() {
        let books = books(vec![
            Entry {
                path: "/old/a.epub".into(),
                identifier: "id-a",
                fingerprint: "v1:6:aa",
            },
            Entry {
                path: "/old/b.epub".into(),
                identifier: "id-b",
                fingerprint: "v1:6:bb",
            },
        ]);
        let found = find_moved(
            &books,
            &BookId {
                key: "/new/a.epub",
                identifier: "id-b",
                fingerprint: "v1:6:aa",
            },
        );
        assert_eq!(
            found,
            Some(Moved {
                key: "/old/a.epub",
                gone: true
            })
        );
    }

    #[test]
    fn an_identifier_only_matches_a_record_whose_file_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let there = dir.path().join("there.epub");
        std::fs::write(&there, b"PK").unwrap();
        let there = there.to_string_lossy().into_owned();
        let books = books(vec![Entry {
            path: there,
            identifier: "shared-id",
            fingerprint: "",
        }]);
        let book = BookId {
            key: "/new/other.epub",
            identifier: "shared-id",
            fingerprint: "",
        };
        assert_eq!(find_moved(&books, &book), None);

        let books = self::books(vec![Entry {
            path: "/gone.epub".into(),
            identifier: "shared-id",
            fingerprint: "",
        }]);
        assert_eq!(
            find_moved(&books, &book),
            Some(Moved {
                key: "/gone.epub",
                gone: true
            })
        );
    }

    #[test]
    fn a_copy_with_the_same_bytes_shares_the_history_but_keeps_its_record() {
        let dir = tempfile::tempdir().unwrap();
        let there = dir.path().join("copy.epub");
        std::fs::write(&there, b"PK").unwrap();
        let there = there.to_string_lossy().into_owned();
        let books = books(vec![Entry {
            path: there.clone(),
            identifier: "",
            fingerprint: "v1:2:cc",
        }]);
        let found = find_moved(
            &books,
            &BookId {
                key: "/new/copy.epub",
                identifier: "",
                fingerprint: "v1:2:cc",
            },
        );
        assert_eq!(
            found,
            Some(Moved {
                key: &there,
                gone: false
            })
        );
    }

    #[test]
    fn nothing_matches_without_an_identifier_or_a_fingerprint() {
        let books = books(vec![Entry {
            path: "/gone.epub".into(),
            identifier: "",
            fingerprint: "",
        }]);
        assert_eq!(
            find_moved(
                &books,
                &BookId {
                    key: "/new.epub",
                    ..BookId::default()
                }
            ),
            None
        );
        // 本自身の記録は、移動したものではない
        assert_eq!(
            find_moved(
                &books,
                &BookId {
                    key: "/gone.epub",
                    identifier: "",
                    fingerprint: ""
                }
            ),
            None
        );
    }
}
