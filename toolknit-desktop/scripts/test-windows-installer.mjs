import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { installUninstallTaskHandler } from '../src/platform/uninstall-tasks.js';

{
  const window = new EventTarget();
  window.document = { body: { inert: false } };
  const commands = [];
  const { promise: completed, resolve: complete } = Promise.withResolvers();
  let polls = 0;
  installUninstallTaskHandler({
    window,
    Channel: class {},
    center: { list: () => [], flush: () => commands.push('flush') },
    async invoke(command, args) {
      commands.push(command);
      if (command === 'uninstall_task_choice') {
        assert.match(args.labels.join(), /Recording export or recovery/);
        assert.equal(args.canStop, false);
        args.reply.onmessage('wait');
      }
      if (command === 'uninstall_task_status') {
        assert.equal(window.document.body.inert, false);
        return [false, false, ++polls === 1];
      }
      if (command === 'complete_uninstall_tasks') complete(args.outcome);
    }
  });
  window.dispatchEvent(new CustomEvent('toolknit:prepare-uninstall', {
    detail: { quiet: false, recording: false, converting: false, recordingFileWork: true }
  }));
  assert.equal(await completed, 'ready');
  assert.deepEqual(commands, [
    'uninstall_task_choice', 'uninstall_task_status', 'uninstall_task_status', 'flush', 'complete_uninstall_tasks'
  ]);
}

const source = await readFile(new URL('../src-tauri/windows/installer.nsi', import.meta.url), 'utf8');
const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const upgrade = await readFile(new URL('../src-tauri/windows/upgrade.nsh', import.meta.url), 'utf8');
const cleanup = await readFile(new URL('../src-tauri/windows/uninstall.nsh', import.meta.url), 'utf8');
const autostart = await readFile(new URL('../src-tauri/src/native_runtime/core/autostart.rs', import.meta.url), 'utf8');
const updateHandoff = await readFile(new URL('../src-tauri/src/native_runtime/app_update/windows_update/handoff.rs', import.meta.url), 'utf8');
const guide = await readFile(new URL('../src-tauri/windows/WebView2-Setup-Guide.txt', import.meta.url), 'utf8');
assert.equal(config.bundle.windows.webviewInstallMode.type, 'skip');
assert.doesNotMatch(source, /WebView2(?!-Setup-Guide\.txt)|EdgeUpdate|NSISdl::|inetc::|ExecShell\s+"open"\s+"https?:/i);
assert.match(source, /Section Install\b[\s\S]*ExtractInstallFile "\$\{TOOLKNIT_WINDOWS_DIR\}\\WebView2-Setup-Guide\.txt"/);
assert.match(source, /Section Uninstall\b[\s\S]*RemoveUninstallFile "\$INSTDIR\\WebView2-Setup-Guide\.txt"/);
assert.match(guide, /^\uFEFF[\s\S]*独立安装程序[\s\S]*目标电脑离线[\s\S]*Evergreen Standalone Installer[\s\S]*target computer is offline/);
assert.match(guide, /https:\/\/developer\.microsoft\.com\/microsoft-edge\/webview2\/#download-section/);
assert.doesNotMatch(source, /!define MUI_FINISHPAGE_RUN_NOTCHECKED/);
assert.match(source, /!define MUI_FINISHPAGE_RUN\s+!define MUI_FINISHPAGE_RUN_TEXT "\$\(launchToolKnit\)"\s+!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary/);
assert.match(source, /Function \.onInstSuccess[\s\S]*?\$PassiveMode = 1\s+\$\{OrIf\} \$\{Silent\}[\s\S]*?"\/R"/);
assert.match(upgrade, /ExecWait '"\$PLUGINSDIR\\\$\{MAINBINARYNAME\}\.exe" --install-prepare "\$ToolKnitFileToCheck"'/);
assert.match(upgrade, /\$ToolKnitFileToCheck == "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"\s+Call RequestInstallExit/);
assert.doesNotMatch(upgrade, /KillProcess|taskkill|TerminateProcess|ExecWait [^\n]*\$INSTDIR/i);
assert.match(source, /Function RunMainBinary\s+\$\{If\} \$\{RebootFlag\}\s+Return/);
assert.match(source, /Function \.onInstSuccess\s+\$\{If\} \$\{RebootFlag\}\s+SetErrorLevel 3010/);
assert.match(source, /Function RestorePreviousInstallLocation\s+\$\{If\} \$RequestedInstallDir != ""/);
const startupName = autostart.match(/const VALUE_NAME: &str = "([^"]+)"/)[1];
assert.ok(source.includes(`!define TOOLKNIT_AUTOSTART_VALUE_NAME "${startupName}"`));
assert.match(source, /!insertmacro RemoveUninstallStartup "\$\{TOOLKNIT_AUTOSTART_VALUE_NAME\}"/);
assert.match(cleanup, /ReadRegStr \$0 HKU "\$UninstallUserSid\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\$\{Name\}"/);
assert.match(cleanup, /\$0 == '\$\\"\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe\$\\" --autostart'\s+!insertmacro RemoveUninstallRegistryValue HKU/);
assert.match(cleanup, /GetShellWindow/);
assert.match(cleanup, /ImpersonateLoggedOnUser/);
assert.doesNotMatch(source, /!insertmacro CheckIfAppIsRunning/);
for (const label of ['launchToolKnit', 'installClosingApp', 'installAppBusy', 'upgradeUninstallFailed', 'upgradeUninstallReboot', 'appFileReleaseFailed', 'fileSearchCleanupFailed', 'uninstallTitle', 'uninstallPurge', 'uninstallLeftovers', 'uninstallChangeInProgress']) {
  for (const language of ['ENGLISH', 'SIMPCHINESE']) {
    assert.ok(source.includes(`LangString ${label} \${LANG_${language}}`));
  }
}
const reinstall = source.slice(source.indexOf('Function PageLeaveReinstall'), source.indexOf('FunctionEnd', source.indexOf('Function PageLeaveReinstall')));
assert.ok(!reinstall.includes('${FileExists} "$INSTDIR'), 'uninstall result must not inspect the new destination');
assert.match(upgrade, /\$\{FileExists\} "\$PreviousInstallDir\\\$PreviousMainBinary"/);
assert.match(upgrade, /ClearErrors\s+ExecWait '\$PreviousUninstallCommand' \$PreviousUninstallExitCode\s+\$\{If\} \$\{Errors\}/, 'capture launch failure before UI calls');
assert.match(upgrade, /\/\$MultiUser\.InstallMode/);
assert.match(upgrade, /\$PreviousVersionComparison != 0[\s\S]*\/UPDATE/);
assert.match(upgrade, /_\?=\$PreviousInstallDir/);
assert.match(reinstall, /\$PassiveMode = 1\s+StrCpy \$R1 1/, 'passive setup must not read a nonexistent radio control');
assert.match(reinstall, /"reboot-required"[\s\S]*SetErrorLevel 3010\s+Quit/, 'do not overwrite files pending deletion on reboot');
assert.ok(source.indexOf('!include "${TOOLKNIT_WINDOWS_DIR}\\upgrade.nsh"') < source.indexOf('Function PageReinstall'));
const uninstall = source.slice(source.indexOf('Section Uninstall'), source.indexOf('Function RestorePreviousInstallLocation'));
assert.ok(updateHandoff.includes(`w!(r"Global\\${config.identifier}.update-uninstall")`), 'the update worker and NSIS must name the same global mutex');
assert.match(uninstall, /CreateMutexExW[^\n]+"Global\\\$\{BUNDLEID\}\.update-uninstall"[^\n]*\n[\s\S]*SetErrorLevel 1618[\s\S]*Quit[\s\S]*Call un\.CloseRunningToolKnit/);
assert.match(reinstall, /\$\{If\} \$UpdateMode = 1\s+Goto reinst_done[\s\S]*reinst_uninstall:\s+[\s\S]*Call InvokePreviousUninstaller/, 'background updates use the overlay path and will not invoke the locked uninstaller');
assert.ok(uninstall.lastIndexOf('!insertmacro CheckUninstallFile') < uninstall.indexOf('TOOLKNIT_SEARCH_PREUNINSTALL'));
assert.ok(uninstall.indexOf('TOOLKNIT_SEARCH_PREUNINSTALL') < uninstall.indexOf('RemoveUninstallFile "$INSTDIR\\${MAINBINARYNAME}.exe"'), 'service helper must run before the executable is removed');
assert.ok(uninstall.indexOf('Call un.PurgeAppData') < uninstall.indexOf('RemoveUninstallRegistryKey SHCTX $UninstallHive "${UNINSTKEY}"'), 'keep uninstall registration until data removal succeeds');
assert.match(cleanup, /Function un\.ConfirmUninstall\s+\$\{If\} \$PassiveMode = 1\s+\$\{OrIf\} \$UpdateMode = 1\s+Abort/);
assert.match(source, /StrCpy \$DeleteAppDataCheckboxState \$\{BST_UNCHECKED\}/);
assert.doesNotMatch(cleanup, /^\s*RMDir\s+\/r\b/im, 'app cleanup must not follow directory junctions');
assert.match(upgrade, /CreateFileW[^\n]+\?e'\s+Pop \$ToolKnitFileError/, 'capture Windows error before another API can overwrite it');
console.log('Windows installer offline, manual guide, upgrade, reboot, path and startup ownership contracts passed.');
