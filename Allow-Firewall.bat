@echo off
chcp 65001 >nul
title Allow MyNotTV+ through the Windows firewall
cd /d "%~dp0"
echo.
echo   Opening the firewall for this PC's local network only.
echo   Windows will ask for permission - click YES.
echo.
net session >nul 2>&1
if not errorlevel 1 goto run
echo   Asking for administrator rights ...
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b 0

:run
netsh advfirewall firewall delete rule name="MyNotTV+" >nul 2>&1
netsh advfirewall firewall add rule name="MyNotTV+" dir=in action=allow protocol=TCP localport=8788-8808 profile=private
echo.
if errorlevel 1 (
  echo   Could not add the rule. Right-click this file and pick "Run as administrator".
) else (
  echo   Done. A TV on the same Wi-Fi can now reach this PC.
  echo   Start the server with Start-TV.bat, not by double-clicking Start.bat.
)
echo.
pause
