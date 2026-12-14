//! Read bounded native logs without returning their free-form content.
use std::{
    fs,
    io::{self, Read},
    path::Path,
    time::SystemTime,
};

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_FILES: usize = 5;
const MAX_RECENT: usize = 20;
const MAX_OPERATION_ENTRIES: usize = 120;

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeFinding {
    pub incident_id: Option<String>,
    pub operation_id: Option<String>,
    pub error_id: String,
    pub stage: Option<String>,
    pub codes: Vec<String>,
    pub timestamp: Option<String>,
    pub file: String,
    /// Absolute one-based line number in the named file.
    pub line: usize,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OperationEntry {
    timestamp: Option<String>,
    stage: String,
    outcome: String,
    error_id: Option<String>,
    codes: Vec<String>,
    file: String,
    line: usize,
}

fn log_name(name: &str) -> bool {
    if name == "toolknit-desktop.log" {
        return true;
    }
    if let Some(suffix) = name.strip_prefix("toolknit-desktop.log.") {
        return !suffix.is_empty()
            && suffix.len() <= 6
            && suffix.bytes().all(|b| b.is_ascii_digit());
    }
    name.strip_prefix("toolknit-desktop_")
        .or_else(|| name.strip_prefix("toolknit-desktop-"))
        .and_then(|name| name.strip_suffix(".log"))
        .is_some_and(|suffix| {
            !suffix.is_empty()
                && suffix.len() <= 60
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b'_' | b'.'))
        })
}

fn token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
}

fn field<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    line.split_ascii_whitespace().find_map(|word| {
        let (name, value) = word.split_once('=')?;
        (name == key).then_some(value.trim_end_matches(','))
    })
}

fn identity(value: &str) -> bool {
    let parts: Vec<_> = value.split('-').collect();
    parts.len() == 3
        && parts[0] == "TK"
        && !parts[1].is_empty()
        && parts[1].len() <= 16
        && parts[1].bytes().all(|b| b.is_ascii_uppercase())
        && parts[2].len() == 3
        && parts[2].bytes().all(|b| b.is_ascii_digit())
}

fn timestamp(line: &str) -> Option<String> {
    let prefix = line.get(..22)?;
    let bytes = prefix.as_bytes();
    if bytes[0] != b'['
        || bytes[11] != b']'
        || bytes[12] != b'['
        || bytes[21] != b']'
        || bytes[5] != b'-'
        || bytes[8] != b'-'
        || bytes[15] != b':'
        || bytes[18] != b':'
    {
        return None;
    }
    for index in [1, 2, 3, 4, 6, 7, 9, 10, 13, 14, 16, 17, 19, 20] {
        if !bytes[index].is_ascii_digit() {
            return None;
        }
    }
    let year: u32 = prefix[1..5].parse().ok()?;
    let month: usize = prefix[6..8].parse().ok()?;
    let day: u32 = prefix[9..11].parse().ok()?;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if year == 0
        || !(1..=12).contains(&month)
        || day == 0
        || day > days[month - 1]
        || prefix[13..15].parse::<u32>().ok()? > 23
        || prefix[16..18].parse::<u32>().ok()? > 59
        || prefix[19..21].parse::<u32>().ok()? > 59
    {
        return None;
    }
    Some(format!("{}T{}Z", &prefix[1..11], &prefix[13..21]))
}

fn numeric(value: &str) -> Option<&str> {
    let value = value
        .strip_prefix("Some(")
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(value);
    let digits = value.strip_prefix('-').unwrap_or(value);
    (!digits.is_empty() && digits.len() <= 10 && digits.bytes().all(|b| b.is_ascii_digit()))
        .then_some(value)
}

fn safe_codes(line: &str) -> Vec<String> {
    let mut result = Vec::new();
    for key in [
        "code",
        "reason",
        "cause",
        "hresult",
        "os_error",
        "os_code",
        "os",
        "http",
        "http_status",
        "exit_code",
        "exit",
        "status",
        "sqlite",
        "extended",
        "io_kind",
    ] {
        let Some(value) = field(line, key) else {
            continue;
        };
        let safe = match key {
            "hresult" => (value.len() == 10
                && (value.starts_with("0x") || value.starts_with("0X"))
                && value.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit))
            .then_some(value),
            "os_error" | "os_code" | "os" | "exit_code" | "exit" | "status" | "extended" => {
                numeric(value)
            }
            "http" | "http_status" => numeric(value).and_then(|value| {
                value
                    .parse::<u16>()
                    .ok()
                    .filter(|status| (100..=599).contains(status))
                    .map(|_| value)
            }),
            _ => {
                (token(value) && !matches!(value, "unavailable" | "unclassified")).then_some(value)
            }
        };
        if let Some(value) = safe {
            let code = if key == "code" || key == "reason" {
                value.to_owned()
            } else {
                format!("{key}:{value}")
            };
            if !result.contains(&code) {
                result.push(code);
            }
        }
    }
    result
}

fn parse(line: &str, file: &str, number: usize) -> Option<NativeFinding> {
    let incident_id = field(line, "incident")
        .filter(|id| token(id))
        .map(str::to_owned);
    let lower = line.to_ascii_lowercase();
    let legacy = if lower.contains("0xc00d6d60") {
        Some(("TK-REC-002", "encoder-init", "MF_E_TRANSFORM_TYPE_NOT_SET"))
    } else if lower.contains("webview2") && lower.contains("0x8007139f") {
        Some(("TK-CORE-002", "webview-create", "WEBVIEW_INVALID_STATE"))
    } else if lower.contains("taskbar component did not create its control window in time") {
        Some(("TK-SYS-001", "taskbar-start", "TASKBAR_START_TIMEOUT"))
    } else if lower.contains(
        "could not position the recording toolbar: the underlying handle is not available",
    ) {
        Some((
            "TK-REC-005",
            "toolbar-position",
            "RECORDING_TOOLBAR_HANDLE_UNAVAILABLE",
        ))
    } else if lower.contains("custom background event: resolve-failed") {
        Some((
            "TK-SYS-002",
            "background-resolve",
            "BACKGROUND_RESOLVE_FAILED",
        ))
    } else {
        None
    };
    let explicit = field(line, "error_id").filter(|id| identity(id));
    if explicit.is_none()
        && legacy.is_none()
        && !line.contains("][WARN]")
        && !line.contains("][ERROR]")
    {
        return None;
    }
    let raw_stage = field(line, "stage");
    // Old Word logs put the error code in the stage field.
    let word_stage =
        raw_stage.and_then(|code| super::incidents::word_error_id(code).map(|id| (code, id)));
    let error_id = word_stage
        .map(|(_, id)| id)
        .or(explicit)
        .or_else(|| legacy.map(|item| item.0))
        .unwrap_or("TK-CORE-000")
        .to_owned();
    let stage = raw_stage
        .filter(|value| {
            token(value)
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .or_else(|| word_stage.map(|_| "word-render"))
        .or_else(|| legacy.map(|item| item.1))
        .map(str::to_owned);
    let mut codes = safe_codes(line);
    if let Some((code, _)) = word_stage {
        codes.push(code.to_owned());
    }
    if let Some(values) = field(line, "codes") {
        codes.extend(
            values
                .split(',')
                .filter(|value| token(value))
                .take(20)
                .map(str::to_owned),
        );
    }
    if let Some((_, _, code)) = legacy {
        if !codes.iter().any(|value| value == code) {
            codes.push(code.to_owned());
        }
    }
    if codes.is_empty() {
        codes.push("unclassified".into());
    }
    let operation_id = line
        .split_once("] ")
        .and_then(|(_, body)| field(body, "operation_id"))
        .filter(|id| super::capture_diagnostics::valid(id))
        .map(str::to_owned);
    Some(NativeFinding {
        incident_id,
        operation_id,
        error_id,
        stage,
        codes,
        timestamp: timestamp(line),
        file: file.into(),
        line: number,
    })
}

/// Inspect the five newest ordinary logs. Oversized files return InvalidData
/// so diagnostics cannot silently report a clean scan with missing evidence.
pub(crate) fn recent(folder: &Path, known_incidents: &[String]) -> io::Result<Vec<NativeFinding>> {
    scan(folder, MAX_RECENT, |line, name, index| {
        let finding = parse(line, name, index)?;
        if finding.stage.as_deref() != Some("incident-store")
            && finding
                .incident_id
                .as_ref()
                .is_some_and(|id| known_incidents.contains(id))
        {
            return None;
        }
        Some(finding)
    })
}

pub(crate) fn incident(folder: &Path, id: &str) -> io::Result<(Vec<NativeFinding>, bool)> {
    let (mut entries, skipped_file) =
        scan_logs(folder, MAX_RECENT + 1, true, |line, file, number| {
            let (_, body) = line.split_once("] ")?;
            if !field(body, "incident")?.eq_ignore_ascii_case(id) {
                return None;
            }
            parse(line, file, number)
        })?;
    let partial = skipped_file || entries.len() > MAX_RECENT;
    entries.truncate(MAX_RECENT);
    entries.reverse();
    Ok((entries, partial))
}

pub(crate) fn operation(folder: &Path, id: &str) -> io::Result<(Vec<OperationEntry>, bool)> {
    let mut entries = scan(folder, MAX_OPERATION_ENTRIES + 1, |line, file, number| {
        operation_entry(line, id, file, number)
    })?;
    let truncated = entries.len() > MAX_OPERATION_ENTRIES;
    entries.truncate(MAX_OPERATION_ENTRIES);
    entries.reverse();
    Ok((entries, truncated))
}

fn operation_entry(line: &str, id: &str, file: &str, number: usize) -> Option<OperationEntry> {
    let at = timestamp(line)?;
    // Only read structured log fields after the logger's prefix.
    let (_, body) = line.split_once("] ")?;
    if field(body, "operation_id") != Some(id) {
        return None;
    }
    let stage = field(body, "stage")
        .filter(|value| {
            token(value)
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })?
        .to_owned();
    let error_id = field(body, "error_id")
        .filter(|value| identity(value))
        .map(str::to_owned);
    let outcome = if error_id.is_some() {
        if field(body, "outcome") == Some("warning") {
            "warning"
        } else {
            "failed"
        }
    } else {
        match field(body, "outcome")? {
            "ok" => "ok",
            "started" => "started",
            "cancelled" => "cancelled",
            "skipped" => "skipped",
            _ => return None,
        }
    };
    let mut codes = safe_codes(body);
    if let Some(values) = field(body, "codes") {
        codes.extend(
            values
                .split(',')
                .filter(|value| token(value))
                .take(20)
                .map(str::to_owned),
        );
    }
    Some(OperationEntry {
        timestamp: Some(at),
        stage,
        outcome: outcome.into(),
        error_id,
        codes,
        file: file.into(),
        line: number,
    })
}

fn scan<T>(
    folder: &Path,
    limit: usize,
    parse_entry: impl FnMut(&str, &str, usize) -> Option<T>,
) -> io::Result<Vec<T>> {
    scan_logs(folder, limit, false, parse_entry).map(|(entries, _)| entries)
}

fn scan_logs<T>(
    folder: &Path,
    limit: usize,
    allow_partial: bool,
    mut parse_entry: impl FnMut(&str, &str, usize) -> Option<T>,
) -> io::Result<(Vec<T>, bool)> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !log_name(&name) {
            continue;
        }
        let metadata = entry.metadata()?;
        files.push((
            metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            name,
            entry.path(),
        ));
    }
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let mut result = Vec::new();
    let mut skipped_file = false;
    for (_, name, path) in files.into_iter().take(MAX_FILES) {
        let bytes = match read_log(&path) {
            Ok(bytes) => bytes,
            Err(_) if allow_partial => {
                skipped_file = true;
                continue;
            }
            Err(error) => return Err(error),
        };
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<_> = text.lines().collect();
        for (index, line) in lines.into_iter().enumerate().rev() {
            if let Some(finding) = parse_entry(line, &name, index + 1) {
                result.push(finding);
                if result.len() == limit {
                    return Ok((result, skipped_file));
                }
            }
        }
    }
    Ok((result, skipped_file))
}

fn read_log(path: &Path) -> io::Result<Vec<u8>> {
    let file = fs::File::open(path)?;
    if file.metadata()?.len() > MAX_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "native log exceeds scan limit",
        ));
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "native log exceeds scan limit",
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn directory() -> std::path::PathBuf {
        let path = crate::test_temp_dir().join(format!(
            "native-log-{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn native_log_preserves_safe_fields_and_omits_private_content() {
        let row = parse("[2026-12-03][12:14:06][x][WARN] error_id=TK-REC-002 stage=encoder-init code=captureFailed reason=access-denied hresult=0xC00D6D60 os_error=Some(5) http_status=403 exit_code=-1 path=C:\\private\\secret.png title=秘密", "toolknit-desktop.log", 7).unwrap();
        assert_eq!(row.error_id, "TK-REC-002");
        assert_eq!(row.timestamp.as_deref(), Some("2026-12-03T12:14:06Z"));
        assert_eq!(row.line, 7);
        assert!(row.codes.contains(&"os_error:5".into()));
        let codes = safe_codes("http=Some(503) http_status=Some(403) os_code=Some(32) status=1 sqlite=DatabaseBusy extended=5 cause=timeout");
        for code in [
            "http:503",
            "http_status:403",
            "os_code:32",
            "status:1",
            "sqlite:DatabaseBusy",
            "extended:5",
            "cause:timeout",
        ] {
            assert!(codes.iter().any(|value| value == code), "missing {code}");
        }
        assert!(
            safe_codes("http=Some(999) http_status=Some(0) os_code=Some(secret/file)").is_empty()
        );
        let serialized = serde_json::to_string(&row).unwrap();
        assert!(!serialized.contains("private"));
        assert!(!serialized.contains("secret"));
        assert!(!serialized.contains("秘密"));
        assert_eq!(parse("[x][WARN] error_id=../../private stage=C:\\private code=https://secret reason=secret/private", "toolknit-desktop.log", 1).unwrap().codes, ["unclassified"]);
        assert_eq!(
            parse(
                "[x][WARN] incident=tk-123 error_id=TK-REC-002",
                "toolknit-desktop.log",
                1
            )
            .unwrap()
            .incident_id
            .as_deref(),
            Some("tk-123")
        );
    }

    #[test]
    fn recording_warnings_keep_operation_id_and_severity() {
        let id = "op-0123456789abcdef0123456789abcdef";
        let record = format!("[2026-12-05][08:08:10][recording][WARN] error_id=TK-REC-003 stage=microphone-live operation_id={id} code=microphoneDisconnected outcome=warning");
        assert_eq!(
            parse(&record, "toolknit-desktop.log", 1)
                .unwrap()
                .operation_id
                .as_deref(),
            Some(id)
        );
        let entry = operation_entry(&record, id, "toolknit-desktop.log", 1).unwrap();
        assert_eq!(entry.outcome, "warning");
        assert_eq!(entry.codes, ["microphoneDisconnected"]);
        assert!(
            parse(&record.replace(id, "op-invalid"), "toolknit-desktop.log", 1)
                .unwrap()
                .operation_id
                .is_none()
        );
    }

    #[test]
    fn native_log_recognizes_legacy_signals_and_unknown_warnings() {
        for (line, id) in [
            ("Start encoder (0xC00D6D60)", "TK-REC-002"),
            ("WebView2 failed (0x8007139F)", "TK-CORE-002"),
            (
                "Taskbar component did not create its control window in time",
                "TK-SYS-001",
            ),
            (
                "Could not position the recording toolbar: the underlying handle is not available",
                "TK-REC-005",
            ),
            ("Custom background event: resolve-failed", "TK-SYS-002"),
        ] {
            assert_eq!(parse(line, "toolknit-desktop.log", 1).unwrap().error_id, id);
        }
        let unknown = parse("[x][ERROR] private content", "toolknit-desktop.log", 1).unwrap();
        assert_eq!(unknown.error_id, "TK-CORE-000");
        assert_eq!(unknown.codes, ["unclassified"]);
        assert!(unknown.timestamp.is_none());
        assert!(timestamp("[2026-02-30][12:00:00]").is_none());
        assert!(timestamp("[2026-12-03][24:00:00]").is_none());
    }

    #[test]
    fn native_log_bounds_files_size_rows_and_retains_absolute_line_numbers() {
        let folder = directory();
        for index in 1..=6 {
            let path = folder.join(format!("toolknit-desktop.log.{index}"));
            fs::write(&path, "[x][WARN] old\n").unwrap();
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(index))
                .unwrap();
        }
        let current = folder.join("toolknit-desktop.log");
        fs::write(
            &current,
            (1..=30)
                .map(|index| format!("[x][WARN] error_id=TK-REC-002 stage=stage{index}\n"))
                .collect::<String>(),
        )
        .unwrap();
        fs::write(folder.join("private-title.log"), "[x][WARN] ignored").unwrap();
        let rows = recent(&folder, &[]).unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0].line, 30);
        assert_eq!(rows[19].line, 11);
        fs::write(&current, vec![b'x'; MAX_FILE_BYTES as usize + 1]).unwrap();
        assert_eq!(
            recent(&folder, &[]).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        fs::remove_file(current).unwrap();
        let rows = recent(&folder, &[]).unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0].file, "toolknit-desktop.log.6");
        assert_eq!(rows[4].file, "toolknit-desktop.log.2");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn native_log_reads_damaged_utf8_without_exposing_raw_text() {
        let folder = directory();
        fs::write(
            folder.join("toolknit-desktop.log"),
            b"\xff\xfe\n[x][WARN] damaged \xff private/file\n",
        )
        .unwrap();
        let rows = recent(&folder, &[]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].line, 2);
        assert_eq!(rows[0].codes, ["unclassified"]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn native_log_retains_ipc_fallback_when_structured_write_is_missing() {
        let folder = directory();
        fs::write(folder.join("toolknit-desktop.log"), "[x][WARN] error_id=TK-REC-001 stage=ipc-failure incident=tk-fallback operation=screen_recording codes=screen-recording:capture-failed\n[x][WARN] error_id=TK-CORE-004 stage=incident-store reason=write-unavailable incident=tk-fallback\n").unwrap();
        let rows = recent(&folder, &[]).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows[1]
            .codes
            .contains(&"screen-recording:capture-failed".into()));
        let rows = recent(&folder, &["tk-fallback".into()]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].error_id, "TK-CORE-004");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn operation_report_reaches_rotated_logs_beyond_recent_failures() {
        let folder = directory();
        let id = "op-00000000000000000000000000000001";
        let other = "op-00000000000000000000000000000002";
        let prefix = "[2026-12-05][12:14:06]";
        let archived = "toolknit-desktop_2026-12-05_12-14-06.log";
        let rotated_path = folder.join(archived);
        fs::write(&rotated_path, format!(
            "{prefix}[INFO][toolknit] operation_id={id} event=recording stage=start outcome=started\n\
             {prefix}[WARN][toolknit] operation_id={id} error_id=TK-REC-003 stage=microphone-live code=0x88890004 outcome=warning path=C:/private/notes.txt\n"
        )).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(rotated_path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000))
            .unwrap();
        let current = "toolknit-desktop.log";
        let later = "[2026-12-05][12:15:00]";
        let log = format!("{later}[INFO][toolknit] operation_id={id} event=recording stage=save outcome=ok\n")
            + &format!("{later}[WARN][toolknit] operation_id={other} error_id=TK-REC-001 stage=wrong-operation\n").repeat(MAX_RECENT)
            + &format!("{later}[WARN][toolknit] legacy event without operation id\n");
        fs::write(folder.join(current), log).unwrap();
        let recent = recent(&folder, &[]).unwrap();
        assert_eq!(recent.len(), MAX_RECENT);
        assert!(recent
            .iter()
            .all(|row| row.operation_id.as_deref() != Some(id)));

        let (report, truncated) = operation(&folder, id).unwrap();
        assert!(!truncated);
        assert_eq!(
            report
                .iter()
                .map(|entry| entry.stage.as_str())
                .collect::<Vec<_>>(),
            ["start", "microphone-live", "save"]
        );
        assert_eq!(report[1].codes, ["0x88890004"]);
        assert_eq!((report[1].file.as_str(), report[1].line), (archived, 2));
        assert_eq!((report[2].file.as_str(), report[2].line), (current, 1));
        assert!(!serde_json::to_string(&report).unwrap().contains("private"));
        assert!(operation(&folder, "op-ffffffffffffffffffffffffffffffff")
            .unwrap()
            .0
            .is_empty());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn operation_report_indicates_when_older_entries_are_omitted() {
        let folder = directory();
        let id = "op-00000000000000000000000000000001";
        let row = format!(
            "[2026-12-05][12:14:06][INFO][toolknit] operation_id={id} stage=save outcome=ok\n"
        );
        let path = folder.join("toolknit-desktop.log");
        fs::write(&path, row.repeat(MAX_OPERATION_ENTRIES)).unwrap();
        assert!(!operation(&folder, id).unwrap().1);
        fs::write(&path, row.repeat(MAX_OPERATION_ENTRIES + 1)).unwrap();
        let (entries, truncated) = operation(&folder, id).unwrap();
        assert!(truncated);
        assert_eq!(entries.len(), MAX_OPERATION_ENTRIES);
        assert_eq!(entries.first().unwrap().line, 2);
        assert_eq!(entries.last().unwrap().line, MAX_OPERATION_ENTRIES + 1);
        fs::remove_dir_all(folder).unwrap();
    }
}
