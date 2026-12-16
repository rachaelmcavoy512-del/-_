/* 测试 nesting.js：构造模拟订单 + 真实规模数据，验证刀式约束、利用率、性能 */
const N = require('../public/js/lib/nesting.js');

// 确定性伪随机
let seed = 12345;
function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }

function genParts(n, maxL, maxW, grainRatio) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    const L = Math.round(200 + rnd() * (maxL - 200));
    const W = Math.round(80 + rnd() * (maxW - 80));
    parts.push({ id: 'P' + i, name: '板件' + i, L, W, qty: 1, grain: rnd() < grainRatio ? '竖纹' : '' });
  }
  return parts;
}

function checkGuillotine(sheet, kerf) {
  // 简化校验：无重叠 + 板内
  const err = N.validateSheet({ parts: sheet.parts, L: sheet.L, W: sheet.W }, kerf);
  return err;
}

function run(label, parts, boards, params) {
  const t0 = Date.now();
  const items = N.expandParts(parts);
  const res = N.nestParts(items, boards, params);
  const ms = Date.now() - t0;
  let fail = 0;
  for (const sh of res.sheets) {
    const e = checkGuillotine(sh, params.kerf);
    if (e) { fail++; console.log('  ✗', sh.label, e); }
  }
  const remn = res.sheets.reduce((s, sh) => s + sh.remnants.length, 0);
  console.log(`[${label}] 板件${items.length} → 用板${res.sheets.length}张 | 综合利用率 ${(res.score * 100).toFixed(1)}% | 未排${res.unplaced.length} | 重叠错误${fail} | 余料区${remn} | 耗时${ms}ms`);
  return res;
}

console.log('=== 测试1：常规 2440×1220 板，500 件 ===');
run('T1', genParts(500, 2440, 1220, 0.7),
  [{ id: 'b1', L: 2440, W: 1220, label: '2440×1220' }], { kerf: 4, minRemnant: 100 });

console.log('=== 测试2：非标大板 5700×1300（木皮条场景） ===');
const t2parts = [];
for (let i = 0; i < 100; i++) t2parts.push({ id: 'V' + i, name: '见光板' + i, L: 2800 + Math.round(rnd() * 500), W: 100 + Math.round(rnd() * 200), qty: 1, grain: '竖纹' });
run('T2', t2parts, [{ id: 'b2', L: 5700, W: 1300, label: '5700×1300' }], { kerf: 4, minRemnant: 100 });

console.log('=== 测试3：真实规模 936 件、混合厚度分组 ===');
const groups = { '15': 183, '18': 90, '9': 211, '5': 164, '4.8': 156, '12': 68, '22': 17 };
let total = 0, boards = 0, worst = 1;
for (const [t, n] of Object.entries(groups)) {
  const maxL = t === '4.8' ? 2400 : 2440, maxW = t === '4.8' ? 640 : 1220;
  const r = run('组' + t + 'mm', genParts(n, maxL, maxW, 0.9),
    [{ id: 'g' + t, L: 2440, W: 1220, label: '2440×1220×' + t }], { kerf: 4, minRemnant: 100 });
  total += r.sheets.length; boards += n; worst = Math.min(worst, r.score);
}
console.log(`合计用板 ${total} 张 / ${boards} 件，最差组利用率 ${(worst * 100).toFixed(1)}%`);

console.log('=== 测试4：单板重排（锁定保持） ===');
const items = N.expandParts([{ id: 'A', name: 'A', L: 800, W: 400, grain: '' }]);
const res4 = N.nestParts(items, [{ id: 'b', L: 2440, W: 1220 }], { kerf: 4 });
const sh = res4.sheets[0];
sh.parts[0].locked = true;
// 再加两个移动件
const extra = N.expandParts([{ id: 'B', name: 'B', L: 600, W: 500, grain: '' }, { id: 'C', name: 'C', L: 1000, W: 300, grain: '' }]);
const re = N.renestSheet(sh, extra, { kerf: 4 });
const err = checkGuillotine(re, 4);
const pA = re.parts.find(p => p.id === 'A');
const pA0 = sh.parts[0];
console.log(`锁定1件不动: ${pA && pA.x === pA0.x && pA.y === pA0.y ? '✓' : '✗'}`);
console.log(`重排后板件数: ${re.parts.length}(期望3) | 错误: ${err || '无'} | 未排: ${re.unplaced.length}`);

console.log('=== 测试5：超大件无法放置 → 未排原因 ===');
const res5 = N.nestParts(N.expandParts([{ id: 'X', name: '超大件', L: 6000, W: 2800, grain: '竖纹' }]),
  [{ id: 'b', L: 5700, W: 1300 }], { kerf: 4 });
console.log(`未排数: ${res5.unplaced.length}, 原因: ${res5.unplaced[0] ? res5.unplaced[0].reason : '-'}`);

console.log('=== 测试6：纹理旋转规则（600×1300 在 1220 宽板上必须旋转才放得下） ===');
const mk6 = grain => ({ id: 'P6', name: '件6', L: 600, W: 1300, grain });
const r6 = N.nestParts(N.expandParts([{ id: 'P6', name: '件6', L: 600, W: 1300, grain: '无纹理' }]),
  [{ id: 'b', L: 2440, W: 1220 }], { kerf: 4 });
console.log(`无纹理 → 旋转后放入: ${r6.sheets.length === 1 && r6.sheets[0].parts[0].rot ? '✓' : '✗'}`);
const r6h = N.nestParts(N.expandParts([{ id: 'P6', name: '件6', L: 600, W: 1300, grain: '横纹' }]),
  [{ id: 'b', L: 2440, W: 1220 }], { kerf: 4 });
console.log(`横纹 → 可对调放入: ${r6h.sheets.length === 1 && r6h.sheets[0].parts[0].rot ? '✓' : '✗'}`);
const r6v = N.nestParts(N.expandParts([{ id: 'P6', name: '件6', L: 600, W: 1300, grain: '竖纹' }]),
  [{ id: 'b', L: 2440, W: 1220 }], { kerf: 4 });
console.log(`竖纹 → 不旋转放不进 → 未排: ${r6v.unplaced.length === 1 && !r6v.sheets.length ? '✓' : '✗'}`);
const r6n = N.nestParts(N.expandParts([{ id: 'P6', name: '件6', L: 600, W: 1300, grain: '无纹理' }]),
  [{ id: 'b', L: 2440, W: 1220 }], { kerf: 4, rotatable: false });
console.log(`关闭参数后 无纹理也放不进: ${r6n.unplaced.length === 1 ? '✓' : '✗'}`);

console.log('=== 测试7：超尺专用板规则 ===');
const g7 = [
  { id: 'OV', name: '超尺件', L: 2689, W: 599, grain: '竖纹' },
  { id: 'S1', name: '常规件1', L: 600, W: 500, grain: '' },
  { id: 'S2', name: '常规件2', L: 600, W: 500, grain: '' },
];
const boards7 = [
  { id: 'b1', L: 2440, W: 1220 },
  { id: 'b3', L: 2800, W: 1220, oversizeOnly: true },
];
const r7 = N.nestParts(N.expandParts(g7), boards7, { kerf: 4 });
const ov7 = r7.sheets.find(s => s.parts.some(p => p.id === 'OV'));
console.log(`超尺件落在2800×1220: ${ov7 && ov7.L === 2800 ? '✓' : '✗'} | 2800板上只有它(超尺专用): ${ov7.parts.length === 1 ? '✓' : '✗ ' + ov7.parts.length + '件'} | 常规件全在2440: ${r7.sheets.filter(s => s.L === 2440).reduce((n, s) => n + s.parts.length, 0) === 2 ? '✓' : '✗'}`);
const boards7b = [
  { id: 'b1', L: 2440, W: 1220 },
  { id: 'b3', L: 2800, W: 1220, oversizeOnly: false },
];
const r7b = N.nestParts(N.expandParts(g7), boards7b, { kerf: 4 });
const ov7b = r7b.sheets.find(s => s.parts.some(p => p.id === 'OV'));
console.log(`放开「仅超尺」后 2800板可补排常规件: ${ov7b.parts.length > 1 ? '✓ (' + ov7b.parts.length + '件)' : '✗'} | 总用板 ${r7.sheets.length}→${r7b.sheets.length} 张`);
