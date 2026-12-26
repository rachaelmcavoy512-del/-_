/* ============================================================
 * test_m73_paramsmemory.js — M1-73 开料参数跨订单记忆（2026-12-26）
 * 「保存并重新排版」时整套参数存本机；新订单/老项目缺字段默认用上次保存的；
 * 云端项目自带 params 优先；满板优先不再特殊默认关（跟随上次保存的值）。
 * 运行：node test/test_m73_paramsmemory.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');
const LS_KEY = 'fms_np_params_v1';

/* 最小可用项目（有 groups 才走云端恢复分支）；opts.noParams=不带 params 键模拟老项目 */
function mkProj(opts) {
  const proj = {
    orderName: 'M1-73参数记忆测试',
    groups: [{
      key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
      parts: [], boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
      sheets: [], unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
    }],
    openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [],
    filter: null, search: null, groupFilter: '',
  };
  if (!opts || !opts.noParams) proj.params = Object.assign({
    kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5,
  }, (opts && opts.params) || {});
  return proj;
}

async function boot(opts) {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.CSS = { escape: s => String(s) };
  global.confirm = () => true;
  dom.window.confirm = () => true;
  document.elementsFromPoint = () => [];
  const svgProto = dom.window.SVGElement.prototype;
  svgProto.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: 596, bottom: 300, width: 596, height: 300, x: 0, y: 0 };
  };
  if (opts.lsParams) dom.window.localStorage.setItem(LS_KEY, JSON.stringify(opts.lsParams));
  const proj = mkProj(opts);
  global.fetch = async (p, o) => {
    if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: 'T-73', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/99/project' && o && o.method === 'PUT') return { ok: true, json: async () => ({ ok: true, version: 2 }) };
    if (p === '/api/orders/99/project') return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 't', saved_at: 'x' } }) };
    return { ok: true, json: async () => ({}) };
  };
  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;   /* M1-73：nesting-page 裸引用 Importer 在 CJS 解析到 global（此前缺失，恢复分支静默抛异常被 catch 吞） */
  const npPath = require.resolve(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  delete require.cache[npPath];
  global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  await dom.window.NestingPage.open(document.getElementById('main'), 99);
  await new Promise(r => setTimeout(r, 200));
  return dom;
}
/* 打开参数弹窗并返回关键控件 */
function openParamModal() {
  document.getElementById('npBtnParams').click();
  return {
    kerf: document.getElementById('pKerf'),
    lockFill: document.getElementById('pLockFill'),
    fillFull: document.getElementById('pFillFull'),
    ok: document.getElementById('pOk'),
  };
}

async function main() {
  /* ===== ① 出厂默认（无记忆无项目 params）：满板优先不勾，但保存后即记住 ===== */
  console.log('1. 保存动作写入本机记忆');
  let dom = await boot({ noParams: true });
  let ui = openParamModal();
  ok(ui.fillFull.checked === false, '① 前置：无记忆时满板优先默认不勾（出厂行为）');
  ui.fillFull.checked = true;
  ui.lockFill.checked = true;
  ui.kerf.value = '5.5';
  ui.ok.click();
  await new Promise(r => setTimeout(r, 50));
  const saved = JSON.parse(dom.window.localStorage.getItem(LS_KEY) || 'null');
  ok(saved && saved.fillFull === true && saved.lockFill === true && saved.kerf === 5.5, '① pOk 后本机记忆写入 fillFull/lockFill/kerf（实际: ' + JSON.stringify({ fillFull: saved && saved.fillFull, lockFill: saved && saved.lockFill, kerf: saved && saved.kerf }) + '）');
  ok(saved && saved.sheetGrain === 'long' && saved.grouping === 'material', '① 记忆为整套参数（sheetGrain/grouping 一并保存）');

  /* ===== ② 新订单场景：无项目 params → 用本机记忆 ===== */
  console.log('2. 新订单（无云端 params）默认=上次保存的参数');
  dom = await boot({ noParams: true, lsParams: { kerf: 5.5, fillFull: true, lockFill: true } });
  ui = openParamModal();
  ok(ui.fillFull.checked === true, '② 新订单满板优先=记忆值（勾选，不再默认关）');
  ok(ui.lockFill.checked === true, '② 新订单锁定板补排=记忆值（勾选）');
  ok(parseFloat(ui.kerf.value) === 5.5, '② 新订单锯缝=记忆值 5.5（实际: ' + ui.kerf.value + '）');

  /* ===== ③ 云端项目自带 params → 项目优先于本机记忆 ===== */
  console.log('3. 云端项目自带 params 优先（换电脑打开同一订单一致）');
  dom = await boot({ params: { kerf: 3.3, fillFull: false, lockFill: false }, lsParams: { kerf: 5.5, fillFull: true } });
  ui = openParamModal();
  ok(ui.fillFull.checked === false, '③ 项目 fillFull=false 覆盖本机记忆 true（不勾）');
  ok(parseFloat(ui.kerf.value) === 3.3, '③ 项目 kerf=3.3 覆盖本机记忆 5.5（实际: ' + ui.kerf.value + '）');

  /* ===== ④ 老项目 params 缺字段 → 本机记忆补齐 ===== */
  console.log('4. 老项目 params 缺 fillFull/lockFill 字段 → 本机记忆补齐');
  dom = await boot({ params: { kerf: 3.3 }, lsParams: { kerf: 5.5, fillFull: true, lockFill: true } });
  ui = openParamModal();
  ok(ui.fillFull.checked === true && ui.lockFill.checked === true, '④ 缺失字段用本机记忆补齐（勾选）');
  ok(parseFloat(ui.kerf.value) === 3.3, '④ 项目已有字段仍用项目值 kerf=3.3（实际: ' + ui.kerf.value + '）');

  /* ===== ⑤ 文案：满板优先不再标「默认关」 ===== */
  console.log('5. 界面文案');
  const html = document.body.innerHTML;
  ok(html.indexOf('M1-62 试验功能，默认关') < 0, '⑤ 满板优先 label 不再含「默认关」');
  ok(html.indexOf('跟随上次保存的设置') >= 0, '⑤ label 标注「跟随上次保存的设置」');

  console.log('\n========== M1-73 结果: ' + pass.length + ' 通过, ' + fail.length + ' 失败 ==========');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('测试异常:', e); process.exit(1); });
