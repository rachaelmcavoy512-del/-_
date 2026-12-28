/* ============================================================
 * test_m76_ui_polish.js — 订单管理首屏精简（隐藏兼容行 + 在手单数 + 已开/总标注
 *                          + 老排版按材质拆兜底 + 可下清单「另等大板」提示）
 * 纯显示层：不改订单状态、不改排版引擎与 SAW 导出链
 * 运行：node test/test_m76_ui_polish.js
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

function stats(route, mats, sheets, cutCount) {
  const groups = mats.map(mat => ({ key: mat + '|18|' + route, material: mat, thickness: '18', route: route,
    sheets: Array.from({ length: sheets }, (_, i) => ({ L: 2440, W: 1220, cut: i < cutCount, parts: [{ w: 800, h: 600 }] })) }));
  return JSON.stringify(computeCutStats(JSON.stringify({ groups })));
}
/* 老格式排版：groups 无产线段（key 第 3 段不是产线），也没有 matAreas/details */
function oldStats(mat, sheets) {
  return JSON.stringify({ groups: [{ key: '2440|' + mat + '|18', material: mat, total: sheets, cut: 0,
    sheets: Array.from({ length: sheets }, () => ({ L: 2440, W: 1220, cut: false, parts: [] })) }] });
}

(async () => {
  console.log('=== M1-76 订单管理首屏精简与口径标注 ===');
  const orders = [
    { id: 1, order_no: 'P-A', source: 'import', customer: '甲', address: '地址A', designer: '', status: '已出料单',
      due_date: '2026-12-29',
      /* 同单混油到位 + 木皮等大板，验证「另等大板」提示 */
      mat_ready: JSON.stringify({ '木皮': { ready: 0, at: '2026-12-25' } }),
      cut_stats: stats('电子锯', ['混油板', '木皮板'], 3, 0) },
    { id: 2, order_no: 'P-OLD', source: 'import', customer: '乙', address: '地址B', designer: '', status: '已出料单',
      due_date: '', cut_stats: oldStats('混油板', 2) },
    { id: 3, order_no: 'P-WORK', source: 'import', customer: '丙', address: '地址C', designer: '', status: '生产中',
      due_date: '', cut_stats: stats('雕刻机', ['混油板'], 2, 1) },
    { id: 4, order_no: 'P-NEST', source: 'import', customer: '丁', address: '地址D', designer: '', status: '排版中',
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
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-76' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl thead th[data-k="due"]') && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 40));

  const ov = document.getElementById('od-overview');
  const ovTxt = ov.textContent.replace(/\s+/g, ' ');
  const dp = document.getElementById('od-dispatch');
  const dpTxt = dp.textContent.replace(/\s+/g, ' ');
  const ready = document.getElementById('od-ready');
  const readyTxt = ready.textContent.replace(/\s+/g, ' ');

  /* A + 隐藏：不渲染兼容提示行，在手订单简化为单数 */
  ok(!ov.querySelector('.ov-extra') && !ovTxt.includes('老排版未分产线') && !ovTxt.includes('待排版（'),
    '隐藏电子锯/雕刻机卡片底部兼容字（.ov-extra 不渲染）');
  ok(ovTxt.includes('在手 4 单') && !ovTxt.includes('在手订单：'), '订单总览在手订单简化为「在手 4 单」');
  ok(ovTxt.includes('可下 3 张') && ovTxt.includes('正在下 2 张（已开 1 张）'), '电子锯/雕刻机两卡原有数字与按钮不受影响');

  /* C：已开/总板件面积标注 */
  ok(ovTxt.includes('已开/总板件成品面积（㎡）：'), '板件成品面积行明确标注「已开/总」，防误读');

  /* B：老格式排版按材质拆兜底，不再自相矛盾 */
  ok(dpTxt.includes('已排好可交车间 2 单') && dpTxt.includes('混油 可开 2 单 / 5 张'),
    '按材质拆用老格式 groups 兜底，已排好可交车间不再与「暂无材质数据」打架');
  ok(!dpTxt.includes('暂无已定稿订单的材质数据'), '移除旧的空提示文案');
  ok(!!dp.querySelector('[data-f="q-mat-ready-混油"]') && !!dp.querySelector('[data-f="q-mat-wait-木皮"]'),
    '兜底材质按钮带筛选入口（可开/等大板）');

  /* D：可下清单到位材质旁提示同单另等大板 */
  const rows = Array.from(ready.querySelectorAll('.od-ready-tbl tbody tr'));
  const rowA = rows.find(tr => tr.children[1].getAttribute('title').trim() === '地址A');
  ok(!!rowA && rowA.children[3].textContent.includes('✅ 混油') && rowA.children[3].textContent.includes('另等大板：木皮'),
    '可下清单「到位材质」旁标出同单另等大板材质');
  ok(!rows.some(tr => tr.children[1].getAttribute('title').trim() === '地址B'),
    '老格式未分产线排版只在按材质拆兜底显示，不硬塞进按产线排活的可下清单');
  ok(readyTxt.includes('另有 1 条等大板（不进可下）'), '等大板仍不混入可下清单');

  /* 红线：纯显示层，版本同步，引擎/导出零改动 */
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1];
  ok(!!ver && Number(ver.slice(4)) >= 136 && idx.includes('/js/lib/sawexport.js?v=' + ver) && idx.includes('/js/lib/printview.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步（不写死版本号，打包递增不影响）');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  ok(/\.ov-extra\s*\{\s*display:\s*none/.test(css) && css.includes('.od-ready-waitmat'), '样式兜底隐藏 .ov-extra 且新增另等大板提示样式');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
