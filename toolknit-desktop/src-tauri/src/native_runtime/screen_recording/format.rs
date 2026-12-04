use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Container {
    #[default]
    Mp4,
    Mov,
    Mkv,
    Webm,
}

impl Container {
    pub(super) fn extension(self) -> &'static str {
        match self {
            Self::Mp4 => "mp4",
            Self::Mov => "mov",
            Self::Mkv => "mkv",
            Self::Webm => "webm",
        }
    }

    pub(super) fn known_path(path: &Path) -> bool {
        path.extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                [Self::Mp4, Self::Mov, Self::Mkv, Self::Webm]
                    .iter()
                    .any(|container| extension.eq_ignore_ascii_case(container.extension()))
            })
    }
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Codec {
    #[default]
    H264,
    Hevc,
    Av1,
    Vp9,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct VideoOutput {
    pub(super) container: Container,
    pub(super) codec: Codec,
}

impl VideoOutput {
    pub(super) fn valid(self) -> bool {
        matches!(
            (self.container, self.codec),
            (
                Container::Mp4 | Container::Mkv,
                Codec::H264 | Codec::Hevc | Codec::Av1
            ) | (Container::Mov, Codec::H264 | Codec::Hevc)
                | (Container::Webm | Container::Mkv, Codec::Vp9)
                | (Container::Webm, Codec::Av1)
        )
    }

    pub(super) fn native(self) -> bool {
        matches!((self.container, self.codec), (Container::Mp4, Codec::H264))
    }

    pub(super) fn matches_path(self, path: &Path) -> bool {
        path.extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case(self.container.extension()))
    }

    pub(super) fn audio_codec(self) -> &'static str {
        if matches!(self.container, Container::Webm) {
            "libopus"
        } else {
            "aac"
        }
    }

    pub(super) fn video_args(self, encode: bool) -> &'static [&'static str] {
        match self.codec {
            Codec::H264 if !encode => &["-c:v", "copy"],
            Codec::H264 => &["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"],
            Codec::Hevc => &[
                "-c:v", "libx265", "-preset", "veryfast", "-crf", "21", "-threads", "8",
            ],
            Codec::Av1 => &[
                "-c:v",
                "libaom-av1",
                "-crf",
                "28",
                "-b:v",
                "0",
                "-cpu-used",
                "6",
                "-row-mt",
                "1",
            ],
            Codec::Vp9 => &[
                "-c:v",
                "libvpx-vp9",
                "-crf",
                "26",
                "-b:v",
                "0",
                "-deadline",
                "good",
                "-cpu-used",
                "4",
                "-row-mt",
                "1",
            ],
        }
    }

    pub(super) fn mux_args(self) -> &'static [&'static str] {
        match self.container {
            Container::Mp4 | Container::Mov if matches!(self.codec, Codec::Hevc) => {
                &["-tag:v", "hvc1", "-movflags", "+faststart"]
            }
            Container::Mp4 | Container::Mov => &["-movflags", "+faststart"],
            _ => &[],
        }
    }
}
