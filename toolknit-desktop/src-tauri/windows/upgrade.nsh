; Upgrade state must survive page callbacks and plugin register usage.
Var PreviousVersionComparison
Var PreviousInstallDir
Var PreviousMainBinary
Var PreviousUninstaller
Var PreviousUninstallCommand
Var PreviousUninstallStatus
Var PreviousUninstallExitCode
Var ToolKnitFileToCheck
Var ToolKnitFileError
Var InstallExitBlocked

; Return the installation path for the active scope in $4.
Function ReadRegisteredInstallLocation
  Push $0
  Push $1
  ReadRegStr $4 SHCTX "${UNINSTKEY}" "InstallLocation"
  ${If} $4 == ""
    ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  ${EndIf}
  StrCpy $0 $4 1
  StrCpy $1 $4 1 -1
  ${If} $0 == '$\"'
  ${AndIf} $1 == '$\"'
    StrLen $0 $4
    IntOp $0 $0 - 2
    StrCpy $4 $4 $0 1
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

Function PreparePreviousUninstaller
  StrCpy $PreviousUninstallStatus ""
  StrCpy $PreviousUninstallExitCode 0
  StrCpy $PreviousUninstaller ""
  StrCpy $PreviousInstallDir ""
  ReadRegStr $PreviousMainBinary SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${GetFileName} "$PreviousMainBinary" $0
  ${If} $PreviousMainBinary == ""
  ${OrIf} $0 != $PreviousMainBinary
    StrCpy $PreviousMainBinary "${MAINBINARYNAME}.exe"
  ${EndIf}
  ReadRegStr $PreviousUninstallCommand SHCTX "${UNINSTKEY}" "UninstallString"
  StrCpy $0 $PreviousUninstallCommand 1
  ${If} $0 == '$\"'
    StrCpy $1 1
    parse_quoted_uninstaller:
      StrCpy $0 $PreviousUninstallCommand 1 $1
      ${If} $0 == ""
        Goto previous_invalid_path
      ${EndIf}
      ${If} $0 == '$\"'
        IntOp $1 $1 - 1
        StrCpy $PreviousUninstaller $PreviousUninstallCommand $1 1
      ${Else}
        IntOp $1 $1 + 1
        Goto parse_quoted_uninstaller
      ${EndIf}
  ${ElseIf} $PreviousUninstallCommand != ""
    ; Older registry entries can omit quotes around a path containing spaces.
    ${StrCase} $0 $PreviousUninstallCommand "L"
    ${StrLoc} $1 $0 "\uninstall.exe" ">"
    ${If} $1 == ""
      Goto previous_invalid_path
    ${EndIf}
    IntOp $1 $1 + 14
    StrCpy $0 $PreviousUninstallCommand 1 $1
    ${If} $0 != ""
    ${AndIf} $0 != " "
      Goto previous_invalid_path
    ${EndIf}
    StrCpy $PreviousUninstaller $PreviousUninstallCommand $1
  ${Else}
    Call ReadRegisteredInstallLocation
    ${If} $4 == ""
      StrCpy $PreviousUninstallStatus "metadata-missing"
      Return
    ${EndIf}
    StrCpy $PreviousUninstaller "$4\uninstall.exe"
  ${EndIf}

  ${GetFileName} "$PreviousUninstaller" $0
  ${GetRoot} "$PreviousUninstaller" $1
  ${GetParent} "$PreviousUninstaller" $PreviousInstallDir
  ${If} $0 != "uninstall.exe"
  ${OrIf} $1 == ""
  ${OrIf} $PreviousInstallDir == ""
  ${OrIf} $PreviousInstallDir == $1
    Goto previous_invalid_path
  ${EndIf}
  StrCpy $0 $PreviousUninstaller 2
  StrCpy $1 $PreviousUninstaller 2 1
  ${If} $0 != "\\"
  ${AndIf} $1 != ":\"
    Goto previous_invalid_path
  ${EndIf}
  ${IfNot} ${FileExists} "$PreviousUninstaller"
    StrCpy $PreviousUninstallStatus "uninstaller-missing"
    Return
  ${EndIf}

  StrCpy $PreviousUninstallCommand '$\"$PreviousUninstaller$\"'
  !if "${INSTALLMODE}" == "both"
    StrCpy $PreviousUninstallCommand "$PreviousUninstallCommand /$MultiUser.InstallMode"
  !endif
  ${If} $PreviousVersionComparison != 0
    ; An upgrade must not offer to erase user data or remove startup preferences.
    StrCpy $PreviousUninstallCommand "$PreviousUninstallCommand /UPDATE"
  ${EndIf}
  ${If} $PassiveMode = 1
    StrCpy $PreviousUninstallCommand "$PreviousUninstallCommand /P"
  ${EndIf}
  ${If} ${Silent}
    StrCpy $PreviousUninstallCommand "$PreviousUninstallCommand /S"
  ${EndIf}
  ; NSIS requires this unquoted directory argument last, including spaces.
  StrCpy $PreviousUninstallCommand "$PreviousUninstallCommand _?=$PreviousInstallDir"
  ClearErrors
  Return
  previous_invalid_path:
    StrCpy $PreviousUninstallStatus "invalid-uninstall-path"
FunctionEnd

Function RefreshUpgradeAutostart
  ${If} $PreviousInstallDir == ""
  ${OrIf} $WixMode = 1
    Return
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${TOOLKNIT_AUTOSTART_VALUE_NAME}"
  ${If} $0 == '$\"$PreviousInstallDir\$PreviousMainBinary$\" --autostart'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${TOOLKNIT_AUTOSTART_VALUE_NAME}" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --autostart'
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${If} $0 == '$\"$PreviousInstallDir\$PreviousMainBinary$\" --autostart'
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --autostart'
  ${EndIf}
FunctionEnd

Function InvokePreviousUninstaller
  StrCpy $PreviousUninstallStatus ""
  StrCpy $PreviousUninstallExitCode -1
  ; Registry probes and earlier checks may leave the error flag set.
  ClearErrors
  ExecWait '$PreviousUninstallCommand' $PreviousUninstallExitCode
  ${If} ${Errors}
    StrCpy $PreviousUninstallStatus "launch-failed"
    Return
  ${EndIf}
  ${If} $WixMode = 1
    ${If} $PreviousUninstallExitCode = 1602
      StrCpy $PreviousUninstallStatus "cancelled"
      Return
    ${EndIf}
    ${If} $PreviousUninstallExitCode = 3010
    ${OrIf} $PreviousUninstallExitCode = 1641
      ; Replacing a file pending deletion on reboot could remove the NEW app.
      StrCpy $PreviousUninstallStatus "reboot-required"
      Return
    ${EndIf}
  ${ElseIf} $PreviousUninstallExitCode = 1
  ${OrIf} $PreviousUninstallExitCode = 1602
    StrCpy $PreviousUninstallStatus "cancelled"
    Return
  ${EndIf}
  ${If} $PreviousUninstallExitCode != 0
    StrCpy $PreviousUninstallStatus "exit-code"
    Return
  ${EndIf}
  ${If} $WixMode != 1
    StrCpy $0 20
    previous_wait_removed:
      ${If} ${FileExists} "$PreviousInstallDir\$PreviousMainBinary"
        IntOp $0 $0 - 1
        ${If} $0 > 0
          Sleep 100
          Goto previous_wait_removed
        ${EndIf}
        StrCpy $PreviousUninstallStatus "files-remain"
      ${EndIf}
  ${EndIf}
FunctionEnd

Function RequestInstallExit
  ; Never execute the existing target with setup privileges. Extract the
  ; bundled helper only on contention, and run it with a private working dir.
  Push $0
  Push $1
  Push $OUTDIR
  ClearErrors
  InitPluginsDir
  IfErrors install_exit_done
  StrCmp $PLUGINSDIR "" install_exit_done
  SetOutPath "$PLUGINSDIR"
  IfErrors install_exit_done
  DetailPrint "$(installClosingApp)"
  SetOverwrite try
  File "/oname=$PLUGINSDIR\${MAINBINARYNAME}.exe" "${MAINBINARYSRCPATH}"
  SetOverwrite lastused
  ${IfNot} ${Errors}
    ClearErrors
    ExecWait '"$PLUGINSDIR\${MAINBINARYNAME}.exe" --install-prepare "$ToolKnitFileToCheck"' $1
    ${IfNot} ${Errors}
    ${AndIf} $1 = 1603
      StrCpy $InstallExitBlocked 1
    ${EndIf}
  ${EndIf}
  install_exit_done:
  Pop $0
  SetOutPath "$0"
  Pop $1
  Pop $0
FunctionEnd

; Open existing files without changing them. A stopped process or scanner may
; still hold a file briefly. Installation probes the same write access and share
; mode used by NSIS File. Uninstallation probes DELETE access.
!macro ToolKnitFileReleaseFunction Name Access Sharing
Function ${Name}
  Push $0
  Push $1
  StrCpy $ToolKnitFileError 0
  StrCpy $0 40
  !if "${Name}" == "ToolKnitWaitForFileWrite"
    StrCpy $InstallExitBlocked 0
  !endif
  file_release_retry:
    System::Call 'kernel32::CreateFileW(w "$ToolKnitFileToCheck", i ${Access}, i ${Sharing}, p 0, i 3, i 0x80, p 0) p .r1 ?e'
    Pop $ToolKnitFileError
    ${If} $1 P<> -1
      System::Call 'kernel32::CloseHandle(p r1)'
      StrCpy $ToolKnitFileError 0
      Goto file_release_done
    ${EndIf}
    StrCpy $1 $ToolKnitFileError
    ${If} $1 = 2
    ${OrIf} $1 = 3
      StrCpy $ToolKnitFileError 0
      Goto file_release_done
    ${EndIf}
    ${If} $1 = 32
    ${OrIf} $1 = 33
    ${OrIf} $1 = 5
      !if "${Name}" == "ToolKnitWaitForFileWrite"
        ${If} $0 = 40
        ${AndIf} $ToolKnitFileToCheck == "$INSTDIR\${MAINBINARYNAME}.exe"
          Call RequestInstallExit
          ${If} $InstallExitBlocked = 1
            Goto file_release_done
          ${EndIf}
        ${EndIf}
      !endif
      IntOp $0 $0 - 1
      ${If} $0 > 0
        Sleep 250
        Goto file_release_retry
      ${EndIf}
    ${EndIf}
  file_release_done:
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro ToolKnitFileReleaseFunction ToolKnitWaitForFileWrite 0x40000000 1
!insertmacro ToolKnitFileReleaseFunction un.ToolKnitWaitForFileRelease 0x10000 7
