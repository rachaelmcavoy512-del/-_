/* ============================================================
 * test_m77_merge.js — M1-77 合并「打捆包装」页 + 待打包清单下载
 * 1) 删「打捆包装」tab；五金/打包备注/解锁迁入扫码打包顶部订单信息条
 * 2) 导出打包清单 Excel 迁到「✅ 已打捆」标题旁
 * 3) 打完最后一捆且五金未完成时主动提醒
 * 4) 「待打包板件」加「⬇ 下载清单」（当前筛选、全字段+待打包数量）
 * 运行：node test/test_m77_merge.js
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const root = path.join(__dirname, '..');
const pgSrc = fs.readFileSync(path.join(root, 'public', 'js', 'packing-page.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');

console.log('=== 1. 源码守护：tab 合并与旧功能清理 ===');
ok(pgSrc.indexOf("{ key: 'packing', icon: '📦', label: '打捆包装' }") < 0, 'TABS 已移除「打捆包装」');
ok(pgSrc.indexOf("if (tab === 'scan' || tab === 'packing') renderScan(body)") >= 0, '旧 packing 状态回退扫码页（兼容缓存）');
ok(!/function renderPacking\(|function renderPendingTable2\(|async function autoBundle\(|function manualBundleDialog\(|function renderBundles2\(|const fstatePacking/.test(pgSrc),
  '旧打捆包装页与自动/手动打捆函数已清理');
ok(pgSrc.indexOf('到「打捆包装」页') < 0, '无指向已删 tab 的残留文案');
ok(/\.pk-remarkbar\s*\{[^}]*background:#fff7d6/.test(cssSrc) && /\.pk-remarkbar\s*\{[^}]*font-weight:bold/.test(cssSrc),
  '打包备注为醒目黄条粗字常显样式');

const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = '200m126';
const calls = [];
let confirmQueue = [];
w.confirm = msg => { calls.push({ kind: 'confirm', msg: String(msg) }); return confirmQueue.length ? confirmQueue.shift() : false; };
w.open = () => ({ document: { write() { }, close() { } }, focus() { }, print() { }, close() { } });
let captured = null, writtenName = '';
w.XLSX = {
  utils: {
    aoa_to_sheet: aoa => ({ aoa }),
    book_new: () => ({}),
    book_append_sheet: (wb, ws, name) => { captured = captured || {}; captured[name] = ws.aoa; },
  },
  writeFile: (wb, name) => { writtenName = name; },
};
let panelsState = [], metaState = {};
w.fetch = async (url, init) => {
  init = init || {};
  let body = null;
  try { body = init.body ? JSON.parse(init.body) : null; } catch (e) { }
  calls.push({ kind: 'api', url: String(url), method: init.method || 'GET', body });
  const u = String(url);
  if (u.indexOf('/api/me') >= 0) return { ok: true, status: 200, json: async () => ({ user: { role: 'admin' } }) };
  if (u.indexOf('/api/pack/settings') >= 0) return { ok: true, status: 200, json: async () => ({ settings: {} }) };
  if (u.indexOf('/api/pack/meta/') >= 0) { metaState = Object.assign({}, metaState, body); return { ok: true, status: 200, json: async () => ({ meta: metaState }) }; }
  if (u.indexOf('/api/orders/1/bundles') >= 0) return { ok: true, status: 200, json: async () => ({
    bundle: { id: 9, bundle_no: 1, panels_json: '[{"panelId":1,"qtyIn":1}]', cb_L: 2500, cb_W: 1200 },
    locked: false,
  }) };
  if (u.indexOf('/api/orders/1/panels') >= 0) return { ok: true, status: 200, json: async () => ({ panels: panelsState, bundles: [], meta: metaState }) };
  if (u.indexOf('/api/orders/1/pack-checklist-version') >= 0) return { ok: true, status: 200, json: async () => ({ ok: true }) };
  if (u.indexOf('/api/bundles') >= 0) return { ok: true, status: 200, json: async () => ({ ok: true }) };
  return { ok: true, status: 200, json: async () => ({}) };
};
w.eval(fs.readFileSync(path.join(root, 'public', 'js', 'packing-page.js'), 'utf8'));
const T = w.PackingPage._test;
const main = w.document.getElementById('main');

const P1 = { id: 1, panel_no: '001', name: '单面板01', cabinet: '柜A', module: '区域1', material: '多层板', color: '木皮1-1',
  L: 1118, W: 1440, T: '22', qty: 2, packed_qty: 0, status: '待打包', finish_l: 1118, finish_w: 145,
  barcode: '6082258153367', qrcode: '6082258153367', note: '注意色差' };
const P2 = { id: 2, panel_no: '002', name: '单面板02', cabinet: '柜B', module: '区域2', material: '多层板', color: '白',
  L: 2127, W: 1440, T: '18', qty: 1, packed_qty: 0, status: '待打包', finish_l: 2127, finish_w: 144,
  barcode: '6082258134199', qrcode: '6082258134199', note: '' };

console.log('=== 2. 扫码打包页：信息条 / 备注 / 解锁 / Excel 按钮 ===');
T.setState({
  main, panels: [P1, P2], bundles: [], order: { order_no: '261207-209' }, orderId: 1, myRole: 'admin',
  meta: { hardware_status: '五金未完成', packing_remark: '三楼电梯口交货，五金单独一箱', locked: 1 },
  draft: { panels_json: '[{"panelId":1,"qtyIn":1}]' },
});
T.renderShell();
ok(main.querySelectorAll('.pk-tab').length === 4, '只剩 4 个页签');
T.renderScan(main);
ok(!Array.from(main.querySelectorAll('.pk-tab')).some(b => b.textContent.indexOf('打捆包装') >= 0), '页签上无「打捆包装」');
ok(!!main.querySelector('#pk-hw-no') && !!main.querySelector('#pk-hw-ok'), '五金状态按钮已迁入扫码打包');
ok(!!main.querySelector('#pk-unlock'), '管理员看到「🔓 解锁」按钮（原在打捆包装页）');
ok(main.querySelector('#pk-remarkview') && main.querySelector('#pk-remarkview').textContent.indexOf('三楼电梯口交货') >= 0,
  '打包备注内容常驻醒目黄条显示');
ok(!!main.querySelector('#pk-exportlist') && main.querySelector('#pk-exportlist').closest('.pk-bundletitle') !== null,
  '「⬇ 导出打包清单 Excel」位于「✅ 已打捆」标题旁');
ok(!!main.querySelector('#pk-exportpending'), '「待打包板件」旁有「⬇ 下载清单」按钮');

main.querySelector('#pk-hw-ok').onclick();
ok(calls.some(c => c.kind === 'api' && c.url.indexOf('/api/pack/meta/1') >= 0 && c.body && c.body.hardware_status === '五金打包完成'),
  '点「五金打包完成」保存状态');

T.renderScan(main);
T.openRemarkEdit();
ok(!!main.querySelector('#pk-remark-input') && main.querySelector('#pk-remark-input').value.indexOf('三楼电梯口交货') >= 0,
  '点「✏️ 修改」原地变为输入框（不重建整页）');
main.querySelector('#pk-remark-input').value = '改：南门交货';
main.querySelector('#pk-remark-save').onclick();
ok(calls.some(c => c.kind === 'api' && c.body && c.body.packing_remark === '改：南门交货'), '备注编辑后保存成功');

console.log('=== 3. 待打包清单下载（按当前筛选，全字段 + 待打包数量） ===');
captured = null; writtenName = '';
T.setState({ main, panels: [P1, P2], order: { order_no: '261207-209' }, meta: {}, fstateScan: { conds: [], logic: 'and' } });
T.renderScan(main);
T.exportPendingList();
ok(!!captured && !!captured['待打包板件'], '生成「待打包板件」sheet');
ok(writtenName === '261207-209_待打包清单.xlsx', '文件名=订单号_待打包清单.xlsx');
const aoa = captured && captured['待打包板件'];
ok(aoa && aoa.length === 3 && aoa[0].slice(-1)[0] === '待打包数量', '表头含 25 个字段 + 待打包数量');
ok(aoa && aoa[0].indexOf('板件备注') >= 0 && aoa[0].indexOf('数字条码') >= 0 && aoa[0].indexOf('成品长') >= 0,
  '导出全字段（不受屏幕可见列限制）');
ok(aoa && aoa[1][aoa[1].length - 1] === 2 && aoa[2][aoa[2].length - 1] === 1, '待打包数量正确（P1=2、P2=1）');
// 按关键词筛选后，只导筛出来的板件
main.querySelector('#pk-kw').value = '单面板02';
captured = null;
T.exportPendingList();
ok(captured && captured['待打包板件'].length === 2 && captured['待打包板件'][1][4] === '单面板02',
  '按当前筛选导出（只含命中的待打包板件）');
main.querySelector('#pk-kw').value = '';

console.log('=== 4. 打完最后一捆时五金未完成提醒 ===');
(async () => {
  metaState = { hardware_status: '五金未完成', packing_remark: '' };
  T.setState({
    main, panels: [P1], bundles: [], order: { order_no: '261207-209' }, orderId: 1, myRole: 'packing',
    meta: { hardware_status: '五金未完成', packing_remark: '' },
    draft: { panels_json: '[{"panelId":1,"qtyIn":2}]' },
    settings: {},
  });
  calls.length = 0;
  confirmQueue = [false, true];  // 第一次=打印标签弹窗(取消)，第二次=五金提醒(确定)
  panelsState = [Object.assign({}, P1, { packed_qty: 2, status: '已打包' })];
  await T.finishDraft();
  const hwConfirm = calls.find(c => c.kind === 'confirm' && c.msg.indexOf('五金') >= 0);
  ok(!!hwConfirm, '全部打包完成且五金未完成时弹出醒目提醒');
  ok(calls.some(c => c.kind === 'api' && c.body && c.body.hardware_status === '五金打包完成'),
    '点确定后自动标记「五金打包完成」');

  // 五金已完成时，不应再提醒
  calls.length = 0; confirmQueue = [false];
  T.setState({ meta: { hardware_status: '五金打包完成', packing_remark: '' } });
  await T.finishDraft();
  ok(!calls.some(c => c.kind === 'confirm' && c.msg.indexOf('五金') >= 0), '五金已完成不重复提醒');

  console.log('\n合计: ' + pass.length + ' 过 / ' + fail.length + ' 败');
  if (fail.length) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
