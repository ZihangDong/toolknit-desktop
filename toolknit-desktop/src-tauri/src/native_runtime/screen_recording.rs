use super::core_runtime::capture_diagnostics as trace;
use super::quick_screenshot::Rect;
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Instant,
};
use tauri::{menu::MenuItem, AppHandle, Manager, WebviewWindow, Wry};

#[cfg(windows)]
mod annotation_input;
#[cfg(windows)]
mod annotation_overlay;
pub(super) mod diagnostics;
mod format;
mod history;
pub(super) mod hotkeys;
#[cfg(windows)]
mod media;
#[cfg(windows)]
mod pending_save;
#[cfg(windows)]
mod profiles;
mod timeline;
pub(super) mod toolbar;
#[cfg(windows)]
mod visuals;
#[cfg(windows)]
mod webcam;
#[cfg(windows)]
mod windows_capture;
#[cfg(windows)]
mod zoom;
use format::VideoOutput;
use timeline::RecordingTimeline;
#[cfg(windows)]
pub(super) use windows_capture::dispatch_encoder_preflight;

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Idle,
    Starting,
    Recording,
    Paused,
    Saving,
    Saved,
    Failed,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct AudioOptions {
    system_sound: bool,
    microphone: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct RecordingOptions {
    include_toolbar: bool,
    hide_main_on_start: bool,
    minimize_main_on_start: bool,
    show_main_on_finish: bool,
    frame_rate: u32,
    stop_after_seconds: u32,
    split_size_mb: u32,
    quality: Quality,
    cursor: Cursor,
    microphone_id: Option<String>,
    separate_tracks: bool,
    recoverable: bool,
    application_audio: bool,
    masks: Vec<NormalizedRect>,
    mask_size: Option<[u32; 2]>,
    camera: Option<NormalizedRect>,
    output: VideoOutput,
}

impl Default for RecordingOptions {
    fn default() -> Self {
        Self {
            include_toolbar: true,
            hide_main_on_start: true,
            minimize_main_on_start: true,
            show_main_on_finish: true,
            frame_rate: 30,
            stop_after_seconds: 0,
            split_size_mb: 0,
            quality: Quality::default(),
            cursor: Cursor::default(),
            microphone_id: None,
            separate_tracks: false,
            recoverable: false,
            application_audio: false,
            masks: Vec::new(),
            mask_size: None,
            camera: None,
            output: VideoOutput::default(),
        }
    }
}

impl RecordingOptions {
    fn validate_limits(&self) -> Result<(), &'static str> {
        if !(15..=240).contains(&self.frame_rate) {
            return Err("unsupportedFrameRate");
        }
        if self.stop_after_seconds > 86_400 || self.split_size_mb > 100_000 {
            return Err("invalidLimits");
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub(crate) struct NormalizedRect {
    x: u16,
    y: u16,
    width: u16,
    height: u16,
}

impl NormalizedRect {
    fn valid(self) -> bool {
        self.width > 0
            && self.height > 0
            && u32::from(self.x) + u32::from(self.width) <= 10000
            && u32::from(self.y) + u32::from(self.height) <= 10000
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Quality {
    Compact,
    #[default]
    Standard,
    High,
}

impl Quality {
    #[cfg(windows)]
    fn bitrate(self, frame_rate: u32) -> u32 {
        (f64::from(self.video().1) * (f64::from(frame_rate) / 30.0).sqrt().max(1.0)) as u32
    }

    #[cfg(windows)]
    fn video(self) -> (u32, u32) {
        match self {
            Self::Compact => (1280, 3_000_000),
            Self::Standard => (1920, 8_000_000),
            Self::High => (2560, 16_000_000),
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Cursor {
    #[default]
    Show,
    Hide,
    Highlight,
    Ring,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Region {
    display: String,
    bounds: Rect,
    crop: Rect,
}

pub(super) fn select_region(desktop: &Rect, selection: &Rect) -> Result<Region, &'static str> {
    #[cfg(windows)]
    return windows_capture::select_region(desktop, selection);
    #[cfg(not(windows))]
    {
        let _ = (desktop, selection);
        Err("unavailable")
    }
}

#[derive(Default)]
struct Recording {
    phase: Phase,
    frame_rate: u32,
    #[cfg(windows)]
    page_open: bool,
    #[cfg(windows)]
    toolbar_dark: bool,
    #[cfg(windows)]
    toolbar_color: Option<String>,
    auto_edit: bool,
    #[cfg(windows)]
    hidden_for_capture: bool,
    #[cfg(windows)]
    capture_page_owned: bool,
    #[cfg(windows)]
    setup: Option<toolbar::Setup>,
    stop: Option<Arc<AtomicBool>>,
    timeline: Arc<RecordingTimeline>,
    path: Option<String>,
    error: Option<&'static str>,
    history_write_failed: bool,
    tray: Option<MenuItem<Wry>>,
    exiting: bool,
    region: Option<Region>,
    picking_region: bool,
    markers: Vec<u64>,
    free_space: Option<Arc<AtomicU64>>,
    recovering: bool,
    controls: Option<Arc<Mutex<LiveControls>>>,
    toolbar_exclusion_failed: bool,
    volume_count: usize,
    operation_id: Option<String>,
    interruptions: Vec<String>,
    #[cfg(windows)]
    pending_save_id: Option<String>,
    #[cfg(windows)]
    pending_fingerprint: Option<history::Fingerprint>,
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Annotation {
    #[default]
    Off,
    Arrow,
    Ellipse,
    Rectangle,
    Pointer,
    Eraser,
    Move,
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioStatus {
    enabled: bool,
    muted: bool,
    disconnected: bool,
    level: f32,
    #[serde(skip)]
    changed_at: Option<Instant>,
}

#[derive(Default)]
struct LiveControls {
    annotation: Annotation,
    #[cfg(all(test, windows))]
    interrupt_microphone: bool,
    #[cfg(all(test, windows))]
    fail_encoder_start: bool,
    #[cfg(all(test, windows))]
    fail_encoder_checkpoint: bool,
    #[cfg(windows)]
    toolbar_window: windows::Win32::Foundation::HWND,
    #[cfg(windows)]
    cursor_trail: zoom::Trail,
    clear_annotations: bool,
    undo_annotations: usize,
    annotation_count: usize,
    system_sound: AudioStatus,
    microphone: AudioStatus,
    camera: Option<NormalizedRect>,
    camera_visible: bool,
}

#[derive(Default)]
pub(crate) struct RecordingState(Mutex<Recording>);

impl RecordingState {
    fn lock(&self) -> MutexGuard<'_, Recording> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }
}

pub(super) fn initialize_interruptions(app: &AppHandle) {
    #[cfg(windows)]
    {
        let state = app.state::<RecordingState>();
        let pending = trace::pending();
        for id in &pending {
            trace::worker(Some(id.clone()), || {
                trace::failure("TK-REC-006", "interrupted", "previous-process-exited")
            });
        }
        state.lock().interruptions = pending;
    }
    #[cfg(not(windows))]
    let _ = app;
}

fn acknowledge_interruption(state: &RecordingState, id: &str) -> Result<(), &'static str> {
    #[cfg(windows)]
    {
        let mut recording = state.lock();
        if !recording.interruptions.iter().any(|value| value == id) {
            return Ok(());
        }
        let path = trace::markers().map_err(|_| "recoveryFailed")?.join(id);
        match std::fs::remove_file(path) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("recoveryFailed"),
        }
        recording.interruptions.retain(|value| value != id);
    }
    #[cfg(not(windows))]
    let _ = (state, id);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    phase: Phase,
    auto_edit: bool,
    frame_rate: u32,
    elapsed_ms: u64,
    path: Option<String>,
    error: Option<&'static str>,
    history_write_failed: bool,
    region: Option<Rect>,
    region_display: Option<String>,
    marker_count: usize,
    markers: Vec<u64>,
    low_space: bool,
    video_stalled: bool,
    audio_disconnected: Option<&'static str>,
    annotation: Annotation,
    camera_visible: bool,
    camera_configured: bool,
    camera_rect: Option<NormalizedRect>,
    toolbar_exclusion_failed: bool,
    volume_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation_id: Option<String>,
}

impl Recording {
    fn low_space(&self) -> bool {
        #[cfg(windows)]
        return self
            .free_space
            .as_ref()
            .is_some_and(|value| value.load(Ordering::Acquire) < windows_capture::LOW_SPACE);
        #[cfg(not(windows))]
        false
    }

    fn status(&self) -> Status {
        // The capture worker reads live controls while holding the timeline.
        let elapsed_ms = self.timeline.lock().elapsed(Instant::now()).as_millis() as u64;
        let controls = self.controls.as_ref().and_then(|value| value.lock().ok());
        Status {
            phase: self.phase,
            auto_edit: self.auto_edit,
            frame_rate: self.frame_rate,
            elapsed_ms,
            path: self.path.clone(),
            error: self.error,
            history_write_failed: self.history_write_failed,
            region: self.region.as_ref().map(|region| region.crop.clone()),
            region_display: self.region.as_ref().map(|region| region.display.clone()),
            marker_count: self.markers.len(),
            markers: self.markers.clone(),
            low_space: self.low_space(),
            video_stalled: self
                .timeline
                .video_stalled(elapsed_ms, self.phase == Phase::Recording),
            audio_disconnected: controls.as_ref().and_then(|value| {
                if value.microphone.disconnected {
                    Some("microphoneDisconnected")
                } else if value.system_sound.disconnected {
                    Some("systemDisconnected")
                } else {
                    None
                }
            }),
            annotation: controls
                .as_ref()
                .map_or(Annotation::Off, |value| value.annotation),
            camera_visible: controls.as_ref().is_some_and(|value| value.camera_visible),
            camera_configured: controls
                .as_ref()
                .is_some_and(|value| value.camera.is_some()),
            camera_rect: controls.as_ref().and_then(|value| value.camera),
            toolbar_exclusion_failed: self.toolbar_exclusion_failed,
            volume_count: self.volume_count,
            operation_id: self.operation_id.clone(),
        }
    }

    fn stop(&mut self) {
        if let Some(stop) = &self.stop {
            if self.phase != Phase::Saving {
                trace::worker(self.operation_id.clone(), || {
                    trace::stage("recording", "save", "started")
                });
            }
            self.timeline.lock().stop(Instant::now());
            stop.store(true, Ordering::Release);
            self.phase = Phase::Saving;
        }
    }

    fn pause(&mut self) {
        if self.phase == Phase::Recording {
            trace::worker(self.operation_id.clone(), || {
                trace::stage("recording", "pause", "ok")
            });
            self.timeline.lock().pause(Instant::now());
            self.phase = Phase::Paused;
        }
    }

    fn resume(&mut self) {
        if self.phase == Phase::Paused {
            trace::worker(self.operation_id.clone(), || {
                trace::stage("recording", "resume", "ok")
            });
            self.timeline.lock().resume(Instant::now());
            self.phase = Phase::Recording;
        }
    }

    fn can_stop(&self) -> bool {
        matches!(
            self.phase,
            Phase::Starting | Phase::Recording | Phase::Paused
        )
    }
}

fn edit_annotations(app: &AppHandle, edit: impl FnOnce(&mut LiveControls)) {
    let state = app.state::<RecordingState>();
    let recording = state.lock();
    if recording.phase != Phase::Recording {
        return;
    }
    if let Some(mut controls) = recording
        .controls
        .as_ref()
        .and_then(|value| value.lock().ok())
    {
        edit(&mut controls);
    };
}

fn cycle_annotation(app: &AppHandle) {
    edit_annotations(app, |controls| {
        controls.annotation = match controls.annotation {
            Annotation::Off => Annotation::Arrow,
            Annotation::Arrow => Annotation::Ellipse,
            Annotation::Ellipse
            | Annotation::Rectangle
            | Annotation::Pointer
            | Annotation::Eraser
            | Annotation::Move => Annotation::Off,
        };
    });
}

fn toggle_camera(app: &AppHandle) {
    let state = app.state::<RecordingState>();
    let recording = state.lock();
    if let Some(mut controls) = recording
        .controls
        .as_ref()
        .and_then(|value| value.lock().ok())
    {
        if controls.camera.is_some() {
            controls.camera_visible = !controls.camera_visible;
        }
    };
}

fn mark(app: &AppHandle) {
    let state = app.state::<RecordingState>();
    let mut recording = state.lock();
    if recording.phase == Phase::Recording && recording.markers.len() < 1000 {
        let time = recording
            .timeline
            .lock()
            .elapsed(Instant::now())
            .as_millis() as u64;
        if recording
            .markers
            .last()
            .is_none_or(|last| time.saturating_sub(*last) >= 250)
        {
            recording.markers.push(time);
        }
    }
}

#[cfg(windows)]
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, &'static str> + Send + 'static,
) -> Result<T, &'static str> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "captureFailed")?
}

#[cfg(windows)]
struct FileTasks {
    count: AtomicU64,
    closing: AtomicBool,
}

#[cfg(windows)]
impl FileTasks {
    const fn new() -> Self {
        Self {
            count: AtomicU64::new(0),
            closing: AtomicBool::new(false),
        }
    }

    fn register(&self) -> Result<ActiveFileTask<'_>, &'static str> {
        // Each exit path closes its gate before checking for active work.
        self.count.fetch_add(1, Ordering::SeqCst);
        let task = ActiveFileTask(self);
        if self.closing.load(Ordering::SeqCst) {
            return Err("busy");
        }
        Ok(task)
    }

    fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
    }

    fn has_active(&self) -> bool {
        self.count.load(Ordering::SeqCst) != 0
    }
}

#[cfg(windows)]
static FILE_TASKS: FileTasks = FileTasks::new();

#[cfg(all(windows, test))]
mod file_task_tests {
    use super::FileTasks;

    #[test]
    fn exit_drains_existing_recording_file_tasks_and_rejects_new_ones() {
        let tasks = FileTasks::new();
        let recovery = tasks.register().unwrap();
        let export = tasks.register().unwrap();
        tasks.close();

        assert!(tasks.has_active());
        assert_eq!(tasks.register().err(), Some("busy"));
        drop(recovery);
        assert!(tasks.has_active());
        drop(export);
        assert!(!tasks.has_active());
        assert_eq!(tasks.register().err(), Some("busy"));
        assert!(!tasks.has_active());
    }
}

#[cfg(windows)]
struct ActiveFileTask<'a>(&'a FileTasks);

#[cfg(windows)]
impl ActiveFileTask<'static> {
    fn begin() -> Result<Self, &'static str> {
        let task = FILE_TASKS.register()?;
        #[cfg(target_arch = "x86_64")]
        if super::app_update::blocks_new_work() {
            return Err("busy");
        }
        if super::uninstall::blocks_new_work() {
            return Err("busy");
        }
        Ok(task)
    }
}

#[cfg(windows)]
impl Drop for ActiveFileTask<'_> {
    fn drop(&mut self) {
        self.0.count.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(windows)]
struct RecoveryGuard {
    app: AppHandle,
    _task: ActiveFileTask<'static>,
}

#[cfg(windows)]
impl Drop for RecoveryGuard {
    fn drop(&mut self) {
        self.app.state::<RecordingState>().lock().recovering = false;
    }
}

#[cfg(windows)]
async fn recovery_blocking<T: Send + 'static>(
    guard: RecoveryGuard,
    work: impl FnOnce() -> Result<T, &'static str> + Send + 'static,
) -> Result<(T, RecoveryGuard), &'static str> {
    blocking(move || Ok((work()?, guard))).await
}

#[cfg(windows)]
pub(super) async fn export_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, &'static str> + Send + 'static,
) -> Result<T, &'static str> {
    let task = ActiveFileTask::begin()?;
    blocking(move || {
        let _task = task;
        work()
    })
    .await
}

#[cfg(windows)]
#[derive(Clone, Copy, PartialEq, Eq)]
enum StartOrigin {
    Page,
    Hotkey,
}

#[cfg(windows)]
fn start_profile(
    app: &AppHandle,
    id: Option<&str>,
    origin: StartOrigin,
) -> Result<(), &'static str> {
    let profile = profiles::load(id)?;
    let (source, path) = profile.resolve()?;
    begin(
        app,
        source,
        path,
        profile.audio,
        profile.options,
        profile.region,
        origin,
    )
}

fn start_profile_hotkey(app: &AppHandle) {
    #[cfg(windows)]
    {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = start_profile(&app, None, StartOrigin::Hotkey) {
                let state = app.state::<RecordingState>();
                let mut recording = state.lock();
                if recording.stop.is_none() && error != "profileMissing" {
                    recording.phase = Phase::Failed;
                    recording.error = Some(error);
                }
            }
        });
    }
    #[cfg(not(windows))]
    let _ = app;
}

pub(super) fn register_tray(app: &AppHandle, item: MenuItem<Wry>) {
    let Some(state) = app.try_state::<RecordingState>() else {
        return;
    };
    let enabled = {
        let mut recording = state.lock();
        recording.tray = Some(item.clone());
        recording.can_stop()
    };
    let _ = item.set_enabled(enabled);
}

fn update_tray(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<RecordingState>();
        let (item, enabled) = {
            let recording = state.lock();
            (recording.tray.clone(), recording.can_stop())
        };
        if let Some(item) = item {
            let _ = item.set_enabled(enabled);
        }
    });
}

pub(super) fn request_stop(app: &AppHandle) {
    app.state::<RecordingState>().lock().stop();
    update_tray(app);
}

#[cfg(windows)]
pub(super) fn has_active_recording(app: &AppHandle) -> bool {
    app.state::<RecordingState>().lock().stop.is_some()
}

pub(super) fn has_active_file_tasks() -> bool {
    #[cfg(windows)]
    return FILE_TASKS.has_active();
    #[cfg(not(windows))]
    false
}

fn toggle_pause(app: &AppHandle) {
    let state = app.state::<RecordingState>();
    let mut recording = state.lock();
    if recording.phase == Phase::Paused {
        recording.resume();
    } else {
        recording.pause();
    }
}

pub(super) fn on_exit_requested(
    app: &AppHandle,
    api: &tauri::ExitRequestApi,
    code: Option<i32>,
) -> bool {
    #[cfg(windows)]
    FILE_TASKS.close();
    let state = app.state::<RecordingState>();
    let mut recording = state.lock();
    let capturing = recording.stop.is_some();
    if !capturing && !has_active_file_tasks() {
        recording.exiting = true;
        return false;
    }
    api.prevent_exit();
    if recording.exiting {
        return true;
    }
    recording.exiting = true;
    if capturing {
        recording.stop();
    }
    drop(recording);
    if capturing {
        update_tray(app);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if app.state::<RecordingState>().lock().stop.is_none() && !has_active_file_tasks() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        app.exit(code.unwrap_or(0));
    });
    true
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum RecordingRequest {
    #[serde(rename_all = "camelCase")]
    SetupToolbar {
        visible: bool,
        page_open: Option<bool>,
        #[serde(default)]
        dark: bool,
        theme_color: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ToolbarAvailability {
        can_start: bool,
        countdown: u8,
    },
    Sources,
    SourceRates {
        source: String,
    },
    PickRegion,
    #[serde(rename_all = "camelCase")]
    Start {
        source: String,
        path: String,
        #[serde(default)]
        audio: AudioOptions,
        #[serde(default)]
        options: RecordingOptions,
        operation_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Preflight {
        source: String,
        path: String,
        #[serde(default)]
        audio: AudioOptions,
        #[serde(default)]
        options: RecordingOptions,
        operation_id: Option<String>,
        #[serde(default)]
        test_encoder: bool,
    },
    Interruptions,
    #[serde(rename_all = "camelCase")]
    AcknowledgeInterruption {
        operation_id: String,
    },
    AudioDevices,
    #[serde(rename_all = "camelCase")]
    AudioLevels {
        system_sound: bool,
        microphone: bool,
        microphone_id: Option<String>,
    },
    PreviewSource {
        source: String,
        #[serde(default)]
        masks: Vec<NormalizedRect>,
    },
    Profiles,
    SaveProfile {
        name: String,
        source: String,
        path: String,
        audio: AudioOptions,
        options: RecordingOptions,
    },
    DeleteProfile {
        id: String,
    },
    SelectProfile {
        id: String,
    },
    StartProfile {
        id: String,
    },
    CycleAnnotation,
    ShowToolbar,
    ToggleCamera,
    CameraRect {
        rect: NormalizedRect,
    },
    DiskSpace {
        path: String,
    },
    Mark,
    Pause,
    Resume,
    Stop,
    Status,
    Play,
    History,
    PlayHistory {
        id: i64,
    },
    RevealHistory {
        id: i64,
    },
    RemoveHistory {
        id: i64,
    },
    DeleteHistory {
        id: i64,
    },
    PreviewHistory {
        id: i64,
    },
    PreviewSaved,
    #[serde(rename_all = "camelCase")]
    EstimateTargetSize {
        id: Option<i64>,
        input_path: String,
        target_mb: u32,
    },
    #[serde(rename_all = "camelCase")]
    ExportTargetSize {
        id: Option<i64>,
        input_path: String,
        path: String,
        target_mb: u32,
    },
    #[serde(rename_all = "camelCase")]
    Trim {
        id: Option<i64>,
        #[serde(default)]
        input_path: Option<String>,
        path: String,
        start_ms: u64,
        end_ms: u64,
        #[serde(default)]
        cuts: Vec<[u64; 2]>,
        #[serde(default)]
        zoom: Vec<(u64, f64)>,
        #[serde(default)]
        zoom_frame_rate: u32,
    },
    PreviewEditMedia {
        path: String,
    },
    #[serde(rename_all = "camelCase")]
    CutTranscript {
        id: Option<i64>,
        input_path: String,
        path: String,
        cuts: Vec<[u64; 2]>,
    },
    #[serde(rename_all = "camelCase")]
    BurnSubtitles {
        id: Option<i64>,
        input_path: String,
        path: String,
        subtitles: String,
        #[serde(default)]
        output: VideoOutput,
    },
    DefaultVideoPath {
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    SaveChapterTitles {
        id: i64,
        chapters: Vec<history::Chapter>,
    },
    #[serde(rename_all = "camelCase")]
    ExportChapters {
        id: Option<i64>,
        input_path: String,
        path: String,
        chapters: Vec<history::Chapter>,
        opening_title: String,
    },
    Recoveries,
    Recover {
        id: String,
        path: Option<String>,
    },
    RetrySave {
        path: String,
    },
}

#[cfg(windows)]
fn allow_preview(app: &AppHandle, input: &std::path::Path) -> Result<(), &'static str> {
    app.asset_protocol_scope()
        .allow_file(input)
        .map_err(|error| {
            diagnostics::warn("TK-REC-001", "source-preview", error);
            "previewFailed"
        })
}

#[cfg(windows)]
fn last_recording(state: &RecordingState) -> Option<(String, Vec<u64>)> {
    let recording = state.lock();
    Some((recording.path.clone()?, recording.markers.clone()))
}

#[cfg(windows)]
fn edit_input(
    id: Option<i64>,
    current: Option<(String, Vec<u64>)>,
    expected: Option<String>,
) -> Result<(history::VerifiedFile, Vec<u64>, Option<i64>), &'static str> {
    if let Some(id) = id {
        let (input, markers) = history::detail(id)?;
        if let Some(expected) = expected {
            if input.path != history::file(&expected)? {
                return Err("historyFileUnavailable");
            }
        }
        return Ok((input, markers, Some(id)));
    }
    if let Some((path, markers)) = current {
        if let Ok(input) = history::file(&path) {
            if expected
                .as_deref()
                .is_none_or(|expected| history::file(expected).is_ok_and(|file| file == input))
            {
                let id = history::id_for_path(&path)?;
                return Ok((history::verify_path(&path, id)?, markers, id));
            }
        }
    }
    let path = expected.ok_or("historyFileUnavailable")?;
    Ok((history::VerifiedFile::external(&path)?, Vec::new(), None))
}

#[cfg(all(test, windows))]
mod edit_input_tests {
    use super::{edit_input, history, RecordingRequest};

    #[test]
    fn main_window_preference_is_independent_of_toolbar_capture() {
        let legacy: super::RecordingOptions =
            serde_json::from_str(r#"{"includeToolbar":false}"#).unwrap();
        assert!(
            legacy.hide_main_on_start
                && legacy.minimize_main_on_start
                && legacy.show_main_on_finish
                && !legacy.include_toolbar
        );
        let keep_open: super::RecordingOptions = serde_json::from_str(
            r#"{"hideMainOnStart":false,"minimizeMainOnStart":false,"showMainOnFinish":false}"#,
        )
        .unwrap();
        assert!(
            !keep_open.hide_main_on_start
                && !keep_open.minimize_main_on_start
                && !keep_open.show_main_on_finish
                && keep_open.include_toolbar
        );
        assert_eq!(
            serde_json::to_value(&keep_open).unwrap()["hideMainOnStart"],
            false
        );
    }

    #[test]
    fn trim_request_preserves_the_previewed_path_and_accepts_legacy_requests() {
        let mut request = serde_json::json!({
            "action": "trim", "id": null, "inputPath": "C:/Videos/preview.mp4",
            "path": "C:/Videos/trim.mp4", "startMs": 0, "endMs": 2000
        });
        let parsed: RecordingRequest = serde_json::from_value(request.clone()).unwrap();
        assert!(
            matches!(parsed, RecordingRequest::Trim { input_path: Some(path), .. }
            if path == "C:/Videos/preview.mp4")
        );
        request.as_object_mut().unwrap().remove("inputPath");
        let parsed: RecordingRequest = serde_json::from_value(request).unwrap();
        assert!(matches!(
            parsed,
            RecordingRequest::Trim {
                input_path: None,
                ..
            }
        ));
    }

    #[test]
    fn explicit_edit_path_cannot_be_replaced_by_a_newer_recording() {
        let run = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = crate::test_temp_dir()
            .join(format!("recording-edit-input-{}-{run}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let previewed = root.join("previewed.mp4");
        let latest = root.join("latest.mp4");
        std::fs::write(&previewed, b"previewed recording").unwrap();
        std::fs::write(&latest, b"newer recording").unwrap();
        let current = Some((latest.to_string_lossy().into_owned(), vec![500]));
        let (input, markers, id) = edit_input(
            None,
            current.clone(),
            Some(previewed.to_string_lossy().into_owned()),
        )
        .unwrap();
        assert_eq!(
            input.path,
            history::file(previewed.to_str().unwrap()).unwrap()
        );
        assert!(
            markers.is_empty(),
            "newer recording markers must not leak into the edit"
        );
        assert_eq!(id, None);

        std::fs::remove_file(&previewed).unwrap();
        assert_eq!(
            edit_input(
                None,
                current,
                Some(previewed.to_string_lossy().into_owned())
            )
            .unwrap_err(),
            "historyFileUnavailable",
            "a missing preview must fail instead of editing the latest recording"
        );
        assert_eq!(std::fs::read(&latest).unwrap(), b"newer recording");
        std::fs::remove_file(&latest).unwrap();
        std::fs::remove_dir(&root).unwrap();
    }
}

#[tauri::command]
pub(crate) async fn screen_recording(
    app: AppHandle,
    window: WebviewWindow,
    request: RecordingRequest,
) -> Result<serde_json::Value, &'static str> {
    if window.label() != "main" {
        return Err("unavailable");
    }

    let state = app.state::<RecordingState>();
    match request {
        RecordingRequest::SetupToolbar { visible, page_open, dark, theme_color } => {
            #[cfg(windows)]
            {
                state.lock().toolbar_color = theme_color.filter(|color| {
                    color.len() == 7 && color.starts_with('#') &&
                        color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                });
                toolbar::setup(&app, page_open.unwrap_or(visible), visible, dark);
            }
            #[cfg(not(windows))]
            let _ = (visible, page_open, dark, theme_color);
            return Ok(serde_json::Value::Null);
        }
        RecordingRequest::ToolbarAvailability {
            can_start,
            countdown,
        } => {
            #[cfg(windows)]
            if let Some(setup) = &mut state.lock().setup {
                setup.can_start = can_start;
                setup.countdown = countdown;
            }
            #[cfg(not(windows))]
            let _ = (can_start, countdown);
            return Ok(serde_json::Value::Null);
        }
        RecordingRequest::Sources => {
            #[cfg(windows)]
            {
                let sources = tauri::async_runtime::spawn_blocking(windows_capture::sources)
                    .await
                    .map_err(|_| "sourcesFailed")??;
                return Ok(serde_json::json!(sources));
            }
            #[cfg(not(windows))]
            return Err("unavailable");
        }
        #[cfg(windows)]
        RecordingRequest::SourceRates { source } => {
            let rates = blocking(move || windows_capture::source_rates(&source)).await?;
            return Ok(serde_json::json!(rates));
        }
        RecordingRequest::PickRegion => {
            {
                let mut recording = state.lock();
                if recording.stop.is_some() || recording.picking_region || recording.exiting {
                    return Err("busy");
                }
                recording.picking_region = true;
            }
            let selection = super::quick_screenshot::pick_recording_region(&app).await;
            let mut recording = state.lock();
            recording.picking_region = false;
            if let Some(region) = selection.map_err(|error| {
                diagnostics::warn("TK-REC-001", "region-picker", error);
                "regionPickerFailed"
            })? {
                recording.region = Some(region);
            }
        }
        RecordingRequest::Start {
            source,
            path,
            audio,
            options,
            operation_id,
        } => {
            let id = trace::operation(operation_id.as_deref());
            trace::scope(id, async {
                trace::stage("recording", "start", "started");
                start_with_options(&app, source, path, audio, options).inspect_err(|code| {
                    trace::failure(diagnostics::recording_id(code), "start", code)
                })
            })
            .await?;
        }
        RecordingRequest::Preflight {
            source,
            path,
            audio,
            options,
            operation_id,
            test_encoder,
        } => {
            #[cfg(windows)]
            {
                let id = trace::operation(operation_id.as_deref());
                let region = state.lock().region.clone();
                let worker_id = id.clone();
                let checks = blocking(move || {
                    trace::worker(worker_id, || {
                        Ok(windows_capture::preflight(
                            &source,
                            &path,
                            audio,
                            &options,
                            region.as_ref(),
                            test_encoder,
                        ))
                    })
                })
                .await?;
                return Ok(serde_json::json!({ "operationId": id, "checks": checks }));
            }
            #[cfg(not(windows))]
            {
                let _ = (source, path, audio, options, operation_id, test_encoder);
                return Err("unavailable");
            }
        }
        RecordingRequest::Interruptions => {
            return Ok(serde_json::json!(state.lock().interruptions));
        }
        RecordingRequest::AcknowledgeInterruption { operation_id } => {
            acknowledge_interruption(&state, &operation_id)?;
            return Ok(serde_json::Value::Null);
        }
        RecordingRequest::Mark => mark(&app),
        RecordingRequest::CycleAnnotation => cycle_annotation(&app),
        RecordingRequest::ShowToolbar => {
            if matches!(state.lock().phase, Phase::Recording | Phase::Paused) {
                toolbar::request_reveal(&app);
            }
        }
        RecordingRequest::ToggleCamera => toggle_camera(&app),
        RecordingRequest::CameraRect { rect } => {
            if !rect.valid() {
                return Err("invalidVisuals");
            }
            let recording = state.lock();
            if let Some(mut controls) = recording
                .controls
                .as_ref()
                .and_then(|value| value.lock().ok())
            {
                if controls.camera.is_some() {
                    controls.camera = Some(rect);
                }
            };
        }
        #[cfg(windows)]
        RecordingRequest::Profiles => {
            return Ok(serde_json::json!(blocking(profiles::list).await?))
        }
        #[cfg(windows)]
        RecordingRequest::SaveProfile {
            name,
            source,
            path,
            audio,
            options,
        } => {
            let region = if source == "region" {
                state
                    .lock()
                    .region
                    .clone()
                    .ok_or("invalidRegion")
                    .map(Some)?
            } else {
                None
            };
            let items = blocking(move || {
                let title = windows_capture::profile_title(&source)?;
                profiles::save(profiles::Profile {
                    id: String::new(),
                    name,
                    source,
                    title,
                    region,
                    path,
                    audio,
                    options,
                })?;
                profiles::list()
            })
            .await?;
            return Ok(serde_json::json!(items));
        }
        #[cfg(windows)]
        RecordingRequest::DeleteProfile { id } => {
            return Ok(serde_json::json!(
                blocking(move || {
                    profiles::remove(&id)?;
                    profiles::list()
                })
                .await?
            ));
        }
        #[cfg(windows)]
        RecordingRequest::SelectProfile { id } => {
            return Ok(serde_json::json!(
                blocking(move || {
                    profiles::select(&id)?;
                    profiles::list()
                })
                .await?
            ));
        }
        #[cfg(windows)]
        RecordingRequest::StartProfile { id } => {
            let app = app.clone();
            blocking(move || start_profile(&app, Some(&id), StartOrigin::Page)).await?;
        }
        #[cfg(windows)]
        RecordingRequest::AudioDevices => {
            return Ok(serde_json::json!(
                blocking(windows_capture::audio_devices).await?
            ));
        }
        #[cfg(windows)]
        RecordingRequest::AudioLevels {
            system_sound,
            microphone,
            microphone_id,
        } => {
            let levels = blocking(move || {
                windows_capture::audio_levels(system_sound, microphone, microphone_id.as_deref())
            })
            .await?;
            return Ok(serde_json::json!(levels));
        }
        #[cfg(windows)]
        RecordingRequest::PreviewSource { source, masks } => {
            let region = {
                let recording = state.lock();
                if recording.stop.is_some() || recording.picking_region {
                    return Err("busy");
                }
                if source == "region" {
                    Some(recording.region.clone().ok_or("invalidRegion")?)
                } else {
                    None
                }
            };
            let image =
                blocking(move || windows_capture::preview_with_masks(&source, region, masks))
                    .await?;
            return Ok(serde_json::json!(image));
        }
        #[cfg(windows)]
        RecordingRequest::DiskSpace { path } => {
            let available = blocking(move || {
                windows_capture::disk_space(&windows_capture::destination(&path)?)
            })
            .await?;
            return Ok(
                serde_json::json!({ "bytes": available, "low": available < windows_capture::LOW_SPACE }),
            );
        }
        #[cfg(windows)]
        RecordingRequest::PreviewSaved | RecordingRequest::PreviewHistory { .. } => {
            let (input, markers, id) = if let RecordingRequest::PreviewHistory { id } = request {
                let (input, markers) = blocking(move || history::detail(id)).await?;
                (input, markers, Some(id))
            } else {
                let (path, markers) = {
                    let recording = state.lock();
                    (
                        recording.path.clone().ok_or("historyFileUnavailable")?,
                        recording.markers.clone(),
                    )
                };
                blocking(move || {
                    let id = history::id_for_path(&path)?;
                    Ok((history::verify_path(&path, id)?, markers, id))
                })
                .await?
            };
            allow_preview(&app, &input.path)?;
            let (chapters, cursor) =
                blocking(move || Ok((history::titles(id)?, history::cursor_trail(id)?))).await?;
            return Ok(
                serde_json::json!({ "path": input.path, "id": id, "markers": markers, "chapters": chapters, "cursorTrail": cursor }),
            );
        }
        #[cfg(windows)]
        RecordingRequest::EstimateTargetSize {
            id,
            input_path,
            target_mb,
        } => {
            let current = last_recording(&state);
            let estimate = blocking(move || {
                let (input, _, _) = edit_input(id, current, Some(input_path))?;
                media::plan_size(&input.path, target_mb)
            })
            .await?;
            return Ok(serde_json::json!(estimate));
        }
        #[cfg(windows)]
        RecordingRequest::ExportTargetSize {
            id,
            input_path,
            path,
            target_mb,
        } => {
            let current = last_recording(&state);
            let output = export_blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let output = media::export_size(&input.path, &path, target_mb)?;
                let titles = history::titles(stable_id).unwrap_or_default();
                let _ = history::record_chapters(
                    &output.path.to_string_lossy(),
                    output.duration_ms,
                    &markers,
                    &titles,
                );
                Ok(output)
            })
            .await?;
            return Ok(serde_json::json!(output));
        }
        #[cfg(windows)]
        RecordingRequest::Trim {
            id,
            input_path,
            path,
            start_ms,
            end_ms,
            cuts,
            zoom,
            zoom_frame_rate,
        } => {
            let current = last_recording(&state);
            let output = export_blocking(move || {
                let (input, markers, id) = edit_input(id, current, input_path)?;
                media::edit(
                    &input.path,
                    &path,
                    start_ms,
                    end_ms,
                    markers,
                    history::titles(id)?,
                    cuts,
                    true,
                    &zoom,
                    zoom_frame_rate,
                    id,
                )
            })
            .await?;
            return Ok(serde_json::json!(output));
        }
        #[cfg(windows)]
        RecordingRequest::PreviewEditMedia { path } => {
            let input = blocking(move || history::file(&path)).await?;
            allow_preview(&app, &input)?;
            return Ok(serde_json::json!(input));
        }
        #[cfg(windows)]
        RecordingRequest::CutTranscript {
            id,
            input_path,
            path,
            cuts,
        } => {
            if cuts.is_empty() {
                return Err("invalidTrim");
            }
            let current = last_recording(&state);
            let output = export_blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let record_history = stable_id.is_some() || !markers.is_empty();
                media::edit(
                    &input.path,
                    &path,
                    0,
                    u64::MAX,
                    markers,
                    history::titles(stable_id)?,
                    cuts,
                    record_history,
                    &[],
                    0,
                    stable_id,
                )
            })
            .await?;
            return Ok(serde_json::json!(output));
        }
        #[cfg(windows)]
        RecordingRequest::BurnSubtitles {
            id,
            input_path,
            path,
            subtitles,
            output,
        } => {
            let current = last_recording(&state);
            let output = export_blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let output = media::burn_subtitles(&input.path, &path, &subtitles, output)?;
                if stable_id.is_some() || !markers.is_empty() {
                    let duration = media::duration(&output).unwrap_or_default();
                    let titles = history::titles(stable_id).unwrap_or_default();
                    let _ = history::record_chapters(
                        &output.to_string_lossy(),
                        duration,
                        &markers,
                        &titles,
                    );
                }
                Ok(output)
            })
            .await?;
            return Ok(serde_json::json!(output));
        }
        #[cfg(windows)]
        RecordingRequest::DefaultVideoPath { name } => {
            return Ok(serde_json::json!(
                blocking(move || media::default_video_path(&name)).await?
            ));
        }
        #[cfg(windows)]
        RecordingRequest::SaveChapterTitles { id, chapters } => {
            let chapters = blocking(move || {
                let (_, markers) = history::detail(id)?;
                let chapters = media::validate_chapters(chapters, &markers)?;
                history::save_titles(id, &chapters)?;
                Ok(chapters)
            })
            .await?;
            return Ok(serde_json::json!(chapters));
        }
        #[cfg(windows)]
        RecordingRequest::ExportChapters {
            id,
            input_path,
            path,
            chapters,
            opening_title,
        } => {
            let current = last_recording(&state);
            let output = export_blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let chapters = media::validate_chapters(chapters, &markers)?;
                let output = media::export_chapters(
                    &input.path,
                    &path,
                    &markers,
                    &chapters,
                    &opening_title,
                )?;
                if let Some(id) = stable_id {
                    let _ = history::save_titles(id, &chapters);
                }
                Ok(output)
            })
            .await?;
            return Ok(serde_json::json!(output));
        }
        #[cfg(windows)]
        RecordingRequest::Recoveries => {
            if state.lock().stop.is_some() {
                return Ok(serde_json::json!([]));
            }
            return Ok(serde_json::json!(blocking(media::recoveries).await?));
        }
        #[cfg(windows)]
        RecordingRequest::Recover { id, path } => {
            let task = ActiveFileTask::begin()?;
            {
                let mut recording = state.lock();
                if recording.stop.is_some() || recording.recovering {
                    return Err("busy");
                }
                recording.recovering = true;
            }
            let pending_id = pending_save::matches(&id).then(|| id.clone());
            let recovery = RecoveryGuard {
                app: app.clone(),
                _task: task,
            };
            let ((path, operation_id, history_failed, partial), _recovery) =
                recovery_blocking(recovery, move || {
                    if pending_save::matches(&id) {
                        let job = pending_save::load(&id)?;
                        let operation_id = job.operation_id.clone().filter(|id| trace::valid(id));
                        return trace::worker(operation_id.clone(), || {
                            trace::stage("recording", "recover-pending-save", "started");
                            let output = job.save(path.as_deref()).inspect_err(|code| {
                                trace::failure(
                                    diagnostics::recording_id(code),
                                    "recover-pending-save",
                                    code,
                                );
                            })?;
                            let history_failed = history::record_published(
                                &output.path.to_string_lossy(),
                                job.duration_ms,
                                &job.markers,
                                output.fingerprint,
                            )
                            .is_err();
                            clear_pending_save(&id);
                            trace::stage("recording", "recover-pending-save", "ok");
                            // A pending save may have been journaled just before
                            // the previous process exited. Retire its marker via
                            // the same success path as a full segment recovery.
                            Ok((output.path, operation_id, history_failed, false))
                        });
                    }
                    let operation_id = media::recovery_operation(&id);
                    let (path, partial) = trace::worker(operation_id.clone(), || {
                        let output = media::recover(&id, path.as_deref())?;
                        let duration = media::duration(&output.path).unwrap_or_default();
                        let _ = history::record_published(
                            &output.path.to_string_lossy(),
                            duration,
                            &[],
                            output.fingerprint,
                        );
                        Ok::<_, &'static str>((output.path, output.partial))
                    })?;
                    Ok((path, operation_id, false, partial))
                })
                .await?;
            {
                let mut recording = state.lock();
                if pending_id.is_some() && recording.pending_save_id == pending_id {
                    recording.pending_save_id = None;
                    recording.pending_fingerprint = None;
                    recording.path = Some(path.to_string_lossy().into_owned());
                    recording.error = if partial {
                        Some("recoveryPartial")
                    } else {
                        None
                    };
                    recording.history_write_failed = history_failed;
                }
            }
            if !partial {
                if let Some(id) = operation_id {
                    let _ = acknowledge_interruption(&state, &id);
                }
            }
            return Ok(serde_json::json!({ "path": path, "partial": partial }));
        }
        #[cfg(windows)]
        RecordingRequest::RetrySave { path } => {
            let task = ActiveFileTask::begin()?;
            let (source, fingerprint, operation_id, markers, elapsed, pending_id) = {
                let mut recording = state.lock();
                if recording.stop.is_some() || recording.recovering {
                    return Err("busy");
                }
                if recording.phase != Phase::Saved || recording.error != Some("savedTemporary") {
                    return Err("recoveryUnavailable");
                }
                let source = std::path::PathBuf::from(
                    recording.path.as_deref().ok_or("recoveryUnavailable")?,
                );
                let fingerprint = recording.pending_fingerprint.ok_or("recoveryUnavailable")?;
                let elapsed = recording
                    .timeline
                    .lock()
                    .elapsed(Instant::now())
                    .as_millis() as u64;
                recording.recovering = true;
                (
                    source,
                    fingerprint,
                    recording.operation_id.clone(),
                    recording.markers.clone(),
                    elapsed,
                    recording.pending_save_id.clone(),
                )
            };
            let recovery = RecoveryGuard {
                app: app.clone(),
                _task: task,
            };
            let ((path, history_failed), _recovery) = recovery_blocking(recovery, move || {
                trace::worker(operation_id, || {
                    trace::stage("recording", "retry-save", "started");
                    let result = (|| -> Result<_, &'static str> {
                        let output = pending_save::save_copy(&source, &fingerprint, &path)?;
                        let history_failed =
                            history::record_published(&path, elapsed, &markers, output.fingerprint)
                                .is_err();
                        if let Some(id) = pending_id.as_deref() {
                            clear_pending_save(id);
                        }
                        Ok((path, history_failed))
                    })();
                    match &result {
                        Ok(_) => trace::stage("recording", "retry-save", "ok"),
                        Err(code) => trace::failure("TK-REC-004", "retry-save", code),
                    }
                    result
                })
            })
            .await?;
            let mut recording = state.lock();
            recording.pending_save_id = None;
            recording.pending_fingerprint = None;
            recording.path = Some(path);
            recording.error = None;
            recording.history_write_failed = history_failed;
            return Ok(serde_json::json!(recording.status()));
        }
        #[cfg(not(windows))]
        RecordingRequest::Profiles
        | RecordingRequest::SourceRates { .. }
        | RecordingRequest::SaveProfile { .. }
        | RecordingRequest::DeleteProfile { .. }
        | RecordingRequest::SelectProfile { .. }
        | RecordingRequest::StartProfile { .. }
        | RecordingRequest::AudioDevices
        | RecordingRequest::AudioLevels { .. }
        | RecordingRequest::PreviewSource { .. }
        | RecordingRequest::DiskSpace { .. }
        | RecordingRequest::PreviewHistory { .. }
        | RecordingRequest::PreviewSaved
        | RecordingRequest::EstimateTargetSize { .. }
        | RecordingRequest::ExportTargetSize { .. }
        | RecordingRequest::Trim { .. }
        | RecordingRequest::PreviewEditMedia { .. }
        | RecordingRequest::CutTranscript { .. }
        | RecordingRequest::BurnSubtitles { .. }
        | RecordingRequest::DefaultVideoPath { .. }
        | RecordingRequest::SaveChapterTitles { .. }
        | RecordingRequest::ExportChapters { .. }
        | RecordingRequest::Recoveries
        | RecordingRequest::Recover { .. }
        | RecordingRequest::RetrySave { .. } => return Err("unavailable"),
        RecordingRequest::Pause => state.lock().pause(),
        RecordingRequest::Resume => state.lock().resume(),
        RecordingRequest::Stop => request_stop(&app),
        RecordingRequest::Status => {}
        RecordingRequest::Play => {
            let path = state.lock().path.clone().ok_or("playFailed")?;
            #[cfg(windows)]
            blocking(move || {
                let input = history::verify_path(&path, history::id_for_path(&path)?)?;
                opener::open(&input.path).map_err(|_| "playFailed")
            })
            .await?;
            #[cfg(not(windows))]
            tauri::async_runtime::spawn_blocking(move || opener::open(path))
                .await
                .map_err(|_| "playFailed")?
                .map_err(|_| "playFailed")?;
        }
        RecordingRequest::History => {
            let entries = tauri::async_runtime::spawn_blocking(history::list)
                .await
                .map_err(|_| "historyUnavailable")??;
            return Ok(serde_json::json!(entries));
        }
        RecordingRequest::PlayHistory { id } | RecordingRequest::RevealHistory { id } => {
            let reveal = matches!(request, RecordingRequest::RevealHistory { .. });
            tauri::async_runtime::spawn_blocking(move || history::open(id, reveal))
                .await
                .map_err(|_| "historyUnavailable")??;
        }
        RecordingRequest::RemoveHistory { id } => {
            tauri::async_runtime::spawn_blocking(move || history::remove(id))
                .await
                .map_err(|_| "historyUnavailable")??;
        }
        RecordingRequest::DeleteHistory { id } => {
            let (path, file_deleted) =
                tauri::async_runtime::spawn_blocking(move || history::delete(id))
                    .await
                    .map_err(|_| "historyUnavailable")??;
            let mut recording = state.lock();
            if recording.phase == Phase::Saved && recording.path.as_deref() == Some(path.as_str()) {
                recording.phase = Phase::Idle;
                recording.path = None;
                recording.markers.clear();
                recording.timeline = Arc::new(RecordingTimeline::default());
                recording.error = None;
                recording.history_write_failed = false;
                recording.volume_count = 0;
                #[cfg(windows)]
                {
                    recording.pending_save_id = None;
                    recording.pending_fingerprint = None;
                }
            }
            return Ok(serde_json::json!({ "fileDeleted": file_deleted }));
        }
    }
    let status = state.lock().status();
    Ok(serde_json::json!(status))
}

#[cfg(not(windows))]
fn start_with_options(
    _: &AppHandle,
    _: String,
    _: String,
    _: AudioOptions,
    _: RecordingOptions,
) -> Result<(), &'static str> {
    Err("unavailable")
}

#[cfg(windows)]
fn start_with_options(
    app: &AppHandle,
    source: String,
    path: String,
    audio: AudioOptions,
    options: RecordingOptions,
) -> Result<(), &'static str> {
    begin(app, source, path, audio, options, None, StartOrigin::Page)
}

#[cfg(windows)]
fn clear_pending_save(id: &str) {
    if let Err(code) = pending_save::clear(id) {
        trace::warning("TK-REC-006", "pending-save-clear", code);
    }
}

#[cfg(windows)]
fn begin(
    app: &AppHandle,
    source: String,
    path: String,
    audio: AudioOptions,
    options: RecordingOptions,
    profile_region: Option<Region>,
    origin: StartOrigin,
) -> Result<(), &'static str> {
    options.validate_limits()?;
    let operation_id = trace::current().or_else(|| trace::operation(None));
    let state = app.state::<RecordingState>();
    let stop = Arc::new(AtomicBool::new(false));
    let free_space = Arc::new(AtomicU64::new(u64::MAX));
    let controls = Arc::new(Mutex::new(LiveControls {
        system_sound: AudioStatus {
            enabled: audio.system_sound,
            ..Default::default()
        },
        microphone: AudioStatus {
            enabled: audio.microphone,
            ..Default::default()
        },
        camera: options.camera,
        camera_visible: options.camera.is_some(),
        ..Default::default()
    }));
    let (region, timeline) = {
        let mut recording = state.lock();
        #[cfg(target_arch = "x86_64")]
        if super::app_update::blocks_new_work() {
            return Err("busy");
        }
        if super::uninstall::blocks_new_work()
            || recording.stop.is_some()
            || recording.picking_region
            || recording.exiting
            || recording.recovering
        {
            return Err("busy");
        }
        let region = if source == "region" {
            Some(
                profile_region
                    .or_else(|| recording.region.clone())
                    .ok_or("invalidRegion")?,
            )
        } else {
            None
        };
        if let Some(setup) = recording.setup.take() {
            setup.owner.store(true, Ordering::Release);
        }
        recording.phase = Phase::Starting;
        recording.frame_rate = options.frame_rate;
        recording.auto_edit = origin == StartOrigin::Page && options.show_main_on_finish;
        recording.hidden_for_capture = false;
        recording.capture_page_owned = false;
        recording.operation_id = operation_id.clone();
        recording.stop = Some(stop.clone());
        recording.timeline = Arc::new(RecordingTimeline::default());
        recording.path = None;
        recording.pending_save_id = None;
        recording.pending_fingerprint = None;
        recording.error = None;
        recording.history_write_failed = false;
        recording.toolbar_exclusion_failed = false;
        recording.volume_count = 0;
        recording.markers.clear();
        recording.free_space = Some(free_space.clone());
        recording.controls = Some(controls.clone());
        (region, recording.timeline.clone())
    };
    update_tray(app);
    let capture_source = region
        .as_ref()
        .map_or(source.as_str(), |region| region.display.as_str());
    toolbar::watch(
        app,
        stop.clone(),
        Some(capture_source.to_owned()),
        options.include_toolbar,
        operation_id.clone(),
    );
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        trace::worker(operation_id, || {
            let interruption = trace::Interruption::begin();
            trace::stage("recording", "capture-worker", "started");
            let published = Arc::new(Mutex::new(None));
            let latest = published.clone();
            let publisher_app = app.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                toolbar::prepare_capture(&app, stop.clone(), origin, &options);
                windows_capture::record_with_controls(
                    &stop,
                    &timeline,
                    region
                        .as_ref()
                        .map_or(source.as_str(), |region| region.display.as_str()),
                    &path,
                    audio,
                    &options,
                    region.as_ref(),
                    &free_space,
                    controls.clone(),
                    move |output, from, to, final_volume| {
                        let state = publisher_app.state::<RecordingState>();
                        let (from, to) = (from.as_millis() as u64, to.as_millis() as u64);
                        let markers: Vec<_> = state
                            .lock()
                            .markers
                            .iter()
                            .copied()
                            .filter(|marker| {
                                *marker >= from && (*marker < to || final_volume && *marker == to)
                            })
                            .map(|marker| marker - from)
                            .collect();
                        let path = output.path.to_string_lossy().into_owned();
                        let duration = to.saturating_sub(from);
                        let cursor = controls
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .cursor_trail
                            .volume(from, to);
                        let failed = history::record_with_cursor(
                            &path,
                            duration,
                            &markers,
                            output.fingerprint,
                            &cursor,
                        )
                        .is_err();
                        *latest.lock().unwrap_or_else(|error| error.into_inner()) =
                            Some((path, markers, duration, output.fingerprint));
                        let mut recording = state.lock();
                        recording.volume_count += 1;
                        recording.history_write_failed |= failed;
                    },
                    || {
                        let state = app.state::<RecordingState>();
                        let mut recording = state.lock();
                        if recording.phase == Phase::Starting {
                            trace::stage("recording", "capture", "ok");
                            recording.phase = Phase::Recording;
                        }
                    },
                    || {
                        app.state::<RecordingState>().lock().stop();
                        update_tray(&app);
                    },
                )
            }))
            .unwrap_or(Err("captureFailed"));
            match &result {
                Ok(Some((_, warning))) => {
                    trace::stage("recording", "output", "ok");
                    if let Some(code) = warning.filter(|code| *code != "sourceDisconnected") {
                        trace::warning(diagnostics::recording_id(code), "recording-result", code);
                    }
                }
                Ok(None) => trace::stage("recording", "output", "cancelled"),
                Err(code) => {
                    trace::failure(diagnostics::recording_id(code), "recording-result", code)
                }
            }
            let error = match result {
                Ok(Some((_, warning))) => warning,
                Ok(None) => None,
                Err(error) => Some(error),
            };
            let last = published
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take();
            let pending_id = last
                .as_ref()
                .filter(|(_, _, _, fingerprint)| {
                    error == Some("savedTemporary") && fingerprint.is_some()
                })
                .and_then(|(output, markers, duration, fingerprint)| {
                    let fingerprint = fingerprint.as_ref()?;
                    pending_save::remember(
                        std::path::Path::new(output),
                        std::path::Path::new(&path),
                        *duration,
                        markers,
                        *fingerprint,
                    )
                    .inspect_err(|code| trace::warning("TK-REC-006", "pending-save-write", code))
                    .ok()
                });

            drop(interruption);
            let state = app.state::<RecordingState>();
            {
                let mut recording = state.lock();
                recording.stop();
                recording.stop = None;
                recording.controls = None;
                recording.error = error;
                recording.pending_save_id = pending_id;
                recording.pending_fingerprint = last
                    .as_ref()
                    .and_then(|(_, _, _, fingerprint)| *fingerprint);
                if let Some((path, markers, _, _)) = last {
                    recording.path = Some(path);
                    recording.markers = markers;
                    recording.phase = Phase::Saved;
                } else {
                    recording.phase = if error.is_some() {
                        Phase::Failed
                    } else {
                        Phase::Idle
                    };
                }
            }
            if origin == StartOrigin::Page {
                toolbar::finish_capture(&app, timeline, options.show_main_on_finish);
            }
            update_tray(&app);
        })
    });
    Ok(())
}
