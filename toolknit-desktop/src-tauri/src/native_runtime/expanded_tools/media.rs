use super::*;

const VIDEO_MAX: u64 = 20 * 1024 * 1024 * 1024;

fn ffmpeg() -> Result<PathBuf, String> {
    get_ffmpeg_path()
}
fn position(
    value: &str,
    main_width: &str,
    main_height: &str,
    mark_width: &str,
    mark_height: &str,
) -> (&'static str, &'static str) {
    let _ = (main_width, main_height, mark_width, mark_height);
    match value {
        "top-left" => ("16", "16"),
        "top-right" => ("right", "16"),
        "bottom-left" => ("16", "bottom"),
        "center" => ("center", "center"),
        _ => ("right", "bottom"),
    }
}
fn duration(log: &str) -> Option<f64> {
    let value = log.split("Duration:").nth(1)?.split(',').next()?.trim();
    let parts: Vec<f64> = value
        .split(':')
        .map(str::parse)
        .collect::<Result<_, _>>()
        .ok()?;
    (parts.len() == 3)
        .then(|| parts[0] * 3600. + parts[1] * 60. + parts[2])
        .filter(|value| value.is_finite() && *value > 0.)
}
fn common_video(command: &mut Command, input: &Path) {
    command
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(input);
}
fn finish_video(command: &mut Command, temp: &Path) {
    command
        .args([
            "-map",
            "0:a:0?",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-y",
        ])
        .arg(temp);
}
fn valid_video(input: &str) -> Result<PathBuf, String> {
    let path = regular(input, VIDEO_MAX)?;
    if !matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "wmv" | "m4v" | "ts"
    ) {
        return Err("Unsupported video format".into());
    }
    Ok(path)
}

pub(super) fn video(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    if request.inputs.is_empty() {
        return Err("Select a video".into());
    }
    let ffmpeg = ffmpeg()?;
    let mut outputs = Vec::new();
    let mut notes = Vec::new();
    for source in &request.inputs {
        check(cancel)?;
        let input = valid_video(source)?;
        let stage = Stage::new(output)?;
        let temp = stage.path.join("output.mp4");
        if request.operation == "video-compress" {
            let resolution = request.resolution.unwrap_or(0);
            if ![0, 480, 720, 1080].contains(&resolution) {
                return Err("Invalid resolution".into());
            }
            let filter = if resolution == 0 {
                "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string()
            } else {
                format!("scale=-2:min(ih\\,{resolution})")
            };
            if request.mode == "size" {
                let target = request.target_size.unwrap_or(20.);
                if !target.is_finite() || !(1.0..=2048.0).contains(&target) {
                    return Err("Invalid target size".into());
                }
                let mut probe = Command::new(&ffmpeg);
                probe
                    .args([
                        "-hide_banner",
                        "-nostdin",
                        "-protocol_whitelist",
                        "file,pipe",
                        "-i",
                    ])
                    .arg(&input);
                let length = duration(&run(&mut probe, &stage.path, cancel, true)?)
                    .ok_or("Video duration could not be read")?;
                let bitrate = ((target * 1024. * 1024. * 8. / length * 0.95) - 128000.).floor();
                if bitrate < 50_000. {
                    return Err("Target file size is too small for this duration".into());
                }
                let bitrate = format!("{}", bitrate as u64);
                let mut first = Command::new(&ffmpeg);
                common_video(&mut first, &input);
                first.args([
                    "-map",
                    "0:v:0",
                    "-vf",
                    &filter,
                    "-c:v",
                    "libx264",
                    "-b:v",
                    &bitrate,
                    "-pix_fmt",
                    "yuv420p",
                    "-preset",
                    "medium",
                    "-pass",
                    "1",
                    "-passlogfile",
                    "pass",
                    "-an",
                    "-f",
                    "null",
                    "-",
                ]);
                run(&mut first, &stage.path, cancel, false)?;
                let mut second = Command::new(&ffmpeg);
                common_video(&mut second, &input);
                second.args([
                    "-map",
                    "0:v:0",
                    "-vf",
                    &filter,
                    "-c:v",
                    "libx264",
                    "-b:v",
                    &bitrate,
                    "-preset",
                    "medium",
                    "-pass",
                    "2",
                    "-passlogfile",
                    "pass",
                ]);
                finish_video(&mut second, &temp);
                run(&mut second, &stage.path, cancel, false)?;
                let actual =
                    fs::metadata(&temp).map_err(|e| e.to_string())?.len() as f64 / 1048576.;
                notes.push(format!(
                    "{}: target {:.1} MB, actual {:.1} MB",
                    stem(&input),
                    target,
                    actual
                ));
            } else {
                let quality = request.quality.unwrap_or(26.);
                if !quality.is_finite() || !(15.0..=40.0).contains(&quality) {
                    return Err("Invalid compression quality".into());
                }
                let mut cmd = Command::new(&ffmpeg);
                common_video(&mut cmd, &input);
                cmd.args([
                    "-map",
                    "0:v:0",
                    "-vf",
                    &filter,
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    &quality.round().to_string(),
                ]);
                finish_video(&mut cmd, &temp);
                run(&mut cmd, &stage.path, cancel, false)?;
            }
        } else {
            let opacity = request.opacity.unwrap_or(65.) / 100.;
            let size = request.mark_size.unwrap_or(48);
            if !opacity.is_finite()
                || !(0.05..=1.).contains(&opacity)
                || !(12..=1000).contains(&size)
            {
                return Err("Invalid watermark settings".into());
            }
            let (x, y) = position(&request.position, "W", "H", "w", "h");
            let mut cmd = Command::new(&ffmpeg);
            common_video(&mut cmd, &input);
            if request.mode == "logo" {
                let logo = regular(&request.logo, 100 * 1024 * 1024)?;
                if !matches!(
                    logo.extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .as_str(),
                    "png" | "jpg" | "jpeg" | "webp"
                ) {
                    return Err("Unsupported logo image".into());
                }
                cmd.arg("-i").arg(logo);
                let ox = match x {
                    "right" => "W-w-16",
                    "center" => "(W-w)/2",
                    _ => "16",
                };
                let oy = match y {
                    "bottom" => "H-h-16",
                    "center" => "(H-h)/2",
                    _ => "16",
                };
                let filter=format!("[1:v]scale={size}:-1,format=rgba,colorchannelmixer=aa={opacity}[logo];[0:v][logo]overlay={ox}:{oy}:eof_action=repeat,scale=trunc(iw/2)*2:trunc(ih/2)*2[out]");
                cmd.args(["-filter_complex", &filter, "-map", "[out]"]);
            } else {
                if request.text.trim().is_empty()
                    || request.text.chars().count() > 200
                    || request.text.contains('\0')
                {
                    return Err("Watermark text must have 1–200 characters".into());
                }
                fs::write(stage.path.join("watermark.txt"), &request.text)
                    .map_err(|e| e.to_string())?;
                let tx = match x {
                    "right" => "w-tw-16",
                    "center" => "(w-tw)/2",
                    _ => "16",
                };
                let ty = match y {
                    "bottom" => "h-th-16",
                    "center" => "(h-th)/2",
                    _ => "16",
                };
                let font = std::env::var_os("WINDIR")
                    .map(PathBuf::from)
                    .map(|directory| directory.join("Fonts/msyh.ttc"))
                    .filter(|path| path.is_file())
                    .map(|path| {
                        cleanup_display_path(&path)
                            .replace('\\', "/")
                            .replace(':', "\\:")
                    })
                    .unwrap_or_default();
                let font_part = if font.is_empty() {
                    String::new()
                } else {
                    format!("fontfile='{font}':")
                };
                let filter=format!("drawtext={font_part}textfile=watermark.txt:expansion=none:fontsize={size}:fontcolor=white@{opacity}:box=1:boxcolor=black@0.2:x={tx}:y={ty},scale=trunc(iw/2)*2:trunc(ih/2)*2");
                cmd.args(["-map", "0:v:0", "-vf", &filter]);
            }
            cmd.args(["-c:v", "libx264", "-preset", "medium", "-crf", "20"]);
            finish_video(&mut cmd, &temp);
            run(&mut cmd, &stage.path, cancel, false)?;
        }
        check(cancel)?;
        let suffix = if request.operation == "video-compress" {
            "-compressed"
        } else {
            "-watermark"
        };
        outputs.push(publish(
            &temp,
            output,
            &format!("{}{suffix}", stem(&input)),
            ".mp4",
        )?);
    }
    Ok(ExpandedResult::new(outputs, notes.join("\n")))
}

fn ghostscript_locations() -> Vec<PathBuf> {
    let mut result = Vec::new();
    for base in [
        std::env::var_os("ProgramFiles"),
        std::env::var_os("ProgramFiles(x86)"),
    ]
    .into_iter()
    .flatten()
    {
        let path = PathBuf::from(base).join("gs");
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                result.push(entry.path().join("bin/gswin64c.exe"));
                result.push(entry.path().join("bin/gswin32c.exe"));
            }
        }
    }
    result
}
fn djvu_locations() -> Vec<PathBuf> {
    [
        std::env::var_os("ProgramFiles"),
        std::env::var_os("ProgramFiles(x86)"),
    ]
    .into_iter()
    .flatten()
    .flat_map(|base| {
        let base = PathBuf::from(base);
        [
            base.join("DjVuLibre/ddjvu.exe"),
            base.join("DjVuLibre/bin/ddjvu.exe"),
            base.join("DjVuLibre DjView/ddjvu.exe"),
        ]
    })
    .collect()
}
pub(super) fn document(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    if request.inputs.is_empty() {
        return Err("Select documents".into());
    }
    let djvu = request.operation == "djvu-to-pdf";
    let program = if djvu {
        find_program(
            &request.executable,
            &["ddjvu.exe", "ddjvu"],
            djvu_locations(),
        )?
    } else {
        find_program(
            &request.executable,
            &["gswin64c.exe", "gswin32c.exe", "gs.exe", "gs"],
            ghostscript_locations(),
        )?
    };
    let mut outputs = Vec::new();
    for source in &request.inputs {
        check(cancel)?;
        let input = regular(source, 2 * 1024 * 1024 * 1024)?;
        let ext = input
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if djvu && !matches!(ext.as_str(), "djvu" | "djv") || !djvu && ext != "pdf" {
            return Err("Incorrect input extension".into());
        }
        let stage = Stage::new(output)?;
        let temp = stage.path.join("output.pdf");
        if djvu {
            // DjVuLibre's Windows command line does not accept extended-length
            // paths reliably. An isolated ASCII relative name also handles
            // source filenames containing non-ASCII characters.
            let staged_input = stage.path.join("source.djvu");
            copy_bounded(
                File::open(&input).map_err(|e| e.to_string())?,
                File::create(&staged_input).map_err(|e| e.to_string())?,
                2 * 1024 * 1024 * 1024,
                cancel,
            )?;
            let mut command = Command::new(&program);
            command.args(["-format=pdf", "source.djvu", "output.pdf"]);
            run(&mut command, &stage.path, cancel, false)?;
        } else {
            ghostscript::outline(&program, &input, &stage.path, cancel)?;
        }
        let mut magic = [0u8; 5];
        File::open(&temp)
            .and_then(|mut file| file.read_exact(&mut magic))
            .map_err(|e| e.to_string())?;
        if &magic != b"%PDF-" {
            return Err("Invalid PDF output".into());
        }
        check(cancel)?;
        let suffix = if djvu { "-converted" } else { "-outlines" };
        outputs.push(publish(
            &temp,
            output,
            &format!("{}{suffix}", stem(&input)),
            ".pdf",
        )?);
    }
    Ok(ExpandedResult::new(outputs, String::new()))
}

#[derive(Serialize)]
pub(in crate::native_runtime) struct Voice {
    id: String,
    name: String,
    language: String,
}

#[cfg(windows)]
mod win_speech {
    use super::*;
    use windows::{
        core::HSTRING,
        Media::SpeechSynthesis::SpeechSynthesizer,
        Storage::Streams::DataReader,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    fn apartment() -> Result<Apartment, String> {
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED).map_err(|error| error.to_string())?;
        }
        Ok(Apartment)
    }
    pub(super) fn voices() -> Result<Vec<Voice>, String> {
        let _apartment = apartment()?;
        let error = |e: windows::core::Error| e.to_string();
        let all = SpeechSynthesizer::AllVoices().map_err(error)?;
        let mut list = Vec::new();
        for i in 0..all.Size().map_err(error)? {
            let voice = all.GetAt(i).map_err(error)?;
            list.push(Voice {
                id: voice.Id().map_err(error)?.to_string(),
                name: voice.DisplayName().map_err(error)?.to_string(),
                language: voice.Language().map_err(error)?.to_string(),
            });
        }
        Ok(list)
    }
    pub(super) fn synthesis(
        request: &ExpandedRequest,
        path: &Path,
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        let _apartment = apartment()?;
        let error = |e: windows::core::Error| e.to_string();
        let synthesizer = SpeechSynthesizer::new().map_err(error)?;
        if !request.voice.is_empty() {
            let all = SpeechSynthesizer::AllVoices().map_err(error)?;
            let mut found = false;
            for i in 0..all.Size().map_err(error)? {
                let voice = all.GetAt(i).map_err(error)?;
                if voice.Id().map_err(error)?.to_string() == request.voice {
                    synthesizer.SetVoice(&voice).map_err(error)?;
                    found = true;
                    break;
                }
            }
            if !found {
                return Err("Local voice not found".into());
            }
        }
        synthesizer
            .Options()
            .map_err(error)?
            .SetSpeakingRate(request.rate.unwrap_or(1.))
            .map_err(error)?;
        check(cancel)?;
        let stream = synthesizer
            .SynthesizeTextToStreamAsync(&HSTRING::from(&request.text))
            .map_err(error)?
            .get()
            .map_err(error)?;
        check(cancel)?;
        let size = stream.Size().map_err(error)?;
        if size == 0 || size > 100 * 1024 * 1024 {
            return Err("Speech output exceeds size limit".into());
        }
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).map_err(error)?)
            .map_err(error)?;
        let mut file = File::create(path).map_err(|e| e.to_string())?;
        let mut remaining = size;
        while remaining > 0 {
            check(cancel)?;
            let available = reader
                .LoadAsync(remaining.min(1024 * 1024) as u32)
                .map_err(error)?
                .get()
                .map_err(error)?;
            if available == 0 {
                return Err("Speech stream ended prematurely".into());
            }
            let mut buffer = vec![0u8; available as usize];
            reader.ReadBytes(&mut buffer).map_err(error)?;
            file.write_all(&buffer).map_err(|e| e.to_string())?;
            remaining -= u64::from(available);
        }
        Ok(())
    }
}

pub(super) fn voices() -> Result<Vec<Voice>, String> {
    #[cfg(windows)]
    {
        win_speech::voices()
    }
    #[cfg(not(windows))]
    {
        Err("Windows local voices are unavailable on this platform".into())
    }
}
pub(super) fn speech(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    let rate = request.rate.unwrap_or(1.);
    if request.text.trim().is_empty()
        || request.text.chars().count() > 10000
        || !rate.is_finite()
        || !(0.5..=2.).contains(&rate)
    {
        return Err("Invalid speech text or speaking rate".into());
    }
    let stage = Stage::new(output)?;
    let temp = stage.path.join("speech.wav");
    #[cfg(windows)]
    win_speech::synthesis(request, &temp, cancel)?;
    #[cfg(not(windows))]
    return Err("Windows local voices are unavailable on this platform".into());
    let mut header = [0u8; 12];
    File::open(&temp)
        .and_then(|mut file| file.read_exact(&mut header))
        .map_err(|e| e.to_string())?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        return Err("Local synthesizer did not return WAV audio".into());
    }
    check(cancel)?;
    Ok(ExpandedResult::new(
        vec![publish(&temp, output, "ToolKnit-speech", ".wav")?],
        String::new(),
    ))
}
