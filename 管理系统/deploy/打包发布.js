/* ============================================================
 * 工厂管理系统 · 打包发布脚本（开发机用，M1-5）
 *
 * 用法：node deploy\打包发布.js
 * 做的事：
 *   1. 读 app\VERSION 得到版本号
 *   2. 复制 server.js / VERSION / src / public / deploy 到临时 staging
 *   3. 压缩成 ..\..\release\管理系统_V<版本>.zip（老包不覆盖，同名即报错）
 * 环境变量 FMS_RELEASE_DIR 可指定输出目录（测试用）。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const APP = process.env.FMS_APP_DIR ? path.resolve(process.env.FMS_APP_DIR) : path.join(__dirname, '..');
const REL = process.env.FMS_RELEASE_DIR ? path.resolve(process.env.FMS_RELEASE_DIR) : path.join(APP, '..', 'release');
const CODE_ITEMS = ['server.js', 'VERSION', 'src', 'public', 'deploy', 'ai_tools'];   // M1-42 加 ai_tools（转换工具 py 源码）

function die(msg) { console.error('[失败] ' + msg); process.exit(1); }

/* 手写递归复制：本机 node 的 fs.cpSync 递归遇中文路径会崩（0xC0000409），不能用 */
const SKIP_DIRS = new Set(['__pycache__', 'node_modules']);   // 编译缓存/依赖不入包
function copyTree(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    if (SKIP_DIRS.has(path.basename(src))) return;
    fs.mkdirSync(dest, { recursive: true });
    for (const f of fs.readdirSync(src)) copyTree(path.join(src, f), path.join(dest, f));
  } else {
    fs.copyFileSync(src, dest);
  }
}

function readVersion() {
  try { return fs.readFileSync(path.join(APP, 'VERSION'), 'utf8').trim() || ''; }
  catch (e) { return ''; }
}

function ps(script) {
  const f = path.join(os.tmpdir(), 'fms-ps-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.ps1');
  fs.writeFileSync(f, '\uFEFF' + script, 'utf8');
  let r;
  try {
    r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { timeout: 5 * 60 * 1000 });
  } finally {
    try { fs.unlinkSync(f); } catch (e) {}
  }
  if (r.error) throw new Error('PowerShell 无法启动：' + r.error.message);
  if (r.status !== 0) throw new Error('PowerShell 执行失败：\n' + String(r.stderr || r.stdout || '').slice(-800));
  return String(r.stdout || '');
}

/* ---------------- 主流程 ---------------- */
const ver = readVersion();
if (!ver) die('app\\VERSION 文件不存在或为空——先确定本次发布版本号再打包。app：' + APP);
if (!fs.existsSync(path.join(APP, 'server.js'))) die('app 里没有 server.js：' + APP);

fs.mkdirSync(REL, { recursive: true });
const dest = path.join(REL, '管理系统_' + ver + '.zip');
if (fs.existsSync(dest)) die('发布包已存在：' + dest + '\n老包不覆盖。要重发请先改 VERSION 或删掉旧包。');

// staging
const stage = path.join(os.tmpdir(), 'fms-stage-' + process.pid + '-' + Math.random().toString(36).slice(2));
fs.mkdirSync(stage, { recursive: true });
try {
  for (const item of CODE_ITEMS) {
    const src = path.join(APP, item);
    if (!fs.existsSync(src)) { if (item === 'VERSION') die('VERSION 缺失'); continue; }
    copyTree(src, path.join(stage, item));
  }
  const q = s => "'" + String(s).replace(/'/g, "''") + "'";
  const list = CODE_ITEMS.map(x => path.join(stage, x)).filter(p => fs.existsSync(p)).map(q);
  const out = ps(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Compress-Archive -Path @(${list.join(',')}) -DestinationPath ${q(dest)} -Force
Write-Output ("FILES=" + (Get-ChildItem -Path ${q(stage)} -Recurse -File).Count)`);
  if (!fs.existsSync(dest)) die('zip 未能生成：' + dest);
  const m = /FILES=(\d+)/.exec(out);
  console.log('[完成] 发布包：' + dest);
  console.log('       版本：' + ver + '  大小：' + Math.round(fs.statSync(dest).size / 1024) + ' KB  文件数：' + (m ? m[1] : '?'));
  console.log('下一步：把 zip 拷到服务器桌面，双击 app\\deploy\\更新系统.bat 一键更新。');
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
