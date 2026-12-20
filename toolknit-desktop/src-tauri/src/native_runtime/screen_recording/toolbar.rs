use super::{edit_annotations, request_stop, toggle_pause, Annotation, Phase, RecordingState};
use crate::native_runtime::quick_screenshot;
#[cfg(windows)]
use crate::native_runtime::shortcuts;
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(windows)]
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::{
        GetWindowDisplayAffinity, GetWindowRect, IsIconic, IsWindowVisible,
        SetWindowDisplayAffinity, SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SW_SHOWNOACTIVATE, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
        WINDOW_DISPLAY_AFFINITY,
    },
};

const LABEL: &str = "screen-recording-toolbar";
const SETUP_WIDTH: f64 = 348.0;
const WIDTH: f64 = 744.0;
const HEIGHT: f64 = 52.0;
const MINI: (f64, f64) = (138.0, 38.0);
#[cfg(windows)]
const MAX_CREATE_ATTEMPTS: u32 = 3;

#[derive(Default)]
pub(crate) struct ToolbarState {
    ready: AtomicBool,
    compact: AtomicBool,
    resize_revision: std::sync::atomic::AtomicU32,
    recording_position: std::sync::Mutex<Option<(i32, i32)>>,
    capture_holds: std::sync::atomic::AtomicU32,
    presentation: std::sync::atomic::AtomicU32,
    painted: std::sync::atomic::AtomicU32,
    setup_position: std::sync::Mutex<Option<(i32, i32)>>,
    reveal_requested: AtomicBool,
    #[cfg(windows)]
    create_lock: std::sync::Mutex<()>,
    #[cfg(all(test, windows))]
    fail_next_creation: AtomicBool,
}

pub(super) fn request_reveal(app: &AppHandle) {
    app.state::<ToolbarState>()
        .reveal_requested
        .store(true, Ordering::Release);
}

#[cfg(windows)]
pub(crate) fn register_capture_group(app: &AppHandle) {
    use crate::platform::auxiliary_windows::{register, Group};
    register(
        app,
        LABEL,
        Group {
            labels: vec![LABEL],
            suspend: |app| {
                app.state::<ToolbarState>()
                    .capture_holds
                    .fetch_add(1, Ordering::AcqRel);
                if let Some(toolbar) = app.get_webview_window(LABEL) {
                    remember_position(app, &toolbar);
                }
                0
            },
            restore: |app, _| {
                // The current owner, not the old capture, decides whether to reveal.
                app.state::<ToolbarState>()
                    .capture_holds
                    .fetch_sub(1, Ordering::AcqRel);
            },
        },
    );
}

#[cfg(windows)]
fn hwnd(window: &WebviewWindow) -> Result<HWND, String> {
    window
        .hwnd()
        .map(|handle| HWND(handle.0 as isize))
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
pub(super) fn protect(window: HWND) -> Result<(), String> {
    set_affinity(window, WDA_EXCLUDEFROMCAPTURE)
}

#[cfg(windows)]
fn set_affinity(window: HWND, requested: WINDOW_DISPLAY_AFFINITY) -> Result<(), String> {
    let mut mode = 0;
    unsafe {
        SetWindowDisplayAffinity(window, requested)
            .and_then(|()| GetWindowDisplayAffinity(window, &mut mode))
            .map_err(|error| error.to_string())?;
    }
    if mode != requested.0 {
        return Err("Windows did not exclude the window from capture".into());
    }
    Ok(())
}

#[cfg(windows)]
#[derive(Default)]
pub(super) struct Setup {
    pub(super) owner: Arc<AtomicBool>,
    pub(super) can_start: bool,
    pub(super) countdown: u8,
}

#[cfg(windows)]
pub(super) fn setup(app: &AppHandle, page_open: bool, visible: bool, dark: bool) {
    let state = app.state::<RecordingState>();
    let mut recording = state.lock();
    recording.page_open = page_open;
    recording.toolbar_dark = dark;
    if !page_open {
        recording.hidden_for_capture = false;
        recording.capture_page_owned = false;
    }
    if let Some(previous) = recording.setup.take() {
        previous.owner.store(true, Ordering::Release);
    }
    if !page_open || !visible || recording.stop.is_some() || recording.exiting {
        return;
    }
    let setup = Setup::default();
    let owner = setup.owner.clone();
    recording.setup = Some(setup);
    drop(recording);
    // The launcher is hidden before capture. Only the recording controls need
    // display affinity; applying it to the idle WebView can black out its surface.
    watch(app, owner, None, true, None);
}

// Called only on the blocking capture worker. Finish hiding before the first frame.
#[cfg(windows)]
pub(super) fn prepare_capture(
    app: &AppHandle,
    owner: Arc<AtomicBool>,
    origin: super::StartOrigin,
    options: &super::RecordingOptions,
) {
    let minimize = options.minimize_main_on_start;
    let hide_main = options.hide_main_on_start;
    let result = tauri::async_runtime::block_on(shortcuts::on_main_thread(app, move |app| {
        let state = app.state::<RecordingState>();
        let current = state.lock().stop.clone();
        if !current.is_some_and(|stop| Arc::ptr_eq(&stop, &owner)) || owner.load(Ordering::Acquire)
        {
            return Ok(());
        }
        hide(app);
        if origin != super::StartOrigin::Page || !state.lock().page_open {
            return Ok(());
        }
        if let Some(main) = app.get_webview_window("main") {
            // Background shortcuts and windows that were already hidden stay in the background.
            if !main.is_visible().unwrap_or(false) {
                return Ok(());
            }
            state.lock().capture_page_owned = true;
            if minimize && !main.is_minimized().unwrap_or(true) {
                if let Err(error) = main.minimize() {
                    super::diagnostics::warn("TK-REC-005", "minimize-settings", error);
                }
            }
            // A minimized window keeps its taskbar entry. Hiding it last removes that entry.
            if hide_main {
                crate::platform::window_visibility::hide_on_main_thread(&main.as_ref().window())?;
            }
            let mut recording = state.lock();
            recording.hidden_for_capture = recording.page_open && (minimize || hide_main);
        }
        Ok(())
    }));
    if let Err(error) = result {
        super::diagnostics::warn("TK-REC-005", "hide-settings", error);
    }
}

#[cfg(windows)]
pub(super) fn finish_capture(app: &AppHandle, timeline: Arc<super::RecordingTimeline>, show: bool) {
    restore_page(app, timeline, Some(show));
}

#[cfg(windows)]
fn restore_page(
    app: &AppHandle,
    timeline: Arc<super::RecordingTimeline>,
    completion: Option<bool>,
) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<RecordingState>();
        let mut recording = state.lock();
        if !Arc::ptr_eq(&recording.timeline, &timeline)
            || recording.exiting
            || !recording.page_open
            || !recording.capture_page_owned
            || super::super::runner::exit_pending()
        {
            return;
        }
        // During capture a missing toolbar requires a way to stop. On completion
        // respect the explicit preference even when the file has a warning.
        let reveal = completion.unwrap_or(recording.hidden_for_capture);
        if completion.is_some() {
            recording.capture_page_owned = false;
        }
        recording.hidden_for_capture = false;
        if !reveal {
            return;
        }
        let hide_toolbar = recording.setup.is_none();
        drop(recording);
        if hide_toolbar {
            hide(&handle);
        }
        super::super::runner::show_main_window(&handle);
    });
}

#[cfg(windows)]
fn wanted(app: &AppHandle, stop: &Arc<AtomicBool>) -> bool {
    if app
        .state::<ToolbarState>()
        .capture_holds
        .load(Ordering::Acquire)
        != 0
    {
        return false;
    }
    let state = app.state::<RecordingState>();
    let recording = state.lock();
    if stop.load(Ordering::Acquire) || recording.exiting || recording.picking_region {
        return false;
    }
    if let Some(setup) = &recording.setup {
        // The recording page owns setup, independently of the main window's visibility.
        return recording.page_open && Arc::ptr_eq(&setup.owner, stop);
    }
    recording
        .stop
        .as_ref()
        .is_some_and(|current| Arc::ptr_eq(current, stop))
        && matches!(recording.phase, Phase::Recording | Phase::Paused)
}

#[cfg(windows)]
fn hide(app: &AppHandle) {
    if let Some(toolbar) = app.get_webview_window(LABEL) {
        if hwnd(&toolbar).is_ok_and(|window| unsafe { IsWindowVisible(window).as_bool() }) {
            remember_position(app, &toolbar);
            let _ =
                crate::platform::window_visibility::hide_on_main_thread(&toolbar.as_ref().window());
        }
    }
}

#[cfg(windows)]
fn remember_position(app: &AppHandle, toolbar: &WebviewWindow) {
    let state = app.state::<ToolbarState>();
    state.resize_revision.fetch_add(1, Ordering::AcqRel);
    if toolbar.inner_size().is_ok_and(|size| {
        let scale = toolbar.scale_factor().unwrap_or(1.0);
        (size.width as f64 - SETUP_WIDTH * scale).abs() <= 1.0
    }) {
        if let Ok(pos) = toolbar.outer_position() {
            *state.setup_position.lock().unwrap() = Some((pos.x, pos.y));
        }
    } else if let Ok(pos) = toolbar.outer_position() {
        *state.recording_position.lock().unwrap() = Some((pos.x, pos.y));
    }
}

#[cfg(windows)]
fn resize_controls(app: &AppHandle, compact: bool, animate: bool) -> Result<(), &'static str> {
    let recording = app.state::<RecordingState>();
    let owner = {
        let recording = recording.lock();
        if !matches!(recording.phase, Phase::Recording | Phase::Paused) {
            return Err("unavailable");
        }
        recording.stop.clone().ok_or("unavailable")?
    };
    let state = app.state::<ToolbarState>();
    if state.compact.swap(compact, Ordering::AcqRel) == compact {
        return Ok(());
    }
    let revision = state
        .resize_revision
        .fetch_add(1, Ordering::AcqRel)
        .wrapping_add(1);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let started = std::time::Instant::now();
        let mut origin = None;
        loop {
            let owner = owner.clone();
            let result = shortcuts::on_main_thread(&app, move |app| {
                let state = app.state::<ToolbarState>();
                if state.resize_revision.load(Ordering::Acquire) != revision
                    || !wanted(app, &owner)
                    || quick_screenshot::capture_active(app)
                {
                    return Ok(None);
                }
                let toolbar = app.get_webview_window(LABEL).ok_or("Toolbar unavailable")?;
                let handle = hwnd(&toolbar)?;
                if !unsafe { IsWindowVisible(handle).as_bool() } {
                    return Ok(None);
                }
                let monitor = toolbar
                    .current_monitor()
                    .map_err(|e| e.to_string())?
                    .ok_or("Monitor unavailable")?;
                let area = monitor.work_area();
                let scale = monitor.scale_factor();
                let mut rect = RECT::default();
                unsafe { GetWindowRect(handle, &mut rect) }.map_err(|e| e.to_string())?;
                let first = origin.unwrap_or(rect);
                let (w, h) = if compact { MINI } else { (WIDTH, HEIGHT) };
                let t = if animate {
                    (started.elapsed().as_secs_f64() / 0.22).min(1.0)
                } else {
                    1.0
                };
                let eased = t * t * (3.0 - 2.0 * t);
                let lerp = |old: i32, new: f64| {
                    (old as f64 + (new * scale - old as f64) * eased).round() as i32
                };
                let width = lerp(first.right - first.left, w).min(area.size.width as i32);
                let height = lerp(first.bottom - first.top, h).min(area.size.height as i32);
                let x = if first.left + first.right >= 2 * area.position.x + area.size.width as i32
                {
                    first.right - width
                } else {
                    first.left
                };
                let x = x.clamp(
                    area.position.x,
                    area.position.x + area.size.width as i32 - width,
                );
                let y = first.top.clamp(
                    area.position.y,
                    area.position.y + area.size.height as i32 - height,
                );
                let diameter = lerp(
                    if compact {
                        (20.0 * scale) as i32
                    } else {
                        first.bottom - first.top
                    },
                    if compact { MINI.1 } else { 20.0 },
                );
                clip_toolbar(handle, width, height, diameter)?;
                unsafe { SetWindowPos(handle, HWND_TOPMOST, x, y, width, height, SWP_NOACTIVATE) }
                    .map_err(|e| e.to_string())?;
                *state.recording_position.lock().unwrap() = Some((x, y));
                Ok((t < 1.0).then_some(first))
            })
            .await;
            match result {
                Ok(Some(first)) => origin = Some(first),
                Ok(None) => break,
                Err(_) => {
                    if app
                        .state::<ToolbarState>()
                        .resize_revision
                        .load(Ordering::Acquire)
                        == revision
                    {
                        app.state::<ToolbarState>()
                            .compact
                            .store(false, Ordering::Release);
                        request_reveal(&app);
                    }
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(14)).await;
        }
    });
    Ok(())
}

#[cfg(windows)]
fn clip_toolbar(window: HWND, width: i32, height: i32, diameter: i32) -> Result<(), String> {
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn};
    unsafe {
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
        if region.0 == 0 {
            return Err("Toolbar region unavailable".into());
        }
        // Windows takes ownership only on success.
        if SetWindowRgn(window, region, true) == 0 {
            let _ = DeleteObject(region);
            return Err("Could not clip recording toolbar".into());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn within_work_area(window: &WebviewWindow) -> bool {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return false;
    };
    let Ok(handle) = hwnd(window) else {
        return false;
    };
    let mut bounds = RECT::default();
    if unsafe { GetWindowRect(handle, &mut bounds) }.is_err() {
        return false;
    }
    let area = monitor.work_area();
    bounds.left >= area.position.x
        && bounds.top >= area.position.y
        && bounds.right <= area.position.x + area.size.width as i32
        && bounds.bottom <= area.position.y + area.size.height as i32
}

#[cfg(windows)]
fn show(
    app: &AppHandle,
    toolbar: &WebviewWindow,
    source_center: Option<(i32, i32)>,
    reveal: bool,
    include_toolbar: bool,
) -> Result<(), String> {
    let window = hwnd(toolbar)?;
    if let Some(controls) = &app.state::<RecordingState>().lock().controls {
        if let Ok(mut controls) = controls.lock() {
            controls.toolbar_window = window;
        }
    }
    let minimized = unsafe { IsIconic(window).as_bool() };
    let visible = unsafe { IsWindowVisible(window).as_bool() };
    if reveal || !visible {
        let result = if include_toolbar {
            set_affinity(window, WDA_NONE)
        } else {
            protect(window)
        };
        app.state::<RecordingState>()
            .lock()
            .toolbar_exclusion_failed = result.is_err();
        if result.is_err() {
            hide(app);
        }
        result?;
    } else if !minimized && within_work_area(toolbar) {
        return Ok(());
    }
    let setup = app.state::<RecordingState>().lock().setup.is_some();
    if setup && visible && !minimized {
        remember_position(app, toolbar);
    }
    let state = app.state::<ToolbarState>();
    let compact = !setup && state.compact.load(Ordering::Acquire);
    let saved = if setup {
        *state.setup_position.lock().unwrap()
    } else {
        *state.recording_position.lock().unwrap()
    };
    let monitor = saved
        .or(source_center)
        .and_then(|(x, y)| {
            toolbar
                .monitor_from_point(f64::from(x), f64::from(y))
                .ok()
                .flatten()
        })
        .or_else(|| {
            app.get_webview_window("main")?
                .current_monitor()
                .ok()
                .flatten()
        })
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("No monitor available for the recording toolbar")?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let padding = (16.0 * scale).round() as i32;
    let (width, height) = if setup {
        (SETUP_WIDTH, HEIGHT)
    } else if compact {
        MINI
    } else {
        (WIDTH, HEIGHT)
    };
    let width = ((width * scale).round() as u32).min(area.size.width);
    let height = ((height * scale).round() as u32).min(area.size.height);
    let horizontal_space = (area.size.width - width) as i32;
    let vertical_space = (area.size.height - height) as i32;
    let (x, y) = saved.unwrap_or((
        area.position.x + (horizontal_space - padding).max(0),
        area.position.y + vertical_space.min(padding),
    ));
    let x = x.clamp(area.position.x, area.position.x + horizontal_space);
    let y = y.clamp(area.position.y, area.position.y + vertical_space);
    let diameter = if setup || compact {
        height as i32
    } else {
        (20.0 * scale).round() as i32
    };
    clip_toolbar(window, width as i32, height as i32, diameter)?;
    state.presentation.fetch_add(1, Ordering::AcqRel);
    unsafe {
        if minimized {
            let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
        }
        SetWindowPos(
            window,
            HWND_TOPMOST,
            x,
            y,
            width as i32,
            height as i32,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    }
    .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn create_toolbar(app: &AppHandle, owner: &Arc<AtomicBool>) -> Result<bool, String> {
    let state = app.state::<ToolbarState>();
    let Ok(_guard) = state.create_lock.try_lock() else {
        return Ok(false);
    };
    if !wanted(app, owner)
        || quick_screenshot::capture_active(app)
        || app.get_webview_window(LABEL).is_some()
    {
        return Ok(false);
    }
    state.ready.store(false, Ordering::Release);
    #[cfg(test)]
    if state.fail_next_creation.swap(false, Ordering::AcqRel) {
        return Err("test WebView2 failure (0x8007139F)".into());
    }
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("recording-toolbar-webview");
    let builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("recording-toolbar.html".into()))
            .title("ToolKnit Recording Toolbar")
            .data_directory(directory)
            .inner_size(WIDTH, HEIGHT)
            .always_on_top(true)
            .decorations(false)
            .transparent(false)
            .resizable(false)
            .skip_taskbar(true)
            .shadow(false)
            .visible(false)
            .focused(false);
    let window = crate::platform::auxiliary_windows::match_shared_webview_profile(app, builder)
        .build()
        .map_err(|error| error.to_string())?;
    if let Err(error) = hwnd(&window).and_then(crate::platform::window_chrome::configure) {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(true)
}

#[cfg(windows)]
pub(super) fn watch(
    app: &AppHandle,
    stop: Arc<AtomicBool>,
    source: Option<String>,
    include_toolbar: bool,
    operation_id: Option<String>,
) {
    // Reposition the toolbar when a new recording starts.
    let state = app.state::<ToolbarState>();
    state.resize_revision.fetch_add(1, Ordering::AcqRel);
    state.compact.store(false, Ordering::Release);
    *state.recording_position.lock().unwrap() = None;
    app.state::<ToolbarState>()
        .reveal_requested
        .store(true, Ordering::Release);
    let app = app.clone();
    tauri::async_runtime::spawn(super::trace::scope(operation_id.clone(), async move {
        let mut create_failures = 0;
        let mut next_attempt = std::time::Instant::now();
        let position_reported = Arc::new(AtomicBool::new(false));
        let mut missing_since = None;
        let mut fallback_shown = false;
        let mut unresponsive_since = None;
        let mut rebuilds = 0;
        let center = source
            .as_deref()
            .and_then(super::windows_capture::source_center);
        loop {
            {
                let state = app.state::<RecordingState>();
                let recording = state.lock();
                if recording.phase == Phase::Recording
                    && recording
                        .stop
                        .as_ref()
                        .is_some_and(|current| Arc::ptr_eq(current, &stop))
                {
                    let elapsed = recording.timeline.lock().elapsed(std::time::Instant::now());
                    recording
                        .timeline
                        .update_video_health(elapsed.as_millis() as u64);
                }
            }
            let owner = stop.clone();
            let position_reported = position_reported.clone();
            let operation_id = operation_id.clone();
            let visible = shortcuts::on_main_thread(&app, move |app| {
                {
                    let state = app.state::<RecordingState>();
                    let recording = state.lock();
                    let current = recording
                        .stop
                        .as_ref()
                        .or_else(|| recording.setup.as_ref().map(|s| &s.owner));
                    if current.is_some_and(|current| !Arc::ptr_eq(current, &owner)) {
                        return Ok((false, true, false));
                    }
                }
                let finished = owner.load(Ordering::Acquire);
                let show_toolbar =
                    !finished && wanted(app, &owner) && !quick_screenshot::capture_active(app);
                let mut shown = false;
                if !show_toolbar {
                    hide(app);
                } else if app.state::<ToolbarState>().ready.load(Ordering::Acquire) {
                    if let Some(toolbar) = app.get_webview_window(LABEL) {
                        let reveal = app
                            .state::<ToolbarState>()
                            .reveal_requested
                            .swap(false, Ordering::AcqRel);
                        if let Err(error) = show(app, &toolbar, center, reveal, include_toolbar) {
                            if !position_reported.swap(true, Ordering::AcqRel) {
                                super::trace::worker(operation_id, || {
                                    super::diagnostics::warn(
                                        "TK-REC-005",
                                        "toolbar-position",
                                        error,
                                    )
                                });
                            }
                        } else {
                            shown = true;
                            position_reported.store(false, Ordering::Release);
                        }
                    }
                }
                Ok((show_toolbar, finished, shown))
            })
            .await;
            // Keep a stop button accessible even when WebView2 cannot create or
            // display the floating controls. Never reopen a background hotkey session.
            if matches!(visible, Ok((true, false, false))) && !fallback_shown {
                let since = missing_since.get_or_insert_with(std::time::Instant::now);
                if since.elapsed() >= Duration::from_secs(4) {
                    let state = app.state::<RecordingState>();
                    let recording = state.lock();
                    if recording.hidden_for_capture
                        && recording
                            .stop
                            .as_ref()
                            .is_some_and(|current| Arc::ptr_eq(current, &stop))
                    {
                        let timeline = recording.timeline.clone();
                        drop(recording);
                        restore_page(&app, timeline, None);
                        fallback_shown = true;
                    }
                }
            } else {
                missing_since = None;
            }
            // A WebView can exist without completing boot, or stop painting after
            // being hidden. Do not treat a visible HWND as a usable control bar.
            let toolbar_state = app.state::<ToolbarState>();
            let waiting = matches!(visible, Ok((true, false, shown)) if
                !toolbar_state.ready.load(Ordering::Acquire) ||
                (shown && toolbar_state.presentation.load(Ordering::Acquire)
                    != toolbar_state.painted.load(Ordering::Acquire)));
            if waiting && app.get_webview_window(LABEL).is_some() && rebuilds < 2 {
                let since = unresponsive_since.get_or_insert_with(std::time::Instant::now);
                if since.elapsed() >= Duration::from_secs(3) {
                    let owner = stop.clone();
                    let _ = shortcuts::on_main_thread(&app, move |app| {
                        let state = app.state::<ToolbarState>();
                        if wanted(app, &owner)
                            && !quick_screenshot::capture_active(app)
                            && (!state.ready.load(Ordering::Acquire)
                                || state.presentation.load(Ordering::Acquire)
                                    != state.painted.load(Ordering::Acquire))
                        {
                            if let Some(toolbar) = app.get_webview_window(LABEL) {
                                hide(app);
                                state.ready.store(false, Ordering::Release);
                                toolbar.destroy().map_err(|e| e.to_string())?;
                            }
                        }
                        Ok(())
                    })
                    .await;
                    rebuilds += 1;
                    unresponsive_since = None;
                }
            } else {
                unresponsive_since = None;
            }
            match visible {
                Err(error) => {
                    super::diagnostics::warn("TK-REC-005", "toolbar-show", error);
                    break;
                }
                Ok((_, true, _)) => break,
                Ok((true, false, false)) if app.get_webview_window(LABEL).is_none() => {
                    let now = std::time::Instant::now();
                    if app
                        .state::<ToolbarState>()
                        .reveal_requested
                        .swap(false, Ordering::AcqRel)
                    {
                        create_failures = 0;
                        next_attempt = now;
                    }
                    if create_failures < MAX_CREATE_ATTEMPTS && now >= next_attempt {
                        let owner = stop.clone();
                        match shortcuts::on_main_thread(&app, move |app| {
                            create_toolbar(app, &owner)
                        })
                        .await
                        {
                            Ok(true) => {
                                let stage = if create_failures == 0 {
                                    "toolbar-create"
                                } else {
                                    "toolbar-create-retry"
                                };
                                super::trace::stage("recording", stage, "ok");
                                create_failures = 0;
                            }
                            Ok(false) => {}
                            Err(error) => {
                                create_failures += 1;
                                next_attempt = std::time::Instant::now()
                                    + Duration::from_millis(400 * u64::from(create_failures));
                                if create_failures < MAX_CREATE_ATTEMPTS {
                                    super::diagnostics::warn_nonblocking(
                                        "TK-REC-005",
                                        "toolbar-create",
                                        "toolbarCreateRetry",
                                        error,
                                    );
                                } else {
                                    super::diagnostics::warn_code(
                                        "TK-REC-005",
                                        "toolbar-create",
                                        "toolbarCreateFailed",
                                        error,
                                    );
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }));
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Ready,
    Compact { value: bool, animate: bool },
    Painted(u32),
    Status,
    Start,
    DismissSetup,
    TogglePause,
    Stop,
    Mark,
    CycleAnnotation,
    SetAnnotation,
    ClearAnnotations,
    UndoAnnotation,
    ToggleMicrophone,
    ToggleSystemSound,
    ToggleCamera,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToolbarStatus {
    compact: bool,
    presentation: u32,
    phase: Phase,
    #[cfg(windows)]
    setup: bool,
    #[cfg(windows)]
    dark: bool,
    #[cfg(windows)]
    theme_color: Option<String>,
    #[cfg(windows)]
    can_start: bool,
    #[cfg(windows)]
    countdown: u8,
    elapsed_ms: u64,
    lang: &'static str,
    low_space: bool,
    video_stalled: bool,
    marker_count: usize,
    last_marker_ms: Option<u64>,
    annotation: super::Annotation,
    camera_configured: bool,
    camera_visible: bool,
    annotation_count: usize,
    microphone: super::AudioStatus,
    system_sound: super::AudioStatus,
}

#[tauri::command]
pub(crate) fn screen_recording_toolbar(
    app: AppHandle,
    window: WebviewWindow,
    action: Action,
    annotation: Option<Annotation>,
) -> Result<ToolbarStatus, &'static str> {
    if window.label() != LABEL {
        return Err("unavailable");
    }
    match action {
        Action::Compact { value, animate } => {
            #[cfg(windows)]
            resize_controls(&app, value, animate)?;
            #[cfg(not(windows))]
            let _ = (value, animate);
        }
        Action::Ready => app
            .state::<ToolbarState>()
            .ready
            .store(true, Ordering::Release),
        Action::Painted(id) => {
            let state = app.state::<ToolbarState>();
            if id == state.presentation.load(Ordering::Acquire) {
                state.painted.store(id, Ordering::Release);
            }
        }
        Action::Status => {}
        Action::DismissSetup => {
            #[cfg(windows)]
            {
                use tauri::Emitter;
                if app.state::<RecordingState>().lock().setup.is_some() {
                    app.emit_to("main", "recording-toolbar-dismiss", ())
                        .map_err(|_| "unavailable")?;
                }
            }
        }
        Action::Start => {
            #[cfg(windows)]
            {
                use tauri::Emitter;
                let state = app.state::<RecordingState>();
                let recording = state.lock();
                if recording.exiting
                    || recording.picking_region
                    || !recording
                        .setup
                        .as_ref()
                        .is_some_and(|setup| setup.can_start)
                {
                    return Err("busy");
                }
                drop(recording);
                app.emit_to("main", "recording-toolbar-start", ())
                    .map_err(|_| "unavailable")?;
            }
        }
        Action::TogglePause => toggle_pause(&app),
        Action::Stop => request_stop(&app),
        Action::Mark => super::mark(&app),
        Action::CycleAnnotation => super::cycle_annotation(&app),
        Action::SetAnnotation => {
            let annotation = annotation.ok_or("invalidVisuals")?;
            edit_annotations(&app, |controls| controls.annotation = annotation);
        }
        Action::ClearAnnotations => {
            edit_annotations(&app, |controls| {
                controls.clear_annotations = true;
                controls.undo_annotations = 0;
            });
        }
        Action::UndoAnnotation => edit_annotations(&app, |controls| {
            controls.undo_annotations =
                (controls.undo_annotations + 1).min(controls.annotation_count);
        }),
        Action::ToggleMicrophone | Action::ToggleSystemSound => {
            let state = app.state::<RecordingState>();
            let recording = state.lock();
            if matches!(recording.phase, Phase::Recording | Phase::Paused) {
                if let Some(mut controls) = recording
                    .controls
                    .as_ref()
                    .and_then(|value| value.lock().ok())
                {
                    let audio = if matches!(action, Action::ToggleMicrophone) {
                        &mut controls.microphone
                    } else {
                        &mut controls.system_sound
                    };
                    if audio.enabled && !audio.disconnected {
                        audio.muted = !audio.muted;
                        audio.changed_at = Some(std::time::Instant::now());
                        audio.level = 0.0;
                    }
                }
            }
        }
        Action::ToggleCamera => super::toggle_camera(&app),
    }
    let state = app.state::<RecordingState>();
    let lang = quick_screenshot::auxiliary_language(&app);
    let recording = state.lock();
    let status = recording.status();
    let controls = recording
        .controls
        .as_ref()
        .and_then(|value| value.lock().ok());
    Ok(ToolbarStatus {
        compact: app.state::<ToolbarState>().compact.load(Ordering::Acquire),
        presentation: app
            .state::<ToolbarState>()
            .presentation
            .load(Ordering::Acquire),
        phase: recording.phase,
        #[cfg(windows)]
        setup: recording.setup.is_some(),
        #[cfg(windows)]
        dark: recording.toolbar_dark,
        #[cfg(windows)]
        theme_color: recording.toolbar_color.clone(),
        #[cfg(windows)]
        can_start: recording
            .setup
            .as_ref()
            .is_some_and(|setup| setup.can_start),
        #[cfg(windows)]
        countdown: recording.setup.as_ref().map_or(0, |setup| setup.countdown),
        elapsed_ms: status.elapsed_ms,
        lang,
        low_space: recording.low_space(),
        video_stalled: status.video_stalled,
        marker_count: status.marker_count,
        last_marker_ms: status.markers.last().copied(),
        annotation: status.annotation,
        camera_configured: status.camera_configured,
        camera_visible: status.camera_visible,
        annotation_count: controls.as_ref().map_or(0, |value| value.annotation_count),
        microphone: controls
            .as_ref()
            .map_or_else(Default::default, |value| value.microphone),
        system_sound: controls
            .as_ref()
            .map_or_else(Default::default, |value| value.system_sound),
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::time::Instant;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetWindowLongW, GWL_STYLE, SWP_NOMOVE, SWP_NOSIZE, SW_MINIMIZE, WDA_NONE,
        WS_CAPTION, WS_SYSMENU,
    };

    // Inspect only the synthetic launcher's client area. A valid HWND, UIA
    // tree and even a completed requestAnimationFrame can still be all black.
    fn launcher_contrast(window: HWND) -> Result<bool, String> {
        use windows::Win32::Graphics::{
            Dwm::DwmFlush,
            Gdi::{GetDC, GetPixel, ReleaseDC},
        };
        let mut rect = RECT::default();
        unsafe {
            GetWindowRect(window, &mut rect).map_err(|e| e.to_string())?;
            DwmFlush().map_err(|e| e.to_string())?;
            let dc = GetDC(None);
            let mut contrast = [false; 2];
            for (i, (from, to)) in [(10, 56), (68, 90)].into_iter().enumerate() {
                let mut min = 765;
                let mut max = 0;
                let y = (rect.top + rect.bottom) / 2;
                for x in (from..to).step_by(2) {
                    let color = GetPixel(dc, rect.left + (rect.right - rect.left) * x / 100, y).0;
                    if color == u32::MAX {
                        continue;
                    }
                    let value = (color & 255) + ((color >> 8) & 255) + ((color >> 16) & 255);
                    min = min.min(value);
                    max = max.max(value);
                }
                contrast[i] = max > min + 90;
            }
            ReleaseDC(None, dc);
            Ok(contrast == [true, true])
        }
    }

    #[test]
    #[ignore = "requires a visible Windows desktop and WebView2"]
    fn native_launcher_reopen_pixels() {
        let mut context = tauri::generate_context!();
        context.config_mut().identifier =
            format!("com.toolknit.launcher-test-{}", std::process::id());
        context.config_mut().app.windows[0].visible = false;
        let test = tauri::Builder::default()
            .any_thread()
            .manage(RecordingState::default())
            .manage(ToolbarState::default())
            .manage(crate::platform::auxiliary_windows::Registry::default())
            .invoke_handler(tauri::generate_handler![screen_recording_toolbar])
            .setup(|app| {
                let app = app.handle().clone();
                register_capture_group(&app);
                app.state::<RecordingState>().lock().toolbar_color = Some("#905226".to_string());
                *app.state::<ToolbarState>().setup_position.lock().unwrap() = Some((300, 100));
                tauri::async_runtime::spawn(async move {
                    let result = async {
                        for i in 0..50 {
                            setup(&app, true, true, i % 2 == 1);
                            let toolbar = wait_for_visibility(&app, true).await?;
                            let handle = hwnd(&toolbar)?;
                            let state = app.state::<ToolbarState>();
                            let start = Instant::now();
                            loop {
                                if state.painted.load(Ordering::Acquire)
                                    == state.presentation.load(Ordering::Acquire)
                                    && launcher_contrast(handle)?
                                {
                                    break;
                                }
                                if start.elapsed() > Duration::from_secs(2) {
                                    return Err(format!(
                                        "Missing toolbar contrast or frame on reveal {i}"
                                    ));
                                }
                                tokio::time::sleep(Duration::from_millis(60)).await;
                            }
                            if i == 0 || i == 49 {
                                let hold = quick_screenshot::test_capture_visibility(&app).await?;
                                wait_for_visibility(&app, false).await?;
                                if i == 49 {
                                    setup(&app, false, false, false);
                                }
                                drop(hold);
                                if i == 0 {
                                    wait_for_visibility(&app, true).await?;
                                } else {
                                    tokio::time::sleep(Duration::from_millis(400)).await;
                                    if unsafe { IsWindowVisible(handle).as_bool() } {
                                        return Err(
                                            "Closing during screenshot restored the launcher"
                                                .into(),
                                        );
                                    }
                                }
                            }
                            setup(&app, i < 30, false, false);
                            wait_for_visibility(&app, false).await?;
                        }
                        Ok::<_, String>(())
                    }
                    .await;
                    if let Err(error) = result {
                        eprintln!("Launcher regression: {error}");
                        app.exit(1);
                    } else {
                        app.exit(0);
                    }
                });
                Ok(())
            })
            .build(context)
            .unwrap();
        assert_eq!(test.run_return(|_, _| {}), 0);
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop and WebView2"]
    fn native_toolbar_visibility_and_capture() {
        let mut context = tauri::generate_context!();
        context.config_mut().identifier =
            format!("com.toolknit.recording-toolbar-test-{}", std::process::id());
        context.config_mut().app.windows[0].visible = false;
        let test = tauri::Builder::default()
            .any_thread()
            .plugin(tauri_plugin_log::Builder::default().build())
            .manage(RecordingState::default())
            .manage(ToolbarState::default())
            .invoke_handler(tauri::generate_handler![screen_recording_toolbar])
            .setup(|app| {
                let app = app.handle().clone();
                let main = app.get_webview_window("main").unwrap();
                let stop = Arc::new(AtomicBool::new(false));
                {
                    let state = app.state::<RecordingState>();
                    let mut recording = state.lock();
                    recording.stop = Some(stop.clone());
                    recording.timeline.lock().start(Instant::now());
                    recording.phase = Phase::Recording;
                    recording.controls = Some(Arc::new(std::sync::Mutex::new(Default::default())));
                }
                app.state::<ToolbarState>().fail_next_creation.store(true, Ordering::Release);
                watch(&app, stop.clone(), None, true, super::super::trace::operation(None));
                tauri::async_runtime::spawn(async move {
                    let result = async {
                        let target = wait_for_visibility(&app, true).await?;
                        if app.state::<ToolbarState>().fail_next_creation.load(Ordering::Acquire) {
                            return Err("The injected toolbar creation failure was not exercised".into());
                        }
                        let handle = hwnd(&target)?;
                        let mut client = RECT::default();
                        unsafe { GetClientRect(handle, &mut client) }
                            .map_err(|error| error.to_string())?;
                        let style = unsafe { GetWindowLongW(handle, GWL_STYLE) } as u32;
                        if style & (WS_CAPTION.0 | WS_SYSMENU.0) != 0
                            || client.right < 8 * client.bottom
                        {
                            return Err("The recording toolbar still has a system frame or is not horizontal".into());
                        }
                        let mut affinity = 0;
                        unsafe { GetWindowDisplayAffinity(hwnd(&target)?, &mut affinity) }
                            .map_err(|error| error.to_string())?;
                        if affinity != WDA_NONE.0 {
                            return Err("The recording toolbar is missing from desktop capture".into());
                        }
                        if let Some(ffmpeg) = std::env::var_os("TOOLKNIT_RECORDING_TEST_FFMPEG") {
                            verify_export(&app, &target, ffmpeg).await?;
                        }
                        for mode in [
                            Annotation::Rectangle,
                            Annotation::Ellipse,
                            Annotation::Arrow,
                            Annotation::Pointer,
                            Annotation::Eraser,
                            Annotation::Move,
                            Annotation::Off,
                        ] {
                            let status = screen_recording_toolbar(
                                app.clone(),
                                target.clone(),
                                Action::SetAnnotation,
                                Some(mode),
                            )?;
                            if status.annotation != mode {
                                return Err(
                                    "The toolbar did not select the requested annotation".into()
                                );
                            }
                        }
                        screen_recording_toolbar(
                            app.clone(),
                            target.clone(),
                            Action::ClearAnnotations,
                            None,
                        )?;
                        for cycle in 0..50 {
                            for value in [true, false] {
                                let status = screen_recording_toolbar(app.clone(), target.clone(),
                                    Action::Compact { value, animate: cycle == 0 }, None)?;
                                if status.compact != value { return Err("Wrong compact state".into()); }
                                let scale = target.scale_factor().map_err(|e| e.to_string())?;
                                let (w,h) = if value { MINI } else { (WIDTH, HEIGHT) };
                                let started = Instant::now();
                                loop {
                                    let size = target.inner_size().map_err(|e| e.to_string())?;
                                    if (size.width as f64 - w * scale).abs() <= 1.0
                                        && (size.height as f64 - h * scale).abs() <= 1.0 && within_work_area(&target) { break; }
                                    if started.elapsed() > Duration::from_secs(2) {
                                        return Err(format!("Toolbar resize failed at {cycle}: {size:?}"));
                                    }
                                    tokio::time::sleep(Duration::from_millis(20)).await;
                                }
                            }
                        }
                        let pause = screen_recording_toolbar(
                            app.clone(),
                            target.clone(),
                            Action::TogglePause,
                            None,
                        )?;
                        if pause.phase != Phase::Paused {
                            return Err("The toolbar failed to pause".into());
                        }
                        main.show().map_err(|error| error.to_string())?;
                        wait_for_visibility(&app, true).await?;
                        let window = hwnd(&target)?.0;
                        shortcuts::on_main_thread(&app, move |_| {
                            unsafe {
                                SetWindowPos(
                                    HWND(window),
                                    HWND::default(),
                                    -32000,
                                    -32000,
                                    0,
                                    0,
                                    SWP_NOACTIVATE
                                        | SWP_NOSIZE
                                        | windows::Win32::UI::WindowsAndMessaging::SWP_NOZORDER,
                                )
                            }
                            .map_err(|error| error.to_string())
                        })
                        .await?;
                        wait_for_visibility(&app, true).await?;
                        shortcuts::on_main_thread(&app, move |_| {
                            unsafe { ShowWindow(HWND(window), SW_MINIMIZE) };
                            if !unsafe { IsIconic(HWND(window)).as_bool() } {
                                return Err("Could not minimize the toolbar fixture".into());
                            }
                            Ok(())
                        })
                        .await?;
                        request_reveal(&app);
                        wait_for_visibility(&app, true).await?;
                        shortcuts::on_main_thread(&app, move |_| {
                            use windows::Win32::{
                                Foundation::POINT,
                                UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT},
                            };
                            let mut toolbar_bounds = RECT::default();
                            unsafe {
                                GetWindowRect(HWND(window), &mut toolbar_bounds)
                                    .map_err(|error| error.to_string())?;
                            }
                            let point = POINT {
                                x: (toolbar_bounds.left + toolbar_bounds.right) / 2,
                                y: (toolbar_bounds.top + toolbar_bounds.bottom) / 2,
                            };
                            if unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) }
                                != HWND(window)
                            {
                                return Err("Another window covers the recording toolbar".into());
                            }
                            Ok(())
                        })
                        .await?;
                        main.hide().map_err(|error| error.to_string())?;
                        wait_for_visibility(&app, true).await?;
                        let stopped =
                            screen_recording_toolbar(app.clone(), target, Action::Stop, None)?;
                        if stopped.phase != Phase::Saving || !stop.load(Ordering::Acquire) {
                            return Err("The toolbar failed to stop".into());
                        }
                        wait_for_visibility(&app, false).await?;
                        {
                            let state = app.state::<RecordingState>();
                            let mut recording = state.lock();
                            recording.stop = None;
                            recording.phase = Phase::Saved;
                            recording.controls = None;
                        }
                        main.show().map_err(|error| error.to_string())?;
                        setup(&app, true, true, false);
                        let setup_window = wait_for_visibility(&app, true).await?;
                        let status = screen_recording_toolbar(app.clone(), setup_window.clone(), Action::Status, None)?;
                        if !status.setup || status.can_start || !main.is_visible().unwrap_or(false) {
                            return Err("Setup must show both windows and wait for valid settings".into());
                        }
                        setup(&app, true, false, true);
                        wait_for_visibility(&app, false).await?;
                        if !app.state::<RecordingState>().lock().page_open {
                            return Err("Dismissing the launcher also closed the recording page".into());
                        }
                        setup(&app, true, true, true);
                        wait_for_visibility(&app, true).await?;
                        if !screen_recording_toolbar(app.clone(), setup_window.clone(), Action::Status, None)?.dark {
                            return Err("The toolbar did not receive the current theme".into());
                        }
                        main.minimize().map_err(|error| error.to_string())?;
                        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                        if !main.is_minimized().unwrap_or(false) || !setup_window.is_visible().unwrap_or(false) {
                            return Err("Minimizing the main window hid the setup toolbar".into());
                        }
                        setup(&app, false, false, false);
                        wait_for_visibility(&app, false).await?;
                        main.unminimize().map_err(|error| error.to_string())?;
                        setup(&app, true, true, false);
                        wait_for_visibility(&app, true).await?;
                        let next = Arc::new(AtomicBool::new(false));
                        let timeline = {
                            let state = app.state::<RecordingState>();
                            let mut recording = state.lock();
                            recording.setup.take().unwrap().owner.store(true, Ordering::Release);
                            recording.stop = Some(next.clone());
                            recording.phase = Phase::Starting;
                            recording.timeline.clone()
                        };
                        use super::super::{RecordingOptions, StartOrigin};
                        let prepare = |origin, options: RecordingOptions| {
                            let worker = app.clone();
                            let owner = next.clone();
                            tauri::async_runtime::spawn_blocking(move || prepare_capture(&worker, owner, origin, &options))
                        };
                        prepare(StartOrigin::Hotkey, RecordingOptions::default()).await.map_err(|e| e.to_string())?;
                        if !main.is_visible().unwrap_or(false) || main.is_minimized().unwrap_or(true) {
                            return Err("A hotkey recording changed the visible main window".into());
                        }
                        main.hide().map_err(|e| e.to_string())?;
                        for origin in [StartOrigin::Hotkey, StartOrigin::Page] {
                            prepare(origin, RecordingOptions::default()).await.map_err(|e| e.to_string())?;
                            finish_capture(&app, timeline.clone(), true);
                            shortcuts::on_main_thread(&app, |_| Ok(())).await?;
                            if main.is_visible().unwrap_or(true) {
                                return Err("An already hidden window was restored".into());
                            }
                        }
                        for mask in 0..8 {
                            let (hide_main, minimize, show) = (mask & 1 != 0, mask & 2 != 0, mask & 4 != 0);
                            let handle = app.clone();
                            shortcuts::on_main_thread(&app, move |_| {
                                super::super::super::runner::show_main_window(&handle);
                                Ok(())
                            }).await?;
                            let options = RecordingOptions {
                                hide_main_on_start: hide_main,
                                minimize_main_on_start: minimize,
                                show_main_on_finish: show,
                                ..Default::default()
                            };
                            prepare(StartOrigin::Page, options).await.map_err(|e| e.to_string())?;
                            wait_for_visibility(&app, false).await?;
                            tokio::time::sleep(Duration::from_millis(180)).await;
                            let visible = main.is_visible().map_err(|e|e.to_string())?;
                            let iconic = main.is_minimized().map_err(|e|e.to_string())?;
                            println!("Window hide={hide_main} minimize={minimize} show={show}: visible={visible}, minimized={iconic}");
                            if visible == hide_main || (!hide_main && iconic != minimize) {
                                return Err(format!("Wrong window state after start, combination {mask}"));
                            }
                            finish_capture(&app, Arc::new(Default::default()), true);
                            shortcuts::on_main_thread(&app, |_| Ok(())).await?;
                            if main.is_visible().ok() != Some(visible) || main.is_minimized().ok() != Some(iconic) {
                                return Err("Stale completion changed the current window".into());
                            }
                            if !hide_main && !minimize {
                                main.minimize().map_err(|e| e.to_string())?;
                                tokio::time::sleep(Duration::from_millis(150)).await;
                            }
                            finish_capture(&app, timeline.clone(), show);
                            shortcuts::on_main_thread(&app, |_| Ok(())).await?;
                            tokio::time::sleep(Duration::from_millis(180)).await;
                            let restored = main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(true);
                            if restored != show || (!show && hide_main && main.is_visible().unwrap_or(true)) {
                                return Err(format!("Wrong final window state, combination {mask}"));
                            }
                        }
                        app.state::<RecordingState>().lock().stop = None;
                        Ok::<_, String>(())
                    }
                    .await;
                    if let Err(error) = result {
                        eprintln!("Recording toolbar integration test failed: {error}");
                        app.exit(1);
                    } else {
                        app.exit(0);
                    }
                });
                Ok(())
            })
            .build(context)
            .unwrap();
        assert_eq!(test.run_return(|_, _| {}), 0);
    }

    async fn wait_for_visibility(app: &AppHandle, visible: bool) -> Result<WebviewWindow, String> {
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                if let Some(window) = app.get_webview_window(LABEL) {
                    let handle = hwnd(&window)?;
                    let shown = unsafe { IsWindowVisible(handle).as_bool() };
                    if (visible && shown && !unsafe { IsIconic(handle).as_bool() } && within_work_area(&window))
                        || (!visible && !shown)
                    {
                        return Ok(window);
                    }
                }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        })
        .await
        .map_err(|_| {
            let ready = app.state::<ToolbarState>().ready.load(Ordering::Acquire);
            let exists = app.get_webview_window(LABEL).is_some();
            format!("Timed out waiting for toolbar visibility={visible}, ready={ready}, exists={exists}")
        })?
    }

    async fn verify_export(
        app: &AppHandle,
        toolbar: &WebviewWindow,
        ffmpeg: std::ffi::OsString,
    ) -> Result<(), String> {
        use crate::native_runtime::screen_recording::windows_capture;
        use crate::native_runtime::screen_recording::{AudioOptions, RecordingTimeline, Rect};
        use windows::{
            core::w,
            Win32::{
                Foundation::RECT,
                Graphics::Dwm::DwmFlush,
                UI::WindowsAndMessaging::{
                    CreateWindowExW, DestroyWindow, GetWindowRect, WDA_NONE, WINDOW_STYLE,
                    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
                },
            },
        };

        let target = hwnd(toolbar)?.0;
        let (backdrop, area) = shortcuts::on_main_thread(app, move |_| {
            let target = HWND(target);
            let mut bounds = RECT::default();
            unsafe { GetWindowRect(target, &mut bounds) }.map_err(|error| error.to_string())?;
            let (width, height) = (bounds.right - bounds.left, bounds.bottom - bounds.top);
            if width <= 32 || height <= 32 {
                return Err("Toolbar is too small for the recording fixture".into());
            }
            const SS_WHITERECT: WINDOW_STYLE = WINDOW_STYLE(0x6);
            // Cover the entire sampled area before recording any pixels.
            let backdrop = unsafe {
                CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
                    w!("STATIC"),
                    w!("ToolKnit recording test backdrop"),
                    WS_POPUP | SS_WHITERECT,
                    bounds.left,
                    bounds.top,
                    width,
                    height,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if backdrop.0 == 0 {
                return Err("Could not create the white test backdrop".into());
            }
            if let Err(error) = unsafe {
                SetWindowPos(
                    backdrop,
                    target,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                )
            } {
                let _ = unsafe { DestroyWindow(backdrop) };
                return Err(error.to_string());
            }
            // Sample only the interior, away from any system-drawn window edge.
            Ok((
                backdrop.0,
                Rect {
                    x: bounds.left + 8,
                    y: bounds.top + 8,
                    width: (width as u32 - 16) & !1,
                    height: (height as u32 - 16) & !1,
                },
            ))
        })
        .await?;

        let result = async {
            let relative = Rect {
                x: 0,
                y: 0,
                width: area.width,
                height: area.height,
            };
            let region = windows_capture::select_region(&area, &relative)?;
            for excluded in [false, true] {
                let toolbar = toolbar.clone();
                shortcuts::on_main_thread(app, move |app| {
                    show(app, &toolbar, None, true, !excluded)?;
                    let mut affinity = 0;
                    let requested = if excluded {
                        WDA_EXCLUDEFROMCAPTURE
                    } else {
                        WDA_NONE
                    };
                    let window = hwnd(&toolbar)?;
                    unsafe { GetWindowDisplayAffinity(window, &mut affinity) }
                        .map_err(|error| error.to_string())?;
                    if affinity != requested.0 {
                        return Err("Toolbar affinity did not match the recording setting".into());
                    }
                    unsafe { DwmFlush() }.map_err(|error| error.to_string())
                })
                .await?;
                tokio::time::sleep(Duration::from_millis(180)).await;
                let target_region = region.clone();
                let decoder = ffmpeg.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let mut nonce = [0; 8];
                    getrandom::getrandom(&mut nonce).map_err(|error| error.to_string())?;
                    let path = std::env::temp_dir()
                        .join(format!("toolknit-toolbar-{}.mp4", hex::encode(nonce)));
                    let stop = AtomicBool::new(false);
                    let timeline = Arc::new(RecordingTimeline::default());
                    let recording = std::thread::scope(|scope| {
                        windows_capture::record(
                            &stop,
                            &timeline,
                            &target_region.display,
                            path.to_str().ok_or("Invalid test output path")?,
                            AudioOptions::default(),
                            &super::super::RecordingOptions::default(),
                            Some(&target_region),
                            &std::sync::atomic::AtomicU64::new(u64::MAX),
                            || {
                                scope.spawn(|| {
                                    std::thread::sleep(Duration::from_millis(650));
                                    stop.store(true, Ordering::Release);
                                });
                            },
                            || {},
                        )
                    });
                    let result = recording
                        .and_then(|saved| match saved {
                            Some((_, None)) => Ok(()),
                            _ => Err("Toolbar test recording was interrupted"),
                        })
                        .map_err(str::to_string)
                        .and_then(|()| {
                            verify_frames(
                                &decoder,
                                &path,
                                relative.width,
                                relative.height,
                                excluded,
                            )
                        });
                    let _ = std::fs::remove_file(path);
                    result
                })
                .await
                .map_err(|error| error.to_string())??;
            }
            let (x, y) = (area.x - 8, area.y + area.height as i32 + 24);
            shortcuts::on_main_thread(app, move |_| {
                unsafe {
                    SetWindowPos(
                        HWND(target),
                        HWND_TOPMOST,
                        x,
                        y,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOSIZE,
                    )
                }
                .map_err(|error| error.to_string())
            })
            .await?;
            let controls = Arc::new(std::sync::Mutex::new(super::super::LiveControls {
                toolbar_window: HWND(target),
                ..Default::default()
            }));
            app.state::<RecordingState>().lock().controls = Some(controls.clone());
            for full_screen in [false, true] {
                let app = app.clone();
                let toolbar = toolbar.clone();
                let controls = controls.clone();
                let decoder = ffmpeg.clone();
                let region = region.clone();
                let area = area.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    verify_annotations(
                        &app,
                        &toolbar,
                        &decoder,
                        &area,
                        &region,
                        controls,
                        full_screen,
                    )
                })
                .await
                .map_err(|error| error.to_string())??;
            }
            Ok::<_, String>(())
        }
        .await;

        let _ = shortcuts::on_main_thread(app, move |_| {
            unsafe { SetWindowDisplayAffinity(HWND(target), WDA_NONE) }
                .map_err(|error| error.to_string())?;
            unsafe { DestroyWindow(HWND(backdrop)) }.map_err(|error| error.to_string())
        })
        .await;
        result
    }

    fn verify_annotations(
        app: &AppHandle,
        toolbar: &WebviewWindow,
        ffmpeg: &std::ffi::OsStr,
        area: &super::super::Rect,
        region: &super::super::Region,
        controls: Arc<std::sync::Mutex<super::super::LiveControls>>,
        full_screen: bool,
    ) -> Result<(), String> {
        use super::super::{windows_capture, AudioOptions, RecordingOptions, RecordingTimeline};
        use windows::Win32::{
            Foundation::POINT,
            Graphics::{
                Dwm::DwmFlush,
                Gdi::{GetDC, GetPixel, ReleaseDC},
            },
            UI::{
                Input::KeyboardAndMouse::{
                    mouse_event, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
                    MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK,
                },
                WindowsAndMessaging::{
                    GetCursorPos, GetSystemMetrics, SetCursorPos, SM_CXVIRTUALSCREEN,
                    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
                },
            },
        };

        let pause = |ms| std::thread::sleep(Duration::from_millis(ms));
        let desktop_pixel = |x, y| unsafe {
            DwmFlush().map_err(|error| error.to_string())?;
            let desktop = GetDC(None);
            let pixel = GetPixel(desktop, x, y).0;
            ReleaseDC(None, desktop);
            Ok::<_, String>(pixel)
        };
        let exercise = || {
            let mut original = POINT::default();
            unsafe { GetCursorPos(&mut original) }.map_err(|error| error.to_string())?;
            let input = (|| {
                let draw = |kind, index: i32| {
                    screen_recording_toolbar(
                        app.clone(),
                        toolbar.clone(),
                        Action::SetAnnotation,
                        Some(kind),
                    )?;
                    let x = area.x + area.width as i32 * index / 4 + 20;
                    let y = area.y + 5;
                    unsafe { SetCursorPos(x, y) }.map_err(|error| error.to_string())?;
                    pause(110);
                    unsafe { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0) };
                    pause(100);
                    unsafe { SetCursorPos(x + 48, y + 20) }.map_err(|error| error.to_string())?;
                    pause(150);
                    let stroke_y = if kind == Annotation::Arrow { y + 10 } else { y };
                    // Wait for the compositor to present the stroke on busy desktops.
                    let deadline = Instant::now() + Duration::from_millis(600);
                    let mut pixel = desktop_pixel(x + 24, stroke_y)?;
                    while pixel != 0x20caff && Instant::now() < deadline {
                        pause(16);
                        pixel = desktop_pixel(x + 24, stroke_y)?;
                    }
                    if pixel != 0x20caff {
                        return Err(format!(
                            "The desktop preview during drag {index} returned pixel #{pixel:08x}"
                        ));
                    }
                    let before = screen_recording_toolbar(
                        app.clone(),
                        toolbar.clone(),
                        Action::Status,
                        None,
                    )?
                    .annotation_count;
                    unsafe { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0) };
                    pause(220);
                    let status = screen_recording_toolbar(
                        app.clone(),
                        toolbar.clone(),
                        Action::Status,
                        None,
                    )?;
                    if status.annotation_count != before + 1 {
                        let mut actual = POINT::default();
                        unsafe { GetCursorPos(&mut actual) }.map_err(|error| error.to_string())?;
                        return Err(format!("No stroke reached the compositor, cursor={actual:?}, intended=({}, {})", x + 48, y + 20));
                    }
                    Ok::<_, String>(())
                };
                pause(150);
                draw(Annotation::Arrow, 0)?;
                draw(Annotation::Rectangle, 1)?;
                draw(Annotation::Ellipse, 2)?;
                pause(3400);
                let count = || {
                    Ok::<_, String>(
                        screen_recording_toolbar(
                            app.clone(),
                            toolbar.clone(),
                            Action::Status,
                            None,
                        )?
                        .annotation_count,
                    )
                };
                if count()? != 3 {
                    return Err("Annotations disappeared before an explicit erase".into());
                }
                screen_recording_toolbar(
                    app.clone(),
                    toolbar.clone(),
                    Action::SetAnnotation,
                    Some(Annotation::Move),
                )?;
                pause(110);
                let old_x = area.x + area.width as i32 / 4 + 44;
                let x = old_x + area.width as i32 / 2;
                let old_y = area.y + 5;
                let y = old_y + 8;
                unsafe { SetCursorPos(old_x, old_y) }.map_err(|error| error.to_string())?;
                unsafe { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0) };
                pause(120);
                unsafe { SetCursorPos(x, y) }.map_err(|error| error.to_string())?;
                pause(220);
                if desktop_pixel(x - 12, y)? != 0x20caff
                    || desktop_pixel(old_x - 12, old_y)? == 0x20caff
                {
                    return Err("The annotation did not follow the drag on the desktop".into());
                }
                unsafe { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0) };
                pause(220);
                if count()? != 3
                    || desktop_pixel(x - 12, y)? != 0x20caff
                    || desktop_pixel(x - 12, y + 20)? != 0x20caff
                {
                    return Err("The moved annotation did not keep its size and position".into());
                }
                screen_recording_toolbar(
                    app.clone(),
                    toolbar.clone(),
                    Action::SetAnnotation,
                    Some(Annotation::Eraser),
                )?;
                pause(110);
                let click = |y| {
                    unsafe { SetCursorPos(x, y) }.map_err(|error| error.to_string())?;
                    unsafe {
                        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
                        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                    }
                    pause(220);
                    Ok::<_, String>(())
                };
                click(y + 10)?;
                if count()? != 3 {
                    return Err(
                        "An eraser click in the empty rectangle interior removed an annotation"
                            .into(),
                    );
                }
                click(y)?;
                if count()? != 2 {
                    return Err("An eraser click on the rectangle outline must remove exactly one annotation".into());
                }
                draw(Annotation::Rectangle, 3)?;
                screen_recording_toolbar(
                    app.clone(),
                    toolbar.clone(),
                    Action::SetAnnotation,
                    Some(Annotation::Eraser),
                )?;
                pause(110);
                let erase_y = old_y + 10;
                unsafe { SetCursorPos(old_x, erase_y) }.map_err(|error| error.to_string())?;
                unsafe { mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0) };
                pause(120);
                // Inject a mouse move so the low-level hook sees the eraser gesture.
                unsafe {
                    let x = (x + 40 - GetSystemMetrics(SM_XVIRTUALSCREEN)) * 65536
                        / GetSystemMetrics(SM_CXVIRTUALSCREEN)
                        + 1;
                    let y = (erase_y - GetSystemMetrics(SM_YVIRTUALSCREEN)) * 65536
                        / GetSystemMetrics(SM_CYVIRTUALSCREEN)
                        + 1;
                    mouse_event(
                        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        x,
                        y,
                        0,
                        0,
                    );
                }
                pause(220);
                let middle = area.x + area.width as i32 / 2 + 44;
                if count()? != 1
                    || desktop_pixel(middle, old_y)? == 0x20caff
                    || desktop_pixel(x, old_y)? == 0x20caff
                    || desktop_pixel(area.x + 44, erase_y)? != 0x20caff
                {
                    return Err(
                        "The eraser sweep must remove both crossed shapes before mouse-up".into(),
                    );
                }
                unsafe { mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0) };
                draw(Annotation::Ellipse, 2)?;
                screen_recording_toolbar(
                    app.clone(),
                    toolbar.clone(),
                    Action::UndoAnnotation,
                    None,
                )?;
                pause(420);
                screen_recording_toolbar(
                    app.clone(),
                    toolbar.clone(),
                    Action::ClearAnnotations,
                    None,
                )?;
                pause(420);
                Ok::<_, String>(())
            })();
            unsafe {
                mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
                let _ = SetCursorPos(original.x, original.y);
            }
            input
        };

        let mut nonce = [0; 8];
        getrandom::getrandom(&mut nonce).map_err(|error| error.to_string())?;
        let path = std::env::temp_dir().join(format!("annotations-{}.mp4", hex::encode(nonce)));
        let timeline = Arc::new(RecordingTimeline::default());
        let stop = AtomicBool::new(false);
        let options = RecordingOptions {
            include_toolbar: false,
            stop_after_seconds: 11,
            ..Default::default()
        };
        let (action_result, completed) = std::sync::mpsc::channel();
        let result = std::thread::scope(|scope| {
            windows_capture::record_with_controls(
                &stop,
                &timeline,
                &region.display,
                path.to_str().ok_or("Invalid output path")?,
                AudioOptions::default(),
                &options,
                (!full_screen).then_some(region),
                &std::sync::atomic::AtomicU64::new(u64::MAX),
                controls,
                |_, _, _, _| {},
                || {
                    let result_sender = action_result.clone();
                    let exercise = &exercise;
                    let stop = &stop;
                    scope.spawn(move || {
                        let result = exercise();
                        if result.is_err() {
                            stop.store(true, Ordering::Release);
                        }
                        let _ = result_sender.send(result);
                    });
                },
                || {},
            )
        });
        let result = (|| {
            match result? {
                Some((_, None)) => {}
                _ => return Err("Annotation capture was interrupted".into()),
            }
            completed
                .try_recv()
                .map_err(|_| "Recording never started")??;
            let (mut width, mut height) = windows_capture::output_size((area.width, area.height));
            let mut area_width = area.width;
            let crop = full_screen.then(|| {
                // Decode just the test backdrop from the full monitor recording.
                let source = (region.bounds.width, region.bounds.height);
                let encoded = windows_capture::output_size(source);
                let (w, h) = windows_capture::fit_size(source, encoded);
                let x = (encoded.0 - w) / 2 + region.crop.x as u32 * w / source.0;
                let y = (encoded.1 - h) / 2 + region.crop.y as u32 * h / source.1;
                width = (area.width * w / source.0).max(1);
                height = (area.height * h / source.1).max(1);
                area_width = width;
                format!("crop={width}:{height}:{x}:{y}:exact=1")
            });
            let pixels = decode(ffmpeg, &path, crop.as_deref())?;
            let frame_bytes = width as usize * height as usize * 3;
            let states: Vec<u8> = pixels
                .chunks_exact(frame_bytes)
                .map(|frame| {
                    let mut counts = [0; 4];
                    for (i, color) in frame.chunks_exact(3).enumerate() {
                        let x = (i % width as usize)
                            .saturating_sub(((width - area_width) / 2) as usize);
                        let column = x * 4 / area_width as usize;
                        if column < counts.len()
                            && color[0] > 200
                            && color[1] > 140
                            && color[2] < 110
                        {
                            counts[column] += 1;
                        }
                    }
                    counts
                        .into_iter()
                        .enumerate()
                        .fold(0, |mask, (i, count)| mask | (u8::from(count > 10) << i))
                })
                .collect();
            let duration = timeline.lock().elapsed(Instant::now());
            if duration.abs_diff(Duration::from_secs(u64::from(options.stop_after_seconds)))
                > Duration::from_millis(300)
            {
                return Err(format!("Unexpected duration {duration:?} for timed stop"));
            }
            let expected: &[u8] = &[0, 1, 3, 7, 13, 5, 13, 1, 5, 1, 0];
            let mut cursor = 0;
            for state in &states {
                if expected.get(cursor) == Some(state) {
                    cursor += 1;
                }
            }
            if cursor != expected.len() || states.last() != Some(&0) {
                let mut changes = states;
                changes.dedup();
                return Err(format!(
                    "Annotation pixels did not follow expected sequence {expected:?}: {changes:?}"
                ));
            }
            if states.iter().filter(|&&mask| mask == 7).count() < 85 {
                return Err("Manual shapes disappeared before the eraser was used".into());
            }
            println!("Checked live desktop pixels and decoded persistent annotations, move, click-erase, drag-erase, undo and clear with full_screen={full_screen}: {expected:?}");
            Ok::<_, String>(())
        })();
        if result.is_ok() {
            let _ = std::fs::remove_file(path);
        } else {
            eprintln!("Annotation fixture retained at {}", path.display());
        }
        result
    }

    fn decode(
        ffmpeg: &std::ffi::OsStr,
        path: &std::path::Path,
        filter: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        let mut command = std::process::Command::new(ffmpeg);
        command
            .args(["-hide_banner", "-loglevel", "error", "-i"])
            .arg(path)
            .args(["-map", "0:v:0"]);
        if let Some(filter) = filter {
            command.args(["-vf", filter]);
        }
        let output = command
            .args(["-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            .output()
            .map_err(|error| error.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        Ok(output.stdout)
    }

    fn verify_frames(
        ffmpeg: &std::ffi::OsStr,
        path: &std::path::Path,
        width: u32,
        height: u32,
        excluded: bool,
    ) -> Result<(), String> {
        let pixels_rgb = decode(ffmpeg, path, None)?;
        let (encoded_width, encoded_height) =
            crate::native_runtime::screen_recording::windows_capture::output_size((width, height));
        let stride = encoded_width as usize * 3;
        let top = ((encoded_height - height) / 2) as usize;
        let left = ((encoded_width - width) / 2) as usize * 3;
        let pixels = width as usize * height as usize;
        let mut frames = pixels_rgb.chunks_exact(stride * encoded_height as usize);
        let frame_count = frames.len();
        if frame_count < 5 || !frames.remainder().is_empty() {
            return Err(format!(
                "Expected complete decoded frames, got {frame_count}"
            ));
        }
        let matches_backdrop = |frame: &[u8]| {
            let white_pixels = frame
                .chunks_exact(stride)
                .skip(top)
                .take(height as usize)
                .flat_map(|row| row[left..left + width as usize * 3].chunks_exact(3))
                .filter(|rgb| rgb.iter().all(|channel| *channel >= 245))
                .count();
            white_pixels * 100 >= pixels * 99
        };
        if !frames.all(|frame| matches_backdrop(frame) == excluded) {
            return Err(format!(
                "Unexpected pixels in export with toolbar exclusion={excluded}"
            ));
        }
        println!("Toolbar exclusion={excluded}: checked all {frame_count} decoded frames ({encoded_width}×{encoded_height}, selected area {width}×{height}).");
        Ok(())
    }
}
