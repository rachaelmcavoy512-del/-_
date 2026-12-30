/* ============================================================
 * 清理旧版本附件（不动业务数据）
 * 用途：订单详情「清单 / 附件」里同类型文件多次上传后留下旧版本，
 *       本工具只清理 order_files 表中每个订单每种类型的「非最新」记录，
 *       并把对应物理文件移到 backup/old_files/ 留底（不直接删）。
 *
 * 绝对不碰：orders / projects / order_items / remnants / pack_* / settings 等任何业务表；
 *           每个 (order_id, kind) 的最新一条（排版当前用的 ⭐ 那份）永远保留；
 *           csv-src（AI 工具原始清单）/ quote / saw 等类型一律不动。
 *
 * 用法：
 *   1) 只读预览（默认，不写任何数据）：
 *      node "D:\工厂管理系统\清理旧版附件.js"
 *   2) 按老规则先让最新版恢复带地址文件名（订单管理→⚙️ 定产线→✅ 确认定线）
 *   3) 停掉系统服务，再执行清理（需显式二次确认）：
 *      set CONFIRM_CLEAN=YES && node "D:\工厂管理系统\清理旧版附件.js" --apply
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_CLEAN === 'YES';
const argDir = process.argv.slice(2).find(a => !a.startsWith('-') && path.isAbsolute(a));
const DATA_DIR = argDir || process.env.DATA_DIR || (fs.existsSync('D:\\工厂管理系统\\data') ? 'D:\\工厂管理系统\\data' : path.join(__dirname, '..', '管理系统', 'data'));
const ROOT = path.dirname(DATA_DIR);
const FILES_DIR = process.env.FILES_DIR || path.join(ROOT, 'files');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(ROOT, 'backup');
const DB_PATH = path.join(DATA_DIR, 'factory.db');
const KINDS = ['checklist', 'cnc-csv'];   // 只管这两类会随定线/回写反复升版的附件

if (!fs.existsSync(DB_PATH)) { console.error('找不到数据库：' + DB_PATH); process.exit(1); }
const db = new DatabaseSync(DB_PATH);

/* 只读：每个订单每种类型保留 id 最大的最新一条，其余为旧版 */
const all = db.prepare("SELECT id, order_id, kind, orig_name, stored_name, size, version, uploaded_at FROM order_files WHERE kind IN ('checklist','cnc-csv') ORDER BY order_id, kind, id").all();
const keepIds = new Set();
const latest = {};
for (const r of all) {
  const k = r.order_id + '|' + r.kind;
  if (!latest[k] || r.id > latest[k].id) latest[k] = r;
}
for (const k in latest) keepIds.add(latest[k].id);
const old = all.filter(r => !keepIds.has(r.id));
const bytes = old.reduce((s, r) => s + (Number(r.size) || 0), 0);

console.log('数据库：' + DB_PATH);
console.log('附件目录：' + FILES_DIR);
console.log('扫描范围：checklist / cnc-csv 共 ' + all.length + ' 条，保留最新 ' + keepIds.size + ' 条，可清理旧版 ' + old.length + ' 条（约 ' + (bytes / 1048576).toFixed(2) + ' MB）');
console.log('业务表（orders/projects/order_items/remnants/pack_*）一律不触碰。');
if (!old.length) { console.log('没有旧版附件可清理。'); db.close(); process.exit(0); }

console.log('\n--- 将清理的旧版附件清单（前 30 条）---');
for (const r of old.slice(0, 30)) console.log('  #' + r.id + ' 订单' + r.order_id + ' [' + r.kind + ' v' + r.version + '] ' + r.orig_name + '  (' + r.uploaded_at + ')');
if (old.length > 30) console.log('  … 另有 ' + (old.length - 30) + ' 条');

if (!APPLY) {
  console.log('\n【只读模式】未做任何改动。确认清单无误后：停服务 → set CONFIRM_CLEAN=YES && node 本脚本 --apply');
  db.close();
  process.exit(0);
}
if (!CONFIRMED) {
  console.error('\n拒绝执行：必须显式设置 CONFIRM_CLEAN=YES 才允许清理（防止误操作）。');
  db.close();
  process.exit(1);
}

/* 执行前核验业务表行数快照 */
const tables = ['orders', 'projects', 'order_items', 'remnants', 'pack_bundles', 'pack_panels'];
const countOf = t => { try { return db.prepare('SELECT count(*) n FROM "' + t + '"').get().n; } catch (e) { return -1; } };
const before = {}; for (const t of tables) before[t] = countOf(t);

/* 1) 备份主库到 backup/manual-clean-时间戳.db（单文件复制，不动原库） */
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupDb = path.join(BACKUP_DIR, 'manual-clean-' + stamp + '.db');
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.copyFileSync(DB_PATH, backupDb);
console.log('\n[1/3] 已备份主库：' + backupDb);

/* 2) 物理文件移到 backup/old_files/时间戳/（可随时还原，不直接删） */
const moveDir = path.join(BACKUP_DIR, 'old_files', stamp);
let moved = 0;
for (const r of old) {
  const src = path.join(FILES_DIR, 'o' + r.order_id, r.stored_name);
  if (fs.existsSync(src)) {
    fs.mkdirSync(moveDir, { recursive: true });
    const dst = path.join(moveDir, 'o' + r.order_id + '_' + r.stored_name);
    fs.renameSync(src, dst);
    moved++;
  }
}
console.log('[2/3] 已移走旧附件物理文件 ' + moved + ' 个 → ' + moveDir);

/* 3) 只删 order_files 中的旧版记录 */
const del = db.prepare('DELETE FROM order_files WHERE id = ?');
let n = 0;
const tx = db.transaction(() => { for (const r of old) { del.run(r.id); n++; } });
tx();
console.log('[3/3] 已删除 order_files 旧版记录 ' + n + ' 条');

/* 核验业务表行数一字未变 */
let okAll = true;
for (const t of tables) {
  if (before[t] < 0) continue;
  const after = countOf(t);
  if (after !== before[t]) { console.error('  ✗ 异常：' + t + ' ' + before[t] + ' → ' + after); okAll = false; }
}
console.log(okAll ? '✅ 业务表行数核验通过，原数据零变化。' : '✗ 业务表行数异常，请立即用备份库恢复！');
db.close();
