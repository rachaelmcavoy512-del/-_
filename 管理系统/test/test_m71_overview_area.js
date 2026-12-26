/* ============================================================
 * test_m71_overview_area.js — 概览卡产线板件面积统计（木皮/混油/免漆分列）
 * 服务端 computeCutStats 新增 matAreas（只增不改原口径）；
 * 前端概览卡：雕刻机按大板张数、板件面积已开/总、未开完/已开完单号、整线完成覆盖。
 * 运行：node test/test_m71_overview_area.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const apiMod = require(path.join(__dirname, '..', 'src/api.js'));
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

/* ---------- Part A：服务端 computeCutStats（真实项目 JSON 结构） ---------- */
function partA() {
  console.log('--- 服务端 computeCutStats.matAreas ---');
  const compute = apiMod.computeCutStats, matClassOf = apiMod.matClassOf;
  ok(typeof compute === 'function' && typeof matClassOf === 'function', 'computeCutStats/matClassOf 已导出供测试');
  ok(matClassOf('18mm混油欧松板') === '混油' && matClassOf('胡桃木皮') === '木皮' && matClassOf('18mm免漆埃特板') === '免漆' && matClassOf('亚克力') === '其它',
    '材质归类：含混油→混油、含木皮→木皮、含免漆→免漆、其余→其它');
  const proj = { groups: [
    { key: '18mm免漆欧松板|18|电子锯', material: '18mm免漆欧松板', thickness: '18', sheets: [
      { L: 2440, W: 1220, cut: true, parts: [{ w: 600, h: 400 }, { w: 600, h: 400 }] },   // 已开：0.48 ㎡ 板件
      { L: 2440, W: 1220, cut: false, parts: [{ w: 800, h: 600 }] },                       // 未开：0.48 ㎡
    ] },
    { key: '胡桃木皮|5|电子锯', material: '胡桃木皮', thickness: '5', sheets: [
      { L: 2440, W: 1220, cut: false, parts: [{ w: 1000, h: 500 }] },                      // 未开：0.5 ㎡
    ] },
    { key: '混油欧松板|18|雕刻机', material: '混油欧松板', thickness: '18', sheets: [
      { L: 2420, W: 1220, cut: true, parts: [{ w: 500, h: 300 }] },                        // 已开：0.15 ㎡
    ] },
  ] };
  const st = compute(JSON.stringify(proj));
  ok(!!st && st.total === 4 && st.cut === 2 && Array.isArray(st.groups) && st.groups.length === 3,
    '原口径不变：total=4 cut=2 groups 3 条');
  ok(Array.isArray(st.routes) && st.routes.length === 2 && Array.isArray(st.details) && st.details.length >= 3,
    '原 routes/details 结构不变');
  const ma = st.matAreas || [];
  ok(Array.isArray(ma) && ma.length === 3, '新增 matAreas：3 条（电子锯×免漆/木皮 + 雕刻机×混油）');
  const find = (route, mat) => ma.find(x => x.route === route && x.mat === mat) || {};
  const fp = find('电子锯', '免漆'), fw = find('电子锯', '木皮'), fc = find('雕刻机', '混油');
  ok(fp.sheets === 2 && fp.sheetsCut === 1 && Math.abs(fp.partTotal - 0.96) < 1e-9 && Math.abs(fp.partCut - 0.48) < 1e-9,
    '电子锯×免漆：2 张大板已开 1 张，板件 0.48/0.96 ㎡（逐张精确）');
  ok(fw.sheetsCut === 0 && Math.abs(fw.partTotal - 0.5) < 1e-9 && fw.partCut === 0,
    '电子锯×木皮：未开，板件 0/0.5 ㎡');
  ok(fc.sheetsCut === 1 && Math.abs(fc.partCut - 0.15) < 1e-9 && Math.abs(fc.partTotal - 0.15) < 1e-9,
    '雕刻机×混油：已开，板件 0.15/0.15 ㎡');
  /* 勾选变化联动：把已开勾掉再算，matAreas.partCut 应归零（排版界面勾选 → 保存 → 统计同步） */
  proj.groups[0].sheets[0].cut = false;
  const st2 = compute(JSON.stringify(proj));
  const fp2 = (st2.matAreas || []).find(x => x.route === '电子锯' && x.mat === '免漆') || {};
  ok(fp2.sheetsCut === 0 && fp2.partCut === 0 && st2.cut === 1, '取消大板勾选重算 → sheetsCut/partCut 同步归零（数据准确性）');
  proj.groups[0].sheets[0].cut = true;
  proj.groups[0].sheets[1].cut = true;
  const st3 = compute(JSON.stringify(proj));
  const fp3 = (st3.matAreas || []).find(x => x.route === '电子锯' && x.mat === '免漆') || {};
  ok(fp3.partCut === fp3.partTotal && Math.abs(fp3.partTotal - 0.96) < 1e-9, '全部勾选重算 → 已开板件面积=总板件面积');
}

/* ---------- Part B：前端概览卡（jsdom） ---------- */
async function partB() {
  console.log('--- 前端概览卡 ---');
  const area = (saw, cnc) => JSON.stringify({ mats: ['免漆'], routes:
    [saw ? { route: '电子锯', mats: {}, n: saw, area: 1 } : null, cnc ? { route: '雕刻机', mats: {}, n: cnc, area: 1 } : null].filter(Boolean),
    total: { n: saw + cnc, area: 2 } });
  const orders = [
    /* o1 电子锯排版单：新字段 matAreas（张数走 groups 口径 10 张已开 4） */
    { id: 1, order_no: 'SAW-OV-1', source: 'import', customer: '甲', address: '地址1', status: '生产中', saw_done: 0, cnc_cut: 0,
      area_stats: area(10, 0),
      cut_stats: JSON.stringify({ total: 10, cut: 4, groups: [{ key: '免漆|18|电子锯', route: '电子锯', total: 10, cut: 4 }],
        matAreas: [ { route: '电子锯', mat: '免漆', sheets: 10, sheetsCut: 4, partTotal: 100, partCut: 40 },
                    { route: '电子锯', mat: '木皮', sheets: 2, sheetsCut: 0, partTotal: 20, partCut: 0 } ] }) },
    /* o2 雕刻机排版单（未整线完成）：5 张已开 2，板件 20/50 ㎡ */
    { id: 2, order_no: 'CNC-OV-2', source: 'import', customer: '乙', address: '地址2', status: '生产中', saw_done: 0, cnc_cut: 0,
      area_stats: area(0, 5),
      cut_stats: JSON.stringify({ total: 5, cut: 2, groups: [{ key: '混油|18|雕刻机', route: '雕刻机', total: 5, cut: 2 }],
        matAreas: [ { route: '雕刻机', mat: '混油', sheets: 5, sheetsCut: 2, partTotal: 50, partCut: 20 } ] }) },
    /* o3 雕刻机整线「雕刻机完成」：matAreas 只勾了 1/3 张 → 完成标记覆盖为全开（30/30） */
    { id: 3, order_no: 'CNC-OV-3', source: 'manual', customer: '丙', address: '地址3', status: '生产中', saw_done: 0, cnc_cut: 1,
      area_stats: area(0, 3),
      cut_stats: JSON.stringify({ total: 3, cut: 1, groups: [{ key: '免漆|18|雕刻机', route: '雕刻机', total: 3, cut: 1 }],
        matAreas: [ { route: '雕刻机', mat: '免漆', sheets: 3, sheetsCut: 1, partTotal: 30, partCut: 10 } ] }) },
    /* o4 电子锯老订单：只有 details（无 matAreas）→ 近似兜底 2 张已开 1，板件 4/8 ㎡ */
    { id: 4, order_no: 'SAW-OV-4', source: 'import', customer: '丁', address: '地址4', status: '排版中', saw_done: 0, cnc_cut: 0,
      area_stats: area(2, 0),
      cut_stats: JSON.stringify({ total: 2, cut: 1, groups: [{ key: '18mm免漆|18|电子锯', route: '电子锯', total: 2, cut: 1 }],
        details: [ { route: '电子锯', mat: '18mm免漆欧松板', thk: '18', total: 2, cut: 1, partArea: 8000000, boardArea: 12000000 } ] }) },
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
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-64' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-overview .ov-card') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 40));
  const cards = document.querySelectorAll('#od-overview .ov-card');
  ok(cards.length === 3, '三张概览卡渲染');
  const sawTxt = cards[1].textContent;
  /* 张数：o1 groups 10/4 + o4 groups 2/1 = 12 张已开 5 */
  ok(sawTxt.includes('7') && sawTxt.includes('张待开') && sawTxt.includes('已开 5 张 / 共 12 张'),
    '电子锯卡：7 张待开，已开 5 张 / 共 12 张（张数口径不变）');
  /* 面积：o1 40/100 + o4 兜底 4/8 = 44/108 */
  ok(sawTxt.includes('板件 44.0/128.0 ㎡'), '电子锯卡板件面积：已开 44.0 / 总 128.0 ㎡（产线合计含木皮 20㎡，老单 details 近似兜底生效）');
  ok(sawTxt.includes('木皮 0.0/20.0') && sawTxt.includes('免漆 44.0/108.0'),
    '材质分列：木皮 0/20 · 免漆 44/108（已开/总）');
  ok(sawTxt.includes('⏳ 未开完') && sawTxt.includes('2 单'), '电子锯卡：未开完改按钮（⏳ 未开完 2 单）');
  const cncTxt = cards[2].textContent;
  /* 雕刻机：o2 5/2 + o3 3/1→done 覆盖 3/3 = 8 张已开 5；面积 20+30=50 / 50+30=80（覆盖后） */
  ok(cncTxt.includes('3') && cncTxt.includes('张待开') && cncTxt.includes('已开 5 张 / 共 8 张'),
    '雕刻机卡改大板口径：3 张待开，已开 5 张 / 共 8 张');
  ok(cncTxt.includes('板件 50.0/80.0 ㎡'),
    '雕刻机卡板件面积 50/80 ㎡ —— o3 整线「雕刻机完成」覆盖生效（否则只有 40.0）');
  ok(cncTxt.includes('⏳ 未开完') && cncTxt.includes('✅ 已开完') && cncTxt.includes('1 单'),
    '雕刻机卡：未开完/已开完改两个筛选按钮');
  /* 点击下钻仍工作 */
  cards[1].click();
  await new Promise(r => setTimeout(r, 30));
  const ids = Array.prototype.map.call(document.querySelectorAll('#od-tbl tbody tr[data-id]'), tr => tr.getAttribute('data-id'));
  ok(ids.join(',') === '1,4', '点电子锯卡 → 筛出两张未开完的电子锯单（整线完成判定参与筛选）');

  /* 版本守卫 */
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1];
  ok(/window\.FMS_FE_VERSION = '200m\d+'/.test(idx), '前端版本号存在（打包脚本自动递增）；当前 ' + (ver || '未知'));
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  ok(apiSrc.includes('const matAreas = Object.keys(maMap)') && apiSrc.includes('module.exports = { handle, findPython, computeCutStats, matClassOf }'),
    '服务端只新增 matAreas 字段并导出测试入口');
}

partA();
partB().then(() => {
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}).catch(e => { console.error('[异常]', e); process.exit(1); });
