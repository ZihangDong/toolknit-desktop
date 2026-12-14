use super::*;

pub(crate) const MEDIA_START: &str = "TK-MEDIA-001";
pub(crate) const MEDIA_EXIT: &str = "TK-MEDIA-002";
pub(crate) const MEDIA_PROCESS: &str = "TK-MEDIA-003";
pub(crate) const MEDIA_OUTPUT: &str = "TK-MEDIA-004";
pub(crate) const MEDIA_INPUT: &str = "TK-MEDIA-005";
pub(crate) const MEDIA_SETTINGS: &str = "TK-MEDIA-006";
pub(crate) const MEDIA_DEPENDENCY: &str = "TK-MEDIA-007";

pub(crate) fn log_ffmpeg_exit(stage: &'static str, code: Option<i32>, incident: Option<&str>) {
    let incident = incident.filter(|id| {
        let Some(uuid) = id.strip_prefix("tk-") else {
            return false;
        };
        uuid.len() == 36
            && uuid.bytes().enumerate().all(|(index, byte)| match index {
                8 | 13 | 18 | 23 => byte == b'-',
                _ => byte.is_ascii_hexdigit(),
            })
    });
    if let Some(incident) = incident {
        log::warn!(target: "toolknit::media", "error_id={MEDIA_EXIT} stage={stage} reason=process-exit exit_code={code:?} incident={incident}");
    } else {
        log::warn!(target: "toolknit::media", "error_id={MEDIA_EXIT} stage={stage} reason=process-exit exit_code={code:?}");
    }
}

#[derive(Debug, serde::Serialize)]
pub(crate) struct MediaConvertError {
    pub(crate) code: &'static str,
    pub(crate) message: String,
}

impl MediaConvertError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub(crate) fn validate_media_convert_output(
    path: &std::path::Path,
    stage: &'static str,
) -> Result<(), MediaConvertError> {
    let metadata = std::fs::metadata(path).map_err(|error| {
        log::warn!(target: "toolknit::media",
            "error_id={MEDIA_OUTPUT} stage={stage} reason=io io_kind={:?} os_code={:?}",
            error.kind(), error.raw_os_error());
        MediaConvertError::new(
            MEDIA_OUTPUT,
            "FFmpeg did not produce a readable output file.",
        )
    })?;
    if !metadata.is_file() || metadata.len() == 0 {
        log::warn!(target: "toolknit::media",
            "error_id={MEDIA_OUTPUT} stage={stage} reason=missing-or-empty-output");
        return Err(MediaConvertError::new(
            MEDIA_OUTPUT,
            "FFmpeg did not produce a usable output file.",
        ));
    }
    Ok(())
}

// Media runtime ownership is split into conversion, preview, extraction and
// bounded file IO/archive sessions.
pub(super) mod video {
    use super::*;
    include!("media/video.rs");
}
pub(super) use video::*;
#[path = "media/preview_jobs.rs"]
pub(super) mod preview_jobs;
pub(super) use preview_jobs::*;
pub(super) mod video_preview {
    use super::*;
    include!("media/video_preview.rs");
}
pub(super) use video_preview::*;
pub(super) mod audio {
    use super::*;
    include!("media/audio.rs");
}
pub(super) use audio::*;
pub(super) mod io {
    use super::*;
    include!("media/io.rs");
}
pub(super) use io::*;
