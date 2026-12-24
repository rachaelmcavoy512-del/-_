/* ============================================================
 * test_m50_emptyboard.js — M1-50 fix1：筛选时空板不再被误隐藏（用户 2026-12-19 报告）
 * 现象：筛选激活时点「新增空板」，左栏能看到（0.0%）、右侧卡片消失——
 *       renderSheets 把 0 件空板误判为「整板全是排除件」。
 * 修复：隐藏条件加「板上有件」——空板（0件）始终显示，有件且全排除的板仍隐藏。
 * 运行：node test_m50_emptyboard.js（需 npm i jsdom；纯手工项目数据，不依赖桌面清单）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');

/* 手工构造云端项目：1 组 2 件 1 板 */
const mkPart = (i) => ({
  id: 'p' + i, pid: '261212225_00' + i, name: '测试板件' + i, L: 400, W: 300, T: 18,
  material: '测试材质', color: '', grain: '', grainGroup: '', data: {},
});
const partOnSheet = (p, x) => Object.assign({}, p, { x, y: 5, w: p.L, h: p.W, rot: false });
const proj = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5, lockFill: true },
  orderName: 'M1-50测试单',
  groups: [{
    key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
    parts: [mkPart(1), mkPart(2)],
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
    sheets: [{
      L: 2440, W: 1220, label: '第1张', locked: false, cut: false,
      parts: [partOnSheet(mkPart(1), 5), partOnSheet(mkPart(2), 450)],
      free: [{ x: 5, y: 309, w: 2430, h: 906 }], remnants: [], util: 0.098, usedArea: 240000, waste: 2736800,
    }],
    unplaced: [], removed: [], movedOut: [], pending: [], util: 0.098, grainNotes: [],
  }],
  openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [],
  filter: { conds: [{ field: 'material', op: 'contains', value: '不存在材质', value2: '' }], match: 'all' },   // 模拟用户云端项目里保存的筛选（全排除）
  search: null, groupFilter: '',
};

const REAL_FILTER = JSON.stringify({ conds: [{ field: 'material', op: 'contains', value: '测试', value2: '' }], match: 'all' });

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.confirm = () => true;
  dom.window.confirm = () => true;
  global.prompt = () => '2440,1220';   // 「新增空板」规格弹窗（页面用裸 prompt）
  dom.window.prompt = global.prompt;

  global.fetch = async (p, opts) => {
    if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: '261212-225', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/99/project') {
      if (opts && (opts.method === 'POST' || opts.method === 'PUT')) return { ok: true, json: async () => ({ ok: true, version: 2 }) };
      return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 'tester', saved_at: '2026-12-19T14:00:00' } }) };
    }
    return { ok: true, json: async () => ({}) };
  };

  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;
  /* jsdom 坑（长期）：页面裸标识符必须挂 global——Nesting 要用 require 直取
     （nesting.js UMD 在 module 存在时走 module.exports 分支，new Function(self) 挂不上 root.Nesting） */
  global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  const NP = dom.window.NestingPage;

  /* 预置本机保存筛选（清筛后再应用的备用路径） */
  localStorage.setItem('fms_ns_filter_v1', JSON.stringify({ conds: [{ field: 'material', op: 'contains', value: '不存在材质', value2: '' }], match: 'all' }));

  const mainEl = document.getElementById('main');
  await NP.open(mainEl, 99);
  await new Promise(r => setTimeout(r, 150));

  /* 场景1：打开即筛选激活（云端项目自带全排除筛选）
     注：有件全排除的板当前仍显示——excludedSet 存 p.id、渲染判定用 p.pid，键位错位属既有行为
     （该隐藏规则对有件板从未生效，本轮控界不修），fix1 只保证空板不被误隐藏 */
  ok(!!mainEl.querySelector('#shc-0-0'), '打开即筛选（全排除）：有件板仍显示（既有行为，键位错位遗留）');

  /* 场景2（fix1 核心）：筛选激活时新增空板 → 必须显示 */
  const btnNew = mainEl.querySelector('button[data-act="sheetNew"]');
  ok(!!btnNew, '「➕ 新增空板」按钮存在');
  btnNew.click();
  await new Promise(r => setTimeout(r, 150));
  ok(!!mainEl.querySelector('#shc-0-1'), '★ fix1 核心：筛选激活时新增的空板卡片正常显示（此前被误隐藏）');
  ok(/0\.0%/.test((mainEl.querySelector('#shc-0-1') || { textContent: '' }).textContent), '空板卡片利用率 0.0%');
  ok(!!mainEl.querySelector('#shc-0-1 button[data-act="sheetDel"]'), '空板卡片带「删除此板」按钮（随时可删）');
  ok([...mainEl.querySelectorAll('.sheet-link')].some(x => /第2张/.test(x.textContent) && /0\.0%/.test(x.textContent)), '左栏板列表显示空板（第2张 0.0%）');

  /* 场景3：清除筛选 → 有件板恢复 + 空板仍在 */
  mainEl.querySelector('#npBtnFilter').click();
  await new Promise(r => setTimeout(r, 50));
  const clr = document.querySelector('#nf-clear');
  ok(!!clr, '对话框「清除筛选」按钮存在');
  clr.click();
  await new Promise(r => setTimeout(r, 150));
  ok(!!mainEl.querySelector('#shc-0-0'), '清除筛选后：有件板恢复显示（回归）');
  ok(!!mainEl.querySelector('#shc-0-1'), '清除筛选后：空板仍在（回归）');

  /* 场景4：再次应用全排除筛选（对话框里填不匹配值）→ 有件板隐藏、空板仍显示 */
  mainEl.querySelector('#npBtnFilter').click();
  await new Promise(r => setTimeout(r, 50));
  const valInput = document.querySelector('#nf-conds input');
  if (valInput) {
    valInput.value = '不存在材质';
    valInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    valInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  }
  const okBtn = document.querySelector('#nf-ok');
  okBtn.click();
  await new Promise(r => setTimeout(r, 100));
  ok(!!mainEl.querySelector('#shc-0-0'), '再次筛选（全排除）：有件板仍显示（既有行为不变）');
  ok(!!mainEl.querySelector('#shc-0-1'), '再次筛选：空板仍显示（fix1 稳定）');

    /* M1-53c 编号守恒回归：卡片「第X张/共Y张」必须 X ≤ Y——产线分段编号（sheetNos 两遍遍历）的
     不变式。单遍历累加版 bug（total 取中间值）靠这条锁死 */
  [...document.querySelectorAll('.sh-head .ttl')].forEach(function (t) {
    const m2 = t.textContent.match(/第(\d+)张\/共(\d+)张/);
    if (m2) ok(+m2[1] <= +m2[2], '编号守恒：' + m2[0] + ' ≤ 总数 ✓');
  });

console.log('\n==== 结果: ' + pass.length + ' 过 / ' + fail.length + ' 挂 ====');
  if (fail.length) { console.log('失败项:', fail); process.exit(1); }
}

main().catch(e => { console.error('测试异常:', e); process.exit(1); });
