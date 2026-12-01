use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Read,
    Apply { style: Style },
    Restore,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Style {
    opacity: u8,
    color: String,
}

#[derive(Default, Serialize)]
pub(crate) struct Status {
    supported: bool,
    style: Option<Style>,
}

#[tauri::command]
pub(crate) async fn advanced_taskbar(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Status, &'static str> {
    if window.label() != "main" {
        return Err("forbidden");
    }
    #[cfg(all(windows, any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        use tauri::Manager;
        let cache = window.path().app_local_data_dir().map_err(|_| "storage")?;
        return tauri::async_runtime::spawn_blocking(move || engine::apply(&cache, request))
            .await
            .map_err(|_| "unavailable")?;
    }
    #[cfg(not(all(windows, any(target_arch = "x86_64", target_arch = "aarch64"))))]
    {
        let _ = request;
        Ok(Status::default())
    }
}

pub(crate) fn shutdown() {
    #[cfg(all(windows, any(target_arch = "x86_64", target_arch = "aarch64")))]
    engine::shutdown();
}

#[cfg(all(windows, any(target_arch = "x86_64", target_arch = "aarch64")))]
mod engine;
