use super::{core_runtime, quick_screenshot, workbench, GlobalShortcutExt, Shortcut};
use std::sync::OnceLock;
use tauri::WebviewWindow;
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
pub(crate) fn set_global_shortcuts_enabled(
    app: tauri::AppHandle,
    webview: WebviewWindow,
    value: bool,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("shortcut:unavailable".into());
    }
    set_enabled(&app, value)
}

pub(super) fn set_enabled(app: &tauri::AppHandle, value: bool) -> Result<bool, String> {
    if value == enabled() {
        return Ok(value);
    }
    let path = preference_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, if value { "true" } else { "false" }).map_err(|e| e.to_string())?;
    if value {
        core_runtime::initialize_screen_picker_shortcut(app);
        quick_screenshot::initialize(app);
        workbench::register_launcher_shortcut(app);
    } else if let Err(error) = core_runtime::apply_screen_picker_shortcut(app, None)
        .and_then(|_| quick_screenshot::register_shortcut(app, None))
        .and_then(|_| workbench::unregister_launcher_shortcut(app))
    {
        let _ = std::fs::write(&path, "true");
        core_runtime::initialize_screen_picker_shortcut(app);
        quick_screenshot::initialize(app);
        workbench::register_launcher_shortcut(app);
        return Err(error);
    }
    use tauri::Emitter;
    let _ = app.emit_to("main", "screenshot-preferences-changed", ());
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserves_system_input_methods_and_allows_the_new_default() {
        for value in ["Control+Shift+Space", "Ctrl+Space", "Shift+Space", "Super+Space", "Ctrl+Period"] {
            assert_eq!(require_registrable(validate(value).unwrap()).unwrap_err(), "shortcut:input-method");
        }
        for value in ["Ctrl+Alt+Shift+F6", "Alt+Q", "Ctrl+Shift+C"] {
            assert!(require_registrable(validate(value).unwrap()).is_ok());
        }
    }
}
