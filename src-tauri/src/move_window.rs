use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    mem::size_of,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc::{self, Sender},
        Mutex,
    },
};
use tauri::{AppHandle, Emitter, WebviewWindow};
use windows::Win32::{
    Foundation::{HMODULE, HWND, POINT, RECT},
    Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MonitorFromWindow, HMONITOR, MONITORINFO,
        MONITOR_DEFAULTTONULL,
    },
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        HiDpi::{
            SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT,
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        },
        WindowsAndMessaging::{
            GetForegroundWindow, GetShellWindow, GetWindowLongPtrW, GetWindowPlacement,
            GetWindowRect, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible,
            IsZoomed, SetForegroundWindow, SetWindowPlacement, SetWindowPos, ShowWindow,
            CHILDID_SELF, EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE,
            EVENT_SYSTEM_FOREGROUND, GWL_EXSTYLE, GWL_STYLE, OBJID_WINDOW, SWP_NOACTIVATE,
            SWP_NOZORDER, SW_MAXIMIZE, SW_SHOWMAXIMIZED, SW_SHOWNOACTIVATE, SW_SHOWNORMAL,
            WINDOWPLACEMENT, WINEVENT_OUTOFCONTEXT, WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX,
            WS_THICKFRAME,
        },
    },
};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MoveMode {
    Fit,
    Maximize,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowIdentity {
    handle: isize,
    process_id: u32,
    #[serde(skip)]
    thread: u32,
}

impl WindowIdentity {
    fn from_handle(handle: HWND) -> Option<Self> {
        let mut process = 0;
        let thread = unsafe { GetWindowThreadProcessId(handle, Some(&mut process)) };
        (thread != 0).then_some(Self {
            handle: handle.0,
            process_id: process,
            thread,
        })
    }

    fn is_available(self) -> bool {
        let handle = HWND(self.handle);
        // A window closed to the tray can keep its HWND. Restoring it would show it again.
        Self::from_handle(handle) == Some(self) && unsafe { IsWindowVisible(handle) }.as_bool()
    }
}

struct MoveRecord {
    id: u32,
    window: WindowIdentity,
    original: SavedPlacement,
    applied: AppliedPlacement,
}

#[derive(Clone, Copy)]
struct SavedPlacement {
    placement: WINDOWPLACEMENT,
    bounds: RECT,
    monitor: HMONITOR,
}

impl SavedPlacement {
    fn capture(handle: HWND) -> windows::core::Result<Self> {
        Ok(Self {
            placement: window_placement(handle)?,
            bounds: window_bounds(handle)?,
            monitor: monitor_for(handle),
        })
    }
}

#[derive(PartialEq)]
struct AppliedPlacement {
    bounds: RECT,
    maximized: bool,
}

static MOVED_WINDOW: Mutex<Option<MoveRecord>> = Mutex::new(None);
static NEXT_RECORD_ID: AtomicU32 = AtomicU32::new(1);
const STATUS_CHANGED: &str = "move-window-status-changed";

fn discard_unavailable_record(moved: &mut Option<MoveRecord>) {
    if moved
        .as_ref()
        .is_some_and(|record| !record.window.is_available())
    {
        *moved = None;
    }
}

fn placement_has_changed(record: &MoveRecord) -> bool {
    let handle = HWND(record.window.handle);
    if unsafe { IsIconic(handle) }.as_bool() {
        return false;
    }
    let Ok(_physical_coordinates) = PhysicalCoordinates::enter() else {
        return false;
    };
    window_bounds(handle).is_ok_and(|bounds| {
        record.applied
            != AppliedPlacement {
                bounds,
                maximized: unsafe { IsZoomed(handle) }.as_bool(),
            }
    })
}

fn discard_changed_record(moved: &mut Option<MoveRecord>) {
    discard_unavailable_record(moved);
    if moved.as_ref().is_some_and(placement_has_changed) {
        *moved = None;
    }
}

enum WindowEvent {
    ForegroundChanged,
    Hidden(HWND),
    Destroyed(HWND),
    LocationChanged(HWND),
}

struct WindowEventHooks {
    handles: Vec<HWINEVENTHOOK>,
    sender: Sender<WindowEvent>,
}

impl Drop for WindowEventHooks {
    fn drop(&mut self) {
        for &handle in &self.handles {
            unsafe {
                let _ = UnhookWinEvent(handle);
            }
        }
    }
}

thread_local! {
    static WINDOW_EVENT_HOOKS: RefCell<Option<WindowEventHooks>> = const { RefCell::new(None) };
}

pub fn start_status_notifications(app: AppHandle) -> windows::core::Result<()> {
    let receiver = register_window_event_hooks()?;
    std::thread::spawn(move || {
        for event in receiver {
            if should_notify(event) {
                let _ = app.emit_to("main", STATUS_CHANGED, ());
            }
        }
    });
    Ok(())
}

fn register_window_event_hooks() -> windows::core::Result<mpsc::Receiver<WindowEvent>> {
    let (sender, receiver) = mpsc::channel();
    let mut hooks = WindowEventHooks {
        handles: Vec::new(),
        sender,
    };
    // The Tauri UI thread already runs the Windows message loop required by WinEvent.
    for event in [
        EVENT_OBJECT_DESTROY,
        EVENT_OBJECT_HIDE,
        EVENT_OBJECT_LOCATIONCHANGE,
        EVENT_SYSTEM_FOREGROUND,
    ] {
        let handle = unsafe {
            SetWinEventHook(
                event,
                event,
                HMODULE::default(),
                Some(on_window_event),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        };
        if handle.is_invalid() {
            return Err(windows::core::Error::from_win32());
        }
        hooks.handles.push(handle);
    }
    WINDOW_EVENT_HOOKS.with(|registered| registered.replace(Some(hooks)));
    Ok(receiver)
}

pub fn stop_status_notifications() {
    WINDOW_EVENT_HOOKS.with(|registered| registered.take());
}

unsafe extern "system" fn on_window_event(
    _: HWINEVENTHOOK,
    event: u32,
    handle: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if handle == HWND::default() || object != OBJID_WINDOW.0 || child != CHILDID_SELF as i32 {
        return;
    }
    let event = match event {
        EVENT_SYSTEM_FOREGROUND => WindowEvent::ForegroundChanged,
        EVENT_OBJECT_HIDE => WindowEvent::Hidden(handle),
        EVENT_OBJECT_DESTROY => WindowEvent::Destroyed(handle),
        EVENT_OBJECT_LOCATIONCHANGE => {
            // Most location changes are for unrelated windows. Never wait for a move on the UI thread.
            if MOVED_WINDOW.try_lock().is_ok_and(|moved| {
                moved
                    .as_ref()
                    .is_none_or(|record| record.window.handle != handle.0)
            }) {
                return;
            }
            WindowEvent::LocationChanged(handle)
        }
        _ => return,
    };
    // Checking the record can wait behind a move. Keep that work off the UI thread.
    let _ = WINDOW_EVENT_HOOKS.try_with(|registered| {
        if let Some(hooks) = registered.borrow().as_ref() {
            let _ = hooks.sender.send(event);
        }
    });
}

fn should_notify(event: WindowEvent) -> bool {
    let Ok(mut moved) = MOVED_WINDOW.lock() else {
        return false;
    };
    let Some(record) = moved.as_ref() else {
        return false;
    };
    match event {
        WindowEvent::ForegroundChanged => {
            discard_unavailable_record(&mut moved);
            true
        }
        WindowEvent::Hidden(handle) if handle.0 == record.window.handle => {
            discard_unavailable_record(&mut moved);
            moved.is_none()
        }
        WindowEvent::Destroyed(handle) if handle.0 == record.window.handle => {
            *moved = None;
            true
        }
        WindowEvent::LocationChanged(handle) if handle.0 == record.window.handle => {
            discard_changed_record(&mut moved);
            moved.is_none()
        }
        WindowEvent::Hidden(_) | WindowEvent::Destroyed(_) | WindowEvent::LocationChanged(_) => {
            false
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum MoveAction {
    Move,
    Restore,
    Replace,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveWindowStatus {
    action: MoveAction,
    target: Option<WindowIdentity>,
    record_id: Option<u32>,
}

fn selected_window(foreground: HWND) -> Option<WindowIdentity> {
    WindowIdentity::from_handle(foreground).filter(|target| {
        target.process_id != std::process::id()
            && foreground != unsafe { GetShellWindow() }
            && unsafe { IsWindowVisible(foreground) }.as_bool()
    })
}

fn move_action(target: Option<WindowIdentity>, foreground: Option<WindowIdentity>) -> MoveAction {
    match (target, foreground) {
        (None, _) => MoveAction::Move,
        (Some(target), Some(foreground)) if target != foreground => MoveAction::Replace,
        _ => MoveAction::Restore,
    }
}

#[tauri::command]
pub async fn get_move_window_status(window: WebviewWindow) -> Result<MoveWindowStatus, String> {
    if window.label() != "main" {
        return Err(crate::i18n::tr("Use this action from the touch bar.", "タッチバーから操作してください。", "请在触控条上执行此操作。").into());
    }
    tauri::async_runtime::spawn_blocking(|| {
        let mut moved = MOVED_WINDOW.lock().map_err(|error| error.to_string())?;
        discard_changed_record(&mut moved);
        let target = moved.as_ref().map(|record| record.window);
        let foreground = selected_window(unsafe { GetForegroundWindow() });
        Ok(MoveWindowStatus {
            action: move_action(target, foreground),
            target,
            record_id: moved.as_ref().map(|record| record.id),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

struct PhysicalCoordinates(DPI_AWARENESS_CONTEXT);

impl PhysicalCoordinates {
    fn enter() -> windows::core::Result<Self> {
        let previous =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if previous.is_invalid() {
            return Err(windows::core::Error::from_win32());
        }
        Ok(Self(previous))
    }
}

impl Drop for PhysicalCoordinates {
    fn drop(&mut self) {
        unsafe {
            let _ = SetThreadDpiAwarenessContext(self.0);
        }
    }
}

fn window_placement(handle: HWND) -> windows::core::Result<WINDOWPLACEMENT> {
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    unsafe { GetWindowPlacement(handle, &mut placement)? };
    Ok(placement)
}

fn window_bounds(handle: HWND) -> windows::core::Result<RECT> {
    let mut bounds = RECT::default();
    unsafe { GetWindowRect(handle, &mut bounds)? };
    Ok(bounds)
}

fn height(rect: RECT) -> i32 {
    rect.bottom - rect.top
}

fn width(rect: RECT) -> i32 {
    rect.right - rect.left
}

fn fit_bounds(work: RECT, bar: RECT) -> Option<RECT> {
    if bar.left >= work.right
        || bar.right <= work.left
        || bar.top >= work.bottom
        || bar.bottom <= work.top
    {
        return Some(work);
    }
    let above = RECT {
        bottom: bar.top.max(work.top),
        ..work
    };
    let below = RECT {
        top: bar.bottom.min(work.bottom),
        ..work
    };
    let available = if height(above) >= height(below) {
        above
    } else {
        below
    };
    (height(available) > 0).then_some(available)
}

fn fits_inside(bounds: RECT, area: RECT) -> bool {
    bounds.left >= area.left
        && bounds.top >= area.top
        && bounds.right <= area.right
        && bounds.bottom <= area.bottom
}

fn workspace_bounds(bounds: RECT, monitor: &MONITORINFO, tool_window: bool) -> RECT {
    if tool_window {
        return bounds;
    }
    // WINDOWPLACEMENT excludes taskbar space at the left and top of the monitor.
    let x = monitor.rcWork.left - monitor.rcMonitor.left;
    let y = monitor.rcWork.top - monitor.rcMonitor.top;
    RECT {
        left: bounds.left - x,
        top: bounds.top - y,
        right: bounds.right - x,
        bottom: bounds.bottom - y,
    }
}

fn position_window(handle: HWND, bounds: RECT) -> windows::core::Result<()> {
    unsafe {
        SetWindowPos(
            handle,
            HWND::default(),
            bounds.left,
            bounds.top,
            width(bounds),
            height(bounds),
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    }
}

fn normal_on_target(
    handle: HWND,
    bounds: RECT,
    monitor: &MONITORINFO,
) -> windows::core::Result<()> {
    let style = unsafe { GetWindowLongPtrW(handle, GWL_EXSTYLE) } as u32;
    let placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        showCmd: SW_SHOWNORMAL.0 as u32,
        ptMinPosition: POINT { x: -1, y: -1 },
        ptMaxPosition: POINT { x: -1, y: -1 },
        rcNormalPosition: workspace_bounds(bounds, monitor, style & WS_EX_TOOLWINDOW.0 != 0),
        ..Default::default()
    };
    unsafe { SetWindowPlacement(handle, &placement) }
}

fn monitor_for(handle: HWND) -> HMONITOR {
    unsafe { MonitorFromWindow(handle, MONITOR_DEFAULTTONULL) }
}

fn restore_placement(
    window: WindowIdentity,
    saved: SavedPlacement,
    keep_focus: bool,
) -> windows::core::Result<bool> {
    let handle = HWND(window.handle);
    let mut original = saved.placement;
    let was_normal = original.showCmd == SW_SHOWNORMAL.0 as u32;
    let normal_cmd = if keep_focus {
        SW_SHOWNOACTIVATE
    } else {
        SW_SHOWNORMAL
    };
    if original.showCmd == SW_SHOWMAXIMIZED.0 as u32 {
        // Return the normal bounds to the original monitor before maximizing there.
        let normal = WINDOWPLACEMENT {
            showCmd: normal_cmd.0 as u32,
            ..original
        };
        if !window.is_available() {
            return Ok(false);
        }
        unsafe { SetWindowPlacement(handle, &normal)? };
    } else if keep_focus && was_normal {
        original.showCmd = normal_cmd.0 as u32;
    }
    if !window.is_available() {
        return Ok(false);
    }
    unsafe { SetWindowPlacement(handle, &original)? };

    // Apps can resize for WM_DPICHANGED during the move back. Reapply the saved
    // physical bounds after that transition, provided the original screen is still there.
    if was_normal
        && saved.monitor != HMONITOR::default()
        && unsafe { MonitorFromRect(&saved.bounds, MONITOR_DEFAULTTONULL) } == saved.monitor
        && window_bounds(handle)? != saved.bounds
    {
        if !window.is_available() {
            return Ok(false);
        }
        position_window(handle, saved.bounds)?;
    }
    Ok(true)
}

fn restore_record(record: &MoveRecord, switching: bool) -> Result<bool, String> {
    let handle = HWND(record.window.handle);
    if unsafe { IsHungAppWindow(handle) }.as_bool() {
        return Err(crate::i18n::tr("The moved window is not responding.", "移動したウィンドウが応答していません。", "已移动的窗口无响应。").into());
    }
    let current = match SavedPlacement::capture(handle) {
        Ok(current) => current,
        Err(_) if !record.window.is_available() => return Ok(false),
        Err(error) => return Err(error.to_string()),
    };
    if placement_has_changed(record) {
        return Ok(false);
    }
    match restore_placement(record.window, record.original, switching) {
        Ok(restored) => Ok(restored),
        Err(_) if !record.window.is_available() => Ok(false),
        Err(error) => {
            let _ = restore_placement(record.window, current, switching);
            Err(crate::i18n::format_error(["Could not restore the window to its original position. {}", "ウィンドウを元の配置に戻せませんでした。 {}", "无法将窗口还原到原位。{}"], error))
        }
    }
}

fn apply_placement(
    handle: HWND,
    target: RECT,
    monitor: HMONITOR,
    info: &MONITORINFO,
    mode: MoveMode,
    current: WINDOWPLACEMENT,
) -> Result<AppliedPlacement, String> {
    let crossing_monitors = monitor_for(handle) != monitor;
    if current.showCmd == SW_SHOWMAXIMIZED.0 as u32 || crossing_monitors {
        // Apply the new monitor's DPI and leave maximized state before final sizing.
        normal_on_target(handle, target, info).map_err(|error| error.to_string())?;
    }
    if (matches!(mode, MoveMode::Fit) || crossing_monitors)
        && window_bounds(handle).map_err(|error| error.to_string())? != target
    {
        position_window(handle, target).map_err(|error| error.to_string())?;
    }
    if monitor_for(handle) != monitor {
        return Err(crate::i18n::tr("Could not move the window to the touch bar’s display.", "タッチバーのある画面へ移動できませんでした。", "无法将窗口移到触控条所在的屏幕。").into());
    }
    if matches!(mode, MoveMode::Maximize) {
        if !unsafe { IsWindowVisible(handle) }.as_bool() {
            return Err(crate::i18n::tr("The window was closed.", "ウィンドウは閉じられました。", "窗口已关闭。").into());
        }
        unsafe {
            let _ = ShowWindow(handle, SW_MAXIMIZE);
        }
    }
    let applied = window_placement(handle).map_err(|error| error.to_string())?;
    let applied_bounds = window_bounds(handle).map_err(|error| error.to_string())?;
    let applied_maximized = applied.showCmd == SW_SHOWMAXIMIZED.0 as u32;
    let fits = fits_inside(applied_bounds, target)
        && applied_bounds.left - target.left <= 1
        && applied_bounds.top - target.top <= 1;
    if monitor_for(handle) != monitor
        || match mode {
            MoveMode::Fit => applied_maximized || !fits,
            MoveMode::Maximize => !applied_maximized,
        }
    {
        return Err(crate::i18n::tr("Could not set the requested position and size.", "指定した位置とサイズに変更できませんでした。", "无法将窗口调整到指定的位置和大小。").into());
    }
    Ok(AppliedPlacement {
        bounds: applied_bounds,
        maximized: applied_maximized,
    })
}

#[tauri::command]
pub async fn toggle_foreground_window_placement(
    window: WebviewWindow,
    mode: MoveMode,
    record_id: Option<u32>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err(crate::i18n::tr("Use this action from the touch bar.", "タッチバーから操作してください。", "请在触控条上执行此操作。").into());
    }
    let foreground = unsafe { GetForegroundWindow() };
    let handle = foreground.0;
    let selected = selected_window(foreground);
    let bar = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let result = tauri::async_runtime::spawn_blocking(move || {
        toggle_placement(HWND(bar), HWND(handle), selected, mode, record_id)
    })
    .await
    .map_err(|error| error.to_string())?;
    let _ = window.emit_to("main", STATUS_CHANGED, ());
    result
}

fn toggle_placement(
    bar_handle: HWND,
    handle: HWND,
    foreground: Option<WindowIdentity>,
    mode: MoveMode,
    record_id: Option<u32>,
) -> Result<(), String> {
    let _physical_coordinates = PhysicalCoordinates::enter().map_err(|error| error.to_string())?;
    let mut moved = MOVED_WINDOW.lock().map_err(|error| error.to_string())?;
    discard_changed_record(&mut moved);
    // A click on an old restore/replace button must not become a move.
    if moved.as_ref().map(|record| record.id) != record_id {
        return Ok(());
    }
    if moved.is_none() && foreground.is_none() {
        return Ok(());
    }
    if super::game_controls_disabled() || unsafe { GetForegroundWindow() } != handle {
        return Err(crate::i18n::tr("This window cannot be moved.", "現在のウィンドウは操作できません。", "无法移动当前窗口。").into());
    }
    let mut restored = None;
    if let Some(record) = moved.as_ref() {
        let previous = HWND(record.window.handle);
        let switching = matches!(
            move_action(Some(record.window), foreground),
            MoveAction::Replace
        );
        let restored_previous = restore_record(record, switching)?;
        *moved = None;
        if !restored_previous || !switching {
            return Ok(());
        }
        // Windows can activate the restored window when returning it to maximized state.
        if unsafe { GetForegroundWindow() } == previous
            && foreground.is_some_and(WindowIdentity::is_available)
        {
            unsafe {
                let _ = SetForegroundWindow(handle);
            }
        }
        restored = Some(previous);
    }

    let Some(identity) = foreground.filter(|window| window.is_available()) else {
        return Ok(());
    };
    if unsafe { IsHungAppWindow(handle) }.as_bool() {
        return Err(crate::i18n::tr("The window is not responding.", "ウィンドウが応答していません。", "窗口无响应。").into());
    }
    let original = SavedPlacement::capture(handle).map_err(|error| error.to_string())?;
    let current = original.placement;
    let monitor = monitor_for(bar_handle);
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return Err(crate::i18n::tr("Could not find the touch bar’s display.", "タッチバーのある画面が見つかりません。", "未找到触控条所在的屏幕。").into());
    }
    let work = info.rcWork;
    if width(work) <= 0 || height(work) <= 0 {
        return Err(crate::i18n::tr("There is no room on the destination display.", "移動先の画面に空きがありません。", "目标屏幕没有足够空间。").into());
    }
    let already_on_monitor = original.monitor == monitor;
    let style = unsafe { GetWindowLongPtrW(handle, GWL_STYLE) } as u32;
    let maximized = current.showCmd == SW_SHOWMAXIMIZED.0 as u32;
    let target = match mode {
        MoveMode::Fit => {
            let area = fit_bounds(
                work,
                window_bounds(bar_handle).map_err(|error| error.to_string())?,
            )
            .ok_or(crate::i18n::tr("There is not enough room to place the window clear of the touch bar.", "タッチバーを避けて配置できる空きがありません。", "空间不足，无法在避开触控条的情况下放置窗口。"))?;
            if !maximized && original.bounds == area {
                return Ok(());
            }
            if style & WS_THICKFRAME.0 == 0 {
                return Err(crate::i18n::tr("This window cannot be resized.", "サイズを変更できないウィンドウです。", "此窗口无法调整大小。").into());
            }
            area
        }
        MoveMode::Maximize => {
            if maximized && already_on_monitor {
                return Ok(());
            }
            if style & WS_MAXIMIZEBOX.0 == 0 {
                return Err(crate::i18n::tr("This window cannot be maximized.", "最大化できないウィンドウです。", "此窗口无法最大化。").into());
            }
            RECT {
                right: work.left + width(current.rcNormalPosition).clamp(1, width(work)),
                bottom: work.top + height(current.rcNormalPosition).clamp(1, height(work)),
                ..work
            }
        }
    };

    let active = unsafe { GetForegroundWindow() };
    if !identity.is_available() {
        return Ok(());
    }
    if super::game_controls_disabled() || (active != handle && Some(active) != restored) {
        return Err(crate::i18n::tr("This window cannot be moved.", "現在のウィンドウは操作できません。", "无法移动当前窗口。").into());
    }
    match apply_placement(handle, target, monitor, &info, mode, current) {
        Ok(applied) => {
            *moved = Some(MoveRecord {
                id: NEXT_RECORD_ID.fetch_add(1, Ordering::Relaxed),
                window: identity,
                original,
                applied,
            });
        }
        Err(error) => {
            if !identity.is_available() {
                return Ok(());
            }
            let _ = restore_placement(identity, original, false);
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use windows::{
        core::w,
        Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, PeekMessageW, MSG, PM_REMOVE,
            SW_HIDE, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW,
        },
    };

    fn create_test_window() -> TestWindow {
        TestWindow(unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                w!("STATIC"),
                w!(""),
                WS_OVERLAPPEDWINDOW,
                0,
                0,
                320,
                240,
                HWND::default(),
                None,
                None,
                None,
            )
        })
    }

    struct TestWindow(HWND);
    impl Drop for TestWindow {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(self.0);
            }
        }
    }

    #[test]
    fn hidden_window_is_removed_from_the_record_and_cannot_be_shown_by_restore() {
        let window = create_test_window();
        let handle = window.0;
        let identity =
            WindowIdentity::from_handle(handle).expect("hidden window must still have an HWND");
        let mut original = SavedPlacement::capture(handle).unwrap();
        original.placement.showCmd = SW_SHOWMAXIMIZED.0 as u32;
        let mut moved = Some(MoveRecord {
            id: 1,
            window: identity,
            original,
            applied: AppliedPlacement {
                bounds: window_bounds(handle).unwrap(),
                maximized: false,
            },
        });
        assert!(!restore_placement(identity, original, false).unwrap());
        assert!(!unsafe { IsWindowVisible(handle) }.as_bool());
        discard_unavailable_record(&mut moved);
        assert!(moved.is_none());
    }

    #[test]
    fn windows_delivers_location_hide_and_destroy_notifications_for_a_top_level_window() {
        let _physical_coordinates = PhysicalCoordinates::enter().unwrap();
        let events = register_window_event_hooks().unwrap();
        let window = create_test_window();
        let handle = window.0;
        assert_ne!(handle, HWND::default());

        unsafe {
            let _ = ShowWindow(handle, SW_SHOWNOACTIVATE);
        }
        let initial = window_bounds(handle).unwrap();
        *MOVED_WINDOW.lock().unwrap() = Some(MoveRecord {
            id: 1,
            window: WindowIdentity::from_handle(handle).unwrap(),
            original: SavedPlacement::capture(handle).unwrap(),
            applied: AppliedPlacement {
                bounds: initial,
                maximized: false,
            },
        });
        assert!(!should_notify(WindowEvent::LocationChanged(handle)));
        position_window(
            handle,
            RECT {
                left: initial.left + 40,
                right: initial.right + 40,
                ..initial
            },
        )
        .unwrap();
        assert!(wait_for_event(
            &events,
            |event| matches!(event, WindowEvent::LocationChanged(hwnd) if hwnd == handle)
        ));
        assert!(should_notify(WindowEvent::LocationChanged(handle)));
        assert!(MOVED_WINDOW.lock().unwrap().is_none());

        unsafe {
            let _ = ShowWindow(handle, SW_HIDE);
        }
        assert!(wait_for_event(
            &events,
            |event| matches!(event, WindowEvent::Hidden(hwnd) if hwnd == handle)
        ));
        drop(window);
        assert!(wait_for_event(
            &events,
            |event| matches!(event, WindowEvent::Destroyed(hwnd) if hwnd == handle)
        ));
        stop_status_notifications();
    }

    fn wait_for_event(
        events: &mpsc::Receiver<WindowEvent>,
        matches_event: impl Fn(WindowEvent) -> bool,
    ) -> bool {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            let mut message = MSG::default();
            unsafe {
                while PeekMessageW(&mut message, HWND::default(), 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&message);
                }
            }
            if events.try_iter().any(&matches_event) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        false
    }

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn fits_above_or_below_the_bar_on_an_offset_monitor() {
        let work = rect(-1920, 0, 0, 680);
        assert_eq!(
            fit_bounds(work, rect(-1910, 600, -10, 700)),
            Some(rect(-1920, 0, 0, 600))
        );
        assert_eq!(
            fit_bounds(work, rect(-1910, 0, -10, 100)),
            Some(rect(-1920, 100, 0, 680))
        );
    }

    #[test]
    fn respects_the_work_area_boundaries_and_rejects_no_space() {
        let work = rect(0, 0, 1920, 680);
        assert_eq!(fit_bounds(work, rect(0, 690, 1920, 720)), Some(work));
        assert_eq!(fit_bounds(work, rect(0, 0, 1920, 700)), None);
        assert!(!fits_inside(rect(0, 0, 100, 681), work));
    }

    #[test]
    fn translates_workspace_bounds_relative_to_the_destination_monitor() {
        let monitor = MONITORINFO {
            rcMonitor: rect(3840, 2148, 6400, 2868),
            rcWork: rect(3880, 2178, 6400, 2868),
            ..Default::default()
        };
        let target = rect(3880, 2178, 6400, 2768);
        assert_eq!(
            workspace_bounds(target, &monitor, false),
            rect(3840, 2148, 6360, 2738)
        );
        assert_eq!(workspace_bounds(target, &monitor, true), target);
    }

    #[test]
    fn reports_the_action_for_the_recorded_and_active_windows() {
        let recorded = WindowIdentity {
            handle: 1,
            process_id: 10,
            thread: 100,
        };
        let other = WindowIdentity {
            handle: 2,
            ..recorded
        };
        assert_eq!(move_action(None, Some(recorded)), MoveAction::Move);
        assert_eq!(
            move_action(Some(recorded), Some(recorded)),
            MoveAction::Restore
        );
        assert_eq!(move_action(Some(recorded), None), MoveAction::Restore);
        assert_eq!(
            move_action(Some(recorded), Some(other)),
            MoveAction::Replace
        );
    }
}
