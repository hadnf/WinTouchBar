use std::{
    ffi::OsString,
    fs,
    io::Read,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::{
    Foundation::HWND,
    UI::{
        Controls::Dialogs::{
            CommDlgExtendedError, GetOpenFileNameW, OFN_DONTADDTORECENT, OFN_EXPLORER,
            OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR, OPENFILENAMEW,
        },
        Shell::ShellExecuteW,
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

const MAX_ICON_SIZE: u64 = 200 * 1024;
const DEFAULT_ICON: &[u8] = include_bytes!("../../src/assets/icon/keyboard.svg");

fn keyboard_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("icons");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let path = directory.join("keyboard.svg");
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => {
            std::io::Write::write_all(&mut file, DEFAULT_ICON).map_err(|error| error.to_string())?
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    Ok(path)
}

fn read_icon(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(MAX_ICON_SIZE + 1).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_ICON_SIZE {
        return Err(crate::i18n::tr("Choose an image no larger than 200 KB.", "200 KB以下の画像を選んでください。", "请选择不超过 200 KB 的图片。").into());
    }
    Ok(bytes)
}

#[tauri::command]
pub fn get_keyboard_icon(app: AppHandle) -> Result<Vec<u8>, String> {
    // A missing customization is recreated when possible. Even if the
    // directory is unwritable, the bundled image is always available.
    Ok(keyboard_path(&app)
        .and_then(|path| read_icon(&path))
        .unwrap_or_else(|_| DEFAULT_ICON.to_vec()))
}

#[derive(serde::Serialize)]
pub struct ChosenIcon {
    path: String,
    mime: &'static str,
    bytes: Vec<u8>,
}

#[tauri::command]
pub async fn pick_widget_icon(
    app: AppHandle,
    window: WebviewWindow,
    current_path: Option<String>,
) -> Result<Option<ChosenIcon>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        let default = keyboard_path(&app)?;
        let Some(path) = pick_file(
            owner,
            current_path,
            default.parent(),
            crate::i18n::tr("Images (PNG, JPEG, WebP, SVG)\0*.png;*.jpg;*.jpeg;*.webp;*.svg\0\0", "画像 (PNG, JPEG, WebP, SVG)\0*.png;*.jpg;*.jpeg;*.webp;*.svg\0\0", "图片 (PNG, JPEG, WebP, SVG)\0*.png;*.jpg;*.jpeg;*.webp;*.svg\0\0"),
        )?
        else {
            return Ok(None);
        };
        let bytes = read_icon(&path)?;
        let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            "image/png"
        } else if bytes.starts_with(b"\xff\xd8\xff") {
            "image/jpeg"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
        {
            "image/svg+xml"
        } else {
            return Err(crate::i18n::tr("Choose a PNG, JPEG, WebP, or SVG image.", "PNG・JPEG・WebP・SVGの画像を選んでください。", "请选择 PNG、JPEG、WebP 或 SVG 图片。").into());
        };
        Ok(Some(ChosenIcon {
            path: path.to_string_lossy().into_owned(),
            mime,
            bytes,
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn pick_application(
    window: WebviewWindow,
    current_path: Option<String>,
) -> Result<Option<String>, String> {
    let owner = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || {
        pick_file(
            owner,
            current_path,
            None,
            crate::i18n::tr("Applications (*.exe)\0*.exe\0\0", "アプリケーション (*.exe)\0*.exe\0\0", "应用程序 (*.exe)\0*.exe\0\0"),
        )?
        .map(|path| validate_application(&path).map(|_| path.to_string_lossy().into_owned()))
        .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn open_application(path: String) -> Result<(), String> {
    if super::game_controls_disabled() {
        return Ok(());
    }
    let target = Path::new(&path);
    validate_application(target)?;
    let directory = target
        .parent()
        .ok_or(crate::i18n::tr("Could not find the app folder.", "アプリのフォルダーが見つかりません。", "找不到应用文件夹。"))?;
    std::process::Command::new(target)
        .current_dir(directory)
        .spawn()
        .map(|_| ())
        .map_err(|error| crate::i18n::format_error(["Could not open the app. {}", "アプリを開けませんでした。 {}", "无法打开应用。{}"], error))
}

fn website_url(input: &str) -> Option<Url> {
    let input = input.trim();
    let (scheme, _) = input.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    Url::parse(input).ok().filter(Url::has_host)
}

#[tauri::command]
pub fn open_website(window: WebviewWindow, url: String) -> Result<(), String> {
    if super::game_controls_disabled() {
        return Ok(());
    }
    let url = website_url(&url)
        .ok_or(crate::i18n::tr("Specify a website URL starting with http:// or https://.", "http:// または https:// で始まるWebサイトのURLを指定してください。", "请指定以 http:// 或 https:// 开头的网址。"))?;
    let address: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
    let owner = HWND(window.hwnd().map_err(|error| error.to_string())?.0 as isize);
    let result = unsafe {
        ShellExecuteW(
            owner,
            windows::core::w!("open"),
            PCWSTR(address.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 <= 32 {
        return Err(crate::i18n::format_error(["Could not open the website ({}).", "Webサイトを開けませんでした ({})。", "无法打开网站（{}）。"], result.0));
    }
    Ok(())
}

fn validate_application(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err(crate::i18n::tr("Choose a Windows app’s .exe file.", "Windowsアプリの .exe を選んでください。", "请选择 Windows 应用的 .exe 文件。").into());
    }
    if !path.is_file() {
        return Err(crate::i18n::tr("App not found. Choose it again in the layout editor.", "アプリが見つかりません。配置編集から選び直してください。", "未找到应用。请在布局编辑中重新选择。").into());
    }
    Ok(())
}

pub(crate) fn pick_file(
    owner: isize,
    current_path: Option<String>,
    default_dir: Option<&Path>,
    filter: &str,
) -> Result<Option<PathBuf>, String> {
    let current = current_path
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let directory = current
        .as_deref()
        .and_then(Path::parent)
        .filter(|path| path.is_dir())
        .or(default_dir);
    let directory = directory.map(|path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    });
    let mut filename = vec![0_u16; 32768];
    if let Some(path) = current.as_deref().filter(|path| path.is_file()) {
        let wide: Vec<_> = path.as_os_str().encode_wide().collect();
        if wide.len() < filename.len() {
            filename[..wide.len()].copy_from_slice(&wide);
        }
    }
    let filters: Vec<_> = filter.encode_utf16().collect();
    let mut picker = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: HWND(owner),
        lpstrFilter: PCWSTR(filters.as_ptr()),
        lpstrFile: PWSTR(filename.as_mut_ptr()),
        nMaxFile: filename.len() as u32,
        lpstrInitialDir: directory
            .as_ref()
            .map_or(PCWSTR::null(), |wide| PCWSTR(wide.as_ptr())),
        Flags: OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_DONTADDTORECENT,
        ..Default::default()
    };
    if !unsafe { GetOpenFileNameW(&mut picker) }.as_bool() {
        let error = unsafe { CommDlgExtendedError() }.0;
        return if error == 0 {
            Ok(None)
        } else {
            Err(crate::i18n::format_error(["Could not open the file picker ({}).", "ファイル選択を開けませんでした ({}).", "无法打开文件选择器（{}）。"], error))
        };
    }
    let end = filename
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(filename.len());
    Ok(Some(PathBuf::from(OsString::from_wide(&filename[..end]))))
}

#[cfg(test)]
mod tests {
    use super::website_url;

    #[test]
    fn accepts_web_addresses_without_accepting_other_windows_handlers() {
        assert_eq!(
            website_url(" HTTPS://example.com/a?q=1#section ")
                .unwrap()
                .as_str(),
            "https://example.com/a?q=1#section"
        );
        assert!(website_url("http://localhost:1422/").is_some());
        for input in [
            "example.com",
            "https://",
            "file:///C:/test.exe",
            "javascript:alert(1)",
            "steam://run/1",
        ] {
            assert!(website_url(input).is_none(), "{input}");
        }
    }
}
