#[path = "audio.rs"]
mod audio;

use super::{
    annotation_input, annotation_overlay, media, timeline::Segment, visuals, webcam, Annotation,
    AudioOptions, Cursor, LiveControls, NormalizedRect, Quality, RecordingOptions,
    RecordingTimeline, Rect, Region,
};
use audio::AudioCapture;
use serde::Serialize;
use std::{
    fs::{self, OpenOptions},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::{HSTRING, PCWSTR},
    Win32::{
        Foundation::{HWND, POINT, RECT},
        Graphics::{
            Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
            Gdi::{
                EnumDisplaySettingsW, GetMonitorInfoW, DEVMODEW, ENUM_CURRENT_SETTINGS,
                ENUM_DISPLAY_SETTINGS_MODE, HMONITOR, MONITORINFO,
            },
        },
        Storage::FileSystem::{GetDiskFreeSpaceExW, MoveFileExW, MOVE_FILE_FLAGS},
        System::Com::CoIncrementMTAUsage,
        System::SystemInformation::OSVERSIONINFOW,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{
                GetAncestor, GetCursorPos, GetForegroundWindow, WindowFromPoint, GA_ROOT,
            },
        },
    },
};
use windows_capture::{
    capture::{Context, GraphicsCaptureApiHandler},
    d3d11::StagingTexture,
    encoder::{
        AudioSettingsBuilder, ContainerSettingsBuilder, VideoEncoder, VideoSettingsBuilder,
        VideoSettingsSubType,
    },
    frame::Frame,
    graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl},
    monitor::Monitor,
    settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        GraphicsCaptureItemType, MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    },
    window::Window,
};
use windows_recording::{
    Storage::{FileAccessMode, StorageFile},
    Win32::Graphics::Direct3D11::{D3D11_BOX, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ},
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

const MIN_ENCODED_EDGE: u32 = 64;
// Anchor samples to elapsed recording time instead of adding a rounded interval
// after each callback. A late frame must not shift all following deadlines.
fn frame_slot(position: Duration, fps: u32) -> u64 {
    ((position.as_nanos() * u128::from(fps) + 500_000_000) / 1_000_000_000) as u64
}

fn capture_interval(fps: u32) -> MinimumUpdateIntervalSettings {
    if !GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false) {
        return MinimumUpdateIntervalSettings::Default;
    }
    // At high refresh rates a second throttle in WGC skips display updates.
    // Let the timeline select samples, retaining a power-saving cap at <= 60.
    let micros = if fps > 60 {
        0
    } else {
        900_000 / u64::from(fps)
    };
    MinimumUpdateIntervalSettings::Custom(Duration::from_micros(micros))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DisplayRates {
    display_name: String,
    refresh_hz: Option<u32>,
    frame_rates: Vec<u32>,
}

// 30 is the recording default, independent of the display's selectable modes.
// Never round a driver-reported frequency up to an assumed marketing value.
fn recording_rates(hz: Option<u32>, modes: impl IntoIterator<Item = u32>) -> Vec<u32> {
    let Some(hz) = hz else { return vec![30] };
    let mut rates = vec![30];
    rates.extend(
        modes
            .into_iter()
            .chain([hz])
            .filter(|r| (15..=240).contains(r) && *r <= hz),
    );
    rates.sort_unstable();
    rates.dedup();
    rates
}

fn display_rates(monitor: Option<Monitor>) -> DisplayRates {
    let device = monitor.and_then(|m| m.device_name().ok());
    let display_name = monitor
        .and_then(|m| m.name().ok())
        .filter(|n| !n.trim().is_empty())
        .or_else(|| device.clone())
        .unwrap_or_default();
    let device = device.map(|s| HSTRING::from(s.as_str()));
    let read = |index| {
        let name = device.as_ref()?;
        let mut mode = DEVMODEW {
            dmSize: std::mem::size_of::<DEVMODEW>() as u16,
            ..Default::default()
        };
        unsafe { EnumDisplaySettingsW(PCWSTR(name.as_ptr()), index, &mut mode) }
            .as_bool()
            .then_some(mode)
    };
    let current = read(ENUM_CURRENT_SETTINGS);
    let refresh_hz = current
        .as_ref()
        .map(|m| m.dmDisplayFrequency)
        .filter(|hz| *hz > 1);
    let mut modes = Vec::new();
    if let Some(active) = current.filter(|_| refresh_hz.is_some()) {
        for index in 0.. {
            let Some(mode) = read(ENUM_DISPLAY_SETTINGS_MODE(index)) else {
                break;
            };
            if mode.dmPelsWidth == active.dmPelsWidth
                && mode.dmPelsHeight == active.dmPelsHeight
                && mode.dmBitsPerPel == active.dmBitsPerPel
                && unsafe {
                    mode.Anonymous1.Anonymous2.dmDisplayOrientation
                        == active.Anonymous1.Anonymous2.dmDisplayOrientation
                }
            {
                modes.push(mode.dmDisplayFrequency);
            }
        }
    }
    DisplayRates {
        display_name,
        refresh_hz,
        frame_rates: recording_rates(refresh_hz, modes),
    }
}

pub(super) fn source_rates(id: &str) -> Result<DisplayRates, &'static str> {
    let _apartment = check_support()?;
    Ok(display_rates(capture_item(id)?.monitor()))
}

type CaptureError = Box<dyn std::error::Error + Send + Sync>;

#[link(name = "ntdll")]
extern "system" {
    fn RtlGetVersion(version: *mut OSVERSIONINFOW) -> i32;
}

struct Apartment;

impl Apartment {
    fn enter() -> windows_recording::core::Result<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        let apartment = Self;
        // windows-rs stores agile activation factories for the life of the process.
        // Retain one MTA reference for the same lifetime so those caches survive idle workers.
        static MTA: std::sync::OnceLock<Result<(), i32>> = std::sync::OnceLock::new();
        if let Err(code) = *MTA.get_or_init(|| unsafe {
            CoIncrementMTAUsage()
                .map(|_| ())
                .map_err(|error| error.code().0)
        }) {
            return Err(windows_recording::core::Error::from_hresult(
                windows_recording::core::HRESULT(code),
            ));
        }
        Ok(apartment)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn check_support() -> Result<Apartment, &'static str> {
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    if (unsafe { RtlGetVersion(&mut version) }) < 0 || version.dwBuildNumber < 19041 {
        return Err("unsupported");
    }
    let apartment = Apartment::enter().map_err(|error| report("unavailable", error))?;
    if !GraphicsCaptureApi::is_supported().map_err(|error| report("unavailable", error))? {
        return Err("unavailable");
    }
    Ok(apartment)
}

fn report(code: &'static str, error: impl std::fmt::Display) -> &'static str {
    super::diagnostics::warn_code(
        super::diagnostics::recording_id(code),
        "recording-operation",
        code,
        error,
    );
    code
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    #[serde(flatten)]
    rates: DisplayRates,
    id: String,
    kind: &'static str,
    title: String,
    width: Option<u32>,
    height: Option<u32>,
}

fn window_id(window: &Window) -> Option<String> {
    let pid = window.process_id().ok()?;
    Some(format!("window:{pid}:{:x}", window.as_raw_hwnd() as usize))
}

fn monitor_id(monitor: &Monitor) -> String {
    format!("monitor:{:x}", monitor.as_raw_hmonitor() as usize)
}

fn monitor_bounds(monitor: &Monitor) -> Option<Rect> {
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let handle = HMONITOR(monitor.as_raw_hmonitor() as isize);
    if !unsafe { GetMonitorInfoW(handle, &mut info) }.as_bool() {
        return None;
    }
    let area = info.rcMonitor;
    Some(Rect {
        x: area.left,
        y: area.top,
        width: u32::try_from(area.right.checked_sub(area.left)?).ok()?,
        height: u32::try_from(area.bottom.checked_sub(area.top)?).ok()?,
    })
}

fn relative_crop(desktop: &Rect, selection: &Rect, monitor: &Rect) -> Option<Rect> {
    if selection.x < 0 || selection.y < 0 {
        return None;
    }
    let x = desktop.x.checked_add(selection.x)?.checked_sub(monitor.x)?;
    let y = desktop.y.checked_add(selection.y)?.checked_sub(monitor.y)?;
    let right = u32::try_from(x).ok()?.checked_add(selection.width)?;
    let bottom = u32::try_from(y).ok()?.checked_add(selection.height)?;
    (right <= monitor.width && bottom <= monitor.height).then(|| Rect {
        x,
        y,
        width: selection.width,
        height: selection.height,
    })
}

pub(super) fn select_region(desktop: &Rect, selection: &Rect) -> Result<Region, &'static str> {
    let within_desktop = relative_crop(desktop, selection, desktop).is_some();
    if !within_desktop || selection.width < 2 || selection.height < 2 {
        return Err("invalidRegion");
    }
    Monitor::enumerate()
        .map_err(|error| report("sourcesFailed", error))?
        .into_iter()
        .find_map(|monitor| {
            let bounds = monitor_bounds(&monitor)?;
            let crop = relative_crop(desktop, selection, &bounds)?;
            Some(Region {
                display: monitor_id(&monitor),
                bounds,
                crop,
            })
        })
        .ok_or("regionSingleDisplay")
}

pub(super) fn sources() -> Result<Vec<Source>, &'static str> {
    let _apartment = check_support()?;
    let monitors = Monitor::enumerate().map_err(|error| report("sourcesFailed", error))?;
    let windows = Window::enumerate().map_err(|error| report("sourcesFailed", error))?;
    let refresh: std::collections::HashMap<_, _> = monitors
        .iter()
        .map(|m| (monitor_id(m), display_rates(Some(*m))))
        .collect();
    let mut sources: Vec<_> = monitors
        .into_iter()
        .map(|monitor| {
            let rates = refresh[&monitor_id(&monitor)].clone();
            Source {
                title: rates.display_name.clone(),
                rates,
                id: monitor_id(&monitor),
                kind: "monitor",
                width: monitor.width().ok(),
                height: monitor.height().ok(),
            }
        })
        .collect();
    sources.extend(windows.into_iter().filter_map(|window| {
        // Our own settings and floating controls disappear when capture starts.
        if window.process_id().ok() == Some(std::process::id()) {
            return None;
        }
        let title = window.title().ok()?;
        if title.trim().is_empty() {
            return None;
        }
        let rates = window
            .monitor()
            .and_then(|m| refresh.get(&monitor_id(&m)).cloned())
            .unwrap_or_else(|| display_rates(None));
        Some(Source {
            rates,
            id: window_id(&window)?,
            kind: "window",
            title,
            width: None,
            height: None,
        })
    }));
    Ok(sources)
}

#[derive(Clone, Copy)]
enum CaptureTarget {
    Monitor(Monitor),
    Window(Window),
}

impl CaptureTarget {
    fn monitor(self) -> Option<Monitor> {
        match self {
            Self::Monitor(monitor) => Some(monitor),
            Self::Window(window) => window.monitor(),
        }
    }

    fn validate_rate(self, fps: u32) -> Result<(), &'static str> {
        // Existing recording presets may use a lower, non-display frame rate.
        // A recording need not change the physical display mode.
        let ceiling = self
            .monitor()
            .and_then(|m| m.refresh_rate().ok())
            .filter(|hz| *hz > 1)
            .unwrap_or(30)
            .clamp(30, 240);
        if (15..=ceiling).contains(&fps) {
            Ok(())
        } else {
            Err("unsupportedFrameRate")
        }
    }

    fn bounds(self) -> Option<Rect> {
        match self {
            Self::Monitor(monitor) => monitor_bounds(&monitor),
            Self::Window(window) => {
                let mut rect = RECT::default();
                unsafe {
                    DwmGetWindowAttribute(
                        HWND(window.as_raw_hwnd() as isize),
                        DWMWA_EXTENDED_FRAME_BOUNDS,
                        (&mut rect as *mut RECT).cast(),
                        std::mem::size_of::<RECT>() as u32,
                    )
                }
                .ok()?;
                Some(Rect {
                    x: rect.left,
                    y: rect.top,
                    width: (rect.right - rect.left).max(0) as u32,
                    height: (rect.bottom - rect.top).max(0) as u32,
                })
            }
        }
    }

    fn origin(self) -> Option<(i32, i32)> {
        self.bounds().map(|bounds| (bounds.x, bounds.y))
    }
}

impl TryFrom<CaptureTarget> for GraphicsCaptureItemType {
    type Error = CaptureError;

    fn try_from(target: CaptureTarget) -> Result<Self, Self::Error> {
        match target {
            CaptureTarget::Monitor(monitor) => Ok(monitor.try_into()?),
            CaptureTarget::Window(window) => Ok(window.try_into()?),
        }
    }
}

fn capture_item(id: &str) -> Result<CaptureTarget, &'static str> {
    if id.starts_with("monitor:") {
        let monitor = Monitor::enumerate()
            .map_err(|error| report("sourcesFailed", error))?
            .into_iter()
            .find(|monitor| monitor_id(monitor) == id)
            .ok_or("sourceGone")?;
        return Ok(CaptureTarget::Monitor(monitor));
    }
    let window = Window::enumerate()
        .map_err(|error| report("sourcesFailed", error))?
        .into_iter()
        .find(|window| window_id(window).as_deref() == Some(id))
        .ok_or("sourceGone")?;
    Ok(CaptureTarget::Window(window))
}

pub(super) fn source_center(id: &str) -> Option<(i32, i32)> {
    let bounds = capture_item(id).ok()?.bounds()?;
    Some((
        bounds.x + bounds.width as i32 / 2,
        bounds.y + bounds.height as i32 / 2,
    ))
}

pub(super) fn profile_title(source: &str) -> Result<Option<String>, &'static str> {
    if source == "region" {
        return Ok(None);
    }
    let _support = check_support()?;
    match capture_item(source)? {
        CaptureTarget::Window(window) => window.title().map(Some).map_err(|_| "sourceGone"),
        CaptureTarget::Monitor(_) => Ok(None),
    }
}

pub(super) fn resolve_profile_source(
    source: &str,
    title: Option<&str>,
) -> Result<String, &'static str> {
    let _support = check_support()?;
    if let Some(title) = title {
        let windows = Window::enumerate().map_err(|_| "sourceGone")?;
        let mut matching = windows
            .iter()
            .filter(|window| window.title().is_ok_and(|current| current == title))
            .filter_map(window_id);
        let first = matching.next().ok_or("sourceGone")?;
        if first == source {
            return Ok(first);
        }
        let mut unique = true;
        for next in matching {
            if next == source {
                return Ok(next);
            }
            unique = false;
        }
        if !unique {
            return Err("profileWindowAmbiguous");
        }
        return Ok(first);
    }
    capture_item(source)?;
    Ok(source.to_owned())
}

pub(super) struct TemporaryMp4 {
    pub(super) path: PathBuf,
    keep: bool,
}

#[derive(Debug)]
pub(super) struct PublishedRecording {
    pub(super) path: PathBuf,
    pub(super) fingerprint: Option<super::history::Fingerprint>,
    pub(super) partial: bool,
}

impl TemporaryMp4 {
    pub(super) fn create(directory: &Path) -> Result<Self, &'static str> {
        Self::create_for(directory, "mp4")
    }

    pub(super) fn create_for(directory: &Path, extension: &str) -> Result<Self, &'static str> {
        let mut random = [0_u8; 8];
        getrandom::getrandom(&mut random).map_err(|error| report("saveFailed", error))?;
        let path = directory.join(format!(
            "ToolKnit-{}.partial.{extension}",
            hex::encode(random)
        ));
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| report("saveFailed", error))?;
        Ok(Self { path, keep: false })
    }

    pub(super) fn publish(mut self, destination: PathBuf) -> (PathBuf, Option<&'static str>) {
        let result = move_without_replace(&self.path, &destination);
        self.keep = true;
        match result {
            Ok(()) => (destination, None),
            Err(error) => (self.path.clone(), Some(report("savedTemporary", error))),
        }
    }

    pub(super) fn publish_identified(
        self,
        destination: PathBuf,
    ) -> (PublishedRecording, Option<&'static str>) {
        // Read the encoder's closed output before exposing its public name.
        let fingerprint = super::history::fingerprint(&self.path);
        let (path, warning) = self.publish(destination);
        (
            PublishedRecording {
                path,
                fingerprint,
                partial: false,
            },
            warning,
        )
    }
}

pub(super) fn move_without_replace(source: &Path, target: &Path) -> windows::core::Result<()> {
    unsafe {
        MoveFileExW(
            &HSTRING::from(source.as_os_str()),
            &HSTRING::from(target.as_os_str()),
            MOVE_FILE_FLAGS(0),
        )
    }
}

pub(super) fn copy_recording(
    source: &Path,
    target: &Path,
) -> Result<PublishedRecording, &'static str> {
    let input = fs::File::open(source).map_err(|error| report("saveFailed", error))?;
    copy_open_recording(input, target)
}

pub(super) fn copy_open_recording(
    mut input: fs::File,
    target: &Path,
) -> Result<PublishedRecording, &'static str> {
    let parent = target.parent().ok_or("invalidPath")?;
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .ok_or("invalidPath")?;
    let temp = TemporaryMp4::create_for(parent, extension)?;
    OpenOptions::new()
        .write(true)
        .open(&temp.path)
        .and_then(|mut file| {
            std::io::copy(&mut input, &mut file)?;
            file.sync_all()
        })
        .map_err(|error| report("saveFailed", error))?;
    let fingerprint = super::history::fingerprint(&temp.path);
    move_without_replace(&temp.path, target).map_err(|error| report("saveFailed", error))?;
    Ok(PublishedRecording {
        path: target.to_owned(),
        fingerprint,
        partial: false,
    })
}

impl Drop for TemporaryMp4 {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(super) fn destination(path: &str) -> Result<PathBuf, &'static str> {
    let path = PathBuf::from(path);
    if !path.is_absolute() || !super::format::Container::known_path(&path) {
        return Err("invalidPath");
    }
    let name = path.file_name().ok_or("invalidPath")?;
    if name.to_string_lossy().contains(':') {
        return Err("invalidPath");
    }
    let directory = path
        .parent()
        .ok_or("invalidPath")?
        .canonicalize()
        .map_err(|error| report("saveFailed", error))?;
    if !directory.is_dir() {
        return Err("invalidPath");
    }
    let path = directory.join(name);
    match path.symlink_metadata() {
        Ok(_) => Err("fileExists"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(report("saveFailed", error)),
    }
}

pub(super) const LOW_SPACE: u64 = 512 * 1024 * 1024;
const STOP_SPACE: u64 = 128 * 1024 * 1024;
const RECOVERY_INTERVAL: Duration = Duration::from_secs(20);

pub(super) fn disk_space(path: &Path) -> Result<u64, &'static str> {
    let directory = path.parent().ok_or("invalidPath")?;
    let mut bytes = 0;
    unsafe {
        GetDiskFreeSpaceExW(
            &HSTRING::from(directory.as_os_str()),
            Some(&mut bytes),
            None,
            None,
        )
    }
    .map_err(|error| report("diskSpaceFailed", error))?;
    Ok(bytes)
}

pub(super) fn audio_devices() -> Result<Vec<audio::Device>, &'static str> {
    let _apartment = check_support()?;
    audio::devices().map_err(|error| report("audioFailed", error))
}

pub(super) fn audio_levels(
    system: bool,
    mic: bool,
    id: Option<&str>,
) -> Result<[Option<f32>; 2], &'static str> {
    let _apartment = check_support()?;
    audio::levels(system, mic, id).map_err(|error| report("audioFailed", error))
}

pub(super) fn preflight(
    source: &str,
    path: &str,
    audio: AudioOptions,
    options: &RecordingOptions,
    region: Option<&Region>,
    test_encoder: bool,
) -> Vec<super::trace::Check> {
    let check =
        |key, id, result, blocking| super::trace::check("recording", key, id, result, blocking);
    let apartment = check_support();
    let bounds = apartment.as_ref().map_err(|code| *code).and_then(|_| {
        let target = capture_item(if source == "region" {
            &region.ok_or("invalidRegion")?.display
        } else {
            source
        })?;
        target.validate_rate(options.frame_rate)?;
        if let Some(region) = region.filter(|_| source == "region") {
            if !matches!(&target, CaptureTarget::Monitor(monitor) if monitor_bounds(monitor).as_ref() == Some(&region.bounds)) {
                return Err("regionDisplayChanged");
            }
            Ok(region.crop.clone())
        } else {
            target.bounds().ok_or("sourceGone")
        }
    });
    let mut checks = vec![check(
        "source",
        "TK-REC-001",
        bounds.as_ref().map(|_| ()).map_err(|code| *code),
        true,
    )];
    let output = check_output(path, options);
    checks.push(check("directory", "TK-REC-004", output, true));
    if apartment.is_ok() && (audio.system_sound || audio.microphone) {
        let levels = audio::levels(
            audio.system_sound,
            audio.microphone,
            options.microphone_id.as_deref(),
        )
        .map_err(|error| report("audioFailed", error));
        if audio.system_sound {
            checks.push(check(
                "system-audio",
                "TK-REC-003",
                levels.and_then(|levels| levels[0].map(|_| ()).ok_or("systemSoundFailed")),
                true,
            ));
        }
        if audio.microphone {
            checks.push(check(
                "microphone",
                "TK-REC-003",
                levels.and_then(|levels| levels[1].map(|_| ()).ok_or("microphoneFailed")),
                true,
            ));
        }
    }
    if options.recoverable
        || options.split_size_mb > 0
        || options.separate_tracks
        || !options.output.native()
    {
        checks.push(check(
            "ffmpeg",
            "TK-REC-002",
            media::require_encoder(options.output, false),
            true,
        ));
    }
    if test_encoder {
        if let Ok(bounds) = bounds {
            let size = size_for_quality((bounds.width, bounds.height), options.quality);
            let result = run_encoder_preflight(
                size,
                audio.system_sound || audio.microphone,
                options.quality,
                options.frame_rate,
            );
            let blocking = result == Err("nativeEncoderUnavailable");
            checks.push(check("encoder", "TK-REC-002", result, blocking));
        }
    }
    checks
}

fn check_output(path: &str, options: &RecordingOptions) -> Result<(), &'static str> {
    destination(path).and_then(|path| {
        if !options.output.valid() || !options.output.matches_path(&path) {
            return Err("invalidVideoOutput");
        }
        if disk_space(&path)? < STOP_SPACE {
            return Err("lowSpaceStopped");
        }
        TemporaryMp4::create(path.parent().ok_or("invalidPath")?)?;
        Ok(())
    })
}

const ENCODER_PREFLIGHT_FLAG: &str = "--toolknit-encoder-preflight";
const ENCODER_PROBE_ERROR: i32 = 2;
const ENCODER_PROBE_INVALID: i32 = 3;

fn run_encoder_preflight(
    size: (u32, u32),
    has_audio: bool,
    quality: Quality,
    frame_rate: u32,
) -> Result<(), &'static str> {
    let probe =
        TemporaryMp4::create(&std::env::temp_dir()).map_err(|_| "encoderProbeUnavailable")?;
    let exe = std::env::current_exe().map_err(|_| "encoderProbeUnavailable")?;
    let quality = match quality {
        Quality::Compact => "compact",
        Quality::Standard => "standard",
        Quality::High => "high",
    };
    let mut child = Command::new(exe)
        .arg(ENCODER_PREFLIGHT_FLAG)
        .arg(&probe.path)
        .arg(size.0.to_string())
        .arg(size.1.to_string())
        .arg(if has_audio { "audio" } else { "silent" })
        .arg(quality)
        .arg(frame_rate.to_string())
        .creation_flags(crate::native_runtime::core_runtime::CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| {
            super::diagnostics::warn("TK-REC-002", "encoder-probe-spawn", error);
            "encoderProbeUnavailable"
        })?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(ENCODER_PROBE_INVALID);
                let system = format!("0x{:08X}", code as u32);
                super::diagnostics::warn("TK-REC-002", "encoder-probe-exit", system);
                return Err(encoder_probe_result(code));
            }
            Ok(None) if started.elapsed() < Duration::from_secs(8) => {
                thread::sleep(Duration::from_millis(25))
            }
            result => {
                let code = if result.is_err() {
                    "wait-failed"
                } else {
                    "timeout"
                };
                let _ = child.kill();
                let _ = child.wait();
                super::trace::failure("TK-REC-002", "encoder-probe-wait", code);
                return Err("encoderProbeUnavailable");
            }
        }
    }
}

fn encoder_probe_result(code: i32) -> &'static str {
    // HRESULTs returned by Media Foundation identify a failed encode. An
    // unexpected worker termination does not establish encoder availability.
    if code == ENCODER_PROBE_ERROR || (code as u32 >> 16) == 0xC00D {
        "nativeEncoderUnavailable"
    } else {
        "encoderProbeUnavailable"
    }
}

pub(in crate::native_runtime) fn dispatch_encoder_preflight() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.to_str()? != ENCODER_PREFLIGHT_FLAG {
        return None;
    }
    Some(encoder_preflight_worker(args).unwrap_or(ENCODER_PROBE_INVALID))
}

fn encoder_preflight_worker(mut args: impl Iterator<Item = std::ffi::OsString>) -> Option<i32> {
    let path = PathBuf::from(args.next()?);
    let width = args.next()?.to_str()?.parse::<u32>().ok()?;
    let height = args.next()?.to_str()?.parse::<u32>().ok()?;
    let has_audio = match args.next()?.to_str()? {
        "audio" => true,
        "silent" => false,
        _ => return None,
    };
    let quality = match args.next()?.to_str()? {
        "compact" => Quality::Compact,
        "standard" => Quality::Standard,
        "high" => Quality::High,
        _ => return None,
    };
    let frame_rate = args.next()?.to_str()?.parse::<u32>().ok()?;
    if !(15..=240).contains(&frame_rate) {
        return None;
    }
    let name = path
        .file_name()?
        .to_str()?
        .strip_prefix("ToolKnit-")?
        .strip_suffix(".partial.mp4")?;
    if path.parent()? != std::env::temp_dir()
        || name.len() != 16
        || !name.bytes().all(|b| b.is_ascii_hexdigit())
        || !(MIN_ENCODED_EDGE..=2560).contains(&width)
        || !(MIN_ENCODED_EDGE..=2560).contains(&height)
        || !path.symlink_metadata().ok()?.file_type().is_file()
        || args.next().is_some()
    {
        return None;
    }
    let result = (|| -> Result<(), CaptureError> {
        let _apartment = Apartment::enter()?;
        let mut encoder = Video::encoder(&path, (width, height), has_audio, quality, frame_rate)?;
        let frame = vec![0; width as usize * height as usize * 4];
        encoder.send_frame_buffer(&frame, 0)?;
        if has_audio {
            encoder.send_audio_buffer(&[0; 6400], 0)?;
        }
        encoder.finish()?;
        Ok(())
    })();
    Some(match result {
        Ok(()) => 0,
        Err(error) => super::diagnostics::hresult(&error.to_string())
            .map_or(ENCODER_PROBE_ERROR, |code| code as i32),
    })
}

#[test]
fn encoder_preflight_distinguishes_media_errors_from_worker_crashes() {
    assert_eq!(
        encoder_probe_result(0xC00D6D60u32 as i32),
        "nativeEncoderUnavailable"
    );
    assert_eq!(
        encoder_probe_result(0xC0000005u32 as i32),
        "encoderProbeUnavailable"
    );
}

struct SourcePreview {
    sender: std::sync::mpsc::SyncSender<Preview>,
    crop: Option<Rect>,
    masks: Vec<NormalizedRect>,
}

#[derive(Serialize)]
pub(super) struct Preview {
    jpeg: String,
    width: u32,
    height: u32,
}

impl GraphicsCaptureApiHandler for SourcePreview {
    type Flags = (
        std::sync::mpsc::SyncSender<Preview>,
        Option<Rect>,
        Vec<NormalizedRect>,
    );
    type Error = CaptureError;

    fn new(context: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            sender: context.flags.0,
            crop: context.flags.1,
            masks: context.flags.2,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let mut buffer = if let Some(crop) = &self.crop {
            let x = crop.x as u32;
            let y = crop.y as u32;
            if x + crop.width > frame.width() || y + crop.height > frame.height() {
                return Err("Display geometry changed".into());
            }
            frame.buffer_crop(x, y, x + crop.width, y + crop.height)?
        } else {
            frame.buffer()?
        };
        let (width, height) = (buffer.width(), buffer.height());
        let (w, h) = fit_size((width, height), (480, 270));
        let pitch = buffer.row_pitch() as usize;
        let pixels = buffer.as_raw_buffer();
        let mut image = image::RgbImage::from_fn(w, h, |x, y| {
            let offset = (y * height / h) as usize * pitch + (x * width / w) as usize * 4;
            image::Rgb([pixels[offset + 2], pixels[offset + 1], pixels[offset]])
        });
        visuals::mask_preview(&mut image, &self.masks);
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80).encode_image(&image)?;
        use base64::Engine;
        let _ = self.sender.try_send(Preview {
            jpeg: base64::engine::general_purpose::STANDARD.encode(jpeg),
            width,
            height,
        });
        control.stop();
        Ok(())
    }
}

pub(super) fn preview_with_masks(
    source: &str,
    region: Option<Region>,
    masks: Vec<NormalizedRect>,
) -> Result<Preview, &'static str> {
    if masks.len() > 12 || masks.iter().any(|mask| !mask.valid()) {
        return Err("invalidVisuals");
    }
    let _apartment = check_support()?;
    let target = capture_item(
        region
            .as_ref()
            .map_or(source, |region| region.display.as_str()),
    )?;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let control = SourcePreview::start_free_threaded(Settings::new(
        target,
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::Default,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        (sender, region.map(|region| region.crop), masks),
    ))
    .map_err(|error| report("previewFailed", error))?;
    let image = receiver
        .recv_timeout(Duration::from_secs(3))
        .map_err(|error| report("previewFailed", error));
    if control.is_finished() {
        let _ = control.wait();
    } else {
        let _ = control.stop();
    }
    image
}

struct Capture {
    path: PathBuf,
    timeline: Arc<RecordingTimeline>,
    has_audio: bool,
    region: Option<Region>,
    quality: Quality,
    video: Option<Video>,
    encoder_start_failed: bool,
    options: RecordingOptions,
    camera: Option<Arc<webcam::Camera>>,
    controls: Arc<Mutex<LiveControls>>,
    geometry_changed: bool,
    source_closed: bool,
    operation_id: Option<String>,
    captures_desktop_annotations: bool,
}

struct Video {
    encoder: VideoEncoder,
    size: (u32, u32),
    pixels: Vec<u8>,
    latest_pixels: Vec<u8>,
    staging: Option<StagingTexture>,
    new_frame: bool,
    frame_rate: u32,
    last_sample: Option<Duration>,
    offset: Duration,
    content_size: (u32, u32),
    highlight: Option<(i32, i32, Duration)>,
    decorated: Vec<u8>,
    masks: Vec<NormalizedRect>,
    strokes: Vec<visuals::Stroke>,
    draft: Option<(Annotation, visuals::Point, visuals::Point)>,
    moved_stroke: Option<(usize, visuals::Stroke)>,
    camera: Option<Arc<webcam::Camera>>,
    controls: Arc<Mutex<LiveControls>>,
    captures_desktop_annotations: bool,
}

pub(super) fn fit_size(
    (width, height): (u32, u32),
    (max_width, max_height): (u32, u32),
) -> (u32, u32) {
    if width <= max_width && height <= max_height {
        return (width, height);
    }
    let scaled =
        |value, limit, base| (u64::from(value) * u64::from(limit) / u64::from(base)) as u32;
    if u64::from(width) * u64::from(max_height) > u64::from(height) * u64::from(max_width) {
        (max_width, scaled(height, max_width, width).max(1))
    } else {
        (scaled(width, max_height, height).max(1), max_height)
    }
}

fn display_point(
    content: (u32, u32),
    target: (u32, u32),
    (x, y): (i32, i32),
) -> Option<(i32, i32)> {
    if x < 0 || y < 0 || x as u32 >= content.0 || y as u32 >= content.1 {
        return None;
    }
    Some(project_point(content, target, (x, y)))
}

fn project_point(
    content: (u32, u32),
    target: (u32, u32),
    (x, y): visuals::Point,
) -> visuals::Point {
    let (w, h) = fit_size(content, target);
    let scale = |value, fitted, source| {
        (i64::from(value) * i64::from(fitted)).div_euclid(i64::from(source)) as i32
    };
    (
        scale(x, w, content.0) + ((target.0 - w) / 2) as i32,
        scale(y, h, content.1) + ((target.1 - h) / 2) as i32,
    )
}

fn cursor_point(item: CaptureTarget, region: Option<&Region>) -> Option<(i32, i32)> {
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.ok()?;
    if let CaptureTarget::Window(window) = item {
        let target = HWND(window.as_raw_hwnd() as isize);
        let hovered = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        if hovered != target {
            return None;
        }
    }
    let (x, y) = annotation_origin(item, region)?;
    Some((point.x - x, point.y - y))
}

fn annotation_origin(item: CaptureTarget, region: Option<&Region>) -> Option<visuals::Point> {
    let (x, y) = item.origin()?;
    Some(region.map_or((x, y), |region| (x + region.crop.x, y + region.crop.y)))
}

fn annotation_frame(
    item: CaptureTarget,
    region: Option<&Region>,
    video: &Video,
) -> Option<annotation_overlay::Frame> {
    let strokes = Video::visible_strokes(&video.strokes, video.moved_stroke.as_ref())
        .map(|stroke| (stroke.kind, stroke.from, stroke.to))
        .chain(video.draft)
        .filter(|(kind, from, to)| *kind == Annotation::Pointer || from != to);
    let (width, height) = video.content_size;
    let (fit_width, fit_height) = fit_size(video.content_size, video.size);
    let offset = (
        (video.size.0 - fit_width) / 2,
        (video.size.1 - fit_height) / 2,
    );
    let project = |(x, y): visuals::Point| {
        (
            ((x - offset.0 as i32) * width as i32 / fit_width as i32).clamp(0, width as i32 - 1),
            ((y - offset.1 as i32) * height as i32 / fit_height as i32).clamp(0, height as i32 - 1),
        )
    };
    let mut shapes: Vec<_> = strokes
        .map(|(kind, from, to)| (kind, project(from), project(to)))
        .collect();
    if shapes.is_empty() {
        return None;
    }
    if let CaptureTarget::Window(window) = item {
        if unsafe { GetForegroundWindow() } != HWND(window.as_raw_hwnd() as isize)
            && cursor_point(item, region).is_none()
        {
            return None;
        }
    }
    let (x, y) = annotation_origin(item, region)?;
    let mut points = shapes.iter().flat_map(|&(_, from, to)| [from, to]);
    let (first_x, first_y) = points.next()?;
    let (left, top, right, bottom) = points.fold(
        (first_x, first_y, first_x, first_y),
        |(left, top, right, bottom), (x, y)| (left.min(x), top.min(y), right.max(x), bottom.max(y)),
    );
    // Leave room for the arrowhead and line width, clipped to the source.
    let left = (left - 32).max(0);
    let top = (top - 32).max(0);
    let right = (right + 33).min(width as i32);
    let bottom = (bottom + 33).min(height as i32);
    for (_, from, to) in &mut shapes {
        *from = (from.0 - left, from.1 - top);
        *to = (to.0 - left, to.1 - top);
    }
    Some(annotation_overlay::Frame {
        origin: (x + left, y + top),
        size: ((right - left) as u32, (bottom - top) as u32),
        shapes,
    })
}

#[cfg(test)]
pub(super) fn output_size(source: (u32, u32)) -> (u32, u32) {
    size_for_quality(source, Quality::Standard)
}

fn size_for_quality(source: (u32, u32), quality: Quality) -> (u32, u32) {
    let max_edge = quality.video().0;
    let (width, height) = fit_size(source, (max_edge, max_edge));
    (
        (width & !1).max(MIN_ENCODED_EDGE),
        (height & !1).max(MIN_ENCODED_EDGE),
    )
}

impl Video {
    fn new(
        path: &Path,
        (width, height): (u32, u32),
        has_audio: bool,
        quality: Quality,
        frame_rate: u32,
        masks: Vec<NormalizedRect>,
        camera: Option<Arc<webcam::Camera>>,
        controls: Arc<Mutex<LiveControls>>,
        captures_desktop_annotations: bool,
    ) -> Result<Self, CaptureError> {
        let encoder = Self::encoder(path, (width, height), has_audio, quality, frame_rate)?;
        Ok(Self {
            encoder,
            size: (width, height),
            pixels: vec![0; (width * height * 4) as usize],
            staging: None,
            latest_pixels: vec![0; (width * height * 4) as usize],
            new_frame: false,
            frame_rate,
            last_sample: None,
            offset: Duration::ZERO,
            content_size: (width, height),
            highlight: None,
            decorated: Vec::new(),
            masks,
            strokes: Vec::new(),
            draft: None,
            moved_stroke: None,
            camera,
            controls,
            captures_desktop_annotations,
        })
    }

    fn visible_strokes<'a>(
        strokes: &'a [visuals::Stroke],
        preview: Option<&'a (usize, visuals::Stroke)>,
    ) -> impl Iterator<Item = &'a visuals::Stroke> {
        strokes.iter().enumerate().map(move |(index, stroke)| {
            preview
                .filter(|(moved_index, _)| *moved_index == index)
                .map_or(stroke, |(_, moved)| moved)
        })
    }

    fn annotation_pick_radius(&self) -> f64 {
        let (width, _) = fit_size(self.content_size, self.size);
        // Keep the pick radius close to seven desktop pixels at any output quality.
        (7.0 * f64::from(width) / f64::from(self.content_size.0)).max(3.0)
    }

    fn annotation_at(&self, point: visuals::Point) -> Option<usize> {
        let radius = self.annotation_pick_radius();
        self.strokes
            .iter()
            .rposition(|stroke| stroke.hits(point, radius))
    }

    fn erase_annotations(&mut self, path: Vec<annotation_input::Drag>) {
        let radius = self.annotation_pick_radius();
        for (from, to) in path {
            let end = project_point(self.content_size, self.size, to);
            if from == to {
                if let Some(index) = self.annotation_at(end) {
                    self.strokes.remove(index);
                }
            } else {
                let start = project_point(self.content_size, self.size, from);
                self.strokes
                    .retain(|stroke| !stroke.hits_path(start, end, radius));
            }
        }
    }

    fn move_stroke(
        &self,
        (start, cursor): annotation_input::Drag,
    ) -> Option<(usize, visuals::Stroke)> {
        let start = display_point(self.content_size, self.size, start)?;
        let cursor = display_point(self.content_size, self.size, cursor)?;
        // Pick against the committed position until release, even when the preview
        // crosses another shape or the mouse leaves the stroke's original outline.
        let index = self.annotation_at(start)?;
        let stroke = &self.strokes[index];
        let (width, height) = fit_size(self.content_size, self.size);
        let left = ((self.size.0 - width) / 2) as i32;
        let top = ((self.size.1 - height) / 2) as i32;
        let right = left + width as i32 - 1;
        let bottom = top + height as i32 - 1;
        let dx = (cursor.0 - start.0).clamp(
            (left - stroke.from.0.min(stroke.to.0)).min(0),
            (right - stroke.from.0.max(stroke.to.0)).max(0),
        );
        let dy = (cursor.1 - start.1).clamp(
            (top - stroke.from.1.min(stroke.to.1)).min(0),
            (bottom - stroke.from.1.max(stroke.to.1)).max(0),
        );
        Some((
            index,
            visuals::Stroke {
                kind: stroke.kind,
                from: (stroke.from.0 + dx, stroke.from.1 + dy),
                to: (stroke.to.0 + dx, stroke.to.1 + dy),
            },
        ))
    }

    fn encoder(
        path: &Path,
        (width, height): (u32, u32),
        has_audio: bool,
        quality: Quality,
        frame_rate: u32,
    ) -> Result<VideoEncoder, CaptureError> {
        let path = path
            .to_str()
            .ok_or("Recording path must be valid Unicode")?;
        let path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{unc}")
        } else {
            path.strip_prefix(r"\\?\").unwrap_or(path).to_owned()
        };
        let file =
            StorageFile::GetFileFromPathAsync(&windows_recording::core::HSTRING::from(path))?
                .join()?;
        let stream = file.OpenAsync(FileAccessMode::ReadWrite)?.join()?;
        Ok(VideoEncoder::new_from_stream(
            VideoSettingsBuilder::new(width, height)
                .bitrate(quality.bitrate(frame_rate))
                .frame_rate(frame_rate)
                .sub_type(VideoSettingsSubType::H264),
            AudioSettingsBuilder::default().disabled(!has_audio),
            ContainerSettingsBuilder::default(),
            stream,
        )?)
    }

    fn file_sample(&mut self, position: Duration, use_latest: bool) -> Result<(), CaptureError> {
        let timestamp = position.saturating_sub(self.offset).as_nanos() / 100;
        let latest = use_latest && self.new_frame;
        let source = if latest {
            &self.latest_pixels
        } else {
            &self.pixels
        };
        let click = self
            .highlight
            .filter(|(_, _, until)| position <= *until)
            .and_then(|(x, y, _)| display_point(self.content_size, self.size, (x, y)));
        let camera = self.camera.as_ref().and_then(|camera| {
            let controls = self.controls.lock().ok()?;
            if !controls.camera_visible {
                return None;
            }
            Some((controls.camera?, camera.frame()?))
        });
        // Monitor capture already contains the visible annotation pixels. A window
        // capture doesn't include the separate desktop layer. The webcam also
        // replaces any desktop pixels within its inset.
        let composite_annotations = (!self.captures_desktop_annotations || camera.is_some())
            && (!self.strokes.is_empty() || self.draft.is_some());
        let camera_rect = camera.as_ref().map(|(rect, _)| *rect);
        let output = if !self.masks.is_empty()
            || click.is_some()
            || composite_annotations
            || camera.is_some()
        {
            self.decorated.clear();
            self.decorated.extend_from_slice(source);
            let mut surface = visuals::Surface::new(&mut self.decorated, self.size);
            let content = fit_size(self.content_size, self.size);
            if let Some((rect, frame)) = camera {
                surface.camera(rect, &frame);
            }
            if let Some(point) = click {
                surface.click(point);
            }
            if composite_annotations {
                if let Some(rect) = camera_rect.filter(|_| self.captures_desktop_annotations) {
                    surface.clip_to(rect);
                }
                for stroke in Self::visible_strokes(&self.strokes, self.moved_stroke.as_ref()) {
                    surface.stroke(stroke.kind, stroke.from, stroke.to);
                }
                if let Some((kind, from, to)) = self.draft {
                    surface.stroke(kind, from, to);
                }
            }
            // Conceal source pixels after compositing every other layer.
            for &rect in &self.masks {
                surface.mask(rect, content);
            }
            &self.decorated
        } else {
            source
        };
        self.encoder.send_frame_buffer(output, timestamp as i64)?;
        if latest {
            std::mem::swap(&mut self.pixels, &mut self.latest_pixels);
            self.new_frame = false;
        }
        self.last_sample = Some(position);
        Ok(())
    }

    fn render_frame(
        &mut self,
        frame: &mut Frame,
        region: Option<&Region>,
    ) -> Result<(), CaptureError> {
        let (width, height) = self.size;
        // Keep one staging texture per capture. Allocating and destroying a full
        // desktop texture on every refresh stalls the single-buffer capture pool.
        let (x, y, source_width, source_height) = if let Some(region) = region {
            if (frame.width(), frame.height()) != (region.bounds.width, region.bounds.height) {
                return Err("Display geometry changed during recording".into());
            }
            let crop = &region.crop;
            (crop.x as u32, crop.y as u32, crop.width, crop.height)
        } else {
            (0, 0, frame.width(), frame.height())
        };
        let desc = frame.desc();
        if source_width == 0
            || source_height == 0
            || x.checked_add(source_width).is_none_or(|v| v > desc.Width)
            || y.checked_add(source_height).is_none_or(|v| v > desc.Height)
        {
            return Err("Invalid recording surface".into());
        }
        if self.staging.as_ref().is_none_or(|tex| {
            let old = tex.desc();
            (old.Width, old.Height, old.Format) != (source_width, source_height, desc.Format)
        }) {
            self.staging = Some(StagingTexture::new(
                frame.device(),
                source_width,
                source_height,
                desc.Format,
            )?);
        }
        let texture = self.staging.as_ref().unwrap().texture();
        let area = D3D11_BOX {
            left: x,
            top: y,
            right: x + source_width,
            bottom: y + source_height,
            front: 0,
            back: 1,
        };
        let context = frame.device_context();
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // The capture callback owns this context. Map blocks until the bounded
        // copy is ready. No reference to the mapped BGRA rows escapes Unmap.
        unsafe {
            context.CopySubresourceRegion(
                texture,
                0,
                0,
                0,
                0,
                frame.as_raw_texture(),
                0,
                Some(&area),
            );
            context.Map(texture, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;
        }
        let stride = mapped.RowPitch as usize;
        let source = unsafe {
            std::slice::from_raw_parts(mapped.pData.cast::<u8>(), stride * source_height as usize)
        };
        self.content_size = (source_width, source_height);
        let (scaled_width, scaled_height) = fit_size((source_width, source_height), self.size);
        let (left, top) = ((width - scaled_width) / 2, (height - scaled_height) / 2);
        if self.size != (scaled_width, scaled_height) {
            self.latest_pixels.fill(0);
        }
        for y in 0..scaled_height {
            let src_y = (y * source_height / scaled_height) as usize;
            let src_row = &source[src_y * stride..][..(source_width * 4) as usize];
            let dst_offset = ((height - 1 - (y + top)) * width + left) as usize * 4;
            let dst_row = &mut self.latest_pixels[dst_offset..][..(scaled_width * 4) as usize];
            if scaled_width == source_width {
                dst_row.copy_from_slice(src_row);
            } else {
                for (x, pixel) in dst_row.chunks_exact_mut(4).enumerate() {
                    let src_x = x * source_width as usize / scaled_width as usize;
                    pixel.copy_from_slice(&src_row[src_x * 4..][..4]);
                }
            }
        }
        unsafe { context.Unmap(texture, 0) };
        self.new_frame = true;
        Ok(())
    }

    fn repeat_if_due(&mut self, position: Duration, use_latest: bool) -> Result<(), CaptureError> {
        let Some(last) = self.last_sample else {
            return Ok(());
        };
        let slot = frame_slot(position.saturating_sub(self.offset), self.frame_rate);
        let prior = frame_slot(last.saturating_sub(self.offset), self.frame_rate);
        // Give new screen pixels priority over repeats from the static-frame timer.
        let slot = if !self.new_frame && use_latest {
            slot.saturating_sub(1)
        } else {
            slot
        };
        if slot > prior {
            let sample = self.offset
                + Duration::from_nanos(slot * 1_000_000_000 / u64::from(self.frame_rate));
            self.file_sample(sample, use_latest)?;
        }
        Ok(())
    }
}

impl GraphicsCaptureApiHandler for Capture {
    type Flags = (
        PathBuf,
        Arc<RecordingTimeline>,
        bool,
        Option<Region>,
        RecordingOptions,
        Option<Arc<webcam::Camera>>,
        Arc<Mutex<LiveControls>>,
        bool,
        Option<String>,
    );
    type Error = CaptureError;

    fn new(context: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            path: context.flags.0,
            timeline: context.flags.1,
            has_audio: context.flags.2,
            region: context.flags.3,
            quality: context.flags.4.quality,
            options: context.flags.4,
            camera: context.flags.5,
            controls: context.flags.6,
            geometry_changed: false,
            source_closed: false,
            operation_id: context.flags.8,
            captures_desktop_annotations: context.flags.7,
            video: None,
            encoder_start_failed: false,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        if self.timeline.lock().is_stopped() {
            return Ok(());
        }
        let source_size = self.region.as_ref().map_or_else(
            || (frame.width(), frame.height()),
            |region| (region.crop.width, region.crop.height),
        );
        if !self.options.masks.is_empty()
            && self.options.mask_size != Some([source_size.0, source_size.1])
        {
            self.geometry_changed = true;
            control.stop();
            return Ok(());
        }
        if self.video.is_none() {
            let size = size_for_quality(source_size, self.quality);
            let result = (|| {
                #[cfg(test)]
                if self.controls.lock().unwrap().fail_encoder_start {
                    return Err("Media Foundation test failure (0xC00D6D60)".into());
                }
                Video::new(
                    &self.path,
                    size,
                    self.has_audio,
                    self.quality,
                    self.options.frame_rate,
                    self.options.masks.clone(),
                    self.camera.clone(),
                    self.controls.clone(),
                    self.captures_desktop_annotations,
                )
            })();
            self.video = Some(match result {
                Ok(video) => {
                    super::trace::worker(self.operation_id.clone(), || {
                        super::trace::stage("recording", "encoder-ready", "ok");
                    });
                    video
                }
                Err(error) => {
                    self.encoder_start_failed = true;
                    super::trace::worker(self.operation_id.clone(), || {
                        super::diagnostics::warn_code(
                            "TK-REC-002",
                            "encoder-init",
                            "nativeEncoderStartFailed",
                            &error,
                        );
                    });
                    return Err(error);
                }
            });
        }
        let video = self.video.as_mut().expect("video initialized");
        let observed = Instant::now();
        // Keep the latest image even when a sample is not due yet. A static
        // window may not send another frame after this update or after resume.
        video.render_frame(frame, self.region.as_ref())?;
        let mut timeline = self.timeline.lock();
        if video.last_sample.is_none() {
            if timeline.start(Instant::now()) {
                drop(timeline);
                video.file_sample(Duration::ZERO, true)?;
            }
        } else if timeline.active_at(observed) {
            let position = timeline.elapsed(observed);
            drop(timeline);
            video.repeat_if_due(position, true)?;
        }
        if let Some(last) = video.last_sample {
            self.timeline.video_sample(last);
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        self.source_closed = true;
        super::trace::worker(self.operation_id.clone(), || {
            super::trace::warning("TK-REC-001", "source-closed", "sourceDisconnected");
        });
        Ok(())
    }
}

#[cfg(test)]
pub(super) fn record(
    stop: &AtomicBool,
    timeline: &Arc<RecordingTimeline>,
    source: &str,
    path: &str,
    audio_options: AudioOptions,
    options: &RecordingOptions,
    region: Option<&Region>,
    free_space: &AtomicU64,
    on_started: impl Fn(),
    on_saving: impl FnOnce(),
) -> Result<Option<(PathBuf, Option<&'static str>)>, &'static str> {
    record_with_controls(
        stop,
        timeline,
        source,
        path,
        audio_options,
        options,
        region,
        free_space,
        Arc::new(Mutex::new(LiveControls::default())),
        |_, _, _, _| {},
        on_started,
        on_saving,
    )
}

pub(super) fn record_with_controls(
    stop: &AtomicBool,
    timeline: &Arc<RecordingTimeline>,
    source: &str,
    path: &str,
    audio_options: AudioOptions,
    options: &RecordingOptions,
    region: Option<&Region>,
    free_space: &AtomicU64,
    controls: Arc<Mutex<LiveControls>>,
    on_volume: impl Fn(&PublishedRecording, Duration, Duration, bool) + Send + Sync + 'static,
    on_started: impl Fn(),
    on_saving: impl FnOnce(),
) -> Result<Option<(PathBuf, Option<&'static str>)>, &'static str> {
    super::trace::stage("recording", "capture-setup", "started");
    let _apartment = check_support().inspect_err(|code| {
        super::diagnostics::warn("TK-REC-001", "capture-support", code);
    })?;
    options.validate_limits()?;
    let requested = PathBuf::from(path);
    let destination = destination(path)?;
    if !options.output.valid() || !options.output.matches_path(&destination) {
        return Err("invalidVideoOutput");
    }
    let available = disk_space(&destination)?;
    free_space.store(available, Ordering::Release);
    if available < STOP_SPACE {
        return Err("lowSpaceStopped");
    }
    let item = capture_item(source)?;
    item.validate_rate(options.frame_rate)?;
    if options.masks.len() > 12
        || options.masks.iter().any(|rect| !rect.valid())
        || options.camera.is_some_and(|rect| !rect.valid())
    {
        return Err("invalidVisuals");
    }
    let application_pid = if audio_options.system_sound && options.application_audio {
        let CaptureTarget::Window(window) = item else {
            return Err("applicationAudioWindow");
        };
        Some(window.process_id().map_err(|_| "applicationAudioFailed")?)
    } else {
        None
    };
    if let Some(region) = region {
        if !matches!(&item, CaptureTarget::Monitor(monitor) if monitor_bounds(monitor).as_ref() == Some(&region.bounds))
        {
            return Err("regionDisplayChanged");
        }
    }
    if stop.load(Ordering::Acquire) {
        return Ok(None);
    }
    let camera = options
        .camera
        .map(|_| webcam::Camera::start().map(Arc::new))
        .transpose()?;
    let separate =
        options.separate_tracks && audio_options.system_sound && audio_options.microphone;
    let split_bytes = u64::from(options.split_size_mb) * 1_000_000;
    if options.recoverable || split_bytes > 0 {
        media::require_ffmpeg()?;
    }
    let mut target = destination.clone();
    let mut volume = 1;
    let mut volume_start = Duration::ZERO;
    let mut session =
        if split_bytes > 0 || options.recoverable || separate || !options.output.native() {
            Some(Arc::new(media::Session::new(
                &destination,
                audio_options,
                separate,
                options.output,
            )?))
        } else {
            None
        };
    let stems = session
        .as_ref()
        .map(|session| session.stems())
        .transpose()?
        .unwrap_or_default();
    let mut audio = AudioCapture::start(
        audio_options,
        options.microphone_id.as_deref(),
        application_pid,
        stems,
    )
    .inspect_err(|code| {
        super::diagnostics::warn("TK-REC-003", "audio-start", code);
    })?;
    super::trace::stage(
        "recording",
        "audio",
        if audio.is_some() { "ok" } else { "skipped" },
    );
    let temp = if session.is_none() {
        Some(TemporaryMp4::create(
            destination.parent().ok_or("invalidPath")?,
        )?)
    } else {
        None
    };
    let first_part = match (&session, &temp) {
        (Some(session), _) => session.working_part(0)?,
        (_, Some(temp)) => temp.path.clone(),
        _ => unreachable!(),
    };
    let cursor = if matches!(options.cursor, Cursor::Hide) {
        CursorCaptureSettings::WithoutCursor
    } else {
        CursorCaptureSettings::Default
    };
    let control = Capture::start_free_threaded(Settings::new(
        item,
        cursor,
        DrawBorderSettings::Default,
        SecondaryWindowSettings::Default,
        capture_interval(options.frame_rate),
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        (
            first_part.clone(),
            timeline.clone(),
            audio.is_some(),
            region.cloned(),
            options.clone(),
            camera,
            controls.clone(),
            matches!(item, CaptureTarget::Monitor(_)),
            super::trace::current(),
        ),
    ))
    .map_err(|error| report("captureFailed", error))?;
    let callback = control.callback();
    let started = Instant::now();
    let mut announced = false;
    let mut write_error = None;
    let mut next_disk_check = started + Duration::from_secs(2);
    let mut disk_warning = available < LOW_SPACE;
    let mut disk_check_failed = false;
    if disk_warning {
        super::trace::warning("TK-REC-004", "disk-space", "lowSpace");
    }
    let mut part = 0;
    type PublishJob = (Arc<media::Session>, PathBuf, Duration, Duration);
    let (publish_tx, publish_rx) = std::sync::mpsc::channel::<PublishJob>();
    let (result_tx, result_rx) = std::sync::mpsc::channel();
    let on_volume = Arc::new(on_volume);
    let publisher = (split_bytes > 0).then(|| {
        let operation_id = super::trace::current();
        let on_volume = on_volume.clone();
        thread::spawn(move || {
            super::trace::worker(operation_id, || {
                for (session, path, from, to) in publish_rx {
                    let result = session
                        .publish_with(path, |output| on_volume(output, from, to, false))
                        .map(drop);
                    if let Err(code) = &result {
                        super::trace::failure("TK-REC-004", "publish-volume", code);
                    } else {
                        super::trace::stage("recording", "publish-volume", "ok");
                    }
                    if result_tx.send(result).is_err() {
                        break;
                    }
                }
            })
        })
    });
    type FinishedChunk = (u64, Duration, bool);
    let mut finalizing: Option<thread::JoinHandle<Result<FinishedChunk, &'static str>>> = None;
    let update_rate =
        |(bytes, elapsed, split): (u64, Duration, bool), rate: &mut u64, completed: &mut u64| {
            let millis = elapsed.as_millis() as u64;
            if millis > 0 && bytes > 0 {
                *rate = (bytes.saturating_mul(1000) / millis).max(1);
            }
            if !split {
                *completed = completed.saturating_add(bytes);
            }
        };
    // Media Foundation may buffer an entire MP4 before updating its size on disk.
    let mut bytes_per_second = u64::from(options.quality.bitrate(options.frame_rate)) / 8
        + if audio.is_some() { 24_000 } else { 0 };
    let mut completed_chunk_bytes = 0u64;
    let mut was_pressed = true;
    let mut next_cursor_ms = 0;
    let cursor_interval = 1000 / u64::from(options.frame_rate.max(60));
    let poll_interval =
        Duration::from_micros((500_000 / u64::from(options.frame_rate)).min(10_000));
    let mut previous_annotation = Annotation::Off;
    let mut overlay = None;
    let mut overlay_failed = false;
    let mut drawing_input = None;
    let mut input_failed = false;
    while !control.is_finished() && !stop.load(Ordering::Acquire) {
        let now = Instant::now();
        if options.stop_after_seconds > 0 {
            let mut timeline = timeline.lock();
            if timeline.elapsed(now) >= Duration::from_secs(u64::from(options.stop_after_seconds)) {
                timeline.stop(now);
                break;
            }
        }
        if now >= next_disk_check {
            next_disk_check = now + Duration::from_secs(2);
            match disk_space(&destination) {
                Ok(available) => {
                    free_space.store(available, Ordering::Release);
                    if available < STOP_SPACE {
                        super::trace::failure("TK-REC-004", "disk-space", "lowSpaceStopped");
                        write_error = Some("lowSpaceStopped");
                        break;
                    }
                    let low = available < LOW_SPACE;
                    if low && !disk_warning {
                        super::trace::warning("TK-REC-004", "disk-space", "lowSpace");
                    } else if !low && (disk_warning || disk_check_failed) {
                        super::trace::stage("recording", "disk-space", "ok");
                    }
                    disk_warning = low;
                    disk_check_failed = false;
                }
                Err(_) => {
                    if !disk_check_failed {
                        super::trace::warning("TK-REC-004", "disk-space", "diskSpaceFailed");
                    }
                    disk_check_failed = true;
                }
            }
        }
        for result in result_rx.try_iter() {
            match result {
                Ok(_) => {}
                Err(error) => write_error = Some(error),
            }
        }
        if write_error.is_some() {
            break;
        }
        if finalizing.as_ref().is_some_and(|task| task.is_finished()) {
            match finalizing
                .take()
                .unwrap()
                .join()
                .map_err(|_| "saveFailed")
                .and_then(|result| result)
            {
                Ok(summary) => {
                    update_rate(summary, &mut bytes_per_second, &mut completed_chunk_bytes)
                }
                Err(error) => {
                    write_error = Some(error);
                    break;
                }
            }
        }
        if !announced {
            let first_sample = callback.try_lock().is_some_and(|capture| {
                capture
                    .video
                    .as_ref()
                    .is_some_and(|video| video.last_sample.is_some())
            });
            if first_sample {
                on_started();
                super::trace::stage("recording", "first-frame", "ok");
                announced = true;
            } else if started.elapsed() >= Duration::from_secs(10) {
                break;
            }
        }
        if let Some(audio) = &mut audio {
            let timeline = timeline.lock();
            let running = timeline.segments().is_empty() || timeline.active_at(Instant::now());
            audio.read(timeline.segments(), running, &controls);
        }
        let mut overlay_frame = None;
        let mut update_overlay = false;
        if let Some(mut capture) = callback.try_lock() {
            if capture.geometry_changed {
                write_error = Some("maskGeometryChanged");
                break;
            }
            if let Some(video) = &mut capture.video {
                let now = Instant::now();
                let (position, active) = {
                    let timeline = timeline.lock();
                    (timeline.elapsed(now), timeline.active_at(now))
                };
                let (annotation, cleared, undone, toolbar_window) = controls.lock().map_or(
                    (Annotation::Off, false, 0, HWND::default()),
                    |mut value| {
                        (
                            value.annotation,
                            std::mem::take(&mut value.clear_annotations),
                            std::mem::take(&mut value.undo_annotations),
                            value.toolbar_window,
                        )
                    },
                );
                if cleared {
                    video.strokes.clear();
                } else {
                    video
                        .strokes
                        .truncate(video.strokes.len().saturating_sub(undone));
                }
                let drawing = active
                    && matches!(
                        annotation,
                        Annotation::Arrow | Annotation::Ellipse | Annotation::Rectangle
                    );
                let erasing = active && annotation == Annotation::Eraser;
                let moving = active && annotation == Annotation::Move;
                let intercept_mouse = drawing || erasing || (moving && !video.strokes.is_empty());
                if drawing && overlay.is_none() && !overlay_failed {
                    match annotation_overlay::Overlay::create() {
                        Ok(window) => overlay = Some(window),
                        Err(error) => {
                            super::diagnostics::warn("TK-REC-005", "annotation-create", error);
                            overlay_failed = true;
                        }
                    }
                }
                if intercept_mouse && overlay.is_some() && drawing_input.is_none() && !input_failed
                {
                    match annotation_input::Input::start() {
                        Ok(input) => drawing_input = Some(input),
                        Err(error) => {
                            super::diagnostics::warn("TK-REC-005", "annotation-input", error);
                            input_failed = true;
                        }
                    }
                }
                let area = if intercept_mouse && overlay.is_some() {
                    annotation_origin(item, region).map(|origin| annotation_input::DrawingArea {
                        origin,
                        size: video.content_size,
                        target: match item {
                            CaptureTarget::Window(window) => {
                                Some(HWND(window.as_raw_hwnd() as isize))
                            }
                            CaptureTarget::Monitor(_) => None,
                        },
                        toolbar: toolbar_window,
                        eraser: erasing,
                    })
                } else {
                    None
                };
                let (draft, finished) = drawing_input.as_ref().map_or_else(
                    || (None, Vec::new()),
                    |input| {
                        input.sample(
                            area,
                            cleared || (moving && undone > 0) || annotation != previous_annotation,
                        )
                    },
                );
                let shape = |(from, to)| {
                    Some((
                        annotation,
                        display_point(video.content_size, video.size, from)?,
                        display_point(video.content_size, video.size, to)?,
                    ))
                };
                video.draft = None;
                video.moved_stroke = None;
                if drawing {
                    video.draft = draft.and_then(shape);
                    for (kind, from, to) in finished.into_iter().filter_map(shape) {
                        if from != to {
                            video.strokes.push(visuals::Stroke { kind, from, to });
                        }
                    }
                } else if erasing {
                    video.erase_annotations(finished);
                } else if moving {
                    for drag in finished {
                        if let Some((index, stroke)) = video.move_stroke(drag) {
                            video.strokes[index] = stroke;
                        }
                    }
                    video.moved_stroke = draft.and_then(|drag| video.move_stroke(drag));
                }
                if active && !cleared && annotation == Annotation::Pointer {
                    video.draft = cursor_point(item, region)
                        .and_then(|point| display_point(video.content_size, video.size, point))
                        .map(|point| (Annotation::Pointer, point, point));
                }
                if let Ok(mut value) = controls.lock() {
                    value.annotation_count = video.strokes.len();
                }
                previous_annotation = annotation;
                if !overlay_failed {
                    overlay_frame = annotation_frame(item, region, video);
                    update_overlay = true;
                }
                // Capture normalized video coordinates only. Never rescale a live frame.
                let ms = position.as_millis() as u64;
                if active && ms >= next_cursor_ms {
                    next_cursor_ms = ms + cursor_interval;
                    if let Some(point) = cursor_point(item, region)
                        .and_then(|p| display_point(video.content_size, video.size, p))
                    {
                        if let Ok(mut live) = controls.lock() {
                            live.cursor_trail.sample(ms, point, video.size);
                        }
                    }
                }
                if matches!(options.cursor, Cursor::Ring) {
                    video.highlight = if active {
                        cursor_point(item, region)
                            .map(|(x, y)| (x, y, position + Duration::from_millis(80)))
                    } else {
                        None
                    };
                } else if matches!(options.cursor, Cursor::Highlight) {
                    let pressed = unsafe {
                        GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0
                            || GetAsyncKeyState(i32::from(VK_RBUTTON.0)) < 0
                    };
                    if pressed && !was_pressed && active {
                        let mut point = POINT::default();
                        if unsafe { GetCursorPos(&mut point) }.is_ok() {
                            if let Some((mut x, mut y)) = item.origin() {
                                if let Some(region) = region {
                                    x += region.crop.x;
                                    y += region.crop.y;
                                }
                                video.highlight = Some((
                                    point.x - x,
                                    point.y - y,
                                    position + Duration::from_millis(350),
                                ));
                            }
                        }
                    }
                    was_pressed = pressed;
                    if !active {
                        video.highlight = None;
                    }
                }
                let chunk_elapsed = position.saturating_sub(video.offset);
                let estimated =
                    bytes_per_second.saturating_mul(chunk_elapsed.as_millis() as u64) / 1000;
                let split_due = split_bytes > 0
                    && chunk_elapsed >= Duration::from_millis(250)
                    && completed_chunk_bytes.saturating_add(estimated) >= split_bytes;
                // Finalize short internal chunks to measure actual bytes before committing a volume.
                let size_checkpoint = split_bytes > 0
                    && chunk_elapsed
                        >= Duration::from_millis(
                            (split_bytes.saturating_mul(1000) / bytes_per_second / 4)
                                .clamp(2_000, 20_000),
                        );
                let recovery_checkpoint = options.recoverable && chunk_elapsed >= RECOVERY_INTERVAL;
                let checkpoint_due = size_checkpoint || recovery_checkpoint;
                if active && finalizing.is_none() && (split_due || checkpoint_due) {
                    let rotated = (|| {
                        let current = session.as_ref().ok_or("saveFailed")?;
                        let next_target = if split_due {
                            let stem = destination
                                .file_stem()
                                .and_then(|name| name.to_str())
                                .ok_or("invalidPath")?;
                            let extension = options.output.container.extension();
                            Some(self::destination(
                                &destination
                                    .with_file_name(format!("{stem}-{:03}.{extension}", volume + 1))
                                    .to_string_lossy(),
                            )?)
                        } else {
                            None
                        };
                        let next_session = next_target
                            .as_ref()
                            .map(|path| {
                                media::Session::new(path, audio_options, separate, options.output)
                                    .map(Arc::new)
                            })
                            .transpose()?;
                        let next_part = if split_due { 0 } else { part + 1 };
                        let setup = (|| {
                            let next = next_session.as_ref().unwrap_or(current);
                            let path = next.working_part(next_part)?;
                            let replacement = (|| {
                                #[cfg(test)]
                                if controls.lock().unwrap().fail_encoder_checkpoint {
                                    return Err("Media Foundation test failure (0xC00D6D60)".into());
                                }
                                Video::encoder(
                                    &path,
                                    video.size,
                                    audio.is_some(),
                                    options.quality,
                                    options.frame_rate,
                                )
                            })()
                            .map_err(|error| {
                                // The current encoder is still active and can finish this recording.
                                super::diagnostics::warn_code(
                                    "TK-REC-002",
                                    "encoder-checkpoint-init",
                                    "nativeEncoderInterrupted",
                                    error,
                                );
                                "nativeEncoderInterrupted"
                            })?;
                            let stems = next_session
                                .as_ref()
                                .map(|session| session.stems())
                                .transpose()?;
                            if let Some(audio) = &mut audio {
                                audio
                                    .write(&mut video.encoder, position, true)
                                    .map_err(|error| report("audioInterrupted", error))?;
                                if let Some(stems) = stems {
                                    audio.replace_stems(stems);
                                }
                            }
                            Ok::<_, &'static str>(replacement)
                        })();
                        let replacement = match setup {
                            Ok(encoder) => encoder,
                            Err(error) => {
                                if let Some(session) = next_session {
                                    session.discard_if_empty();
                                } else {
                                    current.discard_working_part_if_empty(next_part);
                                }
                                return Err(error);
                            }
                        };
                        let encoder = std::mem::replace(&mut video.encoder, replacement);
                        let completed = part;
                        let job = current.clone();
                        let publish = next_target
                            .as_ref()
                            .map(|_| (publish_tx.clone(), target.clone(), volume_start));
                        let operation_id = super::trace::current();
                        finalizing = Some(thread::spawn(move || {
                            super::trace::worker(operation_id, || {
                                encoder
                                    .finish()
                                    .map_err(|error| report("saveFailed", error))?;
                                let bytes = job.finish_part(completed)?;
                                super::trace::stage("recording", "checkpoint", "ok");
                                let split = publish.is_some();
                                if let Some((sender, previous, from)) = publish {
                                    sender
                                        .send((job, previous, from, position))
                                        .map_err(|_| "saveFailed")?;
                                }
                                Ok((bytes, chunk_elapsed, split))
                            })
                        }));
                        if let (Some(next), Some(next_target)) = (next_session, next_target) {
                            target = next_target;
                            volume_start = position;
                            volume += 1;
                            session = Some(next);
                            completed_chunk_bytes = 0;
                        }
                        part = next_part;
                        video.offset = position;
                        video
                            .file_sample(position, true)
                            .map_err(|error| report("saveFailed", error))
                    })();
                    if let Err(error) = rotated {
                        write_error = Some(error);
                        break;
                    }
                }
                // Regular samples keep the encoder's frame-rate conversion
                // from extending a still image across a new content update.
                if active {
                    if let Err(error) = video.repeat_if_due(position, true) {
                        write_error = Some(report("savedInterrupted", error));
                        break;
                    }
                }
                if let Some(last) = video.last_sample {
                    timeline.video_sample(last);
                }
                if let Some(audio) = &mut audio {
                    if let Err(error) = audio.write(&mut video.encoder, position, false) {
                        write_error = Some(report("audioInterrupted", error));
                        break;
                    }
                }
            }
        }
        if update_overlay {
            let result = if let Some(overlay) = overlay.as_mut() {
                annotation_overlay::Overlay::update(overlay, overlay_frame)
            } else if overlay_frame.is_some() {
                annotation_overlay::Overlay::create().and_then(|mut window| {
                    window.update(overlay_frame)?;
                    overlay = Some(window);
                    Ok(())
                })
            } else {
                Ok(())
            };
            if let Err(error) = result {
                super::diagnostics::warn("TK-REC-005", "annotation-show", error);
                overlay = None;
                overlay_failed = true;
                if let Some(input) = &drawing_input {
                    input.sample(None, true);
                }
            }
        }
        thread::sleep(poll_interval);
    }
    drop(drawing_input);
    drop(overlay);

    let cancelled = stop.load(Ordering::Acquire);
    timeline.lock().stop(Instant::now());
    on_saving();
    let capture_result = if control.is_finished() {
        control.wait()
    } else {
        control.stop()
    };
    let mut capture = callback.lock();
    if capture.geometry_changed {
        write_error = Some("maskGeometryChanged");
    }
    if capture.source_closed && !cancelled {
        write_error.get_or_insert("sourceDisconnected");
    }
    let encoder_start_failed = capture.encoder_start_failed;
    let video = capture.video.take();
    drop(capture);
    let wrote_frame = video
        .as_ref()
        .is_some_and(|video| video.last_sample.is_some());
    if let Some(mut video) = video {
        let elapsed = timeline.lock().elapsed(Instant::now());
        if let Err(error) = video.repeat_if_due(elapsed, false) {
            write_error.get_or_insert(report("savedInterrupted", error));
        }
        if let Some(mut audio) = audio {
            audio.read(timeline.lock().segments(), false, &controls);
            if let Err(error) = audio.write(&mut video.encoder, elapsed, true) {
                write_error.get_or_insert(report("audioInterrupted", error));
            }
        }
        if let Err(error) = video.encoder.finish() {
            super::diagnostics::warn("TK-REC-002", "encoder-finalize", &error);
            write_error = Some(report("saveFailed", error));
        }
    }
    if let Some(task) = finalizing {
        if let Err(error) = task
            .join()
            .map_err(|_| "saveFailed")
            .and_then(|result| result)
        {
            write_error = Some(error);
        }
    }
    drop(publish_tx);
    if let Some(publisher) = publisher {
        for result in result_rx {
            match result {
                Ok(_) => {}
                Err(error) => write_error = Some(error),
            }
        }
        if publisher.join().is_err() {
            write_error = Some("saveFailed");
        }
    }
    if write_error == Some("saveFailed") {
        return Err("saveFailed");
    }
    if !wrote_frame {
        if let Some(session) = &session {
            session.discard_if_empty();
        }
        if encoder_start_failed {
            return Err("nativeEncoderStartFailed");
        }
        capture_result.map_err(|error| report("captureFailed", error))?;
        return if let Some(error) = write_error {
            Err(error)
        } else if cancelled {
            Ok(None)
        } else {
            Err("noFrames")
        };
    }
    if let Some(session) = &session {
        session.finish_part(part)?;
        let elapsed = timeline.lock().elapsed(Instant::now());
        let output = session.publish_with(target, |output| {
            on_volume(output, volume_start, elapsed, true)
        })?;
        return Ok(Some((
            output.path,
            write_error.or_else(|| capture_result.err().map(|_| "savedInterrupted")),
        )));
    }
    let temp = temp.expect("normal recording owns a temporary output");
    let bytes = fs::metadata(&temp.path)
        .map_err(|error| report("saveFailed", error))?
        .len();
    if bytes == 0 {
        return Err("saveFailed");
    }
    let warning = capture_result
        .err()
        .map(|error| report("savedInterrupted", error));
    let (mut output, publish_warning) = temp.publish_identified(destination);
    output.path = if publish_warning.is_some() {
        requested.with_file_name(output.path.file_name().ok_or("saveFailed")?)
    } else {
        requested
    };
    let stage = if publish_warning.is_some() {
        "retained-temporary"
    } else {
        "published"
    };
    super::trace::stage("recording", stage, "ok");
    let elapsed = timeline.lock().elapsed(Instant::now());
    on_volume(&output, Duration::ZERO, elapsed, true);
    Ok(Some((
        output.path,
        publish_warning.or(warning).or(write_error),
    )))
}

#[cfg(test)]
mod split_tests {
    use super::*;
    use windows::{
        core::w,
        Win32::{
            Graphics::Gdi::{
                GdiFlush, GetDC, ReleaseDC, StretchDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
                DIB_RGB_COLORS, SRCCOPY,
            },
            UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, DispatchMessageW, PeekMessageW, ShowWindow, MSG,
                PM_REMOVE, SW_SHOWNOACTIVATE, WS_EX_TOPMOST, WS_POPUP,
            },
        },
    };

    const HEALTH_OPERATION: &str = "op-0123456789abcdef0123456789abcdef";

    #[test]
    #[ignore = "requires an interactive Windows desktop and FFmpeg"]
    fn native_encoder_failure_reports_stage_and_saves_current_segment() {
        struct TestLog(Mutex<Vec<String>>);
        impl log::Log for TestLog {
            fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
                metadata.level() <= log::Level::Warn
            }

            fn log(&self, record: &log::Record<'_>) {
                if self.enabled(record.metadata()) {
                    self.0.lock().unwrap().push(record.args().to_string());
                }
            }

            fn flush(&self) {}
        }
        static LOG: TestLog = TestLog(Mutex::new(Vec::new()));
        log::set_logger(&LOG).unwrap();
        log::set_max_level(log::LevelFilter::Warn);

        const START_OPERATION: &str = "op-11111111111111111111111111111111";
        const CHECKPOINT_OPERATION: &str = "op-22222222222222222222222222222222";
        let work = std::env::temp_dir().join("recording-native-encoder-failure");
        fs::create_dir_all(&work).unwrap();
        crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
            .set(work.clone())
            .unwrap();
        let window = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST,
                w!("STATIC"),
                w!("ToolKnit Encoder Failure Test"),
                WS_POPUP,
                20,
                80,
                640,
                360,
                None,
                None,
                None,
                None,
            )
        };
        assert_ne!(window.0, 0);
        unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
        let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
        let (start, checkpoint) = thread::scope(|scope| {
            let worker = scope.spawn(|| {
                let run = |path: &Path, operation: &str, fail_at_start: bool| {
                    let options = RecordingOptions {
                        split_size_mb: if fail_at_start { 0 } else { 2 },
                        stop_after_seconds: 8,
                        ..Default::default()
                    };
                    let controls = LiveControls {
                        fail_encoder_start: fail_at_start,
                        fail_encoder_checkpoint: !fail_at_start,
                        ..Default::default()
                    };
                    super::super::trace::worker(Some(operation.to_owned()), || {
                        record_with_controls(
                            &AtomicBool::new(false),
                            &Arc::new(RecordingTimeline::default()),
                            &source,
                            path.to_str().unwrap(),
                            AudioOptions::default(),
                            &options,
                            None,
                            &AtomicU64::new(u64::MAX),
                            Arc::new(Mutex::new(controls)),
                            |_, _, _, _| {},
                            || {},
                            || {},
                        )
                    })
                };
                let start_path = work.join("startup.mp4");
                let start = run(&start_path, START_OPERATION, true);
                assert!(!start_path.exists());
                let checkpoint = run(&work.join("checkpoint.mp4"), CHECKPOINT_OPERATION, false);
                (start, checkpoint)
            });
            let mut message = MSG::default();
            while !worker.is_finished() {
                while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                    unsafe { DispatchMessageW(&message) };
                }
                thread::sleep(Duration::from_millis(16));
            }
            unsafe { DestroyWindow(window).unwrap() };
            worker.join().unwrap()
        });
        assert_eq!(start, Err("nativeEncoderStartFailed"));
        let (path, warning) = checkpoint.unwrap().expect("saved recording");
        assert_eq!(warning, Some("nativeEncoderInterrupted"));
        let duration = media::duration(&path).unwrap();
        assert!(
            (1_500..4_000).contains(&duration),
            "duration: {duration} ms"
        );
        let decode = Command::new("ffmpeg")
            .args(["-v", "error", "-xerror", "-i"])
            .arg(&path)
            .args(["-map", "0:v:0", "-f", "null", "-"])
            .output()
            .unwrap();
        assert!(
            decode.status.success(),
            "{}",
            String::from_utf8_lossy(&decode.stderr)
        );
        assert!(media::recoveries().unwrap().is_empty());
        let logs = LOG.0.lock().unwrap();
        for (operation, stage, code) in [
            (START_OPERATION, "encoder-init", "nativeEncoderStartFailed"),
            (
                CHECKPOINT_OPERATION,
                "encoder-checkpoint-init",
                "nativeEncoderInterrupted",
            ),
        ] {
            let line = logs
                .iter()
                .find(|line| {
                    line.contains(&format!("operation_id={operation}"))
                        && line.contains(&format!("stage={stage} "))
                        && line.contains(&format!("code={code} "))
                        && line.contains("error_id=TK-REC-002")
                        && line.contains("reason=media-transform-type-not-set hresult=0xC00D6D60")
                })
                .expect("encoder diagnostic with operation ID, stage and HRESULT");
            println!("{line}");
        }
        println!("Saved and decoded {duration} ms after checkpoint encoder failure");
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn native_window_preflight_handles_unavailable_output() {
        let work = std::env::temp_dir().join("recording-window-preflight");
        fs::create_dir_all(&work).unwrap();
        let window = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST,
                w!("STATIC"),
                w!("ToolKnit Preflight Acceptance"),
                WS_POPUP,
                20,
                80,
                640,
                360,
                None,
                None,
                None,
                None,
            )
        };
        assert_ne!(window.0, 0);
        unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
        let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
        let options = RecordingOptions::default();
        let output = work.join("missing").join("test.mp4");
        let valid_output = work.join("test.mp4");
        thread::scope(|scope| {
            let worker = scope.spawn(|| {
                // The first preflight tears down its thread apartment before the second.
                for path in [&output, &valid_output] {
                    let checks = preflight(
                        &source,
                        path.to_str().unwrap(),
                        AudioOptions::default(),
                        &options,
                        None,
                        false,
                    );
                    assert_eq!(checks[0].error, None);
                    assert_eq!(checks[1].error, (path == &output).then_some("saveFailed"));
                }
                // Device listing and preflight also reuse activation factories across workers.
                thread::scope(|scope| scope.spawn(sources).join().unwrap()).unwrap();
                let microphone = AudioOptions {
                    microphone: true,
                    system_sound: false,
                };
                let missing_microphone = RecordingOptions {
                    microphone_id: Some("toolknit-missing-endpoint".into()),
                    ..options.clone()
                };
                let checks = preflight(
                    &source,
                    valid_output.to_str().unwrap(),
                    microphone,
                    &missing_microphone,
                    None,
                    false,
                );
                assert_eq!(checks[2].key, "microphone");
                assert_eq!(checks[2].error, Some("microphoneFailed"));
            });
            let mut message = MSG::default();
            while !worker.is_finished() {
                while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                    unsafe { DispatchMessageW(&message) };
                }
                thread::sleep(Duration::from_millis(16));
            }
            unsafe { DestroyWindow(window).unwrap() };
            worker.join().unwrap();
        });
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop and FFmpeg"]
    fn native_capture_failure_and_checkpoint_recovery() {
        let work = std::env::temp_dir().join("recording-native-acceptance");
        let run = std::env::var("TOOLKNIT_RECORDING_ACCEPTANCE_CASE").ok();
        fs::create_dir_all(&work).unwrap();
        crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
            .set(work.clone())
            .unwrap();

        let original = work.join("original");
        fs::create_dir_all(&original).unwrap();
        if run.is_none() {
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "native_runtime::screen_recording::windows_capture::split_tests::native_capture_failure_and_checkpoint_recovery",
                    "--ignored", "--nocapture"])
                .env("TOOLKNIT_RECORDING_ACCEPTANCE_CASE", "terminate")
                .spawn()
                .unwrap();
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(50) {
                if media::recoveries().unwrap().iter().any(|job| {
                    media::recovery_operation(&job.id).as_deref() == Some(HEALTH_OPERATION)
                        && original
                            .join(format!(".toolknit-recording-{}", job.id))
                            .join("000000.mp4")
                            .exists()
                }) {
                    break;
                }
                if let Some(status) = child.try_wait().unwrap() {
                    panic!("recording worker exited before a checkpoint: {status}");
                }
                thread::sleep(Duration::from_millis(200));
            }
            if child.try_wait().unwrap().is_none() {
                child.kill().unwrap();
            }
            assert!(!child.wait().unwrap().success());
            assert_eq!(super::super::trace::pending(), vec![HEALTH_OPERATION]);
            let jobs = media::recoveries().unwrap();
            let job = jobs
                .first()
                .expect("a completed checkpoint after termination");
            let disconnected = work.join("disconnected");
            fs::rename(&original, &disconnected).unwrap();
            let unavailable = media::recoveries().unwrap();
            assert_eq!(unavailable.len(), 1);
            assert_eq!(unavailable[0].id, job.id);
            assert_eq!(
                unavailable[0].operation_id.as_deref(),
                Some(HEALTH_OPERATION)
            );
            assert!(unavailable[0].source_unavailable);
            assert_eq!(
                media::recover(&job.id, None).unwrap_err(),
                "recoverySourceUnavailable"
            );
            fs::rename(&disconnected, &original).unwrap();
            assert!(!media::recoveries().unwrap()[0].source_unavailable);
            let missing = work.join("missing").join("recovered.mp4");
            assert!(media::recover(&job.id, missing.to_str()).is_err());
            assert_eq!(media::recoveries().unwrap().len(), 1);
            let output = work.join("alternate");
            fs::create_dir_all(&output).unwrap();
            let output = output.join("recovered.mp4");
            let recovered = media::recover(&job.id, output.to_str()).unwrap();
            let path = recovered.path;
            let duration = media::duration(&path).expect("recovered video is readable");
            assert!(
                duration >= 19_000,
                "checkpoint video was only {duration} ms"
            );
            assert_eq!(media::recoveries().unwrap().is_empty(), !recovered.partial);
            fs::remove_file(
                super::super::trace::markers()
                    .unwrap()
                    .join(HEALTH_OPERATION),
            )
            .unwrap();
            println!("Recovered {duration} ms from a finalized checkpoint at {path:?}");
        }

        let terminated = run.is_some();
        let destination = if terminated {
            original.join("checkpoint.mp4")
        } else {
            work.join("source-closed.mp4")
        };
        let stop = AtomicBool::new(false);
        let timeline = Arc::new(RecordingTimeline::default());
        let result = thread::scope(|scope| {
            let (send, receive) = std::sync::mpsc::channel();
            let (done, finished) = std::sync::mpsc::channel();
            scope.spawn(move || {
                let window = unsafe {
                    CreateWindowExW(
                        WS_EX_TOPMOST,
                        w!("STATIC"),
                        w!("ToolKnit Recording Acceptance"),
                        WS_POPUP,
                        20,
                        80,
                        640,
                        360,
                        None,
                        None,
                        None,
                        None,
                    )
                };
                assert_ne!(window.0, 0);
                unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
                let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
                send.send(source).unwrap();
                let start = Instant::now();
                let mut message = MSG::default();
                while start.elapsed() < Duration::from_secs(if terminated { 40 } else { 8 })
                    && finished.try_recv().is_err()
                {
                    while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                        unsafe { DispatchMessageW(&message) };
                    }
                    thread::sleep(Duration::from_millis(16));
                }
                unsafe { DestroyWindow(window).unwrap() };
            });
            let source = receive.recv_timeout(Duration::from_secs(3)).unwrap();
            let options = RecordingOptions {
                recoverable: terminated,
                stop_after_seconds: 45,
                ..Default::default()
            };
            let result = super::super::trace::worker(Some(HEALTH_OPERATION.to_owned()), || {
                let _marker = super::super::trace::Interruption::begin();
                println!("Starting capture on the Windows test window");
                record(
                    &stop,
                    &timeline,
                    &source,
                    destination.to_str().unwrap(),
                    AudioOptions::default(),
                    &options,
                    None,
                    &AtomicU64::new(u64::MAX),
                    || {},
                    || {},
                )
            });
            let _ = done.send(());
            result
        });
        let (path, warning) = result.unwrap().expect("Windows recording produced video");
        assert_eq!(warning, Some("sourceDisconnected"));
        assert!(media::duration(&path).unwrap() >= 5000);
        assert!(
            !timeline.video_stalled(8000, true),
            "the static test window still produced video samples"
        );
        println!("Closed static capture source and saved video at {path:?}");
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop, a microphone and FFmpeg"]
    fn native_recording_survives_microphone_interruption() {
        struct OperationLog(Mutex<Vec<String>>);
        impl log::Log for OperationLog {
            fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
                metadata.level() <= log::Level::Info
            }

            fn log(&self, record: &log::Record<'_>) {
                if self.enabled(record.metadata()) {
                    let message = record.args().to_string();
                    if message.contains(HEALTH_OPERATION) {
                        self.0.lock().unwrap().push(format!(
                            "[2026-12-05][12:00:00][recording][{}] {message}\n",
                            record.level()
                        ));
                    }
                }
            }

            fn flush(&self) {}
        }
        static LOG: OperationLog = OperationLog(Mutex::new(Vec::new()));
        log::set_logger(&LOG).unwrap();
        log::set_max_level(log::LevelFilter::Info);

        let work = std::env::temp_dir().join("recording-microphone-acceptance");
        fs::create_dir(&work).unwrap();
        let destination = work.join("microphone-interruption.mp4");
        let timeline = Arc::new(RecordingTimeline::default());
        let mut live = LiveControls::default();
        live.microphone.enabled = true;
        live.microphone.muted = true;
        let controls = Arc::new(Mutex::new(live));
        let stop = AtomicBool::new(false);

        let window = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST,
                w!("STATIC"),
                w!("ToolKnit Audio Acceptance"),
                WS_POPUP,
                20,
                80,
                640,
                360,
                None,
                None,
                None,
                None,
            )
        };
        assert_ne!(window.0, 0);
        unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
        let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
        let result = thread::scope(|scope| {
            let recorder = scope.spawn(|| {
                let options = RecordingOptions {
                    stop_after_seconds: 12,
                    ..Default::default()
                };
                super::super::trace::worker(Some(HEALTH_OPERATION.to_owned()), || {
                    record_with_controls(
                        &stop,
                        &timeline,
                        &source,
                        destination.to_str().unwrap(),
                        AudioOptions {
                            system_sound: false,
                            microphone: true,
                        },
                        &options,
                        None,
                        &AtomicU64::new(u64::MAX),
                        controls.clone(),
                        |_, _, _, _| {},
                        || {
                            audio::TEST_MICROPHONE_OFFLINE_UNTIL.with(|until| {
                                until.set(Some(Instant::now() + Duration::from_secs(2)));
                            });
                            audio::TEST_MICROPHONE_RECONNECT_FAILURES
                                .with(|remaining| remaining.set(4));
                        },
                        || {},
                    )
                })
            });
            let mut disconnected = false;
            let mut recovered = None;
            let mut message = MSG::default();
            while !recorder.is_finished() {
                while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                    unsafe { DispatchMessageW(&message) };
                }
                let microphone = controls.lock().unwrap().microphone;
                if microphone.disconnected {
                    disconnected = true;
                    assert_eq!(microphone.level, 0.0);
                } else if disconnected {
                    let at = recovered.get_or_insert_with(Instant::now);
                    if at.elapsed() >= Duration::from_secs(2) {
                        stop.store(true, Ordering::Relaxed);
                    }
                }
                thread::sleep(Duration::from_millis(16));
            }
            unsafe { DestroyWindow(window).unwrap() };
            let result = recorder.join().unwrap().unwrap();
            assert!(
                disconnected && recovered.is_some(),
                "microphone did not disconnect and recover"
            );
            result
        });
        let (path, warning) = result.expect("Windows recording produced video");
        assert_eq!(warning, None);
        assert!(media::duration(&path).unwrap() >= 3500);
        fs::write(
            work.join("toolknit-desktop.log"),
            LOG.0.lock().unwrap().concat(),
        )
        .unwrap();
        let (entries, truncated) =
            crate::native_runtime::core_runtime::native_log::operation(&work, HEALTH_OPERATION)
                .unwrap();
        assert!(!truncated);
        let report = serde_json::to_value(entries).unwrap();
        let audio_entries: Vec<_> = report
            .as_array()
            .unwrap()
            .iter()
            .filter(|entry| entry["stage"] == "microphone-live")
            .collect();
        assert_eq!(audio_entries.len(), 2);
        assert_eq!(audio_entries[0]["outcome"], "warning");
        assert_eq!(audio_entries[0]["errorId"], "TK-REC-003");
        let codes = audio_entries[0]["codes"].as_array().unwrap();
        assert!(codes.iter().any(|code| code == "microphoneDisconnected"));
        assert!(codes.iter().any(|code| code == "hresult:0x88890004"));
        assert_eq!(audio_entries[1]["outcome"], "ok");
        let reconnect: Vec<_> = report
            .as_array()
            .unwrap()
            .iter()
            .filter(|entry| entry["stage"] == "microphone-reconnect")
            .collect();
        assert_eq!(reconnect.len(), 4, "{reconnect:?}");
        for (entry, code, hresult) in [
            (
                reconnect[0],
                "audioReconnectDeviceUnavailable",
                "hresult:0x88890004",
            ),
            (
                reconnect[1],
                "audioReconnectOpenFailed",
                "hresult:0x80070005",
            ),
            (
                reconnect[2],
                "audioReconnectStartFailed",
                "hresult:0x88890004",
            ),
        ] {
            assert_eq!(entry["errorId"], "TK-REC-003");
            assert_eq!(entry["outcome"], "warning");
            let codes = entry["codes"].as_array().unwrap();
            assert!(codes.iter().any(|value| value == code));
            assert!(codes.iter().any(|value| value == hresult));
        }
        assert_eq!(reconnect[3]["outcome"], "ok");
        assert_eq!(
            report.as_array().unwrap().last().unwrap()["stage"],
            "published"
        );
        println!("Recorded through microphone interruption at {path:?}");
    }

    #[test]
    fn unavailable_output_preflight_and_save_retry_preserve_existing_files() {
        let root =
            crate::test_temp_dir().join(format!("recording-save-retry-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let requested = root.join("absent").join("output.mp4");
        assert_eq!(
            check_output(requested.to_str().unwrap(), &RecordingOptions::default()),
            Err("saveFailed")
        );
        let source = root.join("output.partial.mp4");
        let occupied = root.join("occupied.mp4");
        let available = root.join("retry.mp4");
        fs::write(&source, b"recorded media").unwrap();
        fs::write(&occupied, b"user file").unwrap();
        assert!(copy_recording(&source, &occupied).is_err());
        assert_eq!(fs::read(&occupied).unwrap(), b"user file");
        copy_recording(&source, &available).unwrap();
        assert_eq!(fs::read(&available).unwrap(), b"recorded media");
        assert_eq!(fs::read(&source).unwrap(), b"recorded media");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        for path in [source, occupied, available] {
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn frame_deadlines_and_monitor_limits() {
        let legacy: RecordingOptions = serde_json::from_str("{}").unwrap();
        assert_eq!(legacy.frame_rate, 30);
        let high: RecordingOptions = serde_json::from_str(r#"{"frameRate":180}"#).unwrap();
        assert_eq!(high.frame_rate, 180);
        assert_eq!(serde_json::to_value(&high).unwrap()["frameRate"], 180);
        assert!(RecordingOptions {
            frame_rate: 0,
            ..legacy
        }
        .validate_limits()
        .is_err());
        assert_eq!(recording_rates(None, [60, 240]), [30]);
        assert_eq!(recording_rates(Some(59), [59, 60, 120]), [30, 59]);
        assert_eq!(
            recording_rates(Some(180), [144, 60, 144, 180, 200]),
            [30, 60, 144, 180]
        );
        assert_eq!(
            recording_rates(Some(155), [1, 25, 75, 240]),
            [25, 30, 75, 155]
        );
        assert_eq!(recording_rates(Some(360), [120, 240, 300]), [30, 120, 240]);
        for fps in [24, 30, 60, 120, 144, 165, 180, 240] {
            for i in 0..=fps * 10 {
                let at = Duration::from_secs_f64(f64::from(i) / f64::from(fps));
                assert_eq!(frame_slot(at, fps), u64::from(i));
            }
        }
    }

    #[test]
    #[ignore = "requires an interactive Windows display"]
    fn native_display_rates() {
        let sources = sources().unwrap();
        assert!(sources.iter().any(|s| s.kind == "monitor"));
        for item in sources.iter().filter(|s| s.kind == "monitor") {
            let current = source_rates(&item.id).unwrap();
            println!("{}", serde_json::to_string(&current).unwrap());
            let monitor = capture_item(&item.id).unwrap().monitor().unwrap();
            assert_eq!(
                current.refresh_hz,
                monitor.refresh_rate().ok().filter(|hz| *hz > 1)
            );
            assert_eq!(current.frame_rates, item.rates.frame_rates);
            assert!(current.frame_rates.contains(&30));
            for rate in current.frame_rates {
                assert!(CaptureTarget::Monitor(monitor).validate_rate(rate).is_ok());
            }
        }
    }

    #[test]
    #[ignore = "requires an interactive Windows display and FFmpeg"]
    fn native_motion_rates() {
        let monitors = sources().unwrap();
        let display = monitors.iter().find(|s| s.kind == "monitor").unwrap();
        println!(
            "Display {:?} Hz, rates {:?}",
            display.rates.refresh_hz, display.rates.frame_rates
        );
        let finished = AtomicBool::new(false);
        thread::scope(|scope| {
            let (send, receive) = std::sync::mpsc::channel();
            let finished = &finished;
            scope.spawn(move || {
                const W: i32 = 1920;
                const H: i32 = 1080;
                let window = unsafe {
                    CreateWindowExW(
                        WS_EX_TOPMOST,
                        w!("STATIC"),
                        w!("ToolKnit Motion Test"),
                        WS_POPUP,
                        0,
                        0,
                        W,
                        H,
                        None,
                        None,
                        None,
                        None,
                    )
                };
                assert_ne!(window.0, 0);
                unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
                let mut pixels = vec![0_u32; (W * H) as usize];
                let mut frame = 0;
                let mut bitmap = BITMAPINFO::default();
                bitmap.bmiHeader = BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: W,
                    biHeight: -H,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                };
                let dc = unsafe { GetDC(window) };
                let mut message = MSG::default();
                let mut sent = false;
                while !finished.load(Ordering::Acquire) {
                    while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                        unsafe { DispatchMessageW(&message) };
                    }
                    let left = (frame * 6) % (W as usize - 60);
                    for row in pixels.chunks_exact_mut(W as usize) {
                        row.fill(0x203040);
                        row[left..left + 60].fill(0xffffff);
                    }
                    frame += 1;
                    unsafe {
                        StretchDIBits(
                            dc,
                            0,
                            0,
                            W,
                            H,
                            0,
                            0,
                            W,
                            H,
                            Some(pixels.as_ptr().cast()),
                            &bitmap,
                            DIB_RGB_COLORS,
                            SRCCOPY,
                        );
                        let _ = GdiFlush();
                    }
                    if !sent {
                        let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
                        send.send(source).unwrap();
                        sent = true;
                    }
                    unsafe { windows::Win32::Graphics::Dwm::DwmFlush().unwrap() };
                }
                unsafe {
                    ReleaseDC(window, dc);
                    DestroyWindow(window).unwrap();
                }
            });
            let source = receive.recv_timeout(Duration::from_secs(3)).unwrap();
            let rates = display.rates.frame_rates.clone();
            let mut clips = Vec::new();
            for fps in [30, 60, 120, 180]
                .into_iter()
                .filter(|fps| rates.contains(fps))
            {
                let dest =
                    std::env::temp_dir().join(format!("motion-{}-{fps}.mp4", std::process::id()));
                let options = RecordingOptions {
                    frame_rate: fps,
                    stop_after_seconds: 2,
                    cursor: Cursor::Hide,
                    ..Default::default()
                };
                let result = record(
                    finished,
                    &Arc::new(RecordingTimeline::default()),
                    &source,
                    dest.to_str().unwrap(),
                    AudioOptions::default(),
                    &options,
                    None,
                    &AtomicU64::new(u64::MAX),
                    || {},
                    || {},
                );
                clips.push((fps, result));
            }
            finished.store(true, Ordering::Release);
            for (fps, result) in clips {
                let (path, warning) = result.unwrap().unwrap();
                assert!(warning.is_none());
                let frames = Command::new("ffmpeg")
                    .args(["-loglevel", "error", "-i"])
                    .arg(&path)
                    .args([
                        "-vf",
                        "crop=iw:2:0:ih/2,scale=320:2",
                        "-pix_fmt",
                        "gray",
                        "-fps_mode",
                        "passthrough",
                        "-f",
                        "rawvideo",
                        "pipe:1",
                    ])
                    .output()
                    .unwrap();
                assert!(frames.status.success());
                let centers: Vec<_> = frames
                    .stdout
                    .chunks_exact(640)
                    .filter_map(|f| f[..320].iter().position(|p| *p > 160))
                    .collect();
                let distinct = 1 + centers.windows(2).filter(|p| p[0] != p[1]).count();
                let ms = media::duration(&path).unwrap();
                println!(
                    "MOTION fps={fps} ms={ms} decoded={} changes={distinct} visible_fps={:.1}",
                    frames.stdout.len() / 640,
                    distinct as f64 * 1000.0 / ms as f64
                );
                assert!(distinct as u64 >= u64::from(fps.min(60)) * ms / 1500 && ms >= 1800);
                assert!(
                    ((frames.stdout.len() / 640) as f64 * 1000.0 / ms as f64 - fps as f64).abs()
                        < 3.0
                );
            }
        });
    }

    #[test]
    #[ignore = "requires interactive Windows capture and FFmpeg"]
    fn publishes_multiple_playable_volumes_while_recording() {
        let mut nonce = [0; 8];
        getrandom::getrandom(&mut nonce).unwrap();
        let directory =
            crate::test_temp_dir().join(format!("recording-volumes-{}", hex::encode(nonce)));
        fs::create_dir(&directory).unwrap();
        crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
            .set(directory.clone())
            .unwrap();
        let destination = directory.join("volume.mp4");
        let moved = directory.join("first-volume-original.mp4");
        const REPLACEMENT: &[u8] = b"replacement at previous volume path";
        let finished = AtomicBool::new(false);
        let timeline = Arc::new(RecordingTimeline::default());
        let outputs = Arc::new(Mutex::new(Vec::new()));
        let capture_result = thread::scope(|scope| {
            let (send, receive) = std::sync::mpsc::channel();
            let finished = &finished;
            scope.spawn(move || {
                const W: i32 = 720;
                const H: i32 = 480;
                let window = unsafe {
                    CreateWindowExW(
                        WS_EX_TOPMOST,
                        w!("STATIC"),
                        w!("ToolKnit Split Test"),
                        WS_POPUP,
                        20,
                        80,
                        W,
                        H,
                        None,
                        None,
                        None,
                        None,
                    )
                };
                assert_ne!(window.0, 0);
                unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
                let mut pixels = vec![0_u32; (W * H) as usize];
                let mut random = 1u32;
                let mut bitmap = BITMAPINFO::default();
                bitmap.bmiHeader = BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: W,
                    biHeight: -H,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                };
                let dc = unsafe { GetDC(window) };
                let mut message = MSG::default();
                let mut sent = false;
                while !finished.load(Ordering::Acquire) {
                    while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE).as_bool() } {
                        unsafe { DispatchMessageW(&message) };
                    }
                    for pixel in &mut pixels {
                        random ^= random << 13;
                        random ^= random >> 17;
                        random ^= random << 5;
                        *pixel = random;
                    }
                    unsafe {
                        StretchDIBits(
                            dc,
                            0,
                            0,
                            W,
                            H,
                            0,
                            0,
                            W,
                            H,
                            Some(pixels.as_ptr().cast()),
                            &bitmap,
                            DIB_RGB_COLORS,
                            SRCCOPY,
                        );
                        let _ = GdiFlush();
                    }
                    if !sent {
                        let source = window_id(&Window::from_raw_hwnd(window.0 as *mut _)).unwrap();
                        send.send(source).unwrap();
                        sent = true;
                    }
                    thread::sleep(Duration::from_millis(24));
                }
                unsafe {
                    ReleaseDC(window, dc);
                    DestroyWindow(window).unwrap();
                }
            });
            let source = receive.recv_timeout(Duration::from_secs(3)).unwrap();
            let options = RecordingOptions {
                split_size_mb: 8,
                stop_after_seconds: 10,
                quality: Quality::High,
                ..Default::default()
            };
            let published_outputs = outputs.clone();
            let first_volume = destination.clone();
            let moved_output = moved.clone();
            let stopping = Arc::new(AtomicBool::new(false));
            let saving = stopping.clone();
            let result = record_with_controls(
                &finished,
                &timeline,
                &source,
                destination.to_str().unwrap(),
                AudioOptions::default(),
                &options,
                None,
                &AtomicU64::new(u64::MAX),
                Arc::new(Mutex::new(LiveControls::default())),
                move |output, from, to, _| {
                    let path = output.path.to_str().unwrap();
                    super::super::history::record_published(
                        path,
                        (to - from).as_millis() as u64,
                        &[500],
                        output.fingerprint,
                    )
                    .unwrap();
                    if output.path.file_name() == first_volume.file_name() {
                        assert!(!stopping.load(Ordering::Acquire));
                        fs::rename(&output.path, &moved_output).unwrap();
                        fs::write(&output.path, REPLACEMENT).unwrap();
                        let id = super::super::history::id_for_path(path).unwrap().unwrap();
                        assert_eq!(
                            super::super::history::detail(id).unwrap_err(),
                            "historyIdentityMismatch"
                        );
                        assert_eq!(
                            super::super::history::delete(id),
                            Err("historyIdentityMismatch")
                        );
                        assert_eq!(fs::read(&output.path).unwrap(), REPLACEMENT);
                    }
                    published_outputs
                        .lock()
                        .unwrap()
                        .push((output.path.clone(), from, to));
                },
                || {},
                move || saving.store(true, Ordering::Release),
            );
            finished.store(true, Ordering::Release);
            result
        });
        let outputs = std::mem::take(&mut *outputs.lock().unwrap());
        assert!(
            matches!(capture_result, Ok(Some((_, None)))),
            "{capture_result:?}"
        );
        assert!(
            outputs.len() >= 2,
            "Only {:?} volumes published",
            outputs.len()
        );
        assert_eq!(outputs[0].1, Duration::ZERO);
        let mut previous = Duration::ZERO;
        for (path, from, to) in outputs {
            let path = if path.file_name() == destination.file_name() {
                moved.clone()
            } else {
                path
            };
            assert_eq!(from, previous);
            assert!(to > from);
            let decoded_duration = media::duration(&path).unwrap();
            assert!(decoded_duration.abs_diff((to - from).as_millis() as u64) < 400);
            println!(
                "Volume {:?}: {} bytes, {} ms",
                path.file_name(),
                fs::metadata(&path).unwrap().len(),
                decoded_duration
            );
            fs::remove_file(path).unwrap();
            previous = to;
        }
        assert!(previous.abs_diff(Duration::from_secs(10)) < Duration::from_millis(300));
        assert_eq!(fs::read(&destination).unwrap(), REPLACEMENT);
        fs::remove_file(destination).unwrap();
        fs::remove_file(directory.join("screen-recording-history.sqlite3")).unwrap();
        fs::remove_dir(directory.join("screen-recording-recovery")).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
