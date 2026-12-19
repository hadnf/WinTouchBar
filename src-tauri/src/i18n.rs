use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{menu::MenuItem, Manager, WebviewWindow, Wry};

static LANGUAGE: AtomicU8 = AtomicU8::new(0);

pub const LAYOUT: [&str; 3] = [
    "Edit Touch Bar Layout",
    "タッチバーの配置を編集",
    "编辑触控条布局",
];
pub const PROFILES: [&str; 3] = ["Profile Settings", "プロファイル設定", "配置设置"];
pub const SETTINGS: [&str; 3] = ["Settings", "設定", "设置"];
pub const QUIT: [&str; 3] = ["Quit", "終了", "退出"];
pub const SETTINGS_TITLE: [&str; 3] = [
    "WinTouchBar Settings",
    "WinTouchBar の設定",
    "WinTouchBar 设置",
];

pub struct TrayLabels {
    pub layout: MenuItem<Wry>,
    pub profiles: MenuItem<Wry>,
    pub settings: MenuItem<Wry>,
    pub quit: MenuItem<Wry>,
}

pub fn message(labels: [&'static str; 3]) -> &'static str {
    labels[usize::from(LANGUAGE.load(Ordering::Relaxed))]
}

pub fn tr(en: &'static str, ja: &'static str, zh: &'static str) -> &'static str {
    message([en, ja, zh])
}

pub fn format_error(labels: [&'static str; 3], detail: impl std::fmt::Display) -> String {
    message(labels).replacen("{}", &detail.to_string(), 1)
}

#[tauri::command]
pub fn set_ui_locale(window: WebviewWindow, locale: &str) -> Result<(), String> {
    if !matches!(window.label(), "main" | "settings") {
        return Err("Unsupported window.".into());
    }
    let index = match locale {
        "en" => 0,
        "ja" => 1,
        "zh-CN" => 2,
        _ => return Err("Unsupported language.".into()),
    };
    LANGUAGE.store(index, Ordering::Relaxed);
    let app = window.app_handle();
    let tray = app.state::<TrayLabels>();
    for (item, labels) in [
        (&tray.layout, LAYOUT),
        (&tray.profiles, PROFILES),
        (&tray.settings, SETTINGS),
        (&tray.quit, QUIT),
    ] {
        item.set_text(message(labels))
            .map_err(|error| error.to_string())?;
    }
    if let Some(settings) = app.get_webview_window("settings") {
        settings
            .set_title(message(SETTINGS_TITLE))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
