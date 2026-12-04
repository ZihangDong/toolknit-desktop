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
mod format;
mod history;
pub(super) mod hotkeys;
#[cfg(windows)]
mod media;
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
use format::VideoOutput;
use timeline::RecordingTimeline;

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
    #[cfg(windows)]
    toolbar_window: windows::Win32::Foundation::HWND,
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    phase: Phase,
    elapsed_ms: u64,
    path: Option<String>,
    error: Option<&'static str>,
    history_write_failed: bool,
    region: Option<Rect>,
    marker_count: usize,
    markers: Vec<u64>,
    low_space: bool,
    annotation: Annotation,
    camera_visible: bool,
    camera_configured: bool,
    camera_rect: Option<NormalizedRect>,
    toolbar_exclusion_failed: bool,
    volume_count: usize,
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
            elapsed_ms,
            path: self.path.clone(),
            error: self.error,
            history_write_failed: self.history_write_failed,
            region: self.region.as_ref().map(|region| region.crop.clone()),
            marker_count: self.markers.len(),
            markers: self.markers.clone(),
            low_space: self.low_space(),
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
        }
    }

    fn stop(&mut self) {
        if let Some(stop) = &self.stop {
            self.timeline.lock().stop(Instant::now());
            stop.store(true, Ordering::Release);
            self.phase = Phase::Saving;
        }
    }

    fn pause(&mut self) {
        if self.phase == Phase::Recording {
            self.timeline.lock().pause(Instant::now());
            self.phase = Phase::Paused;
        }
    }

    fn resume(&mut self) {
        if self.phase == Phase::Paused {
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
fn start_profile(app: &AppHandle, id: Option<&str>) -> Result<(), &'static str> {
    let profile = profiles::load(id)?;
    let (source, path) = profile.resolve()?;
    begin(
        app,
        source,
        path,
        profile.audio,
        profile.options,
        profile.region,
    )
}

fn start_profile_hotkey(app: &AppHandle) {
    #[cfg(windows)]
    {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = start_profile(&app, None) {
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
    let state = app.state::<RecordingState>();
    let mut recording = state.lock();
    if recording.stop.is_none() {
        recording.exiting = true;
        return false;
    }
    api.prevent_exit();
    if recording.exiting {
        return true;
    }
    recording.exiting = true;
    recording.stop();
    drop(recording);
    update_tray(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if app.state::<RecordingState>().lock().stop.is_none() {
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
    Sources,
    PickRegion,
    Start {
        source: String,
        path: String,
        #[serde(default)]
        audio: AudioOptions,
        #[serde(default)]
        options: RecordingOptions,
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
        path: String,
        start_ms: u64,
        end_ms: u64,
        #[serde(default)]
        cuts: Vec<[u64; 2]>,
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
    },
}

#[cfg(windows)]
fn allow_preview(app: &AppHandle, input: &std::path::Path) -> Result<(), &'static str> {
    app.asset_protocol_scope()
        .allow_file(input)
        .map_err(|error| {
            log::warn!("Screen recording preview: {error}");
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
) -> Result<(std::path::PathBuf, Vec<u64>, Option<i64>), &'static str> {
    if let Some(id) = id {
        let (input, markers) = history::detail(id)?;
        if let Some(expected) = expected {
            if input != history::file(&expected)? {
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
                return Ok((input, markers, history::id_for_path(&path).ok().flatten()));
            }
        }
    }
    let path = expected.ok_or("historyFileUnavailable")?;
    Ok((history::file(&path)?, Vec::new(), None))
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
                log::warn!("Recording region picker: {error}");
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
        } => start_with_options(&app, source, path, audio, options)?,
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
            blocking(move || start_profile(&app, Some(&id))).await?;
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
                    let id = history::id_for_path(&path).ok().flatten();
                    Ok((history::file(&path)?, markers, id))
                })
                .await?
            };
            allow_preview(&app, &input)?;
            let chapters = blocking(move || history::titles(id)).await?;
            return Ok(
                serde_json::json!({ "path": input, "id": id, "markers": markers, "chapters": chapters }),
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
                media::plan_size(&input, target_mb)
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
            let output = blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let output = media::export_size(&input, &path, target_mb)?;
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
            path,
            start_ms,
            end_ms,
            cuts,
        } => {
            let current = last_recording(&state);
            let output = blocking(move || {
                let (input, markers, id) = edit_input(id, current, None)?;
                media::edit(
                    &input,
                    &path,
                    start_ms,
                    end_ms,
                    markers,
                    history::titles(id)?,
                    cuts,
                    true,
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
            let output = blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let record_history = stable_id.is_some() || !markers.is_empty();
                media::edit(
                    &input,
                    &path,
                    0,
                    u64::MAX,
                    markers,
                    history::titles(stable_id)?,
                    cuts,
                    record_history,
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
            let output = blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let output = media::burn_subtitles(&input, &path, &subtitles, output)?;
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
            let output = blocking(move || {
                let (input, markers, stable_id) = edit_input(id, current, Some(input_path))?;
                let chapters = media::validate_chapters(chapters, &markers)?;
                let output =
                    media::export_chapters(&input, &path, &markers, &chapters, &opening_title)?;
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
        RecordingRequest::Recover { id } => {
            {
                let mut recording = state.lock();
                if recording.stop.is_some() || recording.recovering {
                    return Err("busy");
                }
                recording.recovering = true;
            }
            let recovered = blocking(move || {
                let path = media::recover(&id)?;
                let duration = media::duration(&path).unwrap_or_default();
                let _ = history::record(&path.to_string_lossy(), duration);
                Ok(path)
            })
            .await;
            state.lock().recovering = false;
            return Ok(serde_json::json!(recovered?));
        }
        #[cfg(not(windows))]
        RecordingRequest::Profiles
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
        | RecordingRequest::Recover { .. } => return Err("unavailable"),
        RecordingRequest::Pause => state.lock().pause(),
        RecordingRequest::Resume => state.lock().resume(),
        RecordingRequest::Stop => request_stop(&app),
        RecordingRequest::Status => {}
        RecordingRequest::Play => {
            let path = state.lock().path.clone().ok_or("playFailed")?;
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
    begin(app, source, path, audio, options, None)
}

#[cfg(windows)]
fn begin(
    app: &AppHandle,
    source: String,
    path: String,
    audio: AudioOptions,
    options: RecordingOptions,
    profile_region: Option<Region>,
) -> Result<(), &'static str> {
    options.validate_limits()?;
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
        if recording.stop.is_some()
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
        recording.phase = Phase::Starting;
        recording.stop = Some(stop.clone());
        recording.timeline = Arc::new(RecordingTimeline::default());
        recording.path = None;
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
    );
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut published = Vec::new();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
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
                controls,
                |path, from, to| {
                    published.push((path, from, to));
                    app.state::<RecordingState>().lock().volume_count = published.len();
                },
                || {
                    let state = app.state::<RecordingState>();
                    let mut recording = state.lock();
                    if recording.phase == Phase::Starting {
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
        let error = match result {
            Ok(Some((path, warning))) => {
                if !published.last().is_some_and(|part| part.0 == path) {
                    let end = timeline.lock().elapsed(Instant::now());
                    published.push((path, std::time::Duration::ZERO, end));
                }
                warning
            }
            Ok(None) => None,
            Err(error) => Some(error),
        };
        let all_markers = app.state::<RecordingState>().lock().markers.clone();
        let volume_count = published.len();
        let mut history_write_failed = false;
        let mut last = None;
        for (index, (path, from, to)) in published.into_iter().enumerate() {
            let path = path.to_string_lossy().into_owned();
            let (from, to) = (from.as_millis() as u64, to.as_millis() as u64);
            let markers: Vec<_> = all_markers
                .iter()
                .copied()
                .filter(|marker| {
                    *marker >= from
                        && (*marker < to || (index + 1 == volume_count && *marker == to))
                })
                .map(|marker| marker - from)
                .collect();
            history_write_failed |=
                history::record_marked(&path, to.saturating_sub(from), &markers).is_err();
            last = Some((path, markers));
        }

        let state = app.state::<RecordingState>();
        {
            let mut recording = state.lock();
            recording.stop();
            recording.stop = None;
            recording.controls = None;
            recording.error = error;
            if let Some((path, markers)) = last {
                recording.path = Some(path);
                recording.markers = markers;
                recording.history_write_failed = history_write_failed;
                recording.volume_count = volume_count;
                recording.phase = Phase::Saved;
            } else {
                recording.phase = if error.is_some() {
                    Phase::Failed
                } else {
                    Phase::Idle
                };
            }
        }
        update_tray(&app);
    });
    Ok(())
}
