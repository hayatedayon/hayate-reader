//! 日時の決まり: 記録に付いた日時が「先すぎる」か。
//!
//! 同期の合わせ方は「日時の新しい方を採る」。そのため、ほかの端末のフォルダ (または時計が大きく
//! 進んだ端末) に `9999-12-31T…` のような日時の記録があると、それがいつまでも勝ち、その後の
//! 変更も負け続ける。そこで、今 + 24 時間より後の日時は、次のように扱う。
//! - ほかの端末の記録の先すぎる項目は、合わせるときに無いものとして扱う (捨てて書き直すのではなく、
//!   今回の取り込みで使わないだけ。時間が追いつけば、次の取り込みで普通に使われる)。
//! - この端末の記録の先すぎる項目は、消さない。比べるときも保存するときも、日時を今の時刻として
//!   扱う (`Limit::clamp`)。内容は残り、ほかの端末のこの後の変更には負けられる。
//!
//! 狙いは「先すぎる日時でいつまでも勝ち続けないこと」で、利用者の記録を消すことではない。24 時間は `shared-format/vectors/constants.json` の `limits.futureSeconds`
//! で、Hayate Library の同じ決まり (`reading_marks::Limit`) と同じ値。日時は、ほかの比べ方と
//! 同じく文字列として比べる (UTC・ミリ秒までの形で、辞書順が時刻の順になる)。

use std::time::{SystemTime, UNIX_EPOCH};

/// 許す先の時間 (ミリ秒)。今よりこれだけ先までは、時計のずれとして受け入れる
pub const FUTURE_LIMIT_MS: i64 = 24 * 60 * 60 * 1000;

/// 「今 + 24 時間」の日時。読み込みのたびに今の時刻で作る
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Limit {
    /// 今の日時
    now: String,
    /// 今 + 24 時間の日時
    limit: String,
}

impl Limit {
    /// `now_ms` (UNIX 時刻のミリ秒) を今としたときの限度
    pub fn at(now_ms: i64) -> Self {
        Self {
            now: format_iso(now_ms),
            limit: format_iso(now_ms.saturating_add(FUTURE_LIMIT_MS)),
        }
    }

    /// 今の時刻での限度
    pub fn now() -> Self {
        let since_epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Self::at(i64::try_from(since_epoch.as_millis()).unwrap_or(i64::MAX / 2))
    }

    /// 見本の「今」(`YYYY-MM-DDTHH:MM:SS.sssZ`) から作る。形が違えば None
    #[cfg(test)]
    pub fn from_now_text(now: &str) -> Option<Self> {
        parse_iso(now).map(Self::at)
    }

    /// `at` は限度より後か (この記録は、今回の取り込みでは無いものとして扱う)
    pub fn is_future(&self, at: &str) -> bool {
        at > self.limit.as_str()
    }

    /// この端末の記録の日時 `at` を直す。先すぎるなら今の日時にして true を返す (消さない)
    pub fn clamp(&self, at: &mut String) -> bool {
        let future = self.is_future(at);
        if future {
            at.clone_from(&self.now);
        }
        future
    }
}

/// `YYYY-MM-DDTHH:MM:SS.sssZ` で、暦と時刻の範囲に収まる正規の日時か
/// (Hayate Library の `reading_marks::is_canonical_stamp` と同じ判定)
pub fn is_canonical_stamp(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 24
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
        || b[19] != b'.'
        || b[23] != b'Z'
    {
        return false;
    }
    let digits = |from: usize, len: usize| -> Option<u32> {
        let mut acc = 0u32;
        for &byte in &b[from..from + len] {
            if !byte.is_ascii_digit() {
                return None;
            }
            acc = acc * 10 + u32::from(byte - b'0');
        }
        Some(acc)
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second), Some(_millis)) = (
        digits(0, 4),
        digits(5, 2),
        digits(8, 2),
        digits(11, 2),
        digits(14, 2),
        digits(17, 2),
        digits(20, 3),
    ) else {
        return false;
    };
    if !(1..=12).contains(&month) || day == 0 || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    let leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
    let max_day = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    day <= max_day
}

/// UNIX 時刻 (ミリ秒) を `YYYY-MM-DDTHH:MM:SS.sssZ` にする
fn format_iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let in_day = ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000
    )
}

/// 1970-01-01 からの日数を (年, 月, 日) にする (グレゴリオ暦)
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 {
        month_part + 3
    } else {
        month_part - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// `YYYY-MM-DDTHH:MM:SS(.sss)Z` を UNIX 時刻 (ミリ秒) にする。形が違えば None (テストの見本用)
#[cfg(test)]
fn parse_iso(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() < 20 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return None;
    }
    let number = |from: usize, len: usize| -> Option<i64> {
        let part = value.get(from..from + len)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let (year, month, day) = (number(0, 4)?, number(5, 2)?, number(8, 2)?);
    let (hour, minute, second) = (number(11, 2)?, number(14, 2)?, number(17, 2)?);
    let millis = match &value[19..] {
        "Z" => 0,
        rest => {
            let digits = rest.strip_prefix('.')?.strip_suffix('Z')?;
            if digits.len() != 3 {
                return None;
            }
            digits.parse::<i64>().ok()?
        }
    };
    let year_shift = year - i64::from(month <= 2);
    let era = year_shift.div_euclid(400);
    let year_of_era = year_shift.rem_euclid(400);
    let month_part = (month + 9) % 12;
    let day_of_year = (153 * month_part + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    Some(days * 86_400_000 + ((hour * 60 + minute) * 60 + second) * 1000 + millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_parses_the_same_form_the_apps_store() {
        for text in [
            "1970-01-01T00:00:00.000Z",
            "2026-01-02T03:04:05.678Z",
            "2028-02-29T23:59:59.999Z",
            "2100-02-28T23:59:59.999Z",
            "2100-03-01T00:00:00.000Z",
            "9999-12-31T23:59:59.999Z",
        ] {
            assert_eq!(format_iso(parse_iso(text).unwrap()), text);
        }
        assert_eq!(parse_iso("zzz"), None);
    }

    #[test]
    fn canonical_stamp_checks_format_and_calendar() {
        assert!(is_canonical_stamp("2026-03-01T10:00:00.000Z"));
        assert!(is_canonical_stamp("2024-02-29T23:59:59.999Z"));
        assert!(!is_canonical_stamp(""));
        assert!(!is_canonical_stamp("2026-03-01T10:00:00Z"));
        assert!(!is_canonical_stamp("2023-02-29T10:00:00.000Z"));
        assert!(!is_canonical_stamp("2026-03-01T24:00:00.000Z"));
        assert!(!is_canonical_stamp("not-a-timestamp"));
    }

    #[test]
    fn the_limit_is_a_day_after_now_and_the_limit_itself_is_allowed() {
        let limit = Limit::from_now_text("2026-01-02T00:00:00.000Z").unwrap();
        assert!(!limit.is_future("2026-01-03T00:00:00.000Z"));
        assert!(limit.is_future("2026-01-03T00:00:00.001Z"));
        assert!(limit.is_future("9999-12-31T23:59:59.999Z"));
        assert!(!limit.is_future("2026-01-01T00:00:00.000Z"));
        assert!(!limit.is_future(""));
    }

    #[test]
    fn this_computers_far_future_time_becomes_now_and_others_stay() {
        let limit = Limit::from_now_text("2026-01-02T00:00:00.000Z").unwrap();
        let mut at = "9999-12-31T23:59:59.999Z".to_string();
        assert!(limit.clamp(&mut at));
        assert_eq!(at, "2026-01-02T00:00:00.000Z");
        let mut inside = "2026-01-03T00:00:00.000Z".to_string();
        assert!(!limit.clamp(&mut inside));
        assert_eq!(inside, "2026-01-03T00:00:00.000Z");
        let mut past = "2026-01-01T00:00:00.000Z".to_string();
        assert!(!limit.clamp(&mut past));
        assert_eq!(past, "2026-01-01T00:00:00.000Z");
    }
}
