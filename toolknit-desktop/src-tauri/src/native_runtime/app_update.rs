use serde::Serialize;
use tauri::{ipc::Channel, WebviewWindow};

#[cfg(all(windows, target_arch = "x86_64"))]
mod metadata;
#[cfg(all(windows, target_arch = "x86_64"))]
mod windows_update;
#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) use windows_update::{
    apply_staged_on_quit, blocks_new_work, dispatch, maintain_staging,
};

#[cfg(all(windows, target_arch = "x86_64"))]
#[derive(Clone, Copy, PartialEq, Eq)]
enum InstallScope {
    CurrentUser,
    AllUsers,
}

#[derive(Serialize)]
pub(super) struct UpdateAvailability {
    available: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UpdateProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[tauri::command]
pub(super) async fn app_update_check(
    window: WebviewWindow,
    version: String,
) -> Result<UpdateAvailability, &'static str> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        windows_update::check(&window, &version).await
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = (window, version);
        Err("update:unsupported")
    }
}

#[tauri::command]
pub(super) async fn app_update_download(
    window: WebviewWindow,
    version: String,
    progress: Channel<UpdateProgress>,
) -> Result<(), &'static str> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        windows_update::download(&window, &version, &progress).await
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = (window, version, progress);
        Err("update:unsupported")
    }
}

#[tauri::command]
pub(super) async fn app_update_apply(
    window: WebviewWindow,
    version: String,
) -> Result<(), &'static str> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        windows_update::apply(&window, &version).await
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = (window, version);
        Err("update:unsupported")
    }
}

#[tauri::command]
pub(super) fn app_update_set_silent(
    window: WebviewWindow,
    enabled: bool,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("update:unsupported");
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    windows_update::set_silent_updates(enabled);
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    let _ = enabled;
    Ok(())
}
