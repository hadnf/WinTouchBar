use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{BOOL, HWND};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern,
    IUIAutomationTextPattern2, IUIAutomationValuePattern, TextPatternRangeEndpoint_End,
    TextPatternRangeEndpoint_Start, UIA_ComboBoxControlTypeId,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_IsReadOnlyAttributeId,
    UIA_TextPattern2Id, UIA_TextPatternId, UIA_ValuePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

fn is_editable_text(element: &IUIAutomationElement) -> windows::core::Result<bool> {
    unsafe {
        let kind = element.CurrentControlType()?;
        if ![
            UIA_EditControlTypeId,
            UIA_DocumentControlTypeId,
            UIA_ComboBoxControlTypeId,
        ]
        .contains(&kind)
            || !element.CurrentHasKeyboardFocus()?.as_bool()
            || !element.CurrentIsEnabled()?.as_bool()
            || element.CurrentIsPassword()?.as_bool()
        {
            return Ok(false);
        }

        if let Ok(value) =
            element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        {
            return Ok(!value.CurrentIsReadOnly()?.as_bool());
        }

        let range = if let Ok(text) =
            element.GetCurrentPatternAs::<IUIAutomationTextPattern2>(UIA_TextPattern2Id)
        {
            let mut active = BOOL::default();
            let caret = text.GetCaretRange(&mut active)?;
            if !active.as_bool() {
                return Ok(false);
            }
            caret
        } else if kind == UIA_EditControlTypeId {
            let text =
                element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)?;
            text.DocumentRange()?
        } else {
            return Ok(false);
        };
        let read_only = range.GetAttributeValue(UIA_IsReadOnlyAttributeId)?;
        Ok(!bool::try_from(&read_only)?)
    }
}

pub(crate) fn can_inspect_foreground(foreground: HWND, own_window: HWND) -> bool {
    foreground.0 != 0 && foreground != own_window && !super::game_controls_disabled()
}

pub(crate) fn with_focused_text<T>(
    foreground: HWND,
    own_window: HWND,
    read: impl FnOnce(&IUIAutomationElement) -> windows::core::Result<T>,
) -> Option<T> {
    read_focused_text(foreground, own_window, read).ok().flatten()
}

fn read_focused_text<T>(
    foreground: HWND,
    own_window: HWND,
    read: impl FnOnce(&IUIAutomationElement) -> windows::core::Result<T>,
) -> windows::core::Result<Option<T>> {
    let still_focused =
        || unsafe { GetForegroundWindow() == foreground } && !super::game_controls_disabled();
    if !can_inspect_foreground(foreground, own_window) {
        return Ok(None);
    }
    super::with_com_initialized(|| unsafe {
        let automation: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        automation.SetAutoSetFocus(BOOL(0))?;
        automation.SetConnectionTimeout(500)?;
        automation.SetTransactionTimeout(500)?;
        if !still_focused() {
            return Ok(None);
        }
        let element = automation.GetFocusedElement()?;
        if !still_focused() || !is_editable_text(&element)? {
            return Ok(None);
        }
        let value = read(&element)?;
        Ok(still_focused().then_some(value))
    })
}

#[tauri::command]
pub async fn get_text_input_state(app: AppHandle, detect_selection: bool) -> Option<TextInputState> {
    let own_window = app
        .get_webview_window("main")
        .and_then(|window| window.hwnd().ok())?;
    let own_window = HWND(own_window.0 as isize);
    tauri::async_runtime::spawn_blocking(move || {
        let foreground = unsafe { GetForegroundWindow() };
        if foreground.0 == 0 {
            return None;
        }
        let selection = read_focused_text(foreground, own_window, |element| {
            Ok(if detect_selection {
                has_selection(element).ok()
            } else {
                Some(false)
            })
        })
        .ok()?;
        if unsafe { GetForegroundWindow() } != foreground || super::game_controls_disabled() {
            return None;
        }
        Some(TextInputState {
            window: foreground.0,
            focused: selection.is_some(),
            selected: selection.unwrap_or(Some(false)),
        })
    })
    .await
    .unwrap_or_default()
}

#[derive(serde::Serialize)]
pub struct TextInputState {
    window: isize,
    focused: bool,
    selected: Option<bool>,
}

fn has_selection(element: &IUIAutomationElement) -> windows::core::Result<bool> {
    unsafe {
        let ranges = if let Ok(text) =
            element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
        {
            text.GetSelection()?
        } else {
            element.GetCurrentPatternAs::<IUIAutomationTextPattern2>(UIA_TextPattern2Id)?
                .GetSelection()?
        };
        for index in 0..ranges.Length()? {
            let range = ranges.GetElement(index)?;
            if range.CompareEndpoints(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)? != 0 {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
