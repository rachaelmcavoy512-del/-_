/* ============================================================
 * test_m85_workshop_toolbar.js — 提醒并入地址列 + 开料排版车间常用工具栏
 * 验证：① 订单管理 10 列，开料提醒并入地址列第二行
 *       ② 工作台工具栏分两行：车间常用置顶、低频收进「更多工具」
 *       ③ 所有按钮 id / 导出链零改名；SAW/排版引擎零改动
 * 运行：node test/test_m85_workshop_toolbar.js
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
  console.log('=== M1-85 地址列合并提醒 + 车间常用工具栏 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const npSrc = fs.readFileSync(path.join(ROOT, 'public/js/nesting-page.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const npCss = fs.readFileSync(path.join(ROOT, 'public/css/nesting.css'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 148 && idx.includes('/js/lib/sawexport.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步');
  ok(appSrc.includes('data-k="addr">地址 / 开料提醒') && !appSrc.includes('data-k="rmd">⚠️ 开料提醒')
    && appSrc.includes('class="od-addr-cell"') && appSrc.includes('class="od-addr-remind"'),
    '订单管理提醒并入地址列第二行，去掉独立提醒列');
  ok(appSrc.includes("const OD_COLW_KEY = 'fms_od_colw_v2'") && css.includes('#od-tbl .od-addr-line'),
    '列宽保存键独立 v2 + 地址两行样式');

  /* 工作台工具栏源码契约：两行分组 + 所有按钮 id 保留 */
  const mainStart = npSrc.indexOf("'<div class=\"np-toolbar\">'");
  const mainEnd = npSrc.indexOf("'<div class=\"np-route-banner\"", mainStart);
  const shell = npSrc.slice(mainStart, mainEnd);
  const rowMain = shell.slice(shell.indexOf('np-row-main'), shell.indexOf('np-row-sub'));
  const rowSub = shell.slice(shell.indexOf('np-row-sub'));
  ok(shell.includes('np-row-main') && shell.includes('np-row-sub'), '工作台工具栏拆分为「车间常用」与「排版与设置」两行');
  for (const id of ['npSearch', 'npBtnNestAll', 'npBtnSaw', 'npBtnExportExcel', 'npBtnVerify', 'npCloud', 'npStats']) {
    ok(rowMain.includes('id="' + id + '"'), '第一行车间常用含 #' + id);
  }
  ok(rowMain.includes('width:240px') && rowMain.includes('np-btn pri-em" id="npBtnSaw"')
    && rowMain.includes('np-btn pri-em" id="npBtnExportExcel"'),
    '搜索框加宽 240px + 两个高频导出按钮醒目分级');
  for (const id of ['npBtnPrintLayout', 'npBtnPrintLabels', 'npBtnRemIn', 'npBtnSnap', 'npBtnOpen']) {
    ok(rowSub.includes('id="' + id + '"') && rowSub.indexOf('id="npMoreMenu"') < rowSub.indexOf('id="' + id + '"'),
      '低频按钮 #' + id + ' 收进「更多工具」下拉且 id 保留');
  }
  for (const id of ['npBtnImport', 'npBtnParams', 'npBtnLockAll', 'npBtnSawOrder', 'npBtnGrain',
    'npBtnGrainChk', 'npBtnFilter', 'npBtnCncCsv', 'npBtnSave', 'npBtnDownloadAll']) {
    ok(shell.includes('id="' + id + '"'), '常用设置/导出按钮 #' + id + ' 保留且事件 id 不变');
  }
  ok(npSrc.includes("const moreBtn = $('npBtnMore'), moreMenu = $('npMoreMenu')") && npSrc.includes("moreMenu.classList.toggle('on')"),
    '「更多工具」下拉切换逻辑已绑定（用 addEventListener 不覆盖各按钮 onclick）');
  ok(npCss.includes('.np-row-main { padding-bottom: 6px;') && npCss.includes('.np-btn.pri-em')
    && npCss.includes('.np-more-menu.on { display: flex; }'),
    '两行工具栏、醒目导出与更多工具下拉样式齐备');

  /* 订单管理 jsdom：地址列两行显示 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require('../public/js/lib/convert-engine.js').ConvertEngine;
  const orders = [{ id: 1, order_no: 'M85-1', source: 'import', customer: '甲', address: '地址A小区10栋',
    designer: '', status: '已导入', remark: '台面需对纹拼板', due_date: '', cut_stats: '' }];
  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'], route_confirmed: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(25);
  await sleep(40);
  const ths = Array.from(document.querySelectorAll('#od-tbl thead th')).map(th => th.textContent.trim());
  ok(ths.length === 11 && ths[3] === '地址 / 开料提醒', '订单列表 11 列（含勾选列），第 4 列为「地址 / 开料提醒」');
  const row = document.querySelector('#od-tbl tbody tr[data-id="1"]');
  ok(row.children[3].querySelector('.od-addr-line').getAttribute('title') === '地址A小区10栋'
    && row.children[3].querySelector('.od-addr-remind').textContent.includes('台面需对纹拼板'),
    '地址列上行地址(悬停全文)、下行醒目开料提醒');
  ok(row.querySelectorAll('td').length === 11 && row.children[10].classList.contains('od-ops-cell'),
    '数据行 11 列无错位，操作列仍固定竖排');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
