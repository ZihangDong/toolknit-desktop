use super::{cycle_annotation, mark, request_stop, start_profile_hotkey, toggle_pause};
use crate::native_runtime::{shortcuts, toolknit_app_data_dir};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const DEFAULT_PAUSE: &str = "Ctrl+Alt+Shift+F9";
const DEFAULT_STOP: &str = "Ctrl+Alt+Shift+F10";
const DEFAULT_MARK: &str = "Ctrl+Alt+Shift+F11";
const DEFAULT_START: &str = "Ctrl+Alt+Shift+F8";
const DEFAULT_ANNOTATION: &str = "Ctrl+Alt+Shift+F12";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Pause,
    Stop,
    Mark,
    Start,
    Annotate,
}

impl Action {
    const ALL: [Self; 5] = [
        Self::Pause,
        Self::Stop,
        Self::Mark,
        Self::Start,
        Self::Annotate,
    ];

    fn index(self) -> usize {
        match self {
            Self::Pause => 0,
            Self::Stop => 1,
            Self::Mark => 2,
            Self::Start => 3,
            Self::Annotate => 4,
        }
    }

    pub(in crate::native_runtime) fn invoke(self, app: &AppHandle) {
        match self {
            Self::Pause => toggle_pause(app),
            Self::Stop => request_stop(app),
            Self::Mark => mark(app),
            Self::Start => start_profile_hotkey(app),
            Self::Annotate => cycle_annotation(app),
        }
    }
}

impl From<Action> for shortcuts::Action {
    fn from(action: Action) -> Self {
        match action {
            Action::Start => Self::RecordingStart,
            Action::Pause => Self::RecordingPause,
            Action::Stop => Self::RecordingStop,
            Action::Mark => Self::RecordingMark,
            Action::Annotate => Self::RecordingAnnotate,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    pause: Option<String>,
    stop: Option<String>,
    mark: Option<String>,
    start: Option<String>,
    annotate: Option<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            pause: Some(DEFAULT_PAUSE.into()),
            stop: Some(DEFAULT_STOP.into()),
            mark: Some(DEFAULT_MARK.into()),
            start: Some(DEFAULT_START.into()),
            annotate: Some(DEFAULT_ANNOTATION.into()),
        }
    }
}

impl Preferences {
    fn binding(&mut self, action: Action) -> &mut Option<String> {
        match action {
            Action::Pause => &mut self.pause,
            Action::Stop => &mut self.stop,
            Action::Mark => &mut self.mark,
            Action::Start => &mut self.start,
            Action::Annotate => &mut self.annotate,
        }
    }
}

fn preference_path() -> Result<PathBuf, String> {
    Ok(toolknit_app_data_dir()?.join("screen-recording-hotkeys.json"))
}

fn preferences() -> Preferences {
    preference_path()
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn store(preferences: &Preferences) -> Result<(), String> {
    let path = preference_path()?;
    fs::create_dir_all(path.parent().ok_or("shortcut:storage")?).map_err(|_| "shortcut:storage")?;
    let bytes = serde_json::to_vec(preferences).map_err(|_| "shortcut:storage")?;
    let temporary = path.with_extension("json.tmp");
    let written = fs::write(&temporary, bytes).and_then(|_| fs::rename(&temporary, &path));
    if written.is_err() {
        let _ = fs::remove_file(temporary);
    }
    written.map_err(|_| "shortcut:storage".into())
}

#[derive(Clone, Default)]
struct Binding {
    registered: Option<Shortcut>,
    error: Option<String>,
}

#[derive(Default)]
pub(crate) struct HotkeyState(Mutex<[Binding; 5]>);

fn registered(app: &AppHandle, action: Action) -> Binding {
    let state = app.state::<HotkeyState>();
    let bindings = state.0.lock().unwrap_or_else(|error| error.into_inner());
    bindings[action.index()].clone()
}

fn set_binding(app: &AppHandle, action: Action, binding: Binding) {
    let state = app.state::<HotkeyState>();
    state.0.lock().unwrap_or_else(|error| error.into_inner())[action.index()] = binding;
}

fn register(app: &AppHandle, action: Action, wanted: Option<Shortcut>) -> Result<(), String> {
    let previous = registered(app, action).registered;
    if previous != wanted {
        let system = app.global_shortcut();
        if let Some(shortcut) = wanted {
            shortcuts::require_registrable(shortcut)?;
            if system.is_registered(shortcut) {
                return Err("shortcut:in-use".into());
            }
            system
                .on_shortcut(shortcut, move |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        action.invoke(app);
                    }
                })
                .map_err(|_| "shortcut:in-use")?;
        }
        if let Some(shortcut) = previous {
            if system.unregister(shortcut).is_err() {
                if let Some(new) = wanted {
                    let _ = system.unregister(new);
                }
                return Err("shortcut:failed".into());
            }
        }
    }
    set_binding(
        app,
        action,
        Binding {
            registered: wanted,
            error: None,
        },
    );
    Ok(())
}

pub(in crate::native_runtime) fn initialize(app: &AppHandle) {
    for action in Action::ALL {
        let result = apply_scope(app, action, shortcuts::is_global(action.into()));
        if let Err(error) = result {
            let mut binding = registered(app, action);
            binding.error = Some(error);
            set_binding(app, action, binding);
        }
    }
}

pub(in crate::native_runtime) fn apply_scope(
    app: &AppHandle,
    action: Action,
    global: bool,
) -> Result<(), String> {
    let wanted = preferences()
        .binding(action)
        .as_deref()
        .filter(|_| global)
        .map(shortcuts::validate)
        .transpose()?;
    register(app, action, wanted)
}

pub(in crate::native_runtime) fn unregister(app: &AppHandle) -> Result<(), String> {
    for action in Action::ALL {
        register(app, action, None)?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct Update {
    shortcut: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Status {
    shortcut: Option<String>,
    registered: bool,
    error: Option<String>,
}

fn save(
    app: &AppHandle,
    action: Action,
    mut preferences: Preferences,
    update: Update,
) -> Result<Status, String> {
    let previous = registered(app, action);
    let wanted = update
        .shortcut
        .as_deref()
        .map(shortcuts::validate)
        .transpose()?;
    let registration = if shortcuts::is_global(action.into()) {
        register(app, action, wanted)
    } else {
        Ok(())
    };
    let warning = match registration {
        Err(error) if matches!(error.as_str(), "shortcut:input-method" | "shortcut:in-use") => {
            register(app, action, None)?;
            Some(error)
        }
        result => {
            result?;
            None
        }
    };
    *preferences.binding(action) = update.shortcut;
    if let Err(error) = store(&preferences) {
        register(app, action, previous.registered)?;
        set_binding(app, action, previous);
        return Err(error);
    }
    let mut binding = registered(app, action);
    binding.error = warning;
    set_binding(app, action, binding.clone());
    shortcuts::notify(app);
    Ok(status(preferences, action, binding))
}

fn status(mut preferences: Preferences, action: Action, binding: Binding) -> Status {
    Status {
        shortcut: preferences.binding(action).take(),
        registered: binding.registered.is_some(),
        error: binding.error,
    }
}

#[tauri::command]
pub(crate) async fn screen_recording_hotkey(
    app: AppHandle,
    window: WebviewWindow,
    action: Action,
    update: Option<Update>,
) -> Result<Status, String> {
    if window.label() != "main" {
        return Err("shortcut:unavailable".into());
    }
    if let Some(update) = update {
        shortcuts::on_main_thread(&app, move |app| save(app, action, preferences(), update)).await
    } else {
        Ok(status(preferences(), action, registered(&app, action)))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::native_runtime::core_runtime::TEST_TOOLKNIT_APP_DATA_DIR;
    use crate::native_runtime::screen_recording::{
        history, profiles, toolbar, Annotation, AudioOptions, Phase, RecordingOptions,
        RecordingState,
    };
    use std::{mem::size_of, time::Duration};
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::UI::{
            Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
                KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_F20, VK_F21, VK_F22, VK_F23, VK_F24, VK_LCONTROL,
                VK_LMENU, VK_LSHIFT,
            },
            WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, IsIconic, IsWindowVisible, SetWindowPos,
                HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, WINDOW_STYLE,
                WS_EX_NOACTIVATE, WS_POPUP,
            },
        },
    };

    #[test]
    #[ignore = "requires an interactive Windows desktop and FFmpeg to decode the result"]
    fn native_hidden_window_recording_hotkeys() {
        let ffmpeg = std::env::var_os("TOOLKNIT_RECORDING_TEST_FFMPEG")
            .expect("set TOOLKNIT_RECORDING_TEST_FFMPEG");
        let mut nonce = [0; 8];
        getrandom::getrandom(&mut nonce).unwrap();
        let name = format!("toolknit-hotkey-test-{}", hex::encode(nonce));
        let directory = crate::test_temp_dir().join(&name);
        fs::create_dir(&directory).unwrap();
        TEST_TOOLKNIT_APP_DATA_DIR.set(directory.clone()).unwrap();
        let test_directory = directory.clone();
        let mut context = tauri::generate_context!();
        context.config_mut().identifier = format!("com.toolknit.{name}");
        context.config_mut().app.windows[0].visible = false;
        let app = tauri::Builder::default()
            .any_thread()
            .manage(RecordingState::default())
            .manage(HotkeyState::default())
            .manage(toolbar::ToolbarState::default())
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .invoke_handler(tauri::generate_handler![toolbar::screen_recording_toolbar])
            .setup(move |app| {
                let app = app.handle().clone();
                let path = test_directory.join("recording.mp4");
                let ffmpeg = ffmpeg.clone();
                let title = name.clone();
                tauri::async_runtime::spawn(async move {
                    match exercise(&app, title, path, ffmpeg).await {
                        Ok(()) => app.exit(0),
                        Err(error) => {
                            eprintln!("Background recording hotkey test failed: {error}");
                            app.exit(1);
                        }
                    }
                });
                Ok(())
            })
            .build(context)
            .unwrap();
        let code = app.run_return(|_, _| {});
        for file in fs::read_dir(&directory).into_iter().flatten().flatten() {
            if file.file_type().is_ok_and(|kind| kind.is_file()) {
                let _ = fs::remove_file(file.path());
            }
        }
        let _ = fs::remove_dir(directory);
        assert_eq!(code, 0);
    }

    async fn exercise(
        app: &AppHandle,
        title: String,
        path: PathBuf,
        ffmpeg: std::ffi::OsString,
    ) -> Result<(), String> {
        let fixture_title = title.clone();
        let source_window = shortcuts::on_main_thread(app, move |app| {
            for (action, shortcut) in [
                (Action::Pause, "Ctrl+Alt+Shift+F23"),
                (Action::Stop, "Ctrl+Alt+Shift+F24"),
                (Action::Mark, "Ctrl+Alt+Shift+F22"),
                (Action::Start, "Ctrl+Alt+Shift+F21"),
                (Action::Annotate, "Ctrl+Alt+Shift+F20"),
            ] {
                register(app, action, Some(shortcuts::validate(shortcut)?))?;
            }
            let title = HSTRING::from(fixture_title);
            let window = unsafe {
                CreateWindowExW(
                    WS_EX_NOACTIVATE,
                    w!("STATIC"),
                    PCWSTR(title.as_ptr()),
                    WS_POPUP | WINDOW_STYLE(0x6),
                    120,
                    120,
                    352,
                    216,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if window.0 == 0 {
                return Err("Could not create the recording fixture window".into());
            }
            if let Err(error) = unsafe {
                SetWindowPos(
                    window,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                )
            } {
                let _ = unsafe { DestroyWindow(window) };
                return Err(error.to_string());
            }
            Ok(window.0)
        })
        .await?;
        let result = async {
            use windows_capture::window::Window;
            let source = Window::from_name(&title).map_err(|error| error.to_string())?;
            let pid = source.process_id().map_err(|error| error.to_string())?;
            let key = format!("window:{pid}:{source_window:x}");
            let output = path.to_str().ok_or("Invalid test output path")?.to_owned();
            profiles::save(profiles::Profile {
                id: String::new(), name: "QA preset".to_owned(), source: key, title: Some(title),
                region: None, path: output, audio: AudioOptions::default(), options: RecordingOptions::default()
            })?;
            press(VK_F21)?;
            wait_for_phase(app, Phase::Recording).await?;
            let main = app.get_webview_window("main").ok_or("Main window missing")?;
            let hwnd = windows::Win32::Foundation::HWND(main.hwnd().map_err(|error| error.to_string())?.0 as isize);
            if unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() } {
                return Err("Main window must be hidden or minimized for the test".into());
            }
            tokio::time::sleep(Duration::from_millis(600)).await;
            press(VK_F20)?;
            tokio::time::timeout(Duration::from_secs(2), async {
                while app.state::<RecordingState>().lock().status().annotation != Annotation::Arrow {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }).await.map_err(|_| "Recording annotation shortcut did not fire")?;
            press(VK_F22)?;
            tokio::time::timeout(Duration::from_secs(2), async {
                while app.state::<RecordingState>().lock().status().marker_count != 1 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }).await.map_err(|_| "Recording marker shortcut did not fire")?;
            press(VK_F23)?;
            wait_for_phase(app, Phase::Paused).await?;
            let paused = app.state::<RecordingState>().lock().status().elapsed_ms;
            tokio::time::sleep(Duration::from_millis(1_300)).await;
            if app.state::<RecordingState>().lock().status().elapsed_ms != paused {
                return Err("The recording clock ran during the pause".into());
            }
            press(VK_F23)?;
            wait_for_phase(app, Phase::Recording).await?;
            tokio::time::sleep(Duration::from_millis(600)).await;
            press(VK_F24)?;
            wait_for_phase(app, Phase::Saved).await?;
            let history = history::list()?;
            let status = app.state::<RecordingState>().lock().status();
            let saved = PathBuf::from(status.path.ok_or("Missing output")?);
            if saved.parent() != path.parent() || history.len() != 1 || !(1_100..1_900).contains(&status.elapsed_ms) {
                return Err(format!("Unexpected output or duration ({} ms)", status.elapsed_ms));
            }
            if history::detail(history[0].id)?.1.len() != 1 {
                return Err("Recording marker was not saved in history".into());
            }
            let response = std::process::Command::new(ffmpeg)
                .args(["-v", "error", "-i"]).arg(saved)
                .args(["-f", "null", "-"]).output().map_err(|error| error.to_string())?;
            if !response.status.success() {
                return Err(String::from_utf8_lossy(&response.stderr).into_owned());
            }
            println!("Global shortcuts paused, resumed and saved a decodable MP4 with the main window hidden ({} ms of recording).", status.elapsed_ms);
            Ok(())
        }.await;
        let cleanup = shortcuts::on_main_thread(app, move |app| {
            let _ = unregister(app);
            unsafe { DestroyWindow(windows::Win32::Foundation::HWND(source_window)) }
                .map_err(|error| error.to_string())
        })
        .await;
        result.and(cleanup)
    }

    async fn wait_for_phase(app: &AppHandle, target: Phase) -> Result<(), String> {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = app.state::<RecordingState>().lock().status();
                if current.phase == target {
                    return Ok(());
                }
                if current.phase == Phase::Failed {
                    return Err(current.error.unwrap_or("Recording failed").to_string());
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .map_err(|_| format!("Timed out waiting for {}", serde_json::json!(target)))?
    }

    fn press(key: VIRTUAL_KEY) -> Result<(), String> {
        let input = |key, flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        };
        let keys = [VK_LCONTROL, VK_LMENU, VK_LSHIFT, key];
        let events = keys
            .into_iter()
            .map(|key| input(key, KEYBD_EVENT_FLAGS(0)))
            .chain(
                keys.into_iter()
                    .rev()
                    .map(|key| input(key, KEYEVENTF_KEYUP)),
            )
            .collect::<Vec<_>>();
        if unsafe { SendInput(&events, size_of::<INPUT>() as i32) } as usize != events.len() {
            return Err("Windows rejected keyboard input for the acceptance test".into());
        }
        Ok(())
    }
}
