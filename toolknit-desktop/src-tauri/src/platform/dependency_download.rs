use std::{
    future::Future,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub(crate) const NETWORK_IDLE_TIMEOUT: Duration = Duration::from_secs(20);
pub(crate) const RESOURCE_ORIGIN: &str = "https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com";
pub(crate) const OCR_MIRROR_BASE: &str = "https://hqyx.website/toolknit-mirror";
pub(crate) const RESOURCE_MIRROR_BASE: &str = "https://hqyx.website/toolknit-mirror";
pub(crate) const FFMPEG_URL: &str = "https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/runtime/ffmpeg/ffmpeg-6.1.6-toolknit-r3-win32-x64.gz";
pub(crate) const FFMPEG_MIRROR_URL: &str =
    "https://hqyx.website/toolknit-mirror/runtime/ffmpeg/ffmpeg-6.1.6-toolknit-r3-win32-x64.gz";
pub(crate) const LIBREOFFICE_URL: &str = "https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/runtime/libreoffice/toolknit-lo-26.2.5.2-cjk.7-win-x64.zip";
pub(crate) const LIBREOFFICE_MIRROR_URL: &str =
    "https://hqyx.website/toolknit-mirror/runtime/libreoffice/toolknit-lo-26.2.5.2-cjk.7-win-x64.zip";
pub(crate) const MATTING_URL: &str =
    "https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/models/modnet.onnx";
pub(crate) const MATTING_MIRROR_URL: &str =
    "https://hqyx.website/toolknit-mirror/models/modnet.onnx";
pub(crate) const TRANSLATION_ENGINE_URL: &str =
    "https://toolknit-downloads-u1ll6equ.cdn.7caiyun.com/translation/4.0.33/mtranserver.exe";

pub(crate) fn resource_url(path: &str) -> String {
    format!("{RESOURCE_ORIGIN}/{path}")
}

pub(crate) fn resource_candidates(path: &str) -> Vec<(&'static str, String)> {
    vec![
        ("7caiyun", resource_url(path)),
        ("hqyx", format!("{RESOURCE_MIRROR_BASE}/{path}")),
    ]
}

// A deadline applies to each network wait, not the entire multi-GB transfer.
pub(crate) async fn network<T>(
    future: impl Future<Output = Result<T, reqwest::Error>>,
    cancel: &AtomicBool,
) -> Result<T, String> {
    network_with_timeout(future, cancel, NETWORK_IDLE_TIMEOUT).await
}

async fn network_with_timeout<T>(
    future: impl Future<Output = Result<T, reqwest::Error>>,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<T, String> {
    tokio::pin!(future);
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("dependency-download:cancelled".into());
        }
        tokio::select! {
            result = &mut future => return result.map_err(|error| {
                // reqwest's Display may contain credentials or a signed URL.
                let cause = if error.is_timeout() { "timeout" } else if error.is_connect() { "connect" } else if error.is_body() { "body" } else { "request" };
                log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-001 stage=network reason={cause} http_status={:?}", error.status().map(|status| status.as_u16()));
                "dependency-download:network".into()
            }),
            _ = &mut deadline => {
                log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-001 stage=network reason=idle-timeout timeout_ms={}", timeout.as_millis());
                return Err("dependency-download:timeout".into());
            },
            _ = tokio::time::sleep(Duration::from_millis(50)) => {}
        }
    }
}

pub(crate) fn response_offset(
    response: &reqwest::Response,
    requested: u64,
    size: u64,
) -> Result<u64, String> {
    if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        let range = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| {
                log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=response-range reason=missing-or-invalid-header");
                "dependency-download:range"
            })?;
        validate_range(range, requested, size)?;
        if response
            .content_length()
            .is_some_and(|n| n != size - requested)
        {
            log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=response-size reason=partial-size-mismatch expected_bytes={} actual_bytes={:?}", size - requested, response.content_length());
            return Err("dependency-download:size".into());
        }
        Ok(requested)
    } else if response.status() == reqwest::StatusCode::OK {
        if response.content_length().is_some_and(|n| n != size) {
            log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=response-size reason=size-mismatch expected_bytes={size} actual_bytes={:?}", response.content_length());
            return Err("dependency-download:size".into());
        }
        Ok(0)
    } else {
        log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-001 stage=response reason=http-status http_status={}", response.status().as_u16());
        Err(format!(
            "dependency-download:http:{}",
            response.status().as_u16()
        ))
    }
}

fn validate_range(value: &str, requested: u64, size: u64) -> Result<(), String> {
    let valid = value
        .strip_prefix("bytes ")
        .and_then(|s| s.split_once('/'))
        .and_then(|(span, total)| span.split_once('-').map(|(start, end)| (start, end, total)))
        .is_some_and(|(start, end, total)| {
            start.parse::<u64>().ok() == Some(requested)
                && end.parse::<u64>().ok() == size.checked_sub(1)
                && total.parse::<u64>().ok() == Some(size)
                && requested < size
        });
    if valid {
        Ok(())
    } else {
        log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=response-range reason=range-mismatch requested_bytes={requested} expected_bytes={size}");
        Err("dependency-download:range".into())
    }
}

fn storage_error(stage: &'static str, error: &std::io::Error) -> &'static str {
    log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-003 stage={stage} reason=io io_kind={:?} os_code={:?}", error.kind(), error.raw_os_error());
    "dependency-download:storage"
}

pub(crate) async fn verified_partial(path: &Path, size: u64, hash: &str) -> Result<bool, String> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.is_file() || meta.file_type().is_symlink() {
                log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-003 stage=partial-metadata reason=non-regular-file");
                return Err("dependency-download:storage".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-003 stage=partial-metadata reason=reparse-point");
                    return Err("dependency-download:storage".into());
                }
            }
            meta
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(storage_error("partial-metadata", &error).into()),
    };
    if metadata.len() == size {
        let path = path.to_owned();
        let expected = hash.to_owned();
        return tokio::task::spawn_blocking(move || {
            use sha2::{Digest, Sha256};
            use std::io::Read;
            let mut file = std::fs::File::open(&path).map_err(|error| storage_error("partial-open", &error))?;
            let mut digest = Sha256::new();
            let mut buffer = [0; 64 * 1024];
            loop {
                let count = file
                    .read(&mut buffer)
                    .map_err(|error| storage_error("partial-read", &error))?;
                if count == 0 {
                    break;
                }
                digest.update(&buffer[..count]);
            }
            if format!("{:x}", digest.finalize()) == expected {
                Ok(true)
            } else {
                log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=partial-verify reason=sha256-mismatch expected_bytes={size}");
                std::fs::remove_file(path).map_err(|error| storage_error("partial-remove", &error))?;
                Ok(false)
            }
        })
        .await
        .map_err(|error| {
            log::warn!(target: "toolknit::dependency", "error_id=TK-DEP-002 stage=partial-verify reason=worker-join panicked={} cancelled={}", error.is_panic(), error.is_cancelled());
            "dependency-download:verify"
        })?;
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn read_request_headers(stream: &mut tokio::net::TcpStream) {
        use tokio::io::AsyncReadExt;
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut request = Vec::new();
            let mut buffer = [0; 512];
            while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                let count = stream.read(&mut buffer).await.unwrap();
                assert!(count > 0, "fixture request ended before its headers");
                request.extend_from_slice(&buffer[..count]);
                assert!(request.len() <= 8192, "fixture request headers are bounded");
            }
        })
        .await
        .expect("fixture request timed out");
    }

    async fn response_fixture(bytes: &'static [u8]) -> reqwest::Response {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_request_headers(&mut stream).await;
            stream.write_all(bytes).await.unwrap();
        });
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{address}/model"))
            .header(reqwest::header::RANGE, "bytes=2-")
            .send()
            .await
            .unwrap();
        server.await.unwrap();
        response
    }

    #[tokio::test]
    async fn http_resume_validates_partial_and_restarts_when_range_is_ignored() {
        let mut response = response_fixture(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-3/4\r\nContent-Length: 2\r\nConnection: close\r\n\r\nod").await;
        assert_eq!(response_offset(&response, 2, 4).unwrap(), 2);
        assert_eq!(response.chunk().await.unwrap().unwrap().as_ref(), b"od");
        let mut response = response_fixture(
            b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\ngood",
        )
        .await;
        assert_eq!(response_offset(&response, 2, 4).unwrap(), 0);
        assert_eq!(response.chunk().await.unwrap().unwrap().as_ref(), b"good");
        let response = response_fixture(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-1/4\r\nContent-Length: 2\r\nConnection: close\r\n\r\ngo").await;
        assert_eq!(
            response_offset(&response, 2, 4).unwrap_err(),
            "dependency-download:range"
        );
    }

    #[tokio::test]
    async fn http_stalled_body_times_out_and_is_cancellable() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_request_headers(&mut stream).await;
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n")
                .await
                .unwrap();
            std::future::pending::<()>().await;
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut response = client
            .get(format!("http://{address}/model"))
            .send()
            .await
            .unwrap();
        let cancel = AtomicBool::new(false);
        assert_eq!(
            network_with_timeout(response.chunk(), &cancel, Duration::from_millis(20))
                .await
                .unwrap_err(),
            "dependency-download:timeout"
        );
        let trigger = async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            cancel.store(true, Ordering::SeqCst);
        };
        let (result, _) = tokio::join!(network(response.chunk(), &cancel), trigger);
        assert_eq!(result.unwrap_err(), "dependency-download:cancelled");
        server.abort();
        let _ = server.await;
    }

    #[test]
    fn resumed_range_must_match_requested_offset_and_pinned_size() {
        assert!(validate_range("bytes 2-3/4", 2, 4).is_ok());
        for value in [
            "bytes 0-3/4",
            "bytes 2-3/5",
            "bytes 2-2/4",
            "bytes 2-3/*",
            "invalid",
        ] {
            assert!(validate_range(value, 2, 4).is_err());
        }
    }

    #[tokio::test]
    async fn stalled_network_and_mid_wait_cancellation_are_bounded() {
        let cancel = AtomicBool::new(false);
        assert_eq!(
            network_with_timeout(
                std::future::pending::<Result<(), reqwest::Error>>(),
                &cancel,
                Duration::from_millis(10)
            )
            .await
            .unwrap_err(),
            "dependency-download:timeout"
        );
        let trigger = async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            cancel.store(true, Ordering::SeqCst);
        };
        let request = network(
            std::future::pending::<Result<(), reqwest::Error>>(),
            &cancel,
        );
        let (result, _) = tokio::join!(request, trigger);
        assert_eq!(result.unwrap_err(), "dependency-download:cancelled");
    }

    #[tokio::test]
    async fn complete_partial_is_verified_before_an_eof_range_request() {
        use sha2::{Digest, Sha256};
        let path =
            crate::test_temp_dir().join(format!("toolknit-download-{}.part", std::process::id()));
        std::fs::write(&path, b"good").unwrap();
        let hash = format!("{:x}", Sha256::digest(b"good"));
        assert!(verified_partial(&path, 4, &hash).await.unwrap());
        std::fs::write(&path, b"oops").unwrap();
        assert!(!verified_partial(&path, 4, &hash).await.unwrap());
        assert!(!path.exists());
    }
}
