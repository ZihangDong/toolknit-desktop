use std::path::Path;
use windows::{
    core::{w, PCWSTR},
    Win32::{
        Foundation::{
            ERROR_FILE_NOT_FOUND, ERROR_INVALID_DATA, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
            WIN32_ERROR,
        },
        Globalization::GetUserDefaultUILanguage,
        System::Registry::{
            RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_ROUTINE_FLAGS,
            RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY,
        },
        UI::{
            Controls::{
                TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON,
                TDF_ALLOW_DIALOG_CANCELLATION, TD_ERROR_ICON,
            },
            WindowsAndMessaging::{MessageBoxW, IDCANCEL, MB_ICONERROR, MB_OK},
        },
    },
};

const RUNTIME_KEY: PCWSTR =
    w!(r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}");
const GUIDE_FILE: &str = "WebView2-Setup-Guide.txt";
const OPEN_GUIDE_BUTTON: i32 = 100;
const DOWNLOAD_PAGE: &str =
    "https://developer.microsoft.com/microsoft-edge/webview2/#download-the-webview2-runtime";

pub(super) fn check() -> bool {
    // Microsoft registers the machine install in the 32-bit view and the
    // current-user install in the shared HKCU Software key.
    let machine = read_runtime_version(HKEY_LOCAL_MACHINE, RRF_SUBKEY_WOW6432KEY);
    if machine == Ok(true) {
        return true;
    }
    let user = read_runtime_version(HKEY_CURRENT_USER, REG_ROUTINE_FLAGS(0));
    match runtime_installed(machine, user) {
        Ok(true) => true,
        result => {
            show_startup_dialog(result.err());
            false
        }
    }
}

fn runtime_installed(
    machine: Result<bool, WIN32_ERROR>,
    user: Result<bool, WIN32_ERROR>,
) -> Result<bool, WIN32_ERROR> {
    if machine == Ok(true) || user == Ok(true) {
        return Ok(true);
    }
    machine.and(user)
}

fn read_runtime_version(hive: HKEY, view: REG_ROUTINE_FLAGS) -> Result<bool, WIN32_ERROR> {
    // Four decimal u32 version components, three dots, and a terminator fit.
    let mut version = [0u16; 44];
    let mut bytes = std::mem::size_of_val(&version) as u32;
    let status = unsafe {
        RegGetValueW(
            hive,
            RUNTIME_KEY,
            w!("pv"),
            view | RRF_RT_REG_SZ,
            None,
            Some(version.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    match status {
        ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(false),
        ERROR_SUCCESS => {
            let end = version
                .iter()
                .position(|&unit| unit == 0)
                .ok_or(ERROR_INVALID_DATA)?;
            let version = String::from_utf16(&version[..end]).map_err(|_| ERROR_INVALID_DATA)?;
            has_runtime_version(&version)
        }
        error => Err(error),
    }
}

fn has_runtime_version(version: &str) -> Result<bool, WIN32_ERROR> {
    let version = version.trim();
    if version.is_empty() {
        return Ok(false);
    }
    let mut parts = version.split('.');
    let mut numbers = [0u32; 4];
    for number in &mut numbers {
        let part = parts.next().ok_or(ERROR_INVALID_DATA)?;
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(ERROR_INVALID_DATA);
        }
        *number = part.parse().map_err(|_| ERROR_INVALID_DATA)?;
    }
    if parts.next().is_some() {
        return Err(ERROR_INVALID_DATA);
    }
    Ok(numbers != [0; 4])
}

fn use_chinese(install_dir: Option<&Path>) -> bool {
    let language =
        install_dir.and_then(|dir| std::fs::read_to_string(dir.join("install_lang.txt")).ok());
    match language.as_deref().map(str::trim) {
        Some("2052") => true,
        Some("1033") => false,
        _ => (unsafe { GetUserDefaultUILanguage() } & 0x03ff) == 0x04,
    }
}

fn show_startup_dialog(error: Option<WIN32_ERROR>) {
    let executable = std::env::current_exe().ok();
    let install_dir = executable.as_deref().and_then(Path::parent);
    let chinese = use_chinese(install_dir);
    let guide = install_dir
        .map(|dir| dir.join(GUIDE_FILE))
        .filter(|path| path.is_file());
    let title = w!("ToolKnit · Microsoft Edge WebView2 Runtime");
    let (heading, content) = match (chinese, error) {
        (true, None) => (w!("缺少 Microsoft Edge WebView2 Runtime"), format!(
            "请在可联网的电脑上打开微软官方页面，下载与此电脑 Windows 架构匹配的 Evergreen 独立安装程序。将文件复制到此电脑并运行，安装后重新打开 ToolKnit。\n\n{DOWNLOAD_PAGE}"
        )),
        (false, None) => (w!("Microsoft Edge WebView2 Runtime is missing"), format!(
            "On a computer with internet access, open Microsoft's download page and get the Evergreen Standalone Installer for this PC's Windows architecture. Copy it to this PC, run it, and reopen ToolKnit.\n\n{DOWNLOAD_PAGE}"
        )),
        (true, Some(error)) => (w!("无法确认 WebView2 Runtime 的安装状态"), format!(
            "ToolKnit 无法读取或识别运行时的安装信息。请检查 WebView2 Runtime 的安装状态，或将下面的错误代码提供给技术支持。\n\nWindows 错误代码 {}", error.0
        )),
        (false, Some(error)) => (w!("Could not verify the WebView2 Runtime installation"), format!(
            "ToolKnit could not read or interpret the runtime's installation data. Check the WebView2 Runtime installation or share the error code below with support.\n\nWindows error code {}", error.0
        )),
    };
    let content_wide: Vec<u16> = content.encode_utf16().chain([0]).collect();
    let (open_text, close_text, open_error) = if chinese {
        (
            w!("打开本地指南"),
            w!("关闭"),
            w!("无法打开本地指南。请在 ToolKnit 安装目录中打开 WebView2-Setup-Guide.txt。"),
        )
    } else {
        (w!("Open local guide"), w!("Close"), w!("Could not open the local guide. Open WebView2-Setup-Guide.txt in the ToolKnit installation folder."))
    };
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: OPEN_GUIDE_BUTTON,
            pszButtonText: open_text,
        },
        TASKDIALOG_BUTTON {
            nButtonID: IDCANCEL.0,
            pszButtonText: close_text,
        },
    ];
    let buttons = if guide.is_some() {
        &buttons[..]
    } else {
        &buttons[1..]
    };
    let dialog = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION,
        pszWindowTitle: title,
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_ERROR_ICON,
        },
        pszMainInstruction: heading,
        pszContent: PCWSTR(content_wide.as_ptr()),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: IDCANCEL.0,
        ..Default::default()
    };
    let mut choice = 0;
    if unsafe { TaskDialogIndirect(&dialog, Some(&mut choice), None, None) }.is_err() {
        unsafe {
            MessageBoxW(
                None,
                PCWSTR(content_wide.as_ptr()),
                heading,
                MB_OK | MB_ICONERROR,
            )
        };
    } else if let Some(guide) = guide.filter(|_| choice == OPEN_GUIDE_BUTTON) {
        if opener::open(guide).is_err() {
            unsafe { MessageBoxW(None, open_error, title, MB_OK | MB_ICONERROR) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::ERROR_ACCESS_DENIED;

    #[test]
    fn classifies_runtime_versions() {
        for version in ["", " ", "0.0.0.0"] {
            assert_eq!(has_runtime_version(version), Ok(false));
        }
        assert_eq!(has_runtime_version("158.0.4370.61"), Ok(true));
        for version in [
            "158",
            "158.0.1",
            "158.0.1.2.3",
            "+158.0.0.0",
            "158.0.4370.61 beta",
        ] {
            assert_eq!(has_runtime_version(version), Err(ERROR_INVALID_DATA));
        }
    }

    #[test]
    fn distinguishes_missing_runtime_from_unreadable_installation_data() {
        assert_eq!(runtime_installed(Ok(false), Ok(false)), Ok(false));
        assert_eq!(
            runtime_installed(Err(ERROR_ACCESS_DENIED), Ok(true)),
            Ok(true)
        );
        assert_eq!(
            runtime_installed(Ok(true), Err(ERROR_INVALID_DATA)),
            Ok(true)
        );
        assert_eq!(
            runtime_installed(Err(ERROR_ACCESS_DENIED), Ok(false)),
            Err(ERROR_ACCESS_DENIED)
        );
        assert_eq!(
            runtime_installed(Ok(false), Err(ERROR_INVALID_DATA)),
            Err(ERROR_INVALID_DATA)
        );
    }
}
