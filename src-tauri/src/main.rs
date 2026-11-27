mod clip;

use base64::Engine;
use clip::Content;
use serde::{Deserialize, Serialize};
use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const MAX_ITEMS: usize = 200;
const POLL_MS: u64 = 400;
const HOTKEY: &str = "CommandOrControl+Shift+V";
// Мини-окно как у Pulsar: прозрачное, панели 292 + поля по 40 (для тени и покачивания)
const WIN_W: f64 = 372.0;
const WIN_H: f64 = 520.0; // стартовая высота — дальше интерфейс подгоняет её сам (fit)
const THUMB: u32 = 720; // сторона превью картинки

#[derive(Serialize, Deserialize, Clone)]
struct Item {
    id: u64,
    kind: String, // text | image | files
    #[serde(default)]
    text: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    w: u32,
    #[serde(default)]
    h: u32,
    #[serde(default)]
    bytes: u64,
    hash: u64,
    #[serde(default)]
    app: String, // откуда скопировано
    t: u64,      // когда (мс)
}

struct St {
    items: Mutex<Vec<Item>>,
    dir: PathBuf,
    own_change: Mutex<isize>,       // changeCount после нашей записи — её не считаем новой
    prev_app: Mutex<Option<i32>>,   // куда вернуть фокус и вставить
    hidden_at: Mutex<Option<Instant>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn hash_of<T: Hash + ?Sized>(v: &T) -> u64 {
    let mut h = DefaultHasher::new();
    v.hash(&mut h);
    h.finish()
}

// ---------- хранилище ----------

impl St {
    fn img_path(&self, id: u64) -> PathBuf {
        self.dir.join("img").join(format!("{id}.png"))
    }
    fn thumb_path(&self, id: u64) -> PathBuf {
        self.dir.join("thumb").join(format!("{id}.png"))
    }
    fn drop_files(&self, it: &Item) {
        if it.kind == "image" {
            let _ = std::fs::remove_file(self.img_path(it.id));
            let _ = std::fs::remove_file(self.thumb_path(it.id));
        }
    }
    fn save(&self, items: &[Item]) {
        let path = self.dir.join("history.json");
        let tmp = self.dir.join("history.json.tmp");
        if let Ok(text) = serde_json::to_string(items) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(tmp, path);
            }
        }
    }
    fn load(dir: &PathBuf) -> Vec<Item> {
        std::fs::read_to_string(dir.join("history.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }
}

fn publish(app: &AppHandle, items: &[Item]) {
    let _ = app.emit("items", items);
}

fn add(app: &AppHandle, content: Content) {
    let st = app.state::<St>();
    let source = clip::frontmost().map(|(_, n)| n).unwrap_or_default();
    let (kind, hash) = match &content {
        Content::Text(s) => ("text", hash_of(s.as_str())),
        Content::Image(b) => ("image", hash_of(b.as_slice())),
        Content::Files(f) => ("files", hash_of(f)),
    };
    let mut items = st.items.lock().unwrap();

    // Уже было — просто поднимаем наверх
    if let Some(pos) = items.iter().position(|i| i.kind == kind && i.hash == hash) {
        let mut it = items.remove(pos);
        it.t = now_ms();
        it.app = source;
        items.insert(0, it);
    } else {
        let id = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0);
        let mut it = Item { id, kind: kind.into(), text: String::new(), files: vec![], w: 0, h: 0, bytes: 0, hash, app: source, t: now_ms() };
        match content {
            Content::Text(s) => it.text = s,
            Content::Files(f) => it.files = f,
            Content::Image(png) => {
                let Ok(img) = image::load_from_memory(&png) else { return };
                it.w = img.width();
                it.h = img.height();
                it.bytes = png.len() as u64;
                let _ = std::fs::write(st.img_path(id), &png);
                let _ = img.thumbnail(THUMB, THUMB).save_with_format(st.thumb_path(id), image::ImageFormat::Png);
            }
        }
        items.insert(0, it);
        while items.len() > MAX_ITEMS {
            if let Some(old) = items.pop() {
                st.drop_files(&old);
            }
        }
    }
    st.save(&items);
    publish(app, &items);
}

fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = clip::change_count();
        loop {
            std::thread::sleep(Duration::from_millis(POLL_MS));
            let c = clip::change_count();
            if c == last {
                continue;
            }
            last = c;
            if c == *app.state::<St>().own_change.lock().unwrap() {
                continue;
            }
            if let Some(content) = clip::read() {
                add(&app, content);
            }
        }
    });
}

// ---------- окно ----------

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn hide(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            let _ = w.emit_to("main", "visible", false);
        }
    }
}

fn show(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    let st = app.state::<St>();
    let me = std::process::id() as i32;
    *st.prev_app.lock().unwrap() = clip::frontmost().map(|(pid, _)| pid).filter(|p| *p != me);

    // Под иконкой в строке меню — как мини-окно Pulsar
    if let Some(rect) = app.tray_by_id("tray").and_then(|t| t.rect().ok().flatten()) {
        let scale = w.scale_factor().unwrap_or(2.0);
        let p = rect.position.to_physical::<f64>(scale);
        let s = rect.size.to_physical::<f64>(scale);
        let ww = w.outer_size().map(|s| s.width as f64).unwrap_or(WIN_W * scale);
        if cfg!(debug_assertions) {
            println!("[tray] rect {:?} {:?} scale {scale}", p, s);
        }
        // прозрачные поля окна заходят под строку меню — панели оказываются чуть ниже иконки
        let _ = w.set_position(PhysicalPosition::new(p.x + s.width / 2.0 - ww / 2.0, p.y + s.height - 30.0));
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit_to("main", "visible", true);
}

fn toggle(app: &AppHandle) {
    let Some(w) = main_window(app) else { return };
    if w.is_visible().unwrap_or(false) {
        hide(app);
        if let Some(pid) = *app.state::<St>().prev_app.lock().unwrap() {
            clip::activate(pid);
        }
        return;
    }
    // Клик по иконке сначала снимает фокус (и прячет окно) — не открываем сразу обратно
    if let Some(t) = *app.state::<St>().hidden_at.lock().unwrap() {
        if t.elapsed() < Duration::from_millis(300) {
            return;
        }
    }
    show(app);
}

// ---------- команды для интерфейса ----------

#[tauri::command]
fn items(st: tauri::State<St>) -> Vec<Item> {
    st.items.lock().unwrap().clone()
}

#[tauri::command]
fn thumb(st: tauri::State<St>, id: u64) -> Option<String> {
    let bytes = std::fs::read(st.thumb_path(id)).ok()?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Положить запись в буфер и (mode = "paste") сразу вставить в прошлое приложение
#[tauri::command]
fn pick(app: AppHandle, id: u64, mode: String) -> Result<(), String> {
    let st = app.state::<St>();
    {
        let mut items = st.items.lock().unwrap();
        let pos = items.iter().position(|i| i.id == id).ok_or("нет такой записи")?;
        let it = items[pos].clone();
        let content = match it.kind.as_str() {
            "image" => Content::Image(std::fs::read(st.img_path(id)).map_err(|e| e.to_string())?),
            "files" => Content::Files(it.files.clone()),
            _ => Content::Text(it.text.clone()),
        };
        clip::write(&content);
        *st.own_change.lock().unwrap() = clip::change_count();
        // Использованное поднимаем наверх
        let mut it = items.remove(pos);
        it.t = now_ms();
        items.insert(0, it);
        st.save(&items);
        publish(&app, &items);
    }

    hide(&app);
    let prev = *st.prev_app.lock().unwrap();
    let paste = mode == "paste";
    std::thread::spawn(move || {
        if let Some(pid) = prev {
            clip::activate(pid);
        }
        if paste && clip::ax_trusted(false) {
            std::thread::sleep(Duration::from_millis(180)); // ждём, пока приложение получит фокус
            clip::send_cmd_v();
        }
    });
    Ok(())
}

#[tauri::command]
fn remove(app: AppHandle, id: u64) {
    let st = app.state::<St>();
    let mut items = st.items.lock().unwrap();
    if let Some(pos) = items.iter().position(|i| i.id == id) {
        let it = items.remove(pos);
        st.drop_files(&it);
        st.save(&items);
        publish(&app, &items);
    }
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide(&app);
    if let Some(pid) = *app.state::<St>().prev_app.lock().unwrap() {
        clip::activate(pid);
    }
}

/// Интерфейс сообщает, сколько места занимают панели, — окно подстраивает высоту
#[tauri::command]
fn fit(window: WebviewWindow, h: f64) {
    let _ = window.set_size(LogicalSize::new(WIN_W, h.clamp(160.0, 900.0)));
}

/// Ошибки интерфейса — в stdout (видно при запуске из терминала)
#[tauri::command]
fn log(msg: String) {
    println!("[ui] {msg}");
}

#[tauri::command]
fn ax_status(prompt: bool) -> bool {
    clip::ax_trusted(prompt)
}

fn clear_all(app: &AppHandle) {
    let st = app.state::<St>();
    let mut items = st.items.lock().unwrap();
    for it in items.iter() {
        st.drop_files(it);
    }
    items.clear();
    st.save(&items);
    publish(app, &items);
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _sc, ev| {
                    if ev.state == ShortcutState::Pressed {
                        toggle(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![items, thumb, pick, remove, hide_window, ax_status, fit, log])
        .setup(|app| {
            // Живём только в строке меню — без иконки в Dock
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(dir.join("img"))?;
            std::fs::create_dir_all(dir.join("thumb"))?;
            let items = St::load(&dir);
            app.manage(St {
                items: Mutex::new(items),
                dir,
                own_change: Mutex::new(-1),
                prev_app: Mutex::new(None),
                hidden_at: Mutex::new(None),
            });

            // Окна «нет» — видны только парящие панели-корабли
            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Quasar")
                .inner_size(WIN_W, WIN_H)
                .resizable(false)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible_on_all_workspaces(true)
                .visible(false)
                .build()?;
            let _ = w.set_theme(Some(tauri::Theme::Dark));

            if let Err(e) = app.global_shortcut().register(HOTKEY) {
                eprintln!("не удалось занять {HOTKEY}: {e}");
            }

            let menu = Menu::with_items(
                app,
                &[
                    &MenuItem::with_id(app, "open", "Открыть историю", true, Some(HOTKEY))?,
                    &MenuItem::with_id(app, "clear", "Очистить историю", true, None::<&str>)?,
                    &PredefinedMenuItem::separator(app)?,
                    &MenuItem::with_id(app, "quit", "Выйти", true, Some("CmdOrCtrl+Q"))?,
                ],
            )?;
            TrayIconBuilder::with_id("tray")
                .icon(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .icon_as_template(true)
                .tooltip("Quasar — история буфера обмена")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show(app),
                    "clear" => clear_all(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        toggle(tray.app_handle());
                    }
                })
                .build(app)?;

            spawn_watcher(app.handle().clone());
            // Для проверки без горячей клавиши: QUASAR_SHOW=1 открывает окно сразу
            if std::env::var_os("QUASAR_SHOW").is_some() {
                let h = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1500));
                    let h2 = h.clone();
                    let _ = h.run_on_main_thread(move || show(&h2));
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let ("main", WindowEvent::Focused(false)) = (window.label(), event) {
                hide(window.app_handle());
                *window.state::<St>().hidden_at.lock().unwrap() = Some(Instant::now());
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build app");

    app.run(|_, _| {});
}
