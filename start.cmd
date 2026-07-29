@echo off
REM ARKA launcher for Windows.
REM Works from PowerShell, cmd.exe, or by double-clicking this file.
REM Everything it does lives in scripts\start.mjs, so behaviour is identical
REM across platforms.

setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo   Node.js was not found on your PATH.
    echo   Install Node 18 or newer from https://nodejs.org and run this again.
    echo.
    pause
    exit /b 1
)

node scripts\start.mjs %*
set EXITCODE=%ERRORLEVEL%

REM Double-clicked windows close instantly and swallow the error. Only pause
REM when there is no console attached to read the message from.
if not "%CMDCMDLINE:~0,4%"=="cmd " goto :end
echo %CMDCMDLINE% | find /i "/c" >nul && pause

:end
exit /b %EXITCODE%
