// この端末のリーダーの設定。アプリ自身のデータフォルダに、2 つのファイルで持つ。
//
//   settings.json       表示 (書体・文字の大きさ・余白・テーマなど)・言語・読む速さ・名前を付けた
//                       表示の設定。小さく、変えるたび (短くまとめて) 書き直す
//   book-settings.json  本ごとに覚える設定 (縦書きと横書きの選択、コミックの見開きのずれ)。
//                       本の数だけ増えるので別にし、本 1 冊の選択を変えたときだけ書き直す
//
// 以前は WebView の localStorage に置いていた。WebKit は localStorage を、変えてすぐではなく
// 後から書き出すので、プロセスの強制終了 (OS のシャットダウン・kill) の直前の変更が失われた。
// ここは読書位置と同じく、変えたらすぐ (画面が短くまとめてから) このプロセスがファイルへ書く。
//
// Hayate Library とは共有しない (端末ごとのもの)。ファイルの扱いは共有ファイルと同じ
// (shared_file.rs): 本人だけが読み書きできる、一時ファイルに書いてから置き換える、壊れたものは
// 脇へ移して空から、自分の知るより新しい `version` のものは読まず書き直さない、大きさの上限。
//
// 本ごとの設定には冊数の上限を置かない。利用者のライブラリは数万冊になりうるので、冊数で古い本
// から黙って消すことはしない。上限はファイルの大きさだけで、超えるときは書かずにそう知らせる
// (しおりがいっぱいのときと同じ)。本は、指紋 (無ければパス) で見分ける (画面の `choiceKey`)。
// 全体はメモリに持つので、本を開くときの読み出しはファイルを読まない。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{CommandResult, UserError};
use crate::shared_file;

const SETTINGS_FILE: &str = "settings.json";
const BOOK_SETTINGS_FILE: &str = "book-settings.json";

/// 形を変えたら (欄を足すだけでも) 上げる。これより新しい版のファイルは、このビルドは読まず、
/// 書き直さない
const SETTINGS_VERSION: u32 = 1;
const BOOK_SETTINGS_VERSION: u32 = 2;

/// `settings.json` の大きさの上限。名前を付けた設定 20 件と自作のテーマ 20 件でも数 KB
const MAX_SETTINGS_BYTES: u64 = 1024 * 1024;
/// 1 つの欄の大きさの上限。画面が作るものは小さく、これを超えるのは誤り
const MAX_SECTION_BYTES: usize = 256 * 1024;
/// `book-settings.json` の大きさの上限。本 1 冊の項目は 100 バイトほどなので、数十万冊入る
const MAX_BOOK_SETTINGS_BYTES: u64 = 32 * 1024 * 1024;
/// 本の見分けの長さの上限 (文字数)。パスが入る
const MAX_BOOK_KEY_CHARS: usize = 4096;

/// 画面が書ける欄。ほかの名前は断る
const SECTIONS: [&str; 4] = ["display", "language", "pace", "presets"];

/// 書き直すファイルと、その中身。
struct Stored<T> {
    file: PathBuf,
    max_bytes: u64,
    known_version: u32,
    data: T,
    /// 書き直す前に、ディスクにあるファイルを確かめ終えた (読めた・無かった・壊れていたので脇へ
    /// 移した)。起動時に読めなかったもの (新しい版・壊れている・今は読めない) は、書く前に
    /// もう一度確かめ、新しい版と読めないものは書き直しを断る
    checked: bool,
}

impl<T: DeserializeOwned + Default + Serialize> Stored<T> {
    fn load(file: PathBuf, max_bytes: u64, known_version: u32) -> Self {
        match shared_file::read_versioned::<T>(&file, max_bytes, known_version) {
            Ok(data) => Self {
                file,
                max_bytes,
                known_version,
                data,
                checked: true,
            },
            Err(err) => {
                log::warn!(
                    "{} could not be read ({}); starting with the defaults",
                    file.display(),
                    describe(&err)
                );
                Self {
                    file,
                    max_bytes,
                    known_version,
                    data: T::default(),
                    checked: false,
                }
            }
        }
    }

    /// 書く前に呼ぶ。新しい版のファイルと今読めないファイルは書き直しを断り、壊れたファイルは
    /// 脇へ移す。
    fn ready_to_write(&mut self) -> std::io::Result<()> {
        if !self.checked {
            shared_file::read_versioned_for_update::<T>(
                &self.file,
                self.max_bytes,
                self.known_version,
            )?;
            self.checked = true;
        }
        Ok(())
    }
}

fn describe(err: &shared_file::ReadError) -> String {
    match err {
        shared_file::ReadError::Io(err) => err.to_string(),
        shared_file::ReadError::Unusable(reason) => reason.clone(),
        shared_file::ReadError::Newer(found) => format!("written by a newer version ({found})"),
    }
}

/// 保存の失敗を、画面へ伝える形にする。新しい版のファイルは、Library を更新する理由には
/// ならないので、共有ファイルとは別の文言にする。
fn user_error(err: std::io::Error) -> UserError {
    let error = UserError::saving(err, "settingsNotSaved", "settingsNotWritable");
    if error.code == "recordsNewerVersion" {
        UserError {
            code: "settingsNewerVersion",
            ..error
        }
    } else {
        error
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

// --------------------------------------------------
// 表示・言語・読む速さ・名前を付けた設定 (settings.json)
// --------------------------------------------------

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default)]
struct SettingsFile {
    version: u32,
    /// 欄の名前 (`SECTIONS`) と、画面が決めた形の値。値の中身は画面が読むときに整える
    /// (保存したものには何が入っていてもおかしくない)。ここは形を見ない
    sections: Map<String, Value>,
}

impl Default for SettingsFile {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            sections: Map::new(),
        }
    }
}

/// アプリが覚えている設定。データフォルダが無いときは何も覚えられない。
pub struct Settings(Option<Mutex<Stored<SettingsFile>>>);

impl Settings {
    /// `dir` のファイルを読む。起動時に 1 度だけ。読めなければ既定の設定で始める。
    pub fn open(dir: Option<&Path>) -> Self {
        Self::open_with_limit(dir, MAX_SETTINGS_BYTES)
    }

    fn open_with_limit(dir: Option<&Path>, max_bytes: u64) -> Self {
        Self(dir.map(|dir| {
            let mut stored =
                Stored::<SettingsFile>::load(dir.join(SETTINGS_FILE), max_bytes, SETTINGS_VERSION);
            // 知らない欄は持たない (手で編集したファイルや、版を上げずに足した欄)
            stored
                .data
                .sections
                .retain(|name, _| SECTIONS.contains(&name.as_str()));
            Mutex::new(stored)
        }))
    }

    /// 起動時に画面へ渡す、保存してある欄。
    pub fn sections(&self) -> Map<String, Value> {
        self.0
            .as_ref()
            .map(|stored| lock(stored).data.sections.clone())
            .unwrap_or_default()
    }

    /// 欄を書き換えて、ファイルを丸ごと書き直す。書けなければ何も変えない。
    pub fn save(&self, changes: Map<String, Value>) -> CommandResult<()> {
        let stored = self.0.as_ref().ok_or(UserError::new("noDataDir"))?;
        for (name, value) in &changes {
            if !SECTIONS.contains(&name.as_str()) {
                return Err(UserError::with_detail(
                    "settingsNotSaved",
                    format!("unknown section {name}"),
                ));
            }
            let size = serde_json::to_vec(value).map_or(usize::MAX, |bytes| bytes.len());
            if size > MAX_SECTION_BYTES {
                return Err(UserError::with_detail(
                    "settingsNotSaved",
                    format!("section {name} is too large ({size} bytes)"),
                ));
            }
        }
        let mut stored = lock(stored);
        stored.ready_to_write().map_err(user_error)?;
        let mut next = stored.data.clone();
        next.sections.extend(changes);
        let bytes = serde_json::to_vec_pretty(&next)
            .map_err(|err| UserError::with_detail("settingsNotSaved", err))?;
        if bytes.len() as u64 > stored.max_bytes {
            return Err(UserError::with_detail(
                "settingsNotSaved",
                format!("{} bytes", bytes.len()),
            ));
        }
        shared_file::write_private(&stored.file, &bytes).map_err(user_error)?;
        stored.data = next;
        Ok(())
    }
}

// --------------------------------------------------
// 本ごとの設定 (book-settings.json)
// --------------------------------------------------

/// 本 1 冊の設定。本自身の組み方のままなら項目を持たない。
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct BookEntry {
    /// 利用者が選んだ向き (`vertical`・`horizontal`)。本自身の向きのままなら無い。読むときは
    /// 値を見ない (知らない値は、無いものとして扱う)
    #[serde(skip_serializing_if = "Option::is_none")]
    writing_mode: Option<String>,
    /// コミックなどの固定レイアウトの見開きを 1 ページずらしている
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    spread_shift: bool,
    /// コミックなどの固定レイアウトの表示 (`width`: 幅に合わせる、`scroll`: 縦に続けて読む)。
    /// 窓に収める (既定) なら無い。読むときは値を見る (知らない値は、無いものとして扱う)
    #[serde(skip_serializing_if = "Option::is_none")]
    fixed_view: Option<String>,
    /// 画像の ZIP・CBZ を本自身の指定と逆の方向にめくる。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    reverse_page_direction: bool,
}

impl BookEntry {
    fn is_empty(&self) -> bool {
        self.writing_mode.is_none()
            && !self.spread_shift
            && self.fixed_view.is_none()
            && !self.reverse_page_direction
    }
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(default)]
struct BookSettingsFile {
    version: u32,
    /// 本の見分け (指紋。無ければ `path:` とパス) → 設定
    books: BTreeMap<String, BookEntry>,
}

impl Default for BookSettingsFile {
    fn default() -> Self {
        Self {
            version: BOOK_SETTINGS_VERSION,
            books: BTreeMap::new(),
        }
    }
}

/// 本を開くときに画面が読む、本 1 冊の設定 (`BookEntry` の、使える値だけ)。
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSettingsView {
    pub writing_mode: Option<String>,
    pub spread_shift: bool,
    pub fixed_view: Option<String>,
    pub reverse_page_direction: bool,
}

const WRITING_MODES: [&str; 2] = ["vertical", "horizontal"];
const FIXED_VIEWS: [&str; 2] = ["width", "scroll"];

/// 本ごとの設定。ファイルは初めて使うときに読む (`preload` で起動の裏に読ませる)。
pub struct BookSettings {
    file: Option<PathBuf>,
    max_bytes: u64,
    stored: Mutex<Option<Stored<BookSettingsFile>>>,
}

impl BookSettings {
    pub fn new(dir: Option<&Path>) -> Self {
        Self::with_limit(dir, MAX_BOOK_SETTINGS_BYTES)
    }

    fn with_limit(dir: Option<&Path>, max_bytes: u64) -> Self {
        Self {
            file: dir.map(|dir| dir.join(BOOK_SETTINGS_FILE)),
            max_bytes,
            stored: Mutex::new(None),
        }
    }

    /// ファイルを読んでおく。最初に本を開くときに待たないように、起動の裏で呼ぶ。
    pub fn preload(&self) {
        let _ = self.with(|_| ());
    }

    fn with<R>(&self, f: impl FnOnce(&mut Stored<BookSettingsFile>) -> R) -> Option<R> {
        let file = self.file.as_ref()?;
        let mut guard = lock(&self.stored);
        let stored = guard.get_or_insert_with(|| {
            Stored::load(file.clone(), self.max_bytes, BOOK_SETTINGS_VERSION)
        });
        Some(f(stored))
    }

    /// 本の設定。覚えていなければ本自身の組み方 (向きの選択なし、ずらしなし)。
    pub fn get(&self, book: &str) -> BookSettingsView {
        self.with(|stored| {
            stored
                .data
                .books
                .get(book)
                .map(|entry| BookSettingsView {
                    writing_mode: entry
                        .writing_mode
                        .clone()
                        .filter(|mode| WRITING_MODES.contains(&mode.as_str())),
                    spread_shift: entry.spread_shift,
                    fixed_view: entry
                        .fixed_view
                        .clone()
                        .filter(|view| FIXED_VIEWS.contains(&view.as_str())),
                    reverse_page_direction: entry.reverse_page_direction,
                })
                .unwrap_or_default()
        })
        .unwrap_or_default()
    }

    /// 本に選んだ向きを覚える。`None` なら忘れる (本は自身の向きに戻る)。
    pub fn set_writing_mode(&self, book: &str, mode: Option<&str>) -> CommandResult<()> {
        if mode.is_some_and(|mode| !WRITING_MODES.contains(&mode)) {
            return Err(UserError::with_detail(
                "settingsNotSaved",
                "unknown writing mode",
            ));
        }
        self.update(book, |entry| entry.writing_mode = mode.map(str::to_string))
    }

    /// コミックなどの見開きをずらしたかを覚える。
    pub fn set_spread_shift(&self, book: &str, shifted: bool) -> CommandResult<()> {
        self.update(book, |entry| entry.spread_shift = shifted)
    }

    pub fn set_reverse_page_direction(&self, book: &str, reversed: bool) -> CommandResult<()> {
        self.update(book, |entry| entry.reverse_page_direction = reversed)
    }

    /// コミックなどの固定レイアウトの表示を覚える。`None` なら窓に収める (忘れる)。
    pub fn set_fixed_view(&self, book: &str, view: Option<&str>) -> CommandResult<()> {
        if view.is_some_and(|view| !FIXED_VIEWS.contains(&view)) {
            return Err(UserError::with_detail(
                "settingsNotSaved",
                "unknown fixed view",
            ));
        }
        self.update(book, |entry| entry.fixed_view = view.map(str::to_string))
    }

    /// 本 1 冊の項目を変えてファイルを書き直す。ファイルの大きさの上限を超えるとき、書けないときは、
    /// 何も変えずに失敗する。
    fn update(&self, book: &str, change: impl FnOnce(&mut BookEntry)) -> CommandResult<()> {
        if book.is_empty() || book.chars().count() > MAX_BOOK_KEY_CHARS {
            return Err(UserError::with_detail(
                "settingsNotSaved",
                "the book has no usable key",
            ));
        }
        self.with(|stored| {
            stored.ready_to_write().map_err(user_error)?;
            let previous = stored.data.books.get(book).cloned();
            let mut entry = previous.clone().unwrap_or_default();
            change(&mut entry);
            if entry == previous.clone().unwrap_or_default() {
                return Ok(());
            }
            let put = |stored: &mut Stored<BookSettingsFile>, entry: Option<BookEntry>| {
                match entry {
                    Some(entry) => stored.data.books.insert(book.to_string(), entry),
                    None => stored.data.books.remove(book),
                };
            };
            put(stored, (!entry.is_empty()).then_some(entry));
            let previous_version =
                std::mem::replace(&mut stored.data.version, BOOK_SETTINGS_VERSION);
            // 失敗したら元に戻す。メモリはいつも、ディスクにあるものと同じ
            let result = serde_json::to_vec(&stored.data)
                .map_err(|err| UserError::with_detail("settingsNotSaved", err))
                .and_then(|bytes| {
                    if bytes.len() as u64 > stored.max_bytes {
                        Err(UserError::with_detail(
                            "bookSettingsFull",
                            format!("{} bytes", bytes.len()),
                        ))
                    } else {
                        shared_file::write_private(&stored.file, &bytes).map_err(user_error)
                    }
                });
            if result.is_err() {
                put(stored, previous);
                stored.data.version = previous_version;
            }
            result
        })
        .unwrap_or_else(|| Err(UserError::new("noDataDir")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn changes(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn settings_are_kept_between_runs_and_sections_are_merged() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::open(Some(dir.path()));
        assert!(settings.sections().is_empty());
        settings
            .save(changes(
                json!({ "display": { "fontSize": 20 }, "language": "ja" }),
            ))
            .unwrap();
        settings
            .save(changes(json!({ "display": { "fontSize": 22 } })))
            .unwrap();

        let again = Settings::open(Some(dir.path())).sections();
        assert_eq!(again["display"], json!({ "fontSize": 22 }));
        assert_eq!(again["language"], json!("ja"));
        assert_eq!(again.len(), 2);
    }

    #[test]
    fn the_file_is_private_and_written_whole() {
        let dir = tempfile::tempdir().unwrap();
        Settings::open(Some(dir.path()))
            .save(changes(json!({ "pace": { "samples": 3 } })))
            .unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        let written: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(written["version"], json!(SETTINGS_VERSION));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // 一時ファイルは残らない
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![SETTINGS_FILE.to_string()]);
    }

    #[test]
    fn a_broken_settings_file_starts_afresh_and_is_set_aside_on_the_next_save() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        fs::write(&file, b"{ not json").unwrap();

        let settings = Settings::open(Some(dir.path()));
        assert!(settings.sections().is_empty());
        // 読むだけでは動かさない
        assert_eq!(fs::read(&file).unwrap(), b"{ not json");

        settings.save(changes(json!({ "language": "en" }))).unwrap();
        let aside: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".broken.json"))
            .collect();
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert_eq!(
            Settings::open(Some(dir.path())).sections()["language"],
            json!("en")
        );
    }

    #[test]
    fn a_newer_settings_file_is_neither_read_nor_rewritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(SETTINGS_FILE);
        let newer =
            br#"{"version": 99, "sections": {"display": {"fontSize": 30}}, "future": true}"#;
        fs::write(&file, newer).unwrap();

        let settings = Settings::open(Some(dir.path()));
        assert!(
            settings.sections().is_empty(),
            "the newer file is not interpreted"
        );
        let err = settings
            .save(changes(json!({ "language": "ja" })))
            .unwrap_err();
        assert_eq!(err.code, "settingsNewerVersion");
        assert_eq!(fs::read(&file).unwrap(), newer);
        // 脇へも移さない
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn an_oversized_settings_file_or_section_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::open_with_limit(Some(dir.path()), 200);
        let err = settings
            .save(changes(json!({ "presets": ["x".repeat(500)] })))
            .unwrap_err();
        assert_eq!(err.code, "settingsNotSaved");
        assert!(!dir.path().join(SETTINGS_FILE).exists());

        let big = "x".repeat(MAX_SECTION_BYTES + 1);
        let err = Settings::open(Some(dir.path()))
            .save(changes(json!({ "presets": [big] })))
            .unwrap_err();
        assert_eq!(err.code, "settingsNotSaved");
        assert!(!dir.path().join(SETTINGS_FILE).exists());
    }

    #[test]
    fn unknown_sections_are_refused_and_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::open(Some(dir.path()));
        assert_eq!(
            settings
                .save(changes(json!({ "elsewhere": 1 })))
                .unwrap_err()
                .code,
            "settingsNotSaved"
        );
        fs::write(
            dir.path().join(SETTINGS_FILE),
            br#"{"version": 1, "sections": {"elsewhere": 1, "language": "ja"}}"#,
        )
        .unwrap();
        let sections = Settings::open(Some(dir.path())).sections();
        assert_eq!(sections.len(), 1);
        assert_eq!(sections["language"], json!("ja"));
    }

    #[test]
    fn without_a_data_folder_nothing_is_remembered() {
        let settings = Settings::open(None);
        assert!(settings.sections().is_empty());
        assert_eq!(
            settings
                .save(changes(json!({ "language": "ja" })))
                .unwrap_err()
                .code,
            "noDataDir"
        );
        let books = BookSettings::new(None);
        assert_eq!(books.get("book"), BookSettingsView::default());
        assert_eq!(
            books.set_spread_shift("book", true).unwrap_err().code,
            "noDataDir"
        );
    }

    #[test]
    fn a_write_that_fails_leaves_the_settings_as_they_were() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings::open(Some(dir.path()));
        settings.save(changes(json!({ "language": "ja" }))).unwrap();
        // ファイルの置き場所をフォルダにして、置き換えを失敗させる
        let file = dir.path().join(SETTINGS_FILE);
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(settings.save(changes(json!({ "language": "en" }))).is_err());
        assert_eq!(settings.sections()["language"], json!("ja"));
    }

    // ---------------- 本ごとの設定 ----------------

    #[test]
    fn book_settings_are_remembered_per_book_and_forgotten_when_back_to_the_books_own() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(books.get("v1:a"), BookSettingsView::default());

        books.set_writing_mode("v1:a", Some("horizontal")).unwrap();
        books.set_spread_shift("v1:a", true).unwrap();
        books
            .set_writing_mode("path:/b.epub", Some("vertical"))
            .unwrap();

        let again = BookSettings::new(Some(dir.path()));
        assert_eq!(
            again.get("v1:a"),
            BookSettingsView {
                writing_mode: Some("horizontal".into()),
                spread_shift: true,
                ..Default::default()
            }
        );
        assert_eq!(
            again.get("path:/b.epub").writing_mode.as_deref(),
            Some("vertical")
        );

        again.set_writing_mode("v1:a", None).unwrap();
        again.set_spread_shift("v1:a", false).unwrap();
        let written = fs::read_to_string(dir.path().join(BOOK_SETTINGS_FILE)).unwrap();
        assert!(!written.contains("v1:a"), "{written}");
        assert!(written.contains("path:/b.epub"));
    }

    #[test]
    fn the_fixed_view_is_remembered_per_book_and_forgotten_when_back_to_fitting_the_window() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(books.get("v1:a").fixed_view, None);

        books.set_fixed_view("v1:a", Some("width")).unwrap();
        books.set_fixed_view("v1:b", Some("scroll")).unwrap();
        books.set_spread_shift("v1:b", true).unwrap();

        let again = BookSettings::new(Some(dir.path()));
        assert_eq!(again.get("v1:a").fixed_view.as_deref(), Some("width"));
        assert_eq!(again.get("v1:b").fixed_view.as_deref(), Some("scroll"));
        assert!(again.get("v1:b").spread_shift);

        // 窓に収める表示に戻すと、その本の項目は残らない
        again.set_fixed_view("v1:a", None).unwrap();
        let written = fs::read_to_string(dir.path().join(BOOK_SETTINGS_FILE)).unwrap();
        assert!(!written.contains("v1:a"), "{written}");
        assert!(written.contains("v1:b"));
    }

    #[test]
    fn an_unknown_fixed_view_is_refused_when_written_and_ignored_when_read() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(
            books.set_fixed_view("v1:a", Some("zoom")).unwrap_err().code,
            "settingsNotSaved"
        );
        assert_eq!(books.get("v1:a"), BookSettingsView::default());

        let file = dir.path().join(BOOK_SETTINGS_FILE);
        fs::write(
            &file,
            br#"{"version": 1, "books": {"v1:a": {"fixedView": "zoom"}, "v1:b": {"fixedView": "width"}}}"#,
        )
        .unwrap();
        let read = BookSettings::new(Some(dir.path()));
        assert_eq!(read.get("v1:a").fixed_view, None);
        assert_eq!(read.get("v1:b").fixed_view.as_deref(), Some("width"));
    }

    #[test]
    fn book_settings_v1_migrate_only_on_a_successful_change() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(BOOK_SETTINGS_FILE);
        let v1 = br#"{"version":1,"books":{"v1:a":{"writingMode":"vertical","spreadShift":true,"fixedView":"width"}}}"#;
        fs::write(&file, v1).unwrap();
        let books = BookSettings::with_limit(Some(dir.path()), v1.len() as u64);
        assert!(!books.get("v1:a").reverse_page_direction);
        books.set_reverse_page_direction("v1:a", false).unwrap();
        assert_eq!(fs::read(&file).unwrap(), v1);
        assert_eq!(
            books
                .set_reverse_page_direction("v1:a", true)
                .unwrap_err()
                .code,
            "bookSettingsFull"
        );
        assert!(!books.get("v1:a").reverse_page_direction);
        assert_eq!(fs::read(&file).unwrap(), v1);

        let books = BookSettings::new(Some(dir.path()));
        books.set_reverse_page_direction("v1:b", true).unwrap();
        let migrated = fs::read(&file).unwrap();
        let value: Value = serde_json::from_slice(&migrated).unwrap();
        assert_eq!(value["version"], json!(2));
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(books.get("v1:a").writing_mode.as_deref(), Some("vertical"));
        assert!(books.get("v1:a").spread_shift);
        assert_eq!(books.get("v1:a").fixed_view.as_deref(), Some("width"));
        assert!(books.get("v1:b").reverse_page_direction);
        let error = shared_file::read_versioned_for_update::<BookSettingsFile>(
            &file,
            MAX_BOOK_SETTINGS_BYTES,
            1,
        )
        .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::Unsupported);
        assert_eq!(fs::read(&file).unwrap(), migrated);
    }

    #[test]
    fn a_reversed_page_direction_is_remembered_only_for_that_book() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        books.set_reverse_page_direction("v1:a", true).unwrap();
        let read = BookSettings::new(Some(dir.path()));
        assert!(read.get("v1:a").reverse_page_direction);
        assert!(!read.get("v1:b").reverse_page_direction);

        read.set_reverse_page_direction("v1:a", false).unwrap();
        assert_eq!(read.get("v1:a"), BookSettingsView::default());
        assert!(!fs::read_to_string(dir.path().join(BOOK_SETTINGS_FILE))
            .unwrap()
            .contains("v1:a"));
    }

    #[test]
    fn book_settings_do_not_drop_old_books_however_many_there_are() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        // 以前の上限 (500 冊) を大きく超える。古い本から消えない
        {
            let mut guard = lock(&books.stored);
            let stored = guard.get_or_insert_with(|| {
                Stored::load(
                    dir.path().join(BOOK_SETTINGS_FILE),
                    books.max_bytes,
                    BOOK_SETTINGS_VERSION,
                )
            });
            for n in 0..20_000 {
                stored.data.books.insert(
                    format!("v1:{n:032x}"),
                    BookEntry {
                        writing_mode: Some("horizontal".into()),
                        spread_shift: n % 2 == 0,
                        ..Default::default()
                    },
                );
            }
        }
        books.set_writing_mode("v1:new", Some("vertical")).unwrap();

        let again = BookSettings::new(Some(dir.path()));
        assert_eq!(
            again.get(&format!("v1:{:032x}", 0)).writing_mode.as_deref(),
            Some("horizontal")
        );
        assert!(again.get(&format!("v1:{:032x}", 0)).spread_shift);
        assert_eq!(
            again.get("v1:new").writing_mode.as_deref(),
            Some("vertical")
        );
        let size = fs::metadata(dir.path().join(BOOK_SETTINGS_FILE))
            .unwrap()
            .len();
        assert!(
            size < MAX_BOOK_SETTINGS_BYTES / 4,
            "{size} bytes for 20,000 books"
        );
    }

    #[test]
    fn a_full_book_settings_file_is_not_written_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::with_limit(Some(dir.path()), 300);
        let mut stored = 0;
        let full = loop {
            match books.set_writing_mode(&format!("v1:{stored:032x}"), Some("vertical")) {
                Ok(()) => stored += 1,
                Err(err) => break err,
            }
            assert!(stored < 100, "the limit never applied");
        };
        assert_eq!(full.code, "bookSettingsFull");
        assert!(stored > 0);
        // 断った 1 冊は覚えていない。ほかの本の選択は消えず、ファイルも上限の中
        assert_eq!(
            books.get(&format!("v1:{stored:032x}")),
            BookSettingsView::default()
        );
        assert_eq!(
            books.get(&format!("v1:{:032x}", 0)).writing_mode.as_deref(),
            Some("vertical")
        );
        assert!(
            fs::metadata(dir.path().join(BOOK_SETTINGS_FILE))
                .unwrap()
                .len()
                <= 300
        );
        // 向きを戻して空きができれば、また書ける
        books
            .set_writing_mode(&format!("v1:{:032x}", 0), None)
            .unwrap();
        books
            .set_writing_mode(&format!("v1:{stored:032x}"), Some("vertical"))
            .unwrap();
    }

    #[test]
    fn a_newer_or_broken_book_settings_file_is_handled_like_the_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(BOOK_SETTINGS_FILE);
        let newer = br#"{"version": 7, "books": {"v1:a": {"writingMode": "vertical"}}}"#;
        fs::write(&file, newer).unwrap();
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(books.get("v1:a"), BookSettingsView::default());
        assert_eq!(
            books.set_spread_shift("v1:b", true).unwrap_err().code,
            "settingsNewerVersion"
        );
        assert_eq!(fs::read(&file).unwrap(), newer);
        assert_eq!(books.get("v1:b"), BookSettingsView::default());

        let broken = tempfile::tempdir().unwrap();
        let file = broken.path().join(BOOK_SETTINGS_FILE);
        fs::write(&file, b"[1, 2").unwrap();
        let books = BookSettings::new(Some(broken.path()));
        assert_eq!(books.get("v1:a"), BookSettingsView::default());
        books.set_writing_mode("v1:a", Some("vertical")).unwrap();
        let names: Vec<_> = fs::read_dir(broken.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            names.iter().any(|n| n.ends_with(".broken.json")),
            "{names:?}"
        );
        assert_eq!(
            BookSettings::new(Some(broken.path()))
                .get("v1:a")
                .writing_mode
                .as_deref(),
            Some("vertical")
        );
    }

    #[test]
    fn unusable_values_and_keys_are_refused_or_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(BOOK_SETTINGS_FILE),
            br#"{"version": 1, "books": {"v1:a": {"writingMode": "diagonal", "spreadShift": true}}}"#,
        )
        .unwrap();
        let books = BookSettings::new(Some(dir.path()));
        assert_eq!(
            books.get("v1:a"),
            BookSettingsView {
                writing_mode: None,
                spread_shift: true,
                ..Default::default()
            }
        );
        assert!(books.set_writing_mode("v1:a", Some("diagonal")).is_err());
        assert!(books.set_writing_mode("", Some("vertical")).is_err());
        assert!(books
            .set_writing_mode(&"x".repeat(MAX_BOOK_KEY_CHARS + 1), Some("vertical"))
            .is_err());
    }

    #[test]
    fn setting_the_same_value_again_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let books = BookSettings::new(Some(dir.path()));
        books.set_spread_shift("v1:a", false).unwrap();
        assert!(!dir.path().join(BOOK_SETTINGS_FILE).exists());
        books.set_spread_shift("v1:a", true).unwrap();
        let before = fs::metadata(dir.path().join(BOOK_SETTINGS_FILE))
            .unwrap()
            .modified()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        books.set_spread_shift("v1:a", true).unwrap();
        let after = fs::metadata(dir.path().join(BOOK_SETTINGS_FILE))
            .unwrap()
            .modified()
            .unwrap();
        assert_eq!(before, after);
    }
}
