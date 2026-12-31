/* ============================================================
 * test_m105_lock_followup.js — M1-105 一键锁定后接续下发（方案A）+ 权限门槛
 * 覆盖：admin/designer 弹「直接下发本单 / 回订单管理并勾选本单」；
 *       workshop/sales 无订单管理操作权限，锁定后保持原 toast，不弹窗不跳转；
 *       切页清理弹窗；复用既有下发确认与合规过滤。
 * 运行：node test/test_m105_lock_followup.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = o => ({ ok: true, json: async () => o });

const order = {
  id: 99, order_no: '261230-105', source: 'import', customer: '测试客户', address: '测试小区',
  designer: '', status: '排版中', due_date: '', remark: '',
  mat_ready: JSON.stringify({ '混油': { ready: 1, at: '' } }),
  lock_trace: JSON.stringify([{ act: 'lock', t: '2026-12-31 09:00', by: 'tester' }]),   /* M1-111 下发前置：排版已一键锁定 */
  saw_done: 0, cnc_cut: 0, cut_stats: '', area_stats: '',
};
const proj = {
  params: { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5, lockFill: true },
  orderName: 'M1-105权限门槛测试单',
  groups: [{
    key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
    parts: [
      { id: 'p1', pid: '105_001', name: '板件1', L: 400, W: 300, T: 18, material: '测试材质', color: '', grain: '', grainGroup: '', data: {} },
      { id: 'p2', pid: '105_002', name: '板件2', L: 400, W: 300, T: 18, material: '测试材质', color: '', grain: '', grainGroup: '', data: {} },
    ],
    boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false }],
    sheets: [{
      L: 2440, W: 1220, label: '第1张', locked: false, cut: false,
      parts: [
        { id: 'p1', pid: '105_001', name: '板件1', L: 400, W: 300, T: 18, material: '测试材质', color: '', grain: '', grainGroup: '', data: {}, x: 5, y: 5, w: 400, h: 300, rot: false },
        { id: 'p2', pid: '105_002', name: '板件2', L: 400, W: 300, T: 18, material: '测试材质', color: '', grain: '', grainGroup: '', data: {}, x: 450, y: 5, w: 400, h: 300, rot: false },
      ],
      free: [{ x: 5, y: 309, w: 2430, h: 906 }], remnants: [], util: 0.08, usedArea: 240000, waste: 2736800,
    }],
    unplaced: [], removed: [], movedOut: [], pending: [], util: 0.08, grainNotes: [],
  }],
  openKey: '18mm|测试材质|电子锯', clip: [], snapshots: [], routeWrites: [],
  filter: null, search: null, groupFilter: '',
};

async function runCase(role) {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  const errors = [];
  dom.window.addEventListener('error', e => errors.push(e.message));
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.confirm = () => true; dom.window.confirm = () => true;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) }; dom.window.XLSX = global.XLSX;

  const calls = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { /* 非 JSON body */ }
    calls.push({ p, body, method: (init && init.method) || 'GET' });
    if (p === '/api/me') return j({ user: {
      id: 1, username: role, display_name: role, role, must_change: false,
      modules: ['orders', 'nesting', 'remnants'],
      catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
    } });
    if (p === '/api/health') return j({ version: 'V2.0.0-M1-105' });
    if (p === '/api/settings/designer-roles') return j({ roles: ['admin', 'designer'], all: ['admin', 'designer'] });
    if (p === '/api/settings/due-unlock-password') return j({ configured: false });
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0)
      return j({ orders: [Object.assign({}, order)], statuses: ['排版中', '已出料单'], route_confirmed: [99] });
    if (p === '/api/orders/99') return j({ order: Object.assign({}, order), files: [], items: [] });
    if (p === '/api/orders/99/project') {
      if (init && (init.method === 'PUT' || init.method === 'POST')) return j({ ok: true, version: 2 });
      return j({ project: { json: JSON.parse(JSON.stringify(proj)), version: 1, saved_by: 'tester', saved_at: '2026-12-30 20:00:00' } });
    }
    if (p === '/api/orders/99/lock-trace') return j({ ok: true, lock_trace: [{ act: 'lock', t: '2026-12-30 20:00:00', by: role }] });
    if (p === '/api/orders/99/status') return j({ ok: true });
    if (p === '/api/orders/dispatch') return j({ ok: true, okCount: (body.ids || []).length,
      results: (body.ids || []).map(id => ({ id, ok: true, status: '已出料单', lock_trace: [] })) });
    return j({});
  };

  const importerSrc = fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8');
  (new Function('self', importerSrc))(dom.window);
  global.Importer = dom.window.Importer;
  global.Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
  dom.window.Nesting = global.Nesting;
  delete require.cache[require.resolve(path.join(ROOT, 'public/js/app.js'))];
  delete require.cache[require.resolve(path.join(ROOT, 'public/js/nesting-page.js'))];
  require(path.join(ROOT, 'public/js/app.js'));
  require(path.join(ROOT, 'public/js/nesting-page.js'));
  global.NestingPage = dom.window.NestingPage;   /* app.js 切页时裸名调用 NestingPage.leave() */

  const wait = async (sel, ms = 4000) => { const t0 = Date.now(); while (!document.querySelector(sel) && Date.now() - t0 < ms) await sleep(20); };
  await wait('#od-tbl tbody tr[data-id="99"]');
  if (!document.getElementById('main')) throw new Error('订单管理未渲染（boot 进入登录页？）');
  await dom.window.NestingPage.open(document.getElementById('main'), 99);
  await wait('#npBtnLockAll');
  document.getElementById('npBtnLockAll').click();
  await sleep(150);
  return { dom, document, calls, errors, wait, NP: dom.window.NestingPage };
}

(async () => {
  console.log('=== M1-105 一键锁定后接续下发（方案A）===');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.split('m')[1], 10) >= 179, '前端版本 ' + ver + ' 防缓存');

  /* 1. admin：弹续操作窗 + 直接下发本单 */
  {
    const c = await runCase('admin');
    const dlg = c.document.getElementById('np-lock-next');
    ok(!!dlg && !!c.document.getElementById('np-lock-send') && !!c.document.getElementById('np-lock-pick') && !!c.document.getElementById('np-lock-later'),
      'admin 锁定后弹续操作窗，含「直接下发本单 / 回订单管理并勾选本单 / 稍后再说」');
    c.document.getElementById('np-lock-send').click();
    await c.wait('#od-dsp-ok');
    ok(!!c.document.getElementById('od-dsp-ok'), '「直接下发本单」复用既有下发确认弹窗（含合规过滤）');
    c.document.getElementById('od-dsp-ok').click();
    await sleep(100);
    const disp = c.calls.filter(x => x.p === '/api/orders/dispatch').pop();
    ok(disp && JSON.stringify(disp.body.ids) === '[99]', '确认后向 /api/orders/dispatch 下发本单 99，写入交接台账');
    ok(c.errors.length === 0, 'admin 下发链路零报错：' + (c.errors.join(' | ') || '无'));
  }

  /* 2. designer：同样有权限 */
  {
    const c = await runCase('designer');
    ok(!!c.document.getElementById('np-lock-next'), 'designer 锁定后同样弹续操作窗');
  }

  /* 3. admin：回订单管理并勾选本单 */
  {
    const c = await runCase('admin');
    c.document.getElementById('np-lock-pick').click();
    await c.wait('#od-tbl tbody tr[data-id="99"]');
    await sleep(60);
    const bar = c.document.getElementById('od-sel-bar');
    const ck = c.document.querySelector('#od-tbl tbody tr[data-id="99"] input.od-ck');
    ok(!!bar && bar.textContent.includes('已选') && bar.textContent.includes('1') && !!ck && ck.checked,
      '「回订单管理并勾选本单」切回订单列表并自动勾选本单，显示已选 1 单');
    ok(!c.document.getElementById('np-lock-next'), '回列表后锁弹窗已移除，无残留');
  }

  /* 4. workshop：默认菜单含 orders，但无订单管理操作权限 → 不弹窗不跳转 */
  {
    const c = await runCase('workshop');
    ok(!c.document.getElementById('np-lock-next'), 'workshop 锁定后不弹下发/回列表入口（车间调整拍板不受打扰）');
    ok(!c.calls.some(x => x.p === '/api/orders/dispatch'), 'workshop 锁定后未触发任何下发请求');
    const toast = c.document.body.textContent;
    ok(toast.includes('已锁定全部 2 块板件'), 'workshop 仍收到原锁定成功提示');
  }

  /* 5. sales：能看详情但无订单操作权限 → 同样不弹窗 */
  {
    const c = await runCase('sales');
    ok(!c.document.getElementById('np-lock-next'), 'sales 锁定后不弹下发/回列表入口');
  }

  /* 6. 切页清理弹窗（M1-93 防护） */
  {
    const c = await runCase('admin');
    c.NP.leave();
    ok(!c.document.getElementById('np-lock-next'), '切页 leave() 自动清理未关闭的锁定续操作弹窗');
  }

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
