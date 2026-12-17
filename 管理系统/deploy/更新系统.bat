@echo off
chcp 936 >nul
rem ============================================================
rem 一键更新工厂管理系统（M1-5 版本机制）
rem 用法：双击运行 → 把新版本 zip 拖进本窗口 → 回车，其余自动完成
rem 自动流程：停服务 → 老版本压缩归档到 history → 写入新版本 → 重启 → 自检
rem 数据目录（data/files/backup）在任何一步都不会被碰；出问题可用 回滚系统.bat 一键退回
rem ============================================================
echo.
echo ====== 工厂管理系统 · 一键更新 ======
echo 请把新版本压缩包（如 管理系统_V2.0.0-M1-5.zip）拖到本窗口，然后按回车。
echo.
set "ZIPFILE="
set /p ZIPFILE=zip 路径（拖进来后回车）：
if not defined ZIPFILE goto badzip
set "ZIPFILE=%ZIPFILE:"=%"
if not exist "%ZIPFILE%" goto badzip
rem 关键：把工作目录切出 app\deploy（本脚本就在 deploy 里，CWD 留在里面会锁住目录导致 EBUSY）
cd /d "%TEMP%"

echo.
echo [1/4] 停止当前服务...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do (
  for /f "tokens=1" %%m in ('tasklist /FI "PID eq %%a" ^| findstr /I node.exe') do taskkill /F /PID %%a >nul 2>&1
)

echo [2/4] 归档旧版本并写入新版本...
node "%~dp0version-op.js" update "%ZIPFILE%"
if errorlevel 1 goto fail

echo [3/4] 重新启动服务...
schtasks /Run /TN "GongChangSystem" >nul 2>&1
if errorlevel 1 wscript.exe "%~dp0启动系统-无窗口.vbs"
timeout /t 3 >nul

echo [4/4] 自检...
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 http://127.0.0.1:8688/api/health).Content } catch { exit 1 }" | findstr /C:"ok" >nul
if errorlevel 1 goto failstart
node "%~dp0version-op.js" selfcheck
if errorlevel 1 goto failstart

echo.
echo ====== 更新完成，系统已带新版本运行 ======
echo 全厂电脑浏览器按 Ctrl+F5 刷新即可用上新版。
echo 万一新版有问题：双击 回滚系统.bat，选刚才的老版本即可退回（数据不受影响）。
echo.
pause
exit /b 0

:badzip
echo [错误] 没找到 zip 文件。请把新版本压缩包拖进窗口再回车。
pause
exit /b 1

:failstart
echo [错误] 服务已更新但启动自检没通过。请查看 app\server.log，或运行 回滚系统.bat 退回老版本。
pause
exit /b 1

:fail
echo [错误] 更新中途失败，按上面的提示处理。当前系统文件未损坏。
pause
exit /b 1
