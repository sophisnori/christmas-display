@echo off
rem Same as start.bat, but opens the debug page with the small buttons.
cd /d "%~dp0"
start "Server" /min python -m http.server 8765
timeout /t 2 >nul
start "" "http://localhost:8765/html/debug.html"
