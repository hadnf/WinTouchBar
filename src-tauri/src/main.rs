#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD, Engine};
use enigo::{
    Direction::{Press, Release},
    Enigo, Key, Keyboard, Settings,
};
use std::{
    fs,
    io::ErrorKind,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Emitter;
use tauri::Manager;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, PhysicalPosition, PhysicalSize,
};

mod app_settings;
mod clock;
mod game_telemetry;
mod i18n;
mod local_plugins;
mod move_window;
mod plugin_text_input;
mod presentmon;
mod running_apps;
mod system_usage;
mod text_input_focus;
mod widget_icons;
use windows::core::{Interface, RuntimeType, HRESULT, PCWSTR};
use windows::Foundation::{AsyncOperationCompletedHandler, IAsyncOperation};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::DataReader;
use windows::Win32::Devices::Display::{
    DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
    DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
    DISPLAYCONFIG_DEVICE_INFO_HEADER, DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_PATH_INFO,
    DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME, QDC_ONLY_ACTIVE_PATHS,
};
use windows::Win32::Foundation::{BOOL, ERROR_TIMEOUT, HWND, LPARAM, RECT, RPC_E_CHANGED_MODE, S_OK};
use windows::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetCursorPos, GetForegroundWindow, GetWindowRect, GetWindowTextLengthW,
    GetWindowTextW, IsWindowVisible, SetCursorPos, SetWindowPos, HWND_TOPMOST,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
};
const TARGET_MONITOR_NAME: &str = "XENEON EDGE";
const TARGET_MONITOR_WIDTH: u32 = 2560;
const TARGET_MONITOR_HEIGHT: u32 = 720;
static GAME_MODE_ACTIVE: AtomicBool = AtomicBool::new(false);
static GAME_MODE_KNOWN: AtomicBool = AtomicBool::new(false);
static FOREGROUND_TITLE: Mutex<String> = Mutex::new(String::new());
static SAVED_CURSOR_POSITION: Mutex<Option<(i32, i32)>> = Mutex::new(None);
static LAST_EXTERNAL_CURSOR_POSITION: Mutex<Option<(i32, i32)>> = Mutex::new(None);

fn game_controls_disabled() -> bool {
    get_game_mode() != Some(false)
}

#[tauri::command]
fn get_game_mode() -> Option<bool> {
    GAME_MODE_KNOWN.load(Ordering::Acquire).then(|| GAME_MODE_ACTIVE.load(Ordering::Acquire))
}

#[tauri::command]
fn get_foreground_title() -> Result<String, String> {
    FOREGROUND_TITLE.lock().map(|title| title.clone()).map_err(|error| error.to_string())
}

fn point_is_inside_rect(position: (i32, i32), rect: &RECT) -> bool {
    position.0 >= rect.left
        && position.0 < rect.right
        && position.1 >= rect.top
        && position.1 < rect.bottom
}

fn get_native_window_rect(window: &tauri::WebviewWindow) -> Result<RECT, String> {
    let native_handle = window.hwnd().map_err(|error| error.to_string())?.0 as isize;
    let mut rect = RECT::default();
    unsafe { GetWindowRect(HWND(native_handle), &mut rect) }
        .map_err(|error| format!("Failed to read the Touch Bar bounds: {error}"))?;
    Ok(rect)
}

#[tauri::command]
fn begin_touch_interaction(app: AppHandle) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }

    let mut position = windows::Win32::Foundation::POINT::default();
    unsafe { GetCursorPos(&mut position) }
        .map_err(|error| format!("Failed to read the cursor position: {error}"))?;
    let current_position = (position.x, position.y);
    let main_window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window was not found.".to_string())?;
    let window_rect = get_native_window_rect(&main_window)?;
    let position_before_touch = if point_is_inside_rect(current_position, &window_rect) {
        LAST_EXTERNAL_CURSOR_POSITION
            .lock()
            .map_err(|_| "Cursor history lock was poisoned.".to_string())?
            .unwrap_or(current_position)
    } else {
        current_position
    };

    *SAVED_CURSOR_POSITION
        .lock()
        .map_err(|_| "Cursor position lock was poisoned.".to_string())? =
        Some(position_before_touch);
    Ok(())
}

#[tauri::command]
fn end_touch_interaction() -> Result<(), String> {
    let saved_position = SAVED_CURSOR_POSITION
        .lock()
        .map_err(|_| "Cursor position lock was poisoned.".to_string())?
        .take();

    // Never generate cursor movement while a registered game is active.
    if game_controls_disabled() {
        return Ok(());
    }

    if let Some((x, y)) = saved_position {
        unsafe { SetCursorPos(x, y) }
            .map_err(|error| format!("Failed to restore the cursor position: {error}"))?;
    }
    Ok(())
}

fn start_cursor_position_tracker(app_handle: AppHandle) {
    thread::spawn(move || {
        let mut initialized = false;

        loop {
            if !game_controls_disabled() {
                let mut position = windows::Win32::Foundation::POINT::default();
                if unsafe { GetCursorPos(&mut position) }.is_ok() {
                    let current_position = (position.x, position.y);
                    let outside_touch_bar = app_handle
                        .get_webview_window("main")
                        .and_then(|window| get_native_window_rect(&window).ok())
                        .map_or(true, |rect| !point_is_inside_rect(current_position, &rect));

                    if !initialized || outside_touch_bar {
                        if let Ok(mut last_position) = LAST_EXTERNAL_CURSOR_POSITION.lock() {
                            *last_position = Some(current_position);
                            initialized = true;
                        }
                    }
                }
            }

            thread::sleep(Duration::from_millis(16));
        }
    });
}

fn utf16_null_terminated_to_string(value: &[u16]) -> String {
    let length = value
        .iter()
        .position(|&character| character == 0)
        .unwrap_or(value.len());
    String::from_utf16_lossy(&value[..length])
}

/// Finds the desktop coordinates of the monitor whose Windows device name is
/// XENEON EDGE. The GDI display number (for example DISPLAY1) may change after
/// rebooting, so it must not be persisted or used as the monitor identity.
fn find_target_monitor_position() -> Option<PhysicalPosition<i32>> {
    let mut path_count = 0;
    let mut mode_count = 0;

    if unsafe {
        GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
    }
    .0 != 0
    {
        return None;
    }

    let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
    let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];

    if unsafe {
        QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            None,
        )
    }
    .0 != 0
    {
        return None;
    }

    for path in paths.iter().take(path_count as usize) {
        let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
        target.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
            size: std::mem::size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32,
            adapterId: path.targetInfo.adapterId,
            id: path.targetInfo.id,
        };

        if unsafe { DisplayConfigGetDeviceInfo(&mut target.header) } != 0 {
            continue;
        }

        let monitor_name = utf16_null_terminated_to_string(&target.monitorFriendlyDeviceName);
        if !monitor_name.to_uppercase().contains(TARGET_MONITOR_NAME) {
            continue;
        }

        let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
        source.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
            size: std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32,
            adapterId: path.sourceInfo.adapterId,
            id: path.sourceInfo.id,
        };

        if unsafe { DisplayConfigGetDeviceInfo(&mut source.header) } != 0 {
            continue;
        }

        let mut display_mode = DEVMODEW::default();
        display_mode.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        let source_name = PCWSTR(source.viewGdiDeviceName.as_ptr());

        if unsafe { EnumDisplaySettingsW(source_name, ENUM_CURRENT_SETTINGS, &mut display_mode) }
            .as_bool()
        {
            let position = unsafe { display_mode.Anonymous1.Anonymous2.dmPosition };
            println!(
                "Target monitor found: {monitor_name} at ({}, {})",
                position.x, position.y
            );
            return Some(PhysicalPosition::new(position.x, position.y));
        }
    }

    None
}

fn send_hotkey(
    window: &tauri::WebviewWindow,
    modifier: &str,
    keys: &[String],
) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }
    let own_window = HWND(window.hwnd().map_err(|error| error.to_string())?.0 as isize);
    if unsafe { GetForegroundWindow() } == own_window {
        return Err("Select the application to receive the hotkey first.".into());
    }

    let targets = keys
        .iter()
        .map(|key| hotkey_key(key).ok_or("Unsupported hotkey key"))
        .collect::<Result<Vec<_>, _>>()?;
    let mut modifiers = Vec::new();
    for name in modifier
        .to_ascii_lowercase()
        .split('+')
        .filter(|name| !name.is_empty())
    {
        let key = match name {
            "control" => Key::Control,
            "alt" => Key::Alt,
            "shift" => Key::Shift,
            "meta" => Key::Meta,
            _ => return Err("Unsupported hotkey modifier".into()),
        };
        if !modifiers.contains(&key) {
            modifiers.push(key);
        }
    }
    let mut enigo = Enigo::new(&Settings::default()).map_err(|error| error.to_string())?;
    let mut pressed = Vec::new();
    let mut result = (|| {
        for key in modifiers.into_iter().chain(targets) {
            if pressed.contains(&key) {
                continue;
            }
            enigo.key(key, Press)?;
            pressed.push(key);
        }
        Ok(())
    })();
    for key in pressed.into_iter().rev() {
        let released = enigo.key(key, Release);
        result = result.and(released);
    }
    result.map_err(|error| error.to_string())
}

#[derive(serde::Deserialize)]
struct HotkeyStep {
    modifiers: Vec<String>,
    keys: Vec<String>,
}

#[tauri::command]
async fn press_hotkey_sequence(
    window: tauri::WebviewWindow,
    steps: Vec<HotkeyStep>,
) -> Result<(), String> {
    if steps.len() > 12
        || steps.iter().any(|step| {
            step.modifiers.len() > 4
                || step.keys.is_empty()
                || step.keys.len() > 12
                || step.keys.iter().any(|key| hotkey_key(key).is_none())
        })
    {
        return Err("Invalid hotkey sequence".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        static SENDING: Mutex<()> = Mutex::new(());
        let _guard = SENDING
            .try_lock()
            .map_err(|_| "A hotkey is already running.")?;
        let foreground = unsafe { GetForegroundWindow() }.0;
        for (index, step) in steps.into_iter().enumerate() {
            if index > 0 {
                thread::sleep(Duration::from_millis(70));
            }
            if game_controls_disabled() || unsafe { GetForegroundWindow() }.0 != foreground {
                break;
            }
            send_hotkey(&window, &step.modifiers.join("+"), &step.keys)?;
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn hotkey_key(key: &str) -> Option<Key> {
    let key = key.to_ascii_lowercase();
    if let [byte] = key.as_bytes() {
        if byte.is_ascii_alphanumeric() {
            return Some(Key::Other(byte.to_ascii_uppercase() as u32));
        }
    }
    if let Some(number) = key
        .strip_prefix('f')
        .and_then(|digits| digits.parse::<u32>().ok())
    {
        return (1..=24)
            .contains(&number)
            .then(|| Key::Other(0x6F + number));
    }
    Some(match key.as_str() {
        "arrowleft" => Key::LeftArrow,
        "arrowright" => Key::RightArrow,
        "arrowup" => Key::UpArrow,
        "arrowdown" => Key::DownArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "del" => Key::Delete,
        "insert" => Key::Insert,
        "pgup" => Key::PageUp,
        "pgdown" => Key::PageDown,
        "enter" => Key::Return,
        "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        _ => return None,
    })
}

#[derive(serde::Serialize)]
struct SystemVolumeState {
    level: f32,
    muted: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaTimelineState {
    position: f64,
    minimum: f64,
    maximum: f64,
    can_seek: bool,
    playing: bool,
    playback_rate: f64,
}

const MEDIA_TICKS_PER_SECOND: f64 = 10_000_000.0;
const WINDOWS_TO_UNIX_EPOCH_SECONDS: f64 = 11_644_473_600.0;
const MEDIA_OPERATION_TIMEOUT: Duration = Duration::from_secs(3);
static MEDIA_CONTROL_LOCK: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

fn wait_for_media_operation<T: RuntimeType + 'static>(
    operation: IAsyncOperation<T>,
) -> windows::core::Result<T> {
    let (completed, wait) = mpsc::channel();
    operation.SetCompleted(&AsyncOperationCompletedHandler::new(move |_, _| {
        let _ = completed.send(());
        Ok(())
    }))?;
    wait.recv_timeout(MEDIA_OPERATION_TIMEOUT).map_err(|_| {
        windows::core::Error::new(
            HRESULT::from_win32(ERROR_TIMEOUT.0),
            "The Windows media operation timed out.",
        )
    })?;
    operation.GetResults()
}

async fn run_media_command<T: Send + 'static>(
    error_context: &'static str,
    operation: impl FnOnce() -> windows::core::Result<T> + Send + 'static,
) -> Result<T, String> {
    // WinRT can stop responding during resume. Keep both the call and its wait off the UI thread.
    tauri::async_runtime::spawn_blocking(move || with_com_initialized(operation))
        .await
        .map_err(|error| format!("{error_context}: {error}"))?
        .map_err(|error| format!("{error_context}: {error}"))
}

fn media_session_manager() -> windows::core::Result<GlobalSystemMediaTransportControlsSessionManager> {
    wait_for_media_operation(GlobalSystemMediaTransportControlsSessionManager::RequestAsync()?)
}

fn current_media_session() -> windows::core::Result<GlobalSystemMediaTransportControlsSession> {
    media_session_manager()?.GetCurrentSession()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaMetadata {
    title: String,
    artist: String,
    artwork_data: Option<String>,
}

fn read_media_artwork(
    properties: &GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> windows::core::Result<Option<String>> {
    let thumbnail = properties.Thumbnail()?;
    let stream = wait_for_media_operation(thumbnail.OpenReadAsync()?)?;
    let size = stream.Size()?;
    if size == 0 || size >= 10_000_000 {
        return Ok(None);
    }
    let reader = DataReader::CreateDataReader(&stream)?;
    let load = reader.LoadAsync(size as u32)?.cast::<IAsyncOperation<u32>>()?;
    let length = wait_for_media_operation(load)?;
    let mut bytes = vec![0; length as usize];
    reader.ReadBytes(&mut bytes)?;
    Ok(Some(STANDARD.encode(bytes)))
}

#[tauri::command]
async fn get_media_metadata() -> Result<Option<MediaMetadata>, String> {
    run_media_command("Failed to read the current media information", || {
        let session = match media_session_manager()?.GetCurrentSession() {
            // windows-rs wraps a successful null interface pointer in an empty error.
            Err(error) if error.code() == S_OK => return Ok(None),
            result => result?,
        };
        let properties = wait_for_media_operation(session.TryGetMediaPropertiesAsync()?)?;
        let title = properties.Title()?.to_string();
        let artist = properties.Artist()?.to_string();
        if title.is_empty() && artist.is_empty() {
            return Ok(None);
        }
        Ok(Some(MediaMetadata {
            title: if title.is_empty() { "Unknown".into() } else { title },
            artist,
            artwork_data: read_media_artwork(&properties).ok().flatten(),
        }))
    })
    .await
}

#[tauri::command]
async fn get_media_timeline() -> Result<MediaTimelineState, String> {
    run_media_command("Failed to read the media timeline", || {
        let session = current_media_session()?;
        let timeline = session.GetTimelineProperties()?;
        let playback_info = session.GetPlaybackInfo()?;
        let controls = playback_info.Controls()?;
        let playing = playback_info.PlaybackStatus()?
            == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
        let playback_rate = playback_info
            .PlaybackRate()
            .and_then(|rate| rate.Value())
            .unwrap_or(1.0);

        let start = timeline.StartTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let end = timeline.EndTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let minimum = timeline.MinSeekTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let maximum = timeline.MaxSeekTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let reported_position = timeline.Position()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let last_updated = timeline.LastUpdatedTime()?.UniversalTime as f64
            / MEDIA_TICKS_PER_SECOND
            - WINDOWS_TO_UNIX_EPOCH_SECONDS;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs_f64();
        let update_age = if last_updated > 0.0 {
            (now - last_updated).max(0.0)
        } else {
            0.0
        };
        let minimum = if minimum.is_finite() { minimum } else { start };
        let maximum = if maximum > minimum { maximum } else { end };

        let position = if playing {
            reported_position + update_age * playback_rate
        } else {
            reported_position
        };

        Ok(MediaTimelineState {
            position: position.clamp(minimum, maximum.max(minimum)),
            minimum,
            maximum,
            can_seek: controls.IsPlaybackPositionEnabled()? && maximum > minimum,
            playing,
            playback_rate,
        })
    })
    .await
}

#[tauri::command]
async fn seek_media_position(position_seconds: f64) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }
    if !position_seconds.is_finite() {
        return Err("The requested media position is invalid.".to_string());
    }

    let _control = MEDIA_CONTROL_LOCK.lock().await;
    run_media_command("Failed to seek the current media session", move || {
        if game_controls_disabled() {
            return Ok(());
        }
        let session = current_media_session()?;
        let timeline = session.GetTimelineProperties()?;
        let start = timeline.StartTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let end = timeline.EndTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let minimum = timeline.MinSeekTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let maximum = timeline.MaxSeekTime()?.Duration as f64 / MEDIA_TICKS_PER_SECOND;
        let minimum = if minimum.is_finite() { minimum } else { start };
        let maximum = if maximum > minimum { maximum } else { end };
        if maximum <= minimum {
            return Err(windows::core::Error::new(
                windows::core::HRESULT(0x80004005_u32 as i32),
                "The current media session does not expose a seekable timeline.",
            ));
        }
        let requested = position_seconds.clamp(minimum, maximum);
        if game_controls_disabled() {
            return Ok(());
        }
        let handled = wait_for_media_operation(
            session.TryChangePlaybackPositionAsync((requested * MEDIA_TICKS_PER_SECOND) as i64)?,
        )?;

        if handled {
            Ok(())
        } else {
            Err(windows::core::Error::new(
                windows::core::HRESULT(0x80004005_u32 as i32),
                "The current media session did not handle seeking.",
            ))
        }
    })
    .await
}

#[tauri::command]
fn get_system_volume() -> Result<SystemVolumeState, String> {
    with_default_audio_endpoint(|endpoint_volume| unsafe {
        Ok(SystemVolumeState {
            level: endpoint_volume.GetMasterVolumeLevelScalar()?,
            muted: endpoint_volume.GetMute()?.as_bool(),
        })
    })
    .map_err(|error| format!("Failed to get system volume: {error}"))
}

#[tauri::command]
fn set_system_volume(volume: f32) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }

    let volume = volume.clamp(0.0, 1.0);

    with_default_audio_endpoint(|endpoint_volume| unsafe {
        if game_controls_disabled() {
            return Ok(());
        }
        endpoint_volume.SetMasterVolumeLevelScalar(volume, std::ptr::null())?;
        if volume > 0.0 && endpoint_volume.GetMute()?.as_bool() && !game_controls_disabled() {
            endpoint_volume.SetMute(false, std::ptr::null())?;
        }
        Ok(())
    })
    .map_err(|error| format!("Failed to set system volume: {error}"))
}

#[tauri::command]
async fn press_media_toggle() -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }
    control_current_media_session(|session| session.TryTogglePlayPauseAsync()).await
}

#[tauri::command]
async fn press_media_next() -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }
    control_current_media_session(|session| session.TrySkipNextAsync()).await
}

#[tauri::command]
async fn press_media_previous() -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }
    control_current_media_session(|session| session.TrySkipPreviousAsync()).await
}

fn with_com_initialized<T>(
    operation: impl FnOnce() -> windows::core::Result<T>,
) -> windows::core::Result<T> {
    let com_initialization = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok();
    let should_uninitialize = com_initialization.is_ok();

    if let Err(error) = &com_initialization {
        if error.code() != RPC_E_CHANGED_MODE {
            return Err(error.clone());
        }
    }

    let result = operation();
    if should_uninitialize {
        unsafe { CoUninitialize() };
    }
    result
}

fn with_default_audio_endpoint<T>(
    operation: impl FnOnce(&IAudioEndpointVolume) -> windows::core::Result<T>,
) -> windows::core::Result<T> {
    with_com_initialized(|| unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
        let endpoint_volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)?;
        operation(&endpoint_volume)
    })
}

async fn control_current_media_session(
    operation: impl FnOnce(&GlobalSystemMediaTransportControlsSession) -> windows::core::Result<IAsyncOperation<bool>>
        + Send + 'static,
) -> Result<(), String> {
    let _control = MEDIA_CONTROL_LOCK.lock().await;
    run_media_command("Failed to control the current media session", move || {
        if game_controls_disabled() {
            return Ok(());
        }
        let session = current_media_session()?;
        if game_controls_disabled() {
            return Ok(());
        }
        let was_handled = wait_for_media_operation(operation(&session)?)?;

        if was_handled {
            Ok(())
        } else {
            Err(windows::core::Error::new(
                windows::core::HRESULT(0x80004005_u32 as i32),
                "The current media session did not handle the command.",
            ))
        }
    })
    .await
}

const MARGIN_HORIZONTAL: i32 = 5;
const MARGIN_BOTTOM: i32 = 5;
const MARGIN_TOP: i32 = 5;
const HEIGHT: i32 = 100;
const COLLAPSED_WIDTH: i32 = 80 + (MARGIN_HORIZONTAL * 2);

fn set_window_bounds(
    window: &tauri::WebviewWindow,
    target_position: PhysicalPosition<i32>,
    target_size: PhysicalSize<u32>,
) -> Result<(), String> {
    let native_handle = window.hwnd().map_err(|error| error.to_string())?.0 as isize;

    unsafe {
        SetWindowPos(
            HWND(native_handle),
            HWND_TOPMOST,
            target_position.x,
            target_position.y,
            target_size.width as i32,
            target_size.height as i32,
            SWP_NOACTIVATE,
        )
        .map_err(|error| error.to_string())
    }
}

fn ensure_window_topmost(window: &tauri::WebviewWindow) -> Result<(), String> {
    let native_handle = window.hwnd().map_err(|error| error.to_string())?.0 as isize;

    unsafe {
        SetWindowPos(
            HWND(native_handle),
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        )
        .map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn collapse_window(direction: String, app: tauri::AppHandle) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window was not found.".to_string())?;
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Current monitor was not found.".to_string())?;

    let new_size = PhysicalSize::new(COLLAPSED_WIDTH as u32, HEIGHT as u32);
    let mut new_pos = *monitor.position();

    match direction.as_str() {
        "left" => new_pos.x += MARGIN_HORIZONTAL,
        "right" => {
            new_pos.x += (monitor.size().width as i32) - COLLAPSED_WIDTH - MARGIN_HORIZONTAL;
        }
        _ => return Err(format!("Unknown collapse direction: {direction}")),
    }
    new_pos.y += (monitor.size().height as i32) - HEIGHT - MARGIN_BOTTOM;

    set_window_bounds(&window, new_pos, new_size)
}

#[tauri::command]
fn expand_window(app: tauri::AppHandle) -> Result<(), String> {
    if game_controls_disabled() {
        return Ok(());
    }

    set_bar_layout(&app, false, None)
}

#[tauri::command]
fn set_layout_editing(
    app: AppHandle,
    editing: bool,
    collapsed: Option<String>,
) -> Result<(), String> {
    if !editing {
        if let Some(window) = app.get_webview_window("main") {
            window
                .set_focusable(false)
                .map_err(|error| error.to_string())?;
        }
    }
    set_bar_layout(&app, editing, collapsed.as_deref())
}

#[tauri::command]
fn set_widget_editor(app: AppHandle, open: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Main window was not found.")?;
    if !open {
        return window
            .set_focusable(false)
            .map_err(|error| error.to_string());
    }
    if let Err(error) = window.set_focusable(true).and_then(|_| window.set_focus()) {
        let _ = window.set_focusable(false);
        return Err(error.to_string());
    }
    Ok(())
}

fn set_bar_layout(app: &AppHandle, editing: bool, collapsed: Option<&str>) -> Result<(), String> {
    set_bar_layout_with_extra_height(app, editing, collapsed, 0)
}

#[tauri::command]
fn set_layout_shortcut_height(app: AppHandle, extra_height: u32) -> Result<(), String> {
    if extra_height > 0 && game_controls_disabled() {
        return Err("Layout editing is unavailable in game mode.".into());
    }
    set_bar_layout_with_extra_height(&app, false, None, extra_height.min(256) as i32)
}

fn set_bar_layout_with_extra_height(
    app: &AppHandle,
    editing: bool,
    collapsed: Option<&str>,
    extra_height: i32,
) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window was not found.".to_string())?;
    let monitor = window
        .current_monitor()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "Current monitor was not found.".to_string())?;

    let full_width = (monitor.size().width as i32 - MARGIN_HORIZONTAL * 2).max(1);
    let height = if editing {
        (monitor.size().height as i32 - MARGIN_TOP - MARGIN_BOTTOM).max(1)
    } else {
        (HEIGHT + extra_height).min((monitor.size().height as i32 - MARGIN_BOTTOM).max(1))
    };
    let width = if !editing && matches!(collapsed, Some("left" | "right")) {
        COLLAPSED_WIDTH.min(full_width)
    } else {
        full_width
    };

    let mut new_pos = *monitor.position();
    new_pos.x += MARGIN_HORIZONTAL;
    if !editing && collapsed == Some("right") {
        new_pos.x += full_width - width;
    }
    new_pos.y += monitor.size().height as i32 - height - MARGIN_BOTTOM;

    set_window_bounds(
        &window,
        new_pos,
        PhysicalSize::new(width as u32, height as u32),
    )
}

fn game_title_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(directory.join("game-window-titles.txt"))
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum TitleMatch { Contains, Exact }

#[derive(PartialEq, Eq, serde::Deserialize, serde::Serialize)]
struct GameTitleRule {
    title: String,
    mode: TitleMatch,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfileGameRule {
    title: String,
    mode: TitleMatch,
    game_mode: bool,
}

static PROFILE_GAME_RULES: Mutex<Vec<ProfileGameRule>> = Mutex::new(Vec::new());

#[tauri::command]
fn set_game_profile_rules(mut rules: Vec<ProfileGameRule>) -> Result<(), String> {
    rules.retain_mut(|rule| {
        rule.title = rule.title.trim().to_lowercase();
        !rule.title.is_empty()
    });
    *PROFILE_GAME_RULES.lock().map_err(|error| error.to_string())? = rules;
    Ok(())
}

fn parse_game_title_rule(line: &str) -> GameTitleRule {
    let (mode, title) = match line.split_once('\t') {
        Some(("exact", title)) => (TitleMatch::Exact, title),
        Some(("contains", title)) => (TitleMatch::Contains, title),
        _ => (TitleMatch::Contains, line),
    };
    GameTitleRule { title: title.trim().to_string(), mode }
}

static GAME_TITLE_CONFIG_LOCK: Mutex<()> = Mutex::new(());

fn load_game_title_patterns(path: &std::path::Path) -> Result<Vec<GameTitleRule>, String> {
    let _guard = GAME_TITLE_CONFIG_LOCK.lock().map_err(|error| error.to_string())?;
    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(crate::i18n::format_error(
            ["Could not load the game settings: {}", "ゲーム設定を読み込めませんでした: {}", "无法读取游戏设置：{}"],
            error,
        )),
    };
    Ok(contents.lines().map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(parse_game_title_rule)
        .filter(|rule| !rule.title.is_empty())
        .collect())
}

#[tauri::command]
fn get_game_title_patterns(app: AppHandle) -> Result<Vec<GameTitleRule>, String> {
    load_game_title_patterns(&game_title_config_path(&app)?)
}

#[tauri::command]
fn save_game_title_patterns(app: AppHandle, patterns: Vec<GameTitleRule>) -> Result<(), String> {
    let mut normalized: Vec<GameTitleRule> = Vec::new();
    for pattern in patterns {
        let trimmed = pattern.title.trim();
        if trimmed.contains(['\r', '\n']) {
            return Err(crate::i18n::tr("Matching text cannot contain line breaks.", "判定文字列に改行は使用できません。", "匹配文本不能包含换行。").into());
        }
        if trimmed.is_empty() {
            continue;
        }
        if !normalized
            .iter()
            .any(|saved| saved.mode == pattern.mode && saved.title.to_lowercase() == trimmed.to_lowercase())
        {
            normalized.push(GameTitleRule { title: trimmed.to_string(), mode: pattern.mode });
        }
    }

    let contents = format!(
        "# One entry per line: contains or exact, a tab, then the window title.\r\n# A title on its own uses contains. Matching is case-insensitive.\r\n{}{}",
        normalized.iter().map(|rule| {
            let mode = match rule.mode { TitleMatch::Contains => "contains", TitleMatch::Exact => "exact" };
            format!("{mode}\t{}", rule.title)
        }).collect::<Vec<_>>().join("\r\n"),
        if normalized.is_empty() { "" } else { "\r\n" }
    );
    let _guard = GAME_TITLE_CONFIG_LOCK.lock().map_err(|error| error.to_string())?;
    let path = game_title_config_path(&app)?;
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    }
    fs::write(path, contents)
        .map_err(|error| crate::i18n::format_error(["Could not save the game settings: {}", "ゲーム設定を保存できませんでした: {}", "无法保存游戏设置：{}"], error))
}

unsafe extern "system" fn collect_visible_window(window: HWND, data: LPARAM) -> BOOL {
    if !IsWindowVisible(window).as_bool() {
        return BOOL(1);
    }

    let title = get_window_title(window);
    if !title.trim().is_empty() && title != "WinTouchBar" && title != "ゲームウィンドウ設定"
    {
        let titles = &mut *(data.0 as *mut Vec<String>);
        titles.push(title);
    }

    BOOL(1)
}

#[tauri::command]
fn list_visible_window_titles() -> Result<Vec<String>, String> {
    let mut titles: Vec<String> = Vec::new();
    unsafe {
        EnumWindows(
            Some(collect_visible_window),
            LPARAM((&mut titles as *mut Vec<String>) as isize),
        )
        .map_err(|error| crate::i18n::format_error(["Could not load the window list: {}", "ウィンドウ一覧を取得できませんでした: {}", "无法获取窗口列表：{}"], error))?;
    }

    titles.sort_by_key(|title| title.to_lowercase());
    titles.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    Ok(titles)
}

fn get_window_title(window: HWND) -> String {
    if window.0 == 0 {
        return String::new();
    }

    let length = unsafe { GetWindowTextLengthW(window) };
    if length <= 0 {
        return String::new();
    }

    let mut buffer = vec![0_u16; length as usize + 1];
    let written = unsafe { GetWindowTextW(window, &mut buffer) };
    if written <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buffer[..written as usize])
    }
}

fn is_game_title(title: &str, patterns: &[GameTitleRule]) -> bool {
    let normalized_title = title.trim().to_lowercase();
    patterns
        .iter()
        .any(|rule| {
            let title = rule.title.to_lowercase();
            match rule.mode {
                TitleMatch::Contains => normalized_title.contains(&title),
                TitleMatch::Exact => normalized_title == title,
            }
        })
}

fn matching_profile_game_mode(title: &str, rules: &[ProfileGameRule]) -> Option<bool> {
    let title = title.trim().to_lowercase();
    // Match the profile selector: exact rules take priority over the first partial match.
    let mut partial = None;
    for rule in rules {
        match rule.mode {
            TitleMatch::Exact if title == rule.title => return Some(rule.game_mode),
            TitleMatch::Contains if partial.is_none() && title.contains(&rule.title) => {
                partial = Some(rule.game_mode);
            }
            _ => {}
        }
    }
    partial
}

fn resolve_game_mode(title: &str, profile_rules: &[ProfileGameRule], game_patterns: &[GameTitleRule]) -> bool {
    matching_profile_game_mode(title, profile_rules)
        .unwrap_or_else(|| is_game_title(title, game_patterns))
}

fn start_foreground_monitor(app_handle: AppHandle) {
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));

        let config_path = game_title_config_path(&app_handle);
        let reload_patterns = || {
            let result = match &config_path {
                Ok(path) => load_game_title_patterns(path),
                Err(error) => Err(error.clone()),
            };
            result.ok()
        };
        let mut game_patterns = reload_patterns().unwrap_or_default();
        let mut last_config_reload = Instant::now();
        let mut last_title = String::new();
        let mut last_game_active = None;
        let mut last_foreground_window = HWND(0);

        match &config_path {
            Ok(path) => println!("Game title config: {}", path.display()),
            Err(error) => eprintln!("Failed to locate game title config: {error}"),
        }

        loop {
            if last_config_reload.elapsed() >= Duration::from_secs(2) {
                if let Some(patterns) = reload_patterns() {
                    game_patterns = patterns;
                }
                last_config_reload = Instant::now();
            }

            let foreground_window = unsafe { GetForegroundWindow() };
            if foreground_window != last_foreground_window {
                last_foreground_window = foreground_window;
                if let Some(window) = app_handle.get_webview_window("main") {
                    if let Err(error) = ensure_window_topmost(&window) {
                        eprintln!("Failed to restore always-on-top state: {error}");
                    }
                }
            }

            let title = get_window_title(foreground_window);
            let game_active = {
                let rules = PROFILE_GAME_RULES.lock().ok();
                let profile_rules = rules.as_deref().map(Vec::as_slice).unwrap_or_default();
                resolve_game_mode(&title, profile_rules, &game_patterns)
            };
            GAME_MODE_ACTIVE.store(game_active, Ordering::Release);
            GAME_MODE_KNOWN.store(true, Ordering::Release);
            if game_active {
                if let Ok(mut saved_position) = SAVED_CURSOR_POSITION.lock() {
                    saved_position.take();
                }
            }
            if Some(game_active) != last_game_active {
                last_game_active = Some(game_active);
                let _ = app_handle.emit("game-mode-changed", game_active);
            }

            if title != last_title {
                last_title = title;
                if let Ok(mut title) = FOREGROUND_TITLE.lock() {
                    title.clone_from(&last_title);
                }
                let _ = app_handle.emit("foreground-title-changed", &last_title);
            }

            thread::sleep(Duration::from_millis(100));
        }
    });
}

#[cfg(test)]
mod game_detection_tests {
    use super::{is_game_title, matching_profile_game_mode, parse_game_title_rule, point_is_inside_rect,
        resolve_game_mode, GameTitleRule, ProfileGameRule, TitleMatch};
    use windows::Win32::Foundation::RECT;

    fn patterns() -> Vec<GameTitleRule> {
        ["demo game", "sample racing"]
            .into_iter()
            .map(parse_game_title_rule)
            .collect()
    }

    #[test]
    fn game_mode_follows_the_matching_profile() {
        let rules = [
            ProfileGameRule { title: "sample".into(), mode: TitleMatch::Contains, game_mode: true },
            ProfileGameRule { title: "sample settings".into(), mode: TitleMatch::Exact, game_mode: false },
            ProfileGameRule { title: "sample replay".into(), mode: TitleMatch::Contains, game_mode: false },
        ];
        assert_eq!(matching_profile_game_mode(" Sample Match ", &rules), Some(true));
        assert_eq!(matching_profile_game_mode("Sample Replay", &rules), Some(true));
        assert_eq!(matching_profile_game_mode("SAMPLE SETTINGS", &rules), Some(false));
        assert_eq!(matching_profile_game_mode("Unrelated", &rules), None);
    }

    #[test]
    fn game_settings_are_empty_until_an_app_data_file_exists() {
        use super::load_game_title_patterns;
        use std::{fs, time::{SystemTime, UNIX_EPOCH}};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("wintouchbar-game-config-{}-{nonce}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let target = root.join("game-window-titles.txt");
        assert!(load_game_title_patterns(&target).unwrap().is_empty());
        assert!(!target.exists());

        fs::write(&target, "exact\tDemo Game\r\n").unwrap();
        let rules = load_game_title_patterns(&target).unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].title, "Demo Game");
        assert!(rules[0].mode == TitleMatch::Exact);
        fs::remove_file(target).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn legacy_rules_remain_partial_and_explicit_exact_rules_match_the_whole_title() {
        assert!(is_game_title("Demo Game - Match", &[parse_game_title_rule("Demo Game")]));
        let exact = [parse_game_title_rule("exact\tDemo Game")];
        assert!(is_game_title("DEMO GAME", &exact));
        assert!(!is_game_title("Demo Game - Match", &exact));
        assert!(is_game_title("Demo Game - Match", &[parse_game_title_rule("contains\tDemo Game")]));
    }

    #[test]
    fn matches_configured_game_titles_case_insensitively() {
        let patterns = patterns();
        assert!(is_game_title("Demo Game", &patterns));
        assert!(is_game_title("SAMPLE RACING", &patterns));
    }

    #[test]
    fn ignores_unconfigured_titles() {
        assert!(!is_game_title("Visual Studio Code", &patterns()));
    }

    #[test]
    fn falls_back_to_game_titles_only_when_no_profile_matches() {
        let games = [parse_game_title_rule("Demo Game")];
        let profiles = [
            ProfileGameRule { title: "browser".into(), mode: TitleMatch::Contains, game_mode: false },
            ProfileGameRule { title: "simulator".into(), mode: TitleMatch::Exact, game_mode: true },
        ];
        assert!(!resolve_game_mode("Demo Game - Browser", &profiles, &games));
        assert!(resolve_game_mode("Demo Game - Browser", &[], &games));
        assert!(resolve_game_mode("Demo Game", &profiles, &games));
        assert!(resolve_game_mode("Simulator", &profiles, &games));
        assert!(!resolve_game_mode("Unrelated", &profiles, &games));
    }

    #[test]
    fn identifies_points_inside_window_bounds() {
        let rect = RECT {
            left: 100,
            top: 200,
            right: 500,
            bottom: 300,
        };
        assert!(point_is_inside_rect((100, 200), &rect));
        assert!(point_is_inside_rect((499, 299), &rect));
        assert!(!point_is_inside_rect((500, 299), &rect));
        assert!(!point_is_inside_rect((99, 200), &rect));
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_app, _argv, _cwd| {}))
        .plugin(tauri_plugin_media::init())
        .setup(|app| {
            let profile_settings_i = MenuItem::with_id(
                app,
                "profile-settings",
                i18n::message(i18n::PROFILES),
                true,
                None::<&str>,
            )?;
            let quit_i = MenuItem::with_id(app, "quit", i18n::message(i18n::QUIT), true, None::<&str>)?;
            let layout_i = MenuItem::with_id(
                app,
                "edit-layout",
                i18n::message(i18n::LAYOUT),
                true,
                None::<&str>,
            )?;
            let settings_i = MenuItem::with_id(app, "app-settings", i18n::message(i18n::SETTINGS), true, None::<&str>)?;
            let menu =
                Menu::with_items(app, &[&layout_i, &profile_settings_i, &settings_i, &quit_i])?;
            let mut tray_png = png::Decoder::new(include_bytes!("../icons/tray.png").as_slice())
                .read_info()?;
            let mut tray_pixels = vec![0; tray_png.output_buffer_size()];
            let tray_frame = tray_png.next_frame(&mut tray_pixels)?;
            let tray_icon =
                tauri::image::Image::new_owned(tray_pixels, tray_frame.width, tray_frame.height);
            let _tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "edit-layout" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.emit("edit-layout", ());
                        }
                    }
                    "profile-settings" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.emit("open-profile-settings", ());
                        }
                    }
                    "app-settings" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = app_settings::open(&app) {
                                eprintln!("Failed to open settings: {error}");
                            }
                        });
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .icon(tray_icon)
                .build(app)?;
            app.manage(i18n::TrayLabels {
                layout: layout_i,
                profiles: profile_settings_i,
                settings: settings_i,
                quit: quit_i,
            });

            let main_window = app.get_webview_window("main").unwrap();

            if let Ok(monitors) = app.available_monitors() {
                let target_position = find_target_monitor_position();
                let target_monitor = target_position
                    .and_then(|position| {
                        monitors
                            .iter()
                            .find(|monitor| monitor.position() == &position)
                    })
                    .or_else(|| {
                        // Resolution is a fallback for systems where Windows does not
                        // expose the monitor's friendly product name.
                        monitors.iter().find(|monitor| {
                            monitor.size().width == TARGET_MONITOR_WIDTH
                                && monitor.size().height == TARGET_MONITOR_HEIGHT
                        })
                    })
                    .or_else(|| monitors.first());

                if let Some(monitor) = target_monitor {
                    println!(
                        "Using monitor {} at ({}, {}), {}x{}",
                        monitor.name().map_or("unknown", String::as_str),
                        monitor.position().x,
                        monitor.position().y,
                        monitor.size().width,
                        monitor.size().height
                    );
                    let initial_size = PhysicalSize::new(
                        monitor.size().width - (MARGIN_HORIZONTAL * 2) as u32,
                        HEIGHT as u32,
                    );
                    let initial_position = PhysicalPosition::new(
                        monitor.position().x + MARGIN_HORIZONTAL,
                        monitor.position().y + monitor.size().height as i32
                            - HEIGHT
                            - MARGIN_BOTTOM,
                    );
                    // Move onto the target monitor first so Windows applies that
                    // monitor's DPI before calculating the final physical size.
                    main_window.set_position(*monitor.position())?;
                    main_window.set_size(initial_size)?;
                    main_window.set_position(initial_position)?;
                } else {
                    eprintln!("No monitor was found.");
                }
            }

            main_window.set_always_on_top(true)?;
            main_window.show()?;
            ensure_window_topmost(&main_window).map_err(std::io::Error::other)?;

            start_foreground_monitor(app.handle().clone());
            if let Err(error) = move_window::start_status_notifications(app.handle().clone()) {
                eprintln!("Failed to register window move notifications: {error}");
            }
            start_cursor_position_tracker(app.handle().clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            local_plugins::list_local_plugins,
            local_plugins::install_local_plugin,
            plugin_text_input::capture_plugin_text_target,
            plugin_text_input::insert_plugin_text,
            system_usage::get_system_usage,
            system_usage::list_usage_gpus,
            game_telemetry::get_game_telemetry,
            widget_icons::get_keyboard_icon,
            widget_icons::pick_widget_icon,
            widget_icons::pick_application,
            widget_icons::open_application,
            widget_icons::open_website,
            get_game_mode,
            set_game_profile_rules,
            get_foreground_title,
            text_input_focus::get_text_input_state,
            press_hotkey_sequence,
            press_media_toggle,
            press_media_next,
            press_media_previous,
            collapse_window,
            expand_window,
            set_layout_editing,
            set_layout_shortcut_height,
            set_widget_editor,
            i18n::set_ui_locale,
            clock::get_clock_display,
            app_settings::get_startup_state,
            app_settings::set_startup_enabled,
            get_system_volume,
            set_system_volume,
            get_media_timeline,
            get_media_metadata,
            seek_media_position,
            begin_touch_interaction,
            end_touch_interaction,
            get_game_title_patterns,
            save_game_title_patterns,
            list_visible_window_titles,
            running_apps::list_running_apps,
            running_apps::get_running_app_icons,
            running_apps::toggle_running_app_window,
            move_window::get_move_window_status,
            move_window::toggle_foreground_window_placement,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                move_window::stop_status_notifications();
            }
        });
}
