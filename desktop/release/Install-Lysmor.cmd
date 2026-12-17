@echo off
setlocal
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Lysmor.ps1" %*
echo.
echo Install finished. You can close this window.
pause
endlocal
