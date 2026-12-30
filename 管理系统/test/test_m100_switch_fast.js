/* ============================================================
 * test_m100_switch_fast.js — 余料库/分拣打包切页秒开（慢接口不「没反应」）
 * 运行：node test/test_m100_switch_fast.js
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
  console.log('=== 1. 源码级：缓存直出与切页不等待权限 ===');
  const pk = fs.readFileSync(path.join(ROOT, 'public/js/packing-page.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 172, '前端版本 ' + ver + ' 防缓存');
  ok(pk.includes('let pkListCache = null;') && pk.includes('async function renderOrderPicker(seq, cached)')
    && pk.includes('if (Array.isArray(cached) && cached.length) { orders = cached; page = 1; renderPage(); }')
    && pk.includes('pkListCache = orders;'),
    '分拣打包：列表缓存直出 + 静默刷新 + 手动查询同步缓存');
  ok(pk.includes("api('/api/me').then(d =>") && !pk.includes("try { const d = await api('/api/me'); myRole"),
    '分拣打包 enter 不再 await /api/me，先同步画骨架');
  ok(app.includes('let rmListCache = null;') && app.includes('const paint = list => {')
    && app.includes('if (noFilter && Array.isArray(rmListCache)) paint(rmListCache);')
    && app.includes('if (rmSeq !== pageRenderSeq) return;'),
    '余料库：paint/load 分离、无筛选缓存直出、切页序号作废旧响应');

  console.log('=== 2. 端到端：400ms 慢接口下快速切页立即有反应 ===');
  const errors = [];
  process.on('unhandledRejection', e => errors.push('unhandledRejection: ' + (e && e.message || e)));
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push('window.error: ' + e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; global.window.XLSX = global.XLSX;

  const orders = [{ id: 1, order_no: 'PK-1', source: 'import', customer: '甲', address: '小区A', designer: '',
    status: '已出料单', due_date: '', remark: '', mat_ready: '', lock_trace: '', saw_done: 0, cnc_cut: 0,
    cut_stats: '', area_stats: '' }];
  const packOrders = [{ id: 1, order_no: 'PK-1', order_name_src: '小区A', customer: '甲', status: '已出料单',
    locked: 0, prog: { '混油': { total: 2, packed: 0 } } }];
  const remnants = [{ id: 1, code: 'RM-1', L: 800, W: 600, material: '混油', color: '白',
    from_order: 'PK-1', location: 'A3', status: '在库', created_at: '2026-12-30 10:00:00', note: '' }];

  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') { await sleep(400); return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'packing', 'nesting', 'orderDetail', 'remnants'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'packing', icon: '📦', label: '分拣打包' },
        { key: 'nesting', icon: '🔨', label: '开料排版' }, { key: 'orderDetail', icon: '📄', label: '订单详情' },
        { key: 'remnants', icon: '♻️', label: '余料库' }] } }) }; }
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-86' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    if (p.indexOf('/api/remnants?') === 0) { await sleep(400); return { ok: true, json: async () => ({ remnants, statuses: ['在库', '排版中', '已用', '用完'] }) }; }
    if (p === '/api/pack/orders') { await sleep(400); return { ok: true, json: async () => ({ orders: packOrders }) }; }
    if (p === '/api/pack/settings') return { ok: true, json: async () => ({ settings: {} }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  require('../public/js/packing-page.js');
  const wait = async sel => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  const go = p => document.querySelector('.mi[data-page="' + p + '"]').click();

  /* 余料库骨架秒开 */
  go('remnants');
  await sleep(40);
  ok(!!document.querySelector('#rm-tbl') && document.getElementById('main').textContent.includes('余料库'),
    '进余料库 40ms 内即出现页面骨架（不等 400ms 接口）');

  /* 余料库还在加载时切分拣打包：应立刻出现分拣打包骨架，不再停在余料库「加载中…」 */
  go('packing');
  await sleep(40);
  ok(!!document.querySelector('#pk-tbl') && !document.querySelector('#rm-tbl'),
    '余料库加载中切分拣打包 40ms 内立刻换页，不再「没反应」');

  /* 等慢接口回来，数据正确填充 */
  await sleep(650);
  ok(!!document.querySelector('#pk-tbl tbody tr[data-id="1"]')
    && document.querySelector('#pk-tbl tbody').textContent.includes('PK-1'),
    '分拣打包慢接口回来后数据正确显示');

  /* 再切余料库：缓存直出，无筛选时 40ms 内直接看到 RM-1 */
  go('remnants');
  await sleep(40);
  ok(document.querySelector('#rm-tbl tbody').textContent.includes('RM-1'),
    '切回余料库先直出缓存列表（RM-1），不等慢接口');
  await sleep(550);
  ok(errors.length === 0, '全过程 400ms 慢接口 + 快速切页零报错：' + (errors.join(' | ') || '无'));

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})();
