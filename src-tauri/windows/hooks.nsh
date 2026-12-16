; Hooks del instalador NSIS de TROPSIQ.
;
; Migración CanchaTag -> TROPSIQ (versión 2.2.0 en adelante).
; Hasta la 2.1.0 el programa se instalaba como "CanchaTag" en %LOCALAPPDATA%\CanchaTag.
; Al cambiar el nombre del producto, el instalador nuevo va a %LOCALAPPDATA%\TROPSIQ y
; registra otra entrada en "Aplicaciones instaladas". Sin este hook quedarían los dos
; programas instalados a la vez.
;
; Después de instalar TROPSIQ, se ejecuta en silencio el desinstalador de CanchaTag.
; No se le pasa /DELETEAPPDATA, así que NO borra los datos: los análisis guardados viven
; en %LOCALAPPDATA%\com.canchatag.desktop (el "identifier", que no cambió) y TROPSIQ
; los sigue usando.

;
; Accesos directos: en modo actualización (/UPDATE, como corre el actualizador) el
; instalador de Tauri no crea accesos nuevos, solo actualiza los que ya tienen el mismo
; nombre. Como el nombre cambió, aquí se crean los de TROPSIQ en los mismos lugares
; donde había uno de CanchaTag (menú Inicio y/o escritorio).

!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R0 SHCTX "Software\CanchaTag\CanchaTag" ""
  ${If} $R0 != ""
  ${AndIf} $R0 != $INSTDIR
    StrCpy $R1 0
    StrCpy $R2 0
    ${If} ${FileExists} "$SMPROGRAMS\CanchaTag.lnk"
      StrCpy $R1 1
    ${EndIf}
    ${If} ${FileExists} "$DESKTOP\CanchaTag.lnk"
      StrCpy $R2 1
    ${EndIf}

    ${If} ${FileExists} "$R0\uninstall.exe"
      ; _?= hace que el desinstalador corra en su sitio y ExecWait espere a que termine.
      ExecWait '"$R0\uninstall.exe" /S _?=$R0'
      Delete "$R0\uninstall.exe"
      RMDir "$R0"
    ${EndIf}
    ; Por si el desinstalador no pudo quitarlos (apuntarían a un programa que ya no existe).
    Delete "$SMPROGRAMS\CanchaTag.lnk"
    Delete "$DESKTOP\CanchaTag.lnk"

    ${If} $R1 = 1
    ${AndIfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} $R2 = 1
    ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
    ; El desinstalador viejo deja esta clave cuando no borra los datos: se limpia aquí.
    DeleteRegKey SHCTX "Software\CanchaTag\CanchaTag"
    DeleteRegKey /ifempty SHCTX "Software\CanchaTag"
  ${EndIf}
!macroend
