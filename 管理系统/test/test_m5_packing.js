/* M5 Phase2 测试：分拣打包（服务端共享数据，不再拆油漆/免漆）
 * 覆盖：板件导入（合成数据 + 真实清单宁海至臻府）、类型判定、扫码打捆草稿、成捆、
 *       编辑捆包（加板/移板/尺寸纸皮重算）、删捆回退、重复导入防呆、审计
 * 运行：node test/test_m5_packing.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PORT = 18690;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m5-test-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');
const REAL_XLSX_DIR = 'C:/Users/change/Desktop/26-11409宁海至臻府6-5031111/saw';
function realXlsxPath() {
  // 用户可能重命名验收文件（如 -测试排版打包），按特征自动找
  if (fs.existsSync(REAL_XLSX_DIR)) {
    const hit = fs.readdirSync(REAL_XLSX_DIR).find(f => f.indexOf('宁海至臻府开料清单') >= 0 && f.toLowerCase().endsWith('.xlsx'));
    if (hit) return REAL_XLSX_DIR + '/' + hit;
  }
  return null;
}

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
function req(method, p, { jsonBody, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const body = jsonBody ? Buffer.from(JSON.stringify(jsonBody)) : null;
    const r = http.request(BASE + p, {
      method,
      headers: Object.assign(
        { Cookie: cookie || '' },
        body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}
      ),
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let data = null;
        try { data = JSON.parse(buf.toString('utf8')); } catch (e) { data = buf; }
        resolve({ status: res.statusCode, data, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}
let cookie = '';

async function main() {
  console.log('=== M5 分拣打包测试（临时数据目录 ' + tmp + '） ===');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'inherit',
  });
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/health'); up = true; break; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动 /api/health');

  // admin 登录 + 改密
  let r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'admin888' } });
  cookie = (r.headers['set-cookie'] || [''])[0].split(';')[0];
  await req('POST', '/api/me/password', { jsonBody: { old: 'admin888', new: 'admintest1' }, cookie });
  ok((await req('GET', '/api/me', { cookie })).status === 200, 'admin 登录并完成改密');

  // 建订单
  r = await req('POST', '/api/orders', { jsonBody: { customer: '宁海至臻府', address: '6-503' }, cookie });
  const oid = r.data.order.id;
  ok(!!oid, '创建测试订单');

  console.log('\n== 板件导入与类型判定 ==');
  r = await req('POST', '/api/orders/' + oid + '/panels/import', {
    jsonBody: { items: [
      { name: 'A柜层板01', L: 800, W: 400, T: '18', qty: 2, material: '免漆欧松板PET', color: '茶白色', cabinet: '地柜A', barcode: 'B001', qrcode: 'B001', pid: 'p0' },
      { name: 'B柜门板01', L: 1200, W: 600, T: '22', qty: 1, material: '木皮水曲柳', color: '原木色', cabinet: '柜B', barcode: 'B002', qrcode: 'B002', pid: 'p1' },
      { name: 'C柜背板01', L: 900, W: 300, T: '9', qty: 1, material: '混油密度板', color: '白色', cabinet: '柜C', barcode: 'B003', qrcode: 'B003', pid: 'p2' },
      { name: 'D柜抽面01', L: 500, W: 200, T: '18', qty: 1, material: '免漆', color: '灰色', cabinet: '柜D', barcode: 'B004', qrcode: 'B004', pid: 'p3' },
    ], meta: { orderName: '印象外滩17栋1208' } }, cookie });
  ok(r.status === 200 && r.data.added === 4, '导入 4 条板件（带清单订单名）');
  r = await req('GET', '/api/pack/orders', { cookie });
  const po = r.data.orders.find(x => x.id === oid);
  ok(!!po && po.type === '混合' && po.panels_total === 5 && po.panels_packed === 0, '类型=混合（油漆+免漆），总板数按 qty 计=5');
  ok(po.order_name_src === '印象外滩17栋1208', '打包订单列表带 order_name_src（清单订单名）');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  ok(r.data.panels.length === 4 && r.data.panels[0].status === '待打包', '板件列表 4 条，状态待打包');
  const panels = r.data.panels;
  const P = {}; panels.forEach(x => { P[x.barcode] = x; });

  console.log('\n== 扫码打捆（草稿） ==');
  r = await req('POST', '/api/orders/' + oid + '/bundle/draft', { jsonBody: { panelId: P['B001'].id }, cookie });
  ok(r.status === 200 && JSON.parse(r.data.draft.panels_json).length === 1 && r.data.panel.remain === 1, '扫码 B001 计入草稿（qty=2，余 1）');
  r = await req('POST', '/api/orders/' + oid + '/bundle/draft', { jsonBody: { panelId: P['B001'].id }, cookie });
  ok(r.status === 200 && r.data.panel.remain === 0, '再扫 B001（余 0，计满）');
  r = await req('POST', '/api/orders/' + oid + '/bundle/draft', { jsonBody: { panelId: P['B001'].id }, cookie });
  ok(r.status === 400, 'B001 计满后再扫被拒');
  r = await req('POST', '/api/orders/' + oid + '/bundle/draft', { jsonBody: { panelId: P['B002'].id }, cookie });
  ok(r.status === 200, '扫码 B002 计入草稿');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  ok(r.data.panels.find(x => x.barcode === 'B001').status === '待打包', '草稿阶段板件状态不变（成捆才转已打包）');

  console.log('\n== 成捆 ==');
  r = await req('POST', '/api/orders/' + oid + '/bundles', { jsonBody: { packer: '老王' }, cookie });
  ok(r.status === 200 && r.data.bundle.bundle_no === 1 && r.data.bundle.packer === '老王', '成捆：捆号 1，打包人记录');
  // 捆尺寸：长=max(800,1200)=1200 宽=600 高=18*2+22=58 纸皮=(1200+116, 600+116)
  const b1 = r.data.bundle;
  ok(b1.L === 1200 && b1.W === 600 && b1.H === 58 && b1.cb_L === 1316 && b1.cb_W === 716, '捆尺寸与纸皮计算正确（长宽=最大件，高=厚合计）');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  ok(r.data.panels.find(x => x.barcode === 'B001').status === '已打包' && r.data.panels.find(x => x.barcode === 'B001').packed_qty === 2, '成捆后 B001 已打包（packed_qty=2）');
  ok(r.data.panels.find(x => x.barcode === 'B002').status === '已打包', 'B002 已打包');
  r = await req('GET', '/api/orders/' + oid, { cookie });
  ok(r.data.order.status === '打包中', '成捆后订单状态自动 → 打包中');
  r = await req('POST', '/api/orders/' + oid + '/bundles', { jsonBody: {}, cookie });
  ok(r.status === 400, '空草稿成捆被拒');

  console.log('\n== 编辑捆包（加板/移板，捆号不变） ==');
  r = await req('PUT', '/api/bundles/' + b1.id, { jsonBody: { add: [{ panelId: P['B003'].id }] }, cookie });
  ok(r.status === 200 && JSON.parse(r.data.bundle.panels_json).length === 3, '加板 B003 进捆');
  r = await req('PUT', '/api/bundles/' + b1.id, { jsonBody: { remove: [{ panelId: P['B001'].id, qtyIn: 1 }] }, cookie });
  ok(r.status === 200, '从捆中移出 B001 一件');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  const p1 = r.data.panels.find(x => x.barcode === 'B001'), p3 = r.data.panels.find(x => x.barcode === 'B003');
  ok(p1.packed_qty === 1 && p1.status === '待打包', 'B001 移出一件后回到待打包（packed_qty=1）');
  ok(p3.packed_qty === 1 && p3.status === '已打包', 'B003 已打包');
  ok(r.data.bundles.find(x => x.bundle_no === 1).bundle_no === 1, '捆号始终不变');

  console.log('\n== 第二捆 + 删捆回退 ==');
  await req('POST', '/api/orders/' + oid + '/bundle/draft', { jsonBody: { panelId: P['B001'].id }, cookie });
  r = await req('POST', '/api/orders/' + oid + '/bundles', { jsonBody: { packer: '小李' }, cookie });
  ok(r.status === 200 && r.data.bundle.bundle_no === 2, '第二捆捆号递增为 2');
  r = await req('DELETE', '/api/bundles/' + r.data.bundle.id, { cookie });
  ok(r.status === 200, '删除第二捆');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  ok(r.data.panels.find(x => x.barcode === 'B001').packed_qty === 1 && r.data.panels.find(x => x.barcode === 'B001').status === '待打包', '删捆后 B001 回到待打包');

  console.log('\n== 重复导入防呆 ==');
  r = await req('POST', '/api/orders/' + oid + '/panels/import', { jsonBody: { items: [{ name: '重名板', L: 1, W: 1, T: '18', qty: 1, barcode: 'B001', qrcode: 'B001' }] }, cookie });
  ok(r.status === 409, '已有打包进度时重复导入需确认（409）');
  r = await req('POST', '/api/orders/' + oid + '/panels/import', { jsonBody: { force: 1, items: [
    { name: '重名板', L: 1, W: 1, T: '18', qty: 1, barcode: 'B001', qrcode: 'B001' },
    { name: '新板E', L: 600, W: 300, T: '18', qty: 1, barcode: 'B005', qrcode: 'B005' },
  ] }, cookie });
  ok(r.status === 200 && r.data.added === 1 && (r.data.updated || 0) === 1, 'force 导入：B001 原位刷新字段（不新增），新增 B005');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  const b1row = r.data.panels.find(x => x.barcode === 'B001');
  ok(b1row && b1row.name === '重名板' && b1row.packed_qty === 1, 'B001 字段已刷新（name=重名板）且打包进度保留（packed_qty=1）');
  ok(r.data.panels.length === 5, '板件总数不变（无重复行）');

  console.log('\n== 真实清单端到端（宁海至臻府，与排版共用同一份文件） ==');
  const REAL_XLSX = realXlsxPath();
  if (REAL_XLSX) {
    const XLSXM = require('../public/js/vendor/xlsx.full.min.js');
    globalThis.XLSX = XLSXM;  // importer.js 内部引用全局 XLSX
    const Imp = require('../public/js/lib/importer.js').Importer;
    const parsed = Imp.parseWorkbook(XLSXM.read(fs.readFileSync(REAL_XLSX)));
    ok(parsed.ok && parsed.parts.length > 100, '真实清单解析成功（' + parsed.parts.length + ' 行）');
    r = await req('POST', '/api/orders', { jsonBody: { customer: '宁海至臻府-打包验收', address: '6-503' }, cookie });
    const oid2 = r.data.order.id;
    const items = parsed.parts.map(p => ({ pid: p.id, panelNo: p.productNo, name: p.name, cabinet: p.cabinet, module: p.module, area: p.module || p.cabinet, L: p.L, W: p.W, T: String(p.T || '18'), qty: p.qty || 1, material: p.material, color: p.color, barcode: p.barcode, qrcode: p.qrcode, note: p.note, finishL: p.finishL, finishW: p.finishW, edge: p.edge, grain: p.grain, grainGroup: p.grainGroup || '', special: p.special, src: p }));
    r = await req('POST', '/api/orders/' + oid2 + '/panels/import', { jsonBody: { items: items, meta: { orderName: (parsed.parts[0] && parsed.parts[0].orderName) || '', designer: (parsed.parts[0] && parsed.parts[0].designer) || '' } }, cookie });
    ok(r.status === 200 && r.data.added === parsed.parts.length, '真实清单全部入库（' + r.data.added + ' 条，无跳过）');
    r = await req('GET', '/api/pack/orders', { cookie });
    const po2 = r.data.orders.find(x => x.id === oid2);
    ok(po2.type === '混合' && po2.panels_total === parsed.parts.reduce((s, x) => s + (x.qty || 1), 0), '真实订单类型=混合，总板数与清单一致');
    // 分类进度：四类之和=总板数，分类与材质字段口径一致
    r = await req('GET', '/api/pack/orders', { cookie });
    const pr2 = (r.data.orders.find(x => x.id === oid2) || {}).prog || {};
    const sumT = ['混油', '木皮', '免漆', '其它'].reduce((s, k) => s + (pr2[k] ? pr2[k].total : 0), 0);
    const expectK = m => { const x = String(m || ''); return /免漆/.test(x) ? '免漆' : /混油/.test(x) ? '混油' : /木皮/.test(x) ? '木皮' : '其它'; };
    const expect = {};
    parsed.parts.forEach(p => { const k = expectK(p.material); expect[k] = (expect[k] || 0) + (p.qty || 1); });
    const perOk = ['混油', '木皮', '免漆', '其它'].every(k => (pr2[k] ? pr2[k].total : 0) === (expect[k] || 0));
    ok(sumT === po2.panels_total && perOk, '分类进度：混油/木皮/免漆/其它 各类板数与材质口径一致（混油' + (pr2['混油'] || {}).total + '/木皮' + (pr2['木皮'] || {}).total + '/免漆' + (pr2['免漆'] || {}).total + '/其它' + (pr2['其它'] || {}).total + '）');
    // 标签数据一致性：打包库 src_json 必须与排版 importer 输出逐字段一致（板件标签=排版标签的数据保障）
    r = await req('GET', '/api/orders/' + oid2 + '/panels', { cookie });
    ok(r.data.meta && r.data.meta.order_name_src === (parsed.parts[0].orderName || ''), '清单头部订单名入库（' + (r.data.meta ? r.data.meta.order_name_src : '') + '）');
    let labelMismatch = 0, labelChecked = 0;
    const byPid = {};
    r.data.panels.forEach(pp => { byPid[pp.pid] = pp; });
    parsed.parts.forEach(part => {
      const pp = byPid[part.id];
      if (!pp || !pp.src_json) { labelMismatch++; return; }
      let src; try { src = JSON.parse(pp.src_json); } catch (e) { labelMismatch++; return; }
      labelChecked++;
      const cmp = ['name', 'cabinet', 'module', 'material', 'color', 'note', 'productNo', 'finishL', 'finishW', 'qrcode', 'barcode', 'grainGroup'];
      for (const f of cmp) {
        if (String(part[f] || '') !== String(src[f] || '')) { labelMismatch++; break; }
      }
      if (JSON.stringify(part.edge || []) !== JSON.stringify(src.edge || [])) labelMismatch++;
      if (Number(part.T) !== Number(src.T)) labelMismatch++;
    });
    ok(labelChecked === parsed.parts.length && labelMismatch === 0, '标签数据逐字段一致（' + labelChecked + ' 行，不符 ' + labelMismatch + '）');
    // grainSeq 可计算：纹理字段入库（该清单为"对缝对纹"无编号，grainGroup=0 属正常；有编号的清单组数>0）
    const grainRows = r.data.panels.filter(pp => pp.grain).length;
    const expectGrain = parsed.parts.filter(x => x.grain).length;
    ok(grainRows === expectGrain, '纹理字段入库一致（' + grainRows + ' 行竖/横纹）');
    // 扫码真实条码走全流程
    r = await req('GET', '/api/orders/' + oid2 + '/panels', { cookie });
    const first = r.data.panels[0];
    ok(!!first.barcode, '真实板件带条码（' + first.barcode + '）');
    await req('POST', '/api/orders/' + oid2 + '/bundle/draft', { jsonBody: { panelId: first.id }, cookie });
    r = await req('POST', '/api/orders/' + oid2 + '/bundles', { jsonBody: { packer: '验收' }, cookie });
    ok(r.status === 200 && r.data.bundle.bundle_no === 1, '真实条码扫码成捆成功');
    r = await req('GET', '/api/pack/orders', { cookie });
    const po3 = r.data.orders.find(x => x.id === oid2);
    ok(po3.panels_packed === first.qty, '真实订单打包进度=已打包 ' + po3.panels_packed + ' 件');
  } else {
    console.log('  （跳过：真实清单文件不在本机 ' + REAL_XLSX + '）');
  }

  console.log('\n== 打包元信息（五金/备注/锁定） ==');
  r = await req('PUT', '/api/pack/meta/' + oid, { method: 'PUT', cookie, jsonBody: { hardware_status: '五金打包完成' } });
  ok(r.status === 200 && r.data.meta.hardware_status === '五金打包完成', '五金状态改为打包完成');
  r = await req('PUT', '/api/pack/meta/' + oid, { method: 'PUT', cookie, jsonBody: { packing_remark: '轻拿轻放' } });
  ok(r.status === 200 && r.data.meta.packing_remark === '轻拿轻放', '打包备注保存');
  r = await req('GET', '/api/pack/orders', { cookie });
  const metaOrder = r.data.orders.find(x => x.id === oid);
  ok(metaOrder && metaOrder.hardware_status === '五金打包完成' && metaOrder.packing_remark === '轻拿轻放', '订单列表带出五金状态与打包备注');

  console.log('\n== 打包设置（纸皮尺寸/层数/标签尺寸） ==');
  r = await req('GET', '/api/pack/settings', { cookie });
  ok(r.status === 200 && r.data.settings.max_layers === '3' && r.data.settings.bundle_label_w === '100', '默认设置：3 层 / 100mm 标签');
  r = await req('PUT', '/api/pack/settings', { method: 'PUT', cookie, jsonBody: { max_layers: 4, bundle_label_w: 90, cardboard_length: 2600 } });
  ok(r.status === 200 && r.data.settings.max_layers === '4' && r.data.settings.bundle_label_w === '90', '设置保存生效');
  r = await req('GET', '/api/pack/settings', { cookie });
  ok(r.data.settings.max_layers === '4' && r.data.settings.cardboard_length === '2600', '设置可回读');

  console.log('\n== 直接成捆（自动/手动打捆入口） ==');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  const pendingPanel = r.data.panels.find(x => x.status === '待打包' && x.qty - x.packed_qty > 0);
  ok(!!pendingPanel, '有待打包板件（' + (pendingPanel || {}).name + '）');
  r = await req('POST', '/api/orders/' + oid + '/bundles', { method: 'POST', cookie, jsonBody: { items: [{ panelId: pendingPanel.id, qtyIn: pendingPanel.qty - pendingPanel.packed_qty }], packer: '自动打捆' } });
  ok(r.status === 200 && r.data.bundle.packer === '自动打捆', '直接成捆（items 模式）成功');
  ok(r.data.bundle.cb_L === Math.round((r.data.bundle.L + 2 * r.data.bundle.H) * 10) / 10, '纸皮公式（L+2H）×（W+2H）');

  console.log('\n== 手工加板 / 改板 / 删板 ==');
  r = await req('POST', '/api/orders/' + oid + '/panels', { method: 'POST', cookie, jsonBody: { name: '手工补板', L: 500, W: 300, T: '18', qty: 2, cabinet: '临时柜', module: '区A' } });
  ok(r.status === 200 && r.data.panel.barcode.indexOf('M' + oid + '-') === 0, '手工加板自动分配条码（M单号-序号）');
  ok(r.data.panel.area === '区A', '区域=模块名');
  const mpid = r.data.panel.id;
  r = await req('PUT', '/api/pack-panels/' + mpid, { method: 'PUT', cookie, jsonBody: { name: '手工补板改', finishL: 498, finishW: 298 } });
  ok(r.status === 200 && r.data.panel.name === '手工补板改' && r.data.panel.finish_l === 498, '改板：名称/完工尺寸');
  r = await req('DELETE', '/api/pack-panels/' + mpid, { cookie });
  ok(r.status === 200, '删板（无打包进度）成功');

  console.log('\n== 锁定：全部打包完成自动锁，解锁要管理员 ==');
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  const remainPanels = r.data.panels.filter(x => x.qty - x.packed_qty > 0);
  for (const rp of remainPanels) {
    await req('POST', '/api/orders/' + oid + '/bundles', { method: 'POST', cookie, jsonBody: { items: [{ panelId: rp.id, qtyIn: rp.qty - rp.packed_qty }], packer: '收尾' } });
  }
  r = await req('GET', '/api/orders/' + oid + '/panels', { cookie });
  ok(r.data.meta.locked === 1, '板件全部打包 → 自动锁定');
  ok(r.data.panels.every(x => x.status === '已打包'), '全部板件已打包');
  const firstPanelId = r.data.panels[0].id;
  r = await req('GET', '/api/orders/' + oid, { cookie });
  ok(r.data.order.status === '已全部打包', '全部打包完订单状态自动 → 已全部打包');
  r = await req('POST', '/api/orders/' + oid + '/bundles', { method: 'POST', cookie, jsonBody: { items: [{ panelId: firstPanelId, qtyIn: 1 }] } });
  ok(r.status === 423, '锁定后成捆被拒（423）');
  r = await req('PUT', '/api/pack/meta/' + oid, { method: 'PUT', cookie, jsonBody: { unlock: 1 } });
  ok(r.status === 200 && r.data.meta.locked === 0 && r.data.meta.manual_unlock === 1, '管理员解锁成功');
  r = await req('POST', '/api/orders/' + oid + '/bundles', { method: 'POST', cookie, jsonBody: { items: [{ panelId: 999999, qtyIn: 1 }] } });
  ok(r.status === 404, '解锁后接口恢复（板件不存在返回 404）');
  r = await req('PUT', '/api/pack/meta/' + oid, { method: 'PUT', cookie, jsonBody: { relock: 1 } });
  ok(r.status === 200 && r.data.meta.locked === 1, '手动重新锁定');

  console.log('\n== 审计 ==');
  r = await req('GET', '/api/audit?limit=100', { cookie });
  ok(r.data.logs.some(l => l.action === 'pack-import') && r.data.logs.some(l => l.action === 'pack-bundle'), '审计记录导入与成捆');

  srv.kill();
  /* Windows：进程刚 kill 时 SQLite 文件句柄可能未释放，重试删除（修偶发 EBUSY） */
  for (let i = 0; ; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); break; }
    catch (e) { if (i >= 10) throw e; await new Promise(r2 => setTimeout(r2, 200)); }
  }
  console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('[异常]', e); process.exit(1); });
