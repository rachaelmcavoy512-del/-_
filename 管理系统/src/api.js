/* API 路由：认证/用户/审计/订单/补单/文件/排版项目
 * 约定：全部 JSON（文件上传除外）；错误返回 {error:"..."}；登录用 HttpOnly cookie
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DB = require('./db');
const AU = require('./auth-util');

/* ---------------- 基础工具 ---------------- */
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req, limit) {
  limit = limit || 2 * 1024 * 1024; // 默认 2MB（JSON）
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let over = false;
    req.on('data', c => {
      if (over) return;   // M1-80：超限后丢弃剩余数据（req.resume 语义），连接正常走完，让 413 响应能写回浏览器
      size += c.length;
      if (size > limit) { over = true; const err = new Error('内容超过大小限制（上限 ' + Math.round(limit / 1024 / 1024) + 'MB）'); err.status = 413; reject(err); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch (e) { throw new Error('JSON 格式错误'); }
}
function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie || '';
  h.split(';').forEach(kv => {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  });
  return out;
}
function clientIp(req) {
  return (req.socket.remoteAddress || '').replace('::ffff:', '') || '';
}
function esc(s) { return String(s == null ? '' : s); }

/* ---------------- 会话 ---------------- */
const SESSION_DAYS = 7;
function getSession(req) {
  const token = parseCookies(req).fms_token;
  if (!token) return null;
  const db = DB.get();
  const row = db.prepare('SELECT s.*, u.username, u.display_name, u.role, u.active, u.must_change, u.modules FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
  if (!row) return null;
  if (row.expires_at < new Date().toISOString().slice(0, 19).replace('T', ' ')) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  if (!row.active) return null;
  db.prepare("UPDATE sessions SET last_seen = datetime('now','localtime') WHERE token = ?").run(token);
  return row;
}
function setSession(res, userId) {
  const db = DB.get();
  const token = AU.newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)').run(token, userId, expires);
  res.setHeader('Set-Cookie', 'fms_token=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + SESSION_DAYS * 86400);
  return token;
}
function clearSession(req, res) {
  const token = parseCookies(req).fms_token;
  if (token) DB.get().prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'fms_token=; Path=/; HttpOnly; Max-Age=0');
}
function userInfo(u) {
  return {
    id: u.user_id || u.id, username: u.username, display_name: u.display_name, role: u.role,
    roleName: AU.roleName(u.role), modules: AU.userModules(u), must_change: !!u.must_change,
    catalog: AU.MODULE_CATALOG, role_defaults: AU.ROLE_MODULES,   // 模块目录+角色默认：菜单与账号对话框动态渲染用（新模块自动出现）
  };
}

/* ---------------- 路由表 ---------------- */
const routes = [];
function route(method, pattern, opts, handler) {
  // pattern: /api/users/:id  → 正则
  const names = [];
  const rx = new RegExp('^' + pattern.replace(/:[a-zA-Z_]+/g, m => { names.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, rx, names, opts, handler });
}

/* ===== 认证 ===== */
function appVersion() {
  try { return fs.readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8').trim() || '未知'; }
  catch (e) { return '未知'; }
}
route('GET', '/api/health', { auth: false }, async (req, res) => {
  json(res, 200, { ok: true, time: new Date().toLocaleString('zh-CN'), version: appVersion(), dataDir: DB.dirs().dataDir });
});
route('POST', '/api/login', { auth: false }, async (req, res, p, body) => {
  const db = DB.get();
  const username = esc(body.username).trim();
  const password = String(body.password || '');
  if (!username || !password) return json(res, 400, { error: '请输入账号和密码' });
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!u || !AU.verifyPassword(password, u.pass_hash)) {
    DB.addAudit(u ? u.id : null, username, 'login-fail', '密码错误', clientIp(req));
    return json(res, 401, { error: '账号或密码不对' });
  }
  if (!u.active) return json(res, 403, { error: '账号已停用，请联系管理员' });
  setSession(res, u.id);
  DB.addAudit(u.id, u.username, 'login', '登录', clientIp(req));
  json(res, 200, { user: userInfo(u) });
});
route('POST', '/api/logout', { auth: false }, async (req, res) => {
  const s = getSession(req);
  if (s) DB.addAudit(s.user_id, s.username, 'logout', '退出');
  clearSession(req, res);
  json(res, 200, { ok: true });
});
route('GET', '/api/me', {}, async (req, res, p, body, sess) => json(res, 200, { user: userInfo(sess) }));
route('POST', '/api/me/password', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oldP = String(body.old || ''), newP = String(body.new || '');
  if (newP.length < 6) return json(res, 400, { error: '新密码至少 6 位' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
  if (!AU.verifyPassword(oldP, u.pass_hash)) return json(res, 400, { error: '原密码不对' });
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?').run(AU.hashPassword(newP), u.id);
  DB.addAudit(u.id, u.username, 'change-password', '修改自己的密码');
  json(res, 200, { ok: true });
});

/* ===== 用户管理（admin） ===== */
route('GET', '/api/users', { roles: ['admin'] }, async (req, res) => {
  const rows = DB.get().prepare('SELECT id, username, display_name, role, active, must_change, modules, created_at FROM users ORDER BY id').all();
  /* eff = 实际生效的可见模块（自定义勾选或角色默认），列表直接展示 */
  json(res, 200, { users: rows.map(r => Object.assign(r, { eff: AU.userModules(r) })) });
});
route('POST', '/api/users', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const username = esc(body.username).trim();
  const role = esc(body.role);
  if (!/^[a-zA-Z0-9_]{2,20}$/.test(username)) return json(res, 400, { error: '账号只能用 2-20 位字母/数字/下划线' });
  if (!AU.ROLES[role]) return json(res, 400, { error: '角色不合法' });
  if (String(body.password || '').length < 6) return json(res, 400, { error: '初始密码至少 6 位' });
  const modules = AU.normalizeModules(body.modules, role);
  try {
    db.prepare('INSERT INTO users (username, pass_hash, display_name, role, modules, must_change) VALUES (?,?,?,?,?,1)')
      .run(username, AU.hashPassword(String(body.password)), esc(body.display_name).trim() || username, role, modules);
  } catch (e) {
    return json(res, 400, { error: e.message.includes('UNIQUE') ? '账号已存在' : '创建失败' });
  }
  DB.addAudit(sess.user_id, sess.username, 'user-create', '创建账号 ' + username + '（' + AU.roleName(role) + (modules ? '；可见模块 ' + modules : '；按角色默认模块') + '）');
  json(res, 200, { ok: true });
});
route('PUT', '/api/users/:id', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const id = parseInt(p.id, 10);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return json(res, 404, { error: '账号不存在' });
  const sets = [];
  const args = [];
  if (body.display_name != null) { sets.push('display_name = ?'); args.push(esc(body.display_name).trim() || u.username); }
  if (body.role != null) {
    if (!AU.ROLES[body.role]) return json(res, 400, { error: '角色不合法' });
    if (u.id === sess.user_id && body.role !== 'admin') return json(res, 400, { error: '不能把自己从管理员降级' });
    sets.push('role = ?'); args.push(body.role);
    /* 改角色且未显式给模块勾选 → 清空旧勾选（回到按新角色默认；admin 恒全部），避免旧勾选在新角色下意外生效 */
    if (body.modules == null) { sets.push('modules = ?'); args.push(''); }
  }
  if (body.active != null) {
    if (u.id === sess.user_id && !body.active) return json(res, 400, { error: '不能停用自己' });
    sets.push('active = ?'); args.push(body.active ? 1 : 0);
    if (!body.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); // 停用即踢下线
  }
  if (body.modules != null) {
    /* 模块勾选（数组或逗号串）→ 白名单过滤后存库；admin 角色存空串（恒全部可见）。会话每次请求实时读库，改完刷新页面即生效 */
    const mods = AU.normalizeModules(body.modules, body.role != null ? body.role : u.role);
    sets.push('modules = ?'); args.push(mods);
  }
  if (body.password) {
    if (String(body.password).length < 6) return json(res, 400, { error: '新密码至少 6 位' });
    sets.push('pass_hash = ?', 'must_change = 1'); args.push(AU.hashPassword(String(body.password)));
  }
  if (!sets.length) return json(res, 400, { error: '没有要改的内容' });
  args.push(id);
  db.prepare('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?').run(...args);
  DB.addAudit(sess.user_id, sess.username, 'user-update', '修改账号 ' + u.username + '：' + sets.join('/'));
  json(res, 200, { ok: true });
});
route('DELETE', '/api/users/:id', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const id = parseInt(p.id, 10);
  if (id === sess.user_id) return json(res, 400, { error: '不能删除自己' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return json(res, 404, { error: '账号不存在' });
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  DB.addAudit(sess.user_id, sess.username, 'user-delete', '删除账号 ' + u.username);
  json(res, 200, { ok: true });
});

/* ===== 审计（admin） ===== */
route('GET', '/api/audit', { roles: ['admin'] }, async (req, res, p, body, sess, url) => {
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '200', 10), 1000);
  const rows = DB.get().prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  json(res, 200, { logs: rows });
});

/* ===== 大板规格库（M4 Phase1.5）：读=登录即可，写=admin/designer ===== */
const SPEC_COLS = ['name', 'L', 'W', 'material', 'color', 'enabled'];
route('GET', '/api/specs', {}, async (req, res) => {
  const rows = DB.get().prepare('SELECT * FROM sheet_specs ORDER BY L DESC, W DESC, id').all();
  json(res, 200, { specs: rows });
});
route('POST', '/api/specs', { roles: ['admin', 'designer'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const L = parseInt(body.L, 10), W = parseInt(body.W, 10);
  if (!(L > 0 && W > 0)) return json(res, 400, { error: '长宽必须是正整数（mm）' });
  const name = esc(body.name).trim() || (L + '×' + W);
  const info = db.prepare('INSERT INTO sheet_specs (name, L, W, material, color, is_default) VALUES (?,?,?,?,?,?)')
    .run(name, L, W, esc(body.material).trim(), esc(body.color).trim(), body.isDefault ? 1 : 0);
  DB.addAudit(sess.user_id, sess.username, 'spec-create', '新增大板规格 ' + name);
  json(res, 200, { spec: db.prepare('SELECT * FROM sheet_specs WHERE id = ?').get(info.lastInsertRowid) });
});
route('PUT', '/api/specs/:id', { roles: ['admin', 'designer'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const u = db.prepare('SELECT * FROM sheet_specs WHERE id = ?').get(p.id);
  if (!u) return json(res, 404, { error: '规格不存在' });
  const sets = [], args = [];
  if (body.name != null) { sets.push('name = ?'); args.push(esc(body.name).trim()); }
  if (body.L != null) { const v = parseInt(body.L, 10); if (!(v > 0)) return json(res, 400, { error: '长必须是正整数' }); sets.push('L = ?'); args.push(v); }
  if (body.W != null) { const v = parseInt(body.W, 10); if (!(v > 0)) return json(res, 400, { error: '宽必须是正整数' }); sets.push('W = ?'); args.push(v); }
  if (body.material != null) { sets.push('material = ?'); args.push(esc(body.material).trim()); }
  if (body.color != null) { sets.push('color = ?'); args.push(esc(body.color).trim()); }
  if (body.enabled != null) { sets.push('enabled = ?'); args.push(body.enabled ? 1 : 0); }
  if (body.isDefault != null) { sets.push('is_default = ?'); args.push(body.isDefault ? 1 : 0); }
  if (!sets.length) return json(res, 400, { error: '没有要修改的内容' });
  db.prepare('UPDATE sheet_specs SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, p.id);
  DB.addAudit(sess.user_id, sess.username, 'spec-update', '修改大板规格 #' + p.id);
  json(res, 200, { spec: db.prepare('SELECT * FROM sheet_specs WHERE id = ?').get(p.id) });
});
route('DELETE', '/api/specs/:id', { roles: ['admin', 'designer'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const u = db.prepare('SELECT * FROM sheet_specs WHERE id = ?').get(p.id);
  if (!u) return json(res, 404, { error: '规格不存在' });
  db.prepare('DELETE FROM sheet_specs WHERE id = ?').run(p.id);
  DB.addAudit(sess.user_id, sess.username, 'spec-delete', '删除大板规格 ' + u.name);
  json(res, 200, { ok: true });
});

/* ===== 大板余料库（M4 Phase1.5）：读=登录即可，写=admin/designer/workshop ===== */
const REMNANT_STATUSES = ['在库', '排版中', '已用', '用完'];
function remnantNoAuto(db) {
  const d = new Date();
  const ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const prefix = 'YL-' + ymd + '-';
  const rows = db.prepare("SELECT code FROM remnants WHERE code LIKE ?").all(prefix + '%');
  let max = 0;
  rows.forEach(r => { const m = r.code.slice(prefix.length).match(/^(\d+)/); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  return prefix + String(max + 1).padStart(3, '0');
}
route('GET', '/api/remnants', {}, async (req, res, p, body, sess, url) => {
  const q = url.searchParams;
  const where = []; const args = [];
  const status = q.get('status'); if (status) { where.push('status = ?'); args.push(status); }
  const kw = q.get('kw');
  if (kw) { where.push('(code LIKE ? OR material LIKE ? OR color LIKE ? OR from_order LIKE ? OR location LIKE ? OR note LIKE ?)'); args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
  const sql = 'SELECT * FROM remnants ' + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT 500';
  json(res, 200, { remnants: DB.get().prepare(sql).all(...args), statuses: REMNANT_STATUSES });
});
route('POST', '/api/remnants', { roles: ['admin', 'designer', 'workshop'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const items = Array.isArray(body.items) ? body.items : [body];   // 支持批量入库
  const made = [];
  for (const it of items) {
    const L = parseInt(it.L, 10), W = parseInt(it.W, 10);
    if (!(L > 0 && W > 0)) return json(res, 400, { error: '余料长宽必须是正整数（mm）' });
    const code = remnantNoAuto(db);
    const info = db.prepare('INSERT INTO remnants (code, L, W, material, color, from_order, location, note) VALUES (?,?,?,?,?,?,?,?)')
      .run(code, L, W, esc(it.material).trim(), esc(it.color).trim(), esc(it.from_order).trim(), esc(it.location).trim(), esc(it.note).trim());
    made.push(db.prepare('SELECT * FROM remnants WHERE id = ?').get(info.lastInsertRowid));
    DB.addAudit(sess.user_id, sess.username, 'remnant-in', '余料入库 ' + code + '（' + L + '×' + W + (it.from_order ? '，来源 ' + esc(it.from_order).trim() : '') + '）');
  }
  json(res, 200, { remnants: made });
});
route('PUT', '/api/remnants/:id', { roles: ['admin', 'designer', 'workshop'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const u = db.prepare('SELECT * FROM remnants WHERE id = ?').get(p.id);
  if (!u) return json(res, 404, { error: '余料不存在' });
  const sets = [], args = [];
  if (body.L != null) { const v = parseInt(body.L, 10); if (!(v > 0)) return json(res, 400, { error: '长必须是正整数' }); sets.push('L = ?'); args.push(v); }
  if (body.W != null) { const v = parseInt(body.W, 10); if (!(v > 0)) return json(res, 400, { error: '宽必须是正整数' }); sets.push('W = ?'); args.push(v); }
  if (body.material != null) { sets.push('material = ?'); args.push(esc(body.material).trim()); }
  if (body.color != null) { sets.push('color = ?'); args.push(esc(body.color).trim()); }
  if (body.location != null) { sets.push('location = ?'); args.push(esc(body.location).trim()); }
  if (body.note != null) { sets.push('note = ?'); args.push(esc(body.note).trim()); }
  if (body.status != null) {
    if (!REMNANT_STATUSES.includes(body.status)) return json(res, 400, { error: '状态不合法' });
    sets.push('status = ?'); args.push(body.status);
  }
  if (!sets.length) return json(res, 400, { error: '没有要修改的内容' });
  sets.push("updated_at = datetime('now','localtime')");
  db.prepare('UPDATE remnants SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, p.id);
  DB.addAudit(sess.user_id, sess.username, 'remnant-update', '修改余料 ' + u.code + (body.status ? ' → ' + body.status : ''));
  json(res, 200, { remnant: db.prepare('SELECT * FROM remnants WHERE id = ?').get(p.id) });
});

/* ===== 分拣打包（M5 Phase2）：数据进服务端，多电脑共享，不再按油漆/免漆拆分 ===== */
/* node:sqlite 没有 .transaction()（那是 better-sqlite3 的 API），手动 BEGIN/COMMIT */
function withTx(db, fn) {
  db.exec('BEGIN');
  try { fn(); db.exec('COMMIT'); }
  catch (e) { try { db.exec('ROLLBACK'); } catch (e2) { } throw e; }
}
function bundleCalc(panelsJson) {
  const arr = JSON.parse(panelsJson);
  const L = arr.reduce((m, p) => Math.max(m, Number(p.L) || 0), 0);
  const W = arr.reduce((m, p) => Math.max(m, Number(p.W) || 0), 0);
  const H = arr.reduce((s, p) => s + (Number(p.T) || 0) * (Number(p.qtyIn) || 1), 0);
  const r = v => Math.round(v * 10) / 10;
  return { L: r(L), W: r(W), H: r(H), cb_L: r(L + 2 * H), cb_W: r(W + 2 * H) };
}
function refreshPanelStatus(db, panelId) {
  const p = db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(panelId);
  if (!p) return;
  const st = p.packed_qty >= p.qty ? '已打包' : '待打包';
  if (st !== p.status) db.prepare('UPDATE pack_panels SET status = ? WHERE id = ?').run(st, panelId);
}
/* 打包订单总览：按材质分类（免漆/混油/木皮/其它）分别给打包进度 */
route('GET', '/api/pack/orders', {}, async (req, res) => {
  const db = DB.get();
  /* order_name_src = 清单订单名（打包导入清单时写入 pack_meta），列表显示用；address 兜底（导入建单时清单订单名存这里） */
  const orders = db.prepare("SELECT o.*, (SELECT order_name_src FROM pack_meta WHERE order_id = o.id) AS order_name_src FROM orders o ORDER BY o.id DESC LIMIT 500").all();
  const out = orders.map(o => {
    const panels = db.prepare('SELECT material, qty, packed_qty, status FROM pack_panels WHERE order_id = ?').all(o.id);
    const mats = new Set();
    let total = 0, packed = 0;
    const prog = { 混油: { total: 0, packed: 0 }, 木皮: { total: 0, packed: 0 }, 免漆: { total: 0, packed: 0 }, 其它: { total: 0, packed: 0 } };
    panels.forEach(p => {
      total += p.qty; packed += Math.min(p.packed_qty, p.qty);
      const m = String(p.material || '');
      const k = /免漆/.test(m) ? '免漆' : /混油/.test(m) ? '混油' : /木皮/.test(m) ? '木皮' : '其它';
      prog[k].total += p.qty;
      prog[k].packed += Math.min(p.packed_qty, p.qty);
      if (/木皮|混油/.test(m)) mats.add('油漆');
      else if (/免漆/.test(m)) mats.add('免漆');
    });
    const type = mats.size === 0 ? '' : (mats.size === 1 ? Array.from(mats)[0] : '混合');
    const bundles = db.prepare('SELECT COUNT(*) AS n FROM pack_bundles WHERE order_id = ?').get(o.id).n;
    const meta = db.prepare('SELECT hardware_status, locked, packing_remark FROM pack_meta WHERE order_id = ?').get(o.id) || {};
    return { id: o.id, order_no: o.order_no, customer: o.customer, address: o.address, order_name_src: o.order_name_src || '', status: o.status, type: type, panels_total: total, panels_packed: packed, prog: prog, bundle_count: bundles, has_panels: panels.length > 0, hardware_status: meta.hardware_status || '五金未完成', locked: meta.locked === 1, packing_remark: meta.packing_remark || '' };
  });
  json(res, 200, { orders: out });
});
/* 板件导入：items 来自前端 importer.js 解析的清单（与排版同一份文件）或补单板件明细 */
route('GET', '/api/orders/:id/panels', {}, async (req, res, p) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  const panels = db.prepare('SELECT * FROM pack_panels WHERE order_id = ? ORDER BY id').all(oid);
  const bundles = db.prepare('SELECT * FROM pack_bundles WHERE order_id = ? ORDER BY bundle_no').all(oid);
  const meta = packMetaGet(db, oid);
  json(res, 200, { panels: panels, bundles: bundles, meta: meta });
});
function packMetaGet(db, oid) {
  let m = db.prepare('SELECT * FROM pack_meta WHERE order_id = ?').get(oid);
  if (!m) {
    db.prepare('INSERT INTO pack_meta (order_id) VALUES (?)').run(oid);
    m = db.prepare('SELECT * FROM pack_meta WHERE order_id = ?').get(oid);
  }
  return m;
}
/* 锁定守卫：锁定后所有人都不能改打包数据（管理员也需先解锁，与老打包软件一致） */
function assertNotLocked(res, db, oid, sess) {
  const m = packMetaGet(db, oid);
  if (m.locked === 1) {
    json(res, 423, { error: '该订单板件已打包完成并锁定。管理员可在「打捆包装」页解锁后再修改' });
    return false;
  }
  return true;
}
/* 打包完成自动锁定 / 未完成自动解锁（manual_unlock 保护） */
function packAutoLock(db, oid) {
  const m = packMetaGet(db, oid);
  const pend = db.prepare("SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ? AND status != '已打包'").get(oid).n;
  if (pend === 0 && m.locked !== 1) {
    if (m.manual_unlock !== 1) db.prepare('UPDATE pack_meta SET locked = 1 WHERE order_id = ?').run(oid);
  } else if (pend > 0 && m.locked === 1) {
    db.prepare('UPDATE pack_meta SET locked = 0, manual_unlock = 0 WHERE order_id = ?').run(oid);
  }
}
/* 手工加一块板（板件管理页）· 仅管理员可改板件明细 */
route('POST', '/api/orders/:id/panels', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  if (!db.prepare('SELECT id FROM orders WHERE id = ?').get(oid)) return json(res, 404, { error: '订单不存在' });
  if (!assertNotLocked(res, db, oid, sess)) return;
  const name = esc(body.name || '').trim();
  if (!name) return json(res, 400, { error: '板件名称必填' });
  const L = Math.round(Number(body.L) || 0), W = Math.round(Number(body.W) || 0);
  if (L <= 0 || W <= 0) return json(res, 400, { error: '长宽必须大于 0' });
  // 手工板自动分配条码（保证扫码可用）：P+订单id+序号
  let barcode = esc(body.barcode || '').trim();
  if (!barcode) {
    const n = db.prepare('SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ?').get(oid).n + 1;
    barcode = 'M' + oid + '-' + String(n).padStart(3, '0');
  }
  const module = esc(body.module || body.cabinet || '');
  const info = db.prepare(`INSERT INTO pack_panels (order_id, pid, panel_no, name, cabinet, module, area, L, W, T, qty, material, color, barcode, qrcode, note, finish_l, finish_w, edge, grain, grain_group, src_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(oid, esc(body.pid || ''), esc(body.panel_no || ''), name, esc(body.cabinet || ''), module, esc(body.area || module),
      L, W, String(body.T || '18'), Math.max(1, Math.round(Number(body.qty) || 1)), esc(body.material || ''), esc(body.color || ''),
      barcode, esc(body.qrcode || barcode), esc(body.note || ''), Math.round(Number(body.finishL) || 0), Math.round(Number(body.finishW) || 0),
      JSON.stringify(Array.isArray(body.edge) ? body.edge : []), esc(body.grain || ''), esc(body.grainGroup || ''), '{}');
  DB.addAudit(sess.user_id, sess.username, 'pack-panel-add', '手工加板：' + name + '（订单 ' + oid + '）');
  json(res, 200, { panel: db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(info.lastInsertRowid) });
});
/* 改板 · 仅管理员可改板件明细 */
route('PUT', '/api/pack-panels/:id', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const panel = db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(parseInt(p.id, 10));
  if (!panel) return json(res, 404, { error: '板件不存在' });
  if (!assertNotLocked(res, db, panel.order_id, sess)) return;
  const F = ['pid', 'panel_no', 'name', 'cabinet', 'module', 'area', 'T', 'material', 'color', 'barcode', 'qrcode', 'note', 'grain', 'grain_group'];
  const sets = [], args = [];
  F.forEach(f => { if (body[f] != null) { sets.push(f + ' = ?'); args.push(esc(body[f])); } });
  ['L', 'W', 'qty', 'finish_l', 'finish_w'].forEach(f => { if (body[f] != null) { sets.push(f + ' = ?'); args.push(Math.round(Number(body[f]) || 0)); } });
  // 兼容驼峰：finishL/finishW
  if (body.finishL != null) { sets.push('finish_l = ?'); args.push(Math.round(Number(body.finishL) || 0)); }
  if (body.finishW != null) { sets.push('finish_w = ?'); args.push(Math.round(Number(body.finishW) || 0)); }
  if (body.edge != null) { sets.push('edge = ?'); args.push(JSON.stringify(Array.isArray(body.edge) ? body.edge : [])); }
  if (!sets.length) return json(res, 400, { error: '没有要修改的内容' });
  db.prepare('UPDATE pack_panels SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, panel.id);
  DB.addAudit(sess.user_id, sess.username, 'pack-panel-edit', '改板：' + (body.name || panel.name) + '（id ' + panel.id + '）');
  json(res, 200, { panel: db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(panel.id) });
});
/* 删板（有打包进度的板不允许删，避免账对不上）· 仅管理员 */
route('DELETE', '/api/pack-panels/:id', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const panel = db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(parseInt(p.id, 10));
  if (!panel) return json(res, 404, { error: '板件不存在' });
  if (!assertNotLocked(res, db, panel.order_id, sess)) return;
  if (panel.packed_qty > 0) return json(res, 400, { error: '「' + panel.name + '」已有打包记录（' + panel.packed_qty + ' 件），先删除相关捆包再删板' });
  db.prepare('DELETE FROM pack_panels WHERE id = ?').run(panel.id);
  DB.addAudit(sess.user_id, sess.username, 'pack-panel-del', '删板：' + panel.name + '（订单 ' + panel.order_id + '）');
  json(res, 200, { ok: true });
});
/* 打包元信息：五金状态 / 打包备注 / 解锁（锁定自动，解锁要管理员） */
route('PUT', '/api/pack/meta/:orderId', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oid = parseInt(p.orderId, 10);
  if (!db.prepare('SELECT id FROM orders WHERE id = ?').get(oid)) return json(res, 404, { error: '订单不存在' });
  packMetaGet(db, oid);
  const sets = [], args = [];
  if (body.hardware_status != null) { sets.push('hardware_status = ?'); args.push(body.hardware_status === '五金打包完成' ? '五金打包完成' : '五金未完成'); }
  if (body.packing_remark != null) { sets.push('packing_remark = ?'); args.push(esc(body.packing_remark)); }
  if (body.unlock === 1) {
    if (sess.role !== 'admin') return json(res, 403, { error: '解锁需要管理员账号' });
    sets.push('locked = 0', 'manual_unlock = 1');
  }
  if (body.relock === 1) { sets.push('locked = 1', 'manual_unlock = 0'); }
  if (!sets.length) return json(res, 400, { error: '没有要修改的内容' });
  db.prepare('UPDATE pack_meta SET ' + sets.join(', ') + ' WHERE order_id = ?').run(...args, oid);
  const m = packMetaGet(db, oid);
  DB.addAudit(sess.user_id, sess.username, 'pack-meta', '打包信息更新（订单 ' + oid + '）：' + sets.join('/'));
  json(res, 200, { meta: m });
});
/* M1-17 清单转换规则：存 settings 表 cv_ 前缀（整个规则 JSON 一条），admin 可改 */
route('GET', '/api/convert/settings', {}, async (req, res) => {
  const row = DB.get().prepare("SELECT value FROM settings WHERE key = 'cv_rules'").get();
  json(res, 200, { rules: row ? row.value : '' });
});
route('PUT', '/api/convert/settings', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const rules = typeof body.rules === 'string' ? body.rules : JSON.stringify(body.rules || {});
  if (rules.length > 200 * 1024) return json(res, 400, { error: '规则过大' });
  try { JSON.parse(rules); } catch (e) { return json(res, 400, { error: '规则不是合法 JSON' }); }
  db.prepare("INSERT INTO settings (key, value) VALUES ('cv_rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(rules);
  DB.addAudit(sess.user_id, sess.username, 'convert-settings', '清单转换规则更新');
  json(res, 200, { ok: true });
});

/* M1-57 清单转换覆盖保护密码：管理员在「⚙️ 系统设置」维护，scrypt 哈希存 settings，不明文落库。
   GET 对所有登录用户开放但只回 configured（不泄哈希），PUT 仅 admin。 */
route('GET', '/api/settings/overwrite-password', {}, async (req, res) => {
  const row = DB.get().prepare("SELECT value FROM settings WHERE key = 'cv_overwrite_pwd'").get();
  json(res, 200, { configured: !!(row && row.value) });
});
route('PUT', '/api/settings/overwrite-password', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const clear = body.clear === true || (typeof body.password === 'string' && body.password === '');
  if (clear) {
    db.prepare("DELETE FROM settings WHERE key = 'cv_overwrite_pwd'").run();
    DB.addAudit(sess.user_id, sess.username, 'overwrite-pwd-clear', '清除清单转换覆盖保护密码');
    return json(res, 200, { ok: true, configured: false });
  }
  const pwd = String(body.password || '');
  if (pwd.length < 6) return json(res, 400, { error: '覆盖密码至少 6 位' });
  if (pwd.length > 100) return json(res, 400, { error: '覆盖密码过长' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('cv_overwrite_pwd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(AU.hashPassword(pwd));
  DB.addAudit(sess.user_id, sess.username, 'overwrite-pwd-set', '设置/更新清单转换覆盖保护密码');
  json(res, 200, { ok: true, configured: true });
});
/* M1-61 雕刻机开料确认密码：管理员在「⚙️ 系统设置」维护，scrypt 哈希存 settings；
   所有人（含管理员）打勾/取消雕刻机已开料都必须输此密码，避免误勾导致开错料。 */
route('GET', '/api/settings/cnc-cut-password', {}, async (req, res) => {
  const row = DB.get().prepare("SELECT value FROM settings WHERE key = 'cnc_cut_pwd'").get();
  json(res, 200, { configured: !!(row && row.value) });
});
route('PUT', '/api/settings/cnc-cut-password', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const clear = body.clear === true || (typeof body.password === 'string' && body.password === '');
  if (clear) {
    db.prepare("DELETE FROM settings WHERE key = 'cnc_cut_pwd'").run();
    DB.addAudit(sess.user_id, sess.username, 'cnc-cut-pwd-clear', '清除雕刻机开料确认密码');
    return json(res, 200, { ok: true, configured: false });
  }
  const pwd = String(body.password || '');
  if (pwd.length < 6) return json(res, 400, { error: '雕刻机开料密码至少 6 位' });
  if (pwd.length > 100) return json(res, 400, { error: '雕刻机开料密码过长' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('cnc_cut_pwd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(AU.hashPassword(pwd));
  DB.addAudit(sess.user_id, sess.username, 'cnc-cut-pwd-set', '设置/更新雕刻机开料确认密码');
  json(res, 200, { ok: true, configured: true });
});
/* M1-62 允许在订单列表直接修改「设计师」的角色：管理员在「⚙️ 系统设置」勾选，存 settings；
   默认 admin + designer，以后要增减谁可改，管理员在页面上勾一勾即可，无需改代码。 */
const DESIGNER_EDIT_ROLES = ['admin', 'designer', 'sales', 'workshop', 'packing'];
function designerRoles(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'od_designer_roles'").get();
  let arr = null;
  try { arr = row ? JSON.parse(row.value) : null; } catch (e) { }
  if (!Array.isArray(arr) || !arr.length) return ['admin', 'designer'];
  return arr.filter(r => DESIGNER_EDIT_ROLES.includes(r));
}
route('GET', '/api/settings/designer-roles', {}, async (req, res) => {
  json(res, 200, { roles: designerRoles(DB.get()), all: DESIGNER_EDIT_ROLES });
});
route('PUT', '/api/settings/designer-roles', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const roles = Array.isArray(body.roles) ? body.roles.filter(r => DESIGNER_EDIT_ROLES.includes(r)) : [];
  if (!roles.length) return json(res, 400, { error: '至少保留一个可修改设计师的角色' });
  const clean = DESIGNER_EDIT_ROLES.filter(r => roles.includes(r));
  DB.get().prepare("INSERT INTO settings (key, value) VALUES ('od_designer_roles', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(clean));
  DB.addAudit(sess.user_id, sess.username, 'designer-roles-set', '允许修改设计师的角色设为：' + clean.join('、'));
  json(res, 200, { ok: true, roles: clean });
});
/* M1-63 电子锯指定完成密码：与雕刻机密码相互独立，防止同一界面误点对方按钮。
   管理员在「⚙️ 系统设置」维护，scrypt 哈希存 settings.saw_done_pwd，不明文落库。 */
route('GET', '/api/settings/saw-done-password', {}, async (req, res) => {
  const row = DB.get().prepare("SELECT value FROM settings WHERE key = 'saw_done_pwd'").get();
  json(res, 200, { configured: !!(row && row.value) });
});
route('PUT', '/api/settings/saw-done-password', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const clear = body.clear === true || (typeof body.password === 'string' && body.password === '');
  if (clear) {
    db.prepare("DELETE FROM settings WHERE key = 'saw_done_pwd'").run();
    DB.addAudit(sess.user_id, sess.username, 'saw-done-pwd-clear', '清除电子锯指定完成密码');
    return json(res, 200, { ok: true, configured: false });
  }
  const pwd = String(body.password || '');
  if (pwd.length < 6) return json(res, 400, { error: '电子锯完成密码至少 6 位' });
  if (pwd.length > 100) return json(res, 400, { error: '电子锯完成密码过长' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('saw_done_pwd', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(AU.hashPassword(pwd));
  DB.addAudit(sess.user_id, sess.username, 'saw-done-pwd-set', '设置/更新电子锯指定完成密码');
  json(res, 200, { ok: true, configured: true });
});

/* 打包设置：纸皮尺寸/每捆层数/捆包标签尺寸/语音播报模板（全局，存 settings 表 pk_ 前缀；voice_template 为字符串，其余数字） */const PACK_SETTING_DEFS = { cardboard_length: '2500', cardboard_width: '1200', max_layers: '3', bundle_label_w: '100', bundle_label_h: '100', voice_template: '{柜体}，{名称}' };
const PACK_SETTING_STR_KEYS = ['voice_template'];   // 字符串设置项（不走数字校验）
route('GET', '/api/pack/settings', {}, async (req, res) => {
  const db = DB.get();
  const out = {};
  Object.keys(PACK_SETTING_DEFS).forEach(k => { out[k] = PACK_SETTING_DEFS[k]; });
  db.prepare("SELECT key, value FROM settings WHERE key LIKE 'pk_%'").all().forEach(r => {
    const k = r.key.slice(3);
    if (k in PACK_SETTING_DEFS) out[k] = r.value;
  });
  json(res, 200, { settings: out });
});
route('PUT', '/api/pack/settings', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const ups = [];
  Object.keys(PACK_SETTING_DEFS).forEach(k => {
    if (body[k] != null) {
      let v;
      if (PACK_SETTING_STR_KEYS.indexOf(k) >= 0) {
        v = String(body[k]).trim().slice(0, 200);
      } else {
        v = String(Math.round(Number(body[k]) || 0));
        if (Number(v) <= 0 || Number(v) > 5000) return;
      }
      db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('pk_' + k, v);
      ups.push(k);
    }
  });
  if (!ups.length) return json(res, 400, { error: '没有有效的设置项' });
  DB.addAudit(sess.user_id, sess.username, 'pack-settings', '打包设置更新：' + ups.join('/'));
  const out = {};
  Object.keys(PACK_SETTING_DEFS).forEach(k => { out[k] = PACK_SETTING_DEFS[k]; });
  db.prepare("SELECT key, value FROM settings WHERE key LIKE 'pk_%'").all().forEach(r => { out[r.key.slice(3)] = r.value; });
  json(res, 200, { settings: out });
});
/* 板件数据快照：捆包明细/标签渲染用的完整字段（板件标签=排版标签的数据源） */
function packItemFromPanel(panel, qtyIn) {
  let src = {};
  try { src = JSON.parse(panel.src_json || '{}'); } catch (e) { }
  return {
    panelId: panel.id, pid: panel.pid, panelNo: panel.panel_no, name: panel.name,
    cabinet: panel.cabinet, module: panel.module || src.module || '', area: panel.area || panel.module || panel.cabinet,
    L: panel.L, W: panel.W, T: Number(panel.T) || 0, qty: panel.qty, qtyIn: qtyIn,
    barcode: panel.barcode, qrcode: panel.qrcode, material: panel.material, color: panel.color,
    note: panel.note, finishL: panel.finish_l || src.finishL || 0, finishW: panel.finish_w || src.finishW || 0,
    edge: Array.isArray(panel.edge) ? panel.edge : (function () { try { return JSON.parse(panel.edge || '[]'); } catch (e) { return []; } })(),
    grain: panel.grain || src.grain || '', grainGroup: panel.grain_group || src.grainGroup || '',
    material_full: (String(panel.T || '').replace(/\.0$/, '') || '') + 'mm' + (panel.material || ''),
    src: src,
  };
}
/* M1-97：大订单清单整包导入（含 src 原始行）超过默认 2MB → 放宽到 64MB，与 PUT /api/orders/:id/project 同口径 */
route('POST', '/api/orders/:id/panels/import', { bodyLimit: 64 * 1024 * 1024 }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
  if (!o) return json(res, 404, { error: '订单不存在' });
  if (!assertNotLocked(res, db, oid, sess)) return;
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return json(res, 400, { error: '没有可导入的板件' });
  const hadPacked = db.prepare("SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ? AND packed_qty > 0").get(oid).n > 0;
  if (hadPacked && !body.force) return json(res, 409, { error: '该订单已有打包进度。确认重新导入请带 force=1（同条码板件刷新清单字段但保留打包进度）' });
  const ins = db.prepare(`INSERT INTO pack_panels (order_id, pid, panel_no, name, cabinet, module, area, L, W, T, qty, material, color, barcode, qrcode, note,
    finish_l, finish_w, edge, grain, grain_group, special, src_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  /* 同条码已存在的板件 → 原位更新清单字段（打包进度/状态/条码不动），解决老数据缺字段补不进去的问题 */
  const existingRows = db.prepare('SELECT id, qrcode, barcode FROM pack_panels WHERE order_id = ?').all(oid);
  const byKey = {};
  existingRows.forEach(e => { if (e.qrcode) byKey[e.qrcode] = e.id; if (e.barcode) byKey[e.barcode] = e.id; });
  const upd = db.prepare(`UPDATE pack_panels SET pid=?, panel_no=?, name=?, cabinet=?, module=?, area=?, L=?, W=?, T=?, qty=?, material=?, color=?, note=?,
    finish_l=?, finish_w=?, edge=?, grain=?, grain_group=?, special=?, src_json=? WHERE id=?`);
  const seen = {};
  let added = 0, updated = 0;
  withTx(db, () => {
    items.forEach(it => {
      const qc = String(it.qrcode || '').trim(), bc = String(it.barcode || '').trim();
      const module = esc(it.module || '');
      const existId = (qc && byKey[qc]) || (bc && byKey[bc]);
      if (existId) {
        upd.run(String(it.pid || it.id || ''), String(it.panelNo || it.productNo || ''), esc(it.name || ''), esc(it.cabinet || ''),
          module, esc(it.area || module || it.cabinet || ''),
          Math.round(Number(it.L) || 0), Math.round(Number(it.W) || 0), String(it.T || '18'), Math.max(1, Math.round(Number(it.qty) || 1)),
          esc(it.material || ''), esc(it.color || ''), esc(it.note || ''),
          Math.round(Number(it.finishL) || 0), Math.round(Number(it.finishW) || 0),
          JSON.stringify(Array.isArray(it.edge) ? it.edge : []), esc(it.grain || ''), esc(it.grainGroup || ''),
          it.special ? 1 : 0, JSON.stringify(it.src || it), existId);
        refreshPanelStatus(db, existId);   // 数量可能被刷新，状态需重算（如 1/1 → 已打包）
        updated++;
        return;
      }
      if (qc) seen[qc] = 1; if (bc) seen[bc] = 1;
      ins.run(oid, String(it.pid || it.id || ''), String(it.panelNo || it.productNo || ''), esc(it.name || ''), esc(it.cabinet || ''),
        module, esc(it.area || module || it.cabinet || ''),
        Math.round(Number(it.L) || 0), Math.round(Number(it.W) || 0), String(it.T || '18'), Math.max(1, Math.round(Number(it.qty) || 1)),
        esc(it.material || ''), esc(it.color || ''), bc, qc, esc(it.note || ''),
        Math.round(Number(it.finishL) || 0), Math.round(Number(it.finishW) || 0),
        JSON.stringify(Array.isArray(it.edge) ? it.edge : []), esc(it.grain || ''), esc(it.grainGroup || ''),
        it.special ? 1 : 0, JSON.stringify(it.src || it));
      added++;
    });
  });
  // 清单头部信息（订单名/设计师）→ pack_meta，标签与捆包标题用
  // M1-75：同时记录本次导入对应的清单附件版本，供进打包前检测"清单是否已更新"
  const meta = body.meta || {};
  const ckId = Math.max(0, parseInt(body.checklistFileId, 10) || 0);
  db.prepare(`INSERT INTO pack_meta (order_id, order_name_src, designer, checklist_file_id) VALUES (?,?,?,?)
    ON CONFLICT(order_id) DO UPDATE SET order_name_src = CASE WHEN excluded.order_name_src != '' THEN excluded.order_name_src ELSE pack_meta.order_name_src END,
    designer = CASE WHEN excluded.designer != '' THEN excluded.designer ELSE pack_meta.designer END,
    checklist_file_id = CASE WHEN excluded.checklist_file_id > 0 THEN excluded.checklist_file_id ELSE pack_meta.checklist_file_id END`)
    .run(oid, esc(meta.orderName || ''), esc(meta.designer || ''), ckId);
  DB.addAudit(sess.user_id, sess.username, 'pack-import', '订单 ' + o.order_no + ' 打包板件导入：新增 ' + added + '，刷新字段 ' + updated);
  packAutoLock(db, oid);   // 重新导入可能使全部板件打包完成（或从完成变未完成），联动锁定状态
  json(res, 200, { added: added, updated: updated, skipped: 0 });
});
/* M1-75：老打包数据静默补记清单版本（不改任何板件/进度，避免老单首次进打包误报"清单已更新"） */
route('POST', '/api/orders/:id/pack-checklist-version', {}, async (req, res, p, body) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  const ckId = Math.max(0, parseInt(body && body.checklistFileId, 10) || 0);
  packMetaGet(db, oid);
  db.prepare('UPDATE pack_meta SET checklist_file_id = ? WHERE order_id = ?').run(ckId, oid);
  json(res, 200, { ok: true, checklistFileId: ckId });
});
/* 扫码/勾选板件 → 计入本捆（服务端暂存），成捆时才生成捆包。暂存放在 pack_bundles 的 bundle_no=0 草稿捆 */
function draftGet(db, oid) {
  return db.prepare('SELECT * FROM pack_bundles WHERE order_id = ? AND bundle_no = 0').get(oid);
}
route('POST', '/api/orders/:id/bundle/draft', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  if (!assertNotLocked(res, db, oid, sess)) return;
  let draft = draftGet(db, oid);
  if (!draft) {
    db.prepare('INSERT INTO pack_bundles (order_id, bundle_no, panels_json) VALUES (?,0,?)').run(oid, '[]');
    draft = draftGet(db, oid);
  }
  const arr = JSON.parse(draft.panels_json);
  const panelId = parseInt(body.panelId, 10);
  const qtyIn = Math.max(1, parseInt(body.qtyIn, 10) || 1);
  const panel = db.prepare('SELECT * FROM pack_panels WHERE id = ? AND order_id = ?').get(panelId, oid);
  if (!panel) return json(res, 404, { error: '板件不存在' });
  const alreadyIn = arr.filter(x => x.panelId === panelId).reduce((s, x) => s + x.qtyIn, 0);
  const remain = panel.qty - panel.packed_qty - alreadyIn;
  if (remain <= 0) return json(res, 400, { error: '「' + panel.name + '」已全部计入（待打包余量 0）' });
  const exist = arr.find(x => x.panelId === panelId);
  if (exist) exist.qtyIn = Math.min(panel.qty, exist.qtyIn + Math.min(qtyIn, remain));
  else arr.push(packItemFromPanel(panel, Math.min(qtyIn, remain)));
  const calc = bundleCalc(JSON.stringify(arr));
  db.prepare('UPDATE pack_bundles SET panels_json = ?, L=?, W=?, H=?, cb_L=?, cb_W=?, updated_at=datetime(\'now\',\'localtime\') WHERE id = ?')
    .run(JSON.stringify(arr), calc.L, calc.W, calc.H, calc.cb_L, calc.cb_W, draft.id);
  json(res, 200, { draft: { panels_json: JSON.stringify(arr) }, panel: { id: panel.id, name: panel.name, remain: Math.max(0, remain - Math.min(qtyIn, remain)) } });
});
route('DELETE', '/api/orders/:id/bundle/draft', {}, async (req, res, p, body) => {
  const db = DB.get();
  db.prepare('DELETE FROM pack_bundles WHERE order_id = ? AND bundle_no = 0').run(parseInt(p.id, 10));
  json(res, 200, { ok: true });
});
/* 成捆：两种入口——a) 草稿捆转正式（body.items 缺省）；b) 直接成捆 body.items=[{panelId,qtyIn}]（自动打捆/手动打捆用）
   可带 body.bundleNo（手动指定捆号），打包人 body.packer。锁定订单非管理员拒绝 */
route('POST', '/api/orders/:id/bundles', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
  if (!o) return json(res, 404, { error: '订单不存在' });
  if (!assertNotLocked(res, db, oid, sess)) return;
  let arr = null;
  if (Array.isArray(body.items) && body.items.length) {
    // 直接成捆：按传入的板件+数量组装
    arr = [];
    for (const x of body.items) {
      const panel = db.prepare('SELECT * FROM pack_panels WHERE id = ? AND order_id = ?').get(parseInt(x.panelId, 10), oid);
      if (!panel) return json(res, 404, { error: '板件不存在：' + x.panelId });
      const alreadyIn = arr.filter(y => y.panelId === panel.id).reduce((s, y) => s + y.qtyIn, 0);
      const remain = panel.qty - panel.packed_qty - alreadyIn;
      if (remain <= 0) return json(res, 400, { error: '「' + panel.name + '」待打包余量为 0' });
      arr.push(packItemFromPanel(panel, Math.min(Math.max(1, parseInt(x.qtyIn, 10) || 1), remain)));
    }
  } else {
    const draft = draftGet(db, oid);
    if (!draft || JSON.parse(draft.panels_json).length === 0) return json(res, 400, { error: '本捆是空的，先扫码或勾选板件' });
    arr = JSON.parse(draft.panels_json);
  }
  let no = parseInt(body.bundleNo, 10);
  if (!no || no <= 0) no = (db.prepare('SELECT COALESCE(MAX(bundle_no),0) AS n FROM pack_bundles WHERE order_id = ? AND bundle_no > 0').get(oid).n) + 1;
  else {
    // 指定捆号已存在则顺延，避免覆盖
    const dup = db.prepare('SELECT id FROM pack_bundles WHERE order_id = ? AND bundle_no = ?').get(oid, no);
    if (dup) no = (db.prepare('SELECT COALESCE(MAX(bundle_no),0) AS n FROM pack_bundles WHERE order_id = ? AND bundle_no > 0').get(oid).n) + 1;
  }
  const calc = bundleCalc(JSON.stringify(arr));
  const info = db.prepare('INSERT INTO pack_bundles (order_id, bundle_no, panels_json, L, W, H, cb_L, cb_W, packer) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(oid, no, JSON.stringify(arr), calc.L, calc.W, calc.H, calc.cb_L, calc.cb_W, esc(body.packer || '').trim());
  withTx(db, () => {
    arr.forEach(x => { db.prepare('UPDATE pack_panels SET packed_qty = packed_qty + ? WHERE id = ?').run(x.qtyIn, x.panelId); });
    arr.forEach(x => refreshPanelStatus(db, x.panelId));
  });
  if (!Array.isArray(body.items)) db.prepare('DELETE FROM pack_bundles WHERE id = ?').run(draftGet(db, oid).id);
  packAutoLock(db, oid);
  /* 状态自动联动：成捆 → 打包中；全部板件打包完 → 已全部打包（只前进不后退） */
  const panelsCount = db.prepare('SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ?').get(oid).n;
  const pendCount = db.prepare("SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ? AND status != '已打包'").get(oid).n;
  if (panelsCount > 0 && pendCount === 0) autoStatus(db, oid, '已全部打包');
  else autoStatus(db, oid, '打包中');
  const lockedNow = packMetaGet(db, oid).locked === 1;
  DB.addAudit(sess.user_id, sess.username, 'pack-bundle', '订单 ' + o.order_no + ' 成捆 第' + no + '捆（' + arr.length + ' 种板件）' + (body.packer ? ' 打包人:' + esc(body.packer) : ''));
  json(res, 200, { bundle: db.prepare('SELECT * FROM pack_bundles WHERE id = ?').get(info.lastInsertRowid), locked: lockedNow, order_name_src: packMetaGet(db, oid).order_name_src });
});
/* 编辑捆包：加板/移板，捆号不变，尺寸纸皮重算，板件状态联动 */
route('PUT', '/api/bundles/:id', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const b = db.prepare('SELECT * FROM pack_bundles WHERE id = ?').get(parseInt(p.id, 10));
  if (!b) return json(res, 404, { error: '捆包不存在' });
  if (!assertNotLocked(res, db, b.order_id, sess)) return;
  const arr = JSON.parse(b.panels_json);
  (body.add || []).forEach(x => {
    const panel = db.prepare('SELECT * FROM pack_panels WHERE id = ?').get(parseInt(x.panelId, 10));
    if (!panel) return;
    const alreadyIn = arr.filter(y => y.panelId === panel.id).reduce((s, y) => s + y.qtyIn, 0);
    // 本捆还能计入的数量 = 总数 - (全局已打包 - 本捆已计入)
    const room = Math.max(0, panel.qty - (panel.packed_qty - alreadyIn));
    if (room <= 0) return;
    const qtyIn = Math.max(1, parseInt(x.qtyIn, 10) || 1);
    const exist = arr.find(y => y.panelId === panel.id);
    if (exist) exist.qtyIn = Math.min(room, exist.qtyIn + qtyIn);
    else arr.push(packItemFromPanel(panel, Math.min(qtyIn, room)));
  });
  (body.remove || []).forEach(x => {
    const idx = arr.findIndex(y => y.panelId === parseInt(x.panelId, 10));
    if (idx < 0) return;
    arr[idx].qtyIn -= Math.max(1, parseInt(x.qtyIn, 10) || 1);
    if (arr[idx].qtyIn <= 0) arr.splice(idx, 1);
  });
  if (!arr.length) return json(res, 400, { error: '捆包不能为空（要清空请直接删除捆包）' });
  const jsonStr = JSON.stringify(arr);
  const calc = bundleCalc(jsonStr);
  const sets = ['panels_json = ?', 'L = ?', 'W = ?', 'H = ?', 'cb_L = ?', 'cb_W = ?', "updated_at = datetime('now','localtime')"];
  const args = [jsonStr, calc.L, calc.W, calc.H, calc.cb_L, calc.cb_W];
  if (body.packer != null) { sets.push('packer = ?'); args.push(esc(body.packer).trim()); }
  db.prepare('UPDATE pack_bundles SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, b.id);
  // 板件状态联动：全部捆包重算每块板的已打包数
  recomputePacked(db, b.order_id);
  packAutoLock(db, b.order_id);
  DB.addAudit(sess.user_id, sess.username, 'pack-edit', '编辑捆包 #' + b.bundle_no + '（订单 ' + b.order_id + '）');
  json(res, 200, { bundle: db.prepare('SELECT * FROM pack_bundles WHERE id = ?').get(b.id) });
});
route('DELETE', '/api/bundles/:id', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const b = db.prepare('SELECT * FROM pack_bundles WHERE id = ?').get(parseInt(p.id, 10));
  if (!b) return json(res, 404, { error: '捆包不存在' });
  if (!assertNotLocked(res, db, b.order_id, sess)) return;
  db.prepare('DELETE FROM pack_bundles WHERE id = ?').run(b.id);
  recomputePacked(db, b.order_id);
  packAutoLock(db, b.order_id);
  DB.addAudit(sess.user_id, sess.username, 'pack-unbundle', '删除捆包 第' + b.bundle_no + '捆（订单 ' + b.order_id + '），板件回到待打包');
  json(res, 200, { ok: true });
});
/* 按全部正式捆包重算订单内每块板的 packed_qty 与状态 */
function recomputePacked(db, oid) {
  withTx(db, () => {
    const all = db.prepare('SELECT panels_json FROM pack_bundles WHERE order_id = ? AND bundle_no > 0').all(oid);
    const sums = {};
    all.forEach(bb => JSON.parse(bb.panels_json).forEach(x => { sums[x.panelId] = (sums[x.panelId] || 0) + x.qtyIn; }));
    db.prepare('SELECT id FROM pack_panels WHERE order_id = ?').all(oid).forEach(pp => {
      db.prepare('UPDATE pack_panels SET packed_qty = ? WHERE id = ?').run(sums[pp.id] || 0, pp.id);
      refreshPanelStatus(db, pp.id);
    });
  });
}

/* ===== 订单（M1-3） ===== */
const ORDER_STATUSES = ['已导入', '排版中', '已出料单', '生产中', '开料完成', '车间生产', '打包中', '已全部打包', '已发货', '已取消'];
/* 状态自动联动：只前进不后退；已取消永不自动改。手动调整（已出料单/车间生产/已发货）作为记录，自动状态在其之上继续前进 */
/* 生产中(4)/开料完成(4.5) 由开料记录驱动：保存排版项目时按勾选「已开料」的大板数自动设置（见 PUT project 的 cutStatusTarget，可后退） */
const STATUS_RANK = { '已导入': 1, '排版中': 2, '已出料单': 3, '车间生产': 4, '生产中': 4, '开料完成': 4.5, '打包': 5, '打包中': 5, '已全部打包': 6, '已发货': 7 };
function autoStatus(db, oid, target) {
  const o = db.prepare('SELECT status FROM orders WHERE id = ?').get(oid);
  if (!o || o.status === '已取消') return;
  if ((STATUS_RANK[target] || 0) > (STATUS_RANK[o.status] || 0)) {
    db.prepare("UPDATE orders SET status = ?, status_at = datetime('now','localtime') WHERE id = ?").run(target, oid);
  }
}
/* M1-13 开料进度统计：解析排版项目JSON，按组（厚度|材质）统计大板总数/已勾「已开料」数 */
/* M1-71 材质归类（与前端排序规则一致）：含「混油」→混油、含「木皮」→木皮、含「免漆」→免漆、其余→其它 */
/* M1-73 材质大板到位判定：默认混油有库存可直接开，木皮/免漆/其它外购等大板；orders.mat_ready 可逐材质覆盖 */
function matReadyOf(o, mat) {
  const mc = matClassOf(mat);
  let ov = {};
  try { ov = o && o.mat_ready ? JSON.parse(o.mat_ready) : {}; } catch (e) { ov = {}; }
  const cfg = ov && ov[mc];
  const ready = cfg && typeof cfg === 'object' ? cfg.ready : cfg;
  if (ready === 0 || ready === 1) return !!ready;
  if (ready === false || ready === true) return ready;
  return mc === '混油';
}
function matClassOf(m) {
  const s = String(m || '');
  if (s.includes('混油')) return '混油';
  if (s.includes('木皮')) return '木皮';
  if (s.includes('免漆')) return '免漆';
  return '其它';
}
function computeCutStats(text) {
  try {
    const st = JSON.parse(text);
    const groups = (st && st.groups) || [];
    let total = 0, cut = 0;
    const gs = [];
    const rtMap = {};   /* M1-53 产线小计（用户 2026-12-24：电子锯/雕刻机分别多少张、开了多少、面积） */
    for (const g of groups) {
      const sheets = g.sheets || [];
      if (!sheets.length) continue;
      const c = sheets.filter(sh => sh && sh.cut).length;
      total += sheets.length; cut += c;
      /* 产线取组 key 第三段（材质|厚度|产线），面积=大板 L×W（㎡） */
      const route = String((g.key || '').split('|')[2] || g.route || '').trim() || '未指定';
      let areaCut = 0, areaTotal = 0;
      for (const sh of sheets) {
        if (!sh || !sh.L || !sh.W) continue;
        const a = sh.L * sh.W;
        areaTotal += a;
        if (sh.cut) areaCut += a;
      }
      gs.push({ key: g.key || '', mat: g.material || '', thk: g.thickness || '', route: route, total: sheets.length, cut: c, areaCut: Math.round(areaCut), areaTotal: Math.round(areaTotal) });
      const rt = rtMap[route] || (rtMap[route] = { route: route, total: 0, cut: 0, areaCut: 0, areaTotal: 0 });
      rt.total += sheets.length; rt.cut += c; rt.areaCut += areaCut; rt.areaTotal += areaTotal;
    }
    if (!total) return null;
    const routes = Object.keys(rtMap).map(k => ({
      route: rtMap[k].route, total: rtMap[k].total, cut: rtMap[k].cut,
      areaCut: Math.round(rtMap[k].areaCut / 1e6 * 100) / 100, areaTotal: Math.round(rtMap[k].areaTotal / 1e6 * 100) / 100,
    }));
    /* M1-66 明细行：材质/厚度 + 长 + 宽 + 纹路标识 + 产线 都相同才合并；
       小板件面积 = Σ(p.w×p.h) 开料尺寸（与引擎 usedArea 同源）；利用率 = 小板件总面积 ÷ 大板总面积。
       四列口径与 printview.js 锯切清单汇总 sheet 完全一致，原 groups/routes/total/cut 不动。 */
    const dMap = {};
    /* M1-71 产线×材质小板件面积汇总（只新增不改原口径）：逐张精确累加板件开料面积（开料尺寸 w×h），
       partCut 只累计已勾选(sh.cut)大板上的板件——排版界面勾选/取消大板已开料，保存项目后此处即重算 */
    const maMap = {};
    /* M1-83 新增「成品尺寸面积」汇总（仅统计展示用）：与 matAreas 完全独立，
       原 matAreas / details / 利用率 / SAW 导出链一字不动，零开料影响 */
    const faMap = {};
    const uniqPush = (arr, v) => { if (v && arr.indexOf(v) < 0) arr.push(v); };
    for (const g of groups) {
      const sheets = g.sheets || [];
      if (!sheets.length) continue;
      const route = String((g.key || '').split('|')[2] || g.route || '').trim() || '未指定';
      const mat = g.material || '', thk = g.thickness || '';
      const mc = matClassOf(mat);
      const ma = maMap[route + '|' + mc] || (maMap[route + '|' + mc] = { route: route, mat: mc, sheets: 0, sheetsCut: 0, partTotal: 0, partCut: 0 });
      const fa = faMap[route + '|' + mc] || (faMap[route + '|' + mc] = { route: route, mat: mc, sheets: 0, sheetsCut: 0, partTotal: 0, partCut: 0 });
      for (const sh of sheets) {
        if (!sh || !sh.L || !sh.W) continue;
        const gd = sh.grainDir || 'long';
        const grainMark = '沿' + (gd === 'short' ? sh.W : sh.L);
        const key = [route, mat, thk, sh.L, sh.W, grainMark].join('|');
        const d = dMap[key] || (dMap[key] = {
          key: key, route: route, mat: mat, thk: thk, L: sh.L, W: sh.W, grainMark: grainMark,
          total: 0, cut: 0, partArea: 0, boardArea: 0, grainTags: [], sheetTags: [], notes: [],
        });
        d.total++;
        if (sh.cut) d.cut++;
        d.boardArea += sh.L * sh.W;
        let shPart = 0, shFinish = 0;
        for (const p of (sh.parts || [])) {
          if (p && p.w && p.h) { d.partArea += p.w * p.h; shPart += p.w * p.h; }
          if (p && p.finishL > 0 && p.finishW > 0) shFinish += p.finishL * p.finishW;
          if (p && p.grainGroup) uniqPush(d.grainTags, p.grainGroup);
        }
        ma.sheets++; ma.partTotal += shPart;
        fa.sheets++; fa.partTotal += shFinish;
        if (sh.cut) { ma.sheetsCut++; ma.partCut += shPart; fa.sheetsCut++; fa.partCut += shFinish; }
        if (sh.sheetTag) uniqPush(d.sheetTags, sh.sheetTag);
        if (gd === 'short') uniqPush(d.notes, '横贴');
      }
    }
    const details = Object.keys(dMap).map(k => {
      const d = dMap[k];
      return Object.assign({}, d, {
        partArea: Math.round(d.partArea), boardArea: Math.round(d.boardArea),
        util: d.boardArea > 0 ? Math.round(d.partArea / d.boardArea * 10000) / 10000 : 0,
      });
    });
    /* M1-71 产线×材质汇总输出（㎡，两位小数）；原 total/groups/routes/details 均保持不变 */
    const matAreas = Object.keys(maMap).map(k => ({
      route: maMap[k].route, mat: maMap[k].mat,
      sheets: maMap[k].sheets, sheetsCut: maMap[k].sheetsCut,
      partTotal: Math.round(maMap[k].partTotal / 1e6 * 100) / 100,
      partCut: Math.round(maMap[k].partCut / 1e6 * 100) / 100,
    }));
    const finishMatAreas = Object.keys(faMap).map(k => ({
      route: faMap[k].route, mat: faMap[k].mat,
      sheets: faMap[k].sheets, sheetsCut: faMap[k].sheetsCut,
      partTotal: Math.round(faMap[k].partTotal / 1e6 * 100) / 100,
      partCut: Math.round(faMap[k].partCut / 1e6 * 100) / 100,
    }));
    return { total: total, cut: cut, groups: gs, routes: routes, details: details, matAreas: matAreas, finishMatAreas: finishMatAreas };
  } catch (e) { return null; }  // 项目数据异常不阻塞保存
}
/* M1-89 保存排版项目时按项目实际产线归属同步 area_stats（订单列表「产线/开料」+ 详情「材质×去向面积统计」同源）：
   口径与公共前端 ConvertEngine.computeAreaStats 完全一致——成品长度×成品宽度优先、缺成品回退开料长宽，
   按行数量累加（㎡）；产线取项目组 key 第三段（材质|厚度|产线）或 g.route。无有效板件返回 null（不覆盖旧统计）。
   纯只读统计，不改项目 JSON / cut_stats / 排版引擎 / SAW 导出链。 */
function computeAreaStatsFromProject(text) {
  try {
    const st = JSON.parse(text);
    const groups = (st && st.groups) || [];
    const MATS = ['免漆', '混油', '木皮', '其它'];
    const matGroup = m => {
      m = String(m == null ? '' : m);
      if (m.indexOf('免漆') >= 0) return '免漆';
      if (m.indexOf('混油') >= 0) return '混油';
      if (m.indexOf('木皮') >= 0) return '木皮';
      return '其它';
    };
    const r4 = x => Math.round(x * 1e4) / 1e4;
    /* 与 ConvertEngine.computeAreaStats 严格一致：存在成品尺寸列时只统计成品尺寸行（缺成品值的行跳过），
       整单都无成品尺寸（老清单）才整体回退开料长宽 */
    const hasFinish = groups.some(g => g && Array.isArray(g.parts) && g.parts.some(p =>
      p && parseFloat(p.finishL) > 0 && parseFloat(p.finishW) > 0));
    const byRoute = {};
    const total = { n: 0, area: 0 };
    for (const g of groups) {
      if (!g || !Array.isArray(g.parts)) continue;
      const route = String((g.key || '').split('|')[2] || g.route || '').trim() || '未分流';
      for (const p of g.parts) {
        if (!p) continue;
        const fl = parseFloat(p.finishL), fw = parseFloat(p.finishW);
        const L = hasFinish ? fl : parseFloat(p.L);
        const W = hasFinish ? fw : parseFloat(p.W);
        if (!(L > 0) || !(W > 0)) continue;
        const qty = parseFloat(p.qty) || 1;
        const gname = matGroup(p.material);
        const rt = byRoute[route] = byRoute[route] || { route: route, mats: {}, n: 0, area: 0 };
        const mo = rt.mats[gname] = rt.mats[gname] || { n: 0, area: 0 };
        const a = r4(L * W * qty / 1e6);
        mo.n++; mo.area = r4(mo.area + a);
        rt.n++; rt.area = r4(rt.area + a);
        total.n++; total.area = r4(total.area + a);
      }
    }
    if (!total.n) return null;
    return { mats: MATS, routes: Object.keys(byRoute).map(k => byRoute[k]), total: total };
  } catch (e) { return null; }
}
/* M1-13 开料状态联动：有勾选→生产中；全部勾选→开料完成；全部取消勾选→退回排版中。
   只在「已导入/排版中/已出料单/生产中/开料完成」区间生效——打包中/已全部打包/已发货/已取消不自动改 */
function cutStatusTarget(cur, stats) {
  if (!stats) return null;
  if (['打包中', '已全部打包', '已发货', '已取消', '打包'].includes(cur)) return null;
  if (stats.cut >= stats.total) return '开料完成';
  if (stats.cut > 0) return '生产中';
  return (cur === '生产中' || cur === '开料完成') ? '排版中' : null;
}
function orderNoAuto(db) {
  const d = new Date();
  const ymd = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const prefix = 'BD-' + ymd + '-';
  const rows = db.prepare("SELECT order_no FROM orders WHERE order_no LIKE ?").all(prefix + '%');
  let max = 0;
  rows.forEach(r => { const m = r.order_no.slice(prefix.length).match(/^(\d+)/); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  return prefix + String(max + 1).padStart(2, '0');
}
/* 覆盖影响面统计（M1-56）：供「清单转换」重复导入前展示已有排版/开料/打包/附件情况。
   已开大板数 = orders.cut_stats.cut（M1-13 保存排版项目时算好存库，与订单列表「开料进度」同口径）；
   老库无 cut_stats 时只读回退解析最新 projects.json，不改动任何项目数据。 */
function orderImpact(db, o) {
  if (!o) return null;
  let cutStats = null;
  try { if (o.cut_stats) cutStats = JSON.parse(o.cut_stats); } catch (e) { }
  if (!cutStats) {
    const p = db.prepare('SELECT json FROM projects WHERE order_id = ? ORDER BY version DESC LIMIT 1').get(o.id);
    if (p) cutStats = computeCutStats(p.json);
  }
  const frows = db.prepare('SELECT kind, COUNT(*) AS n FROM order_files WHERE order_id = ? GROUP BY kind').all(o.id);
  const fmap = {}; let fileTotal = 0;
  for (const f of frows) { fmap[f.kind] = f.n; fileTotal += f.n; }
  const projN = db.prepare('SELECT COUNT(*) AS n FROM projects WHERE order_id = ?').get(o.id).n;
  const pack = db.prepare('SELECT COUNT(*) AS panels, COALESCE(SUM(qty),0) AS panels_qty, COALESCE(SUM(packed_qty),0) AS packed FROM pack_panels WHERE order_id = ?').get(o.id);
  const bundlesN = db.prepare('SELECT COUNT(*) AS n FROM pack_bundles WHERE order_id = ? AND bundle_no > 0').get(o.id).n;
  return {
    order_id: o.id, order_no: o.order_no, status: o.status,
    customer: o.customer, address: o.address, created_at: o.created_at,
    cut_sheets: cutStats ? cutStats.cut : 0,       // ★ 已经开了几张大板
    total_sheets: cutStats ? cutStats.total : 0,   // 排版大板总数
    projects: projN, files: fileTotal, file_kinds: fmap, quote_files: fmap.quote || 0,
    pack_panels: pack.panels, pack_qty: pack.panels_qty, packed_qty: pack.packed, bundles: bundlesN,
    risky: (cutStats && cutStats.cut > 0) || projN > 0 || pack.packed > 0 || bundlesN > 0,
  };
}
route('GET', '/api/orders/impact', {}, async (req, res, p, body, sess, url) => {
  const no = String(url.searchParams.get('order_no') || '').trim();
  const id = parseInt(url.searchParams.get('order_id') || '0', 10);
  const db = DB.get();
  const o = no ? db.prepare('SELECT * FROM orders WHERE order_no = ?').get(no)
               : (id ? db.prepare('SELECT * FROM orders WHERE id = ?').get(id) : null);
  json(res, 200, { impact: orderImpact(db, o) });
});
route('GET', '/api/orders', {}, async (req, res, p, body, sess, url) => {
  const q = url.searchParams;
  const where = []; const args = [];
  const status = q.get('status'); if (status) { where.push('o.status = ?'); args.push(status); }
  const source = q.get('source'); if (source) { where.push('o.source = ?'); args.push(source); }
  const kw = q.get('kw');
  if (kw) { where.push('(o.order_no LIKE ? OR o.customer LIKE ? OR o.address LIKE ? OR o.designer LIKE ?)'); args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
  /* order_name_src = 清单订单名（打包导入清单时写入 pack_meta），订单列表/排版选单直接显示 */
  const sql = 'SELECT o.*, (SELECT order_name_src FROM pack_meta WHERE order_id = o.id) AS order_name_src FROM orders o ' + (where.length ? 'WHERE ' + where.join(' AND ') : '') + ' ORDER BY o.id DESC LIMIT 500';
  const rows = DB.get().prepare(sql).all(...args);
  const rcRow = DB.get().prepare("SELECT value FROM settings WHERE key = 'route_confirmed_orders'").get();
  let confirmed = [];
  try { confirmed = JSON.parse((rcRow && rcRow.value) || '[]'); if (!Array.isArray(confirmed)) confirmed = []; } catch (e) { }
  json(res, 200, { orders: rows, statuses: ORDER_STATUSES, route_confirmed: confirmed });
});
route('POST', '/api/orders/import', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const orderNo = esc(body.order_no).trim();
  if (!orderNo) return json(res, 400, { error: '缺少订单号（拆单单号）' });
  try {
    db.prepare('INSERT INTO orders (order_no, source, customer, address, designer, remark, status, created_by) VALUES (?,?,?,?,?,?,?,?)')
      .run(orderNo, 'import', esc(body.customer), esc(body.address), esc(body.designer), esc(body.remark), '已导入', sess.username);
  } catch (e) {
    return json(res, 400, { error: e.message.includes('UNIQUE') ? '订单号已存在：' + orderNo : '创建失败' });
  }
  const o = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  DB.addAudit(sess.user_id, sess.username, 'order-import', '导入订单 ' + orderNo);
  json(res, 200, { order: o });
});
route('POST', '/api/orders', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const no = orderNoAuto(db);
  const parentId = parseInt(body.parent_order_id, 10) || 0;
  const parent = parentId ? db.prepare('SELECT * FROM orders WHERE id = ?').get(parentId) : null;
  if (parentId && !parent) return json(res, 400, { error: '关联的正单不存在' });
  db.prepare('INSERT INTO orders (order_no, source, customer, address, designer, remark, status, created_by, parent_order_id) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(no, 'manual',
      esc(body.customer).trim() || (parent && parent.customer) || '补单',
      esc(body.address).trim() || (parent && parent.address) || '',
      esc(body.designer).trim() || (parent && parent.designer) || '',
      esc(body.remark), '已导入', sess.username, parent ? parent.id : 0);
  const o = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(no);
  DB.addAudit(sess.user_id, sess.username, 'order-create', '创建补单 ' + no + (parent ? '（关联正单 ' + parent.order_no + '）' : ''));
  json(res, 200, { order: o });
});
route('GET', '/api/orders/:id', {}, async (req, res, p) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(o.id);
  const files = db.prepare('SELECT id, kind, orig_name, size, version, uploaded_by, uploaded_at FROM order_files WHERE order_id = ? ORDER BY id DESC').all(o.id);
  const proj = db.prepare('SELECT version, saved_by, saved_at FROM projects WHERE order_id = ? ORDER BY version DESC LIMIT 1').get(o.id);
  const parent = o.parent_order_id ? db.prepare('SELECT order_no, customer, address FROM orders WHERE id = ?').get(o.parent_order_id) : null;
  json(res, 200, { order: o, items, files, project: proj || null, parent: parent || null, statuses: ORDER_STATUSES });
});
route('PUT', '/api/orders/:id', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const sets = []; const args = [];
  if (body.designer != null && !designerRoles(db).includes(sess.role)) {
    return json(res, 403, { error: '当前角色无权修改设计师，请联系管理员在「⚙️ 系统设置」调整' });
  }
  for (const f of ['customer', 'address', 'designer', 'remark']) {
    if (body[f] != null) { sets.push(f + ' = ?'); args.push(esc(body[f])); }
  }
  /* M1-73 交期与材质大板到位（例外手动覆盖默认规则）
     M1-98 防绕过：列表已锁定交期时，禁止通过本接口直接改日期，必须走 /due-unlock 输入独立解锁密码 */
  if (body.due_date != null) {
    const d = esc(body.due_date).trim();
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return json(res, 400, { error: '交期格式应为 YYYY-MM-DD' });
    if (d !== (o.due_date || '')) {
      const trace = m90Trace(o);
      let locked = false;
      for (let i = trace.length - 1; i >= 0; i--) {
        if (trace[i].act === 'due-lock') { locked = trace[i].due === (o.due_date || ''); break; }
        if (trace[i].act === 'due-unlock') break;
      }
      if (locked) return json(res, 403, { error: '交期已锁定，请先在订单列表点「🔓」输入交期解锁密码后再修改' });
    }
    sets.push('due_date = ?'); args.push(d);
  }
  if (body.mat_ready != null) {
    const t = typeof body.mat_ready === 'string' ? body.mat_ready : JSON.stringify(body.mat_ready);
    if (t.length > 4000) return json(res, 400, { error: '材质到位数据过大' });
    try { const obj = JSON.parse(t); if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw new Error(); }
    catch (e) { return json(res, 400, { error: '材质到位格式不对' }); }
    sets.push('mat_ready = ?'); args.push(t);
  }
  if (!sets.length) return json(res, 400, { error: '没有要改的内容' });
  args.push(o.id);
  db.prepare('UPDATE orders SET ' + sets.join(', ') + ' WHERE id = ?').run(...args);
  DB.addAudit(sess.user_id, sess.username, 'order-update', '编辑订单 ' + o.order_no);
  json(res, 200, { ok: true });
});
/* M1-81 普通订单定产线确认：设计师一键导入后，由排版负责人在订单里调好产线并确认。
   标记存 settings（服务端持久化、跨电脑、老库零表结构改动），不改订单状态枚举与看板统计口径。 */
route('POST', '/api/orders/:id/route-confirm', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const hasCl = db.prepare("SELECT id FROM order_files WHERE order_id = ? AND kind = 'checklist' ORDER BY id DESC LIMIT 1").get(o.id);
  if (!hasCl) return json(res, 400, { error: '该订单还没有标准清单，无法确认定线' });
  const row = db.prepare("SELECT value FROM settings WHERE key = 'route_confirmed_orders'").get();
  let arr = [];
  try { arr = JSON.parse((row && row.value) || '[]'); if (!Array.isArray(arr)) arr = []; } catch (e) { }
  if (!arr.includes(o.id)) {
    arr.push(o.id);
    db.prepare("INSERT INTO settings (key, value) VALUES ('route_confirmed_orders', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(arr));
  }
  DB.addAudit(sess.user_id, sess.username, 'order-route-confirm', o.order_no + ' 确认产线定线');
  json(res, 200, { ok: true, route_confirmed: arr });
});
/* M1-102 定线一次事务：把原「3 次附件上传 + 面积统计 + 定线确认」5 个串行请求合并为 1 个，
   只触发一次备份防抖，避免写后 30 秒快照正好撞在后续「打开详情」上。
   零表结构变更、零业务字段改动，附件与标记写入口径与逐条上传完全一致。 */
route('POST', '/api/orders/:id/route-apply', { bodyLimit: 64 * 1024 * 1024 }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  /* M1-110 已开料闸门：电子锯/雕刻机已完成或已有大板标记开料的订单，禁止重新定线（防覆盖已开记录） */
  let cutN110 = 0;
  try { const cs = o.cut_stats ? JSON.parse(o.cut_stats) : null; if (cs && cs.cut) cutN110 = +cs.cut || 0; } catch (e) { }
  if (o.saw_done || o.cnc_cut || cutN110 > 0) {
    const why = [o.saw_done ? '电子锯已完成' : '', o.cnc_cut ? '雕刻机已开料' : '', cutN110 > 0 ? '已开 ' + cutN110 + ' 张大板' : ''].filter(Boolean).join('、');
    return json(res, 403, { error: '该订单已开料（' + why + '），禁止重新定线——防止已开板件与新版清单对不上、重复开料。确需调整：先在订单管理把对应完成标记取消（每步留痕），再重新定线。', code: 'CUT_LOCKED' });
  }
  const files = body && Array.isArray(body.files) ? body.files : [];
  if (!files.length || files.length > 10)
    return json(res, 400, { error: '附件数量不对（收到 ' + files.length + ' 份，应为 1~10 份）' });
  let hasChecklist = false;
  const decoded = [];
  for (const f of files) {
    const kind = String((f && f.kind) || '');
    if (kind !== 'checklist' && kind !== 'cnc-csv') return json(res, 400, { error: '附件类型不允许：' + kind });
    const orig = path.basename(String((f && f.name) || '')).slice(0, 200);
    if (!orig || typeof f.b64 !== 'string' || f.b64.length > 48 * 1024 * 1024)
      return json(res, 400, { error: '附件内容为空或过大' });
    const buf = Buffer.from(f.b64, 'base64');
    if (!buf.length || buf.length > 32 * 1024 * 1024) return json(res, 400, { error: '附件内容为空或过大' });
    if (kind === 'checklist') hasChecklist = true;
    decoded.push({ kind: kind, orig: orig, buf: buf });
  }
  if (!hasChecklist) return json(res, 400, { error: '缺少标准清单附件' });
  const stats = body && body.stats;
  if (stats != null) {
    if (!stats.total || typeof stats.total.area !== 'number' || !Array.isArray(stats.routes))
      return json(res, 400, { error: '统计格式不对' });
    if (JSON.stringify(stats).length > 200 * 1024) return json(res, 400, { error: '统计数据过大' });
  }
  /* 先落物理文件，再在一个数据库事务里写 order_files / area_stats / route_confirmed */
  const dir = path.join(DB.dirs().filesDir, 'o' + o.id);
  fs.mkdirSync(dir, { recursive: true });
  for (const it of decoded) {
    const stored = 'o' + o.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + (path.extname(it.orig) || '.bin');
    fs.writeFileSync(path.join(dir, stored), it.buf);
    it.stored = stored;
  }
  let arr = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    const ins = db.prepare('INSERT INTO order_files (order_id, kind, orig_name, stored_name, size, version, uploaded_by) VALUES (?,?,?,?,?,?,?)');
    const cnt = db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ? AND kind = ?');
    for (const it of decoded) {
      const ver = cnt.get(o.id, it.kind).n + 1;
      ins.run(o.id, it.kind, it.orig, it.stored, it.buf.length, ver, sess.username);
    }
    if (stats != null) db.prepare('UPDATE orders SET area_stats = ? WHERE id = ?').run(JSON.stringify(stats), o.id);
    /* M1-109 逐单记录本次定线的手工改判块数（复用 orders.lock_trace 零新列，不回刷历史订单） */
    const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
    const trace = m90Trace(o);
    m90Push(trace, { t: now, by: sess.username, act: 'route-manual', n: Math.max(0, parseInt(body.manual_n, 10) || 0) });
    db.prepare('UPDATE orders SET lock_trace = ? WHERE id = ?').run(JSON.stringify(trace), o.id);
    const row = db.prepare("SELECT value FROM settings WHERE key = 'route_confirmed_orders'").get();
    try { arr = JSON.parse((row && row.value) || '[]'); if (!Array.isArray(arr)) arr = []; } catch (e) { arr = []; }
    if (!arr.includes(o.id)) arr.push(o.id);
    db.prepare("INSERT INTO settings (key, value) VALUES ('route_confirmed_orders', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(arr));
    DB.addAudit(sess.user_id, sess.username, 'order-route-apply',
      o.order_no + ' 确认定线（一次事务：' + decoded.length + ' 份附件' + (stats != null ? ' + 面积统计' : '') + '）');
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (e2) { } throw e; }
  json(res, 200, { ok: true, count: decoded.length, route_confirmed: arr });
});
/* M1-62 订单列表直接改设计师：按管理员在「⚙️ 系统设置」勾选的角色白名单校验 */
route('POST', '/api/orders/:id/designer', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  if (!designerRoles(db).includes(sess.role)) {
    return json(res, 403, { error: '当前角色无权修改设计师，请联系管理员在「⚙️ 系统设置」调整' });
  }
  const val = esc(body.designer).trim();
  if (val.length > 60) return json(res, 400, { error: '设计师姓名过长' });
  db.prepare('UPDATE orders SET designer = ? WHERE id = ?').run(val, o.id);
  DB.addAudit(sess.user_id, sess.username, 'order-designer', o.order_no + ' 设计师改为「' + (val || '空') + '」');
  json(res, 200, { ok: true, designer: val });
});
/* M1-24 材质×去向面积统计（方案A）：导入/一键重算时前端按标准清单算好存 orders.area_stats，
   订单列表 o.* 直读总面积；引擎同款纯函数 ConvertEngine.computeAreaStats 保证两端口径一致 */
route('POST', '/api/orders/:id/area-stats', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const s = body && body.stats;
  if (!s || !s.total || typeof s.total.area !== 'number' || !Array.isArray(s.routes)) {
    return json(res, 400, { error: '统计格式不对' });
  }
  const text = JSON.stringify(s);
  if (text.length > 200 * 1024) return json(res, 400, { error: '统计数据过大' });
  db.prepare('UPDATE orders SET area_stats = ? WHERE id = ?').run(text, o.id);
  DB.addAudit(sess.user_id, sess.username, 'area-stats', o.order_no + ' 更新材质面积统计（' + s.total.n + ' 块 · ' + Number(s.total.area).toFixed(2) + ' ㎡）');
  json(res, 200, { ok: true });
});
/* M1-61 雕刻机已开料：整单人工打勾，所有角色（含管理员）都必须输入雕刻机开料确认密码 */
route('POST', '/api/orders/:id/cnc-cut', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const row = db.prepare("SELECT value FROM settings WHERE key = 'cnc_cut_pwd'").get();
  /* M1-87：未设密码时允许直接指定完成（前端弹确认框）；设了密码则必须输对 */
  if (row && row.value && !AU.verifyPassword(body.password, row.value)) {
    return json(res, 403, { error: '雕刻机开料密码不正确', code: 'CNC_PWD_WRONG' });
  }
  const done = body.done ? 1 : 0;
  db.prepare("UPDATE orders SET cnc_cut = ?, cnc_cut_at = datetime('now','localtime'), cnc_cut_by = ? WHERE id = ?")
    .run(done, sess.username, o.id);
  DB.addAudit(sess.user_id, sess.username, done ? 'cnc-cut-set' : 'cnc-cut-clear',
    o.order_no + ' 雕刻机开料标记设为「' + (done ? '已开料' : '未开料') + '」');
  const fresh = db.prepare('SELECT cnc_cut, cnc_cut_at, cnc_cut_by FROM orders WHERE id = ?').get(o.id);
  json(res, 200, { ok: true, cnc_cut: fresh.cnc_cut, cnc_cut_at: fresh.cnc_cut_at, cnc_cut_by: fresh.cnc_cut_by });
});
/* M1-63 电子锯指定完成：整单人工打勾，与雕刻机密码相互独立，必须输电子锯密码 */
route('POST', '/api/orders/:id/saw-done', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const row = db.prepare("SELECT value FROM settings WHERE key = 'saw_done_pwd'").get();
  /* M1-87：未设密码时允许直接指定完成（前端弹确认框）；设了密码则必须输对 */
  if (row && row.value && !AU.verifyPassword(body.password, row.value)) {
    return json(res, 403, { error: '电子锯指定完成密码不正确', code: 'SAW_PWD_WRONG' });
  }
  const done = body.done ? 1 : 0;
  db.prepare("UPDATE orders SET saw_done = ?, saw_done_at = datetime('now','localtime'), saw_done_by = ? WHERE id = ?")
    .run(done, sess.username, o.id);
  DB.addAudit(sess.user_id, sess.username, done ? 'saw-done-set' : 'saw-done-clear',
    o.order_no + ' 电子锯指定完成标记设为「' + (done ? '已完成' : '未完成') + '」');
  const fresh = db.prepare('SELECT saw_done, saw_done_at, saw_done_by FROM orders WHERE id = ?').get(o.id);
  json(res, 200, { ok: true, saw_done: fresh.saw_done, saw_done_at: fresh.saw_done_at, saw_done_by: fresh.saw_done_by });
});
/* M1-73 锁定/解锁/SAW 导出留痕：锁定→已出料单、解锁→排版中（仅未打包/未发货区间可回退），
   SAW 导出次数 +1；全部写操作日志，可按天回看。状态写入与留痕收口在服务端，保证各端一致 */
route('POST', '/api/orders/:id/lock-trace', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const act = String(body.act || '');
  if (!['lock', 'unlock', 'saw'].includes(act)) return json(res, 400, { error: '未知的留痕动作' });
  let trace = [];
  try { trace = o.lock_trace ? JSON.parse(o.lock_trace) : []; } catch (e) { trace = []; }
  if (!Array.isArray(trace)) trace = [];
  /* 已在「排版中」且上一条也是解锁 → 不重复刷留痕（车间连续微调只记首次进入重排） */
  if (act === 'unlock' && o.status === '排版中' && trace.length && trace[trace.length - 1].act === 'unlock') {
    return json(res, 200, { ok: true, status: o.status, lock_trace: trace, saw_ver: +o.saw_ver || 0, dedup: true });
  }
  const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
  const sawVer = act === 'saw' ? (+o.saw_ver || 0) + 1 : (+o.saw_ver || 0);
  trace.push({ t: now, by: sess.username, act, v: +body.v || 0, saw: act === 'saw' ? sawVer : 0 });
  if (trace.length > 30) trace = trace.slice(-30);
  let status = o.status;
  const editable = ['已导入', '排版中', '已出料单'].includes(o.status);
  if (editable && act === 'lock') status = '已出料单';
  if (editable && act === 'unlock') status = '排版中';
  db.prepare('UPDATE orders SET status = ?, status_at = ?, status_by = ?, lock_trace = ?, saw_ver = ? WHERE id = ?')
    .run(status, editable ? now : o.status_at, editable ? sess.username : o.status_by, JSON.stringify(trace), sawVer, o.id);
  const label = act === 'lock' ? '锁定全部板件（可交车间）' : act === 'unlock' ? '解锁重新排版' : '导出 SAW 包（第 ' + sawVer + ' 版）';
  DB.addAudit(sess.user_id, sess.username, 'lock-trace-' + act, o.order_no + ' ' + label + (body.v ? ' · 云端 v' + body.v : ''));
  json(res, 200, { ok: true, status, lock_trace: trace, saw_ver: sawVer });
});
/* ===== M1-90 交期列表直锁 + 下发车间台账 =====
   零表结构变更：独立解锁密码存 settings（scrypt 哈希，允许 123 这类简单密码，与管理员账号无关）；
   锁定/下发/撤回全部复用 orders.lock_trace 留痕（新增 due-lock/due-unlock/dispatch/dispatch-undo 动作），
   不改状态枚举、不动原字段、不迁移老库。 */
function m90Trace(o) {
  try { const t = o.lock_trace ? JSON.parse(o.lock_trace) : []; return Array.isArray(t) ? t : []; } catch (e) { return []; }
}
function m90Push(trace, item) { trace.push(item); return trace.length > 30 ? trace.slice(-30) : trace; }
route('GET', '/api/settings/due-unlock-password', {}, async (req, res) => {
  const row = DB.get().prepare("SELECT value FROM settings WHERE key = 'due_unlock_pwd'").get();
  json(res, 200, { configured: !!(row && row.value) });
});
route('PUT', '/api/settings/due-unlock-password', {}, async (req, res, p, body, sess) => {
  if (sess.role !== 'admin') return json(res, 403, { error: '仅管理员可设置交期解锁密码' });
  const db = DB.get();
  if (body.clear) {
    db.prepare("DELETE FROM settings WHERE key = 'due_unlock_pwd'").run();
    DB.addAudit(sess.user_id, sess.username, 'due-pwd', '清除交期解锁密码');
    return json(res, 200, { ok: true, configured: false });
  }
  const pwd = String(body.password || '');
  if (!pwd) return json(res, 400, { error: '密码不能为空（可设简单密码，如 123）' });
  const hash = AU.hashPassword(pwd);
  const ex = db.prepare("SELECT key FROM settings WHERE key = 'due_unlock_pwd'").get();
  if (ex) db.prepare("UPDATE settings SET value = ? WHERE key = 'due_unlock_pwd'").run(hash);
  else db.prepare("INSERT INTO settings (key, value) VALUES ('due_unlock_pwd', ?)").run(hash);
  DB.addAudit(sess.user_id, sess.username, 'due-pwd', '设置/修改交期解锁密码');
  json(res, 200, { ok: true, configured: true });
});
route('POST', '/api/orders/:id/due-lock', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const due = String(body.due_date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return json(res, 400, { error: '请选择有效的交期日期' });
  const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
  const trace = m90Push(m90Trace(o), { t: now, by: sess.username, act: 'due-lock', due: due });
  db.prepare('UPDATE orders SET due_date = ?, lock_trace = ? WHERE id = ?').run(due, JSON.stringify(trace), o.id);
  DB.addAudit(sess.user_id, sess.username, 'due-lock', o.order_no + ' 锁定交期 ' + due);
  json(res, 200, { ok: true, due_date: due, lock_trace: trace });
});
route('POST', '/api/orders/:id/due-unlock', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'due_unlock_pwd'").get();
  if (row && row.value && !AU.verifyPassword(String(body.password || ''), row.value))
    return json(res, 403, { error: '交期解锁密码不正确' });
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
  const trace = m90Push(m90Trace(o), { t: now, by: sess.username, act: 'due-unlock', due: o.due_date || '' });
  db.prepare('UPDATE orders SET lock_trace = ? WHERE id = ?').run(JSON.stringify(trace), o.id);
  DB.addAudit(sess.user_id, sess.username, 'due-unlock', o.order_no + ' 解锁交期');
  json(res, 200, { ok: true, lock_trace: trace });
});
/* 批量下发车间（勾选多单，一次记时间/操作人/下发前状态/SAW版本）；只对未开料/已排好的订单生效 */
route('POST', '/api/orders/dispatch', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map(x => parseInt(x, 10)).filter(Boolean);
  if (!ids.length) return json(res, 400, { error: '请先勾选要下发的订单' });
  const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
  const results = [];
  for (const id of ids) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) { results.push({ id: id, ok: false, error: '订单不存在' }); continue; }
    if (!['已导入', '排版中', '已出料单'].includes(o.status)) {
      results.push({ id: id, ok: false, error: '当前状态「' + o.status + '」不能下发车间' }); continue;
    }
    const trace = m90Push(m90Trace(o), { t: now, by: sess.username, act: 'dispatch',
      prev_status: o.status, v: +body.v || 0, saw: +o.saw_ver || 0 });
    db.prepare("UPDATE orders SET status = '已出料单', status_at = ?, status_by = ?, lock_trace = ? WHERE id = ?")
      .run(now, sess.username, JSON.stringify(trace), o.id);
    DB.addAudit(sess.user_id, sess.username, 'dispatch', o.order_no + ' 下发车间（原状态 ' + o.status + '）');
    results.push({ id: id, ok: true, status: '已出料单', lock_trace: trace });
  }
  json(res, 200, { ok: true, results: results, okCount: results.filter(r => r.ok).length });
});
/* 撤回下发（无需密码，只追加留痕不删历史；车间已开料/打包后禁止撤回） */
route('POST', '/api/orders/:id/dispatch-undo', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const trace = m90Trace(o);
  let lastDispatch = null;
  for (let i = trace.length - 1; i >= 0; i--) {
    if (trace[i].act === 'dispatch') { lastDispatch = trace[i]; break; }
    if (trace[i].act === 'dispatch-undo') break;
  }
  if (!lastDispatch) return json(res, 400, { error: '该订单没有可撤回的下发记录' });
  if (!['已导入', '排版中', '已出料单'].includes(o.status))
    return json(res, 403, { error: '订单已进入「' + o.status + '」，车间可能已开料，不能撤回下发' });
  const now = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
  const back = lastDispatch.prev_status || '排版中';
  const next = m90Push(trace, { t: now, by: sess.username, act: 'dispatch-undo', prev_status: back });
  db.prepare('UPDATE orders SET status = ?, status_at = ?, status_by = ?, lock_trace = ? WHERE id = ?')
    .run(back, now, sess.username, JSON.stringify(next), o.id);
  DB.addAudit(sess.user_id, sess.username, 'dispatch-undo', o.order_no + ' 撤回下发 → ' + back);
  json(res, 200, { ok: true, status: back, lock_trace: next });
});
route('POST', '/api/orders/:id/status', { roles: ['admin', 'designer'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const st = esc(body.status);
  if (!ORDER_STATUSES.includes(st)) return json(res, 400, { error: '状态不合法' });
  db.prepare("UPDATE orders SET status = ?, status_at = datetime('now','localtime'), status_by = ? WHERE id = ?").run(st, sess.username, o.id);
  DB.addAudit(sess.user_id, sess.username, 'order-status', o.order_no + '：' + o.status + ' → ' + st);
  json(res, 200, { ok: true });
});
route('DELETE', '/api/orders/:id', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  /* 密码确认：验证当前登录管理员自己的密码，防止误点/他人乱删 */
  const u = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(sess.user_id);
  if (!u || !AU.verifyPassword(String(body.password || ''), u.pass_hash)) {
    DB.addAudit(sess.user_id, sess.username, 'order-delete-fail', '删除订单 ' + o.order_no + ' 被拒（密码不对）');
    return json(res, 403, { error: '密码不正确，删除被拒绝' });
  }
  /* 影响面统计（入库级联删除：附件/排版项目/打包数据全部随订单删除） */
  const stats = {
    files: db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ?').get(o.id).n,
    nesting: db.prepare('SELECT COUNT(*) AS n FROM projects WHERE order_id = ?').get(o.id).n,
    panels: db.prepare('SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ?').get(o.id).n,
    packed: db.prepare('SELECT COALESCE(SUM(packed_qty),0) AS n FROM pack_panels WHERE order_id = ?').get(o.id).n,
    bundles: db.prepare('SELECT COUNT(*) AS n FROM pack_bundles WHERE order_id = ? AND bundle_no > 0').get(o.id).n,
  };
  db.prepare('DELETE FROM orders WHERE id = ?').run(o.id);
  /* 磁盘附件目录一并清理（数据库级联删了记录，文件也要删） */
  const dir = path.join(DB.dirs().filesDir, 'o' + o.id);
  try { if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 目录残留不影响订单删除 */ }
  DB.addAudit(sess.user_id, sess.username, 'order-delete', '删除订单 ' + o.order_no + '（密码确认；附件' + stats.files + '个、排版' + stats.nesting + '个、捆包' + stats.bundles + '捆、板件' + stats.panels + '件/已打包' + stats.packed + '件一并删除）');
  json(res, 200, { ok: true, stats: stats });
});

/* 补单板件明细（M1-59 全字段：原始 32 列与 order_items 独立列双写） */
const RAW_CSV_COLS = ['板号', '项目地址', '房间', '柜体', '板件名称', '材质', '颜色', '成品长度', '成品宽度', '厚度', '数量', '成品面积(㎡)', '纹理', '开门方向', '板件备注', '对纹组', '前封边', '后封边', '左封边', '右封边', '异形', '板件条码', '客户', '房间备注', '板件名称(不含房间柜体)', '订单备注', '孔槽数量', '门板', '铰链数据', '高光板', '特殊工艺', '订单号'];
const ITEM_INSERT_SQL = 'INSERT INTO order_items (order_id, pid, name, L, W, T, qty, material, grain, edge, note, grain_group, order_name, module, cabinet, color, barcode, product_no, special, door, special_process, raw_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
function itemFullVals(it) {
  const raw = Array.isArray(it.raw) ? it.raw : (Array.isArray(it.raw_json) ? it.raw_json : null);
  let rawText = '';
  if (raw) rawText = JSON.stringify(raw);
  else if (typeof it.raw_json === 'string') rawText = it.raw_json;
  const g = k => { const i = RAW_CSV_COLS.indexOf(k); return i >= 0 && raw && raw[i] != null ? String(raw[i]).trim() : ''; };
  return {
    order_name: esc(it.order_name || g('项目地址')),
    module: esc(it.module || g('房间')),
    cabinet: esc(it.cabinet || g('柜体')),
    color: esc(it.color || g('颜色')),
    barcode: esc(it.barcode || g('板件条码')),
    product_no: esc(it.product_no || g('板号')),
    special: esc(it.special || g('异形')),
    door: esc(it.door || g('门板')),
    special_process: esc(it.special_process || g('特殊工艺')),
    raw_json: rawText,
  };
}
/* 手工录入板件生成新条码（13 位纯数字，与正单条码区分；从正单导入则保留原条码） */
function genSupplementBarcode(db) {
  const d = new Date();
  const ymd = String(d.getFullYear()).slice(-2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const chk = db.prepare('SELECT 1 FROM order_items WHERE barcode = ?');
  for (let i = 0; i < 30; i++) {
    const bc = '9' + ymd + String(Math.floor(Math.random() * 1e6)).padStart(6, '0').slice(-6);
    if (!chk.get(bc)) return bc;
  }
  return '9' + ymd + String(Date.now()).slice(-6);
}
function itemInsertArgs(db, oid, pid, body) {
  const f = itemFullVals(body);
  return [oid, pid, esc(body.name).trim() || '板件' + pid,
    parseInt(body.L, 10), parseInt(body.W, 10), esc(body.T) || '18',
    Math.max(1, parseInt(body.qty || 1, 10)),
    esc(body.material), esc(body.grain), esc(body.edge), esc(body.note), esc(body.grain_group),
    f.order_name, f.module, f.cabinet, f.color,
    f.barcode || genSupplementBarcode(db), f.product_no, f.special, f.door, f.special_process, f.raw_json];
}
route('POST', '/api/orders/:id/items', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const L = parseInt(body.L, 10), W = parseInt(body.W, 10);
  if (!(L > 0 && W > 0)) return json(res, 400, { error: '尺寸不合法（长宽必须是正整数 mm）' });
  const qty = Math.max(1, parseInt(body.qty || 1, 10));
  const cnt = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(o.id).n;
  const ins = db.prepare(ITEM_INSERT_SQL);
  const items = [];
  db.exec('BEGIN');
  try {
    for (let i = 0; i < qty; i++) {
      const pid = String(cnt + i + 1).padStart(3, '0');
      const args = itemInsertArgs(db, o.id, pid, Object.assign({}, body, { qty: 1 }));
      ins.run(...args);
      items.push(pid);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: '添加失败：' + e.message }); }
  DB.addAudit(sess.user_id, sess.username, 'order-item-add', o.order_no + ' 添加板件 ×' + qty);
  json(res, 200, { ok: true, pids: items });
});
/* 补单板件批量导入（从正单勾选板件：raw 带原 32 列，条码与原板件保持一致） */
route('POST', '/api/orders/:id/items/import', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return json(res, 400, { error: '没有要导入的板件' });
  if (items.length > 500) return json(res, 400, { error: '一次最多导入 500 块板件' });
  for (const it of items) {
    if (!(parseInt(it.L, 10) > 0 && parseInt(it.W, 10) > 0)) {
      return json(res, 400, { error: '尺寸不合法（长宽必须是正整数 mm）' });
    }
  }
  const insert = db.prepare(ITEM_INSERT_SQL);
  let cnt = db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(o.id).n;
  const pids = [];
  db.exec('BEGIN');
  try {
    for (const it of items) {
      const pid = String(++cnt).padStart(3, '0');
      insert.run(...itemInsertArgs(db, o.id, pid, it));
      pids.push(pid);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: '导入失败：' + e.message }); }
  DB.addAudit(sess.user_id, sess.username, 'order-items-import', o.order_no + ' 导入板件 ×' + pids.length);
  json(res, 200, { ok: true, pids: pids, count: pids.length });
});
/* 编辑单块补单板件全字段（含项目地址/颜色/区域/条码/原始 32 列） */
route('PUT', '/api/orders/:id/items/:itemId', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const it = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(parseInt(p.itemId, 10), o.id);
  if (!it) return json(res, 404, { error: '板件不存在' });
  if (body.L != null || body.W != null) {
    const L = parseInt(body.L != null ? body.L : it.L, 10), W = parseInt(body.W != null ? body.W : it.W, 10);
    if (!(L > 0 && W > 0)) return json(res, 400, { error: '尺寸不合法（长宽必须是正整数 mm）' });
  }
  const f = itemFullVals(body);
  const merged = Object.assign({
    name: it.name, L: it.L, W: it.W, T: it.T, qty: it.qty,
    material: it.material, grain: it.grain, edge: it.edge, note: it.note, grain_group: it.grain_group,
  }, body);
  const hasRaw = !!(body.raw || body.raw_json);
  /* 传了 raw（32 列整行）→ 基础字段与独立列均以 raw 为准（允许清空某字段） */
  if (hasRaw) {
    const ra = Array.isArray(body.raw) ? body.raw : (Array.isArray(body.raw_json) ? body.raw_json : []);
    const g = k => { const i = RAW_CSV_COLS.indexOf(k); return i >= 0 && ra[i] != null ? String(ra[i]).trim() : ''; };
    if (body.name == null) merged.name = g('板件名称') || it.name;
    if (body.L == null) merged.L = g('成品长度') || it.L;
    if (body.W == null) merged.W = g('成品宽度') || it.W;
    if (body.T == null) merged.T = g('厚度') || it.T;
    if (body.qty == null) merged.qty = g('数量') || it.qty;
    merged.material = g('材质'); merged.grain = g('纹理');
    merged.edge = ['前封边', '后封边', '左封边', '右封边'].map(k => g(k) || '0').join('|');
    merged.note = g('板件备注'); merged.grain_group = g('对纹组');
  }
  const pick = (k, v) => hasRaw ? v : (body[k] != null ? esc(body[k]) : it[k]);
  db.prepare('UPDATE order_items SET name=?, L=?, W=?, T=?, qty=?, material=?, grain=?, edge=?, note=?, grain_group=?, order_name=?, module=?, cabinet=?, color=?, barcode=?, product_no=?, special=?, door=?, special_process=?, raw_json=? WHERE id=?')
    .run(esc(merged.name).trim() || it.name, parseInt(merged.L, 10), parseInt(merged.W, 10),
      esc(merged.T) || '18', Math.max(1, parseInt(merged.qty || 1, 10)),
      esc(merged.material), esc(merged.grain), esc(merged.edge), esc(merged.note), esc(merged.grain_group),
      pick('order_name', f.order_name), pick('module', f.module), pick('cabinet', f.cabinet), pick('color', f.color),
      pick('barcode', f.barcode), pick('product_no', f.product_no), pick('special', f.special),
      pick('door', f.door), pick('special_process', f.special_process),
      f.raw_json || it.raw_json, it.id);
  DB.addAudit(sess.user_id, sess.username, 'order-item-edit', o.order_no + ' 编辑板件 ' + it.pid);
  json(res, 200, { ok: true, item: db.prepare('SELECT * FROM order_items WHERE id = ?').get(it.id) });
});
route('DELETE', '/api/orders/:id/items/:itemId', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const it = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(parseInt(p.itemId, 10), parseInt(p.id, 10));
  if (!it) return json(res, 404, { error: '板件不存在' });
  db.prepare('DELETE FROM order_items WHERE id = ?').run(it.id);
  DB.addAudit(sess.user_id, sess.username, 'order-item-del', '删除板件 ' + it.name);
  json(res, 200, { ok: true });
});

/* 订单附件：raw 上传（POST body=文件字节，?name=原名&kind=），下载 GET */
route('POST', '/api/orders/:id/files', {}, async (req, res, p, body, sess, url) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const buf = await readBody(req, 50 * 1024 * 1024);
  if (!buf.length) return json(res, 400, { error: '文件内容为空' });
  const orig = path.basename(url.searchParams.get('name') || '未命名.xlsx');
  const kind = esc(url.searchParams.get('kind') || 'checklist');
  /* 清单转换覆盖保护（M1-56/57）：来自一键导入的 checklist 覆盖，
     ① 若已有排版/已开大板/打包数据，必须先经过前端影响面确认（confirm=1）；
     ② 若订单状态不是「已导入」，必须输入管理员在「系统设置」设的共享覆盖密码（X-Overwrite-Password 头）；
     其它上传路径行为不变，零波及开料排版。 */
  if (url.searchParams.get('from') === 'convert' && kind === 'checklist') {
    if (url.searchParams.get('confirm') !== '1') {
      const impact = orderImpact(db, o);
      if (impact && impact.risky) {
        return json(res, 409, { error: '该订单已有排版/开料/打包数据，请先在「清单转换」确认影响面后再覆盖', impact: impact });
      }
    }
    if (o.status !== '已导入') {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'cv_overwrite_pwd'").get();
      if (!row || !row.value) {
        return json(res, 403, { error: '管理员尚未设置覆盖密码，禁止覆盖「' + o.status + '」状态的订单', code: 'PWD_NOT_SET' });
      }
      if (!AU.verifyPassword(req.headers['x-overwrite-password'], row.value)) {
        return json(res, 403, { error: '覆盖密码不正确', code: 'PWD_WRONG' });
      }
    }
  }
  const ext = path.extname(orig) || '.bin';
  const stored = 'o' + o.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + ext;
  const dir = path.join(DB.dirs().filesDir, 'o' + o.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, stored), buf);
  const ver = (db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ? AND kind = ?').get(o.id, kind).n) + 1;
  db.prepare('INSERT INTO order_files (order_id, kind, orig_name, stored_name, size, version, uploaded_by) VALUES (?,?,?,?,?,?,?)')
    .run(o.id, kind, orig, stored, buf.length, ver, sess.username);
  // 排版产出（saw|label|pdf|zip|quote）同步记入 exports 表，供产出历史追溯
  /* 产出归档（saw/pdf/zip）记录进 exports 表；checklist 清单附件与 M1-17 转换的 csv-src/cnc-csv 存档不进 */
  if (kind === 'saw' || kind === 'pdf' || kind === 'zip') {
    db.prepare('INSERT INTO exports (order_id, kind, file_name, stored_name, created_by) VALUES (?,?,?,?,?)')
      .run(o.id, kind, orig, stored, sess.username);
  }
  DB.addAudit(sess.user_id, sess.username, 'file-upload', o.order_no + ' 上传 ' + orig + '（' + Math.round(buf.length / 1024) + 'KB）');
  json(res, 200, { ok: true, size: buf.length, version: ver });
});
route('GET', '/api/files/:fileId', {}, async (req, res, p, body, sess) => {
  const f = DB.get().prepare('SELECT * FROM order_files WHERE id = ?').get(parseInt(p.fileId, 10));
  if (!f) return json(res, 404, { error: '文件不存在' });
  const file = path.join(DB.dirs().filesDir, 'o' + f.order_id, f.stored_name);
  if (!fs.existsSync(file)) return json(res, 404, { error: '文件丢失' });
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.orig_name),
  });
  fs.createReadStream(file).pipe(res);
});

/* 排版项目存储（M1-4 后端已就绪，前端接入在 M1-4） */
route('GET', '/api/orders/:id/project', {}, async (req, res, p) => {
  const row = DB.get().prepare('SELECT * FROM projects WHERE order_id = ? ORDER BY version DESC LIMIT 1').get(parseInt(p.id, 10));
  json(res, 200, { project: row ? { json: JSON.parse(row.json), version: row.version, saved_by: row.saved_by, saved_at: row.saved_at } : null });
});
route('PUT', '/api/orders/:id/project', { bodyLimit: 64 * 1024 * 1024 }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10));
  if (!o) return json(res, 404, { error: '订单不存在' });
  const text = typeof body.json === 'string' ? body.json : (body.json == null ? '' : JSON.stringify(body.json));
  if (!text) return json(res, 400, { error: '缺少项目数据' });
  if (text.length > 30 * 1024 * 1024) return json(res, 400, { error: '项目数据过大' });
  const ver = (db.prepare('SELECT COUNT(*) AS n FROM projects WHERE order_id = ?').get(o.id).n) + 1;
  db.prepare('INSERT INTO projects (order_id, json, version, saved_by) VALUES (?,?,?,?)').run(o.id, text, ver, sess.username);
  autoStatus(db, o.id, '排版中');   // 有排版记录 → 排板中（只前进，已打包/已发货不受影响）
  /* M1-13 开料进度：每次保存重算（勾「已开料」就打勾保存，统计随项目走），并联动状态 */
  const o2 = db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
  const cstats = computeCutStats(text);
  db.prepare("UPDATE orders SET cut_stats = ? WHERE id = ?").run(cstats ? JSON.stringify(cstats) : '', o.id);
  /* M1-89 产线调整后无需手点「一键重算」：保存排版项目即按项目实际产线归属刷新面积统计，
     订单列表「产线/开料」与详情「材质×去向面积统计」始终与车间排版一致；回写确认制与导出链不变 */
  const astats = computeAreaStatsFromProject(text);
  if (astats) db.prepare("UPDATE orders SET area_stats = ? WHERE id = ?").run(JSON.stringify(astats), o.id);
  /* M1-87 整线完成状态跟随实时逐张勾开：某产线全勾开→自动=1，取消任意一张→自动回落=0，
     无需再手动点「指定完成 / 取消」；无该产线记录时不改动原标记。 */
  if (cstats && Array.isArray(cstats.routes)) {
    const syncLine = (kw, col) => {
      const rs = cstats.routes.filter(r => String(r.route || '').includes(kw));
      if (!rs.length) return;
      const tot = rs.reduce((s, r) => s + (+r.total || 0), 0);
      const cut = rs.reduce((s, r) => s + (+r.cut || 0), 0);
      db.prepare('UPDATE orders SET ' + col + ' = ? WHERE id = ?').run(tot > 0 && cut >= tot ? 1 : 0, o.id);
    };
    syncLine('电子锯', 'saw_done');
    syncLine('雕刻机', 'cnc_cut');
  }
  const stTarget = cutStatusTarget(o2 ? o2.status : '', cstats);
  if (stTarget && stTarget !== (o2 && o2.status)) {
    db.prepare("UPDATE orders SET status = ?, status_at = datetime('now','localtime'), status_by = ? WHERE id = ?").run(stTarget, 'system', o.id);
    DB.addAudit(sess.user_id, sess.username, 'auto-status', o.order_no + ' 开料进度联动 → ' + stTarget + '（已开 ' + (cstats ? cstats.cut : 0) + '/' + (cstats ? cstats.total : 0) + ' 张大板）');
  }
  DB.addAudit(sess.user_id, sess.username, 'project-save', o.order_no + ' 保存排版项目 v' + ver);
  json(res, 200, { ok: true, version: ver, status: stTarget || (o2 && o2.status) || '', cut_stats: cstats });
});

/* ===== M1-42 AI 工具（原报价模块改造）：料单转换（生产加工单/报价单） =====
 * 数据源 = 订单的 csv-src 附件（清单转换导入的原始样表 CSV）
 * 链路：runner(ai_tools/run_convert.py) 构造中间料单 -> 调用两个转换工具源码 -> verify 对账
 * 产物归档 order_files kind='quote' + exports 表；verify 不过不交付 */
const { spawnSync } = require('child_process');
/* Python 探测（M1-46 修复：服务进程 PATH 里往往没有 python——后台启动/开机自启的
 * 环境与管理员 cmd 不同，不能依赖 'python' 命令名。懒探测一次并缓存：
 * 1) FMS_PYTHON 环境变量 2) 常见安装位置 3) where 兜底（排除商店 stub），
 * 每个候选跑 `import openpyxl` 验证，第一个通过的采用。员工电脑零安装。 */
let AT_PY = null;
let AT_PY_WHY = '';
function findPython() {
  if (AT_PY) return AT_PY;
  const cands = [];
  if (process.env.FMS_PYTHON) cands.push(process.env.FMS_PYTHON);
  for (const v of ['313', '312', '311', '310']) {
    cands.push('C:\\Program Files\\Python' + v + '\\python.exe');
    cands.push('C:\\Python' + v + '\\python.exe');
    cands.push(path.join(process.env.LOCALAPPDATA || '?', 'Programs', 'Python', 'Python' + v, 'python.exe'));
  }
  cands.push('C:\\Program Files\\Python\\python.exe');
  try {
    const w = spawnSync('where.exe', ['python'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (w.status === 0) {
      String(w.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).forEach(p => {
        if (!/windowsapps/i.test(p) && !cands.includes(p)) cands.push(p);
      });
    }
  } catch (e) { }
  for (const c of cands) {
    if (!c || !fs.existsSync(c)) continue;
    const t = spawnSync(c, ['-c', 'import openpyxl'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    AT_PY_WHY = c + '（openpyxl ' + (t.status === 0 ? 'OK）' : '缺失）');
    if (t.status === 0) { AT_PY = c; return AT_PY; }
  }
  AT_PY = 'python';
  AT_PY_WHY = '未探测到带 openpyxl 的 Python（候选：' + cands.filter(Boolean).length + ' 个）';
  return AT_PY;
}
const AT_TOOLS_DIR = path.join(__dirname, '..', 'ai_tools');
const AT_DEFAULT_KWS = {
  double: '六面油漆,柜门,房门,门板,抽面,横隔板,顶板,底板,中立板,左立板,右立板,移门,6面油漆,侧板,层板',
  special: '格栅,圆弧,小边框,钉线条,造型,拉槽,花格',
};
function atKws(db, which) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get('at_' + which + '_kws');
  return row && String(row.value).trim() !== '' ? String(row.value) : AT_DEFAULT_KWS[which];
}
route('GET', '/api/aitools/settings', {}, async (req, res) => {
  const db = DB.get();
  json(res, 200, { double_kws: atKws(db, 'double'), special_kws: atKws(db, 'special') });
});
route('PUT', '/api/aitools/settings', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get();
  const ups = [];
  [['double_kws', 'double'], ['special_kws', 'special']].forEach(([k, w]) => {
    if (typeof body[k] === 'string') {
      if (body[k].length > 4000) return;
      db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('at_' + w + '_kws', body[k]);
      ups.push(k);
    }
  });
  if (!ups.length) return json(res, 400, { error: '没有要保存的内容' });
  DB.addAudit(sess.user_id, sess.username, 'aitools-settings', 'AI 工具关键字更新：' + ups.join('/'));
  json(res, 200, { ok: true });
});
/* 订单列表（带 csv-src 附件标记 + quote 产物数）：AI 工具页选单用 */
route('GET', '/api/aitools/orders', {}, async (req, res, p, body, sess, url) => {
  const db = DB.get();
  const kw = esc(url.searchParams.get('kw') || '').trim();
  let sql = "SELECT o.id, o.order_no, o.customer, o.address, o.designer, o.status," +
    " (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id AND f.kind = 'csv-src') AS csv_n," +
    " (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id AND f.kind = 'quote') AS prod_n," +
    " (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id AND f.kind = 'final_quote') AS fq_n," +
    " (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id AND f.kind = 'hardware') AS hw_n" +
    ' FROM orders o';
  const args = [];
  if (kw) { sql += ' WHERE (o.order_no LIKE ? OR o.address LIKE ? OR o.customer LIKE ? OR o.designer LIKE ?)'; const k = '%' + kw + '%'; args.push(k, k, k, k); }
  sql += ' ORDER BY o.id DESC LIMIT 200';
  const list = db.prepare(sql).all(...args);
  json(res, 200, { orders: list });
});
/* 某订单的生成产物列表（报价单/生产加工单/合并生产单，统一走产物历史下载） */
route('GET', '/api/aitools/orders/:id/products', {}, async (req, res, p) => {
  const db = DB.get();
  const list = db.prepare("SELECT id, orig_name, size, version, uploaded_by, uploaded_at FROM order_files WHERE order_id = ? AND kind IN ('quote','merged_prod') ORDER BY id DESC").all(parseInt(p.id, 10));
  json(res, 200, { products: list });
});
/* 执行转换：tool = prod 生产加工单 | quote 报价单 */
/* 常驻 Python 工作进程管理（M1-46）：只 spawn 一次，JSON 行协议，串行排队。
 * 背景：服务进程反复 spawn 短命 python 在部分环境偶发退出码 5/ENOENT 且无输出；
 * 常驻进程同时把转换从"每次冷启动 2~3 秒"降到毫秒级。 */
let AT_WORKER = null;          // { proc, buf, stderrTail, ready }
let AT_QUEUE = Promise.resolve();   // 串行队列

function atWorkerKill(reason) {
  if (!AT_WORKER) return;
  console.error('[aitools] worker 终止：' + reason);
  try { AT_WORKER.proc.kill(); } catch (e) { }
  AT_WORKER = null;
}

function atWorkerStart() {
  const py = findPython();
  const proc = require('child_process').spawn(py, ['-X', 'utf8', path.join(AT_TOOLS_DIR, 'worker.py')], {
    cwd: AT_TOOLS_DIR, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  AT_WORKER = { proc, buf: '', stderrTail: '', ready: false, py };
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    const w = AT_WORKER; if (!w) return;
    w.buf += chunk;
    let i;
    while ((i = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, i).trim();
      w.buf = w.buf.slice(i + 1);
      if (!line) continue;
      let obj = null;
      try { obj = JSON.parse(line); } catch (e) { continue; }
      if (obj && obj.ready !== undefined && !w.ready) {
        w.ready = true;
        if (!obj.ready) {
          const msg = obj.error || '依赖自检失败';
          atWorkerKill('自检失败：' + msg);
          if (w._readyReject) { w._readyReject(new Error('Python 工作进程依赖自检失败：' + msg + '（PY=' + w.py + '）')); w._readyReject = null; }
        } else if (w._readyResolve) { w._readyResolve(); w._readyResolve = null; }
        continue;
      }
      if (w._pending && obj && obj.id === w._pending.id) {
        const pnd = w._pending; w._pending = null;
        clearTimeout(pnd.timer);
        pnd.resolve(obj);
      }
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', chunk => {
    if (!AT_WORKER) return;
    AT_WORKER.stderrTail = (AT_WORKER.stderrTail + chunk).slice(-2000);
  });
  proc.on('exit', (code, signal) => {
    const w = AT_WORKER;
    if (w && w.proc === proc) {
      console.error('[aitools] worker 退出 code=' + code + ' signal=' + signal + ' stderr_tail=' + w.stderrTail.slice(-300));
      AT_WORKER = null;
      if (w._pending) { const p = w._pending; w._pending = null; clearTimeout(p.timer); p.reject(new Error('Python 工作进程意外退出（code ' + code + '）。' + w.stderrTail.slice(-200))); }
      if (w._readyReject) { w._readyReject(new Error('Python 工作进程启动即退出（code ' + code + '）。' + w.stderrTail.slice(-200))); w._readyReject = null; }
    }
  });
  proc.on('error', err => {
    const w = AT_WORKER;
    if (w && w.proc === proc) {
      console.error('[aitools] worker 进程错误：' + err.message);
      AT_WORKER = null;
      if (w._pending) { const p = w._pending; w._pending = null; clearTimeout(p.timer); p.reject(new Error('Python 工作进程错误：' + err.message + '（PY=' + py + '）')); }
      if (w._readyReject) { w._readyReject(new Error('Python 工作进程无法启动：' + err.message + '（PY=' + py + '，探测：' + AT_PY_WHY + '）')); w._readyReject = null; }
    }
  });
  return AT_WORKER;
}

function atWorkerConvert(reqObj, timeoutMs) {
  // 串行排队 + 就绪等待 + 超时
  const doIt = () => new Promise((resolve, reject) => {
    if (!AT_WORKER || AT_WORKER.proc.killed) atWorkerStart();
    const w = AT_WORKER;
    const onReady = () => {
      const id = ++atWorkerSeq;
      w._pending = {
        id,
        resolve: resolve,
        timer: setTimeout(() => {
          w._pending = null;
          atWorkerKill('转换超时（' + Math.round(timeoutMs / 1000) + 's）');
          reject(new Error('转换超时（' + Math.round(timeoutMs / 1000) + ' 秒），已重置转换服务，请重试'));
        }, timeoutMs),
      };
      w.proc.stdin.write(JSON.stringify({ id, cmd: 'convert', ...reqObj }) + '\n');
    };
    if (w.ready) { onReady(); return; }
    w._readyResolve = onReady;
    w._readyReject = reject;
    setTimeout(() => {
      if (w._readyReject) { const r = w._readyReject; w._readyReject = null; r(new Error('Python 工作进程就绪超时（PY=' + w.py + '，探测：' + AT_PY_WHY + '）')); }
    }, 30000).unref();
  });
  // 杀毒实时保护会间歇性拦截 python 启动（退出码 5 无输出、无法稳定复现）——
  // 启动类失败按 1s/3s/6s 退避自动重试（最多 4 次尝试）
  const START_FAIL = /启动即退出|无法启动|就绪超时/;
  const withRetry = (attempt) => {
    if (attempt >= 4) return doIt();
    return doIt().catch(e => {
      if (!START_FAIL.test(e.message)) throw e;
      const delay = [1000, 3000, 6000][attempt] || 6000;
      return new Promise((res2, rej2) => setTimeout(() => withRetry(attempt + 1).then(res2, rej2), delay));
    });
  };
  const run = AT_QUEUE.then(() => withRetry(0), () => withRetry(0));   // 前一个失败也继续
  AT_QUEUE = run.catch(() => { });
  return run;
}
let atWorkerSeq = 0;

route('POST', '/api/aitools/convert', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const tool = body.tool === 'prod' ? 'prod' : (body.tool === 'quote' ? 'quote' : '');
  if (!tool) return json(res, 400, { error: 'tool 必须是 prod 或 quote' });
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(body.order_id, 10) || 0);
  if (!o) return json(res, 404, { error: '订单不存在' });
  const src = db.prepare("SELECT * FROM order_files WHERE order_id = ? AND kind = 'csv-src' ORDER BY id DESC LIMIT 1").get(o.id);
  if (!src) return json(res, 400, { error: '该订单没有原始清单（csv-src）附件，请先在「清单转换」导入' });
  const srcPath = path.join(DB.dirs().filesDir, 'o' + o.id, src.stored_name);
  if (!fs.existsSync(srcPath)) return json(res, 400, { error: '原始清单文件丢失，请重新导入' });
  const dk = typeof body.double_kws === 'string' && body.double_kws.trim() !== '' ? body.double_kws : atKws(db, 'double');
  const sk = typeof body.special_kws === 'string' && body.special_kws.trim() !== '' ? body.special_kws : atKws(db, 'special');
  const outDir = path.join(DB.dirs().filesDir, 'o' + o.id, 'ai_out');
  fs.mkdirSync(outDir, { recursive: true });
  let r;
  try {
    r = await atWorkerConvert({
      tool, src: srcPath, outdir: outDir,
      address: o.address, order_no: o.order_no,
      designer: o.designer || '', customer: o.customer || '',
      double_kws: dk, special_kws: sk,
    }, 5 * 60 * 1000);
    console.error('[aitools] worker转换 tool=' + tool + ' ok=' + r.ok + ' rows=' + (r.rows || 0) + ' stderr_tail=' + ((AT_WORKER && AT_WORKER.stderrTail) || '').slice(-200));
  } catch (e) {
    return json(res, 500, { error: '转换服务异常：' + e.message });
  }
  if (!r.ok || !r.abs_path || !fs.existsSync(r.abs_path)) {
    return json(res, 422, { error: r.error || '内置数据对账未通过，输出不交付，请检查原始清单数据', verify_lines: r.verify_lines || [] });
  }
  /* 产物归档：复制进 files 目录 + order_files(kind=quote) + exports */
  const stored = 'o' + o.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.xlsx';
  const fileDir = path.join(DB.dirs().filesDir, 'o' + o.id);
  fs.mkdirSync(fileDir, { recursive: true });
  fs.copyFileSync(r.abs_path, path.join(fileDir, stored));
  const ver = (db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ? AND kind = ?').get(o.id, 'quote').n) + 1;
  db.prepare('INSERT INTO order_files (order_id, kind, orig_name, stored_name, size, version, uploaded_by) VALUES (?,?,?,?,?,?,?)')
    .run(o.id, 'quote', r.file_name, stored, fs.statSync(path.join(fileDir, stored)).size, ver, sess.username);
  db.prepare('INSERT INTO exports (order_id, kind, file_name, stored_name, created_by) VALUES (?,?,?,?,?)')
    .run(o.id, 'quote', r.file_name, stored, sess.username);
  try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (e) { }
  DB.addAudit(sess.user_id, sess.username, 'aitools-convert', o.order_no + ' 生成 ' + r.file_name + '（' + (r.stats && r.stats.total_rows || r.rows) + ' 板件）');
  json(res, 200, { ok: true, file_id: (db.prepare('SELECT id FROM order_files WHERE stored_name = ?').get(stored) || {}).id, file_name: r.file_name, rows: r.rows, stats: r.stats });
});

/* ===== M1-94 AI 工具增强：订单一屏查 + 规则优先问答 + OpenAI 兼容接口（用量可控） =====
   全部只读业务数据：不碰排版引擎/导出链/订单状态/表结构，仅用 settings 存接口配置与调用计数。 */
const AT_LLM_CFG_KEY = 'at_llm_cfg';
const AT_LLM_USE_KEY = 'at_llm_usage';
const AT_DAILY_DEFAULT = 20;        // 每人每日 Key 问答上限
const AT_GLOBAL_DAILY_CAP = 200;    // 全厂每日硬上限（安全网）

function atToday() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function atNormBaseUrl(u) {
  /* 兼容用户直接粘贴完整端点：自动去掉尾部 /chat/completions，统一保留到 /v1 */
  return String(u || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}
function atLlmCfg(db) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(AT_LLM_CFG_KEY);
  let c = {};
  try { c = row && row.value ? JSON.parse(row.value) : {}; } catch (e) { c = {}; }
  return {
    base_url: atNormBaseUrl(c.base_url),
    model: String(c.model || '').trim(),
    api_key: String(c.api_key || ''),
    daily_limit: Math.min(200, Math.max(1, parseInt(c.daily_limit, 10) || AT_DAILY_DEFAULT)),
    enabled: c.enabled !== false,
  };
}
function atLlmUsage(db, today) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(AT_LLM_USE_KEY);
  let u = {};
  try { u = row && row.value ? JSON.parse(row.value) : {}; } catch (e) { u = {}; }
  const day = u[today] || { total: 0, by: {} };
  return { all: u, day: { total: day.total || 0, by: day.by || {} } };
}
function atSaveUsage(db, today, all, day, user) {
  day.total = (day.total || 0) + 1;
  day.by = day.by || {};
  day.by[user] = (day.by[user] || 0) + 1;
  all[today] = day;
  const keys = Object.keys(all).sort().slice(-7);
  const trimmed = {};
  keys.forEach(k => { trimmed[k] = all[k]; });
  db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(AT_LLM_USE_KEY, JSON.stringify(trimmed));
}

/* 单订单只读状态聚合（供「一屏查」与规则问答共用） */
function atOrderStatus(db, o) {
  const files = db.prepare('SELECT id, kind, orig_name, size, uploaded_at FROM order_files WHERE order_id = ? ORDER BY id DESC').all(o.id);
  const csvSrc = files.find(f => f.kind === 'csv-src') || null;
  const quotes = files.filter(f => f.kind === 'quote');
  const quoteFile = quotes.find(f => /报价/.test(f.orig_name)) || null;
  const prodFile = quotes.find(f => /生产加工单|生产单/.test(f.orig_name)) || null;
  const mergedFile = files.find(f => f.kind === 'merged_prod') || null;
  const finalQuotes = files.filter(f => f.kind === 'final_quote');
  const hardwares = files.filter(f => f.kind === 'hardware');
  const finalQuoteN = finalQuotes.length;
  const hardwareN = hardwares.length;
  const proj = db.prepare('SELECT version, saved_at, saved_by FROM projects WHERE order_id = ? ORDER BY version DESC LIMIT 1').get(o.id) || null;
  const bundles = db.prepare('SELECT COUNT(*) AS n FROM pack_bundles WHERE order_id = ?').get(o.id).n;
  const panelN = db.prepare('SELECT COUNT(*) AS n FROM pack_panels WHERE order_id = ?').get(o.id).n;
  const trace = m90Trace(o);
  let dueLocked = false, dispatch = null;
  trace.forEach(t => {
    if (t.act === 'due-lock') dueLocked = true;
    else if (t.act === 'due-unlock') dueLocked = false;
    else if (t.act === 'dispatch') dispatch = t;
    else if (t.act === 'dispatch-undo') dispatch = null;
  });
  let mat = {};
  try { mat = o.mat_ready ? JSON.parse(o.mat_ready) : {}; } catch (e) { mat = {}; }
  const issues = [];
  if (!csvSrc) issues.push('缺原始清单');
  if (!proj) issues.push('缺排版项目');
  if (!quoteFile) issues.push('缺报价单');
  if (!prodFile) issues.push('缺生产加工单');
  if (!o.designer) issues.push('未填设计师');
  if (!o.due_date) issues.push('未设交期');
  else if (!dueLocked) issues.push('交期未锁定');
  return {
    id: o.id, order_no: o.order_no, address: o.address, customer: o.customer,
    designer: o.designer || '', status: o.status, status_at: o.status_at,
    due_date: o.due_date || '', due_locked: dueLocked,
    cnc_cut: !!o.cnc_cut, saw_done: !!o.saw_done, saw_ver: o.saw_ver || 0,
    dispatch: dispatch ? { at: dispatch.t, by: dispatch.by } : null,
    csv_src: csvSrc ? { id: csvSrc.id, orig_name: csvSrc.orig_name, uploaded_at: csvSrc.uploaded_at } : null,
    project: proj ? { version: proj.version, saved_at: proj.saved_at, saved_by: proj.saved_by } : null,
    quote_file: quoteFile ? { id: quoteFile.id, orig_name: quoteFile.orig_name, uploaded_at: quoteFile.uploaded_at } : null,
    prod_file: prodFile ? { id: prodFile.id, orig_name: prodFile.orig_name, uploaded_at: prodFile.uploaded_at } : null,
    merged_file: mergedFile ? { id: mergedFile.id, orig_name: mergedFile.orig_name, uploaded_at: mergedFile.uploaded_at } : null,
    final_quote_n: finalQuoteN, hardware_n: hardwareN,
    final_quote_file: finalQuotes[0] ? { id: finalQuotes[0].id, orig_name: finalQuotes[0].orig_name, uploaded_at: finalQuotes[0].uploaded_at } : null,
    hardware_file: hardwares[0] ? { id: hardwares[0].id, orig_name: hardwares[0].orig_name, uploaded_at: hardwares[0].uploaded_at } : null,
    bundles: bundles, pack_panels: panelN, mat_ready: mat, issues: issues,
    csv_stale: !!(csvSrc && quoteFile && csvSrc.uploaded_at > quoteFile.uploaded_at),
  };
}
/* 状态一屏查：按关键字模糊找订单，或按 id 直取 */
route('GET', '/api/aitools/orders/:id/status', {}, async (req, res, p) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(p.id, 10) || 0);
  if (!o) return json(res, 404, { error: '订单不存在' });
  json(res, 200, { status: atOrderStatus(db, o) });
});
route('GET', '/api/aitools/order-status', {}, async (req, res, p, body, sess, url) => {
  const db = DB.get();
  const kw = String(url.searchParams.get('kw') || '').trim();
  if (!kw) return json(res, 400, { error: '请输入订单号、地址或客户' });
  const like = '%' + kw + '%';
  const list = db.prepare('SELECT * FROM orders WHERE order_no LIKE ? OR address LIKE ? OR customer LIKE ? OR designer LIKE ? ORDER BY id DESC LIMIT 10')
    .all(like, like, like, like);
  json(res, 200, { orders: list.map(o => atOrderStatus(db, o)) });
});

/* 规则问答引擎：命中即直接返回确定性答案，零 Key 消耗 */
function atRuleAnswer(db, q) {
  const s = String(q || '').trim();
  if (!s) return { hit: false };
  const lower = s.toLowerCase();
  /* 1) 聚合类问题（不指定订单） */
  if (/哪些|所有|列表|汇总|有没有|哪些订单|缺|未下发|未排版|齐套/.test(s) &&
      !/\d{5,}/.test(s) && !/(状态怎么样|到哪了|进度如何)/.test(s)) {
    const all = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all().map(o => atOrderStatus(db, o));
    let pick = null, title = '';
    if (/报价/.test(s)) { pick = all.filter(x => x.issues.includes('缺报价单')); title = '缺报价单的订单'; }
    else if (/生产单|加工单/.test(s)) { pick = all.filter(x => x.issues.includes('缺生产加工单')); title = '缺生产加工单的订单'; }
    else if (/下发|车间/.test(s)) { pick = all.filter(x => !x.dispatch); title = '尚未下发车间的订单'; }
    else if (/交期|到期/.test(s)) { pick = all.filter(x => x.due_date && !x.due_locked); title = '交期未锁定的订单'; }
    else if (/齐套|缺|资料|完整/.test(s)) { pick = all.filter(x => x.issues.length); title = '资料不齐套的订单'; }
    if (pick) {
      const lines = pick.slice(0, 10).map(x => '· ' + x.order_no + '（' + (x.address || x.customer || '无地址') + '）：' + (x.issues.join('、') || '已齐套'));
      return {
        hit: true, answer: title + '共 ' + pick.length + ' 单：\n' + (lines.join('\n') || '（无）') +
          (pick.length > 10 ? '\n……另有 ' + (pick.length - 10) + ' 单，请缩小范围' : ''),
        aggregate: true, count: pick.length,
      };
    }
  }
  /* 2) 找目标订单：优先精确单号片段，其次关键字匹配 */
  const tokens = s.match(/BD-\d{8}-\d+|\d{6}-\d{1,4}|2\d-\d{4,6}/gi) || [];
  let found = [];
  for (const t of tokens) {
    found = db.prepare('SELECT * FROM orders WHERE order_no LIKE ? OR address LIKE ? LIMIT 5').all('%' + t + '%', '%' + t + '%');
    if (found.length) break;
  }
  if (!found.length && tokens.length === 0) {
    const like = '%' + s.replace(/[订单号地址客户状态查询一下进度怎么样了吗?？，"'，。]/g, '').trim() + '%';
    if (like.replace(/%/g, '').length >= 2) {
      found = db.prepare('SELECT * FROM orders WHERE order_no LIKE ? OR address LIKE ? OR customer LIKE ? ORDER BY id DESC LIMIT 5')
        .all(like, like, like);
    }
  }
  if (!found.length) return { hit: false };
  if (found.length > 1) {
    return { hit: true, answer: '找到 ' + found.length + ' 个相关订单，请说得更具体一点（用完整订单号）：\n' +
      found.map(o => '· ' + o.order_no + '（' + (o.address || o.customer) + '）').join('\n'), multiple: true, candidates: found.map(o => o.order_no) };
  }
  const st = atOrderStatus(db, found[0]);
  const base = st.order_no + '（' + (st.address || st.customer || '无地址') + '）· 当前状态：' + st.status;
  let ans = '';
  if (/交期|货期|到期/.test(s)) {
    ans = base + '\n交期：' + (st.due_date || '未设置') + '，' + (st.due_locked ? '已锁定' : '未锁定') + '。';
  } else if (/材质|到位|缺料/.test(s)) {
    const items = Object.keys(st.mat_ready || {});
    ans = base + '\n材质到位：' + (items.length ? items.map(k => k + '（' + (st.mat_ready[k] && st.mat_ready[k].ready ? '已到位' : '未到') + '）').join('、') : '无特别标记（按清单默认规则）');
    if (st.issues.length) ans += '\n资料待补：' + st.issues.join('、');
  } else if (/报价/.test(s)) {
    ans = base + '\n报价单：' + (st.quote_file ? '已生成（' + st.quote_file.orig_name + '）' : '尚未生成') +
      (st.csv_stale ? ' ⚠️ 原始清单比报价单新，建议重新生成' : '');
  } else if (/生产单|加工单/.test(s)) {
    ans = base + '\n生产加工单：' + (st.prod_file ? '已生成（' + st.prod_file.orig_name + '）' : '尚未生成');
  } else if (/打包|捆/.test(s)) {
    ans = base + '\n打包：' + st.bundles + ' 捆，清单板件 ' + st.pack_panels + ' 条。';
  } else if (/下发|车间/.test(s)) {
    ans = base + '\n下发车间：' + (st.dispatch ? st.dispatch.at + '（' + st.dispatch.by + '）' : '尚未下发');
  } else {
    ans = base +
      '\n' + (st.csv_src ? '✅' : '❌') + ' 原始清单　' + (st.project ? '✅ 已排版(v' + st.project.version + ')' : '❌ 未排版') +
      '　' + (st.quote_file ? '✅' : '❌') + ' 报价单　' + (st.prod_file ? '✅' : '❌') + ' 生产加工单' +
      '\n打包 ' + st.bundles + ' 捆｜交期 ' + (st.due_date || '未设') + (st.due_locked ? '（已锁）' : '（未锁）') +
      '｜下发车间 ' + (st.dispatch ? st.dispatch.at : '未下发') +
      (st.issues.length ? '\n⚠️ 待补：' + st.issues.join('、') : '\n✅ 资料齐套');
  }
  return { hit: true, answer: ans, order_id: st.id, status: st };
}

const AT_LLM_SYSTEM = '你是工厂管理系统的只读查询助手。只用提供的系统数据回答，不编造订单、数字或状态；' +
  '回答简短、分点、说人话；涉及订单必须写出订单号；绝不提供修改订单、排版、SAW 或任何生产数据的操作建议或指令。' +
  '如果问题超出这些系统数据范围，直接说明「这个问题我只能按系统内订单数据回答」。';

async function atLlmCall(cfg, q, ctxText) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 25000);
  try {
    const r = await fetch(cfg.base_url + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.api_key },
      body: JSON.stringify({
        model: cfg.model, temperature: 0.2, max_tokens: 500,
        messages: [
          { role: 'system', content: AT_LLM_SYSTEM },
          { role: 'user', content: '系统只读数据：\n' + ctxText + '\n\n用户问题：' + q },
        ],
      }),
      signal: ac.signal,
    });
    const text = await r.text();
    if (!r.ok) throw new Error('接口返回 HTTP ' + r.status + '：' + String(text).slice(0, 160));
    const j = JSON.parse(text);
    const answer = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!answer) throw new Error('接口未返回回答内容');
    return String(answer).trim();
  } finally { clearTimeout(timer); }
}

/* AI 接口配置（管理员可改；Key 不明文返回） */
route('GET', '/api/aitools/llm-settings', {}, async (req, res, p, body, sess) => {
  const db = DB.get(), cfg = atLlmCfg(db), today = atToday(), use = atLlmUsage(db, today);
  json(res, 200, {
    base_url: cfg.base_url, model: cfg.model, daily_limit: cfg.daily_limit, enabled: cfg.enabled,
    has_key: !!cfg.api_key, key_tail: cfg.api_key ? cfg.api_key.slice(-4) : '',
    today_used: use.day.total, global_cap: AT_GLOBAL_DAILY_CAP,
    today_mine: use.day.by[sess.username] || 0,
  });
});
route('PUT', '/api/aitools/llm-settings', { roles: ['admin'] }, async (req, res, p, body, sess) => {
  const db = DB.get(), cfg = atLlmCfg(db);
  if (typeof body.base_url === 'string') cfg.base_url = atNormBaseUrl(body.base_url);
  if (typeof body.model === 'string') cfg.model = body.model.trim();
  if (typeof body.api_key === 'string' && body.api_key.trim()) cfg.api_key = body.api_key.trim();
  if (body.clear_key) cfg.api_key = '';
  if (body.daily_limit !== undefined) cfg.daily_limit = Math.min(200, Math.max(1, parseInt(body.daily_limit, 10) || AT_DAILY_DEFAULT));
  if (typeof body.enabled === 'boolean') cfg.enabled = body.enabled;
  db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(AT_LLM_CFG_KEY, JSON.stringify(cfg));
  DB.addAudit(sess.user_id, sess.username, 'aitools-llm-settings', '更新 AI 问答接口配置（规则优先，Key 仅兜底）');
  json(res, 200, { ok: true, has_key: !!cfg.api_key, base_url: cfg.base_url, model: cfg.model, daily_limit: cfg.daily_limit, enabled: cfg.enabled });
});
/* 问答：规则命中零消耗；未命中才走 Key，且受每人每日/全厂每日双重上限约束 */
route('POST', '/api/aitools/ask', {}, async (req, res, p, body, sess) => {
  const q = String(body.q || '').trim();
  if (!q) return json(res, 400, { error: '请输入要查询的内容' });
  if (q.length > 500) return json(res, 400, { error: '问题太长（最多 500 字）' });
  const db = DB.get();
  const rule = atRuleAnswer(db, q);
  if (rule.hit) return json(res, 200, { source: 'rule', answer: rule.answer, order_id: rule.order_id || null, status: rule.status || null, multiple: !!rule.multiple });
  const cfg = atLlmCfg(db);
  const today = atToday(), use = atLlmUsage(db, today);
  if (!cfg.api_key || !cfg.base_url || !cfg.model || !cfg.enabled) {
    const miss = [];
    if (!cfg.base_url) miss.push('接口地址（填 https://api.deepseek.com/v1）');
    if (!cfg.model) miss.push('模型名（填 deepseek-chat）');
    if (!cfg.api_key) miss.push('API Key');
    if (!cfg.enabled) miss.push('启用开关');
    return json(res, 200, {
      source: 'hint',
      answer: '规则没有匹配到这条问题，且 AI 接口尚未启用——还缺：' + miss.join('、') + '。\n' +
        '由管理员在「⚙️ 系统设置 → 🤖 转换关键字 → 🤖 AI 问答接口」补齐即可（DeepSeek：地址 https://api.deepseek.com/v1，模型 deepseek-chat）。\n' +
        '可以直接问：某个订单号的状态 / 哪些订单缺报价单 / 哪些订单尚未下发车间 / 交期、材质、打包情况。',
      configured: false, missing: miss,
    });
  }
  const mine = use.day.by[sess.username] || 0;
  if (mine >= cfg.daily_limit || use.day.total >= AT_GLOBAL_DAILY_CAP) {
    return json(res, 200, {
      source: 'limit',
      answer: '今日 AI 接口额度已用完（每人每日 ' + cfg.daily_limit + ' 次，全厂每日 ' + AT_GLOBAL_DAILY_CAP + ' 次）。\n按订单号或「哪些订单缺报价单」这类规则提问不消耗额度，随时可用。',
      usage: { today_used: use.day.total, mine: mine, daily_limit: cfg.daily_limit },
    });
  }
  /* 组装只读上下文：只给相关订单摘要（最多 4 单），不含任何可写操作或密钥 */
  const like = '%' + q.slice(0, 20) + '%';
  const rows = db.prepare('SELECT * FROM orders WHERE order_no LIKE ? OR address LIKE ? OR customer LIKE ? ORDER BY id DESC LIMIT 4').all(like, like, like);
  const ctx = (rows.length ? rows : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 3').all())
    .map(o => {
      const st = atOrderStatus(db, o);
      return st.order_no + '｜' + (st.address || st.customer) + '｜状态:' + st.status +
        '｜交期:' + (st.due_date || '未设') + (st.due_locked ? '(锁)' : '(未锁)') +
        '｜下发:' + (st.dispatch ? st.dispatch.at : '未下发') +
        '｜排版:' + (st.project ? 'v' + st.project.version : '无') +
        '｜报价单:' + (st.quote_file ? '有' : '无') + '｜生产加工单:' + (st.prod_file ? '有' : '无') +
        '｜打包:' + st.bundles + '捆｜待补:' + (st.issues.join('、') || '无');
    }).join('\n') + '\n当前查询人角色：' + sess.role;
  atSaveUsage(db, today, use.all, use.day, sess.username);   // 先计数，防并发超额
  let answer;
  try {
    answer = await atLlmCall(cfg, q, ctx);
  } catch (e) {
    return json(res, 502, { error: 'AI 接口调用失败：' + e.message, source: 'ai' });
  }
  DB.addAudit(sess.user_id, sess.username, 'aitools-ask', 'AI 接口兜底问答（规则未命中）');
  json(res, 200, { source: 'ai', answer: answer, configured: true,
    usage: { today_used: use.day.total, mine: use.day.by[sess.username], daily_limit: cfg.daily_limit } });
});

/* ===== M1-97 合并同类生产单 + 设计师终版报价单/五金清单上传 =====
   纯新增：零排版引擎/导出链/表结构改动；两类手工文件按版本追加、不覆盖历史。 */
const AT_MANUAL_KINDS = { final_quote: '终版报价单', hardware: '五金清单' };
route('POST', '/api/aitools/merge-prod', {}, async (req, res, p, body, sess) => {
  const db = DB.get();
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(body.order_id, 10) || 0);
  if (!o) return json(res, 404, { error: '订单不存在' });
  const prod = db.prepare("SELECT * FROM order_files WHERE order_id = ? AND kind = 'quote' AND orig_name LIKE '%生产%' ORDER BY id DESC LIMIT 1").get(o.id);
  if (!prod) return json(res, 400, { error: '该订单还没有生产加工单，请先点「生成生产加工单」' });
  const srcPath = path.join(DB.dirs().filesDir, 'o' + o.id, prod.stored_name);
  if (!fs.existsSync(srcPath)) return json(res, 400, { error: '源生产单文件丢失，请重新生成' });
  const outDir = path.join(DB.dirs().filesDir, 'o' + o.id, 'ai_out');
  fs.mkdirSync(outDir, { recursive: true });
  const safe = String(o.order_no || '订单').replace(/[\\/:*?"<>|]/g, '_');
  const outPath = path.join(outDir, safe + '_合并生产单.xlsx');
  let r;
  try {
    r = await atWorkerConvert({ cmd: 'merge_prod', src: srcPath, out: outPath }, 5 * 60 * 1000);
  } catch (e) { return json(res, 500, { error: '合并服务异常：' + e.message }); }
  if (!r.ok || !r.abs_path || !fs.existsSync(r.abs_path)) {
    return json(res, 422, { error: r.error || '合并失败，未输出文件' });
  }
  const fileName = safe + '_生产加工单_合并生产单.xlsx';
  const fileDir = path.join(DB.dirs().filesDir, 'o' + o.id);
  const stored = 'o' + o.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.xlsx';
  fs.copyFileSync(r.abs_path, path.join(fileDir, stored));
  const ver = (db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ? AND kind = ?').get(o.id, 'merged_prod').n) + 1;
  db.prepare('INSERT INTO order_files (order_id, kind, orig_name, stored_name, size, version, uploaded_by) VALUES (?,?,?,?,?,?,?)')
    .run(o.id, 'merged_prod', fileName, stored, fs.statSync(path.join(fileDir, stored)).size, ver, sess.username);
  db.prepare('INSERT INTO exports (order_id, kind, file_name, stored_name, created_by) VALUES (?,?,?,?,?)')
    .run(o.id, 'merged_prod', fileName, stored, sess.username);
  try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (e) { }
  DB.addAudit(sess.user_id, sess.username, 'aitools-merge-prod',
    o.order_no + ' 生成合并生产单（' + r.rows_before + '→' + r.rows_after + ' 行，数量/面积守恒）');
  json(res, 200, {
    ok: true, file_id: (db.prepare('SELECT id FROM order_files WHERE stored_name = ?').get(stored) || {}).id,
    file_name: fileName, rows_before: r.rows_before, rows_after: r.rows_after, stats: r.stats,
  });
});
route('GET', '/api/aitools/orders/:id/manual-files', {}, async (req, res, p, body, sess, url) => {
  const db = DB.get();
  const kind = String(url.searchParams.get('kind') || '').trim();
  const list = db.prepare("SELECT id, kind, orig_name, size, version, uploaded_by, uploaded_at FROM order_files WHERE order_id = ? AND kind IN ('final_quote','hardware') ORDER BY id DESC")
    .all(parseInt(p.id, 10));
  json(res, 200, { files: kind && AT_MANUAL_KINDS[kind] ? list.filter(f => f.kind === kind) : list });
});
route('POST', '/api/aitools/orders/:id/manual-files', {}, async (req, res, p, body, sess, url) => {
  const db = DB.get();
  const oid = parseInt(p.id, 10);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
  if (!o) return json(res, 404, { error: '订单不存在' });
  const kind = String(url.searchParams.get('kind') || '').trim();
  if (!AT_MANUAL_KINDS[kind]) return json(res, 400, { error: 'kind 必须是 final_quote 或 hardware' });
  const orig = path.basename(url.searchParams.get('name') || '');
  if (!/\.(xlsx|xls|csv)$/i.test(orig)) return json(res, 400, { error: '仅支持 .xlsx / .xls / .csv 文件' });
  const buf = await readBody(req, 20 * 1024 * 1024);
  if (!buf.length) return json(res, 400, { error: '文件内容为空' });
  const stored = 'o' + oid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + path.extname(orig);
  const dir = path.join(DB.dirs().filesDir, 'o' + oid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, stored), buf);
  const ver = (db.prepare('SELECT COUNT(*) AS n FROM order_files WHERE order_id = ? AND kind = ?').get(oid, kind).n) + 1;
  db.prepare('INSERT INTO order_files (order_id, kind, orig_name, stored_name, size, version, uploaded_by) VALUES (?,?,?,?,?,?,?)')
    .run(oid, kind, orig, stored, buf.length, ver, sess.username);
  DB.addAudit(sess.user_id, sess.username, 'aitools-manual-file',
    o.order_no + ' 上传' + AT_MANUAL_KINDS[kind] + '：' + orig + '（第 ' + ver + ' 版）');
  json(res, 200, {
    ok: true, id: (db.prepare('SELECT id FROM order_files WHERE stored_name = ?').get(stored) || {}).id,
    kind, orig_name: orig, version: ver, size: buf.length,
  });
});

/* ===== 分发 ===== */
async function handle(req, res, pathname, url) {
  const m = req.method.toUpperCase();
  if (m === 'OPTIONS') { res.writeHead(204); return res.end(); }
  for (const r of routes) {
    if (r.method !== m) continue;
    const match = r.rx.exec(pathname);
    if (!match) continue;
    const params = {};
    r.names.forEach((n, i) => params[n] = match[i + 1]);
    // 认证
    let sess = null;
    if (r.opts.auth !== false) {
      sess = getSession(req);
      if (!sess) return json(res, 401, { error: '未登录或登录已过期' });
      if (r.opts.roles && !r.opts.roles.includes(sess.role)) {
        return json(res, 403, { error: '没有权限（需要 ' + r.opts.roles.map(AU.roleName).join('/') + '）' });
      }
      if (sess.must_change && !pathname.startsWith('/api/me')) {
        return json(res, 403, { error: '请先修改初始密码' });
      }
    }
    const isFileUpload = /^\/api\/orders\/\d+\/files$/.test(pathname)
      || /^\/api\/aitools\/orders\/\d+\/manual-files$/.test(pathname);   /* M1-97 手工终版文件走原始字节 */
    /* M1-80：body 上限支持按接口在 opts.bodyLimit 单独放宽（默认 2MB）——
       排版项目接口 64MB（296 板大订单 JSON 5~15MB，旧 2MB 上限致保存必败+连接被杀=浏览器报 Failed to fetch） */
    const body = (m === 'POST' || m === 'PUT' || m === 'DELETE') && !isFileUpload ? await readJson(req, r.opts.bodyLimit) : {};
    /* M1-16 实时备份：写操作成功返回（2xx）后 30 秒自动快照数据库（debounce 合并连续写） */
    if (m === 'POST' || m === 'PUT' || m === 'DELETE') {
      const origEnd = res.end.bind(res);
      res.end = function () {
        if (res.statusCode >= 200 && res.statusCode < 400) DB.touchRealtimeBackup();
        return origEnd.apply(null, arguments);
      };
    }
    return r.handler(req, res, params, body, sess, url);
  }
  json(res, 404, { error: '接口不存在：' + pathname });
}

module.exports = { handle, findPython, computeCutStats, computeAreaStatsFromProject, matClassOf, matReadyOf };
