use super::office::resolve_libreoffice_runtime;
use super::*;
use crate::platform::{dependency_download, runtime_discovery};
use std::time::{Duration, Instant};
#[path = "dependencies/libreoffice_install.rs"]
mod libreoffice_install;

// ===== Audio Conversion =====

pub(super) static IS_CONVERTING: AtomicBool = AtomicBool::new(false);
pub(super) static CANCEL_FLAG: AtomicBool = AtomicBool::new(false);
pub(super) static PDF_DECRYPT_TEMP_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static VIDEO_CONVERT_TEMP_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static AUDIO_CONVERT_TEMP_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static IS_MODEL_DOWNLOADING: AtomicBool = AtomicBool::new(false);
pub(super) static IS_FFMPEG_DOWNLOADING: AtomicBool = AtomicBool::new(false);
pub(super) static IS_LIBREOFFICE_DOWNLOADING: AtomicBool = AtomicBool::new(false);
pub(super) static CANCEL_MODEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);
pub(super) static CANCEL_FFMPEG_DOWNLOAD: AtomicBool = AtomicBool::new(false);
pub(super) static CANCEL_LIBREOFFICE_DOWNLOAD: AtomicBool = AtomicBool::new(false);
pub(super) static TRANSCRIPTION_TEMP_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static PPT_RENDER_TEMP_ID: AtomicU64 = AtomicU64::new(0);
pub(super) const PPT_RENDER_TIMEOUT_SECS: u64 = 180;
pub(super) const PPT_RENDER_PROBE_TIMEOUT_MS: u128 = 10_000;
pub(super) static ICON_ARCHIVE_WRITE_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static ICON_ARCHIVE_WRITES: std::sync::OnceLock<
    std::sync::Mutex<std::collections::BTreeMap<u64, IconArchiveWrite>>,
> = std::sync::OnceLock::new();
pub(super) static PDF_ENHANCE_WRITE_ID: AtomicU64 = AtomicU64::new(0);
pub(super) static PDF_ENHANCE_WRITES: std::sync::OnceLock<
    std::sync::Mutex<std::collections::BTreeMap<u64, PdfEnhanceWrite>>,
> = std::sync::OnceLock::new();

pub(super) const MAX_ICON_ARCHIVE_BYTES: u64 = 32 * 1024 * 1024;
pub(super) const MAX_PDF_ENHANCE_OUTPUT_BYTES: u64 = 100 * 1024 * 1024;
pub(super) const MAX_PDF_ENHANCE_PAGES: u32 = 100;
pub(super) const MAX_PDF_ENHANCE_WRITE_SESSIONS: usize = 4;

#[derive(Clone)]
pub(super) struct IconArchiveWrite {
    pub(super) temporary_path: std::path::PathBuf,
    pub(super) output_directory: std::path::PathBuf,
    pub(super) file_name: String,
}

pub(super) struct PdfEnhanceWrite {
    pub(super) file: std::fs::File,
    pub(super) temporary_path: std::path::PathBuf,
    pub(super) output_directory: std::path::PathBuf,
    pub(super) file_name: String,
    pub(super) expected_pages: u32,
    pub(super) bytes_written: u64,
}

pub(super) fn icon_archive_writes(
) -> &'static std::sync::Mutex<std::collections::BTreeMap<u64, IconArchiveWrite>> {
    ICON_ARCHIVE_WRITES.get_or_init(|| std::sync::Mutex::new(std::collections::BTreeMap::new()))
}

pub(super) fn pdf_enhance_writes(
) -> &'static std::sync::Mutex<std::collections::BTreeMap<u64, PdfEnhanceWrite>> {
    PDF_ENHANCE_WRITES.get_or_init(|| std::sync::Mutex::new(std::collections::BTreeMap::new()))
}

pub(super) fn terminate_conversion_process(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .arg("-9")
            .arg(pid.to_string())
            .status();
    }
}

pub(super) const MAX_IMAGE_BATCH_FILES: usize = 100;
pub(super) const MAX_IMAGE_FILE_BYTES: u64 = 100 * 1024 * 1024;
pub(super) const MAX_IMAGE_PIXELS: u64 = 160_000_000;

#[derive(PartialEq, Eq)]
pub(super) enum ConversionOwner<'a> {
    Internal,
    Task(std::borrow::Cow<'a, str>),
    Word(std::borrow::Cow<'a, str>),
    PdfCompressWrite(u64),
}

impl ConversionOwner<'_> {
    fn into_owned(self) -> ConversionOwner<'static> {
        match self {
            Self::Internal => ConversionOwner::Internal,
            Self::Task(id) => ConversionOwner::Task(id.into_owned().into()),
            Self::Word(id) => ConversionOwner::Word(id.into_owned().into()),
            Self::PdfCompressWrite(id) => ConversionOwner::PdfCompressWrite(id),
        }
    }
}

struct ActiveConversion {
    generation: u64,
    owner: ConversionOwner<'static>,
    children: std::collections::BTreeSet<u32>,
}

const MAX_PENDING_CONVERSIONS: usize = 128;
const PENDING_CONVERSION_LIFETIME: Duration = Duration::from_secs(60);

struct PendingConversion {
    expires_at: Instant,
    cancelled: bool,
}

struct ConversionState {
    pending: std::collections::BTreeMap<String, PendingConversion>,
    active: Option<ActiveConversion>,
    generation: u64,
}

impl ConversionState {
    fn expire_pending(&mut self, now: Instant) {
        self.pending.retain(|_, entry| now < entry.expires_at);
    }
}

fn conversion_state() -> std::sync::MutexGuard<'static, ConversionState> {
    static STATE: std::sync::Mutex<ConversionState> = std::sync::Mutex::new(ConversionState {
        pending: std::collections::BTreeMap::new(),
        active: None,
        generation: 0,
    });
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(super) fn register_conversion(id: String) -> bool {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return false;
    }
    let mut state = conversion_state();
    let now = Instant::now();
    state.expire_pending(now);
    if state.pending.len() >= MAX_PENDING_CONVERSIONS
        || state.pending.contains_key(&id)
        || state
            .active
            .as_ref()
            .is_some_and(|active| active.owner == ConversionOwner::Task(id.as_str().into()))
    {
        return false;
    }
    state.pending.insert(
        id,
        PendingConversion {
            expires_at: now + PENDING_CONVERSION_LIFETIME,
            cancelled: false,
        },
    );
    true
}

pub(super) fn unregister_conversion(id: &str) {
    conversion_state().pending.remove(id);
}

fn cancel_active_conversion(active: &ActiveConversion) {
    // The state lock keeps process termination within this conversion's lifetime.
    if !CANCEL_FLAG.swap(true, Ordering::SeqCst) {
        for &pid in &active.children {
            terminate_conversion_process(pid);
        }
    }
}

pub(super) fn cancel_owned_conversion(owner: ConversionOwner<'_>) -> bool {
    let mut state = conversion_state();
    if let Some(active) = state.active.as_ref().filter(|active| active.owner == owner) {
        cancel_active_conversion(active);
        return true;
    }
    if let ConversionOwner::Task(id) = owner {
        state.expire_pending(Instant::now());
        if let Some(pending) = state.pending.get_mut(id.as_ref()) {
            pending.cancelled = true;
            return true;
        }
    }
    false
}

#[cfg(windows)]
pub(super) fn cancel_conversion_for_uninstall() {
    let mut state = conversion_state();
    state.pending.clear();
    if let Some(active) = &state.active {
        cancel_active_conversion(active);
    }
}

pub(super) struct ConversionGuard;

impl Drop for ConversionGuard {
    fn drop(&mut self) {
        let mut state = conversion_state();
        state.active = None;
        CANCEL_FLAG.store(false, Ordering::SeqCst);
        IS_CONVERTING.store(false, Ordering::SeqCst);
    }
}

pub(super) fn begin_conversion() -> Result<ConversionGuard, String> {
    begin_owned_conversion(ConversionOwner::Internal)
}

pub(super) fn begin_task_conversion(task_id: Option<&str>) -> Result<ConversionGuard, String> {
    begin_owned_conversion(task_id.map_or(ConversionOwner::Internal, |id| {
        ConversionOwner::Task(id.into())
    }))
}

pub(super) fn begin_owned_conversion(
    owner: ConversionOwner<'_>,
) -> Result<ConversionGuard, String> {
    let mut state = conversion_state();
    if let ConversionOwner::Task(id) = &owner {
        state.expire_pending(Instant::now());
        match state.pending.remove(id.as_ref()) {
            Some(pending) if pending.cancelled => return Err("conversion:cancelled".into()),
            Some(_) => {}
            None => return Err("conversion:unregistered-task".into()),
        }
    }
    if state.active.is_some() {
        return Err("Another file conversion is already in progress".into());
    }
    // Publish the busy flag before reading the uninstall and update gates. Each sets its
    // gate before checking the flag, so it either sees this work or blocks it.
    IS_CONVERTING.store(true, Ordering::SeqCst);
    #[cfg(windows)]
    if super::uninstall::blocks_new_work() {
        IS_CONVERTING.store(false, Ordering::SeqCst);
        return Err("ToolKnit is preparing to uninstall".into());
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    if super::app_update::blocks_new_work() {
        IS_CONVERTING.store(false, Ordering::SeqCst);
        return Err("ToolKnit is preparing to update".into());
    }
    state.generation += 1;
    state.active = Some(ActiveConversion {
        generation: state.generation,
        owner: owner.into_owned(),
        children: std::collections::BTreeSet::new(),
    });
    CANCEL_FLAG.store(false, Ordering::SeqCst);
    Ok(ConversionGuard)
}

pub(super) struct ConversionChild {
    generation: u64,
    pid: u32,
}

impl Drop for ConversionChild {
    fn drop(&mut self) {
        if let Some(active) = conversion_state().active.as_mut() {
            if active.generation == self.generation {
                active.children.remove(&self.pid);
            }
        }
    }
}

pub(super) fn track_conversion_child(pid: Option<u32>) -> Option<ConversionChild> {
    let pid = pid.filter(|pid| *pid != 0)?;
    let mut state = conversion_state();
    let active = state.active.as_mut()?;
    if CANCEL_FLAG.load(Ordering::SeqCst) {
        terminate_conversion_process(pid);
    } else {
        active.children.insert(pid);
    }
    Some(ConversionChild {
        generation: active.generation,
        pid,
    })
}

#[cfg(test)]
mod scoped_conversion_tests {
    use super::*;

    fn task(id: &str) -> ConversionOwner<'_> {
        ConversionOwner::Task(id.into())
    }

    #[test]
    fn cancelled_pending_conversion_cannot_start_or_interrupt_another_job() {
        let _lock = test_conversion_lock();
        assert!(!register_conversion("".into()));
        assert!(register_conversion("pending".into()));
        assert!(!register_conversion("pending".into()));
        let active = begin_owned_conversion(ConversionOwner::Word("word".into())).unwrap();

        assert!(!cancel_owned_conversion(task("unknown")));
        assert!(!cancel_owned_conversion(task("word")));
        assert!(cancel_owned_conversion(task("pending")));
        assert!(matches!(
            begin_task_conversion(Some("pending")),
            Err(error) if error == "conversion:cancelled"
        ));
        assert!(!cancel_owned_conversion(task("pending")));
        assert!(!CANCEL_FLAG.load(Ordering::SeqCst));
        assert!(cancel_owned_conversion(ConversionOwner::Word(
            "word".into()
        )));
        assert!(CANCEL_FLAG.load(Ordering::SeqCst));

        drop(active);
        let _next = begin_conversion().unwrap();
        assert!(!cancel_owned_conversion(ConversionOwner::Word(
            "word".into()
        )));
        assert!(!CANCEL_FLAG.load(Ordering::SeqCst));
    }

    #[test]
    fn release_and_expiry_only_remove_pending_conversions() {
        let _lock = test_conversion_lock();
        assert!(register_conversion("expired".into()));
        assert!(register_conversion("current".into()));
        let _active = begin_task_conversion(Some("current")).unwrap();
        assert!(!register_conversion("current".into()));
        unregister_conversion("current");
        conversion_state().expire_pending(Instant::now() + PENDING_CONVERSION_LIFETIME);

        assert!(!cancel_owned_conversion(task("expired")));
        assert!(matches!(
            begin_task_conversion(Some("expired")),
            Err(error) if error == "conversion:unregistered-task"
        ));
        assert!(register_conversion("released".into()));
        unregister_conversion("released");
        assert!(!cancel_owned_conversion(task("released")));
        assert!(cancel_owned_conversion(task("current")));
        assert!(CANCEL_FLAG.load(Ordering::SeqCst));
    }

    #[cfg(windows)]
    #[test]
    fn cancellation_terminates_tracked_children_including_late_registration() {
        use std::os::windows::process::CommandExt;

        fn child() -> std::process::Child {
            std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Start-Sleep -Seconds 10",
                ])
                .creation_flags(0x08000000)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap()
        }

        let _lock = test_conversion_lock();
        assert!(register_conversion("first".into()));
        let first = begin_task_conversion(Some("first")).unwrap();
        let mut a = child();
        let a_tracking = track_conversion_child(Some(a.id()));
        let mut b = child();
        let b_tracking = track_conversion_child(Some(b.id()));
        assert!(!cancel_owned_conversion(task("unrelated")));
        assert!(a.try_wait().unwrap().is_none());
        assert!(b.try_wait().unwrap().is_none());

        assert!(cancel_owned_conversion(task("first")));
        let mut late = child();
        let late_tracking = track_conversion_child(Some(late.id()));
        assert!(!a.wait().unwrap().success());
        assert!(!b.wait().unwrap().success());
        assert!(!late.wait().unwrap().success());
        drop((a_tracking, b_tracking, late_tracking, first));

        assert!(register_conversion("second".into()));
        let _second = begin_task_conversion(Some("second")).unwrap();
        let mut next = child();
        let _next_tracking = track_conversion_child(Some(next.id()));
        assert!(!cancel_owned_conversion(task("first")));
        assert!(next.try_wait().unwrap().is_none());
        assert!(cancel_owned_conversion(task("second")));
        assert!(!next.wait().unwrap().success());
    }
}

pub(super) const FFMPEG_RUNTIME_DIRECTORY: &str = "ffmpeg";
pub(super) const FFMPEG_ARCHIVE_BYTES: u64 = 14_642_939;
pub(super) const FFMPEG_ARCHIVE_SHA256: &str =
    "c4f982b2f82dda95e079bd26129435640bc31d36d05308fada77cebc47a61fe3";

pub(super) fn ffmpeg_runtime_dir() -> Result<std::path::PathBuf, String> {
    Ok(toolknit_app_data_dir()?.join(FFMPEG_RUNTIME_DIRECTORY))
}
pub(super) fn ffmpeg_runtime_path() -> Result<std::path::PathBuf, String> {
    Ok(ffmpeg_runtime_dir()?.join(if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    }))
}

#[derive(Clone)]
pub(super) struct ResolvedFfmpegRuntime {
    path: std::path::PathBuf,
    source: String,
    version: Option<String>,
    file_bytes: u64,
    modified: Option<std::time::SystemTime>,
}

pub(super) static FFMPEG_RUNTIME_CACHE: OnceLock<std::sync::Mutex<Option<ResolvedFfmpegRuntime>>> =
    OnceLock::new();
pub(super) const FFMPEG_PROBE_TIMEOUT_MS: u128 = 2_000;

pub(super) fn ffmpeg_runtime_cache() -> &'static std::sync::Mutex<Option<ResolvedFfmpegRuntime>> {
    FFMPEG_RUNTIME_CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

pub(super) fn invalidate_ffmpeg_runtime_cache() {
    if let Ok(mut cache) = ffmpeg_runtime_cache().lock() {
        *cache = None;
    }
}

pub(super) fn ffmpeg_candidates() -> Vec<(std::path::PathBuf, &'static str)> {
    let executable = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let mut candidates = Vec::new();
    if let Ok(value) = std::env::var("TOOLKNIT_FFMPEG_PATH") {
        candidates.extend(
            runtime_discovery::explicit_candidates(&value, executable)
                .into_iter()
                .map(|p| (p, "env:TOOLKNIT_FFMPEG_PATH")),
        );
    }
    if let Ok(managed) = ffmpeg_runtime_path() {
        candidates.push((managed, "managed"));
    }

    // These are fixed package-manager links or conventional install paths.
    // Avoid recursive disk and registry scans: all checks below are cheap file
    // metadata lookups and cover the common Winget, Scoop and Chocolatey cases.
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let packages = std::path::Path::new(&local_app_data).join("Microsoft/WinGet/Packages");
            for package in runtime_discovery::package_candidates(&packages, "gyan.ffmpeg", "") {
                candidates.extend(
                    runtime_discovery::package_candidates(&package, "ffmpeg", "bin/ffmpeg.exe")
                        .into_iter()
                        .map(|p| (p, "system:winget")),
                );
            }
            candidates.push((
                std::path::PathBuf::from(local_app_data)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join(executable),
                "system:winget",
            ));
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            candidates.push((
                std::path::Path::new(&user_profile)
                    .join("scoop/apps/ffmpeg/current/bin/ffmpeg.exe"),
                "system:scoop",
            ));
            candidates.push((
                std::path::PathBuf::from(user_profile)
                    .join("scoop")
                    .join("shims")
                    .join(executable),
                "system:scoop",
            ));
        }
        if let Ok(drive) = std::env::var("SystemDrive") {
            candidates.push((
                std::path::PathBuf::from(format!("{drive}\\ffmpeg\\bin\\ffmpeg.exe")),
                "system:windows-install",
            ));
        }
        candidates.extend(
            runtime_discovery::registered_executables(executable)
                .into_iter()
                .map(|p| (p, "system:windows-install")),
        );
        if let Ok(chocolatey) = std::env::var("ChocolateyInstall") {
            candidates.push((
                std::path::PathBuf::from(chocolatey)
                    .join("bin")
                    .join(executable),
                "system:chocolatey",
            ));
        } else if let Ok(program_data) = std::env::var("ProgramData") {
            candidates.push((
                std::path::PathBuf::from(program_data)
                    .join("chocolatey")
                    .join("bin")
                    .join(executable),
                "system:chocolatey",
            ));
        }
        for key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Ok(root) = std::env::var(key) {
                let root = std::path::PathBuf::from(root);
                candidates.push((
                    root.join("ffmpeg").join("bin").join(executable),
                    "system:windows-install",
                ));
                candidates.push((
                    root.join("FFmpeg").join("bin").join(executable),
                    "system:windows-install",
                ));
            }
        }
    }

    #[cfg(debug_assertions)]
    candidates.push((
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("ffmpeg")
            .join(executable),
        "debug-resource",
    ));

    candidates.extend(
        runtime_discovery::path_directories()
            .into_iter()
            .map(|directory| (directory.join(executable), "PATH")),
    );
    let mut seen = std::collections::BTreeSet::new();
    candidates
        .into_iter()
        .filter(|(path, _)| seen.insert(path.to_string_lossy().to_ascii_lowercase()))
        .collect()
}

pub(super) fn probe_ffmpeg_runtime(
    path: &std::path::Path,
    source: &'static str,
) -> Option<ResolvedFfmpegRuntime> {
    if !std::fs::metadata(path)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
    {
        return None;
    }
    let mut command = std::process::Command::new(path);
    command
        .arg("-version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let mut output = Vec::new();
        let mut buffer = [0; 4096];
        while let Ok(count) = stdout.read(&mut buffer) {
            if count == 0 {
                break;
            }
            let remaining = 4096usize.saturating_sub(output.len());
            output.extend_from_slice(&buffer[..count.min(remaining)]);
        }
        let _ = sender.send(output);
    });
    let child_id = child.id();
    let started_at = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started_at.elapsed().as_millis() < FFMPEG_PROBE_TIMEOUT_MS => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            _ => {
                terminate_conversion_process(child_id);
                let _ = child.wait();
                return None;
            }
        }
    }
    if !child.wait().ok()?.success() {
        return None;
    }
    let remaining = FFMPEG_PROBE_TIMEOUT_MS
        .saturating_sub(started_at.elapsed().as_millis())
        .max(1);
    let output = receiver
        .recv_timeout(std::time::Duration::from_millis(remaining as u64))
        .ok()?;
    let stdout = String::from_utf8_lossy(&output);
    let version = stdout
        .lines()
        .map(str::trim)
        .find(|line| line.to_ascii_lowercase().starts_with("ffmpeg version"))
        .map(|line| line.chars().take(160).collect::<String>())?;
    let metadata = std::fs::metadata(path).ok()?;
    Some(ResolvedFfmpegRuntime {
        path: path.to_path_buf(),
        source: source.to_string(),
        version: Some(version),
        file_bytes: metadata.len(),
        modified: metadata.modified().ok(),
    })
}

pub(super) fn resolve_ffmpeg_runtime() -> Option<ResolvedFfmpegRuntime> {
    static DISCOVERY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = DISCOVERY.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(cache) = ffmpeg_runtime_cache().lock() {
        if let Some(runtime) = cache.as_ref() {
            if std::fs::metadata(&runtime.path)
                .map(|metadata| {
                    metadata.is_file()
                        && metadata.len() == runtime.file_bytes
                        && metadata.modified().ok() == runtime.modified
                })
                .unwrap_or(false)
            {
                return Some(runtime.clone());
            }
        }
    }
    for (candidate, source) in ffmpeg_candidates() {
        if let Some(runtime) = probe_ffmpeg_runtime(&candidate, source) {
            if let Ok(mut cache) = ffmpeg_runtime_cache().lock() {
                *cache = Some(runtime.clone());
            }
            return Some(runtime);
        }
    }
    None
}

pub(super) fn get_ffmpeg_path() -> Result<std::path::PathBuf, String> {
    resolve_ffmpeg_runtime()
        .map(|runtime| runtime.path)
        .ok_or_else(|| {
            "ffmpeg not installed. Open Settings > FFmpeg Runtime to download it.".to_string()
        })
}

#[tauri::command]
pub(super) async fn check_ffmpeg() -> bool {
    tokio::task::spawn_blocking(|| {
        get_ffmpeg_path()
            .map(|path| path.is_file())
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

#[derive(Clone, serde::Serialize)]
pub(super) struct FfmpegRuntimeStatus {
    installed: bool,
    path: Option<String>,
    bytes: u64,
    source: Option<String>,
    version: Option<String>,
}
#[derive(Clone, serde::Serialize)]
pub(super) struct FfmpegDownloadProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
    phase: String,
}
pub(super) struct FfmpegDownloadGuard;
impl Drop for FfmpegDownloadGuard {
    fn drop(&mut self) {
        IS_FFMPEG_DOWNLOADING.store(false, Ordering::SeqCst);
    }
}
pub(super) fn begin_ffmpeg_download() -> Result<FfmpegDownloadGuard, String> {
    IS_FFMPEG_DOWNLOADING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "An FFmpeg download is already in progress".to_string())?;
    CANCEL_FFMPEG_DOWNLOAD.store(false, Ordering::SeqCst);
    Ok(FfmpegDownloadGuard)
}

#[tauri::command]
pub(super) async fn get_ffmpeg_runtime_status() -> Result<FfmpegRuntimeStatus, String> {
    tokio::task::spawn_blocking(ffmpeg_runtime_status)
        .await
        .map_err(|_| "Cannot detect FFmpeg runtime".to_string())?
}

fn ffmpeg_runtime_status() -> Result<FfmpegRuntimeStatus, String> {
    let runtime = resolve_ffmpeg_runtime();
    let path = runtime.as_ref().map(|runtime| runtime.path.as_path());
    Ok(FfmpegRuntimeStatus {
        installed: runtime.is_some(),
        path: path.map(cleanup_display_path),
        bytes: path
            .and_then(|path| std::fs::metadata(path).ok())
            .map(|metadata| metadata.len())
            .unwrap_or(0),
        source: runtime.as_ref().map(|runtime| runtime.source.clone()),
        version: runtime.and_then(|runtime| runtime.version),
    })
}

pub(super) fn ffmpeg_download_candidates(
    source: &str,
) -> Result<Vec<(&'static str, &'static str)>, String> {
    Ok(match source {
        "auto" | "auto-china" | "auto-official" | "china" | "official" => vec![
            ("7caiyun", dependency_download::FFMPEG_URL),
            ("hqyx", dependency_download::FFMPEG_MIRROR_URL),
        ],
        _ => return Err("Unknown FFmpeg download source".to_string()),
    })
}

pub(super) fn extract_ffmpeg_executable(
    archive: &std::path::Path,
    destination: &std::path::Path,
) -> Result<(), String> {
    use flate2::read::GzDecoder;
    use std::io::{Read, Write};
    let file = std::fs::File::open(archive)
        .map_err(|error| format!("Cannot open FFmpeg archive: {}", error))?;
    let mut entry = GzDecoder::new(file);
    let temporary = destination.with_extension("exe.part");
    let extraction = (|| -> Result<(), String> {
        let mut output =
            std::fs::File::create(&temporary).map_err(|_| "dependency-download:storage")?;
        let mut buffer = [0_u8; 64 * 1024];
        let mut extracted = 0_u64;
        loop {
            let count = entry
                .read(&mut buffer)
                .map_err(|_| "dependency-download:verify")?;
            if count == 0 {
                break;
            }
            extracted = extracted.saturating_add(count as u64);
            if extracted > 250 * 1024 * 1024 {
                return Err("dependency-download:verify".into());
            }
            output
                .write_all(&buffer[..count])
                .map_err(|_| "dependency-download:storage")?;
        }
        if extracted < 1024 * 1024 {
            return Err("dependency-download:verify".into());
        }
        output
            .sync_all()
            .map_err(|_| "dependency-download:storage")?;
        Ok(())
    })();
    if let Err(error) = extraction {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    if probe_ffmpeg_runtime(&temporary, "managed").is_none() {
        let _ = std::fs::remove_file(&temporary);
        return Err("FFmpeg executable validation failed".into());
    }
    let backup = destination.with_extension("exe.previous");
    if destination.exists() {
        if backup.exists() {
            std::fs::remove_file(&backup).map_err(|_| "Cannot clear FFmpeg backup")?;
        }
        std::fs::rename(destination, &backup).map_err(|_| "Cannot back up FFmpeg runtime")?;
    }
    if let Err(error) = std::fs::rename(&temporary, destination) {
        if backup.exists() {
            let _ = std::fs::rename(&backup, destination);
        }
        return Err(format!("Cannot install FFmpeg runtime: {}", error));
    }
    if probe_ffmpeg_runtime(destination, "managed").is_none() {
        let _ = std::fs::remove_file(destination);
        if backup.exists() {
            let _ = std::fs::rename(&backup, destination);
        }
        return Err("FFmpeg executable validation failed".into());
    }
    let _ = std::fs::remove_file(backup);
    Ok(())
}

#[tauri::command]
pub(super) async fn download_ffmpeg_runtime(
    app_handle: tauri::AppHandle,
    source: Option<String>,
) -> Result<FfmpegRuntimeStatus, String> {
    let _guard = begin_ffmpeg_download()?;
    let directory = ffmpeg_runtime_dir()?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Cannot create FFmpeg runtime directory: {}", error))?;
    let archive = directory.join("ffmpeg-download.gz.part");
    let _ = std::fs::remove_file(directory.join("ffmpeg-download.zip.part"));
    let requested = source
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let candidates = ffmpeg_download_candidates(&requested)?;
    let client = reqwest::Client::builder()
        .user_agent("ToolKnit/3.6.0 ffmpeg-runtime-manager")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|error| format!("Cannot initialize FFmpeg download: {}", error))?;
    let report = |progress| {
        let _ = app_handle.emit("ffmpeg-runtime-download-progress", progress);
    };
    download_ffmpeg_archive(&client, &candidates, &archive, report).await?;
    if CANCEL_FFMPEG_DOWNLOAD.load(Ordering::SeqCst) {
        return Err("dependency-download:cancelled".into());
    }
    report(FfmpegDownloadProgress {
        downloaded_bytes: FFMPEG_ARCHIVE_BYTES,
        total_bytes: FFMPEG_ARCHIVE_BYTES,
        phase: "installing".to_string(),
    });
    let archive_for_extract = archive.clone();
    let executable = ffmpeg_runtime_path()?;
    // Keep the verified archive if local installation fails.
    tokio::task::spawn_blocking(move || {
        extract_ffmpeg_executable(&archive_for_extract, &executable)
    })
    .await
    .map_err(|error| format!("Cannot install FFmpeg runtime: {}", error))??;
    let _ = std::fs::remove_file(&archive);
    report(FfmpegDownloadProgress {
        downloaded_bytes: FFMPEG_ARCHIVE_BYTES,
        total_bytes: FFMPEG_ARCHIVE_BYTES,
        phase: "complete".to_string(),
    });
    invalidate_ffmpeg_runtime_cache();
    get_ffmpeg_runtime_status().await
}

async fn download_ffmpeg_archive(
    client: &reqwest::Client,
    candidates: &[(&str, &str)],
    archive: &std::path::Path,
    mut report: impl FnMut(FfmpegDownloadProgress),
) -> Result<(), String> {
    use std::io::Write;
    let mut last_error = None;
    let mut candidates = candidates.iter();
    let mut retry = None;
    while let Some((candidate, url)) = retry.take().or_else(|| candidates.next().copied()) {
        if CANCEL_FFMPEG_DOWNLOAD.load(Ordering::SeqCst) {
            return Err("dependency-download:cancelled".to_string());
        }
        let mut resume_from = std::fs::metadata(&archive)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if resume_from > FFMPEG_ARCHIVE_BYTES {
            let _ = std::fs::remove_file(&archive);
            resume_from = 0;
        }
        let mut downloaded = resume_from;
        let mut appended = false;
        if !dependency_download::verified_partial(
            archive,
            FFMPEG_ARCHIVE_BYTES,
            FFMPEG_ARCHIVE_SHA256,
        )
        .await?
        {
            resume_from = std::fs::metadata(&archive).map(|m| m.len()).unwrap_or(0);
            let mut request = client.get(url);
            if resume_from > 0 {
                request = request.header(reqwest::header::RANGE, format!("bytes={resume_from}-"));
            }
            let mut response =
                match dependency_download::network(request.send(), &CANCEL_FFMPEG_DOWNLOAD).await {
                    Ok(response) if response.status().is_success() => response,
                    Ok(response) => {
                        last_error = Some(format!(
                            "{candidate}: dependency-download:http:{}",
                            response.status().as_u16()
                        ));
                        continue;
                    }
                    Err(error) => {
                        if CANCEL_FFMPEG_DOWNLOAD.load(Ordering::SeqCst) {
                            return Err("dependency-download:cancelled".into());
                        }
                        last_error = Some(format!("{}: {}", candidate, error));
                        continue;
                    }
                };
            downloaded = match dependency_download::response_offset(
                &response,
                resume_from,
                FFMPEG_ARCHIVE_BYTES,
            ) {
                Ok(offset) => offset,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            appended = downloaded > 0;
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .append(appended)
                .truncate(!appended)
                .open(archive)
                .map_err(|_| "dependency-download:storage")?;
            report(FfmpegDownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes: FFMPEG_ARCHIVE_BYTES,
                phase: "downloading".to_string(),
            });
            let mut failed = None;
            let mut last_report = std::time::Instant::now();
            loop {
                if CANCEL_FFMPEG_DOWNLOAD.load(Ordering::SeqCst) {
                    let _ = file.sync_all();
                    return Err("dependency-download:cancelled".to_string());
                }
                match dependency_download::network(response.chunk(), &CANCEL_FFMPEG_DOWNLOAD).await
                {
                    Ok(Some(chunk)) => {
                        downloaded = downloaded.saturating_add(chunk.len() as u64);
                        if downloaded > FFMPEG_ARCHIVE_BYTES {
                            failed = Some("dependency-download:size".to_string());
                            break;
                        }
                        file.write_all(&chunk)
                            .map_err(|_| "dependency-download:storage")?;
                        if last_report.elapsed().as_millis() >= 100
                            || downloaded == FFMPEG_ARCHIVE_BYTES
                        {
                            last_report = std::time::Instant::now();
                            report(FfmpegDownloadProgress {
                                downloaded_bytes: downloaded,
                                total_bytes: FFMPEG_ARCHIVE_BYTES,
                                phase: "downloading".to_string(),
                            });
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        failed = Some(format!("FFmpeg download interrupted: {}", error));
                        break;
                    }
                }
            }
            file.sync_all().map_err(|_| "dependency-download:storage")?;
            drop(file);
            if let Some(error) = failed {
                if CANCEL_FFMPEG_DOWNLOAD.load(Ordering::SeqCst) {
                    return Err("dependency-download:cancelled".into());
                }
                last_error = Some(error);
                continue;
            }
        }
        if downloaded != FFMPEG_ARCHIVE_BYTES {
            last_error = Some("dependency-download:size".into());
            continue;
        }
        let archive_for_hash = archive.to_owned();
        let actual_hash = tokio::task::spawn_blocking(move || sha256_file(&archive_for_hash))
            .await
            .map_err(|error| format!("Cannot verify FFmpeg package: {}", error))??;
        if actual_hash != FFMPEG_ARCHIVE_SHA256 {
            std::fs::remove_file(archive).map_err(|_| "dependency-download:storage")?;
            last_error = Some("dependency-download:verify".to_string());
            if appended {
                // A partial file from a prior attempt may contain an invalid prefix.
                retry = Some((candidate, url));
            }
            continue;
        }
        return Ok(());
    }
    Err(format!(
        "Cannot download FFmpeg: {}",
        last_error.unwrap_or_else(|| "unknown error".to_string())
    ))
}

#[tauri::command]
pub(super) fn delete_ffmpeg_runtime() -> Result<(), String> {
    let _guard = begin_ffmpeg_download()?;
    let directory = ffmpeg_runtime_dir()?;
    if directory.exists() {
        std::fs::remove_dir_all(directory)
            .map_err(|error| format!("Cannot delete FFmpeg runtime: {}", error))?;
    }
    invalidate_ffmpeg_runtime_cache();
    Ok(())
}

// ===== Managed LibreOffice runtime for PPT rendering =====
//
// LibreOffice remains an optional component. The desktop installer stays small;
// users download and extract it to ToolKnit's private AppData location only when
// a document conversion needs it.
pub(super) const LIBREOFFICE_RUNTIME_DIRECTORY: &str = "libreoffice";
pub(super) const LIBREOFFICE_RUNTIME_VERSION: &str = "26.2.5";
pub(super) const LIBREOFFICE_KERNEL_ID: &str = "toolknit-lo-26.2.5.2-cjk.7-dev";
pub(super) const LIBREOFFICE_ARCHIVE_BYTES: u64 = 216_575_264;
pub(super) const LIBREOFFICE_ARCHIVE_SHA256: &str =
    "70596f4652e56bda049ee0c8e295da33a30f4fa7fa6fc531e26b4daca56ba2cb";

pub(super) fn libreoffice_runtime_dir() -> Result<std::path::PathBuf, String> {
    Ok(toolknit_app_data_dir()?
        .join(LIBREOFFICE_RUNTIME_DIRECTORY)
        .join(LIBREOFFICE_KERNEL_ID))
}

pub(super) fn legacy_libreoffice_runtime_dir() -> Result<std::path::PathBuf, String> {
    Ok(toolknit_app_data_dir()?
        .join(LIBREOFFICE_RUNTIME_DIRECTORY)
        .join(LIBREOFFICE_RUNTIME_VERSION))
}

pub(super) fn libreoffice_runtime_path() -> Result<std::path::PathBuf, String> {
    Ok(libreoffice_runtime_dir()?.join("runtime/program/soffice.com"))
}

pub(super) fn legacy_libreoffice_runtime_path() -> Result<std::path::PathBuf, String> {
    Ok(legacy_libreoffice_runtime_dir()?
        .join("program")
        .join(if cfg!(target_os = "windows") {
            "soffice.com"
        } else {
            "soffice"
        }))
}

#[derive(Clone, serde::Serialize)]
pub(super) struct LibreOfficeRuntimeStatus {
    installed: bool,
    path: Option<String>,
    bytes: u64,
    source: Option<String>,
    version: Option<String>,
}

#[derive(Default)]
pub(super) struct LibreOfficeRuntimeCache {
    /// The last runtime path that was resolved successfully. Keeping this in
    /// memory avoids launching soffice --version for every PPT conversion.
    runtime: Option<LibreOfficeRuntimeInfo>,
    fingerprint: Option<(u64, Option<std::time::SystemTime>)>,
    /// Directory size is only presentation metadata. It is populated by a
    /// background scan so opening a PPT tool never waits on thousands of files.
    bytes: Option<u64>,
    size_scan_in_progress: bool,
    size_scan_generation: u64,
}

pub(super) static LIBREOFFICE_RUNTIME_CACHE: std::sync::OnceLock<
    std::sync::Mutex<LibreOfficeRuntimeCache>,
> = std::sync::OnceLock::new();
pub(super) static LIBREOFFICE_DISCOVERY: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub(super) static LIBREOFFICE_CACHE_GENERATION: AtomicU64 = AtomicU64::new(0);

pub(super) fn libreoffice_runtime_cache() -> &'static std::sync::Mutex<LibreOfficeRuntimeCache> {
    LIBREOFFICE_RUNTIME_CACHE
        .get_or_init(|| std::sync::Mutex::new(LibreOfficeRuntimeCache::default()))
}

pub(super) fn invalidate_libreoffice_runtime_cache() {
    let _guard = LIBREOFFICE_DISCOVERY
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    LIBREOFFICE_CACHE_GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut cache) = libreoffice_runtime_cache().lock() {
        *cache = LibreOfficeRuntimeCache::default();
    }
}

pub(super) fn cache_libreoffice_runtime(runtime: LibreOfficeRuntimeInfo) {
    if let Ok(mut cache) = libreoffice_runtime_cache().lock() {
        cache.fingerprint = runtime
            .command
            .as_deref()
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| (m.len(), m.modified().ok()));
        cache.runtime = Some(runtime);
    }
}

#[derive(Clone, serde::Serialize)]
pub(super) struct LibreOfficeDownloadProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
    phase: String,
}

#[derive(Clone, serde::Serialize)]
struct LibreOfficeInstallProgress {
    #[serde(flatten)]
    download: LibreOfficeDownloadProgress,
    extraction: libreoffice_install::ExtractionProgress,
}

pub(super) struct LibreOfficeDownloadGuard;

impl Drop for LibreOfficeDownloadGuard {
    fn drop(&mut self) {
        IS_LIBREOFFICE_DOWNLOADING.store(false, Ordering::SeqCst);
    }
}

pub(super) fn begin_libreoffice_download() -> Result<LibreOfficeDownloadGuard, String> {
    IS_LIBREOFFICE_DOWNLOADING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "A PPT runtime download is already in progress".to_string())?;
    CANCEL_LIBREOFFICE_DOWNLOAD.store(false, Ordering::SeqCst);
    Ok(LibreOfficeDownloadGuard)
}

pub(super) fn directory_size_bytes(path: &std::path::Path) -> u64 {
    let mut total = 0_u64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let entries = match std::fs::read_dir(directory) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            match entry.metadata() {
                Ok(metadata) if metadata.is_file() => total = total.saturating_add(metadata.len()),
                Ok(metadata) if metadata.is_dir() => stack.push(path),
                _ => {}
            }
        }
    }
    total
}

pub(super) fn cached_or_schedule_libreoffice_size(root: &std::path::Path) -> u64 {
    let (cached, should_scan, generation) = match libreoffice_runtime_cache().lock() {
        Ok(mut cache) => {
            if let Some(bytes) = cache.bytes {
                (bytes, false, 0)
            } else if cache.size_scan_in_progress {
                (0, false, 0)
            } else {
                cache.size_scan_in_progress = true;
                let generation = LIBREOFFICE_CACHE_GENERATION.load(Ordering::SeqCst);
                cache.size_scan_generation = generation;
                (0, true, generation)
            }
        }
        Err(_) => (0, false, 0),
    };
    if !should_scan {
        return cached;
    }

    let root = root.to_path_buf();
    std::thread::spawn(move || {
        let bytes = directory_size_bytes(&root);
        // A delete/reinstall may have happened while the scan was running;
        // never publish an old size into the new runtime status.
        if generation != LIBREOFFICE_CACHE_GENERATION.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(mut cache) = libreoffice_runtime_cache().lock() {
            if cache.size_scan_generation == generation {
                cache.bytes = Some(bytes);
                cache.size_scan_in_progress = false;
            }
        }
    });
    0
}

/// Reuse only a probed executable whose identity has not changed.
pub(super) fn resolve_libreoffice_runtime_quick() -> Option<LibreOfficeRuntimeInfo> {
    let cache = libreoffice_runtime_cache().lock().ok()?;
    let runtime = cache.runtime.as_ref()?;
    let metadata = std::fs::metadata(runtime.command.as_deref()?).ok()?;
    (metadata.is_file() && cache.fingerprint == Some((metadata.len(), metadata.modified().ok())))
        .then(|| runtime.clone())
}

pub(super) fn prepare_managed_office(root: &std::path::Path) -> bool {
    libreoffice_install::ensure_app_local_libraries(root).is_ok()
}

#[tauri::command]
pub(super) async fn is_libreoffice_runtime_available() -> bool {
    tokio::task::spawn_blocking(|| resolve_libreoffice_runtime().available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub(super) async fn get_libreoffice_runtime_status() -> Result<LibreOfficeRuntimeStatus, String> {
    tokio::task::spawn_blocking(libreoffice_runtime_status)
        .await
        .map_err(|_| "libreoffice-runtime:probe".to_string())?
}

fn libreoffice_runtime_status() -> Result<LibreOfficeRuntimeStatus, String> {
    // Status is also called from the settings page. Keep it responsive even
    // when the managed runtime contains tens of thousands of extracted files.
    // Detailed size metadata is filled asynchronously and appears on the next
    // refresh/open of the manager.
    let runtime = resolve_libreoffice_runtime();
    let bytes = match runtime.source.as_deref() {
        Some("managed") => cached_or_schedule_libreoffice_size(&libreoffice_runtime_dir()?),
        Some("managed-legacy") => {
            cached_or_schedule_libreoffice_size(&legacy_libreoffice_runtime_dir()?)
        }
        _ => 0,
    };
    Ok(LibreOfficeRuntimeStatus {
        installed: runtime.available,
        path: runtime.command,
        bytes,
        source: runtime.source,
        version: runtime.version,
    })
}

pub(super) fn libreoffice_download_candidates(
    source: &str,
) -> Result<Vec<(&'static str, &'static str)>, String> {
    Ok(match source {
        "auto" | "auto-china" | "auto-official" | "china" | "official" => vec![
            ("7caiyun", dependency_download::LIBREOFFICE_URL),
            ("hqyx", dependency_download::LIBREOFFICE_MIRROR_URL),
        ],
        _ => return Err("Unknown PPT runtime download source".to_string()),
    })
}

#[tauri::command]
pub(super) async fn download_libreoffice_runtime(
    app_handle: tauri::AppHandle,
    source: Option<String>,
) -> Result<LibreOfficeRuntimeStatus, String> {
    use std::io::Write;
    let _guard = begin_libreoffice_download()?;
    invalidate_libreoffice_runtime_cache();
    if !cfg!(target_os = "windows") || !cfg!(target_arch = "x86_64") {
        return Err(
            "Managed LibreOffice download is currently available on Windows x64 only".into(),
        );
    }
    let destination = libreoffice_runtime_dir()?;
    let parent = destination
        .parent()
        .ok_or("Invalid PPT runtime directory")?
        .to_path_buf();
    std::fs::create_dir_all(&parent)
        .map_err(|error| format!("Cannot create PPT runtime directory: {}", error))?;
    let archive = parent.join(format!("{LIBREOFFICE_KERNEL_ID}.zip.part"));
    let requested = source
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let candidates = libreoffice_download_candidates(&requested)?;
    let client = reqwest::Client::builder()
        .user_agent("ToolKnit/3.6.0 libreoffice-runtime-manager")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| format!("Cannot initialize PPT runtime download: {}", error))?;
    let mut last_error = None;
    let mut candidates = candidates.into_iter();
    let mut retry = None;
    let mut checksum_retries = std::collections::HashSet::new();
    while let Some((candidate, url)) = retry.take().or_else(|| candidates.next()) {
        if CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst) {
            return Err("dependency-download:cancelled".to_string());
        }
        let mut resume_from = std::fs::metadata(&archive)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if resume_from > LIBREOFFICE_ARCHIVE_BYTES {
            let _ = std::fs::remove_file(&archive);
            resume_from = 0;
        }
        let mut downloaded = resume_from;
        // A verified-length archive may be left by a failed startup check.
        // Recheck its hash below instead of requesting an invalid EOF range.
        if resume_from < LIBREOFFICE_ARCHIVE_BYTES {
            let mut request = client.get(url);
            if resume_from > 0 {
                request = request.header(reqwest::header::RANGE, format!("bytes={}-", resume_from));
            }
            let mut response =
                match dependency_download::network(request.send(), &CANCEL_LIBREOFFICE_DOWNLOAD)
                    .await
                {
                    Ok(response) if response.status().is_success() => response,
                    Ok(response) => {
                        last_error = Some(format!(
                            "{candidate}: dependency-download:http:{}",
                            response.status().as_u16()
                        ));
                        continue;
                    }
                    Err(error) => {
                        if CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst) {
                            return Err("dependency-download:cancelled".into());
                        }
                        last_error = Some(format!("{}: {}", candidate, error));
                        continue;
                    }
                };
            downloaded = match dependency_download::response_offset(
                &response,
                resume_from,
                LIBREOFFICE_ARCHIVE_BYTES,
            ) {
                Ok(offset) => offset,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            let append = downloaded > 0;
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .append(append)
                .truncate(!append)
                .open(&archive)
                .map_err(|_| "dependency-download:storage")?;
            let _ = app_handle.emit(
                "libreoffice-runtime-download-progress",
                LibreOfficeDownloadProgress {
                    downloaded_bytes: downloaded,
                    total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                    phase: "downloading".to_string(),
                },
            );
            let mut failed = None;
            let mut last_report = std::time::Instant::now();
            loop {
                if CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst) {
                    let _ = file.sync_all();
                    return Err("dependency-download:cancelled".to_string());
                }
                match dependency_download::network(response.chunk(), &CANCEL_LIBREOFFICE_DOWNLOAD)
                    .await
                {
                    Ok(Some(chunk)) => {
                        downloaded = downloaded.saturating_add(chunk.len() as u64);
                        if downloaded > LIBREOFFICE_ARCHIVE_BYTES {
                            failed = Some("dependency-download:size".to_string());
                            break;
                        }
                        file.write_all(&chunk)
                            .map_err(|_| "dependency-download:storage")?;
                        if last_report.elapsed().as_millis() >= 100
                            || downloaded == LIBREOFFICE_ARCHIVE_BYTES
                        {
                            last_report = std::time::Instant::now();
                            let _ = app_handle.emit(
                                "libreoffice-runtime-download-progress",
                                LibreOfficeDownloadProgress {
                                    downloaded_bytes: downloaded,
                                    total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                                    phase: "downloading".to_string(),
                                },
                            );
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        failed = Some(format!("PPT runtime download interrupted: {}", error));
                        break;
                    }
                }
            }
            file.sync_all().map_err(|_| "dependency-download:storage")?;
            drop(file);
            if let Some(error) = failed {
                if CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst) {
                    return Err("dependency-download:cancelled".into());
                }
                last_error = Some(error);
                continue;
            }
        }
        if downloaded != LIBREOFFICE_ARCHIVE_BYTES {
            last_error = Some("dependency-download:size".into());
            continue;
        }
        let _ = app_handle.emit(
            "libreoffice-runtime-download-progress",
            LibreOfficeDownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                phase: "verifying".to_string(),
            },
        );
        let archive_for_hash = archive.clone();
        let actual_hash = tokio::task::spawn_blocking(move || sha256_file(&archive_for_hash))
            .await
            .map_err(|error| format!("Cannot verify PPT runtime: {}", error))??;
        if actual_hash != LIBREOFFICE_ARCHIVE_SHA256 {
            let _ = std::fs::remove_file(&archive);
            last_error = Some("dependency-download:verify".to_string());
            if checksum_retries.insert(candidate) {
                retry = Some((candidate, url));
            }
            continue;
        }
        if CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst) {
            return Err("dependency-download:cancelled".to_string());
        }
        let _ = app_handle.emit(
            "libreoffice-runtime-download-progress",
            LibreOfficeDownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                phase: "installing".to_string(),
            },
        );
        let archive_for_extract = archive.clone();
        let destination_for_extract = destination.clone();
        let extraction_app = app_handle.clone();
        let extraction = tokio::task::spawn_blocking(move || {
            libreoffice_install::extract_and_validate(
                &archive_for_extract,
                &destination_for_extract,
                |phase, progress| {
                    let _ = extraction_app.emit(
                        "libreoffice-runtime-download-progress",
                        LibreOfficeInstallProgress {
                            download: LibreOfficeDownloadProgress {
                                downloaded_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                                total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                                phase: phase.to_string(),
                            },
                            extraction: progress,
                        },
                    );
                },
            )
        })
        .await
        .map_err(|error| format!("Cannot install PPT runtime: {}", error))?;
        // Extraction verifies the pinned kernel and checks that it can start.
        // Keep the verified archive on failure so retry does not download again.
        extraction?;
        invalidate_libreoffice_runtime_cache();
        let _ = std::fs::remove_file(&archive);
        let _ = app_handle.emit(
            "libreoffice-runtime-download-progress",
            LibreOfficeDownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes: LIBREOFFICE_ARCHIVE_BYTES,
                phase: "complete".to_string(),
            },
        );
        // Do not perform a recursive directory-size scan on the download
        // completion path. The manager can refresh the cached size later while
        // the newly installed runtime is immediately usable.
        return get_libreoffice_runtime_status().await;
    }
    Err(format!(
        "Cannot download PPT runtime: {}",
        last_error.unwrap_or_else(|| "unknown error".to_string())
    ))
}

#[tauri::command]
pub(super) fn delete_libreoffice_runtime() -> Result<(), String> {
    let _guard = begin_libreoffice_download()?;
    let runtime = resolve_libreoffice_runtime();
    let directory = match runtime.source.as_deref() {
        Some("managed") => libreoffice_runtime_dir()?,
        Some("managed-legacy") => legacy_libreoffice_runtime_dir()?,
        _ => return Ok(()),
    };
    if directory.exists() {
        std::fs::remove_dir_all(&directory)
            .map_err(|error| format!("Cannot delete PPT runtime: {}", error))?;
    }
    invalidate_libreoffice_runtime_cache();
    Ok(())
}

#[tauri::command]
pub(super) fn cancel_dependency_downloads(component: Option<String>) {
    // Older clients cancel the entire batch. A single dialog must not
    // interrupt an unrelated background installation from Settings.
    for (name, flag) in [
        ("ffmpeg", &CANCEL_FFMPEG_DOWNLOAD),
        ("model", &CANCEL_MODEL_DOWNLOAD),
        ("libreoffice", &CANCEL_LIBREOFFICE_DOWNLOAD),
    ] {
        if component.as_deref().is_none_or(|value| value == name) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod dependency_probe_tests {
    use super::*;
    use crate::native_runtime::office::probe_libreoffice;

    #[test]
    fn legacy_dependency_sources_keep_7caiyun_first() {
        for source in ["auto", "auto-china", "auto-official", "official", "china"] {
            assert_eq!(
                ffmpeg_download_candidates(source).unwrap(),
                vec![
                    ("7caiyun", dependency_download::FFMPEG_URL),
                    ("hqyx", dependency_download::FFMPEG_MIRROR_URL),
                ]
            );
            assert_eq!(
                libreoffice_download_candidates(source).unwrap(),
                vec![
                    ("7caiyun", dependency_download::LIBREOFFICE_URL),
                    ("hqyx", dependency_download::LIBREOFFICE_MIRROR_URL),
                ]
            );
        }
        assert!(ffmpeg_download_candidates("https://example.invalid").is_err());
        assert!(libreoffice_download_candidates("https://example.invalid").is_err());
    }

    #[test]
    fn invalid_archive_preserves_existing_ffmpeg_and_non_ffmpeg_is_rejected() {
        use std::io::Write;
        let root =
            crate::test_temp_dir().join(format!("toolknit-ffmpeg-invalid-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let archive = root.join("invalid.gz");
        let destination = root.join("ffmpeg.exe");
        std::fs::write(&destination, b"previous runtime").unwrap();
        let mut gzip = flate2::write::GzEncoder::new(
            std::fs::File::create(&archive).unwrap(),
            flate2::Compression::fast(),
        );
        gzip.write_all(&vec![0; 1024 * 1024]).unwrap();
        gzip.finish().unwrap();
        assert!(extract_ffmpeg_executable(&archive, &destination).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous runtime");
        assert!(!destination.with_extension("exe.part").exists());
        std::fs::write(&archive, b"invalid gzip").unwrap();
        assert!(extract_ffmpeg_executable(&archive, &destination).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"previous runtime");
        assert!(!destination.with_extension("exe.part").exists());
        assert!(probe_ffmpeg_runtime(&std::env::current_exe().unwrap(), "test").is_none());
        assert!(probe_libreoffice(&std::env::current_exe().unwrap(), "test").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "Requires an existing local LibreOffice runtime; never installs or modifies system Office"]
    fn libreoffice_real_discovery_and_cached_probe() {
        invalidate_libreoffice_runtime_cache();
        let started = std::time::Instant::now();
        let runtime = resolve_libreoffice_runtime();
        assert!(
            runtime.available,
            "no usable LibreOffice on this test device"
        );
        println!(
            "LibreOffice discovery: {:?}; {}; source={}",
            started.elapsed(),
            runtime.version.as_deref().unwrap_or("unknown"),
            runtime.source.as_deref().unwrap_or("unknown")
        );
        let started = std::time::Instant::now();
        let cached = resolve_libreoffice_runtime();
        assert_eq!(cached.command, runtime.command);
        assert!(cached.available);
        println!("LibreOffice cached discovery: {:?}", started.elapsed());
        invalidate_libreoffice_runtime_cache();
    }

    #[tokio::test]
    #[ignore = "Downloads from the public HTTPS FFmpeg mirror"]
    async fn ffmpeg_real_mirror_recovers_after_unavailable_primary() {
        let _guard = begin_ffmpeg_download().unwrap();
        let root =
            crate::test_temp_dir().join(format!("toolknit-ffmpeg-mirror-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let archive = root.join("ffmpeg.gz");
        // The mirror must recover even when an earlier source left an invalid prefix.
        std::fs::write(&archive, vec![0; 1024 * 1024]).unwrap();
        let mut candidates = ffmpeg_download_candidates("auto").unwrap();
        candidates[0].1 = "https://127.0.0.1:0/";
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap();
        let mut initial_offsets = Vec::new();
        download_ffmpeg_archive(&client, &candidates, &archive, |progress| {
            if progress.downloaded_bytes <= 1024 * 1024 {
                initial_offsets.push(progress.downloaded_bytes);
            }
        })
        .await
        .unwrap();
        assert_eq!(initial_offsets.first(), Some(&(1024 * 1024)));
        assert!(
            initial_offsets.contains(&0),
            "the mirror should retry without the invalid prefix"
        );
        assert_eq!(sha256_file(&archive).unwrap(), FFMPEG_ARCHIVE_SHA256);
        let executable = root.join("ffmpeg.exe");
        extract_ffmpeg_executable(&archive, &executable).unwrap();
        let version = probe_ffmpeg_runtime(&executable, "mirror")
            .unwrap()
            .version
            .unwrap();
        println!("Public backup fallback, clean retry and executable probe passed: {version}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    #[ignore = "Downloads and executes the pinned FFmpeg runtime in an isolated temporary directory"]
    async fn ffmpeg_real_download_extract_and_probe() {
        use std::io::Write;
        let root =
            crate::test_temp_dir().join(format!("toolknit-ffmpeg-smoke-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let archive = root.join("ffmpeg.gz");
        let cancel = AtomicBool::new(false);
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap();
        let started = std::time::Instant::now();
        let url = ffmpeg_download_candidates("china").unwrap()[0].1;
        let mut response = dependency_download::network(client.get(url).send(), &cancel)
            .await
            .unwrap();
        assert_eq!(
            dependency_download::response_offset(&response, 0, FFMPEG_ARCHIVE_BYTES).unwrap(),
            0
        );
        let mut file = std::fs::File::create(&archive).unwrap();
        let mut bytes = 0;
        while let Some(chunk) = dependency_download::network(response.chunk(), &cancel)
            .await
            .unwrap()
        {
            bytes += chunk.len() as u64;
            assert!(bytes <= FFMPEG_ARCHIVE_BYTES);
            file.write_all(&chunk).unwrap();
        }
        drop(file);
        assert_eq!(bytes, FFMPEG_ARCHIVE_BYTES);
        assert_eq!(sha256_file(&archive).unwrap(), FFMPEG_ARCHIVE_SHA256);
        let destination = root.join("ffmpeg.exe");
        extract_ffmpeg_executable(&archive, &destination).unwrap();
        let runtime = probe_ffmpeg_runtime(&destination, "test").unwrap();
        println!(
            "FFmpeg download/extract/probe: {:?}; {}",
            started.elapsed(),
            runtime.version.unwrap()
        );
        extract_ffmpeg_executable(&archive, &destination).unwrap();
        assert!(!destination.with_extension("exe.previous").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
