@echo off
rem CAE-AI runner: solve + report (ASCII only: cmd misparses UTF-8 batch text)
rem usage: CAE-AI_run.bat <job.json> [auto|2023|2025|2026] [prepare|solve|report] [nopause]
setlocal

set "JOB=%~1"
set "ABQVER=%~2"
set "MODE=%~3"
set "NOPAUSE=%~4"
set "SCRIPT_DIR=%~dp0"
set "ABAQUS="
rem 4th arg "nopause": batch queue mode, never wait for a key press
if /i "%NOPAUSE%"=="nopause" set "CAEAI_NOPAUSE=1"

rem disable console QuickEdit: clicking the window would otherwise pause Abaqus
if exist "%SCRIPT_DIR%no_quickedit.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%no_quickedit.ps1" >nul 2>&1

if "%JOB%"=="" (
    echo [ERROR] missing job.json argument
    echo.
    echo usage: CAE-AI_run.bat ^<job.json^> [auto^|2023^|2025^|2026] [prepare^|solve^|report] [nopause]
    echo.
    echo  Do NOT double-click this file. Start it from the CAE-AI GUI,
    echo  or run it from a console, for example:
    echo    CAE-AI_run.bat "D:\CAE-AI-TEST\job.json" 2023 report
    echo.
    call :ask_pause
    exit /b 2
)
if not exist "%JOB%" (
    echo [ERROR] job file not found: %JOB%
    call :ask_pause
    exit /b 2
)

rem Abaqus version pinned by GUI (arg2: auto / 2023 / 2025 / 2026)
if /i "%ABQVER%"=="2026" call :find_abq abq2026
if /i "%ABQVER%"=="2025" call :find_abq abq2025
if /i "%ABQVER%"=="2023" call :find_abq abq2023

rem warn if the GUI-pinned version is not actually installed (avoid silent downgrade to another version)
if defined ABQVER if /i not "%ABQVER%"=="auto" (
    if not exist "d:\SIMULIA\Commands\abq%ABQVER%.bat" if not exist "c:\SIMULIA\Commands\abq%ABQVER%.bat" if not exist "%SIMULIA%\Commands\abq%ABQVER%.bat" (
        echo [WARN] pinned Abaqus %ABQVER% not found ^(abq%ABQVER%.bat^), falling back to default abaqus on PATH
    )
)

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
    echo [ERROR] abaqus command not found, add Abaqus Commands folder to PATH
    call :ask_pause
    exit /b 1
)

for %%I in ("%JOB%") do set "WORK=%%~dpI"
cd /d "%WORK%"

echo ============================================================
echo  CAE-AI modal analysis
echo  abaqus : %ABAQUS%
echo  ver    : %ABQVER%
echo  mode   : %MODE%
echo  job    : %JOB%
echo  work   : %WORK%
echo ============================================================
echo.
if /i "%MODE%"=="prepare" goto :do_prepare
if /i "%MODE%"=="report" goto :do_report
echo [1/2] solving (import -^> upgrade to C3D10M/C3D20R -^> modal -^> images) ...
call "%ABAQUS%" cae noGUI="%SCRIPT_DIR%abaqus_modal.py" -- --job "%JOB%"
set "RC=%ERRORLEVEL%"
set "RES=%WORK%abaqus_result.json"
if not "%RC%"=="0" (
    set "OKFLAG="
    if exist "%RES%" (
        findstr /c:"\"ok\": true" "%RES%" >nul 2>&1
        if not errorlevel 1 set "OKFLAG=1"
    )
    if not defined OKFLAG (
        echo.
        echo [ERROR] solve failed exit=%RC%, see %WORK%abaqus_modal_run.log
        call :ask_pause
        exit /b %RC%
    )
    echo [WARN] abaqus cae exit=%RC% but abaqus_result.json ok=true, continue to report
)

echo.
echo [2/2] building report ...
call "%ABAQUS%" python "%SCRIPT_DIR%extract_report.py" --job "%JOB%"
set "RC2=%ERRORLEVEL%"
if not "%RC2%"=="0" (
    echo.
    echo [ERROR] report failed exit=%RC2%
    call :ask_pause
    exit /b %RC2%
)

echo.
echo ============================================================
echo  [OK] done
echo  results: %WORK%
echo ============================================================
call :ask_pause
exit /b 0

:do_report
rem report only: re-export result images from the existing ODB (no solve), then rebuild pptx
echo [1/2] re-exporting result images from existing ODB (no solve) ...
call "%ABAQUS%" cae noGUI="%SCRIPT_DIR%abaqus_modal.py" -- --job "%JOB%" --images-only
set "RCI=%ERRORLEVEL%"
if not "%RCI%"=="0" (
    echo.
    echo [ERROR] image re-export failed exit=%RCI%
    echo [ERROR] report NOT rebuilt - existing images would be stale
    echo [ERROR] see abaqus_modal_run.log in the work dir for the reason
    call :ask_pause
    exit /b %RCI%
)
echo.
echo [2/2] building report ...
call "%ABAQUS%" python "%SCRIPT_DIR%extract_report.py" --job "%JOB%"
set "RCR=%ERRORLEVEL%"
if not "%RCR%"=="0" (
    echo.
    echo [ERROR] report failed exit=%RCR%
    call :ask_pause
    exit /b %RCR%
)
echo.
echo ============================================================
echo  [OK] report rebuilt
echo  results: %WORK%
echo ============================================================
call :ask_pause
exit /b 0

:do_prepare
echo [prepare] import -^> element upgrade -^> mesh quality check ...
call "%ABAQUS%" cae noGUI="%SCRIPT_DIR%prepare_mesh.py" -- --job "%JOB%"
set "RCP=%ERRORLEVEL%"
exit /b %RCP%

:ask_pause
if not defined CAEAI_NOPAUSE pause
goto :eof

:find_abq
if not defined ABAQUS if exist "d:\SIMULIA\Commands\%~1.bat" set "ABAQUS=d:\SIMULIA\Commands\%~1.bat"
if not defined ABAQUS if exist "c:\SIMULIA\Commands\%~1.bat" set "ABAQUS=c:\SIMULIA\Commands\%~1.bat"
if not defined ABAQUS if exist "%SIMULIA%\Commands\%~1.bat" set "ABAQUS=%SIMULIA%\Commands\%~1.bat"
goto :eof
