use crate::text_input_focus::{can_inspect_foreground, with_focused_text};
use serde::{Deserialize, Serialize};
use std::mem::size_of;
use tauri::WebviewWindow;
use windows::core::Error;
use windows::Win32::Foundation::{E_INVALIDARG, HWND};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize,
    SafeArrayGetLBound, SafeArrayGetUBound,
};
use windows::Win32::UI::Accessibility::IUIAutomationElement;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

fn focus_changed() -> &'static str {
    crate::i18n::tr("Focus changed. Select a text field and reopen the palette.", "入力欄のフォーカスが変わりました。入力欄を選んでからパレットを開き直してください。", "焦点已更改。请选择文本输入框，然后重新打开面板。")
}

#[derive(Deserialize, Serialize)]
pub struct TextTarget {
    window: isize,
    runtime_id: Vec<i32>,
}

fn runtime_id(element: &IUIAutomationElement) -> windows::core::Result<Vec<i32>> {
    unsafe {
        let array = element.GetRuntimeId()?;
        if array.is_null() {
            return Err(Error::from(E_INVALIDARG));
        }
        let parts = (|| {
            if SafeArrayGetDim(array) != 1
                || SafeArrayGetElemsize(array) as usize != size_of::<i32>()
            {
                return Err(Error::from(E_INVALIDARG));
            }
            let first = SafeArrayGetLBound(array, 1)?;
            let last = SafeArrayGetUBound(array, 1)?;
            if !(0..128).contains(&(i64::from(last) - i64::from(first))) {
                return Err(Error::from(E_INVALIDARG));
            }
            (first..=last)
                .map(|index| {
                    let mut value = 0_i32;
                    SafeArrayGetElement(array, &index, std::ptr::from_mut(&mut value).cast())?;
                    Ok(value)
                })
                .collect()
        })();
        let destroyed = SafeArrayDestroy(array);
        parts.and_then(|parts| destroyed.map(|()| parts))
    }
}

fn own_window(window: &WebviewWindow) -> Result<HWND, String> {
    if window.label() != "main" {
        return Err(crate::i18n::tr("Use this action from the touch bar.", "タッチバーから操作してください。", "请在触控条上执行此操作。").into());
    }
    window
        .hwnd()
        .map(|handle| HWND(handle.0 as isize))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn capture_plugin_text_target(window: WebviewWindow) -> Result<TextTarget, String> {
    let own_window = own_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let foreground = unsafe { GetForegroundWindow() };
        let runtime_id = with_focused_text(foreground, own_window, runtime_id)
            .ok_or(crate::i18n::tr("Select a text field and reopen the palette.", "文字入力欄を選んでからパレットを開き直してください。", "请选择文本输入框，然后重新打开面板。"))?;
        Ok(TextTarget {
            window: foreground.0,
            runtime_id,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn unicode_input(text: &str) -> Vec<INPUT> {
    text.encode_utf16()
        .flat_map(|unit| {
            [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP].map(|dw_flags| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wScan: unit,
                        dwFlags: dw_flags,
                        ..Default::default()
                    },
                },
            })
        })
        .collect()
}

#[tauri::command]
pub async fn insert_plugin_text(
    window: WebviewWindow,
    target: TextTarget,
    text: String,
) -> Result<(), String> {
    if text.is_empty() || text.encode_utf16().count() > 1024 || text.chars().any(char::is_control) {
        return Err(crate::i18n::tr("The text to insert is invalid.", "挿入する文字列が無効です。", "要插入的文本无效。").into());
    }
    let own_window = own_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let foreground = HWND(target.window);
        let inputs = unicode_input(&text);
        if unsafe { GetForegroundWindow() } != foreground
            || with_focused_text(foreground, own_window, runtime_id).as_ref()
                != Some(&target.runtime_id)
            || !can_inspect_foreground(foreground, own_window)
            || unsafe { GetForegroundWindow() } != foreground
        {
            return Err(focus_changed().into());
        }
        if super::game_controls_disabled() {
            return Err(focus_changed().into());
        }
        let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            return Err(crate::i18n::tr("Could not send text to the target field.", "入力先に文字を送信できませんでした。", "无法将文本发送到目标输入框。").into());
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unicode_input_pairs_each_code_unit_with_its_own_release() {
        let text = "😀👩‍💻☺️";
        let inputs = unicode_input(text);
        assert_eq!(inputs.len(), text.encode_utf16().count() * 2);
        for (pair, unit) in inputs.chunks_exact(2).zip(text.encode_utf16()) {
            let press = unsafe { pair[0].Anonymous.ki };
            let release = unsafe { pair[1].Anonymous.ki };
            assert_eq!((press.wScan, release.wScan), (unit, unit));
            assert_eq!(press.dwFlags, KEYEVENTF_UNICODE);
            assert_eq!(release.dwFlags, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
        }
    }
}
