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
    ${NSD_CreateLabel} 0 0 100% 48u "O Reator guarda o histórico, as configurações e o uso dos agentes em %LOCALAPPDATA%\reator-llm-local. Por padrão, eles ficam no computador para uma próxima instalação. Seus modelos e os runtimes (Ollama, LM Studio, llama.cpp) nunca são apagados."
    Pop $0
    ${NSD_CreateCheckbox} 0 56u 100% 12u "Apagar também meu histórico"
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
    ${if} $ReatorDeleteData == "1"
      RMDir /r "$LOCALAPPDATA\reator-llm-local"
      RMDir /r "$TEMP\reator-llm-local"
    ${endIf}
  ${endIf}
!macroend
