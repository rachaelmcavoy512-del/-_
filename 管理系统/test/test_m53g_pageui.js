/* ============================================================
 * test_m53g_pageui.js — M1-53g 页面层六项补齐验证（2026-12-24）
 * 背景：M1-53g 提交（d44622e）只有引擎库层，管理系统页面层 nesting-page.js
 *       六处改动全部漏落盘（patch 部分成功教训）——本测试锁住页面层存在性，
 *       防止再次出现「引擎做了、界面看不到」的半成品交付。
 * 覆盖：①工具栏一键锁定全部板件（toggle）②参数避让开关 pAvoid
 *       ③纹向按钮动态化（沿{板长}——非标板 2745 必须显示 沿2745）
 *       ④卡片对纹组输入框 sh-tag-in + change 保存 ⑤对纹检查一键解锁
 *       ⑥锁定/解锁联动板件 locked/ulock 标记 + PUT 持久化含 sheetTag
 * 运行：node test/test_m53g_pageui.js（需 npm i jsdom；纯手工项目数据）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');

const mkPart = (i, extra) => Object.assign({
  id: 'p' + i, pid: '261224267_00' + i, name: '测试板件' + i, L: 400, W: 300, T: 18,
  material: '测试材质', color: '', grain: '', grainGroup: '', data: {},
}, extra || {});
const partOnSheet = (p, x) => Object.assign({}, p, { x, y: 5, w: p.L, h: p.W, rot: false });

const sheetStd = {
  L: 2440, W: 1220, label: '第1张', locked: false, cut: false,
  parts: [partOnSheet(mkPart(1), 5), partOnSheet(mkPart(2), 450)],
  free: [{ x: 5, y: 309, w: 2430, h: 906 }], remnants: [], util: 0.098, usedArea: 240000, waste: 2736800,
};
const sheetNonStd = {
  L: 2745, W: 1600, label: '第1张', locked: false, cut: false,
  parts: [partOnSheet(mkPart(3, { grainGroup: '1' }), 5)],
  free: [{ x: 5, y: 309, w: 2735, h: 1290 }], remnants: [], util: 0.045, usedArea: 120000, waste: 4272000,
};

const proj = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5, lockFill: true },
  orderName: 'M1-53g页面层测试单',
  groups: [
    {
      key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
      parts: [mkPart(1), mkPart(2)],
      boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
      sheets: [sheetStd],
      unplaced: [], removed: [], movedOut: [], pending: [], util: 0.098, grainNotes: [],
    },
    {
      key: '18mm|非标材质|电子锯', route: '电子锯', material: '非标材质', thickness: 18,
      parts: [mkPart(3, { grainGroup: '1' })],
      boards: [{ L: 2745, W: 1600, label: '2745×1600', active: true, oversizeOnly: false }],
      sheets: [sheetNonStd],
      unplaced: [], removed: [], movedOut: [], pending: [], util: 0.045, grainNotes: [],
    },
  ],
  openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [],
  filter: null, search: null, groupFilter: '',
};

let putPayloads = [];

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.confirm = () => true;
  dom.window.confirm = () => true;
  global.prompt = () => '2440,1220';
  dom.window.prompt = global.prompt;

  global.fetch = async (p, opts) => {
    if (p === '/api/orders/99') return { ok: true, json: async () => ({ order: { id: 99, order_no: '261223-267', source: 'import', status: '排版中' }, files: [], items: [] }) };
    if (p === '/api/orders/99/project') {
      if (opts && (opts.method === 'POST' || opts.method === 'PUT')) {
        /* api() 把 JSON body 放进 init.body（字符串）：{"json":"<state序列化>"} */
        const bodyObj = typeof opts.body === 'string' ? JSON.parse(opts.body) : {};
        putPayloads.push(typeof bodyObj.json === 'string' ? JSON.parse(bodyObj.json) : bodyObj);
        return { ok: true, json: async () => ({ ok: true, version: putPayloads.length + 1 }) };
      }
      return { ok: true, json: async () => ({ project: { json: proj, version: 1, saved_by: 'tester', saved_at: '2026-12-24T20:00:00' } }) };
    }
    return { ok: true, json: async () => ({}) };
  };

  const importerSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'lib', 'importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;
  global.Nesting = require(path.join(ROOT, 'public', 'js', 'lib', 'nesting.js'));
  dom.window.Nesting = global.Nesting;
  require(path.join(ROOT, 'public', 'js', 'nesting-page.js'));
  const NP = dom.window.NestingPage;

  const mainEl = document.getElementById('main');
  await NP.open(mainEl, 99);

  const $ = (sel) => document.querySelector(sel);
  const html = mainEl.innerHTML;

  /* ① 工具栏一键锁定全部板件 */
  const lockBtn = $('#npBtnLockAll');
  ok(!!lockBtn && /一键锁定全部板件/.test(lockBtn.textContent), '① 工具栏含「🔒 一键锁定全部板件」按钮');

  /* ② 参数设置弹窗含避让开关，默认勾选（avoidMove 未设置 !== false） */
  ok(!!$('#pAvoid'), '② 参数设置弹窗含「移动板件时自动避让」开关(pAvoid)');
  $('#npBtnParams').click();
  ok($('#pAvoid').checked === true, '② 避让开关默认勾选（avoidMove 未设置时视为开启）');
  $('#pAvoid').checked = false;
  $('#pOk').click();

  /* ③ 纹向按钮动态化：非标板 2745×1600 必须显示「纹:沿2745」（硬编码版只可能显示 沿2440/沿1220） */
  ok(/纹:沿2745/.test(html), '③ 纹向按钮动态化：2745×1600 板显示「纹:沿2745」');
  ok(/纹:沿2440/.test(html), '③ 纹向按钮动态化：2440×1220 板显示「纹:沿2440」');
  ok(!/'1220' : '2440'/.test(html) && !/沿1220/.test(html), '③ 旧硬编码文案（沿1220/沿2440）已清除');

  /* ④ 卡片对纹组输入框 + change 保存 */
  const tagIns = document.querySelectorAll('.sh-tag-in');
  ok(tagIns.length >= 2 && tagIns[0].getAttribute('placeholder') === '对纹组', '④ 每张卡片含「对纹组」输入框(sh-tag-in)');
  tagIns[0].value = '对纹A组-备注';
  tagIns[0].dispatchEvent(new dom.window.Event('change', { bubbles: true }));

  /* ⑤ 对纹检查弹窗含一键解锁 + 解锁动作联动标记 */
  ok(!!$('#gcUnlockAll'), '⑤ 对纹检查弹窗含「🔓 一键解锁全部对纹板件」按钮');
  const nonStdGroup = proj.groups[1];
  const grainPart = nonStdGroup.sheets[0].parts[0];
  grainPart.locked = true; grainPart.ulock = true;   // 模拟一键排版后默认锁定的对纹件
  $('#npBtnGrainChk').click();
  $('#gcUnlockAll').click();
  ok(grainPart.locked === false && grainPart.ulock === undefined, '⑤ 一键解锁全部对纹板件：locked/ulock 双标记清除');

  /* ⑥ 一键锁定全部板件 toggle */
  const allParts = [];
  proj.groups.forEach(g => g.sheets.forEach(sh => sh.parts.forEach(p => allParts.push(p))));
  $('#npBtnLockAll').click();
  ok(allParts.every(p => p.locked === true && p.ulock === true), '⑥ 一键锁定全部：全部板件 locked+ulock 双标记');
  $('#npBtnLockAll').click();   // 全部已锁定 → confirm(默认true) → 全部解锁
  ok(allParts.every(p => p.locked === false && p.ulock === undefined), '⑥ 再点一次=全部解锁（confirm 确认后 locked/ulock 清除）');

  /* ④续 防抖保存（1200ms）后 PUT payload 持久化含 sheetTag */
  await new Promise(r => setTimeout(r, 2000));
  const saved = putPayloads.some(d => {
    const g0 = d && d.groups ? d : (typeof d.json === 'string' ? JSON.parse(d.json) : d);
    return g0.groups && g0.groups.some(g => (g.sheets || []).some(sh => sh.sheetTag === '对纹A组-备注'));
  });
  ok(saved, '④ 对纹组输入随项目保存：云端 PUT payload 含 sh.sheetTag');

  console.log('\n===== M1-53g 页面层：' + pass.length + ' 过 / ' + fail.length + ' 败 =====');
  if (fail.length) { console.log('失败项：' + fail.join('；')); process.exit(1); }
}

main().catch(e => { console.error('测试崩溃：', e); process.exit(1); });
