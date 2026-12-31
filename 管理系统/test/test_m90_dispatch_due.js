/* ============================================================
 * test_m90_dispatch_due.js — 交期直锁+独立密码 / 批量下发+台账撤回 / 材质到位总表
 * 验证：① 零表结构变更，全部复用 lock_trace / mat_ready / due_date / settings
 *       ② 交期列表直选锁定、独立密码（可设 123）解锁、设计师列去铅笔
 *       ③ 多选批量下发二次确认、台账记时间、撤回无需密码
 *       ④ 材质到位一屏总表批量改与按材质汇总
 * 运行：node test/test_m90_dispatch_due.js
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

(async () => {
  console.log('=== M1-90 交期直锁 / 批量下发 / 材质总表 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  /* 1. 零表结构变更 + 独立密码不绑管理员 */
  ok(!apiSrc.includes('ALTER TABLE orders ADD COLUMN due_locked')
    && apiSrc.includes("key = 'due_unlock_pwd'")
    && apiSrc.includes("act: 'due-lock'") && apiSrc.includes("act: 'dispatch'"),
    '零新列/新表：交期锁定与下发台账全复用 lock_trace + settings');
  ok(apiSrc.includes("route('PUT', '/api/settings/due-unlock-password'")
    && apiSrc.includes('密码不能为空（可设简单密码，如 123）')
    && !apiSrc.includes("p1.length < 6")
    && appSrc.includes('交期解锁密码（1 位以上即可）'),
    '交期解锁独立密码允许 123 这类简单密码，与管理员账号无关');
  ok(apiSrc.includes("route('POST', '/api/orders/dispatch'")
    && apiSrc.includes("route('POST', '/api/orders/:id/dispatch-undo'")
    && apiSrc.includes("route('POST', '/api/orders/:id/due-lock'")
    && apiSrc.includes("route('POST', '/api/orders/:id/due-unlock'"),
    '批量下发/撤回/交期锁定/解锁接口齐备');
  ok(apiSrc.includes('订单已进入「\' + o.status + \'」，车间可能已开料，不能撤回下发'),
    '车间已开料/打包后禁止撤回下发');
  ok(parseInt(ver.split('m')[1], 10) >= 156, '前端版本 ' + ver + ' 防缓存');
  ok(!appSrc.includes('title="修改设计师">✏️') && appSrc.includes('class="od-dsg-edit" data-act="designer"'),
    '设计师列去掉铅笔，改为点名字直接改');
  ok(css.includes('.od-due-inp') && css.includes('.od-ck-col') && css.includes('.od-dsg-edit'),
    '交期编辑/勾选列/设计师编辑样式就位');

  /* 2. jsdom 端到端 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  const orders = [
    { id: 1, order_no: 'M90-A', source: 'import', customer: '甲', address: '小区A', designer: '白强',
      status: '排版中', due_date: '', remark: '', mat_ready: '', lock_trace: JSON.stringify([{ act: 'lock', t: '2026-12-29 17:00', by: 'admin' }]), saw_done: 0, cnc_cut: 0,
      cut_stats: '', area_stats: '' },
    { id: 2, order_no: 'M90-B', source: 'import', customer: '乙', address: '小区B', designer: '',
      status: '已出料单', due_date: '2026-12-28', remark: '', mat_ready: '', lock_trace: JSON.stringify([{ act: 'lock', t: '2026-12-29 17:00', by: 'admin' }]), saw_done: 0, cnc_cut: 0,
      cut_stats: '', area_stats: '' },
  ];
  const calls = [];
  const bodyOf = init => { try { return JSON.parse((init && init.body) || '{}'); } catch (e) { return {}; } };
  global.fetch = async (u, init) => {
    const p = String(u);
    const body = bodyOf(init);
    calls.push({ p: p, method: (init && init.method) || 'GET', body: body });
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'orderDetail', 'nesting'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-81' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/settings/due-unlock-password') return { ok: true, json: async () => ({ configured: true }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['排版中'], route_confirmed: [1, 2] }) };
    if (p === '/api/orders/1/due-lock') {
      orders[0].due_date = body.due_date || '';
      const t = JSON.parse(orders[0].lock_trace || '[]');
      t.push({ act: 'due-lock', due: orders[0].due_date, by: 'admin', t: '2026-12-29 18:00:00' });
      orders[0].lock_trace = JSON.stringify(t);   /* M1-111 mock 改追加：排版锁定留痕不被交期操作覆盖 */
      return { ok: true, json: async () => ({ ok: true, due_date: orders[0].due_date, lock_trace: JSON.parse(orders[0].lock_trace) }) };
    }
    if (p === '/api/orders/1/due-unlock') {
      if (body.password !== '123') return { ok: false, status: 403, json: async () => ({ error: '交期解锁密码不正确' }) };
      const t = JSON.parse(orders[0].lock_trace || '[]');
      t.push({ act: 'due-unlock', due: orders[0].due_date, by: 'admin', t: '2026-12-29 18:01:00' });
      orders[0].lock_trace = JSON.stringify(t);
      return { ok: true, json: async () => ({ ok: true, lock_trace: JSON.parse(orders[0].lock_trace) }) };
    }
    if (p === '/api/orders/dispatch') {
      const ids = body.ids || [];
      const results = ids.map(id => {
        const o = orders.find(x => x.id === id);
        if (!o) return { id: id, ok: false, error: '订单不存在' };
        o.lock_trace = JSON.stringify([{ act: 'dispatch', prev_status: o.status, by: 'admin', t: '2026-12-29 18:02:00' }]);
        o.status = '已出料单';
        return { id: id, ok: true, status: '已出料单', lock_trace: JSON.parse(o.lock_trace) };
      });
      return { ok: true, json: async () => ({ ok: true, results: results, okCount: results.filter(r => r.ok).length }) };
    }
    if (p === '/api/orders/1/dispatch-undo') {
      orders[0].status = '排版中';
      orders[0].lock_trace = JSON.stringify([{ act: 'dispatch', prev_status: '排版中', by: 'admin', t: '2026-12-29 18:02:00' },
        { act: 'dispatch-undo', prev_status: '排版中', by: 'admin', t: '2026-12-29 18:03:00' }]);
      return { ok: true, json: async () => ({ ok: true, status: '排版中', lock_trace: JSON.parse(orders[0].lock_trace) }) };
    }
    if (p.indexOf('/api/orders/') === 0 && (init && init.method) === 'PUT')
      return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const wait = async sel => {
    const t0 = Date.now();
    while (!document.querySelector(sel) && Date.now() - t0 < 4000) await sleep(20);
    return !!document.querySelector(sel);
  };
  await wait('#od-tbl tbody tr[data-id="1"]');
  await sleep(60);

  /* 3. 交期直选锁定 + 独立密码解锁 */
  const dueInp = document.querySelector('#od-tbl tr[data-id="1"] .od-due-inp');
  ok(!!dueInp && !!document.querySelector('#od-tbl tr[data-id="1"] [data-act=duelock]'),
    '未锁定交期在列表内直接给日期框 + 🔒 锁定按钮');
  dueInp.value = '2026-12-31';
  document.querySelector('#od-tbl tr[data-id="1"] [data-act=duelock]').click();
  await sleep(80);
  ok(calls.some(c => c.p === '/api/orders/1/due-lock' && c.body.due_date === '2026-12-31'),
    '选日期点锁定 → POST due-lock 保存并锁定');
  ok(!!document.querySelector('#od-tbl tr[data-id="1"] [data-act=dueunlock]'),
    '锁定后交期只读并显示 🔓 解锁按钮');
  document.querySelector('#od-tbl tr[data-id="1"] [data-act=dueunlock]').click();
  await sleep(60);
  const dupInp = document.getElementById('od-dup-inp');
  ok(!!dupInp, '解锁弹独立密码框（configured=true）');
  dupInp.value = '123';
  document.getElementById('od-dup-ok').click();
  await sleep(80);
  ok(calls.some(c => c.p === '/api/orders/1/due-unlock' && c.body.password === '123'),
    '输入简单密码 123 → POST due-unlock 成功');
  ok(!!document.querySelector('#od-tbl tr[data-id="1"] .od-due-inp'), '解锁后恢复日期框可重新锁定');

  /* 4. 批量下发 + 台账 + 撤回 */
  const cks = document.querySelectorAll('#od-tbl .od-ck');
  ok(cks.length === 2, '每行均有勾选框支持多选');
  cks[0].checked = true; cks[1].checked = true;
  if (cks[0].onchange) cks[0].onchange();   /* M1-103 勾选写入跨页保留集合 */
  if (cks[1].onchange) cks[1].onchange();
  document.getElementById('od-dispatch-batch').click();
  await sleep(60);
  const dlg = document.querySelector('.modal-mask');
  ok(!!dlg && dlg.textContent.includes('下发车间确认') && dlg.textContent.includes('M90-A') && dlg.textContent.includes('M90-B'),
    '批量下发弹二次确认，列出所选订单');
  dlg.querySelector('#od-dsp-ok').click();
  await sleep(100);
  ok(calls.some(c => c.p === '/api/orders/dispatch' && c.body.ids.join(',') === '1,2'),
    '确认后一次 POST /api/orders/dispatch 批量下发两单');
  const logHd = document.getElementById('od-dispatch-log').textContent;
  ok(logHd.includes('已下发 2 次') && logHd.includes('我手上待排版'),
    '下发台账汇总交接次数与手上待排版单数');
  document.getElementById('od-dlog-fold').click();
  await sleep(40);
  ok(document.getElementById('od-dispatch-log').textContent.includes('2026-12-29 18:02:00') && !!document.querySelector('#od-dispatch-log a[data-undo="1"]'),
    '展开台账显示交接时间/操作人，并提供撤回入口');
  global.confirm = () => true; global.window.confirm = global.confirm;
  document.querySelector('#od-dispatch-log a[data-undo="1"]').click();
  await sleep(60);
  ok(calls.some(c => c.p === '/api/orders/1/dispatch-undo'), '撤回下发 POST dispatch-undo（无需密码）');
  const undoBtn = document.querySelector('#od-tbl [data-act=dispatchundo]');
  ok(!!undoBtn, '可撤回订单操作列显示 ↺ 撤回');

  /* 5. 材质到位一屏总表 */
  document.getElementById('od-mat-table').click();
  await sleep(80);
  const mt = document.querySelector('.modal-mask');
  ok(!!mt && mt.textContent.includes('材质到位总表') && ['混油', '木皮', '免漆', '其它'].every(m => mt.textContent.includes(m)),
    '材质总表一屏列出 4 类材质与按材质汇总');
  ok(!!mt.querySelector('#od-mt-apply-sel') && !!mt.querySelector('#od-mt-apply-all')
    && !!mt.querySelector('#od-mt-save'),
    '支持按勾选/全部批量应用到位与到货日期，并一次保存');
  mt.querySelector('#od-mt-no').click();

  /* 6. 真实服务端回环（临时库，零表结构变更、密码可设 123、撤回精确还原状态） */
  const { spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m90-'));
  const port = 18788;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {}, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
      res => {
        let s = ''; res.on('data', d => s += d);
        res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch (e) { } resolve({ status: res.statusCode, json: j }); });
      });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      try { const h = await req('GET', '/api/health'); if (h.status === 200) break; } catch (e) { }
      await sleep(80);
    }
    const db = new DatabaseSync(path.join(tmp, 'data', 'factory.db'));
    const colsBefore = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    const token = 'test' + Date.now().toString(36) + 'm90';
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    /* 临时测试库免首次改密门槛（仅测试库，不触碰真实数据） */
    const u = db.prepare('SELECT id FROM users LIMIT 1').get();
    db.prepare('UPDATE users SET must_change = 0 WHERE id = ?').run(u.id);
    db.prepare('UPDATE users SET must_change = 0 WHERE id = 1').run();   // 临时库免首次改密门槛
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { order_no: 'M90-LOOP', customer: '测试', address: '小区T' }, cookie);
    const oid = cr.json.order && cr.json.order.id;
    ok(!!oid, '临时库建单成功（服务端回环）');
    const pw = await req('PUT', '/api/settings/due-unlock-password', { password: '123' }, cookie);
    ok(pw.status === 200, '独立解锁密码可设为简单密码 123');
    const dl = await req('POST', '/api/orders/' + oid + '/due-lock', { due_date: '2026-12-31' }, cookie);
    ok(dl.status === 200 && dl.json.due_date === '2026-12-31', '服务端锁定交期成功');
    const bad = await req('POST', '/api/orders/' + oid + '/due-unlock', { password: 'wrong' }, cookie);
    const du = await req('POST', '/api/orders/' + oid + '/due-unlock', { password: '123' }, cookie);
    ok(bad.status === 403 && du.status === 200, '错误密码被拒、123 解锁成功');
    const dp = await req('POST', '/api/orders/dispatch', { ids: [oid] }, cookie);
    ok(dp.status === 200 && dp.json.okCount === 1 && dp.json.results[0].status === '已出料单',
      '批量下发接口生效并记交接时间/操作人');
    const un = await req('POST', '/api/orders/' + oid + '/dispatch-undo', {}, cookie);
    ok(un.status === 200 && un.json.status === '已导入',
      '无需密码撤回下发，精确还原到下发前状态「已导入」');
    const colsAfter = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, '升级前后 orders 表结构逐列一致（零新列、不动原数据）');
    db.close();
  } finally {
    srv.kill('SIGTERM');
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
