use super::*;
use serde_json::Value;
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Fixture {
    large: AtomicBool,
    frames: AtomicU64,
    hold_capture: AtomicBool,
    pending_status: Arc<AtomicU64>,
    pub(super) fail_prewarm_once: AtomicBool,
    pub(super) fail_history_once: AtomicBool,
    pub(super) isolate_clipboard: AtomicBool,
    pub(super) clipboard_writes: AtomicU64,
    png: Option<Vec<u8>>,
    cached: Mutex<HashMap<bool, (Desktop, Vec<u8>)>>,
}
impl Fixture {
    pub fn from_png(png: Vec<u8>) -> Self {
        Self {
            png: Some(png),
            ..Self::default()
        }
    }
    pub fn capture(&self) -> Result<(Desktop, Vec<u8>), String> {
        self.frames.fetch_add(1, Ordering::SeqCst);
        let until = Instant::now() + Duration::from_secs(3);
        while self.hold_capture.load(Ordering::Acquire) {
            if Instant::now() > until {
                return Err("test:capture-hold-timeout".into());
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        if let Some(png) = &self.png {
            let image = image::load_from_memory(png).map_err(|_| "test:fixture-image")?;
            let bounds = Rect {
                x: -16000,
                y: -16000,
                width: image.width(),
                height: image.height(),
            };
            return Ok((
                Desktop {
                    bounds: bounds.clone(),
                    windows: vec![],
                    monitors: vec![bounds],
                },
                png.clone(),
            ));
        }
        // The pixels are fixed. Encoding them once per size keeps the lifecycle
        // benchmark from spending minutes regenerating identical debug PNGs.
        let large = self.large.load(Ordering::Acquire);
        let mut cached = lock(&self.cached);
        if let Some(frame) = cached.get(&large) {
            return Ok(frame.clone());
        }
        let (width, height) = if large {
            (3840u32, 2160u32)
        } else {
            (1920u32, 1080u32)
        };
        let image = image::RgbaImage::from_fn(width, height, |x, y| {
            image::Rgba([
                if x % 19 < 3 && y % 24 < 15 { 30 } else { 245 },
                (x % 256) as u8,
                (y % 256) as u8,
                255,
            ])
        });
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let bounds = Rect {
            x: -16000,
            y: -16000,
            width,
            height,
        };
        let frame = (
            Desktop {
                bounds: bounds.clone(),
                windows: vec![bounds.clone()],
                monitors: vec![bounds],
            },
            png.into_inner(),
        );
        cached.insert(large, frame.clone());
        Ok(frame)
    }
}

#[test]
#[ignore = "explicit real WebView2 screenshot startup; synthetic pixels, no foreground or user data"]
fn screenshot_webview_startup() {
    const TEST: &str =
        "native_runtime::quick_screenshot::native_startup_tests::screenshot_webview_startup";
    if std::env::var_os("TOOLKNIT_SHOT_ISOLATED").is_none() {
        let run = std::env::temp_dir();
        let stdout = run.join("screenshot-startup.stdout.log");
        let stderr = run.join("screenshot-startup.stderr.log");
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                TEST,
                "--ignored",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("TOOLKNIT_SHOT_ISOLATED", "1")
            .env("TOOLKNIT_SCREENSHOT_TIMING", "1")
            .stdout(std::fs::File::create(&stdout).unwrap())
            .stderr(std::fs::File::create(&stderr).unwrap())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(180);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() > deadline {
                let _ = child.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        let status = child.wait().unwrap();
        let stdout = std::fs::read_to_string(stdout).unwrap();
        let stderr = std::fs::read_to_string(stderr).unwrap();
        assert!(status.success(), "{stdout}\n{stderr}");
        print!("{stdout}{stderr}");
        assert!(
            !stderr
                .lines()
                .any(|line| line.contains("PostMessage failed") && line.contains("0x80070578")),
            "WebView callback dispatched after native shell destruction"
        );
        return;
    }
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "com.toolknit.screenshot-startup-test".into();
    context.config_mut().app.windows.clear();
    context.config_mut().app.app_directories_override =
        Some(tauri::utils::config::AppDirectoriesOverride::Root(
            std::env::temp_dir().join("screenshot-app-directories"),
        ));
    let report = Arc::new(Mutex::new(None));
    let result = report.clone();
    let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        quick_screenshot,
        quick_screenshot_image,
        super::super::local_ocr::runtime::local_ocr
    ];
    let logs = std::env::temp_dir().join("screenshot-startup-logs");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(ScreenshotState::default())
        .manage(Fixture::default())
        .manage(super::super::local_ocr::OcrState::default())
        .manage(crate::clipboard_history::ClipboardHistoryState::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(
            tauri_plugin_log::Builder::default()
                .clear_targets()
                .targets([tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Folder {
                        path: logs.clone(),
                        file_name: Some("toolknit-desktop".into()),
                    },
                )])
                .build(),
        )
        .invoke_handler(move |invoke| {
            if invoke.message.command() == "local_translation" {
                let pending = invoke
                    .message
                    .webview()
                    .state::<Fixture>()
                    .pending_status
                    .clone();
                pending.fetch_add(1, Ordering::AcqRel);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(800)).await;
                    invoke
                        .resolver
                        .resolve(serde_json::json!({"ready":false,"targetLanguage":"zh-Hans"}));
                    pending.fetch_sub(1, Ordering::AcqRel);
                });
                return true;
            }
            handler(invoke)
        })
        .setup(move |app| {
            register_shortcut(app.handle(), Some("Alt+Q"))?;
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let exercise_app = app.clone();
                let outcome =
                    tauri::async_runtime::spawn(
                        async move { exercise(&exercise_app, &logs).await },
                    )
                    .await
                    .unwrap_or_else(|error| Err(format!("screenshot test task failed: {error}")));
                *lock(&result) = Some(outcome);
                app.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    let running = report.clone();
    assert_eq!(
        app.run_return(move |_, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if lock(&running).is_none() {
                    api.prevent_exit();
                }
            }
        }),
        0
    );
    lock(&report).take().expect("startup test result").unwrap();
}

// Keep delayed status replies racing with cancellation and subsequent sessions.
// Only drain them at a native shell teardown, before WRY loses the target HWND.
async fn drain_status_replies(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window(CAPTURE_LABEL)
        .ok_or("test:no-shell")?;
    let fixture = app.state::<Fixture>();
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        let cleared = eval(&window, "document.getElementById('shotDesktop').getAttribute('src') === null && document.getElementById('shotCanvas').width === 1").await?;
        if cleared == true && fixture.pending_status.load(Ordering::Acquire) == 0 {
            // A final WebView round trip lets the dispatch queue process the last reply.
            eval(&window, "true").await?;
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("test:pending-status-at-teardown".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn exercise(app: &tauri::AppHandle, logs: &std::path::Path) -> Result<(), String> {
    lock(&app.state::<ScreenshotState>().inner).context =
        serde_json::json!({"lang":"zh","theme":"light"});
    let state = app.state::<ScreenshotState>();
    let fixture = app.state::<Fixture>();
    fixture.fail_prewarm_once.store(true, Ordering::Release);
    let warmup_id = operation::operation(None).unwrap();
    let failed = operation::scope(
        Some(warmup_id.clone()),
        startup::ensure_window(app, startup::CaptureWindowUse::Prewarm),
    )
    .await;
    assert_eq!(failed.unwrap_err(), "screenshot:window-failed");
    assert!(app.get_webview_window(CAPTURE_LABEL).is_none());
    assert_eq!(fixture.frames.load(Ordering::Acquire), 0);
    press_alt_q()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let active_id = loop {
        if let Some(id) = lock(&state.inner)
            .session
            .as_ref()
            .filter(|session| session.ready)
            .and_then(|session| session.operation_id.clone())
        {
            break id;
        }
        if Instant::now() > deadline {
            return Err("startup:shortcut-after-failed-prewarm-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    let warmup = operation_entries(logs, &warmup_id)?;
    assert!(warmup
        .iter()
        .any(|entry| entry["stage"] == "capture-window-prewarm" && entry["outcome"] == "warning"));
    let active = operation_entries(logs, &active_id)?;
    assert!(active
        .iter()
        .any(|entry| entry["stage"] == "capture-window-build" && entry["outcome"] == "ok"));
    assert!(active
        .iter()
        .any(|entry| entry["stage"] == "editor-ready" && entry["outcome"] == "ok"));
    println!(
        "SCREENSHOT_PREWARM_RECOVERY Alt+Q rebuilt the WebView after an injected prewarm failure"
    );
    exercise_copy_with_history_failure(app, logs, &active_id).await?;
    drain_status_replies(app).await?;
    if let Some(toast) = app.get_webview_window(feedback::LABEL) {
        toast.destroy().map_err(|_| "test:destroy-toast")?;
    }
    app.get_webview_window(CAPTURE_LABEL)
        .unwrap()
        .destroy()
        .map_err(|_| "test:destroy")?;
    let deadline = Instant::now() + Duration::from_secs(3);
    while app.get_webview_window(CAPTURE_LABEL).is_some() {
        if Instant::now() > deadline {
            return Err("test:destroy-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let frames = fixture.frames.load(Ordering::Acquire);
    startup::ensure_window(app, startup::CaptureWindowUse::Prewarm).await?;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !app
        .state::<ScreenshotState>()
        .capture_prepared
        .load(Ordering::Acquire)
    {
        if Instant::now() > deadline {
            return Err("startup:prepare-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        lock(&app.state::<ScreenshotState>().inner)
            .session
            .is_none(),
        "prewarming must not capture pixels"
    );
    assert_eq!(fixture.frames.load(Ordering::Acquire), frames);
    for run in 0..100 {
        let large = (30..60).contains(&run);
        app.state::<Fixture>().large.store(large, Ordering::Release);
        let started = Instant::now();
        begin(app).await?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if lock(&app.state::<ScreenshotState>().inner)
                .session
                .as_ref()
                .is_some_and(|s| s.ready)
            {
                break;
            }
            if Instant::now() > deadline {
                return Err("startup:ready-timeout".into());
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        println!(
            "WEBVIEW_STARTUP {} {:.2}ms",
            if run == 0 {
                "prepared-first"
            } else if large {
                "4k"
            } else {
                "1080p"
            },
            started.elapsed().as_secs_f64() * 1000.0
        );
        let window = app.get_webview_window(CAPTURE_LABEL).unwrap();
        if run == 0 {
            exercise_diagnostics(app, &window, logs).await?;
        }
        assert!(
            quick_screenshot_image(app.clone(), window.clone(), 0)
                .await
                .is_err(),
            "a stale session cannot read pixels"
        );
        finish_session(app, Some(0));
        assert!(
            lock(&app.state::<ScreenshotState>().inner)
                .session
                .as_ref()
                .is_some_and(|s| s.ready),
            "a stale timeout cannot cancel the active session"
        );
        assert!(
            !app.state::<ScreenshotState>()
                .ending
                .load(Ordering::Acquire),
            "a stale timeout must not retain the exit gate"
        );
        if run == 0 || run == 30 {
            let pixels=eval(&window,"(() => {const i=document.getElementById('shotDesktop');const c=document.createElement('canvas');c.width=1;c.height=1;const x=c.getContext('2d');x.drawImage(i,10,10,1,1,0,0,1,1);return {width:i.naturalWidth,height:i.naturalHeight,pixel:[...x.getImageData(0,0,1,1).data]};})()").await?;
            assert_eq!(pixels["width"], if large { 3840 } else { 1920 });
            assert_eq!(pixels["height"], if large { 2160 } else { 1080 });
            assert_eq!(pixels["pixel"], serde_json::json!([245, 10, 10, 255]));
            let session = lock(&app.state::<ScreenshotState>().inner)
                .session
                .as_ref()
                .unwrap()
                .id;
            window
                .emit("screenshot-opened", session)
                .map_err(|_| "test:emit")?;
            tokio::time::sleep(Duration::from_millis(25)).await;
            assert!(
                lock(&app.state::<ScreenshotState>().inner)
                    .session
                    .as_ref()
                    .unwrap()
                    .ready
            );
        }
        assert!(
            !app.get_webview_window(CAPTURE_LABEL)
                .unwrap()
                .is_visible()
                .unwrap(),
            "test never displays desktop pixels or activates a window"
        );
        if run % 2 == 0 {
            eval(&window,"document.getElementById('shotCanvas').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true").await?;
            let until = Instant::now() + Duration::from_secs(2);
            while lock(&app.state::<ScreenshotState>().inner)
                .session
                .is_some()
            {
                if Instant::now() > until {
                    return Err("startup:escape-cancel-timeout".into());
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        } else {
            finish(app);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(lock(&app.state::<ScreenshotState>().inner)
            .session
            .is_none());
        let cleared=eval(&window,"({source:document.getElementById('shotDesktop').getAttribute('src'),width:document.getElementById('shotCanvas').width,toolbar:document.getElementById('shotToolbar').hidden})").await?;
        assert!(cleared["source"].is_null());
        assert_eq!(cleared["width"], 1);
        assert_eq!(cleared["toolbar"], true);
    }
    assert_eq!(
        app.webview_windows().len(),
        1,
        "repeated capture reuses one shell"
    );
    drain_status_replies(app).await?;
    let old = app.get_webview_window(CAPTURE_LABEL).unwrap();
    old.destroy().map_err(|_| "test:destroy")?;
    let deadline = Instant::now() + Duration::from_secs(3);
    while app.get_webview_window(CAPTURE_LABEL).is_some() {
        if Instant::now() > deadline {
            return Err("test:destroy-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let started = Instant::now();
    begin(app).await?;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !lock(&app.state::<ScreenshotState>().inner)
        .session
        .as_ref()
        .is_some_and(|s| s.ready)
    {
        if Instant::now() > deadline {
            return Err("test:cold-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    println!(
        "WEBVIEW_STARTUP cold-fallback {:.2}ms",
        started.elapsed().as_secs_f64() * 1000.0
    );
    finish(app);
    app.state::<Fixture>()
        .hold_capture
        .store(true, Ordering::Release);
    assert!(
        startup::capture_with_timeout(app, Duration::from_millis(25))
            .await
            .is_err()
    );
    assert!(app
        .state::<ScreenshotState>()
        .capture_worker
        .load(Ordering::Acquire));
    assert_eq!(
        startup::capture_with_timeout(app, Duration::from_millis(25))
            .await
            .err()
            .as_deref(),
        Some("screenshot:busy")
    );
    app.state::<Fixture>()
        .hold_capture
        .store(false, Ordering::Release);
    let until = Instant::now() + Duration::from_secs(3);
    while app
        .state::<ScreenshotState>()
        .capture_worker
        .load(Ordering::Acquire)
    {
        if Instant::now() > until {
            return Err("startup:capture-worker-stuck".into());
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(startup::capture_with_timeout(app, Duration::from_secs(2))
        .await
        .is_ok());
    drain_status_replies(app).await?;
    println!("WEBVIEW_LIFECYCLE 100 sessions: dimensions/pixels, Escape cancellation, stale ticket, duplicate notification, release, single shell and bounded worker recovery passed");
    Ok(())
}

async fn exercise_copy_with_history_failure(
    app: &tauri::AppHandle,
    logs: &std::path::Path,
    operation_id: &str,
) -> Result<(), String> {
    super::super::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
        .set(std::env::temp_dir().join("screenshot-test-app-data"))
        .map_err(|_| "test:appdata-override")?;
    let fixture = app.state::<Fixture>();
    fixture.isolate_clipboard.store(true, Ordering::Release);
    fixture.fail_history_once.store(true, Ordering::Release);
    let state = app.state::<ScreenshotState>();
    let (session, image) = {
        let inner = lock(&state.inner);
        let session = inner.session.as_ref().unwrap();
        (
            session.id,
            format!(
                "data:image/png;base64,{}",
                STANDARD.encode(session.png.as_slice())
            ),
        )
    };
    store_preferences(&Preferences {
        history: true,
        ..Preferences::default()
    })?;
    let result = quick_screenshot(
        app.clone(),
        app.get_webview_window(CAPTURE_LABEL).unwrap(),
        serde_json::json!({
            "action": "confirm", "session": session, "image": image,
        }),
    )
    .await;
    store_preferences(&Preferences::default())?;
    assert_eq!(result?, Value::Null);
    assert_eq!(fixture.clipboard_writes.load(Ordering::Acquire), 1);
    assert!(lock(&state.inner).session.is_none());
    assert!(app.get_webview_window(HISTORY_LABEL).is_none());
    let entries = operation_entries(logs, operation_id)?;
    assert!(entries
        .iter()
        .any(|entry| entry["stage"] == "copy" && entry["outcome"] == "ok"));
    assert!(entries
        .iter()
        .any(|entry| entry["stage"] == "history-window-build"
            && entry["outcome"] == "warning"
            && entry["errorId"] == "TK-SHOT-002"));
    println!("SCREENSHOT_COPY_RECOVERY Copy finished successfully after a history window creation failure");
    Ok(())
}

fn operation_entries(logs: &std::path::Path, operation_id: &str) -> Result<Vec<Value>, String> {
    log::logger().flush();
    let entries = super::super::core_runtime::native_log::operation(logs, operation_id)
        .map_err(|error| error.to_string())?
        .0;
    Ok(entries
        .into_iter()
        .map(|entry| serde_json::to_value(entry).unwrap())
        .collect())
}

fn press_alt_q() -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VK_LMENU, VK_Q,
    };
    let key = |key, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                dwFlags: flags,
                ..Default::default()
            },
        },
    };
    let events = [
        key(VK_LMENU, KEYBD_EVENT_FLAGS(0)),
        key(VK_Q, KEYBD_EVENT_FLAGS(0)),
        key(VK_Q, KEYEVENTF_KEYUP),
        key(VK_LMENU, KEYEVENTF_KEYUP),
    ];
    if unsafe { SendInput(&events, std::mem::size_of::<INPUT>() as i32) } as usize != events.len() {
        return Err("test:send-input-failed".into());
    }
    Ok(())
}

async fn exercise_diagnostics(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    logs: &std::path::Path,
) -> Result<(), String> {
    let state = app.state::<ScreenshotState>();
    let (session, operation_id, image) = {
        let inner = lock(&state.inner);
        let active = inner.session.as_ref().unwrap();
        (
            active.id,
            active.operation_id.clone().unwrap(),
            format!(
                "data:image/png;base64,{}",
                STANDARD.encode(active.png.as_slice())
            ),
        )
    };
    let directory = std::env::temp_dir().join("not-a-screenshot-directory");
    std::fs::write(&directory, b"fixture").unwrap();
    let save = quick_screenshot(
        app.clone(),
        window.clone(),
        serde_json::json!({
            "action": "save", "session": session, "directory": directory, "image": image
        }),
    )
    .await;
    assert_eq!(save.unwrap_err(), "screenshot:save-failed");
    assert!(lock(&state.inner)
        .session
        .as_ref()
        .is_some_and(|active| active.id == session));

    let script = format!(
        r#"(() => {{
        window.__ocrFault = null;
        window.__TAURI_INTERNALS__.invoke('local_ocr', {{request: {{action: 'recognize', requestId: 'screenshot-diagnostic', session: {session}, image: 'invalid'}}}})
            .then(() => window.__ocrFault = 'unexpected-success', error => window.__ocrFault = String(error));
        return true;
    }})()"#
    );
    eval(window, &script).await?;
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        if let Some(code) = eval(window, "window.__ocrFault").await?.as_str() {
            assert_eq!(code, "ocr:invalid-image");
            break;
        }
        if Instant::now() > deadline {
            return Err("test:ocr-result-timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let entries = operation_entries(logs, &operation_id)?;
    assert!(
        entries
            .iter()
            .any(|entry| entry["stage"] == "editor-ready" && entry["outcome"] == "ok"),
        "{entries:?}"
    );
    assert!(entries
        .iter()
        .any(|entry| entry["stage"] == "save-write" && entry["errorId"] == "TK-SHOT-003"));
    assert!(entries.iter().any(|entry| entry["stage"] == "ocr-recognize"
        && entry["errorId"] == "TK-SHOT-004"
        && entry["codes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|code| code == "ocr:invalid-image")));
    assert!(!Value::Array(entries)
        .to_string()
        .contains("not-a-screenshot-directory"));
    println!("SCREENSHOT_DIAGNOSTICS save-write and OCR errors share the capture operation");
    Ok(())
}

async fn eval(window: &tauri::WebviewWindow, script: &str) -> Result<Value, String> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let send = Mutex::new(Some(send));
    window
        .eval_with_callback(script, move |value| {
            if let Some(send) = lock(&send).take() {
                let _ = send.send(value);
            }
        })
        .map_err(|_| "test:eval")?;
    let value = tokio::time::timeout(Duration::from_secs(4), receive)
        .await
        .map_err(|_| "test:eval-timeout")?
        .map_err(|_| "test:eval-closed")?;
    serde_json::from_str(&value).map_err(|_| "test:eval-json".into())
}
