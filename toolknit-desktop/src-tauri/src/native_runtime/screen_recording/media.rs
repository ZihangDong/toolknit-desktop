use super::{
    format::{Container, VideoOutput},
    history::{self, Chapter},
    windows_capture, AudioOptions,
};
use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

static FILE_OPERATION: Mutex<()> = Mutex::new(());

fn report(code: &'static str, error: impl std::fmt::Display) -> &'static str {
    log::warn!("Screen recording {code}: {error}");
    code
}

fn ffmpeg() -> Result<Command, &'static str> {
    let path = crate::native_runtime::dependencies_runtime::get_ffmpeg_path()
        .map_err(|error| report("needsFfmpeg", error))?;
    let mut command = Command::new(path);
    command.creation_flags(0x0800_0000).args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
    ]);
    Ok(command)
}

pub(super) fn require_ffmpeg() -> Result<(), &'static str> {
    ffmpeg().map(|_| ())
}

pub(super) fn default_video_path(name: &str) -> Result<PathBuf, &'static str> {
    let path = Path::new(name);
    if path.file_name().and_then(|value| value.to_str()) != Some(name)
        || name.contains(':')
        || !Container::known_path(path)
    {
        return Err("invalidPath");
    }
    let root = match crate::native_runtime::core_runtime::configured_output_root() {
        Some(root) => root,
        None => PathBuf::from(
            crate::native_runtime::core_runtime::get_default_output_root()
                .map_err(|error| report("saveFailed", error))?,
        ),
    };
    let directory = root.join("Videos");
    fs::create_dir_all(&directory).map_err(|error| report("saveFailed", error))?;
    let first = directory.join(name);
    if !first.exists() {
        return Ok(first);
    }
    let mut token = [0u8; 4];
    getrandom::getrandom(&mut token).map_err(|error| report("saveFailed", error))?;
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or("invalidPath")?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .ok_or("invalidPath")?;
    Ok(directory.join(format!("{stem}-{}.{extension}", hex::encode(token))))
}

fn require_encoder(output: VideoOutput, encode: bool) -> Result<(), &'static str> {
    let encoder = output.video_args(encode)[1];
    let opus = output.audio_codec() == "libopus";
    if encoder == "copy" && !opus {
        return require_ffmpeg();
    }
    let list = ffmpeg()?
        .arg("-encoders")
        .output()
        .map_err(|error| report("videoEncoderUnavailable", error))?;
    let stdout = String::from_utf8_lossy(&list.stdout);
    let has_encoder = |encoder| {
        stdout
            .lines()
            .any(|line| line.split_whitespace().nth(1) == Some(encoder))
    };
    if !list.status.success()
        || (encoder != "copy" && !has_encoder(encoder))
        || (opus && !has_encoder("libopus"))
    {
        return Err("videoEncoderUnavailable");
    }
    Ok(())
}

pub(super) fn duration(input: &Path) -> Option<u64> {
    let output = ffmpeg()
        .ok()?
        .args(["-loglevel", "info", "-i"])
        .arg(input)
        .output()
        .ok()?;
    let diagnostics = String::from_utf8_lossy(&output.stderr);
    parse_duration(&diagnostics)
}

fn parse_duration(diagnostics: &str) -> Option<u64> {
    let time = diagnostics
        .lines()
        .find_map(|line| line.trim_start().strip_prefix("Duration: "))?
        .split(',')
        .next()?;
    let mut parts = time.split(':').map(str::parse::<f64>);
    let seconds = parts.next()?.ok()? * 3600.0 + parts.next()?.ok()? * 60.0 + parts.next()?.ok()?;
    Some((seconds * 1000.0).round() as u64)
}

fn run(command: &mut Command, error: &'static str) -> Result<(), &'static str> {
    let output = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .output()
        .map_err(|cause| report(error, cause))?;
    if !output.status.success() {
        return Err(report(error, String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SizePlan {
    estimated_bytes: u64,
    duration_ms: u64,
    max_height: u32,
    video_kbps: u64,
    audio_kbps: u64,
    quality: &'static str,
}

pub(super) fn plan_size(input: &Path, target_mb: u32) -> Result<SizePlan, &'static str> {
    if !(1..=100_000).contains(&target_mb) {
        return Err("invalidTargetSize");
    }
    let target = u64::from(target_mb) * 1_000_000;
    let probe = ffmpeg()?
        .args(["-loglevel", "info", "-i"])
        .arg(input)
        .output()
        .map_err(|error| report("sizeExportFailed", error))?;
    let info = String::from_utf8_lossy(&probe.stderr);
    let duration_ms = parse_duration(&info)
        .filter(|value| *value > 0)
        .ok_or("sizeExportFailed")?;
    let audio_tracks = info
        .lines()
        .filter(|line| line.trim_start().starts_with("Stream #0:") && line.contains(": Audio:"))
        .count() as u64;
    let bytes = fs::metadata(input)
        .map_err(|error| report("sizeExportFailed", error))?
        .len();
    if bytes <= target
        && input
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
    {
        return Ok(SizePlan {
            estimated_bytes: bytes,
            duration_ms,
            max_height: 0,
            video_kbps: 0,
            audio_kbps: 0,
            quality: "targetQualityOriginal",
        });
    }
    // Reserve space for the MP4 index and variability in per-track AAC encoding.
    let budget_kbps = target * 8 * 96 / 100 / duration_ms;
    let audio_kbps = if budget_kbps < 750 { 48 } else { 96 };
    let video_kbps = budget_kbps
        .saturating_sub(audio_tracks * audio_kbps)
        .min(16_000);
    let (max_height, quality) = match video_kbps {
        0..=63 => return Err("targetSizeTooSmall"),
        64..=179 => (240, "targetQualityVeryLow"),
        180..=449 => (360, "targetQualityLow"),
        450..=999 => (480, "targetQualityReduced"),
        1_000..=2_499 => (720, "targetQualityStandard"),
        _ => (1080, "targetQualityHigh"),
    };
    Ok(SizePlan {
        estimated_bytes: ((video_kbps + audio_tracks * audio_kbps) * duration_ms / 8 * 102 / 100)
            .min(target),
        duration_ms,
        max_height,
        video_kbps,
        audio_kbps,
        quality,
    })
}

struct PassLog(PathBuf);

impl Drop for PassLog {
    fn drop(&mut self) {
        for suffix in [
            "-0.log",
            "-0.log.mbtree",
            "-0.log.temp",
            "-0.log.mbtree.temp",
        ] {
            let mut name = self.0.as_os_str().to_owned();
            name.push(suffix);
            let _ = fs::remove_file(name);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SizeExport {
    pub(super) path: PathBuf,
    bytes: u64,
    pub(super) duration_ms: u64,
    warning: Option<&'static str>,
}

pub(super) fn export_size(
    input: &Path,
    path: &str,
    target_mb: u32,
) -> Result<SizeExport, &'static str> {
    let target = windows_capture::destination(path)?;
    if !VideoOutput::default().matches_path(&target) {
        return Err("invalidVideoOutput");
    }
    let plan = plan_size(input, target_mb)?;
    let temp = windows_capture::TemporaryMp4::create(target.parent().ok_or("invalidPath")?)?;
    if plan.video_kbps == 0 {
        fs::copy(input, &temp.path).map_err(|error| report("sizeExportFailed", error))?;
    } else {
        require_encoder(VideoOutput::default(), true)?;
        let log = temp.path.with_extension("pass");
        let width = plan.max_height * 16 / 9;
        let filter = format!(
            "scale=w='min(iw,{width})':h='min(ih,{})':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            plan.max_height
        );
        let audio_rate = format!("{}k", plan.audio_kbps);
        let target_bytes = u64::from(target_mb) * 1_000_000;
        let mut video_kbps = plan.video_kbps;
        for _ in 0..3 {
            let pass_log = PassLog(log.clone());
            let video_rate = format!("{video_kbps}k");
            for pass in ["1", "2"] {
                let mut cmd = ffmpeg()?;
                cmd.arg("-i")
                    .arg(input)
                    .args([
                        "-map",
                        "0:v:0",
                        "-vf",
                        &filter,
                        "-c:v",
                        "libx264",
                        "-preset",
                        "veryfast",
                        "-b:v",
                        &video_rate,
                        "-pass",
                        pass,
                        "-passlogfile",
                    ])
                    .arg(&pass_log.0);
                if pass == "1" {
                    cmd.args(["-an", "-f", "null", "NUL"]);
                } else {
                    cmd.args([
                        "-map",
                        "0:a?",
                        "-c:a",
                        "aac",
                        "-b:a",
                        &audio_rate,
                        "-movflags",
                        "+faststart",
                    ])
                    .arg(&temp.path);
                }
                run(&mut cmd, "sizeExportFailed")?;
            }
            let measured = fs::metadata(&temp.path)
                .map_err(|error| report("sizeExportFailed", error))?
                .len();
            if measured <= target_bytes || video_kbps <= 64 {
                break;
            }
            video_kbps = (video_kbps * target_bytes / measured * 90 / 100).max(64);
        }
    }
    let bytes = fs::metadata(&temp.path)
        .map_err(|error| report("sizeExportFailed", error))?
        .len();
    if bytes == 0 {
        return Err("sizeExportFailed");
    }
    let (path, warning) = temp.publish(target);
    Ok(SizeExport {
        path,
        bytes,
        duration_ms: plan.duration_ms,
        warning: warning
            .or((bytes > u64::from(target_mb) * 1_000_000).then_some("sizeTargetExceeded")),
    })
}

struct SubtitleFile(PathBuf);

impl Drop for SubtitleFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) fn burn_subtitles(
    input: &Path,
    output: &str,
    subtitles: &str,
    format: VideoOutput,
) -> Result<PathBuf, &'static str> {
    if subtitles.trim().is_empty()
        || subtitles.len() > 5 * 1024 * 1024
        || subtitles.contains('\0')
        || !subtitles.contains(" --> ")
    {
        return Err("invalidBurnSubtitles");
    }
    let target = windows_capture::destination(output)?;
    if !format.valid() || !format.matches_path(&target) {
        return Err("invalidVideoOutput");
    }
    require_encoder(format, true)?;
    let directory = target.parent().ok_or("invalidPath")?;
    let filters = ffmpeg()?
        .arg("-filters")
        .output()
        .map_err(|error| report("burnSubtitlesFailed", error))?;
    if !filters.status.success() {
        return Err(report(
            "burnSubtitlesFailed",
            String::from_utf8_lossy(&filters.stderr),
        ));
    }
    if !String::from_utf8_lossy(&filters.stdout)
        .lines()
        .any(|line| line.split_whitespace().nth(1) == Some("subtitles"))
    {
        return Err("burnSubtitlesUnavailable");
    }
    let temporary =
        windows_capture::TemporaryMp4::create_for(directory, format.container.extension())?;
    let sidecar = temporary.path.with_extension("srt");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&sidecar)
        .map_err(|error| report("burnSubtitlesFailed", error))?;
    let sidecar = SubtitleFile(sidecar);
    file.write_all(subtitles.as_bytes())
        .map_err(|error| report("burnSubtitlesFailed", error))?;
    drop(file);
    // Only the generated ASCII basename enters the filter expression.
    // Source and destination paths are passed as separate arguments.
    let name = sidecar
        .0
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("burnSubtitlesFailed")?;
    let filter = format!(
        "subtitles=filename={name}:charenc=UTF-8:force_style='Fontname=Microsoft YaHei,FontSize=20,Outline=2,Shadow=0',pad=ceil(iw/2)*2:ceil(ih/2)*2"
    );
    run(
        ffmpeg()?
            .current_dir(directory)
            .arg("-i")
            .arg(input)
            .args([
                "-map",
                "0:V:0",
                "-map",
                "0:a?",
                "-map_metadata",
                "0",
                "-map_chapters",
                "0",
                "-vf",
                &filter,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                if format.audio_codec() == "libopus" {
                    "libopus"
                } else if input
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("webm"))
                {
                    "aac"
                } else {
                    "copy"
                },
            ])
            .args(format.video_args(true))
            .args(format.mux_args())
            .arg(&temporary.path),
        "burnSubtitlesFailed",
    )?;
    windows_capture::move_without_replace(&temporary.path, &target)
        .map_err(|error| report("burnSubtitlesFailed", error))?;
    Ok(target)
}

pub(super) fn edit(
    input: &Path,
    output: &str,
    start_ms: u64,
    end_ms: u64,
    markers: Vec<u64>,
    titles: Vec<Chapter>,
    mut cuts: Vec<[u64; 2]>,
    record_history: bool,
) -> Result<PathBuf, &'static str> {
    let input_duration = duration(input).ok_or("invalidTrim")?;
    let end_ms = end_ms.min(input_duration);
    if end_ms.saturating_sub(start_ms) < 100 {
        return Err("invalidTrim");
    }
    if cuts.len() > 20 {
        return Err("invalidTrim");
    }
    for cut in &mut cuts {
        // The probe reports duration to centiseconds, while playback reports milliseconds.
        if cut[1] > end_ms && cut[1] - end_ms <= 10 && cut[0] < end_ms {
            cut[1] = end_ms;
        }
    }
    cuts.sort_unstable();
    let mut intervals = Vec::new();
    let mut cursor = start_ms;
    for [from, to] in &cuts {
        if from >= to || *from < cursor || *to > end_ms {
            return Err("invalidTrim");
        }
        if *from > cursor {
            intervals.push([cursor, *from]);
        }
        cursor = *to;
    }
    if cursor < end_ms {
        intervals.push([cursor, end_ms]);
    }
    let duration = intervals.iter().map(|[from, to]| to - from).sum::<u64>();
    if duration < 100 || intervals.iter().any(|[from, to]| to - from < 35) {
        return Err("invalidTrim");
    }
    let target = windows_capture::destination(output)?;
    if !VideoOutput::default().matches_path(&target) {
        return Err("invalidVideoOutput");
    }
    let temporary = windows_capture::TemporaryMp4::create(target.parent().ok_or("invalidPath")?)?;
    let mut command = ffmpeg()?;
    if cuts.is_empty() {
        command
            .args(["-ss", &seconds(start_ms), "-i"])
            .arg(input)
            .args([
                "-t",
                &seconds(duration),
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-map_chapters",
                "-1",
                "-vf",
                "setpts=PTS-STARTPTS",
            ]);
    } else {
        let info = ffmpeg()?
            .args(["-loglevel", "info", "-i"])
            .arg(input)
            .output()
            .map_err(|error| report("trimFailed", error))?;
        let audio = String::from_utf8_lossy(&info.stderr)
            .lines()
            .filter(|line| line.trim_start().starts_with("Stream #0:") && line.contains(": Audio:"))
            .count();
        let mut graph = String::new();
        let mut labels = String::new();
        use std::fmt::Write as _;
        for (index, [from, to]) in intervals.iter().enumerate() {
            let start = seconds(*from);
            let end = seconds(*to);
            let _ = write!(
                graph,
                "[0:v:0]trim=start={start}:end={end},setpts=PTS-STARTPTS[v{index}];"
            );
            let _ = write!(labels, "[v{index}]");
            for track in 0..audio {
                let _ = write!(graph, "[0:a:{track}]atrim=start={start}:end={end},asetpts=PTS-STARTPTS[a{index}_{track}];");
                let _ = write!(labels, "[a{index}_{track}]");
            }
        }
        let _ = write!(
            graph,
            "{labels}concat=n={}:v=1:a={audio}[video]",
            intervals.len()
        );
        for track in 0..audio {
            let _ = write!(graph, "[audio{track}]");
        }
        command.arg("-i").arg(input).args([
            "-filter_complex",
            &graph,
            "-map",
            "[video]",
            "-map_chapters",
            "-1",
        ]);
        for track in 0..audio {
            command.args([
                "-map",
                &format!("[audio{track}]"),
                &format!("-map_metadata:s:a:{track}"),
                &format!("0:s:a:{track}"),
            ]);
        }
    }
    run(
        command
            .args([
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
            ])
            .arg(&temporary.path),
        "trimFailed",
    )?;
    let (published, _) = temporary.publish(target);
    let mut shifted = Vec::new();
    let mut shifted_titles = Vec::new();
    let mut elapsed = 0;
    for [from, to] in intervals {
        shifted.extend(
            markers
                .iter()
                .filter(|&&time| time >= from && time < to)
                .map(|time| elapsed + time - from),
        );
        shifted_titles.extend(
            titles
                .iter()
                .filter(|chapter| chapter.position_ms >= from && chapter.position_ms < to)
                .map(|chapter| Chapter {
                    position_ms: elapsed + chapter.position_ms - from,
                    title: chapter.title.clone(),
                }),
        );
        elapsed += to - from;
    }
    if record_history {
        let _ = history::record_chapters(
            &published.to_string_lossy(),
            duration,
            &shifted,
            &shifted_titles,
        );
    }
    Ok(published)
}

pub(super) fn validate_chapters(
    mut chapters: Vec<Chapter>,
    markers: &[u64],
) -> Result<Vec<Chapter>, &'static str> {
    chapters.sort_unstable_by_key(|chapter| chapter.position_ms);
    if chapters.len() > markers.len()
        || chapters
            .windows(2)
            .any(|pair| pair[0].position_ms == pair[1].position_ms)
    {
        return Err("invalidChapters");
    }
    for chapter in &mut chapters {
        chapter.title = chapter.title.trim().to_owned();
        if chapter.title.is_empty()
            || chapter.title.chars().count() > 120
            || chapter.title.chars().any(char::is_control)
            || markers.binary_search(&chapter.position_ms).is_err()
        {
            return Err("invalidChapters");
        }
    }
    Ok(chapters)
}

fn chapter_metadata(
    chapters: &[Chapter],
    duration_ms: u64,
    opening_title: &str,
) -> Result<String, &'static str> {
    use std::fmt::Write as _;
    let mut chapters = chapters.to_vec();
    if chapters.is_empty()
        || chapters
            .last()
            .is_some_and(|chapter| chapter.position_ms >= duration_ms)
    {
        return Err("invalidChapters");
    }
    if chapters[0].position_ms > 0 {
        if opening_title.is_empty()
            || opening_title.chars().count() > 120
            || opening_title.chars().any(char::is_control)
        {
            return Err("invalidChapters");
        }
        chapters.insert(
            0,
            Chapter {
                position_ms: 0,
                title: opening_title.to_owned(),
            },
        );
    }
    let mut metadata = String::from(";FFMETADATA1\n");
    for (index, chapter) in chapters.iter().enumerate() {
        let end = chapters
            .get(index + 1)
            .map_or(duration_ms, |next| next.position_ms);
        let _ = write!(
            metadata,
            "[CHAPTER]\nTIMEBASE=1/1000\nSTART={}\nEND={end}\ntitle=",
            chapter.position_ms
        );
        for ch in chapter.title.chars() {
            if matches!(ch, '\\' | '=' | ';' | '#') {
                metadata.push('\\');
            }
            metadata.push(ch);
        }
        // The ffmetadata reader treats any backslash immediately before a
        // newline as a continuation, including an escaped literal backslash.
        // Its value parser stops at NUL, so terminate this value explicitly.
        if chapter.title.ends_with('\\') {
            metadata.push('\0');
        }
        metadata.push('\n');
    }
    Ok(metadata)
}

pub(super) fn export_chapters(
    input: &Path,
    output: &str,
    markers: &[u64],
    chapters: &[Chapter],
    opening_title: &str,
) -> Result<PathBuf, &'static str> {
    let duration_ms = duration(input).ok_or("chapterExportFailed")?;
    let metadata = chapter_metadata(chapters, duration_ms, opening_title)?;
    let target = windows_capture::destination(output)?;
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .ok_or("invalidPath")?;
    if !input
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
    {
        return Err("invalidVideoOutput");
    }
    let temporary = windows_capture::TemporaryMp4::create_for(
        target.parent().ok_or("invalidPath")?,
        extension,
    )?;
    let mut child = ffmpeg()?
        .arg("-i")
        .arg(input)
        .args([
            "-f",
            "ffmetadata",
            "-i",
            "pipe:0",
            "-map",
            "0:v",
            "-map",
            "0:a?",
            "-map_metadata",
            "0",
            "-map_chapters",
            "1",
            "-c",
            "copy",
        ])
        .arg(&temporary.path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| report("chapterExportFailed", error))?;
    let mut stdin = child.stdin.take().expect("piped chapter metadata");
    let writer = std::thread::spawn(move || stdin.write_all(metadata.as_bytes()));
    let result = child
        .wait_with_output()
        .map_err(|error| report("chapterExportFailed", error))?;
    if !result.status.success() {
        return Err(report(
            "chapterExportFailed",
            String::from_utf8_lossy(&result.stderr),
        ));
    }
    writer
        .join()
        .map_err(|_| "chapterExportFailed")?
        .map_err(|error| report("chapterExportFailed", error))?;
    windows_capture::move_without_replace(&temporary.path, &target)
        .map_err(|error| report("chapterExportFailed", error))?;
    let _ = history::record_chapters(&target.to_string_lossy(), duration_ms, markers, chapters);
    Ok(target)
}

fn seconds(ms: u64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    id: String,
    target: PathBuf,
    stems: bool,
    #[serde(default)]
    format: VideoOutput,
}

#[derive(Serialize)]
pub(super) struct Recovery {
    id: String,
    name: String,
    parts: usize,
}

fn root() -> Result<PathBuf, &'static str> {
    let root = crate::native_runtime::toolknit_app_data_dir()
        .map_err(|error| report("recoveryFailed", error))?
        .join("screen-recording-recovery");
    fs::create_dir_all(&root).map_err(|error| report("recoveryFailed", error))?;
    Ok(root)
}

impl Session {
    pub(super) fn new(
        target: &Path,
        audio: AudioOptions,
        stems: bool,
        format: VideoOutput,
    ) -> Result<Self, &'static str> {
        if stems || !format.native() {
            require_encoder(format, false)?;
        }
        let mut random = [0; 12];
        getrandom::getrandom(&mut random).map_err(|error| report("recoveryFailed", error))?;
        let session = Self {
            id: hex::encode(random),
            target: target.to_path_buf(),
            stems: stems && audio.system_sound && audio.microphone,
            format,
        };
        let directory = session.directory()?;
        fs::create_dir(&directory).map_err(|error| report("recoveryFailed", error))?;
        let written = (|| -> Result<(), Box<dyn std::error::Error>> {
            let journal = root()
                .map_err(io::Error::other)?
                .join(format!("{}.json", session.id));
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(journal)?;
            serde_json::to_writer(&mut file, &session)?;
            file.sync_all()?;
            Ok(())
        })();
        if let Err(error) = written {
            let _ = fs::remove_dir(&directory);
            return Err(report("recoveryFailed", error));
        }
        Ok(session)
    }

    fn directory(&self) -> Result<PathBuf, &'static str> {
        Ok(self
            .target
            .parent()
            .ok_or("invalidPath")?
            .join(format!(".toolknit-recording-{}", self.id)))
    }

    pub(super) fn stems(&self) -> Result<Vec<File>, &'static str> {
        if !self.stems {
            return Ok(Vec::new());
        }
        let directory = self.directory()?;
        ["system.pcm", "mic.pcm"]
            .into_iter()
            .map(|name| {
                OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(directory.join(name))
                    .map_err(|error| report("audioFailed", error))
            })
            .collect()
    }

    pub(super) fn working_part(&self, index: u32) -> Result<PathBuf, &'static str> {
        let path = self
            .directory()?
            .join(format!("{index:06}.mp4.partial.mp4"));
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|err| report("saveFailed", err))?;
        Ok(path)
    }

    pub(super) fn finish_part(&self, index: u32) -> Result<u64, &'static str> {
        let directory = self.directory()?;
        let raw = directory.join(format!("{index:06}.mp4.partial.mp4"));
        OpenOptions::new()
            .write(true)
            .open(&raw)
            .and_then(|file| file.sync_all())
            .map_err(|err| report("saveFailed", err))?;
        let bytes = fs::metadata(&raw)
            .map_err(|error| report("saveFailed", error))?
            .len();
        fs::rename(raw, directory.join(format!("{index:06}.mp4")))
            .map_err(|err| report("saveFailed", err))?;
        Ok(bytes)
    }

    fn parts(&self) -> Result<Vec<String>, &'static str> {
        let mut parts: Vec<_> = fs::read_dir(self.directory()?)
            .map_err(|e| report("recoveryFailed", e))?
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let (key, extension) = name.split_once('.')?;
                (extension == "mp4"
                    && key.len() == 6
                    && key.bytes().all(|x| x.is_ascii_digit())
                    && entry.file_type().ok()?.is_file())
                .then_some(name)
            })
            .collect();
        parts.sort_unstable();
        Ok(parts)
    }

    pub(super) fn discard_if_empty(&self) {
        if self.parts().is_ok_and(|parts| parts.is_empty()) {
            self.cleanup();
        }
    }

    fn cleanup(&self) {
        let Ok(directory) = self.directory() else {
            return;
        };
        if let Ok(files) = fs::read_dir(&directory) {
            for file in files.flatten() {
                let _ = fs::remove_file(file.path());
            }
        }
        let _ = fs::remove_dir(directory);
        if let Ok(root) = root() {
            let _ = fs::remove_file(root.join(format!("{}.json", self.id)));
        }
    }

    pub(super) fn publish(&self, target: PathBuf) -> Result<PathBuf, &'static str> {
        let _guard = FILE_OPERATION.lock().map_err(|_| "recoveryFailed")?;
        let parts = self.parts()?;
        if parts.is_empty() {
            return Err("noFrames");
        }
        let directory = self.directory()?;
        // A single native MP4 can be moved without a second copy when space is tight.
        if parts.len() == 1 && !self.stems && self.format.native() {
            windows_capture::move_without_replace(&directory.join(&parts[0]), &target)
                .map_err(|error| report("recoveryFailed", error))?;
            self.cleanup();
            return Ok(target);
        }
        let list = directory.join("parts.ffconcat");
        let mut manifest = File::create(&list).map_err(|error| report("recoveryFailed", error))?;
        for part in &parts {
            writeln!(manifest, "file '{part}'").map_err(|error| report("recoveryFailed", error))?;
        }
        drop(manifest);
        let temporary = windows_capture::TemporaryMp4::create_for(
            target.parent().ok_or("invalidPath")?,
            self.format.container.extension(),
        )?;
        let mut command = ffmpeg()?;
        // Keep the concat input relative to its directory so FFmpeg does not
        // resolve segment paths against the Windows verbatim path prefix.
        command.current_dir(&directory).args([
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            "parts.ffconcat",
        ]);
        if self.stems {
            for name in ["system.pcm", "mic.pcm"] {
                command
                    .args(["-f", "s16le", "-ar", "48000", "-ac", "2", "-i"])
                    .arg(directory.join(name));
            }
        }
        command
            .args(["-map", "0:v:0", "-map", "0:a?"])
            .args(self.format.video_args(false));
        let audio = self.format.audio_codec();
        let mix = if audio == "aac" { "copy" } else { audio };
        if self.stems {
            // Map PCM after the existing mixed track used by ordinary players.
            command.args([
                "-map",
                "1:a:0",
                "-map",
                "2:a:0",
                "-c:a:0",
                mix,
                "-c:a:1",
                audio,
                "-c:a:2",
                audio,
                "-metadata:s:a:0",
                "handler_name=Mix",
                "-metadata:s:a:1",
                "handler_name=System sound",
                "-metadata:s:a:2",
                "handler_name=Microphone",
                "-filter:a:1",
                "apad",
                "-filter:a:2",
                "apad",
                "-shortest",
            ]);
        } else {
            command.args(["-c:a", mix]);
        }
        run(
            command.args(self.format.mux_args()).arg(&temporary.path),
            "recoveryFailed",
        )?;
        let (published, _) = temporary.publish(target);
        self.cleanup();
        Ok(published)
    }
}

fn session(id: &str) -> Result<Session, &'static str> {
    if id.len() != 24 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("recoveryFailed");
    }
    let data =
        fs::read(root()?.join(format!("{id}.json"))).map_err(|e| report("recoveryFailed", e))?;
    let job: Session = serde_json::from_slice(&data).map_err(|e| report("recoveryFailed", e))?;
    if job.id != id || !job.target.is_absolute() {
        return Err("recoveryFailed");
    }
    Ok(job)
}

pub(super) fn recoveries() -> Result<Vec<Recovery>, &'static str> {
    Ok(fs::read_dir(root()?)
        .map_err(|e| report("recoveryFailed", e))?
        .flatten()
        .filter_map(|file| {
            let path = file.path();
            let job = session(path.file_stem()?.to_str()?).ok()?;
            let parts = job.parts().ok()?.len();
            (parts > 0).then(|| Recovery {
                id: job.id,
                name: job
                    .target
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                parts,
            })
        })
        .collect())
}

pub(super) fn recover(id: &str) -> Result<PathBuf, &'static str> {
    let job = session(id)?;
    let output = if job.target.exists() {
        job.target.with_file_name(format!(
            "{}-recovered-{}.{}",
            job.target.file_stem().unwrap_or_default().to_string_lossy(),
            &id[..8],
            job.format.container.extension()
        ))
    } else {
        job.target.clone()
    };
    let target = windows_capture::destination(output.to_str().ok_or("invalidPath")?)?;
    job.publish(target)
}

#[cfg(test)]
mod target_size_tests {
    use super::*;

    #[test]
    #[ignore = "requires the FFmpeg runtime"]
    fn exports_a_complete_copy_within_target_size() {
        let mut token = [0u8; 8];
        getrandom::getrandom(&mut token).unwrap();
        let run_dir = std::env::temp_dir().join(format!("target-size-{}", hex::encode(token)));
        fs::create_dir(&run_dir).unwrap();
        let input = run_dir.join("original.mkv");
        let target = run_dir.join("smaller.mp4");
        let mut command = ffmpeg().unwrap();
        run(
            command
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=1280x720:rate=30,noise=alls=32:allf=t+u",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=1000",
                    "-t",
                    "5",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "16",
                    "-c:a",
                    "aac",
                ])
                .arg(&input),
            "sizeExportFailed",
        )
        .unwrap();
        let original_bytes = fs::metadata(&input).unwrap().len();
        assert!(original_bytes > 1_000_000);
        let plan = plan_size(&input, 1).unwrap();
        assert!(plan.estimated_bytes <= 1_000_000);
        assert!(plan.audio_kbps > 0);
        let result = export_size(&input, target.to_str().unwrap(), 1).unwrap();
        assert!(result.bytes <= 1_000_000, "exported {} bytes", result.bytes);
        assert!(duration(&result.path).unwrap().abs_diff(plan.duration_ms) <= 80);
        assert_eq!(fs::metadata(input).unwrap().len(), original_bytes);
        assert_eq!(fs::read_dir(&run_dir).unwrap().count(), 2);
        println!(
            "Target 1 MB: estimated {}, exported {} bytes",
            plan.estimated_bytes, result.bytes
        );
        fs::remove_file(result.path).unwrap();
        fs::remove_file(run_dir.join("original.mkv")).unwrap();
        fs::remove_dir(run_dir).unwrap();
    }
}
