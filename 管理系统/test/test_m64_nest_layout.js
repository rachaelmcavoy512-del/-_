/* ============================================================
 * test_m64_nest_layout.js — 开料排版选单页布局优化 + 产线筛选
 * 1) 表格横向滚动容器 + 操作按钮分两行不换行 + 开料进度明细折叠
 * 2) 产线筛选（全部/分线/仅电子锯/仅雕刻机/未分流）与关键词/分页联动
 * 运行：node test/test_m64_nest_layout.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const statsSplit = JSON.stringify({ mats: ['免漆'], routes: [
  { route: '电子锯', mats: {}, n: 20, area: 3 }, { route: '雕刻机', mats: {}, n: 10, area: 1 },
], total: { n: 30, area: 4 } });
const statsSaw = JSON.stringify({ mats: ['免漆'], routes: [{ route: '电子锯', mats: {}, n: 15, area: 2 }], total: { n: 15, area: 2 } });
const statsCnc = JSON.stringify({ mats: ['免漆'], routes: [{ route: '雕刻机', mats: {}, n: 8, area: 1 }], total: { n: 8, area: 1 } });
const orders = [
  { id: 1, order_no: 'ZD-SPLIT', source: 'import', customer: '分线客户', address: '悦锦湾', status: '生产中',
    area_stats: statsSplit, cut_stats: JSON.stringify({ total: 19, cut: 8, groups: [{ thk: 18, mat: '免漆', cut: 8, total: 19 }] }),
    cnc_cut: 0, saw_done: 0, status_at: '2026-12-23 10:00:00' },
  { id: 2, order_no: 'ZD-SAW', source: 'import', customer: '仅电子锯客户', address: '保利', status: '排版中',
    area_stats: statsSaw, cut_stats: '', cnc_cut: 0, saw_done: 1, status_at: '2026-12-23 10:00:00' },
  { id: 3, order_no: 'ZD-CNC', source: 'manual', customer: '仅雕刻机客户', address: '印象外滩', status: '已导入',
    area_stats: statsCnc, cut_stats: '', cnc_cut: 1, saw_done: 0, status_at: '2026-12-23 10:00:00' },
  { id: 4, order_no: 'ZD-NONE', source: 'manual', customer: '未分流客户', address: '东品和院', status: '已导入',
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
    if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    if (u.indexOf('/api/orders/') === 0 && u.indexOf('/project') > 0) return { ok: true, json: async () => ({ project: null }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tr[data-id="1"]') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  document.querySelector('.mi[data-page="nesting"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#ns-tbl tr[data-id="1"]') && Date.now() - t1 < 3000) await new Promise(r => setTimeout(r, 25));

  const wrap = document.getElementById('ns-wrap'), tbl = document.getElementById('ns-tbl');
  ok(!!wrap && wrap.style.overflowX === 'auto', '表格外包横向滚动容器（窗口窄/列宽大也不裁按钮）');
  ok(!!tbl && tbl.style.minWidth === '1280px', '表格设定最小宽度，列不被挤压变形');
  ok(tbl.querySelectorAll('thead th .col-grip').length === 9, '9 列列宽拖拽柄保留');
  const ops = tbl.querySelector('tr[data-id="1"] .ns-ops');
  ok(!!ops && ops.style.whiteSpace === 'nowrap' && ops.querySelectorAll(':scope > div').length === 2,
    '操作列分两行：上排进入排版/详情，下排两个完成按钮');
  const mark = ops.querySelector('.ns-mark-btns');
  ok(!!mark && mark.style.whiteSpace === 'nowrap' && mark.querySelectorAll('button').length === 2,
    '下排两按钮同行不换行（电子锯完成 + 雕刻机完成）');
  ok(tbl.querySelector('tr[data-id="1"] button[data-act=sawdone]') && tbl.querySelector('tr[data-id="1"] button[data-act=cncdone]'),
    '双完成按钮仍完整存在（权限与密码逻辑不变）');

  /* 开料进度明细折叠 */
  const cut = tbl.querySelector('tr[data-id="1"] .ns-cut');
  const visibleCut = cut.querySelector('b').textContent + ' ' + cut.querySelector('div.hint').textContent;
  ok(visibleCut.includes('已开 8/19 张') && visibleCut.includes('剩 11 张未开') && !visibleCut.includes('18mm|免漆'),
    '开料进度默认只显示汇总，长明细不再撑宽表格');
  const detailBtn = cut.querySelector('a[data-act=cutdetail]');
  ok(!!detailBtn, '开料进度有「明细」入口');
  /* M1-53：明细改为大字弹窗（原 inline 展开/收起废弃） */
  detailBtn.click();
  let modalMask = [...document.querySelectorAll('.modal-mask')].pop();
  ok(!!modalMask && modalMask.querySelector('.modal') && modalMask.textContent.includes('已开 8'),
    '点「明细」弹大字明细窗（含已开张数）');
  modalMask.querySelector('#cutDetailClose').click();
  ok(![...document.querySelectorAll('.modal-mask')].pop(), '弹窗关闭复原');

  /* 产线筛选 */
  const lineSel = document.getElementById('ns-line');
  ok(!!lineSel && Array.prototype.map.call(lineSel.options, o => o.textContent).join('|') ===
    '全部产线|✂ 分线|仅电子锯|仅雕刻机|未分流', '产线筛选 5 项与订单管理首页一致');
  const expect = [
    ['split', ['ZD-SPLIT']], ['saw', ['ZD-SAW']], ['cnc', ['ZD-CNC']], ['none', ['ZD-NONE']], ['', ['ZD-SPLIT', 'ZD-SAW', 'ZD-CNC', 'ZD-NONE']],
  ];
  for (const [val, want] of expect) {
    lineSel.value = val; lineSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    /* M1-83 补单标签并入订单号单元格，取 <b> 中的纯订单号 */
    const got = Array.prototype.map.call(document.querySelectorAll('#ns-tbl tbody tr[data-id] td:first-child b'), c => c.textContent.trim());
    ok(got.join(',') === want.join(','), '产线筛选「' + (val || '全部产线') + '」→ ' + want.join('、'));
  }
  /* 关键词 + 产线叠加 */
  lineSel.value = 'split'; lineSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const kw = document.getElementById('ns-kw');
  kw.value = '保利'; kw.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ok(document.querySelectorAll('#ns-tbl tbody tr[data-id]').length === 0 && !document.getElementById('ns-pager').textContent,
    '关键词与产线筛选叠加生效，无结果时分页条隐藏');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
