//! Finding words in the text of a book.
//!
//! The search reads each chapter's markup as it is in the file - no styles or
//! pictures inlined, which is most of the work of loading a chapter to show
//! it - and looks for the words in the text a reader sees. That text is the
//! body with ruby readings (`<rt>`, `<rp>`) left out, so 「吾輩《わがはい》」
//! is found as 吾輩 and not as わがはい, and with scripts and styles left out.
//!
//! The frontend then has to find the same match on the laid-out page
//! (src/reader/search.ts). Both sides count matches the same way - in the
//! same text, case folded the same way, without overlaps - so that "the third
//! match in chapter 5" means the same words on both.
//!
//! The text of each chapter is kept once it has been read (`ChapterTexts`),
//! matches are sent to the page as they are found (`SearchEvent`), and a new
//! search stops the one before it (`Searches`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

/// 1 回の検索で返す一致の最大の数。これより多くは誰もスクロールして見ないし、長い本で 1
/// 文字を探すと何万も見つかる。
pub const MAX_HITS: usize = 500;
/// 受け付ける問い合わせの最大の長さ (文字数)
pub const MAX_QUERY_CHARS: usize = 200;
/// 一致の前後に出す文脈の文字数
const CONTEXT_BEFORE: usize = 20;
const CONTEXT_AFTER: usize = 40;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub chapter_index: usize,
    /// 章の中の何番目の一致か (0 から)
    pub occurrence: usize,
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// CJK の記号・かな・統合漢字。ここには小文字の形を持つ文字が無い (テストで
/// 1 つずつ確かめる)
const CASELESS: std::ops::RangeInclusive<char> = '\u{3000}'..='\u{9fff}';

/// 比べるために文字をそろえる。1 文字のままなら小文字にする。JavaScript 側も同じことをする
/// (src/reader/search.ts)。
pub fn fold(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    // かなと漢字には大文字・小文字が無く、日本語の本のほとんどを占める。章のすべての
    // 文字をそろえるので、表を引くのを飛ばす
    if CASELESS.contains(&c) {
        return c;
    }
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(single), None) => single,
        _ => c,
    }
}

/// 問い合わせの空白 (空白・タブ・改行・全角の空白の連なり) を表す印。本文では、空白の連なり
/// (1 文字以上) のどれにも当たる。
pub const SPACE: char = ' ';

/// 本文の空白として数える文字。JavaScript 側 (src/reader/search.ts の `isSpace`) と同じ。
/// 段落の間の改行と、青空文庫の段落の頭の全角の空白 (`\n　`) を含む。
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}' | '\u{3000}')
}

/// 比べる形の問い合わせ。前後の空白を除き、長さを押さえ、そろえたもの。空なら None。
///
/// 途中の空白の連なりは [`SPACE`] 1 つにする。選んだ文字を検索の言葉にするとき、段落をまたぐ
/// 選択の改行 (と、青空文庫の段落の頭の全角の空白) は空白 1 つにされる (検索の欄は 1 行)。
/// 本文のその場所は `\n` や `\n　` や何も無いことがあるので、空白は本文の空白の連なりに当てる。
pub fn prepare_query(query: &str) -> Option<Vec<char>> {
    let mut folded: Vec<char> = Vec::new();
    for c in query.trim().chars().take(MAX_QUERY_CHARS) {
        if is_space(c) {
            if folded.last() != Some(&SPACE) {
                folded.push(SPACE);
            }
        } else {
            folded.push(fold(c));
        }
    }
    (!folded.is_empty()).then_some(folded)
}

/// 章 1 つのマークアップから `query` ([`prepare_query`] が作ったもの) を探し、多くとも
/// `room` 個の結果を足す。一致の全部の数を返す。
#[cfg(test)]
pub fn search_chapter(
    chapter_index: usize,
    markup: &str,
    query: &[char],
    room: usize,
    hits: &mut Vec<SearchHit>,
) -> usize {
    search_text(chapter_index, &visible_text(markup), query, room, hits)
}

/// 章 1 つの本文 ([`visible_text`] が作ったもの) から `query` ([`prepare_query`] が
/// 作ったもの) を探し、多くとも `room` 個の結果を足す。一致の全部の数を返す。
pub fn search_text(
    chapter_index: usize,
    text: &str,
    query: &[char],
    room: usize,
    hits: &mut Vec<SearchHit>,
) -> usize {
    let Some(&first_wanted) = query.first() else {
        return 0;
    };
    // 問い合わせの先頭文字が fold で一意に決まる CJK や非英字 ASCII なら、
    // 一致しない部分をバイト列検索でまとめて飛ばす。ASCII 英字は純 ASCII のバイトだけを
    // 大文字・小文字無視で飛ばし、非 ASCII 文字 (Kelvin 記号 K → k など) は match_end に渡す。
    let caseless_exact = first_wanted != SPACE
        && (('\u{3001}'..='\u{9fff}').contains(&first_wanted)
            || (first_wanted.is_ascii() && !first_wanted.is_ascii_alphabetic()));
    let ascii_letter = first_wanted
        .is_ascii_lowercase()
        .then_some(first_wanted as u8);
    let bytes = text.as_bytes();

    // その場で 1 文字ずつたどる。長編小説の章は 100 万字あり、問い合わせのたびに文字の
    // 並びとして (そろえたものもまた) 写し出すと、本文そのものの 8 倍のメモリを使っていた
    let mut found = 0;
    let mut at = 0;
    while at < bytes.len() {
        if caseless_exact {
            let Some(rel) = text[at..].find(first_wanted) else {
                break;
            };
            at += rel;
        } else if let Some(target) = ascii_letter {
            while at < bytes.len() && bytes[at] < 0x80 && !bytes[at].eq_ignore_ascii_case(&target) {
                at += 1;
            }
            if at >= bytes.len() {
                break;
            }
        }
        let Some(first) = text[at..].chars().next() else {
            break;
        };
        let Some(end) = match_end(text, at, query) else {
            at += first.len_utf8();
            continue;
        };
        if found < room {
            hits.push(SearchHit {
                chapter_index,
                occurrence: found,
                before: context(&text[chars_before(text, at, CONTEXT_BEFORE)..at]),
                matched: text[at..end].to_string(),
                after: context(&text[end..chars_after(text, end, CONTEXT_AFTER)]),
            });
        }
        found += 1;
        at = end;
    }
    found
}

/// `text` のバイト `at` から始まる `query` の一致があれば、その終わり。問い合わせの [`SPACE`] は
/// 本文の空白の連なり (1 文字以上、続く限り) に当たる。続く文字は空白ではない (問い合わせは
/// 前後の空白を除いてあり、空白は 1 つにまとめてある) ので、連なりは全部使うのが唯一の当たり方。
fn match_end(text: &str, at: usize, query: &[char]) -> Option<usize> {
    let mut chars = text[at..].char_indices().peekable();
    for &wanted in query {
        let (_, c) = chars.next()?;
        if wanted == SPACE {
            if !is_space(c) {
                return None;
            }
            while chars.next_if(|&(_, next)| is_space(next)).is_some() {}
        } else if fold(c) != wanted {
            return None;
        }
    }
    Some(chars.next().map_or(text.len(), |(offset, _)| at + offset))
}

/// バイト `at` の前の `count` 文字が始まるバイト (または先頭)。
fn chars_before(text: &str, at: usize, count: usize) -> usize {
    match count.checked_sub(1) {
        Some(last) => text[..at]
            .char_indices()
            .rev()
            .nth(last)
            .map_or(0, |(offset, _)| offset),
        None => at,
    }
}

/// バイト `at` から `count` 文字が終わるバイト (または末尾)。
fn chars_after(text: &str, at: usize, count: usize) -> usize {
    text[at..]
        .char_indices()
        .nth(count)
        .map_or(text.len(), |(offset, _)| at + offset)
}

/// 検索が進みながらチャネルで送り返すもの。前の知らせからの一致と、最後に終わったこと。
/// チャネルは知らせの順を保つので、ページが検索の終わりを聞くころには、すべての
/// 一致がそろっている。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchEvent {
    Hits { hits: Vec<SearchHit> },
    Done { truncated: bool },
}

/// どの検索が最新か。新しい検索を始めると、まだ動いているものは次の章で止まる。どうせ答えは
/// 捨てられ、止めなければ長い本を無駄に最後まで読むことになる。
#[derive(Default)]
pub struct Searches(AtomicU64);

impl Searches {
    pub fn start(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn is_current(&self, search: u64) -> bool {
        self.0.load(Ordering::SeqCst) == search
    }
}

/// 本 1 冊について持つ本文の最大の量。長編小説の本文は数 MB。これを超える本も探すが、
/// 超えた分は読み直す。
const MAX_KEPT_TEXT_BYTES: usize = 32 * 1024 * 1024;

/// 開いている本の、検索が読む形の章の本文。一度求めたら持っておく。求めるには章を展開して
/// マークアップをたどる必要があり、それが検索の仕事のほとんど。2 回目の問い合わせ
/// (人はたいていいくつか試す) では用意ができている。
#[derive(Default)]
pub struct ChapterTexts(Mutex<HashMap<String, Arc<BookTexts>>>);

impl ChapterTexts {
    /// `path` の本の本文。検索するまでは空。
    pub fn of(&self, path: &str) -> Arc<BookTexts> {
        match self.0.lock() {
            Ok(mut books) => Arc::clone(books.entry(path.to_string()).or_default()),
            Err(_) => Arc::default(),
        }
    }

    /// 本の本文を忘れる。閉じたか、開き直している (ファイルが変わっているかもしれない)。
    pub fn forget(&self, path: &str) {
        if let Ok(mut books) = self.0.lock() {
            books.remove(path);
        }
    }
}

#[derive(Default)]
pub struct BookTexts(Mutex<KeptTexts>);

#[derive(Default)]
struct KeptTexts {
    chapters: HashMap<usize, Arc<str>>,
    bytes: usize,
}

impl BookTexts {
    pub fn get(&self, chapter: usize) -> Option<Arc<str>> {
        self.0.lock().ok()?.chapters.get(&chapter).cloned()
    }

    /// 場所がある間は章の本文を持ち、それを返す。
    pub fn keep(&self, chapter: usize, text: String) -> Arc<str> {
        let text: Arc<str> = text.into();
        if let Ok(mut kept) = self.0.lock() {
            if kept.bytes + text.len() <= MAX_KEPT_TEXT_BYTES {
                kept.bytes += text.len();
                kept.chapters.insert(chapter, Arc::clone(&text));
            }
        }
        text
    }
}

/// 結果の一覧に出す、1 行にした本文の一部。
fn context(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (index, word) in text.split_whitespace().enumerate() {
        if index > 0 {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// 本文をページの一部として読まない要素
const HIDDEN: [&str; 5] = ["rt", "rp", "script", "style", "title"];

/// 文書の body の本文を、読める形で求める。マークアップを除き、文字参照を解く。本は
/// 整形式とは限らないので、XML として解析せずに手でタグをたどり、解釈できないものは
/// 文字として残す。
pub fn visible_text(markup: &str) -> String {
    // body だけを読む。body の無い断片は全体が body
    let body_start = find_tag(markup, "body").map_or(0, |start| {
        markup[start..]
            .find('>')
            .map_or(markup.len(), |end| start + end + 1)
    });
    let rest = &markup[body_start..];

    let mut out = String::with_capacity(rest.len() / 2);
    let mut hidden: Vec<&'static str> = Vec::new();
    let mut i = 0;
    while i < rest.len() {
        let tail = &rest[i..];
        if tail.starts_with("<!--") {
            i += tail.find("-->").map_or(tail.len(), |end| end + 3);
            continue;
        }
        if tail.starts_with("<![CDATA[") {
            let end = tail.find("]]>").unwrap_or(tail.len());
            if hidden.is_empty() {
                out.push_str(&tail[9.min(end)..end]);
            }
            i += (end + 3).min(tail.len());
            continue;
        }
        if tail.starts_with('<') {
            let Some(end) = tail.find('>') else {
                break;
            };
            let tag = &tail[1..end];
            let closing = tag.starts_with('/');
            let named = tag.trim_start_matches('/');
            let name = named
                .find(|c: char| !(c.is_alphanumeric() || c == ':' || c == '-'))
                .map_or(named, |len| &named[..len]);
            // 接頭辞の付いた要素 (xhtml:rt) も同じ要素
            let local = name.rsplit(':').next().unwrap_or("");
            if closing && local.eq_ignore_ascii_case("body") {
                break;
            }
            if let Some(&element) = HIDDEN.iter().find(|h| local.eq_ignore_ascii_case(h)) {
                if closing {
                    if let Some(pos) = hidden.iter().rposition(|open| *open == element) {
                        hidden.truncate(pos);
                    }
                } else if !tag.trim_end().ends_with('/') {
                    hidden.push(element);
                }
            }
            i += end + 1;
            continue;
        }
        let next = tail.find('<').unwrap_or(tail.len());
        if hidden.is_empty() {
            push_text(&mut out, &tail[..next]);
        }
        i += next;
    }
    out
}

/// `<name` がタグとして (もっと長い名前の始まりではなく) 始まる場所 (あれば)。ASCII の
/// 大文字・小文字を区別せず、その場で比べる。探すためにマークアップを写さない。
fn find_tag(markup: &str, name: &str) -> Option<usize> {
    let bytes = markup.as_bytes();
    let mut from = 0;
    while let Some(found) = markup[from..].find('<') {
        let at = from + found;
        let start = at + 1;
        let end = start + name.len();
        if bytes
            .get(start..end)
            .is_some_and(|candidate| candidate.eq_ignore_ascii_case(name.as_bytes()))
            && matches!(
                bytes.get(end),
                Some(b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n')
            )
        {
            return Some(at);
        }
        from = start;
    }
    None
}

/// 文字を足す。文字参照は、本が使うものについてブラウザと同じように解く。知らない名前は
/// 書かれたまま残す。
fn push_text(out: &mut String, text: &str) {
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let resolved = after
            .find(';')
            .filter(|&semi| semi > 0 && semi <= 32)
            .and_then(|semi| resolve_reference(&after[..semi]).map(|c| (c, semi)));
        match resolved {
            Some((c, semi)) => {
                out.push(c);
                rest = &after[semi + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
}

fn resolve_reference(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let code = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(code);
    }
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shortcuts_fold_the_way_lowercasing_does() {
        let lowercase = |c: char| {
            let mut lower = c.to_lowercase();
            match (lower.next(), lower.next()) {
                (Some(single), None) => single,
                _ => c,
            }
        };
        for c in ('\0'..='\u{7f}').chain(CASELESS) {
            assert_eq!(fold(c), lowercase(c), "{c:?}");
        }
        assert_eq!(fold('Ａ'), 'ａ');
        assert_eq!(fold('Ä'), 'ä');
    }

    #[test]
    fn reads_the_body_without_ruby_readings_or_markup() {
        let markup = r#"<?xml version="1.0"?><html><head><title>題</title><style>p{}</style></head>
<body class="x"><p><ruby>吾輩<rp>(</rp><rt>わがはい</rt><rp>)</rp></ruby>は&#x732B;である。</p>
<!-- note --><p>A &amp; B&nbsp;C &unknown; <br/>end</p></body></html>"#;
        assert_eq!(
            visible_text(markup),
            "吾輩は猫である。\nA & B\u{a0}C &unknown; end"
        );
    }

    #[test]
    fn a_fragment_without_a_body_is_all_text() {
        assert_eq!(visible_text("<p>一<rt>いち</rt>二</p>"), "一二");
    }

    #[test]
    fn finds_every_match_with_its_context() {
        let query = prepare_query("猫").unwrap();
        let mut hits = Vec::new();
        let found = search_chapter(2, "<p>猫と猫。</p><p>また\n猫</p>", &query, 10, &mut hits);
        assert_eq!(found, 3);
        assert_eq!(
            hits.iter().map(|h| h.occurrence).collect::<Vec<_>>(),
            [0, 1, 2]
        );
        assert_eq!(hits[1].before, "猫と");
        assert_eq!(hits[1].matched, "猫");
        assert_eq!(hits[1].after, "。また 猫");
        assert!(hits.iter().all(|h| h.chapter_index == 2));
    }

    #[test]
    fn ignores_case_and_does_not_count_overlaps() {
        let query = prepare_query(" AA ").unwrap();
        let mut hits = Vec::new();
        assert_eq!(search_chapter(0, "<p>aAaa</p>", &query, 10, &mut hits), 2);
        assert_eq!(hits[0].matched, "aA");
    }

    #[test]
    fn stops_adding_hits_when_there_is_no_room_but_keeps_counting() {
        let query = prepare_query("a").unwrap();
        let mut hits = Vec::new();
        assert_eq!(search_chapter(0, "<p>aaaa</p>", &query, 2, &mut hits), 4);
        assert_eq!(hits.len(), 2);
    }

    #[test]
    fn chapter_texts_are_kept_per_book_until_forgotten() {
        let texts = ChapterTexts::default();
        let book = texts.of("/a.epub");
        assert!(book.get(0).is_none());
        assert_eq!(&*book.keep(0, "吾輩は猫である".into()), "吾輩は猫である");
        assert_eq!(
            texts.of("/a.epub").get(0).as_deref(),
            Some("吾輩は猫である")
        );
        assert!(texts.of("/b.epub").get(0).is_none());
        texts.forget("/a.epub");
        assert!(texts.of("/a.epub").get(0).is_none());

        // 上限を超えると、本文は返すが持っておかない
        let big = texts.of("/big.epub");
        big.keep(0, "a".repeat(MAX_KEPT_TEXT_BYTES));
        assert_eq!(big.keep(1, "b".into()).len(), 1);
        assert!(big.get(0).is_some() && big.get(1).is_none());
    }

    #[test]
    fn a_new_search_supersedes_the_one_running() {
        let searches = Searches::default();
        let first = searches.start();
        assert!(searches.is_current(first));
        let second = searches.start();
        assert!(!searches.is_current(first) && searches.is_current(second));
    }

    #[test]
    fn events_are_sent_as_the_page_reads_them() {
        let json = serde_json::to_string(&SearchEvent::Done { truncated: true }).unwrap();
        assert_eq!(json, r#"{"kind":"done","truncated":true}"#);
        let json = serde_json::to_string(&SearchEvent::Hits { hits: Vec::new() }).unwrap();
        assert_eq!(json, r#"{"kind":"hits","hits":[]}"#);
    }

    #[test]
    fn an_empty_query_is_no_query() {
        assert_eq!(prepare_query("   "), None);
        assert_eq!(
            prepare_query(&"x".repeat(MAX_QUERY_CHARS + 5)).map(|q| q.len()),
            Some(MAX_QUERY_CHARS)
        );
    }

    /// 空白を当てる前の数え方 (問い合わせの文字を 1 つずつそのまま比べる)。空白に関わらない
    /// 問い合わせで、結果が変わっていないことを確かめるための、元の形の写し。
    fn legacy_search(text: &str, query: &str, room: usize) -> (usize, Vec<SearchHit>) {
        let wanted: Vec<char> = query
            .trim()
            .chars()
            .take(MAX_QUERY_CHARS)
            .map(fold)
            .collect();
        let mut hits = Vec::new();
        let mut found = 0;
        let mut at = 0;
        while let Some(first) = text[at..].chars().next() {
            let mut chars = text[at..].char_indices();
            let matched = wanted
                .iter()
                .all(|&w| chars.next().is_some_and(|(_, c)| fold(c) == w));
            if !matched || wanted.is_empty() {
                at += first.len_utf8();
                continue;
            }
            let end = chars.next().map_or(text.len(), |(offset, _)| at + offset);
            if found < room {
                hits.push(SearchHit {
                    chapter_index: 0,
                    occurrence: found,
                    before: context(&text[chars_before(text, at, CONTEXT_BEFORE)..at]),
                    matched: text[at..end].to_string(),
                    after: context(&text[end..chars_after(text, end, CONTEXT_AFTER)]),
                });
            }
            found += 1;
            at = end;
        }
        (found, hits)
    }

    fn search_now(text: &str, query: &str, room: usize) -> (usize, Vec<SearchHit>) {
        let query = prepare_query(query).unwrap();
        let mut hits = Vec::new();
        let found = search_text(0, text, &query, room, &mut hits);
        (found, hits)
    }

    #[test]
    fn queries_that_have_no_space_in_the_middle_count_the_same_as_before() {
        // 件数も、何番目の一致かも、一致した文字も、前後の文脈も変わらない
        let texts = [
            "吾輩は猫である。名前はまだ無い。\n　どこで生れたかとんと見当がつかぬ。猫猫猫",
            "Hello hello HELLO world. The Quick brown fox, the quick one. aAaaAa",
            "Ä ä ǅ ǆ İi ΑΣ ας 𠮷野家𠮷 \u{a0}nbsp\u{a0}x",
            "a\tb\nc\r\nd\u{3000}e f  g",
            "",
            "x",
        ];
        let queries = [
            "猫",
            "猫猫",
            "吾輩は猫",
            "どこで",
            "。",
            "hello",
            "HELLO",
            "the quick",
            "o",
            "aa",
            "Aa",
            "ä",
            "ǆ",
            "i",
            "𠮷",
            "𠮷野",
            "\u{a0}",
            "nbsp",
            "b",
            "x",
            "zzz",
            "a b",
            "e f",
            "f  g",
            "c\r\nd",
        ];
        // 空白の連なりへの当たり方は変わった (次の試験)。変わらないのは、問い合わせの途中に空白が
        // 無いとき、または問い合わせの空白も本文の空白もすべて、重ならない 1 つの空白のとき
        let only_single_spaces = |s: &str| {
            let mut previous = false;
            s.chars().all(|c| {
                let space = is_space(c);
                let fine = !space || (c == ' ' && !previous);
                previous = space;
                fine
            })
        };
        for text in texts {
            for query in queries {
                if query.trim().is_empty() {
                    continue; // 問い合わせにならない (前後の空白だけ)
                }
                let has_space = query.trim().chars().any(is_space);
                if has_space && !(only_single_spaces(text) && only_single_spaces(query.trim())) {
                    continue;
                }
                assert_eq!(
                    search_now(text, query, 10),
                    legacy_search(text, query, 10),
                    "{text:?} / {query:?}"
                );
            }
        }
    }

    #[test]
    fn a_space_in_the_query_matches_a_run_of_spaces_in_the_text() {
        // 段落をまたぐ選択: 検索の言葉の改行は空白 1 つになる。本文では段落の間が、
        // 改行・改行と字下げの全角の空白・何も無い、のどれでもよい
        for between in ["\n", "\n\n", "\n  ", "\n\u{3000}", " ", "\r\n\t", "  "] {
            let text = format!("前の段落の終わり{between}次の段落の始まり");
            let (found, hits) = search_now(&text, "終わり 次の段落", 10);
            assert_eq!(found, 1, "{between:?}");
            assert_eq!(hits[0].matched, format!("終わり{between}次の段落"));
            assert_eq!(hits[0].before, "前の段落の");
            assert_eq!(hits[0].after, "の始まり");
        }
        // 問い合わせの空白は、本文の空白の種類を問わず、連なりのどれにも当たる
        for query in ["a b", "a\nb", "a\n\u{3000}b", "a   b", "a\t\tb"] {
            let (found, _) = search_now("x a \n\u{3000} b y a b", query, 10);
            assert_eq!(found, 2, "{query:?}");
        }
        // 空白の無い本文には当たらない (問い合わせの空白は 1 文字以上)
        assert_eq!(search_now("前の終わり次の段落", "終わり 次", 10).0, 0);
        // 空白でない文字 (&nbsp; など) は連なりに入らない
        assert_eq!(search_now("a\u{a0}b", "a b", 10).0, 0);
        // 前後の空白は問い合わせに含めない。連なりの途中で終わる当たり方は無い
        assert_eq!(search_now("ab  cd", " ab  ", 10).1[0].matched, "ab");
        let (found, hits) = search_now("a  b  c", "a b", 10);
        assert_eq!((found, hits[0].matched.as_str()), (1, "a  b"));
        // 重ならずに数える
        assert_eq!(search_now("a b a b", "a b", 10).0, 2);
        assert_eq!(search_now("a b b", "b b", 10).0, 1);
    }

    #[test]
    fn spaces_in_a_query_are_one_space_and_the_trimmed_ends_are_dropped() {
        assert_eq!(
            prepare_query(" a \n\u{3000} b "),
            Some(vec!['a', SPACE, 'b'])
        );
        assert_eq!(prepare_query("A\tB"), Some(vec!['a', SPACE, 'b']));
        assert_eq!(prepare_query("\n\u{3000}"), None);
    }

    #[test]
    fn prefix_skipping_is_equivalent_to_full_unicode_folding() {
        // 先頭一致の高速化で仮定している Unicode の性質を全符号点で確かめる
        for c in '\0'..=char::MAX {
            let folded = fold(c);
            if ('\u{3001}'..='\u{9fff}').contains(&folded)
                || (folded.is_ascii() && !folded.is_ascii_alphabetic() && folded != SPACE)
            {
                assert_eq!(
                    c, folded,
                    "非同一文字 {c:?} が {folded:?} に畳まれるため完全一致スキップできない"
                );
            }
            if c.is_ascii() && folded.is_ascii_lowercase() {
                assert!((c as u8).eq_ignore_ascii_case(&(folded as u8)), "{c:?}");
            }
        }
        // Kelvin 記号 (U+212A) は ASCII ではないが 'k' に畳まれるので取りこぼさない
        let (found, hits) = search_now("300\u{212a} and k and K", "k", 10);
        assert_eq!(found, 3);
        assert_eq!(hits[0].matched, "\u{212a}");
        assert_eq!(hits[1].matched, "k");
        assert_eq!(hits[2].matched, "K");
    }
}
