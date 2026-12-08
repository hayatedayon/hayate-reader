// ウィンドウを閉じる前 (アプリを終える前) に、画面が貯めている記録を書き切らせる。
//
// 読書位置は、最初の変更から 1.5 秒ぶん貯めてから書く (src/hooks/useReadingState.ts)。ウィンドウを
// 閉じたとき、`pagehide` から呼んだ保存の IPC は、プロセスの終了に間に合わずに書かれなかった
// (200ms ごとに 5 回ページを送って 0.1 秒後に閉じると、位置が失われた)。
//
// そこで、閉じる要求 (`CloseRequested`) をいったん止めて画面に知らせ、画面が貯めたものを書き
// 終えて `finish_close` を呼ぶのを待ってから閉じる。画面が応えなくても、書き込みが終わらなくても、
// `TIMEOUT` が過ぎれば閉じる。保存の失敗でアプリが閉じられなくなってはならない。
//
// アプリを終える要求 (`RunEvent::ExitRequested`) も同じ道を通す。Linux と Windows は、ウィンドウを
// 閉じる操作がどれも `CloseRequested` を経るので、これまでの道だけで足りる。macOS の ⌘Q (メニューの
// Quit) は `NSApp terminate:` で、tao は `applicationShouldTerminate:` を持たず、`CloseRequested` も
// `ExitRequested` も経ずに `applicationWillTerminate:` から `RunEvent::Exit` に進む。そこでは
// 待てないので、Quit の項目を `app.exit()` を呼ぶ自前の項目にして (lib.rs)、`ExitRequested` を
// 止めて同じ待ち方をする。待ちが終わったら (応え・時間切れ) ウィンドウを閉じる。このアプリは
// ウィンドウが 1 つで、最後のウィンドウが閉じれば終わる。
//
// 動き:
//  - 画面が準備できていない (起動中、画面を作り直している途中) ときは、待たずに閉じる。
//    貯めたものが無い。
//  - 要求が 1 度来たら画面に知らせ、待つ。待っている間に来た 2 度目以降の要求は、そのまま
//    待つ (時間切れがあるので、待ち続けることはない)。
//  - 画面が `finish_close` を呼ぶか、時間が切れたら、閉じる (閉じる要求がもう 1 度来るが、
//    今度は通す)。
//  - 本を開いていないときや、書くものが無いときも、画面は同じ道を通って、すぐに応える。
//  - 終える要求は、メインのウィンドウがもう無ければ待たずに終える (待つ相手がいない)。
//    閉じる要求を待っている間に来た終える要求も、同じ待ちに加わる。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, ExitRequestApi, Manager, WebviewWindow, WindowEvent};

/// メインのウィンドウのラベル (tauri.conf.json)
const MAIN_WINDOW: &str = "main";

/// 画面に閉じる要求を知らせるイベント。
pub const EVENT: &str = "close-requested";
pub const LOG_TARGET: &str = "reader_shutdown";

/// 画面の応えを待つ最長の時間。普通は数 ms で応える。
const TIMEOUT: Duration = Duration::from_millis(1500);

/// 閉じる要求にどう答えるか。
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// そのまま閉じる。
    Close,
    /// 閉じるのを止め、画面に知らせて待つ。
    Ask,
    /// 閉じるのを止める。もう画面に知らせて待っている。
    Wait,
}

/// 閉じる要求の状態。アプリに 1 つ。
#[derive(Default)]
pub struct CloseGuard {
    /// 画面がイベントを受け取る準備をした
    armed: AtomicBool,
    /// 画面に知らせて、応えを待っている
    waiting: AtomicBool,
    /// 閉じてよい (次の閉じる要求は通す)
    confirmed: AtomicBool,
    close_requested: AtomicBool,
    #[cfg(target_os = "linux")]
    web_process_terminated: AtomicBool,
}

impl CloseGuard {
    pub fn arm(&self, armed: bool) {
        self.armed.store(armed, Ordering::SeqCst);
    }

    pub fn on_close_requested(&self) -> Decision {
        if self.confirmed.load(Ordering::SeqCst) || !self.armed.load(Ordering::SeqCst) {
            return Decision::Close;
        }
        if self.waiting.swap(true, Ordering::SeqCst) {
            Decision::Wait
        } else {
            Decision::Ask
        }
    }

    /// アプリを終える要求にどう答えるか。`Close` は、そのまま終える。メインのウィンドウが
    /// もう無ければ、知らせる相手がいないので待たない。
    pub fn on_exit_requested(&self, window_exists: bool) -> Decision {
        if window_exists {
            self.on_close_requested()
        } else {
            Decision::Close
        }
    }

    /// 待っているものがあれば、閉じてよいことにする。閉じる操作をするべきなら true
    /// (画面の応えと時間切れの早い方だけが true を受け取る)。
    pub fn confirm(&self) -> bool {
        self.waiting.load(Ordering::SeqCst) && !self.confirmed.swap(true, Ordering::SeqCst)
    }

    #[cfg(target_os = "linux")]
    fn take_web_process_termination(&self) -> bool {
        !self.web_process_terminated.swap(true, Ordering::SeqCst)
    }
}

/// ウィンドウの閉じる要求を `CloseGuard` に通す。
pub fn watch(window: &WebviewWindow) {
    let watched = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let guard = watched.state::<CloseGuard>();
            if !guard.close_requested.swap(true, Ordering::SeqCst) {
                log::info!(target: LOG_TARGET, "CloseRequested pid={}", std::process::id());
            }
            match guard.on_close_requested() {
                Decision::Close => terminate_web_process(&watched),
                Decision::Wait => api.prevent_close(),
                Decision::Ask => {
                    api.prevent_close();
                    ask(&watched);
                }
            }
        }
        WindowEvent::Destroyed => {
            log::info!(target: LOG_TARGET, "Window destroyed pid={}", std::process::id());
        }
        _ => {}
    });
}

/// アプリを終える要求 (`RunEvent::ExitRequested`) を `CloseGuard` に通す。
pub fn on_exit_requested(app: &AppHandle, api: &ExitRequestApi) {
    let window = app.get_webview_window(MAIN_WINDOW);
    match app
        .state::<CloseGuard>()
        .on_exit_requested(window.is_some())
    {
        Decision::Close => {
            if let Some(window) = window {
                terminate_web_process(&window);
            }
        }
        Decision::Wait => api.prevent_exit(),
        Decision::Ask => {
            api.prevent_exit();
            if let Some(window) = window {
                ask(&window);
            }
        }
    }
}

/// 画面に知らせ、時間切れの見張りを始める。
fn ask(window: &WebviewWindow) {
    if let Err(err) = window.emit(EVENT, ()) {
        log::warn!("Could not ask the page to save before closing: {err}");
    }
    let timed_out = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TIMEOUT);
        finish(&timed_out, false);
    });
}

/// 閉じてよいことにして、閉じる。2 度目以降は何もしない。閉じられなければ、アプリごと終える
/// (終える要求を待っていたときに、終われなくならないように)。
pub fn finish(window: &WebviewWindow, page_replied: bool) {
    if !window.state::<CloseGuard>().confirm() {
        return;
    }
    let outcome = if page_replied { "settled" } else { "timed out" };
    log::info!(target: LOG_TARGET, "Page save {outcome} pid={}", std::process::id());
    if window.close().is_err() {
        terminate_web_process(window);
        window.app_handle().exit(0);
    }
}

/// Linux の WebKitGTK では、ウィンドウの破棄に伴う IPC 切断で `WebKitWebProcess` が
/// `exit()` へ進み、Mesa `libgallium` の `atexit` 破棄処理の時点で `SkiaGPUWorker` 等の
/// スレッドが残っていて、競合によりヒープ破壊 (`free(): corrupted unsorted chunks` / SIGABRT) を
/// 起こすと見られる。`CloseGuard` が閉じてよいと判定した後（保存の書き切り後、時間切れ、
/// または待たずに閉じる場合を含む）、ウィンドウを閉じる直前に Web プロセスを明示的に
/// 終了させて `exit()` 経路を避ける。Reader は Web プロセス側に永続状態を持たない。
#[cfg(target_os = "linux")]
fn terminate_web_process(window: &WebviewWindow) {
    use webkit2gtk::WebViewExt;

    if !window.state::<CloseGuard>().take_web_process_termination() {
        return;
    }
    if let Err(err) = window.with_webview(|webview| {
        webview.inner().terminate_web_process();
    }) {
        log::warn!("Could not terminate the web process before closing: {err}");
    }
}

#[cfg(not(target_os = "linux"))]
fn terminate_web_process(_window: &WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_is_not_ready_is_closed_at_once() {
        let guard = CloseGuard::default();
        assert_eq!(guard.on_close_requested(), Decision::Close);
        // 待っていないので、確かめるものも無い
        assert!(!guard.confirm());
    }

    #[test]
    fn a_ready_page_is_asked_once_and_waited_for() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_close_requested(), Decision::Ask);
        assert_eq!(guard.on_close_requested(), Decision::Wait);
        assert_eq!(guard.on_close_requested(), Decision::Wait);
    }

    #[test]
    fn the_answer_or_the_timeout_closes_once_and_the_next_request_goes_through() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_close_requested(), Decision::Ask);
        // 画面の応えと時間切れが重なっても、閉じる操作は 1 度
        assert!(guard.confirm());
        assert!(!guard.confirm());
        assert_eq!(guard.on_close_requested(), Decision::Close);
    }

    #[test]
    fn an_exit_request_takes_the_same_way_as_a_close_request() {
        let guard = CloseGuard::default();
        // 画面が準備できていない
        assert_eq!(guard.on_exit_requested(true), Decision::Close);
        guard.arm(true);
        assert_eq!(guard.on_exit_requested(true), Decision::Ask);
        assert_eq!(guard.on_exit_requested(true), Decision::Wait);
        // 画面の応えか時間切れで 1 度だけ閉じる操作をし、次の要求は通る
        assert!(guard.confirm());
        assert!(!guard.confirm());
        assert_eq!(guard.on_exit_requested(true), Decision::Close);
        assert_eq!(guard.on_close_requested(), Decision::Close);
    }

    #[test]
    fn an_exit_request_without_a_window_is_never_waited_for() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_exit_requested(false), Decision::Close);
        // 待ってもいない (知らせる相手がいなかった)
        assert!(!guard.confirm());
        // 閉じる要求を待っている間に窓が無くなっても、終えられる
        assert_eq!(guard.on_close_requested(), Decision::Ask);
        assert_eq!(guard.on_exit_requested(false), Decision::Close);
    }

    #[test]
    fn an_exit_request_during_a_close_request_joins_the_wait() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_close_requested(), Decision::Ask);
        assert_eq!(guard.on_exit_requested(true), Decision::Wait);
        // 待ちを終わらせるのは 1 つだけ。そのあとの終える要求は通る
        assert!(guard.confirm());
        assert_eq!(guard.on_exit_requested(true), Decision::Close);
    }

    #[test]
    fn a_close_request_during_an_exit_request_joins_the_wait() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_exit_requested(true), Decision::Ask);
        assert_eq!(guard.on_close_requested(), Decision::Wait);
        assert!(guard.confirm());
        assert_eq!(guard.on_close_requested(), Decision::Close);
    }

    #[test]
    fn a_page_that_went_away_during_an_exit_request_does_not_block_exiting() {
        let guard = CloseGuard::default();
        guard.arm(true);
        assert_eq!(guard.on_exit_requested(true), Decision::Ask);
        guard.arm(false);
        // 画面が消えたあとの要求は通る。待ちは時間切れが終わらせる
        assert_eq!(guard.on_exit_requested(true), Decision::Close);
        assert!(guard.confirm());
    }

    #[test]
    fn a_page_that_went_away_is_not_waited_for() {
        let guard = CloseGuard::default();
        guard.arm(true);
        guard.arm(false);
        assert_eq!(guard.on_close_requested(), Decision::Close);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn web_process_termination_runs_at_most_once() {
        let guard = CloseGuard::default();
        assert!(guard.take_web_process_termination());
        assert!(!guard.take_web_process_termination());
    }
}
