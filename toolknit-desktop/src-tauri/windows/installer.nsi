Unicode true
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  SetCompressor /SOLID "{{compression}}"
!endif

{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WinVer.nsh
!include WordFunc.nsh
!include "Win\RestartManager.nsh"
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define TOOLKNIT_AUTOSTART_VALUE_NAME "ToolKnitDesktop"
!define TOOLKNIT_DATA_DIR_NAME "ToolKnit"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName
Var RequestedInstallDir
Var RememberedInstallDir
!if "${INSTALLMODE}" == "both"
  Var PreviousAllUsersInstallDir
!endif

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

{{#if additional_plugins_path}}
!addplugindir "${ADDITIONALPLUGINSPATH}"
{{/if}}

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  ; Both the universal installer and the current-user package register a version.
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "DisplayVersion"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

!include "${TOOLKNIT_WINDOWS_DIR}\upgrade.nsh"
!include "${TOOLKNIT_WINDOWS_DIR}\uninstall.nsh"

!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  StrCpy $WixMode 0
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto compare_version
  wix_loop_done:

  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ReadRegStr $R4 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $R5 SHCTX "${UNINSTKEY}" "InstallLocation"
  ${IfThen} "$R0$R1$R4$R5" == "" ${|} Abort ${|}

  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0
  StrCpy $PreviousVersionComparison $R0
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${Else}
    Abort
  ${EndIf}

  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${If} $PassiveMode = 1
    StrCpy $R1 1
  ${Else}
    ${NSD_GetState} $R2 $R1
  ${EndIf}

  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ${If} $PreviousVersionComparison = 0
    ${If} $R1 = 1
      Goto reinst_done
    ${Else}
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $PreviousVersionComparison = 1
    ${If} $R1 = 1
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done
    ${EndIf}
  ${ElseIf} $PreviousVersionComparison = -1
    ${If} $R1 = 1
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    ${If} $WixMode = 1
      StrCpy $PreviousInstallDir ""
      ReadRegStr $PreviousUninstallCommand HKLM "$R6" "UninstallString"
    ${Else}
      Call PreparePreviousUninstaller
      ${If} $PreviousUninstallStatus != ""
        Goto reinst_failed
      ${EndIf}
    ${EndIf}
    HideWindow
    Call InvokePreviousUninstaller
    BringToFront
    ${If} $PreviousUninstallStatus == ""
      ${If} $PreviousVersionComparison = 0
      ${AndIf} $WixMode != 1
        SetErrorLevel 0
        Quit
      ${EndIf}
      Goto reinst_done
    ${EndIf}
    ${If} $PreviousUninstallStatus == "cancelled"
      ${If} $PassiveMode = 1
        SetErrorLevel 1602
        Quit
      ${EndIf}
      Abort
    ${EndIf}
    ${If} $PreviousUninstallStatus == "reboot-required"
      MessageBox MB_ICONINFORMATION "$(upgradeUninstallReboot)" /SD IDOK
      SetErrorLevel 3010
      Quit
    ${EndIf}
  reinst_failed:
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(upgradeUninstallFailed)" /SD IDCANCEL IDRETRY reinst_uninstall
    ${If} $PassiveMode = 1
    ${OrIf} ${Silent}
      SetErrorLevel 1603
      Quit
    ${EndIf}
    Abort
  reinst_done:
FunctionEnd

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY

Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_NOAUTOCLOSE
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateOrUpdateDesktopShortcut
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(launchToolKnit)"
!define MUI_FINISHPAGE_RUN_FUNCTION RunMainBinary
; Never restart Windows automatically or launch the app when a reboot is pending.
!define MUI_FINISHPAGE_NOREBOOTSUPPORT
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

Function RunMainBinary
  ${If} ${RebootFlag}
    Return
  ${EndIf}
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

UninstPage custom un.ConfirmUninstall un.SaveUninstallChoice
!insertmacro MUI_UNPAGE_INSTFILES
UninstPage custom un.ShowUninstallResult

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

LangString launchToolKnit ${LANG_ENGLISH} "Launch ToolKnit"
LangString launchToolKnit ${LANG_SIMPCHINESE} "启动 ToolKnit"
LangString installClosingApp ${LANG_ENGLISH} "Waiting for ToolKnit to save and exit..."
LangString installClosingApp ${LANG_SIMPCHINESE} "正在等待 ToolKnit 保存并退出..."
LangString installAppBusy ${LANG_ENGLISH} "ToolKnit could not exit safely. Save your edits, finish active tasks or exit ToolKnit from the tray, then retry."
LangString installAppBusy ${LANG_SIMPCHINESE} "ToolKnit 暂时无法安全退出。请保存编辑内容、结束正在运行的任务，或从系统托盘退出 ToolKnit 后重试。"
LangString unsupportedWindows ${LANG_ENGLISH} "ToolKnit Desktop requires Windows 10 or later. Windows 7, 8 and 8.1 are not supported."
LangString unsupportedWindows ${LANG_SIMPCHINESE} "ToolKnit Desktop 需要 Windows 10 或更高版本，Windows 7、8 和 8.1 不受支持。"
LangString unsupportedWindowsVersion ${LANG_ENGLISH} "ToolKnit Desktop requires Windows 10 version 1803 (build 17134) or later. Please update Windows before installing."
LangString unsupportedWindowsVersion ${LANG_SIMPCHINESE} "ToolKnit Desktop 需要 Windows 10 1803（内部版本 17134）或更高版本，请先更新 Windows。"
LangString upgradeUninstallFailed ${LANG_ENGLISH} "The previous version could not be removed ($PreviousUninstallStatus / $PreviousUninstallExitCode).$\nPrevious folder: $PreviousInstallDir$\nExit ToolKnit from the system tray, check folder permissions and keep the same installation scope, then Retry. If the uninstaller is missing, repair the old installation first. Cancel stops setup without clearing user data."
LangString upgradeUninstallFailed ${LANG_SIMPCHINESE} "旧版本处理未完成（$PreviousUninstallStatus / $PreviousUninstallExitCode）。$\n旧版目录：$PreviousInstallDir$\n请从系统托盘退出 ToolKnit，检查目录权限并保持原安装范围后重试。若卸载程序缺失，请先修复旧版安装。取消将停止安装，不会清理用户数据。"
LangString upgradeUninstallReboot ${LANG_ENGLISH} "Removing the previous version requires a Windows restart. Setup has stopped to protect the new files. Save your work, restart Windows yourself, then run this installer again."
LangString upgradeUninstallReboot ${LANG_SIMPCHINESE} "旧版本卸载需要重启 Windows。本次安装已停止，避免重启时误删新版文件。请保存工作、自行重启电脑后，再运行本安装包。"
LangString appFileReleaseFailed ${LANG_ENGLISH} "Application files are still in use or access was denied (Windows code $ToolKnitFileError).$\n$ToolKnitFileToCheck$\nExit ToolKnit from the system tray and check permissions, then Retry. Cancel stops this operation."
LangString appFileReleaseFailed ${LANG_SIMPCHINESE} "程序文件仍被占用或没有访问权限（Windows 代码 $ToolKnitFileError）。$\n$ToolKnitFileToCheck$\n请从系统托盘退出 ToolKnit 并检查权限后重试；取消将停止操作。"
LangString installWriteFailed ${LANG_ENGLISH} "Setup could not write to this path.$\n$ToolKnitFileToCheck$\nCheck folder permissions and free disk space, then Retry. Cancel stops setup."
LangString installWriteFailed ${LANG_SIMPCHINESE} "安装程序无法写入此路径。$\n$ToolKnitFileToCheck$\n请检查目录权限和可用磁盘空间后重试。取消将停止安装。"
LangString installAlreadyRunning ${LANG_ENGLISH} "Another ToolKnit installation or update is running. Finish it before running setup again."
LangString installAlreadyRunning ${LANG_SIMPCHINESE} "另一个 ToolKnit 安装或更新正在运行。请等它结束后再运行安装程序。"
LangString installLockFailed ${LANG_ENGLISH} "Setup could not acquire the installation lock (Windows code $1)."
LangString installLockFailed ${LANG_SIMPCHINESE} "安装程序无法获取安装锁（Windows 代码 $1）。"
LangString fileSearchCleanupFailed ${LANG_ENGLISH} "ToolKnit could not remove its file-search accelerator. Accept the Windows administrator prompt and retry, or cancel to keep the installation."
LangString fileSearchCleanupFailed ${LANG_SIMPCHINESE} "无法移除 ToolKnit 文件搜索加速服务。请允许 Windows 管理员确认后重试，或取消以保留安装。"
LangString uninstallTitle ${LANG_ENGLISH} "Uninstall ToolKnit Desktop"
LangString uninstallTitle ${LANG_SIMPCHINESE} "卸载 ToolKnit Desktop"
LangString uninstallSubtitle ${LANG_ENGLISH} "Choose whether to keep your ToolKnit data."
LangString uninstallSubtitle ${LANG_SIMPCHINESE} "选择是否保留 ToolKnit 数据。"
LangString uninstallButton ${LANG_ENGLISH} "Uninstall"
LangString uninstallButton ${LANG_SIMPCHINESE} "卸载"
LangString uninstallLocation ${LANG_ENGLISH} "Installation folder"
LangString uninstallLocation ${LANG_SIMPCHINESE} "安装目录"
LangString uninstallPurge ${LANG_ENGLISH} "Also delete all ToolKnit app data and its settings registry entries"
LangString uninstallPurge ${LANG_SIMPCHINESE} "同时清除所有 ToolKnit 应用数据及其设置注册表项"
LangString uninstallPurgeDetails ${LANG_ENGLISH} "Permanently deletes this Windows account's settings, history, saved API keys, caches, and downloaded models shared with the CLI. Exports outside app data are kept."
LangString uninstallPurgeDetails ${LANG_SIMPCHINESE} "永久删除当前 Windows 账户的设置、历史记录、已保存的 API 密钥、缓存，以及与命令行版共用的下载模型。应用数据目录之外的导出文件会保留。"
LangString uninstallChecking ${LANG_ENGLISH} "Checking processes, installed files, and file-search accelerator..."
LangString uninstallChecking ${LANG_SIMPCHINESE} "正在检查进程、安装文件和文件搜索加速服务…"
LangString uninstallClearingData ${LANG_ENGLISH} "Removing and checking ToolKnit application data..."
LangString uninstallClearingData ${LANG_SIMPCHINESE} "正在清除并复核 ToolKnit 应用数据…"
LangString uninstallLeftovers ${LANG_ENGLISH} "Uninstall could not finish removing the item below.$\n$UninstallItem$\nClose programs using it or check permissions, then choose Retry."
LangString uninstallLeftovers ${LANG_SIMPCHINESE} "卸载未能移除以下项目。$\n$UninstallItem$\n请关闭正在使用它的程序或检查权限，然后选择重试。"
LangString uninstallDataInUse ${LANG_ENGLISH} "This account's ToolKnit data is shared with another registered installation, or an app data folder overlaps the installation folder."
LangString uninstallDataInUse ${LANG_SIMPCHINESE} "当前账户的 ToolKnit 数据由另一个已注册的安装共用，或应用数据目录与安装目录重叠。"
LangString uninstallPreview ${LANG_ENGLISH} "Preview cleanup"
LangString uninstallPreview ${LANG_SIMPCHINESE} "预览清理范围"
LangString uninstallPreviewHint ${LANG_ENGLISH} "Open the preview to estimate disk space."
LangString uninstallPreviewHint ${LANG_SIMPCHINESE} "可在预览中查看预计释放的空间。"
LangString uninstallSize ${LANG_ENGLISH} "Estimated disk space to reclaim: $UninstallPreviewBytes MiB"
LangString uninstallSize ${LANG_SIMPCHINESE} "预计释放空间：$UninstallPreviewBytes MiB"
LangString uninstallSizePartial ${LANG_ENGLISH} "Partial estimate: $UninstallPreviewBytes MiB (some files could not be read)"
LangString uninstallSizePartial ${LANG_SIMPCHINESE} "部分估算：$UninstallPreviewBytes MiB（有文件无法读取）"
LangString uninstallRegistryLabel ${LANG_ENGLISH} "ToolKnit settings in the registry"
LangString uninstallRegistryLabel ${LANG_SIMPCHINESE} "ToolKnit 设置注册表项"
LangString uninstallResult ${LANG_ENGLISH} "Uninstall results"
LangString uninstallResult ${LANG_SIMPCHINESE} "卸载结果"
LangString uninstallResultDone ${LANG_ENGLISH} "The selected cleanup has finished."
LangString uninstallResultDone ${LANG_SIMPCHINESE} "已完成所选清理。"
LangString uninstallResultFailed ${LANG_ENGLISH} "Uninstall stopped before all items were removed."
LangString uninstallResultFailed ${LANG_SIMPCHINESE} "卸载已停止，仍有项目需要处理。"
LangString uninstallPrograms ${LANG_ENGLISH} "Program files"
LangString uninstallPrograms ${LANG_SIMPCHINESE} "程序文件"
LangString uninstallData ${LANG_ENGLISH} "Application data"
LangString uninstallData ${LANG_SIMPCHINESE} "应用数据"
LangString uninstallRegistration ${LANG_ENGLISH} "Registry"
LangString uninstallRegistration ${LANG_SIMPCHINESE} "注册表"
LangString uninstallService ${LANG_ENGLISH} "File-search accelerator"
LangString uninstallService ${LANG_SIMPCHINESE} "文件搜索加速服务"
LangString uninstallRemoved ${LANG_ENGLISH} "Removed"
LangString uninstallRemoved ${LANG_SIMPCHINESE} "已移除"
LangString uninstallKept ${LANG_ENGLISH} "Kept"
LangString uninstallKept ${LANG_SIMPCHINESE} "已保留"
LangString uninstallRegistryKept ${LANG_ENGLISH} "Registration removed, preferences kept"
LangString uninstallRegistryKept ${LANG_SIMPCHINESE} "安装登记已移除，设置已保留"
LangString uninstallIncomplete ${LANG_ENGLISH} "Cleanup incomplete"
LangString uninstallIncomplete ${LANG_SIMPCHINESE} "清理未完成"
LangString uninstallCopy ${LANG_ENGLISH} "Copy diagnostics"
LangString uninstallCopy ${LANG_SIMPCHINESE} "复制诊断信息"
LangString uninstallCopyPrompt ${LANG_ENGLISH} "Copy these diagnostics?"
LangString uninstallCopyPrompt ${LANG_SIMPCHINESE} "复制这些诊断信息？"
LangString uninstallClose ${LANG_ENGLISH} "Close"
LangString uninstallClose ${LANG_SIMPCHINESE} "关闭"
LangString uninstallTaskBlocked ${LANG_ENGLISH} "ToolKnit is still running. Finish or save tasks and exit ToolKnit in its Windows session, then Retry."
LangString uninstallTaskBlocked ${LANG_SIMPCHINESE} "ToolKnit 仍在运行。请在对应 Windows 会话内完成或保存任务并退出 ToolKnit，然后重试。"
LangString uninstallChangeInProgress ${LANG_ENGLISH} "An update or another uninstall is in progress. Try uninstalling again when it finishes."
LangString uninstallChangeInProgress ${LANG_SIMPCHINESE} "正在更新或卸载 ToolKnit。请等待该操作完成后再重试卸载。"

Function .onInit
  ; NSIS has already parsed /D= here; MultiUser initialization otherwise overwrites it.
  ${If} $INSTDIR != "${PLACEHOLDER_INSTALL_DIR}"
    StrCpy $RequestedInstallDir $INSTDIR
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "$(unsupportedWindows)"
    Abort
  ${EndIf}

  ; AtLeastWin10 only checks the major Windows version. Keep the app's minimum build check.
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  ${If} $0 == ""
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuild"
  ${EndIf}
  ${If} $0 != ""
    ${VersionCompare} "17134" "$0" $1
    ${If} $1 = 1
      MessageBox MB_ICONSTOP "$(unsupportedWindowsVersion)"
      Abort
    ${EndIf}
  ${EndIf}

  ; Keep the handle open until the installer process exits, including while
  ; it runs a previous version's uninstaller from the maintenance page.
  System::Call 'kernel32::CreateMutexExW(p 0, w "Global\${BUNDLEID}.setup", i 0, i 0x100000) p .r0 ?e'
  Pop $1
  ${If} $1 = 183
    MessageBox MB_ICONEXCLAMATION "$(installAlreadyRunning)" /SD IDOK
    SetErrorLevel 1618
    Abort
  ${EndIf}
  ${If} $0 P= 0
    MessageBox MB_ICONSTOP "$(installLockFailed)" /SD IDOK
    SetErrorLevel 1603
    Abort
  ${EndIf}

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    ; Simplified Chinese is the default in the selector dialog.
    StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !else
    ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
      !if "${INSTALLMODE}" == "perMachine"
        ${If} ${RunningX64}
          !if "${ARCH}" == "x64"
            StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
          !else if "${ARCH}" == "arm64"
            StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
          !else
            StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
          !endif
        ${Else}
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        ${EndIf}
      !else if "${INSTALLMODE}" == "currentUser"
        StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
      !endif
    ${EndIf}
    Call RestorePreviousInstallLocation
  !endif
FunctionEnd


Section EarlyChecks
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
    ${If} $R0 = -1
      System::Call 'kernel32::AttachConsole(i -1)i.r0'
      ${If} $0 <> 0
        System::Call 'kernel32::GetStdHandle(i -11)i.r0'
        System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)'
        FileWrite $0 "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
SectionEnd

Function RetryInstallWrite
  ${If} $InstallExitBlocked = 1
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(installAppBusy)" /SD IDCANCEL IDRETRY retry_install_write
  ${ElseIf} $ToolKnitFileError != 0
    DetailPrint "$(appFileReleaseFailed)"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(appFileReleaseFailed)" /SD IDCANCEL IDRETRY retry_install_write
  ${Else}
    DetailPrint "$(installWriteFailed)"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(installWriteFailed)" /SD IDCANCEL IDRETRY retry_install_write
  ${EndIf}
  SetErrorLevel 1603
  Abort
  retry_install_write:
FunctionEnd

Function CheckInstallFile
  check_install_file_retry:
    Call ToolKnitWaitForFileWrite
    ${If} $ToolKnitFileError != 0
      Call RetryInstallWrite
      Goto check_install_file_retry
    ${EndIf}
FunctionEnd

Function WriteInstallLanguage
  write_language_retry:
    ClearErrors
    FileOpen $0 "$INSTDIR\install_lang.txt" w
    ${IfNot} ${Errors}
      FileWrite $0 "$LANGUAGE"
      ${IfNot} ${Errors}
        FileClose $0
        Return
      ${EndIf}
      FileClose $0
    ${EndIf}
    StrCpy $ToolKnitFileToCheck "$INSTDIR\install_lang.txt"
    Call ToolKnitWaitForFileWrite
    Call RetryInstallWrite
    Goto write_language_retry
FunctionEnd

!macro CheckInstallFile Path
  StrCpy $ToolKnitFileToCheck "$INSTDIR\${Path}"
  Call CheckInstallFile
!macroend

!macro CreateInstallDirectory Command Path
  !define directory_retry install_directory_retry_${__LINE__}
  ${directory_retry}:
    ClearErrors
    ${Command} "${Path}"
    ${If} ${Errors}
      StrCpy $ToolKnitFileToCheck "${Path}"
      StrCpy $ToolKnitFileError 0
      Call RetryInstallWrite
      Goto ${directory_retry}
    ${EndIf}
  !undef directory_retry
!macroend

!macro ExtractInstallFile Source Destination Attributes
  !define extract_retry install_extract_retry_${__LINE__}
  ${extract_retry}:
    ClearErrors
    SetOverwrite try
    File ${Attributes} "/oname=${Destination}" "${Source}"
    SetOverwrite lastused
    ${If} ${Errors}
      StrCpy $ToolKnitFileToCheck "$INSTDIR\${Destination}"
      Call ToolKnitWaitForFileWrite
      Call RetryInstallWrite
      Goto ${extract_retry}
    ${EndIf}
  !undef extract_retry
!macroend

Section Install
  !insertmacro CreateInstallDirectory SetOutPath "$INSTDIR"

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ; Check the existing targets before replacing any installed files.
  !insertmacro CheckInstallFile "${MAINBINARYNAME}.exe"
  !insertmacro CheckInstallFile "WebView2-Setup-Guide.txt"
  !insertmacro CheckInstallFile "uninstall.exe"
  !insertmacro CheckInstallFile "install_lang.txt"
  {{#each resources}}
    !insertmacro CheckInstallFile "{{this.[1]}}"
  {{/each}}
  {{#each binaries}}
    !insertmacro CheckInstallFile "{{this}}"
  {{/each}}
  {{#each resources_dirs}}
    !insertmacro CreateInstallDirectory CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}

  !insertmacro ExtractInstallFile "${TOOLKNIT_WINDOWS_DIR}\WebView2-Setup-Guide.txt" "WebView2-Setup-Guide.txt" ""
  {{#each resources}}
    !insertmacro ExtractInstallFile "{{no-escape @key}}" "{{this.[1]}}" "/a"
  {{/each}}
  {{#each binaries}}
    !insertmacro ExtractInstallFile "{{no-escape @key}}" "{{this}}" "/a"
  {{/each}}

  ${If} $UpdateMode != 1
  ${OrIfNot} ${FileExists} "$INSTDIR\install_lang.txt"
    Call WriteInstallLanguage
  ${EndIf}

  ; The previous uninstaller may still be briefly held by a scanner after exit.
  reset_uninstaller_retries:
    StrCpy $R8 4
  write_uninstaller_retry:
    ClearErrors
    WriteUninstaller "$INSTDIR\uninstall.exe"
    ${If} ${Errors}
      IntOp $R8 $R8 - 1
      ${If} $R8 > 0
        Sleep 250
        Goto write_uninstaller_retry
      ${EndIf}
      StrCpy $ToolKnitFileToCheck "$INSTDIR\uninstall.exe"
      Call ToolKnitWaitForFileWrite
      Call RetryInstallWrite
      Goto reset_uninstaller_retries
    ${EndIf}

  ; A late resource write error must not leave the new EXE with old resources.
  !insertmacro ExtractInstallFile "${MAINBINARYSRCPATH}" "${MAINBINARYNAME}.exe" ""

  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ${If} ${RebootFlag}
    SetErrorLevel 3010
    Return
  ${EndIf}
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
  StrCpy $DeleteAppDataCheckboxState ${BST_UNCHECKED}
  Call un.EnsureMachineUninstallElevation
  Call un.ResolveUninstallScope
  Call un.ResolveAccountProfile
  ReadRegStr $0 HKU "$UninstallUserSid\${MANUPRODUCTKEY}" "Installer Language"
  ${If} $0 == "1033"
  ${OrIf} $0 == "2052"
    StrCpy $LANGUAGE $0
  ${Else}
    !insertmacro MUI_UNGETLANGUAGE
  ${EndIf}
FunctionEnd

Section Uninstall
  SetOutPath "$TEMP"
  StrCpy $UninstallProgramResult "$(uninstallIncomplete)"
  StrCpy $UninstallDataResult "$(uninstallKept)"
  StrCpy $UninstallRegistryResult "$(uninstallIncomplete)"
  StrCpy $UninstallServiceResult "$(uninstallKept)"
  DetailPrint "$(uninstallChecking)"
  ; The background updater holds the same mutex through the install. Keep this
  ; handle until process exit, including while waiting for the running app.
  System::Call 'kernel32::CreateMutexExW(p 0, w "Global\${BUNDLEID}.update-uninstall", i 0, i 0x100000) p .r0 ?e'
  Pop $1
  ${If} $0 P= 0
  ${OrIf} $1 = 183
    MessageBox MB_ICONEXCLAMATION "$(uninstallChangeInProgress)" /SD IDOK
    SetErrorLevel 1618
    Quit
  ${EndIf}
  Call un.CloseRunningToolKnit
  !insertmacro CheckUninstallFile "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro CheckUninstallFile "$INSTDIR\WebView2-Setup-Guide.txt"
  !insertmacro CheckUninstallFile "$INSTDIR\install_lang.txt"
  {{#each resources}}
    !insertmacro CheckUninstallFile "$INSTDIR\\{{this.[1]}}"
  {{/each}}
  {{#each binaries}}
    !insertmacro CheckUninstallFile "$INSTDIR\\{{this}}"
  {{/each}}
  ${If} $EXEPATH != "$INSTDIR\uninstall.exe"
    !insertmacro CheckUninstallFile "$INSTDIR\uninstall.exe"
  ${EndIf}
  ${If} $DeleteAppDataCheckboxState = ${BST_CHECKED}
  ${AndIf} $UpdateMode != 1
    Call un.CheckPurgeScope
    ${If} $UninstallPurgeAvailable = 0
      MessageBox MB_ICONEXCLAMATION "$(uninstallDataInUse)" /SD IDOK
      SetErrorLevel 1603
      Abort
    ${EndIf}
    StrCpy $UninstallDataResult "$(uninstallIncomplete)"
    Call un.PurgeAppData
    StrCpy $UninstallDataResult "$(uninstallRemoved)"
  ${EndIf}

  !ifmacrodef TOOLKNIT_SEARCH_PREUNINSTALL
    !insertmacro TOOLKNIT_SEARCH_PREUNINSTALL
  !endif
  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro RemoveUninstallFile "$INSTDIR\WebView2-Setup-Guide.txt"
  {{#each resources}}
    !insertmacro RemoveUninstallFile "$INSTDIR\\{{this.[1]}}"
  {{/each}}
  {{#each binaries}}
    !insertmacro RemoveUninstallFile "$INSTDIR\\{{this}}"
  {{/each}}

  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      !insertmacro RemoveUninstallRegistryKey SHCTX $UninstallHive "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}

  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      !insertmacro RemoveUninstallFile "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      !insertmacro RemoveUninstallFile "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      !insertmacro RemoveUninstallFile "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ${If} $UpdateMode <> 1
    ${If} $UninstallUserSid != ""
      !insertmacro RemoveUninstallStartup "${TOOLKNIT_AUTOSTART_VALUE_NAME}"
      !insertmacro RemoveUninstallStartup "${PRODUCTNAME}"
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  !insertmacro RemoveUninstallFile "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} $UninstallRegistrationOwned = 1
    !insertmacro RemoveUninstallRegistryKey SHCTX $UninstallHive "${UNINSTKEY}"
    StrCpy $UninstallRegistryResult "$(uninstallRegistryKept)"
    ${If} $DeleteAppDataCheckboxState = ${BST_CHECKED}
      StrCpy $UninstallRegistryResult "$(uninstallRemoved)"
    ${EndIf}
  ${Else}
    StrCpy $UninstallRegistryResult "$(uninstallKept)"
  ${EndIf}
  ${If} $EXEPATH != "$INSTDIR\uninstall.exe"
    !insertmacro RemoveUninstallFile "$INSTDIR\uninstall.exe"
  ${EndIf}
  {{#each resources_ancestors}}
    RMDir "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"
  StrCpy $UninstallProgramResult "$(uninstallRemoved)"
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ${If} $RequestedInstallDir != ""
    StrCpy $INSTDIR $RequestedInstallDir
    Return
  ${EndIf}

  ; The maintenance page can remove the old registration before the
  ; directory page. Keep its path when the user goes back in the wizard.
  Call ReadRegisteredInstallLocation
  !if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      ${If} $4 != ""
        StrCpy $PreviousAllUsersInstallDir $4
      ${EndIf}
      ${If} $PreviousAllUsersInstallDir != ""
        StrCpy $INSTDIR $PreviousAllUsersInstallDir
      ${EndIf}
      Return
    ${EndIf}
  !endif

  ${If} $4 != ""
    StrCpy $RememberedInstallDir $4
  ${EndIf}
  ${If} $RememberedInstallDir != ""
    StrCpy $INSTDIR $RememberedInstallDir
  ${EndIf}
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
