pub(crate) fn output_root_config_path() -> Result<std::path::PathBuf, String> {
    Ok(toolknit_app_data_dir()?.join("output-location.json"))
}

pub(crate) fn read_configured_output_root() -> std::io::Result<Option<String>> {
    let path = output_root_config_path().map_err(std::io::Error::other)?;
    match std::fs::read_to_string(path) {
        Ok(content) => serde_json::from_str::<OutputRootConfig>(&content)
            .map(|config| config.output_root)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn configured_output_root() -> Option<std::path::PathBuf> {
    read_configured_output_root().ok().flatten()
        .and_then(|path| std::path::PathBuf::from(path).canonicalize().ok())
}

#[tauri::command]
pub(crate) fn get_output_root() -> Result<Option<String>, String> {
    Ok(configured_output_root().map(|path| cleanup_display_path(&path)))
}

#[tauri::command]
pub(crate) fn record_tool_failure(
    window: tauri::WebviewWindow, operation: String, outcome: String, codes: Vec<String>,
    action: Option<String>, incident_id: Option<String>, duration_ms: Option<u64>, operation_id: Option<String>,
) {
    let incident = super::incidents::Incident {
        error_id: super::incidents::classify(&operation, &codes),
        incident_id: incident_id.unwrap_or_else(|| format!("tk-legacy-{}-{}", std::process::id(), super::incidents::now_ms())),
        at_ms: super::incidents::now_ms(), version: env!("CARGO_PKG_VERSION").into(),
        platform: std::env::consts::OS.into(), architecture: std::env::consts::ARCH.into(),
        window: window.label().into(), operation, action, outcome, codes, duration_ms,
    };
    if !incident.valid() { return; }
    let capture_id = operation_id.as_deref().filter(|id| matches!(incident.operation.as_str(), "screen_recording" | "quick_screenshot")
        && super::capture_diagnostics::valid(id)).unwrap_or("unavailable");
    log::warn!(target: "toolknit::tools", "error_id={} stage=ipc-failure incident={} operation={} action={} outcome={} duration_ms={:?} codes={} window={} operation_id={capture_id}", incident.error_id,
        incident.incident_id, incident.operation, incident.action.as_deref().unwrap_or("none"),
        incident.outcome, incident.duration_ms, incident.codes.join(","), incident.window);
    let saved = window.app_handle().path().app_log_dir().ok()
        .and_then(|folder| super::incidents::append(&folder, &incident).ok()).is_some();
    if !saved { log::warn!(target: "toolknit::diagnostics", "error_id=TK-CORE-004 stage=incident-store reason=write-unavailable incident={}", incident.incident_id); }
}

#[tauri::command]
pub(crate) fn get_default_output_root() -> Result<String, String> {
    let root = default_output_location().ok_or("Cannot find a default output folder")?;
    std::fs::create_dir_all(&root)
        .map_err(|error| format!("Cannot create default output folder: {}", error))?;
    root.canonicalize()
        .map(|path| cleanup_display_path(&path))
        .map_err(|error| format!("Cannot access default output folder: {}", error))
}

pub(crate) fn default_output_location() -> Option<std::path::PathBuf> {
    dirs::download_dir().or_else(dirs::document_dir).map(|path| path.join("ToolKnit"))
}

#[tauri::command]
pub(crate) fn set_output_root(output_dir: Option<String>) -> Result<(), String> {
    let output_root = match output_dir {
        Some(path) if !path.trim().is_empty() => {
            if path.contains('\0') {
                return Err("Invalid output folder".to_string());
            }
            let canonical = std::path::PathBuf::from(path)
                .canonicalize()
                .map_err(|error| format!("Cannot access output folder: {}", error))?;
            if !canonical.is_dir() {
                return Err("Output location must be a folder".to_string());
            }
            Some(cleanup_display_path(&canonical))
        }
        _ => None,
    };

    let config_path = output_root_config_path()?;
    let parent = config_path.parent().ok_or("Invalid AppData folder")?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("Cannot create settings folder: {}", error))?;
    let content = serde_json::to_vec(&OutputRootConfig { output_root })
        .map_err(|error| format!("Cannot save output location: {}", error))?;
    std::fs::write(config_path, content)
        .map_err(|error| format!("Cannot save output location: {}", error))
}

#[derive(serde::Serialize)]
pub(crate) struct CustomBackgroundAsset {
    pub(crate) path: String,
    pub(crate) media_type: String,
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct LargeFileCandidate {
    pub(crate) id: String,
    pub(crate) path: String,
    pub(crate) name: String,
    pub(crate) extension: String,
    pub(crate) category: String,
    pub(crate) size_bytes: u64,
    pub(crate) modified_at: Option<i64>,
    pub(crate) folder_hint: String,
    pub(crate) risk: String,
    pub(crate) local_reason: String,
}

#[derive(serde::Serialize)]
pub(crate) struct LargeFileScanResult {
    pub(crate) scan_id: String,
    pub(crate) policy_version: String,
    pub(crate) elapsed_ms: u64,
    pub(crate) truncated: bool,
    pub(crate) root_path: String,
    pub(crate) min_size_bytes: u64,
    pub(crate) mode: String,
    pub(crate) scanned_files: u64,
    pub(crate) skipped_dirs: u64,
    pub(crate) protected_dirs: u64,
    pub(crate) protected_files: u64,
    pub(crate) denied_dirs: u64,
    pub(crate) drive_space: Option<CleanupDriveSpace>,
    pub(crate) candidates: Vec<LargeFileCandidate>,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub(crate) struct CleanupDriveSpace {
    pub(crate) drive: String,
    pub(crate) free_bytes: u64,
    pub(crate) total_bytes: u64,
}

#[derive(serde::Serialize)]
pub(crate) struct RecycleBinMoveItem {
    pub(crate) path: String,
    pub(crate) ok: bool,
    pub(crate) error: Option<String>,
}

#[derive(serde::Serialize)]
pub(crate) struct RecycleBinMoveResult {
    pub(crate) requested: usize,
    pub(crate) moved: usize,
    pub(crate) failed: usize,
    pub(crate) freed_bytes: u64,
    pub(crate) items: Vec<RecycleBinMoveItem>,
}
