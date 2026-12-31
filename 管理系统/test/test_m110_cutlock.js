/* ============================================================
 * test_m110_cutlock.js — M1-110 已开料闸门（防覆盖已开记录 / 重复开料）
 * 覆盖：①真实服务端回环：已完成订单 route-apply 被 403 硬拦（CUT_LOCKED），清除标记后解锁
 *       ②订单列表「🔒 已开料禁改」置灰入口，点击强提醒不进入定产线，正常单不受影响
 *       ③排版页导入清单/导出 SAW 已开料醒目提醒、保存状态回退强提醒（源码守护）
 * 运行：node test/test_m110_cutlock.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== M1-110 已开料闸门 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 187, '前端版本 ' + ver + ' 防缓存');
  const cvSrc = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
  const nsSrc = fs.readFileSync(path.join(ROOT, 'public/js/nesting-page.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  ok(cvSrc.includes("code: 'CUT_LOCKED'") || fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8').includes("code: 'CUT_LOCKED'"),
    'route-apply 已开料硬闸（CUT_LOCKED）');
  ok(nsSrc.includes('function cutLockedInfo()') && nsSrc.includes('本单已开料')
    && nsSrc.includes('重新导出 SAW 交给锯台可能造成同一批料重复开料'),
    '排版页导入/导出 SAW 前有已开料醒目提醒');
  ok(nsSrc.includes('重新排版已把订单状态退回') && appSrc.includes('function odCutLocked(o)'),
    '保存状态回退强提醒 + 订单列表置灰入口（odCutLocked）');

  /* 1. 真实服务端回环 */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m110-'));
  const port = 18810;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {},
        data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
      res => { let s = ''; res.on('data', d => s += d); res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch (e) { } resolve({ status: res.statusCode, json: j }); }); });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      try { const h = await req('GET', '/api/health'); if (h.status === 200) break; } catch (e) { }
      await sleep(80);
    }
    const dbh = new DatabaseSync(path.join(tmp, 'data', 'factory.db'));
    const colsBefore = dbh.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    const token = 'test' + Date.now().toString(36) + 'm110';
    dbh.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    dbh.prepare('UPDATE users SET must_change = 0 WHERE id = 1').run();
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { order_no: 'M110-LOOP', customer: '测试', address: '小区B' }, cookie);
    const oid = cr.json.order && cr.json.order.id;
    ok(!!oid, '临时库建单成功');

    const b64 = s => Buffer.from(s, 'utf8').toString('base64');
    const applyBody = () => ({ files: [
      { name: 'M110-LOOP-26-99999小区B_标准清单.xlsx', kind: 'checklist', b64: b64('XLSX-CONTENT') },
      { name: 'M110-LOOP-26-99999小区B_电子锯.csv', kind: 'cnc-csv', b64: b64('板号,材质\nP1,混油板') },
    ], stats: { total: { n: 1, area: 0.45 }, mats: [], routes: [{ route: '电子锯', mats: {}, n: 1, area: 0.45 }] } });

    const r1 = await req('POST', '/api/orders/' + oid + '/route-apply', applyBody(), cookie);
    ok(r1.status === 200, '未开料订单可正常定线');

    const sd = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 1 }, cookie);
    ok(sd.status === 200 && sd.json.saw_done === 1, '电子锯指定完成（未设密码直接打勾）');

    const r2 = await req('POST', '/api/orders/' + oid + '/route-apply', applyBody(), cookie);
    ok(r2.status === 403 && r2.json.code === 'CUT_LOCKED' && r2.json.error.includes('电子锯已完成') && r2.json.error.includes('禁止重新定线'),
      '已完成订单重新定线被 403 硬拦（CUT_LOCKED，防覆盖已开记录）');

    const clear = await req('POST', '/api/orders/' + oid + '/saw-done', { done: 0 }, cookie);
    ok(clear.status === 200 && clear.json.saw_done === 0, '清除完成标记（显式流程，留痕）');

    const r3 = await req('POST', '/api/orders/' + oid + '/route-apply', applyBody(), cookie);
    ok(r3.status === 200, '清除标记后重新定线解锁');

    const cutStats = JSON.stringify({ total: { n: 5, cut: 3 }, cut: 3, groups: [], routes: [], details: [], matAreas: [], finishMatAreas: [] });
    dbh.prepare('UPDATE orders SET cut_stats = ? WHERE id = ?').run(cutStats, oid);
    const r4 = await req('POST', '/api/orders/' + oid + '/route-apply', applyBody(), cookie);
    ok(r4.status === 403 && r4.json.code === 'CUT_LOCKED' && r4.json.error.includes('已开 3 张大板'),
      '已有大板标记开料同样被拦（已开 3 张大板）');

    const colsAfter = dbh.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, 'orders 表结构逐列一致（零新列、不动原数据）');
    dbh.close();
  } finally {
    srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }

  /* 2. 订单列表置灰入口 */
  const errors = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; dom.window.XLSX = global.XLSX;
  const orders = [
    { id: 1, order_no: 'M110-A', source: 'import', customer: '甲', address: '地址A', designer: '', status: '已出料单',
      due_date: '', remark: '', mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' } }), route: '',
      saw_done: 1, cnc_cut: 0, cut_stats: JSON.stringify({ cut: 3, total: 5 }), area_stats: '' },
    { id: 2, order_no: 'M110-B', source: 'import', customer: '乙', address: '地址B', designer: '', status: '排版中',
      due_date: '', remark: '', mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' } }), route: '',
      saw_done: 0, cnc_cut: 0, cut_stats: '', area_stats: '' },
  ];
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-89' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['排版中', '已出料单'], route_confirmed: [1, 2] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const wait = async sel => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(60);
  const locked = document.querySelector('#od-tbl tbody tr[data-id="1"] a[data-act=routelock]');
  const normal = document.querySelector('#od-tbl tbody tr[data-id="2"] a[data-act=route]');
  ok(!!locked && locked.textContent.includes('已开料禁改'), '已开料订单显示「🔒 已开料禁改」置灰入口');
  locked.click();
  await sleep(30);
  ok(document.getElementById('fms-toast').textContent.includes('已开料') && !!document.querySelector('#od-tbl'),
    '点击置灰入口只弹强提醒，不进入定产线（防误覆盖）');
  ok(!!normal, '未开料订单仍是正常「⚙️ 定产线」入口，不受影响');
  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
