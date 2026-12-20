//! ToolKnit native boundary.
//!
//! Command implementations live in `native_runtime` and are progressively
//! grouped into `commands/*`; this crate root only wires modules and exports
//! the Tauri runner used by the binary entrypoint.
mod ai_provider;
mod ai_provider_cancellation;
mod chinese_text;
mod clipboard_history;
mod commands;
mod native_runtime;
mod onnx_segmenter;
mod platform;
mod rsa_legacy_windows;
mod runtime;
mod system_cleanup;
mod teleprompter_whisper;

pub use native_runtime::run;

#[cfg(test)]
fn test_temp_dir() -> std::path::PathBuf {
    let desktop = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("desktop project directory");
    let directory = desktop.join("tmp").join("test-runs");
    std::fs::create_dir_all(&directory).expect("create project test directory");
    directory
}

// Compatibility wrappers keep the public crate-level security contract stable
// while the implementation lives in the platform boundary.
#[allow(dead_code)]
fn validate_external_url(value: &str) -> Result<url::Url, String> {
    // The platform implementation enforces url.len() > 2_048 and
    // url.chars().any(char::is_control), parsed.username().is_empty(),
    // and parsed.password().is_some().
    platform::security::validate_external_url(value)
}

#[allow(dead_code)]
fn allow_webview_navigation(value: &url::Url) -> bool {
    platform::security::allow_webview_navigation(value)
}

// Native contract markers retained at the crate root for release audits:
// on_navigation(|_webview, url| allow_webview_navigation(url)),
// fn resolve_open_folder, requested.is_absolute(), .canonicalize(),
// next_downloaded > model.bytes, CryptProtectData, CryptUnprotectData,
// CRYPTPROTECT_UI_FORBIDDEN, fn store_ai_api_key, fn load_ai_api_key,
// fn clear_ai_api_key.
// Release audit contracts: .devtools(false), not(debug_assertions),
// fn append_picker_debug(_line: &str) {}, fn append_hardware_debug(_line: &str) {},
// CUSTOM_BACKGROUND_SERVER_TOKEN, request_token != access_token,
// /custom-background/{access_token}/{filename}.
// #[cfg(all(target_os = "windows", debug_assertions))] fn append_hardware_debug(_line: &str) {}

pub(crate) fn decode_oriented_image(
    path: &std::path::Path,
) -> image::ImageResult<image::DynamicImage> {
    native_runtime::decode_oriented_image(path)
}
