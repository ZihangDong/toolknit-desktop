use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub(crate) struct LauncherState {
    shortcut: Mutex<Option<String>>,
    error: Mutex<Option<String>>,
    pending: AtomicBool,
}
impl Default for LauncherState {
    fn default() -> Self {
        Self {
            shortcut: Mutex::new(None),
            error: Mutex::new(None),
            pending: AtomicBool::new(false),
        }
    }
}
const DEFAULT: &str = "Ctrl+Alt+Shift+F6";
const PREVIOUS_DEFAULT: &str = "Ctrl+Shift+Space";

fn change(app: &tauri::AppHandle, value: Option<String>) -> Result<(), String> {
    let state = app.state::<LauncherState>();
    let old = state.shortcut.lock().map_err(|e| e.to_string())?.clone();
    if old == value {
        *state.error.lock().map_err(|e| e.to_string())? = None;
        return Ok(());
    }
    if let Some(new) = value.as_deref() {
        let shortcut = super::super::shortcuts::validate(new)?;
        super::super::shortcuts::require_registrable(shortcut)?;
        if app.global_shortcut().is_registered(shortcut) {
            return Err("shortcut:in-use".into());
        }
        app.global_shortcut()
            .on_shortcut(shortcut, |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    open(app);
                }
            })
            .map_err(|_| "shortcut:in-use")?;
    }
    if let Some(old) = old.as_deref() {
        if let Err(error) = app.global_shortcut().unregister(old) {
            if let Some(new) = value.as_deref() {
                let _ = app.global_shortcut().unregister(new);
            }
            return Err(error.to_string());
        }
    }
    *state.shortcut.lock().map_err(|e| e.to_string())? = value;
    *state.error.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}
fn configured_shortcut(app: &tauri::AppHandle) -> Option<String> {
    let configured = app_folder(app)
        .ok()
        .and_then(|folder| std::fs::read(folder.join("launcher.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    shortcut_from_config(configured.as_ref())
}

fn shortcut_from_config(configured: Option<&Value>) -> Option<String> {
    let previous_default = PREVIOUS_DEFAULT
        .parse::<Shortcut>()
        .expect("valid previous default");
    match configured {
        Some(value) => value["shortcut"].as_str().map(|saved| {
            if value.get("version").is_none()
                && saved.parse::<Shortcut>().ok() == Some(previous_default)
            {
                DEFAULT.into()
            } else {
                saved.to_owned()
            }
        }),
        None => Some(DEFAULT.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_only_the_legacy_launcher_default() {
        assert_eq!(shortcut_from_config(None).as_deref(), Some(DEFAULT));
        assert_eq!(
            shortcut_from_config(Some(&json!({"shortcut":"Shift+Control+Space"}))).as_deref(),
            Some(DEFAULT)
        );
        assert_eq!(
            shortcut_from_config(Some(&json!({"shortcut":"Alt+F8"}))).as_deref(),
            Some("Alt+F8")
        );
        assert_eq!(shortcut_from_config(Some(&json!({"shortcut":null}))), None);
        assert_eq!(
            shortcut_from_config(Some(&json!({"version":1,"shortcut":PREVIOUS_DEFAULT})))
                .as_deref(),
            Some(PREVIOUS_DEFAULT)
        );
    }
}
pub(crate) fn unregister(app: &tauri::AppHandle) -> Result<(), String> {
    change(app, None)
}
pub(crate) fn open(app: &tauri::AppHandle) {
    app.state::<LauncherState>()
        .pending
        .store(true, Ordering::Release);
    super::super::runner::show_main_window(app);
    let _ = app.emit_to("main", "toolknit-launcher-open", ());
}

pub(crate) fn apply_scope(app: &tauri::AppHandle, global: bool) -> Result<(), String> {
    change(app, global.then(|| configured_shortcut(app)).flatten())
}

pub(crate) fn bootstrap(app: &tauri::AppHandle) {
    use super::super::shortcuts::{is_global, Action};
    if let Err(error) = apply_scope(app, is_global(Action::Launcher)) {
        if let Ok(mut slot) = app.state::<LauncherState>().error.lock() {
            *slot = Some(error);
        }
    }
}
pub(super) fn dispatch(app: &tauri::AppHandle, request: Value) -> Result<Value, String> {
    let action = string(&request, "action")?;
    let state = app.state::<LauncherState>();
    if action == "save" {
        let value = request["shortcut"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
            .map(str::to_string);
        let allow_conflict = request["allowConflict"].as_bool().unwrap_or(false);
        if let Some(key) = value.as_deref() {
            super::super::shortcuts::validate(key)?;
        }
        let old = state.shortcut.lock().map_err(|e| e.to_string())?.clone();
        let old_error = state.error.lock().map_err(|e| e.to_string())?.clone();
        let enabled = super::super::shortcuts::is_global(super::super::shortcuts::Action::Launcher);
        let registration = if enabled {
            change(app, value.clone())
        } else {
            Ok(())
        };
        if let Err(error) = registration {
            if !allow_conflict
                || !matches!(error.as_str(), "shortcut:in-use" | "shortcut:input-method")
            {
                return Err(error);
            }
            change(app, None)?;
            *state.error.lock().map_err(|e| e.to_string())? = Some(error);
        }
        let folder = app_folder(app)?;
        if let Err(error) = std::fs::write(
            folder.join("launcher.json"),
            serde_json::to_vec(&json!({"version":1,"shortcut":value}))
                .map_err(|e| e.to_string())?,
        ) {
            let _ = change(app, old);
            *state.error.lock().map_err(|e| e.to_string())? = old_error;
            return Err(error.to_string());
        }
        super::super::shortcuts::notify(app);
    } else if action == "ack" {
        state.pending.store(false, Ordering::Release);
    } else if action != "status" {
        return Err("Unknown launcher action".into());
    }
    let shortcut = state.shortcut.lock().map_err(|e| e.to_string())?.clone();
    let error = state.error.lock().map_err(|e| e.to_string())?.clone();
    Ok(
        json!({"shortcut":configured_shortcut(app),"registered":shortcut,"error":error,"pending":state.pending.load(Ordering::Acquire)}),
    )
}
