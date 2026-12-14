@echo off
chcp 65001 >nul
title MyNotTV+ (keep this window open)
cd /d "%~dp0"
if not exist "node\node.exe" goto nonode
if not exist "site\index.html" goto nosrc
echo Starting MyNotTV+ ...
"node\node.exe" server.js --open
echo.
echo Server stopped.
pause
exit /b 0

:nonode
echo.
echo   node\node.exe is missing.
echo   Re-download the ZIP and extract ALL of it, not only this file.
echo.
pause
exit /b 1

:nosrc
echo.
echo   site\index.html is missing - the ZIP was extracted incompletely.
echo.
pause
exit /b 1
