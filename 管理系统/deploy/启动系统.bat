@echo off
rem Factory Management System launcher (ANSI/GBK encoding, run on Chinese Windows)
cd /d "%~dp0.."
set PORT=8688
set DATA_DIR=D:\工厂管理系统\data
set FILES_DIR=D:\工厂管理系统\files
set BACKUP_DIR=D:\工厂管理系统\backup
if exist "D:\工厂管理系统" goto run
set DATA_DIR=%cd%\data
set FILES_DIR=%cd%\files
set BACKUP_DIR=%cd%\backup
:run
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
rem Free port 8688 first (old connectivity test service may still hold it)
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do taskkill /F /PID %%a >nul 2>&1
rem Start server, log to file so failures are visible
start "FMS Server" /min cmd /c "node server.js > server.log 2>&1"
timeout /t 2 >nul
rem Self check: is the system answering?
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://127.0.0.1:8688/api/health | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo.
  echo [ERROR] System failed to start. See server.log in this folder for the reason.
  echo Common cause: Node.js not installed or data folder not writable.
  echo.
  pause
  exit /b 1
)
start http://127.0.0.1:8688
echo System started OK. Keep the minimized FMS Server window open.
echo To stop the system, close that minimized window.
