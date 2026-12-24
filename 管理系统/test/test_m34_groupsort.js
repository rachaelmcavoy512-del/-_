/* M1-34 大板种类排序：同厚度内 混油→木皮→免漆→其它；SAW 段顺序与左栏清单一致（用户 2026-12-11） */
'use strict';
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

global.XLSX = require('../public/js/vendor/xlsx.full.min.js');
global.JSZip = require('../public/js/vendor/jszip.min.js');
require('../public/js/vendor/gbk.js');
const { Importer } = require('../public/js/lib/importer.js');
const Nesting = require('../public/js/lib/nesting.js');
const SawExport = require('../public/js/lib/sawexport.js');
const path = require('path');
const fs = require('fs');

function part(id, T, material) {
  return { id, pid: id, name: id, L: 600, W: 400, T: String(T), material, grain: '', data: {} };
}

/* ===== 1. groupParts 排序规则 ===== */
console.log('=== 1. 材质优先（用户 2026-12-11 更正）：混油全部在前（内部按厚度↑）→ 木皮 → 免漆 → 其它 ===');
{
  const parts = [
    part('a1', 18, '木皮多层板'), part('a2', 18, '混油多层板'), part('a3', 18, '免漆板'), part('a4', 18, 'PVC'),
    part('b1', 5, '免漆板'), part('b2', 5, '混油多层板'),
    part('c1', 25, '木皮实木芯'), part('c2', 25, '混油实木芯'), part('c3', 25, '双面木皮多层板'),
  ];
  const gs = Importer.groupParts(parts, 'material');
  const keys = gs.map(g => g.thickness + '|' + g.material);
  /* 混油类（含混油实木芯）全部在前，内部厚度升序：5 → 18 → 25 */
  ok(keys[0] === '5|混油多层板' && keys[1] === '18|混油多层板' && keys[2] === '25|混油实木芯',
    '混油类全部最前（5→18→25mm 厚度升序；混油实木芯按含「混油」归类）');
  /* 木皮类：12?（无）→18 →25（双面木皮、木皮多层板、木皮实木芯 按厚度同名排序） */
  ok(keys[3] === '18|木皮多层板' && keys[4] === '25|双面木皮多层板' && keys[5] === '25|木皮实木芯',
    '木皮类其次（18→25mm；双面木皮多层板按含「木皮」归类）');
  ok(keys[6] === '5|免漆板' && keys[7] === '18|免漆板', '免漆类再次（5→18mm）');
  ok(keys[8] === '18|PVC', '其它材质（PVC）最后');
  ok(gs.every(g => g.parts.length), '各组板件数守恒（共 ' + gs.reduce((a, g) => a + g.parts.length, 0) + ' = 9）');
}

/* ===== 2. sortGroups：老项目乱序数组就地重排 ===== */
console.log('=== 2. sortGroups：云端项目/项目文件的既有顺序也能重排一致 ===');
{
  const parts = [
    part('a1', 18, '免漆板'), part('a2', 12, '混油多层板'), part('a3', 12, '木皮多层板'), part('a4', 15, '免漆板'),
  ];
  const ref = Importer.groupParts(parts, 'material');
  const shuffled = ref.slice().reverse();   // 模拟老项目里保存的乱序
  Importer.sortGroups(shuffled);
  ok(ref.map(g => g.key).join('|') === shuffled.map(g => g.key).join('|'), '乱序数组重排后与全新导入完全一致');
  ok(shuffled[0].material === '混油多层板' && shuffled[1].material === '木皮多层板' && shuffled[2].material === '免漆板',
    '重排后 混油12mm 最前 → 木皮12mm → 免漆15/18mm（材质优先于厚度）');
  /* 材质为空/未指定不崩溃 */
  Importer.sortGroups([{ thickness: '18', material: '' }, { thickness: '9', material: null }]);
  ok(true, '材质为空/null 不崩溃');
}

/* ===== 3. SAW MAT 段顺序 = 分组顺序（子序列校验，真实口径排版） ===== */
console.log('=== 3. SAW 大板段顺序与左栏清单一致 ===');
{
  const parts = [
    part('m1', 18, '混油多层板'), part('m1b', 18, '混油多层板'),
    part('w1', 18, '木皮多层板'),
    part('f1', 18, '免漆板'), part('f2', 18, '免漆板'),
  ];
  const groups = Importer.groupParts(parts, 'material').map(g => Object.assign(g, {
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
    sheets: [], unplaced: [], removed: [], movedOut: [], util: 0,
  }));
  const P = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: false, sheetGrain: 'long', trim: 0 };
  groups.forEach(g => {
    g.sheets = Nesting.nestParts(Nesting.expandParts(g.parts), [{ id: 'b0', L: 2440, W: 1220, label: '' }], P).sheets;
  });
  const t = SawExport.buildSawText(groups, { batchName: 'T', kerf: 4.5, trim: 0, fileName: 'T.SAW' });
  const mats = [];
  t.split('\r\n').forEach(l => { if (/^MAT2?,/.test(l)) { const f = l.split(','); if (f[1]) mats.push(f[1]); } });
  const want = groups.map(g => g.thickness + 'mm' + g.material);
  let wi = 0;
  for (const m of mats) { if (wi < want.length && m.indexOf(want[wi]) >= 0) wi++; }
  ok(wi === want.length, 'SAW ' + mats.length + ' 段中按 混油→木皮→免漆 相对顺序出现（匹配 ' + wi + '/' + want.length + '）');
}

/* ===== 4. 真实清单（保利印江南）：左栏顺序与 SAW 顺序全链一致 ===== */
console.log('=== 4. 真实清单 261207-209：22 组全链顺序一致 ===');
{
  const CSV = 'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv';
  if (fs.existsSync(CSV)) {
    const CE = require('../public/js/lib/convert-engine.js').ConvertEngine;
    const text = new TextDecoder('gbk').decode(fs.readFileSync(CSV));
    const cv = CE.run({ text });
    const wb = CE.buildWorkbook(global.XLSX, cv.fullAoa, cv.rules);
    const parsed = Importer.parseWorkbook(global.XLSX.read(global.XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
    const groups = Importer.groupParts(parsed.parts, 'material');
    const P = { kerf: 4, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 };
    groups.forEach(g => {
      const fix = Nesting.ensureOversizeSpec(g.boards || [{ L: 2440, W: 1220, label: '2440×1220', active: true }], Nesting.expandParts(g.parts), 5);
      g.boards = fix.boards; g.sheets = []; g.unplaced = []; g.removed = []; g.movedOut = [];
      const boards = g.boards.filter(b => b.active !== false).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label, oversizeOnly: b.oversizeOnly }));
      g.sheets = Nesting.nestParts(Nesting.expandParts(g.parts), boards, P).sheets;
    });
    /* 全局材质优先级单调不减；同材质内厚度升序（用户 2026-12-11 更正规则） */
    function rank(m) { const s = String(m || ''); return s.indexOf('混油') >= 0 ? 0 : s.indexOf('木皮') >= 0 ? 1 : s.indexOf('免漆') >= 0 ? 2 : 3; }
    let rankOk = true, thickOk = true;
    for (let i = 1; i < groups.length; i++) {
      const ra = rank(groups[i - 1].material), rb = rank(groups[i].material);
      if (rb < ra) rankOk = false;
      if (rb === ra && +groups[i].thickness < +groups[i - 1].thickness) thickOk = false;
    }
    ok(rankOk, '真实清单 22 组：混油类全部在前 → 木皮 → 免漆 → 其它（材质全局优先）');
    ok(thickOk, '同一材质大类内部厚度升序');
    /* SAW 子序列 */
    const t = SawExport.buildSawText(groups, { batchName: 'R', kerf: 4, trim: 5, fileName: 'R.SAW' });
    const mats = [];
    t.split('\r\n').forEach(l => { if (/^MAT2?,/.test(l)) { const f = l.split(','); if (f[1]) mats.push(f[1]); } });
    const want = groups.map(g => g.thickness + 'mm' + g.material);
    let wi = 0;
    for (const m of mats) { if (wi < want.length && m.indexOf(want[wi]) >= 0) wi++; }
    ok(wi === want.length, 'SAW ' + mats.length + ' 段与左栏 ' + want.length + ' 组顺序完全一致');
    /* 板件守恒 */
    const tot = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + p.qty, 0), 0);
    const placed = groups.reduce((a, g) => a + g.sheets.reduce((x, sh) => x + sh.parts.length, 0), 0);
    ok(tot === placed, '排版板件守恒 ' + placed + '/' + tot);
  } else {
    console.log('  （真实清单文件不在桌面，跳过用例 4）');
  }
}

/* ===== 5. M1-53c 木皮种类聚拢（用户 2026-12-24 定）：材质含「木皮N」→ 种类聚拢，种类内厚度↑ ===== */
console.log('=== 5. 木皮种类聚拢：木皮1 全部挨着 → 木皮2 → …；无编号木皮最后；其它类不动 ===');
{
  const mk = (thk, mat, route) => ({ key: thk + 'mm|' + mat + '|' + (route || '电子锯'), thickness: thk, material: mat, route: route || '电子锯', sheets: [{ label: '第1张' }], parts: [] });
  const gs = [
    mk(18, '木皮铝蜂窝木皮2'), mk(18, '双面木皮多层板木皮1'), mk(22, '木皮铝蜂窝木皮1'),
    mk(60, '木皮实木芯木皮1'), mk(18, '木皮多层板木皮1'), mk(5, '混油多层板'), mk(18, '免漆板'),
    mk(18, '双面木皮欧松板'),
  ];
  Importer.sortGroups(gs);
  const mats = gs.map(g => g.thickness + '|' + g.material);
  ok(mats[0] === '5|混油多层板', '混油仍最前（不受木皮聚拢影响）');
  ok(mats[1] === '18|双面木皮多层板木皮1' && mats[2] === '18|木皮多层板木皮1' && mats[3] === '22|木皮铝蜂窝木皮1' && mats[4] === '60|木皮实木芯木皮1',
    '木皮1 全部聚拢（种类内厚度↑：18→18→22→60，真实订单 261223-267 组名验证）');
  ok(mats[5] === '18|木皮铝蜂窝木皮2', '木皮2 排在木皮1 之后（种类号升序，同木皮不再被隔开）');
  ok(mats[6] === '18|双面木皮欧松板', '无编号木皮排所有编号木皮之后');
  ok(mats[7] === '18|免漆板', '免漆类位置不变（排在木皮后——原规则 rank 序）');
  ok(gs.every(g => g.sheets.length === 1), '排序只动组序，组内容不丢（8 组板都在）');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
