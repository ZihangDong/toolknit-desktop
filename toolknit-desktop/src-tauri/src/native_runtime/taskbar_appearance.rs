pub(crate) mod advanced;

#[cfg(windows)]
pub(super) mod system {
    use windows::{
        core::{w, PCWSTR},
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, LPARAM, WPARAM},
            System::Registry::{
                RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_DWORD, RRF_RT_REG_DWORD,
            },
            UI::WindowsAndMessaging::{
                SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
            },
        },
    };

    const PERSONALIZE: PCWSTR =
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    const TRANSPARENCY: PCWSTR = w!("EnableTransparency");

    pub(crate) fn read() -> Result<bool, &'static str> {
        let mut enabled = 0u32;
        let mut size = std::mem::size_of_val(&enabled) as u32;
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PERSONALIZE,
                TRANSPARENCY,
                RRF_RT_REG_DWORD,
                None,
                Some((&mut enabled as *mut u32).cast()),
                Some(&mut size),
            )
        };
        match result {
            ERROR_SUCCESS => Ok(enabled != 0),
            ERROR_FILE_NOT_FOUND => Ok(true),
            _ => Err("unavailable"),
        }
    }

    pub(crate) fn write(enabled: bool) -> Result<(), &'static str> {
        let value = u32::from(enabled);
        let result = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                PERSONALIZE,
                TRANSPARENCY,
                REG_DWORD.0,
                Some((&value as *const u32).cast()),
                std::mem::size_of_val(&value) as u32,
            )
        };
        if result != ERROR_SUCCESS {
            return Err("write");
        }
        for setting in [w!("ImmersiveColorSet"), w!("WindowsThemeElement")] {
            unsafe {
                SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(0),
                    LPARAM(setting.as_ptr() as isize),
                    SMTO_ABORTIFHUNG,
                    100,
                    None,
                );
            }
        }
        Ok(())
    }
}
