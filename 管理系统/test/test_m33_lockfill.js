/**
 * test_m33_lockfill.js — M1-33 锁定板补排（fillSheets 引擎纯函数）回归
 *
 * 背景（用户 2026-12-11 需求）：锁定板件重排后，其所在大板只保留锁定件，剩余空间不排其它件。
 * 新增开料参数「锁定板补排」开关（params.lockFill）：开启后 nestGroup 把未排件+新板上的
 * 小板件回填进这些板的空隙（引擎 fillSheets：面积升序、最佳适配、doPlace 语义更新 free）。
 * 对纹件（grainGroup）不参与——邻接由组块逻辑管理；对纹分段互斥（excl）在 fillSheets 内校验。
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

const P = { kerf: 4.5, minRemnant: 100, rotatable: true, trim: 5, grainCluster: false, sheetGrain: 'long' };

/** 构造一张"含锁定件裁板保留"板：锁定件 1200×600 在 (5,5)，free=可用区挖去它 */
function targetWithLocked() {
  const sh = { id: 'T1', L: 2440, W: 1220, label: '第1张', parts: [], free: [{ x: 5, y: 5, w: 2430, h: 1210 }] };
  const locked = { pid: 'L1', id: 'L1', name: '锁定件', x: 5, y: 5, w: 1200, h: 600, rot: false, L: 1200, W: 600, locked: true };
  sh.parts.push(locked);
  const next = [];
  sh.free.forEach(fr => next.push.apply(next, Nesting._internals.subtractRect(fr, locked, P.kerf)));
  sh.free = next;
  return sh;
}

console.log('=== 1. 基本回填：小件塞进锁定件旁的空隙 ===');
{
  const sh = targetWithLocked();
  const items = [
    { pid: 'A1', id: 'A1', name: '小板A', L: 1180, W: 600, grain: '', data: {} },   // 恰好塞右侧
    { pid: 'A2', id: 'A2', name: '小板B', L: 1180, W: 596, grain: '', data: {} },   // 塞下排
    { pid: 'A3', id: 'A3', name: '超大件', L: 2500, W: 600, grain: '', data: {} },  // 超板长，放不下
  ];
  const r = Nesting.fillSheets([sh], items, P);
  ok(r.placedCount === 2, '回填 2/3 件（超大件放不下）');
  ok(sh.parts.length === 3, '目标板现有 锁定件+2 回填件');
  const a1 = sh.parts.find(p => p.id === 'A1'), a2 = sh.parts.find(p => p.id === 'A2');
  ok(!!a1 && a1.x >= 5 && a1.y >= 5, '小板A 落在可用区内（起点含修边偏移）');
  /* 与锁定件不重叠 */
  const lk = sh.parts[0];
  const overlap = (p) => p.x < lk.x + lk.w && lk.x < p.x + p.w && p.y < lk.y + lk.h && lk.y < p.y + p.h;
  ok(!overlap(a1) && !overlap(a2), '回填件与锁定件零重叠');
  ok(r.results.every(x => x.targetIndex === 0), 'results 记录目标板索引');
  /* free 已更新（doPlace 语义）：放置后 free 不再包含已占矩形 */
  ok(sh.free.every(fr => !(fr.x + fr.w > a1.x + 0.01 && a1.x + a1.w > fr.x + 0.01 && fr.y + fr.h > a1.y + 0.01 && a1.y + a1.h > fr.y + 0.01) ||
    fr.w < 0 || fr.h < 0), 'free 区已挖去回填件（doPlace 语义）');
}

console.log('=== 2. 纹理规则：竖纹禁转 / 横纹可对调（M1-39 行带放置语义） ===');
{
  /* 场景：已有行带占满宽度（剩余右宽 430）→ 竖放(1000宽)塞不进带尾，新行带高度也不够
     → 竖纹禁转不回填；横纹可对调（300宽×1000高）→ 行带末尾追加成功（带高随之增长） */
  const mk = (grain) => {
    const sh = { id: 'T', L: 2440, W: 1220, parts: [
      { pid: 'L1', id: 'L1', name: '占用件', x: 5, y: 5, w: 2000, h: 1000, rot: false, L: 2000, W: 1000, locked: true },
    ], free: [] };
    const r = Nesting.fillSheets([sh], [{ pid: 'V1', id: 'V1', name: '纹理件', L: 1000, W: 300, grain: grain, data: {} }], P);
    return { sh, r };
  };
  const v = mk('竖纹');
  ok(v.r.placedCount === 0, '竖纹 1000×300：带尾右宽不足、新行带高度不足、禁转 → 不回填（M1-39 行带语义）');
  const h = mk('横纹');
  ok(h.r.placedCount === 1 && h.sh.parts[1].rot === true && h.sh.parts[1].w === 300,
    '横纹同场景 → 对调后行带末尾追加（rot=true，300宽×1000高，带高随之增长）');
}

console.log('=== 3. 对纹分段互斥（excl）与多目标 ===');
{
  const t1 = { id: 'T1', L: 2440, W: 1220, parts: [{ pid: 'E0', id: 'E0', name: '段A件', x: 5, y: 5, w: 500, h: 500, rot: false, excl: 'X1' }], free: [{ x: 5, y: 5, w: 2430, h: 1210 }] };
  const t2 = { id: 'T2', L: 2440, W: 1220, parts: [], free: [{ x: 5, y: 5, w: 2430, h: 1210 }] };
  const r = Nesting.fillSheets([t1, t2], [{ pid: 'X9', id: 'X9', name: '段B件', L: 800, W: 600, grain: '', excl: 'X1', data: { xg: 'X1' } }], P);
  ok(r.placedCount === 1 && r.results[0].targetIndex === 1, '互斥段跳过 T1（已有同组段）→ 落到 T2');
}

console.log('=== 4. 面积升序：小件先排（M1-39 行带语义：小件新行带，大件追加/次带） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [], free: [] };
  const items = [
    { pid: 'B1', id: 'B1', name: '大件', L: 2000, W: 600, grain: '', data: {} },
    { pid: 'B2', id: 'B2', name: '小件', L: 600, W: 400, grain: '', data: {} },
  ];
  const r = Nesting.fillSheets([sh], items, P);
  ok(r.placedCount === 2, '两件都回填');
  const small = sh.parts.find(p => p.id === 'B2'), big = sh.parts.find(p => p.id === 'B1');
  ok(small.w === 400 && Math.abs(small.x - 5) < 0.01 && Math.abs(small.y - 5) < 0.01,
    '小件先排（面积升序）：新行带 (5,5)，无纹理件取纵向朝向（浪费最小）');
  ok(big.w === 2000 && Math.abs(big.x - 5) < 0.01 && Math.abs(big.y - 609.5) < 0.01,
    '大件紧贴堆叠新行带 (5, 609.5)——锯台可还原结构');
}

console.log('=== 5. 已落位件（带 w/h/rot）按原朝向回填 ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [], free: [{ x: 5, y: 5, w: 2430, h: 1210 }] };
  const mv = { pid: 'M1', id: 'M1', name: '已排横纹件', L: 1000, W: 300, grain: '横纹', w: 1000, h: 300, rot: false, data: {} };
  const r = Nesting.fillSheets([sh], [mv], P);
  ok(r.placedCount === 1 && sh.parts[0].w === 1000 && sh.parts[0].h === 300,
    '已落位件按 w×h 原朝向直接回填（不再重新定朝向）');
}

console.log('=== 6. M1-51 方案A：order=desc 大件优先回填（用户 2026-12-21 确认） ===');
{
  const mk2 = () => { const sh = { id: 'T', L: 2440, W: 1220, parts: [], free: [{ x: 5, y: 5, w: 2430, h: 1210 }] };
    sh.parts.push({ pid: 'L1', id: 'L1', name: '锁定件', x: 5, y: 5, w: 1200, h: 600, rot: false, L: 1200, W: 600, locked: true });
    sh.free = Nesting._internals.subtractRect(sh.free[0], sh.parts[0], P.kerf); return sh; };
  const sh = mk2();
  const items = [
    { pid: 'S1', id: 'S1', name: '小件Y', L: 300, W: 200, grain: '', data: {} },
    { pid: 'B1', id: 'B1', name: '大件X', L: 1180, W: 600, grain: '', data: {} },
  ];
  const r = Nesting.fillSheets([sh], items, P, 'desc');
  const b1 = sh.parts.find(p => p.id === 'B1'), s1 = sh.parts.find(p => p.id === 'S1');
  ok(r.placedCount === 2 && !!b1 && !!s1, 'desc：大件小件都回填');
  /* 大件面积大先处理——它选 waste 最小位（锁定件带尾 x=1209.5 waste=40.5 vs 新行带 y=609.5 waste=0.5
     → 新行带更优）；随后小件 300 宽进带尾。desc 保证大件先挑位，不被小件抢占 */
  ok(b1.y === 609.5 && Math.abs(b1.x - 5) < 0.01, 'desc：大件先处理，取得新行带最优位 (5,609.5)');
  ok(s1.x === 1209.5 && s1.y === 5, 'desc：小件后补带尾 (1209.5,5)');
  /* 对照：asc（默认）时小件先挑——小件占新行带（waste 最小位之一），大件被迫带尾 */
  const sh2 = mk2();
  const r2 = Nesting.fillSheets([sh2], JSON.parse(JSON.stringify(items)), P);
  const b2 = sh2.parts.find(p => p.id === 'B1');
  ok(r2.placedCount === 2 && b2.x === 1209.5 && b2.y === 5, 'asc（默认）：小件先挑新行带，大件落带尾——补排①语义不变');
}

console.log('=== 7. M1-51 修复：新行带校验件宽（超宽件拦截，防超界） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { pid: 'L1', id: 'L1', name: '矮占用件', x: 5, y: 5, w: 1000, h: 300, rot: false, L: 1000, W: 300, locked: true },
  ], free: [] };
  /* 超宽件 2500 宽：带尾 ✗（剩宽 1425 但 2500 太宽）、新行带此前不查宽度 → 会真放进 (5,309.5) 超出板宽 2440 */
  const r = Nesting.fillSheets([sh], [{ pid: 'W1', id: 'W1', name: '超宽件', L: 2500, W: 600, grain: '', data: {} }], P);
  ok(r.placedCount === 0, '超宽件 2500×600：新行带宽度校验拦截，不回填（防超界出板）');
  ok(!sh.parts.some(p => p.id === 'W1'), '板上无超宽件');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
