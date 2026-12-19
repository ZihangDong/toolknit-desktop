!define TOOLKNIT_WINDOWS_DIR "${__FILEDIR__}"

!macro NSIS_HOOK_POSTINSTALL
  Call RefreshUpgradeAutostart
!macroend

!macro TOOLKNIT_SEARCH_PREUNINSTALL
  ; Upgrades keep the demand service. A full uninstall removes only the
  ; generated services owned by this installation before deleting its helper.
  ${If} $UpdateMode != 1
    StrCpy $UninstallServiceResult "$(uninstallIncomplete)"
    StrCpy $UninstallItem "$INSTDIR\${MAINBINARYNAME}.exe (--file-search-cleanup)"
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      file_search_cleanup_retry:
      ClearErrors
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --file-search-cleanup' $0
      ${If} ${Errors}
      ${OrIf} $0 != 0
        MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$(fileSearchCleanupFailed)" /SD IDCANCEL IDRETRY file_search_cleanup_retry
        Call un.ReportUninstallFailure
        SetErrorLevel 1603
        Abort
      ${EndIf}
      StrCpy $UninstallServiceResult "$(uninstallRemoved)"
    ${Else}
      DetailPrint "$UninstallItem"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Clean up the language file on uninstall
  !insertmacro RemoveUninstallFile "$INSTDIR\install_lang.txt"
!macroend
