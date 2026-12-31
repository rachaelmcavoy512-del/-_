/* ============================================================
 * test_m103_batch_pick.js — 批量下发选单：跨页全选/快捷筛选/保留勾选/合规过滤
 * 运行：node test/test_m103_batch_pick.js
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
  console.log('=== M1-103 批量下发选单 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 177, '前端版本 ' + ver + ' 防缓存');
  ok(appSrc.includes("data-pick=\"ready\"") && appSrc.includes("data-pick=\"never\"") && appSrc.includes("data-pick=\"lack\""),
    '快捷筛选含已定线/齐套可下/从未下发/缺料');

  const errors = [];
  process.on('unhandledRejection', e => errors.push(String(e && e.message || e)));
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; global.window.XLSX = global.XLSX;

  const orders = [];
  for (let i = 1; i <= 12; i++) {
    orders.push({ id: i, order_no: 'BP-' + i, source: 'import', customer: '客户' + i, address: '小区' + i,
      designer: '', status: i === 12 ? '已导入' : '已出料单', due_date: '', remark: '',
      mat_ready: i === 11 ? JSON.stringify({ '木皮': { ready: 0, at: '' } }) : JSON.stringify({ '混油': { ready: 1, at: '' } }),
      lock_trace: i === 10 ? JSON.stringify([{ act: 'dispatch', t: '2026-12-30 10:00', by: 'admin' }]) : (i <= 11 ? JSON.stringify([{ act: 'lock', t: '2026-12-30 09:00', by: 'admin' }]) : ''),
      saw_done: 0, cnc_cut: 0, cut_stats: '', area_stats: '' });
  }
  const calls = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    calls.push({ p, body: (() => { try { return JSON.parse((init && init.body) || '{}'); } catch (e) { return {}; } })() });
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-87' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0)
      return { ok: true, json: async () => ({ orders, statuses: ['已导入', '已出料单'], route_confirmed: [1,2,3,4,5,6,7,8,9,10,11] }) };
    if (p === '/api/orders/dispatch') {
      const ids = (calls[calls.length - 1].body.ids) || [];
      return { ok: true, json: async () => ({ okCount: ids.length, results: ids.map(id => ({ id, ok: true, status: '已出料单', lock_trace: [] })) }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const wait = async sel => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(60);
  const qp = sel => document.querySelector('#od-quickpick [data-pick="' + sel + '"]');
  const pageIds = () => Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => +tr.getAttribute('data-id'));

  /* 1. 快捷筛选：齐套可下（应挡掉缺料 11、已下发 10、已导入未定线状态仍合规，这里按实现只挡缺料与已下发） */
  qp('ready').click();
  await sleep(30);
  const readyIds = pageIds();
  ok(readyIds.includes(1) && !readyIds.includes(11) && !readyIds.includes(10),
    '「✅ 齐套可下」筛出合规单，挡掉缺料与已下发');

  /* 2. 表头全选当前筛选结果（跨页：共 10 页内 10 单，默认每页 10 单；此处筛选结果 > 1 页需设每页 10） */
  qp('').click(); await sleep(30);
  document.getElementById('od-check-all').click();
  await sleep(30);
  const selBar = document.getElementById('od-sel-bar').textContent;
  ok(selBar.includes('12') && document.getElementById('od-sel-bar').textContent.includes('清空选择'),
    '表头全选按当前筛选结果跨页选中全部 12 单，并显示已选提示与清空入口');

  /* 3. 勾选跨筛选保留 */
  qp('lack').click(); await sleep(30);
  ok(document.getElementById('od-sel-bar').textContent.includes('12'),
    '切换快捷筛选后已选集合不丢失');

  /* 4. 批量下发合规过滤（M1-111 口径）：12 单里 10 已下发、12 未定线 → 实际下发 10 单（11 缺料随下发自动到位） */
  document.getElementById('od-dispatch-batch').click();
  await sleep(60);
  const dlg = document.querySelector('.modal-mask');
  ok(!!dlg && dlg.textContent.includes('已自动跳过') && dlg.textContent.includes('尚未确认定产线') && dlg.textContent.includes('已下发车间'),
    '下发前自动过滤不合规单并列出具体跳过原因（未定线/已下发）');
  ok(!!dlg && dlg.textContent.includes('缺料已到'), '缺料不再拦截：弹窗说明下发即视为缺料已到');
  dlg.querySelector('#od-dsp-ok').click();
  await sleep(80);
  const dispatch = calls.filter(c => c.p === '/api/orders/dispatch').pop();
  ok(dispatch && dispatch.body.ids.join(',') === '1,2,3,4,5,6,7,8,9,11',
    '确认后仅下发 10 单合规订单（已下发/未定线被挡，缺料单随下发自动到位）');
  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
