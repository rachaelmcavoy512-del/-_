/* ============================================================
 * test_m65_orders_layout.js — 订单管理表格横向滚动布局（按钮不被裁切）
 * 运行：node test/test_m65_orders_layout.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const stats = JSON.stringify({ mats: ['免漆'], routes: [
  { route: '电子锯', mats: {}, n: 20, area: 3 }, { route: '雕刻机', mats: {}, n: 10, area: 1 },
], total: { n: 30, area: 4 } });
const orders = [
  { id: 1, order_no: 'ZD-LAY-1', source: 'import', customer: '客户甲', address: '长汀云庐 6-1103', designer: '谭', status: '生产中',
    area_stats: stats, cut_stats: '', cnc_cut: 0, saw_done: 0, status_at: '2026-12-23 10:00:00' },
  { id: 2, order_no: 'ZD-LAY-2', source: 'manual', customer: '客户乙', address: '保利臻誉 9-1301', designer: '', status: '已导入',
    area_stats: '', cut_stats: '', cnc_cut: 0, saw_done: 0, status_at: '2026-12-23 10:00:00' },
];

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 30 });
  global.fetch = async (p) => {
    const u = String(p);
    if (u === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' }],
    } }) };
    if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-57' }) };
    if (u === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin', 'designer'], all: ['admin', 'designer', 'sales', 'workshop', 'packing'] }) };
    if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tr[data-id="1"]') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));

  const wrap = document.getElementById('od-wrap'), tbl = document.getElementById('od-tbl');
  ok(!!wrap && wrap.style.overflowX === 'auto', '订单表格外包横向滚动容器（放大后右侧「操作」不再被裁）');
  ok(!!tbl && tbl.style.minWidth === '1360px', '订单表格设定最小宽度，列不被挤压变形');
  ok(tbl.querySelectorAll('thead th .col-grip').length === 10, '10 列列宽拖拽柄保留（M1-85 提醒并入地址下方）');
  ok(tbl.querySelector('tr[data-id="1"] td:last-child').classList.contains('od-ops-cell'), '操作列固定窄列，定产线/详情两按钮竖排不折行');
  ok(!!document.querySelector('#od-tbl a[data-act=open]'), '详情入口正常');
  ok(!!document.querySelector('#od-tbl a[data-act=designer]'), '设计师编辑入口正常');
  ok(!!document.getElementById('od-pager') && document.getElementById('od-pager').textContent.includes('共 2 单'), '底部分页条正常');

  /* 列宽拖拽保存 */
  const grip = tbl.querySelector('thead th[data-k="addr"] .col-grip');
  grip.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, clientX: 100 }));
  document.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientX: 260 }));
  document.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 260 }));
  ok(JSON.parse(localStorage.getItem('fms_od_colw_v2') || '{}').addr === 280, '列宽拖拽仍自动保存');
  document.querySelector('.mi[data-page="nesting"]').click();
  await new Promise(r => setTimeout(r, 40));
  document.querySelector('.mi[data-page="orders"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#od-tbl tr[data-id="1"]') && Date.now() - t1 < 3000) await new Promise(r => setTimeout(r, 25));
  ok(document.querySelector('#od-tbl colgroup').children[2].style.width === '280px', '重进订单管理按保存列宽显示（地址列第3列）');

  /* 产线筛选仍正常 */
  const lineSel = document.getElementById('od-line');
  lineSel.value = 'split'; lineSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 60));
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 1 && document.querySelector('#od-tbl tr[data-id="1"]'),
    '产线筛选功能不受影响');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
