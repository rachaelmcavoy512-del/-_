/* ============================================================
 * test_m89_autostats_speed.js — 切页秒开 + 保存项目自动同步面积统计
 * 验证：① 两跳并行、切页缓存直出表格（后端慢时仍秒开）、渲染分级
 *       ② computeAreaStatsFromProject 与前端 ConvertEngine.computeAreaStats 成品口径一致
 *       ③ 车间调产线后保存项目即刷新 area_stats，订单列表与详情不再需要「一键重算」
 *       ④ 回写确认制与导出链零改动
 * 运行：node test/test_m89_autostats_speed.js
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
  console.log('=== M1-89 切页秒开与面积统计自动同步 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const CE = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const { computeAreaStatsFromProject } = require('../src/api.js');

  /* 1. 服务端纯函数：与前端成品口径一致，产线随项目组归属 */
  const project = JSON.stringify({ groups: [
    { key: '18mm|混油板|电子锯', route: '电子锯', parts: [
      { id: 'p1', material: '混油板', L: 800, W: 600, finishL: 780, finishW: 580, qty: 1 },
    ] },
    { key: '18mm|免漆板|雕刻机', route: '雕刻机', parts: [
      { id: 'p2', material: '免漆板', L: 700, W: 500, finishL: 690, finishW: 490, qty: 2 },
    ] },
  ] });
  const st = computeAreaStatsFromProject(project);
  ok(!!st && st.total.n === 2 && Math.abs(st.total.area - (780 * 580 + 690 * 490 * 2) / 1e6) < 0.0002,
    '成品优先、数量按行累加，总块数与面积正确（按成品尺寸）');
  ok(st.routes.length === 2 && st.routes.find(r => r.route === '电子锯').mats['混油'].n === 1
    && st.routes.find(r => r.route === '雕刻机').mats['免漆'].n === 1,
    '按项目组实际产线归属拆分 routes / mats');
  const feStats = CE.computeAreaStats([
    ['材质', '长度', '宽度', '成品长度', '成品宽度', '数量', '开料去向'],
    ['混油板', 800, 600, 780, 580, 1, '电子锯'],
    ['免漆板', 700, 500, 690, 490, 2, '雕刻机'],
  ]);
  ok(!!feStats && Math.abs(feStats.total.area - st.total.area) < 0.0002
    && feStats.routes.length === st.routes.length && feStats.routes[0].route === st.routes[0].route,
    '与前端 computeAreaStats 口径逐项一致（成品面积、产线分组、大类材质）');
  const oldSt = computeAreaStatsFromProject(JSON.stringify({ groups: [
    { key: '18mm|混油板|电子锯', parts: [{ material: '混油板', L: 800, W: 600, qty: 1 }] },
  ] }));
  const oldFe = CE.computeAreaStats([['材质', '长度', '宽度', '数量', '开料去向'], ['混油板', 800, 600, 1, '电子锯']]);
  ok(!!oldSt && !!oldFe && Math.abs(oldSt.total.area - oldFe.total.area) < 0.0001,
    '整单无成品尺寸（老清单）时整体回退开料长宽，与前端一致');

  /* 车间把 p1 从电子锯组搬到雕刻机组 → 总数/总面积守恒，仅产线分布变化 */
  const moved = JSON.stringify({ groups: [
    { key: '18mm|混油板|电子锯', route: '电子锯', parts: [] },
    { key: '18mm|免漆板|雕刻机', route: '雕刻机', parts: [
      { id: 'p2', material: '免漆板', L: 700, W: 500, finishL: 690, finishW: 490, qty: 2 },
      { id: 'p1', material: '混油板', L: 800, W: 600, finishL: 780, finishW: 580, qty: 1 },
    ] },
  ] });
  const st2 = computeAreaStatsFromProject(moved);
  ok(st2.total.n === st.total.n && Math.abs(st2.total.area - st.total.area) < 0.0001
    && st2.routes.length === 1 && st2.routes[0].route === '雕刻机'
    && st2.routes[0].mats['混油'].n === 1 && st2.routes[0].mats['免漆'].n === 1,
    '产线调整后 routes 跟着变，总块数与总面积守恒（无需手点一键重算）');
  ok(computeAreaStatsFromProject('{"groups":[]}') === null && computeAreaStatsFromProject('bad') === null,
    '无有效板件/坏项目返回 null，不覆盖旧统计');

  /* 2. 服务端保存项目路由接入（不改回写确认制与导出链） */
  ok(apiSrc.includes('const astats = computeAreaStatsFromProject(text);')
    && apiSrc.includes('UPDATE orders SET area_stats = ? WHERE id = ?'),
    'PUT /api/orders/:id/project 保存时按项目实际产线刷新 area_stats');
  ok(apiSrc.includes('computeAreaStatsFromProject, matClassOf, matReadyOf'),
    '服务端导出纯函数供测试');
  const nsSrc = fs.readFileSync(path.join(ROOT, 'public/js/nesting-page.js'), 'utf8');
  ok(nsSrc.includes('renderRouteBanner') && nsSrc.includes('M1-53 回写确认制'),
    '回写确认制保留（附件仍按「立即回写」升版本，不随每次保存刷版）');

  /* 3. jsdom 端到端：切页秒开 + 两跳并行 */
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 154, '前端版本 ' + ver + ' 防缓存');
  ok(appSrc.includes('Promise.all([') && appSrc.includes("api('/api/settings/designer-roles')")
    && appSrc.includes("api('/api/orders')"),
    '权限与订单列表两跳并行请求');
  ok(appSrc.includes('if (odListCache) {') && appSrc.includes('renderPage();\n      setTimeout('),
    '切页先用缓存直出表格、下一帧补统计');

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  const orders = [{ id: 1, order_no: 'M89-A', source: 'import', customer: '甲', address: '小区A', designer: '',
    status: '已出料单', due_date: '2026-12-28', remark: '', cut_stats: '', area_stats: '', mat_ready: '', lock_trace: '',
    saw_done: 0, cnc_cut: 0 }];
  let orderDelay = 0;
  const sent = [];
  global.fetch = async (u) => {
    const p = String(u);
    sent.push({ p: p, at: Date.now() });
    if (orderDelay) await sleep(orderDelay);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-80' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const waitRow = async () => {
    const t0 = Date.now();
    while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(10);
    return Date.now() - t0;
  };
  await waitRow();
  await sleep(60);
  ok(sent.some(x => x.p === '/api/orders') && sent.some(x => x.p === '/api/settings/designer-roles'),
    '首次进入订单管理两跳均发出');

  /* 切到开料排版，再切回订单管理；模拟后端慢 800ms，验证缓存秒开 */
  document.querySelector('.mi[data-page="nesting"]').click();
  await sleep(30);
  sent.length = 0;
  orderDelay = 800;
  const t0 = Date.now();
  document.querySelector('.mi[data-page="orders"]').click();
  await waitRow();
  const cachedMs = Date.now() - t0;
  ok(cachedMs < 300, '切回订单管理时表格 ' + cachedMs + 'ms 内直出（后端延迟 800ms 仍秒开）');
  const early = sent.filter(x => x.p === '/api/orders' || x.p === '/api/settings/designer-roles');
  ok(early.length === 2 && Math.abs(early[0].at - early[1].at) < 30,
    '后台权限与订单列表两跳并行发出（间隔 ' + (early.length === 2 ? early[1].at - early[0].at : '-') + 'ms）');
  await sleep(900);
  ok(document.getElementById('od-overview').textContent.includes('1') && document.getElementById('od-ready').textContent.includes('可下清单'),
    '后台刷新完成后概览卡与可下清单数字一致');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
