/**
 * test_m39_sawrepresent.js — M1-39 排版产出必须「锯台可还原」回归
 *
 * 背景（用户 2026-12-14 定）：装不下的板一开始就不该排在一起。
 * 旧 fillSheets 往口袋里塞件 → 行带交错/总高超界，锯台按行堆叠还原必然错位（261125-159 实证）。
 * M1-39 三层保证：
 *   ① fillSheets v2：只允许行带末尾追加 / 新行带紧贴堆叠（不再产生口袋）；
 *   ② sawFixOverflow：超界自愈——keepLocked=true 只退非锁定件（一键排版语义），
 *      keepLocked=false 先重建再退带（归一语义）；
 *   ③ 页面层（nestGroup 收尾）超界件退回未排清单——引擎产出永不为锯台不可还原布局。
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

const P = { kerf: 4.5, minRemnant: 100, rotatable: true, trim: 5, grainCluster: false, sheetGrain: 'long' };

/** 行带总高（Σ带高+带间锯缝） */
function stackH(sh, kerf) {
  const bands = [];
  sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
    const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
    if (b) b.push(p); else bands.push([p]);
  });
  return bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + Math.max(0, bands.length - 1) * Math.max(0, +kerf || 0);
}
/** 零重叠校验 */
function noOverlap(sh) {
  const ps = sh.parts;
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j];
    if (a.x < b.x + b.w - 0.01 && a.x + a.w > b.x + 0.01 && a.y < b.y + b.h - 0.01 && a.y + a.h > b.y + 0.01) return false;
  }
  return true;
}

console.log('=== 1. fillSheets v2：只做行带追加/新行带（不产生口袋） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { pid: 'L1', id: 'L1', name: '锁定件', x: 5, y: 5, w: 400, h: 1100, rot: false, L: 400, W: 1100, locked: true, ulock: true },
  ], free: [] };
  const items = [];
  for (let i = 1; i <= 6; i++) items.push({ pid: 'P' + i, id: 'P' + i, name: '小件' + i, L: 600, W: 200, grain: '', data: {} });
  const r = Nesting.fillSheets([sh], items, P);
  ok(r.placedCount === 4, '装得下的 4 件回填（第 5/6 件放不下不硬塞——旧版会塞出口袋）');
  ok(stackH(sh, P.kerf) <= sh.W - 2 * 5 + 0.01, '行带总高不超可用区（锯台可还原）');
  ok(noOverlap(sh), '零重叠');
  // 每件都在行带结构上：x 要么=5（行首）要么=前件右缘+锯缝（带内追加）
  const rows = {};
  sh.parts.forEach(p => { const k = Math.round(p.y); (rows[k] = rows[k] || []).push(p); });
  const chained = Object.keys(rows).every(k => {
    const row = rows[k].sort((a, b) => a.x - b.x);
    return row.every((p, i) => i === 0 ? Math.abs(p.x - 5) < 0.51 : Math.abs(p.x - (row[i - 1].x + row[i - 1].w + P.kerf)) < 0.51);
  });
  ok(chained, '全部板件左对齐链式排列（行带结构，无口袋）');
  ok(sh.parts.every(p => !(p.id !== 'L1' && p.locked)), '只有原锁定件带锁定标记');
}

console.log('=== 2. sawFixOverflow keepLocked=true：只退非锁定件（一键排版语义） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { pid: 'L1', id: 'L1', name: '锁定件', x: 5, y: 5, w: 400, h: 1100, locked: true, ulock: true, L: 400, W: 1100 },
    { pid: 'A', id: 'A', name: '普通件A', x: 409.5, y: 5, w: 2000, h: 200, L: 2000, W: 200 },
    { pid: 'B', id: 'B', name: '普通件B', x: 409.5, y: 209.5, w: 2000, h: 500, L: 2000, W: 500 },
    { pid: 'C', id: 'C', name: '普通件C', x: 5, y: 714.5, w: 2404.5, h: 500, L: 2404.5, W: 500 },
  ], free: [] };
  const fx = Nesting.sawFixOverflow(sh, P.kerf, P, true);
  ok(fx.evicted.length >= 1 && fx.evicted.every(p => !p.locked && !p.ulock), '只退非锁定件（退回 ' + fx.evicted.length + ' 件）');
  ok(!fx.overflow, '退回后行带总高回到可用区内');
  ok(stackH(sh, P.kerf) <= sh.W - 2 * 5 + 0.01, '自愈后锯台可还原');
  ok(noOverlap(sh), '自愈后零重叠');
}

console.log('=== 3. sawFixOverflow keepLocked=false：先重建再退带（归一语义） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { pid: 'A', pid2: '', id: 'A', name: 'A', x: 5, y: 5, w: 1000, h: 600, L: 1000, W: 600 },
    { pid: 'B', id: 'B', name: 'B', x: 5, y: 609, w: 1000, h: 600, L: 1000, W: 600 },
    { pid: 'C', id: 'C', name: 'C', x: 5, y: 1213, w: 1000, h: 400, L: 1000, W: 400 },
  ], free: [] };
  const fx = Nesting.sawFixOverflow(sh, P.kerf, P, false);
  ok(fx.evicted.length >= 1 && fx.evicted.some(p => p.name === 'C'), '重建后最底带退回（含 C）');
  ok(!fx.overflow && stackH(sh, P.kerf) <= sh.W - 2 * 5 + 0.01, '退回后装得下');
  // 重建语义：剩余件左对齐、y 紧凑堆叠（A 在 y=5、B 紧贴其下 y=609.5）
  ok(sh.parts.every(p => Math.abs(p.x - 5) < 0.01) &&
     Math.abs(stackH(sh, P.kerf) - (600 + 600 + P.kerf)) < 0.01,
    '剩余件重建为左对齐紧凑堆叠（两带：600+600+锯缝=1204.5 ≤ 1210）');
}

console.log('=== 4. 端到端：宁海朱总真实清单 排版→补排回填→自愈 全程锯台可还原 ===');
{
  const fs = require('fs');
  const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));
  const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  const csvPath = path.join(ROOT, '..', '测试清单', '261128-178-26-11498宁海朱总.csv');
  if (!fs.existsSync(csvPath)) {
    console.log('  （跳过：未找到 ' + csvPath + '）');
  } else {
    // 与系统端同链路：原始表（GBK 32列）→ 清单转换 → 标准清单 → 导入
    const cv = CE.run({ text: new TextDecoder('gbk').decode(fs.readFileSync(csvPath)) });
    const wb = CE.buildWorkbook(global.XLSX, cv.fullAoa, cv.rules);
    const parsed = Importer.parseWorkbook(global.XLSX.read(global.XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
    ok(parsed.ok && parsed.parts.length > 0, '真实清单解析 ' + parsed.parts.length + ' 件');
    const groups = Importer.groupParts(parsed.parts, 'material');
    const params = P;
    // 排版（简化规格池，含自动加大板兜底）
    groups.forEach(function (g) {
      const maxL = Math.max.apply(null, g.parts.map(p => p.L));
      const maxW = Math.max.apply(null, g.parts.map(p => p.W));
      g.boards = [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }];
      g.sheets = []; g.unplaced = []; g.removed = []; g.movedOut = []; g.util = 0;
      void maxL; void maxW;
    });
    const NestingP = Object.assign({}, params, { grainCluster: false });
    groups.forEach(function (g) {
      const res = Nesting.nestParts(Nesting.expandParts(g.parts), g.boards, NestingP);
      g.sheets = res.sheets; g.unplaced = res.unplaced || [];
      // 锯台重建（页面收尾同款）：重建后必须仍在可用区内
      g.sheets.forEach(sh => Nesting.sawFixOverflow(sh, params.kerf, NestingP, false));
    });
    const totalIn = groups.reduce((a, g) => a + g.parts.reduce((x, p) => x + (p.qty || 1), 0), 0);
    let placedN = 0, unplacedN = 0, overflowN = 0, overlapN = 0;
    groups.forEach(g => {
      unplacedN += (g.unplaced || []).length;
      g.sheets.forEach(sh => {
        placedN += sh.parts.length;
        const bands = [];
        sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
          const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
          if (b) b.push(p); else bands.push([p]);
        });
        const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + Math.max(0, bands.length - 1) * params.kerf;
        if (stackH > sh.W - 2 * 5 + 0.01) overflowN++;
        if (!noOverlap(sh)) overlapN++;
      });
    });
    ok(placedN + unplacedN === totalIn,
      '板件守恒：排版 ' + placedN + ' + 未排 ' + unplacedN + ' = ' + totalIn + ' 件');
    ok(overlapN === 0, '全部大板零重叠（异常 ' + overlapN + ' 张）');
    ok(overflowN === 0, '全部大板行带总高 ≤ 可用区（锯台可还原，超界板 ' + overflowN + ' 张）');
  }
}

console.log('\n=== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ===');
process.exit(fail ? 1 : 0);
