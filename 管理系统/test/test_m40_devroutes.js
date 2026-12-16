/**
 * test_m40_devroutes.js — M1-40 材质×去向分组排版回归
 *
 * 背景（用户 2026-12-15 确认）：清单转换分配了电子锯/雕刻机，但排版只按材质分组、
 * 两类件混排一张板，且去向字段没传到排版图板件上——设备全显示「锯」。
 * M1-40 改造：
 *   ① importer.groupParts 分组键加「|去向」后缀（电子锯/雕刻机各自成组、各自排版）；
 *   ② shPush/doPlace 把 route 带到排版图板件上；
 *   ③ nestGroup 支持 g.pending（去向调整的待排版件）；
 *   ④ SAW MAT 名用 thickness+material，不含 key——分组后缀不影响 SAW 字节（红线）。
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

const P = { kerf: 4.5, minRemnant: 100, rotatable: true, trim: 5, grainCluster: false, sheetGrain: 'long', grouping: 'material' };

console.log('=== 1. groupParts 按「开料去向」分组成组 ===');
{
  const parts = [
    { id: 'a1', name: '锯件1', T: 18, material: '木皮实木芯木皮1', L: 600, W: 400, grain: '', qty: 1, route: '电子锯' },
    { id: 'a2', name: '雕件1', T: 18, material: '木皮实木芯木皮1', L: 300, W: 300, grain: '', qty: 1, route: '雕刻机' },
    { id: 'a3', name: '锯件2', T: 18, material: '木皮实木芯木皮1', L: 500, W: 300, grain: '', qty: 1, route: '' },   // 空 → 电子锯
    { id: 'b1', name: '混油件', T: 9, material: '混油多层板', L: 400, W: 400, grain: '', qty: 1, route: '电子锯' },
  ];
  const gs = Importer.groupParts(parts, 'material');
  ok(gs.length === 3, '4 件 → 3 组（18mm 拆锯/雕两组 + 9mm 锯组），得到 ' + gs.length);
  const g18saw = gs.find(g => g.key === '18mm|木皮实木芯木皮1|电子锯');
  const g18cnc = gs.find(g => g.key === '18mm|木皮实木芯木皮1|雕刻机');
  ok(!!g18saw && g18saw.parts.length === 2 && g18saw.route === '电子锯', '18mm 电子锯组 2 件（含空去向件）');
  ok(!!g18cnc && g18cnc.parts.length === 1 && g18cnc.route === '雕刻机', '18mm 雕刻机组 1 件');
  // 排序：混油最前，同材质同厚度锯组在雕组前
  ok(gs[0].key.indexOf('9mm|混油') === 0, '混油仍排最前（材质第一排序不变）');
  const iSaw = gs.indexOf(g18saw), iCnc = gs.indexOf(g18cnc);
  ok(iSaw >= 0 && iCnc >= 0 && iSaw < iCnc, '同材质同厚度：电子锯组排在雕刻机组前');
}

console.log('=== 2. 去向字段传到排版图板件（shPush 路径） ===');
{
  const parts = [
    { id: 'c1', name: '雕件A', T: 18, material: '木皮1', L: 600, W: 400, grain: '', qty: 1, route: '雕刻机' },
    { id: 'c2', name: '锯件A', T: 18, material: '木皮1', L: 500, W: 300, grain: '', qty: 1, route: '电子锯' },
  ];
  const res = Nesting.nestParts(Nesting.expandParts(parts), [{ id: 'b0', L: 2440, W: 1220, label: '2440x1220' }], P);
  const all = [];
  res.sheets.forEach(sh => sh.parts.forEach(p => all.push(p)));
  const c1 = all.find(p => p.pid === 'c1'), c2 = all.find(p => p.pid === 'c2');
  ok(c1 && c1.route === '雕刻机', 'shPush 落位板件带 route=雕刻机');
  ok(c2 && c2.route === '电子锯', 'shPush 落位板件带 route=电子锯');
}

console.log('=== 3. fillSheets（doPlace 路径）与 renestSheet 保留去向 ===');
{
  // fillSheets：待排版件带 data.route → doPlace 落位应保留
  const sh = { id: 'T', L: 2440, W: 1220, parts: [], free: [] };
  const items = [{ id: 'd1', pid: 'd1', name: '回填雕件', L: 600, W: 200, grain: '', data: { route: '雕刻机' } }];
  const r = Nesting.fillSheets([sh], items, P);
  ok(r.placedCount === 1 && sh.parts[0].route === '雕刻机', 'fillSheets 回填件带 route=雕刻机');
  // renestSheet：板上已有件重排后 route 不丢
  const sh2 = { id: 'T2', L: 2440, W: 1220, parts: [
    { id: 'e1', pid: 'e1', name: '雕件B', x: 5, y: 5, w: 600, h: 400, rot: false, L: 600, W: 400, grain: '', grainGroup: '', route: '雕刻机', excl: '' },
    { id: 'e2', pid: 'e2', name: '锯件B', x: 609.5, y: 5, w: 500, h: 400, rot: false, L: 500, W: 400, grain: '', grainGroup: '', route: '电子锯', excl: '' },
  ], free: [] };
  const tmp = Nesting.renestSheet(sh2, [], P);
  const e1 = tmp.parts.find(p => p.pid === 'e1');
  ok(e1 && e1.route === '雕刻机', 'renestSheet 重排后已有件 route 保留');
}

console.log('=== 4. 归一/自愈对带 route 板件无影响（几何不受新字段干扰） ===');
{
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { id: 'f2', pid: 'f2', name: 'B', x: 5, y: 5, w: 300, h: 400, rot: false, L: 300, W: 400, grain: '', grainGroup: '', route: '雕刻机', excl: '' },
    { id: 'f1', pid: 'f1', name: 'A', x: 309.5, y: 5, w: 400, h: 400, rot: false, L: 400, W: 400, grain: '', grainGroup: '', route: '电子锯', excl: '' },
  ], free: [] };
  const n = Nesting.normalizeSawOrder(sh, 4.5, P);
  const ordered = sh.parts.slice().sort((a, b) => a.x - b.x).map(p => p.pid).join(',');
  ok(n === 1 && ordered === 'f1,f2', '带 route 板件照常归一（长降序 400→300）');
  const fx = Nesting.sawFixOverflow(sh, 4.5, P, false);
  ok(fx.overflow === false && sh.parts.length === 2, '自愈不误伤：未超界板零退件');
  ok(sh.parts.every(p => p.route), '归一/自愈后 route 全部保留');
}

console.log('=== 5. SAW MAT 名不含去向（分组后缀不影响 SAW 字节口径） ===');
{
  const SawExport = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
  const gSaw = { key: '18mm|木皮1|电子锯', route: '电子锯', thickness: 18, material: '木皮1', parts: [], sheets: [
    { L: 2440, W: 1220, label: '第1张', parts: [
      { id: 's1', pid: 's1', name: '件1', x: 5, y: 5, w: 500, h: 400, rot: false, L: 500, W: 400, grain: '', grainGroup: '', route: '电子锯', excl: '' },
    ], free: [], remnants: [] },
  ] };
  const gCnc = { key: '18mm|木皮1|雕刻机', route: '雕刻机', thickness: 18, material: '木皮1', parts: [], sheets: [
    { L: 2440, W: 1220, label: '第1张', parts: [
      { id: 't1', pid: 't1', name: '雕件', x: 5, y: 5, w: 300, h: 300, rot: false, L: 300, W: 300, grain: '', grainGroup: '', route: '雕刻机', excl: '' },
    ], free: [], remnants: [] },
  ] };
  let sawText = '';
  try {
    /* 页面层口径（与导出按钮一致）：导出前按 sheetDev 过滤——M1-40 后 sheetDev=组去向，雕刻机组整体不进 SAW */
    const sawOnly = [gSaw, gCnc].filter(g => (g.route || '电子锯') !== '雕刻机');
    sawText = SawExport.buildSawText(sawOnly, { kerf: 4.5, trim: 5, batchName: 'T' }) || '';
  } catch (e) { sawText = ''; ok(false, 'buildSawText 异常: ' + e.message); }
  ok(sawText.indexOf('18mm木皮1-') >= 0, 'MAT 名 = 厚度+材质（无去向后缀）');
  ok(sawText.indexOf('电子锯') < 0 && sawText.indexOf('雕刻机') < 0, 'SAW 文本不含「去向」字样（与改造前口径一致）');
  ok(sawText.indexOf('件1') >= 0 && sawText.indexOf('雕件') < 0, 'SAW 只含电子锯组板件、雕刻机组不进 SAW');
}

console.log('=== 6. renestSheet 组合块拆回崩溃修复（用户 2026-12-15 报告：对纹件挪不动且无提示） ===');
{
  /* 场景：目标板有 2 个锁定对纹件（上带占满）+ 1 个未锁定同组对纹件（参与重排），
     移入第 3 件同组对纹件 → moving 含 2 件同组 → packGrainClusters 产出组合块。
     修复前：expandClusters 收到裸板对象（无 .sheets）→ TypeError → 浏览器静默失败。 */
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { id: 'k1', pid: 'k1', name: 'A1', x: 5, y: 5, w: 1080, h: 454, rot: false, L: 1080, W: 454, grain: '竖纹', grainGroup: '对纹9', locked: true, excl: '' },
    { id: 'k2', pid: 'k2', name: 'A2', x: 1089.5, y: 5, w: 810, h: 454, rot: false, L: 810, W: 454, grain: '竖纹', grainGroup: '对纹9', locked: true, excl: '' },
    { id: 'g1', pid: 'g1', name: 'B1', x: 5, y: 463.5, w: 500, h: 454, rot: false, L: 500, W: 454, grain: '竖纹', grainGroup: '对纹9', locked: false, excl: '' },
  ], free: [] };
  const item = { id: 'g2', pid: 'g2', name: 'B2', L: 810, W: 454, grain: '竖纹', grainGroup: '对纹9', data: {} };
  let trial = null, threw = null;
  try {
    trial = Nesting.renestSheet(sh, [item], { kerf: 4.5, trim: 5, grainCluster: true, minRemnant: 100, rotatable: true, sheetGrain: 'long' });
  } catch (e) { threw = e; }
  ok(!threw, '组合块拆回不再抛 TypeError' + (threw ? '（异常: ' + threw.message + '）' : ''));
  ok(trial && (trial.parts.some(p => p.pid === 'g2') || (trial.unplaced || []).length > 0),
    '移入件要么落位要么如实报未排（不再静默丢失）');
  const g1kept = trial && (trial.parts.some(p => p.pid === 'g1') || (trial.unplaced || []).some(u => u.item && u.item.pid === 'g1'));
  ok(g1kept, '目标板原有对纹件不丢失（落位或报未排）');
  ok(trial && trial.parts.length + (trial.unplaced || []).length === 4, '板件守恒（3 原有 + 1 移入 = 4）');
}

// 7. 幽灵组合块根治（用户 2026-12-15 报告"恢复并重排没用"）：unplaced 永挂真实件 + 拆回单放
{
  // 7a. 组合块放不下 → 拆回子件逐个试放（整块 1894.5 放不进两个碎片，拆开 1080/810 全落位）
  const sh = { id: 'T', L: 2440, W: 1220, parts: [
    { id: 'l1', pid: 'l1', name: '锁定1', x: 5, y: 5, w: 1080, h: 454, rot: false, L: 1080, W: 454, grain: '竖纹', grainGroup: '', locked: true },
    { id: 'l2', pid: 'l2', name: '锁定2', x: 1089.5, y: 5, w: 810, h: 454, rot: false, L: 810, W: 454, grain: '竖纹', grainGroup: '', locked: true },
    { id: 'l3', pid: 'l3', name: '锁定3', x: 1904, y: 5, w: 487, h: 454, rot: false, L: 487, W: 454, grain: '竖纹', grainGroup: '', locked: true },
    { id: 'l4', pid: 'l4', name: '锁定4', x: 1100, y: 463.5, w: 487, h: 454, rot: false, L: 487, W: 454, grain: '竖纹', grainGroup: '', locked: true },
  ], free: [] };
  const trial = Nesting.renestSheet(sh, [
    { id: 'a1', pid: 'a1', name: '对纹A(1080)', L: 1080, W: 454, grain: '竖纹', grainGroup: '对纹X', data: {} },
    { id: 'a2', pid: 'a2', name: '对纹B(810)', L: 810, W: 454, grain: '竖纹', grainGroup: '对纹X', data: {} },
  ], P);
  const a1 = (trial.parts || []).find(p => p.pid === 'a1'), a2 = (trial.parts || []).find(p => p.pid === 'a2');
  ok(a1 && a2 && !(trial.unplaced || []).length,
    '组合块 1894.5 放不下 → 拆回单件 1080/810 全部落位（旧逻辑整块退未排成幽灵）');
  // 7b. unplaced 永挂真实件（expandClusters 原地替换——引用陷阱根治）
  const allReal = (trial.unplaced || []).every(u => !u.item || String(u.item.pid).indexOf('__gc') !== 0) &&
    (trial.parts || []).every(p => String(p.pid).indexOf('__gc') !== 0);
  ok(allReal, '排版结果与未排清单均无伪件（__gc 组合块不外泄）');
  // 7c. 真放不下时 unplaced 是真实板件且带原因（如 861 版场景：锁定占位后 810 单件也放不下）
  const sh2 = { id: 'T2', L: 2440, W: 1220, parts: [
    { id: 'm1', pid: 'm1', name: '占位大件', x: 5, y: 5, w: 2430, h: 900, rot: false, L: 2430, W: 900, grain: '', grainGroup: '', locked: true },
  ], free: [] };
  const trial2 = Nesting.renestSheet(sh2, [
    { id: 'b1', pid: 'b1', name: '对纹C(810)', L: 810, W: 454, grain: '竖纹', grainGroup: '对纹Y', data: {} },
  ], P);
  ok((trial2.unplaced || []).length === 1 && (trial2.unplaced[0].item || {}).pid === 'b1' && (trial2.unplaced[0].item || {}).name === '对纹C(810)',
    '真放不下：未排清单挂真实板件（名字/规格可恢复重排），绝不出现【对纹X】n件组合伪件');
}

console.log('=== 8. 锁定板补排不让行带长高（用户 2026-12-15 报告"恢复并重排没用"根因） ===');
{
  /* 真实场景还原：3050×1220 含锁定件裁板保留（两条 349 高对纹带），
     补排件里有 2499×24 长条与 89 高小件——旧行为把高件追加到矮行带末尾产生交错行带，
     锯台逐带切割必切坏邻带 → 收尾护栏退件 → 「恢复并重排」永远同样结果。 */
  const sh = { id: 'T', L: 3050, W: 1220, parts: [
    { id: 'k1', pid: 'k1', name: '对纹A', x: 5, y: 5, w: 1296, h: 349, rot: false, L: 1296, W: 349, grain: '', grainGroup: '', locked: true },
    { id: 'k2', pid: 'k2', name: '对纹B', x: 5, y: 358.5, w: 2987, h: 349, rot: false, L: 2987, W: 349, grain: '', grainGroup: '', locked: true },
  ], free: [] };
  const items = [
    { id: 's1', pid: 's1', name: '收口条1', L: 2499, W: 24, grain: '', grainGroup: '', data: {} },
    { id: 's2', pid: 's2', name: '收口条2', L: 2499, W: 24, grain: '', grainGroup: '', data: {} },
    { id: 't1', pid: 't1', name: '小横件', L: 1035, W: 89, grain: '', grainGroup: '', data: {} },
  ];
  const r = Nesting.fillSheets([sh], items, P);
  ok(r.placedCount === 3, '补排 3 件全部落位（旧行为高件塞矮带后被护栏退件）');
  /* 行带不交错：按 y 排序的相邻行带，上一带最深件底边不得越过下一带顶边 */
  const bands = [];
  sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
    const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
    if (b) b.push(p); else bands.push([p]);
  });
  bands.sort((a, b) => a[0].y - b[0].y);
  const interleave = [];
  for (let i = 0; i < bands.length - 1; i++) {
    const bot = Math.max.apply(null, bands[i].map(p => p.y + p.h));
    if (bot > bands[i + 1][0].y + 0.01) interleave.push(i);
  }
  ok(interleave.length === 0, '行带零交错（锯台逐带还原安全），行带数 ' + bands.length);
  const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * P.kerf;
  ok(stackH <= sh.W - 2 * P.trim + 0.01, '行带总高 ' + stackH.toFixed(1) + ' ≤ 可用 ' + (sh.W - 2 * P.trim) + '（护栏不再退件）');
}

console.log('=== 9. 避让重排侧块与锁定件同行对齐（用户 2026-12-15 报告"避让失败:重排会超界"根因） ===');
{
  /* 真实场景还原：第41张 810+1080+487 两行对纹，拖第二行 810 左移压到邻件 →
     旧行为：锁定件两侧空区顶边=锁定件y−锯缝，与上一行 0 缝贴死 → 3 条行带 → 误报超界弹回。
     新行为：侧块顶边对齐锁定件 y，重排结果两条行带、锯缝完整。 */
  const base = { id: 'T', L: 2440, W: 1220, parts: [
    { id: 'a1', pid: 'a1', name: '对纹1(1080)', x: 5, y: 5, w: 1080, h: 454, rot: false, L: 1080, W: 454, grain: '竖纹', grainGroup: '对纹4' },
    { id: 'a2', pid: 'a2', name: '对纹2(810)', x: 1089.5, y: 5, w: 810, h: 454, rot: false, L: 810, W: 454, grain: '竖纹', grainGroup: '对纹4' },
    { id: 'a3', pid: 'a3', name: '对纹3(487)', x: 1904, y: 5, w: 487, h: 454, rot: false, L: 487, W: 454, grain: '竖纹', grainGroup: '对纹4' },
    { id: 'a4', pid: 'a4', name: '对纹4(1080)', x: 5, y: 463.5, w: 1080, h: 454, rot: false, L: 1080, W: 454, grain: '竖纹', grainGroup: '对纹4' },
    { id: 'a5', pid: 'a5', name: '对纹5(810)', x: 1089.5, y: 463.5, w: 810, h: 454, rot: false, L: 810, W: 454, grain: '竖纹', grainGroup: '对纹4' },
    { id: 'a6', pid: 'a6', name: '对纹6(487)', x: 1904, y: 463.5, w: 487, h: 454, rot: false, L: 487, W: 454, grain: '竖纹', grainGroup: '对纹4' },
  ], free: [] };
  let failN = 0, trialN = 0;
  for (const dx of [-80, -60, -30, 30, 60, 80]) {
    for (const src of ['a2', 'a5']) {   // 两行里的 810 左右挪
      const sh = JSON.parse(JSON.stringify(base));
      const q = sh.parts.find(x => x.id === src);
      q.x = Math.max(5, Math.min(sh.L - 5 - q.w, q.x + dx));
      q.locked = true;   // 拖动避让语义：拖动件锚定新位置
      const lk = sh.parts.some(o => o !== q && q.x < o.x + o.w - 0.01 && o.x < q.x + q.w - 0.01 && q.y < o.y + o.h - 0.01 && o.y < q.y + q.h - 0.01);
      if (!lk) continue;
      trialN++;
      const r = Nesting.renestSheet(sh, [], P);
      const bands = [];
      r.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
        const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
        if (b) b.push(p); else bands.push([p]);
      });
      const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + Math.max(0, bands.length - 1) * P.kerf;
      if (stackH > sh.W - 2 * P.trim + 0.01) failN++;
    }
  }
  ok(trialN >= 8, '重叠拖放场景覆盖 ' + trialN + ' 种（2440 板）');
  ok(failN === 0, '避让重排误报超界 0 种（旧行为 ' + trialN + ' 种里过半弹回）');
}

console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
process.exit(fail ? 1 : 0);
process.exit(fail ? 1 : 0);
