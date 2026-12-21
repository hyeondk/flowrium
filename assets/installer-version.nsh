!macro customHeader
  BrandingText "Flowrium 261221_02"
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "261221_02"
!macroend
