!macro customCheckAppRunning
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${Do}
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0'
      ${If} $0 != -1
        System::Call 'kernel32::CloseHandle(p r0)'
        ${ExitDo}
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "请从系统托盘退出此目录中的 Egent 后重试。" /SD IDCANCEL IDRETRY +3
      SetErrorLevel 1
      Quit
    ${Loop}
  ${EndIf}
!macroend

!macro customInstall
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\egent-install-location" w
  ${IfNot} ${Errors}
    FileWriteUTF16LE $0 "$INSTDIR"
    FileClose $0
  ${EndIf}
!macroend
