@echo off
setlocal
:: TMDEMY PGVECTOR SETUP SCRIPT (MUST RUN AS ADMINISTRATOR)
echo ==========================================================
echo  TMDEMY - PGVECTOR AUTOMATED BUILD AND INSTALLATION
echo ==========================================================
echo.

:: Check for Administrator privileges
net session >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] This script requires Administrator privileges!
    echo Please right-click 'run_pgvector_setup.bat' and select 'Run as administrator'.
    echo.
    pause
    exit /b 1
)

echo [INFO] Administrator privileges verified.
cd /d "%~dp0"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install_build_tools_and_pgvector.ps1"
set PS_EXIT_CODE=%ERRORLEVEL%

if %PS_EXIT_CODE% NEQ 0 (
    echo.
    echo ==========================================================
    echo [ERROR] Setup failed with exit code %PS_EXIT_CODE%!
    echo Please inspect the error details above or scripts\build_log.txt.
    echo ==========================================================
    echo.
    pause
    exit /b %PS_EXIT_CODE%
)

echo.
echo ==========================================================
echo [SUCCESS] PGVECTOR INSTALLATION COMPLETED SUCCESSFULLY!
echo You can now proceed with the database migration.
echo ==========================================================
echo.
pause
exit /b 0
