//! Graceful shutdown for Windows setup and uninstall. Match the installed executable
//! before contacting a window so portable copies and other installs can stay open.
use super::{dependencies_runtime::IS_CONVERTING, read_initial_lang, runner, screen_recording};
use runner::ExitIntent;
use std::{
    os::windows::ffi::OsStringExt,
    path::PathBuf,
    sync::atomic::{AtomicU32, Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use windows::{
    core::{w, PWSTR},
    Win32::{
        Foundation::{
            CloseHandle, BOOL, HANDLE, HWND, LPARAM, LRESULT, WAIT_OBJECT_0, WAIT_TIMEOUT, WPARAM,
        },
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                EnumWindows, GetWindowThreadProcessId, RegisterWindowMessageW, SendMessageTimeoutW,
                SMTO_ABORTIFHUNG, WM_NCDESTROY,
            },
        },
    },
};

const SUBCLASS: usize = 0x544b554e;
const READY: usize = 0x544b;
const INTERACTIVE: usize = 1;
const QUIET: usize = 2;
const CANCELLED: u32 = 1602;
const BLOCKED: u32 = 1603;
const WAITING_FOR_USER: u32 = 1;
const SETTLING: u32 = 2;
const EXITING: u32 = 3;
const LAST_HEARTBEAT: u32 = 1024;
static MESSAGE: AtomicU32 = AtomicU32::new(0);
static RESULT: AtomicU32 = AtomicU32::new(0);

fn requested() -> bool {
    runner::owns_exit(ExitIntent::Uninstall)
}

fn message() -> u32 {
    unsafe { RegisterWindowMessageW(w!("ToolKnitDesktop.PrepareUninstall.1")) }
}

struct Process(HANDLE);
impl Drop for Process {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct Probe {
    exe: PathBuf,
    message: u32,
    mode: usize,
    processes: Vec<(u32, HWND, Process)>,
    blocked: bool,
}

fn comparable_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    let Some(path_without_prefix) = text.strip_prefix(r"\\?\") else {
        return path;
    };
    if path_without_prefix.as_bytes().get(1) == Some(&b':') {
        PathBuf::from(path_without_prefix)
    } else {
        path
    }
}

unsafe extern "system" fn find_window(hwnd: HWND, context: LPARAM) -> BOOL {
    let probe = &mut *(context.0 as *mut Probe);
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == std::process::id() || probe.processes.iter().any(|(known, _, _)| *known == pid) {
        return BOOL(1);
    }
    let Ok(process) = OpenProcess(
        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
        false,
        pid,
    ) else {
        return BOOL(1);
    };
    let process = Process(process);
    let mut path = [0; 32768];
    let mut len = path.len() as u32;
    if QueryFullProcessImageNameW(
        process.0,
        PROCESS_NAME_WIN32,
        PWSTR(path.as_mut_ptr()),
        &mut len,
    )
    .is_err()
    {
        return BOOL(1);
    }
    let candidate = PathBuf::from(std::ffi::OsString::from_wide(&path[..len as usize]));
    let candidate = comparable_path(candidate.canonicalize().unwrap_or(candidate));
    if candidate != comparable_path(probe.exe.clone()) {
        return BOOL(1);
    }
    let mut response = 0;
    let sent = SendMessageTimeoutW(
        hwnd,
        probe.message,
        WPARAM(probe.mode),
        LPARAM(0),
        SMTO_ABORTIFHUNG,
        500,
        Some(&mut response),
    );
    if sent.0 != 0 && response == READY {
        probe.processes.push((pid, hwnd, process));
    } else if response == BLOCKED as usize {
        probe.blocked = true;
    }
    BOOL(1)
}

pub(super) fn dispatch() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let arg = args.next()?;
    // Setup runs its own packaged helper, never an executable from a
    // user-selected installation directory. Only ask idle instances to quit.
    if arg == "--install-prepare" {
        let target = args.next().map(PathBuf::from);
        return Some(match (target, args.next(), std::env::current_exe()) {
            (Some(target), None, Ok(helper))
                if target.is_absolute() && target.file_name() == helper.file_name() =>
            {
                prepare(QUIET, target).unwrap_or(BLOCKED)
            }
            _ => BLOCKED,
        } as i32);
    }
    let mode = if arg == "--uninstall-prepare" {
        INTERACTIVE
    } else if arg == "--uninstall-prepare-quiet" {
        QUIET
    } else {
        return None;
    };
    if args.next().is_some() {
        return Some(BLOCKED as i32);
    }
    let result = std::env::current_exe()
        .ok()
        .and_then(|exe| prepare(mode, exe));
    Some(result.unwrap_or(BLOCKED) as i32)
}

fn prepare(mode: usize, exe: PathBuf) -> Option<u32> {
    let mut probe = Probe {
        exe: exe.canonicalize().ok()?,
        message: message(),
        mode,
        processes: Vec::new(),
        blocked: false,
    };
    if probe.message == 0 {
        return None;
    }
    unsafe {
        EnumWindows(
            Some(find_window),
            LPARAM((&mut probe as *mut Probe) as isize),
        )
        .ok()?;
    }
    if probe.blocked {
        return Some(BLOCKED);
    }
    for (pid, hwnd, process) in probe.processes {
        let mut responsive_at = Instant::now();
        let mut previous_status = 0;
        loop {
            let mut status = 0;
            unsafe {
                let mut owner = 0;
                GetWindowThreadProcessId(hwnd, Some(&mut owner));
                if owner == pid
                    && SendMessageTimeoutW(
                        hwnd,
                        probe.message,
                        WPARAM(0),
                        LPARAM(0),
                        SMTO_ABORTIFHUNG,
                        500,
                        Some(&mut status),
                    )
                    .0 != 0
                    && (status != previous_status || status == WAITING_FOR_USER as usize)
                {
                    responsive_at = Instant::now();
                }
            }
            if status == CANCELLED as usize || status == BLOCKED as usize {
                return Some(status as u32);
            }
            if status == EXITING as usize {
                match unsafe { WaitForSingleObject(process.0, 15_000) } {
                    WAIT_OBJECT_0 => break,
                    WAIT_TIMEOUT => return Some(BLOCKED),
                    _ => return Some(BLOCKED),
                }
            }
            if status == 0 && unsafe { WaitForSingleObject(process.0, 0) } == WAIT_OBJECT_0 {
                break;
            }
            if responsive_at.elapsed() > Duration::from_secs(15) {
                unsafe {
                    let mut owner = 0;
                    GetWindowThreadProcessId(hwnd, Some(&mut owner));
                    if owner == pid {
                        SendMessageTimeoutW(
                            hwnd,
                            probe.message,
                            WPARAM(4),
                            LPARAM(0),
                            SMTO_ABORTIFHUNG,
                            500,
                            None,
                        );
                    }
                }
                return Some(BLOCKED);
            }
            previous_status = status;
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    Some(0)
}

pub(super) fn install(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let message = message();
    if message == 0 {
        return;
    }
    MESSAGE.store(message, Ordering::Release);
    let window = Box::into_raw(Box::new(window.clone()));
    unsafe {
        if !SetWindowSubclass(HWND(hwnd.0 as _), Some(receive), SUBCLASS, window as usize).as_bool()
        {
            drop(Box::from_raw(window));
        }
    }
}

fn native_tasks(app: &AppHandle) -> (bool, bool, bool) {
    (
        screen_recording::has_active_recording(app),
        IS_CONVERTING.load(Ordering::SeqCst),
        screen_recording::has_active_file_tasks(),
    )
}

pub(super) fn task_status(window: WebviewWindow) -> (bool, bool, bool) {
    if window.label() != "main" || !requested() {
        return (false, false, false);
    }
    // Advance the heartbeat as long as the WebView continues polling.
    let status = RESULT.load(Ordering::Acquire);
    let next = match status {
        SETTLING | LAST_HEARTBEAT => 10,
        10..LAST_HEARTBEAT => status + 1,
        _ => status,
    };
    let _ = RESULT.compare_exchange(status, next, Ordering::AcqRel, Ordering::Acquire);
    native_tasks(window.app_handle())
}

pub(super) fn blocks_new_work() -> bool {
    RESULT.load(Ordering::SeqCst) == EXITING
}

unsafe extern "system" fn receive(
    hwnd: HWND,
    msg: u32,
    mode: WPARAM,
    lp: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(receive), SUBCLASS);
        drop(Box::from_raw(data as *mut WebviewWindow));
    } else if msg == MESSAGE.load(Ordering::Acquire) {
        let window = &*(data as *const WebviewWindow);
        match mode.0 {
            0 => return LRESULT(RESULT.load(Ordering::Acquire) as isize),
            4 => {
                finish(BLOCKED);
                return LRESULT(READY as isize);
            }
            INTERACTIVE | QUIET => {
                if requested() {
                    return LRESULT(READY as isize);
                }
                if !runner::begin_exit(ExitIntent::Uninstall) {
                    return LRESULT(BLOCKED as isize);
                }
                RESULT.store(0, Ordering::Release);
                let target = window.clone();
                if window
                    .run_on_main_thread(move || request(&target, mode.0 == QUIET))
                    .is_err()
                {
                    finish(BLOCKED);
                }
                return LRESULT(READY as isize);
            }
            _ => {}
        }
    }
    DefSubclassProc(hwnd, msg, mode, lp)
}

fn request(window: &WebviewWindow, quiet: bool) {
    if !requested() {
        return;
    }
    let (recording, converting, recording_file_work) = native_tasks(window.app_handle());
    let script = format!(
        r#"window.dispatchEvent(new CustomEvent('toolknit:prepare-uninstall', {{
        detail: {{ quiet: {quiet}, recording: {recording}, converting: {converting},
                  recordingFileWork: {recording_file_work} }}
    }}));"#
    );
    if window.eval(script).is_err() {
        finish(BLOCKED);
    }
}

pub(super) fn task_choice(
    window: WebviewWindow,
    labels: Vec<String>,
    quiet: bool,
    can_stop: bool,
    reply: tauri::ipc::Channel<String>,
) {
    if window.label() != "main" || !requested() {
        return;
    }
    let zh = read_initial_lang() == "zh";
    let (wait, stop, cancel, title, intro) = if zh {
        (
            "等待完成",
            "停止并保存",
            "取消卸载",
            "ToolKnit 正在处理任务",
            "卸载会等这些任务安全结束。",
        )
    } else {
        (
            "Wait for tasks",
            "Stop and save",
            "Cancel uninstall",
            "ToolKnit has active tasks",
            "Uninstall will wait for these tasks to settle.",
        )
    };
    RESULT.store(WAITING_FOR_USER, Ordering::Release);
    let respond = move |choice: &str| {
        if !requested() {
            return;
        }
        RESULT.store(SETTLING, Ordering::Release);
        if reply.send(choice.to_owned()).is_err() {
            finish(BLOCKED);
        }
    };
    if labels.is_empty() {
        respond("ready");
        return;
    }
    if quiet {
        respond("blocked");
        return;
    }
    runner::show_main_window(window.app_handle());
    let labels = labels
        .into_iter()
        .take(12)
        .map(|label| {
            label
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n");
    let buttons = if can_stop {
        MessageDialogButtons::YesNoCancelCustom(wait.into(), stop.into(), cancel.into())
    } else {
        MessageDialogButtons::OkCancelCustom(wait.into(), cancel.into())
    };
    window
        .dialog()
        .message(format!("{intro}\n\n{labels}"))
        .title(title)
        .parent(&window)
        .buttons(buttons)
        .show_with_result(move |result| match result {
            MessageDialogResult::Custom(label) if label == wait => respond("wait"),
            MessageDialogResult::Custom(label) if label == stop => respond("stop"),
            _ => respond("cancel"),
        });
}

pub(super) fn complete_tasks(window: WebviewWindow, outcome: String) {
    if window.label() != "main" || !requested() {
        return;
    }
    match outcome.as_str() {
        "ready" => {
            if RESULT.swap(EXITING, Ordering::SeqCst) == EXITING {
                return;
            }
            if task_status(window.clone()) != (false, false, false) {
                finish(BLOCKED);
                return;
            }
            runner::request_uninstall_quit(window.app_handle());
        }
        "stop-recording" => screen_recording::request_stop(window.app_handle()),
        "stop-conversion" => {
            super::cancel_conversion_for_uninstall();
            super::cancel_pdf_to_image_for_uninstall();
        }
        "cancel" => finish(CANCELLED),
        _ => finish(BLOCKED),
    }
}

pub(super) fn quit_failed() {
    finish(BLOCKED);
}

fn finish(result: u32) {
    if requested() {
        RESULT.store(result, Ordering::Release);
        runner::end_exit(ExitIntent::Uninstall);
    }
}

#[cfg(test)]
mod tests {
    use super::comparable_path;
    use std::path::PathBuf;

    #[test]
    fn comparable_path_matches_extended_and_dos_drive_forms() {
        assert_eq!(
            comparable_path(PathBuf::from(r"\\?\D:\ToolKnit\app.exe")),
            comparable_path(PathBuf::from(r"D:\ToolKnit\app.exe"))
        );
    }

    #[test]
    fn comparable_path_preserves_unc_device_paths() {
        let path = PathBuf::from(r"\\?\UNC\server\share\ToolKnit\app.exe");
        assert_eq!(comparable_path(path.clone()), path);
    }
}
