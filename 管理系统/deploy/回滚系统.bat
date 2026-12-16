@echo off
chcp 936 >nul
rem ============================================================
rem 一键回滚工厂管理系统（M1-5 版本机制）
rem 用法：双击运行 → 按提示选择历史版本，其余自动完成
rem 自动流程：停服务 → 当前版本先备份进 history → 恢复所选历史版本 → 重启 → 自检
rem 数据目录（data/files/backup）在任何一步都不会被碰
rem ============================================================
@echo off
echo.
echo ====== 工厂管理系统 · 一键回滚 ======
echo 当前可回滚的历史版本：
echo.
node "%~dp0version-op.js" list
echo.
set "HISTFILE="
set /p HISTFILE=要回滚到的 zip 文件名（直接回车 = 最近归档的版本）：
if defined HISTFILE set "HISTFILE=%HISTFILE:"=%"
rem 关键：把工作目录切出 app\deploy（本脚本就在 deploy 里，CWD 留在里面会锁住目录导致 EBUSY）
cd /d "%TEMP%"

echo.
echo [1/4] 停止当前服务...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do (
  for /f "tokens=1" %%m in ('tasklist /FI "PID eq %%a" ^| findstr /I node.exe') do taskkill /F /PID %%a >nul 2>&1
)

echo [2/4] 备份当前版本并恢复历史版本...
if defined HISTFILE (
  node "%~dp0version-op.js" rollback "%HISTFILE%"
) else (
  node "%~dp0version-op.js" rollback
)
if errorlevel 1 goto fail

echo [3/4] 重新启动服务...
wscript.exe "%~dp0启动系统-无窗口.vbs"
timeout /t 3 >nul

echo [4/4] 自检...
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 http://127.0.0.1:8688/api/health).Content } catch { exit 1 }" | findstr /C:"ok" >nul
if errorlevel 1 goto failstart

echo.
echo ====== 回滚完成，系统已带老版本运行 ======
echo 全厂电脑浏览器按 Ctrl+F5 刷新即可。
echo.
pause
exit /b 0

:failstart
echo [错误] 服务已回滚但启动自检没通过。请查看 app\server.log，或再次运行本脚本换一个版本。
pause
exit /b 1

:fail
echo [错误] 回滚中途失败，按上面的提示处理。
pause
exit /b 1
