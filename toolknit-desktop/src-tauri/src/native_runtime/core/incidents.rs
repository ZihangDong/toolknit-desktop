use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_RECENT: usize = 20;
static FILE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Incident {
    pub incident_id: String,
    #[serde(default = "unknown_error_id")]
    pub error_id: String,
    pub at_ms: u64,
    pub version: String,
    pub platform: String,
    pub architecture: String,
    pub window: String,
    pub operation: String,
    pub action: Option<String>,
    pub outcome: String,
    pub codes: Vec<String>,
    pub duration_ms: Option<u64>,
}

fn unknown_error_id() -> String {
    "TK-CORE-000".into()
}

pub(crate) fn word_error_id(code: &str) -> Option<&'static str> {
    use std::{collections::HashMap, sync::OnceLock};

    #[derive(serde::Deserialize)]
    struct Category {
        codes: Vec<String>,
    }

    static IDS: OnceLock<HashMap<String, String>> = OnceLock::new();
    let code = code.strip_prefix("word-render:")?;
    IDS.get_or_init(|| {
        let categories: HashMap<String, Category> = serde_json::from_str(include_str!(
            "../../../../src/platform/word-diagnostic-categories.json"
        ))
        .expect("valid Word diagnostic categories");
        categories
            .into_iter()
            .flat_map(|(id, category)| {
                category
                    .codes
                    .into_iter()
                    .map(move |code| (code, id.clone()))
            })
            .collect()
    })
    .get(code)
    .map(String::as_str)
}

pub(crate) fn pdf_error_id(code: &str) -> Option<&'static str> {
    use std::{collections::HashMap, sync::OnceLock};

    #[derive(serde::Deserialize)]
    struct Category {
        codes: Vec<String>,
    }

    static IDS: OnceLock<HashMap<String, String>> = OnceLock::new();
    IDS.get_or_init(|| {
        let categories: HashMap<String, Category> = serde_json::from_str(include_str!(
            "../../../../src/platform/pdf-diagnostic-categories.json"
        ))
        .expect("valid PDF diagnostic categories");
        categories
            .into_iter()
            .flat_map(|(id, category)| {
                category
                    .codes
                    .into_iter()
                    .map(move |code| (code, id.clone()))
            })
            .collect()
    })
    .get(code.strip_prefix("code:").unwrap_or(code))
    .map(String::as_str)
}

pub(crate) fn classify(operation: &str, codes: &[String]) -> String {
    if let Some(code) = codes.iter().find(|code| {
        let parts: Vec<_> = code.split('-').collect();
        !matches!(code.as_str(), "TK-OFFICE-000" | "TK-PDF-000")
            && parts.len() == 3
            && parts[0] == "TK"
            && !parts[1].is_empty()
            && parts[1].bytes().all(|byte| byte.is_ascii_uppercase())
            && parts[2].len() == 3
            && parts[2].bytes().all(|byte| byte.is_ascii_digit())
    }) {
        return code.clone();
    }
    if let Some(id) = codes.iter().find_map(|code| word_error_id(code)) {
        return id.to_owned();
    }
    if let Some(id) = codes.iter().find_map(|code| pdf_error_id(code)) {
        return id.to_owned();
    }
    if codes.iter().any(|code| code == "TK-OFFICE-000") {
        return "TK-OFFICE-000".into();
    }
    if codes.iter().any(|code| code == "TK-PDF-000") {
        return "TK-PDF-000".into();
    }
    let code = codes.join(" ");
    let context = format!("{operation} {code}");
    let has = |words: &[&str]| words.iter().any(|word| context.contains(word));
    let id = if has(&["MF_E_TRANSFORM_TYPE_NOT_SET"]) {
        "TK-REC-002"
    } else if has(&["WEBVIEW_INVALID_STATE"]) {
        "TK-CORE-002"
    } else if has(&["TASKBAR_START_TIMEOUT"]) {
        "TK-SYS-001"
    } else if has(&["RECORDING_TOOLBAR_HANDLE_UNAVAILABLE"]) {
        "TK-REC-005"
    } else if has(&["BACKGROUND_RESOLVE_FAILED"]) {
        "TK-SYS-002"
    } else if has(&["ffmpeg", "dependency", "download"]) {
        "TK-DEP-000"
    } else if has(&[
        "screen-recording:audio-",
        "screen-recording:application-audio",
        "screen-recording:system-sound",
        "screen-recording:microphone",
    ]) {
        "TK-REC-003"
    } else if has(&["screen-recording:history", "screen-recording:profiles"]) {
        "TK-REC-007"
    } else if has(&[
        "screen-recording:save",
        "screen-recording:file-exists",
        "screen-recording:disk-space-failed",
        "screen-recording:invalid-path",
        "screen-recording:low-space",
        "screen-recording:invalid-video-output",
    ]) {
        "TK-REC-004"
    } else if has(&["screen-recording:recovery"]) {
        "TK-REC-006"
    } else if has(&["screen-recording:camera"]) {
        "TK-REC-008"
    } else if has(&[
        "screen-recording:native-encoder",
        "screen-recording:video-encoder",
        "screen-recording:export",
        "screen-recording:size-export",
        "screen-recording:edit",
        "screen-recording:subtitle",
        "screen-recording:burn-subtitles",
        "screen-recording:trim",
        "screen-recording:chapter-export",
    ]) {
        "TK-REC-002"
    } else if operation.contains("screen_recording") {
        "TK-REC-001"
    } else if has(&["screenshot:window", "screenshot:viewer"]) {
        "TK-SHOT-002"
    } else if has(&["screenshot:ocr"]) {
        "TK-SHOT-004"
    } else if has(&["screenshot:clipboard"]) {
        "TK-SHOT-005"
    } else if has(&["screenshot:save", "screenshot:write", "screenshot:output"]) {
        "TK-SHOT-003"
    } else if has(&["screenshot"]) {
        "TK-SHOT-001"
    } else if ["ai_", "completion"]
        .iter()
        .any(|word| operation.contains(word))
    {
        "TK-AI-000"
    } else if operation.contains("local_translation") {
        "TK-TRANSLATE-000"
    } else if ["transcri", "recognition"]
        .iter()
        .any(|word| operation.contains(word))
    {
        "TK-TRANS-000"
    } else if operation.contains("ocr") {
        "TK-OCR-000"
    } else if has(&[
        "word-render",
        "office",
        "uno",
        "word_to_pdf",
        "ppt",
        "excel_to_pdf",
    ]) {
        "TK-OFFICE-000"
    } else if ["audio", "video", "transcri", "media"]
        .iter()
        .any(|word| operation.contains(word))
    {
        "TK-MEDIA-000"
    } else if operation.contains("pdf") {
        "TK-PDF-000"
    } else if ["image", "ocr"].iter().any(|word| operation.contains(word)) {
        "TK-IMAGE-000"
    } else if ["file", "directory", "output"]
        .iter()
        .any(|word| operation.contains(word))
    {
        "TK-FILE-000"
    } else {
        "TK-CORE-000"
    };
    id.into()
}

pub(crate) fn token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':'))
}

pub(crate) fn lookup_id(value: &str) -> bool {
    let Some(suffix) = value.strip_prefix("tk-") else {
        return false;
    };
    if let Some(legacy) = suffix.strip_prefix("legacy-") {
        return legacy.split_once('-').is_some_and(|(process, time)| {
            [(process, 10), (time, 20)]
                .into_iter()
                .all(|(part, limit)| {
                    !part.is_empty()
                        && part.len() <= limit
                        && part.bytes().all(|byte| byte.is_ascii_digit())
                })
        });
    }
    suffix.len() == 36
        && suffix.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
}

impl Incident {
    pub(crate) fn valid(&self) -> bool {
        token(&self.incident_id)
            && token(&self.error_id)
            && token(&self.operation)
            && token(&self.window)
            && self.action.as_deref().is_none_or(token)
            && matches!(
                self.outcome.as_str(),
                "rejected" | "batch-failed" | "state-failed"
            )
            && !self.codes.is_empty()
            && self.codes.len() <= 20
            && self.codes.iter().all(|code| token(code))
            && self
                .duration_ms
                .is_none_or(|value| value <= 7 * 24 * 60 * 60 * 1000)
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn append(folder: &Path, incident: &Incident) -> std::io::Result<()> {
    if !incident.valid() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid incident",
        ));
    }
    let _guard = FILE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    fs::create_dir_all(folder)?;
    let current = folder.join("incidents.jsonl");
    let mut bytes = serde_json::to_vec(incident)?;
    // Isolate the next event even if a previous process died mid-record.
    bytes.insert(0, b'\n');
    bytes.push(b'\n');
    if fs::metadata(&current).is_ok_and(|meta| meta.len() + bytes.len() as u64 > MAX_BYTES) {
        let previous = folder.join("incidents.previous.jsonl");
        match fs::remove_file(&previous) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        fs::rename(&current, previous)?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(current)?;
    file.write_all(&bytes)?;
    file.flush()
}

fn read_tail(file: &Path) -> std::io::Result<Vec<Incident>> {
    let mut file = match fs::File::open(file) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let start = file.metadata()?.len().saturating_sub(MAX_BYTES);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES).read_to_end(&mut bytes)?;
    let lines = String::from_utf8_lossy(&bytes);
    Ok(lines
        .lines()
        .skip(usize::from(start > 0))
        .filter_map(|line| {
            serde_json::from_str::<Incident>(line)
                .ok()
                .filter(Incident::valid)
        })
        .collect())
}

pub(crate) fn recent(folder: &Path) -> std::io::Result<Vec<Incident>> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let mut rows = read_tail(&folder.join("incidents.previous.jsonl"))?;
    rows.extend(read_tail(&folder.join("incidents.jsonl"))?);
    rows.sort_by(|left, right| right.at_ms.cmp(&left.at_ms));
    rows.truncate(MAX_RECENT);
    Ok(rows)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocatedIncident {
    pub(crate) at_ms: u64,
    pub(crate) error_id: String,
    pub(crate) window: String,
    pub(crate) operation: String,
    pub(crate) action: Option<String>,
    pub(crate) outcome: String,
    pub(crate) codes: Vec<String>,
    pub(crate) duration_ms: Option<u64>,
    pub(crate) file: &'static str,
    pub(crate) line: usize,
}

pub(crate) fn lookup(folder: &Path, id: &str) -> (Option<LocatedIncident>, bool) {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let mut partial = false;
    for name in ["incidents.jsonl", "incidents.previous.jsonl"] {
        let result = (|| {
            let path = folder.join(name);
            if !fs::symlink_metadata(&path)?.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "expected a regular incident log",
                ));
            }
            let file = fs::File::open(path)?;
            let mut bytes = Vec::new();
            file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "incident log exceeds scan limit",
                ));
            }
            let lines = String::from_utf8_lossy(&bytes);
            let lines: Vec<_> = lines.lines().collect();
            Ok(lines
                .into_iter()
                .enumerate()
                .rev()
                .find_map(|(index, line)| {
                    let row = serde_json::from_str::<Incident>(line).ok()?;
                    (row.incident_id.eq_ignore_ascii_case(id) && row.valid())
                        .then_some((index + 1, row))
                }))
        })();
        match result {
            Ok(Some((line, row))) => {
                return (
                    Some(LocatedIncident {
                        at_ms: row.at_ms,
                        error_id: row.error_id,
                        window: row.window,
                        operation: row.operation,
                        action: row.action,
                        outcome: row.outcome,
                        codes: row.codes,
                        duration_ms: row.duration_ms,
                        file: name,
                        line,
                    }),
                    partial,
                )
            }
            Ok(None) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => partial = true,
        }
    }
    (None, partial)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(index: u64) -> Incident {
        Incident {
            incident_id: format!("tk-test-{index}"),
            error_id: "TK-REC-001".into(),
            at_ms: index,
            version: "3.4.0".into(),
            platform: "windows".into(),
            architecture: "x86_64".into(),
            window: "main".into(),
            operation: "screen_recording".into(),
            action: Some("start".into()),
            outcome: "rejected".into(),
            codes: vec!["screen-recording:capture-failed".into()],
            duration_ms: Some(50),
        }
    }

    fn directory(name: &str) -> std::path::PathBuf {
        let path = crate::test_temp_dir().join(format!(
            "incidents-{name}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn preserves_identity_and_reads_newest_twenty_across_rotation() {
        let path = directory("rotate");
        for index in 0..24 {
            append(&path, &sample(index)).unwrap();
        }
        fs::rename(
            path.join("incidents.jsonl"),
            path.join("incidents.previous.jsonl"),
        )
        .unwrap();
        append(&path, &sample(25)).unwrap();
        let rows = recent(&path).unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0].incident_id, "tk-test-25");
        assert_eq!(rows[0].action.as_deref(), Some("start"));
        assert_eq!(rows[19].at_ms, 5);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn rejects_private_fields_and_handles_damaged_trailing_records() {
        let path = directory("validation");
        let mut incident = sample(1);
        incident.codes = vec!["C:/private/document.mp4".into()];
        assert!(append(&path, &incident).is_err());
        assert!(!path.join("incidents.jsonl").exists());
        append(&path, &sample(2)).unwrap();
        OpenOptions::new()
            .append(true)
            .open(path.join("incidents.jsonl"))
            .unwrap()
            .write_all(b"{broken")
            .unwrap();
        append(&path, &sample(3)).unwrap();
        assert_eq!(recent(&path).unwrap().len(), 2);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn bounds_file_size_and_keeps_the_previous_file() {
        let path = directory("size");
        fs::write(path.join("incidents.jsonl"), vec![b' '; MAX_BYTES as usize]).unwrap();
        append(&path, &sample(1)).unwrap();
        assert!(path.join("incidents.previous.jsonl").exists());
        assert!(fs::metadata(path.join("incidents.jsonl")).unwrap().len() < MAX_BYTES);
        assert_eq!(recent(&path).unwrap()[0].incident_id, "tk-test-1");
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn classifies_families_and_preserves_explicit_error_types() {
        for (operation, code, expected) in [
            (
                "screen_recording",
                "screen-recording:capture-failed",
                "TK-REC-001",
            ),
            (
                "screen_recording",
                "screen-recording:history-file-unavailable",
                "TK-REC-007",
            ),
            (
                "quick_screenshot",
                "screenshot:window-failed",
                "TK-SHOT-002",
            ),
            (
                "convert_word_to_pdf",
                "word-render:uno-unavailable",
                "TK-OFFICE-002",
            ),
            ("frontend", "TK-FRONTEND-003", "TK-FRONTEND-003"),
            ("ai_provider", "ai-provider:http_error:401", "TK-AI-000"),
        ] {
            assert_eq!(classify(operation, &[code.into()]), expected);
        }
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../../scripts/fixtures/diagnostic-categories.json"
        ))
        .unwrap();
        for case in cases {
            // Native findings already carry an error ID and only exercise advice selection.
            if case["native"].as_bool() == Some(true) {
                continue;
            }
            let codes: Vec<String> = serde_json::from_value(case["codes"].clone()).unwrap();
            assert_eq!(
                classify(case["operation"].as_str().unwrap(), &codes),
                case["errorId"].as_str().unwrap()
            );
        }
    }
}
