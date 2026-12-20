use serde_json::{json, Value};
use std::path::Path;

#[derive(Clone, serde::Serialize)]
struct TaskProgress {
    task_id: String,
    #[serde(flatten)]
    progress: super::ConvertProgress,
}

pub(super) fn emit_progress(
    app: &tauri::AppHandle,
    task_id: Option<&str>,
    progress: super::ConvertProgress,
) -> tauri::Result<()> {
    use tauri::Emitter;
    app.emit("convert-progress", progress.clone())?;
    if let Some(id) = task_id.filter(|id| !id.is_empty() && id.len() <= 100) {
        app.emit(
            "convert-task-progress",
            TaskProgress {
                task_id: id.into(),
                progress,
            },
        )?;
    }
    Ok(())
}

fn stamp(path: &str) -> Option<String> {
    if path.len() > 4096 || path.contains('\0') || !Path::new(path).is_absolute() {
        return None;
    }
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & (0x400 | 0x1000) != 0 {
            return None;
        }
    }
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let created = meta
        .created()
        .ok()
        .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    Some(format!("{}:{modified}:{created}", meta.len()))
}

#[tauri::command]
pub(crate) async fn inspect_conversion_sources(
    window: tauri::WebviewWindow,
    input_paths: Vec<String>,
) -> Result<Vec<Value>, String> {
    if window.label() != "main" || input_paths.is_empty() || input_paths.len() > 100 {
        return Err("batch-history:invalid-request".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        input_paths
            .into_iter()
            .map(|path| {
                let value = stamp(&path);
                json!({"inputPath":path,"stamp":value})
            })
            .collect()
    })
    .await
    .map_err(|_| "batch-history:inspect-failed".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_probe_detects_changed_and_missing_sources_without_reading_contents() {
        let folder = crate::test_temp_dir().join(format!("batch-history-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("source.txt");
        std::fs::write(&file, b"first").unwrap();
        let before = stamp(file.to_str().unwrap()).unwrap();
        std::fs::write(&file, b"changed file").unwrap();
        assert_ne!(stamp(file.to_str().unwrap()).unwrap(), before);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(stamp(file.to_str().unwrap()), None);
        assert_eq!(stamp("relative.txt"), None);
        assert_eq!(stamp(folder.to_str().unwrap()), None);
        std::fs::remove_dir(&folder).unwrap();
    }
}
