/* ============================================================
 * 工厂管理系统 · 一键自动发布流水线（开发机用，M1-50 升级）
 *
 * 背景：多个 WorkBuddy 对话框并行维护不同模块、共享同一磁盘代码库。
 *   本脚本保证「任何窗口任何时候打包，包内容=全部任务线的最新改动」，
 *   版本号自动递增不撞号，测试自动把关，打包后自动校验，无需人工核对。
 *
 * 用法：node deploy\打包发布.js [--fast] [发布说明]
 *   --fast      跳过全套测试（紧急时用，默认全跑 33 套件）
 *   [发布说明]  一句话说明本次更新内容（写入部署状态表/提交信息/tag）
 *
 * 流程：
 *   1. 推算新版本号：max(git tag 最大 M1-N, VERSION 里的 N) + 1；前端 200mX+1
 *   2. 自动写入 VERSION / public\index.html / 开发交接说明.md 部署状态表
 *   3. 自动收口：git add -A && git commit（所有窗口落盘改动统一入快照）
 *   4. 自动跑全套测试（--fast 跳过）；不过即终止，包不产出
 *   5. staging + Compress-Archive 打包（老包不覆盖，CODE_ITEMS 机制不变）
 *   6. 自动校验：解包逐文件哈希 vs 磁盘（=刚提交的 HEAD）双向对比
 *   7. 自动登记：git tag + push（push 失败仅警告）
 *
 * 环境变量 FMS_APP_DIR / FMS_RELEASE_DIR 可指定目录（自测用）。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const APP = process.env.FMS_APP_DIR ? path.resolve(process.env.FMS_APP_DIR) : path.join(__dirname, '..');
const REL = process.env.FMS_RELEASE_DIR ? path.resolve(process.env.FMS_RELEASE_DIR) : path.join(APP, '..', 'release');
const CODE_ITEMS = ['server.js', 'VERSION', 'src', 'public', 'deploy', 'ai_tools'];   // M1-42 加 ai_tools；M1-47 教训：新增顶层目录打包侧安装侧两处清单都要同步

function die(msg) { console.error('[失败] ' + msg); process.exit(1); }

/* 手写递归复制：本机 node 的 fs.cpSync 递归遇中文路径会崩（0xC0000409），不能用 */
const SKIP_DIRS = new Set(['__pycache__', 'node_modules', '.git']);   // 编译缓存/依赖/版本库不入包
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

function ps(script) {
  const f = path.join(os.tmpdir(), 'fms-ps-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.ps1');
  fs.writeFileSync(f, '\uFEFF' + script, 'utf8');
  let r;
  try {
    r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { timeout: 10 * 60 * 1000 });
  } finally {
    try { fs.unlinkSync(f); } catch (e) {}
  }
  if (r.error) throw new Error('PowerShell 无法启动：' + r.error.message);
  if (r.status !== 0) throw new Error('PowerShell 执行失败：\n' + String(r.stderr || r.stdout || '').slice(-800));
  return String(r.stdout || '');
}

/* git 辅助：cwd 必须显式指向 APP（spawnSync 默认继承进程 cwd，副本自测时两者不同） */
function git(args, allowFail) {
  const r = spawnSync('git', args, { cwd: APP, encoding: 'utf8', timeout: 120000 });
  if (r.status !== 0 && !allowFail) die('git ' + args.join(' ') + ' 失败：' + String(r.stderr || r.stdout || '').slice(-400));
  return r.status === 0 ? String(r.stdout || '') : null;
}

function md5(p) { return crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex'); }

function readVersion() {
  try { return fs.readFileSync(path.join(APP, 'VERSION'), 'utf8').trim() || ''; }
  catch (e) { return ''; }
}

/* ---------------- [1] 版本号推算 ---------------- */
const VER_RE = /^V(\d+\.\d+\.\d+)-M1-(\d+)$/;
function nextVersion() {
  let maxN = -1, base = 'V2.0.0';
  const tags = git(['tag', '-l', 'V*-M1-*'], true);
  if (tags !== null) {
    for (const t of tags.split('\n')) {
      const m = VER_RE.exec(t.trim());
      if (m && +m[2] > maxN) { maxN = +m[2]; base = 'V' + m[1]; }
    }
  }
  const cur = VER_RE.exec(readVersion());
  if (cur && +cur[2] > maxN) { maxN = +cur[2]; base = 'V' + cur[1]; }
  if (maxN < 0) die('推算版本失败：git tag 和 VERSION 里都没有 V…-M1-N 格式的版本号。app：' + APP);
  return base + '-M1-' + (maxN + 1);
}

/* 前端版本号：index.html 里 200mX 全量替换为 X+1（返回 null=文件无标记跳过） */
function bumpIndex() {
  const p = path.join(APP, 'public', 'index.html');
  if (!fs.existsSync(p)) return null;
  const html = fs.readFileSync(p, 'utf8');
  const ms = [...html.matchAll(/200m(\d+)/g)].map(m => +m[1]);
  if (!ms.length) return null;
  const cur = '200m' + Math.max(...ms);
  const next = '200m' + (Math.max(...ms) + 1);
  fs.writeFileSync(p, html.split(cur).join(next), 'utf8');
  return { from: cur, to: next };
}

/* 部署状态表：在 开发交接说明.md 的「| 日期 | 版本 | 说明 |」最后一行后追加 */
function appendDeployRow(ver, note, date) {
  const p = path.join(APP, '开发交接说明.md');
  if (!fs.existsSync(p)) return '文件不存在，跳过';
  const text = fs.readFileSync(p, 'utf8');
  const re = /^\| \d{4}-\d{2}-\d{2} \| V\d+\.\d+\.\d+-M1-\d+ \|.*\|\s*$/gm;
  let lastEnd = -1;
  let m;
  while ((m = re.exec(text)) !== null) lastEnd = m.index + m[0].length;
  if (lastEnd < 0) return '未找到部署状态表行，跳过（表格式变了？人工补一行）';
  const row = `\n| ${date} | ${ver} | ${note}（自动流水线打包） |`;
  fs.writeFileSync(p, text.slice(0, lastEnd) + row + text.slice(lastEnd), 'utf8');
  return '已追加';
}

/* ---------------- [4] 全套测试 ---------------- */
function runTests() {
  const tdir = path.join(APP, 'test');
  if (!fs.existsSync(tdir)) { console.log('  （无 test 目录，跳过）'); return true; }
  const files = fs.readdirSync(tdir).filter(f => /^test_.*\.js$/.test(f)).sort();
  console.log('  共 ' + files.length + ' 个套件，逐个运行…');
  const fail = [];
  let pass = 0;
  const t0 = Date.now();
  for (const f of files) {
    const r = spawnSync('node', [path.join(tdir, f)], { cwd: tdir, encoding: 'utf8', timeout: 300000 });
    const out = String(r.stdout || '') + String(r.stderr || '');
    if (r.status === 0) { pass++; console.log('  ✓ ' + f); }
    else {
      fail.push(f);
      const tail = out.trim().split('\n').slice(-8).join('\n      ');
      console.log('  ✗ ' + f + '（exit ' + r.status + '）\n      ' + tail);
    }
  }
  console.log('  测试用时 ' + Math.round((Date.now() - t0) / 1000) + 's：' + pass + '/' + files.length + ' 通过');
  return fail.length === 0;
}

/* ---------------- [6] 包校验：解包 vs 磁盘双向逐文件哈希 ---------------- */
function verifyZip(dest) {
  const vdir = path.join(os.tmpdir(), 'fms-verify-' + process.pid + '-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(vdir, { recursive: true });
  try {
    ps(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Expand-Archive -Path ${"'" + dest.replace(/'/g, "''") + "'"} -DestinationPath ${"'" + vdir.replace(/'/g, "''") + "'"} -Force`);
    // 收集包内文件（相对路径）
    const pkgFiles = [];
    (function walk(d) {
      for (const f of fs.readdirSync(d)) {
        const fp = path.join(d, f);
        if (fs.statSync(fp).isDirectory()) walk(fp);
        else pkgFiles.push(path.relative(vdir, fp).replace(/\\/g, '/'));
      }
    })(vdir);
    // 收集磁盘上应打包的文件（只遍历 CODE_ITEMS 顶层项——backup/files/data 等运行时数据不入包不校验）
    const diskFiles = [];
    for (const item of CODE_ITEMS) {
      const ip = path.join(APP, item);
      if (!fs.existsSync(ip)) continue;
      if (fs.statSync(ip).isFile()) { diskFiles.push(item); continue; }
      (function walk(d, rel) {
        for (const f of fs.readdirSync(d)) {
          if (SKIP_DIRS.has(f) || f === '.git') continue;
          const fp = path.join(d, f);
          const r = rel + '/' + f;
          if (fs.statSync(fp).isDirectory()) walk(fp, r);
          else diskFiles.push(r);
        }
      })(ip, item);
    }
    const diskSet = new Set(diskFiles.filter(f => fs.existsSync(path.join(APP, f))));
    const pkgSet = new Set(pkgFiles);
    const diff = [];
    for (const f of pkgFiles) {
      const lp = path.join(APP, f);
      if (!fs.existsSync(lp)) { diff.push('包内多出：' + f); continue; }
      if (md5(path.join(vdir, f)) !== md5(lp)) diff.push('内容不同：' + f);
    }
    for (const f of diskSet) if (!pkgSet.has(f)) diff.push('包内缺失：' + f);
    return diff;
  } finally {
    fs.rmSync(vdir, { recursive: true, force: true });
  }
}

/* ---------------- 主流程 ---------------- */
const args = process.argv.slice(2);
const fast = args.includes('--fast');
const note = args.filter(a => a !== '--fast').join(' ').trim() || '（未附发布说明，见 git log）';

console.log('=== 工厂管理系统 · 一键自动发布 ===');
if (fast) console.log('⚠ --fast：跳过全套测试');
console.log('代码目录：' + APP);

if (!fs.existsSync(path.join(APP, 'server.js'))) die('app 里没有 server.js：' + APP);
const inGit = git(['rev-parse', '--is-inside-work-tree'], true) === 'true\n';
if (!inGit) console.log('⚠ 不在 git 仓库内：跳过自动收口/tag/push，包内容=磁盘现状');

/* [1] 版本推算 */
const ver = nextVersion();
console.log('\n[1/7] 版本号推算 → ' + ver);

/* [2] 写 VERSION / index.html / 部署状态表 */
const iv = bumpIndex();
fs.writeFileSync(path.join(APP, 'VERSION'), ver + '\n', 'utf8');
console.log('      VERSION → ' + ver + (iv ? '；index.html ' + iv.from + ' → ' + iv.to : '；index.html 无版本标记，跳过'));
const today = new Date().toISOString().slice(0, 10);
console.log('      部署状态表：' + appendDeployRow(ver, note, today));

/* [3] 自动收口 */
if (inGit) {
  git(['add', '-A']);
  const dirty = git(['status', '--porcelain']);
  if (dirty && dirty.trim()) git(['commit', '-m', ver + ' 发布：' + note + '（自动流水线打包快照）']);
  console.log('[2/7] 自动收口：工作区改动已统一提交（' + (dirty ? dirty.trim().split('\n').length : 0) + ' 个文件）');
} else {
  console.log('[2/7] 自动收口：非 git 环境，跳过');
}

/* [4] 全套测试 */
console.log(fast ? '[3/7] 测试：--fast 跳过' : '[3/7] 全套测试：');
if (!fast && !runTests()) die('测试未全过——包未产出。修复后重跑本脚本。（打包快照已提交，属正常现场记录）');

/* [5] 打包（老包不覆盖） */
console.log('[4/7] 打包中…');
fs.mkdirSync(REL, { recursive: true });
const dest = path.join(REL, '管理系统_' + ver + '.zip');
if (fs.existsSync(dest)) die('发布包已存在：' + dest + '\n老包不覆盖。删掉旧包或人工检查版本推算为何重复。');

const stage = path.join(os.tmpdir(), 'fms-stage-' + process.pid + '-' + Math.random().toString(36).slice(2));
fs.mkdirSync(stage, { recursive: true });
let fileCount = '?';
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
  fileCount = m ? m[1] : '?';
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
console.log('      产出：' + dest + '（' + Math.round(fs.statSync(dest).size / 1024) + ' KB / ' + fileCount + ' 文件）');

/* [6] 包校验 */
console.log('[5/7] 包内容校验（解包 vs 磁盘双向逐文件哈希）…');
const diff = verifyZip(dest);
if (diff.length) die('包与磁盘存在 ' + diff.length + ' 处差异：\n  ' + diff.slice(0, 10).join('\n  ') + (diff.length > 10 ? '\n  …共 ' + diff.length + ' 处' : ''));
console.log('      ✓ 零差异——包内容 = 磁盘最新 = 全部任务线改动');

/* [7] 自动登记 */
if (inGit) {
  console.log('[6/7] git tag + push…');
  git(['tag', ver]);
  const p1 = git(['push', 'origin', 'master', '--tags'], true);
  console.log(p1 === null ? '      ⚠ push 失败（网络/权限）——本地 tag 已打，稍后手动 git push origin master --tags' : '      ✓ 已推送 GitHub');
} else {
  console.log('[6/7] 非 git 环境，跳过 tag/push');
}

console.log('\n=== 发布完成 ===');
console.log('版本：' + ver + (iv ? '（前端 ' + iv.to + '）' : ''));
console.log('下一步：把 zip 拷到服务器桌面，双击 app\\deploy\\更新系统.bat 一键更新。');
