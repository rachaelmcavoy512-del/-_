/* ============================================================
 * test_m81_route_confirm.js — 设计师一键导入 + 排版负责人「定产线」入口
 * 验证：① 服务端定线接口与持久化源码契约 ② 订单列表定产线按钮与标记
 *       ③ 从订单打开原清单改判、确认定线不重传 csv-src、AI 工具与 SAW 链零改动
 * 运行：node test/test_m81_route_confirm.js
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
  console.log('=== M1-81 普通订单定产线入口 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const cvSrc = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  ok(apiSrc.includes("route('POST', '/api/orders/:id/route-confirm'") && apiSrc.includes("key = 'route_confirmed_orders'"),
    '服务端新增定线确认接口（settings 持久化、老库零表结构改动）');
  ok(apiSrc.includes("kind = 'checklist'") && apiSrc.includes("无法确认定线") && apiSrc.includes("'order-route-confirm'"),
    '定线接口校验标准清单存在并写审计留痕');
  ok(apiSrc.includes('route_confirmed: confirmed') && apiSrc.includes('route_confirmed: arr'),
    '订单列表与确认接口均返回定线标记');
  ok(cvSrc.includes("mode === 'route'") && cvSrc.includes('/route-apply'), '定线模式复用改判界面且单次事务提交、不重传原始清单');
  ok(!apiSrc.includes("'待定线',") && !apiSrc.includes("'已定线',"), '未改订单状态枚举，仅显示层标记');

  /* ---------- 前端 jsdom：列表标记 + 定线流程 ---------- */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]), utils: { aoa_to_sheet: a => a, book_new: () => ({}), book_append_sheet: () => {} } };
  global.window.XLSX = global.XLSX;
  const CSV = '板号,项目地址,房间,柜体,板件名称,材质,颜色,成品长度,成品宽度,厚度,数量,纹理,前封边,后封边,左封边,右封边,板件条码,订单号\r\n' +
    'P1,小区A,厨房,厨柜,侧板,混油板,白,800,600,18,1,,0,0,0,0,BC001,M81-TEST\r\n';
  const calls = [];
  const CE = require('../public/js/lib/convert-engine.js');
  global.window.ConvertEngine = CE.ConvertEngine || CE;
  const rules = (CE && CE.defaultRules && CE.defaultRules()) || {};
  global.fetch = async (u, init) => {
    const p = String(u);
    let payload = null; try { payload = init && init.body ? JSON.parse(init.body) : null; } catch (e) { }
    calls.push({ p, method: (init && init.method) || 'GET', body: payload });
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'convert'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'orderDetail', icon: '📄', label: '订单详情' },
        { key: 'convert', icon: '📄', label: '清单转换' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({
      orders: [
        { id: 11, order_no: 'M81-A', source: 'import', customer: '甲', address: 'A', designer: '', status: '已导入', due_date: '', cut_stats: '' },
        { id: 12, order_no: 'M81-B', source: 'import', customer: '乙', address: 'B', designer: '', status: '排版中', due_date: '', cut_stats: '' },
        { id: 13, order_no: 'M81-C', source: 'import', customer: '丙', address: 'C', designer: '', status: '已出料单', due_date: '', cut_stats: '' },
      ],
      statuses: ['已导入'], route_confirmed: [12],
    }) };
    if (p === '/api/orders/11') return { ok: true, json: async () => ({ order: { id: 11, order_no: 'M81-A' },
      items: [], files: [{ id: 99, kind: 'csv-src', orig_name: 'M81-A_原始清单.csv' }], project: null, statuses: ['已导入'] }) };
    if (p === '/api/files/99') return { ok: true, arrayBuffer: async () => new TextEncoder().encode(CSV).buffer };
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: JSON.stringify(rules) }) };
    if (p === '/api/orders/11/route-apply')
      return { ok: true, json: async () => ({ ok: true, count: 3, route_confirmed: [11] }) };
    if (p.indexOf('/api/orders/11/files?') === 0 || p.indexOf('/api/orders/11/area-stats') === 0 || p === '/api/orders/11/route-confirm')
      return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  require('../public/js/convert-page.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="11"]') && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 25));
  await sleep(40);

  const row11 = document.querySelector('#od-tbl tbody tr[data-id="11"]');
  const row12 = document.querySelector('#od-tbl tbody tr[data-id="12"]');
  const row13 = document.querySelector('#od-tbl tbody tr[data-id="13"]');
  ok(!!document.querySelector('#od-tbl a[data-act="route"]') && document.querySelector('#od-tbl a[data-act="route"]').textContent.includes('定产线'),
    '订单列表新增可见「⚙️ 定产线」入口');
  ok(row11 && row11.textContent.includes('⏳ 待定线'), '新导入未定线订单显示「⏳ 待定线」');
  ok(row12 && row12.textContent.includes('✅ 已定线') && !row12.textContent.includes('⏳ 待定线'), '已确认订单显示「✅ 已定线」');
  ok(row13 && !row13.textContent.includes('待定线'), '老订单（已出料单及以后）不显示待定线，避免误报');

  /* 点击定产线：读取本单 csv-src → 载入清单转换改判界面 */
  row11.querySelector('a[data-act="route"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#cv-import-order') && Date.now() - t1 < 4000) await new Promise(r => setTimeout(r, 25));
  await sleep(40);
  const impBtn = document.querySelector('#cv-import-order');
  ok(!!impBtn && impBtn.textContent.includes('确认定线'), '进入「清单转换 · 订单定产线」，按钮为「✅ 确认定线」');
  ok(!!document.querySelector('#cv-result') && document.querySelector('#cv-result').textContent.includes('M81-A_原始清单.csv'),
    '自动载入该订单原始清单并渲染改判表格');
  const beforeCalls = calls.length;
  impBtn.click();
  await sleep(120);
  const newCalls = calls.slice(beforeCalls);
  const applyCalls = newCalls.filter(c => c.p === '/api/orders/11/route-apply');
  const applyFiles = applyCalls.length && applyCalls[0].body && applyCalls[0].body.files || [];
  ok(applyCalls.length === 1 && applyFiles.some(f => f.kind === 'checklist'),
    'M1-102 确认定线单次事务回写标准清单（5 个请求合并为 1 个）');
  ok(applyFiles.some(f => f.kind === 'cnc-csv'), '确认定线同一次回写分流 CSV');
  ok(!applyFiles.some(f => f.kind === 'csv-src') && !newCalls.some(c => c.p.indexOf('kind=csv-src') > 0),
    '确认定线不重传 csv-src，设计师 AI 工具转换不受影响');
  ok(!!(applyCalls[0] && applyCalls[0].body && applyCalls[0].body.stats),
    '确认定线同一次提交面积统计与定线标记');

  console.log('结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
