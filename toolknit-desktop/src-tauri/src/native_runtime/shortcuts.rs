use super::{
    core_runtime, quick_screenshot, screen_recording, workbench, GlobalShortcutExt, Shortcut,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::OnceLock};
use tauri::{Emitter, WebviewWindow};
use tauri_plugin_global_shortcut::Modifiers;

pub(super) async fn on_main_thread<T: Send + 'static>(
    app: &tauri::AppHandle,
    operation: impl FnOnce(&tauri::AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(operation(&handle));
    })
    .map_err(|error| error.to_string())?;
    receiver.await.map_err(|error| error.to_string())?
}

fn preference_path() -> Result<std::path::PathBuf, String> {
    Ok(core_runtime::toolknit_app_data_dir()?.join("global-shortcuts.json"))
}

pub(crate) fn enabled() -> bool {
    preference_path()
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice::<bool>(&bytes).ok())
        .unwrap_or(true)
}

pub(crate) fn validate(value: &str) -> Result<Shortcut, String> {
    if value.len() > 80 {
        return Err("shortcut:invalid".into());
    }
    let shortcut: Shortcut = value.parse().map_err(|_| "shortcut:invalid")?;
    if !shortcut
        .mods
        .intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER)
        && !is_input_method_shortcut(shortcut)
    {
        return Err("shortcut:invalid".into());
    }
    Ok(shortcut)
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Launcher,
    Screenshot,
    Picker,
    RecordingStart,
    RecordingPause,
    RecordingStop,
    RecordingMark,
    RecordingAnnotate,
}

impl Action {
    const ALL: [Self; 8] = [
        Self::Launcher,
        Self::Screenshot,
        Self::Picker,
        Self::RecordingStart,
        Self::RecordingPause,
        Self::RecordingStop,
        Self::RecordingMark,
        Self::RecordingAnnotate,
    ];

    fn recording(self) -> Option<screen_recording::hotkeys::Action> {
        use screen_recording::hotkeys::Action;
        match self {
            Self::RecordingStart => Some(Action::Start),
            Self::RecordingPause => Some(Action::Pause),
            Self::RecordingStop => Some(Action::Stop),
            Self::RecordingMark => Some(Action::Mark),
            Self::RecordingAnnotate => Some(Action::Annotate),
            _ => None,
        }
    }

    fn register(self, app: &tauri::AppHandle, global: bool) -> Result<(), String> {
        match self {
            Self::Launcher => workbench::apply_launcher_shortcut_scope(app, global),
            Self::Screenshot => quick_screenshot::apply_shortcut_scope(app, global),
            Self::Picker => core_runtime::apply_screen_picker_shortcut_scope(app, global),
            action => {
                screen_recording::hotkeys::apply_scope(app, action.recording().unwrap(), global)
            }
        }
    }
}

pub(crate) type Scopes = BTreeMap<Action, bool>;

fn scopes_path() -> Result<std::path::PathBuf, String> {
    Ok(core_runtime::toolknit_app_data_dir()?.join("shortcut-scopes.json"))
}

fn overrides() -> Scopes {
    scopes_path()
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(super) fn is_global(action: Action) -> bool {
    overrides().get(&action).copied().unwrap_or_else(enabled)
}

#[tauri::command]
pub(crate) fn shortcut_scopes() -> Scopes {
    let default = enabled();
    let settings = overrides();
    Action::ALL
        .into_iter()
        .map(|action| (action, settings.get(&action).copied().unwrap_or(default)))
        .collect()
}

fn store_scopes(path: &std::path::Path, scopes: &Scopes) -> Result<(), String> {
    let bytes = serde_json::to_vec(scopes).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, bytes)
        .and_then(|_| std::fs::rename(&temporary, path))
        .map_err(|error| {
            let _ = std::fs::remove_file(temporary);
            error.to_string()
        })
}

#[tauri::command]
pub(crate) async fn set_shortcut_scope(
    app: tauri::AppHandle,
    webview: WebviewWindow,
    action: Action,
    global: bool,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("shortcut:unavailable".into());
    }
    on_main_thread(&app, move |app| set_scope(app, action, global)).await
}

pub(super) fn set_scope(
    app: &tauri::AppHandle,
    action: Action,
    global: bool,
) -> Result<(), String> {
    let path = scopes_path()?;
    std::fs::create_dir_all(path.parent().ok_or("shortcut:storage")?)
        .map_err(|error| error.to_string())?;
    let mut scopes = overrides();
    let previous = scopes.get(&action).copied().unwrap_or_else(enabled);
    action.register(app, global)?;
    scopes.insert(action, global);
    if let Err(error) = store_scopes(&path, &scopes) {
        if action.register(app, previous).is_err() {
            log::warn!("error_id=TK-SYS-005 stage=shortcut-rollback reason=registration-failed");
        }
        return Err(error);
    }
    notify(app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn trigger_local_shortcut(
    app: tauri::AppHandle,
    webview: WebviewWindow,
    action: Action,
) -> Result<(), String> {
    if webview.label() != "main" || is_global(action) {
        return Err("shortcut:unavailable".into());
    }
    match action {
        Action::Launcher => workbench::open_launcher(&app),
        Action::Screenshot => quick_screenshot::begin(&app).await?,
        Action::Picker => {
            core_runtime::open_screen_color_picker(app).await?;
        }
        action => action.recording().unwrap().invoke(&app),
    }
    Ok(())
}

pub(super) fn notify(app: &tauri::AppHandle) {
    let _ = app.emit_to("main", "shortcut-scopes-changed", ());
}

pub(crate) fn is_input_method_shortcut(shortcut: Shortcut) -> bool {
    static RESERVED: OnceLock<Vec<Shortcut>> = OnceLock::new();
    RESERVED
        .get_or_init(|| {
            serde_json::from_str::<Vec<String>>(include_str!(
                "../../../src/app/system-input-shortcuts.json"
            ))
            .expect("system input shortcut list")
            .iter()
            .map(|key| key.parse().expect("valid system input shortcut"))
            .collect()
        })
        .contains(&shortcut)
}

pub(crate) fn require_registrable(shortcut: Shortcut) -> Result<(), String> {
    if is_input_method_shortcut(shortcut) {
        return Err("shortcut:input-method".into());
    }
    Ok(())
}

pub(crate) fn probe(app: &tauri::AppHandle, value: &str) -> Result<(), String> {
    let key = validate(value)?;
    require_registrable(key)?;
    let system = app.global_shortcut();
    if system.is_registered(key) {
        return Err("shortcut:in-use".into());
    }
    system.register(key).map_err(|_| "shortcut:in-use")?;
    system.unregister(key).map_err(|_| "shortcut:failed")?;
    Ok(())
}

#[tauri::command]
pub(crate) fn shortcut_registration_status() -> bool {
    enabled()
}

#[tauri::command]
pub(crate) fn check_global_shortcut(
    app: tauri::AppHandle,
    webview: WebviewWindow,
    shortcut: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("shortcut:unavailable".into());
    }
    probe(&app, &shortcut)
}

#[tauri::command]
pub(crate) async fn set_global_shortcuts_enabled(
    app: tauri::AppHandle,
    webview: WebviewWindow,
    value: bool,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("shortcut:unavailable".into());
    }
    on_main_thread(&app, move |app| set_enabled(app, value)).await
}

pub(super) fn set_enabled(app: &tauri::AppHandle, value: bool) -> Result<bool, String> {
    let previous = enabled();
    let scopes = overrides();
    if value == previous && scopes.is_empty() {
        return Ok(value);
    }
    let path = preference_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, if value { "true" } else { "false" }).map_err(|e| e.to_string())?;
    if !scopes.is_empty() {
        if let Err(error) = store_scopes(&scopes_path()?, &Scopes::new()) {
            let _ = std::fs::write(&path, previous.to_string());
            return Err(error);
        }
    }
    if value {
        core_runtime::initialize_screen_picker_shortcut(app);
        quick_screenshot::initialize(app);
        workbench::register_launcher_shortcut(app);
        screen_recording::hotkeys::initialize(app);
    } else if let Err(error) = core_runtime::apply_screen_picker_shortcut(app, None)
        .and_then(|_| quick_screenshot::register_shortcut(app, None))
        .and_then(|_| workbench::unregister_launcher_shortcut(app))
        .and_then(|_| screen_recording::hotkeys::unregister(app))
    {
        let _ = std::fs::write(&path, previous.to_string());
        if !scopes.is_empty() {
            let _ = store_scopes(&scopes_path()?, &scopes);
        }
        core_runtime::initialize_screen_picker_shortcut(app);
        quick_screenshot::initialize(app);
        workbench::register_launcher_shortcut(app);
        screen_recording::hotkeys::initialize(app);
        return Err(error);
    }
    let _ = app.emit_to("main", "screenshot-preferences-changed", ());
    notify(app);
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserves_system_input_methods_and_allows_the_new_default() {
        for value in [
            "Control+Shift+Space",
            "Ctrl+Space",
            "Shift+Space",
            "Super+Space",
            "Ctrl+Period",
        ] {
            assert_eq!(
                require_registrable(validate(value).unwrap()).unwrap_err(),
                "shortcut:input-method"
            );
        }
        for value in ["Ctrl+Alt+Shift+F6", "Alt+Q", "Ctrl+Shift+C"] {
            assert!(require_registrable(validate(value).unwrap()).is_ok());
        }
    }
}
