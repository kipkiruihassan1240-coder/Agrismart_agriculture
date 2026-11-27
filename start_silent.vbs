' AgriSmart Silent Launcher
' Launches AgriSmart silently without a console window or VS Code popup

Dim WShell, FSO, BaseDir
Set WShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
BaseDir = FSO.GetParentFolderName(WScript.ScriptFullName)

WShell.Run "cmd /c ""set AGRISMART_SILENT=1 && """"" & BaseDir & "\start_app.bat""""""", 0, False

Set FSO = Nothing
Set WShell = Nothing
