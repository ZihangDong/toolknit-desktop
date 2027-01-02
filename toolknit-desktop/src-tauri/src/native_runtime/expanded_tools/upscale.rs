use super::*;
use image::{imageops::FilterType, DynamicImage, RgbaImage};
use ndarray::Array4;
use ort::{
    execution_providers::CPUExecutionProvider,
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};

// ONNX Model Zoo / Apache-2.0. SHA-256 is recorded in the dependency notice.
const MODEL: &[u8] = include_bytes!("../../../resources/expanded-models/super-resolution-10.onnx");
const TILE: usize = 224;
const BORDER: usize = 8;
const STRIDE: usize = TILE - 2 * BORDER;

fn luma(pixel: &[u8; 4]) -> f32 {
    (0.299 * f32::from(pixel[0]) + 0.587 * f32::from(pixel[1]) + 0.114 * f32::from(pixel[2]))
        / 255.0
}

fn infer(source: &RgbaImage, cancel: &AtomicBool) -> Result<RgbaImage, String> {
    crate::platform::onnx_runtime::prepare()?;
    let mut session = Session::builder()
        .and_then(|builder| builder.with_optimization_level(GraphOptimizationLevel::Level3))
        .and_then(|builder| {
            builder.with_execution_providers([CPUExecutionProvider::default()
                .build()
                .error_on_failure()])
        })
        .and_then(|builder| builder.commit_from_memory(MODEL))
        .map_err(|error| error.to_string())?;
    let input_name = session
        .inputs
        .first()
        .ok_or("Upscale model input missing")?
        .name
        .clone();
    let output_name = session
        .outputs
        .first()
        .ok_or("Upscale model output missing")?
        .name
        .clone();
    let (width, height) = (source.width() as usize, source.height() as usize);
    let mut output = image::imageops::resize(
        source,
        (width * 3) as u32,
        (height * 3) as u32,
        FilterType::CatmullRom,
    );
    for y in (0..height).step_by(STRIDE) {
        for x in (0..width).step_by(STRIDE) {
            check(cancel)?;
            let mut tensor = Array4::<f32>::zeros((1, 1, TILE, TILE));
            for row in 0..TILE {
                for col in 0..TILE {
                    let sx = (x as isize + col as isize - BORDER as isize)
                        .clamp(0, width as isize - 1) as u32;
                    let sy = (y as isize + row as isize - BORDER as isize)
                        .clamp(0, height as isize - 1) as u32;
                    tensor[[0, 0, row, col]] = luma(&source.get_pixel(sx, sy).0);
                }
            }
            let value = Tensor::from_array(tensor).map_err(|e| e.to_string())?;
            let results = session
                .run(ort::inputs![input_name.as_str()=>value])
                .map_err(|e| e.to_string())?;
            let (shape, values) = results[output_name.as_str()]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            if shape.to_vec() != vec![1, 1, (TILE * 3) as i64, (TILE * 3) as i64]
                || values.len() != TILE * TILE * 9
            {
                return Err("Unexpected super-resolution model output".into());
            }
            let w = (width - x).min(STRIDE) * 3;
            let h = (height - y).min(STRIDE) * 3;
            for row in 0..h {
                for col in 0..w {
                    let predicted = values[(row + BORDER * 3) * TILE * 3 + col + BORDER * 3];
                    if !predicted.is_finite() {
                        return Err("Invalid super-resolution output".into());
                    }
                    let pixel = output.get_pixel_mut((x * 3 + col) as u32, (y * 3 + row) as u32);
                    let delta = (predicted.clamp(0., 1.) - luma(&pixel.0)) * 255.;
                    for channel in &mut pixel.0[..3] {
                        *channel = (f32::from(*channel) + delta).round().clamp(0., 255.) as u8;
                    }
                }
            }
        }
    }
    Ok(output)
}

pub(super) fn upscale(
    request: &ExpandedRequest,
    output: &Path,
    cancel: &AtomicBool,
) -> Result<ExpandedResult, String> {
    if request.inputs.len() != 1 {
        return Err("Select one image".into());
    }
    let scale = request.scale.unwrap_or(3);
    if ![2, 3, 4].contains(&scale) {
        return Err("Supported scale: 2, 3 or 4".into());
    }
    let input = regular(&request.inputs[0], 50 * 1024 * 1024)?;
    let (width, height) = image::image_dimensions(&input).map_err(|e| e.to_string())?;
    if width == 0
        || height == 0
        || u64::from(width) * u64::from(height) > 4_000_000
        || u64::from(width) * u64::from(height) * u64::from(scale).pow(2) > 40_000_000
    {
        return Err(
            "AI upscaling supports up to four million source pixels and 40 million output pixels"
                .into(),
        );
    }
    let original = decode_oriented_image(&input)
        .map_err(|e| e.to_string())?
        .to_rgba8();
    check(cancel)?;
    let mut result = infer(&original, cancel)?;
    check(cancel)?;
    if scale != 3 {
        result = image::imageops::resize(
            &result,
            original.width() * scale,
            original.height() * scale,
            FilterType::Lanczos3,
        );
    }
    let stage = Stage::new(output)?;
    let temp = stage.path.join("upscale.png");
    DynamicImage::ImageRgba8(result)
        .save(&temp)
        .map_err(|error| error.to_string())?;
    check(cancel)?;
    Ok(ExpandedResult::new(
        vec![publish(
            &temp,
            output,
            &format!("{}-AI-{scale}x", stem(&input)),
            ".png",
        )?],
        "Local ONNX super-resolution model".into(),
    ))
}
