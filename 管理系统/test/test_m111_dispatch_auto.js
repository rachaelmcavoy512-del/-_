/* ============================================================
 * test_m111_dispatch_auto.js — M1-111 下发即视为料已到 + 未定线/未锁定不能下发
 * 覆盖：①缺料不再拦截，确认下发前自动把缺料材质标记为已到（今天，PUT mat_ready）
 *       ②未确认定产线 / 排版未一键锁定 → 跳过并列原因 ③弹窗确认步骤保留
 * 运行：node test/test_m111_dispatch_auto.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = o => ({ ok: true, json: async () => o });

const today = (() => { const t = new Date(); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); })();
const LOCK = JSON.stringify([{ act: 'lock', t: '2026-12-31 10:00', by: 'admin' }]);
const UNLOCK = JSON.stringify([{ act: 'lock', t: '2026-12-31 10:00', by: 'admin' }, { act: 'unlock', t: '2026-12-31 11:00', by: 'admin' }]);
const mkOrder = (id, no, o) => Object.assign({
  id, order_no: no, source: 'import', customer: '客户' + id, address: '地址' + id, designer: '',
  status: '排版中', due_date: '', remark: '', route: '',
  mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' }, '木皮': { ready: 0, at: '' } }),
  lock_trace: '', saw_done: 0, cnc_cut: 0, cut_stats: '', area_stats: '',
}, o || {});
const orders = [
  mkOrder(1, 'M111-A', { lock_trace: LOCK }),                                                        /* 缺木皮：下发自动标记已到 */
  mkOrder(2, 'M111-B', {}),                                                                           /* 未定线 → 跳过 */
  mkOrder(3, 'M111-C', { lock_trace: UNLOCK }),                                                       /* 已定线但解锁 → 跳过 */
  mkOrder(4, 'M111-D', { lock_trace: '' }),                                                           /* 从未锁定 → 跳过 */
  mkOrder(5, 'M111-E', { lock_trace: LOCK, mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' }, '木皮': { ready: 1, at: '' } }) }), /* 无缺料 */
];

(async () => {
  console.log('=== M1-111 下发即视为料已到 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 188, '前端版本 ' + ver + ' 防缓存');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  ok(appSrc.includes('function odNestLocked(o)') && appSrc.includes('排版尚未一键锁定'),
    '新增排版锁定前置条件（未一键锁定不能下发）');
  ok(appSrc.includes('点击「确认下发车间」即视为<b>缺料已到</b>') && appSrc.includes('function odAutoMatReady'),
    '下发即自动把缺料材质标记为已到');

  const errors = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.MouseEvent = dom.window.MouseEvent; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; dom.window.XLSX = global.XLSX;

  const calls = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { }
    calls.push({ p, body });
    if (p === '/api/me') return j({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }] } });
    if (p === '/api/health') return j({ version: 'V2.0.0-M1-89' });
    if (p === '/api/settings/designer-roles') return j({ roles: ['admin'], all: ['admin'] });
    if (p === '/api/settings/due-unlock-password') return j({ configured: false });
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0)
      return j({ orders: orders.map(o => Object.assign({}, o)), statuses: ['排版中', '已出料单'], route_confirmed: [1, 3, 4, 5] });
    if (p === '/api/orders/1') return j({ ok: true });
    if (p === '/api/orders/dispatch') {
      const ids = body.ids || [];
      return j({ ok: true, okCount: ids.length, results: ids.map(id => ({ id, ok: true, status: '已出料单', lock_trace: [] })) });
    }
    return j({});
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const wait = async sel => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await wait('#od-dlog-fold');
  await sleep(60);

  /* 1. 勾选 5 单批量下发 */
  document.getElementById('od-check-all').click();
  await sleep(30);
  document.getElementById('od-dispatch-batch').click();
  await wait('#od-dsp-ok');
  const dlg = document.querySelector('.modal-mask');
  ok(dlg.textContent.includes('缺料已到') && dlg.textContent.includes('M111-A（缺 木皮）'),
    '确认弹窗说明「下发即视为缺料已到」并列出 M111-A 缺木皮');
  ok(dlg.textContent.includes('尚未确认定产线') && dlg.textContent.includes('M111-B'),
    '未定线订单被跳过并列原因');
  ok(dlg.textContent.includes('排版尚未一键锁定') && dlg.textContent.includes('M111-C') && dlg.textContent.includes('M111-D'),
    '已解锁/从未锁定的订单被跳过（未点「🔒 一键锁定全部板件」不能下发）');
  ok(dlg.querySelector('#od-dsp-ok').textContent.includes('确认下发车间'), '下发保留二次确认步骤');

  /* 2. 确认下发：先自动到位，再下发 */
  dlg.querySelector('#od-dsp-ok').click();
  await sleep(120);
  const put = calls.filter(c => c.p === '/api/orders/1' && c.body.mat_ready).pop();
  ok(!!put, '下发前把缺料材质自动标记为已到（PUT mat_ready）');
  const mat = JSON.parse((put && put.body.mat_ready) || '{}');
  ok(mat['木皮'] && mat['木皮'].ready === 1 && mat['木皮'].at === today && mat['混油'] && mat['混油'].ready === 1,
    '木皮置为已到（今天），原有混油到位记录保留');
  const disp = calls.filter(c => c.p === '/api/orders/dispatch').pop();
  ok(disp && JSON.stringify(disp.body.ids) === '[1,5]', '仅下发合规的 2 单（缺料单不再被挡）');
  ok(document.getElementById('fms-toast').textContent.includes('缺料已自动标记为已到'),
    '下发成功提示包含自动到位说明');
  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
