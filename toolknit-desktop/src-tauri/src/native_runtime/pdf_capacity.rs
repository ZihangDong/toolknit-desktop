use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const GIB: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PdfPageMode {
    Auto,
    Conservative,
    Standard,
    High,
    Batch,
    Unlimited,
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    memory: u64,
    available: u64,
    cores: usize,
    ordinary: usize,
    heavy: usize,
}

fn profiles() -> &'static [Profile] {
    static PROFILES: OnceLock<Vec<Profile>> = OnceLock::new();
    PROFILES
        .get_or_init(|| serde_json::from_str(include_str!("../../../src/core/limits/pdf-capacity.json"))
            .expect("bundled PDF capacity profiles"))
        .as_slice()
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PdfCapacityResources {
    total_memory_bytes: Option<u64>,
    available_memory_bytes: Option<u64>,
    logical_cores: Option<usize>,
    temp_available_bytes: Option<u64>,
}

#[tauri::command]
pub(crate) async fn get_pdf_capacity_resources() -> Result<PdfCapacityResources, String> {
    tauri::async_runtime::spawn_blocking(sample_resources)
        .await
        .map_err(|_| "pdf-capacity:resource-sample-failed".into())
}

fn sample_resources() -> PdfCapacityResources {
    let mut resources = PdfCapacityResources {
        logical_cores: std::thread::available_parallelism().ok().map(usize::from),
        ..Default::default()
    };
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::{
            core::PCWSTR,
            Win32::Storage::FileSystem::GetDiskFreeSpaceExW,
            Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        };
        let mut memory = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut memory) }.is_ok() {
            resources.total_memory_bytes = Some(memory.ullTotalPhys);
            resources.available_memory_bytes = Some(memory.ullAvailPhys);
        }
        let path: Vec<u16> = std::env::temp_dir()
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut available = 0;
        if unsafe { GetDiskFreeSpaceExW(PCWSTR(path.as_ptr()), Some(&mut available), None, None) }.is_ok() {
            resources.temp_available_bytes = Some(available);
        }
    }
    resources
}

fn limit_for(mode: PdfPageMode, heavy: bool, resources: &PdfCapacityResources) -> Option<usize> {
    let id = match mode {
        PdfPageMode::Auto => profiles().iter().rfind(|profile| {
            resources.total_memory_bytes.unwrap_or_default() >= profile.memory * GIB
                && resources.available_memory_bytes.unwrap_or_default() >= profile.available * GIB
                && resources.logical_cores.unwrap_or_default() >= profile.cores
        }).map_or("conservative", |profile| &profile.id),
        PdfPageMode::Conservative => "conservative",
        PdfPageMode::Standard => "standard",
        PdfPageMode::High => "high",
        PdfPageMode::Batch => "batch",
        PdfPageMode::Unlimited => return None,
    };
    let profile = profiles().iter().find(|profile| profile.id == id).expect("known PDF profile");
    Some(if heavy { profile.heavy } else { profile.ordinary })
}

pub(crate) fn pdf_page_limit(mode: Option<PdfPageMode>, heavy: bool, legacy: usize) -> Option<usize> {
    let Some(mode) = mode else { return Some(legacy) };
    let resources = if matches!(mode, PdfPageMode::Auto) {
        sample_resources()
    } else {
        PdfCapacityResources::default()
    };
    limit_for(mode, heavy, &resources)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PdfCapacityEvent {
    tool: String,
    stage: String,
    result: String,
    mode: String,
    tier: String,
    recommended: String,
    pages: u64,
    page_limit: Option<u64>,
    dpi: u64,
    total_memory_mib: Option<u64>,
    available_memory_mib: Option<u64>,
    temp_available_mib: Option<u64>,
    logical_cores: Option<u64>,
    elapsed_ms: u64,
    processed_pages: Option<u64>,
    trace_id: Option<String>,
}

#[tauri::command]
pub(crate) fn record_pdf_capacity_event(details: PdfCapacityEvent) -> Result<(), String> {
    let tokens = [&details.tool, &details.stage, &details.result, &details.mode, &details.tier, &details.recommended];
    if tokens.into_iter().any(|value| value.is_empty() || value.len() > 36
        || !value.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-_".contains(&byte))) {
        return Err("pdf-capacity:invalid-event".into());
    }
    let trace = details.trace_id.as_deref().unwrap_or("unknown");
    if trace.len() > 36 || !trace.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-') {
        return Err("pdf-capacity:invalid-event".into());
    }
    if matches!(details.result.as_str(), "page_limit" | "low_memory" | "low_disk" | "timeout" |
        "output_large" | "render_failed" | "write_failed" | "import_failed" | "sampling_failed") {
        log::warn!(target: "toolknit::pdf",
            "error_id=TK-PDF-026 event=pdf-capacity stage={} codes={},{},mode_{},tier_{},recommended_{},pages_{},limit_{},dpi_{},total_mib_{},available_mib_{},temp_free_mib_{},cores_{},elapsed_ms_{},processed_{},job_{}",
            details.stage, details.tool, details.result, details.mode, details.tier, details.recommended,
            details.pages, details.page_limit.map_or_else(|| "none".to_string(), |limit| limit.to_string()), details.dpi,
            number_label(details.total_memory_mib), number_label(details.available_memory_mib),
            number_label(details.temp_available_mib), number_label(details.logical_cores), details.elapsed_ms,
            number_label(details.processed_pages), trace);
        return Ok(());
    }
    log::info!(target: "toolknit::pdf",
        "event=pdf-capacity tool={} stage={} outcome={} mode={} tier={} recommended={} pages={} page_limit={} dpi={} total_mib={:?} available_mib={:?} temp_free_mib={:?} logical_cores={:?} elapsed_ms={} processed={} job={}",
        details.tool, details.stage, details.result, details.mode, details.tier, details.recommended, details.pages,
        details.page_limit.map_or_else(|| "unlimited-or-unknown".to_string(), |limit| limit.to_string()), details.dpi,
        details.total_memory_mib, details.available_memory_mib, details.temp_available_mib,
        details.logical_cores, details.elapsed_ms, number_label(details.processed_pages), trace);
    Ok(())
}

fn number_label(value: Option<u64>) -> String {
    value.map_or_else(|| "unknown".to_string(), |number| number.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_requires_current_headroom_and_only_manual_mode_is_unlimited() {
        let mut resources = PdfCapacityResources {
            total_memory_bytes: Some(32 * GIB),
            available_memory_bytes: Some(7 * GIB),
            logical_cores: Some(12),
            ..Default::default()
        };
        assert_eq!(limit_for(PdfPageMode::Auto, false, &resources), Some(500));
        resources.available_memory_bytes = Some(16 * GIB);
        assert_eq!(limit_for(PdfPageMode::Auto, true, &resources), Some(800));
        assert_eq!(limit_for(PdfPageMode::Unlimited, true, &resources), None);
        assert_eq!(pdf_page_limit(None, true, 200), Some(200));
    }
}
