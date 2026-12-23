/* ============================================================
 * test_m57_settings_ui.js —
 * 「⚙️ 系统设置」三张卡（覆盖密码 / AI 工具转换设置 / 账号管理）+ AI 工具页搬家后验证
 * 运行：node test/test_m57_settings_ui.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div><div id="at"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  dom.window.confirm = () => true; global.confirm = () => true;

  let configured = false;
  let kws = { double_kws: '六面油漆,柜门', special_kws: '格栅,圆弧' };
  const calls = [];
  global.fetch = async (p, init) => {
    const u = String(p);
    const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json'
      ? JSON.parse(init.body) : null;
    calls.push([u, body]);
    if (u === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', roleName: '管理员', must_change: false,
      modules: ['orders'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }],
    } }) };
    if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-55' }) };
    if (u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders: [], statuses: [] }) };
    if (u === '/api/settings/overwrite-password') {
      if (init && init.method === 'PUT') {
        if (body && body.clear === true) configured = false;
        else if (body && body.password) configured = true;
        return { ok: true, json: async () => ({ ok: true, configured }) };
      }
      return { ok: true, json: async () => ({ configured }) };
    }
    if (u === '/api/aitools/settings') {
      if (init && init.method === 'PUT') { kws = { double_kws: body.double_kws, special_kws: body.special_kws }; }
      return { ok: true, json: async () => ({ ...kws }) };
    }
    if (u === '/api/users') return { ok: true, json: async () => ({ users: [
      { id: 1, username: 'admin', display_name: '管理员', role: 'admin', roleName: '管理员', active: 1, created_at: '2026-12-23 09:00:00', eff: ['orders', 'nesting'] },
    ] }) };
    if (u.indexOf('/api/aitools/orders') === 0) return { ok: true, json: async () => ({
      orders: [{ id: 2, order_no: 'BD-20261223-01', address: '测试地址', customer: '测试客户', designer: '', status: '已导入', csv_n: 1, prod_n: 0 }],
    }) };
    if (u === '/api/aitools/convert') return { ok: true, json: async () => ({ ok: true, file_name: '测试报价单.xlsx', rows: 2, file_id: 88 }) };
    if (u.indexOf('/api/aitools/orders/') === 0) return { ok: true, json: async () => ({ products: [] }) };
    return { ok: true, json: async () => ({}) };
  };

  require(path.join(ROOT, 'public/js/app.js'));
  await new Promise(r => setTimeout(r, 80));
  const menu = [...document.querySelectorAll('.mi')].find(a => a.textContent.includes('系统设置'));
  ok(!!menu && menu.getAttribute('data-page') === 'settings', '侧栏有「⚙️ 系统设置」菜单');
  ok(!document.querySelector('.mi[data-page="users"]'), '侧栏不再单列「👥 账号管理」菜单');
  menu.click();
  await new Promise(r => setTimeout(r, 80));
  const cardTitles = [...document.querySelectorAll('#main .card h3, #main .card b')].map(x => x.textContent);
  ok(cardTitles.some(t => t.includes('重复导入覆盖密码')) && cardTitles.some(t => t.includes('转换设置')) && cardTitles.some(t => t.includes('账号管理')),
    '系统设置一页含三张卡：覆盖密码 / 转换设置 / 账号管理');
  ok(document.getElementById('st-cur').textContent.includes('未设置'), '初始显示「未设置」及禁止覆盖提示');
  ok(document.getElementById('st-clear').textContent.includes('清除'), '有清除密码按钮');

  document.getElementById('st-pwd').value = 'cover888';
  document.getElementById('st-pwd2').value = 'different';
  document.getElementById('st-save').click();
  await new Promise(r => setTimeout(r, 30));
  ok(document.getElementById('st-err').textContent.includes('不一致'), '两次密码不一致 → 拒绝保存');
  ok(!calls.some(c => c[0] === '/api/settings/overwrite-password' && c[1]), '不一致时未发 PUT 请求');

  document.getElementById('st-pwd2').value = 'cover888';
  document.getElementById('st-save').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/settings/overwrite-password' && c[1] && c[1].password === 'cover888'), '保存共享覆盖密码 → PUT 正确');
  ok(document.getElementById('st-cur').textContent.includes('已设置覆盖密码'), '保存后状态显示「已设置」');

  document.getElementById('st-clear').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/settings/overwrite-password' && c[1] && c[1].clear === true)
    && document.getElementById('st-cur').textContent.includes('未设置'), '清除密码 → PUT clear:true 并回到未设置');

  /* 卡2：AI 工具转换设置（原在 AI 工具页） */
  ok(document.getElementById('st-dk').value === '六面油漆,柜门' && document.getElementById('st-sk').value === '格栅,圆弧',
    '转换设置加载服务端已存关键字');
  document.getElementById('st-dk').value = '六面油漆,门板';
  document.getElementById('st-sk').value = '格栅';
  document.getElementById('st-save-kws').click();
  await new Promise(r => setTimeout(r, 50));
  ok(calls.some(c => c[0] === '/api/aitools/settings' && c[1] && c[1].double_kws === '六面油漆,门板' && c[1].special_kws === '格栅'),
    '转换设置「存为默认」→ PUT /api/aitools/settings 正确');

  /* 卡3：账号管理（原左侧独立菜单） */
  ok(!!document.getElementById('us-new') && document.querySelector('#st-users').textContent.includes('admin'),
    '账号管理已并入系统设置页，账号表正常渲染');

  /* AI 工具页：转换设置卡已移除，生成时直接用服务端默认关键字 */
  require(path.join(ROOT, 'public/js/ai-tools-page.js'));
  const atEl = document.getElementById('at');
  await window.AiToolsPage.open(atEl, { role: 'admin', username: 'admin' });
  await new Promise(r => setTimeout(r, 50));
  ok(!atEl.querySelector('#at-dk') && !atEl.querySelector('#at-save-kws'), 'AI 工具页已无转换设置卡');
  atEl.querySelector('#at-tbl tbody tr[data-id="2"]').click();
  await new Promise(r => setTimeout(r, 30));
  atEl.querySelector('#at-prod').click();
  await new Promise(r => setTimeout(r, 50));
  const cvCall = calls.find(c => c[0] === '/api/aitools/convert');
  ok(!!cvCall && cvCall[1].order_id === 2 && cvCall[1].tool === 'prod'
    && !('double_kws' in cvCall[1]) && !('special_kws' in cvCall[1]),
    'AI 工具生成生产加工单不传关键字，使用系统设置里的默认值');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
