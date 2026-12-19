use super::*;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[test]
#[ignore = "explicit isolated native shortcut and background-folder acceptance test"]
fn native_shortcut_registration_and_folder_worker() {
    const NAME: &str =
        "native_runtime::workbench::native_tests::native_shortcut_registration_and_folder_worker";
    if std::env::var_os("TOOLKNIT_WORKBENCH_NATIVE_CHILD").is_none() {
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                NAME,
                "--ignored",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("TOOLKNIT_WORKBENCH_NATIVE_CHILD", "1")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(55);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() > deadline {
                let _ = child.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        print!("{}", String::from_utf8_lossy(&output.stdout));
        return;
    }
    let mut context = tauri::generate_context!();
    context.config_mut().identifier =
        format!("com.toolknit.workbench-acceptance-{}", std::process::id());
    context.config_mut().app.windows.clear();
    let report = Arc::new(Mutex::new(None));
    let capture = report.clone();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(FolderState::default())
        .manage(LauncherState::default())
        .manage(super::super::core_runtime::ScreenPickerShortcutState::default())
        .manage(super::super::quick_screenshot::ScreenshotState::default())
        .manage(super::super::screen_recording::RecordingState::default())
        .manage(super::super::screen_recording::hotkeys::HotkeyState::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = exercise(&app).await;
                shutdown(&app);
                let _ = super::super::shortcuts::on_main_thread(&app, |app| {
                    super::super::shortcuts::set_enabled(app, false)
                })
                .await;
                let _ = launcher::dispatch(&app, json!({"action":"save","shortcut":null}));
                if let Ok(folder) = app_folder(&app) {
                    let _ = std::fs::remove_dir_all(folder);
                }
                *capture.lock().unwrap() = Some(result);
                app.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
    report.lock().unwrap().take().unwrap().unwrap();
}

async fn exercise(app: &tauri::AppHandle) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_SHIFT, VK_F10,
    };
    let settings_dir = app_folder(app)?.join("isolated-settings");
    std::fs::create_dir_all(&settings_dir).map_err(|error| error.to_string())?;
    super::super::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR
        .set(settings_dir.clone())
        .map_err(|_| "Isolated settings directory already set")?;
    let screenshot = "Ctrl+Alt+Shift+F7";
    let picker = "Ctrl+Alt+Shift+F8";
    std::fs::write(
        settings_dir.join("quick-screenshot.json"),
        json!({"shortcut":screenshot,"history":false}).to_string(),
    )
    .map_err(|error| error.to_string())?;
    std::fs::write(
        settings_dir.join("screen-picker-shortcut.json"),
        json!({"shortcut":picker}).to_string(),
    )
    .map_err(|error| error.to_string())?;
    let occupied = "Ctrl+Alt+Shift+F10";
    let recording_pause = "Ctrl+Alt+Shift+F19";
    let recording_stop = "Ctrl+Alt+Shift+F20";
    std::fs::write(
        settings_dir.join("screen-recording-hotkeys.json"),
        json!({"pause": recording_pause, "stop": recording_stop, "mark": null}).to_string(),
    )
    .map_err(|error| error.to_string())?;
    let modifiers = MOD_CONTROL | MOD_ALT | MOD_SHIFT;
    unsafe { RegisterHotKey(HWND(0), 42, modifiers, u32::from(VK_F10.0)) }
        .map_err(|error| error.to_string())?;
    let conflict = super::super::shortcuts::probe(app, occupied);
    let saved = launcher::dispatch(
        app,
        json!({"action":"save","shortcut":occupied,"allowConflict":true}),
    );
    unsafe { UnregisterHotKey(HWND(0), 42) }.map_err(|error| error.to_string())?;
    let saved = saved?;
    if conflict.err().as_deref() != Some("shortcut:in-use")
        || saved["shortcut"] != occupied
        || !saved["registered"].is_null()
        || saved["error"] != "shortcut:in-use"
    {
        return Err("An occupied Windows shortcut was not detected and saved as inactive".into());
    }
    let retried = launcher::dispatch(
        app,
        json!({"action":"save","shortcut":occupied,"allowConflict":true}),
    )?;
    if retried["registered"] != occupied || !retried["error"].is_null() {
        return Err("Saved shortcut did not register after conflict was released".into());
    }
    println!("Windows conflict check, save while occupied, and re-registration passed.");
    super::super::shortcuts::on_main_thread(app, move |app| {
        super::super::quick_screenshot::initialize(app);
        super::super::core_runtime::initialize_screen_picker_shortcut(app);
        super::super::screen_recording::hotkeys::initialize(app);
        let keys = [
            occupied,
            screenshot,
            picker,
            recording_pause,
            recording_stop,
        ];
        let system = app.global_shortcut();
        if !keys.iter().all(|key| system.is_registered(*key)) {
            return Err("Expected all five global shortcuts to register".into());
        }
        super::super::shortcuts::set_enabled(app, false)?;
        if super::super::shortcuts::enabled() || keys.iter().any(|key| system.is_registered(*key)) {
            return Err("Global switch did not release all system shortcuts".into());
        }
        for key in keys {
            super::super::shortcuts::probe(app, key)?;
        }
        super::super::shortcuts::set_enabled(app, true)?;
        if !keys.iter().all(|key| system.is_registered(*key)) {
            return Err("Global switch did not restore saved shortcuts".into());
        }
        use super::super::shortcuts::{is_global, set_scope, Action};
        set_scope(app, Action::RecordingPause, false)?;
        if is_global(Action::RecordingPause)
            || system.is_registered(recording_pause)
            || !is_global(Action::RecordingStop)
            || !system.is_registered(recording_stop)
        {
            return Err("Changing one recording shortcut changed another registration".into());
        }
        super::super::screen_recording::hotkeys::initialize(app);
        if system.is_registered(recording_pause) {
            return Err("Restarting shortcut registration ignored the saved scope".into());
        }
        set_scope(app, Action::RecordingPause, true)?;
        if !system.is_registered(recording_pause) {
            return Err("Re-enabling global scope did not restore the saved key".into());
        }
        Ok(())
    })
    .await?;
    println!("Global switch released all five Windows shortcuts and restored the saved bindings.");
    let status = launcher::dispatch(
        app,
        json!({"action":"save","shortcut":"Ctrl+Alt+Shift+F11"}),
    )?;
    if status["shortcut"] != "Ctrl+Alt+Shift+F11"
        || !app.global_shortcut().is_registered("Ctrl+Alt+Shift+F11")
    {
        return Err("System shortcut did not register".into());
    }
    if launcher::dispatch(app, json!({"action":"save","shortcut":"not-a-shortcut"})).is_ok() {
        return Err("Invalid shortcut accepted".into());
    }
    launcher::dispatch(app, json!({"action":"save","shortcut":null}))?;
    if app.global_shortcut().is_registered("Ctrl+Alt+Shift+F11") {
        return Err("System shortcut did not unregister".into());
    }
    let root =
        crate::test_temp_dir().join(format!("toolknit-workbench-native-{}", folders::next_id()));
    let input = root.join("input");
    let output = root.join("output");
    std::fs::create_dir_all(&input).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&output).map_err(|e| e.to_string())?;
    std::fs::write(input.join("existing.txt"), "baseline").map_err(|e| e.to_string())?;
    let rule = json!({"id":"acceptance","name":"Native acceptance","input":input,"output":output,"action":"archive-copy","format":"PNG","quality":"medium","enabled":true});
    folders::dispatch(app, json!({"action":"save","rule":rule}))?;
    folders::bootstrap(app);
    std::fs::write(input.join("new.txt"), "new file content").map_err(|e| e.to_string())?;
    let target = output.join("txt/new.txt");
    let deadline = Instant::now() + Duration::from_secs(18);
    while !target.exists() {
        if Instant::now() > deadline {
            return Err("Background worker did not process new file".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if std::fs::read_to_string(&target).map_err(|e| e.to_string())? != "new file content"
        || !input.join("new.txt").exists()
        || output.join("txt/existing.txt").exists()
    {
        return Err("Background file publication or baseline is incorrect".into());
    }
    tokio::time::sleep(Duration::from_secs(4)).await;
    let state = folders::dispatch(app, json!({"action":"list"}))?;
    if state["history"].as_array().map(Vec::len) != Some(1) {
        return Err("Background worker processed the same file more than once".into());
    }
    let mut paused = rule.clone();
    paused["enabled"] = json!(false);
    folders::dispatch(app, json!({"action":"save","rule":paused}))?;
    std::fs::write(input.join("paused.txt"), "skip while paused").map_err(|e| e.to_string())?;
    tokio::time::sleep(Duration::from_secs(7)).await;
    if output.join("txt/paused.txt").exists() {
        return Err("Paused rule processed a new file".into());
    }
    folders::dispatch(app, json!({"action":"save","rule":rule}))?;
    tokio::time::sleep(Duration::from_secs(7)).await;
    if output.join("txt/paused.txt").exists() {
        return Err("Resume failed to re-establish baseline".into());
    }
    folders::dispatch(app, json!({"action":"delete","id":"acceptance"}))?;
    shutdown(app);
    tokio::time::sleep(Duration::from_secs(4)).await;
    std::fs::remove_dir_all(&root).map_err(|e| e.to_string())?;
    let folder = app_folder(app)?;
    std::fs::remove_dir_all(folder).map_err(|e| e.to_string())?;
    println!("Native acceptance passed: registered/unregistered system shortcut, background copy, baseline, no duplicate jobs, pause, resume and preserved originals.");
    Ok(())
}
