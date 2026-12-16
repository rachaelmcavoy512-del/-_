/* ============================================================
 * test_m37_sawtree.js — SAW 刀式树格式回归（M1-37）
 * 事故：树结尾多写空段 "), )"（=((rows),) ），锯台解析走偏——每层节点拆成独立样图
 * （整板+行带+每块小板各一张）、整板转 90°、下刀程序碎片化漏切、样图顺序重排。
 * 修复：与木搜云原版逆向样例逐字符一致 = (((row1),(row2),...))
 * 运行：node test_m37_sawtree.js
 * ============================================================ */
'use strict';
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

const SawExport = require('../public/js/lib/sawexport.js');
const seqOf = p => p.seq;

console.log('=== 1. 树格式与木搜云原版样例逐字符一致 ===');
{
  const t1 = SawExport.buildPatternTree([[{ seq: 36 }, { seq: 37 }, { seq: 38 }]], seqOf);
  ok(t1 === '(((36,37,38)))', '单行带：(((36,37,38)))（实际 ' + t1 + '）');
  const t2 = SawExport.buildPatternTree([[{ seq: 1 }, { seq: 2 }, { seq: 3 }], [{ seq: 4 }], [{ seq: 5 }, { seq: 6 }]], seqOf);
  ok(t2 === '(((1,2,3),(4),(5,6)))', '多行带：(((1,2,3),(4),(5,6)))（实际 ' + t2 + '）');
  /* 对照逆向文档原版样例的结构（行带括号层级） */
  const doc = '(((10,11,12,13,14,15),(16,17,18,19,20,21),(22,23,24,25,26,27),(28,29,30,31,32,33,34,35,36,37,38,39,40),(41)))';
  const t3 = SawExport.buildPatternTree([
    [{ seq: 10 }, { seq: 11 }, { seq: 12 }, { seq: 13 }, { seq: 14 }, { seq: 15 }],
    [{ seq: 16 }, { seq: 17 }, { seq: 18 }, { seq: 19 }, { seq: 20 }, { seq: 21 }],
    [{ seq: 22 }, { seq: 23 }, { seq: 24 }, { seq: 25 }, { seq: 26 }, { seq: 27 }],
    [{ seq: 28 }, { seq: 29 }, { seq: 30 }, { seq: 31 }, { seq: 32 }, { seq: 33 }, { seq: 34 }, { seq: 35 }, { seq: 36 }, { seq: 37 }, { seq: 38 }, { seq: 39 }, { seq: 40 }],
    [{ seq: 41 }],
  ], seqOf);
  ok(t3 === doc, '五行带样例与原版样例结构逐字符一致');
}

console.log('=== 2. 禁止复发：不得出现尾逗号空段 / 空段 / 非三层收尾 ===');
{
  const cases = [
    [[{ seq: 1 }]],
    [[{ seq: 1 }, { seq: 2 }]],
    [[{ seq: 1 }], [{ seq: 2 }], [{ seq: 3 }], [{ seq: 4 }], [{ seq: 5 }], [{ seq: 6 }], [{ seq: 7 }]],
  ];
  cases.forEach((rows, i) => {
    const t = SawExport.buildPatternTree(rows, seqOf);
    ok(!/\,\s*\)$/.test(t), '样例' + (i + 1) + ' 无尾逗号空段');
    ok(!/\(\s*\)/.test(t) && !/\(\)/.test(t), '样例' + (i + 1) + ' 无空段 ()');
    ok(/\)\)\)$/.test(t) && /^\(\(\(/.test(t), '样例' + (i + 1) + ' 三层括号收尾/开头');
    ok(!/\}\,/.test(t) && t.indexOf(',,') < 0, '样例' + (i + 1) + ' 无连续逗号');
  });
}

console.log('=== 3. buildSawText 全链：树文本来自同一函数（宁海朱总口径） ===');
{
  /* 构造两块板的组，验证 PTNR 行文本与 buildPatternTree 输出一致 */
  const parts = [];
  for (let i = 1; i <= 4; i++) parts.push({ id: 'p' + i, pid: String(i), name: '板件' + i, L: 600, W: 400, T: '18', material: 'm', grain: '', data: {} });
  const g = {
    key: 'm|18', material: 'm', thickness: '18',
    parts,
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
    sheets: [{
      id: 'S1', L: 2440, W: 1220, locked: false,
      parts: parts.map((p, i) => ({ id: 'p' + (i + 1), pid: String(i + 1), name: p.name, x: 5 + i * 404, y: 5, w: 400, h: 600, rot: false })),
      free: [], remnants: [],
    }],
    unplaced: [], removed: [], movedOut: [], util: 0,
  };
  const text = SawExport.buildSawText([g], { batchName: 'T', kerf: 4, trim: 5, fileName: 'T.SAW' });
  const treeLine = text.split('\r\n').find(l => l.indexOf('PTNR') === 0);
  ok(!!treeLine, 'SAW 文本含 PTNR 行');
  const tree = treeLine.slice(5);
  ok(!/\,\s*\)$/.test(tree) && /\)\)\)$/.test(tree), 'PTNR 树 ' + tree + ' 为标准格式（无尾逗号空段）');
}

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
