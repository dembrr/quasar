mod clip;
mod glass;
mod login;
mod trayhl;
mod secret;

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
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const MAX_ITEMS: usize = 200;
const POLL_MS: u64 = 400;
const HOTKEY: &str = "CommandOrControl+Shift+V"; // по умолчанию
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
    #[serde(default, skip_serializing_if = "String::is_empty")]
    secret: String, // не пусто — это секрет («пароль», «токен GitHub»…): прячем и не пишем на диск
    t: u64,      // когда (мс)
}

// Настройки (JSON в ~/Library/Application Support/app.quasar.clipboard/settings.json)
#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
struct Prefs {
    rows: u32,      // сколько кораблей-записей видно сразу
    hotkey: String, // горячая клавиша, формат «Command+Shift+V»
    glass: bool,    // стиль: false — прозрачные панели, true — Liquid Glass
    float: bool,    // корабли плавают в невесомости (false — стоят на месте)
    guard: bool,    // защита секретов: пароли и ключи прячутся за •••• и не сохраняются на диск
    plain: bool,    // тёмная тема: системные серые панели без декора (неба, качки, стекла, свечения)
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { rows: 6, hotkey: HOTKEY.into(), glass: false, float: true, guard: true, plain: false }
    }
}

impl Prefs {
    fn sanitized(mut self) -> Self {
        self.rows = self.rows.clamp(3, 10);
        if self.hotkey.parse::<Shortcut>().is_err() {
            self.hotkey = HOTKEY.into();
        }
        self
    }
}

struct St {
    items: Mutex<Vec<Item>>,
    dir: PathBuf,
    own_change: Mutex<isize>,       // changeCount после нашей записи — её не считаем новой
    prev_app: Mutex<Option<i32>>,   // куда вернуть фокус и вставить
    hidden_at: Mutex<Option<Instant>>,
    prefs: Mutex<Prefs>,
    open_item: Mutex<Option<MenuItem<tauri::Wry>>>, // пункт меню с подписью горячей клавиши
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
        // секреты живут только в памяти — на диск не попадают
        let keep: Vec<&Item> = items.iter().filter(|i| i.secret.is_empty()).collect();
        if let Ok(text) = serde_json::to_string(&keep) {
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

/// Секрет ли это: пароль из менеджера паролей или похожий на секрет текст
fn classify(it: &mut Item) {
    if it.kind == "text" && it.secret.is_empty() {
        it.secret = if secret::from_vault(&it.app) { "пароль".into() } else { secret::detect(&it.text).unwrap_or_default().into() };
    }
}

/// Что видит интерфейс: у секретов текста нет — его можно получить только через reveal
fn for_ui(items: &[Item]) -> Vec<Item> {
    items
        .iter()
        .map(|i| if i.secret.is_empty() { i.clone() } else { Item { text: String::new(), ..i.clone() } })
        .collect()
}

fn publish(app: &AppHandle, items: &[Item]) {
    let _ = app.emit("items", for_ui(items));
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
        // старая запись могла попасть в историю до защиты секретов — проверяем заново
        if st.prefs.lock().unwrap().guard {
            classify(&mut it);
        }
        items.insert(0, it);
    } else {
        let id = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0);
        let guard = st.prefs.lock().unwrap().guard;
        let mut it = Item { id, kind: kind.into(), text: String::new(), files: vec![], w: 0, h: 0, bytes: 0, hash, app: source, t: now_ms(), secret: String::new() };
        match content {
            Content::Text(s) => {
                it.text = s;
                if guard {
                    classify(&mut it);
                }
            }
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
            trayhl::set(app, "tray", false);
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
        let _ = w.set_position(PhysicalPosition::new(p.x + s.width / 2.0 - ww / 2.0, p.y + s.height)); // выше строки меню macOS окно не пускает — зазор задаёт верхний padding #fleet
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit_to("main", "visible", true);
    trayhl::set(app, "tray", true);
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
    for_ui(&st.items.lock().unwrap())
}

/// Сколько спрятанных секретов сейчас в памяти
#[tauri::command]
fn secret_count(st: tauri::State<St>) -> usize {
    st.items.lock().unwrap().iter().filter(|i| !i.secret.is_empty()).count()
}

/// Защиту выключили и попросили показать текущие секреты — они становятся обычными записями
#[tauri::command]
fn unmask_secrets(app: AppHandle) {
    let st = app.state::<St>();
    let mut items = st.items.lock().unwrap();
    items.iter_mut().for_each(|i| i.secret.clear());
    st.save(&items);
    publish(&app, &items);
}

/// Подсмотреть секрет (пока зажат ⌥)
#[tauri::command]
fn reveal(st: tauri::State<St>, id: u64) -> Option<String> {
    st.items.lock().unwrap().iter().find(|i| i.id == id).map(|i| i.text.clone())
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
fn remove_many(app: AppHandle, ids: Vec<u64>) {
    let st = app.state::<St>();
    let mut items = st.items.lock().unwrap();
    let (gone, keep): (Vec<Item>, Vec<Item>) = std::mem::take(&mut *items).into_iter().partition(|i| ids.contains(&i.id));
    *items = keep;
    if gone.is_empty() {
        return;
    }
    for it in &gone {
        st.drop_files(it);
    }
    st.save(&items);
    publish(&app, &items);
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide(&app);
    if let Some(pid) = *app.state::<St>().prev_app.lock().unwrap() {
        clip::activate(pid);
    }
}

// ---------- настройки ----------

fn prefs_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_prefs(app: &AppHandle) -> Prefs {
    prefs_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Prefs>(&t).ok())
        .unwrap_or_default()
        .sanitized()
}

fn save_prefs(app: &AppHandle, p: &Prefs) {
    let Some(path) = prefs_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(p) {
        let _ = std::fs::write(path, text);
    }
}

#[tauri::command]
fn get_prefs(st: tauri::State<St>) -> Prefs {
    st.prefs.lock().unwrap().clone()
}

#[tauri::command]
fn set_prefs(app: AppHandle, prefs: Prefs) -> Result<Prefs, String> {
    let st = app.state::<St>();
    let new = prefs.sanitized();
    let old = st.prefs.lock().unwrap().clone();
    if new.hotkey != old.hotkey {
        let gs = app.global_shortcut();
        let _ = gs.unregister(old.hotkey.as_str());
        if gs.register(new.hotkey.as_str()).is_err() {
            let _ = gs.register(old.hotkey.as_str());
            return Err("Это сочетание уже занято системой или другой программой".into());
        }
        if let Some(item) = st.open_item.lock().unwrap().as_ref() {
            let _ = item.set_accelerator(Some(new.hotkey.as_str()));
        }
    }
    *st.prefs.lock().unwrap() = new.clone();
    save_prefs(&app, &new);
    if new.guard && !old.guard {
        // защиту включили — прячем секреты, которые уже лежат в истории, и убираем их с диска
        let mut items = st.items.lock().unwrap();
        items.iter_mut().for_each(classify);
        st.save(&items);
        publish(&app, &items);
    }
    let _ = app.emit("prefs", &new);
    Ok(new)
}

/// Пока в настройках записывается новое сочетание, старое не должно открывать окно
#[tauri::command]
fn pause_hotkey(app: AppHandle, pause: bool) {
    let hk = app.state::<St>().prefs.lock().unwrap().hotkey.clone();
    let gs = app.global_shortcut();
    if pause {
        let _ = gs.unregister(hk.as_str());
    } else if !gs.is_registered(hk.as_str()) {
        let _ = gs.register(hk.as_str());
    }
}

fn show_settings(app: &AppHandle) {
    hide(app);
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit_to("settings", "visible", true);
    }
}

#[tauri::command]
fn open_settings(app: AppHandle) {
    show_settings(&app);
}

/// «Запускать при входе»: "on" | "off" | "approve" | "unavailable"
#[tauri::command]
fn login_status() -> String {
    login::status().into()
}

#[tauri::command]
fn set_login(on: bool) -> Result<String, String> {
    login::set(on).map(String::from)
}

#[tauri::command]
fn open_login_settings() {
    login::open_settings();
}

/// Окно настроек подстраивает высоту под содержимое
#[tauri::command]
fn fit_settings(window: WebviewWindow, h: f64) {
    let _ = window.set_size(LogicalSize::new(400.0, h.clamp(300.0, 900.0)));
}

/// Liquid Glass: где сейчас корабли (координаты окна). Пустой список — стёкла убрать
#[tauri::command]
fn glass_layout(window: WebviewWindow, panes: Vec<glass::Pane>) {
    let Ok(ptr) = window.ns_window() else { return };
    let ptr = ptr as usize;
    let _ = window.run_on_main_thread(move || glass::layout(ptr, &panes));
}

#[tauri::command]
fn glass_available() -> bool {
    glass::available()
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

/// QUASAR_SELFTEST=1|stars — интерфейс сам прогоняет прокрутку и пишет состояние в log (проверка без нажатий)
#[tauri::command]
fn selftest() -> String {
    // "1" — прокрутка и обход режимов; "stars" — космос с плавающими панелями (для записи видео)
    std::env::var("QUASAR_SELFTEST").unwrap_or_default()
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
        .invoke_handler(tauri::generate_handler![items, thumb, pick, remove, remove_many, hide_window, ax_status, fit, log, get_prefs, set_prefs, pause_hotkey, open_settings, glass_layout, glass_available, reveal, fit_settings, secret_count, unmask_secrets, login_status, set_login, open_login_settings, selftest])
        .setup(|app| {
            // Живём только в строке меню — без иконки в Dock
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            login::migrate_launch_agent(&app.config().identifier);

            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(dir.join("img"))?;
            std::fs::create_dir_all(dir.join("thumb"))?;
            let mut items = St::load(&dir);
            let prefs = load_prefs(app.handle());
            // при запуске перепроверяем историю: секреты из старых версий уходят с диска
            if prefs.guard {
                items.iter_mut().for_each(classify);
            }
            let hotkey = prefs.hotkey.clone();
            app.manage(St {
                items: Mutex::new(items),
                dir,
                own_change: Mutex::new(-1),
                prev_app: Mutex::new(None),
                hidden_at: Mutex::new(None),
                prefs: Mutex::new(prefs),
                open_item: Mutex::new(None),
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

            // Окно настроек: заголовок прозрачный, кнопки окна лежат поверх содержимого (как у Pulsar)
            let settings = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
                .title("Настройки — Quasar")
                .inner_size(400.0, 566.0)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .theme(Some(tauri::Theme::Dark))
                .background_color(tauri::window::Color(7, 7, 20, 255))
                .visible(false);
            #[cfg(target_os = "macos")]
            let settings = settings.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
            settings.build()?;

            if let Err(e) = app.global_shortcut().register(hotkey.as_str()) {
                eprintln!("не удалось занять {hotkey}: {e}");
            }

            let open_item = MenuItem::with_id(app, "open", "Открыть историю", true, Some(hotkey.as_str()))?;
            *app.state::<St>().open_item.lock().unwrap() = Some(open_item.clone());
            let menu = Menu::with_items(
                app,
                &[
                    &open_item,
                    &MenuItem::with_id(app, "settings", "Настройки…", true, Some("CmdOrCtrl+,"))?,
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
                    "settings" => show_settings(app),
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

            {
                // секреты, найденные при перепроверке, сразу убираем с диска
                let st = app.state::<St>();
                let items = st.items.lock().unwrap();
                st.save(&items);
            }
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
        .on_window_event(|window, event| match (window.label(), event) {
            ("main", WindowEvent::Focused(false)) => {
                hide(window.app_handle());
                *window.state::<St>().hidden_at.lock().unwrap() = Some(Instant::now());
            }
            ("settings", WindowEvent::CloseRequested { api, .. }) => {
                // Закрытие настроек только прячет окно — приложение живёт в строке меню
                api.prevent_close();
                let _ = window.hide();
                let _ = window.emit_to("settings", "visible", false);
                pause_hotkey(window.app_handle().clone(), false);
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to build app");

    app.run(|_, _| {});
}
