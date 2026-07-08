@echo off
cd /d "%~dp0"
setlocal
set "ELECTRON_RUN_AS_NODE="

set "ELECTRON_BIN=node_modules\electron\dist\electron.exe"

if not exist "%ELECTRON_BIN%" (
    echo [Orbital Tasks] Electron binary not found.
    echo Please run "npm install" in this folder first to install dependencies.
    pause
    exit /b 1
)

echo [Orbital Tasks] Starting...
"%ELECTRON_BIN%" .
pause
