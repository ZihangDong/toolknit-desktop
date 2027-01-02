param(
  [Parameter(Mandatory)][string]$CandidateInstaller,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CandidateSha256,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CandidateBinarySha256,
  [Parameter(Mandatory)][string]$CandidateVersion,
  [Parameter(Mandatory)][string]$BaselineInstaller,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$BaselineSha256,
  [Parameter(Mandatory)][string]$BaselineVersion,
  [string]$ParentVmName = 'ToolKnit Release Acceptance Offline',
  [Parameter(Mandatory)][string]$CredentialPath,
  [string]$CandidateBuildBinary,
  [switch]$CurrentUserUpdateAsset
)
$ErrorActionPreference = 'Stop'
function Assert([bool]$condition,[string]$message) { if (-not $condition) { throw $message } }
$appRoot = Split-Path $PSScriptRoot -Parent
$testRoot = [IO.Path]::GetFullPath((Join-Path $appRoot 'tmp')).TrimEnd('\') + '\'
$parent = Get-VM -Name $ParentVmName
Assert ($parent.State -eq 'Off') 'Source QA VM must remain shut down'
$drives = @(Get-VMHardDiskDrive -VM $parent)
Assert ($drives.Count -eq 1) 'Expected exactly one source QA disk'
$parentPath = (Resolve-Path -LiteralPath $drives[0].Path).Path
Assert ($parentPath.StartsWith($testRoot,[StringComparison]::OrdinalIgnoreCase)) 'Source VM disk must belong to this project temporary QA directory'
Assert (-not (Get-VMNetworkAdapter -VM $parent | Where-Object SwitchName)) 'Source QA VM must have no connected switch'
foreach ($entry in @(@($CandidateInstaller,$CandidateSha256),@($BaselineInstaller,$BaselineSha256))) { Assert ((Get-FileHash -LiteralPath $entry[0] -Algorithm SHA256).Hash -eq $entry[1]) "Package SHA256 mismatch: $($entry[0])" }
$CandidateInstaller = (Resolve-Path -LiteralPath $CandidateInstaller).Path
$BaselineInstaller = (Resolve-Path -LiteralPath $BaselineInstaller).Path
$credential = Import-Clixml -LiteralPath $CredentialPath
$runId = [guid]::NewGuid().ToString('N')
$output = Join-Path $appRoot "tmp/test-runs/release-installer-vm-$runId"
$null = New-Item -ItemType Directory -Path $output
$env:TEMP=$output; $env:TMP=$output
if (-not $CandidateBuildBinary) { $CandidateBuildBinary = Join-Path $appRoot 'src-tauri/target/release/toolknit-desktop.exe' }
& node "$PSScriptRoot/verify-release-installer-payload.mjs" --installer $CandidateInstaller --build-binary $CandidateBuildBinary --output $output
Assert ($LASTEXITCODE -eq 0) 'Candidate NSIS payload must match the exact current build with only the Tauri bundle marker patch'
$payload = Get-Content -LiteralPath (Join-Path $output 'payload.json') -Raw | ConvertFrom-Json
Assert ($payload.candidateBinarySha256 -eq $CandidateBinarySha256) 'CandidateBinarySha256 must be the verified extracted NSIS payload SHA256; see payload.json'
$vmName = "ToolKnit Release Gate $runId"
$vhd = Join-Path $output 'guest/os.vhdx'
$null = New-Item -ItemType Directory -Path (Split-Path $vhd -Parent)
$parentHash = (Get-FileHash -LiteralPath $parentPath -Algorithm SHA256).Hash
$evidence = [ordered]@{runId=$runId;parentVm=$ParentVmName;parentDisk=$parentPath;parentSha256Before=$parentHash;childVm=$vmName;childDisk=$vhd;networkDisconnected=$true;candidateSha256=$CandidateSha256;baselineSha256=$BaselineSha256;passed=$false;error=$null}
$vm=$null; $session=$null
try {
  $null = New-VHD -Path $vhd -ParentPath $parentPath -Differencing
  $vm = New-VM -Name $vmName -Generation 2 -MemoryStartupBytes 4GB -Path (Join-Path $output 'guest') -VHDPath $vhd
  Set-VM -VM $vm -AutomaticCheckpointsEnabled $false
  Set-VMProcessor -VM $vm -Count 2
  Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows
  Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
  Enable-VMTPM -VM $vm
  Assert (-not (Get-VMNetworkAdapter -VM $vm | Where-Object SwitchName)) 'Disposable clone unexpectedly connected to a switch'
  Start-VM -VM $vm
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while ($watch.Elapsed.TotalSeconds -lt 240 -and -not $session) {
    try { $session=New-PSSession -VMId $vm.Id -Credential $credential -ErrorAction Stop } catch { Start-Sleep -Seconds 2 }
  }
  Assert ($null -ne $session) 'PowerShell Direct could not connect to the disposable clone'
  $guestRoot="C:\ToolKnitAcceptance\release-gate-$runId"
  $identity=Invoke-Command -Session $session -ScriptBlock {
    param($root,$id)
    $pc=Get-CimInstance Win32_ComputerSystem
    if ($pc.Name -ne 'TOOLKNIT-QA' -or $pc.Model -ne 'Virtual Machine' -or $pc.Manufacturer -ne 'Microsoft Corporation') { throw 'Unexpected QA guest identity' }
    if (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -or $_.IPv6DefaultGateway }) { throw 'QA guest must be offline' }
    $null=New-Item -ItemType Directory -Path $root
    $uuid=(Get-CimInstance Win32_ComputerSystemProduct).UUID
    @{disposable=$true;runId=$id;machineUuid=$uuid} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'isolation.json') -Encoding UTF8
    $uuid
  } -ArgumentList $guestRoot,$runId
  $evidence.guestMachineUuid=$identity
  Copy-Item -LiteralPath $CandidateInstaller -Destination "$guestRoot\candidate.exe" -ToSession $session
  Copy-Item -LiteralPath $BaselineInstaller -Destination "$guestRoot\baseline.exe" -ToSession $session
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'qa-release-installer.ps1') -Destination "$guestRoot\qa-release-installer.ps1" -ToSession $session
  # Run in the already logged-in desktop token, rather than PS Direct's
  # non-interactive session 0. UI Automation must observe the real main window.
  $taskName="ToolKnit-Release-Gate-$runId"
  Invoke-Command -Session $session -ScriptBlock {
    param($root,$task,$candidateHash,$binaryHash,$version,$baselineHash,$baselineVersion,$currentUserUpdateAsset)
    $desktop=Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Where-Object SessionId -GT 0 | Select-Object -First 1
    if (-not $desktop) { throw 'QA clone has no logged-in interactive desktop; log into the disposable clone before acceptance' }
    $owner=Invoke-CimMethod -InputObject $desktop -MethodName GetOwner
    $account="$($owner.Domain)\$($owner.User)"
    $arguments=@{Environment='disposable-vm';CandidateInstaller="$root\candidate.exe";CandidateSha256=$candidateHash;CandidateBinarySha256=$binaryHash;CandidateVersion=$version;BaselineInstaller="$root\baseline.exe";BaselineSha256=$baselineHash;BaselineVersion=$baselineVersion;Output="$root\tmp\test-runs";IsolationManifest="$root\isolation.json"}
    if ($currentUserUpdateAsset) { $arguments.CurrentUserUpdateAsset=$true }
    $arguments | ConvertTo-Json | Set-Content -LiteralPath "$root\arguments.json" -Encoding UTF8
    $entry=@'
$ErrorActionPreference='Stop'
$env:TEMP=Join-Path $PSScriptRoot 'tmp/test-runs';$env:TMP=$env:TEMP
$null=New-Item -ItemType Directory -Path $env:TEMP -Force
Start-Transcript -LiteralPath (Join-Path $env:TEMP 'acceptance.log')
try {
  $values=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'arguments.json') -Raw | ConvertFrom-Json
  $parameters=@{};foreach($property in $values.PSObject.Properties){$parameters[$property.Name]=$property.Value}
  & (Join-Path $PSScriptRoot 'qa-release-installer.ps1') @parameters
  exit 0
} catch { $_ | Out-String | Add-Content -LiteralPath (Join-Path $env:TEMP 'failure.log'); exit 1 }
finally {
  Stop-Transcript
  [IO.File]::WriteAllText((Join-Path $env:TEMP 'completed.json'), '{"completed":true}')
}
'@
    [IO.File]::WriteAllText("$root\run.ps1",$entry,[Text.UTF8Encoding]::new($true))
    $null=New-Item -ItemType Directory -Path "$root\tmp\test-runs" -Force
    $errors=$null
    [System.Management.Automation.Language.Parser]::ParseFile("$root\run.ps1",[ref]$null,[ref]$errors) | Out-Null
    if ($errors.Count) { throw ($errors | Out-String) }
    $action=New-ScheduledTaskAction -Execute "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\run.ps1`""
    $principal=New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Highest
    $settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
    $null=Register-ScheduledTask -TaskName $task -Action $action -Principal $principal -Settings $settings
    # The audit-mode QA image can queue normal demand starts indefinitely.
    # RunEx selects the already observed desktop session and ignores scheduler
    # conditions, while retaining the registered InteractiveToken principal.
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $null=$scheduler.GetFolder('\').GetTask($task).RunEx($null,6,[int]$desktop.SessionId,$null)
  } -ArgumentList $guestRoot,$taskName,$CandidateSha256,$CandidateBinarySha256,$CandidateVersion,$BaselineSha256,$BaselineVersion,$CurrentUserUpdateAsset.IsPresent
  $watch.Restart();$done=$false
  while ($watch.Elapsed.TotalSeconds -lt 900 -and -not $done) {
    Start-Sleep -Seconds 3
    $state=Invoke-Command -Session $session -ScriptBlock {param($task,$root) $item=Get-ScheduledTask -TaskName $task; $info=Get-ScheduledTaskInfo -TaskName $task; @{state=[string]$item.State;lastResult=$info.LastTaskResult;lastRun=$info.LastRunTime;completed=Test-Path -LiteralPath "$root\tmp\test-runs\completed.json"} } -ArgumentList $taskName,$guestRoot
    # Initial LastTaskResult can be zero, and audit-mode tasks can retain a
    # Queued state after a RunEx instance completes. Require our fresh marker.
    $done=$state.completed -eq $true
  }
  $evidence.taskState=$state
  Invoke-Command -Session $session -ScriptBlock { param($root,$task) Export-ScheduledTask -TaskName $task | Set-Content -LiteralPath "$root\tmp\test-runs\task.xml"; Get-ScheduledTaskInfo -TaskName $task | Select-Object LastRunTime,LastTaskResult,NumberOfMissedRuns | ConvertTo-Json | Set-Content -LiteralPath "$root\tmp\test-runs\task.json" } -ArgumentList $guestRoot,$taskName
  Copy-Item -Path "$guestRoot\tmp\test-runs" -Destination (Join-Path $output 'evidence') -FromSession $session -Recurse
  Assert $done 'Disposable installer acceptance timed out'
  Assert ($state.lastResult -eq 0) "Guest acceptance failed: $($state.lastResult)"
  $report=Get-Content -LiteralPath (Join-Path $output 'evidence/report.json') -Raw | ConvertFrom-Json
  Assert ($report.passed -eq $true -and $report.candidate.sha256 -eq $CandidateSha256) 'Guest did not accept the exact candidate package'
  $evidence.passed=$true
} catch { $evidence.error=$_.Exception.Message; throw }
finally {
  if ($session) { Remove-PSSession $session }
  if ($vm) {
    $current=Get-VM -Id $vm.Id
    if ($current.State -ne 'Off') { Stop-VM -VM $current -TurnOff -Force }
    Remove-VM -VM $current -Force
  }
  # The differential disk and reports remain for diagnosis; the original disk
  # is never mounted writable and its content hash must stay unchanged.
  $evidence.parentSha256After=(Get-FileHash -LiteralPath $parentPath -Algorithm SHA256).Hash
  $evidence.parentUnchanged=$evidence.parentSha256After -eq $parentHash
  $evidence.parentStateAfter=[string](Get-VM -Name $ParentVmName).State
  $evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $output 'host-report.json') -Encoding UTF8
  Assert ($evidence.parentUnchanged -and $evidence.parentStateAfter -eq 'Off') 'Source QA VM changed during disposable acceptance'
  Write-Output "Installer VM evidence: $output"
}
