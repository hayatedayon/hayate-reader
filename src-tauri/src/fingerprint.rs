// 本の指紋。移動した後でも同じファイルだと見分けるもの。
//
// 共有ファイルは本をパスで覚えるが、パスは思うより頻繁に変わる。本を管理するソフトは題名や著者を
// 直すと本のフォルダの名前を変えるし、人はフォルダを整理し直す。EPUB 自身の識別子
// (dc:identifier) は助けになるが、どの本も使えるものを持っているわけではない
// (シリーズのどの巻にも同じものを付ける出版社もある)。コミックのアーカイブやテキストの
// ファイルには、そもそも無い。
//
// そこで記録には、ファイルのバイトの指紋も持たせる。長さと、先頭と末尾の 64 KiB のハッシュ。
// ZIP のアーカイブなら末尾は中央ディレクトリで、すべての項目を CRC とともに並べているので、
// 違う 2 冊の本が同じ指紋を持つことは実際には無い。本がどれだけ大きくても、短い読み出し 2
// 回で済む。
//
//   v1:<16 進の長さ>:<長さ (8 バイト、リトルエンディアン)、先頭の 64 KiB、
//                        末尾の 64 KiB の FNV-1a 64 を 16 進で>
//
// 2 つの見本は重ならない。128 KiB 以下のファイルはまるごとハッシュする。Hayate Library も
// 同じ値を求めて (向こうの src-tauri/src/fingerprint.rs) 記録を本棚の本に合わせるので、
// この定義は両方のアプリで共有し、版を変えずに変えてはならない。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// ファイルの両端から、それぞれどれだけハッシュするか
const SAMPLE_BYTES: u64 = 64 * 1024;
const VERSION: &str = "v1";

/// `path` のファイルの指紋。読めなければ None。
pub fn of_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    of_reader(&mut file, len).ok()
}

/// `reader` から読んだ `len` バイトの指紋。
pub fn of_reader(reader: &mut (impl Read + Seek), len: u64) -> std::io::Result<String> {
    let mut hash = Fnv1a::default();
    hash.write(&len.to_le_bytes());

    let head = len.min(SAMPLE_BYTES);
    let tail = (len - head).min(SAMPLE_BYTES);
    let mut buffer = vec![0u8; head as usize];
    reader.seek(SeekFrom::Start(0))?;
    reader.read_exact(&mut buffer)?;
    hash.write(&buffer);
    if tail > 0 {
        buffer.resize(tail as usize, 0);
        reader.seek(SeekFrom::Start(len - tail))?;
        reader.read_exact(&mut buffer)?;
        hash.write(&buffer);
    }
    Ok(format!("{VERSION}:{len:x}:{:016x}", hash.0))
}

/// 指紋を作ったファイルの長さ。すべての本を読まずに合うものを探すのに使う。
#[cfg_attr(not(test), allow(dead_code))]
pub fn length_of(fingerprint: &str) -> Option<u64> {
    let mut parts = fingerprint.split(':');
    if parts.next()? != VERSION {
        return None;
    }
    u64::from_str_radix(parts.next()?, 16).ok()
}

/// 共有ファイルから読んだ値が指紋に見えるか。そうでないものは比べずに落とす。
pub fn is_valid(fingerprint: &str) -> bool {
    let mut parts = fingerprint.split(':');
    parts.next() == Some(VERSION)
        && parts.next().is_some_and(|len| {
            !len.is_empty() && len.len() <= 16 && len.bytes().all(|b| b.is_ascii_hexdigit())
        })
        && parts
            .next()
            .is_some_and(|hash| hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        && parts.next().is_none()
}

/// `bytes` の FNV-1a 64 を 16 桁の 16 進で。本の印を置くファイルの名前になり
/// (annotations.rs)、Hayate Library も同じやり方で求める。
pub fn hash_hex(bytes: &[u8]) -> String {
    let mut hash = Fnv1a::default();
    hash.write(bytes);
    format!("{:016x}", hash.0)
}

/// 64 ビットの FNV-1a。小さく、Rust の版が変わっても変わらず (標準ライブラリのハッシャーと
/// 違う)、両方のアプリで同じように書きやすい。
struct Fnv1a(u64);

impl Default for Fnv1a {
    fn default() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }
}

impl Fnv1a {
    fn write(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn of_bytes(bytes: &[u8]) -> String {
        of_reader(&mut Cursor::new(bytes), bytes.len() as u64).unwrap()
    }

    /// 同じ値を Hayate Library の fingerprint.rs でも確かめている。ここを変えて向こうを
    /// 変えないと、両方のアプリの答えが合わなくなる。
    #[test]
    fn matches_the_shared_definition() {
        assert_eq!(of_bytes(b""), "v1:0:a8c7f832281a39c5");
        assert_eq!(of_bytes(b"hayate"), "v1:6:da01564fe7117561");
        let big: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        assert_eq!(of_bytes(&big), "v1:493e0:cf102c54f57b9c54");
    }

    /// Hayate Library でも確かめている。向こうは本の印をこの名前で探す
    #[test]
    fn hashes_names_the_way_both_apps_do() {
        assert_eq!(hash_hex(b""), "cbf29ce484222325");
        assert_eq!(hash_hex(b"a"), "af63dc4c8601ec8c");
        assert_eq!(hash_hex("/本/猫.epub".as_bytes()), "24e372dc02628e79");
    }

    #[test]
    fn only_the_ends_of_a_large_file_count() {
        let mut a: Vec<u8> = vec![1; 400_000];
        let b = a.clone();
        a[200_000] = 2;
        assert_eq!(of_bytes(&a), of_bytes(&b));
        a[10] = 2;
        assert_ne!(of_bytes(&a), of_bytes(&b));
    }

    #[test]
    fn reads_a_file_and_knows_its_length() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.epub");
        std::fs::write(&path, b"hayate").unwrap();
        let fingerprint = of_file(&path).unwrap();
        assert_eq!(fingerprint, of_bytes(b"hayate"));
        assert_eq!(length_of(&fingerprint), Some(6));
        assert!(is_valid(&fingerprint));
        assert!(of_file(&dir.path().join("missing.epub")).is_none());
    }

    #[test]
    fn only_well_formed_fingerprints_are_valid() {
        assert!(!is_valid(""));
        assert!(!is_valid("v2:6:da01564fe7117561"));
        assert!(!is_valid("v1::da01564fe7117561"));
        assert!(!is_valid("v1:6:6f2a"));
        assert!(!is_valid("v1:6:da01564fe7117561:x"));
        assert_eq!(length_of("nope"), None);
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の fingerprint.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{array, bytes_of, string, vectors};
    use std::io::Cursor;

    #[test]
    fn fingerprints_the_shared_vectors() {
        let file = vectors("fingerprint");
        for case in array(&file["fingerprints"], "fingerprints") {
            let name = string(&case["name"], "name");
            let bytes = bytes_of(&case["bytes"]);
            let got = of_reader(&mut Cursor::new(&bytes), bytes.len() as u64).unwrap();
            assert_eq!(
                got,
                case["fingerprint"].as_str().unwrap(),
                "fingerprint.json: {name}"
            );
        }
    }

    #[test]
    fn judges_the_shared_vectors_of_fingerprint_text() {
        let file = vectors("fingerprint");
        for case in array(&file["validity"], "validity") {
            let value = string(&case["value"], "value");
            assert_eq!(
                is_valid(value),
                case["isValid"].as_bool().unwrap(),
                "fingerprint.json: is_valid({value:?})"
            );
            assert_eq!(
                length_of(value),
                case["lengthOf"].as_u64(),
                "fingerprint.json: length_of({value:?})"
            );
        }
    }

    #[test]
    fn hashes_the_shared_vectors_of_names() {
        let file = vectors("names");
        for case in array(&file["hashes"], "hashes") {
            let text = string(&case["text"], "text");
            assert_eq!(
                hash_hex(text.as_bytes()),
                case["hash"].as_str().unwrap(),
                "names.json: hash_hex({text:?})"
            );
        }
    }
}
