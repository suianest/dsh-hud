@echo off
rem Watch for RunDLL / Script Host error dialogs while you start DSH HUD.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dialog-watch.ps1" -Seconds 90
pause
