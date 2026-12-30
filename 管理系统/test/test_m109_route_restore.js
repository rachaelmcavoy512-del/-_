/* ============================================================
 * test_m109_route_restore.js — M1-109 定产线恢复上次结果 + 手工调整可见 + 醒目批量条
 * 覆盖：①定产线入口从已存标准清单恢复上次最终去向（不按规则重分）
 *       ②「已恢复上次定线结果·手工调整N块」提示 +「只看手动调整」开关
 *       ③「按当前规则重新分流」主动按钮 ④清单缺失/行数不符时警示降级
 *       ⑤批量操作条独立醒目横条 ⑥确认定线写 manual_n ⑦订单列表「✋ 手工 N 块」小标
 * 运行：node test/test_m109_route_restore.js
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

const CSV = [
  '单元柜名称,模块名称,板件名称,长度,宽度,厚度,数量,颜色,材质,纹理,订单号,板件条码,成品长度,成品宽度,前封边,后封边,左封边,右封边',
  '柜A,模块1,板件A,800,600,18,1,VECO705,免漆多层板,竖纹,M109-1,M109-001,780,580,1,1,1,1',
  '柜A,模块1,板件B,2500,600,18,1,麦烫系列,免漆欧松板,横纹,M109-1,M109-002,2480,580,1,1,1,1',
  '柜B,模块2,板件C,1200,400,22,2,VECO705,混油实木芯,无纹理,M109-1,M109-003,1180,380,1,1,1,1',
  '柜B,模块2,板件D,300,300,18,1,,免漆多层板,竖纹,M109-1,M109-004,280,280,1,1,1,1',
].join('\n');

function makeChecklist(auto, overrides) {
  const CE = window.ConvertEngine, XLSX = window.XLSX;
  const aoa = CE.buildFullAoa(auto.recs, auto.rules);
  const hi = aoa[0].indexOf(CE.ROUTE_HEADER);
  const byId = {};
  auto.rules.categories.forEach(c => { byId[c.id] = c.name; });
  overrides.forEach((catId, i) => { aoa[i + 1][hi] = byId[catId]; });
  const wb = CE.buildWorkbook(XLSX, aoa, auto.rules);
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

function setupDom(appId) {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="' + (appId || 'main') + '"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.MouseEvent = dom.window.MouseEvent;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);
  return dom;
}

(async () => {
  console.log('=== M1-109 定产线恢复上次结果 + 手工调整可见 + 醒目批量条 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 185, '前端版本 ' + ver + ' 防缓存');
  ok(css.includes('.cv-route-state') && css.includes('.cv-batch-bar') && css.includes('.od-manual-tag'),
    '恢复提示条 / 醒目批量条 / 手工小标样式就位');

  const errors = [];
  const dom = setupDom();
  dom.window.addEventListener('error', e => errors.push(e.message));
  dom.window.confirm = () => true;
  global.confirm = () => true;
  const CE = global.window.ConvertEngine;
  const auto = CE.run({ text: CSV });
  const cats = auto.rules.categories;
  const sawId = cats.find(c => c.name === '电子锯').id;
  const cncId = cats.find(c => c.name === '雕刻机').id;
  /* 模拟上次手工改判：第 0 行和第 2 行改为与自动结果相反的去向 */
  const savedOv = new Map();
  auto.recs.forEach((rec, i) => {
    if (i === 0 || i === 2) savedOv.set(i, rec.catId === sawId ? cncId : sawId);
  });
  const checklistBuf = makeChecklist(auto, savedOv);
  const shortAoa = CE.buildFullAoa(auto.recs.slice(0, 2), auto.rules);
  const shortBuf = CE.buildWorkbook(global.XLSX, shortAoa, auto.rules);
  const shortXlsx = global.XLSX.write(shortBuf, { type: 'array', bookType: 'xlsx' });

  const applyCalls = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    if (p.indexOf('/api/orders/99/route-apply') === 0) {
      applyCalls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, count: 3, route_confirmed: [99] }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  const CP = require(path.join(ROOT, 'public/js/convert-page.js'));
  const mainEl = document.getElementById('main');
  const openRoute = async (buf) => {
    await CP.leave();
    await CP.open(mainEl, { role: 'admin', username: 'admin' }, { supplementOrder: {
      mode: 'route', id: 99, order_no: 'M109-1', csvText: CSV, csvName: 'm109.csv', checklistBuf: buf,
    } });
  };
  const rows = () => mainEl.querySelectorAll('#cv-tbody tr[data-ri]').length;
  const routeNames = () => {
    const ci = [...mainEl.querySelectorAll('#cv-thead th[data-col]')].findIndex(th => th.getAttribute('data-col') === '开料去向') + 1;
    return [...mainEl.querySelectorAll('#cv-tbody tr[data-ri]')].map(tr => {
      const sel = tr.querySelectorAll('td')[ci] && tr.querySelectorAll('td')[ci].querySelector('select');
      return sel ? sel.options[sel.selectedIndex].textContent.trim() : '';
    });
  };

  /* 1. 恢复上次定线结果 */
  await openRoute(checklistBuf);
  const expectRoutes = [];
  const byId = {};
  cats.forEach(c => { byId[c.id] = c.name; });
  savedOv.forEach((cid, i) => { expectRoutes[i] = byId[cid]; });
  auto.recs.forEach((rec, i) => { if (!expectRoutes[i]) expectRoutes[i] = byId[rec.catId]; });
  const rs = document.getElementById('cv-route-state');
  ok(rs.textContent.includes('已恢复上次定线结果') && rs.textContent.includes('手工调整') && rs.textContent.includes('2 块'),
    '打开定产线恢复上次结果，醒目提示「上次手工调整 2 块」');
  ok(routeNames().join('|') === expectRoutes.join('|'),
    '去向与上次标准清单完全一致（没有按当前规则重分）：' + routeNames().join(' / '));
  ok(mainEl.querySelectorAll('#cv-tbody .tag.orange').length === 2, '恰好 2 块标「手动」');
  ok(!!document.getElementById('cv-only-manual') && !!document.getElementById('cv-reset-route'),
    '提供「只看手动调整」与「按当前规则重新分流」按钮');

  /* 2. 只看手动调整 */
  document.getElementById('cv-only-manual').click();
  ok(rows() === 2 && mainEl.querySelectorAll('#cv-tbody .tag.orange').length === 2,
    '「只看手动调整」只显示那 2 块，不翻几千行');
  document.getElementById('cv-only-manual').click();
  ok(rows() === 4, '再次点击恢复全量 4 块');

  /* 3. 批量操作条独立醒目 + 位置正确 */
  const batch = document.getElementById('cv-batch');
  const cks = mainEl.querySelectorAll('#cv-tbody input[data-sel]');
  cks[0].checked = true; cks[1].checked = true;
  cks[0].dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(batch.style.display === 'flex' && batch.className.includes('cv-batch-bar')
    && batch.textContent.includes('已选') && batch.textContent.includes('→ 改为') && batch.textContent.includes('应用'),
    '勾选后表格上方出现醒目独立批量条（已选 2 块 → 改为 … ✅ 应用）');
  const children = [...mainEl.querySelector('#cv-result .card').children];
  ok(children.indexOf(batch) > children.indexOf(rs) && children.indexOf(batch) < children.indexOf(mainEl.querySelector('#cv-tbl').parentElement),
    '批量条位于恢复提示之后、表格之前，不再挤在工具栏右侧');
  document.getElementById('cv-batch-go').click();
  await sleep(20);
  ok(batch.style.display === 'none', '批量应用后表格重绘、勾选清零，批量条自动隐藏');

  /* 4. 主动按当前规则重新分流 */
  document.getElementById('cv-reset-route').click();
  await sleep(20);
  const autoRoutes = auto.recs.map(r => byId[r.catId]);
  ok(routeNames().join('|') === autoRoutes.join('|') && !document.getElementById('cv-only-manual')
    && document.getElementById('cv-route-state').textContent.includes('无手工调整'),
    '点「按当前规则重新分流」后手工归零、去向按当前规则');

  /* 5. 确认定线带 manual_n（逐单记录，不回刷历史） */
  const one = mainEl.querySelector('#cv-tbody select[data-one]');
  one.value = [...one.options].find(o => o.value !== one.value).value;
  one.dispatchEvent(new dom.window.Event('change', { bubbles: true }));  /* 触发一次手工改判 */
  await sleep(20);
  document.getElementById('cv-import-order').click();
  await sleep(80);
  ok(applyCalls.length === 1 && typeof applyCalls[0].manual_n === 'number' && applyCalls[0].manual_n >= 1,
    '确认定线一次事务携带 manual_n=' + (applyCalls[0] && applyCalls[0].manual_n) + '（写已有 lock_trace，零新列）');

  /* 6. 清单缺失/行数不符时警示降级，不崩溃 */
  await openRoute(shortXlsx);
  const wrs = document.getElementById('cv-route-state');
  ok(wrs.className.includes('warn') && wrs.textContent.includes('未找到可恢复的上次标准清单') && rows() === 4,
    '标准清单行数不符时给出警示并降级为当前规则分流，页面不崩');

  /* 7. 订单列表「✋ 手工 N 块」小标 */
  const dom2 = setupDom('app');
  dom2.window.addEventListener('error', e => errors.push(e.message));
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
    } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-88' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({
      orders: [
        { id: 1, order_no: 'M109-A', source: 'import', customer: '甲', address: '地址A', designer: '', status: '排版中',
          due_date: '', remark: '', lock_trace: JSON.stringify([{ act: 'route-manual', n: 3, t: '2026-12-31 00:00', by: 'admin' }]) },
        { id: 2, order_no: 'M109-B', source: 'import', customer: '乙', address: '地址B', designer: '', status: '排版中',
          due_date: '', remark: '', lock_trace: '' },
      ], statuses: ['排版中'], route_confirmed: [1, 2] }) };
    return { ok: true, json: async () => ({}) };
  };
  delete require.cache[require.resolve(path.join(ROOT, 'public/js/app.js'))];
  require(path.join(ROOT, 'public/js/app.js'));
  const wait = async sel => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(60);
  ok(document.querySelector('#od-tbl tbody tr[data-id="1"]').textContent.includes('✋ 手工 3 块'),
    '订单列表已定线且有手工调整的订单显示「✋ 手工 3 块」小标');
  ok(!document.querySelector('#od-tbl tbody tr[data-id="2"]').textContent.includes('✋ 手工'),
    '无手工调整的订单不显示该小标');

  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
