@echo off
chcp 65001 >nul
cd /d "%~dp0"
node platform-service\test-login.mjs
echo.
pause
