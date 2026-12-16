@echo off
rem ============================================================
rem 工厂管理系统：注册开机自动后台启动
rem 【用一次即可】右键"以管理员身份运行"本脚本
rem 效果：开机后系统自动在后台运行（无窗口），全厂电脑直接访问
rem       http://192.168.110.50:8688
rem 日志：D:\工厂管理系统\app\server.log
rem 取消自启：运行同目录"取消开机自启.bat"
rem ============================================================
net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] 请右键本文件，选择"以管理员身份运行"。
  pause
  exit /b 1
)
set APPDIR=D:\工厂管理系统\app
if not exist "%APPDIR%\server.js" (
  echo [ERROR] 找不到 %APPDIR%\server.js
  echo 请先把系统部署到 D:\工厂管理系统\app（解压发布包覆盖）。
  pause
  exit /b 1
)
schtasks /Create /F /TN "GongChangSystem" /RU SYSTEM /RL HIGHEST /SC ONSTART /TR "\"%APPDIR%\deploy\后台启动.bat\""
if errorlevel 1 (
  echo [ERROR] 注册失败，截图报错信息。
  pause
  exit /b 1
)
echo 已注册开机自启（后台无窗口运行，不弹黑框）。
echo.
echo 正在立即启动一次以便验证...
schtasks /Run /TN "GongChangSystem" >nul 2>&1
timeout /t 4 >nul
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://127.0.0.1:8688/api/health | Out-Null; Write-Output 'OK-SYSTEM-IS-RUNNING' } catch { Write-Output 'FAIL-CHECK-SERVER.LOG' }"
echo.
echo 如果上面显示 OK-SYSTEM-IS-RUNNING：一切就绪，重启电脑也会自动启动。
echo 如果显示 FAIL：打开 D:\工厂管理系统\app\server.log 看原因。
pause
