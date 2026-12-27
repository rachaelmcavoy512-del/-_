/* ============================================================
 * test_m72_overview_fix.js — 概览卡张数口径修正 + 未开完/已开完按钮筛选
 * ①雕刻机无排版数据的订单不再把板件块数冒充「张」（3137=板件数的根因）
 * ②老格式排版数据（key 无产线段）不再整单塞给电子锯，单独计入「未分线」
 * ③未开完/已开完：文字单号清单 → 两个筛选按钮，点击筛出下方订单明细
 * 运行：node test/test_m72_overview_fix.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

async function main() {
  const area = (saw, cnc) => JSON.stringify({ mats: ['免漆'], routes:
    [saw ? { route: '电子锯', mats: {}, n: saw, area: 1 } : null, cnc ? { route: '雕刻机', mats: {}, n: cnc, area: 1 } : null].filter(Boolean),
    total: { n: saw + cnc, area: 2 } });
  const orders = [
    /* 新格式电子锯单：产线明确，10 张已开 4（对照组，张数口径不变） */
    { id: 1, order_no: 'NEW-SAW', source: 'import', customer: '甲', address: '地址1', status: '生产中', saw_done: 0, cnc_cut: 0,
      area_stats: area(10, 0),
      cut_stats: JSON.stringify({ total: 10, cut: 4, groups: [{ key: '免漆|18|电子锯', route: '电子锯', total: 10, cut: 4 }],
        matAreas: [{ route: '电子锯', mat: '免漆', sheets: 10, sheetsCut: 4, partTotal: 100, partCut: 40 }] }) },
    /* 老格式电子锯单：key 无产线段（M1-53 前格式）→ 5 张大板进「未分线」，不再塞给电子锯 */
    { id: 2, order_no: 'OLD-SAW', source: 'import', customer: '乙', address: '地址2', status: '排版中', saw_done: 0, cnc_cut: 0,
      area_stats: area(6, 0),
      cut_stats: JSON.stringify({ total: 5, cut: 2, groups: [{ key: '18mm|混油欧松板', route: '', total: 5, cut: 2 }] }) },
    /* 老格式雕刻机单：雕刻机 70 块板件 → 计「未分线」1 单，70 块绝不冒充「张」 */
    { id: 3, order_no: 'OLD-CNC', source: 'import', customer: '丙', address: '地址3', status: '排版中', saw_done: 0, cnc_cut: 0,
      area_stats: area(0, 70),
      cut_stats: JSON.stringify({ total: 8, cut: 0, groups: [{ key: '18mm|免漆板', route: '', total: 8, cut: 0 }] }) },
    /* 雕刻机从未排版：50 块板件 → 只进「待排版」，张数=0 */
    { id: 4, order_no: 'NEST-CNC', source: 'import', customer: '丁', address: '地址4', status: '已导入', saw_done: 0, cnc_cut: 0,
      area_stats: area(0, 50), cut_stats: '' },
    /* 电子锯从未排版：30 块板件 → 待排版 */
    { id: 5, order_no: 'NEST-SAW', source: 'import', customer: '戊', address: '地址5', status: '已导入', saw_done: 0, cnc_cut: 0,
      area_stats: area(30, 0), cut_stats: '' },
    /* 电子锯整线完成：完成标记 → 已开=全部（张数与面积同步） */
    { id: 6, order_no: 'DONE-SAW', source: 'import', customer: '己', address: '地址6', status: '开料完成', saw_done: 1, cnc_cut: 0,
      area_stats: area(4, 0),
      cut_stats: JSON.stringify({ total: 4, cut: 1, groups: [{ key: '混油|18|电子锯', route: '电子锯', total: 4, cut: 1 }],
        matAreas: [{ route: '电子锯', mat: '混油', sheets: 4, sheetsCut: 1, partTotal: 40, partCut: 10 }] }) },
    /* 雕刻机整线完成 */
    { id: 7, order_no: 'DONE-CNC', source: 'import', customer: '庚', address: '地址7', status: '生产中', saw_done: 0, cnc_cut: 1,
      area_stats: area(0, 3),
      cut_stats: JSON.stringify({ total: 3, cut: 1, groups: [{ key: '免漆|18|雕刻机', route: '雕刻机', total: 3, cut: 1 }],
        matAreas: [{ route: '雕刻机', mat: '免漆', sheets: 3, sheetsCut: 1, partTotal: 30, partCut: 10 }] }) },
  ];
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  global.fetch = async u => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-70' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-overview .ov-card') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 40));
  const cards = document.querySelectorAll('#od-overview .ov-card');
  const sawTxt = cards[1].textContent, cncTxt = cards[2].textContent;

  /* --- 张数口径 --- */
  ok(sawTxt.includes('等大板 10 张') && sawTxt.includes('✅ 已开完 1 单'),
    '电子锯（M1-73 车间口径）：NEW-SAW 免漆 10 张进等大板（默认外购），DONE-SAW 整线完成算已开完 1 单');
  ok(!sawTxt.includes('另有 5 张老排版未分产线') && sawTxt.includes('等大板 10 张'), '电子锯卡：老格式 5 张未冒充电子锯张数（兼容提示行 M1-76 已隐藏）');
  ok(!sawTxt.includes('1 单待排版（30 块板件）') && !!cards[1].querySelector('.ov-btns'), '电子锯卡：NEST-SAW 待排版不进张数（兼容提示行 M1-76 已隐藏）');
  ok(sawTxt.includes('混油 40.0/40.0') && sawTxt.includes('免漆 40.0/100.0⏳'),
    '电子锯面积：DONE-SAW 整线完成覆盖 → 混油 40/40；NEW-SAW 免漆 40/100 标等大板');
  ok(!cncTxt.includes('共 120') && cncTxt.includes('0 张 / 0.0 ㎡ 还剩') && cncTxt.includes('✅ 已开完 1 单'),
    '雕刻机（M1-73 车间口径）：DONE-CNC 整线完成已开完 1 单；70+50 块板件绝不冒充「共 120 张」');
  ok(cncTxt.includes('免漆 30.0/30.0'),
    '雕刻机面积：DONE-CNC 整线完成覆盖 → 免漆 30/30 ㎡（与已开完笔数同步）');
  ok(!cncTxt.includes('1 单待排版（50 块板件）') && !cncTxt.includes('另有 8 张老排版未分产线'),
    '雕刻机卡：NEST-CNC 与 OLD-CNC 均不进车间张数（兼容提示行 M1-76 已隐藏）');
  

  /* --- 未开完/已开完按钮 + 下钻筛选 --- */
  const sawBtnPend = cards[1].querySelector('.ov-fbtn[data-f="saw-pend"]');
  const sawBtnDone = cards[1].querySelector('.ov-fbtn[data-f="saw-done"]');
  const cncBtnDone = cards[2].querySelector('.ov-fbtn[data-f="cnc-done"]');
  ok(!!sawBtnPend && !!sawBtnDone && !!cncBtnDone, '三张卡内出现「⏳未开完/✅已开完」筛选按钮（原文字单号清单已删）');
  ok(!sawTxt.includes('未开完：NEW-SAW'), '文字单号清单已删除');
  sawBtnDone.click();
  await new Promise(r => setTimeout(r, 30));
  let ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  ok(ids.join(',') === '6', '点电子锯「已开完」→ 表格只筛出 DONE-SAW');
  sawBtnPend.click();
  await new Promise(r => setTimeout(r, 30));
  ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  sawBtnPend.click();
  await new Promise(r => setTimeout(r, 30));
  cards[1].click();
  await new Promise(r => setTimeout(r, 30));
  ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  ok(ids.join(',') === '1', '点电子锯卡「未开完」→ 筛出 NEW-SAW（老格式未分线 OLD-SAW 不混入）');
  cncBtnDone.click();
  await new Promise(r => setTimeout(r, 30));
  ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  ok(ids.join(',') === '7', '点雕刻机「已开完」→ 表格只筛出 DONE-CNC');
  cncBtnDone.click();
  await new Promise(r => setTimeout(r, 30));
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === orders.length, '再点一次按钮 → 取消筛选恢复全部 7 单');
  ok(!cards[1].querySelector('.ov-fbtn.on'), '取消后按钮高亮消失');

  /* --- 源码与版本守卫 --- */
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  ok(!appSrc.includes("r.cncTotal += L.cnc; r.cncCut += L.cncDone ? L.cnc : 0;"), '块数冒充张数的兜底代码已移除（3137 根因）');
  ok(appSrc.includes('odOldUnsplitSheets') && appSrc.includes('sawUnsplit'), '老格式「未分线」与待排版口径代码就位');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  ok(/window\.FMS_FE_VERSION = '200m\d+'/.test(idx), '前端版本号存在（打包脚本自动递增）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
