param(
  [string]$Compiler = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe",
  [string]$GeneratedRoot = '',
  [string]$Payload = '',
  [switch]$OverlayOnly
)
$ErrorActionPreference = 'Stop'
$desktopRoot = Split-Path $PSScriptRoot -Parent
if (-not $GeneratedRoot) { $GeneratedRoot = Join-Path $desktopRoot 'src-tauri\target\release\nsis\x64' }
if (-not $Payload) { $Payload = Join-Path $desktopRoot 'src-tauri\target\release\toolknit-desktop.exe' }
$generatedRoot = $GeneratedRoot
$source = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $generatedRoot 'installer.nsi')
if ($source -match 'INSTALLWEBVIEW2MODE|MINIMUMWEBVIEW2VERSION|MicrosoftEdgeWebView2(?:Setup|RuntimeInstaller)|EdgeUpdate\\Clients|NSISdl::|inetc::') {
  throw 'Build the NSIS package with WebView2 install mode set to skip before testing.'
}
$testId = [guid]::NewGuid().ToString('N')
$product = "ToolKnit-Installer-QA-$testId"
$bundleId = "com.toolknit.installer.qa.$testId"
$dataName = "$product-data"
$appFileName = "$product.exe"
$guideSource = Join-Path $desktopRoot 'src-tauri\windows\WebView2-Setup-Guide.txt'
$manufacturer = 'ToolKnit-Installer-QA'
$taskRoot = if ($OverlayOnly) { Join-Path $env:TEMP "installer-native-$testId" } else { Join-Path $desktopRoot "tmp\test-runs\installer-native-$testId" }
$dataDirs = @("$taskRoot\roaming\$dataName", "$taskRoot\roaming\$bundleId", "$taskRoot\local\$bundleId")
$installRoot = Join-Path $taskRoot 'installed app'
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
$productKey = "HKCU:\Software\$manufacturer\$product"
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$results = [System.Collections.Generic.List[object]]::new()
New-Item -Path $taskRoot -ItemType Directory -Force | Out-Null
$env:TEMP = $taskRoot
$env:TMP = $taskRoot
foreach ($name in @('utils.nsh', 'FileAssociation.nsh', 'English.nsh', 'SimpChinese.nsh')) {
  Copy-Item -LiteralPath (Join-Path $generatedRoot $name) -Destination (Join-Path $taskRoot $name)
}
function Assert([bool]$condition, [string]$message) { if (-not $condition) { throw $message } }
function FileHash([string]$path) {
  $stream = [IO.File]::OpenRead($path)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)) }
  finally { $algorithm.Dispose(); $stream.Dispose() }
}
function Set-Define([string]$text, [string]$name, [string]$value) {
  $pattern = '(?m)^!define ' + [regex]::Escape($name) + ' ".*"\r?$'
  Assert ([regex]::IsMatch($text, $pattern)) "Missing define: $name"
  return [regex]::Replace($text, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) "!define $name `"$value`"" })
}
function Compile([string]$script) {
  $log = "$script.log"
  & $Compiler /V2 /INPUTCHARSET UTF8 $script *> $log
  Assert ($LASTEXITCODE -eq 0) "NSIS compile failed: $log"
}
function Run([string]$exe, [string]$arguments) {
  $process = Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden -PassThru
  if (-not $process.WaitForExit(60000)) {
    Stop-Process -Id $process.Id
    throw "Isolated installer timeout: $exe"
  }
  $process.Refresh()
  return $process.ExitCode
}
function Uninstall([string]$expectedStartup = '') {
  if (Test-Path -LiteralPath $uninstallKey) {
    $path = (Get-ItemProperty -LiteralPath $uninstallKey).InstallLocation.Trim('"')
    Assert ($path -eq $installRoot) 'Refusing to uninstall outside isolated directory'
    $code = Run (Join-Path $path 'uninstall.exe') "/S /CurrentUser _?=$path"
    Assert ($code -eq 0) "Uninstall failed: $code"
    Assert (-not (Test-Path -LiteralPath (Join-Path $path $appFileName))) 'App survived uninstall'
    Assert (-not (Test-Path -LiteralPath (Join-Path $path 'WebView2-Setup-Guide.txt'))) 'Guide survived uninstall'
    Assert (-not (Test-Path -LiteralPath $uninstallKey)) 'Uninstall registry survived'
    $startupProperty = (Get-ItemProperty -LiteralPath $runKey).PSObject.Properties[$product]
    $startup = if ($startupProperty) { $startupProperty.Value } else { '' }
    Assert ("$startup" -eq $expectedStartup) 'Uninstaller violated startup path ownership'
  }
}
function RunInteractiveUninstall([bool]$purge, [string]$lockedPath = '') {
  if (-not ('InstallerQaWindow' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class InstallerQaWindow {
    private delegate bool EnumChildCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumChildCallback callback, IntPtr parameter);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, StringBuilder text);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    public static IntPtr FindChild(IntPtr parent, string text) {
        IntPtr result = IntPtr.Zero;
        EnumChildWindows(parent, (window, _) => {
            var caption = new StringBuilder(256);
            SendMessage(window, 0x000d, (IntPtr)caption.Capacity, caption);
            if (!caption.ToString().Contains(text)) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
}
'@
  }
  $dataLock = if ($lockedPath) { [IO.File]::Open($lockedPath, 'Open', 'Read', 'Read') }
  $path = Join-Path $installRoot 'uninstall.exe'
  $process = Start-Process -FilePath $path -ArgumentList "/CurrentUser _?=$installRoot" -PassThru
  try {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $checkbox = $button = [IntPtr]::Zero
    $optionText = if ($purge) { -join ([char[]]@(0x6ce8, 0x518c, 0x8868)) } else { 'registry' }
    while ($checkbox -eq [IntPtr]::Zero -or $button -eq [IntPtr]::Zero) {
      $process.Refresh()
      if ($process.HasExited) { throw "Uninstaller exited before confirmation with code $($process.ExitCode)" }
      Assert ($timer.ElapsedMilliseconds -lt 10000) 'Missing the localized data and registry removal option'
      if ($process.MainWindowHandle -ne [IntPtr]::Zero) {
        $checkbox = [InstallerQaWindow]::FindChild($process.MainWindowHandle, $optionText)
        $button = [InstallerQaWindow]::GetDlgItem($process.MainWindowHandle, 1)
      }
      Start-Sleep -Milliseconds 100
    }
    $zero = [IntPtr]::Zero
    Assert ([InstallerQaWindow]::IsWindowEnabled($checkbox)) 'Expected an enabled data removal option'
    Assert ([InstallerQaWindow]::SendMessage($checkbox, 0xf0, $zero, $zero) -eq $zero) 'Data removal was selected by default'
    if ($purge) {
      [InstallerQaWindow]::SendMessage($checkbox, 0xf5, $zero, $zero) | Out-Null
      Assert ([InstallerQaWindow]::SendMessage($checkbox, 0xf0, $zero, $zero) -eq [IntPtr]1) 'The checkbox did not toggle'
    }
    [InstallerQaWindow]::PostMessage($process.MainWindowHandle, 0x111, [IntPtr]1, $button) | Out-Null
    $timer.Restart()
    $resultSeen = $false
    while (-not $process.HasExited) {
      $process.Refresh()
      Assert ($timer.ElapsedMilliseconds -lt 25000) "Interactive uninstall did not finish (registration: $(Test-Path -LiteralPath $uninstallKey), result: $resultSeen, window: $($process.MainWindowHandle))"
      if ($dataLock) {
        $popup = [InstallerQaWindow]::GetLastActivePopup($process.MainWindowHandle)
        $retry = [InstallerQaWindow]::GetDlgItem($popup, 4)
        if ($popup -ne $process.MainWindowHandle -and [InstallerQaWindow]::IsWindowEnabled($retry)) {
          Assert (Test-Path -LiteralPath $lockedPath) 'The locked file should still exist before retry'
          Assert (Test-Path -LiteralPath $uninstallKey) 'Data failure removed uninstall registration'
          Assert (Test-Path -LiteralPath (Join-Path $installRoot $appFileName)) 'Data failure removed the cleanup helper'
          $dataLock.Dispose()
          $dataLock = $null
          [InstallerQaWindow]::PostMessage($popup, 0x111, [IntPtr]4, $retry) | Out-Null
        }
      }
      if ($process.MainWindowHandle -ne [IntPtr]::Zero -and -not (Test-Path -LiteralPath $uninstallKey)) {
        $button = [InstallerQaWindow]::GetDlgItem($process.MainWindowHandle, 1)
        if ([InstallerQaWindow]::IsWindowEnabled($button)) {
          $copyText = if ($purge) { -join ([char[]]@(0x590d, 0x5236, 0x8bca, 0x65ad)) } else { 'Copy diagnostics' }
          $copy = [InstallerQaWindow]::FindChild($process.MainWindowHandle, $copyText)
          if ($copy -eq $zero) {
            [InstallerQaWindow]::PostMessage($process.MainWindowHandle, 0x111, [IntPtr]1, $button) | Out-Null
            Start-Sleep -Milliseconds 100
            continue
          }
          [InstallerQaWindow]::SendMessage($copy, 0xf5, $zero, $zero) | Out-Null
          $diagnostics = Get-Clipboard -Raw
          Assert (($diagnostics -split '\r?\n' | Where-Object {$_ -match ': .+'}).Count -eq 4) 'Expected four uninstall results in copied diagnostics'
          $resultSeen = $true
          [InstallerQaWindow]::PostMessage($process.MainWindowHandle, 0x111, [IntPtr]1, $button) | Out-Null
        }
      }
      Start-Sleep -Milliseconds 100
    }
    $process.Refresh()
    Assert (-not $dataLock) 'Expected a retry prompt for the locked app data'
    Assert $resultSeen 'Expected the native result page'
    Assert ($process.ExitCode -eq 0) "Interactive uninstall failed with code $($process.ExitCode)"
    Assert (-not (Test-Path -LiteralPath $uninstallKey)) 'Interactive uninstall left registration'
  } finally {
    if ($dataLock) { $dataLock.Dispose() }
    if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
    $process.Dispose()
  }
}
function Case([string]$name, [string]$extra = '') {
  Remove-Item -LiteralPath (Join-Path $taskRoot 'app-launch-attempted') -ErrorAction SilentlyContinue
  $code = Run $installer "/S /CurrentUser /NS $extra /D=$installRoot"
  $installedExe = Join-Path $installRoot $appFileName
  $guide = Join-Path $installRoot 'WebView2-Setup-Guide.txt'
  $results.Add([pscustomobject]@{ case = $name; exitCode = $code; appPresent = (Test-Path -LiteralPath $installedExe); guidePresent = (Test-Path -LiteralPath $guide) })
  $diagnostic = if ($code -ne 0) {
    Get-Content -LiteralPath (Join-Path $taskRoot 'install-write-failure') -ErrorAction SilentlyContinue | Select-Object -Last 1
  }
  Assert ($code -eq 0) "$name exit code $code, expected 0. $diagnostic"
  Assert (-not (Test-Path -LiteralPath (Join-Path $taskRoot 'app-launch-attempted'))) "$name unexpectedly launched the app"
  $registered = (Get-ItemProperty -LiteralPath $uninstallKey).InstallLocation.Trim('"')
  Assert ($registered -eq $installRoot) "Explicit /D directory was ignored: $registered"
  Assert (Test-Path -LiteralPath (Join-Path $installRoot 'resources\qpdf\qpdf.exe')) 'Missing bundled runtime resource'
  Assert ((FileHash $installedExe) -eq (FileHash $fixturePayload)) 'Installed payload hash mismatch'
  Assert ((FileHash $guide) -eq (FileHash $guideSource)) 'Installed guide differs from the original'
  Write-Output "PASS $name"
}

# An isolated process holds its installed executable open like a background app.
# It never creates ToolKnit windows, data, tray icons or shared registry entries.
$backgroundStub = @"
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "$taskRoot\background-process.exe"
!include FileFunc.nsh
Section
  `${GetParameters} `$0
  StrCmp `$0 "" +3
  SetErrorLevel 0
  Quit
  FileOpen `$0 "$taskRoot\background-ready" w
  FileWrite `$0 "ready"
  FileClose `$0
  Sleep 120000
  SetErrorLevel 99
SectionEnd
"@
$backgroundStubPath = Join-Path $taskRoot 'background-process.nsi'
[IO.File]::WriteAllText($backgroundStubPath, $backgroundStub)
Compile $backgroundStubPath
$source = Set-Define $source 'PRODUCTNAME' $product
$source = Set-Define $source 'MANUFACTURER' $manufacturer
$source = Set-Define $source 'BUNDLEID' $bundleId
$source = Set-Define $source 'TOOLKNIT_DATA_DIR_NAME' $dataName
$uninstallHelper = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $desktopRoot 'src-tauri\windows\uninstall.nsh')
$uninstallHelper = $uninstallHelper.Replace('StrCpy $UninstallAppData $APPDATA', ('StrCpy $UninstallAppData "' + $taskRoot + '\roaming"'))
$uninstallHelper = $uninstallHelper.Replace('StrCpy $UninstallLocalAppData $LOCALAPPDATA', ('StrCpy $UninstallLocalAppData "' + $taskRoot + '\local"'))
$uninstallHelperPath = Join-Path $taskRoot 'uninstall-qa.nsh'
[IO.File]::WriteAllText($uninstallHelperPath, $uninstallHelper, [Text.UTF8Encoding]::new($false))
$helperInclude = '!include "${TOOLKNIT_WINDOWS_DIR}\uninstall.nsh"'
Assert ($source.Contains($helperInclude)) 'Generated template is missing the uninstall helper include'
$source = $source.Replace($helperInclude, ('!include "' + $uninstallHelperPath + '"'))
$source = Set-Define $source 'TOOLKNIT_AUTOSTART_VALUE_NAME' $product
# Process probes must never see or terminate the user's real ToolKnit process.
$fixturePayload = Join-Path $taskRoot $appFileName
Copy-Item -LiteralPath $Payload -Destination $fixturePayload
$source = Set-Define $source 'MAINBINARYNAME' $product
$source = Set-Define $source 'MAINBINARYSRCPATH' $fixturePayload
# Keep the multi-user initialization path; only the test manifest omits elevation.
$multiUser = Get-Content -Raw -LiteralPath (Join-Path (Split-Path $Compiler -Parent) 'Include\MultiUser.nsh')
$multiUserPath = Join-Path $taskRoot 'MultiUser-QA.nsh'
[IO.File]::WriteAllText($multiUserPath, $multiUser.Replace('RequestExecutionLevel highest', 'RequestExecutionLevel user'))
$source = $source.Replace('!include MultiUser.nsh', "!include `"$multiUserPath`"")
$source = $source.Replace('SetCompressor /SOLID "lzma"', 'SetCompressor zlib')
# Observe launch attempts without opening a second real application instance.
$launchProbe = 'FileOpen $0 "' + $taskRoot + '\app-launch-attempted" w' + "`r`n  FileClose " + '$0'
$source = [regex]::Replace($source, '(?m)^\s*nsis_tauri_utils::RunAsUser [^\r\n]+', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $launchProbe })
# Silent NSIS skips custom pages; exercise the real maintenance callback when
# explicitly requested by a case, while keeping the test window hidden.
$upgradeProbe = @'
Section EarlyChecks
  ReadEnvStr $0 "TOOLKNIT_INSTALLER_QA_UPGRADE"
  ${If} $0 == "1"
    Call PageReinstall
  ${EndIf}
'@
$source = $source.Replace('Section EarlyChecks', $upgradeProbe)
$writeFailureProbe = @'
Function RetryInstallWrite
  FileOpen $0 "__QA_ROOT__\install-write-failure" a
  FileWrite $0 "$ToolKnitFileToCheck (Windows code $ToolKnitFileError)$\r$\n"
  FileClose $0
'@
$source = $source.Replace('Function RetryInstallWrite', $writeFailureProbe.Replace('__QA_ROOT__', $taskRoot))
# Pause after the file checks so the harness can simulate a late lock.
$lateLockProbe = @'
  ReadEnvStr $0 "TOOLKNIT_INSTALLER_QA_LATE_LOCK"
  ${If} $0 == "1"
    FileOpen $0 "__QA_ROOT__\preflight-complete" w
    FileClose $0
    StrCpy $1 200
    qa_wait_for_lock:
      IfFileExists "__QA_ROOT__\continue-install" qa_lock_ready
      IntOp $1 $1 - 1
      ${If} $1 = 0
        SetErrorLevel 70
        Abort
      ${EndIf}
      Sleep 100
      Goto qa_wait_for_lock
    qa_lock_ready:
  ${EndIf}
'@
$firstExtraction = '  !insertmacro ExtractInstallFile "${TOOLKNIT_WINDOWS_DIR}\WebView2-Setup-Guide.txt"'
Assert ($source.Contains($firstExtraction)) 'Cannot instrument the installer after its file checks'
$source = $source.Replace($firstExtraction, $lateLockProbe.Replace('__QA_ROOT__', $taskRoot) + [Environment]::NewLine + $firstExtraction)
function Installer([string]$name) {
  $text = Set-Define $source 'OUTFILE' (Join-Path $taskRoot "$name.exe")
  $script = Join-Path $taskRoot "$name.nsi"
  [IO.File]::WriteAllText($script, $text, [Text.UTF8Encoding]::new($false))
  Compile $script
  return (Join-Path $taskRoot "$name.exe")
}
# Exercise the compiled MUI checkbox and callback without launching an app.
function Test-LaunchChoice {
  $settings = [regex]::Matches($source, '(?m)^!define MUI_FINISHPAGE_RUN[^\r\n]*') | ForEach-Object { $_.Value }
  $labels = [regex]::Matches($source, '(?m)^LangString launchToolKnit [^\r\n]*') | ForEach-Object { $_.Value }
  $script = @'
Unicode true
RequestExecutionLevel user
Name "Installer QA"
OutFile "finish-qa.exe"
!include MUI2.nsh
!include FileFunc.nsh
__SETTINGS__
!define MUI_PAGE_CUSTOMFUNCTION_SHOW VerifyChoice
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
__LABELS__
Function VerifyChoice
  HideWindow
  SendMessage $mui.FinishPage.Run ${BM_GETCHECK} 0 0 $0
  ${If} $0 != ${BST_CHECKED}
    SetErrorLevel 90
    Quit
  ${EndIf}
  ${GetParameters} $1
  ${If} $1 == "/uncheck"
    SendMessage $mui.FinishPage.Run ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${EndIf}
  SetErrorLevel 11
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'user32::PostMessageW(p r0, i ${BM_CLICK}, p 0, p 0)'
FunctionEnd
Function RunMainBinary
  SetErrorLevel 12
FunctionEnd
Section
SectionEnd
'@
  $script = $script.Replace('__SETTINGS__', ($settings -join [Environment]::NewLine)).Replace('__LABELS__', ($labels -join [Environment]::NewLine))
  $file = Join-Path $taskRoot 'finish-qa.nsi'
  [IO.File]::WriteAllText($file, $script, [Text.UTF8Encoding]::new($false))
  Compile $file
  $exe = Join-Path $taskRoot 'finish-qa.exe'
  Assert ((Run $exe '/default') -eq 12) 'Default finish did not invoke the launch action'
  Assert ((Run $exe '/uncheck') -eq 11) 'Unchecking launch did not suppress the action'
  Write-Output 'PASS finish-launch-default-and-opt-out'
}

# A hidden, isolated window speaks the existing quiet-exit protocol. The
# installer must contact the exact installed path, not a same-named copy.
function Test-OverlayExit {
  $stub = Join-Path $taskRoot 'window-fixture.exe'
  Add-Type -OutputAssembly $stub -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class InstallerExitFixture : NativeWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int RegisterWindowMessage(string name);
    static readonly int prepare = RegisterWindowMessage("ToolKnitDesktop.PrepareUninstall.1");
    static readonly string dir = AppDomain.CurrentDomain.BaseDirectory;
    protected override void WndProc(ref Message msg) {
        if (msg.Msg != prepare) { base.WndProc(ref msg); return; }
        if (msg.WParam.ToInt32() == 2) {
            File.WriteAllText(dir + "notified", "quiet");
            if (File.Exists(dir + "busy")) { msg.Result = new IntPtr(1603); return; }
            msg.Result = new IntPtr(0x544b);
            Application.ExitThread();
        }
    }
    [STAThread] static void Main(string[] args) {
        if (args.Length != 0) { Environment.Exit(77); }
        var window = new InstallerExitFixture();
        window.CreateHandle(new CreateParams());
        File.WriteAllText(dir + "ready", "ready");
        Application.Run();
        GC.KeepAlive(window);
    }
}
'@
  $other = Join-Path $taskRoot 'other install'
  New-Item -ItemType Directory -Path $other | Out-Null
  $busy = Join-Path $installRoot 'busy'
  New-Item -ItemType File -Path $busy | Out-Null
  $fixtures = @()
  try {
    foreach ($dir in @($other, $installRoot)) {
      $app = Join-Path $dir $appFileName
      Copy-Item -LiteralPath $stub -Destination $app -Force
      $p = Start-Process -FilePath $app -WindowStyle Hidden -PassThru
      $fixtures += $p
      $timer = [Diagnostics.Stopwatch]::StartNew()
      while (-not (Test-Path -LiteralPath (Join-Path $dir 'ready'))) {
        Assert ((-not $p.HasExited) -and $timer.ElapsedMilliseconds -lt 10000) 'Fixture did not start'
        Start-Sleep -Milliseconds 50
      }
    }
    $code = Run $installer "/S /CurrentUser /NS /D=$installRoot"
    Assert ($code -eq 1603 -and (Test-Path -LiteralPath (Join-Path $installRoot 'notified'))) 'Busy instance did not block setup'
    Assert ((-not $p.HasExited) -and ((FileHash $app) -eq (FileHash $stub))) 'Busy app was stopped or replaced'
    $results.Add([pscustomobject]@{case='busy-overlay-preserved';exitCode=$code})
    Write-Output 'PASS busy-overlay-preserved'
    Remove-Item -LiteralPath $busy
    Case 'idle-overlay-auto-exit'
    Assert ($p.HasExited -and $p.ExitCode -eq 0) 'Target did not exit gracefully'
    Assert ((-not $fixtures[0].HasExited) -and (-not (Test-Path -LiteralPath (Join-Path $other 'notified')))) 'Another installation was contacted'
    Write-Output 'PASS same-name-other-path-preserved'
  } finally {
    foreach ($p in $fixtures) {
      if (-not $p.HasExited) { $p.Kill(); $p.WaitForExit(5000) | Out-Null }
      $p.Dispose()
    }
    $target = Join-Path $installRoot $appFileName
    if ((Test-Path -LiteralPath $target) -and ((FileHash $target) -eq (FileHash $stub))) {
      Copy-Item -LiteralPath $fixturePayload -Destination $target -Force
    }
  }
}
$priorUpgrade = $env:TOOLKNIT_INSTALLER_QA_UPGRADE
try {
  Test-LaunchChoice
  $installer = Installer 'offline-install'
  $blockedInstallRoot = Join-Path $taskRoot 'blocked app'
  $blockedResources = Join-Path $blockedInstallRoot 'resources'
  New-Item -ItemType Directory -Path $blockedResources | Out-Null
  $conflictingFile = Join-Path $blockedResources 'qpdf'
  [IO.File]::WriteAllText($conflictingFile, 'file at the expected qpdf directory')
  $code = Run $installer "/S /CurrentUser /NS /R /D=$blockedInstallRoot"
  Assert ($code -eq 1603) "Conflicting installation path returned $code, expected 1603"
  Assert (-not (Test-Path -LiteralPath (Join-Path $blockedInstallRoot $appFileName))) 'Directory failure installed the app'
  Assert (-not (Test-Path -LiteralPath $uninstallKey)) 'Directory failure registered an incomplete installation'
  Assert (-not (Test-Path -LiteralPath (Join-Path $taskRoot 'app-launch-attempted'))) 'Directory failure triggered app launch'
  Assert ([IO.File]::ReadAllText($conflictingFile) -eq 'file at the expected qpdf directory') 'Directory failure altered the conflicting file'
  $results.Add([pscustomobject]@{case='conflicting-resource-path-blocks-install';exitCode=$code})
  Write-Output 'PASS conflicting-resource-path-blocks-install'

  Case 'plain-install-with-guide'
  Test-OverlayExit
  if ($OverlayOnly) { return }
  $installedApp = Join-Path $installRoot $appFileName
  $updateLock = [System.Threading.Mutex]::new($false, "Global\$bundleId.update-uninstall")
  try {
    $code = Run (Join-Path $installRoot 'uninstall.exe') "/S /CurrentUser _?=$installRoot"
    Assert ($code -eq 1618) "Uninstall during background update returned $code, expected 1618"
    Assert (Test-Path -LiteralPath $installedApp) 'Blocked uninstall removed the application'
    Assert (Test-Path -LiteralPath $uninstallKey) 'Blocked uninstall removed registration'
    $results.Add([pscustomobject]@{case='background-update-lock-blocks-uninstall';exitCode=$code})
    Write-Output 'PASS background-update-lock-blocks-uninstall'
  } finally { $updateLock.Dispose() }
  $qpdfDll = Join-Path $installRoot 'resources\qpdf\msvcp140_codecvt_ids.dll'
  $qpdfDllHash = FileHash $qpdfDll
  # Give the installed EXE and DLL distinct contents so a partial update is observable.
  [IO.File]::AppendAllText($installedApp, 'old executable')
  [IO.File]::AppendAllText($qpdfDll, 'old DLL')
  $oldAppHash = FileHash $installedApp
  $oldDllHash = FileHash $qpdfDll
  $lockedDll = [IO.File]::Open($qpdfDll, 'Open', 'Read', 'Read')
  try {
    $code = Run $installer "/S /CurrentUser /NS /UPDATE /D=$installRoot"
    Assert ($code -eq 1603) "Locked DLL update returned $code, expected 1603"
    Assert ((FileHash $installedApp) -eq $oldAppHash) 'Update replaced the app before checking the locked DLL'
    Assert ((FileHash $qpdfDll) -eq $oldDllHash) 'Update changed the locked DLL'
    Assert (Test-Path -LiteralPath $uninstallKey) 'Blocked update removed uninstall registration'
    $results.Add([pscustomobject]@{case='locked-dll-blocks-update-before-overwrite';exitCode=$code})
    Write-Output 'PASS locked-dll-blocks-update-before-overwrite'
  } finally { $lockedDll.Dispose() }
  Case 'update-after-dll-release' '/UPDATE'
  Assert ((FileHash $qpdfDll) -eq $qpdfDllHash) 'Update after release did not restore the packaged DLL'

  [IO.File]::AppendAllText($installedApp, 'old executable')
  [IO.File]::AppendAllText($qpdfDll, 'old DLL')
  $oldAppHash = FileHash $installedApp
  $oldDllHash = FileHash $qpdfDll
  $dllItem = Get-Item -LiteralPath $qpdfDll
  $updateArguments = "/S /CurrentUser /NS /UPDATE /D=$installRoot"
  try {
    $dllItem.IsReadOnly = $true
    $code = Run $installer $updateArguments
    Assert ($code -eq 1603) "Read-only DLL update returned $code, expected 1603"
    Assert ((FileHash $installedApp) -eq $oldAppHash) 'Update changed the app before detecting a read-only DLL'
    Assert ((FileHash $qpdfDll) -eq $oldDllHash) 'Update changed the read-only DLL'
    $results.Add([pscustomobject]@{case='read-only-dll-blocks-update-before-overwrite';exitCode=$code})
    Write-Output 'PASS read-only-dll-blocks-update-before-overwrite'
  } finally { $dllItem.IsReadOnly = $false }

  $priorLateLock = $env:TOOLKNIT_INSTALLER_QA_LATE_LOCK
  $env:TOOLKNIT_INSTALLER_QA_LATE_LOCK = '1'
  try { $updating = Start-Process -FilePath $installer -ArgumentList $updateArguments -WindowStyle Hidden -PassThru }
  finally { $env:TOOLKNIT_INSTALLER_QA_LATE_LOCK = $priorLateLock }
  try {
    $readyTimer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath (Join-Path $taskRoot 'preflight-complete'))) {
      Assert (-not $updating.HasExited) 'Update exited before late-lock test could proceed'
      Assert ($readyTimer.ElapsedMilliseconds -lt 10000) 'Update never reached the write phase'
      Start-Sleep -Milliseconds 50
    }
    $concurrentExit = Run $installer $updateArguments
    Assert ($concurrentExit -eq 1618) "Concurrent update returned $concurrentExit, expected 1618"
    $results.Add([pscustomobject]@{case='concurrent-update-is-rejected';exitCode=$concurrentExit})
    Write-Output 'PASS concurrent-update-is-rejected'

    $lockedDll = [IO.File]::Open($qpdfDll, 'Open', 'Read', 'Read')
    try {
      New-Item -ItemType File -Path (Join-Path $taskRoot 'continue-install') | Out-Null
      Assert ($updating.WaitForExit(30000)) 'Update timed out after the late lock'
      Assert ($updating.ExitCode -eq 1603) "Late DLL lock returned $($updating.ExitCode), expected 1603"
      Assert ((FileHash $installedApp) -eq $oldAppHash) 'Update replaced the app despite a late DLL failure'
      Assert ((FileHash $qpdfDll) -eq $oldDllHash) 'Update changed the late-locked DLL'
      Assert (Test-Path -LiteralPath $uninstallKey) 'Failed update removed its uninstall registration'
      $results.Add([pscustomobject]@{case='late-dll-lock-keeps-old-executable';exitCode=$updating.ExitCode})
      Write-Output 'PASS late-dll-lock-keeps-old-executable'
    } finally { $lockedDll.Dispose() }
  } finally {
    if (-not $updating.HasExited) { $updating.Kill(); $updating.WaitForExit(5000) | Out-Null }
    $updating.Dispose()
  }
  Case 'update-after-late-dll-release' '/UPDATE'
  Assert ((FileHash $qpdfDll) -eq $qpdfDllHash) 'Retry after the late lock did not restore the packaged DLL'

  Copy-Item -LiteralPath (Join-Path $taskRoot 'background-process.exe') -Destination $installedApp -Force
  $backgroundProcess = Start-Process -FilePath $installedApp -WindowStyle Hidden -PassThru
  try {
    $readyTimer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath (Join-Path $taskRoot 'background-ready'))) {
      Assert (-not $backgroundProcess.HasExited) 'Background fixture exited before it was ready'
      Assert ($readyTimer.ElapsedMilliseconds -lt 10000) 'Background fixture did not become ready'
      Start-Sleep -Milliseconds 100
    }
    Assert (-not $backgroundProcess.HasExited) 'Background fixture must be running before upgrade'
    Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value '3.1.0'
    $env:TOOLKNIT_INSTALLER_QA_UPGRADE = '1'
    $code = Run $installer "/S /CurrentUser /NS /P /D=$installRoot"
    Assert ($code -ne 0) 'Upgrade proceeded while the legacy background process was running'
    Assert (-not $backgroundProcess.HasExited) 'Upgrade forcibly closed the legacy background process'
    Assert (Test-Path -LiteralPath $uninstallKey) 'Blocked upgrade removed the uninstall registration'
    $results.Add([pscustomobject]@{case='upgrade-preserves-running-legacy-process';exitCode=$code})
  } finally {
    $env:TOOLKNIT_INSTALLER_QA_UPGRADE = $priorUpgrade
    if (-not $backgroundProcess.HasExited) {
      $backgroundProcess.Kill()
      $backgroundProcess.WaitForExit(5000) | Out-Null
    }
    $backgroundProcess.Dispose()
  }
  $lockedApp = [IO.File]::Open((Join-Path $installRoot $appFileName), 'Open', 'Read', 'Read')
  try {
    $lockedExit = Run (Join-Path $installRoot 'uninstall.exe') "/S /CurrentUser _?=$installRoot"
    Assert ($lockedExit -ne 0) 'Locked app must not be reported as uninstalled'
    Assert (Test-Path -LiteralPath (Join-Path $installRoot $appFileName)) 'Locked application was removed'
    Assert (Test-Path -LiteralPath $uninstallKey) 'Failed uninstall removed its repair registration'
    Assert (Test-Path -LiteralPath (Join-Path $installRoot 'install_lang.txt')) 'Failed uninstall executed destructive hooks'
    Assert (Test-Path -LiteralPath (Join-Path $installRoot 'resources\qpdf\qpdf.exe')) 'Failed uninstall removed resources'
    $results.Add([pscustomobject]@{case='locked-uninstall-preserves-registration';exitCode=$lockedExit;appPresent=$true})
    Write-Output 'PASS locked-uninstall-preserves-registration'
  } finally { $lockedApp.Dispose() }
  $resource = Join-Path $installRoot 'resources\qpdf\qpdf.exe'
  $lockedResource = [IO.File]::Open($resource, 'Open', 'Read', 'Read')
  try {
    $lockedExit = Run (Join-Path $installRoot 'uninstall.exe') "/S /CurrentUser _?=$installRoot"
    Assert ($lockedExit -ne 0) 'Locked resource must fail uninstall'
    Assert (Test-Path -LiteralPath $uninstallKey) 'Locked resource removed uninstall registration'
    Assert (Test-Path -LiteralPath $installedApp) 'Locked resource removed the application'
    Assert (Test-Path -LiteralPath (Join-Path $installRoot 'install_lang.txt')) 'Locked resource executed destructive hooks'
    $results.Add([pscustomobject]@{case='locked-resource-preserves-installation';exitCode=$lockedExit})
    Write-Output 'PASS locked-resource-preserves-installation'
  } finally { $lockedResource.Dispose() }
  $ownedCommand = '"' + $installRoot + '\' + $appFileName + '" --autostart'
  New-ItemProperty -LiteralPath $runKey -Name $product -Value $ownedCommand -Force | Out-Null
  Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value '3.1.0'
  Remove-Item -LiteralPath $productKey -Recurse
  $env:TOOLKNIT_INSTALLER_QA_UPGRADE = '1'
  Case 'previous-version-missing-vendor-record' '/P'
  Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value '3.1.0'
  Remove-ItemProperty -LiteralPath $uninstallKey -Name UninstallString
  Case 'previous-version-install-location-fallback' '/P'
  Set-ItemProperty -LiteralPath $uninstallKey -Name DisplayVersion -Value '3.1.0'
  $previousRoot = $installRoot
  $installRoot = Join-Path $taskRoot 'relocated app'
  Case 'previous-version-new-destination' '/P'
  Assert (-not (Test-Path -LiteralPath (Join-Path $previousRoot $appFileName))) 'Old executable remains after relocation'
  $ownedCommand = '"' + $installRoot + '\' + $appFileName + '" --autostart'
  $env:TOOLKNIT_INSTALLER_QA_UPGRADE = $priorUpgrade
  Assert ((Get-ItemProperty -LiteralPath $runKey).PSObject.Properties[$product].Value -eq $ownedCommand) 'Upgrade removed the owned startup preference'
  Uninstall

  Case 'reinstall-with-guide'
  New-ItemProperty -LiteralPath $runKey -Name $product -Value '"C:\Other ToolKnit\toolknit-desktop.exe" --autostart' -Force | Out-Null
  Uninstall '"C:\Other ToolKnit\toolknit-desktop.exe" --autostart'
  Remove-ItemProperty -LiteralPath $runKey -Name $product

  foreach ($folder in $dataDirs) {
    New-Item -Path (Join-Path $folder 'nested') -ItemType Directory | Out-Null
    Set-Content -LiteralPath (Join-Path $folder 'nested\data.txt') -Value 'fixture'
  }
  $exportRoot = Join-Path $taskRoot 'exports'
  New-Item -Path $exportRoot -ItemType Directory | Out-Null
  $exportFile = Join-Path $exportRoot 'export.txt'
  Set-Content -LiteralPath $exportFile -Value 'export'
  $dataLink = Join-Path $dataDirs[0] 'nested\exports'
  New-Item -Path $dataLink -ItemType Junction -Target $exportRoot | Out-Null

  Case 'install-for-interactive-keep'
  Set-ItemProperty -LiteralPath $productKey -Name 'Installer Language' -Value '1033'
  RunInteractiveUninstall $false
  foreach ($folder in $dataDirs) {
    Assert (Test-Path -LiteralPath (Join-Path $folder 'nested\data.txt')) "Default uninstall deleted $folder"
  }
  Assert (Test-Path -LiteralPath $productKey) 'Default uninstall deleted settings registry'
  $results.Add([pscustomobject]@{case='interactive-default-keeps-data-and-registry'})
  Write-Output 'PASS interactive-default-keeps-data-and-registry'

  Case 'install-for-interactive-purge'
  Set-ItemProperty -LiteralPath $productKey -Name 'Installer Language' -Value '2052'
  RunInteractiveUninstall $true (Join-Path $dataDirs[0] 'nested\data.txt')
  foreach ($folder in $dataDirs) {
    Assert (-not (Test-Path -LiteralPath $folder)) "Selected purge left $folder"
  }
  Assert (-not (Test-Path -LiteralPath $productKey)) 'Selected purge left settings registry'
  Assert ((Get-Content -LiteralPath $exportFile) -eq 'export') 'Purge followed the junction and removed an export'
  $results.Add([pscustomobject]@{case='interactive-purge-retries-locked-data-removes-registry-preserves-export'})
  Write-Output 'PASS interactive-purge-retries-locked-data-removes-registry-preserves-export'
} catch {
  Write-Output "FAIL: $_"
  throw
} finally {
  $env:TOOLKNIT_INSTALLER_QA_UPGRADE = $priorUpgrade
  $results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $taskRoot 'results.json') -Encoding utf8
  Uninstall
  Remove-ItemProperty -LiteralPath $runKey -Name $product -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $productKey) { Remove-Item -LiteralPath $productKey -Recurse }
  # A fixed, already validated path; never enumerate user installations for cleanup.
  if (Test-Path -LiteralPath $installRoot) {
    Assert ((Resolve-Path -LiteralPath $installRoot).Path -eq $installRoot) 'Unexpected cleanup directory'
    Remove-Item -LiteralPath $installRoot -Recurse
  }
  if ($previousRoot -and (Test-Path -LiteralPath $previousRoot)) {
    Assert ([IO.Path]::GetFullPath($previousRoot).StartsWith([IO.Path]::GetFullPath($taskRoot) + [IO.Path]::DirectorySeparatorChar)) 'Unexpected previous directory'
    Remove-Item -LiteralPath $previousRoot -Recurse
  }
  Write-Output "Evidence: $taskRoot"
}
