/**
 * test_m32_bandalign.js — M1-32 行带对齐排版（系统排版图 = 锯台还原排版图）回归
 *
 * 背景：电子锯按 SAW 的 PTNR 行带结构还原排版图（一级行带沿 Y 堆叠、带内板件沿 X、
 * 行带高=带内最高板件、带间与件间加锯缝、行带起点=修边偏移）。此前引擎自由矩形适配
 * 会产出交错布局（板件竖跨多行带），锯台还原变形或空白（保利印江南 3 张 + 用户反馈
 * "有的大板不一样"）。修复=nestOnce 改行带对齐排版。
 *
 * 本测试验证三件事：
 *  1. 行带纯度：每个行带内板件 y 完全一致、行带顶=上一行带底+锯缝（还原=原布局）
 *  2. 导出自检零违规（修边后可用区内）
 *  3. 板件守恒 / 零重叠 / 对纹方向（不回退）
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

/** 行带纯度检查：返回不纯行带数（>0 即锯台还原会偏移） */
function bandImpurity(groups, kerf) {
  let impure = 0;
  groups.forEach(g => (g.sheets || []).forEach(sh => {
    const ps = sh.parts.slice().sort((a, b) => a.y - b.y);
    const bands = [];
    ps.forEach(p => {
      const b = bands.find(x => Math.abs(x.y - p.y) <= 1);
      if (b) b.parts.push(p); else bands.push({ y: p.y, parts: [p] });
    });
    for (let i = 0; i < bands.length; i++) {
      if (bands[i].parts.some(p => Math.abs(p.y - bands[i].y) > 0.01)) impure++;
      if (i > 0) {
        const prevH = Math.max.apply(null, bands[i - 1].parts.map(p => p.h));
        if (Math.abs(bands[i].y - (bands[i - 1].y + prevH + kerf)) > 0.01) impure++;
      }
    }
  }));
  return impure;
}

/** 用真实清单跑完整排版管线（规格池=5标准+自动超尺大板） */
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

function checkOrder(name, csvPath, params, expectConserved) {
  console.log('=== ' + name + ' ===');
  if (!fs.existsSync(csvPath)) { console.log('  （跳过：清单文件不在桌面，用户发最新清单后重跑）'); return []; }
  const groups = nestCsv(csvPath, params);
  const tot = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + p.qty, 0), 0);
  const placed = groups.reduce((a, g) => a + (g.sheets || []).reduce((x, sh) => x + sh.parts.length, 0), 0);
  ok(!expectConserved || (placed === tot && groups.every(g => !(g.unplaced || []).length)), '板件守恒：' + placed + '/' + tot + '，零未排');
  const impure = bandImpurity(groups, params.kerf);
  ok(impure === 0, '行带纯度 100%（锯台还原=系统布局，不纯行带 ' + impure + '）');
  const bad = SawExport.validateSheets(groups, params);
  ok(bad.length === 0, '导出自检零违规（修边 ' + params.trim + 'mm 可用区内）');
  let overlaps = 0;
  groups.forEach(g => g.sheets.forEach(sh => {
    const ps = sh.parts;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      if (a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01) overlaps++;
    }
  }));
  ok(overlaps === 0, '板件矩形零重叠');
  return groups;
}

/* ===== 1. 保利印江南 261207-209（本事故订单） ===== */
checkOrder('1. 保利印江南 261207-209（锯缝4 修边5）',
  'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv',
  { kerf: 4, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
  true);

/* ===== 2. 江湾四季 261120-144（对纹+超尺大板） ===== */
{
  const groups = checkOrder('2. 江湾四季 261120-144（对纹36件+超尺板）',
    'C:/Users/change/Desktop/柜柜/261120-144-26-11466江湾四季35-1新增地下室对纹测试.csv',
    { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 },
    true);
  if (groups.length) {
  let badGrain = 0, totGrain = 0;
  groups.forEach(g => g.sheets.forEach(sh => sh.parts.forEach(p => {
    if (!p.grainGroup) return;
    totGrain++;
    if (String(p.grain || '').indexOf('竖') >= 0 && p.rot) badGrain++;
  })));
  ok(totGrain === 36 && badGrain === 0, '对纹件 ' + totGrain + ' 件方向零错误');
  }
}

/* ===== 3. 锯缝=0 与修边=0 的边界自洽 ===== */
checkOrder('3. 保利印江南（锯缝0 修边0 边界参数）',
  'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv',
  { kerf: 0, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: false, sheetGrain: 'long', trim: 0 },
  true);

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
