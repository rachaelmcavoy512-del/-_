/* ============================================================
 * test_m79_ui.js — M1-79 分拣打包「扫码打包」新手友好整理
 * 1) 步骤引导条：导入→扫码计入→完成打捆→标签/清单，随真实进度高亮
 * 2) 顶栏分主次：主区只留扫码框+扫码计入+完成打捆，其余收进「更多操作」
 * 3) 空态收起：扫码记录/本捆为空时只占一行，非空才显示卡片
 * 4) 筛选收纳：待打包多条件、已打捆板件查询默认折叠，有激活条件自动展开
 * 控界：不改备注/五金/表格列/业务逻辑/标签/Excel/排版引擎/SAW
 * 运行：node test/test_m79_ui.js
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const root = path.join(__dirname, '..');
const pgSrc = fs.readFileSync(path.join(root, 'public', 'js', 'packing-page.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');

const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = '200m131';
const calls = [];
w.confirm = () => true;
w.prompt = () => '1';
w.open = () => ({ document: { write() { }, close() { } }, focus() { }, print() { }, close() { } });
w.fetch = async (url, init) => {
  init = init || {};
  let body = null;
  try { body = init.body ? JSON.parse(init.body) : null; } catch (e) { }
  calls.push({ kind: 'api', url: String(url), method: init.method || 'GET', body });
  const u = String(url);
  if (u.indexOf('/api/me') >= 0) return { ok: true, status: 200, json: async () => ({ user: { role: 'admin' } }) };
  if (u.indexOf('/api/pack/settings') >= 0) return { ok: true, status: 200, json: async () => ({ settings: {} }) };
  if (u.indexOf('/api/orders/1/panels') >= 0) return { ok: true, status: 200, json: async () => ({ panels: [], bundles: [], meta: {} }) };
  return { ok: true, status: 200, json: async () => ({}) };
};
w.eval(pgSrc);
const T = w.PackingPage._test;
const main = w.document.getElementById('main');

const P = { id: 1, panel_no: '001', name: '单面板01', cabinet: '柜A', module: '区域1', material: '多层板', color: '白',
  L: 1118, W: 1440, T: '18', qty: 2, packed_qty: 0, status: '待打包', finish_l: 1118, finish_w: 145,
  barcode: '6082258153367', qrcode: '6082258153367', note: '' };
const B = { id: 9, bundle_no: 1, panels_json: '[{"panelId":1,"qtyIn":1}]', cb_L: 2500, cb_W: 1200 };

function setup(o) {
  T.setState(Object.assign({
    main, panels: [], bundles: [], order: { order_no: '261207-209' }, orderId: 1, myRole: 'packing',
    meta: { hardware_status: '五金未完成', packing_remark: '' }, draft: null, scanEntries: [],
  }, o));
  T.renderScan(main);
}

console.log('=== 1. 步骤引导条：随真实进度高亮 ===');
setup({ panels: [], bundles: [], draft: null });
let steps = main.querySelectorAll('#pk-steps .pk-step');
ok(steps.length === 4, '步骤条含 4 步（导入板件/扫码计入/完成打捆/标签清单）');
ok(steps[0].classList.contains('on') && !steps[0].classList.contains('done'), '无板件时高亮「① 导入板件」');

setup({ panels: [P], bundles: [], draft: null });
steps = main.querySelectorAll('#pk-steps .pk-step');
ok(steps[0].classList.contains('done') && steps[1].classList.contains('on'), '导入板件后高亮「② 扫码计入」');
ok(main.querySelector('#pk-step-import').textContent.indexOf('✓') >= 0, '已完成步骤显示 ✓');
calls.length = 0;
main.querySelector('#pk-step-import').onclick();
ok(calls.some(c => c.url.indexOf('/api/orders/1') >= 0), '点「① 导入板件」直接发起导入流程（新手入口）');

setup({ panels: [P], bundles: [], draft: { panels_json: '[{"panelId":1,"qtyIn":2}]' } });
steps = main.querySelectorAll('#pk-steps .pk-step');
ok(steps[1].classList.contains('done') && steps[2].classList.contains('on'), '本捆已有板件时高亮「③ 完成打捆」');
ok(steps[1].textContent.indexOf('本捆 2 件') >= 0, '步骤②实时显示本捆件数');

setup({ panels: [P], bundles: [B], draft: null });
steps = main.querySelectorAll('#pk-steps .pk-step');
ok(steps[2].classList.contains('done') && steps[3].classList.contains('on'), '已打捆后高亮「④ 标签 / 清单」');
setup({ panels: [Object.assign({}, P, { status: '已打包', packed_qty: 2 })], bundles: [B], draft: null });
steps = main.querySelectorAll('#pk-steps .pk-step');
ok(steps[3].classList.contains('done'), '全部打包完成后第④步也标记完成');

console.log('=== 2. 顶栏分主次：主区 + 更多操作 ===');
setup({ panels: [P] });
const bar = main.querySelector('.pk-primarybar');
ok(!!bar && !!bar.querySelector('#pk-scan') && !!bar.querySelector('#pk-scanbtn') && !!bar.querySelector('#pk-finish'),
  '主操作区只有扫码框、扫码计入、完成打捆');
ok(['#pk-import', '#pk-bulkscan', '#pk-undolast', '#pk-cleardraft'].every(id => !!main.querySelector('#pk-morebar ' + id)),
  '导入/一键扫码/撤销/清空全部在「更多操作」栏内，功能一个不少');
ok(main.querySelector('#pk-morebar').style.display === 'none', '「更多操作」默认收起');
main.querySelector('#pk-more-toggle').onclick();
ok(main.querySelector('#pk-morebar').style.display === '' && main.querySelector('#pk-more-toggle').textContent.indexOf('收起') >= 0,
  '点「更多操作」展开且按钮变为「收起操作」');
main.querySelector('#pk-more-toggle').onclick();
ok(main.querySelector('#pk-morebar').style.display === 'none', '再点一次可收起');

console.log('=== 3. 空态收起 + 有内容时恢复卡片 ===');
setup({ panels: [P] });
ok(main.querySelector('#pk-entries').className === 'pk-empty-line' && !main.querySelector('#pk-entries').classList.contains('card'),
  '扫码记录为空时只占一行，不再是大卡片');
ok(main.querySelector('#pk-draftbox').className === 'pk-empty-line' && !main.querySelector('#pk-draftbox').classList.contains('card'),
  '本捆为空时只占一行，不再是大卡片');
T.setState({ scanEntries: [{ panelId: 1, code: '6082258153367', name: '单面板01', count: 1 }],
  draft: { panels_json: '[{"panelId":1,"name":"单面板01","qtyIn":1}]' } });
T.renderEntries(); T.renderDraft();
ok(main.querySelector('#pk-entries').classList.contains('card') && !!main.querySelector('#pk-entries a[data-dec="1"]'),
  '有扫码记录时恢复卡片且「-1」按钮正常');
ok(main.querySelector('#pk-draftbox').classList.contains('card') && main.querySelector('#pk-draftbox').textContent.indexOf('单面板01') >= 0,
  '本捆有板件时恢复卡片且明细正常');

console.log('=== 4. 筛选收纳：默认折叠、有条件自动展开 ===');
setup({ panels: [P] });
ok(main.querySelector('#pk-filterbox').style.display === 'none' && main.querySelector('#pk-bundlefilter').style.display === 'none',
  '待打包多条件与已打捆板件查询默认都折叠');
main.querySelector('#pk-morefilter').onclick();
ok(main.querySelector('#pk-filterbox').style.display === '' && main.querySelector('#pk-morefilter').textContent.indexOf('收起') >= 0,
  '点「更多筛选」展开待打包多条件');
main.querySelector('#pk-bundlefind').onclick();
ok(main.querySelector('#pk-bundlefilter').style.display === '' && main.querySelector('#pk-bundlefind').textContent.indexOf('收起') >= 0,
  '点「查板件在哪一捆」展开已打捆板件查询');
ok(!!main.querySelector('#pk-bundlefind') && main.querySelector('#pk-bundlefind').closest('.pk-bundletitle') !== null,
  '板件查询按钮和 Excel 按钮同在「✅ 已打捆」标题行');

T.setState({ fstateScan: { conds: [{ field: 'name', op: 'contains', val: '单面板' }], logic: 'and' } });
T.fstateBundle.conds = [{ field: 'name', op: 'contains', val: '单面板' }];
setup({ panels: [P], bundles: [B] });
ok(main.querySelector('#pk-filterbox').style.display === '' && main.querySelector('#pk-bundlefilter').style.display === '',
  '已有激活筛选条件时两套筛选自动展开，条件不会「看不见」');

console.log('=== 5. CSS 与控界守护 ===');
ok(/\.pk-steps\s*\{/.test(cssSrc) && /\.pk-step\.on\s*\{/.test(cssSrc) && /\.pk-step\.done\s*\{/.test(cssSrc),
  '步骤条与当前/完成态样式已定义');
ok(/\.pk-morebar\s*\{/.test(cssSrc) && /\.pk-empty-line\s*\{/.test(cssSrc),
  '更多操作栏与空态轻量行样式已定义');
ok(cssSrc.indexOf('.pk-remarkbar') >= 0 && pgSrc.indexOf('id="pk-hw-no"') >= 0 && pgSrc.indexOf('id="pk-cols"') >= 0,
  '打包备注黄条、五金按钮、列设置均原样保留（本轮未改）');
ok(pgSrc.indexOf('renderFilterBar(\'pk-bundlefilter\', fstateBundle') >= 0,
  '已打捆板件反查逻辑未改，只是默认折叠');

console.log('\n合计: ' + pass.length + ' 过 / ' + fail.length + ' 败');
if (fail.length) process.exit(1);
