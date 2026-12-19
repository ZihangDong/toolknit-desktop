use super::native_log;
use std::{cell::RefCell, future::Future, path::PathBuf};
use tauri::{Manager, WebviewWindow};

tokio::task_local! { static ASYNC_OPERATION: String; }
thread_local! { static WORKER_OPERATION: RefCell<Option<String>> = const { RefCell::new(None) }; }

pub(in crate::native_runtime) fn valid(id: &str) -> bool {
    let Some(value) = id.strip_prefix("op-") else {
        return false;
    };
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(in crate::native_runtime) fn operation(candidate: Option<&str>) -> Option<String> {
    if let Some(id) = candidate.filter(|id| valid(id)) {
        return Some(id.to_owned());
    }
    let mut bytes = [0; 16];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(format!("op-{}", hex::encode(bytes)))
}

pub(in crate::native_runtime) fn current() -> Option<String> {
    WORKER_OPERATION
        .with(|value| value.borrow().clone())
        .or_else(|| ASYNC_OPERATION.try_with(Clone::clone).ok())
}

pub(in crate::native_runtime) async fn scope<T>(
    id: Option<String>,
    work: impl Future<Output = T>,
) -> T {
    match id {
        Some(id) => ASYNC_OPERATION.scope(id, work).await,
        None => work.await,
    }
}

pub(in crate::native_runtime) fn worker<T>(id: Option<String>, work: impl FnOnce() -> T) -> T {
    struct Restore(Option<String>);
    impl Drop for Restore {
        fn drop(&mut self) {
            WORKER_OPERATION.with(|value| value.replace(self.0.take()));
        }
    }
    let _restore = Restore(WORKER_OPERATION.with(|value| value.replace(id)));
    work()
}

pub(in crate::native_runtime) fn stage(
    kind: &'static str,
    stage: &'static str,
    outcome: &'static str,
) {
    if let Some(id) = current() {
        log::info!("operation_id={id} event={kind} stage={stage} outcome={outcome}");
    }
}

pub(in crate::native_runtime) fn failure(id: &'static str, stage: &'static str, code: &str) {
    problem(id, stage, code, "failed");
}

pub(in crate::native_runtime) fn warning(
    id: &'static str,
    stage: &'static str,
    code: &'static str,
) {
    problem(id, stage, code, "warning");
}

fn problem(id: &'static str, stage: &'static str, code: &str, outcome: &'static str) {
    let operation = current().unwrap_or_else(|| "unavailable".into());
    let code = if code.len() <= 80
        && !code.is_empty()
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'-' | b'_'))
    {
        code
    } else {
        "unclassified"
    };
    log::warn!(
        "error_id={id} stage={stage} operation_id={operation} code={code} outcome={outcome}"
    );
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::native_runtime) struct Check {
    pub key: &'static str,
    pub error: Option<&'static str>,
    pub blocking: bool,
}

pub(in crate::native_runtime) fn check(
    kind: &'static str,
    key: &'static str,
    error_id: &'static str,
    result: Result<(), &'static str>,
    blocking: bool,
) -> Check {
    match result {
        Ok(()) => stage(kind, key, "ok"),
        Err(code) => failure(error_id, key, code),
    }
    Check {
        key,
        error: result.err(),
        blocking,
    }
}

#[cfg(windows)]
pub(in crate::native_runtime) fn markers() -> Result<PathBuf, String> {
    let dir = crate::native_runtime::toolknit_app_data_dir()?.join("recording-interruptions");
    std::fs::create_dir_all(&dir).map_err(|_| "capture:journal-unavailable".to_owned())?;
    Ok(dir)
}

#[cfg(windows)]
pub(in crate::native_runtime) fn pending() -> Vec<String> {
    let Ok(files) = markers()
        .and_then(|dir| std::fs::read_dir(dir).map_err(|_| "capture:journal-unavailable".into()))
    else {
        return Vec::new();
    };
    let mut found: Vec<_> = files
        .flatten()
        .filter_map(|file| {
            let id = file.file_name().into_string().ok()?;
            if !valid(&id) || !file.file_type().ok()?.is_file() {
                return None;
            }
            Some((file.metadata().ok()?.modified().ok()?, id))
        })
        .collect();
    found.sort_unstable_by(|a, b| b.cmp(a));
    found.into_iter().take(20).map(|(_, id)| id).collect()
}

#[cfg(windows)]
pub(in crate::native_runtime) struct Interruption(PathBuf);

#[cfg(windows)]
impl Interruption {
    pub fn begin() -> Option<Self> {
        let id = current()?;
        let result = (|| {
            let path = markers()?.join(id);
            let file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|_| "capture:journal-unavailable")?;
            let marker = Self(path);
            file.sync_all().map_err(|_| "capture:journal-unavailable")?;
            Ok::<_, String>(marker)
        })();
        result
            .inspect_err(|code| failure("TK-REC-006", "interruption-journal", code))
            .ok()
    }
}

#[cfg(windows)]
impl Drop for Interruption {
    fn drop(&mut self) {
        if std::fs::remove_file(&self.0).is_err() {
            failure("TK-REC-006", "interruption-cleanup", "remove-failed");
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    schema_version: u8,
    operation_id: String,
    app_version: String,
    platform: &'static str,
    architecture: &'static str,
    entries: Vec<native_log::OperationEntry>,
    truncated: bool,
}

#[tauri::command]
pub(crate) async fn capture_operation_report(
    window: WebviewWindow,
    operation_id: String,
) -> Result<serde_json::Value, &'static str> {
    let label = window.label();
    if !(label == "main"
        || label == "screen-recording-toolbar"
        || label == "screenshot-capture"
        || label.starts_with("screenshot-viewer-"))
        || !valid(&operation_id)
    {
        return Err("capture:invalid-operation");
    }
    let version = window.app_handle().package_info().version.to_string();
    let folder = window
        .app_handle()
        .path()
        .app_log_dir()
        .map_err(|_| "capture:report-unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (entries, truncated) = native_log::operation(&folder, &operation_id)
            .map_err(|_| "capture:report-unavailable")?;
        serde_json::to_value(Report {
            schema_version: 1,
            operation_id,
            app_version: version,
            platform: std::env::consts::OS,
            architecture: std::env::consts::ARCH,
            entries,
            truncated,
        })
        .map_err(|_| "capture:report-unavailable")
    })
    .await
    .map_err(|_| "capture:report-unavailable")?
}
