/* ============================================================
 * test_m63_nest_lines.js — 开料排版产线列 + 电子锯/雕刻机双完成按钮（独立密码）
 * 1) 服务端真实服务回环：电子锯密码设置/两把密码互不通用/打勾取消/审计/不动 cut_stats
 * 2) 前端 jsdom：开料排版选单页产线列、双按钮角色可见性、各自密码弹窗与提交、系统设置卡
 * 运行：node test/test_m63_nest_lines.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const PORT = 18863;
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function req(method, p2, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p2, method: method,
      headers: Object.assign(
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        cookie ? { Cookie: cookie } : {}
      ),
    }, res => {
      const buf = [];
      res.on('data', c => buf.push(c));
      res.on('end', () => {
        const text = Buffer.concat(buf).toString();
        let json = null; try { json = JSON.parse(text); } catch (e) { }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const waitHealth = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function ping() {
    req('GET', '/api/health').then(r => r.status === 200 ? resolve(r) : setTimeout(ping, 300)).catch(() => {
      if (Date.now() - t0 > 15000) reject(new Error('服务启动超时')); else setTimeout(ping, 300);
    });
  })();
});

async function serverPart() {
  console.log('=== 1. 服务端：双独立密码与完成标记 ===');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m63-'));
  for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'),
      FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup'),
    }),
  });
  try {
    await waitHealth();
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'admin888', new: 'test246888' }, cookie);
    const od = await req('POST', '/api/orders/import', { order_no: 'ZD-TEST-M63', customer: '测试客户', address: '测试地址' }, cookie);
    const oid = od.json.order.id;
    const stats = { mats: ['免漆'], routes: [
      { route: '电子锯', mats: {}, n: 20, area: 3 }, { route: '雕刻机', mats: {}, n: 10, area: 1 },
    ], total: { n: 30, area: 4 } };
    await req('POST', '/api/orders/' + oid + '/area-stats', { stats }, cookie);

    const list0 = await req('GET', '/api/orders', null, cookie);
    ok(list0.json.orders[0].saw_done === 0 && list0.json.orders[0].cnc_cut === 0, '订单列表带 saw_done=0 / cnc_cut=0');

    const noPwd = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 1, password: 'saw888' }, cookie);
    ok(noPwd.status === 403 && noPwd.json.code === 'SAW_PWD_NOT_SET', '未设电子锯密码 → 403 SAW_PWD_NOT_SET');
    const short = await req('PUT', '/api/settings/saw-done-password', { password: '123' }, cookie);
    ok(short.status === 400, '电子锯密码 <6 位 → 400');
    const setS = await req('PUT', '/api/settings/saw-done-password', { password: 'saw888' }, cookie);
    ok(setS.status === 200 && setS.json.configured === true, '管理员设置电子锯完成密码 → 200');
    const cfg = await req('GET', '/api/settings/saw-done-password', null, cookie);
    ok(cfg.status === 200 && cfg.json.configured === true && !JSON.stringify(cfg.json).includes('saw888'), 'GET 只回 configured，不泄密码');
    const { DatabaseSync } = require('node:sqlite');
    const dbChk = new DatabaseSync(path.join(TMP, 'data', 'factory.db'));
    const row = dbChk.prepare("SELECT value FROM settings WHERE key='saw_done_pwd'").get();
    dbChk.close();
    ok(row && row.value.includes(':') && !row.value.includes('saw888'), '电子锯密码存 scrypt 哈希（不明文）');

    await req('PUT', '/api/settings/cnc-cut-password', { password: 'cnc888' }, cookie);
    const cross1 = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 1, password: 'cnc888' }, cookie);
    ok(cross1.status === 403 && cross1.json.code === 'SAW_PWD_WRONG', '用雕刻机密码点电子锯 → 403 防误点');
    const cross2 = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: 'saw888' }, cookie);
    ok(cross2.status === 403 && cross2.json.code === 'CNC_PWD_WRONG', '用电子锯密码点雕刻机 → 403 防误点');

    const right = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 1, password: 'saw888' }, cookie);
    ok(right.status === 200 && right.json.saw_done === 1 && right.json.saw_done_by === 'admin', '电子锯密码正确 → saw_done=1');
    const undo = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 0, password: 'saw888' }, cookie);
    ok(undo.status === 200 && undo.json.saw_done === 0, '取消电子锯完成也需密码 → saw_done=0');

    await req('POST', '/api/users', { username: 'work1', password: 'work888', display_name: '车间', role: 'workshop' }, cookie);
    const lw = await req('POST', '/api/login', { username: 'work1', password: 'work888' });
    const wc = (lw.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'work888', new: 'work246888' }, wc);
    const wSet = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 1, password: 'saw888' }, wc);
    ok(wSet.status === 200 && wSet.json.saw_done === 1 && wSet.json.saw_done_by === 'work1', '车间师傅凭电子锯密码打勾 → 200 且记录操作人');
    const chk = await req('GET', '/api/orders/' + oid, null, cookie);
    ok(chk.json.order.cut_stats === '' && chk.json.order.cnc_cut === 0, '电子锯完成标记不改动 cut_stats 与雕刻机标记（排版数据安全）');
    const audit = await req('GET', '/api/audit?limit=50', null, cookie);
    ok(JSON.stringify(audit.json.logs || []).includes('saw-done-set') && JSON.stringify(audit.json.logs || []).includes('saw-done-clear'),
      '电子锯标记与取消均记入操作日志');
    const deny = await req('PUT', '/api/settings/saw-done-password', { password: 'hack888' }, wc);
    ok(deny.status === 403, '非管理员不能改电子锯完成密码 → 403');
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
  }
}

async function pagePart() {
  console.log('=== 2. 前端：开料排版产线列 / 双完成按钮 / 设置卡 ===');
  const stats = { mats: ['免漆'], routes: [{ route: '电子锯', mats: {}, n: 20, area: 3 }, { route: '雕刻机', mats: {}, n: 10, area: 1 }], total: { n: 30, area: 4 } };
  const orders = [
    { id: 1, order_no: '261125-159', source: 'import', customer: '南海锦地木作', address: '悦锦湾', status: '生产中',
      area_stats: JSON.stringify(stats), cut_stats: JSON.stringify({ total: 19, cut: 8, groups: [] }), cnc_cut: 0, saw_done: 0,
      status_at: '2026-12-23 10:00:00' },
  ];
  const roles = { admin: '管理员', designer: '设计拆单', workshop: '车间', packing: '库房打包', sales: '业务' };
  const calls = [];
  let role = 'admin';
  async function openApp() {
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    global.window = dom.window; global.document = dom.window.document;
    global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
    dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 30 });
    global.fetch = async (p, init) => {
      const u = String(p);
      const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json' ? JSON.parse(init.body) : null;
      calls.push([u, body]);
      if (u === '/api/me') return { ok: true, json: async () => ({ user: {
        id: 1, username: 'u', display_name: '测试', role: role, roleName: roles[role], must_change: false,
        modules: ['orders', 'nesting', 'settings'],
        catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' }, { key: 'settings', icon: '⚙️', label: '系统设置' }],
      } }) };
      if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-56' }) };
      if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
      if (u.indexOf('/api/orders/1/saw-done') === 0) { orders[0].saw_done = body.done ? 1 : 0; return { ok: true, json: async () => ({ ok: true, saw_done: orders[0].saw_done }) }; }
      if (u.indexOf('/api/orders/1/cnc-cut') === 0) { orders[0].cnc_cut = body.done ? 1 : 0; return { ok: true, json: async () => ({ ok: true, cnc_cut: orders[0].cnc_cut }) }; }
      if (u === '/api/orders/1') return { ok: true, json: async () => ({ order: orders[0], items: [], files: [], project: null, statuses: ['已导入', '生产中'] }) };
      if (u.indexOf('/api/orders/1/project') === 0) return { ok: true, json: async () => ({ project: null }) };
      if (u.indexOf('/api/settings/saw-done-password') === 0) return { ok: true, json: async () => ({ configured: true }) };
      if (u.indexOf('/api/settings/cnc-cut-password') === 0) return { ok: true, json: async () => ({ configured: true }) };
      if (u.indexOf('/api/settings/overwrite-password') === 0) return { ok: true, json: async () => ({ configured: false }) };
      if (u === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin', 'designer'], all: Object.keys(roles) }) };
      if (u === '/api/aitools/settings') return { ok: true, json: async () => ({ double_kws: '', special_kws: '' }) };
      if (u === '/api/users') return { ok: true, json: async () => ({ users: [] }) };
      return { ok: true, json: async () => ({}) };
    };
    const appPath = path.join(ROOT, 'public/js/app.js');
    delete require.cache[require.resolve(appPath)];
    require(appPath);
    return dom;
  }
  async function waitSel(sel, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < (ms || 3000)) {
      if (document.querySelector(sel)) return;
      await new Promise(r => setTimeout(r, 25));
    }
  }
  async function openNesting() {
    await openApp();
    await waitSel('#od-tbl tr[data-id="1"]');
    document.querySelector('.mi[data-page="nesting"]').click();
    await waitSel('#ns-tbl tr[data-id="1"] .ns-line');
    await new Promise(r => setTimeout(r, 40));
  }
  await openNesting();
  const nsTbl = () => document.querySelector('#ns-tbl');
  ok(!!nsTbl() && nsTbl().textContent.includes('产线 / 开料'), '「开料排版」选单页新增「产线 / 开料」列');
  ok(nsTbl().querySelectorAll('thead th .col-grip').length === 8, '表头 8 列均可拖拽调宽（M1-84 车间作业表精简）');
  const lineTxt = nsTbl().querySelector('tr[data-id="1"] .ns-line').textContent;
  ok(lineTxt.includes('✂ 分线') && lineTxt.includes('电子锯 20 块 · 已开 8/19 张 · ☐未完成') && lineTxt.includes('雕刻机 10 块 · ☐未开'),
    '产线列与订单管理同口径：分线 + 电子锯/雕刻机完成状态');
  ok(!!nsTbl().querySelector('tr[data-id="1"] button[data-act=sawdone]') && !!nsTbl().querySelector('tr[data-id="1"] button[data-act=cncdone]'),
    '管理员可看到「电子锯完成」与「雕刻机完成」两个按钮');

  /* 点电子锯完成 → 弹电子锯密码框 → 提交 saw-done */
  nsTbl().querySelector('button[data-act=sawdone]').click();
  await new Promise(r => setTimeout(r, 30));
  ok(!!document.getElementById('cc-pwd') && document.querySelector('.modal h3').textContent.includes('电子锯指定完成'),
    '点电子锯完成弹出电子锯专用密码框');
  document.getElementById('cc-pwd').value = 'saw888';
  document.getElementById('cc-ok').click();
  await new Promise(r => setTimeout(r, 60));
  ok(calls.some(c => c[0] === '/api/orders/1/saw-done' && c[1].done === true && c[1].password === 'saw888'),
    '电子锯完成提交 /api/orders/1/saw-done 且带密码');
  ok(document.querySelector('#ns-tbl tr[data-id="1"] .ns-line').textContent.includes('电子锯 20 块 · 已开 8/19 张 · ✔已完成')
    && nsTbl().querySelector('button[data-act=sawdone]').textContent.includes('取消锯'),
    '完成后产线列显示 ✔已完成、按钮变为「↺ 取消锯」');

  /* 点雕刻机完成 → 弹雕刻机密码框 → 提交 cnc-cut */
  document.querySelector('#ns-tbl button[data-act=cncdone]').click();
  await new Promise(r => setTimeout(r, 30));
  ok(document.querySelector('.modal h3').textContent.includes('雕刻机指定完成'), '点雕刻机完成弹出雕刻机专用密码框');
  document.getElementById('cc-pwd').value = 'cnc888';
  document.getElementById('cc-ok').click();
  await new Promise(r => setTimeout(r, 60));
  ok(calls.some(c => c[0] === '/api/orders/1/cnc-cut' && c[1].done === true && c[1].password === 'cnc888'),
    '雕刻机完成提交 /api/orders/1/cnc-cut 且带密码');

  /* 角色可见性：车间与管理员可见，设计/业务/打包不可见 */
  role = 'workshop'; await openNesting();
  ok(document.querySelectorAll('#ns-tbl button[data-act=sawdone]').length === 1 && document.querySelectorAll('#ns-tbl button[data-act=cncdone]').length === 1,
    '车间在开料排版页可见两个完成按钮');
  for (const r of ['designer', 'sales', 'packing']) {
    role = r; await openNesting();
    ok(document.querySelectorAll('#ns-tbl button[data-act=sawdone],#ns-tbl button[data-act=cncdone]').length === 0,
      r + ' 角色看不到完成按钮（只开料的人操作）');
  }
  /* 订单管理列表无标已开按钮 */
  role = 'admin'; await openApp(); await new Promise(r => setTimeout(r, 80));
  ok(document.querySelectorAll('#od-tbl button[data-act=cnccut]').length === 0, '订单管理列表已无「标已开」按钮');
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 50));
  ok(!document.getElementById('dt-cnccut') && document.getElementById('main').textContent.includes('开料完成标记统一在「🔨 开料排版」界面操作'),
    '详情页雕刻机状态卡只读，不再有打勾按钮');

  /* 系统设置含电子锯密码卡 */
  document.querySelector('.mi[data-page="settings"]').click();
  await new Promise(r => setTimeout(r, 60));
  ok(!!document.getElementById('st-sw-save') && document.getElementById('main').textContent.includes('电子锯指定完成密码'),
    '系统设置含「电子锯指定完成密码」卡');
  document.getElementById('st-sw-pwd').value = 'saw888';
  document.getElementById('st-sw-pwd2').value = 'saw888';
  document.getElementById('st-sw-save').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/settings/saw-done-password' && c[1] && c[1].password === 'saw888'),
    '电子锯完成密码保存提交到服务端');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
async function main() { await serverPart(); await pagePart(); }
main().catch(e => { console.error('[异常]', e); process.exit(1); });
