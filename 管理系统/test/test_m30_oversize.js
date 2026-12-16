/**
 * test_m30_oversize.js — M1-30 超尺兜底自愈 + 未排件信息增强 回归
 *
 * 背景（2026-12-10 江湾四季 261120-144 事故）：M1-29 加修边 5mm 后，老项目里
 * 「自动大板=最大件正好尺寸」（修边前口径）的规格可用区比板件小 2×trim，
 * 13 件全部"尺寸超出现有大板规格"。修复=nestGroup 排版前调引擎纯函数
 * ensureOversizeSpec 自愈补规格；未排件列表加材质/颜色/分组显示。
 *
 * ★ 铁律：本测试只验证排版布局（可变），不涉及任何导出文件格式（不许变）。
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
const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

const BOARDS0 = [
  { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
  { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
];
const BASE = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: false, sheetGrain: 'long', trim: 0 };
const place = (items, extra, boards) => Nesting.nestParts(Nesting.expandParts(items), boards || BOARDS0, Object.assign({}, BASE, extra));

/* ===== 1. ensureOversizeSpec 纯函数 ===== */
console.log('=== 1. ensureOversizeSpec：够放不加 / 不够加 大件+2×trim / 超限钳制 / 跳过停用规格 ===');
{
  /* 全放得下 → 不加 */
  const items1 = [{ id: 'a', pid: '001', name: 'A', L: 2400, W: 1200, T: '18', material: 'm', grain: '' }];
  const r1 = Nesting.ensureOversizeSpec(BOARDS0, items1, 5);
  ok(!r1.added, '板件在 2440×1220 可用区(2430×1210)内 → 不加规格');

  /* 正好=自动大板尺寸（事故场景）→ 加 大件+2×trim */
  const items2 = [{ id: 'b', pid: '002', name: 'B', L: 4014, W: 1379, T: '18', material: 'm', grain: '' }];
  const boards2 = BOARDS0.concat([{ L: 4014, W: 1379, label: '4014×1379', active: true, oversizeOnly: true }]);
  const r2 = Nesting.ensureOversizeSpec(boards2, items2, 5);
  ok(r2.added && r2.spec.L === 4024 && r2.spec.W === 1389, '正好=规格尺寸(4014×1379) + trim5 → 自动加 4024×1389');
  ok(r2.spec.oversizeOnly === true && r2.spec.active === true, '新规格=启用+超尺专用');
  ok(r2.boards.length === boards2.length + 1 && r2.boards[r2.boards.length - 1] === r2.spec, '追加到规格池末尾、原数组不被修改');

  /* 已有足够规格（即使命名不同）→ 不加 */
  const boards3 = BOARDS0.concat([{ L: 4100, W: 1400, label: '4100×1400', active: true, oversizeOnly: true }]);
  const r3 = Nesting.ensureOversizeSpec(boards3, items2, 5);
  ok(!r3.added, '已有 4100×1400（可用区≥4014×1379）→ 不重复加');

  /* 停用规格不算 */
  const boards4 = BOARDS0.concat([{ L: 4100, W: 1400, label: '停用', active: false, oversizeOnly: true }]);
  const r4 = Nesting.ensureOversizeSpec(boards4, items2, 5);
  ok(r4.added, '只有停用规格装得下 → 仍自动加');

  /* trim 超限钳制 200（防呆与引擎一致） */
  const items5 = [{ id: 'c', pid: '003', name: 'C', L: 3900, W: 1200, T: '18', material: 'm', grain: '' }];
  const r5 = Nesting.ensureOversizeSpec(BOARDS0, items5, 700);
  ok(r5.added && r5.spec.L === 4300 && r5.spec.W === 1600, 'trim=700 超限 → 按 200 钳制（3900+400=4300, 1200+400=1600）');

  /* 空 items / trim=0 兼容 */
  ok(!Nesting.ensureOversizeSpec(BOARDS0, [], 5).added, '空板件列表 → 不加');
  const r6 = Nesting.ensureOversizeSpec(boards2, items2, 0);
  ok(!r6.added, 'trim=0（老项目未开修边）→ 原规格正好放下，不加（行为与 M1-29 前一致）');
}

/* ===== 2. 端到端：事故清单全量（自愈 → 零未排） ===== */
console.log('=== 2. 端到端：江湾四季真实清单 655 件（老项目口径规格池 + trim5）→ 自愈后零未排 ===');
{
  const CSV = 'C:/Users/change/Desktop/柜柜/261120-144-26-11466江湾四季35-1新增地下室对纹测试.csv';
  const text = new TextDecoder('gbk').decode(fs.readFileSync(CSV));
  const cv = CE.run({ text });
  const wb = CE.buildWorkbook(global.XLSX, cv.fullAoa, cv.rules);
  const parsed = Importer.parseWorkbook(global.XLSX.read(global.XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
  const PARAMS = Object.assign({}, BASE, { grainCluster: true, trim: 5 });
  const groups = Importer.groupParts(parsed.parts, 'material').map(function (g) {
    const maxL = Math.max.apply(null, g.parts.map(p => p.L));
    const maxW = Math.max.apply(null, g.parts.map(p => p.W));
    const boards = [
      { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
      { L: 2600, W: 1220, label: '2600×1220', active: true, oversizeOnly: true },
      { L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: true },
      { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: true },
      { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
    ];
    /* 老项目口径：自动大板=最大件正好尺寸（事故规格池） */
    const bigL = Math.max(3050, maxL), bigW = Math.max(1220, maxW);
    if (bigL > 3050 || bigW > 1220) boards.push({ L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true });
    return Object.assign(g, { boards, sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 });
  });
  let totParts = 0, placedParts = 0, healed = 0, overlaps = 0;
  groups.forEach(g => {
    const items = Nesting.expandParts(g.parts);
    const fix = Nesting.ensureOversizeSpec(g.boards, items, PARAMS.trim);
    if (fix.added) healed++;
    const boards = fix.boards.filter(b => b.active !== false).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label, oversizeOnly: b.oversizeOnly }));
    const res = Nesting.nestParts(items, boards, PARAMS);
    ok(res.unplaced.length === 0, '组 ' + g.key + '：' + g.parts.reduce((a, p) => a + p.qty, 0) + ' 件全部落位' + (fix.added ? '（自愈加 ' + fix.spec.label + '）' : ''));
    res.sheets.forEach(sh => {
      const ps = sh.parts;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j];
        if (a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01) overlaps++;
      }
    });
    totParts += g.parts.reduce((a, p) => a + p.qty, 0);
    placedParts += res.sheets.reduce((a, sh) => a + sh.parts.length, 0);
  });
  ok(healed >= 5, '至少 5 个组触发自愈（事故场景复现）');
  ok(totParts === 655 && placedParts === 655, '板件守恒：655 件全落位（实际 ' + placedParts + '/' + totParts + '）');
  ok(overlaps === 0, '全单板件矩形零重叠');
}

/* ===== 3. 对纹/修边既有行为不回退（快速抽测） ===== */
console.log('=== 3. 抽测：trim=0 时自愈不触发（兼容老行为） ===');
{
  const items = [{ id: 'd', pid: '004', name: 'D', L: 4433, W: 398.99, T: '18', material: 'm', grain: '竖纹' }];
  const boards = BOARDS0.concat([{ L: 4433, W: 1220, label: '4433×1220', active: true, oversizeOnly: true }]);
  const r = Nesting.ensureOversizeSpec(boards, items, 0);
  ok(!r.added, 'trim=0 + 规格 4433×1220 正好放下 → 不加');
  const r5 = Nesting.ensureOversizeSpec(boards, items, 5);
  ok(r5.added && r5.spec.L === 4443, '同场景 trim=5 → 加 4443（自愈正确触发）');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
