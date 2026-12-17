/* ============================================================
 * 工厂管理系统 · 版本操作工具（M1-5 版本机制核心，M1-8.1 加固）
 *
 * 子命令：
 *   node version-op.js update <新版本zip>    归档当前版本到 history\ 并换上新版本
 *   node version-op.js rollback [zip文件名]  回滚到 history\ 里的历史版本（不带参数=最近归档的）
 *   node version-op.js list                  列出 history\ 里可回滚的版本
 *
 * 原则（硬约束）：
 *   - 只动代码五件套：server.js / VERSION / src / public / deploy
 *   - 数据目录（data/files/backup）在 app 之外，任何操作都不会碰
 *   - 换包前先把当前版本压缩归档进 history\，所以永远可回滚
 *   - 更新中断可续跑：app 里缺 server.js（上次更新被打断）时跳过归档，直接写入新版本
 *
 * 环境变量 FMS_APP_DIR：指定 app 根目录（测试用），默认为本脚本所在 deploy 的上级目录。
 * zip 压缩/解压调用系统自带 PowerShell（写临时 ps1 文件执行，避开命令行中文/引号转义）。
 * 注意：一键更新 bat 运行前会把工作目录切走（deploy 是被替换对象，工作目录留在里面会锁死目录）。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const APP = process.env.FMS_APP_DIR ? path.resolve(process.env.FMS_APP_DIR) : path.join(__dirname, '..');
const HISTORY = path.join(path.dirname(APP), 'history');   // 与 app 平级：D:\工厂管理系统\history
const VERSION_FILE = path.join(APP, 'VERSION');
const CODE_ITEMS = ['server.js', 'VERSION', 'src', 'public', 'deploy', 'ai_tools'];   // M1-47 补 ai_tools（M1-46 漏改：打包进了包但一键更新不安装，服务器上目录缺失）

function log(s) { console.log(s); }
function die(msg) { console.error('[失败] ' + msg); process.exit(1); }

function readVersion() {
  try { return fs.readFileSync(VERSION_FILE, 'utf8').trim() || '未知版本'; }
  catch (e) { return '未知版本'; }
}
function stamp() {
  const d = new Date(); const p = n => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/* 执行一段 PowerShell（写临时 ps1 文件执行，避开命令行中文/引号转义问题） */
function ps(script) {
  const f = path.join(os.tmpdir(), 'fms-ps-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.ps1');
  fs.writeFileSync(f, '\uFEFF' + script, 'utf8');
  let r;
  try {
    r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { timeout: 5 * 60 * 1000 });
  } finally {
    try { fs.unlinkSync(f); } catch (e) { }
  }
  if (r.error) throw new Error('PowerShell 无法启动：' + r.error.message);
  if (r.status !== 0) throw new Error('PowerShell 执行失败：\n' + String(r.stderr || r.stdout || '').slice(-800));
  return String(r.stdout || '');
}

/* 手写递归复制：不用 fs.cpSync（本机/服务器 node 的 cpSync 递归遇中文路径可能崩溃） */
function copyTree(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const f of fs.readdirSync(src)) copyTree(path.join(src, f), path.join(dest, f));
  } else {
    fs.copyFileSync(src, dest);
  }
}

/* 压缩 app 当前代码五件套 → dest zip */
function compressApp(dest) {
  const list = CODE_ITEMS.map(x => path.join(APP, x)).filter(p => fs.existsSync(p)).map(p => "'" + p.replace(/'/g, "''") + "'");
  if (!list.length) throw new Error('app 目录里没有任何代码文件，无从归档');
  ps(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Compress-Archive -Path @(${list.join(',')}) -DestinationPath '${String(dest).replace(/'/g, "''")}' -Force`);
  if (!fs.existsSync(dest)) throw new Error('归档 zip 未能生成：' + dest);
}

function appIsBroken() { return !fs.existsSync(path.join(APP, 'server.js')); }

/* 解压 zip 到 app\.update-tmp，校验包内容（不动 app 一个字节），返回包内根目录 */
function expandToTmp(zipPath) {
  const tmp = path.join(APP, '.update-tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  ps(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Expand-Archive -Path '${String(zipPath).replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force`);
  let src = tmp;
  const top = fs.readdirSync(src);
  if (top.length === 1 && fs.statSync(path.join(src, top[0])).isDirectory()) src = path.join(src, top[0]);
  if (!fs.existsSync(path.join(src, 'server.js'))) {
    fs.rmSync(tmp, { recursive: true, force: true });
    die('新包里没有 server.js——这不是正确的系统发布包，已取消更新（当前系统未做任何改动）。zip：' + zipPath);
  }
  if (!fs.existsSync(path.join(src, 'VERSION'))) {
    fs.rmSync(tmp, { recursive: true, force: true });
    die('新包里没有 VERSION 文件——不是完整的系统发布包，已取消更新。zip：' + zipPath);
  }
  return src;
}

/* 把包内容安装进 app：逐项删除旧代码（锁定时给出可操作提示）→ 复制新代码 */
function installCode(srcDir) {
  for (const item of CODE_ITEMS) {
    const target = path.join(APP, item);
    if (!fs.existsSync(target)) continue;
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (e) {
      die('删除「app\\' + item + '」失败（' + (e.code || e.message) + '）。\n' +
        '常见原因：资源管理器开着 app 或 deploy 文件夹；杀毒软件正在扫描；服务没有停干净。\n' +
        '处理：关掉相关窗口后重新运行本脚本即可继续完成更新（旧版本归档与数据都不受影响）。');
    }
  }
  for (const item of CODE_ITEMS) {
    const s = path.join(srcDir, item);
    if (fs.existsSync(s)) copyTree(s, path.join(APP, item));
  }
}

/* 把当前版本归档进 history，返回 zip 路径（app 不完整时跳过归档） */
function archiveCurrent(label) {
  const ver = readVersion();
  fs.mkdirSync(HISTORY, { recursive: true });
  const name = '管理系统_' + ver + (label ? '_' + label : '') + '_' + stamp() + '.zip';
  const dest = path.join(HISTORY, name);
  compressApp(dest);
  return dest;
}

function resolveZipArg(arg) {
  if (!arg) die('请提供 zip 路径。用法：node version-op.js update <zip路径>');
  let p = String(arg).trim().replace(/^"(.*)"$/, '$1').trim();
  if (fs.existsSync(p)) return path.resolve(p);
  const alt = path.join(HISTORY, p);
  if (fs.existsSync(alt)) return alt;
  die('找不到 zip：' + p + (arg !== p ? '（原始输入：' + arg + '）' : ''));
}

/* ---------------- 子命令 ---------------- */

function cmdUpdate(zipPath) {
  log('当前版本：' + readVersion());
  // 第一步：解压并校验新包（不动 app）
  log('[1/3] 校验新版本包 ...');
  const src = expandToTmp(zipPath);
  // 第二步：归档当前版本（上次更新中断留下的残缺 app 不归档，避免垃圾归档）
  if (appIsBroken()) {
    log('[2/3] 检测到上次更新中断（app 缺 server.js），跳过归档，直接写入新版本 ...');
  } else {
    log('[2/3] 归档当前版本到 history ...');
    const archived = archiveCurrent('');
    log('      已归档：' + archived);
  }
  // 第三步：写入新版本
  log('[3/3] 写入新版本文件 ...');
  installCode(src);
  fs.rmSync(path.join(APP, '.update-tmp'), { recursive: true, force: true });
  log('完成。新版本：' + readVersion());
  log('数据目录（data/files/backup）未做任何改动。');
  log('下一步：重启服务（开机自启会自动拉起，或运行 启动系统-无窗口.vbs）。');
}

function cmdRollback(arg) {
  fs.mkdirSync(HISTORY, { recursive: true });
  let target = null;
  const zips = fs.readdirSync(HISTORY).filter(f => f.toLowerCase().endsWith('.zip')).sort();
  if (arg) {
    target = resolveZipArg(arg);
  } else {
    if (!zips.length) die('history 里没有可回滚的历史版本（' + HISTORY + '）');
    let best = null, bestT = -1;
    for (const f of zips) {
      const t = fs.statSync(path.join(HISTORY, f)).mtimeMs;
      if (t > bestT) { bestT = t; best = f; }
    }
    target = path.join(HISTORY, best);
    log('未指定版本，自动选最近归档：' + best);
  }
  log('当前版本：' + readVersion());
  log('[1/3] 回滚前先把当前版本备份进 history ...');
  const archived = archiveCurrent('回滚前');
  log('      已备份：' + archived);
  log('[2/3] 校验并恢复历史版本：' + path.basename(target));
  const src = expandToTmp(target);
  installCode(src);
  fs.rmSync(path.join(APP, '.update-tmp'), { recursive: true, force: true });
  log('[3/3] 完成。当前版本已回滚为：' + readVersion());
  log('数据目录（data/files/backup）未做任何改动。');
  log('下一步：重启服务（开机自启会自动拉起，或运行 启动系统-无窗口.vbs）。');
}

function cmdList() {
  fs.mkdirSync(HISTORY, { recursive: true });
  const zips = fs.readdirSync(HISTORY).filter(f => f.toLowerCase().endsWith('.zip'))
    .map(f => ({ f, t: fs.statSync(path.join(HISTORY, f)).mtimeMs, s: fs.statSync(path.join(HISTORY, f)).size }))
    .sort((a, b) => b.t - a.t);
  log('当前版本：' + readVersion());
  log('历史版本目录：' + HISTORY);
  if (!zips.length) { log('（空——还没有归档过任何版本）'); return; }
  for (const z of zips) log('  ' + z.f + '  (' + Math.round(z.s / 1024) + ' KB)');
  log('回滚方法：运行 deploy\\回滚系统.bat，或 node version-op.js rollback <zip文件名>');
}

/* ---------------- M1-16 数据自检：更新/回滚后立刻核对数据目录与订单数 ----------------
 * 防止"数据目录分裂"（更新前事故：启动入口不同导致连到 app\data 空库，看起来数据全丢）。
 * 更新完一跑就知道数据还在不在，出问题当场发现，而不是事后全厂发现订单没了。 */
function cmdSelfcheck() {
  const dataDir = process.env.DATA_DIR
    || path.join(APP, '..', 'data');   // 与 src/db.js 的兜底规则一致（app 上级 data）
  const dbPath = path.join(dataDir, 'factory.db');
  log('—— 数据自检 ——');
  log('数据目录：' + dataDir);
  if (!fs.existsSync(dbPath)) {
    log('⚠ 数据库不存在：' + dbPath + '（首次部署属正常；否则请立即停止操作并联系我们）');
    return;
  }
  const sizeKB = Math.round(fs.statSync(dbPath).size / 1024);
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const orders = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    let panelsN = 0;
    try { panelsN = db.prepare('SELECT COUNT(*) AS n FROM pack_panels').get().n; } catch (e) { }
    db.close();
    log('数据库：factory.db（' + sizeKB + ' KB）· 订单 ' + orders + ' 个 · 打包板件 ' + panelsN + ' 件');
    log('✅ 数据完好。如果这些数字与更新前不一致，先双击 回滚系统.bat 再联系我们。');
  } catch (e) {
    log('⚠ 数据库读取失败（' + e.message + '）——可能服务正在写入，稍后重跑：node version-op.js selfcheck');
  }
}

/* ---------------- 入口 ---------------- */
const cmd = process.argv[2];
try {
  if (cmd === 'update') cmdUpdate(resolveZipArg(process.argv[3]));
  else if (cmd === 'rollback') cmdRollback(process.argv[3]);
  else if (cmd === 'list') cmdList();
  else if (cmd === 'selfcheck') cmdSelfcheck();
  else {
    log('用法：');
    log('  node version-op.js update <新版本zip>   归档当前版本并换上新版本');
    log('  node version-op.js rollback [zip文件名]  回滚（不带参数=最近归档的版本）');
    log('  node version-op.js list                  查看可回滚的历史版本');
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  die(e.message);
}
