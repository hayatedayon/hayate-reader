// 読書の記録: 本を読み終えた日と、本を読んでいた時間。
//
// 書くのはリーダーだけで、Hayate Library は読んで統計を出す (向こうの src/reading_log.rs)。
// 読書位置 (reading_state.rs) とは別のファイルに持つ。理由は 3 つ。
//
//   - 読書位置のファイルは、本の項目をまるごと置き換え、大きさの上限を超えるときは読んだのが
//     いちばん前の本から落とす。ここは日ごとの時間と読み終えた日の記録で、利用者が積んできた
//     ものなので、何も落とさない (しおり・マーカーと同じ方針)
//   - 時間は端末ごとの合計で、ほかの端末の記録と「合わせる」のではなく「足す」。読書位置の
//     「後に読んだ方が勝つ」合わせ方 (reading_state::merge_remote) と形が違う
//   - 読書位置はページをめくるたび (0.5 秒まとめ) に書く。時間は 1 分に 1 回ほどでよく、
//     めくるたびにこちらも書き直さない
//
// ファイルは、この端末の記録だけを持つ。ほかの端末の記録を取り込んで書くことはしない
// (取り込むと、同じ時間が端末をまたいで何度も足される)。同期のフォルダには、この端末の
// ファイルをそのまま置く (sync.rs)。Library がこの端末の分とほかの端末の分を足す。
//
// 本の鍵は指紋 (fingerprint.rs)。端末ごとにパスが違い、本が移動しても変わらないので。
// 指紋を作れなかった本 (空) は記録しない。パスは書かない (記録は手元と同期のフォルダにだけ
// 置き、本の場所は外へ出さない)。
//
// 日付はその端末のローカルの日付で、記録した時点のもの (画面が決めて送る)。端末をまたぐときも
// 変換せず、書かれた日付のまま数える。旅行で時差のある場所へ行った端末は、そこの日付で
// 書く。
//
// 形は shared-format/reading-log.json、規則の見本は shared-format/vectors/reading-log.json。

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::shared_file::{self, clamp_text};

pub const FILE_NAME: &str = "reading-log.json";
/// これより大きいものは解析しない。1 日 1 冊の記録は 50 バイトほどで、10 年毎日 3 冊読んでも
/// 1 MiB に届かない。大きいファイルは壊れている。書くときは、これを超える保存を断る
/// (落として小さくはしない)。Library も同じ上限で読む
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// 形を変えたら (欄を足すだけでも) 上げる。これより新しい版のファイルは、このビルドは読まず、
/// 書き直さない (shared_file.rs)
pub const FORMAT_VERSION: u32 = 1;
const MAX_TEXT_CHARS: usize = 2000;
/// 1 冊の読み終えた日の数。手で読み直しても届かない数で、壊れた記録が大きくならないように
const MAX_FINISHES: usize = 1000;
/// 1 日に 1 冊に数える時間と文字数の上限。1 日は 86400 秒で、これを超える時間は時計の誤りか
/// 手で書いた値
const MAX_DAY_SECONDS: u64 = 86_400;
const MAX_DAY_CHARS: u64 = 10_000_000;
/// 画面が一度に送る時間と文字数の上限 (1 日分と同じ)
const MAX_DELTA_SECONDS: u64 = MAX_DAY_SECONDS;
const MAX_DELTA_CHARS: u64 = MAX_DAY_CHARS;

/// 書き直しは 1 つずつ。どれもファイルを読み、足し、書き戻すので、同時に行うと先の分が消える
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// 本を読み終えた 1 回。`day` はその端末のローカルの日付 (`YYYY-MM-DD`)、`at` は UTC の日時
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Finish {
    pub at: String,
    pub day: String,
}

/// 1 日に 1 冊を読んだ量
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct DayLog {
    /// 読んでいた時間 (秒)
    pub seconds: u64,
    /// 読んだ字数 (ページの本文の字数。ルビの読みは数えない)
    #[serde(skip_serializing_if = "is_zero")]
    pub chars: u64,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BookLog {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub identifier: String,
    pub title: String,
    pub author: String,
    /// 読み終えた回。古い順
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub finishes: Vec<Finish>,
    /// 最後に読み終えた後で、本の前半へ戻ったことがあるか。ないあいだは、最後のページへ行き来
    /// しても同じ読み通しなので、読み終えた回に足さない (画面の `finishTracker`)
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub restarted: bool,
    /// 日付 → その日の量
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub days: BTreeMap<String, DayLog>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct LogFile {
    version: u32,
    /// 鍵は本の指紋。BTreeMap にして、順番を変えない
    books: BTreeMap<String, BookLog>,
}

/// 画面が送る、この前に送った後で増えた分。`day` は 1 つで、日をまたぐ前に画面が分けて送る
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Delta {
    pub fingerprint: String,
    pub identifier: String,
    pub title: String,
    pub author: String,
    pub day: String,
    pub seconds: u64,
    pub chars: u64,
    pub finishes: Vec<Finish>,
    /// 今の `restarted`。画面が追っている値をそのまま
    pub restarted: Option<bool>,
}

/// 本を開いたときに画面が知っておく、その本の記録の状態
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub finishes: usize,
    pub restarted: bool,
    /// 最後に読み終えたローカルの日付 (`YYYY-MM-DD`)。同じ日の再読は数えない
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_finish_day: Option<String>,
}

/// `YYYY-MM-DD` で、暦にある日付か。年は 1970〜9999
pub fn is_day(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = &value[range];
        part.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| part.parse().ok())
            .flatten()
    };
    let (Some(year), Some(month), Some(day)) = (digits(0..4), digits(5..7), digits(8..10)) else {
        return false;
    };
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || day == 0 {
        return false;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    day <= days
}

fn file_path(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// 同じ日付 (`day`) の読み終えた記録は最も古い 1 件だけを残す (`at` 昇順に並んだ前提)
fn dedup_finishes_by_day(finishes: &mut Vec<Finish>) {
    let mut seen = HashSet::new();
    finishes.retain(|finish| seen.insert(finish.day.clone()));
}

/// ファイルから読んだものを、こちらのものでありえないものを除いて直す
fn clean(file: &mut LogFile) {
    file.books.retain(|key, book| {
        if !crate::fingerprint::is_valid(key) {
            return false;
        }
        book.identifier = clamp_text(std::mem::take(&mut book.identifier), MAX_TEXT_CHARS);
        book.title = clamp_text(std::mem::take(&mut book.title), MAX_TEXT_CHARS);
        book.author = clamp_text(std::mem::take(&mut book.author), MAX_TEXT_CHARS);
        book.finishes
            .retain(|finish| is_day(&finish.day) && crate::clock::is_canonical_stamp(&finish.at));
        book.finishes.sort_by(|a, b| a.at.cmp(&b.at));
        dedup_finishes_by_day(&mut book.finishes);
        book.finishes.truncate(MAX_FINISHES);
        book.days.retain(|day, _| is_day(day));
        for day in book.days.values_mut() {
            day.seconds = day.seconds.min(MAX_DAY_SECONDS);
            day.chars = day.chars.min(MAX_DAY_CHARS);
        }
        true
    });
}

/// 本の記録の状態。記録が無い・読めなければ初期の状態
pub fn status(dir: &Path, fingerprint: &str) -> Status {
    let Ok(mut file) =
        shared_file::read_versioned::<LogFile>(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)
    else {
        return Status::default();
    };
    clean(&mut file);
    file.books
        .get(fingerprint)
        .map(|book| Status {
            finishes: book.finishes.len(),
            restarted: book.restarted,
            last_finish_day: book
                .finishes
                .iter()
                .map(|finish| finish.day.as_str())
                .max()
                .map(str::to_string),
        })
        .unwrap_or_default()
}

/// この前に送った後で増えた分を、記録に足す。時間は足し、読み終えた日は同じ日付のものを
/// 重ねない (1 冊につき 1 日 1 回まで)。何も書くことが無い (指紋が無い、増えていない) ときは
/// 何もしない。ファイルが大きさの上限を超えるときは失敗し、何も落とさない
pub fn add(dir: &Path, delta: Delta) -> std::io::Result<bool> {
    add_within(dir, delta, MAX_FILE_BYTES)
}

/// 大きさの上限を渡せる `add`。テストで 64 MiB を埋めずに済むように
fn add_within(dir: &Path, delta: Delta, max_bytes: u64) -> std::io::Result<bool> {
    if !crate::fingerprint::is_valid(&delta.fingerprint) {
        return Ok(false);
    }
    let seconds = delta.seconds.min(MAX_DELTA_SECONDS);
    let chars = delta.chars.min(MAX_DELTA_CHARS);
    let has_time = (seconds > 0 || chars > 0) && is_day(&delta.day);
    let mut finishes: Vec<Finish> = delta
        .finishes
        .into_iter()
        .filter(|finish| is_day(&finish.day) && crate::clock::is_canonical_stamp(&finish.at))
        .collect();
    finishes.sort_by(|a, b| a.at.cmp(&b.at));
    if !has_time && finishes.is_empty() && delta.restarted.is_none() {
        return Ok(false);
    }

    let _one_at_a_time = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut file: LogFile =
        shared_file::read_versioned_for_update(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)?;
    clean(&mut file);
    let book = file.books.entry(delta.fingerprint).or_default();
    let before = book.clone();
    if !delta.identifier.is_empty() {
        book.identifier = clamp_text(delta.identifier, MAX_TEXT_CHARS);
    }
    if !delta.title.is_empty() {
        book.title = clamp_text(delta.title, MAX_TEXT_CHARS);
    }
    if !delta.author.is_empty() {
        book.author = clamp_text(delta.author, MAX_TEXT_CHARS);
    }
    if has_time {
        let day = book.days.entry(delta.day).or_default();
        day.seconds = (day.seconds + seconds).min(MAX_DAY_SECONDS);
        day.chars = (day.chars + chars).min(MAX_DAY_CHARS);
    }
    for finish in finishes {
        if let Some(existing) = book
            .finishes
            .iter_mut()
            .find(|existing| existing.day == finish.day)
        {
            if finish.at < existing.at {
                existing.at = finish.at;
            }
        } else if book.finishes.len() < MAX_FINISHES {
            book.finishes.push(finish);
            // 読み終えたら、次の読み通しはまだ始まっていない
            book.restarted = false;
        }
    }
    book.finishes.sort_by(|a, b| a.at.cmp(&b.at));
    if let Some(restarted) = delta.restarted {
        book.restarted = restarted;
    }
    if *book == before {
        return Ok(false);
    }
    file.version = FORMAT_VERSION;
    shared_file::write_json_compact_within(&file_path(dir), &file, max_bytes).map_err(|err| {
        match err {
            shared_file::WriteError::LimitExceeded => {
                std::io::Error::new(std::io::ErrorKind::StorageFull, "the reading log is full")
            }
            shared_file::WriteError::Io(err) => err,
        }
    })?;
    Ok(true)
}

/// 同期のフォルダに置くために、この端末の記録のバイト列を読む。無い・新しい版・使えない
/// ものは None (置かない)
pub fn bytes_to_sync(dir: &Path) -> Option<Vec<u8>> {
    let file = file_path(dir);
    let meta = std::fs::symlink_metadata(&file).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let data = std::fs::read(&file).ok()?;
    if shared_file::newer_version(&data, FORMAT_VERSION).is_some() {
        return None;
    }
    serde_json::from_slice::<LogFile>(&data).ok()?;
    Some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const FP: &str = "v1:2:00000000000000aa";
    const FP2: &str = "v1:3:00000000000000bb";

    fn delta(fingerprint: &str, day: &str, seconds: u64, chars: u64) -> Delta {
        Delta {
            fingerprint: fingerprint.into(),
            title: "猫".into(),
            day: day.into(),
            seconds,
            chars,
            ..Delta::default()
        }
    }

    fn read(dir: &Path) -> LogFile {
        let mut file: LogFile =
            shared_file::read_versioned(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION).unwrap();
        clean(&mut file);
        file
    }

    fn finish(at: &str, day: &str) -> Finish {
        Finish {
            at: at.into(),
            day: day.into(),
        }
    }

    #[test]
    fn days_are_calendar_dates() {
        for ok in ["2026-01-01", "2024-02-29", "1970-01-01", "9999-12-31"] {
            assert!(is_day(ok), "{ok}");
        }
        for bad in [
            "",
            "2026-1-1",
            "2026-13-01",
            "2026-00-10",
            "2026-04-31",
            "2023-02-29",
            "1900-02-29",
            "1969-12-31",
            "2026/01/01",
            "2026-01-011",
            "20260101",
            " 2026-01-01",
            "2026-01-0a",
            "２０２６-01-01",
        ] {
            assert!(!is_day(bad), "{bad}");
        }
        assert!(is_day("2000-02-29"));
    }

    #[test]
    fn time_is_added_per_book_and_day() {
        let dir = tempfile::tempdir().unwrap();
        assert!(add(dir.path(), delta(FP, "2026-01-01", 60, 500)).unwrap());
        assert!(add(dir.path(), delta(FP, "2026-01-01", 30, 250)).unwrap());
        assert!(add(dir.path(), delta(FP, "2026-01-02", 10, 0)).unwrap());
        assert!(add(dir.path(), delta(FP2, "2026-01-01", 5, 1)).unwrap());
        let file = read(dir.path());
        assert_eq!(file.version, FORMAT_VERSION);
        let book = &file.books[FP];
        assert_eq!(
            book.days["2026-01-01"],
            DayLog {
                seconds: 90,
                chars: 750
            }
        );
        assert_eq!(
            book.days["2026-01-02"],
            DayLog {
                seconds: 10,
                chars: 0
            }
        );
        assert_eq!(file.books[FP2].days["2026-01-01"].seconds, 5);
    }

    #[test]
    fn nothing_to_add_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        // 指紋が無い・日付が壊れている・何も増えていない
        assert!(!add(dir.path(), delta("", "2026-01-01", 60, 0)).unwrap());
        assert!(!add(dir.path(), delta(FP, "yesterday", 60, 0)).unwrap());
        assert!(!add(dir.path(), delta(FP, "2026-01-01", 0, 0)).unwrap());
        assert!(!file_path(dir.path()).exists());
        // 同じ記録をもう一度送っても、何も変わらない
        let mut once = delta(FP, "2026-01-01", 0, 0);
        once.finishes = vec![finish("2026-01-01T10:00:00.000Z", "2026-01-01")];
        assert!(add(dir.path(), once.clone()).unwrap());
        assert!(!add(dir.path(), once).unwrap());
    }

    #[test]
    fn a_day_cannot_hold_more_than_a_day() {
        let dir = tempfile::tempdir().unwrap();
        add(dir.path(), delta(FP, "2026-01-01", 1_000_000, 0)).unwrap();
        add(dir.path(), delta(FP, "2026-01-01", 50_000, 0)).unwrap();
        assert_eq!(
            read(dir.path()).books[FP].days["2026-01-01"].seconds,
            MAX_DAY_SECONDS
        );
    }

    #[test]
    fn finishes_are_kept_in_order_without_repeats_and_clear_restarted() {
        let dir = tempfile::tempdir().unwrap();
        let mut d = delta(FP, "2026-01-05", 0, 0);
        d.finishes = vec![
            finish("2026-01-05T10:00:00.000Z", "2026-01-05"),
            finish("2026-01-02T10:00:00.000Z", "2026-01-02"),
            finish("2026-01-05T12:00:00.000Z", "2026-01-05"),
            finish("2026-01-09T10:00:00.000Z", "not a day"),
        ];
        d.restarted = Some(false);
        add(dir.path(), d).unwrap();
        let book = &read(dir.path()).books[FP];
        assert_eq!(
            book.finishes,
            vec![
                finish("2026-01-02T10:00:00.000Z", "2026-01-02"),
                finish("2026-01-05T10:00:00.000Z", "2026-01-05"),
            ]
        );
        assert_eq!(
            status(dir.path(), FP),
            Status {
                finishes: 2,
                restarted: false,
                last_finish_day: Some("2026-01-05".into()),
            }
        );

        // 同じ日付の追加の読了は保存されない
        let mut same_day = delta(FP, "2026-01-05", 0, 0);
        same_day.finishes = vec![finish("2026-01-05T18:00:00.000Z", "2026-01-05")];
        assert!(!add(dir.path(), same_day).unwrap());
        assert_eq!(read(dir.path()).books[FP].finishes.len(), 2);

        let mut again = delta(FP, "2026-01-05", 0, 0);
        again.restarted = Some(true);
        add(dir.path(), again).unwrap();
        assert_eq!(
            status(dir.path(), FP),
            Status {
                finishes: 2,
                restarted: true,
                last_finish_day: Some("2026-01-05".into()),
            }
        );
        assert_eq!(status(dir.path(), FP2), Status::default());
    }

    #[test]
    fn clean_collapses_existing_same_day_finishes_to_the_earliest() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            file_path(dir.path()),
            format!(
                r#"{{"version":1,"books":{{"{FP}":{{"title":"猫","finishes":[{{"at":"2026-03-01T14:00:00.000Z","day":"2026-03-01"}},{{"at":"2026-03-01T09:00:00.000Z","day":"2026-03-01"}},{{"at":"2026-03-02T01:00:00.000Z","day":"2026-03-02"}}]}}}}}}"#
            ),
        )
        .unwrap();
        assert_eq!(
            status(dir.path(), FP),
            Status {
                finishes: 2,
                restarted: false,
                last_finish_day: Some("2026-03-02".into()),
            }
        );
        // 次の書き込み時に重複も整理されて保存される
        add(dir.path(), delta(FP, "2026-03-02", 60, 0)).unwrap();
        assert_eq!(
            read(dir.path()).books[FP].finishes,
            vec![
                finish("2026-03-01T09:00:00.000Z", "2026-03-01"),
                finish("2026-03-02T01:00:00.000Z", "2026-03-02"),
            ]
        );
    }

    #[test]
    fn invalid_timestamps_do_not_drop_valid_same_day_finishes() {
        let dir = tempfile::tempdir().unwrap();
        // 既存ファイルに空文字や不正な日時と同日の有効な記録が混在している場合、
        // 不正な記録を除いたうえで有効な記録を代表として残す
        fs::write(
            file_path(dir.path()),
            format!(
                r#"{{"version":1,"books":{{"{FP}":{{"title":"猫","finishes":[{{"at":"","day":"2026-03-01"}},{{"at":"2026-03-01T10:00:00.000Z","day":"2026-03-01"}},{{"at":"invalid","day":"2026-03-02"}}]}}}}}}"#
            ),
        )
        .unwrap();
        assert_eq!(
            status(dir.path(), FP),
            Status {
                finishes: 1,
                restarted: false,
                last_finish_day: Some("2026-03-01".into()),
            }
        );

        // 追加分にも不正な日時と同日の有効な記録が混在していても、有効な記録だけが保存される
        let mut d = delta(FP, "2026-03-02", 60, 0);
        d.finishes = vec![
            finish("", "2026-03-02"),
            finish("2026-03-02T15:00:00.000Z", "2026-03-02"),
            finish("2026-03-02T12:00:00.000Z", "2026-03-02"),
        ];
        add(dir.path(), d).unwrap();
        assert_eq!(
            read(dir.path()).books[FP].finishes,
            vec![
                finish("2026-03-01T10:00:00.000Z", "2026-03-01"),
                finish("2026-03-02T12:00:00.000Z", "2026-03-02"),
            ]
        );
    }

    #[test]
    fn same_day_finishes_keep_the_earliest_regardless_of_insert_order() {
        let dir = tempfile::tempdir().unwrap();
        let mut late = delta(FP, "2026-03-02", 0, 0);
        late.finishes = vec![finish("2026-03-02T23:30:00.000Z", "2026-03-02")];
        assert!(add(dir.path(), late).unwrap());

        let mut early = delta(FP, "2026-03-02", 0, 0);
        early.finishes = vec![finish("2026-03-02T01:00:00.000Z", "2026-03-02")];
        assert!(add(dir.path(), early).unwrap());

        assert_eq!(
            read(dir.path()).books[FP].finishes,
            vec![finish("2026-03-02T01:00:00.000Z", "2026-03-02")]
        );
    }

    #[test]
    fn a_log_that_would_be_too_large_is_refused_not_trimmed() {
        let dir = tempfile::tempdir().unwrap();
        add(dir.path(), delta(FP, "2026-01-01", 60, 0)).unwrap();
        let path = file_path(dir.path());
        let before = fs::read(&path).unwrap();
        let err = add_within(
            dir.path(),
            delta(FP2, "2026-01-01", 60, 0),
            before.len() as u64,
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::StorageFull);
        assert_eq!(fs::read(&path).unwrap(), before);
    }

    #[test]
    fn a_broken_file_is_set_aside_and_a_newer_one_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(file_path(dir.path()), "{ not json").unwrap();
        assert!(add(dir.path(), delta(FP, "2026-01-01", 60, 0)).unwrap());
        assert_eq!(read(dir.path()).books[FP].days.len(), 1);
        let aside = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".broken."))
            .count();
        assert_eq!(aside, 1);

        let newer = tempfile::tempdir().unwrap();
        let body = r#"{"version":99,"books":{},"extra":1}"#;
        fs::write(file_path(newer.path()), body).unwrap();
        let err = add(newer.path(), delta(FP, "2026-01-01", 60, 0)).unwrap_err();
        assert!(shared_file::is_newer_error(&err));
        assert_eq!(fs::read_to_string(file_path(newer.path())).unwrap(), body);
        assert_eq!(fs::read_dir(newer.path()).unwrap().count(), 1);
        assert_eq!(status(newer.path(), FP), Status::default());
        assert!(bytes_to_sync(newer.path()).is_none());
    }

    #[test]
    fn what_is_read_is_cleaned() {
        let dir = tempfile::tempdir().unwrap();
        let body = serde_json::json!({
            "version": 1,
            "books": {
                FP: {
                    "title": "猫",
                    "finishes": [
                        { "at": "2026-02-01T00:00:00.000Z", "day": "2026-02-01" },
                        { "at": "x", "day": "bad" }
                    ],
                    "days": {
                        "2026-02-01": { "seconds": 99999999, "chars": 5 },
                        "bad": { "seconds": 1 }
                    }
                },
                "not-a-fingerprint": { "title": "x" }
            }
        });
        fs::write(file_path(dir.path()), body.to_string()).unwrap();
        let file = read(dir.path());
        assert_eq!(file.books.len(), 1);
        let book = &file.books[FP];
        assert_eq!(book.finishes.len(), 1);
        assert_eq!(book.days.len(), 1);
        assert_eq!(book.days["2026-02-01"].seconds, MAX_DAY_SECONDS);
    }

    #[test]
    fn the_file_to_sync_is_the_local_one() {
        let dir = tempfile::tempdir().unwrap();
        assert!(bytes_to_sync(dir.path()).is_none());
        add(dir.path(), delta(FP, "2026-01-01", 60, 0)).unwrap();
        assert_eq!(
            bytes_to_sync(dir.path()).unwrap(),
            fs::read(file_path(dir.path())).unwrap()
        );
    }
}

/// 大きな記録での時間の測定 (手で動かす)。`HAYATE_SYNTH_LOG` に合成の記録 (reading-log.json) の場所を渡し、
/// `cargo test --release --manifest-path src-tauri/Cargo.toml measure_a_large_log -- --ignored --nocapture`。
/// 本を開くときの `status` と、1 分ごとの `add` (読み込み・足す・書く) の時間を出す。
#[cfg(test)]
mod measurement {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore = "手で測る"]
    fn measure_a_large_log() {
        let Some(source) = std::env::var_os("HAYATE_SYNTH_LOG") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        std::fs::copy(&source, dir.path().join(FILE_NAME)).unwrap();
        let file: LogFile = serde_json::from_slice(&std::fs::read(&source).unwrap()).unwrap();
        let fingerprint = file.books.keys().nth(100).unwrap().clone();
        let bytes = std::fs::metadata(dir.path().join(FILE_NAME)).unwrap().len();
        let median = |mut values: Vec<f64>| {
            values.sort_by(|a, b| a.partial_cmp(b).unwrap());
            values[values.len() / 2]
        };
        let mut status_ms = Vec::new();
        let mut add_ms = Vec::new();
        for i in 0..41 {
            let start = Instant::now();
            let _ = status(dir.path(), &fingerprint);
            status_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            let start = Instant::now();
            add(
                dir.path(),
                Delta {
                    fingerprint: fingerprint.clone(),
                    day: "2026-11-19".into(),
                    seconds: 60 + i,
                    chars: 100,
                    ..Delta::default()
                },
            )
            .unwrap();
            add_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        // 最初の 1 回は読み込みが冷えている。外して中央値と最大を出す
        let (first_status, first_add) = (status_ms[0], add_ms[0]);
        println!(
            "MEASURE bytes={bytes} books={} status_first_ms={first_status:.3} status_median_ms={:.3} status_max_ms={:.3} add_first_ms={first_add:.3} add_median_ms={:.3} add_max_ms={:.3}",
            file.books.len(),
            median(status_ms[1..].to_vec()),
            status_ms.iter().cloned().fold(0.0, f64::max),
            median(add_ms[1..].to_vec()),
            add_ms.iter().cloned().fold(0.0, f64::max),
        );
    }
}

#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{array, number, string, vectors};

    #[test]
    fn the_sample_is_read_and_written_the_same() {
        crate::shared_format::assert_writes::<LogFile>("reading-log.json");
        let file: LogFile = crate::shared_format::read("reading-log.json");
        assert_eq!(file.version, FORMAT_VERSION);
        let book = file.books.values().next().unwrap();
        assert!(!book.finishes.is_empty() && !book.days.is_empty() && book.restarted);
    }

    #[test]
    fn names_and_limits_are_the_shared_ones() {
        let c = vectors("constants");
        assert_eq!(FILE_NAME, string(&c["files"]["readingLog"], "readingLog"));
        assert_eq!(
            MAX_FILE_BYTES,
            number(&c["limits"]["readingLogFileBytes"], "readingLogFileBytes")
        );
        assert_eq!(
            u64::from(FORMAT_VERSION),
            number(&c["formatVersions"]["readingLog"], "readingLog")
        );
        assert_eq!(
            MAX_DAY_SECONDS,
            number(&c["limits"]["readingLogDaySeconds"], "daySeconds")
        );
        assert_eq!(
            MAX_FINISHES as u64,
            number(&c["limits"]["readingLogFinishes"], "finishes")
        );
    }

    #[test]
    fn day_keys_follow_the_shared_vectors() {
        let v = vectors("reading-log");
        for day in array(&v["days"]["valid"], "valid") {
            assert!(is_day(string(day, "day")), "{day}");
        }
        for day in array(&v["days"]["invalid"], "invalid") {
            assert!(!is_day(string(day, "day")), "{day}");
        }
    }

    #[test]
    fn a_file_from_a_newer_version_is_neither_read_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let body = crate::shared_format::newer_file("readingLog");
        std::fs::write(file_path(dir.path()), &body).unwrap();
        assert_eq!(
            status(dir.path(), "v1:2:00000000000000aa"),
            Status::default()
        );
        let err = add(
            dir.path(),
            Delta {
                fingerprint: "v1:2:00000000000000aa".into(),
                day: "2026-01-01".into(),
                seconds: 5,
                ..Delta::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(
            std::fs::read_to_string(file_path(dir.path())).unwrap(),
            body
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
