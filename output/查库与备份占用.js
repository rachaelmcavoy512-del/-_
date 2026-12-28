/* ============================================================
 * 只读检查工具：查看 factory.db 各表大小 + 备份目录占用
 * 用法：node 查库与备份占用.js [系统根目录]
 *   默认根目录 D:\工厂管理系统（服务器）；可传本机目录作参数
 * 只读：不修改、不删除、不覆盖任何文件
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = process.argv[2] || 'D:\\工厂管理系统';
const fmtMB = n => (n / 1048576).toFixed(1).padStart(9) + ' MB';
const dirSize = dir => {
  let total = 0, count = 0;
  if (!fs.existsSync(dir)) return { total: 0, count: 0 };
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) { const s = dirSize(p); total += s.total; count += s.count; }
    else { total += st.size; count++; }
  }
  return { total, count };
};

console.log('=== 工厂管理系统 · 数据库与备份占用（只读） ===');
console.log('系统根目录：' + ROOT);
const dataDir = path.join(ROOT, 'data');
const dbPath = path.join(dataDir, 'factory.db');
if (!fs.existsSync(dbPath)) { console.log('找不到 ' + dbPath); process.exit(1); }

for (const f of ['factory.db', 'factory.db-wal', 'factory.db-shm']) {
  const p = path.join(dataDir, f);
  if (fs.existsSync(p)) console.log('  ' + f.padEnd(16) + fmtMB(fs.statSync(p).size));
}
console.log('\n--- 数据库各表占用（按大小降序）---');
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare("SELECT name, SUM(pgsize) AS sz FROM dbstat WHERE name NOT LIKE 'sqlite_%' GROUP BY name ORDER BY sz DESC").all();
let sum = 0;
for (const r of rows) { sum += r.sz; console.log('  ' + fmtMB(r.sz) + '  ' + r.name); }
console.log('  ' + fmtMB(sum) + '  合计（表数据，含空闲页）');
try {
  const fr = db.prepare('PRAGMA freelist_count').get();
  const pg = db.prepare('PRAGMA page_size').get();
  console.log('  空闲页：' + fr.freelist_count + ' 页 ≈ ' + (fr.freelist_count * pg.page_size / 1048576).toFixed(1) + ' MB（VACUUM 可回收）');
} catch (e) { }
db.close();

const backupDir = path.join(ROOT, 'backup');
console.log('\n--- 备份目录 ---');
const rt = path.join(backupDir, 'realtime');
if (fs.existsSync(rt)) {
  const files = fs.readdirSync(rt).filter(f => /^factory-\d{8}-\d{6}\.db$/.test(f)).sort();
  const sz = files.reduce((a, f) => a + fs.statSync(path.join(rt, f)).size, 0);
  console.log('  realtime 实时快照：' + files.length + ' 份，合计 ' + fmtMB(sz));
  if (files.length) console.log('    最早：' + files[0] + '　最新：' + files[files.length - 1]);
}
if (fs.existsSync(backupDir)) {
  const dirs = fs.readdirSync(backupDir).filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f)).sort();
  let all = 0;
  for (const d of dirs) { const s = dirSize(path.join(backupDir, d)); all += s.total; }
  console.log('  日期每日备份：' + dirs.length + ' 天，合计 ' + fmtMB(all));
  if (dirs.length) console.log('    最早：' + dirs[0] + '　最新：' + dirs[dirs.length - 1]);
}
const filesDir = path.join(ROOT, 'files');
const fsz = dirSize(filesDir);
console.log('\n--- 附件目录 files ---');
console.log('  ' + fsz.count + ' 个文件，合计 ' + fmtMB(fsz.total) + '（清单/SAW/标签等附件，不占 factory.db）');
console.log('\n提示：本工具完全只读。清理备份前请先确认最新一份快照日期正常，且只删 backup 下的旧文件，绝不碰 data 与 files。');
