@echo off
rem === Packing software desktop launcher ===
rem 1) If port 17891 already in use: open last known URL from log
rem 2) Otherwise start server.ps1, wait for port, then open browser
rem NOTE: Keep this file PURE ASCII. UTF-8 Chinese characters may
rem contain a 0x0A byte that cmd interprets as line break, which
rem splits this file into many broken sub-commands. No Chinese here.
setlocal
set "PORT=17891"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "HERE=%~dp0"

rem ---------- detect existing server ----------
netstat -ano -p tcp 2>nul | findstr ":%PORT% " | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 goto :open

rem ---------- start new server ----------
rem DABAO_NO_BROWSER=1: tell server.ps1 NOT to open browser on its own.
rem Only bat opens it (below in :open), so we get exactly ONE tab, never two.
set "DABAO_NO_BROWSER=1"
start "" "%PS%" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%HERE%server.ps1"

rem wait up to 60 ticks (approx 60s) for port to become LISTENING
set /a TICK=0
:wait
if %TICK% geq 60 goto :fail
timeout /t 1 /nobreak >nul
set /a TICK+=1
netstat -ano -p tcp 2>nul | findstr ":%PORT% " | findstr "LISTENING" >nul 2>&1
if errorlevel 1 goto :wait

goto :open

:fail
echo.
echo [ERROR] Packing software failed to start
echo.
echo The local service on port %PORT% never came up.
echo Check that server.ps1 exists at:
echo   %HERE%server.ps1
echo.
echo Press any key to exit...
pause >nul
exit /b 1

:open
rem ---------- open browser ----------
rem server.ps1 writes desktop-url.txt containing the full URL with token.
rem set /p reads the FIRST line of that file cleanly, no findstr/token/encoding hoops.
set "DABAO_URL="
if exist "%HERE%desktop-url.txt" (
  set /p DABAO_URL=<"%HERE%desktop-url.txt"
)
rem Fallback: port directly (no token, deskMode still works but no local backup).
rem This should only happen if the URL file is somehow missing; keep deskMode by default.
if not defined DABAO_URL set "DABAO_URL=http://127.0.0.1:%PORT%/index.html?desk=1"

start "" "%DABAO_URL%"
exit /b 0
