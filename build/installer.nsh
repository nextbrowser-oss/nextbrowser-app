; Show the branded wizard before the NSIS singleton is acquired. The wizard
; invokes this same installer in silent mode for the normal file/registry work.
!ifndef BUILD_UNINSTALLER
  Var setupNeedsDefaults
!endif
!macro preInit
  !ifndef BUILD_UNINSTALLER
    SetRegView 64
    ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $2 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${IfNot} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
    ${AndIfNot} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
    ${AndIfNot} ${isUpdated}
      ${GetParameters} $R0
      ClearErrors
      ${GetOptions} $R0 "--setup-from-wizard" $R1
      ${If} ${Errors}
        StrCpy $setupNeedsDefaults "1"
        ClearErrors
      ${EndIf}
    ${EndIf}
    ${IfNot} ${Silent}
      ${GetParameters} $0
      ${If} $0 == ""
          StrCpy $3 "new"
          StrCpy $4 "unused"
          ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
          ReadRegStr $2 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
          ${If} ${FileExists} "$1\${APP_EXECUTABLE_FILENAME}"
            StrCpy $3 "user"
            StrCpy $4 "$1"
          ${ElseIf} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
            StrCpy $3 "machine"
            StrCpy $4 "$2"
          ${EndIf}
          InitPluginsDir
          SetOutPath "$PLUGINSDIR"
          File "${BUILD_RESOURCES_DIR}\windows-setup.ps1"
          File "${BUILD_RESOURCES_DIR}\windows-setup-account.ps1"
          File "${BUILD_RESOURCES_DIR}\SetupFolderPicker.cs"
          File "${BUILD_RESOURCES_DIR}\windows-setup.xaml"
          File "${BUILD_RESOURCES_DIR}\nextbrowser-logo.svg"
          File "${BUILD_RESOURCES_DIR}\windows-runtime\clawbrowser-win-amd64.zip"
          ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\windows-setup.ps1" -Installer "$EXEPATH" -AppFile "${APP_EXECUTABLE_FILENAME}" -AppFolder "${APP_FILENAME}" -RegistryKey "${INSTALL_REGISTRY_KEY}" -InstallScope "$3" -ExistingDirectory "$4"' $0
          IfErrors 0 +2
            MessageBox MB_ICONSTOP "Could not start Nextbrowser Setup."
          SetErrorLevel $0
          Quit
      ${EndIf}
    ${EndIf}
  !endif
!macroend

; A new unattended installation gets the same default browser and smoke test.
; The updater and the wizard's own nested /S invocation have separate paths.
!macro customInstall
  ${If} $setupNeedsDefaults == "1"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "${BUILD_RESOURCES_DIR}\windows-setup-defaults.ps1"
    File "${BUILD_RESOURCES_DIR}\windows-runtime\clawbrowser-win-amd64.zip"
    ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\windows-setup-defaults.ps1" -App "$INSTDIR\${APP_EXECUTABLE_FILENAME}"' $0
    ${If} $0 != 0
      SetErrorLevel 1
      Quit
    ${EndIf}
    SetOutPath "$INSTDIR"
  ${EndIf}
!macroend

; Electron registers nextbrowser:// when the packaged app starts. Remove only
; a handler owned by this installation during an actual uninstall.
!macro nextbrowserRemoveOwnedProtocol HIVE
  ReadRegStr $0 ${HIVE} "Software\Classes\nextbrowser\shell\open\command" ""
  StrLen $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  StrCpy $2 $0 $1
  ${If} $2 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    DeleteRegKey ${HIVE} "Software\Classes\nextbrowser"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $0
    Push $1
    Push $2
    !insertmacro nextbrowserRemoveOwnedProtocol HKCU
    !insertmacro nextbrowserRemoveOwnedProtocol SHELL_CONTEXT
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
  ${EndIf}
!macroend
