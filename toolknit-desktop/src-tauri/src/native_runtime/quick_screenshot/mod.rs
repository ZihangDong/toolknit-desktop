use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
mod capture;
pub(super) mod diagnostics;
mod feedback;
mod history_actions;
mod history_menu;
#[cfg(test)]
mod latency_tests;
#[cfg(all(test, windows))]
mod native_ocr_tests;
#[cfg(all(test, windows))]
mod native_startup_tests;
#[cfg(test)]
mod ocr;
mod startup;
mod viewer_layout;
mod window_visibility;

const MAX_PIXELS: u64 = 32_000_000;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const HISTORY_BYTES: usize = 64 * 1024 * 1024;
const CAPTURE_LABEL: &str = "screenshot-capture";
const HISTORY_LABEL: &str = "screenshot-history";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}
#[derive(Clone, Serialize)]
pub(crate) struct Desktop {
    bounds: Rect,
    windows: Vec<Rect>,
    monitors: Vec<Rect>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Preferences {
    shortcut: Option<String>,
    history: bool,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            shortcut: Some("Alt+Q".into()),
            history: false,
        }
    }
}
#[derive(Clone)]
struct Shot {
    id: u64,
    operation_id: Option<String>,
    png: Arc<Vec<u8>>,
    width: u32,
    height: u32,
    time: u64,
}
struct Session {
    id: u64,
    operation_id: Option<String>,
    desktop: Desktop,
    png: Arc<Vec<u8>>,
    restore: Vec<HiddenWindow>,
    _auxiliary: Option<crate::platform::auxiliary_windows::Suspension>,
    ready: bool,
    trace: startup::Trace,
    region_picker: Option<tokio::sync::oneshot::Sender<super::screen_recording::Region>>,
}
#[derive(Default)]
pub(crate) struct ScreenshotState {
    inner: Mutex<Inner>,
    starting: AtomicBool,
    ending: AtomicBool,
    capture_worker: Arc<AtomicBool>,
    sequence: AtomicU64,
    work: AtomicBool,
    capture_transition: tokio::sync::Mutex<()>,
    capture_prepared: AtomicBool,
    history_hidden: AtomicBool,
    history_adjusting: AtomicBool,
    history_reduced_motion: AtomicBool,
    history_drag_revision: AtomicU64,
    history_transition: tokio::sync::Mutex<()>,
    menu_transition: tokio::sync::Mutex<()>,
    feedback_pending: Mutex<Option<feedback::Pending>>,
    feedback_revision: AtomicU64,
    feedback_timer: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}
#[derive(Default)]
struct Inner {
    session: Option<Session>,
    viewers: HashMap<String, Shot>,
    context: serde_json::Value,
    history_anchor: Option<Rect>,
    history_expanded: bool,
    history_bounds: Option<Rect>,
    history_menu: Option<history_menu::MenuSession>,
    registered: Option<String>,
    shortcut_error: Option<String>,
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
fn preferences_path() -> Result<std::path::PathBuf, String> {
    Ok(toolknit_app_data_dir()?.join("quick-screenshot.json"))
}
fn preferences() -> Preferences {
    preferences_path()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
fn store_preferences(p: &Preferences) -> Result<(), String> {
    let path = preferences_path()?;
    std::fs::create_dir_all(path.parent().ok_or("screenshot:storage-failed")?)
        .map_err(|_| "screenshot:storage-failed")?;
    std::fs::write(
        path,
        serde_json::to_vec(p).map_err(|_| "screenshot:storage-failed")?,
    )
    .map_err(|_| "screenshot:storage-failed".into())
}

fn copy_image(app: &tauri::AppHandle, png: Vec<u8>, width: u32, height: u32) -> Result<(), String> {
    #[cfg(all(test, windows))]
    if let Some(fixture) = app.try_state::<native_startup_tests::Fixture>() {
        if fixture.isolate_clipboard.load(Ordering::Acquire) {
            fixture.clipboard_writes.fetch_add(1, Ordering::SeqCst);
            return Ok(());
        }
    }
    let _ = app;
    crate::clipboard_history::copy_screenshot_image(png, width, height)
}
fn check_pixels(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        Err("screenshot:image-too-large".into())
    } else {
        Ok(())
    }
}
fn image_dimensions(bytes: &[u8]) -> Result<(u32, u32), String> {
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| "screenshot:invalid-image")?;
    let dimensions = reader
        .into_dimensions()
        .map_err(|_| "screenshot:invalid-image")?;
    check_pixels(dimensions.0, dimensions.1)?;
    Ok(dimensions)
}
fn decode(bytes: &[u8]) -> Result<image::DynamicImage, String> {
    if bytes.len() > MAX_BYTES {
        return Err("screenshot:image-too-large".into());
    }
    image_dimensions(bytes)?;
    image::load_from_memory(bytes).map_err(|_| "screenshot:invalid-image".into())
}
fn png_from_data(value: &serde_json::Value) -> Result<Vec<u8>, String> {
    let data = value.as_str().ok_or("screenshot:invalid-image")?;
    if data.len() > MAX_BYTES * 4 / 3 + 128 {
        return Err("screenshot:image-too-large".into());
    }
    let encoded = data
        .strip_prefix("data:image/png;base64,")
        .ok_or("screenshot:invalid-image")?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "screenshot:invalid-image")?;
    if bytes.len() > MAX_BYTES || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("screenshot:invalid-image".into());
    }
    image_dimensions(&bytes)?;
    Ok(bytes)
}
fn shot_json(shot: &Shot, full: bool) -> serde_json::Value {
    let mut value =
        serde_json::json!({"id":shot.id,"width":shot.width,"height":shot.height,"time":shot.time});
    if full {
        value["image"] = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(shot.png.as_slice())
        )
        .into();
    }
    value
}
fn window_builder<'a>(
    app: &'a tauri::AppHandle,
    label: &str,
    role: &str,
) -> Result<WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|_| "screenshot:window-failed")?
        // Each data directory starts another WebView2 browser process group.
        // Screenshot roles use the same origin and keep their state in Rust.
        .join("screenshot-webview");
    let builder = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::App(format!("screenshot.html?role={role}").into()),
    )
    .title("ToolKnit Screenshot")
    .decorations(false)
    .visible(false)
    .devtools(false)
    .data_directory(directory);
    #[cfg(windows)]
    let builder = crate::platform::auxiliary_windows::match_shared_webview_profile(app, builder);
    Ok(builder)
}

fn validate_shortcut(value: &str) -> Result<Shortcut, String> {
    use tauri_plugin_global_shortcut::Modifiers;
    let shortcut: Shortcut = value.parse().map_err(|_| "screenshot:shortcut-invalid")?;
    if !shortcut
        .mods
        .intersects(Modifiers::ALT | Modifiers::CONTROL | Modifiers::SUPER)
    {
        return Err("screenshot:shortcut-invalid".into());
    }
    Ok(shortcut)
}

// History visibility is independent of the screenshot hotkey. Only an actual
// hotkey edit (or an explicit Save/Retry) may attempt global registration.
fn apply_shortcut_preference(
    old: &Preferences,
    next: &Preferences,
    retry: bool,
    register: impl FnOnce(Option<&str>) -> Result<(), String>,
) -> Result<bool, String> {
    if old.shortcut == next.shortcut && !retry {
        return Ok(false);
    }
    if let Some(shortcut) = &next.shortcut {
        if shortcut.len() > 64 {
            return Err("screenshot:shortcut-invalid".into());
        }
    }
    register(next.shortcut.as_deref())?;
    Ok(true)
}

fn preference_status(preferences: &Preferences, inner: &Inner) -> serde_json::Value {
    serde_json::json!({
        "shortcut": preferences.shortcut, "history": preferences.history,
        "registered": inner.registered, "error": inner.shortcut_error
    })
}
pub(crate) fn register_shortcut(app: &tauri::AppHandle, value: Option<&str>) -> Result<(), String> {
    let state = app.state::<ScreenshotState>();
    let previous = lock(&state.inner).registered.clone();
    if previous.as_deref() == value {
        return Ok(());
    }
    if let Some(value) = value {
        if let Ok(key) = value.parse::<Shortcut>() {
            super::shortcuts::require_registrable(key)?;
        }
        validate_shortcut(value)?;
        if app.global_shortcut().is_registered(value) {
            return Err("screenshot:shortcut-conflict".into());
        }
        app.global_shortcut()
            .on_shortcut(value, |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = begin(&app).await {
                            if let Some(main) = app.get_webview_window("main") {
                                let _ = main.emit("screenshot-error", error);
                            }
                        }
                    });
                }
            })
            .map_err(|_| "screenshot:shortcut-conflict")?;
    }
    if let Some(old) = previous.as_deref() {
        if app.global_shortcut().unregister(old).is_err() {
            if let Some(new) = value {
                let _ = app.global_shortcut().unregister(new);
            }
            return Err("screenshot:shortcut-failed".into());
        }
    }
    let mut inner = lock(&state.inner);
    inner.registered = value.map(str::to_string);
    inner.shortcut_error = None;
    Ok(())
}

fn save_shortcut(
    app: &tauri::AppHandle,
    shortcut: Option<String>,
) -> Result<serde_json::Value, String> {
    let old = preferences();
    let mut next = old.clone();
    next.shortcut = shortcut;
    if let Some(key) = next.shortcut.as_deref() {
        super::shortcuts::validate(key)?;
    }
    let enabled = super::shortcuts::is_global(super::shortcuts::Action::Screenshot);
    let registration = if enabled {
        register_shortcut(app, next.shortcut.as_deref())
    } else {
        Ok(())
    };
    let warning = match registration {
        Err(error)
            if matches!(
                error.as_str(),
                "screenshot:shortcut-conflict" | "shortcut:in-use" | "shortcut:input-method"
            ) =>
        {
            register_shortcut(app, None)?;
            Some(error)
        }
        other => {
            other?;
            None
        }
    };
    if let Err(error) = store_preferences(&next) {
        if enabled {
            let _ = register_shortcut(app, old.shortcut.as_deref());
        }
        return Err(error);
    }
    let state = app.state::<ScreenshotState>();
    lock(&state.inner).shortcut_error = warning;
    let _ = app.emit_to("main", "screenshot-preferences-changed", ());
    super::shortcuts::notify(app);
    let result = preference_status(&next, &lock(&state.inner));
    Ok(result)
}
pub(crate) fn initialize(app: &tauri::AppHandle) {
    if let Err(e) = apply_shortcut_scope(
        app,
        super::shortcuts::is_global(super::shortcuts::Action::Screenshot),
    ) {
        lock(&app.state::<ScreenshotState>().inner).shortcut_error = Some(e);
    }
    // The main renderer supplies theme/language context before restoring the shelf.
}
pub(crate) fn apply_shortcut_scope(app: &tauri::AppHandle, global: bool) -> Result<(), String> {
    let config = preferences();
    register_shortcut(app, config.shortcut.as_deref().filter(|_| global))?;
    lock(&app.state::<ScreenshotState>().inner).shortcut_error = None;
    Ok(())
}
pub(crate) async fn begin(app: &tauri::AppHandle) -> Result<(), String> {
    start_capture(app, None).await
}

use super::core_runtime::capture_diagnostics as operation;

async fn start_capture(app: &tauri::AppHandle, id: Option<&str>) -> Result<(), String> {
    let id = operation::operation(id);
    operation::scope(id.clone(), async {
        let source = app
            .available_monitors()
            .ok()
            .filter(|monitors| !monitors.is_empty())
            .map(|_| ())
            .ok_or("screenshot:capture-failed");
        let check = operation::check("screenshot", "source", "TK-SHOT-001", source, true);
        let result = match check.error {
            Some(error) => Err(error.into()),
            None => begin_capture(app, None).await,
        };
        if let Err(error) = &result {
            if error != "screenshot:busy" {
                let category = if error == "screenshot:window-failed" {
                    "TK-SHOT-002"
                } else {
                    "TK-SHOT-001"
                };
                operation::failure(category, "capture-start", error);
                diagnostics::notify_main(app, id.as_deref(), error);
            }
        }
        result
    })
    .await
}

pub(super) fn capture_active(app: &tauri::AppHandle) -> bool {
    app.try_state::<ScreenshotState>().is_some_and(|state| {
        state.starting.load(Ordering::Acquire)
            || state.ending.load(Ordering::Acquire)
            || lock(&state.inner).session.is_some()
    })
}

pub(super) fn auxiliary_language(app: &tauri::AppHandle) -> &'static str {
    app.try_state::<ScreenshotState>()
        .and_then(|state| {
            let inner = lock(&state.inner);
            match inner.context["lang"].as_str() {
                Some("en") => Some("en"),
                Some("zh") => Some("zh"),
                _ => None,
            }
        })
        .unwrap_or("zh")
}

pub(super) async fn pick_recording_region(
    app: &tauri::AppHandle,
) -> Result<Option<super::screen_recording::Region>, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    begin_capture(app, Some(send)).await?;
    Ok(receive.await.ok())
}

async fn begin_capture(
    app: &tauri::AppHandle,
    region_picker: Option<tokio::sync::oneshot::Sender<super::screen_recording::Region>>,
) -> Result<(), String> {
    let choosing_region = region_picker.is_some();
    let mut trace = startup::Trace::new();
    let state = app.state::<ScreenshotState>();
    let Some(_starting) = startup::FlagGuard::acquire(&state.starting) else {
        return if choosing_region {
            Err("screenshot:busy".into())
        } else {
            Ok(())
        };
    };
    let operation_id = operation::current();
    async {
        // Finish hiding the previous surface before taking the next desktop
        // frame. Otherwise a fast reopen can capture or hide the newer session.
        tokio::time::timeout(std::time::Duration::from_millis(1500), async {
            while state.ending.load(Ordering::Acquire) {
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
        })
        .await
        .map_err(|_| {
            diagnostics::warn("TK-SHOT-002", "previous-session-timeout", "timeout");
            "screenshot:window-failed"
        })?;
        let active = {
            lock(&state.inner)
                .session
                .as_ref()
                .map(|session| session.ready)
        };
        if let Some(ready) = active {
            if choosing_region {
                return Err("screenshot:busy".into());
            }
            if ready {
                if let Some(window) = app.get_webview_window(CAPTURE_LABEL) {
                    if startup::is_visible(&window) {
                        let _ = window.set_focus();
                    }
                }
            }
            return Ok(());
        }
        let had_surfaces = app
            .webview_windows()
            .values()
            .any(|window| window.label() != "main" && startup::is_visible(window));
        feedback::dismiss(app).await?;
        history_menu::dismiss(app, false);
        let mut restore = hide_for_capture(app).await.inspect_err(|error| {
            diagnostics::warn("TK-SHOT-002", "hide-before-capture", error);
        })?;
        trace.mark("hidden");
        startup::settle_desktop(restore.changed || had_surfaces).await;
        trace.mark("settled");
        let (mut desktop, png) =
            startup::capture_with_timeout(app, std::time::Duration::from_secs(6)).await?;
        trace.mark("captured");
        operation::stage("screenshot", "capture", "ok");
        if png.len() > MAX_BYTES {
            return Err("screenshot:image-too-large".into());
        }
        desktop.monitors = app
            .available_monitors()
            .map_err(|_| "screenshot:window-failed")?
            .iter()
            .map(|m| {
                let area = m.work_area();
                Rect {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width,
                    height: area.size.height,
                }
            })
            .collect();
        let bounds = desktop.bounds.clone();
        startup::ensure_window(app, startup::CaptureWindowUse::Capture).await?;
        let window = app
            .get_webview_window(CAPTURE_LABEL)
            .ok_or("screenshot:window-failed")?;
        window
            .set_position(Position::Physical(PhysicalPosition::new(
                bounds.x, bounds.y,
            )))
            .map_err(|error| {
                diagnostics::warn("TK-SHOT-002", "capture-window-position", error);
                "screenshot:window-failed"
            })?;
        window
            .set_size(Size::Physical(PhysicalSize::new(
                bounds.width,
                bounds.height,
            )))
            .map_err(|error| {
                diagnostics::warn("TK-SHOT-002", "capture-window-size", error);
                "screenshot:window-failed"
            })?;
        trace.mark("window");
        let session = state.sequence.fetch_add(1, Ordering::SeqCst) + 1;
        lock(&state.inner).session = Some(Session {
            id: session,
            operation_id: operation_id.clone(),
            desktop,
            png: Arc::new(png),
            restore: std::mem::take(&mut restore.labels),
            _auxiliary: restore.auxiliary.take(),
            ready: false,
            trace,
            region_picker,
        });
        let opened = window
            .emit("screenshot-opened", session)
            .map_err(|_| "screenshot:window-failed".to_string());
        if opened.is_err() {
            finish(app);
        } else {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                let expired = lock(&app.state::<ScreenshotState>().inner)
                    .session
                    .as_ref()
                    .is_some_and(|s| s.id == session && !s.ready);
                if expired {
                    operation::worker(operation_id.clone(), || {
                        operation::failure("TK-SHOT-002", "editor-ready-timeout", "timeout")
                    });
                    finish_session(&app, Some(session));
                    if let Some(main) = app.get_webview_window("main") {
                        let _ = main.emit("screenshot-error", "screenshot:window-failed");
                    }
                    diagnostics::notify_main(
                        &app,
                        operation_id.as_deref(),
                        "screenshot:window-failed",
                    );
                }
            });
        }
        opened
    }
    .await
}
pub(crate) fn finish(app: &tauri::AppHandle) {
    finish_session(app, None);
}
fn finish_session(app: &tauri::AppHandle, expected: Option<u64>) {
    finish_capture(app, expected, None);
}

fn finish_capture(
    app: &tauri::AppHandle,
    expected: Option<u64>,
    region: Option<super::screen_recording::Region>,
) {
    let state = app.state::<ScreenshotState>();
    let (_ending, previous) = {
        let mut inner = lock(&state.inner);
        if expected.is_some_and(|id| {
            !inner
                .session
                .as_ref()
                .is_some_and(|session| session.id == id)
        }) {
            return;
        }
        // A stale timeout must never occupy the exit gate and drop the active
        // session's cancel request while waiting for this state lock.
        let Some(ending) = startup::FlagGuard::acquire(&state.ending) else {
            return;
        };
        (ending, inner.session.take())
    };
    super::local_ocr::cancel_owner(app, CAPTURE_LABEL);
    if let Some(window) = app.get_webview_window(CAPTURE_LABEL) {
        let _ = window.emit(
            "screenshot-ended",
            previous.as_ref().map(|session| session.id),
        );
        let _ = window.hide();
    }
    if let Some(session) = previous {
        operation::worker(session.operation_id.clone(), || {
            operation::stage("screenshot", "editor-closed", "ok")
        });
        for hidden in session.restore {
            if hidden.label == HISTORY_LABEL && !history_actions::allowed(app) {
                continue;
            }
            if let Some(window) = app.get_webview_window(&hidden.label) {
                let _ = show_without_activation(&window, hidden.minimized);
            }
        }
        if let (Some(send), Some(region)) = (session.region_picker, region) {
            let _ = send.send(region);
        }
    }
}
struct RestoreWindows {
    app: tauri::AppHandle,
    labels: Vec<HiddenWindow>,
    auxiliary: Option<crate::platform::auxiliary_windows::Suspension>,
    changed: bool,
}
struct HiddenWindow {
    label: String,
    minimized: bool,
}
async fn hide_for_capture(app: &tauri::AppHandle) -> Result<RestoreWindows, String> {
    let mut restore = RestoreWindows {
        app: app.clone(),
        labels: Vec::new(),
        auxiliary: Some(crate::platform::auxiliary_windows::Suspension::begin(app)),
        changed: false,
    };
    for (label, window) in app.webview_windows() {
        // The main workbench is part of the user's desktop, not capture UI.
        // Never hide or restore it: doing so delays capture and can flash it.
        if label == "main" {
            continue;
        }
        if restore
            .auxiliary
            .as_ref()
            .is_some_and(|group| group.owns(&label))
        {
            // Native no-activation show may differ from the framework cache.
            restore.changed |= startup::is_visible(&window);
            window_visibility::hide(&window).await?;
        } else if (label.starts_with("screenshot-") || label == "color-picker-overlay")
            && window.is_visible().unwrap_or(false)
        {
            let minimized = window
                .is_minimized()
                .map_err(|_| "screenshot:window-failed")?;
            window_visibility::hide(&window).await?;
            restore.labels.push(HiddenWindow { label, minimized });
            restore.changed |= !minimized;
        }
    }
    Ok(restore)
}
// Exercise the production visibility guard without capturing private desktop
// pixels, registering shortcuts, or opening a full-screen capture surface.
#[cfg(test)]
pub(crate) async fn test_capture_visibility(app: &tauri::AppHandle) -> Result<impl Drop, String> {
    hide_for_capture(app).await
}
fn show_without_activation(window: &tauri::WebviewWindow, minimized: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{
                SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
                SWP_SHOWWINDOW, SW_SHOWMINNOACTIVE,
            },
        };
        let handle = window.hwnd().map_err(|_| "screenshot:window-failed")?.0 as isize;
        let window_label = window.label().to_string();
        let app_handle = window.app_handle().clone();
        window
            .run_on_main_thread(move || {
                // Restore visibility without taking foreground focus or raising the main window.
                unsafe {
                    if window_label == HISTORY_LABEL && !history_actions::allowed(&app_handle) {
                        return;
                    }
                    if minimized {
                        let _ = ShowWindow(HWND(handle), SW_SHOWMINNOACTIVE);
                    } else {
                        let _ = SetWindowPos(
                            HWND(handle),
                            HWND::default(),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOACTIVATE
                                | SWP_NOZORDER
                                | SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_SHOWWINDOW,
                        );
                    }
                }
            })
            .map_err(|_| "screenshot:window-failed".into())
    }
    #[cfg(not(windows))]
    {
        window
            .show()
            .and_then(|_| if minimized { window.minimize() } else { Ok(()) })
            .map_err(|_| "screenshot:window-failed".into())
    }
}
impl Drop for RestoreWindows {
    fn drop(&mut self) {
        for hidden in &self.labels {
            if hidden.label == HISTORY_LABEL && !history_actions::allowed(&self.app) {
                continue;
            }
            if let Some(w) = self.app.get_webview_window(&hidden.label) {
                let _ = show_without_activation(&w, hidden.minimized);
            }
        }
    }
}
pub(crate) fn open_clipboard_image(app: &tauri::AppHandle, png: Vec<u8>) -> Result<(), String> {
    let (width, height) = image_dimensions(&png)?;
    decode(&png)?;
    let state = app.state::<ScreenshotState>();
    let shot = Shot {
        id: state.sequence.fetch_add(1, Ordering::SeqCst) + 1,
        operation_id: operation::operation(None),
        png: Arc::new(png),
        width,
        height,
        time: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    };
    open_viewer(app, shot)
}
fn open_viewer(app: &tauri::AppHandle, shot: Shot) -> Result<(), String> {
    let label = format!("screenshot-viewer-{}", shot.id);
    if let Some(w) = app.get_webview_window(&label) {
        w.show().map_err(|_| "screenshot:window-failed")?;
        let _ = w.set_focus();
        return Ok(());
    }
    let cursor = app
        .cursor_position()
        .map_err(|_| "screenshot:window-failed")?;
    let (work, scale) = monitor_for(app, cursor.x, cursor.y)?;
    let (width, height) =
        viewer_layout::size((shot.width, shot.height), (work.width, work.height), scale);
    let state = app.state::<ScreenshotState>();
    {
        let mut inner = lock(&state.inner);
        if inner.viewers.len() >= 8
            || inner.viewers.values().map(|s| s.png.len()).sum::<usize>() + shot.png.len()
                > HISTORY_BYTES
        {
            return Err("screenshot:viewer-limit".into());
        }
        inner.viewers.insert(label.clone(), shot);
    }
    let created = window_builder(app, &label, "viewer").and_then(|b| {
        b.inner_size(width, height)
            .min_inner_size(320.0_f64.min(width), 220.0_f64.min(height))
            .always_on_top(true)
            .build()
            .map_err(|_| "screenshot:window-failed".into())
    });
    match created {
        Ok(w) => {
            let _ = w.set_position(Position::Physical(PhysicalPosition::new(
                work.x + ((work.width as f64 - width * scale) / 2.0).round() as i32,
                work.y + ((work.height as f64 - height * scale) / 2.0).round() as i32,
            )));
            let _ = w.show();
            let _ = w.set_focus();
            Ok(())
        }
        Err(e) => {
            lock(&state.inner).viewers.remove(&label);
            Err(e)
        }
    }
}
fn monitor_for(app: &tauri::AppHandle, x: f64, y: f64) -> Result<(Rect, f64), String> {
    let monitors = app
        .available_monitors()
        .map_err(|_| "screenshot:window-failed")?;
    let m = monitors
        .iter()
        .find(|m| {
            x >= m.position().x as f64
                && y >= m.position().y as f64
                && x < m.position().x as f64 + m.size().width as f64
                && y < m.position().y as f64 + m.size().height as f64
        })
        .or_else(|| {
            monitors.iter().min_by(|a, b| {
                let distance = |m: &tauri::Monitor| {
                    let left = m.position().x as f64;
                    let top = m.position().y as f64;
                    let dx = x - x.clamp(left, left + m.size().width as f64);
                    let dy = y - y.clamp(top, top + m.size().height as f64);
                    dx * dx + dy * dy
                };
                distance(a).total_cmp(&distance(b))
            })
        })
        .ok_or("screenshot:window-failed")?;
    let area = m.work_area();
    Ok((
        Rect {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
        },
        m.scale_factor(),
    ))
}
fn history_layout(area: &Rect, scale: f64, anchor: Option<&Rect>, expanded: bool) -> (Rect, Rect) {
    let dimension =
        |logical: f64, limit: u32| (logical * scale).round().min(limit as f64).max(1.0) as u32;
    let mut bubble = Rect {
        x: anchor
            .map(|r| r.x)
            .unwrap_or(area.x + area.width as i32 - (120.0 * scale).round() as i32),
        y: anchor
            .map(|r| r.y)
            .unwrap_or(area.y + area.height as i32 / 2 - (48.0 * scale).round() as i32),
        width: dimension(96.0, area.width),
        height: dimension(96.0, area.height),
    };
    let clamp_x =
        |x: i32, width: u32| x.clamp(area.x, area.x + area.width.saturating_sub(width) as i32);
    let clamp_y =
        |y: i32, height: u32| y.clamp(area.y, area.y + area.height.saturating_sub(height) as i32);
    bubble.x = clamp_x(bubble.x, bubble.width);
    bubble.y = clamp_y(bubble.y, bubble.height);
    if !expanded {
        return (bubble.clone(), bubble);
    }
    let width = dimension(376.0, area.width);
    // Four 156px cards, three 10px gaps, header and shadow padding.
    let height = dimension(760.0, area.height);
    let bounds = Rect {
        x: clamp_x(bubble.x + bubble.width as i32 / 2 - width as i32 / 2, width),
        y: clamp_y(bubble.y, height),
        width,
        height,
    };
    (bubble, bounds)
}
fn dragged_history_anchor(anchor: &Rect, previous: &Rect, x: i32, y: i32) -> Rect {
    Rect {
        x: anchor.x.saturating_add(x.saturating_sub(previous.x)),
        y: anchor.y.saturating_add(y.saturating_sub(previous.y)),
        ..anchor.clone()
    }
}
async fn move_history_window(window: &tauri::WebviewWindow, bounds: Rect) -> Result<(), String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let shelf = window.clone();
    window
        .run_on_main_thread(move || {
            #[cfg(windows)]
            let result = (|| {
                use windows::Win32::{
                    Foundation::HWND,
                    UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER},
                };
                let handle = shelf.hwnd().map_err(|_| "screenshot:window-failed")?;
                // Commit bounds once; the WebView animates content without resizing the OS window.
                unsafe {
                    SetWindowPos(
                        HWND(handle.0 as isize),
                        HWND::default(),
                        bounds.x,
                        bounds.y,
                        bounds.width as i32,
                        bounds.height as i32,
                        SWP_NOACTIVATE | SWP_NOZORDER,
                    )
                }
                .map_err(|_| "screenshot:window-failed".to_string())
            })();
            #[cfg(not(windows))]
            let result = shelf
                .set_size(Size::Physical(PhysicalSize::new(
                    bounds.width,
                    bounds.height,
                )))
                .and_then(|_| {
                    shelf.set_position(Position::Physical(PhysicalPosition::new(
                        bounds.x, bounds.y,
                    )))
                })
                .map_err(|_| "screenshot:window-failed".to_string());
            let _ = sender.send(result);
        })
        .map_err(|_| "screenshot:window-failed")?;
    receiver.await.map_err(|_| "screenshot:window-failed")?
}

fn show_history(app: &tauri::AppHandle, optional: bool) -> Result<(), String> {
    if !history_actions::allowed(app) {
        return Ok(());
    }
    let state = app.state::<ScreenshotState>();
    let failed = |stage, error: &dyn std::fmt::Display| {
        if optional {
            super::screen_recording::diagnostics::warn_nonblocking(
                "TK-SHOT-002",
                stage,
                "screenshot:history-window-failed",
                error,
            );
        } else {
            diagnostics::warn("TK-SHOT-002", stage, error);
        }
        "screenshot:history-window-failed".to_owned()
    };
    let w = if let Some(w) = app.get_webview_window(HISTORY_LABEL) {
        w
    } else {
        #[cfg(all(test, windows))]
        if app
            .try_state::<native_startup_tests::Fixture>()
            .is_some_and(|fixture| fixture.fail_history_once.swap(false, Ordering::AcqRel))
        {
            return Err(failed(
                "history-window-build",
                &"test WebView2 failure (0x8007139F)",
            ));
        }
        let p = app
            .cursor_position()
            .map_err(|error| failed("history-window-placement", &error))?;
        let (area, scale) = monitor_for(app, p.x, p.y)
            .map_err(|error| failed("history-window-placement", &error))?;
        let (bounds, _) = history_layout(&area, scale, None, false);
        let w = window_builder(app, HISTORY_LABEL, "history")
            .map_err(|error| failed("history-window-build", &error))?
            .always_on_top(true)
            .skip_taskbar(true)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .inner_size(bounds.width as f64 / scale, bounds.height as f64 / scale)
            .position(bounds.x as f64 / scale, bounds.y as f64 / scale)
            .build()
            .map_err(|error| failed("history-window-build", &error))?;
        if let Err(error) = w.set_position(Position::Physical(PhysicalPosition::new(
            bounds.x, bounds.y,
        ))) {
            let _ = w.destroy();
            return Err(failed("history-window-placement", &error));
        }
        let events = w.clone();
        w.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Moved(_)) {
                history_actions::moved(&events);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let app = events.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = history_actions::visibility(&app, true).await;
                });
            }
        });
        let mut inner = lock(&state.inner);
        inner.history_anchor = Some(bounds);
        inner.history_expanded = false;
        w
    };
    if lock(&state.inner).session.is_none() {
        show_without_activation(&w, false)
            .map_err(|error| failed("history-window-show", &error))?;
    }
    Ok(())
}
pub(crate) fn closed(app: &tauri::AppHandle, label: &str) {
    if label == history_menu::LABEL {
        lock(&app.state::<ScreenshotState>().inner).history_menu = None;
    }
    if label == CAPTURE_LABEL {
        finish(app);
    }
    if label.starts_with("screenshot-viewer-") {
        lock(&app.state::<ScreenshotState>().inner)
            .viewers
            .remove(label);
    }
}

#[tauri::command]
pub(crate) async fn quick_screenshot_image(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session: u64,
) -> Result<tauri::ipc::Response, String> {
    if window.label() != CAPTURE_LABEL {
        return Err("screenshot:forbidden".into());
    }
    let state = app.state::<ScreenshotState>();
    let image = {
        let inner = lock(&state.inner);
        let active = inner
            .session
            .as_ref()
            .filter(|active| active.id == session)
            .ok_or("screenshot:expired")?;
        active.png.clone()
    };
    // Copy outside the state lock and revalidate after potentially expensive work.
    let bytes = tauri::async_runtime::spawn_blocking(move || image.as_ref().clone())
        .await
        .map_err(|_| "screenshot:capture-failed")?;
    require_session(&state, &serde_json::json!({"session":session}))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub(crate) async fn quick_screenshot(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let id = if window.label() == CAPTURE_LABEL {
        session_operation(&app, request["session"].as_u64())
    } else {
        let state = app.state::<ScreenshotState>();
        let inner = lock(&state.inner);
        inner
            .viewers
            .get(window.label())
            .and_then(|shot| shot.operation_id.clone())
    };
    operation::scope(id, screenshot_action(app, window, request)).await
}

pub(super) fn session_operation(app: &tauri::AppHandle, requested: Option<u64>) -> Option<String> {
    let state = app.state::<ScreenshotState>();
    let inner = lock(&state.inner);
    inner
        .session
        .as_ref()
        .filter(|session| Some(session.id) == requested)
        .and_then(|session| session.operation_id.clone())
}

async fn screenshot_action(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let action = request["action"]
        .as_str()
        .ok_or("screenshot:invalid-request")?;
    let label = window.label();
    let state = app.state::<ScreenshotState>();
    if label == history_menu::LABEL {
        let token = request["token"].as_u64().unwrap_or(0);
        match action {
            "menu-boot" => return history_menu::boot(&app),
            "menu-ready" => history_menu::ready(&app, &window, token).await?,
            "menu-select" => {
                history_menu::select(&app, token, request["selected"].as_str().unwrap_or(""))?
            }
            "menu-dismiss" => {
                history_menu::dismiss_token(
                    &app,
                    token,
                    request["focusParent"].as_bool().unwrap_or(false),
                )?;
            }
            "metadata" => return Ok(serde_json::json!({"context":lock(&state.inner).context})),
            _ => return Err("screenshot:forbidden".into()),
        }
        return Ok(serde_json::Value::Null);
    }
    if label == feedback::LABEL {
        return match action {
            "boot" => feedback::boot(&app),
            "feedback-ready" => {
                feedback::ready(
                    &app,
                    &window,
                    request["revision"]
                        .as_u64()
                        .ok_or("screenshot:invalid-request")?,
                )?;
                Ok(serde_json::Value::Null)
            }
            _ => Err("screenshot:forbidden".into()),
        };
    }
    let viewer = lock(&state.inner).viewers.contains_key(label);
    if label != "main" && label != CAPTURE_LABEL && label != HISTORY_LABEL && !viewer {
        return Err("screenshot:forbidden".into());
    }
    let main = label == "main";
    if label == CAPTURE_LABEL
        && lock(&state.inner)
            .session
            .as_ref()
            .is_some_and(|session| session.region_picker.is_some())
        && !matches!(
            action,
            "boot"
                | "metadata"
                | "prepared"
                | "ready"
                | "cancel"
                | "editor-failed"
                | "confirm-recording-region"
        )
    {
        return Err("screenshot:forbidden".into());
    }
    match action {
        "prepare" if main => {
            let id = operation::operation(None);
            // A failed prewarm leaves the active screenshot path free to create the window.
            let _ = operation::scope(
                id,
                startup::ensure_window(&app, startup::CaptureWindowUse::Prewarm),
            )
            .await;
            Ok(serde_json::Value::Null)
        }
        "prepared" if label == CAPTURE_LABEL => {
            state.capture_prepared.store(true, Ordering::Release);
            Ok(serde_json::Value::Null)
        }
        "prepare-history-menu" if label == HISTORY_LABEL => {
            history_menu::warm(&app).await?;
            Ok(serde_json::Value::Null)
        }
        "feedback" if label == HISTORY_LABEL => {
            feedback::show(
                &app,
                request["kind"]
                    .as_str()
                    .ok_or("screenshot:invalid-request")?,
            )?;
            Ok(serde_json::Value::Null)
        }
        "preferences" if main => {
            let p = preferences();
            let inner = lock(&state.inner);
            Ok(preference_status(&p, &inner))
        }
        "set-shortcut" if main => {
            let _transition = state.history_transition.lock().await;
            let shortcut = request["shortcut"]
                .as_str()
                .map(str::trim)
                .filter(|key| !key.is_empty())
                .map(str::to_owned);
            super::shortcuts::on_main_thread(&app, move |app| save_shortcut(app, shortcut)).await
        }
        "configure" if main => {
            history_menu::dismiss(&app, false);
            let _transition = state.history_transition.lock().await;
            let old_hidden = state.history_hidden.load(Ordering::Acquire);
            let old = preferences();
            let mut p: Preferences = serde_json::from_value(request["preferences"].clone())
                .map_err(|_| "screenshot:invalid-request")?;
            p.shortcut = p.shortcut.filter(|v| !v.trim().is_empty());
            let global = super::shortcuts::is_global(super::shortcuts::Action::Screenshot);
            let shortcut_applied = apply_shortcut_preference(
                &old,
                &p,
                request["updateShortcut"].as_bool().unwrap_or(false),
                |value| {
                    if global {
                        register_shortcut(&app, value)
                    } else {
                        value
                            .map(super::shortcuts::validate)
                            .transpose()
                            .map(|_| ())
                    }
                },
            )?;
            if let Err(e) = store_preferences(&p) {
                if shortcut_applied && global {
                    let _ = register_shortcut(&app, old.shortcut.as_deref());
                }
                return Err(e);
            }
            state.history_hidden.store(false, Ordering::Release);
            let updated = if p.history {
                show_history(&app, false)
            } else if let Some(w) = app.get_webview_window(HISTORY_LABEL) {
                window_visibility::hide(&w).await
            } else {
                Ok(())
            };
            if let Err(e) = updated {
                state.history_hidden.store(old_hidden, Ordering::Release);
                let _ = store_preferences(&old);
                if shortcut_applied && global {
                    let _ = register_shortcut(&app, old.shortcut.as_deref());
                }
                if !old.history {
                    if let Some(w) = app.get_webview_window(HISTORY_LABEL) {
                        let _ = window_visibility::hide(&w).await;
                    }
                }
                return Err(e);
            }
            let _ = app.emit_to("main", "screenshot-preferences-changed", ());
            if shortcut_applied {
                super::shortcuts::notify(&app);
            }
            Ok(preference_status(&p, &lock(&state.inner)))
        }
        "context" if main => {
            let context = request["context"].clone();
            if serde_json::to_vec(&context)
                .map_err(|_| "screenshot:invalid-request")?
                .len()
                > 4096
            {
                return Err("screenshot:invalid-request".into());
            }
            // Provider metadata, theme and language only; credentials stay in protected storage.
            let first = lock(&state.inner).context.is_null();
            let next = serde_json::json!({"theme":context["theme"],"appearance":super::appearance::normalize(&context["appearance"], &context["theme"]),"lang":context["lang"],"provider":context["provider"],"vision":context["vision"]});
            if lock(&state.inner).context == next {
                return Ok(serde_json::Value::Null);
            }
            lock(&state.inner).context = next;
            for (label, w) in app.webview_windows() {
                if label.starts_with("screenshot-") {
                    let _ = w.emit("screenshot-context-changed", ());
                }
            }
            if first && preferences().history {
                let _ = show_history(&app, true);
            }
            Ok(serde_json::Value::Null)
        }
        "start" if main => {
            start_capture(&app, request["operationId"].as_str()).await?;
            Ok(serde_json::Value::Null)
        }
        "preflight" if main => {
            let id = operation::operation(request["operationId"].as_str());
            let source = app
                .available_monitors()
                .ok()
                .filter(|monitors| !monitors.is_empty())
                .map(|_| ())
                .ok_or("screenshot:capture-failed");
            let worker_id = id.clone();
            let checks = tauri::async_runtime::spawn_blocking(move || {
                operation::worker(worker_id, || {
                    let directory = super::core_runtime::developer::check_output_subdirectory(
                        Some("Screenshots"),
                    );
                    let output = if directory.code == "ok" {
                        Ok(())
                    } else {
                        Err("screenshot:save-failed")
                    };
                    vec![
                        operation::check("screenshot", "source", "TK-SHOT-001", source, true),
                        operation::check(
                            "screenshot",
                            "default-directory",
                            "TK-SHOT-003",
                            output,
                            false,
                        ),
                    ]
                })
            })
            .await
            .map_err(|_| "screenshot:capture-failed")?;
            Ok(serde_json::json!({"operationId": id, "checks": checks}))
        }
        "metadata" => Ok(serde_json::json!({"context":lock(&state.inner).context})),
        "navigate" if viewer || label == HISTORY_LABEL => {
            let target = request["target"]
                .as_str()
                .ok_or("screenshot:invalid-request")?;
            match target {
                "website" => open_url("https://toolknit.com".into())?,
                "main" | "settings" | "support" | "help" | "feedback" | "clipboard-history" => {
                    let main_window = app
                        .get_webview_window("main")
                        .ok_or("screenshot:window-failed")?;
                    history_menu::dismiss(&app, false);
                    super::show_main_window(&app);
                    if target != "main" {
                        main_window
                            .emit("screenshot-navigate", target)
                            .map_err(|_| "screenshot:window-failed")?;
                    }
                }
                _ => return Err("screenshot:forbidden".into()),
            }
            Ok(serde_json::Value::Null)
        }
        "boot" => {
            let inner = lock(&state.inner);
            let mut result = serde_json::json!({"context":inner.context,"role": if viewer { "viewer" } else if label == CAPTURE_LABEL { "capture" } else { "history" }});
            if label == CAPTURE_LABEL {
                let Some(session) = inner.session.as_ref() else {
                    result["prepared"] = true.into();
                    return Ok(result);
                };
                result["session"] = session.id.into();
                result["operationId"] = serde_json::json!(session.operation_id);
                if session.region_picker.is_some() {
                    result["recordingRegion"] = true.into();
                }
                result["desktop"] = serde_json::to_value(&session.desktop)
                    .map_err(|_| "screenshot:capture-failed")?;
                if request["binary"].as_bool() == Some(true) {
                    result["imageBytes"] = session.png.len().into();
                } else {
                    result["image"] = format!(
                        "data:image/png;base64,{}",
                        STANDARD.encode(session.png.as_slice())
                    )
                    .into();
                }
            } else if viewer {
                let shot = inner.viewers.get(label).ok_or("screenshot:expired")?;
                result["shot"] = shot_json(shot, true);
                result["operationId"] = serde_json::json!(shot.operation_id);
            }
            Ok(result)
        }
        "expand" if label == HISTORY_LABEL => {
            history_menu::dismiss(&app, false);
            let _transition = state.history_transition.lock().await;
            if !history_actions::allowed(&app) {
                window_visibility::hide(&window).await?;
                return Err("screenshot:expired".into());
            }
            state.history_reduced_motion.store(
                request["reducedMotion"].as_bool().unwrap_or(false),
                Ordering::Release,
            );
            let position = window
                .outer_position()
                .map_err(|_| "screenshot:window-failed")?;
            let expanded = request["expanded"].as_bool().unwrap_or(false);
            let size = window
                .outer_size()
                .map_err(|_| "screenshot:window-failed")?;
            let mut anchor = {
                let inner = lock(&state.inner);
                if inner.history_expanded {
                    let anchor = inner
                        .history_anchor
                        .as_ref()
                        .ok_or("screenshot:window-failed")?;
                    let previous = inner
                        .history_bounds
                        .as_ref()
                        .ok_or("screenshot:window-failed")?;
                    dragged_history_anchor(anchor, previous, position.x, position.y)
                } else {
                    Rect {
                        x: position.x,
                        y: position.y,
                        width: size.width,
                        height: size.height,
                    }
                }
            };
            let (area, scale) = monitor_for(
                &app,
                anchor.x as f64 + anchor.width as f64 / 2.0,
                anchor.y as f64 + anchor.height as f64 / 2.0,
            )?;
            let (bubble, bounds) = history_layout(&area, scale, Some(&anchor), expanded);
            anchor = bubble;
            move_history_window(&window, bounds.clone()).await?;
            {
                let mut inner = lock(&state.inner);
                inner.history_anchor = Some(anchor.clone());
                inner.history_expanded = expanded;
                inner.history_bounds = Some(bounds.clone());
            }
            Ok(serde_json::json!({
                "origin": {"x": (anchor.x - bounds.x) as f64 / scale + 48.0,
                           "y": (anchor.y - bounds.y) as f64 / scale + 48.0},
                "width": bounds.width as f64 / scale, "height": bounds.height as f64 / scale
            }))
        }
        "hide-history" if label == HISTORY_LABEL => {
            history_actions::visibility(&app, false).await?;
            Ok(serde_json::Value::Null)
        }
        "close-history" if label == HISTORY_LABEL => {
            history_actions::visibility(&app, true).await?;
            Ok(serde_json::Value::Null)
        }
        "history-menu" if label == HISTORY_LABEL => {
            history_menu::open(&app, &window, &request).await?;
            Ok(serde_json::Value::Null)
        }
        "dismiss-history-menu" if label == HISTORY_LABEL => {
            history_menu::dismiss(&app, false);
            Ok(serde_json::Value::Null)
        }
        "ready" if label == CAPTURE_LABEL => {
            require_session(&state, &request)?;
            startup::show_ready(
                &app,
                &window,
                request["session"].as_u64().ok_or("screenshot:expired")?,
                request["timing"].clone(),
            )
            .await?;
            Ok(serde_json::Value::Null)
        }
        "cancel" if label == CAPTURE_LABEL => {
            require_session(&state, &request)?;
            finish_session(&app, request["session"].as_u64());
            Ok(serde_json::Value::Null)
        }
        "editor-failed" if label == CAPTURE_LABEL => {
            let id = request["session"].as_u64().ok_or("screenshot:expired")?;
            require_session(&state, &request)?;
            operation::failure("TK-SHOT-002", "editor-load", "screenshot:window-failed");
            finish_session(&app, Some(id));
            diagnostics::notify_main(
                &app,
                operation::current().as_deref(),
                "screenshot:window-failed",
            );
            Ok(serde_json::Value::Null)
        }
        "confirm-recording-region" if label == CAPTURE_LABEL => {
            let id = request["session"].as_u64().ok_or("screenshot:expired")?;
            let desktop = {
                let inner = lock(&state.inner);
                let session = inner
                    .session
                    .as_ref()
                    .filter(|session| {
                        session.id == id && session.ready && session.region_picker.is_some()
                    })
                    .ok_or("screenshot:expired")?;
                session.desktop.bounds.clone()
            };
            let selection: Rect =
                serde_json::from_value(request["region"].clone()).map_err(|_| "invalidRegion")?;
            let region = super::screen_recording::select_region(&desktop, &selection)?;
            finish_capture(&app, Some(id), Some(region));
            Ok(serde_json::Value::Null)
        }
        "copy-text" if label == CAPTURE_LABEL => {
            require_session(&state, &request)?;
            crate::clipboard_history::copy_screenshot_text(
                request["text"]
                    .as_str()
                    .ok_or("screenshot:invalid-request")?
                    .to_string(),
            )
            .inspect_err(|error| {
                operation::failure("TK-SHOT-005", "clipboard-text", error);
                diagnostics::notify_main(&app, operation::current().as_deref(), error);
            })?;
            operation::stage("screenshot", "clipboard-text", "ok");
            Ok(serde_json::Value::Null)
        }
        "copy" | "confirm" | "pin" | "save" | "ocr" if label == CAPTURE_LABEL || viewer => {
            if label == CAPTURE_LABEL {
                require_session(&state, &request)?;
            }
            if viewer && action != "copy" && action != "save" {
                return Err("screenshot:forbidden".into());
            }
            let _work = startup::FlagGuard::acquire(&state.work).ok_or("screenshot:busy")?;
            let result: Result<serde_json::Value, String> = async {
                let bytes = if viewer {
                    lock(&state.inner)
                        .viewers
                        .get(label)
                        .ok_or("screenshot:expired")?
                        .png
                        .as_ref()
                        .clone()
                } else {
                    png_from_data(&request["image"])?
                };
                let (width, height) = image_dimensions(&bytes)?;
                if action == "ocr" {
                    if request
                        .get("language")
                        .and_then(|v| v.as_str())
                        .is_some_and(|v| !matches!(v, "zh" | "en"))
                    {
                        return Err("screenshot:invalid-request".into());
                    }
                    let id = format!(
                        "capture-{}",
                        request["session"]
                            .as_u64()
                            .ok_or("screenshot:invalid-request")?
                    );
                    let result = super::local_ocr::recognize(&app, label, &id, bytes).await;
                    diagnostics::record_ocr_result(
                        &app,
                        result.as_ref().map(|_| ()).map_err(String::as_str),
                    );
                    let result = result?;
                    require_session(&state, &request)?;
                    return Ok(result);
                }
                if action == "save" {
                    let directory = request["directory"]
                        .as_str()
                        .ok_or("screenshot:invalid-request")?
                        .to_string();
                    let jpeg = request["format"].as_str() == Some("jpg");
                    let extension = if jpeg { "jpg" } else { "png" };
                    let filename = format!(
                        "ToolKnit_{}.{extension}",
                        std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_millis()
                    );
                    let operation_id = operation::current();
                    let path = tauri::async_runtime::spawn_blocking(move || {
                        operation::worker(operation_id, || {
                            let image = decode(&bytes).inspect_err(|error| {
                                operation::failure("TK-SHOT-003", "save-encode", error);
                            })?;
                            let mut encoded = std::io::Cursor::new(Vec::new());
                            image
                                .to_rgb8()
                                .write_to(
                                    &mut encoded,
                                    if jpeg {
                                        image::ImageFormat::Jpeg
                                    } else {
                                        image::ImageFormat::Png
                                    },
                                )
                                .map_err(|error| {
                                    diagnostics::warn("TK-SHOT-003", "save-encode", error);
                                    "screenshot:save-failed"
                                })?;
                            write_unique_file_bytes(directory, filename, encoded.into_inner())
                                .map_err(|error| {
                                    diagnostics::warn("TK-SHOT-003", "save-write", error);
                                    "screenshot:save-failed".to_owned()
                                })
                        })
                    })
                    .await
                    .map_err(|_| "screenshot:save-failed")??;
                    operation::stage("screenshot", "save", "ok");
                    if label == CAPTURE_LABEL
                        && request["finish"].as_bool() == Some(true)
                        && require_session(&state, &request).is_ok()
                    {
                        finish_session(&app, request["session"].as_u64());
                        let _ = feedback::show(&app, "saved");
                    }
                    return Ok(path.into());
                }
                let copied = bytes.clone();
                if label == CAPTURE_LABEL {
                    require_session(&state, &request)?;
                }
                let clipboard_app = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    copy_image(&clipboard_app, copied, width, height)
                })
                .await
                .map_err(|_| "screenshot:copy-failed")??;
                operation::stage("screenshot", "copy", "ok");
                if action == "confirm" || action == "pin" {
                    require_session(&state, &request)?;
                    if preferences().history {
                        let history_app = app.clone();
                        let history_png = bytes.clone();
                        let result = tauri::async_runtime::spawn_blocking(move || {
                            crate::clipboard_history::record_explicit_screenshot(
                                &history_app,
                                history_png,
                                width,
                                height,
                            )
                        })
                        .await;
                        if let Err(error) =
                            result.unwrap_or_else(|_| Err("clipboard:worker-failed".into()))
                        {
                            let _ = app.emit_to(HISTORY_LABEL, "clipboard-history-changed", 0u64);
                            super::screen_recording::diagnostics::warn_nonblocking(
                                "TK-SHOT-005",
                                "history-record",
                                "screenshot:history-record-failed",
                                error,
                            );
                        }
                        require_session(&state, &request)?;
                    }
                    let id = state.sequence.fetch_add(1, Ordering::SeqCst) + 1;
                    let shot = Shot {
                        id,
                        operation_id: operation::current(),
                        png: Arc::new(bytes),
                        width,
                        height,
                        time: std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_millis() as u64,
                    };
                    if action == "pin" {
                        open_viewer(&app, shot.clone())?;
                    }
                    finish(&app);
                    let _ = feedback::show(&app, "copied");
                    let _ = show_history(&app, true);
                    if action == "pin" {
                        if let Some(w) =
                            app.get_webview_window(&format!("screenshot-viewer-{}", shot.id))
                        {
                            let _ = w.set_focus();
                        }
                    }
                }
                Ok(serde_json::Value::Null)
            }
            .await;
            if let Err(error) = &result {
                if !matches!(
                    error.as_str(),
                    "screenshot:expired"
                        | "screenshot:busy"
                        | "screenshot:invalid-request"
                        | "screenshot:forbidden"
                ) {
                    let id = match error.as_str() {
                        "screenshot:copy-failed" => "TK-SHOT-005",
                        "screenshot:window-failed" | "screenshot:windows-failed" => "TK-SHOT-002",
                        "screenshot:capture-failed" => "TK-SHOT-001",
                        "screenshot:save-failed" => "TK-SHOT-003",
                        _ => match action {
                            "ocr" => "TK-SHOT-004",
                            "pin" if error == "screenshot:viewer-limit" => "TK-SHOT-002",
                            "save" => "TK-SHOT-003",
                            _ => "TK-SHOT-005",
                        },
                    };
                    let stage = match action {
                        "ocr" => "ocr",
                        "save" => "save",
                        "pin" if id == "TK-SHOT-002" => "pin",
                        _ => "clipboard",
                    };
                    if action != "ocr" || !error.starts_with("ocr:") {
                        operation::failure(id, stage, error);
                        diagnostics::notify_main(&app, operation::current().as_deref(), error);
                    }
                }
            } else {
                let stage = match action {
                    "copy" | "confirm" => "clipboard",
                    "pin" => "pin",
                    "save" => "save-complete",
                    _ => "ocr-complete",
                };
                operation::stage("screenshot", stage, "ok");
            }
            result
        }
        _ => Err("screenshot:forbidden".into()),
    }
}
pub(super) fn require_session(
    state: &ScreenshotState,
    request: &serde_json::Value,
) -> Result<(), String> {
    let requested = request["session"].as_u64().ok_or("screenshot:expired")?;
    if !lock(&state.inner)
        .session
        .as_ref()
        .is_some_and(|session| session.id == requested)
    {
        Err("screenshot:expired".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn screenshot_viewer_keeps_original() {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(1200, 720)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let shot = Shot {
            id: 1,
            operation_id: None,
            png: Arc::new(bytes.into_inner()),
            width: 1200,
            height: 720,
            time: 0,
        };
        let clone = shot.clone();
        let original = png_from_data(&shot_json(&clone, true)["image"]).unwrap();
        assert_eq!(original, *shot.png);
        assert_eq!(image_dimensions(&original).unwrap(), (1200, 720));
    }
    #[test]
    fn screenshot_dimensions_are_bounded() {
        assert!(check_pixels(0, 10).is_err());
        assert!(check_pixels(u32::MAX, u32::MAX).is_err());
        assert!(check_pixels(3840, 2160).is_ok());
    }
    #[test]
    fn screenshot_rejects_non_png_and_oversize_headers() {
        assert!(png_from_data(&serde_json::json!("https://example.com/private.png")).is_err());
        assert!(png_from_data(&serde_json::json!("data:image/png;base64,SGVsbG8=")).is_err());
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(2, 3)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let valid = serde_json::json!(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(bytes.into_inner())
        ));
        assert_eq!(
            image_dimensions(&png_from_data(&valid).unwrap()).unwrap(),
            (2, 3)
        );
    }
    #[test]
    fn screenshot_defaults_are_opt_in_history() {
        let p = Preferences::default();
        assert_eq!(p.shortcut.as_deref(), Some("Alt+Q"));
        assert!(!p.history);
    }
    #[test]
    fn screenshot_history_changes_do_not_retry_conflicting_shortcuts() {
        let off = Preferences::default();
        let on = Preferences {
            history: true,
            ..off.clone()
        };
        for (old, next) in [(&off, &on), (&on, &off)] {
            assert!(!apply_shortcut_preference(old, next, false, |_| {
                panic!("history toggle must not register Alt+Q")
            })
            .unwrap());
        }
        let inner = Inner {
            shortcut_error: Some("screenshot:shortcut-conflict".into()),
            ..Inner::default()
        };
        let status = preference_status(&on, &inner);
        assert_eq!(status["history"], true);
        assert_eq!(status["error"], "screenshot:shortcut-conflict");
        assert!(status["registered"].is_null());
        assert_eq!(status["shortcut"], "Alt+Q");
    }
    #[test]
    fn screenshot_explicit_shortcut_save_retries_and_propagates_conflicts() {
        let old = Preferences::default();
        assert_eq!(
            apply_shortcut_preference(&old, &old, true, |_| {
                Err("screenshot:shortcut-conflict".into())
            })
            .unwrap_err(),
            "screenshot:shortcut-conflict"
        );
        assert!(apply_shortcut_preference(&old, &old, true, |value| {
            assert_eq!(value, Some("Alt+Q"));
            Ok(())
        })
        .unwrap());
        for shortcut in [Some("Ctrl+Shift+Q".into()), None] {
            let next = Preferences {
                shortcut: shortcut.clone(),
                ..old.clone()
            };
            assert!(apply_shortcut_preference(&old, &next, false, |value| {
                assert_eq!(value, shortcut.as_deref());
                Ok(())
            })
            .unwrap());
        }
        let next = Preferences {
            shortcut: Some("x".repeat(65)),
            ..old.clone()
        };
        assert_eq!(
            apply_shortcut_preference(&old, &next, false, |_| panic!("invalid shortcut"))
                .unwrap_err(),
            "screenshot:shortcut-invalid"
        );
    }
    #[test]
    fn screenshot_history_returns_to_dragged_anchor() {
        let area = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        for (x, y) in [(40, 40), (900, 400), (1800, 970)] {
            let dragged = Rect {
                x,
                y,
                width: 96,
                height: 96,
            };
            let (anchor, panel) = history_layout(&area, 1.0, Some(&dragged), true);
            assert_eq!((anchor.x, anchor.y), (x, y));
            assert_eq!((panel.width, panel.height), (376, 760));
            assert!(anchor.x >= panel.x && anchor.y >= panel.y);
            assert!(anchor.x + 96 <= panel.x + 376 && anchor.y + 96 <= panel.y + 760);
            let (_, collapsed) = history_layout(&area, 1.0, Some(&anchor), false);
            assert_eq!(
                (collapsed.x, collapsed.y, collapsed.width, collapsed.height),
                (x, y, 96, 96)
            );
        }
    }
    #[test]
    fn screenshot_history_panel_drag_moves_collapsed_bubble() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let area = Rect {
                x: -2560,
                y: -240,
                width: 2560,
                height: 1440,
            };
            let start = Rect {
                x: -1200,
                y: 100,
                width: 96,
                height: 96,
            };
            let (anchor, panel) = history_layout(&area, scale, Some(&start), true);
            for (dx, dy) in [(-120, 60), (250, -80), (2000, 2000)] {
                let moved = dragged_history_anchor(&anchor, &panel, panel.x + dx, panel.y + dy);
                assert_eq!((moved.x, moved.y), (anchor.x + dx, anchor.y + dy));
                let (bubble, collapsed) = history_layout(&area, scale, Some(&moved), false);
                let (reopened, _) = history_layout(&area, scale, Some(&bubble), true);
                assert_eq!((collapsed.x, collapsed.y), (reopened.x, reopened.y));
                assert!(collapsed.x >= area.x && collapsed.y >= area.y);
                assert!(collapsed.x + collapsed.width as i32 <= area.x + area.width as i32);
                assert!(collapsed.y + collapsed.height as i32 <= area.y + area.height as i32);
            }
        }
    }
    #[test]
    fn screenshot_history_stays_inside_work_area_at_every_dpi() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let area = Rect {
                x: -2560,
                y: -240,
                width: 2560,
                height: 1360,
            };
            for (x, y) in [(-2500, -200), (-1, 1100), (-3000, -1000), (4000, 3000)] {
                let dragged = Rect {
                    x,
                    y,
                    width: 96,
                    height: 96,
                };
                let (collapsed, expanded) = history_layout(&area, scale, Some(&dragged), true);
                assert_eq!(collapsed.width, (96.0 * scale).round() as u32);
                assert_eq!(expanded.width, (376.0 * scale).round() as u32);
                for bounds in [collapsed, expanded] {
                    assert!(bounds.x >= area.x && bounds.y >= area.y);
                    assert!(bounds.x + bounds.width as i32 <= area.x + area.width as i32);
                    assert!(bounds.y + bounds.height as i32 <= area.y + area.height as i32);
                }
            }
        }
        let small = Rect {
            x: 0,
            y: 0,
            width: 200,
            height: 180,
        };
        let (bubble, panel) = history_layout(&small, 2.0, None, true);
        assert_eq!((panel.width, panel.height), (200, 180));
        assert!(bubble.width <= small.width && bubble.height <= small.height);
    }
    #[test]
    fn screenshot_shortcuts_require_a_modifier() {
        assert!(validate_shortcut("Alt+Q").is_ok());
        assert!(validate_shortcut("Ctrl+Shift+Q").is_ok());
        assert!(validate_shortcut("Q").is_err());
        assert!(validate_shortcut("Shift+Q").is_err());
        assert!(validate_shortcut("Alt+Unknown").is_err());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "Requires an interactive Windows desktop; pixels stay in memory"]
    fn screenshot_native_capture_smoke() {
        let (desktop, bytes) = capture::capture().unwrap();
        let image = decode(&bytes).unwrap().to_rgba8();
        assert_eq!(
            image.dimensions(),
            (desktop.bounds.width, desktop.bounds.height)
        );
        assert!(!desktop.windows.is_empty());
        assert!(image.pixels().all(|p| p.0[3] == 255));
        let first = image.get_pixel(0, 0);
        assert!(
            image.pixels().any(|p| p != first),
            "Captured surface must contain pixels"
        );
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "Requires installed Windows OCR languages and a synthetic fixture"]
    fn screenshot_native_ocr_smoke() {
        let fixture = std::env::var("TOOLKNIT_SCREENSHOT_OCR_FIXTURE")
            .expect("Synthetic OCR fixture required");
        let result = ocr::recognize(std::fs::read(fixture).unwrap()).unwrap();
        let text = result["text"].as_str().unwrap().to_uppercase();
        assert!(
            text.contains("SCREENSHOT") && text.contains("TEST"),
            "Synthetic OCR words missing"
        );
        assert!(result["lines"].as_array().unwrap().iter().all(|line| {
            line["width"].as_f64().unwrap() > 0.0 && line["height"].as_f64().unwrap() > 0.0
        }));
    }
    #[test]
    fn screenshot_late_operations_are_rejected() {
        for request in [
            serde_json::json!({}),
            serde_json::json!({"session":null}),
            serde_json::json!({"session":"1"}),
        ] {
            assert!(require_session(&ScreenshotState::default(), &request).is_err());
        }
        assert!(require_session(
            &ScreenshotState::default(),
            &serde_json::json!({"session":1})
        )
        .is_err());
    }
}
