use super::{
    format::{Container, VideoOutput},
    history::{self, Chapter},
    windows_capture::{self, PublishedRecording},
    AudioOptions,
};
use serde::{Deserialize, Serialize};
use std::os::windows::process::CommandExt;
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
};

static FILE_OPERATION: Mutex<()> = Mutex::new(());

fn report(code: &'static str, error: impl std::fmt::Display) -> &'static str {
    super::diagnostics::warn_code(
        super::diagnostics::recording_id(code),
        "media-operation",
        code,
        error,
    );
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

pub(super) fn require_encoder(output: VideoOutput, encode: bool) -> Result<(), &'static str> {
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
        log::warn!(
            "error_id={} stage=ffmpeg-exit exit_code={:?}",
            super::diagnostics::recording_id(error),
            output.status.code()
        );
        return Err(report(error, String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

fn recovery_frame_count(input: &Path) -> Result<u64, &'static str> {
    let output = ffmpeg()?
        .args([
            "-xerror",
            "-err_detect",
            "explode",
            "-progress",
            "pipe:1",
            "-i",
        ])
        .arg(input)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-fps_mode",
            "passthrough",
            "-f",
            "null",
            "-",
        ])
        .output()
        .map_err(|error| report("recoveryFailed", error))?;
    if !output.status.success() || !output.stderr.is_empty() {
        return Err(report(
            "recoveryFailed",
            String::from_utf8_lossy(&output.stderr),
        ));
    }
    let progress = String::from_utf8_lossy(&output.stdout);
    let frames = progress
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("frame="))
        .and_then(|frame| frame.trim().parse::<u64>().ok())
        .filter(|&frames| frames > 0);
    frames.ok_or_else(|| {
        report(
            "recoveryFailed",
            "segment contains no decodable video frames",
        )
    })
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
        let width = plan.max_height * 16 / 9;
        let filter = format!(
            "scale=w='min(iw,{width})':h='min(ih,{})':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
            plan.max_height
        );
        let audio_rate = format!("{}k", plan.audio_kbps);
        let target_bytes = u64::from(target_mb) * 1_000_000;
        let mut video_kbps = plan.video_kbps;
        for _ in 0..3 {
            let video_rate = format!("{video_kbps}k");
            // Single-pass VBV avoids the libx264 second-pass failure in FFmpeg 6.1.1.
            run(
                ffmpeg()?
                    .arg("-i")
                    .arg(input)
                    .args([
                        "-map",
                        "0:v:0",
                        "-map",
                        "0:a?",
                        "-vf",
                        &filter,
                        "-c:v",
                        "libx264",
                        "-preset",
                        "veryfast",
                        "-b:v",
                        &video_rate,
                        "-maxrate:v",
                        &video_rate,
                        "-bufsize:v",
                        &video_rate,
                        "-c:a",
                        "aac",
                        "-b:a",
                        &audio_rate,
                        "-movflags",
                        "+faststart",
                    ])
                    .arg(&temp.path),
                "sizeExportFailed",
            )?;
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
    zoom: &[(u64, f64)],
    zoom_frame_rate: u32,
    history_id: Option<i64>,
) -> Result<PathBuf, &'static str> {
    let probe = ffmpeg()?
        .args(["-loglevel", "info", "-i"])
        .arg(input)
        .output()
        .map_err(|error| report("trimFailed", error))?;
    let info = String::from_utf8_lossy(&probe.stderr);
    let input_duration = parse_duration(&info).ok_or("invalidTrim")?;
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
    let points = if zoom.is_empty() {
        Vec::new()
    } else {
        history::cursor_trail(history_id)?
    };
    let (_commands, camera) = super::zoom::prepare(
        &mut command,
        &info,
        zoom,
        &points,
        if cuts.is_empty() { start_ms } else { 0 },
        end_ms,
        input_duration,
        zoom_frame_rate,
    )?;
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
                &format!("{camera}setpts=PTS-STARTPTS"),
            ]);
    } else {
        let audio = info
            .lines()
            .filter(|line| line.trim_start().starts_with("Stream #0:") && line.contains(": Audio:"))
            .count();
        let mut graph = String::new();
        let mut labels = String::new();
        use std::fmt::Write as _;
        if !camera.is_empty() {
            let _ = write!(
                graph,
                "[0:v:0]setpts=PTS-STARTPTS,{camera}split={}",
                intervals.len()
            );
            for i in 0..intervals.len() {
                let _ = write!(graph, "[zoom{i}]");
            }
            graph.push(';');
        }
        for (index, [from, to]) in intervals.iter().enumerate() {
            let source = if camera.is_empty() {
                "0:v:0".to_owned()
            } else {
                format!("zoom{index}")
            };
            let start = seconds(*from);
            let end = seconds(*to);
            let _ = write!(
                graph,
                "[{source}]trim=start={start}:end={end},setpts=PTS-STARTPTS[v{index}];"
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

fn empty_part_reservations() -> Arc<Mutex<HashSet<u32>>> {
    Arc::new(Mutex::new(HashSet::new()))
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Session {
    id: String,
    target: PathBuf,
    stems: bool,
    #[serde(default)]
    format: VideoOutput,
    #[serde(default)]
    operation_id: Option<String>,
    #[serde(skip, default = "empty_part_reservations")]
    empty_parts: Arc<Mutex<HashSet<u32>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Recovery {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) parts: usize,
    pub(super) operation_id: Option<String>,
    pub(super) source_unavailable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) kind: Option<&'static str>,
}

pub(super) fn recovery_source<T>(
    result: io::Result<T>,
    parent: Option<&Path>,
    operation_id: Option<&str>,
) -> Result<Option<T>, &'static str> {
    let error = match result {
        Ok(value) => return Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // Windows can also report NotFound when the original volume or share is offline.
            match parent.map(fs::metadata).transpose() {
                Ok(Some(parent)) if parent.is_dir() => return Ok(None),
                Err(parent_error) => parent_error,
                _ => error,
            }
        }
        Err(error) => error,
    };
    let operation_id = operation_id
        .filter(|id| super::trace::valid(id))
        .unwrap_or("unavailable");
    let os_error = error.raw_os_error();
    let kind = error.kind();
    log::warn!("error_id=TK-REC-006 stage=recovery-source operation_id={operation_id} code=recoverySourceUnavailable os_error={os_error:?} io_kind={kind:?} outcome=warning");
    Err("recoverySourceUnavailable")
}

pub(super) fn root() -> Result<PathBuf, &'static str> {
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
            operation_id: super::trace::current(),
            empty_parts: empty_part_reservations(),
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
        let mut empty_parts = self.empty_parts.lock().map_err(|_| "saveFailed")?;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|err| report("saveFailed", err))?;
        empty_parts.insert(index);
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
        if let Ok(mut empty_parts) = self.empty_parts.lock() {
            empty_parts.remove(&index);
        }
        Ok(bytes)
    }

    fn discard_empty_part_reservation(&self, index: u32) -> Result<(), &'static str> {
        let directory = self.directory()?;
        let was_reserved = self
            .empty_parts
            .lock()
            .map_err(|_| "recoveryFailed")?
            .contains(&index);
        if !was_reserved {
            return Ok(());
        }
        let path = directory.join(format!("{index:06}.mp4.partial.mp4"));
        match fs::metadata(&path) {
            Ok(metadata) if metadata.len() == 0 => {
                fs::remove_file(&path).map_err(|error| report("recoveryFailed", error))?;
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(report("recoveryFailed", error)),
        }
        self.empty_parts
            .lock()
            .map_err(|_| "recoveryFailed")?
            .remove(&index);
        Ok(())
    }

    fn discard_empty_part_reservations(&self) -> Result<(), &'static str> {
        let indices = self
            .empty_parts
            .lock()
            .map_err(|_| "recoveryFailed")?
            .iter()
            .copied()
            .collect::<Vec<_>>();
        for index in indices {
            self.discard_empty_part_reservation(index)?;
        }
        Ok(())
    }

    fn discard_empty_partial_files(&self) -> Result<(), &'static str> {
        let directory = self.directory()?;
        for entry in fs::read_dir(&directory).map_err(|error| report("recoveryFailed", error))? {
            let entry = entry.map_err(|error| report("recoveryFailed", error))?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if !name
                .strip_suffix(".mp4.partial.mp4")
                .is_some_and(|key| key.len() == 6 && key.bytes().all(|x| x.is_ascii_digit()))
            {
                continue;
            }
            let metadata = entry
                .metadata()
                .map_err(|error| report("recoveryFailed", error))?;
            if metadata.is_file() && metadata.len() == 0 {
                fs::remove_file(entry.path()).map_err(|error| report("recoveryFailed", error))?;
            }
        }
        Ok(())
    }

    pub(super) fn discard_working_part_if_empty(&self, index: u32) {
        let _ = self.discard_empty_part_reservation(index);
    }

    fn parts(&self) -> io::Result<Vec<String>> {
        self.scan_parts(true)
    }

    fn scan_parts(&self, include_empty_partial: bool) -> io::Result<Vec<String>> {
        let directory = self.directory().map_err(io::Error::other)?;
        let mut parts = Vec::new();
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let Some((key, extension)) = name.split_once('.') else {
                continue;
            };
            if matches!(extension, "mp4" | "mp4.partial.mp4")
                && key.len() == 6
                && key.bytes().all(|x| x.is_ascii_digit())
            {
                if !entry.file_type()?.is_file() {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "invalid recording segment",
                    ));
                }
                // A zero-byte path may be reserved by an encoder that has not opened it yet.
                // Discovery can run concurrently and must never delete such reservations.
                if !include_empty_partial
                    && extension == "mp4.partial.mp4"
                    && entry.metadata()?.len() == 0
                {
                    continue;
                }
                parts.push(name);
            }
        }
        parts.sort_unstable();
        Ok(parts)
    }

    fn available_parts(&self) -> Result<Vec<String>, &'static str> {
        recovery_source(
            self.scan_parts(false),
            self.target.parent(),
            self.operation_id.as_deref(),
        )
        .map(Option::unwrap_or_default)
    }

    pub(super) fn discard_if_empty(&self) {
        if self.discard_empty_part_reservations().is_err() {
            return;
        }
        if self.discard_empty_partial_files().is_err() {
            return;
        }
        if self.parts().is_ok_and(|parts| parts.is_empty()) {
            self.cleanup(&[]);
        }
    }

    fn cleanup(&self, published: &[String]) {
        let Ok(directory) = self.directory() else {
            return;
        };
        for name in published {
            let _ = fs::remove_file(directory.join(name));
        }
        if self.discard_empty_partial_files().is_err()
            || !self.parts().is_ok_and(|remaining| remaining.is_empty())
        {
            return;
        }
        let _ = fs::remove_file(directory.join("parts.ffconcat"));
        if self.stems {
            for name in ["system.pcm", "mic.pcm"] {
                let _ = fs::remove_file(directory.join(name));
            }
        }
        let _ = fs::remove_dir(directory);
        if let Ok(root) = root() {
            let _ = fs::remove_file(root.join(format!("{}.json", self.id)));
        }
    }

    pub(super) fn publish(&self, target: PathBuf) -> Result<PublishedRecording, &'static str> {
        self.publish_parts(target, true, |_| {})
    }

    pub(super) fn publish_with(
        &self,
        target: PathBuf,
        on_published: impl FnOnce(&PublishedRecording),
    ) -> Result<PublishedRecording, &'static str> {
        self.publish_parts(target, false, on_published)
    }

    fn publish_parts(
        &self,
        target: PathBuf,
        recovering: bool,
        on_published: impl FnOnce(&PublishedRecording),
    ) -> Result<PublishedRecording, &'static str> {
        let _guard = FILE_OPERATION.lock().map_err(|_| "recoveryFailed")?;
        let mut parts = self.available_parts()?;
        if parts.is_empty() {
            return Err("noFrames");
        }
        let directory = self.directory()?;
        let mut expected_frames = 0_u64;
        let mut partial = false;
        for (index, name) in parts.iter().enumerate() {
            let temporary = recovering && *name == format!("{index:06}.mp4.partial.mp4");
            if !temporary && *name != format!("{index:06}.mp4") {
                return Err(report(
                    "recoveryFailed",
                    "recording contains a missing or duplicate segment",
                ));
            }
            let frames = match recovery_frame_count(&directory.join(name)) {
                Ok(frames) => frames,
                Err("recoveryFailed") if temporary && index > 0 && index + 1 == parts.len() => {
                    partial = true;
                    break;
                }
                Err(code) => return Err(code),
            };
            expected_frames = expected_frames
                .checked_add(frames)
                .ok_or("recoveryFailed")?;
        }
        if partial {
            // Publish a copy of the valid prefix. Retain the entire sequence for retry.
            parts.pop();
        }
        // A single native MP4 can be moved without a second copy when space is tight.
        if parts.len() == 1 && !self.stems && self.format.native() {
            let part = directory.join(&parts[0]);
            let mut output = if !partial && target.parent() == self.target.parent() {
                let fingerprint = history::fingerprint(&part);
                windows_capture::move_without_replace(&part, &target)
                    .map_err(|error| report("recoveryFailed", error))?;
                PublishedRecording {
                    path: target,
                    fingerprint,
                    partial: false,
                }
            } else {
                windows_capture::copy_recording(&part, &target)?
            };
            output.partial = partial;
            on_published(&output);
            if !partial {
                self.cleanup(&parts);
            }
            return Ok(output);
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
            "-xerror",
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
        if self.format.video_args(false)[1] != "copy" {
            command.args(["-fps_mode", "passthrough"]);
        }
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
        if recovery_frame_count(&temporary.path)? != expected_frames {
            return Err(report(
                "recoveryFailed",
                "merged recording does not contain every segment frame",
            ));
        }
        let (mut published, warning) = temporary.publish_identified(target);
        if warning.is_some() {
            // Leave the source parts available for another attempt.
            let _ = fs::remove_file(&published.path);
            return Err("saveFailed");
        }
        published.partial = partial;
        on_published(&published);
        if !partial {
            self.cleanup(&parts);
        }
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
    let mut recoveries = fs::read_dir(root()?)
        .map_err(|e| report("recoveryFailed", e))?
        .flatten()
        .filter_map(|file| {
            let path = file.path();
            if path.extension()?.to_str()? != "json" {
                return None;
            }
            let id = path.file_stem()?.to_str()?;
            if super::pending_save::matches(id) {
                return super::pending_save::load(id).ok()?.recovery(id);
            }
            let job = session(id).ok()?;
            let parts = job.available_parts();
            let source_unavailable = parts.is_err();
            let parts = parts.unwrap_or_default().len();
            (parts > 0 || source_unavailable).then(|| Recovery {
                id: job.id,
                name: job
                    .target
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                parts,
                operation_id: job.operation_id.filter(|id| super::trace::valid(id)),
                source_unavailable,
                kind: None,
            })
        })
        .collect::<Vec<_>>();
    // Once the application restarts, put finished recordings ahead of partial sessions.
    recoveries.sort_by_key(|job| job.kind.is_none());
    Ok(recoveries)
}

pub(super) fn recovery_operation(id: &str) -> Option<String> {
    session(id)
        .ok()?
        .operation_id
        .filter(|id| super::trace::valid(id))
}

pub(super) fn recover(id: &str, path: Option<&str>) -> Result<PublishedRecording, &'static str> {
    super::trace::stage("recording", "recovery", "started");
    log::info!("event=recording-recovery stage=start outcome=ok");
    let job = session(id)
        .inspect_err(|code| super::diagnostics::warn("TK-REC-006", "recovery-open", code))?;
    let output = if let Some(path) = path {
        PathBuf::from(path)
    } else if job.target.exists() {
        job.target.with_file_name(format!(
            "{}-recovered-{}.{}",
            job.target.file_stem().unwrap_or_default().to_string_lossy(),
            &id[..8],
            job.format.container.extension()
        ))
    } else {
        job.target.clone()
    };
    let result = (|| {
        if !job.format.matches_path(&output) {
            return Err("invalidVideoOutput");
        }
        let target = match windows_capture::destination(output.to_str().ok_or("invalidPath")?) {
            Ok(target) => target,
            Err(error) => {
                job.available_parts()?;
                return Err(error);
            }
        };
        job.publish(target)
    })();
    if let Err(code) = &result {
        super::trace::failure("TK-REC-006", "recovery", code);
    } else if result.as_ref().is_ok_and(|output| output.partial) {
        super::trace::warning("TK-REC-006", "recovery", "recoveryPartial");
    } else {
        super::trace::stage("recording", "recovery", "ok");
        log::info!("event=recording-recovery stage=complete outcome=ok");
    }
    result
}

#[cfg(test)]
mod recording_recovery_tests {
    use super::*;

    fn recovery_test_root(label: &str) -> PathBuf {
        // The app data override is process-wide. Keep the shared journal outside
        // individual cases so that deleting one case cannot remove another's data.
        let app_data =
            crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR.get_or_init(|| {
                let mut token = [0u8; 8];
                getrandom::getrandom(&mut token).unwrap();
                crate::test_temp_dir().join(format!("recording-media-{}", hex::encode(token)))
            });
        let root = app_data.join(label);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    #[ignore = "requires the FFmpeg runtime"]
    fn zoom_export_follows_cursor_transitions_and_preserves_cuts() {
        let root = recovery_test_root("zoom-track");
        let source = root.join("source.mp4");
        run(
            ffmpeg()
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "color=black:s=320x180:r=30:d=4,drawbox=x=230:y=80:w=20:h=20:c=white:t=fill",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=duration=4",
                    "-c:v",
                    "libx264",
                    "-c:a",
                    "aac",
                ])
                .arg(&source),
            "trimFailed",
        )
        .unwrap();
        let path = source.to_str().unwrap();
        let cursor = [[0, 7500, 5000], [2400, 7500, 5000], [2500, 5000, 5000]];
        history::record_with_cursor(path, 4000, &[], history::fingerprint(&source), &cursor)
            .unwrap();
        let id = history::id_for_path(path).unwrap().unwrap();
        assert_eq!(history::cursor_trail(Some(id)).unwrap(), cursor);
        let track = [(0, 1.0), (1000, 2.0), (3000, 1.0)];
        for (name, cuts, start, rate) in [
            ("zoom", vec![], 0, 0),
            ("cut", vec![[1600, 1900]], 200, 180),
        ] {
            let output = root.join(format!("{name}.mp4"));
            let saved = edit(
                &source,
                output.to_str().unwrap(),
                start,
                4000,
                vec![],
                vec![],
                cuts,
                false,
                &track,
                rate,
                Some(id),
            )
            .unwrap();
            let removed = if start == 0 { 0 } else { 300 };
            assert!(duration(&saved).unwrap().abs_diff(4000 - start - removed) < 80);
            let decoded = ffmpeg()
                .unwrap()
                .arg("-i")
                .arg(&saved)
                .args(["-an", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"])
                .output()
                .unwrap();
            assert!(decoded.status.success());
            let fps = u64::from(rate.max(60));
            let expected = (4000 - start - removed) * fps / 1000;
            let count = decoded.stdout.len() as u64 / (320 * 180);
            assert!(count.abs_diff(expected) <= 2, "{count} vs {expected}");
            let begin = ((800 - start) * fps / 1000) as usize;
            let end = ((1200 - start) * fps / 1000) as usize;
            let frames = decoded
                .stdout
                .chunks_exact(320 * 180)
                .skip(begin)
                .take(end - begin);
            let edges: std::collections::HashSet<_> = frames
                .map(|pixels| pixels[90 * 320..91 * 320].iter().position(|&p| p > 150))
                .collect();
            println!(
                "{name}: {count} frames at {fps} fps, {} distinct edge positions",
                edges.len()
            );
            assert!(edges.len() >= if fps > 60 { 25 } else { 12 });
            let white = |time: u64| {
                let ms = time - start - if time > 1900 { removed } else { 0 };
                let pos = (ms * fps / 1000) as usize * 320 * 180 + 90 * 320;
                let row = &decoded.stdout[pos..pos + 320];
                let hits: Vec<_> = row
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| **v > 150)
                    .map(|(i, _)| i)
                    .collect();
                (hits.len(), hits.first().copied().unwrap_or(999))
            };
            let a = white(500);
            let b = white(1000);
            let c = white(1550);
            let d = white(2200);
            let e = white(2700);
            let f = white(3500);
            println!("{name}: {a:?} {b:?} {c:?} {d:?} {e:?} {f:?}");
            assert!((18..=22).contains(&a.0) && (26..=34).contains(&b.0));
            assert!((38..=42).contains(&c.0) && c.1.abs_diff(140) < 4);
            assert_eq!(c, d);
            // 500ms into the 800ms pan, the box is moving but not yet clipped.
            assert!((36..=42).contains(&e.0) && (246..=266).contains(&e.1));
            assert_eq!(a, f);
            let probe = ffmpeg()
                .unwrap()
                .args(["-loglevel", "info", "-i"])
                .arg(&saved)
                .output()
                .unwrap();
            assert!(String::from_utf8_lossy(&probe.stderr).contains("Audio: aac"));
        }
        assert_eq!(recovery_frame_count(&source).unwrap(), 120);
    }

    #[test]
    fn only_currently_reserved_empty_parts_are_discarded() {
        let parent = crate::test_temp_dir().join(format!(
            "recording-empty-reservation-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&parent).unwrap();
        let session = Session {
            id: "empty-reservation-test".to_owned(),
            target: parent.join("recording.mp4"),
            stems: false,
            format: VideoOutput::default(),
            operation_id: None,
            empty_parts: empty_part_reservations(),
        };
        let directory = session.directory().unwrap();
        fs::create_dir(&directory).unwrap();
        let empty = session.working_part(0).unwrap();
        let partial = session.working_part(1).unwrap();
        fs::write(&partial, b"possibly recoverable encoder output").unwrap();
        let observer: Session =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(
            observer.available_parts().unwrap(),
            vec!["000001.mp4.partial.mp4"]
        );
        assert!(
            empty.exists(),
            "scanning must leave the encoder path intact"
        );

        assert_eq!(
            session.parts().unwrap(),
            vec!["000000.mp4.partial.mp4", "000001.mp4.partial.mp4"]
        );
        session.discard_working_part_if_empty(0);
        assert!(!empty.exists());
        assert!(partial.exists());
        session.discard_working_part_if_empty(1);
        assert!(
            partial.exists(),
            "a reserved part that gained data is retained"
        );
        assert_eq!(session.parts().unwrap(), vec!["000001.mp4.partial.mp4"]);

        let active = session.working_part(2).unwrap();
        let failed_checkpoint = session.working_part(3).unwrap();
        session.discard_working_part_if_empty(3);
        assert!(!failed_checkpoint.exists());
        assert!(
            active.exists(),
            "discarding a failed checkpoint leaves the active encoder path"
        );
        fs::write(&active, b"active encoder output").unwrap();
        session.discard_working_part_if_empty(2);
        assert!(active.exists(), "a part with encoder output is retained");

        fs::remove_file(partial).unwrap();
        fs::remove_file(active).unwrap();
        let empty = session.working_part(2).unwrap();
        session.discard_if_empty();
        assert!(!empty.exists());
        assert!(!directory.exists());
        let _ = fs::remove_dir(parent);

        let recovery_parent = crate::test_temp_dir().join(format!(
            "recording-unknown-empty-part-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&recovery_parent).unwrap();
        let recovery = Session {
            id: "unknown-empty-part-test".to_owned(),
            target: recovery_parent.join("recording.mp4"),
            stems: false,
            format: VideoOutput::default(),
            operation_id: None,
            empty_parts: empty_part_reservations(),
        };
        let recovery_directory = recovery.directory().unwrap();
        fs::create_dir(&recovery_directory).unwrap();
        let unknown_empty = recovery_directory.join("000000.mp4.partial.mp4");
        fs::write(&unknown_empty, []).unwrap();
        let restored: Session =
            serde_json::from_slice(&serde_json::to_vec(&recovery).unwrap()).unwrap();
        assert_eq!(restored.parts().unwrap(), vec!["000000.mp4.partial.mp4"]);
        assert!(restored.available_parts().unwrap().is_empty());
        assert!(
            unknown_empty.exists(),
            "listing must not remove a live encoder reservation"
        );
        restored.discard_if_empty();
        assert!(
            !unknown_empty.exists(),
            "a zero-byte placeholder is disposable"
        );
        assert!(!recovery_directory.exists());
        let _ = fs::remove_dir_all(recovery_parent);
    }

    #[test]
    #[ignore = "requires the FFmpeg runtime"]
    fn empty_encoder_checkpoint_does_not_block_publishing_completed_video() {
        let root = recovery_test_root("empty-checkpoint");
        let output = root.join("completed.mp4");
        let session = Session::new(
            &output,
            AudioOptions::default(),
            false,
            VideoOutput::default(),
        )
        .unwrap();
        let completed = session.working_part(0).unwrap();
        run(
            ffmpeg()
                .unwrap()
                .args(["-f", "lavfi", "-i"])
                .arg("color=c=red:s=64x64:r=10:d=2")
                .args(["-c:v", "libx264", "-threads", "1"])
                .arg(&completed),
            "recoveryFailed",
        )
        .unwrap();
        session.finish_part(0).unwrap();
        let unused_checkpoint = session.working_part(1).unwrap();
        assert_eq!(fs::metadata(&unused_checkpoint).unwrap().len(), 0);
        let observer = super::session(&session.id).unwrap();
        assert_eq!(observer.available_parts().unwrap(), vec!["000000.mp4"]);
        assert!(unused_checkpoint.exists());

        let mut callback_count = 0;
        let published = session
            .publish_with(output.clone(), |_| callback_count += 1)
            .unwrap();
        assert_eq!(callback_count, 1);
        assert_eq!(published.path, output);
        assert!(duration(&published.path).unwrap() >= 1900);
        assert!(!session.directory().unwrap().exists());
    }

    #[test]
    #[ignore = "requires the FFmpeg runtime"]
    fn recording_recovery_rejects_corrupt_parts_and_keeps_complete_recordings() {
        let root = recovery_test_root("recovery-validation");
        let output = root.join("recovered.mp4");
        let session = Session::new(
            &output,
            AudioOptions::default(),
            false,
            VideoOutput::default(),
        )
        .unwrap();
        let part_dir = session.directory().unwrap();
        let journal = super::root().unwrap().join(format!("{}.json", session.id));
        let make_part = |part, color| {
            let raw = session.working_part(part).unwrap();
            run(
                ffmpeg()
                    .unwrap()
                    .args(["-f", "lavfi", "-i"])
                    .arg(format!("color=c={color}:s=64x64:r=10:d=2"))
                    .args(["-c:v", "libx264", "-threads", "1"])
                    .arg(raw),
                "recoveryFailed",
            )
            .unwrap();
            session.finish_part(part).unwrap();
        };
        make_part(0, "red");
        session.working_part(1).unwrap();
        session.finish_part(1).unwrap();
        make_part(2, "blue");
        let original_parts: Vec<_> = (0..3)
            .map(|index| fs::read(part_dir.join(format!("{index:06}.mp4"))).unwrap())
            .collect();
        assert_eq!(
            session.publish(output.clone()).unwrap_err(),
            "recoveryFailed"
        );
        assert!(!output.exists());
        assert!(journal.exists());
        for (index, bytes) in original_parts.iter().enumerate() {
            assert_eq!(
                fs::read(part_dir.join(format!("{index:06}.mp4"))).unwrap(),
                *bytes
            );
        }
        fs::remove_file(part_dir.join("000001.mp4")).unwrap();
        assert_eq!(
            session.publish(output.clone()).unwrap_err(),
            "recoveryFailed"
        );
        assert!(journal.exists());
        make_part(1, "green");
        let published = recover(&session.id, None).unwrap();
        assert!(!published.partial);
        assert_eq!(published.path.file_name(), output.file_name());
        assert_eq!(recovery_frame_count(&published.path).unwrap(), 60);
        assert!(duration(&published.path).unwrap().abs_diff(6000) <= 100);
        assert!(!part_dir.exists());
        assert!(!journal.exists());
        for (name, complete, damaged) in
            [("tail", 2, false), ("damaged", 2, true), ("only", 0, false)]
        {
            let target = root.join(format!("{name}.mp4"));
            let job = Session::new(
                &target,
                AudioOptions::default(),
                false,
                VideoOutput::default(),
            )
            .unwrap();
            let directory = job.directory().unwrap();
            let journal = super::root().unwrap().join(format!("{}.json", job.id));
            for index in 0..complete {
                let raw = job.working_part(index).unwrap();
                fs::write(raw, &original_parts[0]).unwrap();
                job.finish_part(index).unwrap();
            }
            let tail = job.working_part(complete).unwrap();
            fs::write(&tail, &original_parts[2]).unwrap();
            if damaged {
                OpenOptions::new()
                    .write(true)
                    .open(&tail)
                    .unwrap()
                    .set_len(100)
                    .unwrap();
            }
            let before = fs::read(&tail).unwrap();
            let found = recoveries()
                .unwrap()
                .into_iter()
                .find(|item| item.id == job.id)
                .unwrap();
            assert_eq!(found.parts, complete as usize + 1);
            let published = recover(&job.id, None).unwrap();
            assert_eq!(published.partial, damaged);
            let seconds = if damaged {
                4
            } else {
                (complete as u64 + 1) * 2
            };
            assert_eq!(recovery_frame_count(&published.path).unwrap(), seconds * 10);
            assert!(duration(&published.path).unwrap().abs_diff(seconds * 1000) <= 100);
            assert_eq!(journal.exists(), damaged);
            assert_eq!(directory.exists(), damaged);
            if damaged {
                assert_eq!(fs::read(&tail).unwrap(), before);
                assert_eq!(job.parts().unwrap().len(), 3);
                assert!(recoveries().unwrap().iter().any(|item| item.id == job.id));
                fs::write(&tail, &original_parts[2]).unwrap();
                let retried = recover(&job.id, None).unwrap();
                assert!(!retried.partial);
                assert_eq!(recovery_frame_count(&retried.path).unwrap(), 60);
                assert!(!journal.exists());
            }
        }
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod target_size_tests {
    use super::*;
    use sha2::{Digest, Sha256};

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
        let original_hash = Sha256::digest(fs::read(&input).unwrap());
        assert!(original_bytes > 1_000_000);
        let plan = plan_size(&input, 1).unwrap();
        assert!(plan.estimated_bytes <= 1_000_000);
        assert!(plan.audio_kbps > 0);
        let result = export_size(&input, target.to_str().unwrap(), 1).unwrap();
        assert!(result.bytes <= 1_000_000, "exported {} bytes", result.bytes);
        assert!(duration(&result.path).unwrap().abs_diff(plan.duration_ms) <= 80);
        run(
            ffmpeg().unwrap().arg("-i").arg(&result.path).args([
                "-xerror", "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-",
            ]),
            "sizeExportFailed",
        )
        .unwrap();
        assert_eq!(Sha256::digest(fs::read(&input).unwrap()), original_hash);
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
