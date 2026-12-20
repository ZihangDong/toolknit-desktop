$ErrorActionPreference = 'Stop'
$app = Split-Path $PSScriptRoot
$config = Join-Path $app 'src-tauri\tauri.current-user.conf.json'
$version = (Get-Content -LiteralPath (Join-Path $app 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$target = Join-Path $app 'src-tauri\target'
if ($env:CARGO_TARGET_DIR) { $target = [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR, $app) }
$nsis = Join-Path $target 'release\bundle\nsis'
$universal = Join-Path $nsis "toolknit-desktop_$($version)_x64-setup.exe"
$currentUser = Join-Path $nsis "toolknit-desktop_$($version)_x64-current-user-setup.exe"
$binary = Join-Path $target 'release\toolknit-desktop.exe'
if ((Get-Item -LiteralPath $binary).VersionInfo.ProductVersion -ne $version) { throw 'Build the matching release executable first' }
$priorHash = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash

# Both modes have the same Tauri-generated output name. Preserve the universal
# installer while repackaging the identical executable for the current user.
$backup = Join-Path $nsis ('.universal-' + [guid]::NewGuid().ToString('N') + '.exe')
Move-Item -LiteralPath $universal -Destination $backup
Push-Location -LiteralPath $app
try {
    & ./node_modules/.bin/tauri.cmd bundle --bundles nsis --config $config
    if ($LASTEXITCODE -ne 0) { throw 'Current-user NSIS bundling failed' }
    if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $priorHash) { throw 'Bundling changed the release executable' }
    Move-Item -LiteralPath $universal -Destination $currentUser -Force
} finally {
    Pop-Location
    Move-Item -LiteralPath $backup -Destination $universal -Force
}
