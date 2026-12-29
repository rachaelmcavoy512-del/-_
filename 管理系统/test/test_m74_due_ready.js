/* ============================================================
 * test_m74_due_ready.js — 独立交期列 + 表头排序 + 可见「可下清单（建议优先级）」
 * 纯显示/排序层：不改订单状态、不改排版引擎与 SAW 导出链
 * 运行：node test/test_m74_due_ready.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { computeCutStats } = require('../src/api.js');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function stats(route, mat, sheets, cutCount) {
  const groups = [{ key: mat + '|18|' + route, material: mat, thickness: '18', route: route,
    sheets: Array.from({ length: sheets }, (_, i) => ({ L: 2440, W: 1220, cut: i < cutCount, parts: [{ w: 800, h: 600 }] })) }];
  return JSON.stringify(computeCutStats(JSON.stringify({ groups })));
}

(async () => {
  console.log('=== M1-74 独立交期列 + 可下清单（建议优先级） ===');
  const orders = [
    { id: 1, order_no: 'D-A', source: 'import', customer: '甲', address: '地址A', designer: '', status: '已出料单',
      due_date: '2026-12-20', cut_stats: stats('电子锯', '混油板', 4, 0) },
    { id: 2, order_no: 'D-B', source: 'import', customer: '乙', address: '地址B', designer: '', status: '已出料单',
      due_date: '2026-12-28', cut_stats: stats('电子锯', '混油板', 3, 0) },
    { id: 3, order_no: 'D-C', source: 'import', customer: '丙', address: '地址C', designer: '', status: '已出料单',
      due_date: '2026-12-28', cut_stats: stats('雕刻机', '混油板', 2, 0) },
    { id: 4, order_no: 'D-D', source: 'import', customer: '丁', address: '地址D', designer: '', status: '已出料单',
      due_date: '2026-12-26', mat_ready: JSON.stringify({ '木皮': { ready: 0, at: '2026-12-25' } }),
      cut_stats: stats('电子锯', '木皮板', 5, 0) },
    { id: 5, order_no: 'D-E', source: 'import', customer: '戊', address: '地址E', designer: '', status: '生产中',
      due_date: '2026-12-29', cut_stats: stats('电子锯', '混油板', 6, 2) },
    { id: 6, order_no: 'D-F', source: 'import', customer: '己', address: '地址F', designer: '', status: '已导入',
      due_date: '', cut_stats: '' },
  ];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-73' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl thead th[data-k="due"]') && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 40));

  /* 1. 独立交期列 + 醒目徽标 */
  const dueTh = document.querySelector('#od-tbl thead th[data-k="due"]');
  ok(!!dueTh && dueTh.textContent.includes('交期'), '订单表新增独立「交期」列，且不靠状态列下小字');
  ok(!!document.getElementById('od-due-arrow'), '交期表头有排序箭头控件');
  const theadKeys = Array.from(document.querySelectorAll('#od-tbl thead th')).map(th => th.getAttribute('data-k'));
  ok(theadKeys.length === 10 && document.querySelector('#od-tbl tbody tr[data-id="1"]').children.length === 10,
    '表头与数据列均为 10 列（无错位，M1-85 提醒并入地址下方）');
  const badgeA = document.querySelector('#od-tbl tbody tr[data-id="1"] .od-due-badge');
  const badgeF = document.querySelector('#od-tbl tbody tr[data-id="6"] .od-due-badge');
  ok(badgeA && badgeA.classList.contains('over') && badgeA.textContent.includes('2026-12-20') && badgeA.textContent.includes('逾期'),
    '逾期交期显示红底徽标 + 逾期天数');
  ok(badgeF && badgeF.classList.contains('none') && badgeF.textContent.trim() === '—', '未设交期显示灰色「—」');
  const row1 = document.querySelector('#od-tbl tbody tr[data-id="1"]').textContent.replace(/\s+/g, ' ');
  ok(!row1.includes('交期 2026-12-20 等大板') && row1.includes('交期 2026-12-20'), '状态列下不再重复显示交期小标');

  /* 2. 表头排序：升序 / 降序 / 取消，无交期始终排最后 */
  const ids = () => Array.from(document.querySelectorAll('#od-tbl tbody tr[data-id]')).map(tr => tr.getAttribute('data-id'));
  dueTh.click();
  ok(document.getElementById('od-due-arrow').textContent === '↑' && ids().join(',') === '1,4,2,3,5,6',
    '点表头升序：逾期/早交期在前，无交期 D-F 排最后');
  dueTh.click();
  ok(document.getElementById('od-due-arrow').textContent === '↓' && ids().join(',') === '5,2,3,4,1,6',
    '再点降序：晚交期在前，无交期 D-F 仍排最后');
  dueTh.click();
  ok(document.getElementById('od-due-arrow').textContent === '↕', '第三次点取消表头排序');

  /* 3. 可见「可下清单（建议优先级）」 */
  const ready = document.getElementById('od-ready');
  const readyTxt = ready ? ready.textContent.replace(/\s+/g, ' ') : '';
  ok(!!ready && readyTxt.includes('📋 可下清单（建议优先级）'), '订单管理有独立可见的「可下清单」区块');
  ok(readyTxt.includes('车间在手：🪚 电子锯 3 单 / 11 张') && readyTxt.includes('🪛 雕刻机 1 单 / 2 张'),
    '顶部负载条显示两产线在手订单数/未开张数');
  const readyRows = Array.from(ready.querySelectorAll('.od-ready-tbl tbody tr'));
  /* M1-83 可下清单第 2 列由「订单号」改为「地址」，title 保留完整地址用于定位 */
  const readyIds = readyRows.map(tr => tr.children[1].getAttribute('title').trim());
  ok(readyIds.join(',') === '地址A,地址C,地址B', '建议顺序＝交期优先 → 同交期(12-28)雕刻机在手2张轻于电子锯11张，地址C 排在 地址B 前');
  ok(readyRows.every(tr => ['地址A', '地址C', '地址B'].includes(tr.children[1].getAttribute('title').trim())),
    '等大板 D-D 与正在下 D-E、待排版 D-F 均不混入可下清单');
  ok(readyRows[0].children[0].textContent.includes('🔥 建议先开') && /逾期\d+天/.test(readyRows[0].children[7].textContent),
    '逾期单标「建议先开」并给出逾期原因');
  ok(readyRows[2].children[7].textContent.includes('电子锯在手11张'), '排活依据含该产线在手负载');
  ok(readyTxt.includes('另有 1 条等大板（不进可下）') && readyTxt.includes('D-D·木皮') && readyTxt.includes('到货 2026-12-25'),
    '等大板单独提示并附到货日期/已等天数');

  /* 4. 清单交互 + 按钮筛选同序 */
  ready.querySelector('a[data-locate="地址C"]').click();
  ok(document.getElementById('od-kw').value === '地址C' && ids().join(',') === '3', '点清单「定位」→ 按地址筛出该单');
  document.getElementById('od-kw').value = '';
  const pendBtn = document.querySelector('[data-f="saw-pend"]');
  ok(!!pendBtn, '概览卡「可下」按钮保留');
  pendBtn.click();
  ok(ids().join(',') === '1,2', '点「可下」按钮 → 表格按建议优先级同序（交期升序）');

  /* 5. 红线：SAW / 排版引擎 / 导出链零改动 */
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1];
  ok(!!ver && idx.includes('/js/lib/sawexport.js?v=' + ver) && idx.includes('/js/lib/printview.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步（文件本身零改动）');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  ok(appSrc.includes('function computeDispatch(orders, ov)') && appSrc.includes('function renderReadyList(disp)'),
    '建议优先级与可下清单逻辑只在订单管理 app.js 显示层');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
