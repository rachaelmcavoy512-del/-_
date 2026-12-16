@echo off
rem ============================================================
rem 管理员密码救援工具：admin 密码忘记时用
rem 双击运行 → admin 密码重置为 admin888 → 登录后在"账号管理"里改回自己的密码
rem ============================================================
cd /d "%~dp0.."
set DATA_DIR=D:\工厂管理系统\data
if exist "D:\工厂管理系统" goto run
set DATA_DIR=%cd%\data
:run
node -e "const {DatabaseSync}=require('node:sqlite');const {hashPassword}=require('./src/auth-util');const db=new DatabaseSync(process.env.DATA_DIR+'/factory.db');db.prepare('UPDATE users SET pass_hash=?, must_change=0 WHERE username=?').run(hashPassword('admin888'),'admin');console.log('OK - admin password reset to admin888');db.close();"
echo.
echo admin 密码已重置为 admin888。请登录后在"账号管理"里改成新密码。
pause
