/* ============================================================
 * test_m96_overwrite_home.js — 导入清单覆盖保护 + 按角色登录首页
 * 验证：① 重复订单不再跳过，复用「清单转换」影响面确认+密码锁覆盖附件
 *       ② 登录首页按角色分流（admin订单/designer AI工具/workshop排版/packing打包/sales AI工具）
 *       ③ 服务端覆盖保护按状态分级生效；零排版引擎/导出链/表结构改动，SAW 零影响
 * 运行：node test/test_m96_overwrite_home.js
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
  console.log('=== M1-96 覆盖保护 + 按角色首页 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(parseInt(ver.split('m')[1], 10) >= 165, '前端版本 ' + ver + ' 防缓存');
  ok(appSrc.includes('const existing = new Map(') && appSrc.includes('已存在，确认后覆盖')
    && !appSrc.includes('订单号已存在，跳过')
    && appSrc.includes('okBtn.disabled = !dsgInput.value.trim() || !rows.some(r => !r.err);'),
    '重复订单不再跳过，标记「已存在，确认后覆盖」且可点创建');
  ok(appSrc.includes('window.ConvertPage && window.ConvertPage._confirmOverwrite')
    && appSrc.includes("isOverwrite ? '&from=convert&confirm=1' : ''")
    && appSrc.includes("'X-Overwrite-Password': pwd"),
    '复用清单转换影响面确认+密码锁；覆盖附件带 from=convert&confirm=1 与密码头');
  ok(appSrc.includes('} catch (e) {\n        /* 兜底：任何未预期异常都不允许把弹窗卡在灰选态')
    && appSrc.includes('finally {\n        okBtn.disabled = false;\n        dlg.remove();')
    && appSrc.includes("catch (e2) { fails.push(r.no + ' 覆盖确认异常：'")
    && appSrc.includes("timeout: 60000"),
    '点击全流程外层 try/catch/finally：异常显示具体原因+恢复按钮+关弹窗，请求带 60s 超时');
  ok(appSrc.includes('HOME_BY_ROLE = { admin: \'orders\', designer: \'quote\', workshop: \'nesting\', packing: \'packing\', sales: \'quote\' }')
    && appSrc.includes('showPage(page.name || defaultPageFor(me, items))')
    && appSrc.includes("let page = { name: '', orderId: null }"),
    '登录首页按角色分流，不再一律 orders');
  ok(!dbSrc.includes('CREATE TABLE IF NOT EXISTS home_') && !apiSrc.includes('ALTER TABLE orders ADD COLUMN'),
    '零新表/新列：首页分流纯前端，不动表结构');

  /* jsdom：不同角色登录后第一眼看到不同首页 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  const catalog = [
    { key: 'orders', label: '订单管理', icon: '📋' }, { key: 'nesting', label: '开料排版', icon: '🔨' },
    { key: 'convert', label: '清单转换', icon: '📄' }, { key: 'remnants', label: '余料库', icon: '♻️' },
    { key: 'packing', label: '分拣打包', icon: '📦' }, { key: 'quote', label: 'AI 工具', icon: '🤖' },
  ];
  let curUser = null;
  global.fetch = async (u) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: curUser }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-84' }) };
    if (p === '/api/orders' || p.startsWith('/api/orders?')) return { ok: true, json: async () => ({ orders: [], statuses: [] }) };
    if (p === '/api/aitools/orders' || p.startsWith('/api/aitools/orders?')) return { ok: true, json: async () => ({ orders: [] }) };
    if (p === '/api/users') return { ok: true, json: async () => ({ users: [] }) };
    if (p === '/api/settings/overwrite-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'] }) };
    if (p === '/api/aitools/settings') return { ok: true, json: async () => ({ double_kws: '', special_kws: '' }) };
    if (p === '/api/aitools/llm-settings') return { ok: true, json: async () => ({ has_key: false, today_used: 0 }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const makeUser = (role, modules) => ({
    id: 1, username: 'u', display_name: '测试', role, roleName: role, must_change: false,
    modules, catalog: catalog,
  });
  const expected = [
    ['admin', ['orders', 'quote', 'nesting'], '订单管理'],
    ['designer', ['orders', 'nesting', 'convert', 'quote'], 'AI 工具'],
    ['workshop', ['orders', 'nesting'], '开料排版'],
    ['packing', ['packing'], '分拣打包'],
    ['sales', ['orders', 'quote'], 'AI 工具'],
  ];
  for (const [role, modules, wantTitle] of expected) {
    curUser = makeUser(role, modules);
    dom.window.document.getElementById('app').innerHTML = '';
    /* 重新触发 boot 的 renderShell：通过重新加载模块最干净 */
    delete require.cache[require.resolve(path.join(ROOT, 'public/js/app.js'))];
    require(path.join(ROOT, 'public/js/app.js'));
    await sleep(60);
    const h2 = dom.window.document.querySelector('#main h2');
    ok(!!h2 && h2.textContent.includes(wantTitle),
      role + ' 登录首页 = ' + wantTitle + '（实际：' + (h2 ? h2.textContent : '无') + '）');
  }

  /* 真实执行 importListDialog 覆盖流程：防「existing is not defined」这类作用域事故 */
  const uploads = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/orders' || p.startsWith('/api/orders?')) return { ok: true, json: async () => ({
      orders: [{ id: 7, order_no: '30261119-137', customer: '宁波章总', address: '26-12658幸福家园', designer: '', status: '已导入', csv_n: 1, prod_n: 0 }],
    }) };
    if (p.startsWith('/api/orders/impact')) return { ok: true, json: async () => ({ impact: {
      status: '已导入', cut_sheets: 0, total_sheets: 0, customer: '宁波章总', created_at: '',
      projects: 1, files: 3, quote_files: 0, pack_qty: 0, packed_qty: 0, bundles: 0,
    } }) };
    if (p === '/api/settings/overwrite-password') return { ok: true, json: async () => ({ configured: false }) };
    if (p.includes('/files?')) { uploads.push(p); return { ok: true, json: async () => ({ ok: true }) }; }
    if (p.includes('/area-stats')) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };
  global.window.ConvertEngine = {
    run: () => ({ fullAoa: [], rules: {}, cncText: {}, stats: {} }),
    buildWorkbook: () => ({}),
    computeAreaStats: () => ({ total: { n: 0 } }),
  };
  global.Importer = global.window.Importer = { parseWorkbook: () => ({ parts: [{ orderNo: '30261119-137', customer: '宁波章总', orderName: '26-12658幸福家园103-201-301KB' }] }) };
  global.XLSX = { read: () => ({}), write: () => new Uint8Array([1]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertPage = { _confirmOverwrite: async () => ({ ok: true, password: '' }), leave() { } };
  dom.window.ConvertEngine = global.window.ConvertEngine;
  dom.window.Importer = global.window.Importer;
  dom.window.XLSX = global.XLSX;
  dom.window.ConvertPage = global.window.ConvertPage;
  dom.window.FmsOrderDialogs.importList(null);
  const dsg = dom.window.document.querySelector('#il-dsg');
  dsg.value = 'baiqiang';
  dsg.oninput();
  const fi = dom.window.document.querySelector('#il-file');
  Object.defineProperty(fi, 'files', { value: [{ name: '30261119-137.csv', arrayBuffer: async () => new TextEncoder().encode('a,b\n1,2').buffer }], configurable: true });
  fi.onchange();
  await sleep(120);
  const okBtn = dom.window.document.querySelector('#il-ok');
  okBtn.click();
  await sleep(160);
  const toastEl = dom.window.document.getElementById('fms-toast');
  ok(!dom.window.document.querySelector('#il-dsg')
    && !String(toastEl && toastEl.textContent || '').includes('existing is not defined')
    && uploads.some(u => u.includes('/api/orders/7/files') && u.includes('from=convert&confirm=1')),
    '重复订单真跑覆盖流程：无作用域异常、弹窗正常关闭、走 from=convert&confirm=1 覆盖上传');

  /* 真实服务端回环：覆盖保护按订单状态分级（支撑新流程的底层红线） */
  const { spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m96-'));
  const port = 18796;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie, headers) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {}, headers || {},
        data ? { 'Content-Length': data.length } : {}) },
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
    const token = 'test' + Date.now().toString(36) + 'm96';
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    db.prepare('UPDATE users SET must_change = 0').run();
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { customer: '甲', address: '小区A', designer: '张驰' }, cookie);
    const oid = cr.json.order.id;
    const upUrl = '/api/orders/' + oid + '/files?name=' + encodeURIComponent('新清单.xlsx') + '&kind=checklist&from=convert&confirm=1';
    const okUpload = await req('POST', upUrl, Buffer.from('xlsx-bytes'), cookie, { 'Content-Type': 'application/octet-stream' });
    ok(okUpload.status === 200, '状态「已导入」确认影响面后可直接覆盖为新版本附件');
    db.prepare("UPDATE orders SET status = '车间生产' WHERE id = ?").run(oid);
    const noPwd = await req('POST', upUrl, Buffer.from('xlsx-bytes'), cookie, { 'Content-Type': 'application/octet-stream' });
    ok(noPwd.status === 403 && noPwd.json.code === 'PWD_NOT_SET', '非「已导入」状态未设覆盖密码 → 禁止覆盖');
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('cv_overwrite_pwd', 'hash');
    const wrong = await req('POST', upUrl, Buffer.from('xlsx-bytes'), cookie, { 'Content-Type': 'application/octet-stream', 'X-Overwrite-Password': 'bad' });
    ok(wrong.status === 403 && wrong.json.code === 'PWD_WRONG', '覆盖密码错误 → 拒绝覆盖');
    const colsAfter = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, '升级前后 orders 表结构逐列一致（不动原数据）');
    db.close();
  } finally { srv.kill(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }

  console.log('\n结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  if (fail.length) { console.error('失败项：\n' + fail.map(x => '  - ' + x).join('\n')); process.exit(1); }
})();
