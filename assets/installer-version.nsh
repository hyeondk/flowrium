!macro customHeader
  BrandingText "Flowrium 261222_05"
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "261222_05"
!macroend
