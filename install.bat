@echo off
echo ========================================================
echo   Nexuzy PMS - Automated Installation for Windows
echo   Developed by Nexuzy Lab
echo ========================================================
echo.

node -v >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please download and install Node.js (v18 or v20 LTS) from https://nodejs.org
    pause
    exit /b 1
)

REM The package requires Node 18.17 or newer.
node -e "process.exit(parseInt(process.versions.node, 10) < 18 ? 1 : 0)"
if %errorlevel% neq 0 (
    echo [ERROR] Node.js 18.17 or newer is required. Found:
    node -v
    echo Install Node.js 20 LTS from https://nodejs.org and run this script again.
    pause
    exit /b 1
)

echo [1/4] Node.js detected:
node -v
echo.

echo [2/4] Installing application dependencies...
call npm install --no-audit
if %errorlevel% neq 0 (
    echo [ERROR] Failed to install dependencies.
    pause
    exit /b 1
)

echo.
echo [3/4] Creating data and backup directories...
if not exist "data" mkdir data
if not exist "backups" mkdir backups

echo.
echo [4/4] Creating a desktop shortcut...
node scripts\create-shortcut.js

echo.
echo ========================================================
echo   Installation Completed Successfully!
echo   Run "start.bat" to launch Nexuzy PMS.
echo ========================================================
pause
