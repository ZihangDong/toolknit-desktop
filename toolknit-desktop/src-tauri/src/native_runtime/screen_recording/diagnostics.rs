//! Capture diagnostics deliberately exclude paths, source titles and image/text contents.
pub(in crate::native_runtime) fn hresult(error: &str) -> Option<u32> {
    let bytes = error.as_bytes();
    bytes.windows(10).enumerate().find_map(|(offset, value)| {
        if &value[..2] != b"0x" && &value[..2] != b"0X" {
            return None;
        }
        if bytes.get(offset + 10).is_some_and(u8::is_ascii_hexdigit) {
            return None;
        }
        let value = std::str::from_utf8(&value[2..]).ok()?;
        if !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        u32::from_str_radix(value, 16).ok()
    })
}

fn reason(error: &str) -> &'static str {
    let error = error.to_ascii_lowercase();
    if hresult(&error) == Some(0x8007139F) {
        "webview-invalid-state"
    } else if hresult(&error) == Some(0xC00D6D60) {
        "media-transform-type-not-set"
    } else if hresult(&error) == Some(0x88890004) {
        "audio-device-invalidated"
    } else if hresult(&error) == Some(0x80070005) {
        "access-denied"
    } else if matches!(hresult(&error), Some(0x80070050 | 0x800700B7)) {
        "file-exists"
    } else if error.contains("underlying handle is not available") {
        "window-handle-unavailable"
    } else if error.contains("database is locked") || error.contains("database is busy") {
        "database-busy"
    } else if error.contains("permission denied")
        || error.contains("access is denied")
        || error.contains("拒绝访问")
    {
        "access-denied"
    } else if error.contains("no space left")
        || error.contains("disk full")
        || error.contains("磁盘空间不足")
    {
        "disk-full"
    } else if error.contains("timed out") || error.contains("timeout") || error.contains("超时") {
        "timeout"
    } else if error.contains("encoder not found") || error.contains("unknown encoder") {
        "encoder-unavailable"
    } else if error.contains("invalid argument") || error.contains("参数错误") {
        "invalid-argument"
    } else {
        "unclassified"
    }
}

pub(in crate::native_runtime) fn warn(
    id: &'static str,
    stage: &'static str,
    error: impl std::fmt::Display,
) {
    warn_code(id, stage, "unavailable", error);
}

pub(in crate::native_runtime) fn warn_nonblocking(
    id: &'static str,
    stage: &'static str,
    code: &'static str,
    error: impl std::fmt::Display,
) {
    log_problem(id, stage, code, "warning", error);
}

pub(super) fn warn_code(
    id: &'static str,
    stage: &'static str,
    code: &'static str,
    error: impl std::fmt::Display,
) {
    log_problem(id, stage, code, "failed", error);
}

#[cfg(windows)]
pub(super) fn warn_interruption(
    stage: &'static str,
    code: &'static str,
    error: windows::core::Error,
) {
    log_problem("TK-REC-003", stage, code, "warning", error);
}

fn log_problem(
    id: &'static str,
    stage: &'static str,
    code: &'static str,
    outcome: &'static str,
    error: impl std::fmt::Display,
) {
    // Windows and Tauri errors can embed paths or source titles. Extract only the HRESULT.
    let message = error.to_string();
    let reason = reason(&message);
    let operation = crate::native_runtime::core_runtime::capture_diagnostics::current()
        .unwrap_or_else(|| "unavailable".into());
    match hresult(&message) {
        Some(hresult) => log::warn!("error_id={id} stage={stage} operation_id={operation} code={code} reason={reason} hresult=0x{hresult:08X} outcome={outcome}"),
        None => log::warn!("error_id={id} stage={stage} operation_id={operation} code={code} reason={reason} hresult=unavailable outcome={outcome}"),
    }
}

pub(super) fn recording_id(code: &str) -> &'static str {
    match code {
        "audioFailed"
        | "audioInterrupted"
        | "applicationAudioFailed"
        | "systemSoundFailed"
        | "microphoneFailed" => "TK-REC-003",
        "saveFailed" | "invalidPath" | "fileExists" | "diskSpaceFailed" | "lowSpaceStopped"
        | "savedTemporary" => "TK-REC-004",
        "recoveryUnavailable"
        | "recoveryFailed"
        | "recoverySourceUnavailable"
        | "recoveryPartial" => "TK-REC-006",
        "needsFfmpeg"
        | "videoEncoderUnavailable"
        | "nativeEncoderUnavailable"
        | "nativeEncoderStartFailed"
        | "nativeEncoderInterrupted"
        | "exportFailed"
        | "sizeExportFailed"
        | "editFailed"
        | "subtitleFailed"
        | "burnSubtitlesFailed"
        | "trimFailed"
        | "chapterExportFailed" => "TK-REC-002",
        _ => "TK-REC-001",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_diagnostics_extract_only_complete_hresult() {
        assert_eq!(
            hresult("Start encoder: private/file (0xC00D6D60)"),
            Some(0xC00D6D60)
        );
        assert_eq!(hresult("0X8007139f"), Some(0x8007139F));
        for text in [
            "private/file",
            "0x123",
            "0x123456789",
            "0xpassword",
            "路径错误",
        ] {
            assert_eq!(hresult(text), None);
        }
    }

    #[test]
    fn capture_diagnostics_do_not_infer_encoder_from_capture_failure() {
        assert_eq!(recording_id("captureFailed"), "TK-REC-001");
        assert_eq!(recording_id("audioInterrupted"), "TK-REC-003");
        assert_eq!(recording_id("saveFailed"), "TK-REC-004");
    }

    #[test]
    fn capture_diagnostics_classify_safe_reasons_without_private_text() {
        assert_eq!(reason("private/file: Permission denied"), "access-denied");
        assert_eq!(
            reason("the underlying handle is not available"),
            "window-handle-unavailable"
        );
        assert_eq!(reason("private/file: database is locked"), "database-busy");
        assert_eq!(
            reason("WebView2 failed with 0x8007139F"),
            "webview-invalid-state"
        );
        assert_eq!(reason("private/file: 未识别错误"), "unclassified");
    }
}
