use super::*;

tokio::task_local! {
    static PDF_INCIDENT: Option<String>;
}

fn pdf_incident_id(id: Option<String>) -> Option<String> {
    id.filter(|id| core_runtime::incidents::lookup_id(id))
}

pub(super) async fn with_pdf_incident<T>(
    incident_id: Option<String>,
    work: impl std::future::Future<Output = T>,
) -> T {
    PDF_INCIDENT.scope(pdf_incident_id(incident_id), work).await
}

fn pdf_incident_log_field() -> String {
    PDF_INCIDENT
        .try_with(|id| id.as_ref().map(|id| format!(" incident={id}")))
        .ok()
        .flatten()
        .unwrap_or_default()
}

pub(super) fn log_pdf_io(error_id: &'static str, stage: &'static str, error: &std::io::Error) {
    log::warn!(target: "toolknit::pdf", "error_id={error_id} stage={stage} reason=io io_kind={:?} os_code={:?}{}", error.kind(), error.raw_os_error(), pdf_incident_log_field());
}

fn log_qpdf_timeout(stage: &'static str, timeout_ms: u64) {
    log::warn!(target: "toolknit::pdf", "error_id=TK-PDF-001 stage={stage} reason=timeout timeout_ms={timeout_ms}{}", pdf_incident_log_field());
}

fn qpdf_code(context: &str, reason: &str) -> String {
    let tool = context.split_once(':').map_or(context, |(tool, _)| tool);
    format!("{tool}:{reason}")
}

#[derive(Clone, Copy)]
enum QpdfInputProblem {
    Password,
    Damaged,
}

fn qpdf_input_problem(output: &std::process::Output) -> Option<QpdfInputProblem> {
    let details = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    if details.contains(": invalid password") || details.contains("password supplied is incorrect")
    {
        Some(QpdfInputProblem::Password)
    } else if details.contains("not a pdf")
        || details.contains("damaged pdf")
        || details.contains("can't find pdf header")
        || details.contains(": file is damaged")
        || details.contains("while recovering damaged file")
    {
        Some(QpdfInputProblem::Damaged)
    } else {
        None
    }
}

fn log_qpdf_exit(output: &std::process::Output, stage: &'static str) {
    let (error_id, reason) = match qpdf_input_problem(output) {
        Some(QpdfInputProblem::Password) => ("TK-PDF-003", "password"),
        Some(QpdfInputProblem::Damaged) => ("TK-PDF-004", "invalid-pdf"),
        None => ("TK-PDF-001", "process-exit"),
    };
    log::warn!(target: "toolknit::pdf", "error_id={error_id} stage={stage} reason={reason} exit_code={:?}{}", output.status.code(), pdf_incident_log_field());
}

fn qpdf_failed_to_write(output: &std::process::Output, destination: &std::path::Path) -> bool {
    // qpdf may fail after the directory was successfully created, e.g. on
    // access denial or if the destination volume disappeared.
    let path = destination.to_string_lossy();
    let display_path = cleanup_display_path(destination);
    let stderr = String::from_utf8_lossy(&output.stderr);
    [path.as_ref(), display_path.as_str()]
        .into_iter()
        .any(|path| {
            let prefix = format!("qpdf: open {path}: ");
            stderr.lines().any(|line| line.starts_with(&prefix))
        })
        || stderr
            .lines()
            .any(|line| line.starts_with("qpdf: error writing"))
}

// PDF security, compression, audio conversion and cancellation each own their
// command handlers while sharing the parent runtime helpers.
pub(super) mod decrypt {
    use super::*;
    include!("pdf/decrypt.rs");
}
pub(super) use decrypt::*;
pub(super) mod encrypt {
    use super::*;
    include!("pdf/encrypt.rs");
}
pub(super) use encrypt::*;
pub(super) mod compress {
    use super::*;
    include!("pdf/compress.rs");
}
pub(super) use compress::*;
pub(super) mod compress_write {
    use super::*;
    include!("pdf/compress_write.rs");
}
pub(super) use compress_write::*;
pub(super) mod docx_write {
    use super::*;
    include!("pdf/docx_write.rs");
}
pub(super) use docx_write::*;
pub(super) mod audio_convert {
    use super::*;
    include!("pdf/audio_convert.rs");
}
pub(super) use audio_convert::*;
pub(super) mod audio_clip {
    use super::*;
    include!("pdf/audio_clip.rs");
}
pub(super) use audio_clip::*;
pub(super) mod cancel {
    use super::*;
    include!("pdf/cancel.rs");
}
pub(super) use cancel::*;
