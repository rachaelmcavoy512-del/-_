/* ============================================================
 * test_m69_ui_refresh.js — 订单管理概览卡 + 商务视觉布局（纯前端展示，零业务改动）
 * 运行：node test/test_m69_ui_refresh.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const area = (saw, cnc) => JSON.stringify({ mats: ['免漆'], routes:
  [saw ? { route: '电子锯', mats: {}, n: saw, area: 1 } : null, cnc ? { route: '雕刻机', mats: {}, n: cnc, area: 1 } : null].filter(Boolean),
  total: { n: saw + cnc, area: 2 } });
const cut = (sawTotal, sawCut) => JSON.stringify({ total: sawTotal, cut: sawCut, groups: [
  { key: '18mm|免漆|电子锯', material: '免漆', thickness: 18, route: '电子锯', total: sawTotal, cut: sawCut },
] });
const orders = [
  { id: 1, order_no: 'ZD-OV-1', source: 'import', customer: '甲', address: '长地址测试小区1栋1单元1208室', designer: '谭', status: '生产中',
    area_stats: area(20, 10), cut_stats: cut(10, 4), cnc_cut: 0, saw_done: 0, status_at: '2026-12-25 10:00:00' },
  { id: 2, order_no: 'ZD-OV-2', source: 'import', customer: '乙', address: '地址2', designer: '', status: '开料完成',
    area_stats: area(15, 0), cut_stats: cut(5, 5), cnc_cut: 0, saw_done: 0, status_at: '2026-12-25 10:00:00' },
  { id: 3, order_no: 'ZD-OV-3', source: 'manual', customer: '丙', address: '地址3', designer: '', status: '生产中',
    area_stats: area(0, 8), cut_stats: '', cnc_cut: 1, saw_done: 0, status_at: '2026-12-25 10:00:00' },
];

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' }],
    } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-64' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin', 'designer'], all: ['admin', 'designer', 'sales', 'workshop', 'packing'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-overview .ov-card') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  const cards = document.querySelectorAll('#od-overview .ov-card');
  ok(cards.length === 3, '订单管理顶部新增 3 张概览统计卡');
  const txt = document.getElementById('od-overview').textContent;
  ok(txt.includes('订单总览') && txt.includes('3') && txt.includes('生产中 2'), '总览卡显示总单数与状态分布');
  ok(txt.includes('电子锯开料') && txt.includes('6') && txt.includes('已开 9 张 / 共 15 张') && txt.includes('ZD-OV-1'),
    '电子锯卡：已开 9 张 / 共 15 张 / 剩 6 张，显示在手订单号');
  ok(txt.includes('雕刻机开料') && txt.includes('10') && txt.includes('已开 8 块 / 共 18 块') && txt.includes('ZD-OV-1'),
    '雕刻机卡：已开 8 块 / 共 18 块 / 剩 10 块，显示在手订单号');

  /* 卡片下钻 */
  document.querySelector('.ov-card[data-ov="saw"]').click();
  await new Promise(r => setTimeout(r, 30));
  const ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  ok(ids.join(',') === '1', '点电子锯卡 → 只筛出电子锯手上的订单 ZD-OV-1');
  document.querySelector('.ov-card[data-ov="cnc"]').click();
  await new Promise(r => setTimeout(r, 30));
  ok(Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id')).join(',') === '1',
    '点雕刻机卡 → 只筛出雕刻机手上的订单 ZD-OV-1');
  document.querySelector('.ov-card[data-ov="all"]').click();
  await new Promise(r => setTimeout(r, 30));
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 3, '点总览卡 → 恢复显示全部订单');

  /* 单行 / 悬停全文 / 按钮化操作列 */
  const row1 = document.querySelector('#od-tbl tr[data-id="1"]');
  ok(row1.querySelector('td:nth-child(1)').getAttribute('title') === 'ZD-OV-1' &&
    row1.querySelector('td:nth-child(4)').getAttribute('title') === orders[0].address, '订单号/地址带 title 悬停看全文');
  ok(!!document.querySelector('#od-tbl a[data-act=open]'), '操作列「详情」按钮化后入口正常');

  /* 样式规则核验（表头吸顶、整表横向滚动；M1-70 起订单表按用户要求增加「详情」冻结列） */
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  ok(css.includes('#od-tbl thead th, #ns-tbl thead th { position: sticky; top: 0; z-index: 3; box-shadow: 0 1px 0 #e8eef2; }'), '表头纵向吸顶（只锁首行）');
  ok(css.includes('#ns-wrap { max-height: calc(100vh - 320px); min-height: 320px; overflow: auto; }'), '排版选单长表整表横向滚动，滚动容器随表头吸顶升级');
  ok(css.includes('.side { width: 220px; background: linear-gradient(180deg, var(--side-top), var(--side-bottom))'),
    '侧栏深墨蓝商务渐变 + 选中亮条');
  ok(!/#od-tbl[^{]*td\.pk-fix-r/.test(css), '订单管理未引入分拣打包的固定列规则（冻结列走独立规则）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
