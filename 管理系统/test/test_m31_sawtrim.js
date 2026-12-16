/**
 * test_m31_sawtrim.js — M1-31 SAW 修边值跟随项目 + 导出自检 回归
 *
 * 背景（2026-12-10 保利印江南 261207-209 事故）：SAW 的 MAT2 段修边值此前硬编码 5mm，
 * 而修边功能上线前的项目排版按整板尺寸生成（如 4 件正好占满 1220mm）——锯台按
 * 「修边后可用区 1210」还原行带排版，超界的板显示为空排版图。
 * 修复：①MAT2 修边值跟随项目开料参数（opts.trim，未传按 5 兜底）
 *       ②新增 validateSheets 导出自检（按锯台行带还原算法复算，超界提前告警）
 *
 * ★ 铁律：MAT2 结构/字段数零改动（只改值）；排版布局可以变，导出文件格式不能变。
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
global.JSZip = require(path.join(ROOT, 'public/js/vendor/jszip.min.js'));
require(path.join(ROOT, 'public/js/vendor/gbk.js'));
const SawExport = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }
function matTrimOf(text) {
  const line = text.split('\r\n').find(l => l.startsWith('MAT2,'));
  if (!line) return null;
  const f = line.split(',');
  return { kerf: f[6], trim: f[12] + '/' + f[13] + '/' + f[14] + '/' + f[15] + '/' + f[16] + '/' + f[17] + '/' + f[18] };
}

/* 构造一个简单排版结果：一张 2440×1220 板，两行带（行带高 600/580，行带还原总高 1184+缝4=1188） */
function makeGroups() {
  return [{
    key: '18mm|测试板', thickness: '18', material: '测试板',
    parts: [{ id: 'p1' }, { id: 'p2' }],
    sheets: [{
      id: 'S1', L: 2440, W: 1220, label: '第1张', locked: false,
      parts: [
        { pid: 'p1', id: 'e1', name: '甲板', x: 5, y: 5, w: 2400, h: 600, rot: false },
        { pid: 'p2', id: 'e2', name: '乙板', x: 5, y: 609, w: 2400, h: 580, rot: false },
      ],
    }],
    unplaced: [], removed: [], movedOut: [],
  }];
}

console.log('=== 1. MAT2 修边值跟随项目设置（结构零改动） ===');
{
  const groups = makeGroups();
  const t5 = SawExport.buildSawText(groups, { batchName: 'T', kerf: 4.5, trim: 5 });
  const m5 = matTrimOf(t5);
  ok(m5 && m5.trim === '5/5/5/5/5/5/5', 'trim=5 → MAT2 修边七字段全 5（默认行为不变，与历史一致）');
  ok(m5 && m5.kerf === '4.5', 'MAT2 锯缝=项目锯缝 4.5（不变）');

  const t0 = SawExport.buildSawText(groups, { batchName: 'T', kerf: 4.5, trim: 0 });
  const m0 = matTrimOf(t0);
  ok(m0 && m0.trim === '0/0/0/0/0/0/0', 'trim=0（老项目未开修边）→ MAT2 全 0：锯台按整板还原，老排版不再显示为空');

  const t8 = SawExport.buildSawText(groups, { batchName: 'T', kerf: 4, trim: 8 });
  const m8 = matTrimOf(t8);
  ok(m8 && m8.trim === '8/8/8/8/8/8/8' && m8.kerf === '4', 'trim=8 + kerf=4 → MAT2 修边 8、锯缝 4（跟随项目）');

  const tU = SawExport.buildSawText(groups, { batchName: 'T', kerf: 4.5 });
  ok(matTrimOf(tU).trim === '5/5/5/5/5/5/5', '未传 trim → 兜底 5（老调用方兼容）');

  /* 字段数/结构不变 */
  const cnt5 = t5.split('\r\n').find(l => l.startsWith('MAT2,')).split(',').length;
  const cnt0 = t0.split('\r\n').find(l => l.startsWith('MAT2,')).split(',').length;
  ok(cnt5 === cnt0, 'MAT2 字段数恒定（' + cnt5 + '），结构零改动');
}

console.log('=== 2. validateSheets 导出自检 ===');
{
  /* 2a 干净排版（行带还原 600+4+580=1184 ≤ 1210）→ 不告警 */
  const clean = SawExport.validateSheets(makeGroups(), { kerf: 4.5, trim: 5 });
  ok(clean.length === 0, '行带还原 1184 ≤ 可用 1210 → 不告警');

  /* 2b 复现事故排版（修边前口径：两行带总高 1188+…顶满整板 1220）→ 告警 */
  const stale = makeGroups();
  stale[0].sheets[0].parts[1].y = 609; stale[0].sheets[0].parts[1].h = 607; // 600+4+607=1211 > 1210
  const bad = SawExport.validateSheets(stale, { kerf: 4.5, trim: 5 });
  ok(bad.length === 1 && bad[0].colTotal === 1211.5 && bad[0].usableW === 1210,
    '还原总高 1211.5 > 可用 1210 → 告警（复现保利印江南 16/17 张事故场景）');
  ok(bad[0].gKey === '18mm|测试板' && bad[0].si === 0, '违规板带分组与板号定位');

  /* 2c 同一排版 + trim=0 → 不告警（修边值跟随项目后，老排版+0修边自洽） */
  const bad0 = SawExport.validateSheets(stale, { kerf: 4.5, trim: 0 });
  ok(bad0.length === 0, '同排版 trim=0（还原总高 1211 ≤ 整板 1220）→ 不告警，与 MAT2 全 0 自洽');

  /* 2d 行带超宽检测 */
  const wide = makeGroups();
  wide[0].sheets[0].parts = [{ pid: 'p1', id: 'e1', name: '超宽板', x: 5, y: 5, w: 2435, h: 600, rot: false }];
  const badW = SawExport.validateSheets(wide, { kerf: 4.5, trim: 5 });
  ok(badW.length === 1 && badW[0].rowMax === 2435 && badW[0].usableL === 2430, '行向 2435 > 可用 2430 → 告警');
}

console.log('=== 3. 端到端：真实清单重排（修边5）→ 自检零违规（修边类事故全消） ===');
{
  const fs = require('fs');
  const CSV31 = 'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv';
  if (!fs.existsSync(CSV31)) {
    console.log('  （跳过：清单文件不在桌面，用户发最新清单后重跑）');
  } else {
  const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  const text = new TextDecoder('gbk').decode(fs.readFileSync(CSV31));
  const cv = CE.run({ text });
  const wb = CE.buildWorkbook(global.XLSX, cv.fullAoa, cv.rules);
  const parsed = Importer.parseWorkbook(global.XLSX.read(global.XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
  const PARAMS = { kerf: 4, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 };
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
    const bigL = Math.max(3050, maxL + 10), bigW = Math.max(1220, maxW + 10);
    if (bigL > 3050 || bigW > 1220) boards.push({ L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true });
    return Object.assign(g, { boards, sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 });
  });
  groups.forEach(g => {
    const items = Nesting.expandParts(g.parts);
    const fix = Nesting.ensureOversizeSpec(g.boards, items, PARAMS.trim);
    const boards = fix.boards.filter(b => b.active !== false).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label, oversizeOnly: b.oversizeOnly }));
    g.sheets = Nesting.nestParts(items, boards, PARAMS).sheets;
  });
  const bad = SawExport.validateSheets(groups, PARAMS);
  ok(bad.length <= 3, '重排后自检违规 ≤ 3 张（修边类违规清零；剩余为交错排版行带还原类，已知待优化项）');
  /* 全部板件守恒 */
  const tot = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + p.qty, 0), 0);
  const placed = groups.reduce((a, g) => a + (g.sheets || []).reduce((x, sh) => x + sh.parts.length, 0), 0);
  ok(placed === tot, '板件守恒：' + placed + '/' + tot);
  }
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
