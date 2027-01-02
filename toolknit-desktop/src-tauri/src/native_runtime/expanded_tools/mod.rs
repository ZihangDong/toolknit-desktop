use super::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

mod archives;
mod ghostscript;
mod media;
mod upscale;

static OPERATIONS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
static STAGES: AtomicU64 = AtomicU64::new(1);
fn operations() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    OPERATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExpandedRequest {
    operation: String,
    request_id: String,
    output_dir: String,
    #[serde(default)]
    inputs: Vec<String>,
    #[serde(default)]
    format: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    mode: String,
    quality: Option<f64>,
    target_size: Option<f64>,
    resolution: Option<u32>,
    #[serde(default)]
    text: String,
    #[serde(default)]
    logo: String,
    #[serde(default)]
    position: String,
    opacity: Option<f64>,
    mark_size: Option<u32>,
    #[serde(default)]
    executable: String,
    #[serde(default)]
    voice: String,
    rate: Option<f64>,
    scale: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExpandedResult {
    output_path: String,
    outputs: Vec<String>,
    note: String,
    failures: usize,
}

impl ExpandedResult {
    fn new(paths: Vec<PathBuf>, note: String) -> Self {
        let outputs: Vec<String> = paths
            .iter()
            .map(|path| cleanup_display_path(path))
            .collect();
        Self {
            output_path: outputs.first().cloned().unwrap_or_default(),
            outputs,
            note,
            failures: 0,
        }
    }
}

struct OperationGuard(String);
impl Drop for OperationGuard {
    fn drop(&mut self) {
        if let Ok(mut operations) = operations().lock() {
            operations.remove(&self.0);
        }
    }
}
fn check(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err("Operation cancelled / 已取消处理".into())
    } else {
        Ok(())
    }
}
fn regular(path: &str, size_limit: u64) -> Result<PathBuf, String> {
    let input = Path::new(path);
    let metadata = fs::symlink_metadata(input).map_err(|e| e.to_string())?;
    if !metadata.is_file()
        || archives::is_link(&metadata)
        || metadata.len() == 0
        || metadata.len() > size_limit
    {
        return Err("Invalid or oversized input file / 输入文件无效或过大".into());
    }
    input.canonicalize().map_err(|e| e.to_string())
}
fn stem(input: &Path) -> String {
    let value = input
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("ToolKnit");
    let safe: String = value
        .chars()
        .map(|ch| {
            if ch.is_control() || "<>:\"/\\|?*".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .take(90)
        .collect();
    let safe = safe.trim_end_matches([' ', '.']);
    if safe.is_empty() {
        "ToolKnit".into()
    } else {
        safe.into()
    }
}
struct Stage {
    path: PathBuf,
}
impl Stage {
    fn new(output: &Path) -> Result<Self, String> {
        for _ in 0..100 {
            let path = output.join(format!(
                ".toolknit-expanded-{}-{}",
                std::process::id(),
                STAGES.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.to_string()),
            }
        }
        Err("Cannot create staging directory".into())
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[cfg(windows)]
fn move_output(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS},
    };
    let from: Vec<u16> = source.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<u16> = target.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
    }
    .map_err(|error| {
        if target.symlink_metadata().is_ok() {
            std::io::Error::from(std::io::ErrorKind::AlreadyExists)
        } else {
            std::io::Error::other(error.to_string())
        }
    })
}

#[cfg(not(windows))]
fn move_output(source: &Path, target: &Path) -> std::io::Result<()> {
    if source.is_dir() {
        fs::rename(source, target)
    } else {
        // The source file is removed by the staging directory guard.
        fs::hard_link(source, target)
    }
}

fn publish(temp: &Path, output: &Path, name: &str, extension: &str) -> Result<PathBuf, String> {
    let metadata = fs::symlink_metadata(temp).map_err(|error| error.to_string())?;
    if !metadata.is_file() || archives::is_link(&metadata) || metadata.len() == 0 {
        return Err("Empty or invalid output".into());
    }
    for index in 0..10000 {
        let filename = if index == 0 {
            format!("{name}{extension}")
        } else {
            format!("{name}_{index}{extension}")
        };
        let candidate = output.join(filename);
        match move_output(temp, &candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Cannot allocate an output filename".into())
}

fn copy_bounded(
    mut input: impl Read,
    mut output: impl Write,
    limit: u64,
    cancel: &AtomicBool,
) -> Result<u64, String> {
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut count = 0;
    loop {
        check(cancel)?;
        let length = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if length == 0 {
            break;
        }
        count += length as u64;
        if count > limit {
            return Err("Archive expansion exceeds the size limit".into());
        }
        output
            .write_all(&buffer[..length])
            .map_err(|e| e.to_string())?;
    }
    Ok(count)
}

fn find_program(
    explicit: &str,
    candidates: &[&str],
    locations: Vec<PathBuf>,
) -> Result<PathBuf, String> {
    if !explicit.is_empty() {
        let path = regular(explicit, 512 * 1024 * 1024)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if candidates
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(name))
        {
            return Ok(path);
        }
        return Err("The selected executable has an unexpected filename".into());
    }
    for path in locations.into_iter().chain(
        std::env::var_os("PATH")
            .into_iter()
            .flat_map(|value| std::env::split_paths(&value).collect::<Vec<_>>())
            .flat_map(|dir| candidates.iter().map(move |candidate| dir.join(candidate))),
    ) {
        if path.is_file() {
            if let Ok(path) = path.canonicalize() {
                return Ok(path);
            }
        }
    }
    Err(format!(
        "Required local program is unavailable: {}",
        candidates[0]
    ))
}

fn run(
    command: &mut Command,
    directory: &Path,
    cancel: &AtomicBool,
    accepts_failure: bool,
) -> Result<String, String> {
    let (exit, log) = run_process(command, directory, cancel)?;
    if exit.success() || accepts_failure {
        Ok(log)
    } else {
        Err(process_error(exit, &log))
    }
}

fn run_process(
    command: &mut Command,
    directory: &Path,
    cancel: &AtomicBool,
) -> Result<(ExitStatus, String), String> {
    check(cancel)?;
    let log_path = directory.join("process.log");
    let log = File::create(&log_path).map_err(|error| error.to_string())?;
    let err = log.try_clone().map_err(|error| error.to_string())?;
    command
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let started = Instant::now();
    let exit = loop {
        if cancel.load(Ordering::SeqCst) || started.elapsed() > Duration::from_secs(1800) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Operation cancelled or timed out".into());
        }
        if fs::metadata(&log_path).is_ok_and(|metadata| metadata.len() > 32 * 1024 * 1024) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Process output exceeds limit".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(60)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error.to_string());
            }
        }
    };
    let mut bytes = Vec::new();
    File::open(&log_path)
        .map_err(|error| error.to_string())?
        .take(32 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Process output exceeds limit".into());
    }
    Ok((exit, String::from_utf8_lossy(&bytes).into_owned()))
}

fn process_error(exit: ExitStatus, text: &str) -> String {
    if text.trim().is_empty() {
        format!("Local program failed ({exit}) / 本地程序执行失败")
    } else {
        text
            .chars()
            .rev()
            .take(1200)
            .collect::<String>()
            .chars()
            .rev()
            .collect()
    }
}

fn execute(request: ExpandedRequest, cancel: &AtomicBool) -> Result<ExpandedResult, String> {
    check(cancel)?;
    if request.inputs.len() > 100 {
        return Err("Too many input files".into());
    }
    let output = validate_image_output_dir(&request.output_dir)?;
    if request.inputs.len() > 1
        && matches!(
            request.operation.as_str(),
            "archive-extract"
                | "video-compress"
                | "video-watermark"
                | "pdf-text-outlines"
                | "djvu-to-pdf"
        )
    {
        let mut outputs = Vec::new();
        let mut notes = Vec::new();
        let mut failures = 0;
        for input in &request.inputs {
            if check(cancel).is_err() {
                break;
            }
            let mut item = request.clone();
            item.inputs = vec![input.clone()];
            match execute_one(&item, &output, cancel) {
                Ok(result) => {
                    outputs.extend(result.outputs);
                    if !result.note.is_empty() {
                        notes.push(result.note);
                    }
                }
                Err(error) => {
                    failures += 1;
                    notes.push(format!("{}: {error}", stem(Path::new(input))));
                }
            }
        }
        if outputs.is_empty() {
            check(cancel)?;
            return Err(notes.join("\n"));
        }
        return Ok(ExpandedResult {
            output_path: outputs[0].clone(),
            outputs,
            note: notes.join("\n"),
            failures,
        });
    }
    execute_one(&request, &output, cancel)
}

fn execute_one(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    match request.operation.as_str() {
        "archive-create" => archives::create(request, output, cancel),
        "archive-extract" => archives::extract(request, output, cancel),
        "video-compress" | "video-watermark" => media::video(request, output, cancel),
        "pdf-text-outlines" | "djvu-to-pdf" => media::document(request, output, cancel),
        "speech" => media::speech(request, output, cancel),
        "upscale" => upscale::upscale(request, output, cancel),
        _ => Err("Unknown operation".into()),
    }
}

#[tauri::command]
pub(super) async fn expanded_execute(
    window: tauri::WebviewWindow,
    request: ExpandedRequest,
) -> Result<ExpandedResult, String> {
    if window.label() != "main"
        || request.request_id.len() != 36
        || !request
            .request_id
            .chars()
            .all(|ch| ch == '-' || ch.is_ascii_hexdigit())
    {
        return Err("Invalid request".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut operations = operations().lock().map_err(|_| "Operation unavailable")?;
        if operations.contains_key(&request.request_id) || operations.len() >= 4 {
            return Err("Another operation is running".into());
        }
        operations.insert(request.request_id.clone(), cancel.clone());
    }
    let guard = OperationGuard(request.request_id.clone());
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        execute(request, &cancel)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(super) fn expanded_cancel(
    window: tauri::WebviewWindow,
    request_id: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Invalid request".into());
    }
    if let Some(cancel) = operations()
        .lock()
        .map_err(|_| "Operation unavailable")?
        .get(&request_id)
    {
        cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn expanded_voices() -> Result<Vec<media::Voice>, String> {
    tokio::task::spawn_blocking(media::voices)
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_dir(label: &str) -> PathBuf {
        let path = crate::test_temp_dir().join(format!(
            "expanded-{label}-{}-{}",
            std::process::id(),
            STAGES.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn zip_roundtrip_and_traversal_rejection() {
        let root = fixture_dir("zip");
        let input = root.join("hello.txt");
        fs::write(&input, b"ToolKnit archive").unwrap();
        let output = root.join("output");
        fs::create_dir(&output).unwrap();
        let cancel = AtomicBool::new(false);
        let request = ExpandedRequest {
            operation: "archive-create".into(),
            output_dir: output.to_string_lossy().into_owned(),
            inputs: vec![input.to_string_lossy().into_owned()],
            format: "zip".into(),
            name: "test".into(),
            ..Default::default()
        };
        let made = execute(request, &cancel).unwrap();
        let archive_path = made.output_path.clone();
        let extracted = execute(
            ExpandedRequest {
                operation: "archive-extract".into(),
                output_dir: output.to_string_lossy().into_owned(),
                inputs: made.outputs,
                ..Default::default()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(
            fs::read(PathBuf::from(&extracted.output_path).join("hello.txt")).unwrap(),
            b"ToolKnit archive"
        );
        let bad = root.join("bad.zip");
        let mut writer = zip::ZipWriter::new(File::create(&bad).unwrap());
        writer
            .start_file("../escape.txt", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"escape").unwrap();
        writer.finish().unwrap();
        assert!(execute(
            ExpandedRequest {
                operation: "archive-extract".into(),
                output_dir: output.to_string_lossy().into_owned(),
                inputs: vec![bad.to_string_lossy().into_owned()],
                ..Default::default()
            },
            &cancel
        )
        .is_err());
        assert!(!output.join("escape.txt").exists());
        let reserved = root.join("reserved.zip");
        let mut writer = zip::ZipWriter::new(File::create(&reserved).unwrap());
        writer
            .start_file("COM¹.txt", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"reserved").unwrap();
        writer.finish().unwrap();
        let batch = execute(
            ExpandedRequest {
                operation: "archive-extract".into(),
                output_dir: output.to_string_lossy().into_owned(),
                inputs: vec![archive_path, reserved.to_string_lossy().into_owned()],
                ..Default::default()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(batch.failures, 1);
        assert_eq!(batch.outputs.len(), 1);
        assert!(batch.note.contains("Unsafe archive entry"));
        assert!(PathBuf::from(&batch.output_path)
            .join("hello.txt")
            .is_file());
        assert_ne!(batch.output_path, extracted.output_path);
        assert!(!output.join("reserved-extracted").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "Requires installed 7-Zip, FFmpeg, Windows speech and packaged ONNX runtime"]
    fn native_expanded_tools_actual_files() {
        let root = fixture_dir("native");
        let output = root.join("output");
        fs::create_dir(&output).unwrap();
        let cancel = AtomicBool::new(false);
        let common = ExpandedRequest {
            output_dir: output.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let text = root.join("sample.txt");
        fs::write(&text, b"Archive test").unwrap();
        let made = execute(
            ExpandedRequest {
                operation: "archive-create".into(),
                inputs: vec![text.to_string_lossy().into_owned()],
                format: "7z".into(),
                name: "roundtrip".into(),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        let extracted = execute(
            ExpandedRequest {
                operation: "archive-extract".into(),
                inputs: made.outputs,
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(
            fs::read(PathBuf::from(extracted.output_path).join("sample.txt")).unwrap(),
            b"Archive test"
        );
        let input = root.join("source.png");
        image::RgbaImage::from_pixel(48, 32, image::Rgba([130, 70, 40, 255]))
            .save(&input)
            .unwrap();
        let improved = execute(
            ExpandedRequest {
                operation: "upscale".into(),
                inputs: vec![input.to_string_lossy().into_owned()],
                scale: Some(3),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(
            image::image_dimensions(improved.output_path).unwrap(),
            (144, 96)
        );
        let video = root.join("sample.mp4");
        let mut command = Command::new(get_ffmpeg_path().unwrap());
        command
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=160x120:d=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-y",
            ])
            .arg(&video);
        run(&mut command, &root, &cancel, false).unwrap();
        let compressed = execute(
            ExpandedRequest {
                operation: "video-compress".into(),
                inputs: vec![video.to_string_lossy().into_owned()],
                mode: "quality".into(),
                quality: Some(30.),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert!(fs::metadata(compressed.output_path).unwrap().len() > 0);
        let target = execute(
            ExpandedRequest {
                operation: "video-compress".into(),
                inputs: vec![video.to_string_lossy().into_owned()],
                mode: "size".into(),
                target_size: Some(1.0),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert!(fs::metadata(target.output_path).unwrap().len() <= 1024 * 1024);
        let watermark = execute(
            ExpandedRequest {
                operation: "video-watermark".into(),
                inputs: vec![video.to_string_lossy().into_owned()],
                mode: "logo".into(),
                logo: input.to_string_lossy().into_owned(),
                position: "bottom-right".into(),
                mark_size: Some(24),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert!(fs::metadata(watermark.output_path).unwrap().len() > 0);
        let text_watermark = execute(
            ExpandedRequest {
                operation: "video-watermark".into(),
                inputs: vec![video.to_string_lossy().into_owned()],
                mode: "text".into(),
                text: "ToolKnit 测试".into(),
                position: "center".into(),
                mark_size: Some(24),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert!(fs::metadata(text_watermark.output_path).unwrap().len() > 0);
        let speech = execute(
            ExpandedRequest {
                operation: "speech".into(),
                text: "ToolKnit local speech test.".into(),
                rate: Some(1.),
                ..common.clone()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(&fs::read(speech.output_path).unwrap()[..4], b"RIFF");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[ignore = "Requires local Ghostscript and DjVuLibre executables"]
    fn external_document_tools_actual_files() {
        let root = fixture_dir("external-docs");
        let output = root.join("output");
        fs::create_dir(&output).unwrap();
        let cancel = AtomicBool::new(false);
        let fixtures =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/fixtures/expanded-tools");
        for (operation, fixture, environment) in [
            (
                "pdf-text-outlines",
                "outline-source.pdf",
                "TOOLKNIT_EXPANDED_GS",
            ),
            ("djvu-to-pdf", "sample.djvu", "TOOLKNIT_EXPANDED_DDJVU"),
        ] {
            let request = ExpandedRequest {
                operation: operation.into(),
                output_dir: output.to_string_lossy().into_owned(),
                inputs: vec![fixtures.join(fixture).to_string_lossy().into_owned()],
                executable: std::env::var(environment).unwrap_or_default(),
                ..Default::default()
            };
            let result = execute(request, &cancel).unwrap();
            assert_eq!(&fs::read(&result.output_path).unwrap()[..5], b"%PDF-");
            println!("{operation}: {}", result.output_path);
        }
        // Retain the small output PDFs for independent PDF.js verification.
    }
}
