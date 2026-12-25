/* ============================================================
 * test_m68_sheetsort.js — 同组大板按规格从小到大聚拢（锁定板也参与排序，板内布局不变）
 * 运行：node test/test_m68_sheetsort.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const mkPart = i => ({ id: 'T68_' + i, pid: 'T68_' + i, name: '板件' + i, L: 400, W: 300, T: 18,
  material: '测试材质', color: '', grain: '', grainGroup: '', data: {} });
const onSheet = (p, x, y) => Object.assign({}, p, { x, y, w: p.L, h: p.W, rot: false, locked: true, ulock: true });
const mkSheet = (L, W, idx, extra) => Object.assign({
  L, W, label: '第' + idx + '张', locked: true, cut: false, grainDir: 'long', sheetTag: '',
  parts: [onSheet(mkPart(idx), 5 * idx, 5 * idx)], free: [], remnants: [], util: 0.2, usedArea: 120000, waste: 0,
}, extra || {});

/* 交错规格：2745 → 2440 → 2800 → 2440 → 2745；第 1 张锁定板带已开料/短纹向/手填对纹组 */
const sheets = [
  mkSheet(2745, 1220, 1, { cut: true, grainDir: 'short', sheetTag: '锁A' }),
  mkSheet(2440, 1220, 2),
  mkSheet(2800, 1220, 3, { cut: true }),
  mkSheet(2440, 1220, 4),
  mkSheet(2745, 1220, 5),
];
const proj = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
  orderName: 'M1-68规格聚拢测试',
  groups: [{
    key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
    parts: sheets.map(s => s.parts[0]),
    boards: [{ L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: false },
      { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
      { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: false }],
    sheets: sheets, unplaced: [], removed: [], movedOut: [], pending: [], util: 0.2, grainNotes: [],
  }],
  openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [], filter: null, search: null, groupFilter: '',
};

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.CSS = { escape: s => String(s) };
  global.confirm = () => true; dom.window.confirm = () => true;
  document.elementsFromPoint = () => [];
  dom.window.SVGElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 596, bottom: 300, width: 596, height: 300, x: 0, y: 0 });
  let saved = null;
  global.fetch = async (p, opts) => {
    if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: 'T-68', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/99/project' && opts && opts.method === 'PUT') {
      saved = JSON.parse(JSON.parse(opts.body).json);
      return { ok: true, json: async () => ({ ok: true, version: 2 }) };
    }
    if (p === '/api/orders/99/project') return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 't', saved_at: 'x' } }) };
    return { ok: true, json: async () => ({}) };
  };
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8')))(dom.window);
  const npPath = require.resolve(path.join(ROOT, 'public/js/nesting-page.js'));
  delete require.cache[npPath];
  global.Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(npPath);
  await dom.window.NestingPage.open(document.getElementById('main'), 99);
  await new Promise(r => setTimeout(r, 150));
  document.getElementById('npBtnNestAll').click();
  await new Promise(r => setTimeout(r, 100));
  document.getElementById('npBtnSave').click();   // 立即保存到云端（不等 1200ms 防抖）
  await new Promise(r => setTimeout(r, 100));

  ok(!!saved, '一键排版全部后保存到云端项目');
  const gs = saved.groups[0].sheets;
  const specs = gs.map(s => s.L + '×' + s.W);
  ok(specs.join(',') === '2440×1220,2440×1220,2745×1220,2745×1220,2800×1220',
    '同组大板按规格从小到大聚拢（实际：' + specs.join(' → ') + '）');
  ok(gs.every((s, i) => i === 0 || s.L * s.W >= gs[i - 1].L * s.W), '面积升序不回退');
  ok(gs.map(s => s.label).join(',') === '第1张,第2张,第3张,第4张,第5张', '大板编号按新顺序重排');
  const lockA = gs.find(s => s.sheetTag === '锁A');
  ok(!!lockA && lockA.L === 2745 && lockA.W === 1220 && lockA.cut === true && lockA.grainDir === 'short',
    '锁定板不再强制最前，但已开料/纹向/手填对纹组等属性完整保留');
  ok(lockA && lockA.parts[0].x === 5 && lockA.parts[0].y === 5 && lockA.parts[0].id === 'T68_1',
    '锁定板内小板件坐标与身份不变（板内布局冻结）');
  const cutCount = gs.filter(s => s.cut).length;
  ok(cutCount === 2, '已开料勾选跟着板走、数量守恒（2 张）');
  ok(gs.reduce((n, s) => n + s.parts.length, 0) === 5, '板件守恒（5 件）');

  /* SAW 顺序同源：sawexport 按 g.sheets 遍历，故 SAW 大板顺序 = 界面顺序 */
  global.state = { orderName: 'T-68' };
  const SawExport = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
  const saw = SawExport.buildSawText(saved.groups, { batchName: 'T-68', kerf: 4.5, trim: 5 });
  const patIdx = saw.indexOf('PTN2,1,'), patIdx2 = saw.indexOf('PTN2,2,');
  ok(patIdx >= 0 && patIdx2 > patIdx, 'SAW 图案段按同一 g.sheets 顺序输出（排版图与电子锯导入顺序一致）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
