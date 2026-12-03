// 本をどこまで読んだかと、本に付けた印を、リーダーを使うどの端末でも同じにする。
//
// サーバーは無い。利用者が、ほかの何か (ファイル同期サービスや NAS の共有など) で端末の間をすでに同じに保っているフォルダを選び、各端末はそこに自分の記録を置く。
//
//   <フォルダ>/hayate-sync/devices/<端末 ID>/reader/books/<ハッシュ>.json
//
// 本 1 冊に 1 つのファイルで、名前は本の指紋 (fingerprint.rs) の FNV-1a 64 から決める。本の
// パスは端末ごとに違うが、中身のバイトは同じなので。ファイルには、本をどこまで読んだか
// (または一覧から外した日時) と、しおり・メモ・マーカーを書く。この端末がその本について
// 知っていることすべてで、合わせ終えたほかの端末の記録も含む。
//
// どの端末も自分のフォルダにだけ書き、ほかの端末のフォルダは読む。2 つの端末が
// 同じファイルに書くことは無いので、同期するサービスが 1 つのファイルの 2 つの
// 版から選ぶことも、片方を残して片方を捨てることも無い。記録を合わせるのは代わりにここで
// 行い、どの順に当てても同じ結果になる規則を使う。
//
//   - 本の位置: 最後に読んだもの。同じ日時なら、本の中で進んでいる方 (読了、次に本全体の
//     進み具合が大きい方)。それも同じなら、この端末のもの、ほかの端末の間では名前の小さい
//     端末のもの (reading_state::merge_remote)
//   - 印: どれかの端末が持つすべての印。それぞれ新しい方の変更をとり、最後に変えた後で
//     外したものを除く (annotations::merge)
//
// ほかの端末の記録は、本を開いたときと、最初の画面が読んだ本を並べるときに、この端末の
// 共有ファイルに合わせる (`pull`)。この端末のフォルダは、変えるたびに書く (`export`)。
// フォルダにパスは書かず、フォルダから読んだものをパスとして使うこともしない。本はいつも、
// ここで開いたファイル。
//
// ほかの端末が書いたものは、手で編集したファイルと同じように読む。大きさを押さえ、
// シンボリックリンクは辿らず、どの値も画面が送るものと同じ確認を通す。
//
// Hayate Library も同じフォルダを読む (向こうの src/sync.rs)。ほかの端末で
// 読んだものを出すため。ここでフィールドやファイルの名前を変えることは、向こうも
// 変えることになる。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::annotations::{self, BookAnnotations, RemoteBook};
use crate::clock::Limit;
use crate::epub::types::{clean_creators, Creator};
use crate::fingerprint;
use crate::reading_state::{self, BookState, ForgottenBook};
use crate::shared_file::{self, clamp_text};

/// 設定。Hayate Library と共有するフォルダに置く。ほかの共有ファイルと違ってどちらの
/// アプリも書くが、書くのは利用者が設定を変えたときだけ。
const SETTINGS_FILE: &str = "sync.json";
/// 利用者が選んだフォルダの中に、アプリが作るフォルダ
const SYNC_DIR: &str = "hayate-sync";
const DEVICES_DIR: &str = "devices";
/// 端末のフォルダのうち、このアプリの分 (Hayate Library の分は `library`)
const APP_DIR: &str = "reader";
const BOOKS_DIR: &str = "books";
/// 端末のフォルダの、このアプリの分に置く、この端末の読書の記録 (reading_log.rs)
const READING_LOG_FILE: &str = "reading-log.json";
const MAX_SETTINGS_BYTES: u64 = 64 * 1024;
/// 本の記録は印を持ち、印自体の上限は 64 MiB
const MAX_BOOK_BYTES: u64 = 65 * 1024 * 1024;
/// 1 冊について、ほかの端末のフォルダから読む記録の大きさの合計の上限。端末ごとの上限
/// (`MAX_BOOK_BYTES`) の 2 つ分。1 冊の記録は、数百件の印を付けた本でも 1 MiB に届かず、
/// 端末の数の上限 (`MAX_DEVICES`) の 64 台がどれも 1 MiB なら 64 MiB で、これに収まる。
/// 超えたら (細工したフォルダ・手で編集したファイル)、残りの端末は今回は読まない。1 台ずつ読んで
/// すぐ手放すので、メモリを使うのは最大の 1 台分だけだが、本を開くたびに読むバイト数にも
/// 上限が要る。`shared-format/vectors/constants.json` の `limits.syncBooksTotalBytes`
const MAX_OTHERS_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
/// 受け付けるフォルダの最大の長さ (バイト)
const MAX_FOLDER_BYTES: usize = 4096;
/// 読むほかの端末の数。誰が持つよりもずっと多い。これより多いフォルダは、アプリが
/// 作ったものではない
const MAX_DEVICES: usize = 64;
const MAX_TEXT_CHARS: usize = 2000;
/// 形を変えたら (欄を足すだけでも) 上げる。これより新しい版のファイルは、このビルドは読まず、
/// 書き直さない (shared_file.rs)。ほかの端末の本の記録も同じで、新しい版のものは取り込まない
const FORMAT_VERSION: u32 = 1;

/// 書き出しは 1 つずつ。どれも動いた時点で共有ファイルにあるものを書くので、最後に
/// 動いたものが最新を残す。
static EXPORT_LOCK: Mutex<()> = Mutex::new(());

/// 利用者が設定したこと。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    version: u32,
    /// 選んだフォルダ。同期をオフにしていれば空
    pub folder: String,
    /// フォルダの中でのこの端末の名前。16 桁の 16 進数で、はじめてフォルダを選んだときに
    /// 作り、同期をオフにしても残す。もう一度オンにしたときに、同じ場所で続けられるように
    pub device_id: String,
}

/// 設定したとおりの同期。フォルダと、その中でのこの端末の名前。
#[derive(Clone, Debug, PartialEq)]
pub struct Sync {
    root: PathBuf,
    device: String,
}

/// 端末がフォルダに記録する形の本。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncedBook {
    pub version: u32,
    pub fingerprint: String,
    pub identifier: String,
    pub title: String,
    pub author: String,
    /// 表示用の著者の一覧 (`BookState::authors` と同じ)
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub authors: Vec<Creator>,
    /// どこまで読んだか (パスは持たない)。そこで一度も読んでいないか、一覧から外したなら
    /// None
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<BookState>,
    /// 読んだ本の一覧から外していて、その後読んでいなければ、外した日時
    #[serde(skip_serializing_if = "String::is_empty")]
    pub forgotten_at: String,
    /// しおり・メモ・マーカー (パスは持たない)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub annotations: Option<BookAnnotations>,
}

fn settings_file(shared: &Path) -> PathBuf {
    shared.join(SETTINGS_FILE)
}

/// 設定。使えるものが無ければ無し。
pub fn load_settings(shared: &Path) -> Settings {
    let mut settings: Settings =
        shared_file::read_versioned(&settings_file(shared), MAX_SETTINGS_BYTES, FORMAT_VERSION)
            .unwrap_or_default();
    if !is_device_id(&settings.device_id) {
        settings.device_id.clear();
    }
    if !is_usable_folder(&settings.folder) {
        settings.folder.clear();
    }
    settings
}

/// フォルダを受け付けなかった理由
#[derive(Debug)]
pub enum FolderError {
    /// そこにあるフォルダの絶対パスではない
    NotAFolder,
    /// フォルダだが、中にアプリのフォルダを作れなかった
    Io(std::io::Error),
}

impl std::fmt::Display for FolderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotAFolder => write!(f, "not a folder"),
            Self::Io(err) => write!(f, "{err}"),
        }
    }
}

/// `folder` で同期する。None なら同期をやめる。フォルダはすでにある必要があり、その中に
/// アプリのフォルダを作る。
pub fn set_folder(shared: &Path, folder: Option<&Path>) -> Result<Settings, FolderError> {
    let file = settings_file(shared);
    let mut settings: Settings =
        shared_file::read_versioned_for_update(&file, MAX_SETTINGS_BYTES, FORMAT_VERSION)
            .map_err(FolderError::Io)?;
    match folder {
        Some(folder) => {
            let text = folder.to_str().unwrap_or_default();
            if !is_usable_folder(text) || !folder.is_dir() {
                return Err(FolderError::NotAFolder);
            }
            if !is_device_id(&settings.device_id) {
                settings.device_id = new_device_id();
            }
            let sync = Sync {
                root: folder.join(SYNC_DIR),
                device: settings.device_id.clone(),
            };
            // 書き込めないなら、最初の保存のときではなく今分かるようにする
            sync.own_books_dir().map_err(FolderError::Io)?;
            settings.folder = text.to_string();
        }
        None => settings.folder.clear(),
    }
    settings.version = FORMAT_VERSION;
    shared_file::write_json(&file, &settings).map_err(FolderError::Io)?;
    Ok(settings)
}

fn is_usable_folder(folder: &str) -> bool {
    !folder.is_empty()
        && folder.len() <= MAX_FOLDER_BYTES
        && !folder.chars().any(char::is_control)
        && Path::new(folder).is_absolute()
}

/// 16 桁の小文字の 16 進数
fn is_device_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// ほかの端末とまず重ならない、この端末の名前。標準ライブラリのハッシャーは OS の乱数で種を
/// 決め、さらに時刻とプロセスも混ぜる。
fn new_device_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hasher.write_u128(nanos);
    hasher.write_u32(std::process::id());
    format!("{:016x}", hasher.finish())
}

impl Sync {
    /// `settings` のとおりの同期。同期をオフにしていれば None。
    pub fn from_settings(settings: &Settings) -> Option<Self> {
        (is_usable_folder(&settings.folder) && is_device_id(&settings.device_id)).then(|| Self {
            root: Path::new(&settings.folder).join(SYNC_DIR),
            device: settings.device_id.clone(),
        })
    }

    fn books_dir(&self, device: &str) -> PathBuf {
        self.root
            .join(DEVICES_DIR)
            .join(device)
            .join(APP_DIR)
            .join(BOOKS_DIR)
    }

    /// この端末の本の記録を書く。ファイルの中身と同じなら書かない。変わっていないファイルを、
    /// すべての端末に回し直さないため。
    /// この端末の本のフォルダ。無ければ作る。
    fn own_books_dir(&self) -> std::io::Result<PathBuf> {
        let folder = self.root.parent().unwrap_or_else(|| Path::new("."));
        ensure_real_dirs(
            folder,
            &[SYNC_DIR, DEVICES_DIR, &self.device, APP_DIR, BOOKS_DIR],
        )
    }

    /// この端末の読書の記録 (reading_log.rs のファイルのバイト列) を、そのまま書く。ほかの端末の
    /// 分は足さない。中身が同じなら書かない
    fn write_reading_log(&self, data: &[u8]) -> std::io::Result<()> {
        let folder = self.root.parent().unwrap_or_else(|| Path::new("."));
        let dir = ensure_real_dirs(folder, &[SYNC_DIR, DEVICES_DIR, &self.device, APP_DIR])?;
        let file = dir.join(READING_LOG_FILE);
        let on_disk = fs::symlink_metadata(&file)
            .ok()
            .filter(|meta| meta.is_file())
            .and_then(|_| fs::read(&file).ok());
        if let Some(on_disk) = &on_disk {
            if on_disk == data {
                return Ok(());
            }
            if let Some(found) =
                shared_file::newer_version(on_disk, crate::reading_log::FORMAT_VERSION)
            {
                return Err(shared_file::newer_error(
                    &file,
                    found,
                    crate::reading_log::FORMAT_VERSION,
                ));
            }
        }
        shared_file::write_private_file_atomically(&file, data)
    }

    fn write(&self, book: &SyncedBook) -> std::io::Result<()> {
        let data = serde_json::to_vec(book).map_err(std::io::Error::other)?;
        if data.len() as u64 > MAX_BOOK_BYTES {
            return Err(std::io::Error::other(
                "a book's record is too large to sync",
            ));
        }
        let file = self.own_books_dir()?.join(file_name(&book.fingerprint));
        let on_disk = fs::symlink_metadata(&file)
            .ok()
            .filter(|meta| meta.is_file())
            .and_then(|_| fs::read(&file).ok());
        if let Some(on_disk) = &on_disk {
            if *on_disk == data {
                return Ok(());
            }
            // この端末の、より新しい版のビルドが書いたものは、古いビルドの書き出しで置き換えない
            if let Some(found) = shared_file::newer_version(on_disk, FORMAT_VERSION) {
                return Err(shared_file::newer_error(&file, found, FORMAT_VERSION));
            }
        }
        shared_file::write_private_file_atomically(&file, &data)
    }

    /// この指紋の本についての、`device` の記録 1 つ。使えなければ None。`spent` は、この取り込みで
    /// ここまでに読んだバイト数 (ファイルの大きさ)。これを足して `budget` を超えるなら、読まずに
    /// `Err(())` (残りの端末も読まない)
    fn other(
        &self,
        device: &str,
        fingerprint: &str,
        spent: &mut u64,
        budget: u64,
    ) -> Result<Option<SyncedBook>, ()> {
        let file = self.books_dir(device).join(file_name(fingerprint));
        let Some(size) = fs::symlink_metadata(&file)
            .ok()
            .filter(|meta| meta.is_file())
            .map(|meta| meta.len().min(MAX_BOOK_BYTES))
        else {
            return Ok(None);
        };
        if spent.saturating_add(size) > budget {
            return Err(());
        }
        *spent += size;
        Ok(
            shared_file::read_versioned::<Option<SyncedBook>>(
                &file,
                MAX_BOOK_BYTES,
                FORMAT_VERSION,
            )
            .ok()
            .flatten()
            .and_then(sanitize)
            .filter(|book| book.fingerprint == fingerprint),
        )
    }

    /// この指紋の本についての、ほかの端末の記録すべて (端末の名前の順)。テストで中身を確かめる
    /// ためのもので、取り込み (`pull`) は 1 台ずつ読んで合わせる
    #[cfg(test)]
    fn others(&self, fingerprint: &str) -> Vec<SyncedBook> {
        self.other_devices()
            .iter()
            .filter_map(|device| {
                self.other(device, fingerprint, &mut 0, u64::MAX)
                    .ok()
                    .flatten()
            })
            .collect()
    }

    /// ここにフォルダを持つほかの端末。順番は変わらない。
    fn other_devices(&self) -> Vec<String> {
        let Ok(entries) = fs::read_dir(self.root.join(DEVICES_DIR)) else {
            return Vec::new();
        };
        let mut devices: Vec<String> = entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| is_device_id(name) && *name != self.device)
            .collect();
        devices.sort();
        devices.truncate(MAX_DEVICES);
        devices
    }
}

/// `folder` の中に `parts` のフォルダを 1 段ずつ作り、いちばん奥を返す。
///
/// 同期フォルダはほかの端末も書くので、`hayate-sync/devices/<端末 ID>/…` の途中が
/// シンボリックリンクにすり替えられているかもしれない。辿ると、リンク先のフォルダの権限を
/// 変え、そこにファイルを置いてしまう。どの段も本物のフォルダであることを確かめ、そうで
/// なければ書かない。利用者が選んだフォルダ (`folder`) そのものはリンクでもよいが、
/// 無ければ作らない (外れた NAS のマウント先に書き始めないように)。
fn ensure_real_dirs(folder: &Path, parts: &[&str]) -> std::io::Result<PathBuf> {
    if !folder.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("{} is not a folder", folder.display()),
        ));
    }
    let mut dir = folder.to_path_buf();
    for part in parts {
        dir.push(part);
        match fs::create_dir(&dir) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err),
        }
        if !fs::symlink_metadata(&dir)?.file_type().is_dir() {
            return Err(std::io::Error::other(format!(
                "{} is not a real folder",
                dir.display()
            )));
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

/// 端末のフォルダの中の、本のファイル
fn file_name(fingerprint: &str) -> String {
    format!("{}.json", fingerprint::hash_hex(fingerprint.as_bytes()))
}

/// フォルダから読んだ記録を、使える形にしたもの。本を指していなければ None。
fn sanitize(mut book: SyncedBook) -> Option<SyncedBook> {
    if !fingerprint::is_valid(&book.fingerprint) {
        return None;
    }
    book.identifier = clamp_text(book.identifier, MAX_TEXT_CHARS);
    book.title = clamp_text(book.title, MAX_TEXT_CHARS);
    book.author = clamp_text(book.author, MAX_TEXT_CHARS);
    book.authors = clean_creators(book.authors);
    book.forgotten_at = clamp_text(book.forgotten_at, 64);
    book.state = book.state.map(|state| {
        let mut state = reading_state::sanitize(state);
        state.path.clear();
        state
    });
    book.annotations = book.annotations.map(|marks| {
        let mut marks = annotations::sanitize(marks);
        marks.path.clear();
        marks
    });
    Some(book)
}

/// フォルダに入れる形の、この端末の本の記録。共有ファイルがその本について持つもので、パスは
/// 除く。何も無いか、本にほかの場所で見分けるための指紋が無ければ None。
fn synced_book(
    fingerprint: &str,
    state: Option<BookState>,
    forgotten: Option<ForgottenBook>,
    marks: Option<BookAnnotations>,
) -> Option<SyncedBook> {
    let fingerprint = [
        Some(fingerprint),
        state.as_ref().map(|state| state.fingerprint.as_str()),
        marks.as_ref().map(|marks| marks.fingerprint.as_str()),
        forgotten.as_ref().map(|book| book.fingerprint.as_str()),
    ]
    .into_iter()
    .flatten()
    .find(|fingerprint| fingerprint::is_valid(fingerprint))?
    .to_string();
    if state.is_none() && forgotten.is_none() && marks.is_none() {
        return None;
    }
    let (identifier, title, author, authors) = match (&state, &marks, &forgotten) {
        (Some(state), _, _) => (
            &state.identifier,
            &state.title,
            &state.author,
            &state.authors,
        ),
        (None, Some(marks), _) => (
            &marks.identifier,
            &marks.title,
            &marks.author,
            &marks.authors,
        ),
        (None, None, Some(book)) => (
            &book.identifier,
            &String::new(),
            &String::new(),
            &Vec::new(),
        ),
        (None, None, None) => return None,
    };
    Some(SyncedBook {
        version: FORMAT_VERSION,
        identifier: identifier.clone(),
        title: title.clone(),
        author: author.clone(),
        authors: authors.clone(),
        forgotten_at: match (&state, &forgotten) {
            (None, Some(book)) => book.forgotten_at.clone(),
            _ => String::new(),
        },
        state: state.map(|mut state| {
            state.path.clear();
            state
        }),
        annotations: marks.map(|mut marks| {
            marks.path.clear();
            marks.version = 0;
            marks
        }),
        fingerprint,
    })
}

/// この端末の本の記録を、そのフォルダに書く。今の共有ファイルの内容を書く。
pub fn export(
    shared: &Path,
    sync: &Sync,
    path: &str,
    identifier: &str,
    fingerprint: &str,
) -> std::io::Result<()> {
    let _one_at_a_time = EXPORT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = reading_state::load(shared, path, identifier, fingerprint);
    let forgotten = reading_state::forgotten(shared, path);
    let marks = annotations::load(shared, path, identifier, fingerprint);
    match synced_book(fingerprint, state, forgotten, marks) {
        Some(book) => sync.write(&book),
        None => Ok(()),
    }
}

/// この端末の読書の記録を、同期のフォルダに書く。記録が無ければ何もしない
pub fn export_reading_log(shared: &Path, sync: &Sync) -> std::io::Result<()> {
    let _one_at_a_time = EXPORT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match crate::reading_log::bytes_to_sync(shared) {
        Some(data) => sync.write_reading_log(&data),
        None => Ok(()),
    }
}

/// この端末が記録を持つすべての本の記録を書く。フォルダを選んだときに行い、ここでこれまでに
/// 読んだものが、ほかの端末から見えるようにする。
pub fn export_all(shared: &Path, sync: &Sync) {
    if let Err(err) = export_reading_log(shared, sync) {
        log::warn!("Could not sync the reading log: {err}");
    }
    let (states, forgotten) = reading_state::all(shared);
    let books = states
        .into_iter()
        .map(|state| (state.path, state.identifier, state.fingerprint))
        .chain(
            forgotten
                .into_iter()
                .map(|book| (book.path, book.identifier, book.fingerprint)),
        )
        .chain(annotations::recorded(shared));
    let mut done = HashSet::new();
    for (path, identifier, fingerprint) in books {
        if !fingerprint::is_valid(&fingerprint) || !done.insert(fingerprint.clone()) {
            continue;
        }
        if let Err(err) = export(shared, sync, &path, &identifier, &fingerprint) {
            log::warn!("Could not sync {path}: {err}");
        }
    }
}

/// この端末の本の記録 (位置と印) を、ほかの端末の記録に合わせて新しくし、それで何か
/// 変わったら、この端末の記録を書き直す。`path` はこの端末での本の場所。何か変わったら true。
///
/// ほかの端末の記録は 1 台ずつ読み、すぐ合わせて手放す。日時が今 + 24 時間より後の項目は、
/// 今回は無いものとして扱う (`clock.rs`)。
pub fn pull(
    shared: &Path,
    sync: &Sync,
    path: &str,
    identifier: &str,
    fingerprint: &str,
) -> std::io::Result<bool> {
    pull_within(
        shared,
        sync,
        path,
        identifier,
        fingerprint,
        &Limit::now(),
        MAX_OTHERS_TOTAL_BYTES,
    )
}

/// [`pull`] の、限度と読む大きさの合計の上限を決められる版 (テスト用に分けてある)
fn pull_within(
    shared: &Path,
    sync: &Sync,
    path: &str,
    identifier: &str,
    fingerprint: &str,
    limit: &Limit,
    budget: u64,
) -> std::io::Result<bool> {
    if !fingerprint::is_valid(fingerprint) {
        return Ok(false);
    }
    let mut latest = reading_state::LatestRemote::default();
    let mut marks: Option<annotations::RemoteMerge> = None;
    let mut spent = 0;
    let mut seen = false;
    for device in sync.other_devices() {
        let book = match sync.other(&device, fingerprint, &mut spent, budget) {
            Ok(Some(book)) => book,
            Ok(None) => continue,
            Err(()) => {
                log::warn!(
                    "Stopped reading the other computers' records of a book: more than {budget} bytes"
                );
                break;
            }
        };
        seen = true;
        latest.offer(book.state, &book.forgotten_at, limit);
        if let Some(remote) = book.annotations {
            // 本の名前は、記録のあった最初の端末のもの (印がまだ無い本の名前にする)
            marks
                .get_or_insert_with(|| {
                    annotations::RemoteMerge::begin(
                        shared,
                        &RemoteBook {
                            path,
                            identifier,
                            fingerprint,
                            title: &book.title,
                            author: &book.author,
                            authors: &book.authors,
                        },
                        limit,
                    )
                })
                .add(remote);
        }
    }
    if !seen {
        return Ok(false);
    }
    let mut changed =
        reading_state::merge_remote(shared, path, identifier, fingerprint, latest, limit)?;
    if let Some(marks) = marks {
        changed |= marks
            .finish()
            .map_err(|err| std::io::Error::other(err.to_string()))?;
    }
    if changed {
        export(shared, sync, path, identifier, fingerprint)?;
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{Bookmark, DeletedMark};

    const FP: &str = "v1:2:00000000000000aa";
    const T1: &str = "2026-01-01T00:00:00.000Z";
    const T2: &str = "2026-01-02T00:00:00.000Z";
    const T3: &str = "2026-01-03T00:00:00.000Z";

    /// 端末 1 台。その共有フォルダと、同期フォルダの中のその端末の分
    pub(super) struct Computer {
        pub(super) shared: PathBuf,
        pub(super) sync: Sync,
    }

    pub(super) fn computer(root: &Path, name: &str, folder: &Path) -> Computer {
        let shared = root.join(name);
        fs::create_dir_all(&shared).unwrap();
        let settings = set_folder(&shared, Some(folder)).unwrap();
        Computer {
            sync: Sync::from_settings(&settings).unwrap(),
            shared,
        }
    }

    fn state(path: &str, chapter: usize, last_read_at: &str) -> BookState {
        BookState {
            path: path.into(),
            fingerprint: FP.into(),
            title: "猫".into(),
            chapter_index: chapter,
            last_read_at: last_read_at.into(),
            ..BookState::default()
        }
    }

    fn marks(path: &str, bookmarks: Vec<Bookmark>, deleted: Vec<DeletedMark>) -> BookAnnotations {
        BookAnnotations {
            path: path.into(),
            fingerprint: FP.into(),
            title: "猫".into(),
            bookmarks,
            deleted,
            ..BookAnnotations::default()
        }
    }

    fn bookmark(id: &str, at: &str) -> Bookmark {
        Bookmark {
            id: id.into(),
            updated_at: at.into(),
            ..Bookmark::default()
        }
    }

    fn ids(marks: &BookAnnotations) -> Vec<&str> {
        marks
            .bookmarks
            .iter()
            .map(|mark| mark.id.as_str())
            .collect()
    }

    #[test]
    fn a_folder_is_taken_and_this_computer_named_once() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();

        let first = set_folder(dir.path(), Some(&folder)).unwrap();
        assert!(is_device_id(&first.device_id));
        assert_eq!(load_settings(dir.path()), first);

        // オフにしてからまたオンにしても、端末は名前を保つ
        let off = set_folder(dir.path(), None).unwrap();
        assert!(off.folder.is_empty() && Sync::from_settings(&off).is_none());
        let again = set_folder(dir.path(), Some(&folder)).unwrap();
        assert_eq!(again.device_id, first.device_id);

        assert!(matches!(
            set_folder(dir.path(), Some(&folder.join("missing"))),
            Err(FolderError::NotAFolder)
        ));
        assert!(matches!(
            set_folder(dir.path(), Some(Path::new("relative"))),
            Err(FolderError::NotAFolder)
        ));
    }

    /// この端末の読書の記録は、そのまま端末のフォルダに置く。ほかの端末の分は足さず、新しい版の
    /// ファイルは置き換えない
    #[test]
    fn the_reading_log_is_copied_as_it_is_and_never_merged() {
        use crate::reading_log::{self, Delta};
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let phone = computer(dir.path(), "phone", &folder);
        let add = |shared: &Path, seconds| {
            reading_log::add(
                shared,
                Delta {
                    fingerprint: FP.into(),
                    day: "2026-01-01".into(),
                    seconds,
                    ..Delta::default()
                },
            )
            .unwrap()
        };
        // 記録が無ければ何も書かない
        export_reading_log(&laptop.shared, &laptop.sync).unwrap();
        let own_log = |c: &Computer| {
            folder
                .join("hayate-sync/devices")
                .join(&c.sync.device)
                .join("reader/reading-log.json")
        };
        assert!(!own_log(&laptop).exists());

        add(&laptop.shared, 60);
        add(&phone.shared, 30);
        export_reading_log(&laptop.shared, &laptop.sync).unwrap();
        export_reading_log(&phone.shared, &phone.sync).unwrap();
        let copy = |c: &Computer| {
            fs::read(
                c.sync
                    .own_books_dir()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .join("reading-log.json"),
            )
            .unwrap()
        };
        // それぞれ自分の分だけ (30 秒と 60 秒。90 秒にはならない)
        assert_eq!(
            copy(&laptop),
            fs::read(laptop.shared.join("reading-log.json")).unwrap()
        );
        assert_eq!(
            copy(&phone),
            fs::read(phone.shared.join("reading-log.json")).unwrap()
        );
        assert_ne!(copy(&laptop), copy(&phone));

        // この端末の読書の記録が変われば、置き直す
        add(&laptop.shared, 60);
        export_reading_log(&laptop.shared, &laptop.sync).unwrap();
        assert_eq!(
            copy(&laptop),
            fs::read(laptop.shared.join("reading-log.json")).unwrap()
        );

        // この端末のフォルダに新しい版のファイルがあれば、置き換えない
        let own = laptop
            .sync
            .own_books_dir()
            .unwrap()
            .parent()
            .unwrap()
            .join("reading-log.json");
        fs::write(&own, crate::shared_format::newer_file("readingLog")).unwrap();
        add(&laptop.shared, 5);
        let err = export_reading_log(&laptop.shared, &laptop.sync).unwrap_err();
        assert!(shared_file::is_newer_error(&err));
        assert_eq!(
            fs::read_to_string(&own).unwrap(),
            crate::shared_format::newer_file("readingLog")
        );
    }

    /// 同期フォルダの中の、この端末のフォルダがほかの場所へのリンクにすり替えられていたら、
    /// リンク先には何も書かず、権限も変えない
    #[cfg(unix)]
    #[test]
    fn a_link_planted_in_this_computers_folder_is_not_followed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        reading_state::save(&laptop.shared, state("/home/a/猫.epub", 7, T2)).unwrap();

        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::set_permissions(&elsewhere, fs::Permissions::from_mode(0o755)).unwrap();
        let app_dir = folder
            .join(SYNC_DIR)
            .join(DEVICES_DIR)
            .join(&laptop.sync.device)
            .join(APP_DIR);
        fs::remove_dir_all(&app_dir).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &app_dir).unwrap();

        assert!(export(&laptop.shared, &laptop.sync, "/home/a/猫.epub", "", FP).is_err());
        assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
        let mode = fs::metadata(&elsewhere).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        assert!(matches!(
            set_folder(&laptop.shared, Some(&folder)),
            Err(FolderError::Io(_))
        ));
    }

    #[test]
    fn a_book_read_on_one_computer_opens_where_it_was_left_on_another() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        reading_state::save(&laptop.shared, state("/home/a/猫.epub", 7, T2)).unwrap();
        export(&laptop.shared, &laptop.sync, "/home/a/猫.epub", "", FP).unwrap();

        // デスクトップでは本が別の場所にあり、読んだのはもっと手前まで
        reading_state::save(&desktop.shared, state("/mnt/books/猫.epub", 2, T1)).unwrap();
        pull(&desktop.shared, &desktop.sync, "/mnt/books/猫.epub", "", FP).unwrap();
        let there = reading_state::load(&desktop.shared, "/mnt/books/猫.epub", "", FP).unwrap();
        assert_eq!(there.chapter_index, 7);
        assert_eq!(
            there.path, "/mnt/books/猫.epub",
            "the path is this computer's"
        );

        // そしてフォルダの中のデスクトップの記録も、今はそうなっている
        let written = desktop
            .sync
            .books_dir(&desktop.sync.device)
            .join(file_name(FP));
        let raw = fs::read_to_string(written).unwrap();
        assert!(
            !raw.contains("/home/a") && !raw.contains("/mnt/books"),
            "{raw}"
        );
    }

    #[test]
    fn a_book_never_opened_here_takes_the_position_from_elsewhere() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        reading_state::save(&laptop.shared, state("/home/a/猫.epub", 4, T1)).unwrap();
        export(&laptop.shared, &laptop.sync, "/home/a/猫.epub", "", FP).unwrap();

        pull(&desktop.shared, &desktop.sync, "/mnt/猫.epub", "", FP).unwrap();
        let there = reading_state::load(&desktop.shared, "/mnt/猫.epub", "", FP).unwrap();
        assert_eq!(there.chapter_index, 4);
    }

    #[test]
    fn the_authors_of_a_book_travel_to_another_computer_and_an_old_record_has_none() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        let mut read = state("/home/a/猫.epub", 4, T1);
        read.author = "John Doe".into();
        read.authors = vec![
            Creator {
                name: "John Doe".into(),
                role: "aut".into(),
            },
            Creator {
                name: "神西清".into(),
                role: "trl".into(),
            },
        ];
        reading_state::save(&laptop.shared, read).unwrap();
        let mut noted = marks("/home/a/猫.epub", vec![bookmark("b1", T1)], vec![]);
        noted.author = "John Doe".into();
        noted.authors = vec![Creator {
            name: "John Doe".into(),
            role: "aut".into(),
        }];
        annotations::save(&laptop.shared, noted).unwrap();
        export(&laptop.shared, &laptop.sync, "/home/a/猫.epub", "", FP).unwrap();

        // 本を開いたことの無いデスクトップの最近読んだ本に、全員の名前が出る
        pull(&desktop.shared, &desktop.sync, "/mnt/猫.epub", "", FP).unwrap();
        let there = annotations::load(&desktop.shared, "/mnt/猫.epub", "", FP).unwrap();
        assert_eq!(there.authors[0].name, "John Doe");
        let recent = reading_state::recent(&desktop.shared, 10);
        assert_eq!(recent[0].author, "John Doe");
        assert_eq!(recent[0].authors.len(), 2);
        assert_eq!(recent[0].authors[1].name, "神西清");
        assert_eq!(recent[0].authors[1].role, "trl");

        // `authors` の無い記録 (相手の古い書き方) も読め、`author` が残る
        let written = laptop
            .sync
            .books_dir(&laptop.sync.device)
            .join(file_name(FP));
        let mut json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&written).unwrap()).unwrap();
        assert!(json["authors"].is_array() && json["state"]["authors"].is_array());
        json.as_object_mut().unwrap().remove("authors");
        json["state"].as_object_mut().unwrap().remove("authors");
        fs::write(&written, json.to_string()).unwrap();
        let old = desktop.sync.others(FP);
        assert_eq!(old[0].author, "John Doe");
        assert!(old[0].authors.is_empty());
        assert!(old[0].state.as_ref().unwrap().authors.is_empty());
    }

    #[test]
    fn the_position_read_last_wins() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        reading_state::save(&laptop.shared, state("/a.epub", 1, T1)).unwrap();
        export(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();
        reading_state::save(&desktop.shared, state("/b.epub", 9, T2)).unwrap();

        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        let there = reading_state::load(&desktop.shared, "/b.epub", "", FP).unwrap();
        assert_eq!(there.chapter_index, 9, "the desktop read it later");
    }

    #[test]
    fn at_the_same_time_the_state_further_along_wins_and_a_full_tie_goes_to_the_smaller_name() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let phone = computer(dir.path(), "phone", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        // 日時も進み具合も同じで、違うのは章だけ: 名前の小さい端末の記録
        reading_state::save(&laptop.shared, state("/a.epub", 1, T2)).unwrap();
        export(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();
        reading_state::save(&phone.shared, state("/p.epub", 2, T2)).unwrap();
        export(&phone.shared, &phone.sync, "/p.epub", "", FP).unwrap();
        let smaller = if laptop.sync.device < phone.sync.device {
            1
        } else {
            2
        };
        pull(&desktop.shared, &desktop.sync, "/d.epub", "", FP).unwrap();
        let got = reading_state::load(&desktop.shared, "/d.epub", "", FP).unwrap();
        assert_eq!(got.chapter_index, smaller);

        // 同じ日時でも進んでいる方が勝つ。この端末の記録も、ほかの端末の進んだ記録に譲る
        let mut ahead = state("/p.epub", 7, T2);
        ahead.progress = 0.7;
        reading_state::save(&phone.shared, ahead).unwrap();
        export(&phone.shared, &phone.sync, "/p.epub", "", FP).unwrap();
        assert!(pull(&desktop.shared, &desktop.sync, "/d.epub", "", FP).unwrap());
        let got = reading_state::load(&desktop.shared, "/d.epub", "", FP).unwrap();
        assert_eq!((got.chapter_index, got.progress), (7, 0.7));
        // この端末の方が進んでいれば、そのまま
        assert!(!pull(&phone.shared, &phone.sync, "/p.epub", "", FP).unwrap());
        // 進み具合の小さいこの端末 (laptop) は、ほかの端末の進んだ記録を採る
        assert!(pull(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap());
        let got = reading_state::load(&laptop.shared, "/a.epub", "", FP).unwrap();
        assert_eq!(got.chapter_index, 7);
    }

    #[test]
    fn a_book_taken_off_the_list_elsewhere_goes_from_this_list_too() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        reading_state::save(&desktop.shared, state("/b.epub", 3, T1)).unwrap();
        reading_state::save(&laptop.shared, state("/a.epub", 3, T1)).unwrap();
        reading_state::forget(&laptop.shared, "/a.epub", T2).unwrap();
        export(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();

        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        assert!(reading_state::load(&desktop.shared, "/b.epub", "", "").is_none());

        // デスクトップでもう一度読むと戻り、戻ったままになる
        reading_state::save(&desktop.shared, state("/b.epub", 5, T3)).unwrap();
        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        assert!(reading_state::load(&desktop.shared, "/b.epub", "", "").is_some());
    }

    #[test]
    fn marks_from_every_computer_are_kept_and_those_taken_away_stay_away() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        // 両方が "old" を持っていた。ノートは "old" を外し、"l" を足した
        annotations::save(
            &laptop.shared,
            marks(
                "/a.epub",
                vec![bookmark("l", T2)],
                vec![DeletedMark {
                    id: "old".into(),
                    deleted_at: T2.into(),
                }],
            ),
        )
        .unwrap();
        export(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();
        annotations::save(
            &desktop.shared,
            marks(
                "/b.epub",
                vec![bookmark("old", T1), bookmark("d", T3)],
                vec![],
            ),
        )
        .unwrap();
        export(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();

        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        pull(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();
        let on_desktop = annotations::load(&desktop.shared, "/b.epub", "", FP).unwrap();
        let on_laptop = annotations::load(&laptop.shared, "/a.epub", "", FP).unwrap();
        let mut desktop_ids = ids(&on_desktop);
        let mut laptop_ids = ids(&on_laptop);
        desktop_ids.sort();
        laptop_ids.sort();
        assert_eq!(desktop_ids, ["d", "l"]);
        assert_eq!(laptop_ids, ["d", "l"]);
        assert_eq!(on_desktop.path, "/b.epub");
    }

    #[test]
    fn pulling_twice_changes_nothing_the_second_time() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);
        let desktop = computer(dir.path(), "desktop", &folder);

        reading_state::save(&laptop.shared, state("/a.epub", 4, T1)).unwrap();
        annotations::save(
            &laptop.shared,
            marks("/a.epub", vec![bookmark("l", T1)], vec![]),
        )
        .unwrap();
        export(&laptop.shared, &laptop.sync, "/a.epub", "", FP).unwrap();

        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        let file = desktop
            .sync
            .books_dir(&desktop.sync.device)
            .join(file_name(FP));
        let before = fs::metadata(&file).unwrap().modified().unwrap();
        let state_before = fs::read(desktop.shared.join("reading-state.json")).unwrap();
        pull(&desktop.shared, &desktop.sync, "/b.epub", "", FP).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), before);
        assert_eq!(
            fs::read(desktop.shared.join("reading-state.json")).unwrap(),
            state_before
        );
    }

    #[test]
    fn what_another_computer_wrote_is_checked_like_a_hand_edited_file() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);

        let other = desktop.sync.books_dir("00000000000000ff");
        fs::create_dir_all(&other).unwrap();
        let mut forged = state("/etc/passwd", 1, T1);
        forged.progress = 5.0;
        let book = SyncedBook {
            fingerprint: FP.into(),
            state: Some(forged),
            ..SyncedBook::default()
        };
        fs::write(
            other.join(file_name(FP)),
            serde_json::to_vec(&book).unwrap(),
        )
        .unwrap();
        // 端末の名前になっていないフォルダは読まない
        let stray = desktop.sync.books_dir("not-a-device");
        fs::create_dir_all(&stray).unwrap();
        fs::write(
            stray.join(file_name(FP)),
            serde_json::to_vec(&book).unwrap(),
        )
        .unwrap();

        let found = desktop.sync.others(FP);
        assert_eq!(found.len(), 1);
        let state = found[0].state.as_ref().unwrap();
        assert_eq!(state.path, "", "a path from elsewhere is never used");
        assert_eq!(state.progress, 1.0);

        // 違う名前の下にある記録を、この本のものとは受け取らない
        fs::write(
            other.join(file_name("v1:2:00000000000000bb")),
            serde_json::to_vec(&book).unwrap(),
        )
        .unwrap();
        assert!(desktop.sync.others("v1:2:00000000000000bb").is_empty());
    }

    #[test]
    fn everything_read_before_is_written_when_a_folder_is_picked() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let laptop = computer(dir.path(), "laptop", &folder);

        reading_state::save(&laptop.shared, state("/a.epub", 4, T1)).unwrap();
        let mut other = marks("/b.epub", vec![bookmark("x", T1)], vec![]);
        other.fingerprint = "v1:3:00000000000000cc".into();
        annotations::save(&laptop.shared, other).unwrap();
        // 指紋の無い本は、ほかの場所で見分けられない
        let mut unknown = state("/c.epub", 1, T1);
        unknown.fingerprint.clear();
        reading_state::save(&laptop.shared, unknown).unwrap();

        export_all(&laptop.shared, &laptop.sync);
        let mut names: Vec<String> = fs::read_dir(laptop.sync.books_dir(&laptop.sync.device))
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        let mut expected = vec![file_name(FP), file_name("v1:3:00000000000000cc")];
        expected.sort();
        assert_eq!(names, expected);
    }

    // ---- 遠い将来の日時と、多数の端末 ----

    const NOW: &str = "2026-01-10T00:00:00.000Z";
    const FAR: &str = "9999-12-31T23:59:59.999Z";
    const GAP: &str = "2099-01-01T00:00:00.000Z";

    fn limit_at(now: &str) -> Limit {
        Limit::from_now_text(now).unwrap()
    }

    /// 端末 `device` (16 桁の 16 進) のフォルダに、この本の記録を置く
    fn put_book(folder: &Path, device: &str, book: &SyncedBook) {
        let dir = folder
            .join(SYNC_DIR)
            .join(DEVICES_DIR)
            .join(device)
            .join(APP_DIR)
            .join(BOOKS_DIR);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(file_name(&book.fingerprint)),
            serde_json::to_vec(book).unwrap(),
        )
        .unwrap();
    }

    fn remote_book(state_at: Option<(&str, usize)>, bookmarks: Vec<Bookmark>) -> SyncedBook {
        SyncedBook {
            version: FORMAT_VERSION,
            fingerprint: FP.into(),
            title: "猫".into(),
            state: state_at.map(|(at, chapter)| state("", chapter, at)),
            annotations: (!bookmarks.is_empty()).then(|| marks("", bookmarks, vec![])),
            ..SyncedBook::default()
        }
    }

    fn pulled(c: &Computer, limit: &Limit, budget: u64) -> bool {
        pull_within(&c.shared, &c.sync, "/mnt/猫.epub", "", FP, limit, budget).unwrap()
    }

    fn chapter(c: &Computer) -> Option<usize> {
        reading_state::load(&c.shared, "/mnt/猫.epub", "", FP).map(|state| state.chapter_index)
    }

    fn mark_ids(c: &Computer) -> Vec<String> {
        let mut ids: Vec<String> = annotations::load(&c.shared, "/mnt/猫.epub", "", FP)
            .map(|marks| marks.bookmarks.into_iter().map(|mark| mark.id).collect())
            .unwrap_or_default();
        ids.sort();
        ids
    }

    /// 遠い将来の日時の記録は今回は使わず、時間が追いつけば次の取り込みで使う。印も、外した印も、
    /// 一覧から外した日時も同じ
    #[test]
    fn records_dated_too_far_ahead_are_left_out_until_time_catches_up() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);
        reading_state::save(&desktop.shared, state("/mnt/猫.epub", 1, T1)).unwrap();
        annotations::save(
            &desktop.shared,
            marks("/mnt/猫.epub", vec![bookmark("mine", T1)], vec![]),
        )
        .unwrap();

        // ほかの端末: 先すぎる位置・しおり・外した印 (自分のしおりを消そうとする)
        let mut broken = remote_book(Some((FAR, 9)), vec![bookmark("far", FAR)]);
        broken.annotations.as_mut().unwrap().deleted = vec![DeletedMark {
            id: "mine".into(),
            deleted_at: FAR.into(),
        }];
        put_book(&folder, "00000000000000a1", &broken);
        assert!(!pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(1));
        assert_eq!(mark_ids(&desktop), ["mine"]);

        // 先すぎる一覧から外した日時も、位置を消さない
        let mut forgotten = remote_book(None, vec![]);
        forgotten.forgotten_at = FAR.into();
        put_book(&folder, "00000000000000a2", &forgotten);
        assert!(!pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(1));

        // 読み込みのたびに今で判定する: 時間が追いつけば (ここでは、記録の日時を 2099 年にして
        // 今も 2099 年にする) 普通に使われる
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);
        reading_state::save(&desktop.shared, state("/mnt/猫.epub", 1, T1)).unwrap();
        annotations::save(
            &desktop.shared,
            marks("/mnt/猫.epub", vec![bookmark("mine", T1)], vec![]),
        )
        .unwrap();
        let mut later = remote_book(Some((GAP, 9)), vec![bookmark("far", GAP)]);
        later.annotations.as_mut().unwrap().deleted = vec![DeletedMark {
            id: "mine".into(),
            deleted_at: GAP.into(),
        }];
        put_book(&folder, "00000000000000a1", &later);
        assert!(!pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(1));
        assert!(pulled(&desktop, &limit_at(GAP), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(9));
        assert_eq!(mark_ids(&desktop), ["far"]);
    }

    #[test]
    fn a_record_just_inside_the_limit_is_used() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);
        reading_state::save(&desktop.shared, state("/mnt/猫.epub", 1, T1)).unwrap();
        put_book(
            &folder,
            "00000000000000a1",
            &remote_book(Some(("2026-01-11T00:00:00.000Z", 5)), vec![]),
        );
        assert!(pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(5));
    }

    /// この端末に先すぎる日時の記録が残っていても (前に時計が狂っていた)、消えない。日時は今として
    /// 扱われ、ほかの端末の、今より前の記録には勝ち、今より後の (24 時間以内の) 記録には負ける
    #[test]
    fn this_computers_own_far_future_records_are_kept_and_count_as_now() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);
        reading_state::save(&desktop.shared, state("/mnt/猫.epub", 9, GAP)).unwrap();
        // 2099 年の印を、そのままファイルに置く (今の限度では先すぎて、`save` は今に直す)
        let mut ahead = marks(
            "/mnt/猫.epub",
            vec![bookmark("mine", GAP), bookmark("both", GAP)],
            vec![],
        );
        ahead.fingerprint = FP.into();
        let wide = limit_at("2200-01-01T00:00:00.000Z");
        annotations::save_within(&desktop.shared, ahead, &wide).unwrap();
        put_book(
            &folder,
            "00000000000000a1",
            &remote_book(Some((T2, 3)), vec![bookmark("both", T2)]),
        );
        assert!(pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(9), "older than now: ours stays");
        let kept = annotations::load(&desktop.shared, "/mnt/猫.epub", "", FP).unwrap();
        assert_eq!(
            mark_ids(&desktop),
            ["both", "mine"],
            "the marks made are not lost"
        );
        assert!(
            kept.bookmarks.iter().all(|mark| mark.updated_at == NOW),
            "their time is now: {kept:?}"
        );

        // ほかの端末が、今より後 (24 時間以内) の変更をすれば、それが勝つ
        let later = "2026-01-10T12:00:00.000Z";
        put_book(
            &folder,
            "00000000000000a2",
            &remote_book(Some((later, 4)), vec![bookmark("both", later)]),
        );
        assert!(pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
        assert_eq!(chapter(&desktop), Some(4));
        let kept = annotations::load(&desktop.shared, "/mnt/猫.epub", "", FP).unwrap();
        let both = kept
            .bookmarks
            .iter()
            .find(|mark| mark.id == "both")
            .unwrap();
        assert_eq!(both.updated_at, later);
        assert_eq!(mark_ids(&desktop), ["both", "mine"]);
    }

    /// 端末の記録を 1 台ずつ合わせても、端末の並びがどうでも同じ結果になる。1 台ずつ手放すので、
    /// 全部を集めてから合わせたのと同じ (見本の `anyOrder`) ことを、本物のファイルで確かめる
    #[test]
    fn many_computers_merge_one_by_one_to_the_same_result_in_any_order() {
        let records = || {
            vec![
                remote_book(
                    Some((T1, 2)),
                    vec![bookmark("a", T1), bookmark("shared", T1)],
                ),
                remote_book(
                    Some((T3, 6)),
                    vec![bookmark("b", T2), bookmark("shared", T3)],
                ),
                remote_book(Some((T2, 4)), vec![bookmark("c", T2)]),
                remote_book(Some((T2, 8)), vec![bookmark("shared", T2)]),
            ]
        };
        let mut results = Vec::new();
        for order in [[0, 1, 2, 3], [3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]] {
            let dir = tempfile::tempdir().unwrap();
            let folder = dir.path().join("Sync");
            fs::create_dir_all(&folder).unwrap();
            let desktop = computer(dir.path(), "desktop", &folder);
            let all = records();
            for (slot, &which) in order.iter().enumerate() {
                put_book(&folder, &format!("{:016x}", slot + 1), &all[which]);
            }
            assert!(pulled(&desktop, &limit_at(NOW), MAX_OTHERS_TOTAL_BYTES));
            let merged = annotations::load(&desktop.shared, "/mnt/猫.epub", "", FP).unwrap();
            let mut notes: Vec<(String, String)> = merged
                .bookmarks
                .iter()
                .map(|mark| (mark.id.clone(), mark.updated_at.clone()))
                .collect();
            notes.sort();
            results.push((chapter(&desktop), notes));
        }
        assert_eq!(
            results[0],
            (
                Some(6),
                vec![
                    ("a".to_string(), T1.to_string()),
                    ("b".to_string(), T2.to_string()),
                    ("c".to_string(), T2.to_string()),
                    ("shared".to_string(), T3.to_string()),
                ]
            )
        );
        assert!(
            results.iter().all(|result| *result == results[0]),
            "{results:?}"
        );
    }

    /// 読む記録の大きさの合計が上限を超えたら、残りの端末は今回は読まない (端末の名前の順)
    #[test]
    fn the_total_size_read_from_other_computers_is_limited() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Sync");
        fs::create_dir_all(&folder).unwrap();
        let desktop = computer(dir.path(), "desktop", &folder);
        let big = "x".repeat(2000);
        let with_note = |id: &str| {
            let mut mark = bookmark(id, T2);
            mark.note = big.clone();
            remote_book(None, vec![mark])
        };
        for (i, id) in ["id-aa", "id-bb", "id-cc"].iter().enumerate() {
            put_book(&folder, &format!("{:016x}", i + 1), &with_note(id));
        }
        let size = fs::metadata(
            folder
                .join(SYNC_DIR)
                .join(DEVICES_DIR)
                .join(format!("{:016x}", 1))
                .join(APP_DIR)
                .join(BOOKS_DIR)
                .join(file_name(FP)),
        )
        .unwrap()
        .len();

        // 2 台分の大きさまで: 3 台目は読まない
        assert!(pulled(&desktop, &limit_at(NOW), size * 2 + size / 2));
        assert_eq!(mark_ids(&desktop), ["id-aa", "id-bb"]);
        // 十分な上限なら、3 台とも読む
        assert!(pulled(&desktop, &limit_at(NOW), size * 3));
        assert_eq!(mark_ids(&desktop), ["id-aa", "id-bb", "id-cc"]);
        // 1 台分に満たなければ、どれも読まない
        let fresh = computer(dir.path(), "fresh", &folder);
        assert!(!pulled(&fresh, &limit_at(NOW), size - 1));
        assert!(mark_ids(&fresh).is_empty());
    }

    #[test]
    fn the_total_limit_is_a_few_times_what_real_records_need() {
        // 端末の数の上限まで、どの端末も 1 MiB の記録でも収まる
        const {
            assert!(MAX_OTHERS_TOTAL_BYTES >= MAX_DEVICES as u64 * 1024 * 1024);
            assert!(MAX_OTHERS_TOTAL_BYTES >= MAX_BOOK_BYTES);
        }
    }
}

/// Hayate Library と共有する形 (shared-format/)
#[cfg(test)]
mod shared_format_tests {
    use super::*;

    #[test]
    fn writes_the_shared_sync_settings() {
        crate::shared_format::assert_writes::<Settings>("sync.json");
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(SETTINGS_FILE),
            crate::shared_format::text("sync.json"),
        )
        .unwrap();
        let settings = load_settings(dir.path());
        assert_eq!(settings.device_id, "0123456789abcdef");
        // 見本のフォルダは Linux の書き方で、Windows ではドライブが無く絶対パスではないため、
        // load_settings では使えないフォルダとして空になる。名前はそのまま読んで確かめる
        #[cfg(unix)]
        assert_eq!(settings.folder, "/home/user/Sync");
        let stored: Settings = crate::shared_format::read("sync.json");
        assert_eq!(stored.folder, "/home/user/Sync");
    }

    #[test]
    fn writes_the_shared_record_of_a_book() {
        crate::shared_format::assert_writes::<SyncedBook>("sync-reader-book.json");
    }
}

/// 計算の見本 (shared-format/vectors/) に従う。Hayate Library の sync.rs も同じ見本を読む
#[cfg(test)]
mod shared_vectors_tests {
    use super::*;
    use crate::shared_format::{array, device_ids, number, orders, string, vectors};
    use serde_json::{json, Value};

    #[test]
    fn names_and_limits_are_the_shared_ones() {
        let c = vectors("constants");
        let limit = |name: &str| number(&c["limits"][name], name);
        assert_eq!(
            SETTINGS_FILE,
            string(&c["files"]["syncSettings"], "syncSettings")
        );
        assert_eq!(SYNC_DIR, string(&c["syncFolder"]["root"], "root"));
        assert_eq!(DEVICES_DIR, string(&c["syncFolder"]["devices"], "devices"));
        assert_eq!(APP_DIR, string(&c["syncFolder"]["readerApp"], "readerApp"));
        assert_eq!(BOOKS_DIR, string(&c["syncFolder"]["books"], "books"));
        assert_eq!(
            MAX_SETTINGS_BYTES,
            limit("syncSettingsBytes"),
            "syncSettingsBytes"
        );
        assert_eq!(MAX_BOOK_BYTES, limit("syncBookBytes"), "syncBookBytes");
        assert_eq!(
            MAX_FOLDER_BYTES as u64,
            limit("syncFolderBytes"),
            "syncFolderBytes"
        );
        assert_eq!(MAX_DEVICES as u64, limit("syncDevices"), "syncDevices");
        assert_eq!(
            MAX_OTHERS_TOTAL_BYTES,
            limit("syncBooksTotalBytes"),
            "syncBooksTotalBytes"
        );
        assert_eq!(
            u64::from(FORMAT_VERSION),
            number(&c["formatVersions"]["sync"], "sync")
        );
    }

    #[test]
    fn names_the_file_of_a_book_the_shared_way() {
        let file = vectors("names");
        for case in array(&file["syncFiles"], "syncFiles") {
            let fingerprint = string(&case["fingerprint"], "fingerprint");
            assert_eq!(
                file_name(fingerprint),
                string(&case["file"], "file"),
                "names.json: file_name({fingerprint:?})"
            );
        }
    }

    #[test]
    fn reads_device_ids_and_settings_the_shared_way() {
        let file = vectors("sync-settings");
        for case in array(&file["deviceIds"], "deviceIds") {
            let id = string(&case["id"], "id");
            assert_eq!(
                is_device_id(id),
                case["valid"].as_bool().unwrap(),
                "sync-settings.json: is_device_id({id:?})"
            );
        }
        // フォルダの絶対パスは POSIX の書き方なので、Windows では確かめない
        if !cfg!(unix) {
            return;
        }
        for case in array(&file["folders"], "folders") {
            let folder = string(&case["folder"], "folder");
            assert_eq!(
                is_usable_folder(folder),
                case["usable"].as_bool().unwrap(),
                "sync-settings.json: is_usable_folder({folder:?})"
            );
        }
        for case in array(&file["settings"], "settings") {
            let name = string(&case["name"], "name");
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join(SETTINGS_FILE), case["json"].to_string()).unwrap();
            let settings = load_settings(dir.path());
            assert_eq!(
                (settings.folder.as_str(), settings.device_id.as_str()),
                (
                    string(&case["folder"], "folder"),
                    string(&case["deviceId"], "deviceId")
                ),
                "sync-settings.json: {name}"
            );
        }
    }

    #[test]
    fn reads_the_other_devices_the_shared_way() {
        let file = vectors("sync-settings");
        let ids = |value: &Value| -> Vec<String> {
            if value.is_array() {
                array(value, "ids")
                    .iter()
                    .map(|id| string(id, "id").to_string())
                    .collect()
            } else {
                device_ids(value)
            }
        };
        for case in array(&file["otherDevices"], "otherDevices") {
            let name = string(&case["name"], "name");
            let dir = tempfile::tempdir().unwrap();
            let devices = dir.path().join(SYNC_DIR).join(DEVICES_DIR);
            let dirs = if case["ids"].is_null() {
                ids(&case["dirs"])
            } else {
                ids(&case["ids"])
            };
            for id in &dirs {
                fs::create_dir_all(devices.join(id)).unwrap();
            }
            for id in case["files"].as_array().into_iter().flatten() {
                fs::write(devices.join(string(id, "id")), b"").unwrap();
            }
            let sync = Sync {
                root: dir.path().join(SYNC_DIR),
                device: string(&case["own"], "own").to_string(),
            };
            assert_eq!(
                sync.other_devices(),
                ids(&case["expected"]),
                "sync-settings.json: {name}"
            );
        }
    }

    const OWN: &str = "00000000000000ff";
    const STRAY: &str = "00000000000000ee";
    const PATH: &str = "/shared-vectors/book.epub";

    fn book_json(fingerprint: &str, state: &Value) -> String {
        if state["noState"].as_bool() == Some(true) {
            return json!({
                "version": 1, "fingerprint": fingerprint, "title": "猫",
                "annotations": { "bookmarks": [{ "id": "b1", "updatedAt": "2026-01-01T00:00:00.000Z" }] }
            })
            .to_string();
        }
        json!({
            "version": 1, "fingerprint": fingerprint, "title": "猫",
            "state": {
                "chapterIndex": 1, "progress": state["progress"],
                "finished": state["finished"], "lastReadAt": state["lastReadAt"]
            }
        })
        .to_string()
    }

    fn put(root: &Path, device: &str, name: &str, content: &str) {
        let dir = root
            .join(SYNC_DIR)
            .join(DEVICES_DIR)
            .join(device)
            .join(APP_DIR)
            .join(BOOKS_DIR);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), content).unwrap();
    }

    #[test]
    fn merges_reading_positions_the_way_the_shared_vectors_say() {
        let file = vectors("sync-state");
        let fingerprint = string(&file["fingerprint"], "fingerprint");
        let own_name = format!("{}.json", fingerprint::hash_hex(fingerprint.as_bytes()));
        for case in array(&file["cases"], "cases") {
            let name = string(&case["name"], "name");
            let now = case["now"]
                .as_str()
                .unwrap_or_else(|| string(&file["now"], "now"));
            let limit = Limit::from_now_text(now).unwrap();
            let remotes = array(&case["devices"], "devices");
            for order in orders(remotes.len(), case["anyOrder"].as_bool().unwrap()) {
                let context =
                    format!("sync-state.json: {name} (remotes on devices in order {order:?})");
                let shared = tempfile::tempdir().unwrap();
                let folder = tempfile::tempdir().unwrap();
                for (device, &which) in order.iter().enumerate() {
                    let id = format!("{:016x}", device + 1);
                    put(
                        folder.path(),
                        &id,
                        &own_name,
                        &book_json(fingerprint, &remotes[which]),
                    );
                }
                if !case["own"].is_null() {
                    put(
                        folder.path(),
                        OWN,
                        &own_name,
                        &book_json(fingerprint, &case["own"]),
                    );
                }
                for extra in case["files"].as_array().into_iter().flatten() {
                    let file_name = match (extra["name"].as_str(), extra["nameOf"].as_str()) {
                        (Some(name), _) => name.to_string(),
                        (_, Some(of)) => format!("{}.json", fingerprint::hash_hex(of.as_bytes())),
                        _ => panic!("{context}: a file needs name or nameOf"),
                    };
                    let content = match extra["raw"].as_str() {
                        Some(raw) => raw.to_string(),
                        None => book_json(
                            extra["fingerprint"].as_str().unwrap_or(fingerprint),
                            &extra["state"],
                        ),
                    };
                    put(folder.path(), STRAY, &file_name, &content);
                }
                if !case["local"].is_null() {
                    let local = &case["local"];
                    reading_state::save(
                        shared.path(),
                        BookState {
                            path: PATH.into(),
                            fingerprint: fingerprint.into(),
                            progress: local["progress"].as_f64().unwrap(),
                            finished: local["finished"].as_bool().unwrap(),
                            last_read_at: string(&local["lastReadAt"], "lastReadAt").into(),
                            ..BookState::default()
                        },
                    )
                    .unwrap();
                }
                let sync = Sync::from_settings(&Settings {
                    folder: folder.path().to_string_lossy().into_owned(),
                    device_id: OWN.into(),
                    ..Settings::default()
                })
                .unwrap();
                pull_within(
                    shared.path(),
                    &sync,
                    PATH,
                    "",
                    fingerprint,
                    &limit,
                    MAX_OTHERS_TOTAL_BYTES,
                )
                .unwrap();
                let got = reading_state::load(shared.path(), PATH, "", fingerprint);
                let expected = &case["expected"];
                match got {
                    None => assert!(
                        expected.is_null(),
                        "{context}: no state, expected {expected}"
                    ),
                    Some(state) => {
                        assert!(!expected.is_null(), "{context}: unexpected state {state:?}");
                        assert_eq!(
                            (state.last_read_at.as_str(), state.progress, state.finished),
                            (
                                string(&expected["lastReadAt"], "lastReadAt"),
                                expected["progress"].as_f64().unwrap(),
                                expected["finished"].as_bool().unwrap()
                            ),
                            "{context}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn files_from_a_newer_version_are_neither_read_nor_written() {
        use super::tests::computer;
        use crate::shared_format::newer_file;
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("folder");
        fs::create_dir_all(&folder).unwrap();
        let a = computer(root.path(), "a", &folder);
        let b = computer(root.path(), "b", &folder);
        let fingerprint = "v1:6:da01564fe7117561";

        // ほかの端末の新しい版の記録は取り込まず、そのままにする
        let theirs = b.sync.own_books_dir().unwrap().join(file_name(fingerprint));
        fs::write(&theirs, newer_file("syncBook")).unwrap();
        assert!(a.sync.others(fingerprint).is_empty());
        assert_eq!(fs::read_to_string(&theirs).unwrap(), newer_file("syncBook"));

        // この端末のフォルダに新しい版のファイルがあれば、古いビルドの書き出しで置き換えない
        let own = a.sync.own_books_dir().unwrap().join(file_name(fingerprint));
        fs::write(&own, newer_file("syncBook")).unwrap();
        let book = SyncedBook {
            version: FORMAT_VERSION,
            fingerprint: fingerprint.into(),
            ..SyncedBook::default()
        };
        let err = a.sync.write(&book).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(fs::read_to_string(&own).unwrap(), newer_file("syncBook"));

        // 設定: 読むときは無いのと同じ、変える操作は断る
        let settings = a.shared.join(SETTINGS_FILE);
        fs::write(&settings, newer_file("syncSettings")).unwrap();
        assert_eq!(load_settings(&a.shared), Settings::default());
        match set_folder(&a.shared, Some(&folder)) {
            Err(FolderError::Io(err)) => assert_eq!(err.kind(), std::io::ErrorKind::Unsupported),
            other => panic!("{other:?}"),
        }
        assert_eq!(
            fs::read_to_string(&settings).unwrap(),
            newer_file("syncSettings")
        );
        assert!(!fs::read_dir(&a.shared)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains("broken")));
    }
}
