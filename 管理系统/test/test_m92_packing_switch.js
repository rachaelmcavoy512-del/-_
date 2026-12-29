/* ============================================================
 * test_m92_packing_switch.js — 多模块快速切换不再报 null.value
 * 验证：① 分拣打包渲染序号 pkRenderSeq + leave() 作废旧异步回调
 *       ② 快速切 Orders↔Packing + 慢接口不抛 Cannot read properties of null
 *       ③ 最后一次进入的页面数据正确显示
 * 运行：node test/test_m92_packing_switch.js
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

(async () => {
  console.log('=== M1-92 分拣打包切页竞态 ===');
  const pkSrc = fs.readFileSync(path.join(ROOT, 'public/js/packing-page.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 158, '前端版本 ' + ver + ' 防缓存');
  ok(pkSrc.includes('let pkRenderSeq = 0;') && pkSrc.includes('leave() { active = false; pkRenderSeq++; }'),
    '分拣打包渲染序号与 leave() 作废机制就位');
  ok(pkSrc.includes("const kwEl = main.querySelector('#pk-kw');") && pkSrc.includes('if (!tb) return;')
    && pkSrc.includes('if (!pg) return;'),
    '筛选框/表格/分页器全链判空兜底');
  ok(appSrc.includes('if (window.PackingPage) window.PackingPage.leave();'),
    'showPage 切页通知分拣打包作废在途渲染');

  const errors = [];
  process.on('unhandledRejection', e => errors.push('unhandledRejection: ' + (e && e.message || e)));
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push('window.error: ' + e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  const orders = [{ id: 1, order_no: 'PK-1', source: 'import', customer: '甲', address: '小区A', designer: '',
    status: '已出料单', due_date: '', remark: '', mat_ready: '', lock_trace: '', saw_done: 0, cnc_cut: 0,
    cut_stats: '', area_stats: '' }];
  const packOrders = [{ id: 1, order_no: 'PK-1', order_name_src: '小区A', customer: '甲', status: '已出料单',
    locked: 0, prog: { '混油': { total: 2, packed: 0 } } }];
  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') { await sleep(25); return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'packing', 'nesting', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'packing', icon: '📦', label: '分拣打包' },
        { key: 'nesting', icon: '🔨', label: '开料排版' }, { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) }; }
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-81' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    if (p === '/api/pack/orders') { await sleep(220); return { ok: true, json: async () => ({ orders: packOrders }) }; }
    if (p === '/api/pack/settings') return { ok: true, json: async () => ({ settings: {} }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  require('../public/js/packing-page.js');
  const wait = async sel => {
    const t0 = Date.now();
    while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20);
  };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(40);
  const go = p => document.querySelector('.mi[data-page="' + p + '"]').click();

  /* 快速来回切换，制造旧异步回调晚于切页返回的竞态 */
  go('packing'); await sleep(30);
  go('orders'); await sleep(30);
  go('packing'); await sleep(30);
  go('nesting'); await sleep(30);
  go('packing'); await sleep(30);
  go('orders'); await sleep(30);
  go('packing');
  await sleep(500);
  ok(errors.length === 0, '快速切页 + 慢接口全程无报错' + (errors.length ? '：' + errors.join('; ') : ''));
  ok(!!document.getElementById('pk-kw') && !!document.querySelector('#pk-tbl tbody tr[data-id="1"]'),
    '最后一次进入分拣打包，列表与筛选框正常显示');
  ok(document.querySelector('#pk-tbl tbody tr[data-id="1"]').textContent.includes('PK-1'),
    '列表数据为最新一次响应（未被过期回调覆盖）');

  /* 输入筛选再切走再回来，仍正常 */
  const kw = document.getElementById('pk-kw');
  kw.value = 'PK-1'; kw.dispatchEvent(new dom.window.Event('input'));
  await sleep(20);
  ok(!!document.querySelector('#pk-tbl tbody tr[data-id="1"]'), '列表内搜索正常');
  go('orders'); await sleep(40);
  go('packing'); await sleep(400);
  ok(errors.length === 0 && !!document.getElementById('pk-kw'), '二次切换仍无报错且页面正常');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
