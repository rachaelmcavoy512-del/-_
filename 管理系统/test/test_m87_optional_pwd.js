/* ============================================================
 * test_m87_optional_pwd.js — 完成密码可选 + 全勾开自动完成 + 详情去多余卡片
 * 验证：① 后端未设密码放行/设密码必输、保存项目同步整线完成标记（源码契约）
 *       ② 前端未设密码弹确认框直接指定完成（不发密码框）
 *       ③ 电子锯 4/4 全勾开显示只读「✓ 锯已开完」、取消一张自动恢复按钮
 *       ④ 订单详情移除「雕刻机开料状态」卡片；SAW/排版引擎零改动
 * 运行：node test/test_m87_optional_pwd.js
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
  console.log('=== M1-87 完成密码可选 + 自动完成同步 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 151 && idx.includes('/js/lib/sawexport.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步');
  ok(apiSrc.includes("if (row && row.value && !AU.verifyPassword(body.password, row.value))"),
    '后端两处完成接口：未设密码放行、设了密码必须输对');
  ok(apiSrc.includes("syncLine('电子锯', 'saw_done')") && apiSrc.includes("syncLine('雕刻机', 'cnc_cut')")
    && apiSrc.includes('UPDATE orders SET ' + "' + col + ' = ? WHERE id = ?'"),
    '保存排版项目时按逐张勾开同步整线完成标记（全勾开=1，取消一张=0）');
  ok(appSrc.includes("resolve('__NO_PWD__')") && appSrc.includes("'/api/settings/' + (isSaw ? 'saw-done-password' : 'cnc-cut-password')"),
    '前端先查密码配置：未设密码弹确认框、已设密码弹密码框');
  ok(appSrc.includes('class="ns-done-tag">✓ 锯已开完') && !appSrc.includes('雕刻机开料状态'),
    '电子锯全勾开显示只读完成标记、订单详情移除多余状态卡');

  /* jsdom 端到端 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  dom.window.confirm = () => true; global.confirm = () => true;
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 30 });
  global.XLSX = { write: () => new Uint8Array([1, 2, 3]) };
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require('../public/js/lib/convert-engine.js').ConvertEngine;

  const cs = JSON.stringify({
    total: 4, cut: 4, groups: [],
    routes: [{ route: '电子锯', total: 4, cut: 4, areaCut: 0, areaTotal: 0 }],
  });
  const order = { id: 1, order_no: 'M87-1', source: 'import', customer: '甲', address: '地址A',
    order_name_src: '项目A', designer: '', status: '生产中', remark: '',
    area_stats: JSON.stringify({ mats: ['混油'], routes: [{ route: '电子锯', mats: { '混油': { n: 1, area: 0.45 } }, n: 1, area: 0.45 }], total: { n: 1, area: 0.45 } }),
    cut_stats: cs, saw_done: 1, cnc_cut: 0 };
  const posts = [];
  let pwdConfigured = false;
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' },
        { key: 'orderDetail', icon: '📄', label: '订单详情' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-79' }) };
    if (p === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin'], all: ['admin'] }) };
    if (p === '/api/settings/saw-done-password' || p === '/api/settings/cnc-cut-password')
      return { ok: true, json: async () => ({ configured: pwdConfigured }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders: [Object.assign({}, order)], statuses: ['已导入'], route_confirmed: [1] }) };
    if (p === '/api/orders/1') return { ok: true, json: async () => ({ order: Object.assign({}, order), items: [], files: [], project: null, statuses: ['已导入'] }) };
    if (p.indexOf('/api/orders/1/project') === 0) return { ok: true, json: async () => ({ project: null }) };
    if (p === '/api/orders/1/saw-done' || p === '/api/orders/1/cnc-cut') {
      posts.push({ p, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(25);

  /* 1. 订单详情已移除「雕刻机开料状态」卡片 */
  document.querySelector('#od-tbl tr[data-id="1"] a[data-act=open]').click();
  await sleep(60);
  ok(!document.getElementById('main').textContent.includes('雕刻机开料状态'), '订单详情不再显示多余的「雕刻机开料状态」卡片');

  /* 2. 开料排版选单页：电子锯 4/4 全勾开 → 只读完成标记，无需点指定完成 */
  document.querySelector('.mi[data-page="nesting"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#ns-tbl tbody tr[data-id="1"]') && Date.now() - t1 < 4000) await sleep(25);
  await sleep(40);
  const ops = document.querySelector('#ns-tbl tr[data-id="1"] .ns-ops');
  ok(!!ops && ops.textContent.includes('✓ 锯已开完') && !ops.querySelector('button[data-act=sawdone]'),
    '电子锯已开 4/4 → 显示只读「✓ 锯已开完」，不再出现「指定完成」按钮');
  ok(!ops.querySelector('button[data-act=cncdone]'), '雕刻机无板件（0 块）→ 不显示雕刻机完成按钮');

  /* 3. 取消一张变 3/4 → 状态自动回落，按钮恢复 */
  order.cut_stats = JSON.stringify({ total: 4, cut: 3, groups: [],
    routes: [{ route: '电子锯', total: 4, cut: 3, areaCut: 0, areaTotal: 0 }] });
  order.saw_done = 0;
  document.getElementById('ns-refresh').click();
  await sleep(100);
  const ops2 = document.querySelector('#ns-tbl tr[data-id="1"] .ns-ops');
  ok(!!ops2 && !ops2.textContent.includes('✓ 锯已开完') && !!ops2.querySelector('button[data-act=sawdone]'),
    '取消一张变 3/4 → 自动回落为未完成，恢复「电子锯完成」按钮');

  /* 4. 未设密码 → 点按钮弹确认框（无密码输入），确认后直接提交 */
  ops2.querySelector('button[data-act=sawdone]').click();
  await sleep(60);
  ok(!document.getElementById('cc-pwd') && (document.getElementById('main') || document.body).textContent.includes('未设置电子锯专用密码')
    || document.body.textContent.includes('未设置电子锯专用密码'),
    '未设密码 → 弹确认框而非密码输入框');
  const okBtn = document.getElementById('cc-ok');
  ok(!!okBtn, '确认框有「确认」按钮');
  okBtn.click();
  await sleep(80);
  ok(posts.length === 1 && posts[0].p === '/api/orders/1/saw-done' && posts[0].body.done === true,
    '确认后直接提交指定完成（无需密码）');

  /* 5. 设了密码 → 弹密码输入框 */
  pwdConfigured = true;
  document.querySelector('#ns-tbl tr[data-id="1"] button[data-act=sawdone]').click();
  await sleep(60);
  ok(!!document.getElementById('cc-pwd'), '已设密码 → 弹出密码输入框（保护不丢）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
