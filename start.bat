@echo off
rem Starts a tiny local web server and opens the display. Close the "Server" window to stop.
cd /d "%~dp0"
start "Server" /min python -m http.server 8765
timeout /t 2 >nul
start "" "http://localhost:8765/html/index.html?windowed"
