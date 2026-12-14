@echo off
chcp 65001 >nul
title MyNotTV+ for TV - read the address below
cd /d "%~dp0"
if not exist "node\node.exe" goto nonode
echo.
echo ===================================================
echo   ON THE TV
echo   1. Connect the TV to the SAME Wi-Fi as this PC.
echo   2. Open the TV browser.
echo   3. Type the address printed below, exactly.
echo ===================================================
echo.
"node\node.exe" server.js
echo.
echo Server stopped.
pause
exit /b 0

:nonode
echo.
echo   node\node.exe is missing. Re-download the ZIP.
echo.
pause
exit /b 1
