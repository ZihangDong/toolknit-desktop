use serde::{Deserialize, Serialize};

pub(crate) mod brightness;
#[cfg(windows)]
mod display;
#[cfg(windows)]
mod power;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Timeout {
    ScreenAc,
    SleepAc,
    ScreenDc,
    SleepDc,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Mode {
    width: u32,
    height: u32,
    hz: u32,
}

#[derive(Serialize)]
struct AudioBalance {
    device: String,
    left: u8,
    right: u8,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Read,
    Volume {
        value: u8,
    },
    Mute {
        value: bool,
    },
    MouseSpeed {
        value: u8,
    },
    Transparency {
        value: bool,
    },
    PowerPlan {
        value: String,
    },
    DoubleClick {
        value: u32,
    },
    Wheel {
        value: u32,
    },
    Channel {
        device: String,
        side: u32,
        value: u8,
    },
    Timeout {
        plan: String,
        setting: Timeout,
        seconds: u32,
    },
    StartAwake {
        minutes: u32,
        screen: bool,
    },
    StopAwake,
    PreviewDisplay {
        display: String,
        mode: Mode,
    },
    FinishDisplay {
        id: u64,
        keep: bool,
    },
}

impl Request {
    // Only static operation names belong in logs; device IDs and setting values
    // stay out of diagnostics.
    fn diagnostic_action(&self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Volume { .. } => "volume",
            Self::Mute { .. } => "mute",
            Self::MouseSpeed { .. } => "mouse-speed",
            Self::Transparency { .. } => "transparency",
            Self::PowerPlan { .. } => "power-plan",
            Self::DoubleClick { .. } => "double-click",
            Self::Wheel { .. } => "wheel",
            Self::Channel { .. } => "channel",
            Self::Timeout { .. } => "timeout",
            Self::StartAwake { .. } => "start-awake",
            Self::StopAwake => "stop-awake",
            Self::PreviewDisplay { .. } => "preview-display",
            Self::FinishDisplay { .. } => "finish-display",
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    supported: bool,
    volume: Option<u8>,
    muted: Option<bool>,
    mouse_speed: Option<u8>,
    transparency: Option<bool>,
    power: Option<Power>,
    double_click: Option<u32>,
    wheel: Option<u32>,
    balance: Option<AudioBalance>,
    #[cfg(windows)]
    awake: Option<power::AwakeStatus>,
    #[cfg(windows)]
    displays: Vec<display::Display>,
    #[cfg(windows)]
    display_preview: Option<display::PreviewStatus>,
}

#[derive(Serialize)]
struct Power {
    active: String,
    plans: Vec<Plan>,
    #[cfg(windows)]
    timeouts: power::Timeouts,
}

#[derive(Serialize)]
struct Plan {
    id: String,
    name: String,
}

#[tauri::command]
pub(crate) async fn system_settings(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Settings, &'static str> {
    if window.label() != "main" {
        log::warn!(target: "toolknit::system", "error_id=TK-SYS-003 stage=system-settings-auth reason=forbidden action={}", request.diagnostic_action());
        return Err("forbidden");
    }
    match &request {
        Request::Volume { value } if *value > 100 => return Err("invalid"),
        Request::MouseSpeed { value } if !(1..=20).contains(value) => return Err("invalid"),
        Request::PowerPlan { value } if value.len() != 36 => return Err("invalid"),
        _ => {}
    }
    #[cfg(windows)]
    {
        let action = request.diagnostic_action();
        let result = tauri::async_runtime::spawn_blocking(move || windows_impl::apply(request))
            .await
            .map_err(|_| {
                log::warn!(target: "toolknit::system", "error_id=TK-SYS-003 stage=system-settings-worker reason=worker-join action={action}");
                "unavailable"
            })?;
        if let Err(code) = &result {
            // `write` and `unavailable` do not prove that access was denied.
            log::warn!(target: "toolknit::system", "error_id=TK-SYS-003 stage=system-settings-apply reason=operation-failed action={action} code={code}");
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Ok(Settings::default())
    }
}

pub(crate) fn shutdown() {
    #[cfg(windows)]
    {
        let _ = display::finish(None, false);
        power::stop_awake();
    }
}

#[cfg(windows)]
mod windows_impl {
    use super::*;
    use crate::native_runtime::taskbar_appearance::system as transparency;
    use std::{ffi::c_void, ptr, sync::Mutex};
    use windows::{
        core::GUID,
        Win32::{
            Foundation::{LocalFree, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, HLOCAL},
            Media::Audio::{
                eMultimedia, eRender, Endpoints::IAudioEndpointVolume, IMMDevice,
                IMMDeviceEnumerator, MMDeviceEnumerator,
            },
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
                },
                Power::{
                    PowerEnumerate, PowerGetActiveScheme, PowerReadFriendlyName,
                    PowerSetActiveScheme, ACCESS_SCHEME,
                },
                Registry::HKEY,
            },
            UI::Input::KeyboardAndMouse::GetDoubleClickTime,
            UI::WindowsAndMessaging::{
                SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_GETMOUSESPEED,
                SPI_GETWHEELSCROLLLINES, SPI_SETDOUBLECLICKTIME, SPI_SETMOUSESPEED,
                SPI_SETWHEELSCROLLLINES, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
            },
        },
    };

    static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

    struct ComApartment;
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    fn audio_device<T>(
        operation: impl FnOnce(&IMMDevice, &IAudioEndpointVolume) -> windows::core::Result<T>,
    ) -> windows::core::Result<T> {
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            let _apartment = ComApartment;
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)?;
            let endpoint = device.Activate(CLSCTX_INPROC_SERVER, None)?;
            operation(&device, &endpoint)
        }
    }

    fn audio<T>(
        operation: impl FnOnce(&IAudioEndpointVolume) -> windows::core::Result<T>,
    ) -> windows::core::Result<T> {
        audio_device(|_, endpoint| operation(endpoint))
    }

    fn device_id(device: &IMMDevice) -> windows::core::Result<String> {
        let value = unsafe { device.GetId()? };
        let id = unsafe { value.to_string() };
        unsafe { CoTaskMemFree(Some(value.as_ptr().cast())) };
        id.map_err(Into::into)
    }

    fn read_wheel() -> windows::core::Result<u32> {
        let mut lines = 0;
        unsafe {
            SystemParametersInfoW(
                SPI_GETWHEELSCROLLLINES,
                0,
                Some((&mut lines as *mut u32).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )?;
        }
        Ok(lines)
    }

    fn read_mouse_speed() -> windows::core::Result<u8> {
        let mut speed = 0u32;
        unsafe {
            SystemParametersInfoW(
                SPI_GETMOUSESPEED,
                0,
                Some((&mut speed as *mut u32).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )?;
        }
        Ok(speed as u8)
    }

    fn write_mouse_speed(speed: u8) -> windows::core::Result<()> {
        unsafe {
            SystemParametersInfoW(
                SPI_SETMOUSESPEED,
                0,
                Some(speed as usize as *mut c_void),
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
        }
    }

    fn plan_ids() -> Result<Vec<GUID>, &'static str> {
        let mut ids = Vec::new();
        for index in 0.. {
            let mut id = GUID::zeroed();
            let mut size = std::mem::size_of_val(&id) as u32;
            match unsafe {
                PowerEnumerate(
                    HKEY::default(),
                    None,
                    None,
                    ACCESS_SCHEME,
                    index,
                    Some((&mut id as *mut GUID).cast()),
                    &mut size,
                )
            } {
                ERROR_SUCCESS => ids.push(id),
                ERROR_NO_MORE_ITEMS => return Ok(ids),
                _ => return Err("unavailable"),
            }
        }
        Ok(ids)
    }

    fn plan_name(id: &GUID) -> Option<String> {
        let mut size = 0;
        let result = unsafe {
            PowerReadFriendlyName(HKEY::default(), Some(id), None, None, None, &mut size)
        };
        if !matches!(result, ERROR_SUCCESS | ERROR_MORE_DATA) || !(2..=8192).contains(&size) {
            return None;
        }
        let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
        let result = unsafe {
            PowerReadFriendlyName(
                HKEY::default(),
                Some(id),
                None,
                None,
                Some(buffer.as_mut_ptr().cast()),
                &mut size,
            )
        };
        if result != ERROR_SUCCESS {
            return None;
        }
        let end = buffer
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(buffer.len());
        Some(String::from_utf16_lossy(&buffer[..end]))
    }

    fn active_plan() -> Result<GUID, &'static str> {
        let mut active = ptr::null_mut();
        if unsafe { PowerGetActiveScheme(HKEY::default(), &mut active) } != ERROR_SUCCESS
            || active.is_null()
        {
            return Err("unavailable");
        }
        let active_id = unsafe { *active };
        unsafe { LocalFree(HLOCAL(active.cast())) };
        Ok(active_id)
    }

    fn read_power() -> Result<Power, &'static str> {
        let active_id = active_plan()?;
        let plans = plan_ids()?
            .iter()
            .map(|id| {
                let key = format!("{id:?}");
                Plan {
                    name: plan_name(id).unwrap_or_else(|| key.clone()),
                    id: key,
                }
            })
            .collect();
        Ok(Power {
            active: format!("{active_id:?}"),
            plans,
            timeouts: power::read_timeouts(&active_id),
        })
    }

    fn write_power(value: &str) -> Result<(), &'static str> {
        let id = plan_ids()?
            .into_iter()
            .find(|id| format!("{id:?}").eq_ignore_ascii_case(value))
            .ok_or("invalid")?;
        if unsafe { PowerSetActiveScheme(HKEY::default(), Some(&id)) } != ERROR_SUCCESS {
            return Err("write");
        }
        Ok(())
    }

    fn write_error(stage: &'static str, error: windows::core::Error) -> &'static str {
        log::warn!(target: "toolknit::system", "error_id=TK-SYS-003 stage={stage} reason=windows-api hresult=0x{:08X}", error.code().0 as u32);
        "write"
    }

    pub(super) fn apply(request: Request) -> Result<Settings, &'static str> {
        let _guard = SETTINGS_LOCK.lock().map_err(|_| "unavailable")?;
        match request {
            Request::Read => {}
            Request::Volume { value } => audio(|endpoint| unsafe {
                endpoint.SetMasterVolumeLevelScalar(f32::from(value) / 100.0, ptr::null())
            })
            .map_err(|error| write_error("system-volume", error))?,
            Request::Mute { value } => {
                audio(|endpoint| unsafe { endpoint.SetMute(value, ptr::null()) })
                    .map_err(|error| write_error("system-mute", error))?
            }
            Request::MouseSpeed { value } => write_mouse_speed(value)
                .map_err(|error| write_error("system-mouse-speed", error))?,
            Request::Transparency { value } => transparency::write(value)?,
            Request::PowerPlan { value } => write_power(&value)?,
            Request::DoubleClick { value } if (1..=5000).contains(&value) => unsafe {
                SystemParametersInfoW(
                    SPI_SETDOUBLECLICKTIME,
                    value,
                    None,
                    SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
                )
            }
            .map_err(|error| write_error("system-double-click", error))?,
            Request::Wheel { value } if value <= 100 || value == u32::MAX => unsafe {
                SystemParametersInfoW(
                    SPI_SETWHEELSCROLLLINES,
                    value,
                    None,
                    SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
                )
            }
            .map_err(|error| write_error("system-wheel", error))?,
            Request::Channel {
                device,
                side,
                value,
            } if side < 2 && value <= 100 => {
                audio_device(|active, endpoint| unsafe {
                    if device_id(active)? != device || endpoint.GetChannelCount()? != 2 {
                        return Err(windows::core::Error::from(
                            windows::Win32::Foundation::E_INVALIDARG,
                        ));
                    }
                    endpoint.SetChannelVolumeLevelScalar(
                        side,
                        f32::from(value) / 100.0,
                        ptr::null(),
                    )
                })
                .map_err(|error| write_error("system-audio-channel", error))?;
            }
            Request::Timeout {
                plan,
                setting,
                seconds,
            } => {
                let active = active_plan()?;
                if !format!("{active:?}").eq_ignore_ascii_case(&plan) {
                    return Err("unavailable");
                }
                power::set_timeout(&active, setting, seconds)?;
            }
            Request::StartAwake { minutes, screen } => power::start_awake(minutes, screen)?,
            Request::StopAwake => power::stop_awake(),
            Request::PreviewDisplay { display, mode } => display::start(&display, mode)?,
            Request::FinishDisplay { id, keep } => display::finish(Some(id), keep)?,
            _ => return Err("invalid"),
        }
        let (volume, muted) = audio(|endpoint| unsafe {
            Ok((
                Some((endpoint.GetMasterVolumeLevelScalar()? * 100.0).round() as u8),
                Some(endpoint.GetMute()?.as_bool()),
            ))
        })
        .unwrap_or_default();
        let balance = audio_device(|device, endpoint| unsafe {
            if endpoint.GetChannelCount()? != 2 {
                return Ok(None);
            }
            Ok(Some(AudioBalance {
                device: device_id(device)?,
                left: (endpoint.GetChannelVolumeLevelScalar(0)? * 100.0).round() as u8,
                right: (endpoint.GetChannelVolumeLevelScalar(1)? * 100.0).round() as u8,
            }))
        })
        .ok()
        .flatten();
        Ok(Settings {
            supported: true,
            volume,
            muted,
            mouse_speed: read_mouse_speed().ok(),
            transparency: transparency::read().ok(),
            power: read_power().ok(),
            double_click: Some(unsafe { GetDoubleClickTime() }),
            wheel: read_wheel().ok(),
            balance,
            awake: power::awake_status(),
            displays: display::read(),
            display_preview: display::status(),
        })
    }
}
