/* ============================================================
 * test_m86_fold_race.js — 订单管理折叠按钮竞态与 id/class 根因修复
 * 根因：M1-83 把 od-fold-hidden 拼进了 id 属性（id="od-list-body od-fold-hidden"），
 *       收起后 getElementById 返回 null → 报错 / 失效；叠加异步重入竞态。
 * 验证：① 折叠态下容器 id 纯净、class 正确 ② 收起→局部重绘→再展开全程稳定
 *       ③ 异步重入 showPage('orders') 后折叠仍有效 ④ 切页清空委托
 * 运行：node test/test_m86_fold_race.js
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
  console.log('=== M1-86 折叠按钮竞态与 id/class 根因修复 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 149 && idx.includes('/js/lib/sawexport.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步');
  ok(!appSrc.includes("id=\"od-list-body' + (listFold") && !appSrc.includes("id=\"od-ready-body' + (readyFold"),
    '折叠 class 不再拼进 id 属性（根治 getElementById 返回 null）');
  ok(appSrc.includes('let odRenderSeq = 0;') && appSrc.includes('if (seq !== odRenderSeq) return;')
    && appSrc.includes('if (lseq !== odRenderSeq) return;'),
    '渲染序号防止异步重入覆盖新页面');
  ok(appSrc.includes('main.onclick = e => {') && appSrc.includes('main.onclick = null;'),
    '折叠按钮改事件委托并在切页时清空');

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const orders = [{ id: 1, order_no: 'M86-1', source: 'import', customer: '甲', address: '地址A',
    designer: '', status: '已出料单', due_date: '', remark: '', cut_stats: '' }];
  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'settings'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'settings', icon: '⚙️', label: '系统设置' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'], route_confirmed: [] }) };
    if (p.indexOf('/api/users') === 0) return { ok: true, json: async () => ({ users: [], roles: ['admin'] }) };
    if (p.indexOf('/api/settings') === 0) return { ok: true, json: async () => ({}) };
    if (p.indexOf('/api/audit') === 0) return { ok: true, json: async () => ({ logs: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const wait = async (sel, ms = 4000) => { const t = Date.now(); while (!document.querySelector(sel) && Date.now() - t < ms) await sleep(25); await sleep(40); };
  await wait('#od-tbl tbody tr[data-id="1"]');

  const fold = id => document.getElementById(id);
  ok(!!fold('od-list-body') && !!fold('od-ready-body'), '默认收起时两个折叠容器 id 可查（M1-107）');
  fold('od-list-fold').click();
  fold('od-ready-fold').click();
  ok(!!fold('od-list-body') && !fold('od-list-body').classList.contains('od-fold-hidden')
    && !!fold('od-ready-body') && !fold('od-ready-body').classList.contains('od-fold-hidden'),
    '展开后两个容器 id 仍可查、class 正确（不再报 null.classList）');
  ok(fold('od-list-fold').textContent.includes('收起') && fold('od-ready-fold').textContent.includes('收起'),
    '两个按钮文案同步变为「收起」');

  /* 触发局部重绘（概览卡筛选走 renderOverview → renderReadyList） */
  document.querySelector('#od-dispatch [data-f="q-todo"]').click();
  await sleep(60);
  ok(!!fold('od-ready-body') && !fold('od-ready-body').classList.contains('od-fold-hidden'),
    '局部重绘后「可下清单」仍保持展开状态（不再一会儿好一会儿坏）');
  fold('od-ready-fold').click();
  ok(!!fold('od-ready-body') && fold('od-ready-body').classList.contains('od-fold-hidden')
    && fold('od-ready-fold').textContent.includes('展开'),
    '局部重绘后再点收起正常生效');

  /* 异步重入：连续两次切回订单管理，等全部稳定后再折叠 */
  document.querySelector('.mi[data-page="settings"]').click();
  await sleep(30);
  document.querySelector('.mi[data-page="orders"]').click();
  document.querySelector('.mi[data-page="orders"]').click();
  await wait('#od-tbl tbody tr[data-id="1"]');
  ok(!!fold('od-list-body') && !fold('od-list-body').classList.contains('od-fold-hidden')
    && fold('od-list-fold').textContent.includes('收起'),
    '异步重入后沿用已保存的展开状态，id 仍可查（渲染序号丢弃过期响应）');
  fold('od-list-fold').click();
  ok(!!fold('od-list-body') && fold('od-list-body').classList.contains('od-fold-hidden')
    && fold('od-list-fold').textContent.includes('展开'),
    '重入后再收起正常');
  fold('od-list-fold').click();
  ok(!!fold('od-list-body') && !fold('od-list-body').classList.contains('od-fold-hidden'),
    '重入后再次展开正常');

  /* 切页清空委托 */
  document.querySelector('.mi[data-page="settings"]').click();
  ok(document.getElementById('main').onclick === null, '切页清空订单管理折叠委托，不残留到其它模块');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
