/* ============================================================
 * test_m59_supplement_fullfields.js — 补单全字段 / 地址回写 / 条码规则 / 排版并入
 * 1) 服务端真实服务回环：order_items 全字段、正单条码一致、手工新条码、PUT 编辑
 * 2) 前端 jsdom：关联正单搜索+切换覆盖、全字段编辑弹窗（挑板/手工/明细编辑）
 * 3) 排版页 jsdom：补单读全字段（标签地址/颜色/区域/条码）、已有项目自动并入新增板件
 * 运行：node test/test_m59_supplement_fullfields.js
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
const SAMPLE = path.join(ROOT, '..', '测试清单', '261120-146-26-11471和栖云境401.csv');
const PORT = 18859;
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

function req(method, p2, body, cookie, raw) {
  return new Promise((resolve, reject) => {
    const data = raw ? raw : (body != null ? Buffer.from(JSON.stringify(body)) : null);
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p2, method: method,
      headers: Object.assign(
        data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {},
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
const RAW_HEADERS = ['板号', '项目地址', '房间', '柜体', '板件名称', '材质', '颜色', '成品长度', '成品宽度', '厚度', '数量', '成品面积(㎡)', '纹理', '开门方向', '板件备注', '对纹组', '前封边', '后封边', '左封边', '右封边', '异形', '板件条码', '客户', '房间备注', '板件名称(不含房间柜体)', '订单备注', '孔槽数量', '门板', '铰链数据', '高光板', '特殊工艺', '订单号'];

async function serverPart() {
  console.log('=== 1. 服务端全字段 / 条码规则 ===');
  if (!fs.existsSync(SAMPLE)) { console.log('（跳过：测试清单样表不存在）'); return null; }
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m59-'));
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
    const rawBuf = fs.readFileSync(SAMPLE);
    const aoa = parseCsv(new TextDecoder('gbk').decode(rawBuf));
    const hdr = aoa[0], dataRows = aoa.slice(1);
    const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
    const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
    const ORDER_NO = 'ZD-TEST-M59';
    const customer = g(dataRows[0], '客户'), address = g(dataRows[0], '项目地址');
    const od = await req('POST', '/api/orders/import', { order_no: ORDER_NO, customer, address, designer: '李设计', remark: '' }, cookie);
    const oid = od.json.order.id;
    await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('正单.csv') + '&kind=csv-src', null, cookie, rawBuf);
    const bd = await req('POST', '/api/orders', { parent_order_id: oid }, cookie);
    const bid = bd.json.order.id;

    /* 从正单勾选 2 块（带完整 raw）→ 条码与原板件一致 */
    const chosen = dataRows.slice(0, 2).map(r => ({
      raw: r, name: g(r, '板件名称'), L: g(r, '成品长度'), W: g(r, '成品宽度'), T: g(r, '厚度'),
      qty: g(r, '数量') || '1', material: g(r, '材质'), color: g(r, '颜色'), grain: g(r, '纹理'),
      edge: ['前封边', '后封边', '左封边', '右封边'].map(k => g(r, k) || '0').join('|'),
      note: g(r, '板件备注'), grain_group: g(r, '对纹组'), order_name: g(r, '项目地址'),
      module: g(r, '房间'), cabinet: g(r, '柜体'), barcode: g(r, '板件条码'),
      product_no: g(r, '板号'), special: g(r, '异形'), door: g(r, '门板'), special_process: g(r, '特殊工艺'),
    }));
    const bi = await req('POST', '/api/orders/' + bid + '/items/import', { items: chosen }, cookie);
    ok(bi.status === 200 && bi.json.count === 2, '批量导入 2 块带完整原始行');
    const d1 = await req('GET', '/api/orders/' + bid, null, cookie);
    const it0 = d1.json.items[0], it1 = d1.json.items[1];
    ok(it0.barcode === g(dataRows[0], '板件条码') && it1.barcode === g(dataRows[1], '板件条码'),
      '从正单导入：条码与原板件完全一致（' + it0.barcode + ' / ' + it1.barcode + '）');
    ok(it0.order_name === address && it0.color === g(dataRows[0], '颜色') && it0.module === g(dataRows[0], '房间')
      && it0.cabinet === g(dataRows[0], '柜体') && it0.product_no === g(dataRows[0], '板号')
      && Array.isArray(JSON.parse(it0.raw_json)),
      '项目地址/颜色/房间/柜体/板号/raw_json 全字段落库');

    /* 手工添加板件 → 自动生成新条码（不同于正单） */
    const man = await req('POST', '/api/orders/' + bid + '/items', {
      name: '手工补板', L: 600, W: 400, T: '18', qty: 1,
      material: '混油多层板', color: '混油2-1', module: '003主卧', cabinet: '衣柜', order_name: '26-11471和栖云境401',
    }, cookie);
    ok(man.status === 200, '手工添加板件成功');
    const d2 = await req('GET', '/api/orders/' + bid, null, cookie);
    const mit = d2.json.items[2];
    ok(/^9\d{12}$/.test(mit.barcode) && mit.barcode !== it0.barcode && mit.barcode !== it1.barcode,
      '手工板件自动生成 13 位新条码（' + mit.barcode + '），区别于正单');
    ok(mit.order_name === '26-11471和栖云境401' && mit.color === '混油2-1' && mit.module === '003主卧',
      '手工板件地址/颜色/区域落库');

    /* PUT 编辑全字段（改项目地址/颜色/区域，并验证清空字段生效） */
    const editedRaw = chosen[0].raw.slice();
    editedRaw[idx['项目地址']] = '26-11457王勇-印象外滩17-1208';
    editedRaw[idx['颜色']] = '混油2-1';
    editedRaw[idx['房间']] = '009补单区';
    editedRaw[idx['板件备注']] = '';
    const ed = await req('PUT', '/api/orders/' + bid + '/items/' + it0.id, {
      raw: editedRaw, name: chosen[0].name, L: chosen[0].L, W: chosen[0].W, T: chosen[0].T, qty: 1,
    }, cookie);
    ok(ed.status === 200, 'PUT 编辑单件全字段成功');
    const d3 = await req('GET', '/api/orders/' + bid, null, cookie);
    const e0 = d3.json.items[0];
    ok(e0.order_name === '26-11457王勇-印象外滩17-1208' && e0.color === '混油2-1' && e0.module === '009补单区'
      && e0.note === '' && e0.barcode === it0.barcode,
      '编辑后地址/颜色/区域更新、空备注可清空、条码保持不变');
    return { cookie, oid, bid, chosen, editedRaw, sample: rawBuf };
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
  }
}

async function appPart() {
  console.log('=== 2. 补单前端全字段 / 搜索 / 切换覆盖 ===');
  const rawBuf = fs.readFileSync(SAMPLE);
  const rawText = new TextDecoder('gbk').decode(rawBuf);
  const aoa = parseCsv(rawText);
  const hdr = aoa[0], dataRows = aoa.slice(1);
  const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
  const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
  const orderNo = g(dataRows[0], '订单号'), customer = g(dataRows[0], '客户'), address = g(dataRows[0], '项目地址');

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; global.TextDecoder = TextDecoder;
  dom.window.confirm = () => true; global.confirm = () => true;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/vendor/gbk.js'), 'utf8')))(dom.window);

  const parents = [
    { id: 1, order_no: orderNo, customer, address, designer: '李设计', status: '生产中', created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00', cut_stats: '' },
    { id: 3, order_no: '261214-231', customer: '捷丰', address: '26-12575东品和院5-1201', designer: '王设计', status: '生产中', created_at: '2026-12-23 09:00:00', status_at: '2026-12-23 10:00:00', cut_stats: '' },
  ];
  const manual = { id: 2, order_no: 'BD-20261223-01', source: 'manual', customer: '捷丰', address: '26-12575东品和院5-1201', designer: '王设计', status: '已导入', created_at: '2026-12-23 11:00:00', status_at: '2026-12-23 11:00:00', parent_order_id: 3, cut_stats: '' };
  const calls = [];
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
    if (u.indexOf('/api/orders?source=import') === 0) return { ok: true, json: async () => ({ orders: parents }) };
    if (u.indexOf('/api/orders?') === 0 || u === '/api/orders') return { ok: true, json: async () => ({ orders: [manual], statuses: ['已导入'] }) };
    if (u === '/api/orders' && init && init.method === 'POST') return { ok: true, json: async () => ({ order: manual }) };
    if (u === '/api/orders/1') return { ok: true, json: async () => ({ order: parents[0], items: [], files: [
      { id: 11, kind: 'csv-src', orig_name: '正单.csv', size: rawBuf.length, version: 1, uploaded_by: 'admin', uploaded_at: '2026-12-23 09:00:00' },
    ], project: null, parent: null, statuses: ['已导入'] }) };
    if (u === '/api/orders/2') return { ok: true, json: async () => ({ order: manual, items: [], files: [], project: null, parent: parents[1], statuses: ['已导入'] }) };
    if (u === '/api/orders/3') return { ok: true, json: async () => ({ order: parents[1], items: [], files: [
      { id: 11, kind: 'csv-src', orig_name: '正单.csv', size: rawBuf.length, version: 1, uploaded_by: 'admin', uploaded_at: '2026-12-23 09:00:00' },
    ], project: null, parent: null, statuses: ['已导入'] }) };
    if (u === '/api/files/11') return { ok: true, arrayBuffer: async () => rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength) };
    if (u.indexOf('/api/orders/2/items/import') === 0) return { ok: true, json: async () => ({ ok: true, count: 2, pids: ['001', '002'] }) };
    if (u.indexOf('/api/orders/2/items') === 0) return { ok: true, json: async () => ({ ok: true, pids: ['003'] }) };
    if (u.indexOf('/api/orders/2/files?') === 0) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  await new Promise(r => setTimeout(r, 80));

  /* 关联正单搜索 + 切换覆盖 */
  document.getElementById('od-new').click();
  await new Promise(r => setTimeout(r, 40));
  const kw = document.getElementById('dl-ps-kw'), ps = document.getElementById('dl-parent');
  ok(!!kw && ps.options.length === 3, '新建补单弹窗有关联正单搜索框与列表（size=6）');
  kw.value = '捷丰';
  kw.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  ok(ps.options.length === 2 && ps.options[1].text.includes('261214-231'), '输入「捷丰」搜索过滤出对应正单');
  ps.value = '1'; ps.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ps.value = '3'; ps.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  ok(document.getElementById('dl-cus').value === '捷丰' && document.getElementById('dl-addr').value === '26-12575东品和院5-1201'
    && document.getElementById('dl-dsg').value === '王设计', '切换关联正单后客户/地址/设计师直接更新为新正单');
  document.getElementById('dl-cancel').click();

  /* 详情页：手工添加全字段弹窗 + 新条码 */
  document.querySelector('#od-tbl tbody a[data-act=open]').click();
  await new Promise(r => setTimeout(r, 60));
  document.getElementById('it-add').click();
  await new Promise(r => setTimeout(r, 30));
  const pf = document.querySelector('#pf-ok');
  ok(!!pf && document.querySelectorAll('#pf-cancel').length === 1 && document.querySelectorAll('[data-ci]').length === 32,
    '手工添加打开全字段弹窗（32 列全部可编辑）');
  const bcInput = document.querySelector('input[data-ci="21"]');   // 板件条码
  ok(/^9\d{12}$/.test(bcInput.value), '手工板件初始生成 13 位新条码');
  pf.click();
  await new Promise(r => setTimeout(r, 50));
  const addCall = calls.find(c => c[0] === '/api/orders/2/items' && c[1]);
  ok(!!addCall && addCall[1].raw && addCall[1].raw.length === 32 && addCall[1].barcode === bcInput.value,
    '手工添加提交 32 列 raw 与新条码');

  /* 详情页：从正单挑板 → 全字段编辑 → 条码保持原值、项目地址可改 */
  document.getElementById('it-from-parent').click();
  await new Promise(r => setTimeout(r, 80));
  const tr0 = document.querySelector('#ip-tbl tbody tr[data-ri="0"]');
  const origBarcode = g(dataRows[0], '板件条码');
  ok(tr0 && tr0.textContent.includes(origBarcode), '挑板列表显示原板件条码');
  tr0.querySelector('.ip-full').click();
  await new Promise(r => setTimeout(r, 30));
  const addrCi = RAW_HEADERS.indexOf('项目地址'), colorCi = RAW_HEADERS.indexOf('颜色');
  document.querySelector('input[data-ci="' + addrCi + '"]').value = '26-11457王勇-印象外滩17-1208';
  document.querySelector('input[data-ci="' + colorCi + '"]').value = '混油2-1';
  document.querySelector('#pf-ok').click();
  await new Promise(r => setTimeout(r, 30));
  const tr0b = document.querySelector('#ip-tbl tbody tr[data-ri="0"]');
  tr0b.querySelector('.ip-cb').checked = true;
  tr0b.querySelector('.ip-cb').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  document.getElementById('ip-ok').click();
  await new Promise(r => setTimeout(r, 80));
  const impCall = calls.find(c => c[0] === '/api/orders/2/items/import' && c[1]);
  ok(!!impCall && impCall[1].items[0].barcode === origBarcode, '从正单导入：条码与原板件一致（未被重新生成）');
  ok(!!impCall && impCall[1].items[0].order_name === '26-11457王勇-印象外滩17-1208'
    && impCall[1].items[0].color === '混油2-1',
    '全字段编辑改项目地址/颜色后同步提交（供标签与 AI 工具使用）');
}

async function nestingPart() {
  console.log('=== 3. 排版页读全字段 + 已有项目并入新增板件 ===');
  const rawBuf = fs.readFileSync(SAMPLE);
  const aoa = parseCsv(new TextDecoder('gbk').decode(rawBuf));
  const hdr = aoa[0], dataRows = aoa.slice(1);
  const idx = {}; hdr.forEach((h, i) => { idx[h] = i; });
  const g = (r, k) => String(r[idx[k]] == null ? '' : r[idx[k]]).trim();
  const makeItem = (r, pid) => ({
    id: parseInt(pid, 10), pid, name: g(r, '板件名称'), L: parseInt(g(r, '成品长度'), 10), W: parseInt(g(r, '成品宽度'), 10),
    T: g(r, '厚度'), qty: 1, material: g(r, '材质'), color: g(r, '颜色'), grain: g(r, '纹理'),
    edge: ['前封边', '后封边', '左封边', '右封边'].map(k => g(r, k) || '0').join('|'),
    note: g(r, '板件备注'), grain_group: g(r, '对纹组'), order_name: '26-11457王勇-印象外滩17-1208',
    module: '009补单区', cabinet: g(r, '柜体'), barcode: g(r, '板件条码'), product_no: g(r, '板号'),
    special: g(r, '异形'), door: g(r, '门板'), special_process: g(r, '特殊工艺'), raw_json: JSON.stringify(r),
  });
  const items = [makeItem(dataRows[0], '001')];
  let savedState = null;
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
  global.window.XLSX = global.XLSX;
  global.window.ConvertEngine = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public/js/lib/importer.js'), 'utf8')))(dom.window);
  global.Importer = dom.window.Importer;
  /* project 的 GET/PUT 同路径 → 用 init.method 区分 */
  global.fetch = async (p, init) => {
    const u = String(p);
    if (u === '/api/orders/2') return { ok: true, json: async () => ({
      order: { id: 2, order_no: 'BD-20261223-01', source: 'manual', customer: '捷丰', status: '排版中' },
      files: [], items,
    }) };
    if (u === '/api/orders/2/project' && init && init.method === 'PUT') {
      const payload = JSON.parse(init.body);
      savedState = typeof payload.json === 'string' ? JSON.parse(payload.json) : payload.json;
      return { ok: true, json: async () => ({ ok: true, version: 2 }) };
    }
    if (u === '/api/orders/2/project') return { ok: true, json: async () => ({ project: savedState ? { json: JSON.stringify(savedState), version: 1, saved_by: 'admin' } : null }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/nesting-page.js'));
  const NP = dom.window.NestingPage;
  await NP.open(document.getElementById('main'), 2);
  await new Promise(r => setTimeout(r, 1400));   // 云端防抖保存 1200ms
  const p0 = savedState && savedState.groups[0] && savedState.groups[0].parts[0];
  ok(!!p0 && p0.color === g(dataRows[0], '颜色') && p0.module === '009补单区' && p0.orderName === '26-11457王勇-印象外滩17-1208',
    '排版读补单明细：标签颜色/区域/地址全部有值（不再为空）');
  ok(!!p0 && p0.barcode === g(dataRows[0], '板件条码'), '排版补单板件条码与原板件一致');
  const firstGroupKey = savedState.groups[0].key, firstPartCount = savedState.groups[0].parts.length;
  const firstSheets = (savedState.groups[0].sheets || []).length;
  /* 模拟已有排版项目 + 新增 1 块板件明细 */
  items.push(makeItem(dataRows[1], '002'));
  await NP.open(document.getElementById('main'), 2);
  await new Promise(r => setTimeout(r, 1400));   // 云端防抖保存 1200ms
  const g1 = savedState.groups.find(x => x.key === firstGroupKey);
  ok(!!g1 && g1.parts.length === firstPartCount + 1, '已有排版项目后新增板件自动并入分组');
  ok(!!g1 && (g1.sheets || []).length === firstSheets, '并入新板件未改动已排好的大板');
}

async function main() {
  await serverPart();
  await appPart();
  await nestingPart();
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
