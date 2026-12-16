/* ============================================================
 * test_m36_packfilter.js — 分拣打包筛选/编辑弹窗 jsdom 测试（M1-36）
 * 1) renderFilterBar：值输入不再重建筛选条（修复不能连续输入/中文输入法被打断）
 * 2) 筛选字段 = 原始清单全部字段（含数字 长/宽/厚/成品长/成品宽）
 * 3) 编辑捆弹窗：左右两侧同规格（条码/名称/柜体/材质颜色/长/宽/厚 分列 + 全字段筛选）
 * 运行：node test_m36_packfilter.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

/* ---------- jsdom 环境 + 加载 packing-page.js ---------- */
const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = 'test';
w.fetch = async () => ({ ok: true, status: 200, json: async () => ({ user: { role: 'admin' } }) });
w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8'));
const PP = w.PackingPage;
const T = PP._test;

/* ---------- 测试数据（清单全字段口径） ---------- */
function P(id, over) {
  return Object.assign({
    id, pid: String(100 + id), panel_no: String(id), name: '板件' + id, cabinet: '柜A', module: '模块A',
    material: '多层板', color: '白', grain: '', note: '', L: 800, W: 400, T: '18',
    qty: 2, packed_qty: 0, status: '待打包', finish_l: 780, finish_w: 380,
    qrcode: String(3256500000 + id), barcode: '', src_json: '{}',
  }, over || {});
}
const panels = [
  P(1, { name: '竖隔板01', L: 1723, W: 771, material: '多层板', color: '白' }),
  P(2, { name: '底板01', L: 658, W: 533, material: '密度板', color: '灰', grain: '横纹' }),
  P(3, { name: '顶板01', L: 2293, W: 843, T: '25', finish_l: 2270, finish_w: 820, status: '已打包' }),
  P(4, { name: '左立板01', L: 242, W: 533, note: '对纹1' }),
];
const bundles = [{
  id: 11, bundle_no: 'B006', panels_json: JSON.stringify([
    { panelId: 3, panelNo: '3', name: '顶板01', qtyIn: 1 },
  ]),
}];
T.setState({ panels, bundles, main: w.document.getElementById('main'), meta: { order_name_src: '测试单' }, order: { customer: '测试' } });

/* ===== 1. 筛选字段 = 清单全部字段 ===== */
console.log('=== 1. PK_FILTER_FIELDS = 原始清单全部字段 ===');
{
  const keys = T.PK_FILTER_FIELDS.map(f => f.key);
  ok(keys.length >= 22, '字段数 ≥22（实际 ' + keys.length + '）');
  ['name', 'cabinet', 'module', 'material', 'color', 'qrcode', 'barcode', 'note', 'grain', 'panel_no', 'edge', 'slot', 'holes', 'cabNote', 'L', 'W', 'T', 'qty', 'finishL', 'finishW'].forEach(k =>
    ok(keys.indexOf(k) >= 0, '含字段 ' + k));
  ok(T.PK_FILTER_FIELDS.find(f => f.key === 'qty').get(panels[0]) === 2, '数量 = qty-packed（剩余口径不变）');
  ok(T.PK_FILTER_FIELDS.find(f => f.key === 'finishL').get(panels[0]) === 780, '成品长取值正常');
}

/* ===== 2. evalCond/filterPanels 数字与文本 ===== */
console.log('=== 2. 条件求值：数字 长/宽/厚/成品长宽 + 文本 ===');
{
  ok(T.evalCond({ field: 'L', op: 'ge', val: '1000' }, panels[0]) === true, '长 ≥1000 命中 1723');
  ok(T.evalCond({ field: 'W', op: 'le', val: '600' }, panels[1]) === true, '宽 ≤600 命中 533');
  ok(T.evalCond({ field: 'T', op: 'eq', val: '25' }, panels[2]) === true, '厚 =25 命中');
  ok(T.evalCond({ field: 'finishL', op: 'between', val: '700', val2: '900' }, panels[0]) === true, '成品长 介于 700~900');
  ok(T.evalCond({ field: 'grain', op: 'contains', val: '横' }, panels[1]) === true, '纹理 包含「横」');
  ok(T.evalCond({ field: 'note', op: 'contains', val: '对纹' }, panels[3]) === true, '板件备注 包含「对纹」');
  const fs = { conds: [{ field: 'L', op: 'ge', val: '1000' }, { field: 'material', op: 'contains', val: '多层' }], logic: 'and' };
  const gotAnd = T.filterPanels(fs, panels);
  ok(gotAnd.length === 2 && gotAnd[0].id === 1 && gotAnd[1].id === 3, '多条件 AND：长≥1000 且 多层板 → 板件1、板件3');
  const fso = { conds: [{ field: 'L', op: 'ge', val: '1000' }, { field: 'grain', op: 'contains', val: '横' }], logic: 'or' };
  ok(T.filterPanels(fso, panels).length === 3, '多条件 OR：长≥1000 或 横纹 → 3 件');
}

/* ===== 3. renderFilterBar：值输入不重建筛选条（修焦点 bug） ===== */
console.log('=== 3. 值输入不重建筛选条（连续输入/中文输入法可用） ===');
(async () => {
  const box = w.document.createElement('div');
  w.document.body.appendChild(box);
  const fs = { conds: [{ field: 'name', op: 'contains', val: '' }], logic: 'and' };
  let changed = 0;
  T.renderFilterBar(box, fs, () => changed++);
  const inp = box.querySelector('input[data-fk="val"]');
  ok(!!inp, '筛选条渲染出值输入框');
  const before = box.querySelector('.pk-filter');
  inp.value = '竖';
  inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  inp.value = '竖隔';
  inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  const after = box.querySelector('.pk-filter');
  ok(before === after, '输入后筛选条 DOM 未重建（同一节点，焦点不丢）');
  ok(fs.conds[0].val === '竖隔', '连续两次输入值都进入筛选状态（' + fs.conds[0].val + '）');
  ok(changed === 2, 'onChange 回调触发 2 次（列表区实时过滤）');
  /* 字段切换仍会重建（需要换输入类型） */
  const sel = box.querySelector('select[data-fk="field"]');
  sel.value = 'L';
  sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  ok(fs.conds[0].op === 'ge' && fs.conds[0].val === '', '切到数字字段 L：运算符自动换 ≥、值清空');
  ok(box.querySelector('input[data-fk="val"]').getAttribute('placeholder') === '数字', '重建后输入框提示变「数字」');

  /* ===== 4. 编辑弹窗：左右同规格 + 筛选 ===== */
  console.log('=== 4. 编辑弹窗：全字段行 + 左右筛选 ===');
  T.resetEditFs();
  T.editBundleDialog(bundles[0]);
  const modal = w.document.querySelector('.pk-modal');
  ok(!!modal, '弹窗打开');
  ok(modal.innerHTML.indexOf('材质/颜色') >= 0 && modal.innerHTML.indexOf('柜体') >= 0, '行头含 条码/名称/柜体/材质颜色');
  ok(modal.innerHTML.indexOf('余2') >= 0 && modal.innerHTML.indexOf('×1') >= 0, '右侧余数（板件1 余2）与左侧数量 ×1 显示');
  const rowsR = modal.querySelectorAll('#pkEdListR .pk-editrow');
  ok(rowsR.length === 3, '右侧默认显示 3 件待打包（实际 ' + rowsR.length + '）');
  ok(rowsR[0].innerHTML.indexOf('1723') >= 0 && rowsR[0].innerHTML.indexOf('771') >= 0, '行内含 开料长/宽（1723/771 分列）');
  ok(rowsR[0].innerHTML.indexOf('>18<') >= 0, '行内含 厚 分列');
  /* 右侧筛选：名称包含「竖隔」→ 只剩 1 件 */
  T.editBundleDialog.fsR.conds = [{ field: 'name', op: 'contains', val: '竖隔' }];
  const boxR = modal.querySelector('#pkEdRf');
  T.renderFilterBar(boxR, T.editBundleDialog.fsR, () => { });
  /* 直接调 renderLists 等价的路径：重新打开弹窗（筛选状态保留在函数属性上） */
  T.editBundleDialog(bundles[0]);
  const modal2 = w.document.querySelector('.pk-modal');
  const rowsR2 = modal2.querySelectorAll('#pkEdListR .pk-editrow');
  ok(rowsR2.length === 1 && rowsR2[0].innerHTML.indexOf('竖隔板01') >= 0, '右侧筛选后只剩 1 件（名称含「竖隔」）');
  /* 左侧筛选：长 ≥1000 → 顶板01(2293) 命中 */
  T.editBundleDialog.fsL.conds = [{ field: 'L', op: 'ge', val: '1000' }];
  T.editBundleDialog(bundles[0]);
  const rowsL = w.document.querySelector('#pkEdListL .pk-editrow');
  ok(!!rowsL && rowsL.innerHTML.indexOf('顶板01') >= 0, '左侧筛选 长≥1000 → 捆内顶板01 显示');
  /* 加入/移出链接存在 */
  ok(!!w.document.querySelector('[data-aitem]') && !!w.document.querySelector('[data-ritem]'), '加入/移出链接就位');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
