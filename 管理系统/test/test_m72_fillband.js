/* M1-72 满板优先回填行带安全 + 汇总产线分段编号（用户 2026-12-26 确认）
   事故：订单 261203-187 开满板优先 → 19 件被 sawFixOverflow 退回未排（fillFrontSheets
   迁移试算落到 renestSheet 贪心自由矩形兜底 → 非行带布局 → 收尾按行带语义判超界）。
   修复：renestSheet bandOnly（回填禁非行带兜底）+ fillFrontSheets 双保险 stackH 校验；
   buildWorkbook 汇总「第几张」改产线分段编号（电子锯/雕刻机各自 1..N，与排版图同口径）。 */
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
global.XLSX = require(path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js'));
const PrintView = require(path.join(ROOT, 'public', 'js', 'lib', 'printview.js')).PrintView;

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

/* ===== 用例1：真实数据（261203-187 · 27mm混油实木芯 39件）满板优先开=零超界退回 ===== */
console.log('1. 真实数据回归（fixture_m72_27mm.json）：满板优先开启必须零退回');
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture_m72_27mm.json'), 'utf8'));
const params0 = Object.assign({}, fx.params, { fillFull: false });
const paramsOn = Object.assign({}, fx.params, { fillFull: true });
const boards = fx.boards.map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.L + '×' + b.W, oversizeOnly: !!b.oversizeOnly }));
const items = Nesting.expandParts(fx.items);

const countEvicted = function (res, params) {
  let n = 0;
  (res.sheets || []).forEach(sh => { n += Nesting.sawFixOverflow(sh, params.kerf, params, true).evicted.length; });
  return n;
};
const countParts = function (res) {
  return (res.sheets || []).reduce((s, sh) => s + (sh.parts || []).length, 0) + (res.unplaced || []).length;
};

const off = Nesting.nestParts(items, boards, params0);
const on = Nesting.nestParts(items, boards, paramsOn);
ok(countEvicted(off, params0) === 0, '满板优先关：sawFixOverflow 退回=0（基线不变）');
ok(countEvicted(on, paramsOn) === 0, '满板优先开：sawFixOverflow 退回=0（M1-72 核心修复）');
ok(countParts(off) === fx.items.length && countParts(on) === fx.items.length, '两种模式板件守恒（39件全在板上或未排清单）');
ok(countParts(on) - (on.unplaced || []).length === fx.items.length, '满板优先开：39件全部落板（零未排）');
ok((on.sheets || []).length <= (off.sheets || []).length, '满板优先开：板数(' + on.sheets.length + ')不高于关(' + off.sheets.length + ')——回填仍有效');

/* 满板优先开的每张板都须是行带结构（bandStackH ≤ 可用高）——直接断言，不依赖 sawFixOverflow */
let allBand = true;
(on.sheets || []).forEach(function (sh) {
  const bands = [];
  sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
    const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
    if (b) b.push(p); else bands.push([p]);
  });
  const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * paramsOn.kerf;
  if (stackH > sh.W - 2 * paramsOn.trim + 0.01) allBand = false;
});
ok(allBand, '满板优先开：全部板行带总高 ≤ 可用高（锯台可还原口径）');

/* ===== 用例2：bandOnly 单元——renestSheet 六策略失败时禁走贪心兜底 ===== */
console.log('2. renestSheet bandOnly：六策略装不下 → 报放不下，绝不产出自由矩形布局');
{
  /* 构造：一块 1220×1220 小板 + 两件 800×600（行带重排第二件放不进同带余高，
     六策略整板重排装不下两件，贪心矩形法却能把第二件塞进第一件右侧竖条） */
  const sheet = { id: 's1', specId: 'sp1', label: '第1张', L: 1220, W: 1220, parts: [] };
  const two = [
    { id: 'a', pid: 'a', name: 'A', L: 800, W: 600, grain: '无纹理', grainGroup: '', data: {} },
    { id: 'b', pid: 'b', name: 'B', L: 400, W: 580, grain: '无纹理', grainGroup: '', data: {} },
  ];
  const trim = 0, kerf = 4.5;
  const rBand = Nesting.renestSheet(sheet, two, { kerf, trim, bandOnly: true, sheetGrain: 'long' });
  /* 行带式：A 放带1（800×600），带2 从 y=604.5 起高 580 → 总高 604.5+580=1184.5 ≤ 1220 装得下?
     —— 不预设立场：bandOnly 结果要么全放下（行带几何），要么 unplaced 非空，绝不出现
     「parts 全放置但 y 互相嵌套」的非行带形态 */
  const placed = rBand.parts || [];
  const bands = [];
  placed.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
    const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
    if (b) b.push(p); else bands.push([p]);
  });
  const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * kerf;
  if (placed.length === two.length) {
    ok(stackH <= 1220 + 0.01, 'bandOnly 全放置时行带总高(' + stackH.toFixed(1) + ')≤可用高(' + (1220 - 2 * trim) + ')——行带结构');
  } else {
    ok((rBand.unplaced || []).length > 0 && placed.length < two.length, 'bandOnly 装不下时如实报未排（' + (rBand.unplaced || []).length + '件），不硬塞');
  }
  /* 对照：不带 bandOnly 的贪心兜底允许自由矩形布局（既有行为不回归）——只断言不抛异常 */
  const rFree = Nesting.renestSheet(sheet, two, { kerf, trim, sheetGrain: 'long' });
  ok(rFree && typeof rFree.parts !== 'undefined', '不带 bandOnly：手动场景贪心兜底行为保留（不抛异常）');
}

/* ===== 用例3：fillFrontSheets 双保险——构造「贪心可塞入但行带超界」的迁移被拒绝 ===== */
console.log('3. fillFrontSheets 双保险：迁移结果行带超界 → 拒绝采纳（板保持原样）');
{
  /* 末板一件小件，前板已是两条满高行带——贪心矩形法可把小件塞进带1右侧竖条空隙
     （y 嵌套），bandOnly 下六策略装不下 → 迁移放弃 → 前板 parts 数不变 */
  const front = {
    id: 'f1', specId: 'sp', label: '第1张', L: 2440, W: 1220, parts: [
      { id: 'p1', pid: 'p1', name: '大件1', x: 0, y: 0, w: 1200, h: 600, rot: false, L: 1200, W: 600, grain: '无纹理', grainGroup: '', data: {} },
      { id: 'p2', pid: 'p2', name: '大件2', x: 1204.5, y: 0, w: 1200, h: 600, rot: false, L: 1200, W: 600, grain: '无纹理', grainGroup: '', data: {} },
      { id: 'p3', pid: 'p3', name: '大件3', x: 0, y: 604.5, w: 1200, h: 600, rot: false, L: 1200, W: 600, grain: '无纹理', grainGroup: '', data: {} },
      { id: 'p4', pid: 'p4', name: '大件4', x: 1204.5, y: 604.5, w: 1200, h: 600, rot: false, L: 1200, W: 600, grain: '无纹理', grainGroup: '', data: {} },
    ],
    free: [], locked: false, usedArea: 4 * 1200 * 600, util: 4 * 1200 * 600 / (2440 * 1220), remnants: [], waste: 0,
  };
  const last = {
    id: 'f2', specId: 'sp', label: '第2张', L: 2440, W: 1220, parts: [
      { id: 'q1', pid: 'q1', name: '小件', x: 0, y: 0, w: 300, h: 100, rot: false, L: 300, W: 100, grain: '无纹理', grainGroup: '', data: {} },
    ],
    free: [], locked: false, usedArea: 30000, util: 30000 / (2440 * 1220), remnants: [], waste: 0,
  };
  const sheets = [front, last];
  const p72 = { kerf: 4.5, trim: 0, fillFull: true, sheetGrain: 'long' };
  Nesting._internals && typeof Nesting._internals.newSheet === 'function';
  /* fillFrontSheets 未导出——经 nestParts 触发不便构造，直接验证引擎导出与 bandOnly 组合行为：
     用 renestSheet(front, [小件], bandOnly) 复算迁移可行性（与 fillFrontSheets 试算同路径） */
  const trial = Nesting.renestSheet(front, [{ id: 'q1', pid: 'q1', name: '小件', L: 300, W: 100, grain: '无纹理', grainGroup: '', data: {} }], Object.assign({}, p72, { bandOnly: true }));
  const nAfter = (trial.parts || []).length;
  if (nAfter === 5) {
    /* 若行带重排真能装下 5 件：校验行带总高不超界（bandOnly 保证） */
    const bands = [];
    trial.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
      const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
      if (b) b.push(p); else bands.push([p]);
    });
    const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * 4.5;
    ok(stackH <= 1220 + 0.01, '迁移试算（bandOnly）装下5件时行带总高(' + stackH.toFixed(1) + ')≤1210——双保险口径');
  } else {
    ok((trial.unplaced || []).length > 0, '前板满载时迁移试算如实报放不下（贪心塞缝路径被禁）');
  }
}

/* ===== 用例4：buildWorkbook 汇总「第几张」产线分段编号 ===== */
console.log('4. 汇总 sheet 第几张：电子锯/雕刻机各自 1..N（与排版图同口径）');
{
  const XLSX = global.XLSX;
  const mk = function (key, route, nSheets, nParts) {
    const sheets = [];
    for (let i = 0; i < nSheets; i++) sheets.push({ label: '第' + (i + 1) + '张', L: 2440, W: 1220, util: 0.5, parts: [{ id: 'x', pid: 'x', name: '板件', x: 0, y: 0, w: 100, h: 100, rot: false, qr: '' }].slice(0, nParts), remnants: [] });
    return { key: key, route: route, thickness: '18mm', sheets };
  };
  const groups = [
    mk('18mm|混油多层板|电子锯', '', 3),      // 电子锯 3 张 → 第1~3张
    mk('18mm|欧松板|电子锯', '', 2),          // 电子锯 4~5张
    mk('9mm|多层板|雕刻机', '', 2),           // 雕刻机 1~2张
    mk('18mm|实木芯|电子锯', '', 1),          // 电子锯 6张
    mk('12mm|多层板|雕刻机', '', 2),          // 雕刻机 3~4张
  ];
  const wb = PrintView.buildWorkbook(groups, '测试订单');
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets['汇总'], { header: 1 });
  const rows = aoa.slice(1);
  const sawNos = rows.filter(r => r[1] === '电子锯').map(r => parseInt(String(r[2]).replace(/[^0-9]/g, ''), 10));
  const cncNos = rows.filter(r => r[1] === '雕刻机').map(r => parseInt(String(r[2]).replace(/[^0-9]/g, ''), 10));
  ok(sawNos.length === 6 && sawNos.join(',') === '1,2,3,4,5,6', '电子锯 6 张编号 1~6 连续（实际: ' + sawNos.join(',') + '）');
  ok(cncNos.length === 4 && cncNos.join(',') === '1,2,3,4', '雕刻机 4 张编号 1~4 连续（实际: ' + cncNos.join(',') + '）');
  /* 与界面 sheetNos 同口径核对：电子锯第4张 = 第二个锯组的第一张板 */
  const row4 = rows.filter(r => r[1] === '电子锯')[3];
  ok(row4[0] === '18mm|欧松板|电子锯', '电子锯第4张对应「18mm|欧松板|电子锯」组第1张（分组列=' + row4[0] + '）');
}

console.log('\n========== M1-72 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
process.exit(fail ? 1 : 0);
