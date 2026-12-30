/* ============================================================
 * test_m83_ui_clean.js — 界面清爽化 + 醒目开料提醒 + 成品面积口径
 * 验证：① computeAreaStats 优先成品尺寸、缺列回退开料尺寸
 *       ② computeCutStats 新增 finishMatAreas，原 matAreas/details/util 零变化
 *       ③ 订单管理/开料排版去来源列、加开料提醒、右侧操作固定与竖排
 *       ④ 可下清单地址列+排活依据加宽+成品面积、展开收起默认展开
 *       ⑤ 订单详情「排产与下发」默认收起；一键导入默认备注清空
 * 运行：node test/test_m83_ui_clean.js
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
  console.log('=== M1-83 界面清爽化与成品面积口径 ===');
  const CE = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const { computeCutStats } = require('../src/api.js');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const cvSrc = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  /* 1. 引擎纯函数：成品优先、缺列回退 */
  const aoaFinish = [
    ['材质', '长度', '宽度', '成品长度', '成品宽度', '数量', '开料去向'],
    ['混油板', 800, 600, 780, 580, 2, '电子锯'],
  ];
  const st1 = CE.computeAreaStats(aoaFinish);
  ok(!!st1 && Math.abs(st1.total.area - 780 * 580 * 2 / 1e6) < 0.0002,
    'computeAreaStats 优先按成品长×成品宽×数量统计（不按开料尺寸）');
  const st2 = CE.computeAreaStats([['材质', '长度', '宽度', '数量'], ['混油板', 800, 600, 1]]);
  ok(!!st2 && st2.total.area === 0.48, '缺成品列时回退开料长宽，兼容老清单');

  /* 2. 服务端统计：新增 finishMatAreas，原 matAreas/details/util 不变 */
  const cs = computeCutStats(JSON.stringify({
    groups: [{ key: '混油|18|电子锯', material: '混油', thickness: '18', route: '电子锯',
      sheets: [{ L: 2440, W: 1220, cut: false, parts: [{ w: 800, h: 600, finishL: 780, finishW: 580 }] }] }],
  }));
  ok(!!cs && Array.isArray(cs.finishMatAreas) && cs.finishMatAreas[0].partTotal === 0.45
    && cs.finishMatAreas[0].partCut === 0,
    'computeCutStats 新增成品尺寸面积汇总 finishMatAreas（总 0.45 ㎡ / 已开 0）');
  ok(cs.matAreas[0].partTotal === 0.48 && cs.details[0].partArea === 480000 && cs.details[0].util > 0,
    '原 matAreas/details/util 保持开料尺寸口径零变化（SAW/利用率不受影响）');

  /* 3. 源码级契约 */
  ok(css.includes('max-width: 1496px') && css.includes('#ns-tbl tbody td:not([colspan]):last-child { position: sticky; right: 0; }'),
    '主内容区居中收窄 + 开料排版选单页右侧操作列固定');
  ok(css.includes('.od-cut-remind') && css.includes('.od-ready-tbl .od-ready-addr') && css.includes('.od-ready-tbl .od-reason { color: #5d6b7c; font-size: 11px; min-width: 260px;'),
    '醒目开料提醒、地址省略号、排活依据加宽样式齐备');
  ok(appSrc.includes('data-k="addr">地址 / 开料提醒') && appSrc.includes('data-k="oname">订单名 / 开料提醒')
    && !appSrc.includes('<th data-k="src">来源</th>'),
    '两表均去「来源」列，提醒分别并入订单管理地址列与开料排版订单名列');
  ok(appSrc.includes("remark: ''") && !cvSrc.includes("remark: '清单转换一键导入'"),
    '设计师一键导入不再写「清单转换一键导入」占位备注');
  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 146 && idx.includes('/js/lib/sawexport.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步');

  /* 4. jsdom 端到端：订单管理 + 开料排版选单页 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = CE;
  const orders = [
    { id: 1, order_no: 'M83-A', source: 'manual', customer: '甲', address: '很长的地址AA小区10栋2单元301室', designer: '',
      status: '已出料单', due_date: '2026-12-28', remark: '台面需对纹拼板',
      area_stats: JSON.stringify({ mats: ['免漆', '混油', '木皮', '其它'], routes: [{ route: '电子锯', mats: { '混油': { n: 1, area: 0.45 } }, n: 1, area: 0.45 }], total: { n: 1, area: 0.45 } }),
      cut_stats: JSON.stringify(cs), cut_stats_at: '', saw_done: 0, cnc_cut: 0 },
    { id: 2, order_no: 'M83-B', source: 'import', customer: '乙', address: '地址B', designer: '',
      status: '已导入', due_date: '', remark: '', cut_stats: '', saw_done: 0, cnc_cut: 0 },
  ];
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'nesting', 'convert'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }, { key: 'convert', icon: '📄', label: '清单转换' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'], route_confirmed: [1] }) };
    if (p === '/api/orders/1') return { ok: true, json: async () => ({ order: orders[0], items: [], files: [], project: null, statuses: ['已导入'] }) };
    if (p.indexOf('/api/orders/1/project') === 0) return { ok: true, json: async () => ({ project: null }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(25);
  await sleep(40);

  const hd = Array.from(document.querySelectorAll('#od-tbl thead th')).map(th => th.textContent.trim());
  ok(hd.includes('地址 / 开料提醒') && !hd.includes('来源') && hd.length === 11, '订单列表 11 列（含勾选列）：去来源、提醒并入地址列');
  const row1 = document.querySelector('#od-tbl tbody tr[data-id="1"]');
  ok(row1.children[3].querySelector('.od-addr-remind').textContent.includes('台面需对纹拼板')
    && row1.children[3].querySelector('.od-addr-line').textContent.includes('很长的地址')
    && row1.children[1].textContent.includes('补单'),
    '地址列两行：上行地址、下行醒目开料提醒，补单标签并入订单号不丢信息');
  ok(row1.children[10].classList.contains('od-ops-cell') && row1.querySelectorAll('a[data-act=route],a[data-act=open]').length === 2,
    '固定操作列两按钮竖排（定产线/详情）');
  ok(document.getElementById('od-list-body').classList.contains('od-fold-hidden')
    && document.getElementById('od-ready-body').classList.contains('od-fold-hidden'),
    '订单明细与可下清单默认收起（M1-107）');
  document.getElementById('od-list-fold').click();
  document.getElementById('od-ready-fold').click();
  ok(!document.getElementById('od-list-body').classList.contains('od-fold-hidden')
    && !document.getElementById('od-ready-body').classList.contains('od-fold-hidden'),
    '订单明细与可下清单均可展开');
  document.getElementById('od-list-fold').click();
  document.getElementById('od-ready-fold').click();

  const rHead = Array.from(document.querySelectorAll('.od-ready-tbl thead th')).map(th => th.textContent.trim());
  const rRow = document.querySelector('.od-ready-tbl tbody tr');
  ok(rHead[1] === '地址' && rHead[6] === '板件成品面积', '可下清单第 2 列改地址、面积列标成品面积');
  ok(!!rRow && rRow.children[1].getAttribute('title') === orders[0].address && rRow.children[6].textContent.includes('0.5'),
    '可下清单地址悬停全文 + 板件成品面积 0.5 ㎡（非开料面积 0.48）');
  ok(document.getElementById('od-dispatch').textContent.includes('按材质') && !document.getElementById('od-dispatch').textContent.includes('按材质拆（看哪些'),
    '下发看板按材质按钮左移同行');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
