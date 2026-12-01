use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Read,
    Set { id: String, value: u8 },
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Screen {
    id: String,
    value: u8,
    levels: Vec<u8>,
}

#[tauri::command]
pub(crate) async fn system_brightness(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Vec<Screen>, &'static str> {
    if window.label() != "main" {
        return Err("forbidden");
    }
    #[cfg(windows)]
    {
        use std::{process::Stdio, time::Duration};
        static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = LOCK.lock().await;
        let mut command = tokio::process::Command::new("powershell.exe");
        command
            .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .creation_flags(0x08000000)
            .env_remove("TOOLKNIT_BRIGHTNESS_ID")
            .env_remove("TOOLKNIT_BRIGHTNESS_LEVEL");
        let write = matches!(request, Request::Set { .. });
        if let Request::Set { id, value } = request {
            if id.is_empty() || id.len() > 512 || id.contains('\0') || value > 100 {
                return Err("invalid");
            }
            command
                .env("TOOLKNIT_BRIGHTNESS_ID", id)
                .env("TOOLKNIT_BRIGHTNESS_LEVEL", value.to_string());
        }
        let error = if write { "write" } else { "unavailable" };
        let output = tokio::time::timeout(Duration::from_secs(5), command.output())
            .await
            .map_err(|_| error)?
            .map_err(|_| error)?;
        if !output.status.success() {
            return if write { Err(error) } else { Ok(Vec::new()) };
        }
        serde_json::from_slice(&output.stdout).map_err(|_| error)
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Ok(Vec::new())
    }
}

#[cfg(windows)]
const SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$read = { @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Where-Object Active) }
$screens = & $read
$methods = @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | Where-Object Active)
if ($env:TOOLKNIT_BRIGHTNESS_ID) {
    $candidate = $screens | Where-Object InstanceName -EQ $env:TOOLKNIT_BRIGHTNESS_ID | Select-Object -First 1
    $method = $methods | Where-Object InstanceName -EQ $env:TOOLKNIT_BRIGHTNESS_ID | Select-Object -First 1
    if (!$candidate -or !$method) { exit 1 }
    $level = [byte]$env:TOOLKNIT_BRIGHTNESS_LEVEL
    if ($candidate.Level -notcontains $level) { exit 1 }
    $result = Invoke-CimMethod -InputObject $method -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = $level }
    if ($result.ReturnValue -ne 0) { exit 1 }
    $screens = & $read
}
$ids = @($methods | ForEach-Object InstanceName)
$items = @($screens | Where-Object { $_.InstanceName -in $ids } | Sort-Object InstanceName | ForEach-Object {
    @{ id = $_.InstanceName; value = [int]$_.CurrentBrightness; levels = @($_.Level | Sort-Object -Unique) }
})
ConvertTo-Json -InputObject $items -Compress -Depth 4
"#;
