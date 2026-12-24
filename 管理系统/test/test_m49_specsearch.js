/* ============================================================
 * test_m49_specsearch.js — M1-49 回归（用户 2026-12-17 确认）
 * ① 搜索定位新鲜度：挪产线/重排后再搜，必须按当前布局定位（不再吃旧缓存）
 * ② 规格库默认规格：defaultBoardsFor 材质匹配/通用/停用/未勾默认过滤 + 「重置默认」按钮
 * ③ 规格库弹窗「默认」勾选：PUT /api/specs/:id {isDefault} + 缓存同步
 * 用 jsdom 走真实 nesting-page.js 代码路径（fetch 全 mock，不碰服务器/数据库）
 * 运行：node test/test_m49_specsearch.js（需 jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } }

/* 云端项目：电子锯组 1 张板 1 件（A件 条码8001）+ 雕刻机组（空）；另有第二个电子锯组用于材质不匹配场景 */
const PROJ = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
  orderName: 'T1', filter: null, snapshots: [], routeWrites: [],
  groups: [
    { key: '18mm|混油多层板|电子锯', route: '电子锯', thickness: 18, material: '混油多层板',
      boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
      parts: [{ id: 'p1_8001', name: '测试件A', L: 900, W: 600, grain: '竖纹', qty: 1, material: '混油多层板', data: { route: '电子锯' } }],
      sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [], free: [],
        parts: [{ id: 'p1_8001', pid: 'p1_8001', name: '测试件A', L: 900, W: 600, w: 900, h: 600, x: 5, y: 5, grain: '竖纹' }] }] },
    { key: '18mm|混油多层板|雕刻机', route: '雕刻机', thickness: 18, material: '混油多层板',
      boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
      parts: [], sheets: [] },
    { key: '18mm|多层板|电子锯', route: '电子锯', thickness: 18, material: '多层板',
      boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], pending: [], removed: [], movedOut: [], unplaced: [],
      parts: [{ id: 'p2_8002', name: '测试件B', L: 800, W: 500, grain: '', qty: 1, material: '多层板', data: { route: '电子锯' } }],
      sheets: [{ L: 2440, W: 1220, label: '第1张', cut: false, locked: false, remnants: [], free: [],
        parts: [{ id: 'p2_8002', pid: 'p2_8002', name: '测试件B', L: 800, W: 500, w: 800, h: 500, x: 5, y: 5, grain: '' }] }] },
  ],
};

/* 规格库：覆盖 通用默认/材质匹配默认/材质不匹配/未勾默认/停用 五种情况 */
const SPECS = [
  { id: 1, name: '2440×1220', L: 2440, W: 1220, material: '', is_default: 1, enabled: 1 },
  { id: 2, name: '2600×1220', L: 2600, W: 1220, material: '混油多层板', is_default: 1, enabled: 1 },
  { id: 3, name: '2745×1220', L: 2745, W: 1220, material: '多层板', is_default: 1, enabled: 1 },
  { id: 4, name: '3050×1220', L: 3050, W: 1220, material: '混油多层板', is_default: 0, enabled: 1 },
  { id: 5, name: '2800×1220', L: 2800, W: 1220, material: '', is_default: 1, enabled: 0 },
];

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div><div id="fms-toast"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  const w = dom.window;
  for (const k of ['window', 'document', 'localStorage', 'HTMLElement', 'Event', 'KeyboardEvent', 'SVGElement', 'MouseEvent', 'Blob', 'URL', 'TextDecoder', 'TextEncoder']) global[k] = w[k];
  global.navigator = w.navigator;
  global.CSS = { escape: s => String(s) };
  global.confirm = () => true; global.prompt = () => null; w.confirm = global.confirm; w.prompt = global.prompt;
  w.HTMLElement.prototype.scrollIntoView = function () {};   /* jsdom 未实现 */
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/nesting.js'), 'utf8')))(w);
  global.Nesting = w.Nesting;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js')); w.XLSX = global.XLSX;
  w.__gbkEncode = t => new TextEncoder().encode(t);
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8')))(w);
  global.Importer = w.Importer;

  const puts = [];
  const toastText = () => (document.getElementById('fms-toast') || {}).textContent || '';
  function searchEnter(q) {
    const inp = document.getElementById('npSearch');
    inp.value = q;
    inp.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }
  global.fetch = async (p, o) => {
    p = String(p);
    if (p === '/api/orders/15') return { ok: true, json: async () => ({ order: { id: 15, order_no: 'T1', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/15/project' && (!o || o.method === 'GET')) return { ok: true, json: async () => ({ project: { json: PROJ, version: 1, saved_by: 't', saved_at: 'x' } }) };
    if (p === '/api/orders/15/status') return { ok: true, json: async () => ({}) };
    if (p === '/api/specs') return { ok: true, json: async () => ({ specs: SPECS }) };
    if (/^\/api\/specs\/\d+$/.test(p) && o && o.method === 'PUT') { puts.push({ id: p.split('/').pop(), body: o.body }); return { ok: true, json: async () => ({ spec: {} }) }; }
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/nesting-page.js'));
  await w.NestingPage.open(document.getElementById('main'), 15);
  await new Promise(r => setTimeout(r, 400));   /* 等 refreshSpecLibCache 完成 */

  /* ① 搜索新鲜度 */
  searchEnter('8001');
  let t = toastText();
  ok(t.indexOf('测试件A') >= 0 && t.indexOf('电子锯') >= 0 && t.indexOf('第1张') >= 0, '初次搜索定位：' + t.slice(0, 60));
  /* 模拟用户流程：选中 A 件 → 去向⇄雕刻机（真实 UI 路径） */
  const rect = [...document.querySelectorAll('.sh-part-rect')].find(r => r.getAttribute('data-id') === 'p1_8001');
  ok(!!rect, '找到 A 件的排版图矩形');
  rect.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await new Promise(r => setTimeout(r, 60));
  const pp = document.getElementById('ppRoute');
  ok(!!pp, '板件面板有「去向⇄」按钮');
  pp.click();
  await new Promise(r => setTimeout(r, 120));
  /* 挪产线后、未排版：件不在任何板上 → 搜索报没找到（正确语义） */
  searchEnter('8001');
  t = toastText();
  ok(t.indexOf('没找到') >= 0, '挪产线后未排版搜索 → 没找到（件不在任何板上）：' + t.slice(0, 50));
  /* 雕刻机组排版此组 → 件落到雕刻机组第1张 */
  const nestBtn = document.querySelector('button[data-act="nest"][data-key="18mm|混油多层板|雕刻机"]');
  ok(!!nestBtn, '雕刻机组卡片已渲染（有排版按钮）');
  nestBtn.click();
  await new Promise(r => setTimeout(r, 1200));
  searchEnter('8001');
  t = toastText();
  /* 全局板号：电子锯组第1张=第1张，雕刻机组第1张=全局第2张/共3张（与面板「第X张/共N张（本组第Y张）」口径一致） */
  /* M1-53c 产线分段编号：雕刻机组内板号按雕刻机口径（第1张/共1张），不再吃旧缓存 */
  ok(t.indexOf('雕刻机') >= 0 && t.indexOf('第1张/共1张') >= 0 && t.indexOf('电子锯') < 0, '重排后搜索定位到雕刻机组（分段口径第1张/共1张，不再吃旧缓存）：' + t.slice(0, 60));
  /* 连按回车跳下一个命中：1 个命中 → 循环回同一位置 */
  searchEnter('8001');
  t = toastText();
  ok(t.indexOf('1/1') >= 0 && t.indexOf('雕刻机') >= 0, '连按回车循环命中正常：' + t.slice(0, 50));

  /* ② 规格库默认规格 + 重置默认按钮 */
  const rstBtn = document.querySelector('button[data-act="specReset"][data-key="18mm|混油多层板|电子锯"]');
  ok(!!rstBtn, '组头有「重置默认」按钮');
  rstBtn.click();
  await new Promise(r => setTimeout(r, 80));
  const gMix = PROJ.groups[0];
  ok(gMix.boards.length === 2 && gMix.boards[0].L === 2440 && gMix.boards[1].L === 2600, '混油组重置后 = 通用默认2440 + 材质匹配2600（' + gMix.boards.map(b => b.label).join('、') + '）');
  ok(gMix.boards.every(b => b.specLibId && b.active && !b.oversizeOnly), '重置后的规格带 specLibId、启用、非常规仅超尺');
  const rstBtn2 = document.querySelector('button[data-act="specReset"][data-key="18mm|多层板|电子锯"]');
  rstBtn2.click();
  await new Promise(r => setTimeout(r, 80));
  const gB = PROJ.groups[2];
  ok(gB.boards.length === 2 && gB.boards[0].L === 2440 && gB.boards[1].L === 2745, '多层板组重置后 = 通用2440 + 材质匹配2745（材质不匹配的混油默认不混入）');
  /* 未勾默认/停用的规格不进池（3050 未勾默认、2800 停用）——由上面两条断言隐含覆盖 */

  /* ③ 规格库弹窗「默认」勾选 */
  const libBtn = document.querySelector('button[data-act="specLib"]');
  libBtn.click();
  await new Promise(r => setTimeout(r, 150));
  const cbs = [...document.querySelectorAll('#specLibBody [data-sldef]')];
  ok(cbs.length === SPECS.length, '规格库弹窗每条规格有「默认」勾选框（' + cbs.length + ' 条）');
  const cb4 = cbs.find(c => c.getAttribute('data-sldef') === '4');
  ok(cb4 && !cb4.checked, '3050 规格默认未勾（初始状态正确）');
  cb4.checked = true;
  cb4.dispatchEvent(new w.Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 120));
  const put4 = puts.find(u => u.id === '4');
  ok(!!put4 && put4.body.indexOf('"isDefault":true') >= 0, '勾选默认 → PUT /api/specs/4 isDefault:true');
  const cb1 = cbs.find(c => c.getAttribute('data-sldef') === '1');
  ok(cb1.checked, '2440 默认勾选状态正确回显');

  console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
setTimeout(() => { console.error('TIMEOUT 40s'); process.exit(2); }, 40000);
