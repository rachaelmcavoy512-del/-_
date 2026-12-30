/* ============================================================
 * test_m101_backup_light.js — 备份轻量化（实时3份/无写跳过/每日严格1份留14天）
 * 运行：node test/test_m101_backup_light.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const os = require('os');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

(async () => {
  console.log('=== 1. 源码级：轻量化策略 ===');
  const src = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  ok(src.includes('pruneBackups(dir, 3)') && src.includes('dirtySinceBackup = false;'), '实时快照保留 3 份，成功后清脏标记');
  ok(src.includes('if (!force && !dirtySinceBackup) return null;') && src.includes('setInterval(() => realtimeBackupNow(), 30 * 60 * 1000)'),
    '周期检查时无写操作直接跳过整库快照');
  ok(src.includes('14 * 86400 * 1000') && src.includes('fs.readdirSync(dir).some(f => /^factory-\\d{4}-\\d{2}-\\d{2}-\\d+\\.db$/.test(f))'),
    '每日备份保留 14 天且按当天目录文件去重（重启不重复）');

  console.log('=== 2. 临时库实测：重启不重复 + 无写不备份 + 最多留3份 ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m101-'));
  process.env.DATA_DIR = path.join(tmp, 'data');
  process.env.FILES_DIR = path.join(tmp, 'files');
  process.env.BACKUP_DIR = path.join(tmp, 'backup');
  try {
    const dbPath = process.env.DATA_DIR;
    const backup = process.env.BACKUP_DIR;
    const dbMod = require.resolve('../src/db.js');
    let DB = require(dbMod);
    DB.open();
    DB.get().prepare("INSERT INTO orders (order_no, customer, address, status) VALUES ('M101-1','测试','小区','已导入')").run();
    const colsBefore = DB.get().prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');

    const today = new Date().toISOString().slice(0, 10);
    DB.ensureDailyBackup();
    const dailyDir = path.join(backup, today);
    const firstFiles = fs.readdirSync(dailyDir).filter(f => /^factory-\d{4}-\d{2}-\d{2}-\d+\.db$/.test(f));
    ok(firstFiles.length === 1, '当天首次每日备份生成 1 份');

    /* 模拟服务重启：重新加载模块（内存 lastBackupDate 归零）后再检查 */
    delete require.cache[dbMod];
    DB = require(dbMod);
    DB.open();
    DB.ensureDailyBackup();
    const afterFiles = fs.readdirSync(dailyDir).filter(f => /^factory-\d{4}-\d{2}-\d{2}-\d+\.db$/.test(f));
    ok(afterFiles.length === 1 && afterFiles[0] === firstFiles[0],
      '重启后按磁盘去重，不再重复复制当天每日备份（仍是同一份）');

    const rtDir = path.join(backup, 'realtime');
    ok(DB.realtimeBackupNow() === null, '无写操作时周期检查不生成整库快照（省 IO）');

    /* 快照文件名精度到秒，间隔 1.1s 避免同秒覆盖 */
    for (let i = 0; i < 5; i++) { DB.realtimeBackupNow(true); await new Promise(r => setTimeout(r, 1100)); }
    const rtFiles = fs.readdirSync(rtDir).filter(f => /^factory-\d{8}-\d{6}\.db$/.test(f));
    ok(rtFiles.length === 3, '连续 5 次实时快照后自动裁剪，仅保留最新 3 份');

    const colsAfter = DB.get().prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    const row = DB.get().prepare("SELECT order_no FROM orders WHERE order_no='M101-1'").get();
    ok(colsBefore === colsAfter && row && row.order_no === 'M101-1',
      '业务表结构与订单数据零变化（只调整备份策略）');
    ok(!fs.existsSync(path.join(dbPath, 'factory.db')) === false, '主库 factory.db 原样存在');
  } finally {
    for (const k of ['DATA_DIR', 'FILES_DIR', 'BACKUP_DIR']) delete process.env[k];
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
