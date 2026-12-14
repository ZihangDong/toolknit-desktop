use super::{Request, Status, Style};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Cursor,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread::sleep,
    time::{Duration, Instant, UNIX_EPOCH},
};
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{HANDLE, HWND, LPARAM, WPARAM},
        Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING},
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            SystemInformation::{GetNativeSystemInfo, OSVERSIONINFOW},
            Threading::{WaitForSingleObject, CREATE_NO_WINDOW},
        },
        UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId, PostMessageW, WM_CLOSE},
    },
};

#[cfg(target_arch = "x86_64")]
const ARCHIVE: &[u8] =
    include_bytes!("../../../../resources/taskbar-appearance/TranslucentTB-2026.4-x64.zip");
#[cfg(target_arch = "x86_64")]
const ARCHIVE_HASH: &str = "7c0007cc1a1a1f6a3124fee3551fc3653a301d3162aeba78ed9ecf4cdd16aea3";
#[cfg(target_arch = "aarch64")]
const ARCHIVE: &[u8] =
    include_bytes!("../../../../resources/taskbar-appearance/TranslucentTB-2026.4-arm64.zip");
#[cfg(target_arch = "aarch64")]
const ARCHIVE_HASH: &str = "1d35f909fad8d6619e0a42a78e221f92f84e98299ad4c0840293ef0343b12f22";

#[derive(Default)]
struct Runtime {
    closing: bool,
    engine: Option<Engine>,
}

static RUNTIME: Mutex<Runtime> = Mutex::new(Runtime {
    closing: false,
    engine: None,
});

#[link(name = "ntdll")]
extern "system" {
    fn RtlGetVersion(version: *mut OSVERSIONINFOW) -> i32;
}

fn supported() -> bool {
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    if unsafe { RtlGetVersion(&mut version) } < 0 || version.dwBuildNumber < 22000 {
        return false;
    }
    let mut system = Default::default();
    unsafe { GetNativeSystemInfo(&mut system) };
    let native = unsafe { system.Anonymous.Anonymous.wProcessorArchitecture };
    #[cfg(target_arch = "x86_64")]
    let expected = windows::Win32::System::SystemInformation::PROCESSOR_ARCHITECTURE_AMD64;
    #[cfg(target_arch = "aarch64")]
    let expected = windows::Win32::System::SystemInformation::PROCESSOR_ARCHITECTURE_ARM64;
    native == expected
}

fn validate(style: &Style) -> Result<(), &'static str> {
    let color = style.color.as_bytes();
    if style.opacity > 100
        || color.len() != 7
        || color[0] != b'#'
        || !color[1..].iter().all(u8::is_ascii_hexdigit)
    {
        return Err("invalid");
    }
    Ok(())
}

fn control_window() -> HWND {
    unsafe { FindWindowW(w!("TrayWindow"), w!("TranslucentTB")) }
}

fn owner(window: HWND) -> u32 {
    if window.0 == 0 {
        return 0;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
    pid
}

struct Session(PathBuf);

impl Session {
    fn create() -> Result<Self, &'static str> {
        if hex::encode(Sha256::digest(ARCHIVE)) != ARCHIVE_HASH {
            return Err("component");
        }
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(|_| "storage")?;
        let path = std::env::temp_dir().join(format!("toolknit-taskbar-{}", hex::encode(nonce)));
        fs::create_dir(&path).map_err(|_| "storage")?;
        let session = Self(path);
        zip::ZipArchive::new(Cursor::new(ARCHIVE))
            .and_then(|mut archive| archive.extract(&session.0))
            .map_err(|_| "component")?;
        // Upstream copies these DLLs if the source is newer. Explorer can keep them mapped between runs.
        let modified = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        for name in ["ExplorerTAP.dll", "ExplorerHooks.dll"] {
            fs::OpenOptions::new()
                .write(true)
                .open(session.0.join(name))
                .and_then(|file| file.set_times(fs::FileTimes::new().set_modified(modified)))
                .map_err(|_| "storage")?;
        }
        Ok(session)
    }

    fn configure(&self, style: &Style) -> Result<(), &'static str> {
        let alpha = (u16::from(style.opacity) * 255 + 50) / 100;
        let config = json!({
            "desktop_appearance": { "accent": "clear", "color": format!("{}{:02X}", style.color, alpha), "show_line": true },
            "visible_window_appearance": { "enabled": false },
            "maximized_window_appearance": { "enabled": false },
            "start_opened_appearance": { "enabled": false },
            "search_opened_appearance": { "enabled": false },
            "task_view_opened_appearance": { "enabled": false },
            "battery_saver_appearance": { "enabled": false },
            "hide_tray": true,
            "disable_saving": true
        });
        let staging = self.0.join("settings.pending");
        let settings = self.0.join("settings.json");
        fs::write(&staging, config.to_string()).map_err(|_| "storage")?;
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>()
        };
        let from = wide(&staging);
        let to = wide(&settings);
        unsafe {
            MoveFileExW(
                PCWSTR(from.as_ptr()),
                PCWSTR(to.as_ptr()),
                MOVEFILE_REPLACE_EXISTING,
            )
        }
        .map_err(|_| "storage")
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Engine {
    child: Child,
    _job: OwnedHandle,
    session: Session,
    style: Style,
}

fn process_handle(child: &Child) -> HANDLE {
    HANDLE(child.as_raw_handle() as isize)
}

fn bind_job(child: &Child) -> windows::core::Result<OwnedHandle> {
    unsafe {
        let handle = CreateJobObjectW(None, None)?;
        let job = OwnedHandle::from_raw_handle(handle.0 as *mut _);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        AssignProcessToJobObject(handle, process_handle(child))?;
        Ok(job)
    }
}

impl Engine {
    fn start(cache: &Path, style: Style) -> Result<Self, &'static str> {
        if control_window().0 != 0 {
            return Err("conflict");
        }
        if unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.0 == 0 {
            return Err("shell");
        }
        let shell_cache = cache.join(format!("taskbar-shell-{}", &ARCHIVE_HASH[..12]));
        fs::create_dir_all(&shell_cache).map_err(|_| "storage")?;
        let session = Session::create()?;
        session.configure(&style)?;
        let mut child = Command::new(session.0.join("TranslucentTB.exe"))
            .current_dir(&session.0)
            .env("TEMP", &shell_cache)
            .env("TMP", &shell_cache)
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| {
                log::warn!(target: "toolknit::taskbar", "error_id=TK-SYS-001 stage=taskbar-component-spawn reason=io io_kind={:?} os_code={:?}", error.kind(), error.raw_os_error());
                "start"
            })?;
        let job = bind_job(&child).map_err(|error| {
            log::warn!(target: "toolknit::taskbar", "error_id=TK-SYS-001 stage=taskbar-component-job reason=windows-api hresult=0x{:08X}", error.code().0 as u32);
            let _ = child.kill();
            let _ = child.wait();
            "start"
        })?;
        let mut engine = Self {
            child,
            _job: job,
            session,
            style,
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let pid = owner(control_window());
            if pid == engine.child.id() {
                return Ok(engine);
            }
            if pid != 0 {
                return Err("conflict");
            }
            if engine.exited()? {
                let exit = engine
                    .child
                    .try_wait()
                    .ok()
                    .flatten()
                    .and_then(|status| status.code());
                log::warn!(target: "toolknit::taskbar", "error_id=TK-SYS-001 stage=taskbar-component-window reason=process-exited-before-ready exit_code={exit:?}");
                return Err("start");
            }
            sleep(Duration::from_millis(50));
        }
        log::warn!(target: "toolknit::taskbar", "error_id=TK-SYS-001 stage=taskbar-component-window reason=timeout timeout_ms=5000");
        Err("start")
    }

    fn exited(&mut self) -> Result<bool, &'static str> {
        self.child
            .try_wait()
            .map(|status| status.is_some())
            .map_err(|_| "unavailable")
    }

    fn stop(&mut self) -> Result<(), &'static str> {
        if self.exited()? {
            return Ok(());
        }
        let window = control_window();
        if owner(window) == self.child.id() {
            let _ = unsafe { PostMessageW(window, WM_CLOSE, WPARAM(0), LPARAM(0)) };
        }
        if unsafe { WaitForSingleObject(process_handle(&self.child), 900) }.0 != 0
            && self.child.kill().is_err()
            && !self.exited()?
        {
            return Err("stop");
        }
        self.child.wait().map(|_| ()).map_err(|_| "stop")
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

pub(super) fn apply(cache: &Path, request: Request) -> Result<Status, &'static str> {
    if !supported() {
        return Ok(Status::default());
    }
    let mut runtime = RUNTIME.lock().map_err(|_| "unavailable")?;
    if runtime.closing {
        return Err("unavailable");
    }
    if let Some(engine) = &mut runtime.engine {
        if engine.exited()? {
            runtime.engine = None;
        }
    }
    match request {
        Request::Read => {}
        Request::Apply { style } => {
            validate(&style)?;
            if let Some(engine) = &mut runtime.engine {
                engine.session.configure(&style)?;
                engine.style = style;
            } else {
                runtime.engine = Some(Engine::start(cache, style)?);
            }
        }
        Request::Restore => {
            if let Some(engine) = &mut runtime.engine {
                engine.stop()?;
            }
            runtime.engine = None;
        }
    }
    Ok(Status {
        supported: true,
        style: runtime.engine.as_ref().map(|engine| engine.style.clone()),
    })
}

pub(super) fn shutdown() {
    if let Ok(mut runtime) = RUNTIME.lock() {
        runtime.closing = true;
        runtime.engine.take();
    }
}
