//! Режим Liquid Glass: под каждым кораблём лежит настоящий системный NSGlassEffectView (macOS 26+).
//! Веб-часть окна прозрачная, стекло — под ней. Интерфейс каждый кадр присылает, где сейчас
//! корабли, и мы двигаем стёкла следом (только сдвиг и масштаб — наклонять NSView нельзя).

use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::{ClassType, MainThreadMarker};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSColor, NSGlassEffectView, NSView, NSWindow, NSWindowOrderingMode};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde::Deserialize;

#[derive(Deserialize, Clone, PartialEq)]
pub struct Pane {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub r: f64,                     // радиус скругления
    pub tint: Option<[f64; 4]>,     // RGBA 0..1 — подкраска стекла
    #[serde(default = "one")]
    pub a: f64,                     // прозрачность — для анимаций удаления и закрытия
    #[serde(default)]
    pub clip: Option<[f64; 2]>,     // [верх, низ] окошка прокрутки: всё, что за ним, срезается
}

fn one() -> f64 {
    1.0
}

struct Glass {
    host: Retained<NSView>, // обрезающий контейнер: при прокрутке корабль уезжает за край окошка списка
    view: Retained<NSGlassEffectView>,
    tint: Option<[f64; 4]>,
    r: f64,
    a: f64,
}

thread_local! {
    static VIEWS: RefCell<Vec<Glass>> = const { RefCell::new(Vec::new()) };
}

/// Доступно ли системное стекло (macOS 26+)
pub fn available() -> bool {
    objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some()
}

fn color(c: Option<[f64; 4]>) -> Option<Retained<NSColor>> {
    c.map(|[r, g, b, a]| NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, a))
}

/// Вызывать только в главном потоке. ns_window — указатель из WebviewWindow::ns_window()
pub fn layout(ns_window: usize, panes: &[Pane]) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    if !available() {
        return;
    }
    let win: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
    let Some(content) = win.contentView() else { return };
    let flipped = content.isFlipped();
    let height = content.frame().size.height;

    VIEWS.with(|cell| {
        let mut views = cell.borrow_mut();
        if cfg!(debug_assertions) && views.len() != panes.len() {
            println!("[glass] {} → {} стёкол, flipped={flipped}", views.len(), panes.len());
        }
        while views.len() < panes.len() {
            let view = NSGlassEffectView::new(mtm);
            view.setCornerRadius(18.0);
            let host = NSView::new(mtm);
            host.setClipsToBounds(true);
            host.addSubview(view.as_super());
            // держимся за верхний край: окно меняет высоту (fit) — стёкла не уезжают вместе с низом
            host.setAutoresizingMask(if flipped {
                NSAutoresizingMaskOptions::ViewMaxYMargin
            } else {
                NSAutoresizingMaskOptions::ViewMinYMargin
            });
            // под веб-частью окна: она прозрачная, стекло видно сквозь неё
            content.addSubview_positioned_relativeTo(&host, NSWindowOrderingMode::Below, None);
            views.push(Glass { host, view, tint: None, r: 18.0, a: 1.0 });
        }
        while views.len() > panes.len() {
            if let Some(g) = views.pop() {
                g.host.removeFromSuperview();
            }
        }
        for (g, p) in views.iter_mut().zip(panes) {
            // контейнер — пересечение корабля с окошком прокрутки (по вертикали), координаты сверху вниз
            let (top, bottom) = match p.clip {
                Some([c0, c1]) => (p.y.max(c0), (p.y + p.h).min(c1).max(p.y.max(c0))),
                None => (p.y, p.y + p.h),
            };
            let hh = bottom - top;
            let hy = if flipped { top } else { height - bottom };
            g.host.setFrame(NSRect::new(NSPoint::new(p.x, hy), NSSize::new(p.w, hh)));
            // стекло внутри контейнера (у NSView начало координат снизу)
            let gy = if g.host.isFlipped() { p.y - top } else { hh - (p.y - top) - p.h };
            g.view.setFrame(NSRect::new(NSPoint::new(0.0, gy), NSSize::new(p.w, p.h)));
            if (g.r - p.r).abs() > 0.01 {
                g.view.setCornerRadius(p.r);
                g.r = p.r;
            }
            if (g.a - p.a).abs() > 0.001 {
                g.view.setAlphaValue(p.a);
                g.a = p.a;
            }
            if g.tint != p.tint {
                g.view.setTintColor(color(p.tint).as_deref());
                g.tint = p.tint;
            }
        }
    });
}
