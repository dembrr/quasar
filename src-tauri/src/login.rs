//! «Запускать при входе»: приложение само добавляет себя в Объекты входа macOS
//! (SMAppService, macOS 13+). Там оно видно с иконкой, и его можно выключить из Системных настроек.

use objc2_service_management::{SMAppService, SMAppServiceStatus};

/// Состояние для интерфейса: "on" | "off" | "approve" (ждёт разрешения в Системных настройках) | "unavailable"
pub fn status() -> &'static str {
    if !available() {
        return "unavailable";
    }
    let s = unsafe { SMAppService::mainAppService().status() };
    match s {
        SMAppServiceStatus::Enabled => "on",
        SMAppServiceStatus::RequiresApproval => "approve",
        _ => "off",
    }
}

pub fn available() -> bool {
    objc2::runtime::AnyClass::get(c"SMAppService").is_some()
}

pub fn set(on: bool) -> Result<&'static str, String> {
    if !available() {
        return Err("Нужна macOS 13 или новее".into());
    }
    let svc = unsafe { SMAppService::mainAppService() };
    let res = unsafe { if on { svc.registerAndReturnError() } else { svc.unregisterAndReturnError() } };
    // повторное включение/выключение macOS считает ошибкой — смотрим на итоговое состояние
    if let Err(e) = res {
        let want = if on { "on" } else { "off" };
        let now = status();
        if now != want && !(on && now == "approve") {
            return Err(e.localizedDescription().to_string());
        }
    }
    Ok(status())
}

pub fn open_settings() {
    if available() {
        unsafe { SMAppService::openSystemSettingsLoginItems() };
    }
}

/// Раньше автозапуск делал скрипт сборки через LaunchAgent. Убираем его, чтобы приложение
/// не стартовало дважды, и переносим автозапуск в Объекты входа.
pub fn migrate_launch_agent(identifier: &str) {
    let Some(home) = std::env::var_os("HOME") else { return };
    let plist = std::path::Path::new(&home).join("Library/LaunchAgents").join(format!("{identifier}.plist"));
    if plist.exists() && std::fs::remove_file(&plist).is_ok() {
        let _ = set(true);
    }
}
