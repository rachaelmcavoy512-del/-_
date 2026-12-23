/* ============================================================
 * test_m56_supplement_ui.js — 补单「从正单勾选板件导入」前端 jsdom 测试
 * 跑真实交互：新建补单关联正单 → 详情页点「📥 从正单导入板件」→
 * 读正单 32 列 GBK csv-src → 勾选 2 块 + 改长度 → 提交批量明细 +
 * 生成 32 列 GBK csv-src 附件（供 AI 工具）
 * 运行：node test/test_m56_supplement_ui.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const SAMPLE = path.join(ROOT, '..', '测试清单', '261120-146-26-11471和栖云境401.csv');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function parseCsv(text) {
  const rows = []; let row = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQ = false;
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r') { }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}

async function main() {
  if (!fs.existsSync(SAMPLE)) { console.log('（跳过：测试清单样表不存在）'); return; }
  const rawBuf = fs.readFileSync(SAMPLE);
  const rawText = new TextDecoder('gbk').decode(rawBuf);
  const aoa = parseCsv(rawText);
  const hdr = aoa[0], dataRows = aoa.slice(1);
  const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
  const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
  const orderNo = g(dataRows[0], '订单号');
  const customer = g(dataRows[0], '客户'), address = g(dataRows[0], '项目地址');

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

  const orders = [
    { id: 1, order_no: orderNo, source: 'import', customer, address, designer: '李设计', status: '生产中', created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00', cut_stats: '' },
    { id: 2, order_no: 'BD-20261223-01', source: 'manual', customer, address, designer: '李设计', status: '已导入', created_at: '2026-12-23 11:00:00', status_at: '2026-12-23 11:00:00', parent_order_id: 1, cut_stats: '' },
  ];
  const calls = [];
  let supplementItems = [];
  global.fetch = async (p, init) => {
    const u = String(p);
    const body = init && init.body && init.headers && init.headers['Content-Type'] === 'application/json'
      ? JSON.parse(init.body) : null;
    calls.push([u, body, init && init.body]);
    if (u === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', roleName: '管理员', must_change: false,
      modules: ['orders', 'convert'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'convert', icon: '📄', label: '清单转换' }],
    } }) };
    if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-55' }) };
    if (u === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    if (u === '/api/orders' && init && init.method === 'POST') return { ok: true, json: async () => ({ order: orders[1] }) };
    if (u.indexOf('/api/orders?source=import') === 0) return { ok: true, json: async () => ({ orders: [orders[0]] }) };
    if (u.indexOf('/api/orders?') === 0 || u === '/api/orders') return { ok: true, json: async () => ({ orders, statuses: ['已导入'] }) };
    if (u === '/api/orders/1') return { ok: true, json: async () => ({ order: orders[0], items: [], files: [
      { id: 11, kind: 'csv-src', orig_name: '正单样表.csv', size: rawBuf.length, version: 1, uploaded_by: 'admin', uploaded_at: '2026-12-23 09:00:00' },
    ], project: null, parent: null, statuses: ['已导入'] }) };
    if (u === '/api/orders/2') return { ok: true, json: async () => ({ order: orders[1],
      items: supplementItems.map((x, i) => ({ pid: String(i + 1).padStart(3, '0'), raw_json: JSON.stringify(x.raw) })),
      files: [], project: null, parent: { order_no: orderNo, customer, address }, statuses: ['已导入'] }) };
    if (u === '/api/files/11') return { ok: true, arrayBuffer: async () => rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength) };
    if (u === '/api/orders/2/items/import') {
      supplementItems = body.items;
      return { ok: true, json: async () => ({ ok: true, pids: ['001', '002'], count: 2 }) };
    }
    if (u.indexOf('/api/orders/2/files?') === 0) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };

  require(path.join(ROOT, 'public/js/app.js'));
  await new Promise(r => setTimeout(r, 80));
  ok(!!document.getElementById('od-tbl'), '主壳与订单列表已渲染');

  /* 点「＋ 新建补单」→ 选关联正单 → 自动带出信息 → 创建 */
  document.getElementById('od-new').click();
  await new Promise(r => setTimeout(r, 40));
  const ps = document.getElementById('dl-parent');
  ok(!!ps && ps.options.length >= 2, '新建补单弹窗含「关联正单」下拉');
  ps.value = '1';
  ps.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(document.getElementById('dl-cus').value === customer && document.getElementById('dl-addr').value === address && document.getElementById('dl-dsg').value === '李设计',
    '选关联正单后自动带出 客户/地址/设计师');
  document.getElementById('dl-ok').click();
  await new Promise(r => setTimeout(r, 80));
  const createCall = calls.find(c => c[0] === '/api/orders' && c[1] && c[1].parent_order_id === 1);
  ok(!!createCall, '创建补单请求带 parent_order_id=1');
  ok(!!document.querySelector('#ip-tbl'), '选关联正单创建后直接弹出「从正单勾选板件」弹窗');

  /* 勾选前 2 行，改第 2 行成品长度 +100，点导入 */
  const trs = [...document.querySelectorAll('#ip-tbl tbody tr[data-ri]')];
  ok(trs.length === dataRows.length, '正单板件列表行数 = CSV 数据行数（' + trs.length + '）');
  const newLen = String(parseInt(g(dataRows[1], '成品长度'), 10) + 100);
  for (const tr of [trs[0], trs[1]]) {
    const cb = tr.querySelector('.ip-cb');
    cb.checked = true;
    cb.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }
  trs[1].querySelector('.ip-L').value = newLen;
  ok(document.getElementById('ip-count').textContent.includes('已选 2 块'), '勾选 2 块后计数正确');
  document.getElementById('ip-ok').click();
  await new Promise(r => setTimeout(r, 150));

  const itemCall = calls.find(c => c[0] === '/api/orders/2/items/import');
  ok(!!itemCall && itemCall[1].items.length === 2 && String(itemCall[1].items[1].L) === newLen,
    '批量导入 2 块板件且改动尺寸已带入提交');
  const csvCall = calls.find(c => c[0].indexOf('/api/orders/2/files?') === 0 && c[0].includes('kind=csv-src'));
  ok(!!csvCall && csvCall[2] instanceof global.Uint8Array, '补单生成并上传 32 列 GBK csv-src（Uint8Array）');
  if (csvCall) {
    const outAoa = parseCsv(new TextDecoder('gbk').decode(csvCall[2]));
    const outIdx = {}; outAoa[0].forEach((h, i) => { outIdx[h] = i; });
    ok(outAoa.length === 3 && outAoa[0].length === hdr.length, '补单 csv-src = 表头 32 列 + 2 行板件');
    ok(outAoa[2][outIdx['成品长度']] === newLen, '补单 csv-src 中改后的长度已同步（AI 工具读到的就是这个值）');
  }
  ok(!document.querySelector('#ip-tbl'), '导入成功后挑板弹窗关闭');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
