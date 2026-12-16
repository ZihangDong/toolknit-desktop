use super::{
    parse_version, staging_root, InstallScope, Staged, INSTALLER, INSTALL_ERROR, INTEGRITY_ERROR,
    WORKER,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{c_void, OsString},
    fs::{self, File, OpenOptions},
    io::{BufRead, Read, Write},
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::AsRawHandle,
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use windows::{
    core::{w, PCWSTR, PWSTR},
    Win32::{
        Foundation::{
            CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, HANDLE, WAIT_OBJECT_0,
        },
        Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, FILE_SHARE_READ,
            VS_FIXEDFILEINFO,
        },
        System::{
            Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
            Registry::{
                RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
                RRF_SUBKEY_WOW6464KEY,
            },
            Threading::{
                CreateMutexExW, GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW,
                WaitForSingleObject, CREATE_NO_WINDOW, INFINITE, PROCESS_NAME_FORMAT,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            },
        },
        UI::{
            Controls::{
                TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON,
                TDF_ALLOW_DIALOG_CANCELLATION,
            },
            Shell::{
                ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
                SHELLEXECUTEINFOW,
            },
            WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, SW_HIDE},
        },
    },
};

const SWITCH: &str = "--toolknit-apply-update";
const EXECUTABLE: &str = "toolknit-desktop.exe";
const UNINSTALL_KEY: PCWSTR =
    w!(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\toolknit-desktop");
const WORKER_READY: u8 = b'R';
const WORKER_INTEGRITY_ERROR: u8 = b'I';
const WORKER_NETWORK_ERROR: u8 = b'N';
const WORKER_UNAVAILABLE: u8 = b'U';
const WORKER_BUSY: u8 = b'B';
const COMMIT: u8 = b'Y';
// The NSIS uninstaller holds the same named mutex while removing the installation.
const INSTALLATION_CHANGE: PCWSTR = w!(r"Global\com.toolknit.desktop.update-uninstall");

impl InstallScope {
    fn hive(self) -> HKEY {
        match self {
            Self::CurrentUser => HKEY_CURRENT_USER,
            Self::AllUsers => HKEY_LOCAL_MACHINE,
        }
    }

    fn argument(self) -> &'static str {
        match self {
            Self::CurrentUser => "/CurrentUser",
            Self::AllUsers => "/AllUsers",
        }
    }
}

pub(super) struct Installation {
    pub(super) scope: InstallScope,
    directory: PathBuf,
    canonical_directory: PathBuf,
}

impl Installation {
    fn executable(&self) -> PathBuf {
        self.directory.join(EXECUTABLE)
    }
}

fn read_registered(scope: InstallScope, field: PCWSTR) -> Option<OsString> {
    let mut bytes = 0;
    // The x64 NSIS template writes its registration with SetRegView 64.
    let flags = RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY;
    if unsafe {
        RegGetValueW(
            scope.hive(),
            UNINSTALL_KEY,
            field,
            flags,
            None,
            None,
            Some(&mut bytes),
        )
    } != ERROR_SUCCESS
        || bytes == 0
        || bytes > 64 * 1024
        || bytes % 2 != 0
    {
        return None;
    }
    let mut value = vec![0u16; (bytes / 2) as usize];
    if unsafe {
        RegGetValueW(
            scope.hive(),
            UNINSTALL_KEY,
            field,
            flags,
            None,
            Some(value.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    } != ERROR_SUCCESS
    {
        return None;
    }
    let end = value.iter().position(|&unit| unit == 0)?;
    Some(OsString::from_wide(&value[..end]))
}

fn registered_installation(scope: InstallScope, version: &str) -> Option<Installation> {
    if read_registered(scope, w!("DisplayVersion"))? != version {
        return None;
    }
    let location = read_registered(scope, w!("InstallLocation"))?;
    let wide: Vec<u16> = location.encode_wide().collect();
    let path = match wide.as_slice() {
        [34, inside @ .., 34] => OsString::from_wide(inside),
        _ => location,
    };
    let directory = PathBuf::from(path);
    if !directory.is_absolute() || !directory.join("uninstall.exe").is_file() {
        return None;
    }
    let canonical_directory = directory.canonicalize().ok()?;
    Some(Installation {
        scope,
        directory,
        canonical_directory,
    })
}

pub(super) fn find_installation(executable: &Path, version: &str) -> Option<Installation> {
    let executable = executable.canonicalize().ok()?;
    [InstallScope::CurrentUser, InstallScope::AllUsers]
        .into_iter()
        .filter_map(|scope| registered_installation(scope, version))
        .find(|entry| entry.executable().canonicalize().ok().as_ref() == Some(&executable))
}

#[derive(Serialize, Deserialize)]
struct Request {
    current: String,
    version: String,
}

pub(super) async fn start(
    staged: &mut Staged,
    installation: Installation,
    current: String,
    window: &tauri::WebviewWindow,
) -> Result<(), &'static str> {
    let worker = staged.directory.path.join(WORKER);
    let locked_worker = {
        let source = installation.executable();
        let worker = worker.clone();
        tokio::task::spawn_blocking(move || copy_worker(&source, &worker))
            .await
            .map_err(|_| INSTALL_ERROR)??
    };
    let mut command = tokio::process::Command::new(&worker);
    command
        .arg(SWITCH)
        .arg(std::process::id().to_string())
        .current_dir(&installation.directory)
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command.spawn().map_err(|_| INSTALL_ERROR)?;
    drop(locked_worker);
    let mut input = child.stdin.take().ok_or(INSTALL_ERROR)?;
    let mut output = child.stdout.take().ok_or(INSTALL_ERROR)?;
    let mut request = serde_json::to_vec(&Request {
        current,
        version: staged.version.clone(),
    })
    .map_err(|_| INSTALL_ERROR)?;
    request.push(b'\n');
    let ready = tokio::time::timeout(Duration::from_secs(30), async {
        input.write_all(&request).await?;
        output.read_u8().await
    })
    .await
    .map_err(|_| INSTALL_ERROR)?
    .map_err(|_| INSTALL_ERROR)?;
    match ready {
        WORKER_READY => {}
        WORKER_INTEGRITY_ERROR => return Err(INTEGRITY_ERROR),
        WORKER_NETWORK_ERROR => return Err(super::NETWORK_ERROR),
        WORKER_UNAVAILABLE => return Err(super::UNAVAILABLE),
        WORKER_BUSY => return Err(super::BUSY),
        _ => return Err(INSTALL_ERROR),
    }

    super::super::super::runner::save_before_quit(window, true).await?;
    super::ensure_no_active_tasks(|| {
        super::screen_recording::has_active_recording(window.app_handle())
    })?;
    // Without this explicit byte, a cancelled handoff always leaves the staged
    // installer inert, even if the user quits the application later.
    input.write_u8(COMMIT).await.map_err(|_| INSTALL_ERROR)?;
    staged.directory.owned = false;
    Ok(())
}

fn copy_worker(source: &Path, destination: &Path) -> Result<File, &'static str> {
    match fs::remove_file(destination) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(INSTALL_ERROR),
    }
    {
        let mut source = open_read_locked(source).map_err(|_| INSTALL_ERROR)?;
        let mut copy = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(destination)
            .map_err(|_| INSTALL_ERROR)?;
        std::io::copy(&mut source, &mut copy).map_err(|_| INSTALL_ERROR)?;
        copy.sync_all().map_err(|_| INSTALL_ERROR)?;
    }
    let mut worker = open_read_locked(destination).map_err(|_| INSTALL_ERROR)?;
    let mut source = open_read_locked(source).map_err(|_| INSTALL_ERROR)?;
    let checksum = hash_file(&mut source).ok_or(INSTALL_ERROR)?;
    if hash_file(&mut worker) != Some(checksum) {
        return Err(INSTALL_ERROR);
    }
    Ok(worker)
}

struct Process(HANDLE);

impl Drop for Process {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct InstallationChangeLock(HANDLE);

impl InstallationChangeLock {
    fn try_acquire(name: PCWSTR) -> Result<Self, &'static str> {
        // Like the NSIS setup lock, the object exists while a process owns a handle.
        const SYNCHRONIZE_ACCESS: u32 = 0x0010_0000;
        let handle = unsafe { CreateMutexExW(None, name, 0, SYNCHRONIZE_ACCESS) }
            .map_err(|_| super::BUSY)?;
        let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let lock = Self(handle);
        if exists {
            return Err(super::BUSY);
        }
        Ok(lock)
    }
}

impl Drop for InstallationChangeLock {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::InstallationChangeLock;
    use windows::core::PCWSTR;

    #[test]
    fn installer_lock_is_exclusive_and_reopens_after_release() {
        let mut suffix = [0; 16];
        getrandom::getrandom(&mut suffix).unwrap();
        let name: Vec<u16> = format!(r"Local\ToolKnit-update-test-{}", hex::encode(suffix))
            .encode_utf16()
            .chain([0])
            .collect();
        let name = PCWSTR(name.as_ptr());
        let first = InstallationChangeLock::try_acquire(name).unwrap();
        assert_eq!(
            InstallationChangeLock::try_acquire(name).err(),
            Some("update:busy")
        );
        drop(first);
        assert!(InstallationChangeLock::try_acquire(name).is_ok());
    }
}

pub(in crate::native_runtime) fn dispatch() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()?.as_os_str() != SWITCH {
        return None;
    }
    let valid = args
        .next()
        .and_then(|argument| argument.to_str()?.parse::<u32>().ok())
        .filter(|_| args.next().is_none());
    Some(if valid.and_then(|pid| run(pid).ok()).is_some() {
        0
    } else {
        1
    })
}

fn run(pid: u32) -> Result<(), &'static str> {
    let worker = std::env::current_exe().map_err(|_| INSTALL_ERROR)?;
    let directory = worker.parent().ok_or(INSTALL_ERROR)?;
    if worker.file_name().is_none_or(|name| name != WORKER)
        || directory
            .file_name()
            .is_none_or(|name| !super::is_staging_name(&name.to_string_lossy()))
        || directory.parent().and_then(|path| path.canonicalize().ok())
            != Some(staging_root()?.canonicalize().map_err(|_| INSTALL_ERROR)?)
    {
        return Err(INSTALL_ERROR);
    }
    // Bind this private pipe to the still-running installed application.
    let stdin = std::io::stdin();
    let pipe = HANDLE(stdin.as_raw_handle() as isize);
    let mut server = 0;
    let mut client = 0;
    unsafe {
        let _ = GetNamedPipeServerProcessId(pipe, &mut server);
        let _ = GetNamedPipeClientProcessId(pipe, &mut client);
    }
    if pid == 0 || (pid != server && pid != client) {
        return Err(INSTALL_ERROR);
    }
    let (old, parent_exe) = open_parent(pid)?;
    let mut input = stdin.lock();
    let mut frame = Vec::new();
    input
        .by_ref()
        .take(512)
        .read_until(b'\n', &mut frame)
        .map_err(|_| INSTALL_ERROR)?;
    let request: Request = serde_json::from_slice(&frame).map_err(|_| INSTALL_ERROR)?;
    let new = parse_version(&request.version).ok_or(INSTALL_ERROR)?;
    if new <= parse_version(&request.current).ok_or(INSTALL_ERROR)? {
        return Err(INSTALL_ERROR);
    }
    let install = find_installation(&parent_exe, &request.current).ok_or(INSTALL_ERROR)?;
    let zh = fs::read_to_string(install.directory.join("install_lang.txt"))
        .ok()
        .is_none_or(|value| value.trim() == "2052");
    let installer = directory.join(INSTALLER);
    let verified = match verify_installer(&installer, &request.version, install.scope) {
        Ok(file) => file,
        Err(error) => {
            let response = match error {
                INTEGRITY_ERROR => WORKER_INTEGRITY_ERROR,
                super::NETWORK_ERROR => WORKER_NETWORK_ERROR,
                super::UNAVAILABLE => WORKER_UNAVAILABLE,
                _ => b'E',
            };
            reply(response)?;
            return Err(error);
        }
    };
    let change_lock = match InstallationChangeLock::try_acquire(INSTALLATION_CHANGE) {
        Ok(lock) => lock,
        Err(error) => {
            reply(WORKER_BUSY)?;
            return Err(error);
        }
    };
    reply(WORKER_READY)?;
    let mut commit = [0];
    if input.read_exact(&mut commit).is_err() || commit != [COMMIT] {
        return Err(INSTALL_ERROR);
    }

    let success = unsafe { WaitForSingleObject(old.0, 30_000) } == WAIT_OBJECT_0
        && install_and_verify(&installer, &install, &request);
    drop(change_lock);
    drop(verified);
    let _ = fs::remove_file(installer);
    if prompt_restart(zh, success, &request.version) {
        let executable = install.executable();
        if Command::new(&executable)
            .current_dir(&install.directory)
            .spawn()
            .is_err()
        {
            show_reopen_error(zh);
            return Err(INSTALL_ERROR);
        }
    }
    if !success {
        return Err(INSTALL_ERROR);
    }
    Ok(())
}

fn reply(response: u8) -> Result<(), &'static str> {
    let mut output = std::io::stdout().lock();
    output
        .write_all(&[response])
        .and_then(|()| output.flush())
        .map_err(|_| INSTALL_ERROR)
}

fn open_parent(pid: u32) -> Result<(Process, PathBuf), &'static str> {
    let parent = Process(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
        .map_err(|_| INSTALL_ERROR)?
    });
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            parent.0,
            PROCESS_NAME_FORMAT(0),
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )
        .map_err(|_| INSTALL_ERROR)?;
    }
    Ok((
        parent,
        PathBuf::from(OsString::from_wide(&path[..length as usize])),
    ))
}

fn verify_installer(path: &Path, version: &str, scope: InstallScope) -> Result<File, &'static str> {
    // Refresh the official identity while the original UI is still running.
    // The verified handle stays open without write/delete sharing until setup exits.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| INSTALL_ERROR)?;
    let package = runtime.block_on(async {
        super::metadata::fetch(&super::client()?, version, scope)
            .await?
            .ok_or(super::UNAVAILABLE)
    })?;
    let mut file = open_read_locked(path).map_err(|_| INTEGRITY_ERROR)?;
    if file.metadata().map_err(|_| INTEGRITY_ERROR)?.len() != package.bytes {
        return Err(INTEGRITY_ERROR);
    }
    if hash_file(&mut file) != Some(package.sha256) {
        return Err(INTEGRITY_ERROR);
    }
    Ok(file)
}

fn open_read_locked(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(path)
}

fn hash_file(file: &mut File) -> Option<[u8; 32]> {
    let mut checksum = Sha256::new();
    std::io::copy(file, &mut checksum).ok()?;
    Some(checksum.finalize().into())
}

fn install_and_verify(installer: &Path, install: &Installation, request: &Request) -> bool {
    let Some(registered) = registered_installation(install.scope, &request.current) else {
        return false;
    };
    if registered.canonical_directory != install.canonical_directory {
        return false;
    }
    if run_installer(installer, install).is_err() {
        return false;
    }
    let Some(registered) = registered_installation(install.scope, &request.version) else {
        return false;
    };
    registered.canonical_directory == install.canonical_directory
        && installed_version(&install.executable()) == parse_version(&request.version)
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn run_installer(path: &Path, install: &Installation) -> Result<(), &'static str> {
    // NSIS parses an unquoted /D= value as the rest of its command line.
    let mut params = OsString::from(format!("/S /UPDATE /NS {} /D=", install.scope.argument()));
    params.push(&install.directory);
    if install.scope == InstallScope::CurrentUser {
        let status = Command::new(path)
            .raw_arg(&params)
            .current_dir(&install.directory)
            .creation_flags(CREATE_NO_WINDOW.0)
            .status()
            .map_err(|_| INSTALL_ERROR)?;
        return status.success().then_some(()).ok_or(INSTALL_ERROR);
    }

    let _com = ComApartment::initialize()?;
    let path = wide_path(path);
    let params: Vec<u16> = params.encode_wide().chain([0]).collect();
    let mut launch = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(path.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe {
        ShellExecuteExW(&mut launch).map_err(|_| INSTALL_ERROR)?;
    }
    let process = Process(launch.hProcess);
    if process.0.is_invalid()
        || unsafe { WaitForSingleObject(process.0, INFINITE) } != WAIT_OBJECT_0
    {
        return Err(INSTALL_ERROR);
    }
    let mut status = 1;
    unsafe {
        GetExitCodeProcess(process.0, &mut status).map_err(|_| INSTALL_ERROR)?;
    }
    (status == 0).then_some(()).ok_or(INSTALL_ERROR)
}

struct ComApartment;

impl ComApartment {
    fn initialize() -> Result<Self, &'static str> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                .ok()
                .map_err(|_| INSTALL_ERROR)?;
        }
        Ok(Self)
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

fn installed_version(executable: &Path) -> Option<[u16; 3]> {
    let executable = wide_path(executable);
    let file = PCWSTR(executable.as_ptr());
    let size = unsafe { GetFileVersionInfoSizeW(file, None) };
    if !(1..=64 * 1024).contains(&size) {
        return None;
    }
    let mut resource = vec![0u32; (size as usize).div_ceil(size_of::<u32>())];
    unsafe { GetFileVersionInfoW(file, 0, size, resource.as_mut_ptr().cast()).ok()? };
    let mut data: *mut c_void = std::ptr::null_mut();
    let mut length = 0;
    let found =
        unsafe { VerQueryValueW(resource.as_ptr().cast(), w!(r"\"), &mut data, &mut length) };
    if !found.as_bool() || data.is_null() || length < size_of::<VS_FIXEDFILEINFO>() as u32 {
        return None;
    }
    let version = unsafe { data.cast::<VS_FIXEDFILEINFO>().read_unaligned() };
    (version.dwSignature == 0xfeef04bd).then_some([
        (version.dwFileVersionMS >> 16) as u16,
        version.dwFileVersionMS as u16,
        (version.dwFileVersionLS >> 16) as u16,
    ])
}

fn prompt_restart(zh: bool, success: bool, version: &str) -> bool {
    let (title, heading, body, restart, later) = match (zh, success) {
        (true, true) => (
            w!("ToolKnit 更新"),
            w!("更新已安装"),
            format!("ToolKnit {version} 已安装。现在重启以使用新版本？"),
            w!("立即重启"),
            w!("稍后"),
        ),
        (false, true) => (
            w!("ToolKnit Update"),
            w!("Update installed"),
            format!("ToolKnit {version} has been installed. Restart now to use the new version?"),
            w!("Restart now"),
            w!("Later"),
        ),
        (true, false) => (
            w!("ToolKnit 更新"),
            w!("未能完成更新"),
            "请重新打开 ToolKnit 并重试。也可以从官网下载安装包。".into(),
            w!("重新打开"),
            w!("关闭"),
        ),
        (false, false) => (
            w!("ToolKnit Update"),
            w!("Update did not finish"),
            "Reopen ToolKnit and try again, or download the installer from the official website."
                .into(),
            w!("Reopen"),
            w!("Close"),
        ),
    };
    let body: Vec<u16> = body.encode_utf16().chain([0]).collect();
    let buttons = [
        TASKDIALOG_BUTTON {
            nButtonID: 100,
            pszButtonText: restart,
        },
        TASKDIALOG_BUTTON {
            nButtonID: 101,
            pszButtonText: later,
        },
    ];
    let dialog = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION,
        pszWindowTitle: title,
        pszMainInstruction: heading,
        pszContent: PCWSTR(body.as_ptr()),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: 100,
        ..Default::default()
    };
    let mut button = 0;
    unsafe { TaskDialogIndirect(&dialog, Some(&mut button), None, None).is_ok() && button == 100 }
}

fn show_reopen_error(zh: bool) {
    let (title, message) = if zh {
        (
            w!("ToolKnit 更新"),
            w!("无法重新打开 ToolKnit。请尝试从开始菜单启动，或运行官网下载的安装包。"),
        )
    } else {
        (w!("ToolKnit Update"), w!("ToolKnit could not reopen. Try launching it from Start or run the installer from the official website."))
    };
    unsafe {
        let _ = MessageBoxW(None, message, title, MB_OK | MB_ICONERROR);
    }
}
