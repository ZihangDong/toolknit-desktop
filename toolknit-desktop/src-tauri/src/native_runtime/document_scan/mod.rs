mod output;
pub(crate) use output::*;
#[cfg(windows)]
mod wia;

use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::ipc::{Channel, Response};

fn main_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("permission".into())
    }
}

#[derive(Serialize)]
pub(crate) struct Device {
    id: String,
    name: String,
    connection: &'static str,
}

#[derive(Serialize)]
pub(crate) struct Source {
    feeder: bool,
    duplex: bool,
    dpi: Vec<i32>,
    color: Vec<i32>,
    paper: Vec<i32>,
}

#[derive(Deserialize)]
pub(crate) struct Settings {
    feeder: bool,
    duplex: bool,
    dpi: i32,
    color: i32,
    paper: i32,
    limit: i32,
}

struct Session {
    devices: Vec<Device>,
    sources: Vec<Source>,
    cancel: Arc<AtomicBool>,
    channel: Option<Channel<Response>>,
    count: usize,
    error: Option<String>,
}

impl Session {
    fn new() -> Self {
        Self {
            devices: vec![],
            sources: vec![],
            cancel: Arc::default(),
            channel: None,
            count: 0,
            error: None,
        }
    }
    #[cfg(not(windows))]
    fn run(&mut self, _: Option<&str>, _: Option<&Settings>) -> Result<(), String> {
        Err("unsupported".into())
    }
}

static ACTIVE: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);
struct Lease;
impl Drop for Lease {
    fn drop(&mut self) {
        *ACTIVE.lock().unwrap() = None;
    }
}

#[tauri::command]
pub(crate) async fn scan_discover(window: tauri::WebviewWindow) -> Result<Vec<Device>, String> {
    main_only(&window)?;
    tokio::task::spawn_blocking(|| {
        let mut session = Session::new();
        session.run(None, None)?;
        Ok(session.devices)
    })
    .await
    .map_err(|_| "driver")?
}

#[tauri::command]
pub(crate) async fn scan_connect(
    window: tauri::WebviewWindow,
    id: String,
) -> Result<Vec<Source>, String> {
    main_only(&window)?;
    tokio::task::spawn_blocking(move || {
        let mut session = Session::new();
        session.run(Some(&id), None)?;
        if session.sources.is_empty() {
            return Err("unsupported".into());
        }
        Ok(session.sources)
    })
    .await
    .map_err(|_| "driver")?
}

#[tauri::command]
pub(crate) async fn scan_start(
    window: tauri::WebviewWindow,
    job: String,
    id: String,
    settings: Settings,
    pages: Channel<Response>,
) -> Result<(), String> {
    main_only(&window)?;
    if !(1..=100).contains(&settings.limit)
        || !(1..=600).contains(&settings.dpi)
        || !(matches!(settings.color, -1 | 0 | 2 | 3 | 100))
        || !(matches!(settings.paper, -1 | 0 | 1 | 3 | 10 | 11 | 100))
        || (settings.duplex && !settings.feeder)
        || job.is_empty()
        || job.len() > 64
    {
        return Err("settings".into());
    }
    let mut session = Session::new();
    session.channel = Some(pages);
    let lease = {
        let mut active = ACTIVE.lock().unwrap();
        if active.is_some() {
            return Err("busy".into());
        }
        *active = Some((job, session.cancel.clone()));
        Lease
    };
    tokio::task::spawn_blocking(move || {
        let _lease = lease;
        let result = session.run(Some(&id), Some(&settings));
        // End marker travels on the same ordered channel as the binary pages.
        // The invoke response alone can overtake a large page in WebView2.
        let status = if session.cancel.load(Ordering::Acquire) {
            "cancelled".into()
        } else if let Some(error) = session.error.or_else(|| result.err()) {
            error
        } else if session.count == 0 {
            "empty".into()
        } else {
            "ok".into()
        };
        session
            .channel
            .unwrap()
            .send(Response::new(status.into_bytes()))
            .map_err(|_| "driver".into())
    })
    .await
    .map_err(|_| "driver")?
}

#[tauri::command]
pub(crate) fn scan_cancel(window: tauri::WebviewWindow, job: String) -> Result<(), String> {
    main_only(&window)?;
    if let Some((id, cancel)) = ACTIVE.lock().unwrap().as_ref() {
        if job == *id {
            cancel.store(true, Ordering::Release);
        }
    }
    Ok(())
}
