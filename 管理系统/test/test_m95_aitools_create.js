/* ============================================================
 * test_m95_aitools_create.js — AI 工具复用「新建补单 / 导入清单建订单」
 * 验证：① 两个弹窗原逻辑零改动，仅加可选回调；订单管理原有跳转不变
 *       ② AI 工具页两个入口按钮建完单后自动刷新列表、选中新单、直接可导出
 *       ③ 零服务端/表结构/排版引擎/导出链改动，SAW 零影响
 * 运行：node test/test_m95_aitools_create.js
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
  console.log('=== M1-95 AI 工具复用两个建单弹窗 ===');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const atSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-tools-page.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(parseInt(ver.split('m')[1], 10) >= 162, '前端版本 ' + ver + ' 防缓存');
  ok(appSrc.includes('window.FmsOrderDialogs = {') && appSrc.includes('importList: importListDialog')
    && appSrc.includes('order: orderDialog'), '两个既有建单弹窗暴露给 AI 工具复用');
  ok(appSrc.includes('function importListDialog(onCreated)')
    && appSrc.includes('function orderDialog(mode, edit, onCreated)')
    && appSrc.includes('if (onCreated && madeOrders.length) onCreated(madeOrders);')
    && appSrc.includes('else showPage(\'orders\');'),
    '弹窗仅加可选回调：不传回调时订单管理原跳转行为完全不变');
  ok(appSrc.includes('if (onCreated) onCreated(d.order);\n          else showPage(\'orderDetail\', d.order.id);')
    && appSrc.includes('if (body.parent_order_id) importPanelsDialog(d.order.id, body.parent_order_id, () => onCreated(d.order));'),
    '新建补单（含正单挑板）复用原流程后回 AI 工具，不跳走');
  ok(atSrc.includes('id="at-new-supp"') && atSrc.includes('id="at-import-list"')
    && atSrc.includes('D[kind](function (created)') && atSrc.includes('showOrder(first.id, seq)'),
    'AI 工具页两个入口 + 建完自动选中新单');
  ok(!apiSrc.includes('CREATE TABLE IF NOT EXISTS ai_') && !apiSrc.includes('ALTER TABLE orders ADD COLUMN'),
    '零服务端/表结构改动');
  ok(!/lib\/|sawexport|printview|labeljpg/.test(atSrc), '零排版引擎/导出链引用，SAW 零影响');
  ok(appSrc.includes('设计师（必填，对本批全部订单生效）') && appSrc.includes('placeholder="请输入设计师姓名"')
    && !appSrc.includes('设计师（可选，对本批全部订单生效）')
    && appSrc.includes('请先填写设计师（必填）')
    && appSrc.includes('okBtn.disabled = !dsgInput.value.trim()'),
    '导入清单建订单：设计师改必填，未填时按钮禁用且给明确提示');
  ok(/route\('POST', '\/api\/orders\/import'[\s\S]*?if \(!orderNo\) return json\(res, 400/.test(apiSrc)
    && !/route\('POST', '\/api\/orders\/import'[\s\S]*?缺少设计师/.test(apiSrc),
    '服务端不强制设计师（保护「清单转换」一键导入调用同一接口）');

  /* jsdom：两个入口建单后自动刷新列表、选中新单、出导出按钮 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  let orders = [{ id: 1, order_no: 'OLD-1', address: '旧单', customer: '甲', designer: '', status: '已导入', csv_n: 0, prod_n: 0 }];
  const calls = [];
  global.fetch = async (u, init) => {
    const p = String(u); calls.push(p);
    if (p === '/api/aitools/orders' || p.startsWith('/api/aitools/orders?')) return { ok: true, json: async () => ({ orders: orders }) };
    if (p === '/api/aitools/orders/99/status') return { ok: true, json: async () => ({ status: {
      id: 99, order_no: 'BD-20261230-99', address: '新单小区', customer: '乙', designer: '张驰', status: '已导入',
      due_date: '', due_locked: false, bundles: 0, csv_src: { id: 9, orig_name: 'new.csv' },
      project: null, quote_file: null, prod_file: null, issues: ['缺报价单', '缺生产加工单'], csv_stale: false,
    } }) };
    if (p === '/api/aitools/orders/99/products') return { ok: true, json: async () => ({ products: [] }) };
    return { ok: true, json: async () => ({}) };
  };
  const dialogCalls = [];
  dom.window.FmsOrderDialogs = {
    order: cb => dialogCalls.push(['order', cb]),
    importList: cb => dialogCalls.push(['importList', cb]),
  };
  require(path.join(ROOT, 'public/js/ai-tools-page.js'));
  const main = dom.window.document.getElementById('app');
  await dom.window.AiToolsPage.open(main);
  await sleep(40);
  ok(!!main.querySelector('#at-new-supp') && !!main.querySelector('#at-import-list'), 'AI 工具订单卡显示两个建单按钮');

  main.querySelector('#at-new-supp').click();
  ok(dialogCalls.length === 1 && dialogCalls[0][0] === 'order', '点「新建补单」调用原弹窗');
  orders = orders.concat([{ id: 99, order_no: 'BD-20261230-99', address: '新单小区', customer: '乙', designer: '张驰', status: '已导入', csv_n: 1, prod_n: 0 }]);
  dialogCalls[0][1]({ id: 99, order_no: 'BD-20261230-99' });
  await sleep(80);
  ok(main.textContent.includes('BD-20261230-99') && !!main.querySelector('#at-quote') && !!main.querySelector('#at-prod'),
    '新建补单完成 → 自动选中新单并直接可生成报价单/生产加工单');

  main.querySelector('#at-import-list').click();
  ok(dialogCalls.length === 2 && dialogCalls[1][0] === 'importList', '点「导入清单建订单」调用原弹窗');
  orders = orders.concat([{ id: 100, order_no: 'BD-20261230-100', address: '新单小区2', customer: '丙', designer: '', status: '已导入', csv_n: 1, prod_n: 0 }]);
  dialogCalls[1][1]([{ id: 99, order_no: 'BD-20261230-99' }, { id: 100, order_no: 'BD-20261230-100' }]);
  await sleep(60);
  ok(main.querySelectorAll('#at-tbl tr[data-id]').length === 3, '批量导入多单后列表刷新，选中第一张新单');
  dom.window.AiToolsPage.leave();

  console.log('\n结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  if (fail.length) { console.error('失败项：\n' + fail.map(x => '  - ' + x).join('\n')); process.exit(1); }
})();
