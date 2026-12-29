/* ============================================================
 * test_m91_kit_ready.js — 材质到位齐套化：三态「到位/未到/无」+ 外协/五金 + 搜索筛选
 * 验证：① 板材按实际材质自动判「无」，外协/五金默认「无」
 *       ② 6 列统一到位/未到/无，批量应用含外协/五金/无
 *       ③ 顶部齐套/缺料汇总 + 订单列表「⚠ 缺…」小标
 *       ④ 搜索与齐套状态筛选实时过滤、不丢未保存改动、批量应用只作用筛选结果
 * 运行：node test/test_m91_kit_ready.js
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
  console.log('=== M1-91 齐套总表与缺料小标 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 157, '前端版本 ' + ver + ' 防缓存');
  ok(!apiSrc.includes('ALTER TABLE orders ADD COLUMN'), '服务端零新列（齐套复用 mat_ready）');
  ok(appSrc.includes("const OD_KIT_ITEMS = ['混油', '木皮', '免漆', '其它', '外协', '五金']")
    && appSrc.includes('function odActualMats(o)') && appSrc.includes('function odMatState(o, mc)'),
    '6 项齐套维度 + 三态判定函数就位');
  ok(appSrc.includes('<option value="none">— 无</option>') && appSrc.includes('id="od-mt-kw"')
    && appSrc.includes('id="od-mt-filter"'),
    '批量应用含「无」、总表含搜索与齐套筛选');
  ok(appSrc.includes('⚠ 缺') && appSrc.split('odMatNone(o, mc)').length >= 5,
    '订单列表缺料小标 + 标「无」不进到位/等板统计');

  /* jsdom 端到端 */
  const mkArea = mats => JSON.stringify({ mats: ['免漆', '混油', '木皮', '其它'],
    routes: [{ route: '电子锯', mats: mats, n: 2, area: 1 }], total: { n: 2, area: 1 } });
  const orders = [
    { id: 1, order_no: 'KIT-A', source: 'import', customer: '甲', address: '小区A', designer: '',
      status: '已出料单', due_date: '2026-12-29', remark: '', mat_ready: '', lock_trace: '', saw_done: 0, cnc_cut: 0,
      cut_stats: '', area_stats: mkArea({ '混油': { n: 2, area: 0.5 } }) },
    { id: 2, order_no: 'KIT-B', source: 'import', customer: '乙', address: '小区B', designer: '',
      status: '已出料单', due_date: '2026-12-30', remark: '', mat_ready: '', lock_trace: '', saw_done: 0, cnc_cut: 0,
      cut_stats: '', area_stats: mkArea({ '混油': { n: 1, area: 0.2 }, '木皮': { n: 1, area: 0.3 } }) },
    { id: 3, order_no: 'KIT-C', source: 'import', customer: '丙', address: '小区C', designer: '',
      status: '已出料单', due_date: '', remark: '',
      mat_ready: JSON.stringify({ '外协': { ready: 0, at: '2026-12-31' } }), lock_trace: '', saw_done: 0, cnc_cut: 0,
      cut_stats: '', area_stats: mkArea({ '混油': { n: 1, area: 0.2 } }) },
  ];
  const puts = [];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'nesting'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-81' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已出料单'], route_confirmed: [] }) };
    if (p.indexOf('/api/orders/') === 0 && (init && init.method) === 'PUT') {
      puts.push({ p: p, json: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(20);
  await sleep(60);

  /* 订单列表缺料小标 */
  const rowTxt = id => document.querySelector('#od-tbl tbody tr[data-id="' + id + '"]').textContent;
  ok(rowTxt(1).includes('交期') && !rowTxt(1).includes('⚠ 缺'), 'KIT-A 齐套，列表无缺料小标');
  ok(rowTxt(2).includes('⚠ 缺木皮'), 'KIT-B 列表显示「⚠ 缺木皮」');
  ok(rowTxt(3).includes('⚠ 缺外协'), 'KIT-C 列表显示「⚠ 缺外协」');

  /* 打开总表 */
  document.getElementById('od-mat-table').click();
  await sleep(80);
  const mt = document.querySelector('.modal-mask');
  const cell = (id, mc) => mt.querySelector('.od-mt-r[data-id="' + id + '"][data-mat="' + mc + '"]');
  ok(!!mt && mt.querySelectorAll('#od-mt-body tr').length === 3, '总表列出 3 单');
  ok(cell(1, '混油').value === 'ready' && cell(1, '木皮').value === 'none'
    && cell(1, '外协').value === 'none' && cell(1, '五金').value === 'none',
    'KIT-A 有混油→到位，无木皮/外协/五金→「无」');
  ok(cell(2, '木皮').value === 'wait' && cell(2, '外协').value === 'none',
    'KIT-B 有木皮默认「未到」，外协「无」');
  ok(cell(3, '外协').value === 'wait' && cell(3, '木皮').value === 'none',
    'KIT-C 手动标外协未到，木皮「无」');
  const opts = Array.from(mt.querySelectorAll('#od-mt-mat option')).map(o => o.textContent);
  ok(['混油', '木皮', '免漆', '其它', '外协', '五金'].every(m => opts.includes(m)),
    '批量应用下拉含外协与五金');
  const sopts = Array.from(mt.querySelectorAll('#od-mt-ready option')).map(o => o.textContent.trim());
  ok(sopts.some(s => s.includes('到位')) && sopts.some(s => s.includes('未到')) && sopts.some(s => s.includes('无')),
    '状态下拉为「到位 / 未到 / 无」三态');
  ok(mt.querySelector('#od-mt-sum').textContent.includes('✅ 齐套 1 单') && mt.querySelector('#od-mt-sum').textContent.includes('⚠ 缺料 2 单'),
    '顶部汇总齐套 1 单 / 缺料 2 单');

  /* 搜索 + 齐套筛选 */
  const kw = mt.querySelector('#od-mt-kw'), flt = mt.querySelector('#od-mt-filter');
  const visible = () => Array.prototype.filter.call(mt.querySelectorAll('#od-mt-body tr'), tr => tr.style.display !== 'none')
    .map(tr => tr.getAttribute('data-id'));
  kw.value = '小区C'; kw.dispatchEvent(new dom.window.Event('input'));
  ok(visible().join(',') === '3', '搜索「小区C」只显示 KIT-C');
  kw.value = ''; kw.dispatchEvent(new dom.window.Event('input'));
  flt.value = 'kit'; flt.dispatchEvent(new dom.window.Event('change'));
  ok(visible().join(',') === '1' && mt.querySelector('#od-mt-count').textContent.includes('1 / 3'),
    '筛选「✅ 齐套」只显示 KIT-A');
  /* 批量应用只作用筛选结果（把 KIT-A 外协标未到） */
  mt.querySelector('#od-mt-mat').value = '外协';
  mt.querySelector('#od-mt-ready').value = 'wait';
  mt.querySelector('#od-mt-at').value = '2026-12-31';
  mt.querySelector('#od-mt-apply-all').click();
  await sleep(30);
  ok(cell(1, '外协').value === 'wait' && cell(2, '外协').value === 'none' && cell(3, '外协').value === 'wait',
    '批量应用只作用筛选结果，未显示的 KIT-B 不受影响');
  ok(mt.querySelector('#od-mt-sum').textContent.includes('✅ 齐套 0 单') && mt.querySelector('#od-mt-sum').textContent.includes('⚠ 缺料 3 单'),
    '汇总随未保存改动实时更新（齐套 0 / 缺料 3）');
  flt.value = 'lack'; flt.dispatchEvent(new dom.window.Event('change'));
  ok(visible().join(',') === '1,2,3', '筛选「⚠ 缺料」显示 3 单');
  flt.value = '外协'; flt.dispatchEvent(new dom.window.Event('change'));
  ok(visible().join(',') === '1,3', '筛选「未到外协」显示 KIT-A 与 KIT-C');
  flt.value = ''; flt.dispatchEvent(new dom.window.Event('change'));
  /* 保存 */
  mt.querySelector('#od-mt-save').click();
  await sleep(100);
  ok(puts.length === 1 && puts[0].p.indexOf('/api/orders/1') === 0
    && puts[0].json.mat_ready['外协'].ready === 0 && puts[0].json.mat_ready['木皮'].none === 1,
    '只保存有改动的 KIT-A，写入外协未到 + 无木皮（none:1）');
  ok(document.querySelector('#od-tbl tbody tr[data-id="1"]').textContent.includes('⚠ 缺外协'),
    '保存后订单列表缺料小标即时更新');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
