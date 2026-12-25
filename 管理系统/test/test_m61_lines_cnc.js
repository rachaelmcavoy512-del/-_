/* ============================================================
 * test_m61_lines_cnc.js — 订单产线显示 / 详情权限 / 雕刻机开料密码打勾
 * 1) 服务端真实服务回环：密码设置/未设拦截/错密码/正确打勾与取消/角色权限/审计
 * 2) 前端 jsdom：订单列表产线列与筛选、详情入口角色权限、业务只读、密码弹窗、系统设置卡
 * 运行：node test/test_m61_lines_cnc.js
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
const PORT = 18861;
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
  console.log('=== 1. 服务端：雕刻机密码与角色权限 ===');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m61-'));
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
    const od = await req('POST', '/api/orders/import', { order_no: 'ZD-TEST-M61', customer: '测试客户', address: '测试地址' }, cookie);
    const oid = od.json.order.id;
    /* 写入电子锯+雕刻机面积统计（模拟清单转换导入） */
    const stats = { mats: ['免漆', '混油', '木皮', '其它'], routes: [
      { route: '电子锯', mats: { '免漆': { n: 10, area: 1 } }, n: 10, area: 1 },
      { route: '雕刻机', mats: { '混油': { n: 5, area: 0.5 } }, n: 5, area: 0.5 },
    ], total: { n: 15, area: 1.5 } };
    await req('POST', '/api/orders/' + oid + '/area-stats', { stats }, cookie);
    const list0 = await req('GET', '/api/orders', null, cookie);
    ok(list0.json.orders[0].cnc_cut === 0, '订单列表带 cnc_cut=0（未开料）');

    const PWD = 'cnc888';
    const noPwd = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: PWD }, cookie);
    ok(noPwd.status === 403 && noPwd.json.code === 'CNC_PWD_NOT_SET', '未设雕刻机密码 → 403（含管理员也不能打勾）');
    const cfg0 = await req('GET', '/api/settings/cnc-cut-password', null, cookie);
    ok(cfg0.status === 200 && cfg0.json.configured === false, 'GET 密码配置：未设置');
    const shortP = await req('PUT', '/api/settings/cnc-cut-password', { password: '123' }, cookie);
    ok(shortP.status === 400, '雕刻机密码 <6 位 → 400');
    const setP = await req('PUT', '/api/settings/cnc-cut-password', { password: PWD }, cookie);
    ok(setP.status === 200 && setP.json.configured === true, '管理员设置雕刻机开料密码 → 200');
    const cfg1 = await req('GET', '/api/settings/cnc-cut-password', null, cookie);
    ok(cfg1.status === 200 && cfg1.json.configured === true && !JSON.stringify(cfg1.json).includes(PWD), 'GET 只回 configured，不泄密码');
    const { DatabaseSync } = require('node:sqlite');
    const dbChk = new DatabaseSync(path.join(TMP, 'data', 'factory.db'));
    const row = dbChk.prepare("SELECT value FROM settings WHERE key='cnc_cut_pwd'").get();
    dbChk.close();
    ok(row && row.value.includes(':') && !row.value.includes(PWD), '密码存 scrypt 哈希（不明文）');

    const wrong = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: 'wrong' }, cookie);
    ok(wrong.status === 403 && wrong.json.code === 'CNC_PWD_WRONG', '密码错误 → 403 PWD_WRONG');
    const right = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: PWD }, cookie);
    ok(right.status === 200 && right.json.cnc_cut === 1 && right.json.cnc_cut_by === 'admin', '管理员输对密码打勾 → cnc_cut=1');
    const undo = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 0, password: PWD }, cookie);
    ok(undo.status === 200 && undo.json.cnc_cut === 0, '取消打勾同样需密码 → cnc_cut=0');

    /* 建车间账号（可凭密码打勾但不能改状态）与业务账号（只读，不能打勾） */
    await req('POST', '/api/users', { username: 'work1', password: 'work888', display_name: '雕刻机师傅', role: 'workshop' }, cookie);
    await req('POST', '/api/users', { username: 'sale1', password: 'sale888', display_name: '业务', role: 'sales' }, cookie);
    const lw = await req('POST', '/api/login', { username: 'work1', password: 'work888' });
    const wc = (lw.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'work888', new: 'work246888' }, wc);
    const wSet = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: PWD }, wc);
    ok(wSet.status === 200 && wSet.json.cnc_cut === 1 && wSet.json.cnc_cut_by === 'work1', '车间师傅凭密码打勾 → 200 且记录操作人');
    const wStatus = await req('POST', '/api/orders/' + oid + '/status', { status: '已发货' }, wc);
    ok(wStatus.status === 403, '车间改订单状态 → 403（防绕过）');
    const wPwdSet = await req('PUT', '/api/settings/cnc-cut-password', { password: 'newpwd888' }, wc);
    ok(wPwdSet.status === 403, '车间改雕刻机密码 → 403');

    const ls = await req('POST', '/api/login', { username: 'sale1', password: 'sale888' });
    const sc = (ls.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'sale888', new: 'sale246888' }, sc);
    const sSet = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 0, password: PWD }, sc);
    ok(sSet.status === 200 && sSet.json.cnc_cut === 0, '业务凭密码也能改雕刻机标记 → 200（M1-62 全部可见、密码把关）');
    const audit = await req('GET', '/api/audit?limit=50', null, cookie);
    ok(JSON.stringify(audit.json.logs || []).includes('cnc-cut-set') && JSON.stringify(audit.json.logs || []).includes('cnc-cut-clear'),
      '打勾与取消均记入操作日志');
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
  }
}

async function pagePart() {
  console.log('=== 2. 前端：产线列 / 筛选 / 详情权限 / 密码弹窗 ===');
  const stats = { mats: ['免漆', '混油', '木皮', '其它'], routes: [
    { route: '电子锯', mats: {}, n: 88, area: 12 }, { route: '雕刻机', mats: {}, n: 38, area: 5 },
  ], total: { n: 126, area: 17 } };
  const statsOnlyCnc = { mats: ['免漆'], routes: [{ route: '雕刻机', mats: {}, n: 20, area: 2 }], total: { n: 20, area: 2 } };
  const orders = [
    { id: 1, order_no: '261125-159', source: 'import', customer: '南海锦地木作', address: '悦锦湾', status: '生产中', area_stats: JSON.stringify(stats), cut_stats: JSON.stringify({ total: 19, cut: 8, groups: [] }), cnc_cut: 0, created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00' },
    { id: 2, order_no: '261125-160', source: 'import', customer: '木宁', address: '保利臻誉', status: '排版中', area_stats: JSON.stringify(statsOnlyCnc), cut_stats: '', cnc_cut: 1, created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00' },
    { id: 3, order_no: '261125-161', source: 'import', customer: '江总', address: '凤麓油漆', status: '已导入', area_stats: '', cut_stats: '', cnc_cut: 0, created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00' },
  ];
  const roles = { admin: '管理员', designer: '设计拆单', workshop: '车间', packing: '库房打包', sales: '业务' };
  const calls = [];
  let role = 'admin';
  async function openApp() {
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    global.window = dom.window; global.document = dom.window.document;
    global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event;
    dom.window.confirm = () => true; global.confirm = () => true;
    global.fetch = async (p, init) => {
      const u = String(p);
      const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json' ? JSON.parse(init.body) : null;
      calls.push([u, body]);
      if (u === '/api/me') return { ok: true, json: async () => ({ user: {
        id: 1, username: 'u', display_name: '测试', role: role, roleName: roles[role], must_change: false,
        modules: ['orders', 'convert', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
      } }) };
      if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-56' }) };
      if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
      if (u.indexOf('/api/orders/1') === 0) return { ok: true, json: async () => ({ order: orders[0], items: [], files: [], project: null, statuses: ['已导入', '生产中'] }) };
      if (u.indexOf('/api/settings/cnc-cut-password') === 0) return { ok: true, json: async () => ({ configured: true }) };
      if (u.indexOf('/api/settings/overwrite-password') === 0) return { ok: true, json: async () => ({ configured: false }) };
      if (u === '/api/aitools/settings') return { ok: true, json: async () => ({ double_kws: '', special_kws: '' }) };
      if (u === '/api/users') return { ok: true, json: async () => ({ users: [] }) };
      return { ok: true, json: async () => ({}) };
    };
    const appPath = path.join(ROOT, 'public/js/app.js');
    delete require.cache[require.resolve(appPath)];   // 每次重新绑定新 JSDOM 的 #app
    require(appPath);
    return dom;
  }
  const dom = await openApp();
  await new Promise(r => setTimeout(r, 80));
  const tbl = document.querySelector('#od-tbl');
  ok(tbl.textContent.includes('产线 / 开料'), '订单列表新增「产线 / 开料」列');
  const row1 = tbl.querySelector('tr[data-id="1"]').textContent;
  ok(row1.includes('✂ 分线') && row1.includes('电子锯 88 块 · 已开 8/19 张') && row1.includes('雕刻机 38 块 · ☐未开'),
    '分线订单一眼看出：电子锯已开 8/19 张、雕刻机未开');
  const row2 = tbl.querySelector('tr[data-id="2"]').textContent;
  ok(row2.includes('仅雕刻机') && row2.includes('✔已开'), '仅雕刻机订单显示已开料');
  const lineSel = document.getElementById('od-line');
  lineSel.value = 'split'; lineSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 40));
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 1, '产线筛选「分线」筛出 1 单');
  lineSel.value = ''; lineSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 40));

  /* 详情权限：admin/sales 可见，workshop/packing 不可见 */
  ok(document.querySelectorAll('#od-tbl a[data-act=open]').length === 3, '管理员可见全部「详情」');
  role = 'sales'; await openApp(); await new Promise(r => setTimeout(r, 80));
  ok(document.querySelectorAll('#od-tbl a[data-act=open]').length === 3, '业务可见「详情」');
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 60));
  ok(!document.getElementById('dt-status') && !document.getElementById('dt-rearea')
    && !document.getElementById('dt-up') && !document.getElementById('dt-cnccut'),
    '业务详情只读：无状态下拉/一键重算/上传/雕刻机打勾按钮');
  ok(document.getElementById('main').textContent.includes('开料完成标记统一在「🔨 开料排版」界面操作'), '业务详情显示只读提示');

  role = 'workshop'; await openApp(); await new Promise(r => setTimeout(r, 80));
  ok(document.querySelectorAll('#od-tbl a[data-act=open]').length === 0, '车间看不到「详情」按钮（只能看列表与排版选单）');
  role = 'packing'; await openApp(); await new Promise(r => setTimeout(r, 80));
  ok(document.querySelectorAll('#od-tbl a[data-act=open]').length === 0, '打包角色看不到「详情」按钮');

  /* admin 打勾需输密码 */
  role = 'admin'; await openApp(); await new Promise(r => setTimeout(r, 80));
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 60));
  ok(!document.getElementById('dt-cnccut') && document.getElementById('main').textContent.includes('开料完成标记统一在「🔨 开料排版」界面操作'),
    'M1-63 详情页雕刻机状态卡改为只读，打勾统一挪到「开料排版」界面');

  /* 系统设置含雕刻机密码卡 */
  document.querySelector('.mi[data-page="settings"]').click();
  await new Promise(r => setTimeout(r, 60));
  ok(!!document.getElementById('st-cc-save') && document.getElementById('main').textContent.includes('雕刻机开料确认密码'),
    '系统设置含「雕刻机开料确认密码」设置卡');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
async function main() { await serverPart(); await pagePart(); }
main().catch(e => { console.error('[异常]', e); process.exit(1); });
