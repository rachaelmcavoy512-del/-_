/* ============================================================
 * test_graincluster.js — 对纹组排版测试
 * 规则（v1.0.7，对齐车间实际做法）：
 *  1. 整组打包成一块组合件：首选「长边沿大板长度方向串接」
 *     （2320×282×2→4644×282；159×602×4→每件横放→2420×159）
 *  2. 不做跨板分段！串联块需要多长的大板由用户在规格池添加（如 4650×1220）
 *  3. 串联放不下 → 退回纵排（纹路对齐、沿 Y 叠放）→ 再不行退回单件
 *  4. params.grainCluster=false 总开关关闭 → 全部单件
 * 运行：node test/test_graincluster.js
 * ============================================================ */
const Nesting = require('../public/js/lib/nesting.js');

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
}
function run(name, items, boards, params) {
  const P = Object.assign({ kerf: 4, minRemnant: 100, rotatable: true }, params || {});
  const r = Nesting.nestParts(Nesting.expandParts(items), boards, P);
  const errs = r.sheets.map(sh => Nesting.validateSheet(sh, P.kerf)).filter(Boolean);
  return Object.assign(r, { errs: errs });
}

console.log('===== 1. 对纹1样例：2320×282×2 串联 4644×282 → 4650×1220 大板（不拆分） =====');
{
  const r = run('t', [
    { id: 'a1', name: 'A1', L: 2320, W: 282, grain: '竖纹', grainGroup: '对纹1', qty: 1 },
    { id: 'a2', name: 'A2', L: 2320, W: 282, grain: '竖纹', grainGroup: '对纹1', qty: 1 },
    { id: 'n1', name: 'N1', L: 800, W: 400, grain: '', qty: 2 },
  ], [{ id: 'b0', L: 2440, W: 1220 }, { id: 'b1', L: 4650, W: 1220, oversizeOnly: true }]);
  ok(!r.errs.length, '无重叠/无超界' + (r.errs.length ? '：' + r.errs.join(';') : ''));
  ok(!r.unplaced.length, '全部排上');
  const clu = [];
  r.sheets.forEach(sh => sh.parts.forEach(p => { if (p.grainGroup === '对纹1') clu.push(p); }));
  ok(clu.length === 2, '对纹1 两件都在');
  const on4650 = r.sheets.filter(sh => sh.L === 4650 && sh.parts.some(p => p.grainGroup === '对纹1'));
  ok(on4650.length === 1, '整组串在 4650 大板上（未拆成两张 2440）');
  const c = clu[0], d = clu[1];
  ok(c.rot === false && d.rot === false, '竖纹件未旋转');
  ok(Math.abs(c.y - d.y) < 0.01 && Math.abs((d.x - (c.x + c.w)) - 4) < 0.01, '沿 X 串联、件间锯缝 4mm');
}

console.log('===== 2a. 对纹3样例：159×602×4 横纹 → 每件横放 602×159 串联 2420×159 =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '横纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '横纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c3', name: 'C3', L: 159, W: 602, grain: '横纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c4', name: 'C4', L: 159, W: 602, grain: '横纹', grainGroup: '对纹3', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上且无重叠');
  const clu = [];
  r.sheets[0].parts.forEach(p => { if (p.grainGroup === '对纹3') clu.push(p); });
  ok(clu.length === 4, '四件同板');
  ok(clu.every(p => p.rot === true && p.w === 602 && p.h === 159), '每件横放（602×159，纹沿宽602=大板纹方向）');
  clu.sort((a, b) => a.x - b.x);
  let serial = true;
  for (let i = 1; i < clu.length; i++) {
    if (Math.abs((clu[i].x - (clu[i - 1].x + clu[i - 1].w)) - 4) > 0.01) serial = false; // 件间锯缝 4
  }
  ok(serial && Math.abs(clu[0].x) < 0.01, '按清单顺序沿 X 首尾串接');
  ok(r.sheets.length === 1, '只用一张 2440 板');
}

console.log('===== 2b. 同尺寸竖纹：159×602×4 竖纹 → 纹沿大板纹，每件 159×602 不旋转（M1-26 守卫） =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3b', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3b', qty: 1 },
    { id: 'c3', name: 'C3', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3b', qty: 1 },
    { id: 'c4', name: 'C4', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3b', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上且无重叠');
  const clu = [];
  r.sheets[0].parts.forEach(p => { if (p.grainGroup === '对纹3b') clu.push(p); });
  ok(clu.length === 4, '四件同板');
  ok(clu.every(p => p.rot === false && p.w === 159 && p.h === 602), '每件 159×602 未旋转（竖纹 L=159 沿大板纹方向，不再被长边串接转 90°）');
  ok(r.sheets.length === 1, '只用一张 2440 板');
}

console.log('===== 3. 对纹2样例：2425×39×2 串联 4854 无板可放 → 退回纵排 2425×82 =====');
{
  const r = run('t', [
    { id: 'd1', name: 'D1', L: 2425, W: 39, grain: '竖纹', grainGroup: '对纹2', qty: 1 },
    { id: 'd2', name: 'D2', L: 2425, W: 39, grain: '竖纹', grainGroup: '对纹2', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上且无重叠');
  const clu = r.sheets[0].parts.filter(p => p.grainGroup === '对纹2');
  ok(clu.length === 2 && clu.every(p => p.rot === false), '两件同板、未旋转');
  ok(Math.abs(clu[0].x - clu[1].x) < 0.01 && Math.abs((clu[1].y - clu[0].y) - 43) < 0.01, '沿 Y 纵排、件间锯缝 4mm');
}

console.log('===== 4. 无长板时对纹1 退回纵排 2320×568 =====');
{
  const r = run('t', [
    { id: 'a1', name: 'A1', L: 2320, W: 282, grain: '竖纹', grainGroup: '对纹1', qty: 1 },
    { id: 'a2', name: 'A2', L: 2320, W: 282, grain: '竖纹', grainGroup: '对纹1', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上（不丢件）');
  const clu = r.sheets[0].parts.filter(p => p.grainGroup === '对纹1');
  ok(clu.length === 2 && Math.abs((clu[1].y - clu[0].y) - 286) < 0.01, '纵排 282+4+282');
}

console.log('===== 5. 串联块后普通件可补进剩余空间 =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'f1', name: 'F1', L: 150, W: 600, grain: '', qty: 3 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上');
  ok(r.sheets.length === 1, '对纹块与普通件同板混排');
}

console.log('===== 6. 横纹组串接 =====');
{
  const r = run('t', [
    { id: 'h1', name: 'H1', L: 800, W: 300, grain: '横纹', grainGroup: '对纹5', qty: 1 },
    { id: 'h2', name: 'H2', L: 800, W: 300, grain: '横纹', grainGroup: '对纹5', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上');
  const clu = r.sheets[0].parts.filter(p => p.grainGroup === '对纹5');
  ok(clu.length === 2, '同板相邻');
}

console.log('===== 7. 对纹开关关闭 → 全部按单件排版 =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }], { grainCluster: false });
  const packed = r.sheets.some(sh => sh.parts.some(p => /组合/.test(p.name)));
  ok(!packed, '没有组合件');
  ok(!r.errs.length && !r.unplaced.length, '全部排上');
}

console.log('===== 8. 大板纹沿短边模式：组块整体转置 =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }], { sheetGrain: 'short' });
  ok(!r.errs.length && !r.unplaced.length, '全部排上且无重叠');
  const clu = r.sheets[0].parts.filter(p => p.grainGroup === '对纹3');
  ok(clu.length === 2, '两件同板');
}

console.log('===== 9. 重排保持：renestSheet 不拆散对纹组 =====');
{
  const first = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'f1', name: 'F1', L: 400, W: 300, grain: '', qty: 2 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  const sh = first.sheets[0];
  const tmp = Nesting.renestSheet(sh, [], { kerf: 4, minRemnant: 100, rotatable: true });
  const clu = tmp.parts.filter(p => p.grainGroup === '对纹3');
  ok(clu.length === 2, '重排后组内两件仍在同一板');
  ok(!Nesting.validateSheet(tmp, 4), '重排后无重叠');
  clu.sort((a, b) => a.x - b.x || a.y - b.y);
  const dx = Math.abs(clu[1].x - clu[0].x), dy = Math.abs(clu[1].y - clu[0].y);
  ok(dx < 0.01 || dy < 0.01, '组内相对位置保持（串联或纵排姿态不变）');
}

console.log('===== 10. 单件超尺不入组，其余照常打包 =====');
{
  const r = run('t', [
    { id: 'c1', name: 'C1', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'c2', name: 'C2', L: 159, W: 602, grain: '竖纹', grainGroup: '对纹3', qty: 1 },
    { id: 'big', name: 'BIG', L: 2430, W: 1215, grain: '', grainGroup: '对纹3', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length, '无重叠');
  ok(r.sheets.some(sh => sh.parts.some(p => p.name === 'BIG')) || (r.unplaced || []).some(u => u.item.name === 'BIG'), '超尺单件按单件处理（未阻塞整组）');
  const packedSheet = r.sheets.find(sh => sh.parts.filter(p => p.grainGroup === '对纹3' && p.name !== 'BIG').length === 2);
  ok(!!packedSheet, '其余两件照常打包同板');
}

console.log('===== 11. 混合长宽比组 → 纹路对齐串接（不做长边规则） =====');
{
  const r = run('t', [
    { id: 'm1', name: 'M1', L: 1000, W: 300, grain: '竖纹', grainGroup: '对纹6', qty: 1 },
    { id: 'm2', name: 'M2', L: 300, W: 1000, grain: '竖纹', grainGroup: '对纹6', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上');
  const clu = [];
  r.sheets.forEach(sh => sh.parts.forEach(p => { if (p.grainGroup === '对纹6') clu.push(p); }));
  ok(clu.length === 2, '两件同板');
  ok(clu[0].rot === clu[1].rot, '组内纹路朝向一致');
}

console.log('===== 12. 无对纹标记回归：排版行为不受影响 =====');
{
  const r = run('t', [
    { id: 'p1', name: 'P1', L: 1200, W: 600, grain: '', qty: 2 },
    { id: 'p2', name: 'P2', L: 900, W: 500, grain: '', qty: 2 },
    { id: 'p3', name: 'P3', L: 2400, W: 300, grain: '竖纹', qty: 1 },
  ], [{ id: 'b0', L: 2440, W: 1220 }]);
  ok(!r.errs.length && !r.unplaced.length, '全部排上且无重叠');
  ok(r.sheets.length === 2, '用板数符合预期（实际 ' + r.sheets.length + '）');
}

console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
process.exit(fail ? 1 : 0);
