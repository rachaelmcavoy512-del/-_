/* ============================================================
 * test_m62_orders_ui.js — 订单管理列宽/设计师/分页/列表打勾 + 设计师角色设置
 * 1) 服务端真实服务回环：角色白名单存取/默认/权限校验/审计/搜索/全员凭密码打勾
 * 2) 前端 jsdom：列宽拖拽自动保存、设计师编辑与本机历史增删、底部分页、
 *    列表直接标记雕刻机已开料、系统设置角色勾选卡
 * 运行：node test/test_m62_orders_ui.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const PORT = 18862;
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function req(method, p2, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p2, method: method,
      headers: Object.assign(
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
        cookie ? { Cookie: cookie } : {}
      ),
    }, res => {
      const buf = [];
      res.on('data', c => buf.push(c));
      res.on('end', () => {
        const text = Buffer.concat(buf).toString();
        let json = null; try { json = JSON.parse(text); } catch (e) { }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const waitHealth = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function ping() {
    req('GET', '/api/health').then(r => r.status === 200 ? resolve(r) : setTimeout(ping, 300)).catch(() => {
      if (Date.now() - t0 > 15000) reject(new Error('服务启动超时')); else setTimeout(ping, 300);
    });
  })();
});

async function serverPart() {
  console.log('=== 1. 服务端：设计师角色白名单与全员密码打勾 ===');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m62-'));
  for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'),
      FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup'),
    }),
  });
  try {
    await waitHealth();
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'admin888', new: 'test246888' }, cookie);
    const od = await req('POST', '/api/orders/import', { order_no: 'ZD-TEST-M62', customer: '测试客户', address: '测试地址', designer: '张三' }, cookie);
    const oid = od.json.order.id;

    const def = await req('GET', '/api/settings/designer-roles', null, cookie);
    ok(def.status === 200 && JSON.stringify(def.json.roles) === '["admin","designer"]', '默认仅管理员+设计拆单可改设计师');

    await req('POST', '/api/users', { username: 'work1', password: 'work888', display_name: '车间', role: 'workshop' }, cookie);
    await req('POST', '/api/users', { username: 'sale1', password: 'sale888', display_name: '业务', role: 'sales' }, cookie);
    await req('POST', '/api/users', { username: 'pack1', password: 'pack888', display_name: '打包', role: 'packing' }, cookie);
    const login = async (u, p) => {
      const r = await req('POST', '/api/login', { username: u, password: p });
      const c = (r.headers['set-cookie'] || [''])[0].split(';')[0];
      await req('POST', '/api/me/password', { old: p, new: 'chg246888' }, c);
      return c;
    };
    const wc = await login('work1', 'work888'), sc = await login('sale1', 'sale888'), pc = await login('pack1', 'pack888');

    const deny = await req('PUT', '/api/settings/designer-roles', { roles: ['admin', 'sales'] }, wc);
    ok(deny.status === 403, '非管理员不能改角色白名单 → 403');
    const empty = await req('PUT', '/api/settings/designer-roles', { roles: [] }, cookie);
    ok(empty.status === 400, '不允许清空全部角色 → 400');
    const wDeny = await req('POST', '/api/orders/' + oid + '/designer', { designer: '李四' }, wc);
    ok(wDeny.status === 403, '默认白名单下车间改设计师 → 403');
    const aOk = await req('POST', '/api/orders/' + oid + '/designer', { designer: '王设计师' }, cookie);
    const chk = await req('GET', '/api/orders/' + oid, null, cookie);
    ok(aOk.status === 200 && chk.json.order.designer === '王设计师', '管理员改设计师 → 200 且落库');
    const kwHit = await req('GET', '/api/orders?kw=' + encodeURIComponent('王设计师'), null, cookie);
    ok((kwHit.json.orders || []).some(o => o.id === oid), '关键词搜索包含设计师字段');

    const setRoles = await req('PUT', '/api/settings/designer-roles', { roles: ['admin', 'designer', 'sales'] }, cookie);
    ok(setRoles.status === 200 && setRoles.json.roles.includes('sales'), '管理员把业务加入白名单 → 200');
    const sOk = await req('POST', '/api/orders/' + oid + '/designer', { designer: '赵业务' }, sc);
    ok(sOk.status === 200 && sOk.json.designer === '赵业务', '白名单生效后业务可改设计师 → 200');
    const wDeny2 = await req('POST', '/api/orders/' + oid + '/designer', { designer: '乱改' }, wc);
    ok(wDeny2.status === 403, '白名单外的车间仍被服务端拦住 → 403');
    const audit = await req('GET', '/api/audit?limit=50', null, cookie);
    ok(JSON.stringify(audit.json.logs || []).includes('order-designer') && JSON.stringify(audit.json.logs || []).includes('designer-roles-set'),
      '设计师修改与角色设置均记入操作日志');

    /* 全部角色凭密码打勾（列表上不再受详情权限限制） */
    const PWD = 'cnc888';
    await req('PUT', '/api/settings/cnc-cut-password', { password: PWD }, cookie);
    const pCut = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 1, password: PWD }, pc);
    ok(pCut.status === 200 && pCut.json.cnc_cut === 1 && pCut.json.cnc_cut_by === 'pack1', '打包角色凭密码也能在列表打勾 → 200');
    const pWrong = await req('POST', '/api/orders/' + oid + '/cnc-cut', { done: 0, password: 'bad' }, pc);
    ok(pWrong.status === 403 && pWrong.json.code === 'CNC_PWD_WRONG', '错密码仍被拦住 → 403');
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
  }
}

async function pagePart() {
  console.log('=== 2. 前端：列宽/设计师/分页/列表打勾/设置卡 ===');
  const stats = { mats: ['免漆'], routes: [{ route: '电子锯', mats: {}, n: 20, area: 3 }, { route: '雕刻机', mats: {}, n: 10, area: 1 }], total: { n: 30, area: 4 } };
  const orders = [];
  for (let i = 1; i <= 12; i++) {
    orders.push({ id: i, order_no: 'ZD-M62-' + String(i).padStart(2, '0'), source: 'import', customer: '客户' + i,
      address: '地址' + i, designer: i === 1 ? '张三' : '', status: '生产中',
      area_stats: JSON.stringify(stats), cut_stats: '', cnc_cut: 0, status_at: '2026-12-23 10:00:00' });
  }
  const roles = { admin: '管理员', designer: '设计拆单', workshop: '车间', packing: '库房打包', sales: '业务' };
  const calls = [];
  let role = 'admin';
  let designerRoles = ['admin', 'designer'];
  let dom = null;
  async function openApp() {
    dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    global.window = dom.window; global.document = dom.window.document;
    global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
    global.Event = dom.window.Event; global.MouseEvent = dom.window.MouseEvent;
    dom.window.confirm = () => true; global.confirm = () => true;
    dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 30 });
    global.fetch = async (p, init) => {
      const u = String(p);
      const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json' ? JSON.parse(init.body) : null;
      calls.push([u, body]);
      if (u === '/api/me') return { ok: true, json: async () => ({ user: {
        id: 1, username: 'u', display_name: '测试', role: role, roleName: roles[role], must_change: false,
        modules: ['orders', 'convert', 'nesting', 'settings'],
        catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'settings', icon: '⚙️', label: '系统设置' }],
      } }) };
      if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-56' }) };
      if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
      if (u.indexOf('/api/orders/1/designer') === 0) return { ok: true, json: async () => ({ ok: true }) };
      if (u.indexOf('/api/orders/1/cnc-cut') === 0) return { ok: true, json: async () => ({ ok: true, cnc_cut: 1 }) };
      if (u === '/api/settings/designer-roles' && init && init.method === 'PUT') {
        designerRoles = body.roles; return { ok: true, json: async () => ({ ok: true, roles: designerRoles }) };
      }
      if (u === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: designerRoles, all: Object.keys(roles) }) };
      if (u.indexOf('/api/settings/cnc-cut-password') === 0) return { ok: true, json: async () => ({ configured: true }) };
      if (u.indexOf('/api/settings/overwrite-password') === 0) return { ok: true, json: async () => ({ configured: false }) };
      if (u === '/api/aitools/settings') return { ok: true, json: async () => ({ double_kws: '', special_kws: '' }) };
      if (u === '/api/users') return { ok: true, json: async () => ({ users: [] }) };
      return { ok: true, json: async () => ({}) };
    };
    const appPath = path.join(ROOT, 'public/js/app.js');
    delete require.cache[require.resolve(appPath)];
    require(appPath);
    return dom;
  }
  await openApp();
  await new Promise(r => setTimeout(r, 90));
  const tbl = document.querySelector('#od-tbl');
  ok(tbl.textContent.includes('设计师'), '订单列表新增「设计师」列');
  ok(tbl.querySelectorAll('thead th .col-grip').length === 10, '表头 10 列均有列宽拖拽柄（M1-85 提醒并入地址下方）');
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 10 && document.getElementById('od-pager').textContent.includes('第 1 / 2 页 · 共 12 单'),
    '底部分页条：每页 10 单、共 2 页 12 单');
  document.getElementById('od-next').click();
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 2 && document.getElementById('od-pager').textContent.includes('第 2 / 2 页'),
    '点「下一页」显示剩余 2 单');
  const sizeSel = document.getElementById('od-size');
  sizeSel.value = '20'; sizeSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(document.querySelectorAll('#od-tbl tbody tr[data-id]').length === 12 && localStorage.getItem('fms_od_pagesize') === '20',
    '每页条数改为 20 并自动保存');

  /* 列宽拖拽自动保存 */
  const grip = tbl.querySelector('thead th[data-k="addr"] .col-grip');
  grip.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, clientX: 100 }));
  document.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientX: 220 }));
  document.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 220 }));
  const savedW = JSON.parse(localStorage.getItem('fms_od_colw_v2') || '{}');
  ok(savedW.addr === 240, '拖动表头右缘 → 列宽自动保存（240px）');
  document.querySelector('.mi[data-page="settings"]').click();
  await new Promise(r => setTimeout(r, 60));
  document.querySelector('.mi[data-page="orders"]').click();
  await new Promise(r => setTimeout(r, 90));
  const cg = document.querySelector('#od-tbl colgroup');
  ok(!!cg && cg.children[2].style.width === '240px', '重新进入订单管理 → 按保存的列宽显示（地址列第3列）');

  /* 设计师编辑与本机历史候选 */
  ok(!!document.querySelector('#od-tbl tr[data-id="1"] a[data-act=designer]'), '管理员可见设计师编辑入口');
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=designer]').click();
  await new Promise(r => setTimeout(r, 30));
  document.getElementById('od-des-inp').value = '李四';
  document.getElementById('od-des-ok').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/orders/1/designer' && c[1] && c[1].designer === '李四'), '设计师修改提交到服务端');
  ok(JSON.parse(localStorage.getItem('fms_od_designers') || '[]').includes('李四'), '输入的设计师自动存入本机历史');
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=designer]').click();
  await new Promise(r => setTimeout(r, 30));
  ok(!!document.querySelector('#od-des-list option[value="李四"]'), '再次打开可直接从历史中选');
  document.querySelector('#od-des-hist a[data-rm="李四"]').click();
  ok(!JSON.parse(localStorage.getItem('fms_od_designers') || '[]').includes('李四'), '可删除本机历史记录');
  document.getElementById('od-des-no').click();

  /* M1-63：订单管理列表的「标已开」已删除，打勾统一在「开料排版」界面 */
  role = 'workshop'; await openApp(); await new Promise(r => setTimeout(r, 90));
  ok(document.querySelectorAll('#od-tbl a[data-act=designer]').length === 0, '默认白名单下车间看不到设计师编辑入口');
  ok(document.querySelectorAll('#od-tbl button[data-act=cnccut]').length === 0, '订单管理列表已无「标已开」按钮（已挪到开料排版页）');

  /* 系统设置：可改设计师的角色卡 */
  role = 'admin'; await openApp(); await new Promise(r => setTimeout(r, 80));
  document.querySelector('.mi[data-page="settings"]').click();
  await new Promise(r => setTimeout(r, 70));
  ok(!!document.getElementById('st-droles-save') && document.getElementById('st-droles').textContent.includes('设计拆单'),
    '系统设置含「允许修改设计师的角色」勾选卡');
  document.querySelector('#st-droles input[data-role="sales"]').checked = true;
  document.getElementById('st-droles-save').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/settings/designer-roles' && c[1] && c[1].roles.includes('sales')),
    '勾选角色保存提交到服务端');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
async function main() { await serverPart(); await pagePart(); }
main().catch(e => { console.error('[异常]', e); process.exit(1); });
