use super::Timeout;
use serde::Serialize;
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::Mutex,
    time::{Duration, Instant},
};
use windows::{
    core::{GUID, PWSTR},
    Win32::{
        Foundation::{ERROR_SUCCESS, HANDLE},
        System::{
            Power::{
                GetSystemPowerStatus, PowerClearRequest, PowerCreateRequest, PowerReadACValueIndex,
                PowerReadDCValueIndex, PowerRequestDisplayRequired, PowerRequestSystemRequired,
                PowerSetActiveScheme, PowerSetRequest, PowerWriteACValueIndex,
                PowerWriteDCValueIndex, SYSTEM_POWER_STATUS,
            },
            Registry::HKEY,
            SystemServices::{
                GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT, GUID_VIDEO_POWERDOWN_TIMEOUT,
                GUID_VIDEO_SUBGROUP, POWER_REQUEST_CONTEXT_VERSION,
            },
            Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0},
        },
    },
};

impl Timeout {
    fn setting(self) -> (bool, &'static GUID, &'static GUID) {
        match self {
            Self::ScreenAc => (false, &GUID_VIDEO_SUBGROUP, &GUID_VIDEO_POWERDOWN_TIMEOUT),
            Self::SleepAc => (false, &GUID_SLEEP_SUBGROUP, &GUID_STANDBY_TIMEOUT),
            Self::ScreenDc => (true, &GUID_VIDEO_SUBGROUP, &GUID_VIDEO_POWERDOWN_TIMEOUT),
            Self::SleepDc => (true, &GUID_SLEEP_SUBGROUP, &GUID_STANDBY_TIMEOUT),
        }
    }

    fn read(self, plan: &GUID) -> Option<u32> {
        let (battery, group, setting) = self.setting();
        if battery && !has_battery() {
            return None;
        }
        let mut seconds = 0;
        let result = unsafe {
            if battery {
                PowerReadDCValueIndex(
                    HKEY::default(),
                    Some(plan),
                    Some(group),
                    Some(setting),
                    &mut seconds,
                )
            } else {
                PowerReadACValueIndex(
                    HKEY::default(),
                    Some(plan),
                    Some(group),
                    Some(setting),
                    &mut seconds,
                )
            }
        };
        (result == ERROR_SUCCESS.0).then_some(seconds)
    }

    fn write(self, plan: &GUID, value: u32) -> bool {
        let (battery, group, setting) = self.setting();
        let result = unsafe {
            if battery {
                PowerWriteDCValueIndex(HKEY::default(), plan, Some(group), Some(setting), value)
            } else {
                PowerWriteACValueIndex(HKEY::default(), plan, Some(group), Some(setting), value)
            }
        };
        result == ERROR_SUCCESS.0
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Timeouts {
    screen_ac: Option<u32>,
    sleep_ac: Option<u32>,
    screen_dc: Option<u32>,
    sleep_dc: Option<u32>,
}

fn has_battery() -> bool {
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.is_ok()
        && status.BatteryFlag != 255
        && status.BatteryFlag & 128 == 0
}

pub(super) fn read_timeouts(plan: &GUID) -> Timeouts {
    Timeouts {
        screen_ac: Timeout::ScreenAc.read(plan),
        sleep_ac: Timeout::SleepAc.read(plan),
        screen_dc: Timeout::ScreenDc.read(plan),
        sleep_dc: Timeout::SleepDc.read(plan),
    }
}

pub(super) fn set_timeout(plan: &GUID, setting: Timeout, seconds: u32) -> Result<(), &'static str> {
    let previous = setting.read(plan).ok_or("unavailable")?;
    if seconds > 86400 || !setting.write(plan, seconds) {
        return Err("write");
    }
    if unsafe { PowerSetActiveScheme(HKEY::default(), Some(plan)) } != ERROR_SUCCESS {
        setting.write(plan, previous);
        return Err("write");
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AwakeStatus {
    remaining_ms: u64,
    screen: bool,
}

struct Awake {
    handle: OwnedHandle,
    screen: bool,
    deadline: Instant,
    timer: tauri::async_runtime::JoinHandle<()>,
}

static AWAKE: Mutex<Option<Awake>> = Mutex::new(None);

impl Drop for Awake {
    fn drop(&mut self) {
        self.timer.abort();
        let handle = HANDLE(self.handle.as_raw_handle() as isize);
        unsafe {
            if self.screen {
                let _ = PowerClearRequest(handle, PowerRequestDisplayRequired);
            }
            let _ = PowerClearRequest(handle, PowerRequestSystemRequired);
        }
    }
}

pub(super) fn awake_status() -> Option<AwakeStatus> {
    let mut state = AWAKE.lock().ok()?;
    if state
        .as_ref()
        .is_some_and(|awake| Instant::now() >= awake.deadline)
    {
        state.take();
    }
    state.as_ref().map(|awake| AwakeStatus {
        remaining_ms: awake
            .deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u64,
        screen: awake.screen,
    })
}

pub(super) fn start_awake(minutes: u32, screen: bool) -> Result<(), &'static str> {
    if ![30, 60, 120].contains(&minutes) {
        return Err("invalid");
    }
    let mut reason: Vec<u16> = "ToolKnit keep awake\0".encode_utf16().collect();
    let context = REASON_CONTEXT {
        Version: POWER_REQUEST_CONTEXT_VERSION,
        Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        Reason: REASON_CONTEXT_0 {
            SimpleReasonString: PWSTR(reason.as_mut_ptr()),
        },
    };
    let raw = unsafe { PowerCreateRequest(&context) }.map_err(|_| "write")?;
    let handle = unsafe { OwnedHandle::from_raw_handle(raw.0 as *mut _) };
    unsafe { PowerSetRequest(raw, PowerRequestSystemRequired) }.map_err(|_| "write")?;
    if screen && unsafe { PowerSetRequest(raw, PowerRequestDisplayRequired) }.is_err() {
        unsafe {
            let _ = PowerClearRequest(raw, PowerRequestSystemRequired);
        }
        return Err("write");
    }
    let deadline = Instant::now() + Duration::from_secs(u64::from(minutes) * 60);
    let mut state = AWAKE.lock().map_err(|_| "unavailable")?;
    let timer = tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
        if let Ok(mut state) = AWAKE.lock() {
            if state
                .as_ref()
                .is_some_and(|awake| awake.deadline == deadline)
            {
                state.take();
            }
        }
    });
    *state = Some(Awake {
        handle,
        screen,
        deadline,
        timer,
    });
    Ok(())
}

pub(super) fn stop_awake() {
    if let Ok(mut state) = AWAKE.lock() {
        state.take();
    }
}
