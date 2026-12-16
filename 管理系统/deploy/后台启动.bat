@echo off
rem ============================================================
rem 后台启动（无窗口）— 供开机计划任务调用，也可手动运行
rem 日志写在 app\server.log，报错先看它
rem 数据目录与"启动系统.bat"完全一致（服务器 D:\工厂管理系统），
rem 开发机上误运行也不会丢数据（自动落到本目录旁 data）
rem 启动前自动清掉占用 8688 端口的旧 node 进程（老版本没关也能直接开新版）
rem ============================================================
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
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do (
  for /f "tokens=1" %%m in ('tasklist /FI "PID eq %%a" ^| findstr /I node.exe') do taskkill /F /PID %%a >nul 2>&1
)
node server.js > server.log 2>&1
