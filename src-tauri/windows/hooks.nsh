; Hooks for the NSIS installer.

; "Open with → Catail PDF" for PDF files, without taking over the default PDF app: the app only
; joins the list Windows offers.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\CatailPDF.pdf" "" "PDF"
  WriteRegStr HKCU "Software\Classes\CatailPDF.pdf\DefaultIcon" "" "$INSTDIR\catail-pdf.exe,0"
  WriteRegStr HKCU "Software\Classes\CatailPDF.pdf\shell\open\command" "" '"$INSTDIR\catail-pdf.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "CatailPDF.pdf" ""
  WriteRegStr HKCU "Software\Classes\Applications\catail-pdf.exe\SupportedTypes" ".pdf" ""
  WriteRegStr HKCU "Software\Classes\Applications\catail-pdf.exe" "FriendlyAppName" "Catail PDF"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\CatailPDF.pdf"
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "CatailPDF.pdf"
  DeleteRegKey HKCU "Software\Classes\Applications\catail-pdf.exe"
!macroend
