@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-Lysmor.ps1" %*
echo.
pause
endlocal
