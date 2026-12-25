/* ============================================================
 * test_m66_cutdetail.js — 开料进度明细弹窗（小板件面积/利用率/四列/列配置/导出）
 * 1) 服务端真实服务：computeCutStats.details 分组键、开料面积、利用率、四列口径、原汇总不变
 * 2) 前端 jsdom：弹窗列增删、列顺序/宽度拖拽自动保存、按当前列顺序导出 Excel
 * 运行：node test/test_m66_cutdetail.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..');
const PORT = 18666;
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
function req(method, p2, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p2, method,
      headers: Object.assign(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}, cookie ? { Cookie: cookie } : {}),
    }, res => {
      const buf = []; res.on('data', c => buf.push(c));
      res.on('end', () => { const t = Buffer.concat(buf).toString(); let j = null; try { j = JSON.parse(t); } catch (e) { } resolve({ status: res.statusCode, headers: res.headers, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const waitHealth = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function ping() {
    req('GET', '/api/health').then(r => r.status === 200 ? resolve() : setTimeout(ping, 300)).catch(() => {
      if (Date.now() - t0 > 15000) reject(new Error('服务启动超时')); else setTimeout(ping, 300);
    });
  })();
});

/* 项目 JSON：同材质厚度下故意放不同长、不同纹向，验证按「材质/厚度+长+宽+纹路标识」分行 */
function projectJson() {
  const sheet = (L, W, grainDir, parts, cut, sheetTag) => ({ label: '板', L, W, grainDir, parts, cut: !!cut, sheetTag: sheetTag || '' });
  const p = (w, h, grainGroup) => ({ w, h, grainGroup: grainGroup || '' });
  return JSON.stringify({ groups: [
    { key: '18mm|混油多层板|电子锯', material: '混油多层板', thickness: 18,
      sheets: [
        sheet(2440, 1220, 'long', [p(600, 800, '对纹2'), p(500, 400)], true, '1'),
        sheet(2440, 1220, 'long', [p(600, 800), p(500, 400)], false, '1'),
        sheet(2600, 1220, 'long', [p(700, 900)], false, ''),
        sheet(2440, 1220, 'short', [p(600, 800)], false, ''),
      ] },
    { key: '18mm|混油多层板|雕刻机', material: '混油多层板', thickness: 18,
      sheets: [sheet(2440, 1220, 'long', [p(400, 600)], false, '')] },
  ] });
}

async function serverPart() {
  console.log('=== 1. 服务端：details 分组与口径 ===');
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m66-'));
  for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'),
      FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup') }),
  });
  try {
    await waitHealth();
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    await req('POST', '/api/me/password', { old: 'admin888', new: 'test246888' }, cookie);
    const od = await req('POST', '/api/orders/import', { order_no: 'ZD-TEST-M66', customer: '测试' }, cookie);
    const oid = od.json.order.id;
    const sv = await req('PUT', '/api/orders/' + oid + '/project', { json: projectJson() }, cookie);
    ok(sv.status === 200, '保存排版项目 → 200');
    const d = await req('GET', '/api/orders/' + oid, null, cookie);
    const cs = sv.json.cut_stats;
    ok(typeof d.json.order.cut_stats === 'string' && JSON.parse(d.json.order.cut_stats).details.length === 4,
      '订单详情读回的 cut_stats 字符串含 4 行 details');
    ok(cs && cs.total === 5 && cs.cut === 1, '原汇总口径不变 total=5 / cut=1');
    ok(cs && Array.isArray(cs.routes) && cs.routes.length === 2 && cs.groups.length === 2,
      '原 groups/routes 汇总口径不变（其它模块零波及）');
    const det = cs.details || [];
    ok(det.length === 4, '同材质厚度按「长+宽+纹路标识」分成 4 行（2440×1220 沿2440 / 2600×1220 沿2440 / 2440×1220 沿1220 / 雕刻机）');
    const main = det.find(x => x.route === '电子锯' && x.L === 2440 && x.W === 1220 && x.grainMark === '沿2440');
    ok(main && main.total === 2 && main.cut === 1, '2440×1220 沿2440 合并 2 张、已开 1 张');
    ok(main && main.partArea === 1360000 && main.boardArea === 5953600,
      '小板件总面积 = Σ(p.w×p.h) 开料尺寸 = 1360000 mm²，大板总面积 = 5953600 mm²');
    ok(main && Math.abs(main.util - 1360000 / 5953600) < 0.0001, '利用率 = 小板件总面积 ÷ 大板总面积');
    ok(main && main.grainTags.join('、') === '对纹2' && main.sheetTags.join('、') === '1' && main.notes.length === 0,
      '对纹标识/对纹组口径与锯切清单汇总一致（自动/手填）');
    const shortBoard = det.find(x => x.route === '电子锯' && x.grainMark === '沿1220');
    ok(shortBoard && shortBoard.notes.join('、') === '横贴', '纹沿短边 → 纹路标识「沿1220」、备注「横贴」');
    const otherLen = det.find(x => x.L === 2600);
    ok(otherLen && otherLen.total === 1, '不同长度大板不合并');
    const cnc = det.find(x => x.route === '雕刻机');
    ok(cnc && cnc.total === 1 && cnc.grainMark === '沿2440', '雕刻机单独分块且口径一致');
  } finally {
    try { srv.kill(); } catch (e) { }
    await new Promise(r => setTimeout(r, 300));
    for (let i = 0; i < 10; i++) { try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); } }
  }
}

async function pagePart() {
  console.log('=== 2. 前端：明细弹窗列/列配置/Excel 导出 ===');
  const details = [
    { key: '电子锯|混油多层板|18|2440|1220|沿2440', route: '电子锯', mat: '混油多层板', thk: 18, L: 2440, W: 1220,
      grainMark: '沿2440', total: 2, cut: 1, partArea: 1360000, boardArea: 5953600,
      grainTags: ['对纹2'], sheetTags: ['1'], notes: [] },
    { key: '电子锯|混油多层板|18|2440|1220|沿1220', route: '电子锯', mat: '混油多层板', thk: 18, L: 2440, W: 1220,
      grainMark: '沿1220', total: 1, cut: 0, partArea: 480000, boardArea: 2976800,
      grainTags: [], sheetTags: [], notes: ['横贴'] },
    { key: '雕刻机|混油多层板|18|2440|1220|沿2440', route: '雕刻机', mat: '混油多层板', thk: 18, L: 2440, W: 1220,
      grainMark: '沿2440', total: 1, cut: 0, partArea: 240000, boardArea: 2976800,
      grainTags: [], sheetTags: [], notes: [] },
  ];
  const order = { id: 1, order_no: 'ZD-M66', source: 'import', customer: '测试', address: '测试地址', status: '生产中',
    cut_stats: JSON.stringify({ total: 3, cut: 1, groups: [], routes: [{ route: '电子锯', total: 3, cut: 1, areaCut: 0, areaTotal: 0 }], details }),
    cnc_cut: 0, saw_done: 0, status_at: '2026-12-25 10:00:00' };
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event; dom.window.confirm = () => true; global.confirm = () => true;
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, width: 100, height: 30 });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', { get: () => 100 });
  const exported = [];
  dom.window.XLSX = {
    utils: {
      book_new: () => ({}),
      aoa_to_sheet: aoa => { exported.push(aoa); return { '!cols': [] }; },
      book_append_sheet: () => { },
    },
    writeFile: (wb, name) => { exported.push(name); },
  };
  global.fetch = async p => {
    const u = String(p);
    if (u === '/api/me') return { ok: true, json: async () => ({ user: {
      id: 1, username: 'admin', display_name: '管理员', role: 'admin', must_change: false,
      modules: ['orders', 'nesting'], catalog: [{ key: 'orders', icon: '📋', label: '订单管理' }, { key: 'nesting', icon: '🔨', label: '开料排版' }],
    } }) };
    if (u === '/api/health') return { ok: true, json: async () => ({ version: 'V2.0.0-M1-62' }) };
    if (u === '/api/settings/designer-roles') return { ok: true, json: async () => ({ roles: ['admin', 'designer'], all: ['admin', 'designer', 'sales', 'workshop', 'packing'] }) };
    if (u === '/api/orders' || u.indexOf('/api/orders?') === 0) return { ok: true, json: async () => ({ orders: [order], statuses: ['已导入'] }) };
    if (u === '/api/orders/1') return { ok: true, json: async () => ({ order: order, items: [], files: [], project: null, statuses: ['已导入', '生产中'] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/app.js'));
  const t0 = Date.now();
  while (!document.querySelector('#od-tbl tr[data-id="1"]') && Date.now() - t0 < 3000) await new Promise(r => setTimeout(r, 25));
  document.querySelector('.mi[data-page="nesting"]').click();
  const t1 = Date.now();
  while (!document.querySelector('#ns-tbl a[data-act=cutdetail]') && Date.now() - t1 < 3000) await new Promise(r => setTimeout(r, 25));
  document.querySelector('#ns-tbl a[data-act=cutdetail]').click();
  await new Promise(r => setTimeout(r, 30));
  const modal = document.querySelector('.modal');
  ok(!!modal && modal.textContent.includes('开料进度明细 — ZD-M66'), '点击「明细」打开弹窗');
  const firstTable = modal.querySelector('tbody').closest('table');
  const ths = Array.prototype.map.call(firstTable.querySelectorAll('th[data-cdcol]'), th => th.textContent.trim());
  ok(ths.join('|') === '材质｜厚度|长|宽|纹路标识|对纹标识|对纹组|备注|共|已开|小板件总面积|板材利用率',
    '列顺序与内容正确：删板面积/已开面积，加长宽、四列、小板件总面积、利用率');
  const tr0 = modal.querySelector('tbody tr').textContent;
  ok(tr0.includes('18mm｜混油多层板') && tr0.includes('2440') && tr0.includes('1220') && tr0.includes('沿2440')
    && tr0.includes('对纹2') && tr0.includes('1') && tr0.includes('1.36 ㎡') && tr0.includes('22.84%'),
    '行数据口径正确（开料面积 1.36㎡、利用率 22.84%、对纹标识/对纹组）');
  ok(modal.querySelectorAll('tbody tr').length === 3, '电子锯按纹路标识分两行 + 雕刻机一行');
  ok(!modal.textContent.includes('板面积') && !modal.textContent.includes('已开面积'), '旧「板面积」「已开面积」彻底移除');

  /* 列宽拖拽自动保存 */
  const grip = modal.querySelector('[data-cdgrip="W"]');
  grip.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, clientX: 100 }));
  document.dispatchEvent(new dom.window.MouseEvent('mousemove', { bubbles: true, clientX: 150 }));
  document.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true, clientX: 150 }));
  const cfg1 = JSON.parse(localStorage.getItem('fms_cutdetail_cols') || '{}');
  ok(cfg1.widths && cfg1.widths.W === 150, '列宽拖拽后自动保存到 fms_cutdetail_cols');

  /* 列顺序拖拽自动保存 */
  const thW = modal.querySelector('th[data-cdcol="W"]'), thL = modal.querySelector('th[data-cdcol="L"]');
  const ev = new dom.window.Event('drop', { bubbles: true, cancelable: true });
  ev.clientX = 100;
  const evStart = new dom.window.Event('dragstart', { bubbles: true });
  evStart.dataTransfer = {};
  thL.dispatchEvent(evStart);
  thW.dispatchEvent(ev);
  await new Promise(r => setTimeout(r, 20));
  const cfg2 = JSON.parse(localStorage.getItem('fms_cutdetail_cols') || '{}');
  const ths2 = Array.prototype.map.call(document.querySelector('.modal tbody').closest('table').querySelectorAll('th[data-cdcol]'), th => th.getAttribute('data-cdcol'));
  ok(cfg2.order.indexOf('L') > cfg2.order.indexOf('W') && ths2.indexOf('L') > ths2.indexOf('W'),
    '表头拖动换位置后自动保存并即时重绘（L 拖到 W 右侧）');

  /* 导出 Excel：按当前列顺序 */
  document.getElementById('cd-export').click();
  await new Promise(r => setTimeout(r, 20));
  const aoa = exported.find(x => Array.isArray(x));
  const fname = exported.find(x => typeof x === 'string');
  ok(!!aoa && aoa.some(r => Array.isArray(r) && String(r[0]).includes('电子锯')) && aoa.some(r => Array.isArray(r) && String(r[0]).includes('雕刻机')),
    '导出内容含电子锯/雕刻机分块');
  ok(!!aoa && aoa.some(r => Array.isArray(r) && r.join('|') === cfg2.order.map(k => ({
    mat: '材质｜厚度', L: '长', W: '宽', grainMark: '纹路标识', grainTags: '对纹标识',
    sheetTags: '对纹组', notes: '备注', total: '共', cut: '已开', partArea: '小板件总面积', util: '板材利用率',
  })[k]).join('|')), '导出的表头严格按当前列顺序');
  ok(!!fname && fname === '开料进度明细_ZD-M66.xlsx', '导出文件名正确（.xlsx）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}
async function main() { await serverPart(); await pagePart(); }
main().catch(e => { console.error('[异常]', e); process.exit(1); });
