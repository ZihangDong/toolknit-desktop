Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
Var UninstallButtonText
Var UninstallPurgeAvailable
Var UninstallRegistrationOwned
Var UninstallHive
Var UninstallRegistryAccess
Var UninstallItem
Var UninstallAppData
Var UninstallLocalAppData
Var UninstallUserSid
Var UninstallUserToken
Var UninstallAccountAccess
Var UninstallPreviewDetails
Var UninstallPreviewSize
Var UninstallPreviewBytes
Var UninstallPreviewIncomplete
Var UninstallProgramResult
Var UninstallDataResult
Var UninstallRegistryResult
Var UninstallServiceResult
Var UninstallDiagnostics
Var UninstallDataFailure
Var UninstallDataRoot

!macro UninstallDataPaths Callback
  !insertmacro ${Callback} "$UninstallAppData\${TOOLKNIT_DATA_DIR_NAME}"
  !insertmacro ${Callback} "$UninstallAppData\${BUNDLEID}"
  !insertmacro ${Callback} "$UninstallLocalAppData\${BUNDLEID}"
!macroend

!macro MeasureUninstallDataPath Path
  Push "${Path}"
  Call un.MeasureDataEntry
!macroend

Function un.CloseRunningToolKnit
  ${IfNot} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}
  close_toolknit_retry:
  ; Never terminate by process name. The helper contacts only windows owned
  ; by this executable. A lock check below also catches other sessions.
  StrCpy $0 "--uninstall-prepare"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    StrCpy $0 "--uninstall-prepare-quiet"
  ${EndIf}
  ${If} $0 == "--uninstall-prepare"
    HideWindow
  ${EndIf}
  ClearErrors
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" $0' $1
  ${If} ${Errors}
    StrCpy $1 1603
  ${EndIf}
  ${If} $0 == "--uninstall-prepare"
    BringToFront
  ${EndIf}
  ${If} $1 = 1602
    SetErrorLevel 1602
    Quit
  ${ElseIf} $1 != 0
    StrCpy $UninstallItem "$INSTDIR\${MAINBINARYNAME}.exe"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(uninstallTaskBlocked)" /SD IDCANCEL IDRETRY close_toolknit_retry
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Quit
  ${EndIf}
FunctionEnd

Function un.BuildUninstallDiagnostics
  StrCpy $UninstallDiagnostics "$(uninstallPrograms): $UninstallProgramResult$\r$\n$(uninstallData): $UninstallDataResult$\r$\n$(uninstallRegistration): $UninstallRegistryResult$\r$\n$(uninstallService): $UninstallServiceResult"
FunctionEnd

Function un.ShowUninstallResult
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(uninstallResult)" "$(uninstallResultDone)"
  Call un.BuildUninstallDiagnostics
  ${NSD_CreateLabel} 0 2u 100% 12u "$(uninstallPrograms): $UninstallProgramResult"
  Pop $0
  ${NSD_CreateLabel} 0 17u 100% 12u "$(uninstallData): $UninstallDataResult"
  Pop $0
  ${NSD_CreateLabel} 0 32u 100% 12u "$(uninstallRegistration): $UninstallRegistryResult"
  Pop $0
  ${NSD_CreateLabel} 0 47u 100% 12u "$(uninstallService): $UninstallServiceResult"
  Pop $0
  ${NSD_CreateButton} 0 80u 54% 16u "$(uninstallCopy)"
  Pop $0
  ${NSD_OnClick} $0 un.CopyUninstallDiagnostics
  GetDlgItem $0 $HWNDPARENT 1
  ${NSD_SetText} $0 "$(uninstallClose)"
  nsDialogs::Show
FunctionEnd

Function un.CopyUninstallDiagnostics
  Pop $0
  Call un.CopyDiagnostics
FunctionEnd

Function un.CopyDiagnostics
  System::Call 'user32::OpenClipboard(p $HWNDPARENT) i .r0'
  ${If} $0 = 0
    Return
  ${EndIf}
  System::Call 'user32::EmptyClipboard()'
  IntOp $1 ${NSIS_MAX_STRLEN} * 2
  System::Call 'kernel32::GlobalAlloc(i 2, p r1) p .r2'
  ${If} $2 P<> 0
    System::Call 'kernel32::GlobalLock(p r2) p .r3'
    ${If} $3 P<> 0
      System::Call '*$3(&w${NSIS_MAX_STRLEN} "$UninstallDiagnostics")'
      System::Call 'kernel32::GlobalUnlock(p r2)'
      System::Call 'user32::SetClipboardData(i 13, p r2) p .r3'
    ${EndIf}
    ${If} $3 P= 0
      System::Call 'kernel32::GlobalFree(p r2)'
    ${EndIf}
  ${EndIf}
  System::Call 'user32::CloseClipboard()'
FunctionEnd

; The progress page can handle Abort without invoking un.onInstFailed.
Function un.ReportUninstallFailure
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
  ${OrIf} $UninstallItem == ""
    Return
  ${EndIf}
  Call un.BuildUninstallDiagnostics
  StrCpy $UninstallDiagnostics "$UninstallDiagnostics$\r$\n$\r$\n$UninstallItem"
  MessageBox MB_ICONEXCLAMATION|MB_YESNO "$(uninstallResultFailed)$\n$\n$UninstallDiagnostics$\n$\n$(uninstallCopyPrompt)" IDYES +2
  Return
  Call un.CopyDiagnostics
FunctionEnd

Function un.ConfirmUninstall
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    SetErrorLevel 1603
    Quit
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(uninstallTitle)" "$(uninstallSubtitle)"
  GetDlgItem $0 $HWNDPARENT 1
  ${NSD_GetText} $0 $UninstallButtonText
  ${NSD_SetText} $0 "$(uninstallButton)"

  ${NSD_CreateLabel} 0 0 100% 10u "$(uninstallLocation)"
  Pop $0
  ${NSD_CreateText} 0 12u 100% 13u "$INSTDIR"
  Pop $0
  ${NSD_Edit_SetReadOnly} $0 1

  ${NSD_CreateCheckbox} 0 36u 100% 18u "$(uninstallPurge)"
  Pop $DeleteAppDataCheckbox
  ${If} $DeleteAppDataCheckbox == error
    SetErrorLevel 1603
    Quit
  ${EndIf}
  Call un.CheckPurgeScope
  ${If} $UninstallPurgeAvailable = 1
    ${NSD_CreateLabel} 0 57u 100% 31u "$(uninstallPurgeDetails)"
    Pop $0
    ${NSD_CreateButton} 0 94u 54% 15u "$(uninstallPreview)"
    Pop $0
    ${NSD_OnClick} $0 un.ShowUninstallPreview
    ${NSD_CreateLabel} 0 113u 100% 12u ""
    Pop $UninstallPreviewSize
    ${NSD_OnClick} $DeleteAppDataCheckbox un.UpdateUninstallPreview
  ${Else}
    EnableWindow $DeleteAppDataCheckbox 0
    ${NSD_CreateLabel} 0 60u 100% 37u "$(uninstallDataInUse)"
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function un.SaveUninstallChoice
  ${NSD_GetState} $DeleteAppDataCheckbox $DeleteAppDataCheckboxState
  GetDlgItem $0 $HWNDPARENT 1
  ${NSD_SetText} $0 "$UninstallButtonText"
FunctionEnd

Function un.UpdateUninstallPreview
  Pop $0
  ${NSD_GetState} $DeleteAppDataCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    ${NSD_SetText} $UninstallPreviewSize "$(uninstallPreviewHint)"
  ${Else}
    ${NSD_SetText} $UninstallPreviewSize ""
  ${EndIf}
FunctionEnd

Function un.ShowUninstallPreview
  Pop $0
  StrCpy $UninstallPreviewBytes 0
  StrCpy $UninstallPreviewIncomplete 0
  Call un.EnterUserDataContext
  Pop $0
  ${If} $0 = 1
    !insertmacro UninstallDataPaths MeasureUninstallDataPath
    Call un.LeaveUserDataContext
  ${Else}
    StrCpy $UninstallPreviewIncomplete 1
  ${EndIf}
  System::Int64Op $UninstallPreviewBytes / 1048576
  Pop $UninstallPreviewBytes
  ${If} $UninstallPreviewIncomplete = 1
    StrCpy $UninstallPreviewDetails "$(uninstallSizePartial)"
  ${Else}
    StrCpy $UninstallPreviewDetails "$(uninstallSize)"
  ${EndIf}
  ${NSD_SetText} $UninstallPreviewSize "$UninstallPreviewDetails"
  MessageBox MB_OK|MB_ICONINFORMATION "$UninstallPreviewDetails$\n$\n$UninstallAppData\${TOOLKNIT_DATA_DIR_NAME}$\n$UninstallAppData\${BUNDLEID}$\n$UninstallLocalAppData\${BUNDLEID}$\n$\n$(uninstallPurgeDetails)$\n$(uninstallRegistryLabel)$\nHKCU\${MANUPRODUCTKEY}"
FunctionEnd

Function un.EnsureMachineUninstallElevation
  !if "${INSTALLMODE}" == "both"
    ReadRegStr $0 HKLM "${UNINSTKEY}" "InstallLocation"
    ${If} $0 != '$\"$INSTDIR$\"'
    ${AndIf} $0 != "$INSTDIR"
      Return
    ${EndIf}
    System::Call 'shell32::IsUserAnAdmin() i .r0'
    ${If} $0 != 0
      Return
    ${EndIf}
    ; A highestAvailable manifest starts at standard-user integrity for a
    ; standard account. Relaunch the registered uninstaller with runas.
    StrCpy $0 "/AllUsers"
    ${If} ${Silent}
      StrCpy $0 "$0 /S"
    ${EndIf}
    ${If} $PassiveMode = 1
      StrCpy $0 "$0 /P"
    ${EndIf}
    ${If} $UpdateMode = 1
      StrCpy $0 "$0 /UPDATE"
    ${EndIf}
    ClearErrors
    ExecShell "runas" "$INSTDIR\uninstall.exe" "$0"
    ${If} ${Errors}
      SetErrorLevel 1602
    ${EndIf}
    Quit
  !endif
FunctionEnd

; Match the installation path before removing anything from a registration.
; A machine-wide and a per-user installation can have the same product name.
Function un.ResolveUninstallScope
  StrCpy $UninstallRegistrationOwned 0
  !if "${INSTALLMODE}" == "both"
    ReadRegStr $0 HKCU "${UNINSTKEY}" "InstallLocation"
    ReadRegStr $1 HKLM "${UNINSTKEY}" "InstallLocation"
    ${If} $0 == '$\"$INSTDIR$\"'
    ${OrIf} $0 == "$INSTDIR"
      Call un.MultiUser.InstallMode.CurrentUser
    ${ElseIf} $1 == '$\"$INSTDIR$\"'
    ${OrIf} $1 == "$INSTDIR"
      Call un.MultiUser.InstallMode.AllUsers
    ${EndIf}
  !endif

  StrCpy $UninstallHive 0x80000001
  !if "${INSTALLMODE}" == "perMachine"
    StrCpy $UninstallHive 0x80000002
  !else if "${INSTALLMODE}" == "both"
    ${If} $MultiUser.InstallMode == "AllUsers"
      StrCpy $UninstallHive 0x80000002
    ${EndIf}
  !endif
  StrCpy $UninstallRegistryAccess 0x20019 ; KEY_READ
  !if "${ARCH}" == "x64"
    ${If} ${RunningX64}
      IntOp $UninstallRegistryAccess $UninstallRegistryAccess | 0x100 ; KEY_WOW64_64KEY
    ${EndIf}
  !else if "${ARCH}" == "arm64"
    ${If} ${RunningX64}
      IntOp $UninstallRegistryAccess $UninstallRegistryAccess | 0x100
    ${EndIf}
  !endif
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 == '$\"$INSTDIR$\"'
  ${OrIf} $0 == "$INSTDIR"
  ${OrIf} $1 == '$\"$INSTDIR\uninstall.exe$\"'
    StrCpy $UninstallRegistrationOwned 1
  ${EndIf}
FunctionEnd

; Across a credential prompt, HKCU and the default known folders belong to
; the supplied administrator. Resolve the user from this session's shell.
Function un.ResolveAccountProfile
  StrCpy $UninstallAccountAccess 0
  StrCpy $UninstallUserSid ""
  System::Call 'kernel32::GetCurrentProcess() p .r0'
  ${If} $UninstallHive == 0x80000002
    System::Call 'user32::GetShellWindow() p .r1'
    ${If} $1 P= 0
      Return
    ${EndIf}
    System::Call 'user32::GetWindowThreadProcessId(p r1, *i .r2)'
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r2) p .r0'
    ${If} $0 P= 0
      Return
    ${EndIf}
  ${EndIf}
  ; Query/impersonate for known folders and duplicate for ImpersonateLoggedOnUser.
  System::Call 'advapi32::OpenProcessToken(p r0, i 14, *p .r1) i .r2'
  ${If} $UninstallHive == 0x80000002
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  ${If} $2 = 0
    Return
  ${EndIf}
  System::Alloc 256
  Pop $2
  System::Call 'advapi32::GetTokenInformation(p r1, i 1, p r2, i 256, *i .r3) i .r4'
  ${If} $4 != 0
    System::Call '*$2(p .r3)'
    System::Call 'advapi32::ConvertSidToStringSidW(p r3, *p .r4) i .r3'
    ${If} $3 != 0
      System::Call '*$4(&w${NSIS_MAX_STRLEN} .s)'
      Pop $UninstallUserSid
      System::Call 'kernel32::LocalFree(p r4)'
    ${EndIf}
  ${EndIf}
  System::Free $2
  ${If} $UninstallUserSid != ""
    ${If} $UninstallHive == 0x80000002
      System::Call 'shell32::SHGetKnownFolderPath(g "{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}", i 0, p r1, *p .r2) i .r3'
      ${If} $3 = 0
        System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'
        Pop $UninstallAppData
        System::Call 'ole32::CoTaskMemFree(p r2)'
      ${EndIf}
      System::Call 'shell32::SHGetKnownFolderPath(g "{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}", i 0, p r1, *p .r2) i .r3'
      ${If} $3 = 0
        System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'
        Pop $UninstallLocalAppData
        System::Call 'ole32::CoTaskMemFree(p r2)'
      ${EndIf}
    ${Else}
      StrCpy $UninstallAppData $APPDATA
      StrCpy $UninstallLocalAppData $LOCALAPPDATA
    ${EndIf}
    ${If} $UninstallAppData != ""
    ${AndIf} $UninstallLocalAppData != ""
      StrCpy $UninstallAccountAccess 1
    ${EndIf}
  ${EndIf}
  ${If} $UninstallAccountAccess = 1
  ${AndIf} $UninstallHive == 0x80000002
    StrCpy $UninstallUserToken $1
  ${Else}
    System::Call 'kernel32::CloseHandle(p r1)'
  ${EndIf}
FunctionEnd

Function un.EnterUserDataContext
  Push $0
  StrCpy $0 1
  ${If} $UninstallHive == 0x80000002
    System::Call 'advapi32::ImpersonateLoggedOnUser(p $UninstallUserToken) i .r0'
  ${EndIf}
  Exch $0
FunctionEnd

Function un.LeaveUserDataContext
  ${If} $UninstallHive == 0x80000002
    System::Call 'advapi32::RevertToSelf() i .r0'
    ${If} $0 = 0
      SetErrorLevel 1603
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

; Count logical bytes for ordinary files. Directory junctions and symlinks
; are removed as links and contribute no target bytes to the estimate.
Function un.MeasureDataEntry
  Exch $0
  Push $1
  Push $2
  Push $3
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r1 ?e'
  Pop $2
  ${If} $1 = -1
    ${If} $2 != 2
    ${AndIf} $2 != 3
      StrCpy $UninstallPreviewIncomplete 1
    ${EndIf}
    Goto measure_done
  ${EndIf}
  IntOp $1 $1 & 0x410
  ${If} $1 = 0x10
    ClearErrors
    FindFirst $2 $3 "$0\*"
    ${If} ${Errors}
      StrCpy $UninstallPreviewIncomplete 1
      Goto measure_done
    ${EndIf}
    measure_next:
    ${If} $3 != "."
    ${AndIf} $3 != ".."
      Push "$0\$3"
      Call un.MeasureDataEntry
    ${EndIf}
    ClearErrors
    FindNext $2 $3
    IfErrors 0 measure_next
    FindClose $2
  ${ElseIf} $1 = 0
    System::Call 'kernel32::GetCompressedFileSizeW(w r0, *i .r2) i .r1 ?e'
    Pop $3
    ${If} $1 = -1
    ${AndIf} $3 != 0
      StrCpy $UninstallPreviewIncomplete 1
      Goto measure_done
    ${EndIf}
    System::Int64Op $2 << 32
    Pop $2
    System::Int64Op $1 & 0xffffffff
    Pop $1
    System::Int64Op $2 | $1
    Pop $2
    System::Int64Op $UninstallPreviewBytes + $2
    Pop $UninstallPreviewBytes
  ${EndIf}
  measure_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro CheckUninstallDataPath Path
  StrCpy $UninstallItem "${Path}"
  Call un.CheckDataPathOverlap
!macroend

Function un.CheckPurgeScope
  StrCpy $UninstallPurgeAvailable 0
  ${If} $UninstallRegistrationOwned = 0
    Return
  ${EndIf}
  ${If} $UninstallHive == 0x80000001
    ReadRegStr $0 HKLM "${UNINSTKEY}" "UninstallString"
    ReadRegStr $1 HKLM "${UNINSTKEY}" "InstallLocation"
  ${Else}
    ReadRegStr $0 HKU "$UninstallUserSid\${UNINSTKEY}" "UninstallString"
    ReadRegStr $1 HKU "$UninstallUserSid\${UNINSTKEY}" "InstallLocation"
  ${EndIf}
  ${If} "$0$1" != ""
    Return
  ${EndIf}

  ${If} $UninstallAccountAccess != 1
    Return
  ${EndIf}
  StrCpy $UninstallPurgeAvailable 1
  !insertmacro UninstallDataPaths CheckUninstallDataPath
FunctionEnd

Function un.CheckDataPathOverlap
  GetFullPathName $0 "$UninstallItem"
  GetFullPathName $1 "$INSTDIR"
  StrCpy $0 "$0\"
  StrCpy $1 "$1\"
  StrLen $2 $0
  StrLen $3 $1
  StrCpy $2 $1 $2
  StrCpy $3 $0 $3
  ${If} $2 == $0
  ${OrIf} $3 == $1
    StrCpy $UninstallPurgeAvailable 0
  ${EndIf}
FunctionEnd

!macro CheckUninstallFile Path
  StrCpy $ToolKnitFileToCheck "${Path}"
  Call un.CheckUninstallFile
!macroend

Function un.CheckUninstallFile
  check_file_retry:
  Call un.ToolKnitWaitForFileRelease
  ${If} $ToolKnitFileError != 0
    StrCpy $UninstallItem "$ToolKnitFileToCheck"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(appFileReleaseFailed)" /SD IDCANCEL IDRETRY check_file_retry
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Abort
  ${EndIf}
FunctionEnd

!macro RemoveUninstallFile Path
  StrCpy $UninstallItem "${Path}"
  Call un.RemoveUninstallFile
!macroend

Function un.RemoveUninstallFile
  remove_file_retry:
  ClearErrors
  Delete "$UninstallItem"
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(uninstallLeftovers)" /SD IDCANCEL IDRETRY remove_file_retry
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Abort
  ${EndIf}
FunctionEnd

!macro RemoveUninstallRegistryKey Context Hive Key
  !define key_retry uninstall_key_retry_${__LINE__}
  ${key_retry}:
  DeleteRegKey ${Context} "${Key}"
  System::Call 'advapi32::RegOpenKeyExW(p ${Hive}, w "${Key}", i 0, i $UninstallRegistryAccess, *p .r1) i .r0'
  ${If} $0 = 0
    System::Call 'advapi32::RegCloseKey(p r1)'
  ${EndIf}
  ${If} $0 != 2
  ${AndIf} $0 != 3
    StrCpy $UninstallItem "${Context}\${Key}"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(uninstallLeftovers)" /SD IDCANCEL IDRETRY ${key_retry}
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Abort
  ${EndIf}
  ClearErrors
  !undef key_retry
!macroend

!macro RemoveUninstallRegistryValue Context Key Name
  !define value_retry uninstall_value_retry_${__LINE__}
  ${value_retry}:
  ClearErrors
  DeleteRegValue ${Context} "${Key}" "${Name}"
  ${If} ${Errors}
    StrCpy $UninstallItem "${Context}\\${Key}\\${Name}"
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(uninstallLeftovers)" /SD IDCANCEL IDRETRY ${value_retry}
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Abort
  ${EndIf}
  !undef value_retry
!macroend

!macro RemoveUninstallStartup Name
  ReadRegStr $0 HKU "$UninstallUserSid\Software\Microsoft\Windows\CurrentVersion\Run" "${Name}"
  ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --autostart'
    !insertmacro RemoveUninstallRegistryValue HKU "$UninstallUserSid\Software\Microsoft\Windows\CurrentVersion\Run" "${Name}"
  ${EndIf}
!macroend

!macro PurgeUninstallDataPath Path
  StrCpy $UninstallItem "${Path}"
  Call un.RemoveDataTree
!macroend

Function un.PurgeAppData
  DetailPrint "$(uninstallClearingData)"
  !insertmacro UninstallDataPaths PurgeUninstallDataPath
  !insertmacro RemoveUninstallRegistryKey SHCTX $UninstallHive "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty SHCTX "${MANUKEY}"
  ${If} $UninstallHive == 0x80000002
    ; The installer language is stored in HKCU even for an all-users install.
    !insertmacro RemoveUninstallRegistryKey HKU 0x80000003 "$UninstallUserSid\${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKU "$UninstallUserSid\${MANUKEY}"
  ${EndIf}
FunctionEnd

Function un.RemoveDataTree
  StrCpy $UninstallDataRoot "$UninstallItem"
  remove_data_retry:
  StrCpy $UninstallItem "$UninstallDataRoot"
  StrCpy $UninstallDataFailure "$UninstallItem"
  Call un.EnterUserDataContext
  Pop $0
  ${If} $0 = 1
    Push "$UninstallItem"
    Call un.RemoveDataEntry
    Call un.LeaveUserDataContext
    Pop $0
  ${Else}
    StrCpy $0 1
  ${EndIf}
  ${If} $0 != 0
    StrCpy $UninstallItem $UninstallDataFailure
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(uninstallLeftovers)" /SD IDCANCEL IDRETRY remove_data_retry
    Call un.ReportUninstallFailure
    SetErrorLevel 1603
    Abort
  ${EndIf}
FunctionEnd

; NSIS recursive RMDir follows junctions. Open the entry itself and hold
; ordinary directories without FILE_SHARE_DELETE while visiting their children.
; Remove junctions and directory symlinks with a nonrecursive RMDir.
Function un.RemoveDataEntry
  Exch $0 ; path
  StrCpy $UninstallDataFailure "$0"
  Push $1 ; result / child result
  Push $2 ; directory handle
  Push $3 ; file attributes
  Push $4 ; enumeration handle
  Push $5 ; entry name
  System::Call 'kernel32::CreateFileW(w r0, i 0x80, i 3, p 0, i 3, i 0x02200000, p 0) p .r2 ?e'
  Pop $1
  ${If} $2 P= -1
    ${If} $1 = 2
    ${OrIf} $1 = 3
      StrCpy $1 0
    ${EndIf}
    Goto data_entry_done
  ${EndIf}
  System::Call 'kernel32::GetFileInformationByHandleEx(p r2, i 9, *l .r3, i 8) i .r1'
  ${If} $1 = 0
    System::Call 'kernel32::CloseHandle(p r2)'
    StrCpy $1 1
    Goto data_entry_done
  ${EndIf}
  IntOp $3 $3 & 0x410 ; directory and reparse-point flags
  ${If} $3 = 0x10
    ClearErrors
    FindFirst $4 $5 "$0\*"
    ${IfNot} ${Errors}
      data_entry_next:
      ${If} $5 != "."
      ${AndIf} $5 != ".."
        Push "$0\$5"
        Call un.RemoveDataEntry
        Pop $1
        ${If} $1 != 0
          FindClose $4
          System::Call 'kernel32::CloseHandle(p r2)'
          Goto data_entry_done
        ${EndIf}
      ${EndIf}
      ClearErrors
      FindNext $4 $5
      IfErrors 0 data_entry_next
      FindClose $4
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r2)'
  IntOp $3 $3 & 0x10
  ClearErrors
  ${If} $3 != 0
    RMDir "$0"
  ${Else}
    Delete "$0"
  ${EndIf}
  StrCpy $1 0
  IfErrors 0 data_entry_done
  StrCpy $1 1
  data_entry_done:
  StrCpy $0 $1
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd
