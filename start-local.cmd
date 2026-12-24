@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Lamsa Local - نسخة محلية بالكامل
echo   ================================
echo   لا حساب، لا اشتراك، لا إنترنت.
echo.
node local\serve.mjs
echo.
pause
