@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Lamsa Desktop
if not exist "node_modules\electron\dist\electron.exe" (
  echo تجهيز التطبيق لأول مرة...
  call npm install --no-audit --no-fund || goto :error
)
call npm run desktop
goto :eof
:error
echo.
echo تعذّر تجهيز التطبيق. تأكد من تثبيت Node.js 22 ثم أعد المحاولة.
pause
