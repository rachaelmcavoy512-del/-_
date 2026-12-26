/* ============================================================
 * test_m75_packcheck.js — 分拣打包两项需求（2026-12-26 用户确认）
 * 1) 清单更新检测：进打包前比对打包板件对应的清单附件版本 vs 订单最新清单，
 *    有更新则弹窗提醒并给一键重新导入（保留已打捆进度）；取消=沿用旧板件+提醒；
 *    版本一致/老数据无版本不打扰。
 * 2) 已打捆列表板件查询：按板件字段属性（复用待打包筛选字段集）查具体板件在哪一捆，
 *    给出「板件 → B00X」结果清单 + 只显示命中捆卡片。
 * 运行：node test/test_m75_packcheck.js
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
function reset() {
  pass.length = 0; fail.length = 0;
}

let latestCheckId = 281, importedCheckId = 277, hasPanels = true;
let confirmResult = true, confirmCalls = [], calls = [];

const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
  url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
});
const w = dom.window;
w.FMS_FE_VERSION = 'test';
w.confirm = msg => { confirmCalls.push(String(msg)); return confirmResult; };
w.XLSX = { read: () => ({}) };
w.Importer = {
  parseWorkbook: () => ({
    ok: true,
    parts: [{
      orderName: '测试订单', designer: '张三', productNo: 'P9', id: 'P9', name: '新板件',
      cabinet: '柜A', module: '模块A', L: 800, W: 400, T: '18', qty: 1,
      material: '多层板', color: '白', barcode: '999', qrcode: '999',
    }],
  }),
};
w.fetch = async (url, init) => {
  init = init || {};
  calls.push({ method: init.method || 'GET', url: String(url), body: init.body || '' });
  const u = String(url);
  if (u.indexOf('/api/me') >= 0) return { ok: true, status: 200, json: async () => ({ user: { role: 'admin' } }) };
  if (u.indexOf('/api/pack/settings') >= 0) return { ok: true, status: 200, json: async () => ({ settings: {} }) };
  if (u.indexOf('/api/orders/1/panels/import') >= 0) return { ok: true, status: 200, json: async () => ({ added: 1, updated: 0, skipped: 0 }) };
  if (u.indexOf('/api/orders/1/pack-checklist-version') >= 0) return { ok: true, status: 200, json: async () => ({ ok: true }) };
  if (u.indexOf('/api/files/') >= 0) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
  if (u.indexOf('/api/orders/1/panels') >= 0) {
    return { ok: true, status: 200, json: async () => ({
      panels: hasPanels ? [{
        id: 1, pid: 'P1', panel_no: 'P1', name: '竖隔板01', cabinet: '柜A', module: '模块A',
        area: '模块A', material: '多层板', color: '白', grain: '', note: '', L: 800, W: 400, T: '18',
        qty: 2, packed_qty: 1, status: '部分打包', finish_l: 780, finish_w: 380,
        barcode: '3256500001', qrcode: '3256500001', src_json: '{}',
      }] : [],
      bundles: bundleData,
      meta: { locked: 0, order_name_src: '测试单', checklist_file_id: importedCheckId },
    }) };
  }
  if (u.indexOf('/api/orders/1') >= 0) {
    return { ok: true, status: 200, json: async () => ({
      order: { id: 1, order_no: '26-TEST', customer: '测试客户' },
      files: latestCheckId ? [{ id: latestCheckId, kind: 'checklist', name: '清单.xlsx' }] : [],
    }) };
  }
  return { ok: true, status: 200, json: async () => ({ orders: [], ok: true }) };
};
w.eval(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8'));
const PP = w.PackingPage, T = PP._test;

function bItem(over) {
  return Object.assign({
    panelId: 1, pid: 'P1', panelNo: 'P1', name: '竖隔板01', cabinet: '柜A', module: '模块A',
    area: '模块A', L: 800, W: 400, T: 18, qty: 2, qtyIn: 1,
    barcode: '3256500001', qrcode: '3256500001', material: '多层板', color: '白',
    finishL: 780, finishW: 380, edge: [], grain: '', note: '',
  }, over || {});
}
const bundleData = [
  {
    id: 10, bundle_no: 2, L: 2500, W: 1200, H: 300, cb_L: 2500, cb_W: 1200,
    created_at: '2026-12-26 10:00:00', packer: '小王',
    panels_json: JSON.stringify([
      bItem({ panelId: 2, pid: 'P2', panelNo: 'P2', name: '顶板02', color: '胡桃木', barcode: '3256500002', qrcode: '3256500002', L: 1200 }),
    ]),
  },
  {
    id: 9, bundle_no: 1, L: 2500, W: 1200, H: 300, cb_L: 2500, cb_W: 1200,
    created_at: '2026-12-26 09:00:00', packer: '小李',
    panels_json: JSON.stringify([
      bItem(),
      bItem({ panelId: 3, pid: 'P3', panelNo: 'P3', name: '侧板03', material: '实木多层', barcode: '3256500003', qrcode: '3256500003', L: 2450 }),
    ]),
  },
];

function initState() {
  T.setState({ main: w.document.getElementById('main'), orderId: 1, panels: [{}], bundles: bundleData, meta: { locked: 0, order_name_src: '测试单', checklist_file_id: importedCheckId }, order: { id: 1, order_no: '26-TEST', customer: '测试客户' }, draft: null });
  T.fstateBundle.conds.length = 0;
  T.fstateBundle.logic = 'and';
}

(async () => {
  console.log('=== 1. 清单更新检测（进打包前主动提醒） ===');
  await PP.enter(w.document.getElementById('main'));   // 设置 main

  /* ① 清单已更新 + 用户确认 → 弹窗一次并立即重新导入（带最新 checklistFileId，跳过重复进度确认） */
  latestCheckId = 281; importedCheckId = 277; hasPanels = true; confirmResult = true; confirmCalls = []; calls = [];
  await T.enterOrder(1);
  await new Promise(r => setTimeout(r, 30));
  ok(confirmCalls.length === 1 && /清单已更新/.test(confirmCalls[0]), '① 清单更新时主动弹窗提醒（只弹 1 次）');
  ok(/保留已打捆进度/.test(confirmCalls[0]), '① 提醒文案明确说明保留已打捆进度');
  const imp = calls.find(c => c.url.indexOf('/panels/import') >= 0);
  ok(!!imp && imp.method === 'POST' && /"checklistFileId":281/.test(imp.body) && /"force":1/.test(imp.body),
    '① 确认后按最新清单重新导入，并写入 checklistFileId=281');
  ok(!calls.some(c => c.url.indexOf('pack-checklist-version') >= 0), '① 已重新导入则不再走静默补记');

  /* ② 清单已更新 + 用户取消 → 不重新导入，保持旧板件 */
  latestCheckId = 281; importedCheckId = 277; confirmResult = false; confirmCalls = []; calls = [];
  await T.enterOrder(1);
  await new Promise(r => setTimeout(r, 30));
  ok(confirmCalls.length === 1, '② 取消时仍只弹一次提醒');
  ok(!calls.some(c => c.url.indexOf('/panels/import') >= 0), '② 取消后不自动导入，沿用当前板件');

  /* ③ 版本一致 → 零打扰 */
  latestCheckId = 281; importedCheckId = 281; confirmResult = true; confirmCalls = []; calls = [];
  await T.enterOrder(1);
  await new Promise(r => setTimeout(r, 30));
  ok(confirmCalls.length === 0 && !calls.some(c => c.url.indexOf('/panels/import') >= 0), '③ 清单版本一致时不弹窗、不重导');

  /* ④ 老数据 checklist_file_id=0 → 静默补记当前版本，不误报 */
  latestCheckId = 281; importedCheckId = 0; confirmResult = true; confirmCalls = []; calls = [];
  await T.enterOrder(1);
  await new Promise(r => setTimeout(r, 30));
  ok(confirmCalls.length === 0, '④ 老打包数据无版本记录时不弹窗打扰');
  ok(calls.some(c => c.url.indexOf('pack-checklist-version') >= 0 && /"checklistFileId":281/.test(c.body)),
    '④ 老数据静默补记 checklistFileId=281（不改板件）');

  console.log('=== 2. 已打捆列表按板件字段查询 ===');
  initState();

  /* 字段映射：捆内快照 → PK_FILTER_FIELDS 同一口径 */
  const mapped = T.bundleItemAsPanel(bundleData[0].panels_json && JSON.parse(bundleData[0].panels_json)[0]);
  ok(mapped.panel_no === 'P2' && mapped.finish_l === 780 && mapped.qty === 1,
    '捆内快照字段映射正确（panelNo→panel_no / finishL→finish_l / qtyIn→qty）');
  const fArea = T.PK_FILTER_FIELDS.find(f => f.key === 'area');
  const fCode = T.PK_FILTER_FIELDS.find(f => f.key === 'qrcode');
  ok(String(fArea.get(mapped)) === '模块A' && String(fCode.get(mapped)) === '3256500002',
    '区域/数字条码取值与待打包筛选同口径');

  /* 按板件名称查 → 命中 B001 */
  T.fstateBundle.conds.push({ field: 'name', op: 'contains', val: '竖隔板', val2: '' });
  let hits = T.queryBundledPanels();
  ok(hits.length === 1 && hits[0].b.bundle_no === 1, '按板件名称「竖隔板」命中 B001（1 条）');

  /* 按数字条码查 → 命中 B002 */
  T.fstateBundle.conds = [{ field: 'qrcode', op: 'eq', val: '3256500002', val2: '' }];
  hits = T.queryBundledPanels();
  ok(hits.length === 1 && hits[0].b.bundle_no === 2, '按数字条码 3256500002 命中 B002');

  /* 按长度数字条件查 → 命中 B001 的侧板03（2450） */
  T.fstateBundle.conds = [{ field: 'L', op: 'gt', val: '2000', val2: '' }];
  hits = T.queryBundledPanels();
  ok(hits.length === 1 && hits[0].x.name === '侧板03' && hits[0].b.bundle_no === 1,
    '按长度 >2000 命中 B001 的侧板03（数字筛选生效）');

  /* 按颜色查 + 渲染结果清单与捆卡片 */
  T.fstateBundle.conds = [{ field: 'color', op: 'eq', val: '胡桃木', val2: '' }];
  hits = T.queryBundledPanels();
  ok(T.hasBundleQuery() && hits.length === 1 && hits[0].b.bundle_no === 2, '按颜色「胡桃木」命中 B002');
  T.renderBundles();
  let html = w.document.getElementById('pk-bundlebox').innerHTML;
  ok(/查到 <b>1<\/b> 块板件，分布在 <b>1<\/b> 捆/.test(html), '查询结果直接汇总命中块数与捆数');
  ok(/data-gobundle="10"/.test(html) && /B002/.test(html), '结果清单直接写明捆号 B002 并可定位到该捆');
  ok(html.indexOf('data-id="9"') < 0, '只显示命中的捆卡片，未命中捆不显示');

  /* 清空查询 → 恢复全量捆卡片 */
  T.fstateBundle.conds = [];
  ok(!T.hasBundleQuery(), '清空条件后回到非查询态');
  T.renderBundles();
  html = w.document.getElementById('pk-bundlebox').innerHTML;
  ok(html.indexOf('data-id="10"') >= 0 && html.indexOf('data-id="9"') >= 0 && html.indexOf('查到') < 0,
    '无查询条件时保持原有全部捆卡片展示');

  console.log('=== 3. 后端/界面接入守护 ===');
  const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'api.js'), 'utf8');
  const pgSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'packing-page.js'), 'utf8');
  ok(/checklist_file_id INTEGER NOT NULL DEFAULT 0/.test(dbSrc) && /ALTER TABLE pack_meta ADD COLUMN checklist_file_id/.test(dbSrc),
    'pack_meta 有 checklist_file_id 列且含老库升级');
  ok(/checklist_file_id = CASE WHEN excluded\.checklist_file_id > 0/.test(apiSrc) && /route\('POST', '\/api\/orders\/:id\/pack-checklist-version'/.test(apiSrc),
    '导入写清单版本 + 老数据静默补记接口齐备');
  ok(/renderFilterBar\('pk-bundlefilter', fstateBundle/.test(pgSrc) && /id="pk-bundlefilter"/.test(pgSrc),
    '已打捆上方挂载字段查询条（复用待打包字段集）');
  ok(/const latestCheck = \(d\.files \|\| \[\]\)\.find\(f => f\.kind === 'checklist'\)/.test(pgSrc),
    '与「开料排版」M1-74 同口径：按订单最新 checklist 附件判定');

  console.log('=== 4. 真实服务进程 API 端到端（独立数据目录） ===');
  const { spawn } = require('child_process');
  const os = require('os');
  const root = path.join(__dirname, '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m75-'));
  const PORT = 18791;
  let cookie = '';
  const srv = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATA_DIR: path.join(tmp, 'data'), FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup'),
      NODE_NO_WARNINGS: '1',
    }),
    stdio: 'ignore',
  });
  async function req(method, url, body) {
    return new Promise((resolve, reject) => {
      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const headers = Object.assign({}, cookie ? { Cookie: cookie } : {},
        payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {});
      const r = require('http').request({ hostname: '127.0.0.1', port: PORT, path: url, method, headers }, res => {
        let buf = '';
        res.on('data', d => { buf += d; });
        res.on('end', () => {
          let data = buf;
          try { data = JSON.parse(buf); } catch (e) { }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      });
      r.on('error', reject);
      if (payload) r.write(payload);
      r.end();
    });
  }
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try { const h = await req('GET', '/api/health'); up = h.status === 200; } catch (e) { await new Promise(r => setTimeout(r, 200)); }
    }
    ok(up, '独立服务启动成功（新列/老库升级 SQL 无错）');
    if (up) {
      const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
      ok(lg.status === 200, '管理员登录');
      cookie = (lg.headers['set-cookie'][0] || '').split(';')[0];
      await req('POST', '/api/me/password', { old: 'admin888', new: 'admin666888' });
      const od = await req('POST', '/api/orders', { customer: 'M1-75自测' });
      const oid = od.data && od.data.order && od.data.order.id;
      ok(!!oid, '创建测试订单');
      const items = [{
        pid: 'P1', panelNo: 'P1', name: '测试板01', cabinet: '柜A', module: '模块A',
        L: 800, W: 400, T: '18', qty: 1, barcode: '88801', qrcode: '88801',
      }];
      const im = await req('POST', '/api/orders/' + oid + '/panels/import', { items, meta: {}, checklistFileId: 281 });
      ok(im.status === 200 && im.data.added === 1, '导入板件成功（带 checklistFileId=281）');
      const g1 = await req('GET', '/api/orders/' + oid + '/panels');
      ok(g1.status === 200 && g1.data.meta.checklist_file_id === 281, 'GET panels 返回已记录清单版本 281');
      const ver = await req('POST', '/api/orders/' + oid + '/pack-checklist-version', { checklistFileId: 999 });
      ok(ver.status === 200 && ver.data.checklistFileId === 999, '静默补记接口可用');
      const g2 = await req('GET', '/api/orders/' + oid + '/panels');
      ok(g2.data.meta.checklist_file_id === 999 && g2.data.panels.length === 1, '补记后版本=999 且板件零改动');
    }
  } finally {
    srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }

  console.log('\n合计: ' + pass.length + ' 过 / ' + fail.length + ' 败');
  if (fail.length) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
