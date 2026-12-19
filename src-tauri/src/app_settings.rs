use std::{io, os::windows::ffi::OsStrExt, path::Path};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{
            ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_PATH_NOT_FOUND, NO_ERROR, WIN32_ERROR,
        },
        System::Registry::{
            RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER,
            REG_ROUTINE_FLAGS, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ,
        },
    },
};

const SETTINGS_WINDOW: &str = "settings";
const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const STARTUP_ENTRY: PCWSTR = w!("WinTouchBar");
const APPROVAL_KEY: PCWSTR =
    w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");
fn registry_error(error: WIN32_ERROR) -> io::Error {
    io::Error::from_raw_os_error(error.0 as i32)
}

fn read_value(key: PCWSTR, name: PCWSTR, flags: REG_ROUTINE_FLAGS) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::<u8>::new();
    loop {
        let mut size = bytes.len() as u32;
        let data = (!bytes.is_empty()).then(|| bytes.as_mut_ptr().cast());
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                flags,
                None,
                data,
                Some(&mut size),
            )
        };
        match result {
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => return Ok(None),
            NO_ERROR if size as usize <= bytes.len() => {
                bytes.truncate(size as usize);
                return Ok(Some(bytes));
            }
            NO_ERROR | ERROR_MORE_DATA => bytes.resize(size as usize, 0),
            error => return Err(registry_error(error)),
        }
    }
}

fn delete_value(key: PCWSTR, name: PCWSTR) -> io::Result<()> {
    match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name) } {
        NO_ERROR | ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(()),
        error => Err(registry_error(error)),
    }
}

fn write_startup_entry(exe: &Path) -> io::Result<()> {
    let bytes: Vec<_> = [u16::from(b'"')]
        .into_iter()
        .chain(exe.as_os_str().encode_wide())
        .chain([u16::from(b'"'), 0])
        .flat_map(u16::to_le_bytes)
        .collect();
    let result = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            STARTUP_ENTRY,
            REG_SZ.0,
            Some(bytes.as_ptr().cast()),
            bytes.len() as u32,
        )
    };
    if result == NO_ERROR {
        Ok(())
    } else {
        Err(registry_error(result))
    }
}

fn startup_is_enabled() -> io::Result<bool> {
    if read_value(RUN_KEY, STARTUP_ENTRY, RRF_RT_REG_SZ)?.is_none() {
        return Ok(false);
    }
    let approval = read_value(APPROVAL_KEY, STARTUP_ENTRY, RRF_RT_REG_BINARY)?;
    Ok(approval
        .as_deref()
        .and_then(|bytes| bytes.first())
        .is_none_or(|state| state & 1 == 0))
}

pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        window.show()?;
        return window.set_focus();
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == SETTINGS_WINDOW)
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    WebviewWindowBuilder::from_config(app, config)?
        .title(crate::i18n::message(crate::i18n::SETTINGS_TITLE))
        .build()?;
    Ok(())
}

fn require_settings_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == SETTINGS_WINDOW {
        Ok(())
    } else {
        Err(crate::i18n::tr(
            "Open Settings to use this option.",
            "設定画面から操作してください。",
            "请在设置中使用此选项。",
        )
        .into())
    }
}

#[tauri::command]
pub fn get_startup_state(window: WebviewWindow) -> Result<Option<bool>, String> {
    require_settings_window(&window)?;
    if tauri::is_dev() {
        return Ok(None);
    }
    startup_is_enabled()
        .map(Some)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_startup_enabled(window: WebviewWindow, enabled: bool) -> Result<bool, String> {
    require_settings_window(&window)?;
    if tauri::is_dev() {
        return Err(crate::i18n::tr(
            "Startup can be configured in the release build.",
            "スタートアップ登録はビルド版で設定できます。",
            "可在正式构建版中设置开机启动。",
        )
        .into());
    }

    if enabled {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        if exe.as_os_str().encode_wide().count() + 3 > 260 {
            return Err(crate::i18n::tr(
                "The executable path is too long.",
                "実行ファイルのパスが長すぎます。",
                "可执行文件的路径过长。",
            )
            .into());
        }
        write_startup_entry(&exe).map_err(|error| error.to_string())?;
    } else {
        delete_value(RUN_KEY, STARTUP_ENTRY).map_err(|error| error.to_string())?;
    }
    delete_value(APPROVAL_KEY, STARTUP_ENTRY).map_err(|error| error.to_string())?;
    Ok(enabled)
}
