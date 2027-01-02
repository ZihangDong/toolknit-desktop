use super::*;

pub(crate) fn is_extended_image(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "heic" | "heif" | "avif" | "ai"
    )
}

#[cfg(windows)]
fn decode_with_ffmpeg(
    input: &std::path::Path,
    output_dir: &std::path::Path,
) -> Result<image::DynamicImage, String> {
    use std::io::Read;
    let mut header = [0u8; 12];
    std::fs::File::open(input)
        .and_then(|mut file| file.read_exact(&mut header))
        .map_err(|error| error.to_string())?;
    if &header[4..8] != b"ftyp" {
        return Err("Invalid HEIF / AVIF container".into());
    }
    let preferred = get_ffmpeg_path().map_err(|_| {
        "Install the Windows image codec or FFmpeg in ToolKnit Settings to decode HEIC / AVIF"
            .to_string()
    })?;
    let mut seen = std::collections::HashSet::new();
    // Some installed FFmpeg builds predate HEIF support. Try other existing
    // installations for this operation without changing the media runtime.
    let candidates =
        std::iter::once(preferred).chain(ffmpeg_candidates().into_iter().map(|(path, _)| path));
    for ffmpeg in candidates
        .filter_map(|path| path.canonicalize().ok())
        .filter(|path| path.is_file() && seen.insert(path.clone()))
        .take(4)
    {
        match decode_with_ffmpeg_runtime(input, output_dir, &ffmpeg) {
            Ok(image) => return Ok(image),
            Err(error) if CANCEL_FLAG.load(Ordering::SeqCst) || error.contains("timed out") => {
                return Err(error)
            }
            Err(_) => (),
        }
    }
    Err("Installed FFmpeg builds cannot decode this image. Update FFmpeg or install the Windows HEIF / AVIF codec.".into())
}

#[cfg(windows)]
fn decode_with_ffmpeg_runtime(
    input: &std::path::Path,
    output_dir: &std::path::Path,
    ffmpeg: &std::path::Path,
) -> Result<image::DynamicImage, String> {
    use std::{
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let temporary = ImageStitchTemporaryFile::new(output_dir);
    let mut command = Command::new(ffmpeg);
    command
        .args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-max_alloc",
            "671088640",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-enable_drefs",
            "0",
            "-max_pixels",
            "160000000",
            "-i",
        ])
        .arg(input)
        .args([
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            "-c:v",
            "png",
            "-f",
            "image2",
            "-update",
            "1",
            "-fs",
            "671088640",
            "-y",
        ])
        .arg(&temporary.path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let start = Instant::now();
    loop {
        if CANCEL_FLAG.load(Ordering::SeqCst) || start.elapsed() > Duration::from_secs(90) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Image conversion cancelled or timed out".into());
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err("FFmpeg cannot decode this image".into()),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error.to_string());
            }
        }
    }
    let (width, height) = image::ImageReader::open(&temporary.path)
        .map_err(|error| error.to_string())?
        .with_guessed_format()
        .map_err(|error| error.to_string())?
        .into_dimensions()
        .map_err(|error| error.to_string())?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
        return Err("Invalid decoded image dimensions".into());
    }
    decode_oriented_image(&temporary.path).map_err(|error| error.to_string())
}

#[cfg(windows)]
mod windows_decode {
    use super::*;
    use windows::{
        core::HSTRING,
        Data::Pdf::{PdfDocument, PdfPageRenderOptions},
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, BitmapTransform,
            ColorManagementMode, ExifOrientationMode,
        },
        Storage::{FileAccessMode, StorageFile, Streams::InMemoryRandomAccessStream},
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        UI::Color,
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                RoUninitialize();
            }
        }
    }

    fn decode_bitmap(decoder: &BitmapDecoder) -> Result<image::DynamicImage, String> {
        let error = |err: windows::core::Error| err.to_string();
        let width = decoder.OrientedPixelWidth().map_err(error)?;
        let height = decoder.OrientedPixelHeight().map_err(error)?;
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
            return Err("Image dimensions exceed the conversion limit".into());
        }
        let provider = decoder
            .GetPixelDataTransformedAsync(
                BitmapPixelFormat::Rgba8,
                BitmapAlphaMode::Straight,
                &BitmapTransform::new().map_err(error)?,
                ExifOrientationMode::RespectExifOrientation,
                ColorManagementMode::ColorManageToSRgb,
            )
            .map_err(error)?
            .get()
            .map_err(error)?;
        let pixels = provider.DetachPixelData().map_err(error)?.to_vec();
        image::RgbaImage::from_raw(width, height, pixels)
            .map(image::DynamicImage::ImageRgba8)
            .ok_or_else(|| "Unexpected image buffer dimensions".into())
    }

    pub(super) fn read<F>(
        input: &std::path::Path,
        extension: &str,
        mut consume: F,
    ) -> Result<(), String>
    where
        F: FnMut(image::DynamicImage, u32, u32) -> Result<(), String>,
    {
        unsafe {
            RoInitialize(RO_INIT_MULTITHREADED).map_err(|error| error.to_string())?;
        }
        let _apartment = Apartment;
        let error = |err: windows::core::Error| err.to_string();
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(cleanup_display_path(input)))
            .map_err(error)?
            .get()
            .map_err(error)?;
        let stream = file
            .OpenAsync(FileAccessMode::Read)
            .map_err(error)?
            .get()
            .map_err(error)?;
        if extension != "ai" {
            let decoder = BitmapDecoder::CreateAsync(&stream).map_err(|_| "Image codec unavailable. Install the Windows HEIF/HEVC or AV1 image codec if needed.".to_string())?
                .get().map_err(|_| "Unable to decode image with Windows. Check the file and installed HEIF/HEVC or AV1 image codec.".to_string())?;
            if decoder.FrameCount().map_err(error)? > 1 {
                return Err("Multi-frame images cannot be converted without losing frames".into());
            }
            return consume(decode_bitmap(&decoder)?, 0, 1);
        }

        use std::io::Read;
        let mut header = [0u8; 1024];
        let length = std::fs::File::open(input)
            .map_err(|err| err.to_string())?
            .read(&mut header)
            .map_err(|err| err.to_string())?;
        if !header[..length].windows(5).any(|part| part == b"%PDF-") {
            return Err("AI requires a PDF-compatible Illustrator file".into());
        }
        let document = PdfDocument::LoadFromStreamAsync(&stream)
            .map_err(error)?
            .get()
            .map_err(|_| "Cannot open the PDF-compatible Illustrator file".to_string())?;
        let count = document.PageCount().map_err(error)?;
        if count == 0 || count > 20 {
            return Err("AI conversion supports 1–20 artboards per file".into());
        }
        let mut pixels = 0u64;
        for index in 0..count {
            if CANCEL_FLAG.load(Ordering::SeqCst) {
                return Err("Conversion cancelled".into());
            }
            let page = document.GetPage(index).map_err(error)?;
            let size = page.Size().map_err(error)?;
            let (width, height) = (f64::from(size.Width).ceil(), f64::from(size.Height).ceil());
            if !width.is_finite()
                || !height.is_finite()
                || width < 1.0
                || height < 1.0
                || width > 65535.0
                || height > 65535.0
            {
                return Err("Invalid AI artboard size".into());
            }
            pixels += width as u64 * height as u64;
            if pixels > MAX_IMAGE_PIXELS {
                return Err("AI artboard dimensions exceed the conversion limit".into());
            }
            let options = PdfPageRenderOptions::new().map_err(error)?;
            options.SetDestinationWidth(width as u32).map_err(error)?;
            options.SetDestinationHeight(height as u32).map_err(error)?;
            options
                .SetBitmapEncoderId(BitmapEncoder::PngEncoderId().map_err(error)?)
                .map_err(error)?;
            options
                .SetBackgroundColor(Color {
                    A: 0,
                    R: 0,
                    G: 0,
                    B: 0,
                })
                .map_err(error)?;
            options.SetIsIgnoringHighContrast(true).map_err(error)?;
            let rendered = InMemoryRandomAccessStream::new().map_err(error)?;
            page.RenderWithOptionsToStreamAsync(&rendered, &options)
                .map_err(error)?
                .get()
                .map_err(error)?;
            rendered.Seek(0).map_err(error)?;
            let decoder = BitmapDecoder::CreateAsync(&rendered)
                .map_err(error)?
                .get()
                .map_err(error)?;
            consume(decode_bitmap(&decoder)?, index, count)?;
            page.Close().map_err(error)?;
        }
        Ok(())
    }
}

pub(crate) fn convert_extended_image(
    input: &std::path::Path,
    extension: &str,
    output_dir: &std::path::Path,
    stem: &str,
    output_extension: &str,
    target: Option<image::ImageFormat>,
) -> Result<(), ImageBatchError> {
    #[cfg(not(windows))]
    {
        let _ = (input, extension, output_dir, stem, output_extension, target);
        return Err(ImageBatchError::new(
            IMAGE_FORMAT,
            "This image format currently needs the Windows image decoder",
        ));
    }
    #[cfg(windows)]
    {
        let mut staged = Vec::new();
        let mut stage = |image: image::DynamicImage, index: u32, count: u32| {
            let temporary = ImageStitchTemporaryFile::new(output_dir);
            match target {
                Some(format) => write_converted_image(&image, &temporary.path, format)
                    .map_err(|error| error.to_string())?,
                None => write_raster_svg(&image, &temporary.path)?,
            }
            let name = if count > 1 {
                format!("{stem}-{:02}", index + 1)
            } else {
                stem.to_string()
            };
            staged.push((temporary, name));
            Ok(())
        };
        let result = windows_decode::read(input, extension, &mut stage);
        match result {
            Err(error)
                if extension != "ai"
                    && (error.contains("codec") || error.contains("decode image with Windows")) =>
            {
                let image = decode_with_ffmpeg(input, output_dir)
                    .map_err(|error| ImageBatchError::new(IMAGE_DECODE, error))?;
                stage(image, 0, 1).map_err(|error| ImageBatchError::new(IMAGE_OUTPUT, error))?;
            }
            Err(error) => return Err(ImageBatchError::new(IMAGE_DECODE, error)),
            Ok(()) => (),
        }
        if CANCEL_FLAG.load(Ordering::SeqCst) {
            return Err(ImageBatchError::new(IMAGE_REQUEST, "Conversion cancelled"));
        }
        let mut published = Vec::new();
        for (temporary, name) in staged {
            let output = get_unique_output_path(output_dir, &name, output_extension);
            if let Err(error) = publish_image_output(&temporary.path, &output) {
                for path in published {
                    let _ = std::fs::remove_file(path);
                }
                return Err(ImageBatchError::new(IMAGE_OUTPUT, error));
            }
            published.push(output);
        }
        Ok(())
    }
}
