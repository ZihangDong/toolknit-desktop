param(
  [Parameter(Mandatory)][ValidateSet('github-hosted','disposable-vm')][string]$Environment,
  [Parameter(Mandatory)][string]$CandidateInstaller,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CandidateSha256,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CandidateBinarySha256,
  [Parameter(Mandatory)][string]$CandidateVersion,
  [Parameter(Mandatory)][string]$BaselineInstaller,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$BaselineSha256,
  [Parameter(Mandatory)][string]$BaselineVersion,
  [Parameter(Mandatory)][string]$Output,
  [string]$IsolationManifest = '',
  [switch]$CurrentUserUpdateAsset
)
$ErrorActionPreference = 'Stop'
function Assert([bool]$condition, [string]$message) { if (-not $condition) { throw $message } }
# Validate the disposable machine before reading registrations or starting any
# installer. Changing TEMP/APPDATA alone cannot isolate Windows KnownFolders.
$computer = Get-CimInstance Win32_ComputerSystem
$machineUuid = (Get-CimInstance Win32_ComputerSystemProduct).UUID
if ($Environment -eq 'github-hosted') {
  Assert ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:RUNNER_OS -eq 'Windows') 'Installer QA requires an ephemeral GitHub-hosted Windows runner'
} else {
  Assert ($computer.Manufacturer -eq 'Microsoft Corporation' -and $computer.Model -eq 'Virtual Machine') 'Installer QA requires the designated disposable Hyper-V guest'
  $identity = Get-Content -LiteralPath $IsolationManifest -Raw | ConvertFrom-Json
  Assert ($identity.disposable -eq $true -and $identity.machineUuid -eq $machineUuid -and $identity.runId -match '^[a-f0-9]{32}$') 'Disposable guest identity mismatch'
  Assert (-not (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -or $_.IPv6DefaultGateway })) 'Disposable installer guest must have no default gateway'
}
Assert ([Environment]::UserInteractive -and [Diagnostics.Process]::GetCurrentProcess().SessionId -gt 0) 'Installer UI acceptance requires an interactive desktop session'
Assert ([version]$CandidateVersion -gt [version]$BaselineVersion) 'Upgrade baseline must be older than the candidate'
foreach ($entry in @(@($CandidateInstaller,$CandidateSha256),@($BaselineInstaller,$BaselineSha256))) {
  Assert ((Get-FileHash -LiteralPath $entry[0] -Algorithm SHA256).Hash -eq $entry[1]) "Installer hash mismatch: $($entry[0])"
}
$Output = [IO.Path]::GetFullPath($Output)
$temporary = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
Assert ($Output.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase) -or ($Output + '\') -eq $temporary) 'Evidence must stay beneath the shared test TEMP directory'
$null = New-Item -ItemType Directory -Path $Output -Force
$env:TEMP = $Output; $env:TMP = $Output
$report = [ordered]@{ passed=$false; environment=$Environment; machineUuid=$machineUuid; sessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId; candidate=[ordered]@{path=$CandidateInstaller;sha256=$CandidateSha256;binarySha256=$CandidateBinarySha256;version=$CandidateVersion}; baseline=[ordered]@{path=$BaselineInstaller;sha256=$BaselineSha256;version=$BaselineVersion}; checks=@(); launches=@(); data=@(); error=$null }
$registration = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\toolknit-desktop'
$installRoot = Join-Path $Output (([string][char]0x5b89 + [char]0x88c5) + ' paths with spaces\ToolKnit Desktop')
$binary = Join-Path $installRoot 'toolknit-desktop.exe'
$guide = Join-Path $installRoot 'WebView2-Setup-Guide.txt'
$regPath = "HKCU:\$registration"
$scope = '/CurrentUser'
$productRegistration = 'Software\toolknit\toolknit-desktop'
function Record([string]$name) { $report.checks += $name; Write-Output "PASS $name" }
function Run-Installer([string]$path, [string]$arguments) {
  $process = Start-Process -FilePath $path -ArgumentList $arguments -WindowStyle Hidden -PassThru
  if (-not $process.WaitForExit(180000)) { Stop-Process -Id $process.Id -Force; throw "Installer timeout: $path" }
  Assert ($process.ExitCode -eq 0) "Installer failed ($($process.ExitCode)): $path"
}
function Assert-Registered([string]$version, [string]$hash = '') {
  $entry = Get-ItemProperty -LiteralPath $regPath
  Assert ($entry.DisplayVersion -eq $version -and $entry.InstallLocation.Trim('"') -eq $installRoot) 'Unexpected version, registry scope or install location'
  Assert ((Get-Item -LiteralPath $binary).VersionInfo.ProductVersion -eq $version) 'Installed executable version mismatch'
  if ($hash) { Assert ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -eq $hash) 'Installed executable does not match the current build payload' }
}
function Assert-NoDuplicateInstall([string]$otherRegistration) {
  Assert (-not (Test-Path -LiteralPath $otherRegistration)) 'Installer created a registration in the other installation scope'
  foreach ($defaultRoot in @("$env:LOCALAPPDATA\toolknit-desktop","$env:LOCALAPPDATA\Programs\toolknit-desktop","$env:ProgramFiles\toolknit-desktop")) {
    Assert (-not (Test-Path -LiteralPath (Join-Path $defaultRoot 'toolknit-desktop.exe'))) "Installer wrote a second copy to $defaultRoot"
  }
}
function Clear-LegacyLocation([string]$hive) {
  & reg.exe delete "$hive\$productRegistration" /ve /f
  Assert ($LASTEXITCODE -eq 0) 'Failed to remove the legacy installation path'
}
function Stop-OwnedApp($process) {
  if (-not $process) { return }
  $process.Refresh()
  if (-not $process.HasExited) {
    Assert ($process.Path -eq $binary) 'Refusing to stop an unrelated executable'
    $null = $process.CloseMainWindow()
    if (-not $process.WaitForExit(2000)) { Stop-Process -Id $process.Id -Force; $null = $process.WaitForExit(10000) }
  }
}
function Launch-Installed([string]$phase) {
  $app = Start-Process -FilePath $binary -PassThru -WindowStyle Normal
  try {
    $watch = [Diagnostics.Stopwatch]::StartNew(); $nodes = @(); $runtime = $null
    while ($watch.Elapsed.TotalSeconds -lt 60) {
      $app.Refresh(); Assert (-not $app.HasExited) "Installed $phase app quit before the home page rendered"
      $runtime = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)" | Select-Object -First 1
      if ($app.MainWindowHandle -ne 0 -and $runtime) {
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
        $all = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $nodes = @(foreach ($node in $all) { if ($node.Current.Name) { [pscustomobject]@{name=$node.Current.Name;type=$node.Current.ControlType.ProgrammaticName} } })
        if (($nodes | Where-Object type -eq 'ControlType.Document') -and $nodes.Count -ge 10 -and ($nodes | Where-Object name -Match '\u5de5\u5177|\u641c\u7d22|Tools|Search')) { break }
      }
      Start-Sleep -Milliseconds 500
    }
    Assert ($app.MainWindowHandle -ne 0 -and $runtime -and ($nodes | Where-Object type -eq 'ControlType.Document') -and $nodes.Count -ge 10 -and ($nodes | Where-Object name -Match '\u5de5\u5177|\u641c\u7d22|Tools|Search')) 'Installed home page did not become visible in the real WebView2 desktop'
    $report.launches += [ordered]@{phase=$phase;appPid=$app.Id;sessionId=$app.SessionId;runtimePid=$runtime.ProcessId;windowHandle=$app.MainWindowHandle.ToInt64();namedElements=$nodes.Count;elements=@($nodes | Select-Object -First 60)}
    try {
      $bounds = $window.Current.BoundingRectangle
      $image = New-Object Drawing.Bitmap ([int]$bounds.Width),([int]$bounds.Height)
      $graphics = [Drawing.Graphics]::FromImage($image)
      try { $graphics.CopyFromScreen([int]$bounds.X,[int]$bounds.Y,0,0,$image.Size); $image.Save((Join-Path $Output "$phase.png"),[Drawing.Imaging.ImageFormat]::Png) }
      finally { $graphics.Dispose(); $image.Dispose() }
    } catch { $report.launches[$report.launches.Count-1].screenshotError=$_.Exception.Message; Write-Output "Supplementary screenshot unavailable: $($_.Exception.Message)" }
    Record "$phase real installed main window and WebView home page"
  } finally { Stop-OwnedApp $app }
}
function Uninstall-Current {
  Assert-Registered (Get-Item -LiteralPath $binary).VersionInfo.ProductVersion
  Run-Installer (Join-Path $installRoot 'uninstall.exe') "/S $scope _?=$installRoot"
  Assert (-not (Test-Path -LiteralPath $binary) -and -not (Test-Path -LiteralPath $regPath)) 'Uninstall left the executable or registration'
}
try {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
  # A cloned historical QA image can contain an old machine installation. It
  # is removed only inside the UUID-checked disposable guest, never on a host.
  foreach ($existing in @("HKCU:\$registration","HKLM:\$registration","HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\toolknit-desktop")) {
    if (Test-Path -LiteralPath $existing) {
      Assert ($Environment -eq 'disposable-vm') 'A clean GitHub runner unexpectedly has ToolKnit installed'
      $entry = Get-ItemProperty -LiteralPath $existing; $oldRoot = $entry.InstallLocation.Trim('"')
      Assert ($oldRoot -and (Test-Path -LiteralPath (Join-Path $oldRoot 'uninstall.exe'))) 'Guest installation cannot be safely reset'
      $existingScope = if ($existing.StartsWith('HKCU:')) { '/CurrentUser' } else { '/AllUsers' }
      Run-Installer (Join-Path $oldRoot 'uninstall.exe') "/S $existingScope _?=$oldRoot"
      Assert (-not (Test-Path -LiteralPath $existing)) 'Guest initial uninstall failed'
    }
  }
  Assert (-not (Get-Process -Name toolknit-desktop -ErrorAction SilentlyContinue)) 'Unexpected ToolKnit process in test machine'
  Assert (-not (Test-Path -LiteralPath $installRoot)) 'Test install root already exists'
  Run-Installer $CandidateInstaller "/S /NS /CurrentUser /D=$installRoot"
  Assert-Registered $CandidateVersion $CandidateBinarySha256; Record 'current candidate silent clean install, Unicode/space path, version and payload SHA256'
  Assert (Test-Path -LiteralPath $guide -PathType Leaf) 'Clean install did not include the WebView2 setup guide'
  Launch-Installed 'candidate-clean'
  Uninstall-Current; Record 'current candidate clean uninstall'
  Assert (-not (Test-Path -LiteralPath $guide)) 'Clean uninstall did not remove the WebView2 setup guide'
  Run-Installer $BaselineInstaller "/S /NS /CurrentUser /D=$installRoot"
  Assert-Registered $BaselineVersion; Record 'real older baseline installed'
  Launch-Installed 'baseline'
  $sentinel = [guid]::NewGuid().ToString('N')
  $dataFiles = @()
  foreach ($folder in @((Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'ToolKnit'))) {
    $null = New-Item -ItemType Directory -Path $folder -Force
    $file = Join-Path $folder "installer-upgrade-$sentinel.json"
    [IO.File]::WriteAllText($file, ('{"synthetic":"' + $sentinel + '"}'))
    $dataFiles += [ordered]@{path=$file;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash}
  }
  $outputFolder = Join-Path $Output ([string][char]0x7528 + [char]0x6237 + [char]0x8f93 + [char]0x51fa); $null = New-Item -ItemType Directory -Path $outputFolder -Force
  $outputConfig = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'ToolKnit\output-location.json'
  [IO.File]::WriteAllText($outputConfig, (@{output_root=$outputFolder} | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
  $dataFiles += [ordered]@{path=$outputConfig;sha256=(Get-FileHash -LiteralPath $outputConfig -Algorithm SHA256).Hash}
  if ($CurrentUserUpdateAsset) {
    Run-Installer $CandidateInstaller "/S /NS /UPDATE /D=$installRoot"
  } else {
    # The current-user-only installer registers DisplayVersion and InstallLocation
    # without writing the MultiUser mode marker.
    Remove-ItemProperty -LiteralPath $regPath -Name 'CurrentUser'
    Clear-LegacyLocation 'HKCU'
    Run-Installer $CandidateInstaller '/S /NS /UPDATE'
  }
  Assert-Registered $CandidateVersion $CandidateBinarySha256; Record 'older baseline upgraded to exact current candidate and prior install location retained'
  Assert-NoDuplicateInstall "HKLM:\$registration"
  Record 'current-user update did not create a second install in a default folder or machine scope'
  Assert (Test-Path -LiteralPath $guide -PathType Leaf) 'Upgrade did not include the WebView2 setup guide'
  foreach ($file in $dataFiles) { Assert ((Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash -eq $file.sha256) "Upgrade changed persisted data: $($file.path)" }
  Record 'upgrade preserves core output configuration and synthetic data in actual application/WebView KnownFolders'
  Launch-Installed 'candidate-upgraded'
  foreach ($file in $dataFiles) { Assert ((Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash -eq $file.sha256) "Post-upgrade startup changed persisted data: $($file.path)" }
  Uninstall-Current
  Assert (-not (Test-Path -LiteralPath $guide)) 'Uninstall after upgrade did not remove the WebView2 setup guide'
  foreach ($file in $dataFiles) { Assert ((Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash -eq $file.sha256) "Default uninstall removed user data: $($file.path)" }
  $report.data = $dataFiles
  if ($CurrentUserUpdateAsset) {
    Run-Installer $BaselineInstaller "/S /NS /CurrentUser /D=$installRoot"
    Clear-LegacyLocation 'HKCU'
    Run-Installer $CandidateInstaller '/S /NS /UPDATE'
    Assert-Registered $CandidateVersion $CandidateBinarySha256
    Assert-NoDuplicateInstall "HKLM:\$registration"
    Record 'current-user package recovered the quoted InstallLocation without an explicit directory'
    Uninstall-Current
  } elseif ($Environment -eq 'disposable-vm') {
    $regPath = "HKLM:\$registration"
    $scope = '/AllUsers'
    Run-Installer $BaselineInstaller "/S /NS $scope /D=$installRoot"
    Assert-Registered $BaselineVersion
    Clear-LegacyLocation 'HKLM'
    Run-Installer $CandidateInstaller '/S /NS /UPDATE'
    Assert-Registered $CandidateVersion $CandidateBinarySha256
    Assert-NoDuplicateInstall "HKCU:\$registration"
    Record 'machine-wide update recovered the quoted InstallLocation without an explicit scope or directory'
    Launch-Installed 'candidate-machine-upgraded'
    Uninstall-Current
  }
  Assert ((Get-FileHash -LiteralPath $CandidateInstaller -Algorithm SHA256).Hash -eq $CandidateSha256) 'Candidate package changed during acceptance'
  Record 'final uninstall removes binaries/registration and retains user data'
  $report.passed = $true
} catch { $report.error = $_.Exception.Message; throw }
finally { $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $Output 'report.json') -Encoding UTF8 }
