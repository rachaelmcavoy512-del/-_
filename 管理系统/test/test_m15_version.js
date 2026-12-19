/* ============================================================
 * M1-5 版本机制测试（对应 PRD M3.5 验收：发布 v2 → 回滚 v1 → 数据不丢、系统可用）
 * 覆盖：version-op.js（update/rollback/list）+ 打包发布.js
 * 全程在临时目录模拟，不碰真实 app 与数据。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const VERSION_OP = path.join(__dirname, '..', 'deploy', 'version-op.js');
const RELEASE_JS = path.join(__dirname, '..', 'deploy', '打包发布.js');

function ps(script) {
  const f = path.join(os.tmpdir(), 'fms-test-ps-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.ps1');
  fs.writeFileSync(f, '\uFEFF' + script, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { timeout: 120000 });
  try { fs.unlinkSync(f); } catch (e) {}
  if (r.status !== 0) throw new Error('PS 失败: ' + String(r.stderr || r.stdout || '').slice(-400));
  return String(r.stdout || '');
}
function zipDir(dir, dest) {
  const q = s => "'" + String(s).replace(/'/g, "''") + "'";
  const items = fs.readdirSync(dir).map(x => q(path.join(dir, x)));
  ps(`Compress-Archive -Path @(${items.join(',')}) -DestinationPath ${q(dest)} -Force`);
}
function runOp(args) {
  return spawnSync('node', [VERSION_OP, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, FMS_APP_DIR: APP } });
}
function runRelease() {
  return spawnSync('node', [RELEASE_JS], { encoding: 'utf8', timeout: 120000, env: { ...process.env, FMS_APP_DIR: APP, FMS_RELEASE_DIR: RELEASE_OUT } });
}
function readV() { return fs.readFileSync(path.join(APP, 'VERSION'), 'utf8').trim(); }

/* ---------------- 搭建模拟环境 ---------------- */
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m15-test-'));
const APP = path.join(ROOT, 'app');
const HISTORY = path.join(ROOT, 'history');
const RELEASE_OUT = path.join(ROOT, 'release');
for (const d of [path.join(APP, 'src'), path.join(APP, 'public'), path.join(APP, 'deploy'), path.join(ROOT, 'data')])
  fs.mkdirSync(d, { recursive: true });
// v1（老版本）
fs.writeFileSync(path.join(APP, 'server.js'), "// v1\nconsole.log('server v1');\n");
fs.writeFileSync(path.join(APP, 'VERSION'), 'V2.0.0-M1-4.7\n');
fs.writeFileSync(path.join(APP, 'src', 'a.js'), '// v1 src\n');
fs.writeFileSync(path.join(APP, 'public', 'index.html'), '<!-- v1 -->\n');
fs.writeFileSync(path.join(APP, 'deploy', 'x.bat'), 'echo v1\r\n');
// 模拟数据目录（app 之外）
fs.writeFileSync(path.join(ROOT, 'data', 'factory.db'), '重要订单数据-不许动\n');
// v2（新版本包）
const PKG2 = path.join(ROOT, 'pkg-v2');
for (const d of [path.join(PKG2, 'src'), path.join(PKG2, 'public'), path.join(PKG2, 'deploy')])
  fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(PKG2, 'server.js'), "// v2\nconsole.log('server v2');\n");
fs.writeFileSync(path.join(PKG2, 'VERSION'), 'V2.0.0-M1-5\n');
fs.writeFileSync(path.join(PKG2, 'src', 'a.js'), '// v2 src\n');
fs.writeFileSync(path.join(PKG2, 'public', 'index.html'), '<!-- v2 -->\n');
fs.writeFileSync(path.join(PKG2, 'deploy', 'x.bat'), 'echo v2\r\n');
const ZIP2 = path.join(ROOT, '管理系统_V2.0.0-M1-5.zip');
zipDir(PKG2, ZIP2);
// 坏包（没有 server.js）
const PKGBAD = path.join(ROOT, 'pkg-bad');
fs.mkdirSync(PKGBAD, { recursive: true });
fs.writeFileSync(path.join(PKGBAD, 'README.txt'), 'not a system package');
const ZIPBAD = path.join(ROOT, 'bad.zip');
zipDir(PKGBAD, ZIPBAD);

console.log('\n== 1. 一键更新（发布 v2） ==');
let r = runOp(['update', ZIP2]);
ok(r.status === 0, 'update 命令退出码 0');
ok(readV() === 'V2.0.0-M1-5', 'VERSION 已换成新版本 V2.0.0-M1-5');
ok(String(fs.readFileSync(path.join(APP, 'server.js'), 'utf8')).includes('v2'), 'server.js 已换成新版本内容');
ok(String(fs.readFileSync(path.join(APP, 'src', 'a.js'), 'utf8')).includes('v2'), 'src 内容已替换');
ok(fs.readdirSync(HISTORY).filter(f => f.includes('M1-4.7')).length === 1, '老版本已压缩归档进 history（文件名含 M1-4.7）');
ok(String(fs.readFileSync(path.join(ROOT, 'data', 'factory.db'), 'utf8')).includes('重要订单数据'), '数据目录分毫未动');
ok(!fs.existsSync(path.join(APP, '.update-tmp')), '临时解压目录已清理');

console.log('\n== 2. 防呆：坏包 / 缺参 ==');
r = runOp(['update', ZIPBAD]);
ok(r.status !== 0, '没有 server.js 的包被拒绝（退出码非 0）');
ok(readV() === 'V2.0.0-M1-5', '拒绝后当前版本未变');
ok(fs.readdirSync(HISTORY).length === 1, '拒绝后 history 未新增（校验发生在归档之前）');
r = runOp(['update', path.join(ROOT, '不存在.zip')]);
ok(r.status !== 0, 'zip 路径不存在时明确报错退出');

console.log('\n== 3. 一键回滚（回 v1） ==');
r = runOp(['rollback']);
ok(r.status === 0, 'rollback（不带参数=最近归档）退出码 0');
ok(readV() === 'V2.0.0-M1-4.7', '版本已回滚为 V2.0.0-M1-4.7');
ok(String(fs.readFileSync(path.join(APP, 'server.js'), 'utf8')).includes('v1'), 'server.js 已恢复为老版本内容');
ok(fs.readdirSync(HISTORY).length === 2, '回滚前当前版本自动备份进 history（共 2 个归档）');
ok(String(fs.readFileSync(path.join(ROOT, 'data', 'factory.db'), 'utf8')).includes('重要订单数据'), '回滚全程数据目录分毫未动');

console.log('\n== 4. 按名字回滚指定版本 ==');
const backupName = fs.readdirSync(HISTORY).find(f => f.includes('回滚前'));
ok(!!backupName, '回滚前备份文件名带「回滚前」标记，可识别');
r = runOp(['rollback', backupName]);
ok(r.status === 0, 'rollback <zip文件名> 退出码 0');
ok(readV() === 'V2.0.0-M1-5', '按名字回滚成功（回到 V2.0.0-M1-5）');
r = runOp(['list']);
ok(r.status === 0 && String(r.stdout).includes(readV()), 'list 列出历史版本并显示当前版本');

console.log('\n== 5. 打包发布脚本（M1-51 起为自动流水线：版本号自动递增，不存在「同版本重复打包」场景） ==');
r = runRelease();
ok(r.status === 0, '打包发布.js 退出码 0');
const vAuto1 = readV();
ok(vAuto1 !== 'V2.0.0-M1-5' && /^V\d+\.\d+\.\d+-M1-\d+$/.test(vAuto1), '版本号自动推算递增（' + vAuto1 + '，不等于沙箱起始版本）');
const relZip = path.join(RELEASE_OUT, '管理系统_' + vAuto1 + '.zip');
ok(fs.existsSync(relZip) && fs.statSync(relZip).size > 100, '发布包已生成且非空（管理系统_' + vAuto1 + '.zip）');
ok(String(r.stdout).includes('管理系统_' + vAuto1), '输出里带版本号信息');
r = runRelease();
const vAuto2 = readV();
ok(r.status === 0 && vAuto2 !== vAuto1, '再次打包 → 版本号继续自动递增（' + vAuto1 + ' → ' + vAuto2 + '），不会重复产出同版本');
ok(fs.existsSync(path.join(RELEASE_OUT, '管理系统_' + vAuto1 + '.zip')) &&
   fs.existsSync(path.join(RELEASE_OUT, '管理系统_' + vAuto2 + '.zip')), '两个版本包并存（新包不覆盖老包）');

console.log('\n== 清理与汇总 ==');
fs.rmSync(ROOT, { recursive: true, force: true });
console.log('--------------------------');
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条');
process.exit(fail ? 1 : 0);
