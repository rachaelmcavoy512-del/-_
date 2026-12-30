/* ============================================================
 * test_m107_clean_orders.js — M1-107 订单管理清爽化：筛选+A默认全收起+对齐+侧栏调宽
 * 覆盖：首次打开三条默认收起且折叠状态持久化；展开按钮统一靠右；
 *       可下清单搜索（焦点不丢、统计全量）；台账搜索+动作切换（统计全量）；
 *       左侧菜单栏拖拽调宽并记忆。
 * 运行：node test/test_m107_clean_orders.js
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

const { computeCutStats } = require('../src/api.js');
const cs = JSON.stringify(computeCutStats(JSON.stringify({
  groups: [{ key: '混油|18|电子锯', material: '混油', thickness: '18', route: '电子锯',
    sheets: [{ L: 2440, W: 1220, cut: false, parts: [{ w: 800, h: 600, finishL: 780, finishW: 580 }] }] }],
})));
const stats = JSON.stringify({ mats: ['混油'], routes: [{ route: '电子锯', mats: { '混油': { n: 1, area: 0.45 } }, n: 1, area: 0.45 }], total: { n: 1, area: 0.45 } });
const mkOrder = (id, no, addr, trace) => ({
  id, order_no: no, source: 'import', customer: '客户' + id, address: addr, designer: '',
  status: '已出料单', due_date: '2026-12-28', remark: '',
  mat_ready: JSON.stringify({ '混油': { ready: 1, at: '2026-12-20' } }),
  area_stats: stats, cut_stats: cs, cut_stats_at: '', saw_done: 0, cnc_cut: 0,
  lock_trace: JSON.stringify(trace),
});
const orders = [
  mkOrder(1, 'M107-A', '保利印江南 12幢 1802室', [
    { act: 'dispatch', t: '2026-12-30 14:40:13', by: 'admin', prev_status: '排版中' },
    { act: 'dispatch-undo', t: '2026-12-30 13:49:23', by: 'admin', prev_status: '排版中' },
    { act: 'dispatch', t: '2026-12-30 13:49:02', by: 'admin', prev_status: '排版中' },
  ]),
  mkOrder(2, 'M107-B', '万科城 3幢 501室', [
    { act: 'dispatch', t: '2026-12-30 15:00:00', by: 'zhang', prev_status: '排版中' },
  ]),
];

(async () => {
  console.log('=== M1-107 订单管理清爽化 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 182, '前端版本 ' + ver + ' 防缓存');
  ok(css.includes('.od-fold-hd .od-fold { margin-left: auto; }')
    && css.includes('.od-ready-head .od-fold { margin-left: auto; }')
    && css.includes('.od-fold-hd { display: flex;') && css.includes('background: var(--surface); border: 1px solid var(--line);'),
    '三条折叠头同款卡片样式，展开按钮统一靠右');
  ok(css.includes('.side { width: var(--side-w, 220px);') && css.includes('.side-grip'),
    '左侧菜单栏宽度走 CSS 变量并带拖拽手柄');
  ok(appSrc.includes("const OD_FOLD_KEY = 'fms_od_fold_v2'") && appSrc.includes("const SIDE_W_KEY = 'fms_side_w_v1'"),
    '折叠状态与菜单栏宽度独立持久化键');
  ok(!css.includes('.od-fold-hd.folded .od-dlog-tools { display: none; }')
    && css.includes('.od-fold-hd.folded .od-dlog-tools .od-dlog-acts { display: none; }'),
    '收起态只隐藏台账搜索/切换，展开按钮始终保留（M1-108b）');

  const errors = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.MouseEvent = dom.window.MouseEvent; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; dom.window.XLSX = global.XLSX;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return j({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting', 'settings'],
      catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'settings', icon: '⚙️', label: '系统设置' }],
    } });
    if (p === '/api/health') return j({ version: 'V2.0.0-M1-88' });
    if (p === '/api/settings/designer-roles') return j({ roles: ['admin'], all: ['admin'] });
    if (p === '/api/settings/due-unlock-password') return j({ configured: false });
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0)
      return j({ orders, statuses: ['已出料单'], route_confirmed: [1, 2] });
    if (p.indexOf('/api/settings') === 0) return j({});
    if (p.indexOf('/api/users') === 0) return j({ users: [], roles: ['admin'] });
    return j({});
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const wait = async (sel, ms = 4000) => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < ms) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await wait('#od-dlog-fold');

  /* 1. 首次打开默认全收起，展开按钮都在最右（各自折叠条最后一个元素） */
  const fReady = document.getElementById('od-ready-fold');
  const fList = document.getElementById('od-list-fold');
  const fDlog = document.getElementById('od-dlog-fold');
  ok(fReady.textContent.includes('展开') && fList.textContent.includes('展开') && fDlog.textContent.includes('展开'),
    '首次打开三条折叠头全部默认收起');
  ok(document.getElementById('od-ready-body').classList.contains('od-fold-hidden')
    && document.getElementById('od-list-body').classList.contains('od-fold-hidden')
    && !document.getElementById('od-dlog-card'),
    '默认收起后三块内容区都不占位');
  ok(fDlog.parentNode.lastElementChild === fDlog && fReady.parentNode.lastElementChild === fReady
    && fList.parentNode.lastElementChild === fList,
    '三条「展开」按钮均位于折叠条最右侧、左边对齐');

  /* 2. 展开可下清单 + 搜索（只过滤显示行、统计仍全量、焦点不丢） */
  fReady.click();
  await wait('#od-ready-kw');
  const readyHead = document.querySelector('.od-ready-head').textContent;
  const kwReady = document.getElementById('od-ready-kw');
  ok(!document.getElementById('od-ready-body').classList.contains('od-fold-hidden') && !!kwReady,
    '展开可下清单后出现搜索框');
  kwReady.focus();
  kwReady.value = '保利印江南';
  kwReady.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await sleep(20);
  const rRows = document.querySelectorAll('#od-ready-body .od-ready-tbl tbody tr');
  ok(rRows.length === 1 && rRows[0].textContent.includes('保利印江南 12幢')
    && document.activeElement === document.getElementById('od-ready-kw'),
    '可下清单搜索按地址过滤出 1 条，且输入焦点不丢');
  ok(document.querySelector('.od-ready-head').textContent === readyHead && readyHead.includes('可下 2 单'),
    '搜索不改变「可下 2 单」全量统计');

  /* 3. 展开下发台账 + 搜索 + 仅下发/仅撤回 */
  fDlog.click();
  await wait('#od-dlog-tbl');
  const dlogHead = document.querySelector('#od-dispatch-log .od-fold-hd').textContent;
  ok(document.querySelectorAll('#od-dlog-tbl tbody tr').length === 4, '下发台账展开显示 4 条全量记录');
  const kwDlog = document.getElementById('od-dlog-kw');
  ok(!!kwDlog && document.querySelectorAll('[data-dact]').length === 3, '台账含搜索框与全部/仅下发/仅撤回切换');
  kwDlog.focus();
  kwDlog.value = 'zhang';
  kwDlog.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await sleep(20);
  ok(document.querySelectorAll('#od-dlog-tbl tbody tr').length === 1
    && document.querySelector('#od-dlog-tbl tbody tr').textContent.includes('万科城 3幢')
    && document.activeElement === document.getElementById('od-dlog-kw'),
    '台账搜索按操作人过滤出 1 条且焦点不丢');
  kwDlog.value = '';
  kwDlog.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await sleep(20);
  document.querySelector('[data-dact="dispatch-undo"]').click();
  await wait('#od-dlog-tbl');
  ok(document.querySelectorAll('#od-dlog-tbl tbody tr').length === 1
    && document.querySelector('#od-dlog-tbl tbody tr').textContent.includes('撤回下发'),
    '「仅撤回」只显示 1 条撤回记录');
  ok(document.querySelector('#od-dispatch-log .od-fold-hd').textContent === dlogHead
    && dlogHead.includes('已下发 3 次') && dlogHead.includes('撤回 1 次'),
    '台账搜索/切换不改变全量统计口径（已下发 3 次 · 撤回 1 次）');

  /* 4. 折叠状态记忆：切到设置再切回，仍保持上次展开/收起 */
  document.querySelector('.mi[data-page="settings"]').click();
  await sleep(30);
  document.querySelector('.mi[data-page="orders"]').click();
  await wait('#od-dlog-fold');
  await sleep(60);
  ok(!document.getElementById('od-ready-body').classList.contains('od-fold-hidden')
    && document.getElementById('od-list-body').classList.contains('od-fold-hidden')
    && !!document.getElementById('od-dlog-card'),
    '切页回来恢复上次折叠状态（可下清单/台账展开、订单明细收起）');
  const foldSaved = JSON.parse(localStorage.getItem('fms_od_fold_v2') || '{}');
  ok(foldSaved.ready === false && (foldSaved.list == null || foldSaved.list === true) && foldSaved.dlog === true,
    '折叠状态写入 fms_od_fold_v2，下次打开自动沿用');

  /* 5. 左侧菜单栏宽度拖拽 + 记忆 */
  const grip = document.getElementById('side-grip');
  ok(!!grip, '左侧菜单栏右缘存在拖拽手柄');
  grip.dispatchEvent(new dom.window.MouseEvent('mousedown', { clientX: 220, bubbles: true }));
  document.dispatchEvent(new dom.window.MouseEvent('mousemove', { clientX: 280, bubbles: true }));
  document.dispatchEvent(new dom.window.MouseEvent('mouseup', { clientX: 280, bubbles: true }));
  const sideW = localStorage.getItem('fms_side_w_v1');
  ok(sideW === '280' && document.documentElement.style.getPropertyValue('--side-w') === '280px',
    '菜单栏拖宽到 280px 并自动保存');
  document.querySelector('.mi[data-page="settings"]').click();
  await sleep(20);
  document.querySelector('.mi[data-page="orders"]').click();
  await wait('#od-tbl tbody tr[data-id="1"]');
  ok(document.documentElement.style.getPropertyValue('--side-w') === '280px',
    '切页重绘后菜单栏宽度仍为 280px（不回弹）');

  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
