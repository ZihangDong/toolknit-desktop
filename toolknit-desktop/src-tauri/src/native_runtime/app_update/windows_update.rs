mod handoff;

use super::{metadata, InstallScope, UpdateAvailability, UpdateProgress};
use crate::native_runtime::{dependencies_runtime::IS_CONVERTING, runner, screen_recording};
use runner::ExitIntent;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, WebviewWindow};
use tokio::{io::AsyncWriteExt, sync::Mutex};

pub(in crate::native_runtime) use handoff::dispatch;

const INSTALL_ERROR: &str = "update:install";
const INTEGRITY_ERROR: &str = "update:integrity";
const BUSY: &str = "update:busy";
const UNAVAILABLE: &str = "update:unavailable";
const UNSUPPORTED: &str = "update:unsupported";
const NETWORK_ERROR: &str = "update:network";
const INSTALLER: &str = "ToolKnit-Setup.exe";
const WORKER: &str = "ToolKnit-Update.exe";
static STAGED: Mutex<Option<Staged>> = Mutex::const_new(None);
static SILENT_UPDATES: AtomicBool = AtomicBool::new(false);

pub(super) fn set_silent_updates(enabled: bool) {
    SILENT_UPDATES.store(enabled, Ordering::SeqCst);
}

pub(in crate::native_runtime) async fn apply_staged_on_quit(
    window: &WebviewWindow,
) -> Result<bool, &'static str> {
    if !SILENT_UPDATES.load(Ordering::SeqCst) {
        return Ok(false);
    }
    let Some(version) = staged_version_for_quit(&STAGED) else {
        return Ok(false);
    };
    apply(window, &version).await?;
    Ok(true)
}

fn staged_version_for_quit(staged: &Mutex<Option<Staged>>) -> Option<String> {
    // A download owns the lock until its package is verified. Quit can proceed while it runs.
    staged
        .try_lock()
        .ok()?
        .as_ref()
        .map(|item| item.version.clone())
}

struct Directory {
    path: PathBuf,
    owned: bool,
}

impl Directory {
    fn new() -> Result<Self, &'static str> {
        let root = staging_root()?;
        fs::create_dir_all(&root).map_err(|_| INSTALL_ERROR)?;
        let mut nonce = [0u8; 16];
        getrandom::getrandom(&mut nonce).map_err(|_| INSTALL_ERROR)?;
        let path = root.join(format!("update-{}", hex::encode(nonce)));
        fs::create_dir(&path).map_err(|_| INSTALL_ERROR)?;
        Ok(Self { path, owned: true })
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        if self.owned {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

struct Staged {
    directory: Directory,
    version: String,
    scope: InstallScope,
    package: metadata::Package,
}

fn staging_root() -> Result<PathBuf, &'static str> {
    #[cfg(feature = "qa-devtools")]
    if let Some(root) =
        crate::native_runtime::qa_app_data_dir_from_env().map_err(|_| INSTALL_ERROR)?
    {
        return Ok(root.join("updates"));
    }
    Ok(dirs::data_local_dir()
        .ok_or(INSTALL_ERROR)?
        .join("ToolKnit")
        .join("updates"))
}

fn is_staging_name(name: &str) -> bool {
    name.strip_prefix("update-").is_some_and(|nonce| {
        nonce.len() == 32 && nonce.bytes().all(|value| value.is_ascii_hexdigit())
    })
}

pub(in crate::native_runtime) fn maintain_staging() {
    let Ok(root) = staging_root() else {
        return;
    };
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if !is_staging_name(&entry.file_name().to_string_lossy()) {
            continue;
        }
        // Avoid interfering with another process that started a download.
        if entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(24 * 60 * 60))
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn parse_version(version: &str) -> Option<[u16; 3]> {
    let mut parts = version.split('.');
    let mut parsed = [0; 3];
    for number in &mut parsed {
        let part = parts.next()?;
        *number = part.parse().ok()?;
        if part != number.to_string() {
            return None;
        }
    }
    parts.next().is_none().then_some(parsed)
}

fn installation(
    window: &WebviewWindow,
    version: &str,
) -> Result<(handoff::Installation, String), &'static str> {
    if window.label() != "main" {
        return Err(UNSUPPORTED);
    }
    let current = window.app_handle().package_info().version.to_string();
    let target_version = parse_version(version).ok_or("update:invalid-version")?;
    if target_version <= parse_version(&current).ok_or(UNSUPPORTED)? {
        return Err("update:invalid-version");
    }
    let executable = std::env::current_exe().map_err(|_| UNSUPPORTED)?;
    let installation = handoff::find_installation(&executable, &current).ok_or(UNSUPPORTED)?;
    Ok((installation, current))
}

fn client() -> Result<reqwest::Client, &'static str> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| NETWORK_ERROR)
}

pub(super) async fn check(
    window: &WebviewWindow,
    version: &str,
) -> Result<UpdateAvailability, &'static str> {
    let (installation, _) = installation(window, version)?;
    Ok(UpdateAvailability {
        available: metadata::fetch(&client()?, version, installation.scope)
            .await?
            .is_some(),
    })
}

pub(super) async fn download(
    window: &WebviewWindow,
    version: &str,
    progress: &Channel<UpdateProgress>,
) -> Result<(), &'static str> {
    let mut staged = STAGED.try_lock().map_err(|_| BUSY)?;
    if blocks_new_work() {
        return Err(BUSY);
    }
    let (installation, _) = installation(window, version)?;
    let scope = installation.scope;
    if let Some(previous) = staged
        .as_ref()
        .filter(|item| item.version == version && item.scope == scope)
    {
        return send_progress(progress, previous.package.bytes, previous.package.bytes);
    }
    staged.take();
    let client = client()?;
    let package = metadata::fetch(&client, version, scope)
        .await?
        .ok_or(UNAVAILABLE)?;
    let directory = Directory::new()?;
    download_installer(&client, &package, &directory.path.join(INSTALLER), progress).await?;
    *staged = Some(Staged {
        directory,
        version: version.to_owned(),
        scope,
        package,
    });
    Ok(())
}

async fn download_installer(
    client: &reqwest::Client,
    package: &metadata::Package,
    path: &Path,
    progress: &Channel<UpdateProgress>,
) -> Result<(), &'static str> {
    let mut response = client
        .get(&package.url)
        .timeout(Duration::from_secs(20 * 60))
        .send()
        .await
        .map_err(|_| NETWORK_ERROR)?;
    if !response.status().is_success() {
        return Err(if response.status() == reqwest::StatusCode::NOT_FOUND {
            UNAVAILABLE
        } else {
            NETWORK_ERROR
        });
    }
    if response
        .content_length()
        .is_some_and(|bytes| bytes != package.bytes)
    {
        return Err(INTEGRITY_ERROR);
    }
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .await
        .map_err(|_| INSTALL_ERROR)?;
    let mut checksum = Sha256::new();
    let mut downloaded = 0;
    send_progress(progress, downloaded, package.bytes)?;
    let mut sent = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK_ERROR)? {
        downloaded += chunk.len() as u64;
        if downloaded > package.bytes {
            return Err(INTEGRITY_ERROR);
        }
        file.write_all(&chunk).await.map_err(|_| INSTALL_ERROR)?;
        checksum.update(&chunk);
        if downloaded < package.bytes && sent.elapsed() >= Duration::from_millis(100) {
            send_progress(progress, downloaded, package.bytes)?;
            sent = Instant::now();
        }
    }
    if downloaded != package.bytes || checksum.finalize().as_slice() != package.sha256 {
        return Err(INTEGRITY_ERROR);
    }
    file.sync_all().await.map_err(|_| INSTALL_ERROR)?;
    send_progress(progress, downloaded, package.bytes)
}

fn send_progress(
    progress: &Channel<UpdateProgress>,
    downloaded_bytes: u64,
    total_bytes: u64,
) -> Result<(), &'static str> {
    progress
        .send(UpdateProgress {
            downloaded_bytes,
            total_bytes,
        })
        .map_err(|_| INSTALL_ERROR)
}

pub(in crate::native_runtime) fn blocks_new_work() -> bool {
    runner::owns_exit(ExitIntent::Update)
}

struct ApplyGuard;

impl ApplyGuard {
    fn begin() -> Result<Self, &'static str> {
        if !runner::begin_exit(ExitIntent::Update) {
            return Err(BUSY);
        }
        Ok(Self)
    }
}

impl Drop for ApplyGuard {
    fn drop(&mut self) {
        runner::end_exit(ExitIntent::Update);
    }
}

fn ensure_no_active_tasks(is_recording: impl FnOnce() -> bool) -> Result<(), &'static str> {
    if IS_CONVERTING.load(Ordering::SeqCst)
        || is_recording()
        || screen_recording::has_active_file_tasks()
    {
        return Err("update:active-tasks");
    }
    Ok(())
}

pub(super) async fn apply(window: &WebviewWindow, version: &str) -> Result<(), &'static str> {
    let (installation, current) = installation(window, version)?;
    let mut state = STAGED.try_lock().map_err(|_| BUSY)?;
    let staged = state
        .as_mut()
        .filter(|item| item.version == version && item.scope == installation.scope)
        .ok_or(UNAVAILABLE)?;
    let guard = ApplyGuard::begin()?;
    let app = window.app_handle();
    ensure_no_active_tasks(|| screen_recording::has_active_recording(app))?;
    let result = handoff::start(staged, installation, current, window).await;
    if result == Err(INTEGRITY_ERROR) {
        state.take();
    }
    result?;
    std::mem::forget(guard);
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        ensure_no_active_tasks, parse_version, screen_recording, staged_version_for_quit,
        ApplyGuard,
    };
    use std::{sync::mpsc, time::Duration};
    use tokio::sync::Mutex;

    #[test]
    fn quit_does_not_wait_for_a_background_download() {
        let staged = Mutex::new(None);
        let _downloading = staged.try_lock().unwrap();
        assert_eq!(staged_version_for_quit(&staged), None);
    }

    #[tokio::test]
    async fn slow_recording_export_blocks_update_without_an_open_review() {
        let (started, running) = tokio::sync::oneshot::channel();
        let (finish, wait) = mpsc::channel();
        let export = tokio::spawn(screen_recording::export_blocking(move || {
            started.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(10)).unwrap();
            Ok(())
        }));
        running.await.unwrap();

        // Closing the review does not end the native export. No capture is active.
        let update = ApplyGuard::begin().unwrap();
        assert!(ApplyGuard::begin().is_err());
        assert_eq!(ensure_no_active_tasks(|| false), Err("update:active-tasks"));
        drop(update);

        finish.send(()).unwrap();
        export.await.unwrap().unwrap();

        let _update = ApplyGuard::begin().unwrap();
        assert!(ensure_no_active_tasks(|| false).is_ok());
        assert_eq!(
            screen_recording::export_blocking(|| Ok(())).await,
            Err("busy")
        );
        assert!(ensure_no_active_tasks(|| false).is_ok());
    }

    #[test]
    fn updater_accepts_canonical_windows_versions_only() {
        assert_eq!(parse_version("3.5.0"), Some([3, 5, 0]));
        assert!(parse_version("3.10.0") > parse_version("3.9.9"));
        for invalid in [
            "3.5",
            "3.5.0.0",
            "03.5.0",
            "3.+5.0",
            "3.5.0-beta",
            " 3.5.0",
            "3.5.65536",
        ] {
            assert_eq!(parse_version(invalid), None, "{invalid}");
        }
    }
}
