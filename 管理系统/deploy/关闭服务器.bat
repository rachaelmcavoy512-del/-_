@echo off
rem ============================================================
rem 一键停止工厂管理系统：结束占用 8688 端口的 node 服务进程
rem 说明：只杀 node.exe（系统服务专用端口），不会误杀其它程序
rem ============================================================
echo 正在停止工厂管理系统...
set FOUND=0
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do (
  for /f "tokens=1" %%m in ('tasklist /FI "PID eq %%a" ^| findstr /I node.exe') do (
    taskkill /F /PID %%a >nul 2>&1 && set FOUND=1
  )
)
if "%FOUND%"=="1" (echo 服务进程已结束。) else (echo 没有发现正在运行的服务。)
timeout /t 1 >nul
netstat -ano | findstr LISTENING | findstr :8688 >nul 2>&1
if errorlevel 1 (
  echo 确认：端口 8688 已释放，系统已完全停止。
) else (
  echo [注意] 8688 端口仍被非 node 程序占用，请到任务管理器手动确认。
)
echo 更新系统流程：双击 更新系统.bat 即可（自动归档老版本+换新包+重启）。
pause
