/* ============================================================
 * test_m106_dlog_addr.js — M1-106 下发台账加「地址」列 + 列宽可拖拽保存
 * 覆盖：地址列取值同订单列表、列顺序、悬停全文、独立键保存列宽、
 *       重渲染恢复列宽、不污染订单明细列宽、撤回入口不变。
 * 运行：node test/test_m106_dlog_addr.js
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
const j = o => ({ ok: true, json: async () => o });

(async () => {
  console.log('=== M1-106 下发台账地址列 + 列宽调节 ===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 181, '前端版本 ' + ver + ' 防缓存');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  ok(css.includes('#od-dlog-tbl td.dlog-addr') && css.includes('text-overflow: ellipsis'),
    '台账地址列样式：单行省略（悬停看全文）');

  const errors = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.MouseEvent = dom.window.MouseEvent; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; dom.window.XLSX = global.XLSX;
  /* 模拟已有订单明细列宽，验证本轮不会污染它 */
  localStorage.setItem('fms_od_colw_v2', JSON.stringify({ order_no: 188 }));

  const addr = '保利印江南 12幢 1802室（含阳台柜+整屋木皮）';
  const order = {
    id: 7, order_no: '3026119-137', source: 'import', customer: '朱总', address: addr,
    designer: '小李', status: '已出料单', due_date: '', remark: '',
    mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' } }),
    lock_trace: JSON.stringify([
      { act: 'dispatch', t: '2026-12-30 13:49:02', by: 'admin', prev_status: '排版中' },
      { act: 'dispatch-undo', t: '2026-12-30 13:49:23', by: 'admin', prev_status: '排版中' },
      { act: 'dispatch', t: '2026-12-30 14:40:13', by: 'admin', prev_status: '排版中' },
    ]),
    saw_done: 0, cnc_cut: 0, cut_stats: '', area_stats: '',
  };
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return j({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting', 'remnants'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
    } });
    if (p === '/api/health') return j({ version: 'V2.0.0-M1-88' });
    if (p === '/api/settings/designer-roles') return j({ roles: ['admin'], all: ['admin'] });
    if (p === '/api/settings/due-unlock-password') return j({ configured: false });
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0)
      return j({ orders: [Object.assign({}, order)], statuses: ['排版中', '已出料单'], route_confirmed: [7] });
    return j({});
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const wait = async (sel, ms = 4000) => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < ms) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="7"]');
  await wait('#od-dlog-fold');   /* 概览/台账在缓存直出后的下一个 tick 渲染 */

  /* 展开下发台账 */
  document.getElementById('od-dlog-fold').click();
  await wait('#od-dlog-tbl');
  const tbl = document.getElementById('od-dlog-tbl');
  const heads = Array.prototype.map.call(tbl.querySelectorAll('thead th'), th => th.textContent.trim());
  ok(heads.join('|') === '时间|操作人|订单号|地址|动作|下发前状态|操作',
    '台账表头新增「地址」，位于「订单号」右边：' + heads.join(' / '));

  const addrCells = tbl.querySelectorAll('tbody td.dlog-addr');
  ok(addrCells.length === 3 && Array.prototype.every.call(addrCells, td => td.textContent.trim() === addr && td.getAttribute('title') === addr),
    '每条下发/撤回记录都显示订单列表同一地址，且 title 可悬停看全文');

  const cols0 = tbl.querySelectorAll('colgroup col');
  ok(cols0.length === 7 && cols0[3].style.width === '260px', '默认 7 列 colgroup，地址列默认宽 260px');
  ok(tbl.querySelectorAll('thead th .col-grip').length === 7, '每列表头右缘都有列宽拖拽手柄');

  /* 模拟拖动「地址」列手柄 +120px */
  const grip = tbl.querySelectorAll('thead th .col-grip')[3];
  grip.dispatchEvent(new dom.window.MouseEvent('mousedown', { clientX: 100, bubbles: true }));
  document.dispatchEvent(new dom.window.MouseEvent('mousemove', { clientX: 220, bubbles: true }));
  document.dispatchEvent(new dom.window.MouseEvent('mouseup', { clientX: 220, bubbles: true }));
  let saved = JSON.parse(localStorage.getItem('fms_dlog_colw_v1') || '{}');
  ok(saved.addr === 380, '拖拽地址列后松手自动保存宽 380px（独立键 fms_dlog_colw_v1）');
  ok(JSON.parse(localStorage.getItem('fms_od_colw_v2') || '{}').order_no === 188,
    '订单明细列宽保存值未被覆盖');

  /* 重绘台账后恢复已保存列宽 */
  document.getElementById('od-dlog-fold').click();   /* 收起 */
  document.getElementById('od-dlog-fold').click();   /* 再展开触发重绘 */
  const cols1 = document.querySelectorAll('#od-dlog-tbl colgroup col');
  ok(cols1.length === 7 && cols1[3].style.width === '380px', '再次展开后按保存值恢复地址列宽 380px');
  const dlogHd = document.querySelector('#od-dispatch-log .od-fold-hd').textContent;
  ok(dlogHd.includes('已下发 2 次') && dlogHd.includes('撤回 1 次') && document.querySelectorAll('#od-dlog-tbl a[data-undo]').length === 2,
    '台账下发/撤回次数统计与撤回入口不变（可按订单撤回）');
  ok(errors.length === 0, '全过程零报错：' + (errors.join(' | ') || '无'));

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
