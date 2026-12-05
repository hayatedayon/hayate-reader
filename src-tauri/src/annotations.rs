// 本ごとに付けた印と書いたもの。しおりと、しおりに付けたメモ、マーカーを引いた箇所。
//
// 以前は読書位置のファイルの中に入れていた。読書位置のファイルは、いちばん前に
// 読んだ本から落として小さく保つので、本のしおりとメモも一緒に消えていた。人が書いたものが、
// その間にほかの本を読んだせいで消えてはいけない。そこで印は読書位置とは別に持ち、場所を
// 空けるために何かを落とすことはしない。
//
//   - 印が 1 つも残っていない本も、記録は残す
//   - 本の記録を上限より大きくする保存は断り、黙って何かを失う代わりに、
//     リーダーがそう知らせる
//   - 本のファイルが移ると、記録もついていく (book_record.rs)
//
// 本ごとに、読書位置の隣の `annotations/` フォルダに自分のファイルを持つ。名前は本の
// パスから決める (`<鍵の FNV-1a 64>.json`、`file_names`)。ある本にマーカーを引いても、
// 書き換えるのはその本の印だけで、印のある本がいくつあっても変わらない。フォルダの小さな
// `index.json` には、各ファイルがどのパス・識別子・指紋の本のものかを書く。すべての
// ファイルを開かずに、移動した本の記録を見つけるためのもの。索引はファイルの要約でしかなく、
// 両者が食い違えば (2 つの書き込みの間で保存が途切れたとき)、そのたびにファイルに合わせ直す。
//
// 読書位置と同じく、このファイルを書くのはリーダーで、Hayate Library は読むだけ (本の詳細に
// 印を並べるため)。Library 側でこの形式を読むのは、向こうの src-tauri/src/annotations.rs。
// ここでフィールドやファイルの名前を変えることは、両方を変えることになる。
//
// 記録は、同じ本のほかの記録 (ほかの端末が持っているものなど) と合わせられるように作る
// (`merge`)。どの印も最後に変えた日時を持ち、外した印は id と日時を残す (`deleted`)。これが
// 無いと、2 つの記録を合わせるときに、片方が最初から持っていなかった印と、
// 片方から外した印の区別がつかず、外したものが戻ってくる。保存もこの合わせ方で行う。
// リーダーが送ったものとディスクにあるものを合わせるので、開いている本が
// 知らないうちにほかの経路でファイルに届いた印も失われない。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::book_record::{self, BookId, Record};
use crate::clock::Limit;
use crate::epub::types::{clean_creators, Creator};
use crate::reading_state::entry_key;
use crate::shared_file::{self, clamp_fraction, clamp_prose, clamp_text, ReadError};

/// 本ごとのファイルのフォルダ。読書位置の隣に置く
const DIR_NAME: &str = "annotations";
const INDEX_FILE_NAME: &str = "index.json";
/// これより大きい本のファイルは読まず、これより大きくする保存は断る。
/// どれだけ読んでもここまでは届かない (印が 1,000 個ある本でも数百 KB)。Hayate Library も
/// 同じ上限で読む
pub const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// 索引は本 1 冊につき数百バイト
const MAX_INDEX_BYTES: u64 = 64 * 1024 * 1024;
/// 本のファイルが取りうる名前。2 つのパスの 64 ビットのハッシュが同じになることはまず無いが、
/// 起きたときは 2 つ目が `<hash>-1.json` をとる
const MAX_SLOTS: usize = 8;
/// 本 1 冊のしおりの数。src/reader/bookmarks.ts の MAX_BOOKMARKS と揃える
pub const MAX_BOOKMARKS: usize = 1000;
/// 本 1 冊のマーカーの数。src/reader/highlights.ts の MAX_HIGHLIGHTS と揃える
pub const MAX_HIGHLIGHTS: usize = 2000;
/// メモの長さの上限 (文字数)。src/reader/bookmarks.ts の MAX_NOTE_LENGTH と揃える
pub const MAX_NOTE_CHARS: usize = 2000;
/// 本の記録が覚えておく、外した印の数 (`DeletedMark`)。誰が外すよりもずっと多い。
/// 超えたら外したのがいちばん前のものから落とすが、それが効くのは、その間ずっと
/// 合わせていない記録だけ
pub const MAX_DELETED: usize = 5000;
/// 画面から来るほかのすべての文字列の長さの上限
const MAX_TEXT_CHARS: usize = 2000;
/// id と日時の長さの上限
const MAX_STAMP_CHARS: usize = 64;
/// 形を変えたら (欄を足すだけでも) 上げる。本の記録と索引で共通。これより新しい版のファイルは、
/// このビルドは読まず、書き直さない (shared_file.rs)
const FORMAT_VERSION: u32 = 2;
/// マーカーに使える色。ほかの値は最初の色として読む
pub const HIGHLIGHT_COLORS: [&str; 4] = ["yellow", "green", "blue", "pink"];

/// 保存は 1 つずつ。保存は索引を読み、変え、書き戻すことがあり、2 つが同時に行うと片方の
/// 変更が失われる。
static SAVE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub chapter_index: usize,
    pub page_in_chapter: usize,
    /// 章の中のどこにある印か (0..=1)。ページ番号と違い、フォントやウィンドウの大きさを
    /// 変えても変わらない (chapterPosition.ts)。分からないときは無い
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_progress: Option<f64>,
    /// 印を付けたページが始まる、章の本文の何文字目か。ルビの読みは数えない
    /// (textPosition.ts)。どのレイアウトでも同じページを見つけられる。上の割合は
    /// 近くまでしか戻れない
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_text_offset: Option<usize>,
    /// 目次に見出しがあればその見出し。無ければ空
    pub label: String,
    /// 印を付けたページの書き出し (読み取れたとき)。見出しだけでは 2 つの印を
    /// 見分けられないことがあるので (古い小説は節に番号しか付けない)、ページにあった言葉も
    /// 隣に残す
    pub excerpt: String,
    /// 表示用。印を付けたときの、本全体での何ページ目か (1 から)。分からなければ 0。
    /// そのときの位置スライダーの表示なので文字サイズで変わる。移動に使うのは上の位置
    pub page: usize,
    /// 表示用。本の中のどのあたりか (0..=1)
    pub progress: f64,
    pub created_at: String,
    /// RFC 3339。印を付けたか、最後に変えた (メモを書いたなど) 日時。同じ印の 2 つの
    /// 記録のどちらを残すかを決める (`merge`)。見出しを付け直しても変えない。見出しは
    /// 本から読み直すものなので
    pub updated_at: String,
    /// その場所について書いたこと。メモのある印がメモになる。ほかの文字列と違って改行を残す。
    /// 空なら書かない
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
}

/// マーカーを引いた箇所。章の本文の文字の範囲で持つ。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Highlight {
    pub id: String,
    pub chapter_index: usize,
    /// マーカーの最初の文字と、最後の文字の次。textPosition.ts と同じ数え方 (ルビの読みは
    /// 数えない)
    pub start: usize,
    pub end: usize,
    /// 章のどのあたりから始まるか (0..=1)。文字が見つからないとき (本文が変わった章) に
    /// 向かう先
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_progress: Option<f64>,
    /// マーカーを引いた言葉。一覧と書き出しのため
    pub text: String,
    /// 目次に見出しがあればその見出し。無ければ空
    pub label: String,
    pub color: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// 表示用。しおりと同じ
    pub page: usize,
    pub progress: f64,
    pub created_at: String,
    /// 付けたか、最後に変えた日時。しおりと同じ
    pub updated_at: String,
}

/// 外したしおりかマーカーと、外した日時。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DeletedMark {
    pub id: String,
    /// RFC 3339
    pub deleted_at: String,
}

/// 本 1 冊の印と、その本をもう一度見つけるための本の情報。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BookAnnotations {
    /// ファイルの版 (`FORMAT_VERSION`)。ディスクに書くときに付ける (`save`)。同期のフォルダの
    /// 記録に入れるときは 0 にして、書かない (版はその記録の `version`)
    #[serde(skip_serializing_if = "is_zero")]
    pub version: u32,
    pub path: String,
    pub identifier: String,
    pub fingerprint: String,
    pub title: String,
    pub author: String,
    /// 表示用の著者の一覧 (`BookState::authors` と同じ)
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<Creator>,
    /// RFC 3339。印を最後に変えた日時
    pub updated_at: String,
    pub bookmarks: Vec<Bookmark>,
    pub highlights: Vec<Highlight>,
    /// 外した印。外した後に変えた印は、それでも残す (`merge`)
    pub deleted: Vec<DeletedMark>,
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

impl Record for BookAnnotations {
    fn path(&self) -> &str {
        &self.path
    }
    fn identifier(&self) -> &str {
        &self.identifier
    }
    fn fingerprint(&self) -> &str {
        &self.fingerprint
    }
}

/// 本のファイルについて索引が知っていること。印を読まずに、移動した本を
/// 見分けられるだけのもの (book_record.rs)。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct IndexEntry {
    /// フォルダの中のファイル名。例: `0123456789abcdef.json`
    file: String,
    path: String,
    identifier: String,
    fingerprint: String,
}

impl IndexEntry {
    fn of(file: String, entry: &BookAnnotations) -> Self {
        Self {
            file,
            path: entry.path.clone(),
            identifier: entry.identifier.clone(),
            fingerprint: entry.fingerprint.clone(),
        }
    }
}

impl Record for IndexEntry {
    fn path(&self) -> &str {
        &self.path
    }
    fn identifier(&self) -> &str {
        &self.identifier
    }
    fn fingerprint(&self) -> &str {
        &self.fingerprint
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Index {
    version: u32,
    /// 鍵は本の正規化したパス。読書位置と同じ
    books: BTreeMap<String, IndexEntry>,
}

/// 印を保存できなかった理由
#[derive(Debug)]
pub enum SaveError {
    Io(std::io::Error),
    /// 本の記録が MAX_FILE_BYTES を超える。何も書いていない
    Full,
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(err) => write!(f, "{err}"),
            Self::Full => write!(f, "a book's marks would exceed {MAX_FILE_BYTES} bytes"),
        }
    }
}

impl From<std::io::Error> for SaveError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

fn books_dir(dir: &Path) -> PathBuf {
    dir.join(DIR_NAME)
}

/// `key` に保存した本のファイルが取りうる名前を、試す順に返す。Hayate Library も
/// 同じやり方で求める。
fn file_names(key: &str) -> impl Iterator<Item = String> {
    let hash = crate::fingerprint::hash_hex(key.as_bytes());
    (0..MAX_SLOTS).map(move |slot| match slot {
        0 => format!("{hash}.json"),
        _ => format!("{hash}-{slot}.json"),
    })
}

/// `name` が本のファイルか。索引や、壊れていて退避したファイル、書きかけの
/// 一時ファイルではないか。
fn is_book_file(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".json") else {
        return false;
    };
    let (hash, slot) = stem.split_once('-').unwrap_or((stem, "0"));
    hash.len() == 16
        && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && !slot.is_empty()
        && slot.bytes().all(|b| b.is_ascii_digit())
}

/// 記録が `key` に保存したものか。鍵はリンクを解いたパスで、記録は本を開いたときのパスを
/// 持つ。
fn is_record_of(record: &BookAnnotations, key: &str) -> bool {
    record.path == key || entry_key(&record.path) == key
}

fn read_book(file: &Path) -> Result<Option<BookAnnotations>, ReadError> {
    shared_file::read_versioned(file, MAX_FILE_BYTES, FORMAT_VERSION)
}

/// `key` に保存した記録。読めるものがあれば。
fn find_record(books: &Path, key: &str) -> Option<BookAnnotations> {
    file_names(key)
        .filter_map(|name| read_book(&books.join(name)).ok().flatten())
        .find(|record| is_record_of(record, key))
}

/// `key` に保存する本の記録の行き先
enum Slot {
    /// すでにファイルがあり、この名前
    Taken(String, Box<BookAnnotations>),
    /// まだ無く、この名前が空いている最初の名前
    Free(String),
}

fn find_slot(books: &Path, key: &str) -> std::io::Result<Slot> {
    let mut free = None;
    for name in file_names(key) {
        // 今読めないファイルは上書きせず、保存を失敗させる。解析できないファイルは先に
        // 退避する
        match shared_file::read_versioned_for_update::<Option<BookAnnotations>>(
            &books.join(&name),
            MAX_FILE_BYTES,
            FORMAT_VERSION,
        )? {
            Some(record) if is_record_of(&record, key) => {
                return Ok(Slot::Taken(name, Box::new(record)))
            }
            Some(_) => {}
            None => {
                free.get_or_insert(name);
            }
        }
    }
    free.map(Slot::Free)
        .ok_or_else(|| std::io::Error::other("no file name left for this book"))
}

/// 索引をフォルダのファイルに合わせる。載っていないファイルは読んで足し、ファイルが
/// 無くなった項目は落とす。何か変わったか (書き戻す価値があるか) を返す。
fn reconcile(books: &Path, index: &mut Index) -> bool {
    let Ok(entries) = fs::read_dir(books) else {
        return false;
    };
    let names: BTreeSet<String> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_book_file(name))
        .collect();
    let before = index.books.len();
    index.books.retain(|_, entry| names.contains(&entry.file));
    let mut changed = index.books.len() != before;

    let listed: BTreeSet<String> = index.books.values().map(|e| e.file.clone()).collect();
    for name in names.difference(&listed) {
        if let Ok(Some(record)) = read_book(&books.join(name)) {
            index.books.insert(
                entry_key(&record.path),
                IndexEntry::of(name.clone(), &record),
            );
            changed = true;
        }
    }
    changed
}

/// 本を探すための索引。読めたものをファイルに合わせるが、書き戻さない。
fn read_index(books: &Path) -> Index {
    let mut index: Index = shared_file::read_versioned(
        &books.join(INDEX_FILE_NAME),
        MAX_INDEX_BYTES,
        FORMAT_VERSION,
    )
    .unwrap_or_default();
    reconcile(books, &mut index);
    index
}

/// 変えるために読んだ索引と、すでに書き戻しが要るか。
fn read_index_for_update(books: &Path) -> std::io::Result<(Index, bool)> {
    let mut index: Index = shared_file::read_versioned_for_update(
        &books.join(INDEX_FILE_NAME),
        MAX_INDEX_BYTES,
        FORMAT_VERSION,
    )?;
    let changed = reconcile(books, &mut index);
    Ok((index, changed))
}

fn write_index(books: &Path, index: &mut Index) -> std::io::Result<()> {
    index.version = FORMAT_VERSION;
    shared_file::write_json_compact_within(&books.join(INDEX_FILE_NAME), &*index, u64::MAX)
        .map_err(shared_file::WriteError::into_io)
}

/// 書き出す形の本の記録。人が目で読むものではないので詰めて書く。印の多い記録を整形すると 2
/// 倍近くになる。
#[cfg(test)]
fn encode(entry: &BookAnnotations, max_bytes: u64) -> Result<Vec<u8>, SaveError> {
    let data = serde_json::to_vec(entry).map_err(std::io::Error::other)?;
    if data.len() as u64 > max_bytes {
        return Err(SaveError::Full);
    }
    Ok(data)
}

fn write_book(books: &Path, name: &str, entry: &BookAnnotations) -> Result<(), SaveError> {
    shared_file::write_json_compact_within(&books.join(name), entry, MAX_FILE_BYTES).map_err(
        |err| match err {
            shared_file::WriteError::LimitExceeded => SaveError::Full,
            shared_file::WriteError::Io(err) => SaveError::Io(err),
        },
    )
}

/// 本の印。記録が無ければ None。本のパスか、移動する前のパスで探す。
pub fn load(
    dir: &Path,
    path: &str,
    identifier: &str,
    fingerprint: &str,
) -> Option<BookAnnotations> {
    let books = books_dir(dir);
    let key = entry_key(path);
    if let Some(found) = find_record(&books, &key) {
        return Some(sanitize(found));
    }
    let book = BookId {
        key: &key,
        identifier,
        fingerprint,
    };
    let index = read_index(&books);
    let moved = book_record::find_moved(&index.books, &book)?;
    let file = books.join(&index.books[moved.key].file);
    read_book(&file).ok().flatten().map(sanitize)
}

/// 本の印を記録する。呼び出し側は持っているすべての印と外したすべての印を送り、本の
/// ファイルにあるものと合わせる (`merge`)。ファイルが移動した本は、古い記録の場所を引き継ぐ。
///
/// ファイルにある印のうち、日時が今 + 24 時間より先のもの (前に時計が狂っていたときに付けた
/// 印など) は、消さずに、日時を今として合わせ、今の日時で書き直す (`clamped`)。そうしないと、
/// その後の変更 (`stampAfter` が今の日時を付ける) が、ファイルの先の日時に負け続ける。呼び出し
/// 側が同じ印を送っていれば (その印を直した変更を含む)、送られた方を使う。
pub fn save(dir: &Path, entry: BookAnnotations) -> Result<(), SaveError> {
    save_within(dir, entry, &Limit::now())
}

/// [`save`] の、先すぎる日時の限度を決められる版
pub(crate) fn save_within(
    dir: &Path,
    entry: BookAnnotations,
    limit: &Limit,
) -> Result<(), SaveError> {
    let entry = sanitize(entry);
    if entry.path.is_empty() {
        return Ok(());
    }
    let _one_at_a_time = SAVE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let books = books_dir(dir);
    let key = entry_key(&entry.path);
    let (name, stored) = match find_slot(&books, &key)? {
        Slot::Taken(name, stored) => (name, Some(*stored)),
        Slot::Free(name) => (name, None),
    };
    let mut entry = match &stored {
        Some(stored) => {
            let stored = superseded(sanitize(stored.clone()), &entry, limit);
            clamped(sanitize(merge(clamped(stored, limit), entry)), limit)
        }
        None => clamped(entry, limit),
    };
    entry.version = FORMAT_VERSION;

    // ふだんの保存 (すでにファイルのある本に印を足す。本の場所は同じ) は、そのファイル
    // 1 つを書き、索引には触らない
    let same_book = stored.as_ref().is_some_and(|stored| {
        stored.path == entry.path
            && stored.identifier == entry.identifier
            && stored.fingerprint == entry.fingerprint
    });
    if same_book {
        return write_book(&books, &name, &entry);
    }

    let (mut index, mut changed) = read_index_for_update(&books)?;
    // 移動した本。本が去った場所に残った記録はこの本の履歴 (リーダーはそこから開いた) なの
    // で、消す
    let moved_away = match stored {
        Some(_) => None,
        None => {
            let book = BookId {
                key: &key,
                identifier: &entry.identifier,
                fingerprint: &entry.fingerprint,
            };
            book_record::find_moved(&index.books, &book)
                .filter(|moved| moved.gone)
                .map(|moved| moved.key.to_string())
        }
    };
    write_book(&books, &name, &entry)?;
    if let Some(old) = moved_away.and_then(|old| index.books.remove(&old)) {
        if old.file != name {
            let _ = fs::remove_file(books.join(&old.file));
        }
        changed = true;
    }
    let listed = IndexEntry::of(name, &entry);
    if index.books.get(&key) != Some(&listed) {
        index.books.insert(key, listed);
        changed = true;
    }
    if changed {
        write_index(&books, &mut index)?;
    }
    Ok(())
}

/// ほかの端末の記録を、1 台ずつ合わせていく (`merge`)。端末の記録は 1 台分ずつ受け取って
/// すぐ手放し、覚えるのは合わせた結果と、この端末の記録だけ。端末の数にも、全部の記録の
/// 大きさの合計にも依らない (合わせる規則はどの順でも同じ結果になる)。
pub struct RemoteMerge<'a> {
    dir: &'a Path,
    local: Option<BookAnnotations>,
    merged: BookAnnotations,
    limit: &'a Limit,
    any: bool,
}

impl<'a> RemoteMerge<'a> {
    /// `book` の、この端末の印を読む。`title` と `author` は、ここにまだ記録の無い本の名前にする。
    /// この端末の印のうち日時が先すぎるものは、消さずに、日時を今として扱う (`clamped`。
    /// ほかの端末の記録の使える変更が、それに負けられるように)
    pub fn begin(dir: &'a Path, book: &RemoteBook, limit: &'a Limit) -> Self {
        let local = load(dir, book.path, book.identifier, book.fingerprint);
        let mut merged = local.clone().unwrap_or_else(|| BookAnnotations {
            identifier: book.identifier.to_string(),
            title: book.title.to_string(),
            author: book.author.to_string(),
            authors: book.authors.to_vec(),
            ..BookAnnotations::default()
        });
        // 本が前にあった場所で見つけた記録は、今の場所に置く
        merged.path = book.path.to_string();
        merged.fingerprint = book.fingerprint.to_string();
        Self {
            dir,
            local,
            merged: clamped(merged, limit),
            limit,
            any: false,
        }
    }

    /// 1 台の端末の記録を合わせる (複製せず、受け取ったものをそのまま使う)
    pub fn add(&mut self, remote: BookAnnotations) {
        let remote = without_future(sanitize(remote), self.limit);
        self.merged = merge(remote, std::mem::take(&mut self.merged));
        self.any = true;
    }

    /// 合わせた結果を保存する。何か変わったかを返す。端末の記録を 1 つも加えていなければ、何もしない
    pub fn finish(self) -> Result<bool, SaveError> {
        if !self.any {
            return Ok(false);
        }
        let merged = sanitize(self.merged);
        let unchanged = match &self.local {
            Some(local) => *local == merged,
            None => {
                merged.bookmarks.is_empty()
                    && merged.highlights.is_empty()
                    && merged.deleted.is_empty()
            }
        };
        if unchanged {
            return Ok(false);
        }
        save_within(self.dir, merged, self.limit)?;
        Ok(true)
    }
}

/// この端末の印のうち、日時が `limit` より先のものの日時を、今に直す (しおり・マーカーの
/// `updatedAt`、外した印の `deletedAt`、記録全体の `updatedAt`)。印は消さない (`clock.rs`)
pub fn clamped(mut entry: BookAnnotations, limit: &Limit) -> BookAnnotations {
    for mark in &mut entry.bookmarks {
        limit.clamp(&mut mark.updated_at);
    }
    for mark in &mut entry.highlights {
        limit.clamp(&mut mark.updated_at);
    }
    for gone in &mut entry.deleted {
        limit.clamp(&mut gone.deleted_at);
    }
    limit.clamp(&mut entry.updated_at);
    entry
}

/// `stored` (この端末のファイルの記録) の印のうち、日時が先すぎて、しかも `entry` (呼び出し側が
/// 送ってきた、この端末の今の印) に同じ `id` のものがあるものを除く。送られた印が最新の状態で、
/// 今として扱う先すぎる日時に、その直前の変更が負けないようにする
fn superseded(
    mut stored: BookAnnotations,
    entry: &BookAnnotations,
    limit: &Limit,
) -> BookAnnotations {
    let sent: HashSet<&str> = entry
        .bookmarks
        .iter()
        .map(|mark| mark.id.as_str())
        .chain(entry.highlights.iter().map(|mark| mark.id.as_str()))
        .chain(entry.deleted.iter().map(|gone| gone.id.as_str()))
        .collect();
    stored
        .bookmarks
        .retain(|mark| !(limit.is_future(&mark.updated_at) && sent.contains(mark.id.as_str())));
    stored
        .highlights
        .retain(|mark| !(limit.is_future(&mark.updated_at) && sent.contains(mark.id.as_str())));
    stored
        .deleted
        .retain(|gone| !(limit.is_future(&gone.deleted_at) && sent.contains(gone.id.as_str())));
    stored
}

/// 印のうち、日時が `limit` より先のものを除く (しおり・マーカーの `updatedAt`、外した印の
/// `deletedAt`、記録全体の `updatedAt`)。ほかの端末の記録の先すぎる日時は、合わせるときに無い
/// ものとして扱う (`clock.rs`)。その端末の時計が戻れば、その印は次の取り込みで普通に使われる
pub fn without_future(mut entry: BookAnnotations, limit: &Limit) -> BookAnnotations {
    entry
        .bookmarks
        .retain(|mark| !limit.is_future(&mark.updated_at));
    entry
        .highlights
        .retain(|mark| !limit.is_future(&mark.updated_at));
    entry
        .deleted
        .retain(|gone| !limit.is_future(&gone.deleted_at));
    if limit.is_future(&entry.updated_at) {
        entry.updated_at.clear();
    }
    entry
}

/// 印を新しくする本 (`RemoteMerge::begin`)
pub struct RemoteBook<'a> {
    pub path: &'a str,
    pub identifier: &'a str,
    pub fingerprint: &'a str,
    pub title: &'a str,
    pub author: &'a str,
    pub authors: &'a [Creator],
}

/// 印の記録があるすべての本の、パス・識別子・指紋。
pub fn recorded(dir: &Path) -> Vec<(String, String, String)> {
    read_index(&books_dir(dir))
        .books
        .into_values()
        .map(|entry| (entry.path, entry.identifier, entry.fingerprint))
        .collect()
}

/// 同じ本の 2 つの記録を合わせる。どちらかが持つすべての印を集め、両方にあれば
/// 新しい方をとり、最後に変えた後で外した印を除く。両方に同じ時刻に変えた印があれば
/// `incoming` の方を残す。見出しを付け直した印 (日時は変えない) が新しい見出しになるように。
/// 本そのもの (パス・題名など) は `incoming` のもの。
///
/// 印は `incoming` の順に並べ、その後に `base` にだけあったものを続ける。本を開いたとき、
/// リーダーが読む順に並べ直す。
pub fn merge(base: BookAnnotations, incoming: BookAnnotations) -> BookAnnotations {
    let mut deleted: BTreeMap<String, String> = BTreeMap::new();
    for gone in base.deleted.into_iter().chain(incoming.deleted) {
        let at = deleted.entry(gone.id).or_default();
        if gone.deleted_at > *at {
            *at = gone.deleted_at;
        }
    }
    let bookmarks = merge_marks(base.bookmarks, incoming.bookmarks, &deleted);
    let highlights = merge_marks(base.highlights, incoming.highlights, &deleted);
    let updated_at = base.updated_at.max(incoming.updated_at);
    BookAnnotations {
        updated_at,
        bookmarks,
        highlights,
        deleted: deleted
            .into_iter()
            .map(|(id, deleted_at)| DeletedMark { id, deleted_at })
            .collect(),
        ..incoming
    }
}

/// 合わせるうえでの、しおりかマーカー
trait Mark {
    fn id(&self) -> &str;
    fn updated_at(&self) -> &str;
}

impl Mark for Bookmark {
    fn id(&self) -> &str {
        &self.id
    }
    fn updated_at(&self) -> &str {
        &self.updated_at
    }
}

impl Mark for Highlight {
    fn id(&self) -> &str {
        &self.id
    }
    fn updated_at(&self) -> &str {
        &self.updated_at
    }
}

fn merge_marks<T: Mark>(
    base: Vec<T>,
    incoming: Vec<T>,
    deleted: &BTreeMap<String, String>,
) -> Vec<T> {
    let mut base: Vec<Option<T>> = base.into_iter().map(Some).collect();
    let at: HashMap<String, usize> = base
        .iter()
        .enumerate()
        .filter_map(|(i, mark)| Some((mark.as_ref()?.id().to_string(), i)))
        .collect();
    let mut merged: Vec<T> = incoming
        .into_iter()
        .map(
            |mark| match at.get(mark.id()).and_then(|&i| base[i].take()) {
                Some(other) if other.updated_at() > mark.updated_at() => other,
                _ => mark,
            },
        )
        .collect();
    merged.extend(base.into_iter().flatten());
    // 手で編集した記録は同じ印を 2 回書いていることがある。残すのは最初の方
    let mut seen = HashSet::new();
    merged.retain(|mark| {
        seen.insert(mark.id().to_string())
            && deleted
                .get(mark.id())
                .is_none_or(|deleted_at| mark.updated_at() > deleted_at.as_str())
    });
    merged
}

/// このファイルに届く値は画面から来て、ファイルはほかのアプリも読む。そのため長さと範囲は
/// 信用せず、ここで押さえる。数が 1 つ多いからといって何かを落とすことはしない。画面も
/// 同じ上限を守っていて、超えるのは手で編集したファイルだけ。
pub(crate) fn sanitize(mut entry: BookAnnotations) -> BookAnnotations {
    entry.path = clamp_text(entry.path, MAX_TEXT_CHARS);
    entry.identifier = clamp_text(entry.identifier, MAX_TEXT_CHARS);
    if !crate::fingerprint::is_valid(&entry.fingerprint) {
        entry.fingerprint.clear();
    }
    entry.title = clamp_text(entry.title, MAX_TEXT_CHARS);
    entry.author = clamp_text(entry.author, MAX_TEXT_CHARS);
    entry.authors = clean_creators(entry.authors);
    entry.updated_at = clamp_text(entry.updated_at, MAX_STAMP_CHARS);
    entry.deleted = sanitize_deleted(entry.deleted);
    entry.bookmarks.truncate(MAX_BOOKMARKS);
    entry.bookmarks = entry.bookmarks.into_iter().map(sanitize_bookmark).collect();
    entry.highlights.truncate(MAX_HIGHLIGHTS);
    entry.highlights = entry
        .highlights
        .into_iter()
        .filter(|highlight| highlight.end > highlight.start)
        .map(sanitize_highlight)
        .collect();
    entry
}

/// 外した印。id ごとに 1 つ (いちばん新しいもの) で、MAX_DELETED 個まで。
/// 超えたら外したのがいちばん前のものから落とす。
fn sanitize_deleted(deleted: Vec<DeletedMark>) -> Vec<DeletedMark> {
    let mut latest: BTreeMap<String, String> = BTreeMap::new();
    for gone in deleted {
        let id = clamp_text(gone.id, MAX_STAMP_CHARS);
        if id.is_empty() {
            continue;
        }
        let deleted_at = clamp_text(gone.deleted_at, MAX_STAMP_CHARS);
        let at = latest.entry(id).or_default();
        if deleted_at > *at {
            *at = deleted_at;
        }
    }
    let mut deleted: Vec<DeletedMark> = latest
        .into_iter()
        .map(|(id, deleted_at)| DeletedMark { id, deleted_at })
        .collect();
    if deleted.len() > MAX_DELETED {
        deleted.sort_by(|a, b| {
            b.deleted_at
                .cmp(&a.deleted_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        deleted.truncate(MAX_DELETED);
        deleted.sort_by(|a, b| a.id.cmp(&b.id));
    }
    deleted
}

fn sanitize_bookmark(mut bookmark: Bookmark) -> Bookmark {
    bookmark.id = clamp_text(bookmark.id, MAX_STAMP_CHARS);
    bookmark.label = clamp_text(bookmark.label, MAX_TEXT_CHARS);
    bookmark.excerpt = clamp_text(bookmark.excerpt, MAX_TEXT_CHARS);
    bookmark.created_at = clamp_text(bookmark.created_at, MAX_STAMP_CHARS);
    bookmark.updated_at = clamp_text(bookmark.updated_at, MAX_STAMP_CHARS);
    bookmark.note = clamp_prose(bookmark.note, MAX_NOTE_CHARS);
    bookmark.progress = clamp_fraction(bookmark.progress);
    bookmark.chapter_progress = bookmark.chapter_progress.map(clamp_fraction);
    bookmark
}

fn sanitize_highlight(mut highlight: Highlight) -> Highlight {
    highlight.id = clamp_text(highlight.id, MAX_STAMP_CHARS);
    highlight.text = clamp_prose(highlight.text, MAX_TEXT_CHARS);
    highlight.label = clamp_text(highlight.label, MAX_TEXT_CHARS);
    if !HIGHLIGHT_COLORS.contains(&highlight.color.as_str()) {
        highlight.color = HIGHLIGHT_COLORS[0].to_string();
    }
    highlight.note = clamp_prose(highlight.note, MAX_NOTE_CHARS);
    highlight.created_at = clamp_text(highlight.created_at, MAX_STAMP_CHARS);
    highlight.updated_at = clamp_text(highlight.updated_at, MAX_STAMP_CHARS);
    highlight.progress = clamp_fraction(highlight.progress);
    highlight.chapter_progress = highlight.chapter_progress.map(clamp_fraction);
    highlight
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn marks(path: &str, fingerprint: &str) -> BookAnnotations {
        BookAnnotations {
            path: path.to_string(),
            fingerprint: fingerprint.to_string(),
            title: "Book".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            bookmarks: vec![Bookmark {
                id: "bm-1".into(),
                note: "メモ".into(),
                ..Bookmark::default()
            }],
            highlights: vec![Highlight {
                id: "hl-1".into(),
                start: 3,
                end: 9,
                text: "吾輩は猫である".into(),
                color: "green".into(),
                ..Highlight::default()
            }],
            ..BookAnnotations::default()
        }
    }

    const FP_A: &str = "v1:2:00000000000000aa";

    /// 本ごとのフォルダのファイル名
    fn files(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(books_dir(dir))
            .map(|entries| {
                entries
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    fn index_of(dir: &Path) -> Index {
        shared_file::read_json(&books_dir(dir).join(INDEX_FILE_NAME), MAX_INDEX_BYTES).unwrap()
    }

    #[test]
    fn saves_and_reads_back_the_marks_of_a_book() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), marks("/books/a.epub", FP_A)).unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.bookmarks[0].note, "メモ");
        assert_eq!(loaded.highlights[0].text, "吾輩は猫である");
        assert_eq!(loaded.highlights[0].color, "green");
        assert!(load(dir.path(), "/books/b.epub", "", "").is_none());
    }

    #[test]
    fn each_book_has_a_file_of_its_own_named_after_its_path() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), marks("/books/a.epub", FP_A)).unwrap();
        save(dir.path(), marks("/books/b.epub", "")).unwrap();

        let a = format!("{}.json", crate::fingerprint::hash_hex(b"/books/a.epub"));
        let b = format!("{}.json", crate::fingerprint::hash_hex(b"/books/b.epub"));
        let mut expected = vec![a.clone(), b, INDEX_FILE_NAME.to_string()];
        expected.sort();
        assert_eq!(files(dir.path()), expected);

        // ある本に印を足しても、書き換えるのはその本のファイルだけ
        let before = fs::read(books_dir(dir.path()).join(INDEX_FILE_NAME)).unwrap();
        let mut more = marks("/books/a.epub", FP_A);
        more.bookmarks[0].note = "書き足した".into();
        save(dir.path(), more).unwrap();
        let raw = fs::read_to_string(books_dir(dir.path()).join(&a)).unwrap();
        assert!(raw.contains("書き足した") && !raw.contains('\n'), "{raw}");
        assert_eq!(
            fs::read(books_dir(dir.path()).join(INDEX_FILE_NAME)).unwrap(),
            before
        );
        assert_eq!(index_of(dir.path()).books["/books/a.epub"].file, a);
    }

    #[test]
    fn nothing_is_dropped_to_make_room_for_other_books() {
        let dir = tempfile::tempdir().unwrap();
        // 読書位置が覚えておくよりずっと多い本
        for i in 0..600 {
            save(dir.path(), marks(&format!("/books/{i}.epub"), "")).unwrap();
        }
        assert!(load(dir.path(), "/books/0.epub", "", "").is_some());
        assert!(load(dir.path(), "/books/599.epub", "", "").is_some());
        assert_eq!(index_of(dir.path()).books.len(), 600);
    }

    #[test]
    fn marks_follow_a_book_that_moved() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), marks("/old/a.epub", FP_A)).unwrap();

        let loaded = load(dir.path(), "/new/a.epub", "", FP_A).unwrap();
        assert_eq!(loaded.bookmarks.len(), 1);

        // 新しい場所に保存したら、古い場所にはもう記録が無い
        let mut moved = loaded;
        moved.path = "/new/a.epub".into();
        save(dir.path(), moved).unwrap();
        let old = format!("{}.json", crate::fingerprint::hash_hex(b"/old/a.epub"));
        assert!(!files(dir.path()).contains(&old));
        let index = index_of(dir.path());
        assert_eq!(index.books.keys().collect::<Vec<_>>(), ["/new/a.epub"]);
        assert!(load(dir.path(), "/new/a.epub", "", "").is_some());
    }

    #[test]
    fn a_moved_book_is_found_even_when_the_index_is_lost() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), marks("/old/a.epub", FP_A)).unwrap();
        fs::remove_file(books_dir(dir.path()).join(INDEX_FILE_NAME)).unwrap();

        assert!(load(dir.path(), "/new/a.epub", "", FP_A).is_some());
        // 次に索引に触れる保存が、索引をまるごと書き直す
        save(dir.path(), marks("/books/b.epub", "")).unwrap();
        assert_eq!(index_of(dir.path()).books.len(), 2);
    }

    #[test]
    fn a_path_whose_name_is_taken_uses_the_next_one() {
        let dir = tempfile::tempdir().unwrap();
        // このパスのファイルが置かれるはずの場所に、ほかの本の記録がある
        let first = file_names("/books/a.epub").next().unwrap();
        let other = serde_json::to_vec(&marks("/books/other.epub", "")).unwrap();
        fs::create_dir_all(books_dir(dir.path())).unwrap();
        fs::write(books_dir(dir.path()).join(&first), other).unwrap();

        save(dir.path(), marks("/books/a.epub", "")).unwrap();
        assert_eq!(
            load(dir.path(), "/books/a.epub", "", "").unwrap().path,
            "/books/a.epub"
        );
        assert_eq!(
            index_of(dir.path()).books["/books/a.epub"].file,
            first.replace(".json", "-1.json")
        );
        // ほかの本の記録はそのまま残っている
        let kept: BookAnnotations =
            serde_json::from_slice(&fs::read(books_dir(dir.path()).join(&first)).unwrap()).unwrap();
        assert_eq!(kept.path, "/books/other.epub");
    }

    #[test]
    fn only_the_files_of_books_are_taken_for_records() {
        assert!(is_book_file("0123456789abcdef.json"));
        assert!(is_book_file("0123456789abcdef-3.json"));
        assert!(!is_book_file("index.json"));
        assert!(!is_book_file("0123456789abcdef.1767225600.broken.json"));
        assert!(!is_book_file(".0123456789abcdef.json.42.1.tmp"));
        assert!(!is_book_file("0123456789ABCDEF.json"));
        assert!(!is_book_file("0123456789abcdef-.json"));
    }

    /// 2099 年の日時も先すぎない限度 (先すぎる印を、そのままファイルに置くため)
    fn wide_open() -> Limit {
        Limit::from_now_text("2200-01-01T00:00:00.000Z").unwrap()
    }

    /// ファイルに先すぎる日時の印 (前に時計が狂っていた) があっても、その後の変更 (今の日時を付ける)
    /// が負けない。呼び出し側がその印を送らなくても、印は消えず、日時が今になって残る
    #[test]
    fn a_change_is_not_held_down_by_a_mark_stored_with_a_far_future_time() {
        let dir = tempfile::tempdir().unwrap();
        let limit = Limit::from_now_text("2026-01-02T00:00:00.000Z").unwrap();
        let mut stored = marks("/books/a.epub", "");
        stored.bookmarks[0].updated_at = "2099-01-01T00:00:00.000Z".into();
        stored.bookmarks[0].note = "from a broken clock".into();
        save_within(dir.path(), stored, &wide_open()).unwrap();

        let mut edited = marks("/books/a.epub", "");
        edited.bookmarks[0].updated_at = "2026-01-02T00:00:00.000Z".into();
        edited.bookmarks[0].note = "edited now".into();
        save_within(dir.path(), edited, &limit).unwrap();
        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.bookmarks[0].note, "edited now");

        // 先すぎる印を、呼び出し側がそのまま送るなら、残り、日時は今になる
        let mut same = marks("/books/b.epub", "");
        same.bookmarks[0].updated_at = "2099-01-01T00:00:00.000Z".into();
        save_within(dir.path(), same.clone(), &limit).unwrap();
        save_within(dir.path(), same, &limit).unwrap();
        let loaded = load(dir.path(), "/books/b.epub", "", "").unwrap();
        assert_eq!(loaded.bookmarks[0].updated_at, "2026-01-02T00:00:00.000Z");
    }

    /// 時計が進んでいた間に付けた印は、別の印を足す保存でも消えず、日時が今になって残る
    #[test]
    fn a_mark_made_while_the_clock_was_ahead_survives_other_saves() {
        let dir = tempfile::tempdir().unwrap();
        let limit = Limit::from_now_text("2026-01-02T00:00:00.000Z").unwrap();
        let mut ahead = marks("/books/a.epub", "");
        ahead.bookmarks[0].id = "ahead".into();
        ahead.bookmarks[0].updated_at = "2099-01-01T00:00:00.000Z".into();
        ahead.deleted = vec![gone("old", "2099-01-01T00:00:00.000Z")];
        save_within(dir.path(), ahead, &wide_open()).unwrap();

        // 別の印だけを送る (画面が持っていない印)
        let mut other = marks("/books/a.epub", "");
        other.bookmarks[0].id = "other".into();
        other.bookmarks[0].updated_at = "2026-01-02T00:00:00.000Z".into();
        save_within(dir.path(), other, &limit).unwrap();
        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        let mut at: Vec<_> = loaded
            .bookmarks
            .iter()
            .map(|m| (m.id.as_str(), m.updated_at.as_str()))
            .collect();
        at.sort_unstable();
        assert_eq!(
            at,
            [
                ("ahead", "2026-01-02T00:00:00.000Z"),
                ("other", "2026-01-02T00:00:00.000Z")
            ]
        );
        assert_eq!(loaded.deleted[0].deleted_at, "2026-01-02T00:00:00.000Z");
    }

    #[test]
    fn a_book_whose_marks_were_all_removed_keeps_an_empty_record() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), marks("/books/a.epub", "")).unwrap();
        let mut empty = marks("/books/a.epub", "");
        empty.bookmarks.clear();
        empty.highlights.clear();
        empty.deleted = vec![gone("bm-1", T1), gone("hl-1", T1)];
        save(dir.path(), empty).unwrap();
        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert!(loaded.bookmarks.is_empty() && loaded.highlights.is_empty());
    }

    #[test]
    fn a_record_past_the_limit_is_refused() {
        let entry = marks("/books/a.epub", "");
        assert!(matches!(encode(&entry, 100), Err(SaveError::Full)));
        assert!(encode(&entry, MAX_FILE_BYTES).is_ok());
    }

    #[test]
    fn values_from_the_frontend_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let mut entry = marks("/books/a.epub", "not a fingerprint");
        entry.highlights.push(Highlight {
            id: "empty".into(),
            start: 5,
            end: 5,
            ..Highlight::default()
        });
        entry.highlights[0].color = "url(evil)".into();
        entry.highlights[0].note = "長".repeat(MAX_NOTE_CHARS + 10);
        entry.bookmarks[0].progress = f64::NAN;
        save(dir.path(), entry).unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.fingerprint, "");
        assert_eq!(loaded.highlights.len(), 1, "an empty highlight is not kept");
        assert_eq!(loaded.highlights[0].color, "yellow");
        assert_eq!(loaded.highlights[0].note.chars().count(), MAX_NOTE_CHARS);
        assert_eq!(loaded.bookmarks[0].progress, 0.0);
    }

    fn bookmark(id: &str, note: &str, updated_at: &str) -> Bookmark {
        Bookmark {
            id: id.into(),
            note: note.into(),
            updated_at: updated_at.into(),
            ..Bookmark::default()
        }
    }

    fn gone(id: &str, deleted_at: &str) -> DeletedMark {
        DeletedMark {
            id: id.into(),
            deleted_at: deleted_at.into(),
        }
    }

    fn with(bookmarks: Vec<Bookmark>, deleted: Vec<DeletedMark>) -> BookAnnotations {
        BookAnnotations {
            path: "/books/a.epub".into(),
            bookmarks,
            deleted,
            ..BookAnnotations::default()
        }
    }

    fn ids(record: &BookAnnotations) -> Vec<&str> {
        record.bookmarks.iter().map(|b| b.id.as_str()).collect()
    }

    const T1: &str = "2026-01-01T00:00:00.000Z";
    const T2: &str = "2026-01-02T00:00:00.000Z";
    const T3: &str = "2026-01-03T00:00:00.000Z";

    #[test]
    fn merging_keeps_the_marks_of_both_records() {
        let merged = merge(
            with(vec![bookmark("a", "", T1), bookmark("b", "", T1)], vec![]),
            with(vec![bookmark("c", "", T2), bookmark("a", "", T1)], vec![]),
        );
        assert_eq!(ids(&merged), ["c", "a", "b"]);
    }

    #[test]
    fn merging_keeps_the_later_change_of_a_mark() {
        let merged = merge(
            with(vec![bookmark("a", "後で書いた", T2)], vec![]),
            with(vec![bookmark("a", "先に書いた", T1)], vec![]),
        );
        assert_eq!(merged.bookmarks[0].note, "後で書いた");

        // 同じ時刻に変えたもの (見出しを付け直した印) は、incoming の方が勝つ
        let mut renamed = bookmark("a", "", T1);
        renamed.label = "第二章".into();
        let merged = merge(
            with(vec![bookmark("a", "", T1)], vec![]),
            with(vec![renamed], vec![]),
        );
        assert_eq!(merged.bookmarks[0].label, "第二章");
    }

    #[test]
    fn a_mark_taken_away_does_not_come_back_from_the_other_record() {
        let merged = merge(
            with(vec![bookmark("a", "", T1), bookmark("b", "", T1)], vec![]),
            with(vec![bookmark("b", "", T1)], vec![gone("a", T2)]),
        );
        assert_eq!(ids(&merged), ["b"]);
        assert_eq!(merged.deleted, [gone("a", T2)]);
        // 逆の向きに合わせても、外したままになる
        let merged = merge(merged, with(vec![bookmark("a", "", T1)], vec![]));
        assert_eq!(ids(&merged), ["b"]);
    }

    #[test]
    fn a_mark_changed_after_it_was_taken_away_is_kept() {
        let merged = merge(
            with(vec![], vec![gone("a", T2)]),
            with(vec![bookmark("a", "書き足した", T3)], vec![]),
        );
        assert_eq!(ids(&merged), ["a"]);
    }

    #[test]
    fn merging_applies_to_highlights_too() {
        let highlight = |id: &str, color: &str, at: &str| Highlight {
            id: id.into(),
            start: 0,
            end: 3,
            color: color.into(),
            updated_at: at.into(),
            ..Highlight::default()
        };
        let base = BookAnnotations {
            highlights: vec![highlight("h1", "pink", T2), highlight("h2", "blue", T1)],
            ..with(vec![], vec![])
        };
        let incoming = BookAnnotations {
            highlights: vec![highlight("h1", "green", T1), highlight("h2", "blue", T1)],
            ..with(vec![], vec![gone("h2", T2)])
        };
        let merged = merge(base, incoming);
        assert_eq!(merged.highlights.len(), 1);
        assert_eq!(merged.highlights[0].color, "pink");
    }

    #[test]
    fn marks_taken_away_are_remembered_once_and_within_a_limit() {
        let mut deleted: Vec<DeletedMark> = (0..MAX_DELETED + 10)
            .map(|i| {
                gone(
                    &format!("bm-{i:05}"),
                    &format!("2026-01-01T00:00:00.{:03}Z", i % 1000),
                )
            })
            .collect();
        deleted.push(gone("bm-00000", T3));
        let kept = sanitize_deleted(deleted);
        assert_eq!(kept.len(), MAX_DELETED);
        assert_eq!(kept.iter().filter(|g| g.id == "bm-00000").count(), 1);
        assert!(
            kept.contains(&gone("bm-00000", T3)),
            "the latest time is kept"
        );
    }

    #[test]
    fn a_save_keeps_marks_on_disk_that_the_reader_did_not_send() {
        let dir = tempfile::tempdir().unwrap();
        save(
            dir.path(),
            with(vec![bookmark("a", "", T1), bookmark("b", "", T1)], vec![]),
        )
        .unwrap();
        // リーダーは "b" を知らず (ほかの経路でファイルに届いた)、"a" を外した
        save(
            dir.path(),
            with(vec![bookmark("c", "", T2)], vec![gone("a", T2)]),
        )
        .unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(ids(&loaded), ["c", "b"]);
        assert_eq!(loaded.deleted, [gone("a", T2)]);
    }

    #[cfg(unix)]
    #[test]
    fn the_files_are_written_for_this_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        save(&shared, marks("/books/a.epub", "")).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&books_dir(&shared)), 0o700);
        for name in files(&shared) {
            assert_eq!(mode(&books_dir(&shared).join(name)), 0o600);
        }
    }
}

/// Hayate Library と共有する形 (shared-format/)
#[cfg(test)]
mod shared_format_tests {
    use super::*;

    #[test]
    fn writes_the_shared_annotations_of_a_book() {
        crate::shared_format::assert_writes::<BookAnnotations>("annotations-book.json");
    }

    #[test]
    fn writes_the_shared_index_of_annotations() {
        crate::shared_format::assert_writes::<Index>("annotations-index.json");
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の annotations.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{array, number, orders, string, vectors};
    use serde_json::{json, Value};

    #[test]
    fn names_and_limits_are_the_shared_ones() {
        let c = vectors("constants");
        let limit = |name: &str| number(&c["limits"][name], name);
        assert_eq!(
            DIR_NAME,
            string(&c["files"]["annotationsDir"], "annotationsDir")
        );
        assert_eq!(
            INDEX_FILE_NAME,
            string(&c["files"]["annotationsIndex"], "annotationsIndex")
        );
        assert_eq!(
            MAX_FILE_BYTES,
            limit("annotationsFileBytes"),
            "annotationsFileBytes"
        );
        assert_eq!(
            MAX_INDEX_BYTES,
            limit("annotationsIndexBytes"),
            "annotationsIndexBytes"
        );
        assert_eq!(
            MAX_SLOTS as u64,
            limit("annotationsSlots"),
            "annotationsSlots"
        );
        assert_eq!(MAX_BOOKMARKS as u64, limit("bookmarks"), "bookmarks");
        assert_eq!(MAX_HIGHLIGHTS as u64, limit("highlights"), "highlights");
        assert_eq!(MAX_NOTE_CHARS as u64, limit("noteChars"), "noteChars");
        let colors: Vec<&str> = array(&c["highlightColors"], "highlightColors")
            .iter()
            .map(|color| string(color, "color"))
            .collect();
        assert_eq!(HIGHLIGHT_COLORS.to_vec(), colors, "highlightColors");
    }

    #[test]
    fn names_the_files_of_a_book_the_shared_way() {
        let file = vectors("names");
        for case in array(&file["annotationFiles"], "annotationFiles") {
            let key = string(&case["key"], "key");
            let expected: Vec<&str> = array(&case["files"], "files")
                .iter()
                .map(|name| string(name, "file"))
                .collect();
            assert_eq!(
                file_names(key).collect::<Vec<_>>(),
                expected,
                "names.json: file_names({key:?})"
            );
        }
        for case in array(&file["isBookFile"], "isBookFile") {
            let name = string(&case["name"], "name");
            assert_eq!(
                is_book_file(name),
                case["expected"].as_bool().unwrap(),
                "names.json: is_book_file({name:?})"
            );
        }
    }

    fn record(value: &Value) -> BookAnnotations {
        let marks = |key: &str, highlight: bool| -> Vec<Value> {
            array(&value[key], key)
                .iter()
                .map(|mark| {
                    let mut mark = mark.clone();
                    if highlight {
                        mark["start"] = json!(0);
                        mark["end"] = json!(1);
                    }
                    mark
                })
                .collect()
        };
        serde_json::from_value(json!({
            "bookmarks": marks("bookmarks", false),
            "highlights": marks("highlights", true),
            "deleted": value["deleted"],
        }))
        .unwrap()
    }

    /// 見本の記録を、`RemoteMerge` と同じに、この端末の記録 (`local`。先すぎる印は日時を今にして
    /// 残す。無ければ空) へ、ほかの端末の記録 (先すぎる印は外す) を先頭から順に合わせる
    fn merged(
        local: Option<&BookAnnotations>,
        records: &[BookAnnotations],
        limit: &Limit,
    ) -> BookAnnotations {
        let mut merged = local.map_or_else(BookAnnotations::default, |local| {
            clamped(local.clone(), limit)
        });
        for remote in records {
            merged = merge(without_future(remote.clone(), limit), merged);
        }
        merged
    }

    fn summary(marks: &[(String, String)], sorted: bool) -> Vec<(String, String)> {
        let mut marks = marks.to_vec();
        if sorted {
            marks.sort();
        }
        marks
    }

    #[test]
    fn merges_records_the_way_the_shared_vectors_say() {
        let file = vectors("merge-annotations");
        for case in array(&file["cases"], "cases") {
            let name = string(&case["name"], "name");
            let now = case["now"]
                .as_str()
                .unwrap_or_else(|| string(&file["now"], "now"));
            let limit = Limit::from_now_text(now).unwrap();
            let records: Vec<BookAnnotations> = array(&case["records"], "records")
                .iter()
                .map(record)
                .collect();
            let local = (!case["local"].is_null()).then(|| record(&case["local"]));
            let any_order = case["anyOrder"].as_bool().unwrap();
            let expected = &case["expected"];
            let wanted = |key: &str| -> Vec<(String, String)> {
                array(&expected[key], key)
                    .iter()
                    .map(|mark| {
                        (
                            string(&mark["id"], "id").to_string(),
                            string(&mark["note"], "note").to_string(),
                        )
                    })
                    .collect()
            };
            for order in orders(records.len(), any_order) {
                let ordered: Vec<BookAnnotations> =
                    order.iter().map(|&i| records[i].clone()).collect();
                let got = merged(local.as_ref(), &ordered, &limit);
                let context =
                    format!("merge-annotations.json: {name} (records in order {order:?})");
                let bookmarks: Vec<(String, String)> = got
                    .bookmarks
                    .iter()
                    .map(|m| (m.id.clone(), m.note.clone()))
                    .collect();
                let highlights: Vec<(String, String)> = got
                    .highlights
                    .iter()
                    .map(|m| (m.id.clone(), m.note.clone()))
                    .collect();
                assert_eq!(
                    summary(&bookmarks, any_order),
                    summary(&wanted("bookmarks"), any_order),
                    "{context}: bookmarks"
                );
                assert_eq!(
                    summary(&highlights, any_order),
                    summary(&wanted("highlights"), any_order),
                    "{context}: highlights"
                );
                if !expected["stamps"].is_null() {
                    // 残った印の日時 (この端末の先すぎる印は、今になる)
                    for want in array(&expected["stamps"], "stamps") {
                        let id = string(&want["id"], "id");
                        let at = got
                            .bookmarks
                            .iter()
                            .map(|m| (&m.id, &m.updated_at))
                            .chain(got.highlights.iter().map(|m| (&m.id, &m.updated_at)))
                            .find(|(mark, _)| mark.as_str() == id)
                            .map(|(_, at)| at.as_str());
                        assert_eq!(
                            at,
                            Some(string(&want["updatedAt"], "updatedAt")),
                            "{context}: updatedAt of {id}"
                        );
                    }
                }
                if !expected["deleted"].is_null() {
                    let deleted: Vec<(String, String)> = got
                        .deleted
                        .iter()
                        .map(|gone| (gone.id.clone(), gone.deleted_at.clone()))
                        .collect();
                    let wanted_deleted: Vec<(String, String)> =
                        array(&expected["deleted"], "deleted")
                            .iter()
                            .map(|gone| {
                                (
                                    string(&gone["id"], "id").to_string(),
                                    string(&gone["deletedAt"], "deletedAt").to_string(),
                                )
                            })
                            .collect();
                    assert_eq!(deleted, wanted_deleted, "{context}: deleted");
                }
            }
        }
    }

    /// 1 冊の記録を、見本の規則 (`count` 個の印、`chars` 文字のメモ、色) で作って整える
    fn sanitized(kind: &str, count: usize, note: &str, color: &str) -> BookAnnotations {
        let marks: Vec<Value> = (0..count)
            .map(|i| {
                json!({
                    "id": format!("b{i}"), "start": 0, "end": 1,
                    "note": note, "color": color
                })
            })
            .collect();
        sanitize(serde_json::from_value(json!({ kind: marks })).unwrap())
    }

    #[test]
    fn keeps_as_many_marks_as_the_shared_limits_say() {
        let file = vectors("read-limits");
        for case in array(&file["counts"], "counts") {
            let kind = string(&case["kind"], "kind");
            let count = number(&case["count"], "count") as usize;
            let kept = number(&case["kept"], "kept") as usize;
            let book = sanitized(kind, count, "", "yellow");
            let ids: Vec<&str> = if kind == "bookmarks" {
                book.bookmarks.iter().map(|m| m.id.as_str()).collect()
            } else {
                book.highlights.iter().map(|m| m.id.as_str()).collect()
            };
            let wanted: Vec<String> = (0..kept).map(|i| format!("b{i}")).collect();
            assert_eq!(ids, wanted, "read-limits.json: {count} {kind}");
        }
    }

    #[test]
    fn keeps_as_long_a_note_as_the_shared_limits_say() {
        let file = vectors("read-limits");
        for case in array(&file["noteChars"], "noteChars") {
            let chars = number(&case["chars"], "chars") as usize;
            let kept = number(&case["kept"], "kept") as usize;
            let note = "あ".repeat(chars);
            for kind in ["bookmarks", "highlights"] {
                let book = sanitized(kind, 1, &note, "yellow");
                let got = if kind == "bookmarks" {
                    book.bookmarks[0].note.chars().count()
                } else {
                    book.highlights[0].note.chars().count()
                };
                assert_eq!(
                    got, kept,
                    "read-limits.json: a {chars}-character note of {kind}"
                );
            }
        }
    }

    #[test]
    fn reads_highlight_colors_the_shared_way() {
        let file = vectors("read-limits");
        for case in array(&file["colors"], "colors") {
            let color = string(&case["color"], "color");
            let book = sanitized("highlights", 1, "", color);
            assert_eq!(
                book.highlights[0].color,
                string(&case["kept"], "kept"),
                "read-limits.json: color {color:?}"
            );
        }
    }

    #[test]
    fn reads_files_the_way_the_shared_vectors_say() {
        let file = vectors("read-limits");
        let dir = tempfile::tempdir().unwrap();
        for case in array(&file["files"], "files") {
            let name = string(&case["name"], "name");
            let mut content = string(&case["json"], "json").as_bytes().to_vec();
            if let Some(size) = case["padTo"].as_u64() {
                content.resize(size as usize, b' ');
            }
            let path = dir.path().join("book.json");
            fs::write(&path, &content).unwrap();
            let got = shared_file::read_json::<BookAnnotations>(&path, number(&case["max"], "max"));
            let usable = case["usable"].as_bool().unwrap();
            assert_eq!(got.is_ok(), usable, "read-limits.json: {name}: {got:?}");
            if let (Ok(book), true) = (got, usable) {
                let ids: Vec<&str> = book.bookmarks.iter().map(|m| m.id.as_str()).collect();
                let wanted: Vec<&str> = array(&case["bookmarkIds"], "bookmarkIds")
                    .iter()
                    .map(|id| string(id, "id"))
                    .collect();
                assert_eq!(ids, wanted, "read-limits.json: {name}");
            }
        }
    }

    #[test]
    fn a_book_file_from_a_newer_version_is_neither_read_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let mark = |path: &str| BookAnnotations {
            path: path.into(),
            title: "Book".into(),
            bookmarks: vec![Bookmark {
                id: "bm-1".into(),
                ..Bookmark::default()
            }],
            ..BookAnnotations::default()
        };
        save(dir.path(), mark("/books/a.epub")).unwrap();
        let file =
            books_dir(dir.path()).join(file_names(&entry_key("/books/a.epub")).next().unwrap());
        // 書いたファイルには版が付いている
        let written: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(written["version"], json!(FORMAT_VERSION));

        let body = crate::shared_format::newer_file("annotationsBook");
        fs::write(&file, &body).unwrap();
        assert!(load(dir.path(), "/books/a.epub", "", "").is_none());
        let err = match save(dir.path(), mark("/books/a.epub")) {
            Err(SaveError::Io(err)) => err,
            other => panic!("{other:?}"),
        };
        assert_eq!(err.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(fs::read_to_string(&file).unwrap(), body);
        let names: Vec<_> = fs::read_dir(books_dir(dir.path()))
            .unwrap()
            .flatten()
            .collect();
        assert!(names
            .iter()
            .all(|e| !e.file_name().to_string_lossy().contains("broken")));
    }

    #[test]
    fn an_index_from_a_newer_version_is_neither_read_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let books = books_dir(dir.path());
        fs::create_dir_all(&books).unwrap();
        let body = crate::shared_format::newer_file("annotationsIndex");
        fs::write(books.join(INDEX_FILE_NAME), &body).unwrap();

        assert!(recorded(dir.path()).is_empty());
        let result = save(
            dir.path(),
            BookAnnotations {
                path: "/books/b.epub".into(),
                ..BookAnnotations::default()
            },
        );
        match result {
            Err(SaveError::Io(err)) => assert_eq!(err.kind(), std::io::ErrorKind::Unsupported),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            fs::read_to_string(books.join(INDEX_FILE_NAME)).unwrap(),
            body
        );
        assert_eq!(fs::read_dir(&books).unwrap().count(), 1);
    }

    #[test]
    fn the_version_written_is_the_shared_one() {
        let c = vectors("constants");
        assert_eq!(
            u64::from(FORMAT_VERSION),
            number(&c["formatVersions"]["annotations"], "annotations")
        );
    }
}
