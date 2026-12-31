; Uninstaller additions (ADR-0007).
; Always removed: the program and Electron's own profile (%APPDATA%\Reator LLM Local).
; Only with "Apagar também meu histórico" checked (unchecked by default), or /DELETEDATA=1 in a
; silent uninstall: the Daemon's data (%LOCALAPPDATA%\reator-llm-local) and the Runtime logs
; (%TEMP%\reator-llm-local). Never on an update, never models or Runtimes.

!ifdef BUILD_UNINSTALLER
  !include nsDialogs.nsh
  !include FileFunc.nsh

  Var ReatorDeleteData
  Var ReatorIsUpdate
  Var ReatorDataCheckbox

  Function un.ReatorDataPageCreate
    ${if} $ReatorIsUpdate == "1"
      Abort
    ${endIf}
    nsDialogs::Create 1018
    Pop $0
    ; The installer speaks the language of Windows (ADR-0023): 1046 is pt-BR, the rest English.
    ${if} $LANGUAGE == 1046
      StrCpy $1 "O Reator guarda o histórico, as configurações e o uso dos agentes em %LOCALAPPDATA%\reator-llm-local. Por padrão, eles ficam no computador para uma próxima instalação. Seus modelos e os runtimes (Ollama, LM Studio, llama.cpp) nunca são apagados."
      StrCpy $2 "Apagar também meu histórico"
    ${else}
      StrCpy $1 "The Reator keeps the history, the settings and the agents' usage in %LOCALAPPDATA%\reator-llm-local. By default they stay on the computer for a next installation. Your models and the runtimes (Ollama, LM Studio, llama.cpp) are never deleted."
      StrCpy $2 "Also delete my history"
    ${endIf}
    ${NSD_CreateLabel} 0 0 100% 48u "$1"
    Pop $0
    ${NSD_CreateCheckbox} 0 56u 100% 12u "$2"
    Pop $ReatorDataCheckbox
    ${NSD_SetState} $ReatorDataCheckbox ${BST_UNCHECKED}
    nsDialogs::Show
  FunctionEnd

  Function un.ReatorDataPageLeave
    ${NSD_GetState} $ReatorDataCheckbox $0
    ${if} $0 == ${BST_CHECKED}
      StrCpy $ReatorDeleteData "1"
    ${else}
      StrCpy $ReatorDeleteData "0"
    ${endIf}
  FunctionEnd
!endif

!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.ReatorDataPageCreate un.ReatorDataPageLeave
!macroend

!macro customUnInit
  StrCpy $ReatorDeleteData "0"
  StrCpy $ReatorIsUpdate "0"
  ${if} ${isUpdated}
    StrCpy $ReatorIsUpdate "1"
  ${endIf}
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/DELETEDATA=" $R1
  ${ifNot} ${errors}
    StrCpy $ReatorDeleteData $R1
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$APPDATA\Reator LLM Local"
    ; "Iniciar com o Windows" and the Task Manager's switch for it (src/startup.ts).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "local.reator-llm-local"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "local.reator-llm-local"
    ${if} $ReatorDeleteData == "1"
      RMDir /r "$LOCALAPPDATA\reator-llm-local"
      RMDir /r "$TEMP\reator-llm-local"
    ${endIf}
  ${endIf}
!macroend
