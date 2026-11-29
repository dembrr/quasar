//! Подсветка иконки в строке меню, пока окно открыто — как у системных меню (Wi‑Fi, звук).
//!
//! Системный `highlight:` на свежих macOS рисуется только во время нажатия или открытого
//! NSMenu, поэтому «таблетку» рисуем сами — слоем кнопки статус-айтема.

use objc2::MainThreadMarker;
use objc2_app_kit::{NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSColor};
use objc2_foundation::NSArray;
use tauri::{AppHandle, Runtime};

pub fn set<R: Runtime>(app: &AppHandle<R>, tray_id: &str, on: bool) {
    let Some(tray) = app.tray_by_id(tray_id) else { return };
    let _ = tray.with_inner_tray_icon(move |t| {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(button) = t.ns_status_item().and_then(|item| item.button(mtm)) else { return };
        button.setWantsLayer(true);
        let Some(layer) = button.layer() else { return };
        if !on {
            layer.setBackgroundColor(None);
            return;
        }
        // цвет таблетки как у системы: светлая на тёмной строке меню, тёмная на светлой
        let names = unsafe { NSArray::from_slice(&[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]) };
        let dark = button
            .effectiveAppearance()
            .bestMatchFromAppearancesWithNames(&names)
            .is_some_and(|n| unsafe { &*n == NSAppearanceNameDarkAqua });
        let color = if dark {
            NSColor::colorWithWhite_alpha(1.0, 0.18)
        } else {
            NSColor::colorWithWhite_alpha(0.0, 0.10)
        };
        layer.setBackgroundColor(Some(&color.CGColor()));
        layer.setCornerRadius(button.bounds().size.height / 2.0);
    });
}
