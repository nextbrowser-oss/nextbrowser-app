; Show the branded wizard before the NSIS singleton is acquired. The wizard
; invokes this same installer in silent mode for the normal file/registry work.
!ifndef BUILD_UNINSTALLER
  !include WordFunc.nsh
  Var setupNeedsDefaults
!endif
!macro preInit
  !ifndef BUILD_UNINSTALLER
    SetRegView 64
    ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $2 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ; Older desktops pass --updated --force-run without /S. Bypass all
    ; assisted pages, keeping electron-builder's registered scope and path.
    ${If} ${isUpdated}
      SetSilent silent
    ${EndIf}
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
            ReadRegStr $7 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
          ${ElseIf} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
            StrCpy $3 "machine"
            StrCpy $4 "$2"
            ReadRegStr $7 HKLM "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
          ${EndIf}
          ; Opening a newer installer directly is an in-place upgrade too.
          ; A partially finished first installation can still resume its wizard.
          ReadRegDWORD $5 HKCU "${INSTALL_REGISTRY_KEY}" SetupPending
          ClearErrors
          ${If} $3 != "new"
          ${AndIf} $5 != 1
          ${AndIf} $7 != ""
            ${VersionCompare} "${VERSION}" "$7" $8
            ${If} $8 == 1
              ${If} $3 == "machine"
                StrCpy $6 "/allusers"
              ${Else}
                StrCpy $6 "/currentuser"
              ${EndIf}
              ExecWait '"$EXEPATH" --updated /S --force-run $6' $0
              IfErrors 0 +2
              StrCpy $0 1
              SetErrorLevel $0
              Quit
            ${EndIf}
          ${EndIf}
          InitPluginsDir
          SetOutPath "$PLUGINSDIR"
          File "${BUILD_RESOURCES_DIR}\windows-setup.ps1"
          File "${BUILD_RESOURCES_DIR}\windows-setup-account.ps1"
          File "${BUILD_RESOURCES_DIR}\..\src\shared\lib\i18n\language-names.json"
          SetOutPath "$PLUGINSDIR\windows-setup-locales"
          File "${BUILD_RESOURCES_DIR}\windows-setup-locales\*.json"
          SetOutPath "$PLUGINSDIR"
          File "${BUILD_RESOURCES_DIR}\SetupFolderPicker.cs"
          File "${BUILD_RESOURCES_DIR}\windows-setup.xaml"
          File "${BUILD_RESOURCES_DIR}\nextbrowser-logo.svg"
          File "${BUILD_RESOURCES_DIR}\windows-runtime\clawbrowser-win-amd64.zip"
          ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\windows-setup.ps1" -Installer "$EXEPATH" -AppFile "${APP_EXECUTABLE_FILENAME}" -AppFolder "${APP_FILENAME}" -RegistryKey "${INSTALL_REGISTRY_KEY}" -InstallScope "$3" -ExistingDirectory "$4"' $0
          ${If} ${Errors}
            ; The localized WPF wizard could not start. Use the Windows UI language.
            System::Call 'kernel32::GetUserDefaultUILanguage() i .r1'
            IntOp $1 $1 & 0x3ff
            ${Switch} $1
              ${Case} 0x19
                StrCpy $2 "Не удалось запустить установщик Nextbrowser."
                ${Break}
              ${Case} 0x07
                StrCpy $2 "Die Installation von Nextbrowser konnte nicht gestartet werden."
                ${Break}
              ${Case} 0x11
                StrCpy $2 "Nextbrowser のセットアップを起動できませんでした。"
                ${Break}
              ${Case} 0x04
                StrCpy $2 "无法启动 Nextbrowser 安装程序。"
                ${Break}
              ${Case} 0x22
                StrCpy $2 "Не вдалося запустити програму встановлення Nextbrowser."
                ${Break}
              ${Case} 0x2a
                StrCpy $2 "Không thể khởi động trình cài đặt Nextbrowser."
                ${Break}
              ${Case} 0x1f
                StrCpy $2 "Nextbrowser kurulumu başlatılamadı."
                ${Break}
              ${Default}
                StrCpy $2 "Could not start Nextbrowser Setup."
            ${EndSwitch}
            MessageBox MB_ICONSTOP "$2"
            StrCpy $0 1
          ${EndIf}
          SetErrorLevel $0
          Quit
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro customInit
  !ifndef BUILD_UNINSTALLER
    ; With both registry entries the assisted template defaults to CurrentUser
    ; but its silent install section otherwise elevates on the HKLM flag alone.
    ${If} ${isUpdated}
    ${AndIf} $installMode == "CurrentUser"
      StrCpy $hasPerMachineInstallation "0"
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
