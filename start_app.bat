@echo off
chcp 65001 >nul
cd /d "%~dp0"

:: Open project folder in VS Code when launched interactively
if not "%AGRISMART_SILENT%"=="1" (
    where code >nul 2>&1 && start "" cmd /c code "%~dp0"
)

:: Check if already running
powershell -Command "try{Invoke-WebRequest -Uri 'http://127.0.0.1:5000/api/system/status' -TimeoutSec 2 -UseBasicParsing|Out-Null;exit 0}catch{exit 1}" >nul 2>&1
if %errorlevel% equ 0 (
    start "" "http://127.0.0.1:5000/portal"
    exit /b 0
)

:: Start XAMPP MySQL if installed
if exist "C:\xampp\mysql\bin\mysqld.exe" (
    netstat -ano 2>nul | findstr "3306" >nul 2>&1
    if %errorlevel% neq 0 (
        start /b "" "C:\xampp\mysql\bin\mysqld.exe" --standalone
    )
)

:: Kill old Flask if stuck
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":5000 " ^| findstr "LISTENING"') do (
    taskkill /PID %%a /F >nul 2>&1
)

:: Start Flask silently using local .venv (or fallback to system python)
if exist ".venv\Scripts\pythonw.exe" (
    start /b "" ".venv\Scripts\pythonw.exe" app.py
) else (
    start /b "" python app.py
)

:: Wait up to 20 seconds
set /a c=0
:wait
ping -n 2 127.0.0.1 >nul
powershell -Command "try{Invoke-WebRequest -Uri 'http://127.0.0.1:5000/api/system/status' -TimeoutSec 1 -UseBasicParsing|Out-Null;exit 0}catch{exit 1}" >nul 2>&1
if %errorlevel% equ 0 goto ready
set /a c+=1
if %c% lss 10 goto wait

:ready
start "" "http://127.0.0.1:5000/portal"
exit /b 0
