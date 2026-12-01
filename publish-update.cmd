@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === Mobdi - publish a new release ===
echo This builds the installer and uploads it to GitHub. Nothing is uploaded
echo until you run this window and it finishes successfully.
echo.
call npm run publish:update %*
set "code=%ERRORLEVEL%"
echo.
if not "%code%"=="0" (
  echo Failed with exit code %code%.
) else (
  echo Done.
)
echo Press any key to close...
pause >nul
exit /b %code%
