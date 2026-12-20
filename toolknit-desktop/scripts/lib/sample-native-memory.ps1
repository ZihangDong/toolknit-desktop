param(
    [Parameter(Mandatory=$true)][int]$RootProcessId,
    [Parameter(Mandatory=$true)][string]$OutputPath,
    [Parameter(Mandatory=$true)][string]$ReadyPath,
    [Parameter(Mandatory=$true)][string]$StopPath
)
$ErrorActionPreference = 'Stop'
$knownWebviewIds = [System.Collections.Generic.HashSet[int]]::new()
function Find-WebviewProcessIds {
    $processRows = @(Get-CimInstance Win32_Process)
    $descendants = [System.Collections.Generic.HashSet[int]]::new()
    [void]$descendants.Add($RootProcessId)
    do {
        $added = $false
        foreach ($row in $processRows) {
            if ($descendants.Contains([int]$row.ParentProcessId) -and $descendants.Add([int]$row.ProcessId)) { $added = $true }
        }
    } while ($added)
    @($processRows | Where-Object { $descendants.Contains([int]$_.ProcessId) -and $_.Name -eq 'msedgewebview2.exe' } | ForEach-Object { [int]$_.ProcessId })
}
$webviewIds = @(Find-WebviewProcessIds)
$initialWebviewIds = @($webviewIds)
foreach ($id in $webviewIds) { [void]$knownWebviewIds.Add($id) }
if ($webviewIds.Count -eq 0) { throw 'No WebView processes found for native memory sampling' }
$samples = [System.Collections.Generic.List[object]]::new()
$webviewPeaks = @{}
$nativeLifetimePeak = 0L
$watch = [System.Diagnostics.Stopwatch]::StartNew()
$lastDiscoveryMs = 0L
function Add-MemorySample {
    $native = Get-Process -Id $RootProcessId -ErrorAction SilentlyContinue
    if (-not $native) { return }
    $webviews = @(Get-Process -Id @($knownWebviewIds) -ErrorAction SilentlyContinue)
    $script:nativeLifetimePeak = [Math]::Max($script:nativeLifetimePeak, [long]$native.PeakWorkingSet64)
    foreach ($process in $webviews) { $webviewPeaks[$process.Id] = [Math]::Max([long]$webviewPeaks[$process.Id], [long]$process.PeakWorkingSet64) }
    $samples.Add([pscustomobject]@{
        elapsedMs = $watch.ElapsedMilliseconds
        nativeWorkingSetBytes = [long]$native.WorkingSet64
        nativePrivateBytes = [long]$native.PrivateMemorySize64
        webviewWorkingSetBytes = [long](($webviews | Measure-Object -Property WorkingSet64 -Sum).Sum)
        webviewPrivateBytes = [long](($webviews | Measure-Object -Property PrivateMemorySize64 -Sum).Sum)
        webviewProcessIds = @($webviews | ForEach-Object { $_.Id })
    })
}
try {
    '{}' | Set-Content -LiteralPath $ReadyPath -Encoding utf8
    while (-not (Test-Path -LiteralPath $StopPath)) {
        if (-not (Get-Process -Id $RootProcessId -ErrorAction SilentlyContinue)) { break }
        if ($watch.ElapsedMilliseconds - $lastDiscoveryMs -ge 500) {
            $webviewIds = @(Find-WebviewProcessIds)
            foreach ($id in $webviewIds) { [void]$knownWebviewIds.Add($id) }
            $lastDiscoveryMs = $watch.ElapsedMilliseconds
        }
        Add-MemorySample
        Start-Sleep -Milliseconds 50
    }
} finally {
    $finalWebviewIds = @(Find-WebviewProcessIds)
    foreach ($id in $finalWebviewIds) { [void]$knownWebviewIds.Add($id) }
    Add-MemorySample
    $report = [ordered]@{
        intervalMs = 50
        processDiscoveryIntervalMs = 500
        samplingLimitations = 'Sampling and process discovery are periodic; short-lived processes or brief peaks can be missed. Per-process lifetime peaks are not a simultaneous combined peak.'
        nativeProcessId = $RootProcessId
        webviewProcessIds = @($knownWebviewIds)
        initialWebviewProcessIds = $initialWebviewIds
        finalWebviewProcessIds = $finalWebviewIds
        newlyDiscoveredWebviewProcessIds = @($knownWebviewIds | Where-Object { $initialWebviewIds -notcontains $_ })
        nativeLifetimePeakWorkingSetBytes = $nativeLifetimePeak
        webviewSumOfProcessLifetimePeaksBytes = [long](($webviewPeaks.Values | Measure-Object -Sum).Sum)
        peakSampledNativeWorkingSetBytes = [long](($samples | Measure-Object -Property nativeWorkingSetBytes -Maximum).Maximum)
        peakSampledWebviewWorkingSetBytes = [long](($samples | Measure-Object -Property webviewWorkingSetBytes -Maximum).Maximum)
        peakSampledWebviewPrivateBytes = [long](($samples | Measure-Object -Property webviewPrivateBytes -Maximum).Maximum)
        samples = $samples
    }
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $OutputPath -Encoding utf8
}
