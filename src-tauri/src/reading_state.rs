// 本をどこまで読んだか。Hayate の両方のアプリから見えるファイルに持つ。
//
// 書くのはリーダーで、Hayate Library は読むだけ (読みかけの本を示し、「続きを読む」を
// 出すため)。書くのを片方に寄せておけば、両方が開いているファイルについて、2 つのアプリが
// 示し合わせなくて済む。形式は README.md に書いてある。Hayate Library は同じ形を読む処理を
// 自分で持っているので、ここでフィールド名を変えることは、両方のアプリを変えることになる。
//
// ファイルは、どちらのアプリのデータフォルダの中でもなく、その隣に置く。
//
//   Linux    $XDG_DATA_HOME/com.hayatedayon.hayate-shared/reading-state.json
//   macOS    ~/Library/Application Support/com.hayatedayon.hayate-shared/...
//   Windows  %LOCALAPPDATA%\com.hayatedayon.hayate-shared\...
//
// ここではどこでも、ファイルを、無いことも途中で切れていることも手で
// 編集されていることもあるキャッシュとして扱う。解析できないものは
// エラーではなく「まだ状態が無い」として読む。読書位置を失っても、本が
// 開けなくなってはいけないため。書くときはもっと慎重にする (shared_file.rs)。
//
// 読んだ本は、何冊あってもすべて残す。読む側が受け付ける大きさ (MAX_FILE_BYTES。誰が
// 読むよりずっと多い冊数) を超えそうなときだけ、いちばん前に読んだ本から落として、
// 読み戻せるようにする。それでも、しおり・メモ・マーカーはここには置かない。人が
// 書いたものは、そのときでも消えてはいけない。それらは専用のファイルに持つ (annotations.rs)。
//
// 一覧から外した本 (`forget`) は、外した日時を残す (`forgotten`)。ほかの場所の記録
// (その前に読んでいたほかの端末) が、外すと決めたことより古いと分かり、一覧に
// 戻さないようにするため。

use crate::clock::Limit;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use crate::book_record::{self, BookId, Record};
use crate::epub::types::{clean_creators, Creator};
use crate::shared_file::{self, clamp_fraction, clamp_text};

/// Hayate のアプリが共有するフォルダ。OS のローカルのデータフォルダの下に置く
pub const SHARED_DIR: &str = "com.hayatedayon.hayate-shared";
const FILE_NAME: &str = "reading-state.json";

/// これより大きいものは解析しない。本 1 冊の記録は数百バイトなので、これで 10 万冊ほど入り、
/// 大きいファイルは正しいものではなく壊れている。書くときは、いちばん前に
/// 読んだ本から落としてこれより小さく保つ (`write_file`)。Hayate Library も同じ上限で読む。
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// 画面から来るすべての文字列 (題名・パス) の長さの上限
const MAX_TEXT_CHARS: usize = 2000;
/// ファイルが覚えておく、一覧から外した本の数。超えたら外したのがいちばん前のものから落とす
const MAX_FORGOTTEN: usize = 10_000;
/// 形を変えたら (欄を足すだけでも) 上げる。これより新しい版のファイルは、このビルドは読まず、
/// 書き直さない (shared_file.rs)
const FORMAT_VERSION: u32 = 2;

/// ファイルを書き直すのは 1 つずつ。書き直しはどれもファイルを読み、変え、丸ごと書き戻すので、
/// 2 つが同時に行うと、先に書いた方の変更が失われる。コマンドは別々のスレッドで同時に動き、
/// 本を替えるときには前の本の保存と、次の本のほかの端末の記録の取り込み (`merge_remote`) が
/// 重なる。
static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn one_writer_at_a_time() -> MutexGuard<'static, ()> {
    WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BookState {
    pub path: String,
    /// dc:identifier。ファイルが移動しても見分けられるように残す
    pub identifier: String,
    /// ファイルの指紋 (fingerprint.rs)。どこへ移っても見分けられる。指紋を作るために
    /// ファイルを読めなかったときは空
    #[serde(skip_serializing_if = "String::is_empty")]
    pub fingerprint: String,
    pub title: String,
    /// 最初の 1 人。識別子と記録の結び付けが使うので、意味も値も変えない
    pub author: String,
    /// 表示用の著者・訳者などの一覧 (`dc:creator` を書かれた順に。名前と役割)。Hayate Library と、
    /// ほかの端末の Reader が、本を開かずに全員を出すために持つ。無ければ (相手の古い書き方) `author`
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<Creator>,
    /// 戻す位置。どのスパインの項目の、その中の何ページ目か
    pub chapter_index: usize,
    pub page_in_chapter: usize,
    /// 同じ位置を、章の割合 (0..=1) で表したもの。あればこちらを戻す。ページ番号は
    /// 文字サイズやウィンドウで変わるが、割合は変わらない。分からないときは無い
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_progress: Option<f64>,
    /// ページが始まる、章の本文の何文字目か (crate::annotations::Bookmark を参照)。
    /// あればこちらを戻す
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter_text_offset: Option<usize>,
    /// 0..=1。表示のためだけ。ページを数えずに見積もっただけの章も含む
    pub progress: f64,
    pub finished: bool,
    /// RFC 3339。利用者が見たものと合うように画面が書く
    pub last_read_at: String,
}

impl Record for BookState {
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

/// 最初の画面の「最近開いた本」の 1 項目。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentBook {
    pub path: String,
    pub title: String,
    pub author: String,
    /// 表示用の一覧 (`BookState::authors`)。空なら画面は `author` を出す
    pub authors: Vec<Creator>,
    pub progress: f64,
    pub finished: bool,
    pub last_read_at: String,
    /// ファイルが、読んだときの場所にもう無い
    pub missing: bool,
}

/// 読んだ本の一覧から外した本と、外した日時。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ForgottenBook {
    pub path: String,
    pub identifier: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub fingerprint: String,
    /// RFC 3339。`lastReadAt` と同じく画面が書く
    pub forgotten_at: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct StateFile {
    version: u32,
    /// 鍵は本の正規化したパス。BTreeMap にして、ファイルの順番が変わらないようにし、人が
    /// 見たときの差分を読みやすく保つ
    books: BTreeMap<String, BookState>,
    /// 一覧から外した本。鍵は `books` と同じ。もう一度読んだ本はここから出て `books` に戻る
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    forgotten: BTreeMap<String, ForgottenBook>,
}

/// 本 1 冊の読書状態。まだ読んでいなければ None。
///
/// まずパスで探し、無ければ、本が前にあった場所に残していった記録で探す (book_record.rs)。
/// ファイルが移動した本も、読んだ位置を保てるように。
pub fn load(dir: &Path, path: &str, identifier: &str, fingerprint: &str) -> Option<BookState> {
    let file = read_file(dir).unwrap_or_default();
    let key = entry_key(path);
    if let Some(found) = file.books.get(&key) {
        return Some(found.clone());
    }
    let book = BookId {
        key: &key,
        identifier,
        fingerprint,
    };
    let moved = book_record::find_moved(&file.books, &book)?;
    file.books.get(moved.key).cloned()
}

/// 本をどこまで読んだかを記録する。項目はまるごと置き換える。ファイルが移動した本は、
/// 残していった記録の場所を引き継ぐ。
pub fn save(dir: &Path, entry: BookState) -> std::io::Result<()> {
    let entry = sanitize(entry);
    if entry.path.is_empty() {
        return Ok(());
    }
    let _one_at_a_time = one_writer_at_a_time();
    let mut file: StateFile =
        shared_file::read_versioned_for_update(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)?;
    clean(&mut file);
    let key = entry_key(&entry.path);
    put(&mut file, &key, entry);
    write_file(dir, &mut file, &key)
}

/// `entry` を `key` に置く。ファイルが移動した本は残していった記録の場所を引き継ぎ、
/// もう一度読んだ本は外したことを忘れる。
fn put(file: &mut StateFile, key: &str, entry: BookState) {
    if !file.books.contains_key(key) {
        let book = BookId {
            key,
            identifier: &entry.identifier,
            fingerprint: &entry.fingerprint,
        };
        let moved_away = book_record::find_moved(&file.books, &book)
            .filter(|moved| moved.gone)
            .map(|moved| moved.key.to_string());
        if let Some(old) = moved_away {
            file.books.remove(&old);
        }
    }
    file.forgotten.remove(key);
    file.books.insert(key.to_string(), entry);
}

/// ほかの端末の本の記録のうち、採るもの 1 つ (sync.rs が端末の名前の昇順に 1 台ずつ渡す)。
/// 端末ごとに渡して、その端末の記録はすぐ手放す。覚えるのは今のところ採るもの 1 つだけで、
/// 端末の数にも記録の大きさにも依らない。
#[derive(Debug, Default)]
pub struct LatestRemote {
    /// 採るものの日時と、そこで読んだ位置 (一覧から外した日時なら None)
    best: Option<(String, Option<BookState>)>,
}

impl LatestRemote {
    /// 1 台の端末の記録を加える。`state` はそこでどこまで読んだか、`forgotten_at` はそこで一覧から
    /// 外した日時 (外していなければ空)。日時が先すぎるもの (`limit`) は、無いものとして扱う
    pub fn offer(&mut self, state: Option<BookState>, forgotten_at: &str, limit: &Limit) {
        if let Some(state) = state.filter(|state| !limit.is_future(&state.last_read_at)) {
            let better = self.best.as_ref().is_none_or(|(at, held)| {
                state.last_read_at.as_str() > at.as_str()
                    || (state.last_read_at == *at
                        && held.as_ref().is_some_and(|held| is_further(&state, held)))
            });
            if better {
                self.best = Some((state.last_read_at.clone(), Some(state)));
            }
        }
        if !forgotten_at.is_empty()
            && !limit.is_future(forgotten_at)
            && self
                .best
                .as_ref()
                .is_none_or(|(at, _)| forgotten_at > at.as_str())
        {
            self.best = Some((forgotten_at.to_string(), None));
        }
    }
}

/// `a` が `b` より、本の中で後ろにあるか (同じ日時の 2 つの記録の、進んでいる方を選ぶ)。
/// 読了の記録は、そうでない記録より後ろ。読了が同じなら、本全体の進み具合 (`progress`) が
/// 大きい方。同じなら、どちらも後ろではない。Hayate Library の `sync::is_further` と同じ。
fn is_further(a: &BookState, b: &BookState) -> bool {
    if a.finished != b.finished {
        return a.finished;
    }
    a.progress > b.progress
}

/// 本の項目を、ほかの端末の記録に合わせて新しくする。最後にしたこと (どこかで読んだか、
/// どこかで一覧から外したか) を、この端末でも残す。ほかの場所で読んだ位置は、
/// この端末でのその本のパスの下に置く。何か変わったかを返す。
///
/// 最後に読んだ日時 (`lastReadAt`) が新しい記録を採る。日時が同じなら、本の中で進んでいる方
/// (`is_further`。この端末の記録かほかの端末の記録かは関係しない)。進み具合も同じなら、この
/// 端末の記録を残し、ほかの端末の間では端末の名前の小さい方 (`remotes` は名前の昇順)。
/// 一覧から外した日時は、日時だけで比べ、同じなら先にあるものを残す。この端末の記録の日時が先すぎる
/// ときは、消さずに今の日時に直して (その分も変わったことになる)、今として比べる。
pub fn merge_remote(
    dir: &Path,
    path: &str,
    identifier: &str,
    fingerprint: &str,
    latest: LatestRemote,
    limit: &Limit,
) -> std::io::Result<bool> {
    let _one_at_a_time = one_writer_at_a_time();
    let mut file: StateFile =
        shared_file::read_versioned_for_update(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)?;
    clean(&mut file);
    let key = entry_key(path);
    let local_key = if file.books.contains_key(&key) {
        Some(key.clone())
    } else {
        let book = BookId {
            key: &key,
            identifier,
            fingerprint,
        };
        book_record::find_moved(&file.books, &book).map(|moved| moved.key.to_string())
    };
    // この端末の記録の日時が先すぎるとき (前に時計が狂っていた) は、消さずに、日時を今に直す。
    // 比べるときも、書き直すときも今として扱うので、ほかの端末の、今より後の使える記録は
    // それに勝て、勝てなければこの端末の記録が (使える日時で) ほかの端末に渡る
    let clamped = match &local_key {
        Some(local) => limit.clamp(&mut file.books.get_mut(local).unwrap().last_read_at),
        None => file
            .forgotten
            .get_mut(&key)
            .is_some_and(|book| limit.clamp(&mut book.forgotten_at)),
    };
    let Some((at, remote)) = latest.best else {
        if clamped {
            write_file(dir, &mut file, &key)?;
        }
        return Ok(clamped);
    };
    let at = at.as_str();
    let local_at = match &local_key {
        Some(local) => file.books[local].last_read_at.as_str(),
        None => file
            .forgotten
            .get(&key)
            .map_or("", |book| book.forgotten_at.as_str()),
    };
    // 同じ日時なら、ほかの端末の記録の方が進んでいるときだけ採る
    let local_state = local_key.as_ref().map(|local| &file.books[local]);
    let newer = at > local_at
        || (at == local_at
            && remote
                .as_ref()
                .zip(local_state)
                .is_some_and(|(remote, local)| is_further(remote, local)));
    if !newer {
        if clamped {
            write_file(dir, &mut file, &key)?;
        }
        return Ok(clamped);
    }
    match remote {
        Some(state) => {
            let mut entry = sanitize(state);
            entry.path = path.to_string();
            if !identifier.is_empty() {
                entry.identifier = identifier.to_string();
            }
            entry.fingerprint = fingerprint.to_string();
            put(&mut file, &key, sanitize(entry));
        }
        None => {
            // ここで最後に読んだ後で、ほかの場所で一覧から外した
            let Some(state) = local_key.and_then(|local| file.books.remove(&local)) else {
                return Ok(false);
            };
            file.forgotten.insert(
                key.clone(),
                ForgottenBook {
                    path: state.path,
                    identifier: state.identifier,
                    fingerprint: state.fingerprint,
                    forgotten_at: at.to_string(),
                },
            );
            trim_forgotten(&mut file.forgotten, MAX_FORGOTTEN);
        }
    }
    write_file(dir, &mut file, &key)?;
    Ok(true)
}

/// この本を一覧から外していて、その後読んでいなければ、外した日時。
pub fn forgotten(dir: &Path, path: &str) -> Option<ForgottenBook> {
    let file = read_file(dir).ok()?;
    file.forgotten.get(&entry_key(path)).cloned()
}

/// 記録のあるすべての本。読んだ本と、一覧から外した本。
pub fn all(dir: &Path) -> (Vec<BookState>, Vec<ForgottenBook>) {
    let file = read_file(dir).unwrap_or_default();
    (
        file.books.into_values().collect(),
        file.forgotten.into_values().collect(),
    )
}

/// 最近読んだ本の記録。新しいものから。
pub fn recent_states(dir: &Path, limit: usize) -> Vec<BookState> {
    let file = read_file(dir).unwrap_or_default();
    let mut books: Vec<BookState> = file.books.into_values().collect();
    books.sort_by(|a, b| b.last_read_at.cmp(&a.last_read_at));
    books.truncate(limit);
    books
}

/// 本を一覧から外す (ファイルが無くなったときなど)。`now` (RFC 3339) に外したことを
/// 覚えておく。
pub fn forget(dir: &Path, path: &str, now: &str) -> std::io::Result<()> {
    let _one_at_a_time = one_writer_at_a_time();
    let mut file: StateFile =
        shared_file::read_versioned_for_update(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)?;
    clean(&mut file);
    let key = entry_key(path);
    let Some(state) = file.books.remove(&key) else {
        return Ok(());
    };
    file.forgotten.insert(
        key,
        ForgottenBook {
            path: state.path,
            identifier: state.identifier,
            fingerprint: state.fingerprint,
            forgotten_at: clamp_text(now.to_string(), 64),
        },
    );
    trim_forgotten(&mut file.forgotten, MAX_FORGOTTEN);
    write_file(dir, &mut file, "")
}

/// 一覧から外した本を `max` 冊までにする。外したのがいちばん前のものから落とす。
fn trim_forgotten(forgotten: &mut BTreeMap<String, ForgottenBook>, max: usize) {
    if forgotten.len() <= max {
        return;
    }
    let mut by_time: Vec<(String, String)> = forgotten
        .iter()
        .map(|(key, book)| (book.forgotten_at.clone(), key.clone()))
        .collect();
    by_time.sort();
    for (_, key) in by_time.into_iter().take(forgotten.len() - max) {
        forgotten.remove(&key);
    }
}

/// 最後に読んだ順の本。新しいものから。
pub fn recent(dir: &Path, limit: usize) -> Vec<RecentBook> {
    let file = read_file(dir).unwrap_or_default();
    let mut books: Vec<&BookState> = file.books.values().collect();
    // 日時の新しい順。日時は UTC の RFC 3339 なので文字列のままで正しく並び、日時の
    // 無い項目は最後に来る
    books.sort_by(|a, b| b.last_read_at.cmp(&a.last_read_at));
    books
        .into_iter()
        .take(limit)
        .map(|state| RecentBook {
            missing: !Path::new(&state.path).is_file(),
            path: state.path.clone(),
            title: state.title.clone(),
            author: state.author.clone(),
            authors: state.authors.clone(),
            progress: state.progress,
            finished: state.finished,
            last_read_at: state.last_read_at.clone(),
        })
        .collect()
}

/// OS のローカルのデータフォルダから決まる、共有フォルダ。
pub fn shared_dir(local_data_dir: &Path) -> PathBuf {
    local_data_dir.join(SHARED_DIR)
}

fn file_path(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

/// 項目を置く鍵。シンボリックリンクを解いた本のパスで、同じファイルに 2 通りの道で着いても
/// 1 つの項目になる。解けないパス (ファイルが移動した、ネットワークの共有がつながっていない)
///  はそのまま使う。それでも本を指すいちばんよい名前なので。annotations.rs も記録に同じ鍵を
/// 使う。
pub(crate) fn entry_key(path: &str) -> String {
    fs::canonicalize(path)
        .ok()
        .and_then(|resolved| resolved.to_str().map(str::to_string))
        .unwrap_or_else(|| path.to_string())
}

/// ディスクにあるままのファイルから、こちらのものでありえないものを除いたもの。ファイルが
/// 無ければ空。
fn read_file(dir: &Path) -> Result<StateFile, shared_file::ReadError> {
    let mut file: StateFile =
        shared_file::read_versioned(&file_path(dir), MAX_FILE_BYTES, FORMAT_VERSION)?;
    clean(&mut file);
    Ok(file)
}

/// 新しいビルドや手で書いたファイルには何が入っていてもおかしくない。残すものは、画面が
/// 送るものと同じように範囲を押さえる。
fn clean(file: &mut StateFile) {
    file.books.retain(|key, state| {
        !key.is_empty() && {
            *state = sanitize(std::mem::take(state));
            !state.path.is_empty()
        }
    });
    file.forgotten.retain(|key, book| {
        book.path = clamp_text(std::mem::take(&mut book.path), MAX_TEXT_CHARS);
        book.identifier = clamp_text(std::mem::take(&mut book.identifier), MAX_TEXT_CHARS);
        if !crate::fingerprint::is_valid(&book.fingerprint) {
            book.fingerprint.clear();
        }
        book.forgotten_at = clamp_text(std::mem::take(&mut book.forgotten_at), 64);
        !key.is_empty() && !book.path.is_empty() && !file.books.contains_key(key)
    });
    trim_forgotten(&mut file.forgotten, MAX_FORGOTTEN);
}

/// ファイルを書く。読む側が受け付ける大きさを超えそうなら、先にいちばん前に
/// 読んだ本から落とす。`keep` は今保存した本で、落とされることはない。
fn write_file(dir: &Path, file: &mut StateFile, keep: &str) -> std::io::Result<()> {
    write_within(dir, file, keep, MAX_FILE_BYTES)
}

/// 大きさの上限を渡せる `write_file`。テストで 64 MiB を埋めずに済むように。
fn write_within(
    dir: &Path,
    file: &mut StateFile,
    keep: &str,
    max_bytes: u64,
) -> std::io::Result<()> {
    write_within_with(dir, file, keep, |target, state| {
        shared_file::write_json_within(target, state, max_bytes)
    })
}

fn write_within_with(
    dir: &Path,
    file: &mut StateFile,
    keep: &str,
    mut write_limited: impl FnMut(&Path, &StateFile) -> Result<(), shared_file::WriteError>,
) -> std::io::Result<()> {
    file.version = FORMAT_VERSION;
    let target = file_path(dir);
    loop {
        match write_limited(&target, file) {
            Ok(()) => return Ok(()),
            Err(shared_file::WriteError::LimitExceeded) => {
                if !drop_oldest(file, keep) {
                    return shared_file::write_json(&target, &*file);
                }
            }
            Err(shared_file::WriteError::Io(err)) => return Err(err),
        }
    }
}

/// `keep` 以外で、いちばん前に読んだ本を落とす。もう残っていなければ false。
fn drop_oldest(file: &mut StateFile, keep: &str) -> bool {
    let oldest = file
        .books
        .iter()
        .filter(|(key, _)| key.as_str() != keep)
        .min_by(|a, b| a.1.last_read_at.cmp(&b.1.last_read_at))
        .map(|(key, _)| key.clone());
    match oldest {
        Some(key) => file.books.remove(&key).is_some(),
        None => false,
    }
}

/// このファイルに届く値は画面から来て、ファイルはほかのアプリも読む。そのため長さと範囲は
/// 信用せず、ここで押さえる。
pub(crate) fn sanitize(mut entry: BookState) -> BookState {
    entry.path = clamp_text(entry.path, MAX_TEXT_CHARS);
    entry.identifier = clamp_text(entry.identifier, MAX_TEXT_CHARS);
    if !crate::fingerprint::is_valid(&entry.fingerprint) {
        entry.fingerprint.clear();
    }
    entry.title = clamp_text(entry.title, MAX_TEXT_CHARS);
    entry.author = clamp_text(entry.author, MAX_TEXT_CHARS);
    entry.authors = clean_creators(entry.authors);
    entry.last_read_at = clamp_text(entry.last_read_at, 64);
    entry.progress = clamp_fraction(entry.progress);
    entry.chapter_progress = entry.chapter_progress.map(clamp_fraction);
    entry
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, last_read_at: &str) -> BookState {
        BookState {
            path: path.to_string(),
            title: "Book".to_string(),
            last_read_at: last_read_at.to_string(),
            chapter_index: 3,
            page_in_chapter: 2,
            progress: 0.5,
            ..BookState::default()
        }
    }

    const FP: &str = "v1:2:00000000000000aa";

    #[test]
    fn saves_and_reads_back_a_position() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.chapter_index, 3);
        assert_eq!(loaded.page_in_chapter, 2);
        assert_eq!(loaded.title, "Book");
    }

    #[test]
    fn an_unread_book_has_no_state() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path(), "/books/missing.epub", "", "").is_none());
    }

    #[test]
    fn a_moved_book_is_found_by_its_identifier() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        state.identifier = "urn:uuid:1234".to_string();
        save(dir.path(), state).unwrap();

        let loaded = load(dir.path(), "/elsewhere/a.epub", "urn:uuid:1234", "").unwrap();
        assert_eq!(loaded.chapter_index, 3);
        // 空の識別子がすべての本に合ってはいけない
        assert!(load(dir.path(), "/elsewhere/a.epub", "", "").is_none());
    }

    #[test]
    fn a_moved_book_is_found_by_its_fingerprint_and_its_record_moves_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = entry("/old/a.epub", "2026-01-01T00:00:00Z");
        state.fingerprint = FP.to_string();
        save(dir.path(), state).unwrap();

        let loaded = load(dir.path(), "/new/a.epub", "", FP).unwrap();
        assert_eq!(loaded.chapter_index, 3);

        let mut moved = loaded;
        moved.path = "/new/a.epub".to_string();
        moved.last_read_at = "2026-01-02T00:00:00Z".to_string();
        save(dir.path(), moved).unwrap();
        let recent = recent(dir.path(), 10);
        assert_eq!(recent.len(), 1, "the old record is not left behind");
        assert_eq!(recent[0].path, "/new/a.epub");
    }

    #[test]
    fn saving_one_book_keeps_the_others() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();
        save(dir.path(), entry("/books/b.epub", "2026-01-02T00:00:00Z")).unwrap();

        assert!(load(dir.path(), "/books/a.epub", "", "").is_some());
        assert!(load(dir.path(), "/books/b.epub", "", "").is_some());
    }

    #[test]
    fn saves_at_the_same_time_keep_every_book() {
        let dir = tempfile::tempdir().unwrap();
        let threads: Vec<_> = (0..16)
            .map(|i| {
                let dir = dir.path().to_path_buf();
                std::thread::spawn(move || {
                    let path = format!("/books/{i}.epub");
                    save(&dir, entry(&path, "2026-01-01T00:00:00Z")).unwrap();
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        let (books, _) = all(dir.path());
        assert_eq!(books.len(), 16);
    }

    #[test]
    fn recent_lists_the_newest_first_and_flags_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/old.epub", "2026-01-01T00:00:00Z")).unwrap();
        save(dir.path(), entry("/books/new.epub", "2026-02-01T00:00:00Z")).unwrap();

        let recent = recent(dir.path(), 10);
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].path, "/books/new.epub");
        assert!(recent[0].missing, "a path that does not exist is missing");
    }

    fn creator(name: &str, role: &str) -> Creator {
        Creator {
            name: name.to_string(),
            role: role.to_string(),
        }
    }

    #[test]
    fn the_authors_are_saved_and_listed_beside_the_first_author() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        state.author = "フョードル・ドストエフスキー".to_string();
        state.authors = vec![
            creator("フョードル・ドストエフスキー", "aut"),
            creator("神西清", "trl"),
        ];
        save(dir.path(), state).unwrap();

        let raw = fs::read_to_string(file_path(dir.path())).unwrap();
        assert!(
            raw.contains(r#""authors""#) && raw.contains(r#""role": "trl""#),
            "{raw}"
        );
        let recent = recent(dir.path(), 10);
        assert_eq!(recent[0].author, "フョードル・ドストエフスキー");
        assert_eq!(
            recent[0].authors,
            [
                creator("フョードル・ドストエフスキー", "aut"),
                creator("神西清", "trl")
            ]
        );
        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.author, "フョードル・ドストエフスキー");
    }

    #[test]
    fn a_record_without_authors_is_read_and_keeps_its_first_author() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            file_path(dir.path()),
            r#"{"version":2,"books":{"/books/a.epub":{"path":"/books/a.epub","title":"猫","author":"夏目漱石","lastReadAt":"2026-01-01T00:00:00Z"}}}"#,
        )
        .unwrap();
        let recent = recent(dir.path(), 10);
        assert_eq!(recent[0].author, "夏目漱石");
        assert!(recent[0].authors.is_empty());
        // 書き直しても、無い欄を作り出さない
        save(dir.path(), entry("/books/b.epub", "2026-01-02T00:00:00Z")).unwrap();
        let raw = fs::read_to_string(file_path(dir.path())).unwrap();
        assert!(!raw.contains("authors"), "{raw}");
    }

    #[test]
    fn authors_from_another_writer_are_cleaned_and_bounded() {
        let mut state = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        state.authors = vec![
            creator("  ", "trl"),
            creator("Jane\nRoe", "TRL"),
            creator(&"あ".repeat(1000), "Translator of the book"),
        ];
        state
            .authors
            .extend((0..50).map(|i| creator(&format!("Name {i}"), "")));
        let cleaned = sanitize(state).authors;
        assert_eq!(cleaned.len(), crate::epub::types::MAX_SHARED_CREATORS);
        // 空の名前は落ち、改行は空白になり、役割は短いコードだけ、名前は長さを抑える
        assert_eq!(cleaned[0], creator("Jane Roe", "trl"));
        assert_eq!(
            cleaned[1].name.chars().count(),
            crate::epub::types::MAX_CREATOR_CHARS
        );
        assert_eq!(cleaned[1].role, "");
    }

    #[test]
    fn recent_reports_a_book_that_is_still_there() {
        let dir = tempfile::tempdir().unwrap();
        let book = dir.path().join("book.epub");
        fs::write(&book, b"PK").unwrap();
        save(
            dir.path(),
            entry(book.to_str().unwrap(), "2026-01-01T00:00:00Z"),
        )
        .unwrap();

        let recent = recent(dir.path(), 10);
        assert_eq!(recent.len(), 1);
        assert!(!recent[0].missing);
    }

    #[test]
    fn forget_removes_one_book() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();
        forget(dir.path(), "/books/a.epub", "2026-01-02T00:00:00Z").unwrap();
        assert!(load(dir.path(), "/books/a.epub", "", "").is_none());
        assert!(recent(dir.path(), 10).is_empty());
    }

    #[test]
    fn a_forgotten_book_is_remembered_until_it_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let mut read = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        read.fingerprint = FP.into();
        save(dir.path(), read).unwrap();
        forget(dir.path(), "/books/a.epub", "2026-01-02T00:00:00Z").unwrap();

        let file = read_file(dir.path()).unwrap();
        let forgotten = &file.forgotten["/books/a.epub"];
        assert_eq!(forgotten.fingerprint, FP);
        assert_eq!(forgotten.forgotten_at, "2026-01-02T00:00:00Z");

        save(dir.path(), entry("/books/a.epub", "2026-01-03T00:00:00Z")).unwrap();
        let file = read_file(dir.path()).unwrap();
        assert!(file.forgotten.is_empty());
        assert!(file.books.contains_key("/books/a.epub"));
    }

    #[test]
    fn forgotten_books_are_kept_within_a_limit() {
        let mut forgotten: BTreeMap<String, ForgottenBook> = (0..5)
            .map(|i| {
                let book = ForgottenBook {
                    path: format!("/books/{i}.epub"),
                    forgotten_at: format!("2026-01-0{}T00:00:00Z", i + 1),
                    ..ForgottenBook::default()
                };
                (book.path.clone(), book)
            })
            .collect();
        trim_forgotten(&mut forgotten, 3);
        assert_eq!(
            forgotten.keys().collect::<Vec<_>>(),
            ["/books/2.epub", "/books/3.epub", "/books/4.epub"]
        );
    }

    #[test]
    fn a_corrupt_file_reads_as_no_state_and_is_set_aside_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE_NAME), b"{ not json").unwrap();

        assert!(load(dir.path(), "/books/a.epub", "", "").is_none());
        save(dir.path(), entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();
        assert!(load(dir.path(), "/books/a.epub", "", "").is_some());

        // 元のファイルは上書きせず、新しいファイルの隣に残す
        let aside: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".broken.json"))
            .collect();
        assert_eq!(aside.len(), 1);
        assert!(aside[0]
            .file_name()
            .to_string_lossy()
            .starts_with("reading-state."));
        assert_eq!(fs::read(aside[0].path()).unwrap(), b"{ not json");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_read_now_is_not_written_over() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();
        let file = dir.path().join(FILE_NAME);
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        // root はそれでも読めてしまい、試すことが無くなる
        let readable = fs::read(&file).is_ok();

        let result = save(dir.path(), entry("/books/b.epub", "2026-01-02T00:00:00Z"));
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        if readable {
            return;
        }
        assert!(result.is_err());
        assert!(load(dir.path(), "/books/a.epub", "", "").is_some());
    }

    #[test]
    fn the_file_stays_small_enough_to_be_read_back() {
        let dir = tempfile::tempdir().unwrap();
        // 本 1 冊が約 18 KB なので、250 冊は 4 MiB に収まらない
        const LIMIT: u64 = 4 * 1024 * 1024;
        let mut file = StateFile::default();
        for i in 0..250 {
            let path = format!("/books/{i:03}.epub");
            let mut state = entry(
                &path,
                &format!("2026-01-01T00:{:02}:{:02}Z", i / 60, i % 60),
            );
            state.title = "見".repeat(MAX_TEXT_CHARS);
            state.author = "出".repeat(MAX_TEXT_CHARS);
            state.identifier = "識".repeat(MAX_TEXT_CHARS);
            file.books.insert(path, state);
        }
        write_within(dir.path(), &mut file, "/books/000.epub", LIMIT).unwrap();

        let size = fs::metadata(dir.path().join(FILE_NAME)).unwrap().len();
        assert!(size <= LIMIT);
        // 新しいものは残り、古いものが落ちた (保存中のものは落ちない)。ファイルもまだ読める
        assert!(load(dir.path(), "/books/249.epub", "", "").is_some());
        assert!(load(dir.path(), "/books/000.epub", "", "").is_some());
        assert!(load(dir.path(), "/books/001.epub", "", "").is_none());
    }

    #[test]
    fn os_storage_full_does_not_drop_older_books_or_overwrite_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("/books/old.epub", "2026-01-01T00:00:00Z")).unwrap();
        let original = fs::read(file_path(dir.path())).unwrap();

        let mut file = StateFile::default();
        file.books.insert(
            "/books/old.epub".to_string(),
            entry("/books/old.epub", "2026-01-01T00:00:00Z"),
        );
        file.books.insert(
            "/books/new.epub".to_string(),
            entry("/books/new.epub", "2026-01-02T00:00:00Z"),
        );

        let err = write_within_with(dir.path(), &mut file, "/books/new.epub", |_, _| {
            Err(shared_file::WriteError::Io(std::io::Error::new(
                std::io::ErrorKind::StorageFull,
                "no space left on device",
            )))
        })
        .unwrap_err();

        assert_eq!(err.kind(), std::io::ErrorKind::StorageFull);
        assert!(file.books.contains_key("/books/old.epub"));
        assert!(file.books.contains_key("/books/new.epub"));
        assert_eq!(fs::read(file_path(dir.path())).unwrap(), original);
    }

    #[test]
    fn the_position_within_a_chapter_is_kept_and_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        state.chapter_progress = Some(0.25);
        state.chapter_text_offset = Some(1200);
        save(dir.path(), state).unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.chapter_progress, Some(0.25));
        assert_eq!(loaded.chapter_text_offset, Some(1200));

        let mut state = entry("/books/b.epub", "2026-01-01T00:00:00Z");
        state.chapter_progress = Some(f64::NAN);
        save(dir.path(), state).unwrap();
        assert_eq!(
            load(dir.path(), "/books/b.epub", "", "")
                .unwrap()
                .chapter_progress,
            Some(0.0)
        );
    }

    #[test]
    fn values_from_the_frontend_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let mut state = entry("/books/a.epub", "2026-01-01T00:00:00Z");
        state.title = format!("{}\n{}", "x".repeat(MAX_TEXT_CHARS * 2), "tail");
        state.progress = 7.5;
        state.fingerprint = "../../etc/passwd".into();
        save(dir.path(), state).unwrap();

        let loaded = load(dir.path(), "/books/a.epub", "", "").unwrap();
        assert_eq!(loaded.title.chars().count(), MAX_TEXT_CHARS);
        assert_eq!(loaded.progress, 1.0);
        assert_eq!(loaded.fingerprint, "");
    }

    #[test]
    fn a_book_with_no_path_is_not_stored() {
        let dir = tempfile::tempdir().unwrap();
        save(dir.path(), entry("", "2026-01-01T00:00:00Z")).unwrap();
        assert!(recent(dir.path(), 10).is_empty());
    }

    #[test]
    fn every_book_read_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = StateFile::default();
        for i in 0..2000 {
            let path = format!("/books/{i:04}.epub");
            let at = format!(
                "2026-01-01T{:02}:{:02}:{:02}Z",
                i / 3600,
                i / 60 % 60,
                i % 60
            );
            file.books.insert(path.clone(), entry(&path, &at));
        }
        write_file(dir.path(), &mut file, "").unwrap();
        save(dir.path(), entry("/books/new.epub", "2026-02-01T00:00:00Z")).unwrap();

        assert_eq!(recent(dir.path(), usize::MAX).len(), 2001);
        assert!(load(dir.path(), "/books/0000.epub", "", "").is_some());
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_written_for_this_user_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let shared = dir.path().join("shared");
        save(&shared, entry("/books/a.epub", "2026-01-01T00:00:00Z")).unwrap();

        let dir_mode = fs::metadata(&shared).unwrap().permissions().mode();
        let file_mode = fs::metadata(shared.join(FILE_NAME))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(dir_mode & 0o777, 0o700);
        assert_eq!(file_mode & 0o777, 0o600);
    }
}

/// Hayate Library と共有する形 (shared-format/)
#[cfg(test)]
mod shared_format_tests {
    use super::*;

    #[test]
    fn writes_the_shared_reading_state_file() {
        crate::shared_format::assert_writes::<StateFile>("reading-state.json");
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の reading_state.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{number, string, vectors};

    #[test]
    fn names_and_limits_are_the_shared_ones() {
        let c = vectors("constants");
        assert_eq!(SHARED_DIR, string(&c["sharedDir"], "sharedDir"));
        assert_eq!(
            FILE_NAME,
            string(&c["files"]["readingState"], "readingState")
        );
        assert_eq!(
            MAX_FILE_BYTES,
            number(
                &c["limits"]["readingStateFileBytes"],
                "readingStateFileBytes"
            )
        );
    }

    #[test]
    fn a_file_from_a_newer_version_is_neither_read_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let body = crate::shared_format::newer_file("readingState");
        fs::write(dir.path().join(FILE_NAME), &body).unwrap();

        // 読むときは、無いのと同じ
        assert!(load(dir.path(), "/books/a.epub", "", "").is_none());
        assert!(recent(dir.path(), 10).is_empty());
        // 書き直す操作は、どれも断られ、ファイルは変わらず、退避もされない
        let book = BookState {
            path: "/books/a.epub".into(),
            ..BookState::default()
        };
        for result in [
            save(dir.path(), book),
            forget(dir.path(), "/books/a.epub", "2026-01-01T00:00:00Z"),
        ] {
            let err = result.unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::Unsupported);
        }
        assert_eq!(
            fs::read_to_string(dir.path().join(FILE_NAME)).unwrap(),
            body
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn the_version_written_is_the_shared_one() {
        let c = vectors("constants");
        assert_eq!(
            u64::from(FORMAT_VERSION),
            number(&c["formatVersions"]["readingState"], "readingState")
        );
    }
}
