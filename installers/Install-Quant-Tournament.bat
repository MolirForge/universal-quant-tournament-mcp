@echo off
title Universal Quant Tournament - Installer
echo ======================================================
echo   Universal Quant Tournament MCP - One-Click Setup
echo ======================================================
echo.

:: Check if Node.js / npx is installed
where npx >nul 2>nul
if %errorlevel% neq 0 (
    echo Node.js is not installed on this PC.
    echo Installing Node.js LTS automatically via Windows Package Manager...
    echo.
    winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    if %errorlevel% neq 0 (
        echo.
        echo Could not auto-install Node.js. Opening nodejs.org in your browser...
        start https://nodejs.org/
        echo Please install the LTS version, then double-click this file again.
        pause
        exit /b
    )
    echo.
    echo Node.js installed! Refreshing environment...
    set "PATH=%PATH%;%ProgramFiles%\nodejs"
)

echo Starting the setup wizard...
echo.
call npx -y universal-quant-tournament-mcp@latest init

echo.
echo ======================================================
echo   Setup complete! You can close this window now.
echo ======================================================
pause