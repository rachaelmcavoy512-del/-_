/* ============================================================
 * test_m62_lockfreeze.js — M1-62 两个用户反馈修复（2026-12-24）
 * ①纹向跨重排保留：手动切换的单板 grainDir 不被「一键排版全部」重置回全局默认
 * ②一键锁定=布局彻底冻结：锁定件拖拽/剪切全部拦截（修复前锁定件可拖到空位）
 * 运行：node test/test_m62_lockfreeze.js（需 npm i jsdom；纯手工项目数据）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');
const toasts = [];

const mkPart = (i) => ({
  id: 'T261224_00' + i, pid: 'T261224_00' + i, name: '测试板件' + i, L: 400, W: 300, T: 18,
  material: '测试材质', color: '', grain: '', grainGroup: '', data: {},
});
const partOnSheet = (p, x, y) => Object.assign({}, p, { x, y, w: p.L, h: p.W, rot: false });

/* 纹向继承用例：组内 1 张板 grainDir='short'（手动切换过），重排后必须保留 */
const projGrain = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5, lockFill: true, avoidMove: true },
  orderName: 'M1-62纹向继承测试',
  groups: [{
    key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
    parts: [mkPart(1), mkPart(2), mkPart(3), mkPart(4)],
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
    sheets: [{
      L: 2440, W: 1220, label: '第1张', locked: false, cut: false, grainDir: 'short',
      parts: [partOnSheet(mkPart(1), 5, 5), partOnSheet(mkPart(2), 450, 5), partOnSheet(mkPart(3), 900, 5), partOnSheet(mkPart(4), 1350, 5)],
      free: [], remnants: [], util: 0.16, usedArea: 480000, waste: 2496000,
    }],
    unplaced: [], removed: [], movedOut: [], pending: [], util: 0.16, grainNotes: [],
  }],
  openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [],
  filter: null, search: null, groupFilter: '',
};

/* 锁定冻结用例：整板锁定 */
const projLock = JSON.parse(JSON.stringify(projGrain));
projLock.orderName = 'M1-62锁定冻结测试';
projLock.groups[0].sheets[0].grainDir = null;
projLock.groups[0].sheets[0].parts.forEach(p => { p.locked = true; p.ulock = true; });

async function boot(proj) {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.CSS = { escape: s => String(s) };   // jsdom 无 CSS API（refreshSelection 用到，m41/m49 同款 mock）
  global.confirm = () => true;
  dom.window.confirm = () => true;
  document.elementsFromPoint = () => [];
  const svgProto = dom.window.SVGElement.prototype;
  svgProto.getBoundingClientRect = function () {
    return { left: 0, top: 0, right: 596, bottom: 300, width: 596, height: 300, x: 0, y: 0 };
  };
  global.fetch = async (p, opts) => {
    if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: 'T-1', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/99/project' && opts && opts.method === 'PUT') return { ok: true, json: async () => ({ ok: true, version: 2 }) };
    if (p === '/api/orders/99/project') return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 't', saved_at: 'x' } }) };
    return { ok: true, json: async () => ({}) };
  };
  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  /* jsdom 坑：多次 boot 必须清 require cache——第二次 require 拿到旧 dom 闭包实例 */
  const npPath = require.resolve(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  delete require.cache[npPath];
  global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  /* toast 是单例 div#fms-toast（textContent 覆盖式）——直接读 DOM */
  global.__lastToast = () => {
    const t = document.getElementById('fms-toast');
    return t ? t.textContent : '';
  };
  await dom.window.NestingPage.open(document.getElementById('main'), 99);
  await new Promise(r => setTimeout(r, 200));
  return dom;
}

async function main() {
  /* ===== ① 纹向跨重排保留 ===== */
  let dom = await boot(projGrain);
  const shBefore = projGrain.groups[0].sheets[0];
  ok(shBefore.grainDir === 'short', '① 前置：旧板手动纹向 grainDir=short');
  document.getElementById('npBtnNestAll').click();   // 一键排版全部（全组重排）
  await new Promise(r => setTimeout(r, 100));
  const shAfter = projGrain.groups[0].sheets[0];
  ok(shAfter && shAfter.grainDir === 'short', '① 重排后新板 grainDir 仍=short（不被全局 long 重置）');
  ok((projGrain.groups[0].sheets[0].parts || []).length === 4, '① 重排后板件守恒（4 件全在板上）');
  dom.window.close();

  /* ===== ② 锁定冻结：拖拽拦截 ===== */
  toasts.length = 0;
  dom = await boot(projLock);
  const sh = projLock.groups[0].sheets[0];
  const p1 = sh.parts[0];
  const rectEl = document.querySelector('.sh-part-rect[data-id="T261224_001"]');
  ok(!!rectEl, '② 前置：锁定件 SVG 存在');
  const down = new dom.window.MouseEvent('pointerdown', { bubbles: true, clientX: 30, clientY: 30, button: 0 });
  rectEl.dispatchEvent(down);
  const mv = new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 130, clientY: 30 });
  rectEl.dispatchEvent(mv);
  const up = new dom.window.MouseEvent('pointerup', { bubbles: true, clientX: 130, clientY: 30 });
  rectEl.dispatchEvent(up);
  await new Promise(r => setTimeout(r, 100));
  ok(p1.x === 5 && p1.y === 5, '② 锁定件拖拽后坐标不变（5,5 原地不动）');
  ok(/已冻结|锁定/.test(global.__lastToast()), '② 拖拽被拦截并弹「布局已冻结」提示');

  /* ===== ②续 锁定剪切拦截 ===== */
  const ppCut = document.getElementById('ppCut');
  // 选中 p1（点 SVG rect 触发选中），再点面板剪切
  rectEl.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await new Promise(r => setTimeout(r, 50));
  ppCut.click();
  await new Promise(r => setTimeout(r, 50));
  ok(sh.parts.some(x => x.id === 'T261224_001'), '② 锁定件剪切被拦截（件仍在板上）');
  ok(/已冻结|锁定/.test(global.__lastToast()), '② 剪切被拦截并弹「布局已冻结」提示');

  console.log('\n===== M1-62 锁定冻结+纹向继承：' + pass.length + ' 过 / ' + fail.length + ' 败 =====');
  if (fail.length) { console.log('失败项：' + fail.join('；')); process.exit(1); }
}

main().catch(e => { console.error('测试崩溃：', e); process.exit(1); });
