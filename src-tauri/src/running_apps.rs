use serde::{Deserialize, Serialize};
use std::{ffi::c_void, mem::size_of, ptr::null_mut, sync::OnceLock};
use tauri::WebviewWindow;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::{
    Foundation::{CloseHandle, BOOL, HANDLE, HWND, LPARAM, WPARAM},
    Graphics::{
        Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
        Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, SelectObject,
            BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HDC, HGDIOBJ,
        },
    },
    System::{
        SystemInformation::GetSystemWindowsDirectoryW,
        Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::{
        Shell::ExtractIconExW,
        WindowsAndMessaging::{
            DestroyIcon, DrawIconEx, EnumWindows, GetClassLongPtrW, GetClassNameW,
            GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible, SendMessageTimeoutW, SetForegroundWindow, ShowWindowAsync, DI_NORMAL,
            GCLP_HICON, GCLP_HICONSM, GWL_EXSTYLE, GW_OWNER, HICON, ICON_SMALL2, SMTO_ABORTIFHUNG,
            SW_MINIMIZE, SW_RESTORE, WM_GETICON, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        },
    },
};

const FILE_EXPLORER_GROUP: &str = "windows.file-explorer";

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    handle: isize,
    process_id: u32,
}

#[derive(Serialize)]
pub struct RunningWindow {
    target: WindowTarget,
    title: String,
    active: bool,
    #[serde(rename = "groupId", skip_serializing_if = "Option::is_none")]
    group_id: Option<&'static str>,
}

fn file_explorer_path() -> Option<&'static str> {
    static PATH: OnceLock<Option<String>> = OnceLock::new();
    PATH.get_or_init(|| {
        let mut directory = [0; 260];
        let length = unsafe { GetSystemWindowsDirectoryW(Some(&mut directory)) } as usize;
        if length == 0 || length >= directory.len() {
            return None;
        }
        let directory = String::from_utf16(&directory[..length]).ok()?;
        Some(format!("{}\\explorer.exe", directory.trim_end_matches('\\')))
    })
    .as_deref()
}

fn file_explorer_window(handle: HWND, process_id: u32) -> bool {
    let mut class = [0; 32];
    let length = unsafe { GetClassNameW(handle, &mut class) } as usize;
    if length == 0
        || !matches!(
            String::from_utf16_lossy(&class[..length]).as_str(),
            "CabinetWClass" | "ExploreWClass"
        )
    {
        return false;
    }
    let Some(explorer) = file_explorer_path() else {
        return false;
    };
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id) })
    else {
        return false;
    };
    let mut path = [0; 512];
    let mut length = path.len() as u32;
    let result = unsafe {
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(process);
        result
    };
    result.is_ok()
        && String::from_utf16_lossy(&path[..length as usize]).eq_ignore_ascii_case(explorer)
}

fn eligible_window(handle: HWND) -> Option<RunningWindow> {
    if !unsafe { IsWindowVisible(handle) }.as_bool() {
        return None;
    }
    let title = super::get_window_title(handle);
    if title.trim().is_empty() {
        return None;
    }

    let mut process_id = 0;
    if unsafe { GetWindowThreadProcessId(handle, Some(&mut process_id)) } == 0
        || process_id == std::process::id()
    {
        return None;
    }
    let style = unsafe { GetWindowLongPtrW(handle, GWL_EXSTYLE) } as u32;
    if style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0 {
        return None;
    }
    if style & WS_EX_APPWINDOW.0 == 0 && unsafe { GetWindow(handle, GW_OWNER) }.0 != 0 {
        return None;
    }
    let mut cloaked = 0_u32;
    if unsafe {
        DwmGetWindowAttribute(
            handle,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            size_of::<u32>() as u32,
        )
    }
    .is_ok()
        && cloaked != 0
    {
        return None;
    }
    Some(RunningWindow {
        target: WindowTarget {
            handle: handle.0,
            process_id,
        },
        title,
        active: unsafe { GetForegroundWindow() == handle },
        group_id: file_explorer_window(handle, process_id).then_some(FILE_EXPLORER_GROUP),
    })
}

fn inspect_target(target: WindowTarget) -> Option<RunningWindow> {
    eligible_window(HWND(target.handle)).filter(|item| item.target.process_id == target.process_id)
}

unsafe extern "system" fn collect_window(handle: HWND, data: LPARAM) -> BOOL {
    if let Some(window) = eligible_window(handle) {
        let windows = &mut *(data.0 as *mut Vec<RunningWindow>);
        windows.push(window);
    }
    BOOL(1)
}

fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(crate::i18n::tr("Use this action from the touch bar.", "タッチバーから操作してください。", "请在触控条上执行此操作。").into())
    }
}

#[tauri::command]
pub async fn list_running_apps(window: WebviewWindow) -> Result<Vec<RunningWindow>, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(|| {
        let mut windows: Vec<RunningWindow> = Vec::new();
        unsafe {
            EnumWindows(
                Some(collect_window),
                LPARAM((&mut windows as *mut Vec<_>) as isize),
            )
        }
        .map_err(|error| crate::i18n::format_error(["Could not load the window list. {}", "ウィンドウ一覧を取得できませんでした。 {}", "无法获取窗口列表。{}"], error))?;
        windows.sort_by_key(|window| (window.target.process_id, window.target.handle));
        Ok(windows)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn toggle_running_app_window(
    window: WebviewWindow,
    target: WindowTarget,
) -> Result<bool, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let handle = inspect_target(target)
            .map(|item| HWND(item.target.handle))
            .ok_or(crate::i18n::tr("This window is no longer available to switch to.", "ウィンドウは切り替え対象から外れました。", "已无法切换到此窗口。"))?;
        if super::game_controls_disabled() {
            return Err(crate::i18n::tr("Window switching is unavailable in Game Mode.", "ゲームモード中はウィンドウを切り替えられません。", "游戏模式下无法切换窗口。").into());
        }
        unsafe {
            if GetForegroundWindow() == handle {
                if !ShowWindowAsync(handle, SW_MINIMIZE).as_bool() {
                    return Err(crate::i18n::tr("Could not minimize the window.", "ウィンドウを最小化できませんでした。", "无法最小化窗口。").into());
                }
                return Ok(false);
            }
            if IsIconic(handle).as_bool() {
                let _ = ShowWindowAsync(handle, SW_RESTORE);
            }
            if !SetForegroundWindow(handle).as_bool() && GetForegroundWindow() != handle {
                return Err(crate::i18n::tr("Windows did not allow switching to the window.", "Windowsがウィンドウの切り替えを許可しませんでした。", "Windows 未允许切换到此窗口。").into());
            }
        }
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn window_class_icon(handle: HWND) -> Option<HICON> {
    let icon = unsafe {
        match GetClassLongPtrW(handle, GCLP_HICONSM) {
            0 => GetClassLongPtrW(handle, GCLP_HICON),
            small_icon => small_icon,
        }
    };
    (icon != 0).then_some(HICON(icon as isize))
}

fn window_icon(handle: HWND) -> Option<HICON> {
    let mut icon = 0;
    let result = unsafe {
        SendMessageTimeoutW(
            handle,
            WM_GETICON,
            WPARAM(ICON_SMALL2 as usize),
            LPARAM(0),
            SMTO_ABORTIFHUNG,
            40,
            Some(&mut icon),
        )
    };
    if result.0 != 0 && icon != 0 {
        return Some(HICON(icon as isize));
    }
    window_class_icon(handle)
}

fn icon_png(icon: HICON) -> Option<Vec<u8>> {
    const SIDE: i32 = 32;
    const BYTES: usize = (SIDE * SIDE * 4) as usize;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: SIDE,
            biHeight: -SIDE,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let rgba = unsafe {
        let dc = CreateCompatibleDC(HDC(0));
        if dc.0 == 0 {
            return None;
        }
        let mut bits: *mut c_void = null_mut();
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, HANDLE(0), 0).ok();
        let rgba = bitmap.and_then(|bitmap| {
            let previous = SelectObject(dc, HGDIOBJ(bitmap.0));
            let result = if previous.0 == 0 || previous.0 == -1 || bits.is_null() {
                None
            } else {
                let pixels = std::slice::from_raw_parts_mut(bits.cast::<u8>(), BYTES);
                // Drawing on black and white preserves transparency for both alpha and mask icons.
                let draw = |pixels: &mut [u8], fill| {
                    pixels.fill(fill);
                    DrawIconEx(dc, 0, 0, icon, SIDE, SIDE, 0, None, DI_NORMAL).ok()?;
                    let _ = GdiFlush();
                    Some(())
                };
                (|| {
                    draw(pixels, 0)?;
                    let black = pixels.to_vec();
                    draw(pixels, 255)?;
                    Some(
                        black
                            .chunks_exact(4)
                            .zip(pixels.chunks_exact(4))
                            .flat_map(|(dark, light)| {
                                let alpha = 255 - light[0].saturating_sub(dark[0]);
                                let channel = |index: usize| {
                                    if alpha == 0 {
                                        0
                                    } else {
                                        (u16::from(dark[index]) * 255 / u16::from(alpha)).min(255)
                                            as u8
                                    }
                                };
                                [channel(2), channel(1), channel(0), alpha]
                            })
                            .collect::<Vec<_>>(),
                    )
                })()
            };
            if previous.0 != 0 && previous.0 != -1 {
                SelectObject(dc, previous);
            }
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            result
        });
        let _ = DeleteDC(dc);
        rgba?
    };
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, SIDE as u32, SIDE as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    Some(bytes)
}

fn file_explorer_icon() -> Option<Vec<u8>> {
    static ICON: OnceLock<Option<Vec<u8>>> = OnceLock::new();
    ICON.get_or_init(|| {
        let path: Vec<u16> = file_explorer_path()?.encode_utf16().chain([0]).collect();
        let mut icon = HICON::default();
        let extracted = unsafe { ExtractIconExW(PCWSTR(path.as_ptr()), 0, Some(&mut icon), None, 1) };
        if extracted != 1 || icon.0 == 0 {
            return None;
        }
        let bytes = icon_png(icon);
        let _ = unsafe { DestroyIcon(icon) };
        bytes
    })
    .clone()
}

#[tauri::command]
pub async fn get_running_app_icons(
    window: WebviewWindow,
    targets: Vec<WindowTarget>,
) -> Result<Vec<(isize, Option<Vec<u8>>)>, String> {
    require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_iter()
            .take(32)
            .map(|target| {
                let icon = inspect_target(target).and_then(|item| {
                    if item.group_id == Some(FILE_EXPLORER_GROUP) {
                        if let Some(icon) = file_explorer_icon() {
                            return Some(icon);
                        }
                    }
                    window_icon(HWND(item.target.handle)).and_then(icon_png)
                });
                (target.handle, icon)
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{file_explorer_icon, icon_png};
    use windows::Win32::UI::WindowsAndMessaging::{LoadIconW, IDI_APPLICATION};

    #[test]
    fn converts_a_windows_icon_to_rgba_png() {
        let icon = unsafe { LoadIconW(None, IDI_APPLICATION) }.unwrap();
        let bytes = icon_png(icon).unwrap();
        let mut reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!(
            (frame.width, frame.height, frame.color_type),
            (32, 32, png::ColorType::Rgba)
        );
        assert!(pixels.chunks_exact(4).any(|pixel| pixel[3] > 0));
    }

    #[test]
    fn reads_the_file_explorer_executable_icon() {
        let bytes = file_explorer_icon().expect("File Explorer executable icon");
        let reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
        assert_eq!((reader.info().width, reader.info().height), (32, 32));
    }
}
