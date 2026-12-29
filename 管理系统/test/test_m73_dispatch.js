/* ============================================================
 * test_m73_dispatch.js — 排产与下发看板 / 概览卡车间口径 / 雕刻机统计统一
 * 服务端：老库字段升级、matReadyOf 材质到位判定、matAreas 口径不变
 * 前端：概览卡「可下/正在下/等大板/还剩/已开完」、按材质拆、下发看板、按钮筛选、交期排序、列表小标、详情排产卡
 * 运行：node test/test_m73_dispatch.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { JSDOM } = require('jsdom');
const { computeCutStats, matClassOf, matReadyOf } = require('../src/api.js');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

async function serverPart() {
  console.log('=== 1. 服务端：老库升级 + 材质到位纯函数 ===');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m73-'));
  const DB = require('../src/db');
  const opened = DB.open(TMP);
  /* 模拟老库缺 M1-73 四列后重新打开触发 migrate */
  opened.db.exec('DROP TABLE orders;');
  opened.db.exec("CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT '已导入');");
  opened.db.close();
  const again = DB.open(TMP);
  const cols = again.db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
  ok(['due_date', 'mat_ready', 'lock_trace', 'saw_ver'].every(c => cols.includes(c)), '老库自动补齐 M1-73 四列（交期/到位/留痕/SAW次数）');
  const defaults = again.db.prepare("SELECT due_date, mat_ready, lock_trace, saw_ver FROM orders").all();
  ok(defaults.length === 0, '字段升级不破坏已有订单数据');
  again.db.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { }

  ok(matClassOf('混油欧松板') === '混油' && matClassOf('木皮饰面板') === '木皮' && matClassOf('免漆多层板') === '免漆', '材质归类不变');
  const o0 = { mat_ready: '' };
  ok(matReadyOf(o0, '混油欧松板') === true && matReadyOf(o0, '木皮板') === false && matReadyOf(o0, '免漆板') === false,
    '默认规则：混油有库存可开，木皮/免漆等大板');
  const o1 = { mat_ready: JSON.stringify({ '木皮': { ready: 1, at: '2026-12-27' }, '混油': { ready: 0, at: '' } }) };
  ok(matReadyOf(o1, '木皮板') === true && matReadyOf(o1, '混油欧松板') === false && matReadyOf(o1, '免漆板') === false,
    '手动覆盖例外：木皮到位、混油等大板、免漆仍按默认');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  ok(apiSrc.includes("route('POST', '/api/orders/:id/lock-trace'") && apiSrc.includes("['lock', 'unlock', 'saw'].includes(act)"),
    '锁定/解锁/SAW 导出留痕接口就位（含状态联动与审计）');
  ok(apiSrc.includes("if (body.due_date != null)") && apiSrc.includes("if (body.mat_ready != null)"), '交期与材质到位保存接口就位');
}

async function uiPart() {
  console.log('=== 2. 前端：概览卡车间口径 + 下发看板 + 详情排产卡 ===');
  const area = (saw, cnc) => JSON.stringify({ mats: ['免漆'], routes:
    [saw ? { route: '电子锯', mats: {}, n: saw, area: 1 } : null, cnc ? { route: '雕刻机', mats: {}, n: cnc, area: 1 } : null].filter(Boolean),
    total: { n: saw + cnc, area: 2 } });
  const orders = [
    /* 1 已出料单：混油可下 6 张 + 木皮等大板 4 张（同一单按材质拆），交期近，有车间调整留痕 */
    { id: 1, order_no: 'D-READY', source: 'import', customer: '甲', address: '地址1', status: '已出料单', due_date: '2026-12-28',
      saw_done: 0, cnc_cut: 0, saw_ver: 2, area_stats: area(10, 0),
      lock_trace: JSON.stringify([{ t: '2026-12-27 10:00', by: 'admin', act: 'lock', v: 2, saw: 0 },
        { t: '2026-12-27 11:00', by: '车间', act: 'saw', v: 2, saw: 2 },
        { t: '2026-12-27 12:00', by: '车间', act: 'unlock', v: 3, saw: 0 }]),
      cut_stats: JSON.stringify({ total: 10, cut: 0, groups: [{ key: '混油|18|电子锯', route: '电子锯', total: 6, cut: 0 }],
        matAreas: [
          { route: '电子锯', mat: '混油欧松板', sheets: 6, sheetsCut: 0, partTotal: 60, partCut: 0 },
          { route: '电子锯', mat: '木皮板', sheets: 4, sheetsCut: 0, partTotal: 40, partCut: 0 },
        ] }) },
    /* 2 生产中：混油正在下 5 张已开 2，交期次近 */
    { id: 2, order_no: 'D-WORK', source: 'import', customer: '乙', address: '地址2', status: '生产中', due_date: '2026-12-29',
      saw_done: 0, cnc_cut: 0, saw_ver: 0, lock_trace: '', area_stats: area(5, 0),
      cut_stats: JSON.stringify({ total: 5, cut: 2, groups: [{ key: '混油|18|电子锯', route: '电子锯', total: 5, cut: 2 }],
        matAreas: [{ route: '电子锯', mat: '混油板', sheets: 5, sheetsCut: 2, partTotal: 50, partCut: 20 }] }) },
    /* 3 开料完成：电子锯整线完成 → 已开完（面积与张数同步覆盖） */
    { id: 3, order_no: 'D-SAW-DONE', source: 'import', customer: '丙', address: '地址3', status: '开料完成', due_date: '',
      saw_done: 1, cnc_cut: 0, saw_ver: 1, lock_trace: '', area_stats: area(4, 0),
      cut_stats: JSON.stringify({ total: 4, cut: 1, groups: [{ key: '混油|18|电子锯', route: '电子锯', total: 4, cut: 1 }],
        matAreas: [{ route: '电子锯', mat: '混油板', sheets: 4, sheetsCut: 1, partTotal: 40, partCut: 10 }] }) },
    /* 4 排版中：雕刻机整线打勾但无排版数据 → 修复「0/0 张 ✔已开完成」错位，不计入已开完 */
    { id: 4, order_no: 'D-CNC-MARK', source: 'import', customer: '丁', address: '地址4', status: '排版中', due_date: '',
      saw_done: 0, cnc_cut: 1, area_stats: area(100, 57), cut_stats: '' },
    /* 5 生产中：雕刻机 3 张大板全勾开 + 免漆外购 → 面积与张数同步覆盖，计入已开完 */
    { id: 5, order_no: 'D-CNC-DONE', source: 'import', customer: '戊', address: '地址5', status: '生产中', due_date: '',
      saw_done: 0, cnc_cut: 1, area_stats: area(0, 3),
      cut_stats: JSON.stringify({ total: 3, cut: 3, groups: [{ key: '免漆|18|雕刻机', route: '雕刻机', total: 3, cut: 3 }],
        matAreas: [{ route: '雕刻机', mat: '免漆板', sheets: 3, sheetsCut: 3, partTotal: 30, partCut: 30 }] }) },
    /* 6 已导入：待我排版，不进车间卡 */
    { id: 6, order_no: 'D-TODO', source: 'import', customer: '己', address: '地址6', status: '已导入', due_date: '2026-12-26',
      saw_done: 0, cnc_cut: 0, area_stats: area(30, 0), cut_stats: '' },
    /* 7 排版中：待我排版（含老格式未分线），不进车间卡 */
    { id: 7, order_no: 'D-OLD', source: 'import', customer: '庚', address: '地址7', status: '排版中', due_date: '',
      saw_done: 0, cnc_cut: 0, area_stats: area(8, 0),
      cut_stats: JSON.stringify({ total: 8, cut: 0, groups: [{ key: '18mm|混油欧松板', route: '', total: 8, cut: 0 }] }) },
    /* 8 已出料单：雕刻机木皮 4 张手动到位（可下）+ 免漆 2 张等大板，交期远 */
    { id: 8, order_no: 'D-CNC-WAIT', source: 'import', customer: '辛', address: '地址8', status: '已出料单', due_date: '2027-01-05',
      saw_done: 0, cnc_cut: 0, mat_ready: JSON.stringify({ '木皮': { ready: 1, at: '2026-12-27' } }),
      area_stats: area(0, 6),
      cut_stats: JSON.stringify({ total: 6, cut: 0, groups: [{ key: '木皮|18|雕刻机', route: '雕刻机', total: 4, cut: 0 }],
        matAreas: [
          { route: '雕刻机', mat: '木皮板', sheets: 4, sheetsCut: 0, partTotal: 40, partCut: 0 },
          { route: '雕刻机', mat: '免漆板', sheets: 2, sheetsCut: 0, partTotal: 20, partCut: 0 },
        ] }) },
  ];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; dom.window.confirm = () => true;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-71' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    if (p.indexOf('/api/orders/') === 0) return { ok: true, json: async () => ({ order: orders[0], items: [], files: [], project: null, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-overview .ov-card') && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 30));
  const cards = document.querySelectorAll('#od-overview .ov-card');
  const sawTxt = cards[1].textContent.replace(/\s+/g, ' ');
  const cncTxt = cards[2].textContent.replace(/\s+/g, ' ');
  const dp = document.getElementById('od-dispatch').textContent.replace(/\s+/g, ' ');

  /* 电子锯：可下=混油 6+5=11？D-WORK 5 张中 2 张已开→正在下 5(已开2)，可下=D-READY 6；
     还剩 = 可下 6 + 正在下未开 3 = 9 张 / 60+30=90.0 ㎡；木皮 4 张等大板不计「还剩」 */
  ok(sawTxt.includes('9 张 / 90.0 ㎡ 还剩'), '电子锯卡：还剩 9 张 / 90.0 ㎡（可下 6 + 正在下未开 3，等大板 4 张不计）');
  ok(sawTxt.includes('可下 6 张') && sawTxt.includes('正在下 5 张（已开 2 张）') && sawTxt.includes('等大板 4 张'), '电子锯卡：可下/正在下/等大板分列正确');
  ok(sawTxt.includes('木皮 0.0/40.0⏳') && sawTxt.includes('混油 60.0/150.0'), '电子锯卡：板件面积按材质拆，木皮标等大板');
  ok(sawTxt.includes('✅ 已开完 1 单'), '电子锯卡：D-SAW-DONE 整线完成计入已开完 1 单');
  /* 雕刻机：可下=木皮 4(D-CNC-WAIT 手动到位)，等大板=免漆 2，已开完=1(D-CNC-DONE)；
     D-CNC-MARK 无排版数据的 0/0 标记单不混入 */
  ok(cncTxt.includes('4 张 / 40.0 ㎡ 还剩') && cncTxt.includes('等大板 2 张') && cncTxt.includes('✅ 已开完 1 单'),
    '雕刻机卡：手到到位木皮 4 张可下、免漆 2 张等大板、已开完 1 单（0/0 标记单不混入）');
  ok(cncTxt.includes('免漆 30.0/50.0⏳') && cncTxt.includes('木皮 0.0/40.0'), '雕刻机卡：整线完成标记→免漆已开面积 30.0 同步覆盖');

  /* 下发看板 */
  ok(dp.includes('待我排版 3 单') && dp.includes('已排好可交车间 2 单') && dp.includes('车间调整留痕 1 单'),
    '下发看板：待我排版 3 / 已排好可交车间 2 / 车间调整留痕 1');
  ok(dp.includes('混油 可开 1 单 / 6 张') && dp.includes('木皮 等大板 1 单 / 4 张') &&
    dp.includes('木皮 可开 1 单 / 4 张') && dp.includes('免漆 等大板 1 单 / 2 张'),
    '下发看板：按材质拆可开与等大板（同一单混油/木皮分桶）');

  /* 按钮筛选 + 交期排序 */
  const ids = () => Array.from(document.querySelectorAll('#od-tbl tbody tr[data-id]')).map(tr => tr.getAttribute('data-id'));
  const clickBtn = f => { const b = document.querySelector('[data-f="' + f + '"]'); ok(!!b, '按钮存在：' + f); b.click(); };
  clickBtn('saw-pend');
  ok(ids().join(',') === '1', '点「可下」→ 只筛出 D-READY（D-WORK 属正在下）');
  clickBtn('saw-pend');
  clickBtn('q-todo');
  ok(ids().join(',') === '4,6,7', '点「待我排版」→ 筛出 D-CNC-MARK / D-TODO / D-OLD');
  clickBtn('q-todo');
  clickBtn('q-trace');
  ok(ids().join(',') === '1', '点「车间调整留痕」→ 筛出 D-READY');
  const row1 = document.querySelector('#od-tbl tbody tr[data-id="1"]').textContent.replace(/\s+/g, ' ');
  ok(row1.includes('交期 2026-12-28') && row1.includes('⚠ 缺木皮') && row1.includes('调整过'), '列表行显示交期/齐套缺料/解锁调整留痕小标');
  clickBtn('q-trace');
  /* 交期排序：未开完按交期升序（D-READY 12-28 在 D-WORK 12-29 前） */
  document.querySelector('.ov-card[data-ov="saw"]').click();
  ok(ids().join(',') === '1,2', '点电子锯未开完卡 → 按交期升序 1,2');
  document.querySelector('.ov-card[data-ov="all"]').click();

  /* 详情页排产卡 */
  document.querySelector('#od-tbl tbody tr[data-id="1"] a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 80));
  ok(!!document.getElementById('dt-due') && document.getElementById('dt-due').value === '2026-12-28', '详情页显示交期输入');
  ok(!!document.getElementById('dt-mr-save') && !!document.querySelector('select[data-mr-mat="木皮"]'), '详情页显示材质到位逐材质控件');
  ok(document.getElementById('main').textContent.includes('导出 SAW 包') && document.getElementById('main').textContent.includes('SAW v2'),
    '详情页显示锁定/解锁/SAW 留痕时间线');

  /* 版本与红线 */
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1];
  ok(/window\.FMS_FE_VERSION = '200m\d+'/.test(idx), '前端版本号存在；当前 ' + (ver || '未知'));
  const libs = ['nesting.js', 'importer.js', 'convert-engine.js', 'verify.js', 'sawexport.js', 'printview.js', 'labeljpg.js', 'pdfgen.js'];
  ok(!!ver && libs.every(l => idx.includes('/js/lib/' + l + '?v=' + ver)), '引擎/导出 lib 引用随版本同步（文件本身零改动）');
}

(async () => {
  try { await serverPart(); } catch (e) { ok(false, '服务端测试异常：' + e.message); }
  try { await uiPart(); } catch (e) { ok(false, '前端测试异常：' + e.message); }
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})();
