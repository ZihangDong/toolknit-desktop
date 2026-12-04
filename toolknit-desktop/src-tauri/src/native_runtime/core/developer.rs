use super::*;
use std::{
    io::{self, Write},
    path::Path,
};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct F12DevTools {
    supported: bool,
    enabled: bool,
}

#[cfg(windows)]
pub(crate) fn install_f12_shortcut(window: &tauri::WebviewWindow) {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
        },
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_CONTROL, VK_F12, VK_MENU, VK_SHIFT,
    };

    let main = window.clone();
    if let Err(error) = window.with_webview(move |webview| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut key = 0;
            let mut kind = Default::default();
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            unsafe {
                args.VirtualKey(&mut key)?;
                if key != u32::from(VK_F12.0)
                    || [VK_CONTROL, VK_MENU, VK_SHIFT].iter().any(|key| GetKeyState(i32::from(key.0)) < 0)
                {
                    return Ok(());
                }
                args.SetHandled(true)?;
                args.KeyEventKind(&mut kind)?;
                args.PhysicalKeyStatus(&mut status)?;
            }
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && !status.WasKeyDown.as_bool() {
                // WebView2 blocks browser re-entry during the accelerator callback.
                let main = main.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = main.with_webview(move |webview| {
                        let result = unsafe {
                            webview.controller().CoreWebView2().and_then(|core| {
                                let mut enabled = Default::default();
                                core.Settings()?.AreDevToolsEnabled(&mut enabled)?;
                                if enabled.as_bool() {
                                    core.OpenDevToolsWindow()?;
                                }
                                Ok(())
                            })
                        };
                        if let Err(error) = result {
                            log::warn!(target: "toolknit::developer", "developer:devtools-open hresult={:#010x}", error.code().0 as u32);
                        }
                    }) {
                        log::warn!(target: "toolknit::developer", "developer:devtools-dispatch {error}");
                    }
                });
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(error) = unsafe { webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) } {
            log::warn!(target: "toolknit::developer", "developer:f12-register hresult={:#010x}", error.code().0 as u32);
        }
    }) {
        log::warn!(target: "toolknit::developer", "developer:f12-register {error}");
    }
}

async fn f12_devtools(
    window: tauri::WebviewWindow,
    enabled: Option<bool>,
) -> Result<F12DevTools, String> {
    if window.label() != "main" {
        return Err("developer:main-window-required".into());
    }
    #[cfg(windows)]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        window.with_webview(move |webview| {
            // WebView2 is accessed on the WebView's UI thread.
            let result = unsafe {
                webview.controller().CoreWebView2()
                    .and_then(|core| core.Settings())
                    .and_then(|settings| {
                        if let Some(enabled) = enabled {
                            settings.SetAreDevToolsEnabled(enabled)?;
                        }
                        let mut active = Default::default();
                        settings.AreDevToolsEnabled(&mut active)?;
                        Ok(F12DevTools { supported: true, enabled: active.as_bool() })
                    })
            };
            let result = result.map_err(|error| {
                log::warn!(target: "toolknit::developer", "developer:webview-options hresult={:#010x}", error.code().0 as u32);
                "developer:webview-options".to_string()
            });
            let _ = send.send(result);
        }).map_err(|_| "developer:webview-unavailable")?;
        receive.await.map_err(|_| "developer:webview-unavailable")?
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(F12DevTools {
            supported: false,
            enabled: false,
        })
    }
}

#[tauri::command]
pub(crate) async fn get_f12_devtools(window: tauri::WebviewWindow) -> Result<F12DevTools, String> {
    f12_devtools(window, None).await
}

#[tauri::command]
pub(crate) async fn set_f12_devtools(
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<F12DevTools, String> {
    f12_devtools(window, Some(enabled)).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    id: &'static str,
    code: String,
    os_code: Option<i32>,
    free_bytes: Option<u64>,
}

impl Check {
    fn new(id: &'static str, code: &str) -> Self {
        Self {
            id,
            code: code.into(),
            os_code: None,
            free_bytes: None,
        }
    }

    fn from_io(id: &'static str, stage: &str, error: &io::Error) -> Self {
        let cause = io_cause(error);
        log::warn!(target: "toolknit::diagnostics", "check={id} stage={stage} cause={cause} os={:?}", error.raw_os_error());
        Self {
            id,
            code: format!("{stage}:{cause}"),
            os_code: error.raw_os_error(),
            free_bytes: None,
        }
    }
}

fn io_cause(error: &io::Error) -> &'static str {
    #[cfg(windows)]
    match error.raw_os_error() {
        Some(32 | 33) => return "file-in-use",
        Some(39 | 112) => return "disk-full",
        Some(53 | 64 | 67 | 1231 | 2250) => return "network-unavailable",
        Some(206) => return "path-too-long",
        Some(1295 | 1816) => return "quota-exceeded",
        _ => {}
    }
    match error.kind() {
        io::ErrorKind::PermissionDenied => "permission-denied",
        io::ErrorKind::NotFound => "not-found",
        io::ErrorKind::StorageFull => "disk-full",
        io::ErrorKind::NotADirectory => "not-a-directory",
        io::ErrorKind::InvalidData | io::ErrorKind::InvalidInput => "invalid",
        _ => "io-error",
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopDiagnostics {
    version: &'static str,
    platform: &'static str,
    architecture: &'static str,
    checks: Vec<Check>,
    office_version: Option<String>,
}

#[cfg(windows)]
fn available_bytes(directory: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{core::PCWSTR, Win32::Storage::FileSystem::GetDiskFreeSpaceExW};
    let wide: Vec<u16> = directory.as_os_str().encode_wide().chain([0]).collect();
    let mut available = 0;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut available), None, None) }.ok()?;
    Some(available)
}

#[cfg(not(windows))]
fn available_bytes(_directory: &Path) -> Option<u64> {
    None
}

fn directory_check(id: &'static str, directory: &Path) -> Check {
    let free_bytes = available_bytes(directory);
    let mut check = probe_directory(id, directory);
    check.free_bytes = free_bytes;
    check
}

fn probe_directory(id: &'static str, directory: &Path) -> Check {
    let mut nonce = [0u8; 8];
    if getrandom::getrandom(&mut nonce).is_err() {
        return Check::new(id, "probe-name-unavailable");
    }
    let probe = directory.join(format!(".toolknit-check-{}", hex::encode(nonce)));
    if let Err(error) = std::fs::create_dir(&probe) {
        return Check::from_io(id, "create", &error);
    }
    let written = probe.join("write.part");
    let final_path = probe.join("write.test");
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&written)
            .map_err(|error| Check::from_io(id, "open", &error))?;
        file.write_all(b"ToolKnit diagnostic")
            .map_err(|error| Check::from_io(id, "write", &error))?;
        file.sync_all()
            .map_err(|error| Check::from_io(id, "sync", &error))?;
        drop(file);
        std::fs::rename(&written, &final_path)
            .map_err(|error| Check::from_io(id, "rename", &error))?;
        std::fs::remove_file(&final_path).map_err(|error| Check::from_io(id, "delete", &error))?;
        Ok(Check::new(id, "ok"))
    })();
    let cleanup = if result.is_ok() {
        std::fs::remove_dir(&probe)
    } else {
        std::fs::remove_dir_all(&probe)
    };
    match (result, cleanup) {
        (Ok(_), Err(error)) => Check::from_io(id, "cleanup", &error),
        (Ok(check) | Err(check), _) => check,
    }
}

fn check_output_location() -> Check {
    const ID: &str = "output";
    let output = match read_configured_output_root() {
        Ok(Some(path)) => std::path::PathBuf::from(path),
        Ok(None) => match default_output_location() {
            Some(path) => path,
            None => return Check::new(ID, "default-location-unavailable"),
        },
        Err(error) => return Check::from_io(ID, "read-settings", &error),
    };
    check_export_directory(ID, &output.to_string_lossy())
}

fn check_export_directory(id: &'static str, path: &str) -> Check {
    use crate::native_runtime::image_commands::basic::{
        check_output_directory, OutputDirectoryError,
    };
    if !Path::new(path).is_absolute() {
        return Check::new(id, "invalid-directory");
    }
    match check_output_directory(path) {
        Ok(folder) => directory_check(id, &folder),
        Err(OutputDirectoryError::Invalid) => Check::new(id, "invalid-directory"),
        Err(OutputDirectoryError::Rejected(_)) => Check::new(id, "path-rejected"),
        Err(OutputDirectoryError::Create(error)) => Check::from_io(id, "create", &error),
        Err(OutputDirectoryError::Resolve(error)) => Check::from_io(id, "resolve", &error),
    }
}

fn desktop_diagnostics(selected_directory: Option<&str>) -> DesktopDiagnostics {
    let output = check_output_location();
    let mut checks = vec![output];
    if let Some(path) = selected_directory {
        checks.push(check_export_directory("selected-output", path));
    }
    let temporary = directory_check("temporary", &std::env::temp_dir());
    let (runtime, diagnosis) = office::resolve_libreoffice_with_diagnosis(true);
    let uno = if runtime.available {
        office::word_uno_diagnosis(&runtime)
    } else {
        "not-run"
    };
    checks.extend([
        temporary,
        Check::new("office", diagnosis),
        Check::new("uno", uno),
    ]);
    for check in &checks {
        log::info!(target: "toolknit::diagnostics", "check={} result={} os={:?} free_bytes={:?}",
            check.id, check.code, check.os_code, check.free_bytes);
    }
    DesktopDiagnostics {
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        architecture: std::env::consts::ARCH,
        checks,
        office_version: runtime.version.as_deref().and_then(|version| {
            version
                .split_ascii_whitespace()
                .find(|token| {
                    token.len() <= 40
                        && token.contains('.')
                        && token
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || byte == b'.')
                })
                .map(str::to_owned)
        }),
    }
}

#[tauri::command]
pub(crate) async fn run_desktop_diagnostics(
    window: tauri::WebviewWindow,
    selected_directory: Option<String>,
) -> Result<DesktopDiagnostics, String> {
    if window.label() != "main" {
        return Err("developer:main-window-required".into());
    }
    tokio::task::spawn_blocking(move || desktop_diagnostics(selected_directory.as_deref()))
        .await
        .map_err(|_| "developer:diagnostics-failed".into())
}

#[tauri::command]
pub(crate) fn open_diagnostics_logs(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("developer:main-window-required".into());
    }
    let folder = window
        .app_handle()
        .path()
        .app_log_dir()
        .map_err(|_| "developer:log-location")?;
    std::fs::create_dir_all(&folder).map_err(|error| {
        Check::from_io("logs", "create", &error);
        "developer:log-location"
    })?;
    opener::open(folder).map_err(|_| "developer:log-open".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_diagnostics_leave_user_files_intact_and_report_distinct_failures() {
        let folder = crate::test_temp_dir().join(format!("diagnostics-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let existing = folder.join("keep.txt");
        std::fs::write(&existing, b"keep").unwrap();

        let success = directory_check("selected-output", &folder);
        assert_eq!(success.code, "ok");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        assert_eq!(std::fs::read(&existing).unwrap(), b"keep");
        let invalid = check_export_directory("selected-output", "relative-directory");
        assert_eq!(invalid.code, "invalid-directory");
        let missing = directory_check("temporary", &folder.join("missing"));
        assert_eq!(missing.code, "create:not-found");
        assert!(missing.os_code.is_some());

        let report = serde_json::to_string(&[success, invalid, missing]).unwrap();
        assert!(!report.contains("keep.txt"));
        assert!(!report.contains("diagnostics-"));
        std::fs::remove_file(existing).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_directory_errors_keep_the_specific_cause() {
        for (code, cause) in [
            (32, "file-in-use"),
            (53, "network-unavailable"),
            (112, "disk-full"),
            (206, "path-too-long"),
            (1816, "quota-exceeded"),
        ] {
            assert_eq!(io_cause(&io::Error::from_raw_os_error(code)), cause);
        }
    }
}
