@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Lamsa Ops - إعداد تلقائي
echo   ========================
echo.
node platform-service\setup-windows.mjs
if errorlevel 1 (
  echo.
  echo فشل الإعداد. انسخ الرسائل أعلاه وأرسلها.
)
echo.
pause
