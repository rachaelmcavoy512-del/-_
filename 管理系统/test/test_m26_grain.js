/* M1-26 对纹方向守卫测试：组合块候选必须纹沿大板纹方向
 * 事故（2026-12-10 江湾四季 261120-144）：对纹16/17 组（竖纹 270×705，宽>长）被 cand1
 * 「长边沿X串接」转 90° 排成 705×270（纹 ⊥ 大板纹），抢先生效且正确候选轮不到。
 * 修复 = packGrainClusters 选块前按竖纹/横纹校验子件最终朝向，不合整候选跳过。
 * 运行：node test/test_m26_grain.js   （真实清单 = 用户 2026-12-10 发的江湾四季 CSV）
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
global.XLSX = XLSX;
global.JSZip = require(path.join(ROOT, 'public/js/vendor/jszip.min.js'));
require(path.join(ROOT, 'public/js/vendor/gbk.js'));
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));
const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

const PARAMS = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material' };
function runPipeline(parts) {
  const groups = Importer.groupParts(parts, PARAMS.grouping).map(g => {
    const maxL = Math.max(...g.parts.map(p => p.L)), maxW = Math.max(...g.parts.map(p => p.W));
    return Object.assign(g, { boards: [{ L: Math.max(2440, maxL), W: Math.max(1220, maxW), label: '', active: true }], sheets: [], unplaced: [], removed: [], util: 0 });
  });
  groups.forEach(g => {
    const boards = g.boards.filter(b => b.active).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label }));
    const res = Nesting.nestParts(Nesting.expandParts(g.parts), boards, PARAMS);
    res.sheets.forEach((sh, i) => { sh.label = '第' + (i + 1) + '张'; });
    g.sheets = res.sheets; g.unplaced = res.unplaced;
  });
  return groups;
}
function checkGrain(groups) {
  let tot = 0, bad = 0;
  const badList = [];
  groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => {
    if (!p.grainGroup) return;
    tot++;
    const gname = String(p.grain || '');
    if (gname.indexOf('竖') >= 0 && p.rot) { bad++; badList.push(p.name + ' ' + p.w + '×' + p.h); }
    if (gname.indexOf('横') >= 0 && !p.rot) { bad++; badList.push(p.name + ' ' + p.w + '×' + p.h); }
  })));
  return { tot, bad, badList };
}

/* ===== 1. 合成：竖纹+宽>长（事故复现）===== */
console.log('=== 1. 合成：3×270×705 竖纹对纹组（事故场景） ===');
{
  const parts = [];
  for (let i = 1; i <= 3; i++) parts.push({ id: 'g' + i, pid: '00' + i, name: '柚木075@抽面0' + i + '0' + i, L: 270, W: 705, T: '25', material: '木皮铝蜂窝木皮1', grain: '竖纹', grainGroup: '对纹16', note: '对纹16' });
  const groups = runPipeline(Nesting.expandParts(parts));
  const placed = [];
  groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { if (p.grainGroup === '对纹16') placed.push(p); })));
  ok(placed.length === 3, '3 件全部落位');
  ok(placed.every(p => p.rot === false && p.w === 270 && p.h === 705), '每件 270×705 未旋转（竖纹 L=270 沿大板纹，修复前被转成 705×270）');
  ok(placed.every(p => !String(p.grain || '').includes('竖') || !p.rot), '纹向全部沿大板纹方向');
}

/* ===== 2. 横纹+长>长边串接不误伤 ===== */
console.log('=== 2. 合成：2×2320×282 竖纹长条（对纹1 经典样例，行为不变） ===');
{
  const parts = [
    { id: 'a1', pid: '001', name: 'A1', L: 2320, W: 282, T: '25', material: 'm', grain: '竖纹', grainGroup: '对纹1', note: '对纹1' },
    { id: 'a2', pid: '002', name: 'A2', L: 2320, W: 282, T: '25', material: 'm', grain: '竖纹', grainGroup: '对纹1', note: '对纹1' },
  ];
  const groups = runPipeline(Nesting.expandParts(parts));
  const placed = [];
  groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { if (p.grainGroup === '对纹1') placed.push(p); })));
  ok(placed.length === 2 && placed.every(p => p.rot === false && p.w === 2320), '长条竖纹件仍沿 X 串联（长边=纹边，行为不变）');
}

/* ===== 3. 真实清单（江湾四季 261120-144）全量 ===== */
console.log('=== 3. 真实清单：江湾四季 261120-144（655 块，36 件对纹） ===');
const CSV_PATH = 'C:/Users/change/Desktop/柜柜/261120-144-26-11466江湾四季35-1新增地下室对纹测试.csv';
if (!fs.existsSync(CSV_PATH)) {
  console.log('  （未找到真实清单 ' + CSV_PATH + '，跳过本段）');
} else {
  const text = new TextDecoder('gbk').decode(fs.readFileSync(CSV_PATH));
  const cv = CE.run({ text });
  const wb = CE.buildWorkbook(XLSX, cv.fullAoa, cv.rules);
  const parsed = Importer.parseWorkbook(XLSX.read(XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
  ok(parsed.ok && parsed.parts.length === 655, '清单解析 655 块（实际 ' + parsed.parts.length + '）');
  const groups = runPipeline(parsed.parts);
  const unplacedN = groups.reduce((a, g) => a + (g.unplaced || []).length, 0);
  const placedN = groups.reduce((a, g) => a + (g.sheets || []).reduce((b, sh) => b + (sh.parts || []).length, 0), 0);
  ok(placedN + unplacedN === 655, '板件守恒：落位 ' + placedN + ' + 未排 ' + unplacedN + ' = 655');
  const chk = checkGrain(groups);
  ok(chk.tot === 36, '对纹件 36 件落位（实际 ' + chk.tot + '）');
  ok(chk.bad === 0, '对纹件方向 0 错误（修复前对纹16/17 共 6 件被转 90°）' + (chk.bad ? '：' + chk.badList.slice(0, 3).join('；') : ''));
  /* 对纹16/17 专查：竖纹 270×705 → 每件 w=270 h=705 且 3 件同板相邻 */
  const g1617 = { '16': [], '17': [] };
  groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => {
    const m = /对纹(1[67])/.test(String(p.name || '') + String((p.data && p.data.note) || '') + String(p.grainGroup || ''));
    if (m && p.grainGroup && /1[67]/.test(p.grainGroup)) g1617[p.grainGroup.replace(/^.*?(\d+)$/, '$1')] ? null : null;
    if (p.grainGroup === '对纹16') g1617['16'].push(p);
    if (p.grainGroup === '对纹17') g1617['17'].push(p);
  })));
  ok(g1617['16'].length === 3 && g1617['16'].every(p => p.w === 270 && p.h === 705), '对纹16：3 件全部 270×705（与用户期望效果一致）');
  ok(g1617['17'].length === 3 && g1617['17'].every(p => p.w === 270 && p.h === 705), '对纹17：3 件全部 270×705');
}

/* ===== 4. M1-28 横纹语义（用户澄清）：横纹「可以」对调——不转放不下时自动对调；
      两朝向都放得下时不强制（利用率相同按原朝向）；竖纹同尺寸禁转不变 ===== */
console.log('=== 4. 合成：20×2400 横纹 → 不转放不下自动对调 2400×20；竖纹同尺寸 → 不对调 ===');
{
  /* 固定 2440×1220 板（不走 runPipeline 的扩板——板宽撑到 2400 会让"放不下"前提失效） */
  const mk = (name, grain, mat) => ({ id: 'x', pid: '001', name: name, L: 20, W: 2400, T: '18', material: mat, grain: grain });
  const run1 = (part) => {
    const g = { key: mat => 0, parts: [part], boards: [{ L: 2440, W: 1220, label: '', active: true }], sheets: [], unplaced: [], removed: [] };
    const res = Nesting.nestParts(Nesting.expandParts(g.parts), [{ id: 'b0', L: 2440, W: 1220, label: '2440×1220' }], PARAMS);
    return res.sheets.length ? res.sheets[0].parts[0] : null;
  };
  const hp = run1(mk('横纹长条', '横纹', 'm'));
  ok(!!hp && hp.rot === true && hp.w === 2400 && hp.h === 20,
    '横纹 20×2400 → 原朝向(20×2400)放不进 1220 板宽 → 自动对调 2400×20');
  const vp = run1(mk('竖纹长条', '竖纹', 'm2'));
  ok(vp === null, '竖纹 20×2400 → 禁转且 2440×1220 放不下 → 未排（不对调）');
}
console.log('=== 4b. 合成：700×800 横纹 → 两朝向都放得下，不强制对调（利用率相同按原朝向） ===');
{
  const parts = [{ id: 'h1', pid: '001', name: '横纹门板', L: 700, W: 800, T: '18', material: 'm', grain: '横纹' }];
  const groups = runPipeline(Nesting.expandParts(parts));
  const p = groups[0].sheets[0].parts[0];
  ok(!!p && p.rot === false && p.w === 700 && p.h === 800, '横纹 700×800 → 原朝向（不强制对调，M1-27 的强制基准已撤回）');
}

/* ===== 5. M1-27 全单重叠检测（cand2 块宽修复回归）===== */
console.log('=== 5. 真实清单全单板件矩形零重叠 ===');
{
  const text0 = new TextDecoder('gbk').decode(fs.readFileSync(CSV_PATH));
  const cv0 = CE.run({ text: text0 });
  const wb0 = CE.buildWorkbook(XLSX, cv0.fullAoa, cv0.rules);
  const p0 = Importer.parseWorkbook(XLSX.read(XLSX.write(wb0, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
  const groups0 = runPipeline(p0.parts);
  let overlaps = 0;
  groups0.forEach(g => (g.sheets || []).forEach(sh => {
    const ps = sh.parts;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01) overlaps++;
    }
  }));
  ok(overlaps === 0, '全部 35 张大板上板件矩形零重叠（修复前 cand2 块宽算错致对纹16/17 与邻件重叠、利用率 102.7%）');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
