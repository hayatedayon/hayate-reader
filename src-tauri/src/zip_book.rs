//! `.zip` を、青空文庫のテキストの本かコミックかに見分ける。
//!
//! `.zip` は本のための拡張子ではない。青空文庫が配るテキストの zip も、画像だけを入れた
//! コミックの zip も、ここで中身を見て決める。規則は Hayate Library の
//! `src/scanner/zipbook.rs` と同じで、`shared-format/vectors/zip-kind.json` が見本。
//!
//! 隠しファイル (名前のどこかの部分が `.` で始まる、`__MACOSX` の下) とフォルダは数えない。
//! `.txt` が 1 つで青空文庫形式なら青空文庫。複数の `.txt` のどれかが青空文庫形式なら、
//! ほかが説明か別作品かを決められないので開かない。それ以外は、画像が 10 枚以上、または
//! `.txt` が無く画像が 1 枚以上ならコミック。残る `.txt` が 1 つなら直接の `.txt` と同じ
//! 経路でテキストとして開き、複数なら開かない。テキストも画像も無ければ本ではない。
//!
//! 項目の一覧は中央ディレクトリを 1 回読むだけで得る。名前は見分けにだけ使い、パスとしては
//! 使わない。各 `.txt` を読む量には、項目 1 つの上限と zip 全体の上限があり (宣言された大きさは
//! 信じない)、項目の数と `.txt` の数にも上限がある。超えた zip は開かない (`ZipError::TooLarge`。
//! Library は同じ上限を超えた zip を並べない。値は Library の `scanner/zipbook.rs` と同じで、
//! `shared-format/vectors/constants.json` の `limits` が見本)。判定に使うのは `.txt` の先頭と
//! 末尾の一部だけ。Library は青空文庫形式でないテキストだけの zip を並べない。

use std::fs::File;
use std::io::{BufReader, Read};

use zip::ZipArchive;

use crate::aozora::{looks_like_aozora, MAX_TEXT_BYTES};
use crate::comic::{is_page_entry, MAX_PAGES};

/// `.txt` がどれも青空文庫の形式ではないときに、コミックとみなす画像の最少の数
pub const MIN_PAGES_WITH_TEXT: usize = 10;
/// zip 1 つの項目の数の上限。コミックの 1 巻は多くても数千枚。細工した zip に、項目の
/// 一覧を際限なく作らせない。Library の `MAX_ENTRIES` と同じ
const MAX_ENTRIES: usize = 20_000;
/// zip 1 つの `.txt` の数の上限。ふつうは作品 1 つ (説明が付いても数個)。Library の
/// `MAX_TEXT_ENTRIES` と同じ
const MAX_TEXT_ENTRIES: usize = 256;
/// zip 1 つで、`.txt` を実際に展開してよい量の合計の上限。青空文庫の長編でも数 MiB なので、
/// 項目 1 つの上限 ([`MAX_TEXT_BYTES`]) の 2 つ分にする。圧縮すると小さい `.txt` を多数入れた
/// zip に、CPU を使い続けさせない。Library の `MAX_TOTAL_TEXT_BYTES` と同じ
const MAX_TOTAL_TEXT_BYTES: u64 = 2 * MAX_TEXT_BYTES;

/// `.zip` の中身。見分けた先が使うものを持つ
pub enum ZipBook {
    /// 青空文庫のテキスト (項目を読んだバイト列)
    Aozora(ZipText),
    /// 青空文庫形式ではない単独のテキスト (`.txt` と同じ経路で開く)
    Text(ZipText),
    /// コミック。開いたままの ZIP
    Comic(ZipArchive<BufReader<File>>),
}

/// テキストの場所と、挿絵も同じアーカイブから読めるハンドル。
pub struct ZipText {
    pub bytes: Vec<u8>,
    pub name: String,
    pub archive: ZipArchive<BufReader<File>>,
}

/// `.zip` を開けなかった理由
#[derive(Debug, PartialEq, Eq)]
pub enum ZipError {
    /// `.txt` も画像も無い
    NoBook,
    /// `.txt` が複数あり、青空文庫形式の作品を含むか、コミックにする画像が足りない
    ManyTexts,
    /// 項目の数、`.txt` の数、または展開した量の合計が上限を超えた
    TooLarge,
    Failed(String),
}

/// `.zip` を開いて、青空文庫・コミック・単独のテキストに見分ける。
pub fn open(path: &str) -> Result<ZipBook, ZipError> {
    let mut archive = crate::comic::open_archive(path).map_err(ZipError::Failed)?;
    if archive.len() > MAX_ENTRIES {
        return Err(ZipError::TooLarge);
    }
    let (texts, pictures) = classify_names(&archive);
    if texts.len() > MAX_TEXT_ENTRIES {
        return Err(ZipError::TooLarge);
    }
    let mut budget = MAX_TOTAL_TEXT_BYTES;
    let mut single_text = None;
    for &index in &texts {
        let bytes = read_text(&mut archive, index, &mut budget)?;
        let name = archive
            .name_for_index(index)
            .and_then(Result::ok)
            .ok_or_else(|| ZipError::Failed("Invalid text entry name".into()))?
            .into_owned();
        if looks_like_aozora(&bytes) {
            // 凡例や底本の無い短い作品もある。残りを説明と決めて黙って捨てない。
            return if texts.len() == 1 {
                Ok(ZipBook::Aozora(ZipText {
                    bytes,
                    name,
                    archive,
                }))
            } else {
                Err(ZipError::ManyTexts)
            };
        }
        if texts.len() == 1 {
            single_text = Some((bytes, name));
        }
    }
    if pictures >= MIN_PAGES_WITH_TEXT || (texts.is_empty() && pictures > 0) {
        Ok(ZipBook::Comic(archive))
    } else if let Some((bytes, name)) = single_text {
        Ok(ZipBook::Text(ZipText {
            bytes,
            name,
            archive,
        }))
    } else if texts.len() > 1 {
        Err(ZipError::ManyTexts)
    } else {
        Err(ZipError::NoBook)
    }
}

/// 項目の名前から、数える `.txt` の位置の一覧と画像の数を得る。
/// 名前が UTF-8 でも CP437 でも読めない項目は、名前で見分けられないので数えない
fn classify_names(archive: &ZipArchive<BufReader<File>>) -> (Vec<usize>, usize) {
    let mut texts = Vec::new();
    let mut pictures = 0usize;
    for index in 0..archive.len() {
        let Some(Ok(name)) = archive.name_for_index(index) else {
            continue;
        };
        if is_text_entry(&name) {
            texts.push(index);
        } else if pictures < MAX_PAGES && is_page_entry(&name) {
            pictures += 1;
        }
    }
    (texts, pictures)
}

/// 数える `.txt` の項目か。macOS のリソースフォークと隠しファイル
/// (`__MACOSX/`・`._x.txt`・`.hidden/x.txt`) は数えない。名前は信頼できないので、
/// 見分けにだけ使い、パスとしては使わない
fn is_text_entry(name: &str) -> bool {
    !name.ends_with('/')
        && !name
            .split(['/', '\\'])
            .any(|part| part.starts_with('.') || part == "__MACOSX")
        && std::path::Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("txt"))
}

/// 項目の `.txt` を読む。大きさは、宣言を信じず、読み出す量で止める。項目 1 つが
/// `.txt` を直接開くときと同じ上限を超えるものは断り、zip 全体で読む量の残り (`budget`) を
/// 使い切ったら、そこで読むのをやめて `TooLarge` にする
fn read_text(
    archive: &mut ZipArchive<BufReader<File>>,
    index: usize,
    budget: &mut u64,
) -> Result<Vec<u8>, ZipError> {
    let too_large = |size: u64| {
        ZipError::Failed(format!(
            "Text file is too large ({size} bytes, limit {MAX_TEXT_BYTES} bytes)"
        ))
    };
    let entry = archive
        .by_index(index)
        .map_err(|e| ZipError::Failed(format!("Failed to read ZIP entry: {e}")))?;
    if entry.size() > MAX_TEXT_BYTES {
        return Err(too_large(entry.size()));
    }
    let limit = MAX_TEXT_BYTES.min(*budget);
    let cap = entry.size().min(limit).min(4 * 1024 * 1024) as usize;
    let mut bytes = Vec::with_capacity(cap);
    entry
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| ZipError::Failed(format!("Failed to read ZIP text: {e}")))?;
    let read = bytes.len() as u64;
    if read > MAX_TEXT_BYTES {
        return Err(too_large(read));
    }
    if read > *budget {
        return Err(ZipError::TooLarge);
    }
    *budget -= read;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_format::{array, string, vectors, zip_entries};
    use std::io::Write;

    /// 項目 (名前と中身) を入れた zip。`/` で終わる名前はフォルダの項目
    fn zip_with(path: &std::path::Path, entries: &[(String, Vec<u8>)]) {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            if name.ends_with('/') {
                zip.add_directory(name.as_str(), options).unwrap();
            } else {
                zip.start_file(name.as_str(), options).unwrap();
                zip.write_all(data).unwrap();
            }
        }
        zip.finish().unwrap();
    }

    /// 計算の見本 (shared-format/vectors/zip-kind.json) に従う。Hayate Library の scanner/zipbook.rs も同じ見本を読む
    #[test]
    fn tells_a_book_from_a_zip_the_shared_way() {
        let file = vectors("zip-kind");
        let cases = array(&file["cases"], "cases");
        assert!(cases.len() >= 57);
        for case in cases {
            let name = string(&case["name"], "name");
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("a.zip");
            zip_with(&path, &zip_entries(case));
            let label = format!("zip-kind.json: {name}");
            let opened = open(path.to_str().unwrap());
            let expected = &case["reader"];
            match string(&expected["kind"], "kind") {
                "aozora" => {
                    let Ok(ZipBook::Aozora(text)) = opened else {
                        panic!("{label}: aozora ではありません");
                    };
                    let (info, _) =
                        crate::aozora::AozoraBook::open_zip_text(path.to_str().unwrap(), text);
                    assert_eq!(
                        info.metadata.title,
                        string(&expected["title"], "title"),
                        "{label}"
                    );
                }
                "text" => {
                    assert!(
                        matches!(opened, Ok(ZipBook::Text(_))),
                        "{label}: text ではありません"
                    );
                }
                "comic" => {
                    assert!(
                        matches!(opened, Ok(ZipBook::Comic(_))),
                        "{label}: comic ではありません"
                    );
                }
                "none" => {
                    let expected = match string(&expected["error"], "error") {
                        "manyTexts" => ZipError::ManyTexts,
                        "noBook" => ZipError::NoBook,
                        other => panic!("{label}: 知らない error {other}"),
                    };
                    assert_eq!(opened.err(), Some(expected), "{label}");
                }
                other => panic!("{label}: 知らない kind {other}"),
            }
        }
    }

    #[test]
    fn the_name_of_an_entry_is_never_used_as_a_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.zip");
        let work = "題名\n著者\n\n底本：「x」\n".as_bytes().to_vec();
        // 絶対パスや Windows のパスの形の名前でも、読むのは項目の中身だけで、何も書き出さない
        for name in ["/abs/escape.txt", "C:\\evil\\escape.txt"] {
            zip_with(&path, &[(name.to_string(), work.clone())]);
            assert!(
                matches!(open(path.to_str().unwrap()), Ok(ZipBook::Aozora(_))),
                "{name}"
            );
        }
        // `..` の部分を持つ名前は、隠しファイルと同じに数えない
        zip_with(&path, &[("../escape.txt".to_string(), work)]);
        assert_eq!(open(path.to_str().unwrap()).err(), Some(ZipError::NoBook));
        assert_eq!(
            std::fs::read_dir(dir.path()).unwrap().count(),
            1,
            "a.zip のほかに何も作らない"
        );
    }

    #[test]
    fn every_text_has_the_same_32_mib_limit_even_in_a_comic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("limit.zip");
        for size in [MAX_TEXT_BYTES - 1, MAX_TEXT_BYTES, MAX_TEXT_BYTES + 1] {
            let mut entries = vec![("large.txt".into(), vec![b'a'; size as usize])];
            zip_with(&path, &entries);
            let opened = open(path.to_str().unwrap());
            if size <= MAX_TEXT_BYTES {
                assert!(matches!(opened, Ok(ZipBook::Text(_))), "{size}");
            } else {
                assert!(matches!(opened, Err(ZipError::Failed(_))), "{size}");
            }
            entries.insert(0, ("readme.txt".into(), b"notes".to_vec()));
            entries.extend((1..=10).map(|n| (format!("{n}.png"), b"x".to_vec())));
            zip_with(&path, &entries);
            let opened = open(path.to_str().unwrap());
            if size <= MAX_TEXT_BYTES {
                assert!(matches!(opened, Ok(ZipBook::Comic(_))), "{size}");
            } else {
                assert!(matches!(opened, Err(ZipError::Failed(_))), "{size}");
            }
        }
    }

    /// 上限を超えた zip は開かない (`TooLarge`)。値は Library と同じ (constants.json が見本)
    #[test]
    fn a_zip_over_a_count_or_total_limit_is_not_opened() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("many.zip");
        let open_path = |path: &std::path::Path| open(path.to_str().unwrap());
        // `.txt` の数
        let texts: Vec<(String, Vec<u8>)> = (0..=MAX_TEXT_ENTRIES)
            .map(|n| (format!("{n}.txt"), b"x".to_vec()))
            .collect();
        zip_with(&path, &texts);
        assert_eq!(open_path(&path).err(), Some(ZipError::TooLarge));
        // ちょうど上限ならこれまでどおり (画像が無く `.txt` が複数)
        zip_with(&path, &texts[..MAX_TEXT_ENTRIES]);
        assert_eq!(open_path(&path).err(), Some(ZipError::ManyTexts));
        // 項目の数 (コミックの画像も数える)
        let pages: Vec<(String, Vec<u8>)> = (0..=MAX_ENTRIES)
            .map(|n| (format!("{n}.png"), Vec::new()))
            .collect();
        zip_with(&path, &pages);
        assert_eq!(open_path(&path).err(), Some(ZipError::TooLarge));
        zip_with(&path, &pages[..MAX_ENTRIES]);
        assert!(matches!(open_path(&path), Ok(ZipBook::Comic(_))));
    }

    #[test]
    fn texts_stop_being_expanded_at_the_total_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("total.zip");
        // 1 つずつは上限内で、圧縮すると小さい 24 MiB の `.txt` (合計は 64 MiB を超える)
        let text = |n: usize| (format!("{n}.txt"), vec![b'a'; 24 * 1024 * 1024]);
        zip_with(&path, &[text(0), text(1), text(2)]);
        assert_eq!(open(path.to_str().unwrap()).err(), Some(ZipError::TooLarge));
        // 合計が上限内なら、これまでどおり判定する (複数のテキストは選べない)
        zip_with(&path, &[text(0), text(1)]);
        assert_eq!(
            open(path.to_str().unwrap()).err(),
            Some(ZipError::ManyTexts)
        );
    }

    #[test]
    fn the_zip_limits_are_the_shared_ones() {
        let c = vectors("constants");
        let limit = |name: &str| crate::shared_format::number(&c["limits"][name], name);
        assert_eq!(MAX_ENTRIES as u64, limit("zipEntries"), "zipEntries");
        assert_eq!(
            MAX_TEXT_ENTRIES as u64,
            limit("zipTextEntries"),
            "zipTextEntries"
        );
        assert_eq!(
            MAX_TOTAL_TEXT_BYTES,
            limit("zipTextTotalBytes"),
            "zipTextTotalBytes"
        );
    }

    #[test]
    fn the_text_is_judged_from_its_head_and_tail_and_the_limit_holds() {
        use crate::aozora::looks_like_aozora;
        // 先頭 16 KiB の外で、末尾 8 KiB の外にある底本は、見つからない
        let middle = format!(
            "題名\n著者\n\n{}底本：「x」\n{}",
            "本文。\n".repeat(7000),
            "後ろ。\n".repeat(7000)
        );
        assert!(!looks_like_aozora(middle.as_bytes()));
        let end = format!("題名\n著者\n\n{}底本：「x」\n", "本文。\n".repeat(7000));
        assert!(looks_like_aozora(end.as_bytes()));
        // UTF-16 (BOM 付き) の末尾の底本
        let mut utf16 = vec![0xff, 0xfe];
        utf16.extend(end.encode_utf16().flat_map(u16::to_le_bytes));
        assert!(looks_like_aozora(&utf16));
        // 宣言を信じず、読んだ量で止める
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.zip");
        zip_with(
            &path,
            &[(
                "big.txt".to_string(),
                vec![0u8; MAX_TEXT_BYTES as usize + 1],
            )],
        );
        let Err(ZipError::Failed(detail)) = open(path.to_str().unwrap()) else {
            panic!("上限を超えたテキストは断る");
        };
        assert!(detail.contains("too large"));
    }
}
