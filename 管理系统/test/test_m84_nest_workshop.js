/* ============================================================
 * test_m84_nest_workshop.js — 开料排版车间作业表 + 开料提醒保存即时生效
 * 验证：① 8 列车间表：订单号可点详情、提醒并入订单名第二行、操作列瘦身
 *       ② 提醒输入文字保存后 PUT 成功且当前页立即显示新提醒（修复「保存不了」幻觉）
 *       ③ 固定列宽 + 单元格不压字 + 滚动条不压行；SAW/排版引擎零改动
 * 运行：node test/test_m84_nest_workshop.js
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
  console.log('=== M1-84 开料排版车间表与提醒保存修复 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(!!ver && parseInt(ver.split('m')[1], 10) >= 147 && idx.includes('/js/lib/sawexport.js?v=' + ver),
    '前端版本 ' + ver + ' 与引擎/导出 lib 引用同步');
  ok(css.includes('#ns-tbl { border-collapse: separate; border-spacing: 0; table-layout: fixed; width: 100%; min-width: 1100px; }')
    && css.includes('#ns-wrap { padding-bottom: 10px; }') && css.includes('.od-cut-remind { display: inline-block; max-width: 100%;'),
    '固定列宽、滚动条底部留白、提醒标签不溢出压邻居');
  ok(appSrc.includes("o.remark = val;   /* M1-84：同步内存中的订单对象") && appSrc.includes("odRemindDialog(o, () => load())"),
    '提醒保存同步内存并重拉列表，消除「保存不了」假象');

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

  const order = { id: 1, order_no: 'M84-1', source: 'import', customer: '甲', address: '地址A',
    order_name_src: '26-12553绍兴海澜新区', designer: '', status: '已出料单', remark: '',
    cut_stats: '', saw_done: 0, cnc_cut: 0 };
  const puts = [];
  const apiOrders = async () => ({ ok: true, json: async () => ({ orders: [Object.assign({}, order)], statuses: ['已导入'], route_confirmed: [1] }) });
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting', 'orderDetail'], catalog: [
        { key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' }] } }) };
    if (p === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-78' }) };
    if (p === '/api/orders' || p.indexOf('/api/orders?') === 0) return apiOrders();
    if (p === '/api/orders/1' && init && init.method === 'PUT') {
      const body = JSON.parse(init.body);
      puts.push(body);
      order.remark = body.remark;   /* 模拟服务端落库 */
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (p.indexOf('/api/orders/1/project') === 0) return { ok: true, json: async () => ({ project: null }) };
    return { ok: true, json: async () => ({}) };
  };
  require('../public/js/app.js');
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tbody tr[data-id="1"]') && Date.now() - t0 < 4000) await sleep(25);
  document.querySelector('.mi[data-page="nesting"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#ns-tbl tbody tr[data-id="1"]') && Date.now() - t1 < 4000) await sleep(25);
  await sleep(40);

  const ths = Array.from(document.querySelectorAll('#ns-tbl thead th')).map(th => th.textContent.trim());
  ok(ths.length === 8 && ths[1] === '订单名 / 开料提醒' && !ths.includes('⚠️ 开料提醒'),
    '车间表 8 列：开料提醒并入「订单名 / 开料提醒」列');
  const row = document.querySelector('#ns-tbl tbody tr[data-id="1"]');
  ok(!!row.querySelector('a.ns-no[data-act=detail]') && !row.querySelector('.ns-ops a[data-act=detail]'),
    '点订单号进详情，操作列不再放「详情」');
  ok(row.querySelector('.ns-name-line').textContent.includes('绍兴海澜新区') && row.querySelector('.ns-remind-line').textContent.includes('＋ 提醒'),
    '订单名与提醒分两行显示，无独立提醒列');
  ok(row.querySelector('.ns-ops a.ns-go[data-act=nest]') && row.querySelector('.ns-ops').querySelectorAll('button').length === 0,
    '操作列仅「进入排版」主按钮（分线单无完成按钮时更干净）');

  /* 模拟车间师傅点「＋ 提醒」→ 输入文字 → 保存 */
  row.querySelector('[data-act=remind]').click();
  const inp = document.getElementById('od-rm-inp');
  ok(!!inp, '点击提醒弹出输入框');
  inp.value = '台面需对纹拼板，靠窗侧先开';
  document.getElementById('od-rm-ok').click();
  await sleep(120);
  ok(puts.length === 1 && puts[0].remark === '台面需对纹拼板，靠窗侧先开',
    '保存提醒发出 PUT /api/orders/1 且带输入文字');
  ok(!document.getElementById('od-rm-inp') && document.getElementById('fms-toast').textContent.includes('开料提醒已保存'),
    '弹窗关闭并提示保存成功');
  const rowAfter = document.querySelector('#ns-tbl tbody tr[data-id="1"]');
  ok(!!rowAfter && rowAfter.querySelector('.ns-remind-line').textContent.includes('台面需对纹拼板'),
    '保存后当前页立即显示新提醒（不再假装保存不了）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
