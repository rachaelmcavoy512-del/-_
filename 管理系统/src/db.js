/* 数据库层：node:sqlite 零依赖，全部建表 + 备份 */
'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let db = null;
let dataDir = '';
let backupDirReal = '';   // 实时备份目录（backup\realtime）

/* ---------------- 目录与连接 ---------------- */
function resolveDirs() {
  // 部署约定：DATA_DIR/FILES_DIR/BACKUP_DIR 由启动脚本设环境变量；开发时用项目内 ./data
  // M1-16 兜底修正：默认路径从 <程序>/data 改为 <程序上级>/data——生产布局 app/src → D:\工厂管理系统\data，
  // 开发布局 管理系统/src → 管理系统/data。防止任何启动入口漏设环境变量时连到 app\data 空库（数据目录分裂事故的根因之一）
  dataDir = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
  const filesDir = process.env.FILES_DIR || path.join(dataDir, '..', 'files');
  const backupDir = process.env.BACKUP_DIR || path.join(dataDir, '..', 'backup');
  for (const d of [dataDir, filesDir, backupDir]) fs.mkdirSync(d, { recursive: true });
  return { dataDir, filesDir, backupDir };
}

function dirs() { return resolveDirs(); }

function open() {
  const d = resolveDirs();
  backupDirReal = d.backupDir;
  const dbPath = path.join(d.dataDir, 'factory.db');
  const fresh = !fs.existsSync(dbPath);
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate();
  startRealtimeBackup();
  return { db, fresh, dbPath, ...d };
}

function get() { return db; }

/* ---------------- 实时备份（M1-16 / M1-88 降频 / M1-101 轻量化） ----------------
 * 写操作后 5 分钟防抖 + 每 30 分钟周期检查（仅当期间确有写操作才做，无写入不白做整库快照），
 * 用 wal_checkpoint(TRUNCATE) + 顺序文件复制生成在线快照（与每日备份同款，比 VACUUM INTO 整库重写轻得多，
 * 不再让「下载附件 / 打开详情」等轻请求卡十几秒），存 backup\realtime\factory-时间.db，
 * 保留最近 3 份。启动时不立即快照（避免重启叠加 IO 尖峰拖慢订单查询）；
 * 每日备份严格一天 1 份（重启不重复复制）、保留 14 天。
 * 恢复 = 停服务 → 把备份文件改名覆盖 data\factory.db → 重启。 */
let backupDebounce = null;
let dirtySinceBackup = false;
function touchRealtimeBackup() {
  if (!db) return;
  dirtySinceBackup = true;
  clearTimeout(backupDebounce);
  /* M1-102：防抖 30 秒 → 5 分钟，避开「定线 → 打开详情」连续操作窗口，防止整库快照撞在详情查询上 */
  backupDebounce = setTimeout(realtimeBackupNow, 5 * 60 * 1000);
}
function realtimeBackupNow(force) {
  if (!db) return null;
  if (!force && !dirtySinceBackup) return null;   /* M1-101 无写操作则跳过整库快照，省 IO */
  try {
    const dir = path.join(backupDirReal, 'realtime');
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    const dest = path.join(dir, 'factory-' + stamp + '.db');
    /* M1-102：VACUUM INTO 会重建整库页与索引（1GB 库占 IO 数十秒，致下载/详情卡十几秒），
       改为 checkpoint + 顺序复制（与每日备份同款已验证方案）；busy 则跳过本轮下轮再试 */
    const cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (cp && cp.busy) return null;
    fs.copyFileSync(path.join(dataDir, 'factory.db'), dest);
    dirtySinceBackup = false;
    pruneBackups(dir, 3);
    return dest;
  } catch (e) { return null; }   // 备份失败不影响服务（每日备份仍在）
}
function pruneBackups(dir, keep) {
  try {
    const files = fs.readdirSync(dir).filter(f => /^factory-\d{8}-\d{6}\.db$/.test(f)).sort().reverse();
    files.slice(keep).forEach(f => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { } });
  } catch (e) { }
}
function startRealtimeBackup() {
  /* M1-101：启动不立即快照；周期 30 分钟检查，仅 dirtySinceBackup 时做；最多留 3 份 */
  setInterval(() => realtimeBackupNow(), 30 * 60 * 1000);
}

/* ---------------- 表结构 ---------------- */
function migrate() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL,          -- scrypt: salt:hex
    display_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL,               -- admin|designer|workshop|packing|sales
    active INTEGER NOT NULL DEFAULT 1,
    must_change INTEGER NOT NULL DEFAULT 0,  -- 首次登录强制改密
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    last_seen TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL UNIQUE,        -- 导入=拆单单号；补单=BD-YYYYMMDD-NN
    source TEXT NOT NULL DEFAULT 'import',-- import|manual
    customer TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    designer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '已导入',-- 已导入|排版中|已出料单|车间生产|打包|已发货|已取消
    remark TEXT NOT NULL DEFAULT '',
    status_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    status_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    created_by TEXT NOT NULL DEFAULT '',
    parent_order_id INTEGER NOT NULL DEFAULT 0,  -- 补单关联的正单 id（0=无）
    cnc_cut INTEGER NOT NULL DEFAULT 0,          -- 雕刻机已开料（整单人工打勾，需密码）
    cnc_cut_at TEXT NOT NULL DEFAULT '',
    cnc_cut_by TEXT NOT NULL DEFAULT '',
    saw_done INTEGER NOT NULL DEFAULT 0,         -- 电子锯指定完成（整单人工打勾，需独立密码）
    saw_done_at TEXT NOT NULL DEFAULT '',
    saw_done_by TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',           -- M1-73 交期 YYYY-MM-DD（空=未设）
    mat_ready TEXT NOT NULL DEFAULT '',          -- M1-73 材质大板到位覆盖 JSON（{"混油":{"ready":1,"at":""}}，空=默认规则）
    lock_trace TEXT NOT NULL DEFAULT '',         -- M1-73 锁定/解锁/SAW导出留痕 JSON 数组（最近30条）
    saw_ver INTEGER NOT NULL DEFAULT 0           -- M1-73 SAW 包累计导出次数
  );
  CREATE TABLE IF NOT EXISTS order_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'checklist', -- checklist|saw|label|pdf|quote|other
    orig_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    uploaded_by TEXT NOT NULL DEFAULT '',
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    pid TEXT NOT NULL DEFAULT '',         -- 全局板号（补单建单时系统分配）
    name TEXT NOT NULL,
    L INTEGER NOT NULL, W INTEGER NOT NULL, T TEXT NOT NULL DEFAULT '18',
    qty INTEGER NOT NULL DEFAULT 1,
    material TEXT NOT NULL DEFAULT '', grain TEXT NOT NULL DEFAULT '',
    edge TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', grain_group TEXT NOT NULL DEFAULT '',
    order_name TEXT NOT NULL DEFAULT '',   -- 项目地址（补单标签「地址」行，可编辑）
    module TEXT NOT NULL DEFAULT '',       -- 房间（标签「区域」）
    cabinet TEXT NOT NULL DEFAULT '',      -- 柜体
    color TEXT NOT NULL DEFAULT '',        -- 颜色（标签「颜色」）
    barcode TEXT NOT NULL DEFAULT '',      -- 板件条码（正单带入保持一致 / 手工新生成）
    product_no TEXT NOT NULL DEFAULT '',   -- 板号（原始 CSV「板号」）
    special TEXT NOT NULL DEFAULT '',      -- 异形
    door TEXT NOT NULL DEFAULT '',         -- 门板
    special_process TEXT NOT NULL DEFAULT '', -- 特殊工艺
    raw_json TEXT NOT NULL DEFAULT '',     -- 完整原始 32 列行 JSON（全字段编辑 + csv-src 回写单一数据源）
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    json TEXT NOT NULL,                    -- 排版项目全量 state
    version INTEGER NOT NULL DEFAULT 1,
    saved_by TEXT NOT NULL DEFAULT '',
    saved_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS exports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                    -- saw|labels|pdf|zip|quote
    file_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS sheet_specs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    L INTEGER NOT NULL, W INTEGER NOT NULL,
    material TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS remnants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,             -- 余料编号 YL-YYYYMMDD-NN
    L INTEGER NOT NULL, W INTEGER NOT NULL,
    material TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
    from_order TEXT NOT NULL DEFAULT '',   -- 来源订单号
    location TEXT NOT NULL DEFAULT '',     -- 存放位置（料架A3 等）
    status TEXT NOT NULL DEFAULT '在库',   -- 在库|排版中|已用|用完
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS pack_panels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    pid TEXT NOT NULL DEFAULT '',          -- 清单行标识（与排版导入一致）
    panel_no TEXT NOT NULL DEFAULT '',     -- 产品板号（展示/找板用）
    name TEXT NOT NULL,
    cabinet TEXT NOT NULL DEFAULT '',      -- 单元柜名称
    module TEXT NOT NULL DEFAULT '',       -- 模块名称（标签"区域"行）
    area TEXT NOT NULL DEFAULT '',         -- 区域（捆包标签表格列，取 module||cabinet）
    L INTEGER NOT NULL, W INTEGER NOT NULL, T TEXT NOT NULL DEFAULT '18',
    qty INTEGER NOT NULL DEFAULT 1,
    material TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
    barcode TEXT NOT NULL DEFAULT '', qrcode TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',         -- 板件备注（对纹N 圆圈来源）
    finish_l INTEGER NOT NULL DEFAULT 0, finish_w INTEGER NOT NULL DEFAULT 0,  -- 完工尺寸
    edge TEXT NOT NULL DEFAULT '[]',       -- 封边工艺 [前,后,左,右]
    grain TEXT NOT NULL DEFAULT '',        -- 纹理（横纹/竖纹）
    grain_group TEXT NOT NULL DEFAULT '',  -- 对纹组（对纹N）
    special INTEGER NOT NULL DEFAULT 0,    -- 异形件
    src_json TEXT NOT NULL DEFAULT '',     -- 清单行完整 JSON（板件标签与排版逐像素一致的数据源）
    packed_qty INTEGER NOT NULL DEFAULT 0, -- 已打包件数
    status TEXT NOT NULL DEFAULT '待打包', -- 待打包|已打包（packed_qty>=qty 自动转）
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS pack_meta (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    order_name_src TEXT NOT NULL DEFAULT '',   -- 清单头部的订单名（标签/标题用，如 26-11409宁海至臻府）
    designer TEXT NOT NULL DEFAULT '',         -- 设计师（清单 D8）
    hardware_status TEXT NOT NULL DEFAULT '五金未完成',  -- 五金未完成|五金打包完成
    packing_remark TEXT NOT NULL DEFAULT '',   -- 打包备注
    locked INTEGER NOT NULL DEFAULT 0,         -- 1=板件打包完成自动锁定（防修改）
    manual_unlock INTEGER NOT NULL DEFAULT 0   -- 曾手动解锁（防止重复自动锁）
  );
  CREATE TABLE IF NOT EXISTS pack_bundles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    bundle_no INTEGER NOT NULL,            -- 捆号（订单内 1 递增）
    panels_json TEXT NOT NULL DEFAULT '[]',-- [{panelId,name,L,W,T,qtyIn,cabinet,barcode,pid}]
    L REAL NOT NULL DEFAULT 0, W REAL NOT NULL DEFAULT 0, H REAL NOT NULL DEFAULT 0,
    cb_L REAL NOT NULL DEFAULT 0, cb_W REAL NOT NULL DEFAULT 0,  -- 纸皮尺寸
    packer TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS tools (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL DEFAULT '0',
    entry TEXT NOT NULL DEFAULT '',        -- 入口（py/命令/目录）
    remark TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  );
  `);

  // 老库升级：pack_panels 补列（Phase2 v2 标签全字段），已存在则跳过
  const packCols = [
    ['module', "TEXT NOT NULL DEFAULT ''"],
    ['area', "TEXT NOT NULL DEFAULT ''"],
    ['finish_l', 'INTEGER NOT NULL DEFAULT 0'],
    ['finish_w', 'INTEGER NOT NULL DEFAULT 0'],
    ['edge', "TEXT NOT NULL DEFAULT '[]'"],
    ['grain', "TEXT NOT NULL DEFAULT ''"],
    ['grain_group', "TEXT NOT NULL DEFAULT ''"],
    ['special', 'INTEGER NOT NULL DEFAULT 0'],
    ['src_json', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, def] of packCols) {
    try { db.exec('ALTER TABLE pack_panels ADD COLUMN ' + col + ' ' + def + ';'); } catch (e) { /* 列已存在 */ }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS pack_meta (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    order_name_src TEXT NOT NULL DEFAULT '',
    designer TEXT NOT NULL DEFAULT '',
    hardware_status TEXT NOT NULL DEFAULT '五金未完成',
    packing_remark TEXT NOT NULL DEFAULT '',
    locked INTEGER NOT NULL DEFAULT 0,
    manual_unlock INTEGER NOT NULL DEFAULT 0,
    checklist_file_id INTEGER NOT NULL DEFAULT 0   -- M1-75：打包板件对应的清单附件版本（进打包前检测清单是否更新）
  );`);
  // 老库升级：pack_meta 补 checklist_file_id（已存在则跳过）
  try { db.exec('ALTER TABLE pack_meta ADD COLUMN checklist_file_id INTEGER NOT NULL DEFAULT 0;'); } catch (e) { /* 列已存在 */ }

  // 老库升级：orders 补 cut_stats（M1-13 开料进度统计：保存排版项目时服务端算好存进来，订单列表直接显示不用逐单解析项目JSON）
  try { db.exec("ALTER TABLE orders ADD COLUMN cut_stats TEXT NOT NULL DEFAULT '';"); } catch (e) { /* 列已存在 */ }
  // 老库升级：users 补 modules（M1-14 账号模块权限：逗号分隔模块key，空=按角色默认）
  try { db.exec("ALTER TABLE users ADD COLUMN modules TEXT NOT NULL DEFAULT '';"); } catch (e) { /* 列已存在 */ }
  // 老库升级：orders 补 area_stats（M1-24 材质×去向面积统计，方案A：导入时前端算好存库，订单列表直显总面积、详情页可一键重算）
  try { db.exec("ALTER TABLE orders ADD COLUMN area_stats TEXT NOT NULL DEFAULT '';"); } catch (e) { /* 列已存在 */ }
  // 老库升级：sheet_specs 补 is_default（M1-49 规格库默认规格：勾选后新组/重新导入/重置默认自动套用，按材质匹配）
  try { db.exec("ALTER TABLE sheet_specs ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;"); } catch (e) { /* 列已存在 */ }
  // 老库升级：orders 补 parent_order_id（补单关联正单，便于从正单挑板件导入）
  try { db.exec("ALTER TABLE orders ADD COLUMN parent_order_id INTEGER NOT NULL DEFAULT 0;"); } catch (e) { /* 列已存在 */ }
  // 老库升级：orders 补 cnc_cut_*（M1-61 雕刻机开料人工打勾，需密码）
  for (const [col, def] of [['cnc_cut', 'INTEGER NOT NULL DEFAULT 0'], ['cnc_cut_at', "TEXT NOT NULL DEFAULT ''"], ['cnc_cut_by', "TEXT NOT NULL DEFAULT ''"]]) {
    try { db.exec('ALTER TABLE orders ADD COLUMN ' + col + ' ' + def + ';'); } catch (e) { /* 列已存在 */ }
  }
  // 老库升级：orders 补 saw_done_*（M1-63 电子锯指定完成，独立密码防误点）
  for (const [col, def] of [['saw_done', 'INTEGER NOT NULL DEFAULT 0'], ['saw_done_at', "TEXT NOT NULL DEFAULT ''"], ['saw_done_by', "TEXT NOT NULL DEFAULT ''"]]) {
    try { db.exec('ALTER TABLE orders ADD COLUMN ' + col + ' ' + def + ';'); } catch (e) { /* 列已存在 */ }
  }
  // 老库升级：orders 补 M1-73 排产字段（交期 / 材质大板到位 / 锁定解锁留痕 / SAW 导出次数）
  for (const [col, def] of [['due_date', "TEXT NOT NULL DEFAULT ''"], ['mat_ready', "TEXT NOT NULL DEFAULT ''"],
    ['lock_trace', "TEXT NOT NULL DEFAULT ''"], ['saw_ver', 'INTEGER NOT NULL DEFAULT 0']]) {
    try { db.exec('ALTER TABLE orders ADD COLUMN ' + col + ' ' + def + ';'); } catch (e) { /* 列已存在 */ }
  }
  // 老库升级：order_items 补全字段列（M1-59：补单全字段编辑 / 标签地址·颜色·区域 / 条码一致）
  const itemCols = [
    ['order_name', "TEXT NOT NULL DEFAULT ''"], ['module', "TEXT NOT NULL DEFAULT ''"],
    ['cabinet', "TEXT NOT NULL DEFAULT ''"], ['color', "TEXT NOT NULL DEFAULT ''"],
    ['barcode', "TEXT NOT NULL DEFAULT ''"], ['product_no', "TEXT NOT NULL DEFAULT ''"],
    ['special', "TEXT NOT NULL DEFAULT ''"], ['door', "TEXT NOT NULL DEFAULT ''"],
    ['special_process', "TEXT NOT NULL DEFAULT ''"], ['raw_json', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, def] of itemCols) {
    try { db.exec('ALTER TABLE order_items ADD COLUMN ' + col + ' ' + def + ';'); } catch (e) { /* 列已存在 */ }
  }

  // 首次初始化：默认管理员 + 默认大板规格库
  const u = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (u.n === 0) {
    const { hashPassword } = require('./auth-util');
    const h = hashPassword('admin888');
    db.prepare('INSERT INTO users (username, pass_hash, display_name, role, must_change) VALUES (?,?,?,?,1)')
      .run('admin', h, '管理员', 'admin');
    addAudit(null, 'system', 'init', '初始化默认管理员 admin');
  }
  const s = db.prepare('SELECT COUNT(*) AS n FROM sheet_specs').get();
  if (s.n === 0) {
    const ins = db.prepare('INSERT INTO sheet_specs (name, L, W) VALUES (?,?,?)');
    ins.run('2440×1220', 2440, 1220);
    ins.run('2440×1830', 2440, 1830);
    ins.run('2440×1520', 2440, 1520);
    ins.run('2800×2070', 2800, 2070);
    ins.run('4650×1220', 4650, 1220);
  }
}

/* ---------------- 审计 ---------------- */
function addAudit(userId, username, action, detail, ip) {
  db.prepare('INSERT INTO audit_log (user_id, username, action, detail, ip) VALUES (?,?,?,?,?)')
    .run(userId || null, username || '', action, detail || '', ip || '');
}

/* ---------------- 备份（严格每日一次，保留14天） ---------------- */
let lastBackupDate = '';
function backupNow(reason) {
  const d = resolveDirs();
  const date = new Date();
  const stamp = date.toISOString().slice(0, 10);
  const dir = path.join(d.backupDir, stamp);
  fs.mkdirSync(dir, { recursive: true });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const src = path.join(d.dataDir, 'factory.db');
  const dst = path.join(dir, 'factory-' + stamp + '-' + Date.now() + '.db');
  fs.copyFileSync(src, dst);
  lastBackupDate = stamp;
  // M1-101 保留 14 天（原 30 天 × 重启重复复制占空间过大）
  const cutoff = Date.now() - 14 * 86400 * 1000;
  for (const name of fs.readdirSync(d.backupDir)) {
    const p = path.join(d.backupDir, name);
    try {
      const st = fs.statSync(p);
      if (st.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(name)) {
        const dirDate = new Date(name + 'T00:00:00').getTime();
        if (dirDate < cutoff) fs.rmSync(p, { recursive: true, force: true });
      }
    } catch (e) { /* 忽略单个失败 */ }
  }
  return dst;
}
function ensureDailyBackup() {
  const d = resolveDirs();
  const today = new Date().toISOString().slice(0, 10);
  if (today === lastBackupDate) return;
  /* M1-101 磁盘去重：当天目录已有 factory-日期-*.db 即视为已备份，
     服务重启不再重复整库复制（根因：lastBackupDate 原仅存内存，重启归零） */
  try {
    const dir = path.join(d.backupDir, today);
    if (fs.existsSync(dir) && fs.readdirSync(dir).some(f => /^factory-\d{4}-\d{2}-\d{2}-\d+\.db$/.test(f))) {
      lastBackupDate = today;
      return;
    }
  } catch (e) { }
  try { backupNow('daily'); } catch (e) { console.error('[备份失败]', e.message); }
}
function startBackupTimer() {
  ensureDailyBackup();
  setInterval(ensureDailyBackup, 30 * 60 * 1000); // 每30分钟检查一次日期
}

module.exports = { open, get, dirs, addAudit, backupNow, ensureDailyBackup, startBackupTimer, touchRealtimeBackup, realtimeBackupNow };
