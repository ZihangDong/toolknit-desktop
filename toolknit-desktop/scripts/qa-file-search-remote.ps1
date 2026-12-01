param(
    [Parameter(Mandatory)][string]$Share,
    [Parameter(Mandatory)][string]$Helper,
    [Parameter(Mandatory)][string]$TestBinary,
    [Parameter(Mandatory)][string]$Evidence,
    [string]$PacketBlocker,
    [switch]$Outage,
    [ValidateRange(1,20)][int]$Cycles=2
)
$ErrorActionPreference='Stop'
$appRoot=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$root=[IO.Path]::GetFullPath($Evidence)
$helperPath=(Resolve-Path -LiteralPath $Helper).Path
$testPath=(Resolve-Path -LiteralPath $TestBinary).Path
if($Share -notmatch '^\\\\(?<server>[^\\]+)\\[^\\]+(?:\\[^\\]+)*$' -or $Share.Contains("'")) { throw 'Specify an existing authenticated UNC test share' }
$server=$Matches.server
$address=$null
if($Outage -and (!$PacketBlocker -or ![Net.IPAddress]::TryParse($server,[ref]$address) -or $address.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork)) { throw 'Outage mode requires an explicit packet blocker and an IPv4 UNC server' }
if(Test-Path -LiteralPath $root) { throw 'Use a fresh evidence directory' }
New-Item -ItemType Directory -Path $root | Out-Null
$control=Join-Path $root 'control'
New-Item -ItemType Directory -Path $control | Out-Null
$copy=Join-Path $root 'remote-tests.exe'
foreach($value in @($root,$helperPath,$Share)) { if($value.Contains("'") -or $value.Contains("`n")) { throw 'Unsupported test path' } }
$testScript=Join-Path $root 'test.ps1'
$lines=@(
    # Windows PowerShell 5 represents native stderr as NativeCommandError.
    # Rust diagnostics on stderr must not terminate the process wrapper.
    '$ErrorActionPreference=''Continue''',
    "`$env:TOOLKNIT_TEST_SMB_SHARE='$Share'",
    "`$env:TOOLKNIT_FILE_SEARCH_IO_TEST_EXE='$helperPath'",
    "`$env:TOOLKNIT_TEST_SMB_TRACE='1'",
    "`$env:TOOLKNIT_TEST_SMB_CYCLES='$Cycles'",
    'Remove-Item Env:TOOLKNIT_TEST_SMB_REFRESH -ErrorAction SilentlyContinue',
    'Remove-Item Env:TOOLKNIT_TEST_SMB_RECOVERY_ONLY -ErrorAction SilentlyContinue',
    'Remove-Item Env:TOOLKNIT_TEST_SMB_CONTROL -ErrorAction SilentlyContinue'
)
if($Outage) { $lines += "`$env:TOOLKNIT_TEST_SMB_RECOVERY_ONLY='1'"; $lines += "`$env:TOOLKNIT_TEST_SMB_CONTROL='$control'" }
$lines += "& '$copy' --exact native_runtime::file_search::automatic_tests::remote_smb_index_tracks_changes_and_recovers --ignored --nocapture --test-threads=1 *> '$root/test.log'"
$lines += 'exit $LASTEXITCODE'
$lines | Set-Content -LiteralPath $testScript -Encoding utf8
$restricted=Join-Path $PSScriptRoot 'lib/run-restricted-test.ps1'
$shell=(Get-Process -Id $PID).Path
$run=$null; $filter=$null
$report=@{at=[DateTime]::UtcNow.ToString('o');context='same account SID; filtered non-elevated medium-integrity test process';mode=if($Outage){'scoped TCP 445 outage'}else{'normal periodic reconciliation'};helperSha256=(Get-FileHash -LiteralPath $helperPath).Hash;testSha256=(Get-FileHash -LiteralPath $testPath).Hash;probes=@();events=@()}
function Probe {
    $watch=[Diagnostics.Stopwatch]::StartNew()
    $client=[Net.Sockets.TcpClient]::new()
    try { $task=$client.ConnectAsync($server,445); $connected=$task.Wait(3000) -and $client.Connected } catch { $connected=$false } finally { $client.Dispose() }
    $tcpMs=$watch.ElapsedMilliseconds
    $ping=[Net.NetworkInformation.Ping]::new()
    try { $reply=$ping.Send($server,1000); $icmp=$reply.Status.ToString(); $rtt=$reply.RoundtripTime } catch { $icmp='error';$rtt=$null } finally { $ping.Dispose() }
    $item=@{at=[DateTime]::UtcNow.ToString('o');tcp445=$connected;tcpMs=$tcpMs;icmp=$icmp;icmpMs=$rtt}
    $item | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $root 'network.jsonl')
    $report.probes += $item
    return $connected
}
function Event([string]$name) {
    $item=@{name=$name;at=[DateTime]::UtcNow.ToString('o')}
    $report.events += $item
    Write-Output "$($item.at) $name"
}
try {
    $reachable=$false
    for($attempt=0;$attempt -lt 12;$attempt++) {
        if(Probe) { $reachable=$true; break }
        Start-Sleep -Milliseconds 750
    }
    if(!$reachable) { throw 'TCP 445 preflight failed; no outage filter was installed' }
    Copy-Item -LiteralPath $testPath -Destination $copy
    $options="-NoProfile -NonInteractive -File `"$restricted`" -Script `"$testScript`""
    $run=Start-Process -FilePath $shell -ArgumentList $options -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'restricted.log') -RedirectStandardError (Join-Path $root 'restricted-errors.log')
    Event 'test-started'
    $deadline=[DateTime]::UtcNow.AddMinutes(7)
    $phase='online'
    while(!$run.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        $online=Probe
        if($Outage -and $phase -eq 'online' -and $online -and (Test-Path -LiteralPath (Join-Path $control 'online-done'))) {
            $blocker=(Resolve-Path -LiteralPath $PacketBlocker).Path
            $stop=Join-Path $control 'stop-filter'
            $filter=Start-Process -FilePath $blocker -ArgumentList "$server `"$stop`"" -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'filter.log') -RedirectStandardError (Join-Path $root 'filter-errors.log')
            $phase='blocking'; Event 'filter-started'
        } elseif($phase -eq 'blocking' -and !$online) {
            if($filter.HasExited -or !(Select-String -LiteralPath (Join-Path $root 'filter.log') -Pattern 'Temporary TCP 445 filters installed' -Quiet)) { throw 'Packet filter was not confirmed' }
            New-Item -ItemType File -Path (Join-Path $control 'blocked') | Out-Null
            $phase='blocked'; Event 'tcp-block-confirmed'
        } elseif($phase -eq 'blocked' -and (Test-Path -LiteralPath (Join-Path $control 'offline-observed'))) {
            New-Item -ItemType File -Path (Join-Path $control 'stop-filter') | Out-Null
            if(!$filter.WaitForExit(5000) -or $filter.ExitCode -ne 0) { throw 'Packet blocker failed to restore the connection' }
            $phase='restoring'; Event 'filter-released'
        } elseif($phase -eq 'restoring' -and $online) {
            New-Item -ItemType File -Path (Join-Path $control 'restored') | Out-Null
            $phase='restored'; Event 'tcp-restored-confirmed'
        }
        Start-Sleep -Milliseconds 750
    }
    if(!$run.HasExited) { throw 'Remote acceptance exceeded seven minutes' }
    $report.exitCode=$run.ExitCode
    $log=Get-Content -LiteralPath (Join-Path $root 'test.log') -Raw
    $report.timings=@([regex]::Matches($log,'SMB (?<name>[a-z-]+) ms=(?<ms>\d+)') | ForEach-Object {@{name=$_.Groups['name'].Value;ms=[long]$_.Groups['ms'].Value}})
    $report.passed=$run.ExitCode -eq 0 -and $log.Contains('test result: ok.') -and (!$Outage -or $phase -eq 'restored')
    if(!$report.passed) { throw 'Remote acceptance failed; see test.log and network.jsonl' }
    Event 'test-passed'
} catch {
    $report.error=$_.Exception.Message
    throw
} finally {
    if($filter -and !$filter.HasExited) { New-Item -ItemType File -Force -Path (Join-Path $control 'stop-filter') | Out-Null; if(!$filter.WaitForExit(5000)){Stop-Process -Id $filter.Id -Force} }
    # Only the copied fixture executable can be reclaimed here. Its owned
    # filesystem helper jobs are destroyed when this process terminates.
    foreach($process in Get-CimInstance Win32_Process -Filter "Name = 'remote-tests.exe'") {
        if($process.ExecutablePath -eq $copy) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    if($run -and !$run.HasExited) { if(!$run.WaitForExit(3000)){Stop-Process -Id $run.Id -Force} }
    if(Test-Path -LiteralPath $copy) { Remove-Item -LiteralPath $copy -ErrorAction SilentlyContinue }
    $report.temporaryTestBinaryRemoved=!(Test-Path -LiteralPath $copy)
    $report.restoredTcp445=Probe
    $report.endedAt=[DateTime]::UtcNow.ToString('o')
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $root 'report.json') -Encoding utf8
}
