/* ============================================================
 * test_m62_fillfull.js — M1-62 满板优先引擎回填（用户 2026-12-24 确认立项，默认关）
 * 场景复刻：订单 261223-267 第 35/36 张（18mm|双面板木皮多层板木皮2）——
 *   基线引擎贪心排 5+3（前板 59%、末板 35.9%），手动可排 7+1（前板 68.1%）。
 *   满板优先开启后应把末板件回迁前板 → 前板更满/末板更轻（目标 7+1）。
 * 运行：node test/test_m62_fillfull.js（纯引擎测试，不依赖页面）
 * ============================================================ */
const path = require('path');
const Nesting = require(path.join(__dirname, '..', 'public', 'js', 'lib', 'nesting.js'));

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

/* 用户场景 8 件（截图实Measure尺寸） */
const items = [
  { id: 'i1', pid: 'T1', name: '150重锁平欧08', L: 2359, W: 625, grain: '', data: {} },
  { id: 'i2', pid: 'T2', name: '148凹见凯02', L: 2359, W: 149, grain: '', data: {} },
  { id: 'i3', pid: 'T3', name: '157凹见凯B0101', L: 808, W: 149, grain: '', data: {} },
  { id: 'i4', pid: 'T4', name: '157凹见凯B0202', L: 808, W: 149, grain: '', data: {} },
  { id: 'i5', pid: 'T5', name: '148凹边开姆板A', L: 588, W: 149, grain: '', data: {} },
  { id: 'i6', pid: 'T6', name: '148凹边开姆板B', L: 469, W: 149, grain: '', data: {} },
  { id: 'i7', pid: 'T7', name: '156凹见凯03', L: 808, W: 254, grain: '', data: {} },
  { id: 'i8', pid: 'T8', name: '156凹见凯05', L: 808, W: 800, grain: '', data: {} },
];
const boards = [{ id: 'b1', L: 2440, W: 1220, label: '2440×1220' }];
const params = { kerf: 4.5, minRemnant: 100, rotatable: true, grainCluster: true, sheetGrain: 'long', trim: 5 };

/* 几何合法性：件无重叠 + 行带总高不超可用区（锯台还原前提） */
function checkLayout(sheets) {
  const bad = [];
  for (const sh of sheets) {
    const tr = 5, K = 4.5, EPS = 0.01;
    const parts = sh.parts || [];
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      for (let j = i + 1; j < parts.length; j++) {
        const b = parts[j];
        if (a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS &&
            a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS) bad.push(sh.label + ' 重叠: ' + a.name + '/' + b.name);
      }
      if (a.x < tr - EPS || a.y < tr - EPS || a.x + a.w > sh.L - tr + EPS || a.y + a.h > sh.W - tr + EPS) bad.push(sh.label + ' 出可用区: ' + a.name);
    }
    // 行带总高（锯台还原口径）
    const bands = [];
    parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
      const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
      if (b) b.push(p); else bands.push([p]);
    });
    const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + Math.max(0, bands.length - 1) * K;
    if (stackH > sh.W - 2 * tr + EPS) bad.push(sh.label + ' 行带总高超界 ' + stackH.toFixed(1));
  }
  return bad;
}

function expand(items) {
  // 模拟页面 expandParts（id 保持）
  return items.map(it => Object.assign({ qty: 1 }, it));
}

const base = Nesting.nestParts(expand(items), boards, params);
const baseN = base.sheets.length;
const baseLastN = (base.sheets[baseN - 1].parts || []).length;
console.log('基线（默认关）：' + baseN + ' 张板，末板 ' + baseLastN + ' 件，末板利用率 ' + ((base.sheets[baseN - 1].util || 0) * 100).toFixed(1) + '%');

const full = Nesting.nestParts(expand(items), boards, Object.assign({ fillFull: true }, params));
const fullN = full.sheets.length;
const fullLastN = (full.sheets[fullN - 1].parts || []).length;
console.log('满板优先（开）：' + fullN + ' 张板，末板 ' + fullLastN + ' 件，末板利用率 ' + ((full.sheets[fullN - 1].util || 0) * 100).toFixed(1) + '%，前板件数=' + full.sheets.slice(0, -1).map(s => (s.parts || []).length).join(','));

ok(baseN >= 2, '基线排出 ' + baseN + ' 张板（复现用户场景：末板有剩余件）');
ok(fullN <= baseN, '满板优先开板数不增（' + fullN + ' ≤ ' + baseN + '）');
ok(fullLastN < baseLastN || fullN < baseN, '末板更轻或板数减少（末板 ' + fullLastN + ' < ' + baseLastN + ' 或板数 ' + fullN + ' < ' + baseN + '）');
ok(fullLastN <= 1, '目标形态：末板 ≤1 件（接近手动的 7+1）');

/* 板件守恒：8 件全部在板上，无重复无丢失 */
const allPids = [];
full.sheets.forEach(sh => (sh.parts || []).forEach(p => allPids.push(p.pid)));
const uniq = new Set(allPids);
ok(allPids.length === 8 && uniq.size === 8, '板件守恒：8 件全在板上无重复');

/* 几何合法性：无重叠/不出可用区/行带总高不超界（锯台还原前提） */
const bad = checkLayout(full.sheets);
ok(!bad.length, '满板优先结果几何合法（无重叠/不出可用区/行带总高不超界）' + (bad.length ? '：' + bad.join('；') : ''));

/* 基线几何也合法（回归保护） */
const badBase = checkLayout(base.sheets);
ok(!badBase.length, '基线结果几何合法（回归保护）' + (badBase.length ? '：' + badBase.join('；') : ''));

/* score 重算正确（回填撤板后总利用率同步） */
ok(full.score > 0 && full.score <= 1, 'score 重算合法（' + (full.score * 100).toFixed(1) + '%）');

console.log('\n===== M1-62 满板优先：' + pass.length + ' 过 / ' + fail.length + ' 败 =====');
if (fail.length) { console.log('失败项：' + fail.join('；')); process.exit(1); }
