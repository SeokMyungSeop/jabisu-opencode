!macro customInstall
  ; Chromium's sandbox needs read/execute access to the installed runtime files.
  ; https://github.com/electron/electron/issues/49143#issuecomment-3618354787
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-2:(OI)(CI)(RX)"'
  Pop $0
  !insertmacro removeSecondShortcut
!macroend

; Up to 1.6.1 the first notification left a second Start menu entry named after the program file, beside 「자비수」.
!macro removeSecondShortcut
  !ifdef APP_ID
    !if "${APP_ID}" == "io.github.seokmyungseop.jabisu"
      Delete "$SMPROGRAMS\Jabisu.lnk"
    !endif
  !endif
!macroend

; The app itself puts 「자비수에게 맡기기」 in Explorer's menu, by its settings.
!macro removeExplorerMenu
  !ifdef APP_ID
    !if "${APP_ID}" == "io.github.seokmyungseop.jabisu"
      DeleteRegKey HKCU "Software\Classes\*\shell\Jabisu"
      DeleteRegKey HKCU "Software\Classes\Directory\shell\Jabisu"
    !endif
  !endif
!macroend

; 「윈도우를 켤 때 자비수도 준비하기」 leaves an entry Windows runs at sign-in. An update removes the old version the same
; way, and keeps the entry.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    !insertmacro removeSecondShortcut
    !insertmacro removeExplorerMenu
  ${endIf}
!macroend

; ---------------------------------------------------------------------------------------------------------------------
; 자비수's staged installer (명상's request of 2026-11-23, into 1.6.0 on 2026-12-13): 환영 → 설치 준비 → 설치 → 마침, with
; the forest-colored picture beside the first and last pages. Only a build with `oneClick: false` uses these macros.
; An update the app starts itself passes --updated: it skips the two pages before the install and the last one, so
; it still shows the progress alone and starts the app again, as the one-click installer did.
!ifndef ONE_CLICK

  ; Always for the person installing, in their own folder, as before: no 「나만 / 모든 사용자」 page.
  !macro customInstallMode
    StrCpy $isForceCurrentInstall "1"
  !macroend

  !ifndef BUILD_UNINSTALLER

    !macro customWelcomePage
      !define MUI_WELCOMEPAGE_TITLE "자비수 ${VERSION} 설치를 시작합니다"
      !define MUI_WELCOMEPAGE_TEXT "자비수(諮備秀)는 대화로 일을 맡기는 AI 참모입니다. 한글 보고서와 회의록을 만들고, 법령을 원문으로 찾아 답하고, 내 업무 파일을 찾아 줍니다.$\r$\n$\r$\n자비수 계정으로 로그인하면 키 없이 AI 모델을 쓰고, 다른 PC에서 대화를 이어 갈 수 있습니다. 로그인하지 않아도 그대로 쓸 수 있습니다.$\r$\n$\r$\n내 사용자 폴더에 설치되어 관리자 권한이 필요 없습니다. 「다음」을 누르세요."
      !insertmacro skipPageIfUpdated
      !insertmacro MUI_PAGE_WELCOME
    !macroend

    !macro customPageAfterChangeDir
      Page custom jabisuReadyPage

      Function jabisuReadyPage
        ${if} ${isUpdated}
          Abort
        ${endif}
        !insertmacro MUI_HEADER_TEXT "자비수 ${VERSION}을 설치할 준비가 됐습니다" "「설치」를 누르면 설치를 시작합니다."
        nsDialogs::Create 1018
        Pop $0
        ${NSD_CreateLabel} 0 0 100% 72u "전에 쓰던 대화와 설정은 그대로 남습니다. 자비수가 켜져 있으면 설치하는 동안 닫힙니다.$\r$\n$\r$\n앞 화면으로 돌아가려면 「뒤로」, 그만두려면 「취소」를 누르세요."
        Pop $0
        nsDialogs::Show
      FunctionEnd
    !macroend

    !macro customFinishPage
      Function StartApp
        ${if} ${isUpdated}
          StrCpy $1 "--updated"
        ${else}
          StrCpy $1 ""
        ${endif}
        ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
      FunctionEnd

      ; Nobody waits at the last page of an update the app started: start the app again and leave.
      Function jabisuFinishPre
        ${if} ${isUpdated}
          Call StartApp
          Quit
        ${endif}
      FunctionEnd

      !define MUI_FINISHPAGE_TITLE "자비수 ${VERSION} 설치를 마쳤습니다"
      !define MUI_FINISHPAGE_TEXT "「마침」을 누르면 설치 창이 닫힙니다.$\r$\n$\r$\n처음 켜면 어떻게 시작할지 묻습니다. 자비수 계정으로 로그인하거나, 로그인 없이 무료로 써 보거나, 내 키를 연결할 수 있습니다.$\r$\n$\r$\n처음이라면 홈 화면의 「자비수 따라하기」부터 해 보세요."
      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_TEXT "자비수 실행"
      !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
      !define MUI_PAGE_CUSTOMFUNCTION_PRE jabisuFinishPre
      !insertmacro MUI_PAGE_FINISH
    !macroend

  !endif
!endif
