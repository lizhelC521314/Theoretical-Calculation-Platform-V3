@echo off
rem CAE-AI launcher (ASCII only: cmd misparses UTF-8 batch text)
chcp 65001 >nul
cd /d "%~dp0"

set "LOG=%~dp0cae_ai_launcher.log"
echo [%date% %time%] launcher start > "%LOG%"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0cae_ai_gui.ps1" >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] exit=%RC% >> "%LOG%"

if not "%RC%"=="0" (
    echo.
    echo [ERROR] CAE-AI failed to start, exit=%RC%
    echo Log: %LOG%
    echo ---------------- log ----------------
    type "%LOG%"
    echo ------------------------------------
    pause
)
exit /b %RC%
