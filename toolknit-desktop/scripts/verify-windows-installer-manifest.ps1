param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][ValidateSet('asInvoker','highestAvailable')][string]$ExpectedLevel,
    [Parameter(Mandatory)][string]$Output
)
$ErrorActionPreference = 'Stop'
$installer = (Get-Item -LiteralPath $Installer).FullName
$null = New-Item -ItemType Directory -Path $Output -Force
$output = (Get-Item -LiteralPath $Output).FullName
$manifestTool = (Get-Command mt.exe -ErrorAction SilentlyContinue).Source
if (-not $manifestTool) {
    $sdk = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin'
    $manifestTool = Get-ChildItem -LiteralPath $sdk -Directory |
        Where-Object Name -Match '^\d+\.\d+\.\d+\.\d+$' |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'x64\mt.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        Select-Object -First 1
}
if (-not $manifestTool) { throw 'Windows SDK mt.exe is required to verify the installer manifest' }
$manifestPath = Join-Path $output 'installer.manifest'
& $manifestTool -nologo "-inputresource:$installer;#1" "-out:$manifestPath"
if ($LASTEXITCODE -ne 0) { throw 'Could not extract NSIS installer manifest' }
[xml]$manifest = Get-Content -LiteralPath $manifestPath -Raw
$levels = $manifest.SelectNodes("//*[local-name()='requestedExecutionLevel']")
if ($levels.Count -ne 1 -or $levels[0].level -cne $ExpectedLevel -or $levels[0].uiAccess -cne 'false') {
    throw "Installer manifest does not request $ExpectedLevel with uiAccess disabled"
}
$signature = Get-AuthenticodeSignature -LiteralPath $installer
[pscustomobject]@{
    installer=$installer
    sha256=(Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    executionLevel=$levels[0].level
    uiAccess=$levels[0].uiAccess
    authenticodeStatus=$signature.Status.ToString()
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'installer-manifest.json') -Encoding UTF8
