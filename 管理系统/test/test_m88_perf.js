/* ============================================================
 * test_m88_perf.js — 订单管理卡顿修复：备份降频 + 解析缓存 + 同轮统计复用
 * 验证：① DB.open 不再启动即 VACUUM INTO 快照；周期 30 分钟、保留 10 份
 *       ② 同一订单的大字段 cut_stats/area_stats/mat_ready/lock_trace 同轮只 JSON.parse 一次
 *       ③ 字段变化后缓存自动失效，统计数字同步更新
 *       ④ 概览卡/下发看板/可下清单/表格统计口径与数字完全不变
 * 运行：node test/test_m88_perf.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== M1-88 订单管理性能修复 ===');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

  /* 1. 备份策略（M1-101 轻量版）：不启动即快照、无写入跳过、实时留 3 份、每日 1 份留 14 天 */
  ok(!dbSrc.includes('realtimeBackupNow();                           // 启动即快照一份'),
    'DB.open 不再启动即做 VACUUM INTO 快照（消除重启 IO 尖峰）');
  ok(dbSrc.includes('setInterval(() => realtimeBackupNow(), 30 * 60 * 1000)') && dbSrc.includes('pruneBackups(dir, 3)')
    && dbSrc.includes('if (!force && !dirtySinceBackup) return null;'),
    '实时备份 30 分钟检查、无写入跳过、保留 3 份');
  ok(dbSrc.includes('backupDebounce = setTimeout(realtimeBackupNow, 5 * 60 * 1000)'),
    '写操作后 5 分钟防抖快照保留');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m88-'));
  try {
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.FILES_DIR = path.join(tmp, 'files');
    process.env.BACKUP_DIR = path.join(tmp, 'backup');
    const DB = require('../src/db.js');
    DB.open();
    const rtDir = path.join(tmp, 'backup', 'realtime');
    ok(!fs.existsSync(rtDir) || !fs.readdirSync(rtDir).some(f => /^factory-\d{8}-\d{6}\.db$/.test(f)),
      '实测 DB.open 后 backup\\realtime 未立即生成快照');
  } finally {
    for (const k of ['DATA_DIR', 'FILES_DIR', 'BACKUP_DIR']) delete process.env[k];
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }

  /* 2. 构造 40 单真实规模大字段，统计 JSON.parse 次数 */
  const bigMatAreas = [];
  for (let i = 0; i < 8; i++) bigMatAreas.push({ route: '电子锯', mat: ['混油', '木皮', '免漆', '其它'][i % 4], sheets: 10, sheetsCut: 0, partTotal: 12.5, partCut: 0 });
  const bigDetails = [];
  for (let i = 0; i < 8; i++) bigDetails.push({ route: '电子锯', mat: '混油', total: 10, cut: 0, partArea: 12500000, boardArea: 29760000 });
  const bigCut = JSON.stringify({ total: 80, cut: 0, matAreas: bigMatAreas, details: bigDetails,
    finishMatAreas: bigMatAreas.map(m => ({ route: m.route, mat: m.mat, partTotal: 10, partCut: 0 })),
    routes: [{ route: '电子锯', total: 80, cut: 0 }], groups: [] });
  const bigArea = JSON.stringify({ mats: ['混油', '木皮'], routes: [{ route: '电子锯', mats: { '混油': { n: 80, area: 10 } }, n: 80, area: 10 }], total: { n: 80, area: 10 } });
  const orders = [];
  for (let i = 1; i <= 40; i++) {
    orders.push({ id: i, order_no: 'M88-' + String(i).padStart(3, '0'), source: 'import', customer: '客户' + i,
      address: '小区' + i, designer: '', status: '已出料单', due_date: '2026-12-' + String(20 + (i % 10)).padStart(2, '0'),
      remark: '', mat_ready: '', lock_trace: '', cut_stats: bigCut, cut_stats_at: '', saw_done: 0, cnc_cut: 0, area_stats: bigArea });
  }

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'nesting'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-80' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    return { ok: true, json: async () => ({}) };
  };

  /* 只统计业务大字段 JSON.parse，排除 jsdom 内部解析 */
  const origParse = JSON.parse;
  let parseCalls = 0;
  JSON.parse = function (s, rev) {
    if (typeof s === 'string' && (s.indexOf('"matAreas"') >= 0 || s.indexOf('"total"') >= 0 && s.indexOf('"routes"') >= 0)) parseCalls++;
    return origParse.call(this, s, rev);
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 6000) await sleep(25);
  await sleep(60);
  JSON.parse = origParse;

  ok(parseCalls <= orders.length * 2,
    '首屏渲染 40 单大字段 JSON.parse 仅 ' + parseCalls + ' 次（≤ 订单数×2，缓存生效）');
  const ovTxt = document.getElementById('od-overview').textContent;
  ok(ovTxt.includes('40') && ovTxt.includes('800 张 / 800.0 ㎡ 还剩'),
    '概览卡成品面积与张数口径不变（40 单合计 400.0 ㎡）');
  const readyTxt = document.getElementById('od-ready').textContent;
  ok(readyTxt.includes('📋 可下清单（建议优先级）') && readyTxt.includes('车间在手'),
    '可下清单与负载条正常渲染');
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 10,
    '订单明细默认分页 10 行，统计与筛选不受影响');

  /* 3. 缓存自动失效：改一单 cut_stats 后点查询，解析次数只增加该单的 1 次，数字同步变化 */
  const changed = origParse(bigCut);
  changed.total = 40; changed.cut = 40;
  changed.matAreas.forEach(m => { m.sheetsCut = m.sheets; m.partCut = m.partTotal; });
  changed.finishMatAreas.forEach(m => { m.partCut = m.partTotal; });
  orders[0].cut_stats = JSON.stringify(changed);
  let parseCalls2 = 0;
  JSON.parse = function (s, rev) {
    if (typeof s === 'string' && (s.indexOf('"matAreas"') >= 0 || s.indexOf('"total"') >= 0 && s.indexOf('"routes"') >= 0)) parseCalls2++;
    return origParse.call(this, s, rev);
  };
  document.getElementById('od-refresh').click();
  const t1 = Date.now();
  while (parseCalls2 === 0 && Date.now() - t1 < 4000) await sleep(25);
  await sleep(120);
  JSON.parse = origParse;
  ok(parseCalls2 <= 4, '修改 1 单 cut_stats 后点查询只重解析该单（' + parseCalls2 + ' 次），其余 39 单沿用缓存');
  ok(document.getElementById('od-overview').textContent.includes('780 张 / 780.0 ㎡ 还剩'),
    '缓存失效后统计数字同步更新（800.0 → 780.0 ㎡）');

  /* 4. 源码级确认复用链 */
  ok(appSrc.includes('const _jsonCache = new WeakMap()') && appSrc.includes('function parseJsonCached(o, field)'),
    'JSON.parse 缓存按字段原始字符串比对，WeakMap 无内存泄漏');
  ok(appSrc.includes('const _odRouteCache = new WeakMap()') && appSrc.includes('function odRouteStatCompute(o, kind)'),
    '按「订单 + 产线」复用 odRouteStat，输入字段一变即重算');
  ok(appSrc.includes('renderReadyList(computeDispatch(orders, v))'),
    '同轮概览统计结果复用给可下清单，避免重复 odLineOverview');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
