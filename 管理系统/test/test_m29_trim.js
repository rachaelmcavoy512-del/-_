/* M1-29 大板修边测试：开料参数新增「大板修边 (mm)」——四边各修掉此宽度，板件永不排进修边区
 * 引擎：nestParts params.trim（默认 0 兼容既有调用）；页面默认 5。
 * 运行：node test/test_m29_trim.js
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const Nesting = require(path.join(__dirname, '..', 'public', 'js', 'lib', 'nesting.js'));

const BOARDS = [{ id: 'b0', L: 2440, W: 1220, label: '2440×1220' }];
const BASE = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', sheetGrain: 'long', grainCluster: false };

function place(items, params) {
  const g = { key: 'g', material: 'm', thickness: '18', parts: items, boards: BOARDS.map(b => Object.assign({}, b, { active: true })), sheets: [], unplaced: [], removed: [] };
  return Nesting.nestParts(Nesting.expandParts(g.parts), BOARDS, Object.assign({}, BASE, params || {}));
}

/* ① 修边 5：板件必须在 (5,5)~(2435,1215) 之内 */
console.log('=== 1. trim=5：板件全部避开四边 5mm 修边带 ===');
{
  const items = [
    { id: 'a1', pid: '001', name: 'A1', L: 2430, W: 1210, T: '18', material: 'm', grain: '' },   // 可用区恰好放得下
    { id: 'a2', pid: '002', name: 'A2', L: 1200, W: 600, T: '18', material: 'm', grain: '' },
  ];
  const r = place(items, { trim: 5 });
  const ps = [];
  r.sheets.forEach(sh => ps.push.apply(ps, sh.parts));
  ok(ps.length === 2, '两件全部落位（实际 ' + ps.length + '）');
  ok(ps.every(p => p.x >= 5 && p.y >= 5 && p.x + p.w <= 2435.01 && p.y + p.h <= 1215.01),
    '所有板件坐标都在修边带内 (x≥5, y≥5, 右≤2435, 下≤1215)');
  ok(ps.some(p => p.name === 'A1' && Math.abs(p.x - 5) < 0.01 && Math.abs(p.y - 5) < 0.01), '最大可用件 A1 从 (5,5) 起排');
}

/* ② 修边 5：超出可用区的件不排入（原朝向和对调朝向都超） */
console.log('=== 2. trim=5：侵入修边区的尺寸不落位 ===');
{
  const items = [{ id: 'b1', pid: '001', name: 'B1', L: 2435, W: 1210, T: '18', material: 'm', grain: '' }];   // 2435 > 2440-10=2430
  const r = place(items, { trim: 5 });
  ok(r.unplaced.length === 1 && r.sheets.length === 0, '2435×1210 在可用区 2430×1210 放不下 → 未排');
}

/* ③ 默认不带 trim（兼容既有调用/旧项目）：行为与修边前一致 */
console.log('=== 3. 不传 trim（默认 0）：与历史行为一致 ===');
{
  const items = [{ id: 'c1', pid: '001', name: 'C1', L: 2435, W: 1210, T: '18', material: 'm', grain: '' }];
  const r = place(items);
  ok(r.sheets.length === 1 && r.sheets[0].parts[0] && Math.abs(r.sheets[0].parts[0].x) < 0.01,
    '不传 trim：2435×1210 仍可整板利用（从 (0,0) 起排）');
}

/* ④ 修边 5 + 锯缝：两件连排在可用区内，件间仍有锯缝 */
console.log('=== 4. trim=5：多件连排不越界 ===');
{
  const items = [];
  for (let i = 1; i <= 3; i++) items.push({ id: 'd' + i, pid: '00' + i, name: 'D' + i, L: 800, W: 600, T: '18', material: 'm', grain: '' });
  const r = place(items, { trim: 5 });
  const ps = [];
  r.sheets.forEach(sh => ps.push.apply(ps, sh.parts));
  ok(ps.length === 3, '三件全部落位');
  ok(ps.every(p => p.x >= 5 && p.y >= 5 && p.x + p.w <= 2435.01 && p.y + p.h <= 1215.01), '三件都在修边带内');
  let ov = 0;
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j];
    if (a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01) ov++;
  }
  ok(ov === 0, '三件互不重叠（含锯缝间距）');
}

/* ⑤ 修边超上限：防呆钳制到 200mm，不崩溃 */
console.log('=== 5. trim=700（超上限）：钳制到 200、正常落位不崩溃 ===');
{
  const items = [{ id: 'e1', pid: '001', name: 'E1', L: 600, W: 400, T: '18', material: 'm', grain: '' }];
  const r = place(items, { trim: 700 });
  const ps = [];
  r.sheets.forEach(sh => ps.push.apply(ps, sh.parts));
  ok(r.unplaced.length === 0 && ps.length === 1, '超上限被钳制，不崩溃（600×400 在可用区 2040×820 内落位）');
  ok(ps.length === 1 && ps[0].x >= 200 && ps[0].y >= 200, '按钳制后的 200mm 修边起排');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
