@echo off
chcp 65001 >nul 2>&1
cd /d "%~dp0"

echo.
echo   燕双鹰 2.0 - starting server, please wait...
echo   浏览器打开 http://localhost:3100
echo.

node server/index.js

echo.
echo   Server stopped.
pause
