@echo off
rem ============================================================
rem 工厂管理系统：取消开机自动启动（管理员运行）
rem ============================================================
net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] 请右键本文件，选择"以管理员身份运行"。
  pause
  exit /b 1
)
schtasks /Delete /F /TN "GongChangSystem"
echo 已取消开机自启。系统当前若还在运行，可用任务管理器结束 node.exe，或运行"启动系统.bat"手动管理。
pause
