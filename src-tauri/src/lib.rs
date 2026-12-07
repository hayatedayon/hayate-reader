mod annotations;
mod aozora;
mod app_location;
mod book;
mod book_record;
mod clock;
mod closing;
mod comic;
mod epub;
mod error;
mod fingerprint;
mod fonts;
mod licenses;
mod memory;
mod next_volume;
mod reading_log;
mod reading_state;
mod resources;
mod search;
mod settings;
mod shared_file;
#[cfg(test)]
mod shared_format;
mod sync;
mod version_report;
mod window_state;
mod zip_book;

use annotations::BookAnnotations;
use book::{BookStore, ClientRequest, OpenBook};
use epub::{ChapterContent, EpubBookInfo};
use error::{CommandResult, UserError};
use reading_state::{BookState, RecentBook};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{Emitter, Manager, State};

#[derive(serde::Serialize)]
struct VersionInfo {
    label: String,
    report: String,
}

#[tauri::command]
async fn get_version_info(app: tauri::AppHandle) -> CommandResult<VersionInfo> {
    let label = format!("Hayate Reader {}", app.package_info().version);
    let report =
        version_report::report_line(&label, &version_report::os_name(), std::env::consts::ARCH);
    Ok(VersionInfo { label, report })
}

/// 最初の画面が一度に求められる本の最大の数
const MAX_RECENT_BOOKS: usize = 24;
/// 一度に書き出すメモの最大の大きさ。上限まで印を付けた本で数 MB になる
const MAX_EXPORT_BYTES: usize = 32 * 1024 * 1024;
/// 画面から受け取るダイアログの題名とファイル名の最大の長さ (文字数)
const MAX_DIALOG_TEXT_CHARS: usize = 200;

/// Hayate Library と共有する読書位置を置く場所。起動時に 1 回だけ決める。OS が
/// 書き込めるデータフォルダをくれなかったときは None。リーダーは動くが、どこまで読んだかを
/// 覚えられない。
struct SharedDir(Option<PathBuf>);

impl SharedDir {
    fn path(&self) -> CommandResult<&Path> {
        self.0.as_deref().ok_or(UserError::new("noDataDir"))
    }
}

/// 今の端末間の同期の設定 (sync.rs)。同期をオフにしていれば None。持ち続けずに毎回ファイルから読む。
/// Hayate Library も変えることがあり、小さなファイル 1 つなので。
fn current_sync(shared: &Path) -> Option<sync::Sync> {
    sync::Sync::from_settings(&sync::load_settings(shared))
}

/// 本の記録を、読む前に、ほかの端末が同期フォルダに書いたものに合わせて新しくする。
/// 何か変わったら true。失敗しても、この端末が持っていた記録で本を開くだけ。
fn pull_synced(
    shared: &Path,
    sync: &sync::Sync,
    path: &str,
    identifier: &str,
    fingerprint: &str,
) -> bool {
    match sync::pull(shared, sync, path, identifier, fingerprint) {
        Ok(changed) => changed,
        Err(err) => {
            log::warn!("Could not sync {path}: {err}");
            false
        }
    }
}

/// この端末の本の記録を、コマンドのスレッドとは別に同期フォルダに書く。フォルダは
/// 遅いディスクにあることもあり、その前の保存はもう済んでいる。
fn export_synced(
    app: tauri::AppHandle,
    shared: &Path,
    path: String,
    identifier: String,
    fingerprint: String,
) {
    let Some(sync) = current_sync(shared) else {
        return;
    };
    let shared = shared.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let error = sync::export(&shared, &sync, &path, &identifier, &fingerprint)
            .err()
            .map(|err| {
                log::warn!("Could not sync {path}: {err}");
                let mut error = UserError::saving(err, "syncNotSaved", "syncNotWritable");
                if error.code == "recordsNewerVersion" {
                    error.code = "syncRecordsNewerVersion";
                }
                error
            });
        let _ = app.emit("records-sync-result", error);
    });
}

/// この端末の読書の記録を、コマンドのスレッドとは別に同期フォルダに書く (`export_synced` と同じ)。
fn export_synced_reading_log(app: tauri::AppHandle, shared: &Path) {
    let Some(sync) = current_sync(shared) else {
        return;
    };
    let shared = shared.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let error = sync::export_reading_log(&shared, &sync).err().map(|err| {
            log::warn!("Could not sync the reading log: {err}");
            let mut error = UserError::saving(err, "syncNotSaved", "syncNotWritable");
            if error.code == "recordsNewerVersion" {
                error.code = "syncRecordsNewerVersion";
            }
            error
        });
        let _ = app.emit("records-sync-result", error);
    });
}

/// OS から開くように渡された本。ファイル関連付けのダブルクリック、コマンドラインの引数、
/// または単一インスタンスが転送した 2 つ目の起動。webview に直接押し込まずにここに
/// 置いておく。起動したばかりのときは、画面ができるよりずっと前にプロセスがパスを
/// 受け取るため。
#[derive(Default)]
struct PendingOpen(Mutex<Option<PendingFile>>);

/// 開く本と、その中のどこで開くか。Hayate Library は `--bookmark=<id>` でしおりの位置を頼む。
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PendingFile {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    bookmark_id: Option<String>,
}

/// コマンドラインから受け取るしおりの id の最大の長さ。リーダー自身の id は 20 字ほど
/// (`bm-<時刻>-<乱数>`)
const MAX_BOOKMARK_ID_CHARS: usize = 64;

/// プロセスの argv から本を選ぶ。位置ではなく拡張子で見るので、プログラム名や、起動する側が
/// 足すフラグを飛ばせる。
fn book_from_args<I: IntoIterator<Item = String>>(args: I) -> Option<PendingFile> {
    let mut path = None;
    let mut bookmark_id = None;
    for arg in args.into_iter().skip(1) {
        if let Some(id) = arg.strip_prefix("--bookmark=") {
            // id は英数字とダッシュだけ。それ以外はこちらの id ではないので、本は
            // 前回読んだところで開く
            let valid = !id.is_empty()
                && id.len() <= MAX_BOOKMARK_ID_CHARS
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
            if valid {
                bookmark_id = Some(id.to_string());
            }
        } else if path.is_none() && book::is_supported(&arg) {
            path = Some(arg);
        }
    }
    path.map(|path| PendingFile { path, bookmark_id })
}

/// 開く本を記録し、画面をつつく。画面は必ず `take_pending_file` で読み直すので、画面が
/// 待ち受ける前に届いたつつきは無駄にならない。画面がマウントするときに本を拾う。
fn queue_open(app: &tauri::AppHandle, file: PendingFile) {
    if let Ok(mut pending) = app.state::<PendingOpen>().0.lock() {
        *pending = Some(file);
    }
    let _ = app.emit("open-file", ());
}

/// 待っている本があれば渡し、空にする。先に聞いた方が勝つので、マウント時の読み出しと
/// イベントの受け手が同じ本を 2 回開くことはない。
#[tauri::command]
fn take_pending_file(pending: State<PendingOpen>) -> Option<PendingFile> {
    pending.0.lock().ok().and_then(|mut p| p.take())
}

// 本を扱うコマンドは作業用のスレッドで動かす (`async`)。付けないとメインスレッドで動き、
// 画像の多い章をそこで展開すると、終わるまでウィンドウ全体が止まる。

/// WebView の初期化時に新しいクライアント ID を発行して現行ページを確定する。
/// メインスレッドで同期実行するため、再読み込み前後の順序が逆転しない。
#[tauri::command]
fn begin_book_client(state: State<BookStore>) -> CommandResult<u64> {
    state.begin_client()
}

/// 本を開き、本の情報を返す (速い。章の中身は返さない)。形式 (EPUB のアーカイブか青空文庫の
/// テキストか) は `book::OpenBook` が決める。
#[tauri::command(async)]
fn open_book(
    path: String,
    client_id: Option<u64>,
    request_seq: Option<u64>,
    state: State<BookStore>,
    tokens: State<resources::ResourceTokens>,
    texts: State<search::ChapterTexts>,
) -> CommandResult<EpubBookInfo> {
    if !Path::new(&path).is_file() {
        return Err(UserError::new("fileNotFound"));
    }
    let (mut book_info, book) = OpenBook::open(&path)?;
    // ファイルが移動したときに、本の記録を見つけ直すためのもの (fingerprint.rs)
    book_info.fingerprint = fingerprint::of_file(Path::new(&path)).unwrap_or_default();
    // 画像とフォントは、ページが book-resource プロトコルから取る。プロトコルは自分で
    // 開いたハンドルで読む。青空文庫の ZIP も同じ本ごとのトークンを使い、本文で
    // 確認できた挿絵だけを返す (単独の `.txt` にトークンは出さない)。
    let resources = book.resources(&path);
    // 開いた本・リソース用トークン・検索テキストキャッシュの更新を 1 つのロック内で確定し、
    // 発行した open_id を返す。同じパスに対する古い要求が逆順に完了しても新しい本やトークンを
    // 上書きしないように (client_id, request_seq) を照合する
    let request = client_id
        .zip(request_seq)
        .map(|(client_id, seq)| ClientRequest { client_id, seq });
    book_info.open_id = state.register(path, book, resources, request, &tokens, &texts)?;

    Ok(book_info)
}

/// `path` の開いている本。置き場から取り出し、章を読み込む間は置き場ではなくその本の
/// ロックを持つ。
fn open_book_at(state: &BookStore, path: &str) -> CommandResult<Arc<Mutex<OpenBook>>> {
    state.get(path)?.ok_or(UserError::new("bookNotOpen"))
}

fn load_chapter(book: &Mutex<OpenBook>, index: usize) -> CommandResult<ChapterContent> {
    book.lock()
        .map_err(UserError::internal)?
        .load_chapter(index)
        .map_err(|err| UserError::with_detail("chapterFailed", err))
}

/// 章を 1 つ、番号で読み込む (必要になったときに読む)。
#[tauri::command(async)]
fn get_chapter(
    path: String,
    index: usize,
    state: State<BookStore>,
) -> CommandResult<ChapterContent> {
    let book = open_book_at(&state, &path)?;
    let chapter = load_chapter(&book, index);
    memory::release_when_idle();
    chapter
}

/// いくつかの章をまとめて読み込む (先読みで IPC の往復を減らす)。失敗した章は外す。
/// 先読みはできる範囲でよい。本のロックは章ごとにとるので、利用者が待っているページが間に
/// 入れる。
#[tauri::command(async)]
fn get_chapters_batch(
    path: String,
    indices: Vec<usize>,
    state: State<BookStore>,
) -> CommandResult<HashMap<usize, ChapterContent>> {
    let book = open_book_at(&state, &path)?;
    let chapters = indices
        .into_iter()
        .filter_map(|index| Some((index, load_chapter(&book, index).ok()?)))
        .collect();
    memory::release_when_idle();
    Ok(chapters)
}

/// 開いている本の本文から `query` を、読む順に章ごとに探す。見つけた一致は `on_event` で
/// 見つけ次第送り、最後に終わったことを知らせる (search::SearchEvent)。本のロックは
/// 章ごとにとるので、長い本を探している間にページをめくっても、検索全体を待たない。章の
/// 本文は一度読んだら持っておくので、次の問い合わせで本を展開し直さない。新しい検索が
/// 始まると、この検索は止まる。
#[tauri::command(async)]
fn search_book(
    path: String,
    query: String,
    on_event: Channel<search::SearchEvent>,
    state: State<BookStore>,
    texts: State<search::ChapterTexts>,
    searches: State<search::Searches>,
) -> CommandResult<()> {
    /// 検索している間に、見つけた一致を送る間隔。届いてくるのが見える程度には頻繁に、
    /// 章ごとに一覧を描き直さない程度にはまれに
    const SEND_EVERY: Duration = Duration::from_millis(100);

    let this_search = searches.start();
    let send = |event| on_event.send(event).map_err(UserError::internal);
    let Some(query) = search::prepare_query(&query) else {
        return send(search::SearchEvent::Done { truncated: false });
    };
    let book = open_book_at(&state, &path)?;
    let kept = texts.of(&path);
    let count = book.lock().map_err(UserError::internal)?.chapter_count();
    let mut found = Vec::new();
    let mut sent = 0;
    let mut last_sent = Instant::now();
    let mut truncated = false;
    for index in 0..count {
        if !searches.is_current(this_search) {
            return Ok(());
        }
        let text = match kept.get(index) {
            Some(text) => text,
            None => {
                let markup = book
                    .lock()
                    .map_err(UserError::internal)?
                    .chapter_markup(index);
                // 読めない章は飛ばし、残りは探し続ける
                let Ok(markup) = markup else {
                    continue;
                };
                kept.keep(index, search::visible_text(&markup))
            }
        };
        let room = search::MAX_HITS - sent - found.len();
        if search::search_text(index, &text, &query, room, &mut found) > room {
            truncated = true;
            break;
        }
        if !found.is_empty() && last_sent.elapsed() >= SEND_EVERY {
            sent += found.len();
            send(search::SearchEvent::Hits {
                hits: std::mem::take(&mut found),
            })?;
            last_sent = Instant::now();
        }
    }
    if !searches.is_current(this_search) {
        return Ok(());
    }
    if !found.is_empty() {
        send(search::SearchEvent::Hits { hits: found })?;
    }
    // 章のマークアップを展開しては文字だけを残した
    memory::release_when_idle();
    send(search::SearchEvent::Done { truncated })
}

/// 開いた本の記録。前回読んだところ (まだ読んでいなければ None) と、しおり・メモ・マーカー
/// (無ければ None)。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BookRecords {
    state: Option<BookState>,
    annotations: Option<BookAnnotations>,
    /// 読書の記録 (reading_log.rs) の、読み終えた回の数と、読み直しているか
    reading_log: reading_log::Status,
}

/// 本を開くときに、その本の記録をまとめて読む。ほかの端末の記録 (sync.rs) は、読書位置と
/// 印の両方をここで 1 度だけ合わせる (同期のフォルダは遅いディスクにあることもあり、
/// ほかの端末の本のファイルは 1 冊で数十 MB になりうる)。作業用のスレッド (`async`) で読む。
/// 共有ファイルも遅いディスクにあることがあり、本を開くのを待たせてはいけないため。
#[tauri::command(async)]
fn open_book_records(
    path: String,
    identifier: String,
    fingerprint: String,
    shared: State<SharedDir>,
) -> CommandResult<BookRecords> {
    let shared = shared.path()?;
    if let Some(sync) = current_sync(shared) {
        pull_synced(shared, &sync, &path, &identifier, &fingerprint);
    }
    Ok(BookRecords {
        state: reading_state::load(shared, &path, &identifier, &fingerprint),
        annotations: annotations::load(shared, &path, &identifier, &fingerprint),
        reading_log: reading_log::status(shared, &fingerprint),
    })
}

/// 本の印を記録する。画面はすべての印を、外したものと一緒に送り、本の記録と合わせる
/// (annotations::save)。場所を空けるためにほかの何かを落とすことはしない。収まらない保存は
/// 失敗し、リーダーがそう知らせる。
#[tauri::command(async)]
fn save_annotations(
    app: tauri::AppHandle,
    entry: BookAnnotations,
    shared: State<SharedDir>,
) -> CommandResult<()> {
    let shared = shared.path()?;
    let book = (
        entry.path.clone(),
        entry.identifier.clone(),
        entry.fingerprint.clone(),
    );
    annotations::save(shared, entry).map_err(|err| match err {
        annotations::SaveError::Full => UserError::new("annotationsFull"),
        annotations::SaveError::Io(err) => {
            UserError::saving(err, "annotationsNotSaved", "annotationsNotWritable")
        }
    })?;
    export_synced(app, shared, book.0, book.1, book.2);
    Ok(())
}

/// 本のメモを、利用者が選んだファイルに書き出す。ダイアログはページではなくここで開くので、
/// 書き込むパスをページが指定することはない。ページは文章を渡し、行き先は利用者が選ぶ。
/// ファイルを書いたか (ダイアログを取り消したら false) を返す。
#[tauri::command]
async fn export_notes(
    app: tauri::AppHandle,
    title: String,
    file_name: String,
    markdown: String,
) -> CommandResult<bool> {
    use tauri_plugin_dialog::DialogExt;

    if markdown.len() > MAX_EXPORT_BYTES {
        return Err(UserError::new("exportFailed"));
    }
    let title = dialog_text(&title, "Export notes");
    let file_name = format!(
        "{}.md",
        dialog_text(&file_name.replace(['/', '\\', ':'], " "), "notes")
    );
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .set_file_name(file_name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file()
    })
    .await
    .map_err(UserError::internal)?;
    let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
        return Ok(false);
    };
    std::fs::write(&path, markdown).map_err(|err| UserError::with_detail("exportFailed", err))?;
    Ok(true)
}

/// 画面から受け取るネイティブのダイアログの文字。制御文字を除き、長さを押さえ、空にはしない。
fn dialog_text(raw: &str, fallback: &str) -> String {
    let text: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DIALOG_TEXT_CHARS)
        .collect();
    match text.trim() {
        "" => fallback.to_string(),
        trimmed => trimmed.to_string(),
    }
}

/// 本をどこまで読んだかを記録する。画面は項目をまるごと送るので、合わせずに本の記録を
/// 置き換える。
#[tauri::command(async)]
fn save_reading_state(
    app: tauri::AppHandle,
    entry: BookState,
    shared: State<SharedDir>,
) -> CommandResult<()> {
    let shared = shared.path()?;
    let book = (
        entry.path.clone(),
        entry.identifier.clone(),
        entry.fingerprint.clone(),
    );
    reading_state::save(shared, entry).map_err(|err| {
        let error = UserError::saving(err, "stateNotSaved", "stateNotWritable");
        if cfg!(debug_assertions) && error.code == "recordsNewerVersion" {
            log::info!("Reading-state save refused: recordsNewerVersion");
        }
        error
    })?;
    export_synced(app, shared, book.0, book.1, book.2);
    Ok(())
}

/// 読書の記録 (読んだ時間と読み終えた日) に、この前に送った後で増えた分を足す
/// (reading_log.rs)。同期のフォルダには、この端末の記録のファイルをそのまま置く。
#[tauri::command(async)]
fn record_reading(
    app: tauri::AppHandle,
    delta: reading_log::Delta,
    shared: State<SharedDir>,
) -> CommandResult<()> {
    let shared = shared.path()?;
    let changed = reading_log::add(shared, delta)
        .map_err(|err| UserError::saving(err, "readingLogNotSaved", "readingLogNotWritable"))?;
    if changed {
        export_synced_reading_log(app, shared);
    }
    Ok(())
}

/// 最近読んだ本。新しいものから。この端末の記録だけをすぐに返す (最初の画面を待たせない)。
/// ほかの端末で読んだところは、画面がこの後で `pull_recent_books` を呼んで合わせる。
#[tauri::command(async)]
fn list_recent_books(
    limit: Option<usize>,
    shared: State<SharedDir>,
) -> CommandResult<Vec<RecentBook>> {
    let shared = shared.path()?;
    let limit = limit.unwrap_or(MAX_RECENT_BOOKS).min(MAX_RECENT_BOOKS);
    Ok(reading_state::recent(shared, limit))
}

/// 最近読んだ本の一覧に載る本を、ほかの端末の記録に合わせて新しくする。どこで読んだかに
/// かかわらず、どこまで読んだかを出せるように。何か変わったら true (画面は一覧を取り直す)。
#[tauri::command(async)]
fn pull_recent_books(limit: Option<usize>, shared: State<SharedDir>) -> CommandResult<bool> {
    let shared = shared.path()?;
    let Some(sync) = current_sync(shared) else {
        return Ok(false);
    };
    let limit = limit.unwrap_or(MAX_RECENT_BOOKS).min(MAX_RECENT_BOOKS);
    let mut changed = false;
    for state in reading_state::recent_states(shared, limit) {
        changed |= pull_synced(
            shared,
            &sync,
            &state.path,
            &state.identifier,
            &state.fingerprint,
        );
    }
    Ok(changed)
}

/// 最近読んだ本の一覧から 1 冊を外す (ファイルを移した後など)。
#[tauri::command(async)]
fn forget_recent_book(
    app: tauri::AppHandle,
    path: String,
    forgotten_at: String,
    shared: State<SharedDir>,
) -> CommandResult<()> {
    let shared = shared.path()?;
    reading_state::forget(shared, &path, &forgotten_at)
        .map_err(|err| UserError::saving(err, "stateNotSaved", "stateNotWritable"))?;
    // 指紋は外したものの中にある
    export_synced(app, shared, path, String::new(), String::new());
    Ok(())
}

/// 設定パネルに出す、端末間の同期の設定。
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncStatus {
    /// 同期に使うフォルダ。同期をオフにしていれば空
    folder: String,
}

impl SyncStatus {
    fn of(settings: &sync::Settings) -> Self {
        Self {
            folder: settings.folder.clone(),
        }
    }
}

#[tauri::command(async)]
fn get_sync_settings(shared: State<SharedDir>) -> CommandResult<SyncStatus> {
    Ok(SyncStatus::of(&sync::load_settings(shared.path()?)))
}

/// 同期に使うフォルダを、ここで開くダイアログで選ぶ。書き込むフォルダをページが
/// 指定することはない。選んだ後、この端末でこれまでに読んだものを裏でそこに書く。
/// ダイアログを取り消したら None を返す。
#[tauri::command]
async fn choose_sync_folder(
    app: tauri::AppHandle,
    title: String,
) -> CommandResult<Option<SyncStatus>> {
    use tauri_plugin_dialog::DialogExt;

    let title = dialog_text(&title, "Sync folder");
    let dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog
            .dialog()
            .file()
            .set_title(title)
            .blocking_pick_folder()
    })
    .await
    .map_err(UserError::internal)?;
    let Some(folder) = picked.and_then(|path| path.into_path().ok()) else {
        return Ok(None);
    };
    let shared = app.state::<SharedDir>().path()?.to_path_buf();
    let settings = sync::set_folder(&shared, Some(&folder)).map_err(|err| match err {
        sync::FolderError::NotAFolder => UserError::new("syncFolderUnusable"),
        sync::FolderError::Io(err) => UserError::with_detail("syncFolderUnusable", err),
    })?;
    if let Some(sync) = sync::Sync::from_settings(&settings) {
        tauri::async_runtime::spawn_blocking(move || sync::export_all(&shared, &sync));
    }
    Ok(Some(SyncStatus::of(&settings)))
}

/// 同期をやめる。フォルダの中身はそのまま残る。
#[tauri::command(async)]
fn stop_sync(shared: State<SharedDir>) -> CommandResult<SyncStatus> {
    let settings = sync::set_folder(shared.path()?, None)
        .map_err(|err| UserError::with_detail("syncSettingsNotSaved", err))?;
    Ok(SyncStatus::of(&settings))
}

/// Hayate Library がこの本を開いて次の巻を書いていれば、その巻 (next_volume.rs)。最後の
/// ページで聞く。
#[tauri::command(async)]
fn get_next_volume(path: String, shared: State<SharedDir>) -> Option<next_volume::NextVolume> {
    next_volume::find(shared.0.as_deref()?, &path)
}

/// 起動のときに画面が 1 度だけ読む、この端末の設定 (表示・言語・読む速さ・名前を付けた表示。
/// settings.rs)。保存した欄だけを返し、無い欄は画面が既定の値で埋める。
#[tauri::command]
fn get_settings(settings: State<settings::Settings>) -> serde_json::Map<String, serde_json::Value> {
    settings.sections()
}

/// 設定の欄を書き換える。画面は変えた欄だけを、短くまとめてから送る。
#[tauri::command(async)]
fn save_settings(
    changes: serde_json::Map<String, serde_json::Value>,
    settings: State<settings::Settings>,
) -> CommandResult<()> {
    settings.save(changes)
}

/// 本に覚えてある、縦書き・横書きの選択と見開きのずれ。`book` は指紋 (無ければパス) から画面が
/// 作る見分け。
#[tauri::command(async)]
fn get_book_settings(
    book: String,
    store: State<settings::BookSettings>,
) -> settings::BookSettingsView {
    store.get(&book)
}

/// 本に選んだ向きを覚える。`None` なら忘れる。
#[tauri::command(async)]
fn set_book_writing_mode(
    book: String,
    mode: Option<String>,
    store: State<settings::BookSettings>,
) -> CommandResult<()> {
    store.set_writing_mode(&book, mode.as_deref())
}

/// コミックなどの見開きをずらしたかを覚える。
#[tauri::command(async)]
fn set_book_spread_shift(
    book: String,
    shifted: bool,
    store: State<settings::BookSettings>,
) -> CommandResult<()> {
    store.set_spread_shift(&book, shifted)
}

/// コミックなどの固定レイアウトの表示 (`width`・`scroll`) を覚える。`None` なら窓に収める。
#[tauri::command(async)]
fn set_book_fixed_view(
    book: String,
    view: Option<String>,
    store: State<settings::BookSettings>,
) -> CommandResult<()> {
    store.set_fixed_view(&book, view.as_deref())
}

#[tauri::command(async)]
fn set_book_reverse_page_direction(
    book: String,
    reversed: bool,
    store: State<settings::BookSettings>,
) -> CommandResult<()> {
    store.set_reverse_page_direction(&book, reversed)
}

/// この端末にインストールされているフォントファミリー。設定パネルのフォントの選択のため。
/// 作業用のスレッド (`async`) で読む。最初の呼び出しはシステムのすべての
/// フォントファイルをたどる。
#[tauri::command(async)]
fn list_system_fonts() -> Vec<String> {
    let list = fonts::families().to_vec();
    // 初回は端末の全フォントを走査して一時メモリを大きく使うので、空きを OS に返す
    memory::release_when_idle();
    list
}

/// 設定パネルの「ライセンス」に出す条文 (`licenses.rs`)
#[tauri::command(async)]
fn get_licenses() -> licenses::Licenses {
    licenses::licenses()
}

/// 本を閉じて、持っているものを放す。読み込み中の章があれば、終わるまで本は残る。
/// `open_id` が指定されている場合は、その世代の本だけを外す。
#[tauri::command(async)]
fn close_book(
    path: String,
    open_id: Option<u64>,
    client_id: Option<u64>,
    request_seq: Option<u64>,
    state: State<BookStore>,
    tokens: State<resources::ResourceTokens>,
    texts: State<search::ChapterTexts>,
) -> CommandResult<()> {
    let request = client_id
        .zip(request_seq)
        .map(|(client_id, seq)| ClientRequest { client_id, seq });
    state.close(&path, open_id, request, &tokens, &texts)?;
    Ok(())
}

/// 画面が、閉じる要求のイベントを受け取れるか (closing.rs) を伝える。準備できていない間は、
/// 閉じる要求を待たずに通す。
#[tauri::command(async)]
fn arm_close_guard(armed: bool, guard: State<closing::CloseGuard>) {
    guard.arm(armed);
}

/// 画面が貯めた記録を書き終えた。閉じる要求を通して、ウィンドウを閉じる。
#[tauri::command(async)]
fn finish_close(window: tauri::WebviewWindow) {
    closing::finish(&window, true);
}

/// タッチパッドでピンチすると、WebKitGTK がウィンドウ全体 (ツールバーもパネルもページも) を
/// 拡大し、拡大していないピクセルで測ったリーダーのレイアウトが崩れる。ページの
/// JavaScript からは断れないので、ここでピンチを止める。ウィジェットの `event`
/// シグナルにつないだ処理は、ピンチを拡大に変える WebKit 自身のクラスの処理より先に動くので、
/// Stop を返せばそこまで届かない。
///
/// ピンチは捨てずに `touchpad-pinch` イベントとしてページに渡し、画像の拡大表示がそれで
/// 拡大・縮小できるようにする (ImageViewer.tsx)。
///
/// Windows の WebView2 はもともとピンチでの拡大がオフになっていて (Tauri が拡大の
/// ショートカットキーをオフにしていて、ピンチもそれに含まれる)、macOS の WKWebView は
/// 頼まれない限り拡大しない。
#[cfg(target_os = "linux")]
fn block_pinch_zoom(window: &tauri::WebviewWindow) {
    use gtk::gdk;
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::WidgetExt;
    use tauri::Emitter;

    let app = window.app_handle().clone();
    let result = window.with_webview(move |webview| {
        webview.inner().connect_event(move |_, event| {
            let Some(pinch) = event.downcast_ref::<gdk::EventTouchpadPinch>() else {
                return gtk::glib::Propagation::Proceed;
            };
            // gdk 自身の phase の取り出しは bool に変えてしまい、begin・update・end を
            // 失うので、C の構造体からフィールドを読む
            let raw: *const gdk::ffi::GdkEventTouchpadPinch = pinch.to_glib_none().0;
            // SAFETY: `raw` は、この呼び出しの間借りているイベントの中を指す
            let phase = match i32::from(unsafe { (*raw).phase }) {
                gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_BEGIN => "begin",
                gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_UPDATE => "update",
                _ => "end",
            };
            let (x, y) = pinch.position();
            let _ = app.emit(
                "touchpad-pinch",
                TouchpadPinch {
                    phase,
                    scale: pinch.scale(),
                    x,
                    y,
                },
            );
            gtk::glib::Propagation::Stop
        });
    });
    if let Err(err) = result {
        log::warn!("Could not stop pinch zoom: {err}");
    }
}

/// WebKitGTK のキャッシュを、ブラウザほど大きくなく、文書の間で共有はする `DocumentBrowser` に
/// 合わせる。
///
/// 既定の `WebBrowser` は読み込んだものと描いたページを後で使うかもしれないとメモリに残す。
/// この画面は 1 枚きりで戻る・進むが無いので、それは要らない。ただし `DocumentViewer`
/// (リソースのキャッシュを持たない) にはしない。同梱のフォント (読書 UD明朝) を `@font-face`
/// で読む文書 (章の iframe、ページ数を数える文書) は、フォントを文書ごとに読み直して展開し、
/// 1 文書で約 20MB が Web プロセスに残って、文書を捨てても戻らなかった。本を 1 冊開くと
/// 約 300MB、文字の大きさやフォントを変えるたびに章の数に比例して増え、リリースビルドで同じ本を
/// 11 回開くと 0.8GB から 3GB になった。`DocumentBrowser` では同じ操作で 25MB ほどしか増えない
/// (`scripts/agent/memory.js`)
#[cfg(target_os = "linux")]
fn use_document_browser_cache(window: &tauri::WebviewWindow) {
    use webkit2gtk::{SettingsExt, WebContextExt, WebViewExt};

    let result = window.with_webview(|webview| {
        let view = webview.inner();
        if let Some(context) = view.context() {
            context.set_cache_model(webkit2gtk::CacheModel::DocumentBrowser);
        }
        // 単一画面の読書アプリでは使わないブラウザ機能と戻る/進むのページキャッシュを止め、
        // Web プロセスが不要なメモリを抱え込まないようにする
        if let Some(settings) = view.settings() {
            settings.set_enable_page_cache(false);
            settings.set_enable_back_forward_navigation_gestures(false);
            settings.set_enable_webgl(false);
            settings.set_enable_webaudio(false);
            settings.set_enable_media_stream(false);
            settings.set_enable_mediasource(false);
            settings.set_enable_dns_prefetching(false);
            settings.set_enable_offline_web_application_cache(false);
            settings.set_enable_html5_database(false);
        }
    });
    if let Err(err) = result {
        log::warn!("Could not set the webview cache model: {err}");
    }
}

#[cfg(target_os = "linux")]
const CHAPTER_FRAME_HISTORY_LOG: &str = "hayate_reader::chapter_frame_history";

/// 外した章の iframe の履歴が親の項目に残る問題と、この回避策の効果は WebKitGTK 2.52.6 で
/// 確かめた。Reader は章を移る履歴を自身で持つので、親の履歴が 1 件なら同じ項目を作り直す。
/// 公開 API は戻る・進むの一覧だけを復元し、今の画面を読み込み直さない。版を問わず使える。
#[cfg(target_os = "linux")]
fn reset_chapter_frame_history(webview: &tauri::Webview) {
    use std::sync::Once;
    use webkit2gtk::{BackForwardListExt, WebViewExt};

    static LOG_RESULT: Once = Once::new();
    let log_result = |message| {
        LOG_RESULT.call_once(|| log::debug!(target: CHAPTER_FRAME_HISTORY_LOG, "{message}"));
    };

    if let Err(err) = webview.with_webview(move |webview| {
        let view = webview.inner();
        let state = view
            .back_forward_list()
            .filter(|list| list.length() == 1)
            .and_then(|_| view.session_state());
        if let Some(state) = state {
            view.restore_session_state(&state);
            log_result("Restored the single webview history item");
        } else {
            log_result("Skipped restoring the webview history (no single item to restore)");
        }
    }) {
        log_result("Skipped restoring the webview history (webview unavailable)");
        log::warn!("Could not reset the webview session history: {err}");
    }
}

/// ページが受け取る形のタッチパッドのピンチ。`scale` はピンチを始めたときからの比で、`x`・
/// `y` はウィンドウのピクセルでの指の中心。
#[cfg(target_os = "linux")]
#[derive(Clone, serde::Serialize)]
struct TouchpadPinch {
    phase: &'static str,
    scale: f64,
    x: f64,
    y: f64,
}

/// OS のローカルのデータフォルダ。共有の読書位置のフォルダはこの中にある。
///
/// デバッグビルドは、`HAYATE_DEV_DATA_DIR` があれば代わりにそれを使う。
/// scripts/agent/app.js が、利用者の読書位置に触れずにアプリを動かせるように。Linux なら
/// XDG_DATA_HOME で足りるが、Windows の既定 (%LOCALAPPDATA%) を動かす環境変数は無い。
/// リリースビルドはこれを無視する。
fn local_data_dir(app: &tauri::App) -> tauri::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("HAYATE_DEV_DATA_DIR").filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    app.path().local_data_dir()
}

/// macOS の Quit の項目の id (macos_menu)
#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "quit";

/// macOS のメニュー。Tauri の既定のメニューの Quit (`NSApp terminate:`) だけを置き換える。
///
/// `terminate:` は、閉じる要求も終える要求も経ずに `applicationWillTerminate:` から終わるので、
/// 画面に貯めた記録を書き切らせる間が無い (closing.rs)。自前の項目は `app.exit()` を呼び、
/// 終える要求を止めて書き切らせてから終える。Quit は、既定のメニューでは、アプリのメニュー (先頭)
/// の最後の項目。見つからなければ既定のままにする (⌘Q は貯めた分を失いうるだけで、終われる)。
#[cfg(target_os = "macos")]
fn macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItemBuilder, MenuItemKind};

    let menu = Menu::default(app)?;
    let app_menu = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) => Some(submenu),
        _ => None,
    });
    if let Some(app_menu) = app_menu {
        if let Some(MenuItemKind::Predefined(quit)) = app_menu.items()?.pop() {
            app_menu.remove(&quit)?;
            app_menu.append(
                &MenuItemBuilder::with_id(QUIT_MENU_ID, "Quit")
                    .accelerator("CmdOrCtrl+Q")
                    .build(app)?,
            )?;
            return Ok(menu);
        }
    }
    log::warn!("Could not find the Quit item: ⌘Q will not wait for the page to save");
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = builder.on_page_load(|webview, load| {
        if webview.label() == "main" && load.event() == tauri::webview::PageLoadEvent::Finished {
            reset_chapter_frame_history(webview);
        }
    });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_MENU_ID {
            app.exit(0);
        }
    });
    let app = builder
        // 最初に登録するプラグインでなければならない。2 つ目の起動 (アプリを開いたまま本を
        // ダブルクリックしたときにファイルマネージャがすること) はすぐに終わり、代わりに
        // argv をこちらに転送する。
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(file) = book_from_args(argv) {
                queue_open(app, file);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(BookStore::default())
        .manage(resources::ResourceTokens::default())
        .manage(search::ChapterTexts::default())
        .manage(search::Searches::default())
        // 開いている本の画像とフォント (resources.rs)。メインスレッドとは別に読む。画像の
        // 本のページは大きい
        .register_asynchronous_uri_scheme_protocol(resources::SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(resources::respond(
                    &app.state::<resources::ResourceTokens>(),
                    &request,
                ));
                // 画像 (コミックなら 1 枚数 MB) を読んで渡し終えた
                memory::release_when_idle();
            });
        })
        .manage(PendingOpen::default())
        .manage(closing::CloseGuard::default())
        .invoke_handler(tauri::generate_handler![
            begin_book_client,
            open_book,
            get_chapter,
            get_chapters_batch,
            close_book,
            search_book,
            take_pending_file,
            open_book_records,
            save_reading_state,
            record_reading,
            save_annotations,
            export_notes,
            list_recent_books,
            pull_recent_books,
            forget_recent_book,
            get_sync_settings,
            choose_sync_folder,
            stop_sync,
            get_next_volume,
            list_system_fonts,
            get_settings,
            save_settings,
            get_book_settings,
            set_book_fixed_view,
            set_book_reverse_page_direction,
            set_book_writing_mode,
            set_book_spread_shift,
            get_licenses,
            get_version_info,
            arm_close_guard,
            finish_close
        ])
        .setup(|app| {
            // 読書位置は Hayate Library と共有するので、このアプリのデータの中ではなく、
            // 両方のアプリのデータの隣に置く
            let local_data = local_data_dir(app).ok();
            let shared = local_data.as_deref().map(reading_state::shared_dir);
            if shared.is_none() {
                log::warn!("No local data directory: reading positions will not be remembered");
            }
            // Hayate Library がこのアプリを起動するための場所。デバッグビルドでは書かない。
            // 書くと Library が target/ のフォルダを指してしまう
            if let (Some(shared), false) = (&shared, cfg!(debug_assertions)) {
                if let Err(err) = app_location::register(shared) {
                    log::warn!("Could not record where the app is installed: {err}");
                }
            }
            app.manage(SharedDir(shared));

            // この端末の設定 (settings.rs)。ウィンドウの大きさと同じく、このアプリ自身のデータ
            // フォルダに置く。本ごとの設定は大きくなりうるので、起動の裏で読んでおく
            let app_data = local_data
                .as_deref()
                .map(|dir| dir.join(&app.config().identifier));
            app.manage(settings::Settings::open(app_data.as_deref()));
            app.manage(settings::BookSettings::new(app_data.as_deref()));
            let preload = app.handle().clone();
            std::thread::spawn(move || preload.state::<settings::BookSettings>().preload());

            if cfg!(debug_assertions) {
                let logger = tauri_plugin_log::Builder::default().level(log::LevelFilter::Info);
                #[cfg(target_os = "linux")]
                let logger = logger.level_for(CHAPTER_FRAME_HISTORY_LOG, log::LevelFilter::Debug);
                app.handle().plugin(logger.build())?;
            } else {
                let logger = tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Off)
                    .level_for(closing::LOG_TARGET, log::LevelFilter::Info);
                // ログの保存先が使えなくても Reader は起動する。
                let _ = app.handle().plugin(logger.build());
            }
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "linux")]
                {
                    block_pinch_zoom(&window);
                    use_document_browser_cache(&window);
                }
                closing::watch(&window);
                // ウィンドウは隠して作ってあり、前回閉じたときの大きさに戻してから見せる
                match &local_data {
                    Some(dir) => {
                        let file = window_state::file_path(&dir.join(&app.config().identifier));
                        window_state::restore(&window, &file);
                        window_state::track(&window, file);
                    }
                    None => {
                        let _ = window.show();
                    }
                }
            }
            // Windows と Linux は、ダブルクリックしたファイルを引数で渡す。macOS は渡さず、
            // 下で扱う Opened イベントを送る。
            if let Some(file) = book_from_args(std::env::args()) {
                queue_open(app.handle(), file);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|app_handle, event| {
        // アプリを終える要求 (`app.exit()`、macOS の Quit の項目、最後のウィンドウが閉じたとき)。
        // 画面に貯めた記録を書き切らせてから終える (closing.rs)
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            closing::on_exit_requested(app_handle, api);
        }
        if matches!(&event, tauri::RunEvent::Exit) {
            log::info!(target: closing::LOG_TARGET, "RunEvent::Exit pid={}", std::process::id());
        }
        // macOS は、ダブルクリックしたファイルを Apple イベントで届ける。起動するときにも、
        // すでに動いているときにも。
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    if let Some(path) = path.to_str() {
                        queue_open(
                            app_handle,
                            PendingFile {
                                path: path.to_string(),
                                bookmark_id: None,
                            },
                        );
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{book_from_args, dialog_text, PendingFile};

    #[test]
    fn dialog_text_is_bounded_and_never_empty() {
        assert_eq!(dialog_text("吾輩は猫である", "notes"), "吾輩は猫である");
        assert_eq!(dialog_text("a\nb\u{7}c", "notes"), "abc");
        assert_eq!(dialog_text(" \t ", "notes"), "notes");
        assert_eq!(dialog_text(&"x".repeat(500), "notes").chars().count(), 200);
    }

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| arg.to_string()).collect()
    }

    fn book(path: &str, bookmark_id: Option<&str>) -> Option<PendingFile> {
        Some(PendingFile {
            path: path.to_string(),
            bookmark_id: bookmark_id.map(str::to_string),
        })
    }

    #[test]
    fn book_from_args_picks_the_book_past_flags() {
        assert_eq!(
            book_from_args(argv(&[
                "hayate-reader",
                "--flag",
                "/books/猫.EPUB",
                "b.epub"
            ])),
            book("/books/猫.EPUB", None)
        );
    }

    #[test]
    fn book_from_args_takes_an_aozora_text_as_well() {
        assert_eq!(
            book_from_args(argv(&["hayate-reader", "/books/kokoro.txt"])),
            book("/books/kokoro.txt", None)
        );
    }

    #[test]
    fn book_from_args_takes_the_bookmark_hayate_library_asks_for() {
        assert_eq!(
            book_from_args(argv(&[
                "hayate-reader",
                "--bookmark=bm-m1abc-x9y8z7",
                "/books/a.epub"
            ])),
            book("/books/a.epub", Some("bm-m1abc-x9y8z7"))
        );
        // こちらの id でないものは落とし、本はそれでも開く
        for bad in [
            "--bookmark=",
            "--bookmark=a b",
            "--bookmark=../x",
            "--bookmark=<script>",
        ] {
            assert_eq!(
                book_from_args(argv(&["hayate-reader", bad, "/books/a.epub"])),
                book("/books/a.epub", None),
                "{bad}"
            );
        }
        let long = format!("--bookmark={}", "a".repeat(65));
        assert_eq!(
            book_from_args(argv(&["hayate-reader", &long, "/books/a.epub"])),
            book("/books/a.epub", None)
        );
    }

    #[test]
    fn book_from_args_ignores_the_program_name_and_other_files() {
        assert_eq!(book_from_args(argv(&["/opt/reader.epub"])), None);
        assert_eq!(book_from_args(argv(&["hayate-reader", "cover.png"])), None);
        assert_eq!(book_from_args(Vec::new()), None);
    }

    /// Hayate Library の `is_bookmark_id` が渡してよいとする id を、同じ見本で確かめる
    /// (shared-format/vectors/bookmark-id.json)
    #[test]
    fn book_from_args_takes_the_shared_bookmark_ids() {
        let file = crate::shared_format::vectors("bookmark-id");
        let constants = crate::shared_format::vectors("constants");
        assert_eq!(
            crate::MAX_BOOKMARK_ID_CHARS as u64,
            crate::shared_format::number(
                &constants["limits"]["bookmarkIdBytes"],
                "bookmarkIdBytes"
            )
        );
        for case in crate::shared_format::array(&file["cases"], "cases") {
            let id = crate::shared_format::string(&case["id"], "id");
            let got = book_from_args(argv(&[
                "hayate-reader",
                &format!("--bookmark={id}"),
                "/books/a.epub",
            ]))
            .and_then(|pending| pending.bookmark_id);
            let expected = case["accepted"].as_bool().unwrap().then(|| id.to_string());
            assert_eq!(got, expected, "bookmark-id.json: {id:?}");
        }
    }
}
