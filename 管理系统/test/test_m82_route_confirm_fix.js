/* ============================================================
 * test_m82_route_confirm_fix.js — 定线误报修复 + 板件守恒保障
 * 验证：① 列表「⚙️ 定产线」完成回调整页重进，不再读不存在的 #od-kw
 *       ② 上传前板件守恒自检（原始=标准清单=各分流之和），逐行板件字段不变
 *       ③ 0 块去向也回写「仅表头」空 CSV，覆盖旧同名文件
 *       ④ 回页面回调异常不误报「定线失败」；SAW/排版引擎零改动
 * 运行：node test/test_m82_route_confirm_fix.js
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
  console.log('=== M1-82 定线误报修复与板件守恒 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const cvSrc = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION\s*=\s*'(\d+m\d+)'/) || [])[1] || '';

  ok(appSrc.includes("openOrderRoute(parseInt(a.closest('tr').getAttribute('data-id'), 10), () => showPage('orders'))"),
    '列表定产线完成回调改为 showPage("orders")，不再调用订单页局部 renderPage');
  ok(cvSrc.includes('function routeConservation(r)') && cvSrc.includes('板件守恒校验失败'),
    '上传前做板件守恒自检，不守恒即中止写入');
  ok(cvSrc.includes('window.ConvertEngine.buildCsv([r.csvHeaders || []])') && cvSrc.includes('0 块的去向传仅表头空文件覆盖旧文件'),
    '0 块去向补传仅表头空 CSV，覆盖旧同名文件');
  ok(cvSrc.includes('try { sup.onApplied(); } catch (e3) { }'),
    '完成回调单独兜底，页面刷新异常不误报定线失败');
  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 145, '前端版本号递增到 ' + ver + ' 防缓存');

  /* ---------- 转换引擎逐行守恒实证（3 块板全改判到单一去向） ---------- */
  const CE = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const rules = CE.defaultRules();
  const catNames = rules.categories.map(c => c.name);
  const CSV = [
    '板号,项目地址,房间,柜体,板件名称,材质,颜色,成品长度,成品宽度,厚度,数量,纹理,前封边,后封边,左封边,右封边,板件条码,订单号',
    'P1,小区A,厨房,厨柜,侧板1,混油板,白,800,600,18,1,,0,0,0,0,BC001,M82-TEST',
    'P2,小区A,厨房,厨柜,侧板2,混油板,白,700,550,18,1,,0,0,0,0,BC002,M82-TEST',
    'P3,小区A,厨房,厨柜,顶板,混油板,白,900,500,18,1,,0,0,0,0,BC003,M82-TEST',
  ].join('\r\n');
  const r = CE.run({ text: CSV, rules });
  const rawBefore = r.recs.map(x => JSON.stringify(x.raw));
  const targetCat = rules.categories[1] ? rules.categories[1].id : rules.categories[0].id;
  const ov = new Map(r.recs.map(x => [x.ri, targetCat]));
  CE.reclassify(r, ov);
  const fullRows = r.fullAoa.length - 1;
  const cncSum = Object.keys(r.cncAoa).reduce((s, k) => s + r.cncAoa[k].length - 1, 0);
  ok(r.recs.length === 3 && fullRows === 3 && cncSum === 3,
    '板件守恒：原始 3 块 = 标准清单 3 行 = 各分流 CSV 行数之和 3');
  ok(r.recs.every((x, i) => JSON.stringify(x.raw) === rawBefore[i]),
    '改判前后每块板的原始 14 列数据逐字段一致（只改去向）');
  ok(Object.keys(r.cncText).length === 1 && r.cncText[catNames[1] || catNames[0]].indexOf('P3') > 0,
    '全改判后仅目标去向有 CSV，且包含全部 3 块板');
  const emptyCsv = CE.buildCsv([r.csvHeaders]);
  ok(!emptyCsv.includes('P1') && emptyCsv.split('\r\n').length === 1,
    '0 块去向补传的空 CSV 仅表头、无板件行');

  /* ---------- jsdom：复现原报错路径并验证修复 ---------- */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]), utils: { aoa_to_sheet: a => a, book_new: () => ({}), book_append_sheet: () => {} } };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = CE;

  const uploads = [];
  const calls = [];
  let confirmed = [12];
  global.fetch = async (u, init) => {
    const p = String(u);
    calls.push({ p, method: (init && init.method) || 'GET' });
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'convert'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'orderDetail', icon: '📄', label: '订单详情' },
        { key: 'convert', icon: '📄', label: '清单转换' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({
      orders: [
        { id: 11, order_no: 'M82-A', source: 'import', customer: '甲', address: 'A', designer: '', status: '已导入', due_date: '', cut_stats: '' },
        { id: 12, order_no: 'M82-B', source: 'import', customer: '乙', address: 'B', designer: '', status: '排版中', due_date: '', cut_stats: '' },
      ], statuses: ['已导入'], route_confirmed: confirmed }) };
    if (p === '/api/orders/11') return { ok: true, json: async () => ({ order: { id: 11, order_no: 'M82-A' },
      items: [], files: [{ id: 99, kind: 'csv-src', orig_name: 'M82-A_原始清单.csv' }], project: null, statuses: ['已导入'] }) };
    if (p === '/api/files/99') return { ok: true, arrayBuffer: async () => new TextEncoder().encode(CSV).buffer };
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: JSON.stringify(rules) }) };
    if (p === '/api/orders/11/route-apply') {
      let body = {}; try { body = init && init.body ? JSON.parse(init.body) : {}; } catch (e) { }
      /* M1-102：单次请求提交全部附件，映射为原上传形式供下方守恒断言复用 */
      for (const f of (body.files || [])) uploads.push({ p: '/api/orders/11/files?name=' + encodeURIComponent(f.name) + '&kind=' + f.kind, body: f.b64 });
      if (!confirmed.includes(11)) confirmed.push(11);
      return { ok: true, json: async () => ({ ok: true, count: (body.files || []).length, route_confirmed: confirmed }) };
    }
    if (p.indexOf('/api/orders/11/files?') === 0) {
      uploads.push({ p, body: init && init.body });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (p === '/api/orders/11/route-confirm') {
      if (!confirmed.includes(11)) confirmed.push(11);
      return { ok: true, json: async () => ({ ok: true, route_confirmed: confirmed }) };
    }
    if (p.indexOf('/api/orders/11/area-stats') === 0)
      return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  require('../public/js/convert-page.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="11"]') && Date.now() - t0 < 4000) await sleep(25);
  await sleep(40);

  document.querySelector('#od-tbl tbody tr[data-id="11"] a[data-act="route"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#cv-import-order') && Date.now() - t1 < 4000) await sleep(25);
  await sleep(40);
  ok(!!document.querySelector('#cv-import-order') && document.querySelector('#cv-import-order').textContent.includes('确认定线'),
    '从订单列表进入「订单定产线」改判界面');

  /* 本次模拟：确认定线时 DOM 仍在清单转换页，#od-kw 不存在 —— 原版正是在这里崩的 */
  ok(!document.getElementById('od-kw'), '复现原报错环境：清单转换页无订单筛选框 #od-kw');
  document.querySelector('#cv-import-order').click();
  await sleep(260);
  const toastEl = document.getElementById('fms-toast');
  const toastTxt = toastEl ? toastEl.textContent : '';
  ok(!toastTxt.includes('定线失败') && toastTxt.includes('已定线') && toastTxt.includes('3 块板件守恒'),
    '确认定线成功提示「3 块板件守恒」，不再报 Cannot read properties of null');
  ok(document.querySelector('#od-tbl tbody tr[data-id="11"]') && document.querySelector('#od-tbl tbody tr[data-id="11"]').textContent.includes('✅ 已定线'),
    '自动整页回到订单管理并显示「✅ 已定线」');
  const cl = uploads.filter(x => x.p.indexOf('kind=checklist') > 0);
  const cnc = uploads.filter(x => x.p.indexOf('kind=cnc-csv') > 0);
  ok(cl.length === 1 && cnc.length === catNames.length,
    '标准清单 1 份 + 每个去向各 1 份分流 CSV（含 0 块去向的空表头 CSV）');
  ok(cnc.some(x => x.p.indexOf(encodeURIComponent('_' + catNames[0] + '.csv')) > 0),
    '0 块去向也有同名 CSV 上传，旧文件不会残留为最新版');
  ok(calls.some(x => x.p === '/api/orders/11/route-apply') && !uploads.some(x => x.p.indexOf('kind=csv-src') > 0),
    '定线标记单次事务持久化，且不重传原始清单（AI 工具不受影响）');

  console.log('结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
