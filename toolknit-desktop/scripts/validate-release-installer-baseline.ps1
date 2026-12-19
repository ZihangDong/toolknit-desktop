$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ($env:TOOLKNIT_UPGRADE_BASELINE_URL -notmatch '^https://[^/]+/' -or $env:TOOLKNIT_UPGRADE_BASELINE_SHA256 -notmatch '^[a-fA-F0-9]{64}$' -or $env:TOOLKNIT_UPGRADE_BASELINE_VERSION -notmatch '^\d+\.\d+\.\d+$') {
  throw 'Before building a release, configure repository variables TOOLKNIT_UPGRADE_BASELINE_URL (trusted HTTPS installer), TOOLKNIT_UPGRADE_BASELINE_SHA256 (64 hex), and TOOLKNIT_UPGRADE_BASELINE_VERSION (older x.y.z). Installer acceptance is required and cannot be skipped.'
}
if ([version]$env:TOOLKNIT_UPGRADE_BASELINE_VERSION -ge [version]$version) { throw 'Pinned upgrade baseline must be older than this release' }
Write-Output "Validated pinned upgrade baseline $env:TOOLKNIT_UPGRADE_BASELINE_VERSION for candidate $version"
