/**
 * test_m38_saworder.js — M1-38 锯台序归一回归
 *
 * 背景：锯台导入 SAW 后会自行重排行带内板件顺序（V1~V3 三轮锯台实测定案）：
 *   深度最大（=带内最大 h）的板件垫底到带尾（其间按长度降序），
 *   其余板件按长度降序、同长并列按高度升序；该序是锯台的「不动点」
 *   （喂它这个序它不再重排）。树内声明的任何其它顺序一律被无视。
 * 修复：引擎在组合块拆回后按此规则归一每条行带（normalizeSawOrder），系统排版图=锯台样图。
 *
 * 本测试验证：
 *  1. 归一规则本身（合成用例，逐条对照 V3 锯台实测输出）
 *  2. 安全护栏（跨度护栏 / 碰撞护栏保护自由区补排件）
 *  3. 幂等性（归一后再归一零变化）
 *  4. 真实清单（宁海朱总 261128-178）：全量排版后每条行带都是锯台序、
 *     SAW 树序=排版序、板件守恒、零重叠、行带纯度
 */
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
global.JSZip = require(path.join(ROOT, 'public/js/vendor/jszip.min.js'));
require(path.join(ROOT, 'public/js/vendor/gbk.js'));
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));
const SawExport = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

/* ===== 1. 归一规则单元用例 ===== */
console.log('=== 1. 归一规则（对照 V3 锯台实测输出） ===');

function mkSheet(dims, kerf) {
  let x = 5;
  return { L: 2440, W: 1220,
    parts: dims.map(d => { const p = { id: 'p' + x, x: x, y: 5, w: d[0], h: d[1] }; x += d[0] + kerf; return p; }) };
}
function xOrder(sh) { return sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).map(p => p.w + 'x' + p.h).join(' , '); }

// 1a. 15 件混高带（V3 作业A 实测：系统序输入 → 锯台输出即此序；归一后应相同）
{
  const kerf = 4.5;
  const dims = [[148,1065],[138,1065],[170,819],[164,837],[124,1023],[138,847],[144,807],[138,837],[108,1019],[114,843],[114,807],[98,847],[98,819],[60,1019],[55,1023]];
  const sh = mkSheet(dims, kerf);
  Nesting.normalizeSawOrder(sh, kerf, { trim: 5 });
  const expect = '170x819 , 164x837 , 144x807 , 138x847 , 138x837 , 124x1023 , 114x843 , 114x807 , 108x1019 , 98x847 , 98x819 , 60x1019 , 55x1023 , 148x1065 , 138x1065';
  ok(xOrder(sh) === expect, '15件混高带归一=V3锯台输出（深最大垫底/长降/同长高降）');
}
// 1b. 同高带强制长度降序（V2 作业4 实测：输入 138,148 → 输出 148,138）
{
  const sh = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 138, h: 1065 }, { id: 'b', x: 147.5, y: 5, w: 148, h: 1065 } ] };
  Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  ok(sh.parts.map(p => p.w).join(',') === '148,138', '同高带归一=长度降序（V2作业4）');
}
// 1c. 两条行带独立归一（V3 作业C 实测）
{
  const sh = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 5, y: 5, w: 350, h: 800 }, { id: 'b', x: 359.5, y: 5, w: 400, h: 800 },
    { id: 'c', x: 5, y: 809.5, w: 260, h: 400 }, { id: 'd', x: 269.5, y: 809.5, w: 300, h: 400 },
  ] };
  Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  ok(xOrder(sh) === '400x800 , 350x800 , 300x400 , 260x400', '两条行带各自归一、互不干扰（V3作业C）');
}
// 1d. 幂等性：归一后再归一零变化
{
  const kerf = 4.5;
  const dims = [[148,1065],[138,1065],[170,819],[164,837],[124,1023],[138,847],[144,807],[138,837],[108,1019],[114,843],[114,807],[98,847],[98,819],[60,1019],[55,1023]];
  const sh = mkSheet(dims, kerf);
  Nesting.normalizeSawOrder(sh, kerf, { trim: 5 });
  const before = sh.parts.map(p => p.x + '@' + p.y).join(',');
  const n2 = Nesting.normalizeSawOrder(sh, kerf, { trim: 5 });
  ok(n2 === 0 && before === sh.parts.map(p => p.x + '@' + p.y).join(','), '幂等：已归一的带再归一零变化');
}
// 1e. 口袋补排件（带下异形布局）：重建式归一把它压平成整行——这正是锯台还原的真实结果
//     （锯台不懂口袋，行带紧凑堆叠；旧版"整组跳过"语义已被 M1-38 重建式归一取代）
{
  const sh = { L: 2440, W: 1220, parts: [
    { id: 's1', x: 5, y: 5, w: 300, h: 400 },           // 短件1（下方口袋件与其过近）
    { id: 't1', x: 309, y: 5, w: 600, h: 800 },         // 高件
    { id: 's2', x: 913.5, y: 5, w: 300, h: 400 },       // 短件2
    { id: 'f1', x: 5, y: 404.5, w: 300, h: 395 },       // 口袋补排件
  ] };
  const n = Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  ok(sh.parts.length === 4, '重建不丢板件');
  // 行带1 = s1/t1/s2（y=5，h=800 为带高）锯台序：t1(600) → s1(300) → s2(300)；行带2 = f1 紧凑堆叠 y=809.5
  const row1 = sh.parts.filter(p => p.y === 5).sort((a, b) => a.x - b.x).map(p => p.w).join(',');
  const f1 = sh.parts.find(p => p.id === 'f1');
  ok(row1 === '300,300,600', '口袋件所在板重建：行带1 = 长降锯台序，最深的 600 垫底到带尾（得到 ' + row1 + '）');
  ok(f1.y === 809.5 && f1.x === 5, '口袋件压平成整行：y=' + f1.y + '（800+锯缝4.5 后紧贴堆叠），x 从左缘起');
  ok(n > 0 && Nesting.sawOrderMismatch(sh, 4.5) === 0, '重建后 mismatch 清零（显示=锯台还原结果）');
}
// 1e2. 右边界护栏：重摆越出可用区右缘时跳过
{
  const sh = { L: 1000, W: 1220, parts: [
    { id: 'a', x: 5, y: 5, w: 700, h: 300 }, { id: 'b', x: 709.5, y: 5, w: 286, h: 300 },
  ] };
  Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  ok(sh.parts[0].w === 700 && sh.parts[0].x === 5, '右边界护栏：可用区放不下重摆结果时跳过');
}
// 1e3. 无缝手动板（2026-12-14 作业16 事故场景）：对纹3 四件无缝紧贴、右侧有大量空间
//      → 归一必须允许插入锯缝并向右扩（原跨度护栏过保守导致归一永远失效的 bug）
{
  const sh = { L: 3440, W: 1220, parts: [
    { id: 'a', x: 0, y: 0, w: 595, h: 396 }, { id: 'b', x: 595, y: 0, w: 496, h: 396 },
    { id: 'c', x: 791, y: 0, w: 196, h: 396 }, { id: 'd', x: 1287, y: 0, w: 856, h: 396 },
  ] };
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 1, '无缝手动板检出不一致（595,496,196,856 非长降）');
  const n = Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  const got = xOrder(sh);
  ok(n === 1 && got === '856x396 , 595x396 , 496x396 , 196x396', '无缝手动板归一：插入锯缝向右扩成锯台序（作业16场景）');
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 0, '归一后 mismatch 清零（角标可消失）');
}
// 1e4. 上下行带 0 缝紧贴（2026-12-14 作业16 二次事故）：y 方向归一不改坐标，
//      紧贴不能算碰撞——上带重排必须成功（原 y 向锯缝余量护栏过严的 bug）
{
  const sh = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 0, y: 5, w: 595, h: 396 }, { id: 'b', x: 657, y: 5, w: 196, h: 396 }, { id: 'c', x: 906, y: 5, w: 496, h: 396 },
    { id: 'd', x: 0, y: 401, w: 261, h: 676 }, { id: 'e', x: 261, y: 401, w: 261, h: 676 },
  ] };
  const n = Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  const top = sh.parts.filter(p => p.y === 5).sort((a, b) => a.x - b.x).map(p => p.w).join(',');
  ok(n >= 1 && top === '595,496,196', '0 缝紧贴带归一成功：上带 595,196,496 → 595,496,196（期望 ' + top + '）');
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 0, '0 缝紧贴板归一后 mismatch 清零');
}
// 1e5. 二维交错布局（作业16 真实终态）：y=0 带重排会压到 y=5 带板件 → 该带护栏跳过，
//      mismatch 保留 1（角标必须亮——锯台行堆叠还原不出此布局）
{
  const sh = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 644, y: 0, w: 196, h: 396 }, { id: 'b', x: 1385, y: 0, w: 856, h: 396 },
    { id: 'c', x: 0, y: 5, w: 595, h: 396 }, { id: 'd', x: 840, y: 5, w: 496, h: 396 },
    { id: 'e', x: 0, y: 401, w: 261, h: 676 }, { id: 'f', x: 261, y: 401, w: 261, h: 676 },
    { id: 'g', x: 522, y: 401, w: 261, h: 676 }, { id: 'h', x: 783, y: 401, w: 261, h: 676 },
  ] };
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 1, '二维交错板检出 y=0 带不一致（196 在前 856 在后）');
  const beforeTop = sh.parts.filter(p => p.y === 0).map(p => p.x).join(',');
  Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  const afterTop = sh.parts.filter(p => p.y === 0).map(p => p.x).join(',');
  ok(beforeTop === afterTop, '二维交错带护栏跳过：y=0 带重排会压到 y=5 带板件，保留原位');
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 1, '二维交错板 mismatch 保持 1（角标保留，提示车间手动调整）');
}
// 1e6. M1-52 新口径（2026-12-21 用户确认，替代 2026-12-14 旧口径）：ulock 用户锁定带=锚定带
//      整带不归一——锁定件绝对不动，锁定优先级最高；未锁定带正常还原锯台真实序；
//      代价=锁定带保持手动序（mismatch 角标保留，开料现场该带以锯台屏幕为准）；
//      renestSheet 路径（anchorField='locked'）锚定语义不变
{
  const sh = { L: 2440, W: 1220, parts: [
    // 上带：含用户锁定件（138 在前 148 在后，手动序）→ 整带冻结保持原样
    { id: 'a', x: 5, y: 5, w: 138, h: 600, ulock: true, locked: true }, { id: 'b', x: 147.5, y: 5, w: 148, h: 600 },
    // 下带：手动序（300 在前 400 在后）→ 无锁定，照常重建锯台序
    { id: 'c', x: 5, y: 609.5, w: 300, h: 400 }, { id: 'd', x: 309.5, y: 609.5, w: 400, h: 400 },
  ] };
  const n = Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  const top = sh.parts.filter(p => p.y === 5).sort((a, b) => a.x - b.x).map(p => p.w).join(',');
  const bot = sh.parts.filter(p => p.y !== 5).sort((a, b) => a.x - b.x).map(p => p.w).join(',');
  ok(top === '138,148', 'ulock 锁定带整带冻结：138,148 保持手动原样（M1-52 新口径，n=' + n + '）');
  ok(bot === '400,300', '未锁定行带照常重建锯台序：300,400 → 400,300（y=609.5，得到 ' + bot + '）');
  ok(Nesting.sawOrderMismatch(sh, 4.5) === 1, '锁定带保持手动序 → mismatch=1（角标保留提示车间该带以锯台为准）');
  // renestSheet 路径仍保护锚定带
  const sh2 = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 5, y: 5, w: 138, h: 600, ulock: true, locked: true }, { id: 'b', x: 147.5, y: 5, w: 148, h: 600 },
  ] };
  const n2 = Nesting.normalizeSawOrder(sh2, 4.5, { trim: 5 }, 'locked');
  ok(n2 === 0 && sh2.parts[0].x === 5, "renestSheet 路径（anchorField='locked'）：锚定件所在行带不归一");
}
// 1e7. 组合块子件的内部 locked 标记（expandClusters/一键排版后对纹件默认打 locked）——
//      M1-53g（用户 2026-12-24 定）：locked 带也冻结归一（对纹件排好后的顺序就是用户要的视觉序，
//      归一不许再动）。口径演变：M1-38 不阻止 → M1-52 只认 ulock → M1-53g locked 也冻结。
//      renestSheet 路径（anchorField='locked'）语义不变（一直冻结）。
{
  const sh = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 5, y: 5, w: 138, h: 600, locked: true }, { id: 'b', x: 147.5, y: 5, w: 148, h: 600, locked: true },
  ] };
  const n = Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  const got = sh.parts.slice().sort((a, b) => a.x - b.x).map(p => p.w).join(',');
  ok(n === 0 && got === '138,148', '组合块子件（仅 locked 无 ulock）带冻结不归一：138,148 保持原状（M1-53g 新口径，得到 ' + got + '，n=' + n + '）');
  const sh2 = { L: 2440, W: 1220, parts: [
    { id: 'a', x: 5, y: 5, w: 138, h: 600, locked: true }, { id: 'b', x: 147.5, y: 5, w: 148, h: 600, locked: true },
  ] };
  const n2 = Nesting.normalizeSawOrder(sh2, 4.5, { trim: 5 }, 'locked');
  ok(n2 === 0 && sh2.parts[0].x === 5, "renestSheet 路径（anchorField='locked'）：锚定件所在行带不归一");
}
// 1f. 单件带/空板安全
{
  const sh = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 500, h: 500 } ] };
  Nesting.normalizeSawOrder(sh, 4.5, { trim: 5 });
  ok(sh.parts.length === 1 && sh.parts[0].x === 5, '单件带原位不动');
  const empty = { L: 2440, W: 1220, parts: [] };
  Nesting.normalizeSawOrder(empty, 4.5, { trim: 5 });
  ok(empty.parts.length === 0, '空板安全');
}
// 1g. sawOrderMismatch：手动序检出 / 归一后清零 / 锯台序零误报
{
  const manual = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 138, h: 1065 }, { id: 'b', x: 147.5, y: 5, w: 148, h: 1065 } ] };
  ok(Nesting.sawOrderMismatch(manual, 4.5) === 1, '手动序带检出 1 条不一致（138 在前 148 在后）');
  Nesting.normalizeSawOrder(manual, 4.5, { trim: 5 });
  ok(Nesting.sawOrderMismatch(manual, 4.5) === 0, '归一后差异清零');
  const canonical = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 148, h: 1065 }, { id: 'b', x: 157.5, y: 5, w: 138, h: 1065 } ] };
  ok(Nesting.sawOrderMismatch(canonical, 4.5) === 0, '锯台序零误报');
  const mixed = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 338, h: 587 }, { id: 'b', x: 347.5, y: 5, w: 246, h: 587 }, { id: 'c', x: 598, y: 5, w: 246, h: 587 } ] };
  ok(Nesting.sawOrderMismatch(mixed, 4.5) === 0, '同高带长降（338,246,246）零误报');
  const wrongMix = { L: 2440, W: 1220, parts: [ { id: 'a', x: 5, y: 5, w: 246, h: 587 }, { id: 'b', x: 255.5, y: 5, w: 338, h: 587 }, { id: 'c', x: 598, y: 5, w: 246, h: 587 } ] };
  ok(Nesting.sawOrderMismatch(wrongMix, 4.5) === 1, '同高带非长降检出（246,338,246）');
}

/* ===== 2. 真实清单端到端（宁海朱总 261128-178，测试清单文件夹） ===== */
console.log('=== 2. 真实清单端到端 ===');

/** 行带分组（与 sawexport.groupRows 一致） */
function bandGroups(sh) {
  const bands = [];
  sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
    const b = bands.find(x => Math.abs(x.y - p.y) <= 1);
    if (b) b.push(p); else bands.push([p]);
  });
  return bands;
}
/** 检查一条行带是否已是锯台序 */
function bandIsSawOrder(band) {
  const H = Math.max.apply(null, band.map(p => p.h));
  const deep = band.filter(p => p.h >= H - 0.01);
  const rest = band.filter(p => p.h < H - 0.01);
  for (let i = 1; i < rest.length; i++) {
    if (rest[i - 1].w < rest[i].w - 0.01) return false;                 // 长度须降序
    if (rest[i - 1].w === rest[i].w && rest[i - 1].h > rest[i].h + 0.01) return false; // 同长高降
  }
  for (let i = 1; i < deep.length; i++) if (deep[i - 1].w < deep[i].w - 0.01) return false;
  return true;
}

function nestCsv(csvPath, params) {
  const text = new TextDecoder('gbk').decode(fs.readFileSync(csvPath));
  const cv = CE.run({ text });
  const wb = CE.buildWorkbook(global.XLSX, cv.fullAoa, cv.rules);
  const parsed = Importer.parseWorkbook(global.XLSX.read(global.XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
  const groups = Importer.groupParts(parsed.parts, params.grouping).map(function (g) {
    const maxL = Math.max.apply(null, g.parts.map(p => p.L));
    const maxW = Math.max.apply(null, g.parts.map(p => p.W));
    const boards = [
      { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
      { L: 2600, W: 1220, label: '2600×1220', active: true, oversizeOnly: true },
      { L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: true },
      { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: true },
      { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
    ];
    const bigL = Math.max(3050, maxL + 2 * params.trim), bigW = Math.max(1220, maxW + 2 * params.trim);
    if (bigL > 3050 || bigW > 1220) boards.push({ L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true });
    return Object.assign(g, { boards, sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 });
  });
  groups.forEach(g => {
    const items = Nesting.expandParts(g.parts);
    const fix = Nesting.ensureOversizeSpec(g.boards, items, params.trim);
    const boards = fix.boards.filter(b => b.active !== false).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label, oversizeOnly: b.oversizeOnly }));
    const res = Nesting.nestParts(items, boards, params);
    g.sheets = res.sheets;
    g.unplaced = res.unplaced || [];
  });
  return groups;
}

const CSV_CANDS = [
  path.join(ROOT, '..', '测试清单', '261128-178-26-11498宁海朱总.csv'),
  'C:/Users/change/Desktop/261128-178-26-11498宁海朱总.csv',
];
const csvPath = CSV_CANDS.find(p => fs.existsSync(p));
if (!csvPath) {
  console.log('  （跳过：测试清单\\261128-178*.csv 不存在）');
} else {
  const params = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 };
  const groups = nestCsv(csvPath, params);

  const tot = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + p.qty, 0), 0);
  const placed = groups.reduce((a, g) => a + (g.sheets || []).reduce((x, sh) => x + sh.parts.length, 0), 0);
  ok(placed === tot && groups.every(g => !(g.unplaced || []).length), '板件守恒：' + placed + '/' + tot + '，零未排');

  let overlaps = 0, bands = 0, nonCanonical = 0;
  groups.forEach(g => g.sheets.forEach(sh => {
    const ps = sh.parts;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01) overlaps++;
    }
    bandGroups(sh).forEach(b => { bands++; if (!bandIsSawOrder(b)) nonCanonical++; });
  }));
  ok(overlaps === 0, '板件矩形零重叠');
  ok(nonCanonical === 0, '全部 ' + bands + ' 条行带已是锯台序（非锯台序 ' + nonCanonical + '）');

  // 幂等：全量再归一零变化
  const beforeAll = groups.map(g => g.sheets.map(sh => sh.parts.map(p => p.x + '@' + p.y).join(','))).join('|');
  groups.forEach(g => g.sheets.forEach(sh => Nesting.normalizeSawOrder(sh, params.kerf, params)));
  ok(beforeAll === groups.map(g => g.sheets.map(sh => sh.parts.map(p => p.x + '@' + p.y).join(','))).join('|'), '真实清单幂等：再归一零变化');

  // SAW 树序 = 排版序（每张板的 PTNR 序列 == 板件按 y,x 排列的尺寸序列）
  const sawText = SawExport.buildSawText(groups, { batchName: 'M38TEST', kerf: params.kerf, trim: params.trim });
  const lines = new TextDecoder('gbk').decode(Buffer.from(SawExport.gbkBytes(sawText))).split('\r\n');
  const pnlDims = lines.filter(l => l.startsWith('PNL2,')).map(l => { const f = l.split(','); return f[3] + 'x' + f[4]; });
  const trees = lines.filter(l => l.startsWith('PTNR,')).map(l => l.slice(5));
  const sheetsFlat = [];
  groups.forEach(g => (g.sheets || []).forEach(sh => sheetsFlat.push({ sh, rows: bandGroups(sh) })));
  ok(trees.length === sheetsFlat.length, '图案数=板数（' + trees.length + '/' + sheetsFlat.length + '）');
  let treeMismatch = 0, checked = 0;
  trees.forEach((tree, i) => {
    const m = tree.match(/^\(\((.*)\)\)$/); if (!m) { treeMismatch++; return; }
    const seqs = (m[1].match(/\d+/g) || []).map(Number);   // 剥掉行带括号取全部板件序号
    if (seqs.length !== sheetsFlat[i].sh.parts.length) { treeMismatch++; return; }
    const expectDims = seqs.map(s => pnlDims[s - 1]);
    const actualDims = sheetsFlat[i].rows.flatMap(r => r.slice().sort((a, b) => a.x - b.x)).map(p => p.w + 'x' + p.h);
    checked++;
    if (expectDims.join(',') !== actualDims.join(',')) treeMismatch++;
  });
  ok(treeMismatch === 0 && checked > 0, 'SAW 树序=排版序逐板一致（核对 ' + checked + ' 张，异常 ' + treeMismatch + '）');

  const bad = SawExport.validateSheets(groups, params);
  ok(bad.length === 0, '导出自检零违规（修边 5mm 可用区内，违规 ' + bad.length + '）');
}

// 1j. clampToUsable 修边区护栏（用户 2026-12-14 确认）：手动落位钳制在修边后可用区内
{
  const sh = { L: 2440, W: 1220 };
  const r1 = Nesting.clampToUsable(sh, { w: 300, h: 400 }, 0, 0, { trim: 5 });
  ok(r1.x === 5 && r1.y === 5, 'clampToUsable：顶到板边(0,0) → 钳到修边内(5,5)');
  const r2 = Nesting.clampToUsable(sh, { w: 300, h: 400 }, 2400, 1200, { trim: 5 });
  ok(r2.x === 2135 && r2.y === 815, 'clampToUsable：右下越界 → 钳回可用区右下(2135,815)');
  const r3 = Nesting.clampToUsable(sh, { w: 2500, h: 400 }, 100, 100, { trim: 5 });
  ok(r3.x === 5 && r3.y === 100, 'clampToUsable：宽超可用区 → x 钳到左上角(5)，y 在区内原样(100)');
  const r4 = Nesting.clampToUsable(sh, { w: 300, h: 400 }, 500, 200, { trim: 5 });
  ok(r4.x === 500 && r4.y === 200, 'clampToUsable：区内坐标原样通过');
}
// 1k. validateSheets 修边区检查：板件压修边线 → 导出自检报警
{
  const SawExport = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
  const hitGroups = [{ key: 'T', sheets: [ { L: 2440, W: 1220, parts: [ { id: 'a', name: '压线件', x: 0, y: 5, w: 500, h: 500 } ] } ] }];
  const bad = SawExport.validateSheets(hitGroups, { kerf: 4.5, trim: 5 });
  ok(bad.length === 1 && bad[0].trimParts && bad[0].trimParts.indexOf('压线件') >= 0, 'validateSheets：板件压修边线被检出（x=0 < trim 5）');
  const okGroups = [{ key: 'T', sheets: [ { L: 2440, W: 1220, parts: [ { id: 'a', name: '正常件', x: 5, y: 5, w: 500, h: 500 } ] } ] }];
  ok(SawExport.validateSheets(okGroups, { kerf: 4.5, trim: 5 }).length === 0, 'validateSheets：修边线内正常板零误报');
}

console.log('\n========== M1-52 新口径：ulock 用户锁定带整带不归一（用户 2026-12-21 确认） ==========');
{
  const P = { kerf: 4.5, minRemnant: 100, rotatable: true, trim: 5, grainCluster: false, sheetGrain: 'long' };
  /* 场景1：带1（y=5）含 ulock 锁定件+普通件 → 整带冻结；带2（y=600）无锁定 → 正常锯台序 */
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { pid: 'U1', id: 'U1', name: '锁定件', x: 800, y: 5, w: 500, h: 590, rot: false, L: 500, W: 590, ulock: true },
    { pid: 'N1', id: 'N1', name: '带1普通件', x: 5, y: 5, w: 700, h: 300, rot: false, L: 700, W: 300 },
    { pid: 'N2', id: 'N2', name: '带2甲', x: 5, y: 600, w: 400, h: 400, rot: false, L: 400, W: 400 },
    { pid: 'N3', id: 'N3', name: '带2乙', x: 1200, y: 600, w: 800, h: 500, rot: false, L: 800, W: 500 },
    { pid: 'N4', id: 'N4', name: '带2丙', x: 450, y: 600, w: 700, h: 450, rot: false, L: 700, W: 450 },
  ], free: [] };
  const pos0 = {};
  sh.parts.forEach(p => pos0[p.pid] = [p.x, p.y]);
  const n = Nesting.normalizeSawOrder(sh, P.kerf, P);
  const pos1 = {};
  sh.parts.forEach(p => pos1[p.pid] = [p.x, p.y]);
  ok(JSON.stringify(pos1.U1) === JSON.stringify(pos0.U1), 'ulock 锁定件位置绝对不动（M1-52 新口径）');
  ok(JSON.stringify(pos1.N1) === JSON.stringify(pos0.N1), '锁定带内的普通件整带冻结（带级跳过）');
  ok(JSON.stringify(pos1.N4) !== JSON.stringify(pos0.N4) || JSON.stringify(pos1.N2) !== JSON.stringify(pos0.N2),
    '无锁定的带2 正常归一（位置重摆）');
  ok(pos1.N4[0] === 5 && Math.abs(pos1.N2[0] - 709.5) < 0.01 && Math.abs(pos1.N3[0] - 1114) < 0.01,
    '带2 按锯台序重排：rest 长降序（N4,N2）→ deep 垫底带尾（N3）');
  /* 场景2：组合块内部 locked 标记（无 ulock）也冻结归一——M1-53g 用户 2026-12-24 定
     （一键排版后对纹件默认 locked，用户要求归一不动它们；M1-38 口径已被 M1-52/M1-53g 两次修订） */
  const sh2 = { id: 'T2', L: 2440, W: 1220, parts: [
    { pid: 'G1', id: 'G1', name: '组块件1', x: 1200, y: 5, w: 500, h: 400, rot: false, L: 500, W: 400, locked: true },
    { pid: 'G2', id: 'G2', name: '组块件2', x: 5, y: 5, w: 600, h: 400, rot: false, L: 600, W: 400, locked: true },
  ], free: [] };
  const n2f = Nesting.normalizeSawOrder(sh2, P.kerf, P);
  const g = {};
  sh2.parts.forEach(p => g[p.pid] = [p.x, p.y]);
  ok(n2f === 0 && g.G2[0] === 5 && g.G1[0] === 1200,
    '组合块 locked（无 ulock）带冻结不归一：坐标原样保留（M1-53g 新口径）');
  /* 场景3：renestSheet 路径（anchorField='locked'）语义不变——locked 带仍锚定 */
  const sh3 = { id: 'T3', L: 2440, W: 1220, parts: [
    { pid: 'K1', id: 'K1', name: '锁件', x: 500, y: 5, w: 500, h: 400, rot: false, L: 500, W: 400, locked: true },
    { pid: 'K2', id: 'K2', name: '自由件', x: 5, y: 5, w: 480, h: 400, rot: false, L: 480, W: 400 },
  ], free: [] };
  const k0 = JSON.parse(JSON.stringify(sh3.parts.map(p => [p.pid, p.x, p.y])));
  Nesting.normalizeSawOrder(sh3, P.kerf, P, 'locked');
  const k1 = {};
  sh3.parts.forEach(p => k1[p.pid] = [p.x, p.y]);
  const k1map = Object.fromEntries(k0.map(a => [a[0], [a[1], a[2]]]));
  ok(JSON.stringify(k1.K1) === JSON.stringify(k1map.K1), "renestSheet 路径（anchorField='locked'）：locked 带锚定语义不变");
}

console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
process.exit(fail ? 1 : 0);
