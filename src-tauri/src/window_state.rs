// ウィンドウを、前回閉じたときの大きさと場所で開く。
//
// ウィンドウは隠して作ると宣言してあり (tauri.conf.json)、戻してからここで見せる。既定の
// 大きさで出てから跳ねることがないように。持つものは小さく、使う前に確かめる。常識の範囲の
// 大きさと、まだある画面の上の位置。前回は 2 つ目の画面で閉じ、その画面をもう外していても、
// 見える場所で開く。
//
// 大きさは論理ピクセルで持ち、画面の拡大率を変えても保たれる。位置は物理ピクセルで持つ。
// 画面が自分の場所を伝える単位なので。最大化して閉じたウィンドウは最大化して戻り、
// 最大化する前の大きさを持つ。Wayland では位置はコンポジタが選ぶもので、設定しても何も
// 起きない。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{LogicalSize, PhysicalPosition, Runtime, WebviewWindow, WindowEvent};

use crate::shared_file;

const FILE_NAME: &str = "window-state.json";
const MAX_FILE_BYTES: u64 = 4096;
/// ウィンドウ自身の最小より小さいのは誤り。どの画面より大きいのは手で編集したファイル
const MIN_SIDE: f64 = 200.0;
const MAX_SIDE: f64 = 16_384.0;
/// 位置を使うために、ウィンドウの左上の角がどれだけ画面の上にあればよいか
const VISIBLE_MARGIN: i32 = 64;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Saved {
    width: f64,
    height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<i32>,
    maximized: bool,
}

/// 画面の範囲 (物理ピクセル)
#[derive(Clone, Copy, Debug)]
pub struct Area {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

/// アプリ自身のデータフォルダから決まる、ファイルの置き場所。
pub fn file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(FILE_NAME)
}

/// ウィンドウを元に戻してから見せる。何があっても見せる。隠れたままのウィンドウは、
/// 落ちたように見える。
pub fn restore<R: Runtime>(window: &WebviewWindow<R>, file: &Path) {
    let saved: Option<Saved> = shared_file::read_json(file, MAX_FILE_BYTES).ok();
    if let Some(saved) = saved.and_then(usable) {
        let monitors: Vec<Area> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|monitor| Area {
                x: monitor.position().x,
                y: monitor.position().y,
                width: monitor.size().width,
                height: monitor.size().height,
            })
            .collect();
        let _ = window.set_size(LogicalSize::new(saved.width, saved.height));
        if let Some((x, y)) = position_on(&saved, &monitors) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
        if saved.maximized {
            let _ = window.maximize();
        }
    }
    let _ = window.show();
}

/// ウィンドウの大きさと場所を追い、閉じるときに書く。
pub fn track<R: Runtime>(window: &WebviewWindow<R>, file: PathBuf) {
    let state = Arc::new(Mutex::new(Saved::default()));
    remember(window, &state);
    let tracked = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => remember(&tracked, &state),
        WindowEvent::CloseRequested { .. } => {
            let Ok(mut saved) = state.lock() else { return };
            saved.maximized = tracked.is_maximized().unwrap_or(false);
            if let Some(saved) = usable(*saved) {
                if let Err(err) = shared_file::write_json(&file, &saved) {
                    log::warn!("Could not remember the window's size: {err}");
                }
            }
        }
        _ => {}
    });
}

/// ウィンドウの大きさと場所を書き留める。最大化か全画面のときは除く。その大きさは
/// 画面のもので、戻るべきはその前の大きさ。
fn remember<R: Runtime>(window: &WebviewWindow<R>, state: &Mutex<Saved>) {
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    if maximized || fullscreen || minimized {
        return;
    }
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    let Ok(mut saved) = state.lock() else { return };
    saved.width = f64::from(size.width) / scale;
    saved.height = f64::from(size.height) / scale;
    if let Ok(position) = window.outer_position() {
        saved.x = Some(position.x);
        saved.y = Some(position.y);
    }
}

/// 保存した状態。ウィンドウがとりうる大きさなら。
fn usable(saved: Saved) -> Option<Saved> {
    let side = |value: f64| value.is_finite() && (MIN_SIDE..=MAX_SIDE).contains(&value);
    (side(saved.width) && side(saved.height)).then_some(saved)
}

/// 保存した位置。ウィンドウの角が `monitors` のどれかの上にあるなら。
fn position_on(saved: &Saved, monitors: &[Area]) -> Option<(i32, i32)> {
    let (x, y) = (saved.x?, saved.y?);
    let visible = monitors.iter().any(|area| {
        let right = area
            .x
            .saturating_add(i32::try_from(area.width).unwrap_or(i32::MAX));
        let bottom = area
            .y
            .saturating_add(i32::try_from(area.height).unwrap_or(i32::MAX));
        x >= area.x - VISIBLE_MARGIN
            && x.saturating_add(VISIBLE_MARGIN) <= right
            && y >= area.y - VISIBLE_MARGIN
            && y.saturating_add(VISIBLE_MARGIN) <= bottom
    });
    visible.then_some((x, y))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(x: i32, y: i32) -> Saved {
        Saved {
            width: 1200.0,
            height: 800.0,
            x: Some(x),
            y: Some(y),
            maximized: false,
        }
    }

    const SCREENS: [Area; 2] = [
        Area {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
        Area {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1440,
        },
    ];

    #[test]
    fn a_position_on_a_monitor_is_used() {
        assert_eq!(position_on(&saved(100, 100), &SCREENS), Some((100, 100)));
        assert_eq!(position_on(&saved(2500, 300), &SCREENS), Some((2500, 300)));
        // 上の端のすぐ上にあるタイトルバーも数に入れる
        assert_eq!(position_on(&saved(10, -20), &SCREENS), Some((10, -20)));
    }

    #[test]
    fn a_position_on_a_monitor_that_is_gone_is_not() {
        assert_eq!(position_on(&saved(2500, 300), &SCREENS[..1]), None);
        assert_eq!(position_on(&saved(-5000, 0), &SCREENS), None);
        assert_eq!(
            position_on(
                &Saved {
                    x: None,
                    ..saved(0, 0)
                },
                &SCREENS
            ),
            None
        );
        assert_eq!(position_on(&saved(100, 100), &[]), None);
    }

    #[test]
    fn only_a_sensible_size_is_used() {
        assert!(usable(saved(0, 0)).is_some());
        assert!(usable(Saved {
            width: 50.0,
            ..saved(0, 0)
        })
        .is_none());
        assert!(usable(Saved {
            height: f64::NAN,
            ..saved(0, 0)
        })
        .is_none());
        assert!(usable(Saved {
            width: 1e9,
            ..saved(0, 0)
        })
        .is_none());
        assert!(usable(Saved::default()).is_none());
    }

    #[test]
    fn the_state_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = file_path(dir.path());
        shared_file::write_json(&file, &saved(12, 34)).unwrap();
        let read: Saved = shared_file::read_json(&file, MAX_FILE_BYTES).unwrap();
        assert_eq!(read, saved(12, 34));
    }
}
