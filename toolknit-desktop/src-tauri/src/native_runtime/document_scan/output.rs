use super::main_only;
use base64::Engine;
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri_plugin_dialog::DialogExt;

static DIRECTORY: Mutex<Option<PathBuf>> = Mutex::new(None);

#[tauri::command]
pub(crate) async fn scan_folder(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    main_only(&window)?;
    tokio::task::spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let folder = folder.into_path().map_err(|_| "folder")?;
        if !folder.is_absolute() || !folder.is_dir() {
            return Err("folder".into());
        }
        let display = folder.to_string_lossy().into_owned();
        *DIRECTORY.lock().unwrap() = Some(folder);
        Ok(Some(display))
    })
    .await
    .map_err(|_| "folder")?
}

fn directory(path: &str) -> Result<PathBuf, String> {
    DIRECTORY
        .lock()
        .unwrap()
        .as_ref()
        .filter(|p| p.to_string_lossy() == path)
        .cloned()
        .ok_or_else(|| "folder".into())
}

fn extension(name: &str) -> Result<&str, String> {
    let (stem, ext) = name.rsplit_once('.').ok_or("name")?;
    let base = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_uppercase();
    if name.encode_utf16().count() > 200
        || stem.is_empty()
        || stem.trim_end_matches([' ', '.']).is_empty()
        || name.contains(['/', '\\', ':', '<', '>', '|', '?', '*', '"'])
        || name.chars().any(char::is_control)
        || !matches!(ext, "pdf" | "jpg" | "png")
        || matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit()
    {
        return Err("name".into());
    }
    Ok(ext)
}

#[tauri::command]
pub(crate) async fn scan_conflicts(
    window: tauri::WebviewWindow,
    folder: String,
    names: Vec<String>,
) -> Result<Vec<String>, String> {
    main_only(&window)?;
    let dir = directory(&folder)?;
    if names.len() > 100 {
        return Err("limit".into());
    }
    tokio::task::spawn_blocking(move || {
        let mut conflicts = vec![];
        for name in names {
            extension(&name)?;
            if dir.join(&name).try_exists().map_err(|e| e.to_string())? {
                conflicts.push(name);
            }
        }
        Ok(conflicts)
    })
    .await
    .map_err(|_| "folder")?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    folder: String,
    name: String,
    overwrite: bool,
}

fn publish(dir: &Path, name: &str, overwrite: bool, data: &[u8]) -> Result<String, String> {
    let signature: &[u8] = match extension(name)? {
        "pdf" => b"%PDF-",
        "jpg" => b"\xff\xd8\xff",
        _ => b"\x89PNG\r\n\x1a\n",
    };
    if !data.starts_with(signature) {
        return Err("format".into());
    }
    let destination = dir.join(name);
    let mut nonce = [0u8; 16];
    getrandom::getrandom(&mut nonce).map_err(|e| e.to_string())?;
    let temp = dir.join(format!(".toolknit-{}.tmp", hex::encode(nonce)));
    let mut file = fs::File::create_new(&temp).map_err(|e| e.to_string())?;
    let written = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    let result = written.and_then(|_| {
        if overwrite {
            return fs::rename(&temp, &destination);
        }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::{
                core::PCWSTR,
                Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH},
            };
            let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
            unsafe {
                MoveFileExW(
                    PCWSTR(wide(&temp).as_ptr()),
                    PCWSTR(wide(&destination).as_ptr()),
                    MOVEFILE_WRITE_THROUGH,
                )
            }
            .map_err(std::io::Error::from)
        }
        #[cfg(not(windows))]
        {
            fs::hard_link(&temp, &destination)
        }
    });
    let _ = fs::remove_file(temp);
    result.map_err(|e| e.to_string())?;
    Ok(destination.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) async fn scan_write(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    main_only(&window)?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) if data.len() <= 128 * 1024 * 1024 => data,
        _ => return Err("limit".into()),
    };
    let header = request
        .headers()
        .get("x-toolknit-output")
        .filter(|v| v.len() <= 8000)
        .ok_or("name")?;
    let target: Target = serde_json::from_slice(
        &base64::engine::general_purpose::STANDARD
            .decode(header.as_bytes())
            .map_err(|_| "name")?,
    )
    .map_err(|_| "name")?;
    let dir = directory(&target.folder)?;
    let bytes = bytes.clone();
    tokio::task::spawn_blocking(move || publish(&dir, &target.name, target.overwrite, &bytes))
        .await
        .map_err(|_| "write")?
}

#[tauri::command]
pub(crate) async fn scan_open(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    main_only(&window)?;
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&path);
        extension(path.file_name().and_then(|s| s.to_str()).ok_or("name")?)?;
        if !path.is_absolute() || !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
            return Err("open".into());
        }
        opener::open(path).map_err(|_| "open".into())
    })
    .await
    .map_err(|_| "open")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn document_scan_safe_publication() {
        let dir = crate::test_temp_dir().join(format!("scan-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        for name in [
            "../bad.jpg",
            "bad\\path.png",
            "NUL.pdf",
            "file:bad.pdf",
            "bad.exe",
        ] {
            assert!(extension(name).is_err());
        }
        let name = "收据.pdf";
        publish(&dir, name, false, b"%PDF-one").unwrap();
        assert!(publish(&dir, name, false, b"%PDF-two").is_err());
        assert!(publish(&dir, name, true, b"wrong").is_err());
        assert_eq!(fs::read(dir.join(name)).unwrap(), b"%PDF-one");
        publish(&dir, name, true, b"%PDF-two").unwrap();
        assert_eq!(fs::read(dir.join(name)).unwrap(), b"%PDF-two");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
