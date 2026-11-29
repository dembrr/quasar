//! Подсветка иконки в строке меню, пока окно открыто — как у системных меню (Wi‑Fi, звук).

use objc2::MainThreadMarker;
use tauri::{AppHandle, Runtime};

pub fn set<R: Runtime>(app: &AppHandle<R>, tray_id: &str, on: bool) {
    let Some(tray) = app.tray_by_id(tray_id) else { return };
    let _ = tray.with_inner_tray_icon(move |t| {
        let Some(mtm) = MainThreadMarker::new() else { return };
        if let Some(button) = t.ns_status_item().and_then(|item| item.button(mtm)) {
            button.highlight(on);
        }
    });
}
