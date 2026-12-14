pub(super) fn warn(id: &'static str, stage: &'static str, error: impl std::fmt::Display) {
    super::super::screen_recording::diagnostics::warn(id, stage, error);
}

pub(in crate::native_runtime) fn notify_main(app: &tauri::AppHandle, id: Option<&str>, code: &str) {
    use tauri::Emitter;
    if let Some(id) = id {
        let _ = app.emit_to(
            "main",
            "screenshot-operation-failed",
            serde_json::json!({
                "operationId": id,
                "error": code,
            }),
        );
    }
}

pub(in crate::native_runtime) fn record_ocr_result(
    app: &tauri::AppHandle,
    result: Result<(), &str>,
) {
    use super::operation;
    let Some(id) = operation::current() else {
        return;
    };
    match result {
        Ok(()) => operation::stage("screenshot", "ocr-recognize", "ok"),
        Err("ocr:cancelled" | "screenshot:expired") => {
            operation::stage("screenshot", "ocr-recognize", "cancelled");
        }
        Err("ocr:busy") => operation::stage("screenshot", "ocr-recognize", "skipped"),
        Err(code) => {
            operation::failure("TK-SHOT-004", "ocr-recognize", code);
            notify_main(app, Some(&id), code);
        }
    }
}
