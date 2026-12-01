use super::Mode;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::{
            ChangeDisplaySettingsExW, EnumDisplayDevicesW, EnumDisplaySettingsExW, CDS_FULLSCREEN,
            CDS_TEST, CDS_TYPE, CDS_UPDATEREGISTRY, DEVMODEW, DISPLAY_DEVICEW,
            DISPLAY_DEVICE_ACTIVE, DISPLAY_DEVICE_MIRRORING_DRIVER, DISP_CHANGE_SUCCESSFUL,
            DM_DISPLAYFREQUENCY, DM_PELSHEIGHT, DM_PELSWIDTH, ENUM_CURRENT_SETTINGS,
            ENUM_DISPLAY_SETTINGS_FLAGS, ENUM_DISPLAY_SETTINGS_MODE,
        },
        UI::WindowsAndMessaging::EDD_GET_DEVICE_INTERFACE_NAME,
    },
};

const CONFIRM_WINDOW: Duration = Duration::from_secs(15);
static NEXT_PREVIEW: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Option<Preview>> = Mutex::new(None);

impl From<DEVMODEW> for Mode {
    fn from(value: DEVMODEW) -> Self {
        Self {
            width: value.dmPelsWidth,
            height: value.dmPelsHeight,
            hz: value.dmDisplayFrequency,
        }
    }
}

#[derive(Serialize)]
pub(super) struct Display {
    id: String,
    name: String,
    current: Mode,
    modes: Vec<Mode>,
}

struct Target {
    id: String,
    name: String,
    source: Vec<u16>,
    current: DEVMODEW,
}

impl Target {
    fn source(&self) -> PCWSTR {
        PCWSTR(self.source.as_ptr())
    }

    fn modes(&self) -> BTreeMap<Mode, DEVMODEW> {
        let mut modes = BTreeMap::new();
        let orientation = unsafe { self.current.Anonymous1.Anonymous2.dmDisplayOrientation };
        for index in 0.. {
            let Some(mode) = read_mode(self.source(), ENUM_DISPLAY_SETTINGS_MODE(index)) else {
                break;
            };
            if mode.dmBitsPerPel == self.current.dmBitsPerPel
                && unsafe { mode.Anonymous1.Anonymous2.dmDisplayOrientation } == orientation
                && mode.dmDisplayFrequency > 1
            {
                modes.insert(mode.into(), mode);
            }
        }
        modes
    }
}

fn wide_string(value: &[u16]) -> String {
    let end = value
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(value.len());
    String::from_utf16_lossy(&value[..end])
}

fn read_mode(source: PCWSTR, mode: ENUM_DISPLAY_SETTINGS_MODE) -> Option<DEVMODEW> {
    let mut value = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    unsafe { EnumDisplaySettingsExW(source, mode, &mut value, ENUM_DISPLAY_SETTINGS_FLAGS(0)) }
        .as_bool()
        .then_some(value)
}

fn targets() -> Vec<Target> {
    let mut targets = Vec::new();
    for index in 0.. {
        let mut source = DISPLAY_DEVICEW {
            cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        if !unsafe { EnumDisplayDevicesW(PCWSTR::null(), index, &mut source, 0) }.as_bool() {
            break;
        }
        if source.StateFlags & DISPLAY_DEVICE_ACTIVE == 0
            || source.StateFlags & DISPLAY_DEVICE_MIRRORING_DRIVER != 0
        {
            continue;
        }
        let source_pcw = PCWSTR(source.DeviceName.as_ptr());
        let mut monitors = Vec::new();
        for number in 0.. {
            let mut device = DISPLAY_DEVICEW {
                cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
                ..Default::default()
            };
            if !unsafe {
                EnumDisplayDevicesW(
                    source_pcw,
                    number,
                    &mut device,
                    EDD_GET_DEVICE_INTERFACE_NAME,
                )
            }
            .as_bool()
            {
                break;
            }
            if device.StateFlags & DISPLAY_DEVICE_ACTIVE != 0 {
                monitors.push(device);
            }
        }
        // Mirrored outputs share one source. A per-monitor control cannot change them independently.
        if let [monitor] = monitors.as_slice() {
            let path = wide_string(&monitor.DeviceID);
            if path.is_empty() {
                continue;
            }
            if let Some(current) = read_mode(source_pcw, ENUM_CURRENT_SETTINGS) {
                let id = format!("{}|{}", wide_string(&source.DeviceName), path);
                let name = format!("{} · {}", index + 1, wide_string(&monitor.DeviceString));
                targets.push(Target {
                    id,
                    name,
                    source: source.DeviceName.to_vec(),
                    current,
                });
            }
        }
    }
    targets
}

pub(super) fn read() -> Vec<Display> {
    targets()
        .into_iter()
        .map(|target| {
            let modes = target.modes().into_keys().collect();
            Display {
                id: target.id,
                name: target.name,
                current: target.current.into(),
                modes,
            }
        })
        .collect()
}

fn change(target: &Target, mut value: DEVMODEW, flags: CDS_TYPE) -> bool {
    value.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY;
    (unsafe {
        ChangeDisplaySettingsExW(target.source(), Some(&value), HWND::default(), flags, None)
    }) == DISP_CHANGE_SUCCESSFUL
}

struct Preview {
    id: u64,
    target: String,
    previous: DEVMODEW,
    next: DEVMODEW,
    deadline: Instant,
    timer: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.timer.abort();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PreviewStatus {
    id: u64,
    remaining_ms: u64,
}

pub(super) fn status() -> Option<PreviewStatus> {
    let pending = PENDING.lock().ok()?;
    pending.as_ref().map(|preview| PreviewStatus {
        id: preview.id,
        remaining_ms: preview
            .deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u64,
    })
}

pub(super) fn start(id: &str, mode: Mode) -> Result<(), &'static str> {
    if id.len() > 512 {
        return Err("invalid");
    }
    let mut pending = PENDING.lock().map_err(|_| "unavailable")?;
    if pending.is_some() {
        return Err("busy");
    }
    let target = targets()
        .into_iter()
        .find(|target| target.id == id)
        .ok_or("unavailable")?;
    if Mode::from(target.current) == mode {
        return Ok(());
    }
    let next = *target.modes().get(&mode).ok_or("invalid")?;
    if !change(&target, next, CDS_TEST) || !change(&target, next, CDS_FULLSCREEN) {
        return Err("write");
    }
    let id = NEXT_PREVIEW.fetch_add(1, Ordering::Relaxed);
    let deadline = Instant::now() + CONFIRM_WINDOW;
    let timer = tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
        let _ = tauri::async_runtime::spawn_blocking(move || finish(Some(id), false)).await;
    });
    *pending = Some(Preview {
        id,
        target: target.id,
        previous: target.current,
        next,
        deadline,
        timer,
    });
    Ok(())
}

pub(super) fn finish(id: Option<u64>, keep: bool) -> Result<(), &'static str> {
    let mut pending = PENDING.lock().map_err(|_| "unavailable")?;
    let Some(preview) = pending
        .as_ref()
        .filter(|preview| id.is_none_or(|id| id == preview.id))
    else {
        return Ok(());
    };
    let target = targets()
        .into_iter()
        .find(|target| target.id == preview.target);
    let keep = keep && Instant::now() < preview.deadline;
    if let Some(target) =
        target.filter(|target| Mode::from(target.current) == Mode::from(preview.next))
    {
        if !change(
            &target,
            if keep { preview.next } else { preview.previous },
            if keep {
                CDS_UPDATEREGISTRY
            } else {
                CDS_FULLSCREEN
            },
        ) {
            return Err("write");
        }
    } else if keep {
        pending.take();
        return Err("unavailable");
    }
    pending.take();
    Ok(())
}
