use super::super::office::{
    libreoffice_io_error, probe_libreoffice_detailed, validate_office_kernel,
};
use super::*;
use std::io::{Read, Write};
use std::path::{Component, Path};
use std::time::{Duration, Instant};

const MAX_UNPACKED_BYTES: u64 = 600 * 1024 * 1024;
const MAX_ZIP_ENTRIES: usize = 10_000;

#[derive(Clone, Default, serde::Serialize)]
pub(super) struct ExtractionProgress {
    pub elapsed_seconds: u64,
    pub extracted_files: u64,
    pub extracted_bytes: u64,
}

// These x64 DLLs are shipped in the pinned, SHA-256-verified MSI. Administrative
// extraction leaves them in System64; Windows loads app-local DLLs from program.
const MSVC_DLLS: &[&str] = &[
    "concrt140.dll",
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_2.dll",
    "msvcp140_atomic_wait.dll",
    "msvcp140_codecvt_ids.dll",
    "vccorlib140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
    "vcruntime140_threads.dll",
];
static DEPLOY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn regular_file(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| {
        meta.is_file()
            && !meta.file_type().is_symlink()
            && meta.len() > 0
            && meta.len() <= 8 * 1024 * 1024
    })
}

pub(super) fn ensure_app_local_libraries(runtime: &std::path::Path) -> Result<(), String> {
    let _lock = DEPLOY_LOCK
        .lock()
        .map_err(|_| "libreoffice-runtime:runtime-files:busy".to_string())?;
    let program = runtime.join("program");
    let system64 = runtime.join("System64");
    for directory in [&program, &system64] {
        let meta = std::fs::symlink_metadata(directory)
            .map_err(|e| libreoffice_io_error("runtime-files", &e))?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err("libreoffice-runtime:runtime-files".into());
        }
    }
    // Check the whole source set first so an incomplete extraction is not used.
    for name in MSVC_DLLS {
        if !regular_file(&system64.join(name)) {
            return Err(format!("libreoffice-runtime:runtime-files:{}", name));
        }
    }
    for name in MSVC_DLLS {
        let target = program.join(name);
        if regular_file(&target) {
            let source_size = std::fs::metadata(system64.join(name))
                .map_err(|e| libreoffice_io_error("runtime-files", &e))?
                .len();
            let target_size = std::fs::metadata(&target)
                .map_err(|e| libreoffice_io_error("runtime-files", &e))?
                .len();
            if source_size == target_size {
                continue;
            }
            std::fs::remove_file(&target).map_err(|e| libreoffice_io_error("runtime-files", &e))?;
        }
        if target.exists() || std::fs::symlink_metadata(&target).is_ok() {
            return Err(format!("libreoffice-runtime:runtime-files:{}", name));
        }
        // create_new also prevents following a DLL symlink or overwriting a file
        // that appeared after the metadata check.
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| libreoffice_io_error("runtime-files", &e))?;
        let copied = (|| {
            let mut input = std::fs::File::open(system64.join(name))?;
            std::io::copy(&mut input, &mut output)?;
            output.sync_all()
        })();
        drop(output);
        if let Err(error) = copied {
            let _ = std::fs::remove_file(&target);
            return Err(libreoffice_io_error("runtime-files", &error));
        }
    }
    Ok(())
}

pub(super) fn publish_validated_runtime(
    staged: &std::path::Path,
    destination: &std::path::Path,
    cancelled: impl Fn() -> bool,
) -> Result<(), String> {
    if cancelled() {
        return Err("dependency-download:cancelled".into());
    }
    let backup = destination.with_extension(format!(
        "previous-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let had_previous = destination.exists();
    if had_previous {
        std::fs::rename(destination, &backup).map_err(|e| libreoffice_io_error("publish", &e))?;
    }
    if let Err(error) = std::fs::rename(staged, destination) {
        if had_previous {
            let _ = std::fs::rename(&backup, destination);
        }
        return Err(libreoffice_io_error("publish", &error));
    }
    if had_previous {
        let _ = std::fs::remove_dir_all(backup);
    }
    Ok(())
}

fn extract_zip(
    archive: &Path,
    staged: &Path,
    cancelled: impl Fn() -> bool,
    mut report: impl FnMut(ExtractionProgress),
) -> Result<ExtractionProgress, String> {
    let zip_error = |_| "libreoffice-runtime:extract:zip".to_string();
    let io_error = |error| libreoffice_io_error("extract", &error);
    let unsafe_entry = || "libreoffice-runtime:extract:entry".to_string();
    let size_error = || "libreoffice-runtime:extract:size".to_string();
    let file = std::fs::File::open(archive).map_err(io_error)?;
    let mut zip = zip::ZipArchive::new(file).map_err(zip_error)?;
    if zip.len() > MAX_ZIP_ENTRIES {
        return Err(size_error());
    }

    let started = Instant::now();
    let mut last_report = started;
    let mut progress = ExtractionProgress::default();
    let mut buffer = vec![0_u8; 128 * 1024];
    for index in 0..zip.len() {
        if cancelled() {
            return Err("dependency-download:cancelled".into());
        }
        let mut entry = zip.by_index(index).map_err(zip_error)?;
        let relative = entry.enclosed_name().ok_or_else(unsafe_entry)?;
        if entry.is_symlink()
            || relative.as_os_str().is_empty()
            || relative.components().any(|part| match part {
                Component::Normal(name) => {
                    let name = name.to_string_lossy();
                    name.contains([':', '\\']) || name.ends_with(['.', ' '])
                }
                _ => true,
            })
        {
            return Err(unsafe_entry());
        }
        let path = staged.join(relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&path).map_err(io_error)?;
            continue;
        }
        let expected = entry.size();
        if expected > MAX_UNPACKED_BYTES - progress.extracted_bytes {
            return Err(size_error());
        }
        std::fs::create_dir_all(path.parent().ok_or_else(unsafe_entry)?).map_err(io_error)?;
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(io_error)?;
        let mut copied = 0;
        loop {
            if cancelled() {
                return Err("dependency-download:cancelled".into());
            }
            let count = entry.read(&mut buffer).map_err(io_error)?;
            if count == 0 {
                break;
            }
            copied += count as u64;
            if copied > expected {
                return Err(size_error());
            }
            output.write_all(&buffer[..count]).map_err(io_error)?;
        }
        if copied != expected {
            return Err(size_error());
        }
        progress.extracted_files += 1;
        progress.extracted_bytes += copied;
        if last_report.elapsed() >= Duration::from_millis(250) {
            progress.elapsed_seconds = started.elapsed().as_secs();
            report(progress.clone());
            last_report = Instant::now();
        }
    }
    progress.elapsed_seconds = started.elapsed().as_secs();
    report(progress.clone());
    Ok(progress)
}

pub(super) fn extract_and_validate(
    archive: &Path,
    destination: &Path,
    mut report: impl FnMut(&str, ExtractionProgress),
) -> Result<(), String> {
    let staged = destination.with_file_name(format!(
        "{LIBREOFFICE_KERNEL_ID}.installing-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir(&staged).map_err(|error| libreoffice_io_error("extract", &error))?;
    let result = (|| {
        let cancelled = || CANCEL_LIBREOFFICE_DOWNLOAD.load(Ordering::SeqCst);
        let progress = extract_zip(archive, &staged, cancelled, |progress| {
            report("installing", progress);
        })?;
        report("verifying", progress);
        let executable = staged.join("runtime/program/soffice.com");
        validate_office_kernel(&executable)?;
        probe_libreoffice_detailed(&executable, "managed", 30_000, cancelled)?;
        publish_validated_runtime(&staged, destination, cancelled)
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staged);
    }
    result
}

#[cfg(test)]
#[path = "libreoffice_install_tests.rs"]
mod tests;
