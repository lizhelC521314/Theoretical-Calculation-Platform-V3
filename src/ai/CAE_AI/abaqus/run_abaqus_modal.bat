@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

rem Usage: double-click to run; or pass a job file:
rem     run_abaqus_modal.bat [job.json]

set "JOB=%~1"
if "%JOB%"=="" set "JOB=%~dp0job.json"
set "SCRIPT=%~dp0abaqus_modal.py"
set "ABAQUS="

rem ---- locate abaqus command ----
for /f "delims=" %%W in ('where abaqus.bat 2^>nul') do if not defined ABAQUS set "ABAQUS=%%W"
if not defined ABAQUS for /f "delims=" %%W in ('where abaqus.cmd 2^>nul') do if not defined ABAQUS set "ABAQUS=%%W"
if not defined ABAQUS for /f "delims=" %%W in ('where abaqus 2^>nul') do if not defined ABAQUS set "ABAQUS=%%W"
if not defined ABAQUS if exist "%SIMULIA%\Commands\abaqus.bat" set "ABAQUS=%SIMULIA%\Commands\abaqus.bat"
if not defined ABAQUS if exist "d:\SIMULIA\Commands\abaqus.bat" set "ABAQUS=d:\SIMULIA\Commands\abaqus.bat"
if not defined ABAQUS if exist "c:\SIMULIA\Commands\abaqus.bat" set "ABAQUS=c:\SIMULIA\Commands\abaqus.bat"
if not defined ABAQUS if exist "d:\SIMULIA\Commands\abq2026.bat" set "ABAQUS=d:\SIMULIA\Commands\abq2026.bat"
if not defined ABAQUS if exist "c:\SIMULIA\Commands\abq2026.bat" set "ABAQUS=c:\SIMULIA\Commands\abq2026.bat"
if not defined ABAQUS if exist "d:\SIMULIA\Commands\abq2025.bat" set "ABAQUS=d:\SIMULIA\Commands\abq2025.bat"
if not defined ABAQUS if exist "d:\SIMULIA\Commands\abq2023.bat" set "ABAQUS=d:\SIMULIA\Commands\abq2023.bat"

if not defined ABAQUS (
    echo [ERROR] abaqus command not found.
    echo         Run this on the workstation with Abaqus installed,
    echo         or add the Abaqus Commands folder to PATH
    echo         e.g. d:\SIMULIA\Commands\abaqus.bat
    echo.
    pause
    exit /b 1
)

if not exist "%JOB%" (
    echo [ERROR] job file not found: %JOB%
    echo.
    pause
    exit /b 2
)

echo [INFO] abaqus = %ABAQUS%
echo [INFO] script = %SCRIPT%
echo [INFO] job    = %JOB%
echo [INFO] run log = %~dp0work\abaqus_modal_run.log
echo.
echo [INFO] solving... output streams live, window will stay until done
echo.

call "%ABAQUS%" cae noGUI="%SCRIPT%" -- --job "%JOB%" 2>&1
set "RC=%ERRORLEVEL%"

if exist "%~dp0work\abaqus_modal_run.log" (
    echo.
    echo ========== work\abaqus_modal_run.log ==========
    type "%~dp0work\abaqus_modal_run.log"
)
echo.
echo ============================================================
echo [INFO] exit code = %RC%  (0=ok, 4=missing precheck files, 5=upgrade gate failed, 6=not enough modes)
echo [INFO] run log: %~dp0work\abaqus_modal_run.log
echo ============================================================
echo.
pause
exit /b %RC%
