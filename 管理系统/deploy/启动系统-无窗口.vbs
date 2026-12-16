' ============================================================
' FMS background launcher - starts the system with NO window
' Usage: double-click this file. Server log: app\server.log
'
' M1-16 重要修复：本 vbs 过去直接 node server.js，不设数据目录
' 环境变量，导致数据目录落到 app\data（空库）——一键更新重启后
' 表现为"导入的数据都没了"。现统一调用 后台启动.bat（显式指向
' D:\工厂管理系统\data，与开机自启完全一致），杜绝数据目录分裂。
' ============================================================
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
Set f = fso.GetFile(WScript.ScriptFullName)
deployDir = fso.GetParentFolderName(f.Path)
sh.Run "cmd /c """ & deployDir & "\后台启动.bat""", 0, False
