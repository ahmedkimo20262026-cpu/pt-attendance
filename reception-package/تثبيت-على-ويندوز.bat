@echo off
rem Creates a desktop shortcut for the PT Attendance app (reception device).
rem Reads the URL from app-url.txt. If install.ps1 fails, creates a .url fallback.
cd /d "%~dp0"

set "APP_URL="
for /f "usebackq delims=" %%A in ("app-url.txt") do if not defined APP_URL set "APP_URL=%%A"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set "PS_EXIT=%errorlevel%"
if "%PS_EXIT%"=="0" goto :done

echo.
echo Fallback: creating a simple URL shortcut on the Desktop...
if not defined APP_URL goto :nourl
> "%USERPROFILE%\Desktop\PT Attendance.url" echo [InternetShortcut]
>>"%USERPROFILE%\Desktop\PT Attendance.url" echo URL=%APP_URL%
echo Done: "PT Attendance.url" created on the Desktop.
goto :done

:nourl
echo Could not read app-url.txt - open the HTML file instead.

:done
echo.
pause
