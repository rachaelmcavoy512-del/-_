@echo off
rem ============================================================
rem 开发机测试环境启动（这台电脑用，不碰工厂服务器）
rem - 数据存放在 管理系统-数据\（与程序目录平级、完全分离）：
rem   更新系统时覆盖/删除 管理系统 文件夹，数据都不会丢
rem - 所有启动入口都指向同一个数据目录，不会再出现"换了启动方式数据就没了"
rem - 测好以后：打发布包 → 拷到服务器解压覆盖 app 目录即可
rem ============================================================
cd /d "%~dp0.."
set PORT=8688
set DATA_DIR=%~dp0..\..\管理系统-数据\data
set FILES_DIR=%~dp0..\..\管理系统-数据\files
set BACKUP_DIR=%~dp0..\..\管理系统-数据\backup
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"
if not exist "%FILES_DIR%" mkdir "%FILES_DIR%"
if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
rem 先清掉可能占着 8688 端口的旧进程
for /f "tokens=5" %%a in ('netstat -ano ^| findstr LISTENING ^| findstr :8688') do taskkill /F /PID %%a >nul 2>&1
start "FMS Dev" /min cmd /c "node server.js > server-dev.log 2>&1"
timeout /t 2 >nul
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://127.0.0.1:8688/api/health | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo.
  echo [ERROR] 测试环境启动失败，看本目录 server-dev.log。
  echo 常见原因：Node.js 没装、目录没有写权限。
  echo.
  pause
  exit /b 1
)
start http://127.0.0.1:8688
echo 测试环境已启动。
echo 数据目录：管理系统-数据（在程序文件夹外面，更新系统不会丢数据）
echo 登录账号：admin（密码以你之前修改的为准；全新库默认 admin/admin888）
echo 停止：关闭最小化的 FMS Dev 窗口。
