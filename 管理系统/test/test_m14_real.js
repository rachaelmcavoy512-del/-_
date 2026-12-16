/* M1-4 真实数据端到端自测（交付门槛——每次改完先跑这个，全过再交用户测试）
 *
 * 1) 双引擎 SAW 逐字节一致：真实清单 → 单机版原版引擎 vs 管理系统副本引擎，
 *    走完全相同流程（解析→分组→排版→SAW 文本→GBK 字节），输出必须逐字节相同
 *    （这就是"系统内导出 SAW 与单机版一致"验收的自动化版本）
 * 2) 真实数据结构断言：板件数、PNL2=板数、PTNR 序号完整、无超板尺寸
 * 3) 服务端真实链路（真实服务+临时数据目录）：登录→建单→上传真实清单→回读字节一致
 *    →保存排版项目→恢复→SAW 归档→exports 表→状态流转
 *
 * 清单来源（依次尝试）：桌面真实订单目录、管理系统-数据/files/o1 附件
 * 运行：node test/test_m14_real.js   （清单都找不到时跳过引擎部分，服务端部分照跑）
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');        // 管理系统/
const PROJ = path.join(ROOT, '..');             // Autocut项目/
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

/* 加载真实清单（用户 2026-12-06 指定：宁海至臻府清单为当前测试基准；
 * 每次测试前须与用户确认用哪个文件，确认后再跑） */
const SRC_CANDIDATES = [
  'C:/Users/change/Desktop/26-11409宁海至臻府6-503最新/saw/开料清单_电子据开料清单-排版工具SAW.xlsx',
  'C:/Users/change/Desktop/柜柜/排版订单/26-11458新一会所/saw/开料清单.xls',
  path.join(ROOT, '..', '管理系统-数据', 'files', 'o1'),
  path.join(ROOT, 'files', 'o1'),
];
let SRC = null;
for (const c of SRC_CANDIDATES) {
  try {
    if (fs.statSync(c).isDirectory()) {
      const f = fs.readdirSync(c).find(n => /\.(xls|xlsx)$/i.test(n));
      if (f) { SRC = path.join(c, f); break; }
    } else if (fs.existsSync(c)) { SRC = c; break; }
  } catch (e) { /* 下一个 */ }
}

/* 双引擎加载（路径不同 → require 得到两个独立实例） */
global.XLSX = require(path.join(ROOT, 'public/js/vendor/xlsx.full.min.js'));
global.JSZip = require(path.join(ROOT, 'public/js/vendor/jszip.min.js'));
require(path.join(ROOT, 'public/js/vendor/gbk.js'));
const NestingCopy = require(path.join(ROOT, 'public/js/lib/nesting.js'));
const { Importer } = require(path.join(ROOT, 'public/js/lib/importer.js'));
const SawExportCopy = require(path.join(ROOT, 'public/js/lib/sawexport.js'));
const NestingOrig = require(path.join(PROJ, 'app/js/nesting.js'));
const SawExportOrig = require(path.join(PROJ, 'app/js/sawexport.js'));

const PARAMS = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material' };

function runPipeline(Nesting, SawExport, wb) {
  const parsed = Importer.parseWorkbook(wb);
  if (!parsed.ok) throw new Error('解析失败：' + parsed.error);
  const groups = Importer.groupParts(parsed.parts, PARAMS.grouping).map(g => {
    const maxL = Math.max(...g.parts.map(p => p.L));
    const maxW = Math.max(...g.parts.map(p => p.W));
    const L = Math.max(2440, maxL), W = Math.max(1220, maxW);
    return Object.assign(g, { boards: [{ L, W, label: L + '×' + W, active: true }], sheets: [], unplaced: [], removed: [], util: 0 });
  });
  groups.forEach(g => {
    const boards = g.boards.filter(b => b.active).map((b, i) => ({ id: 'b' + i, L: b.L, W: b.W, label: b.label }));
    const res = Nesting.nestParts(Nesting.expandParts(g.parts), boards, PARAMS);
    res.sheets.forEach((sh, i) => { sh.label = '第' + (i + 1) + '张'; });
    g.sheets = res.sheets; g.unplaced = res.unplaced; g.util = res.score;
  });
  const opts = { batchName: '真实数据自测', kerf: PARAMS.kerf };
  const text = SawExport.buildSawText(groups, opts);
  const bytes = Buffer.from(SawExport.gbkBytes(text));
  return { parsed, groups, text, bytes };
}

/* ==================== 1+2. 双引擎真实清单对比 ==================== */
let realState = null;   // 真实排版 state（给服务端链路用）
console.log('=== 1. 双引擎真实清单 SAW 逐字节一致 ===');
let wb = null;
if (SRC) {
  ok(true, '找到真实清单：' + SRC);
  wb = global.XLSX.read(fs.readFileSync(SRC), { type: 'buffer' });
  const A = runPipeline(NestingOrig, SawExportOrig, wb);       // 单机版原版引擎
  const B = runPipeline(NestingCopy, SawExportCopy, wb);       // 管理系统副本引擎
  ok(A.parsed.parts.length > 0, '真实清单解析：' + A.parsed.parts.length + ' 块板件，' + A.groups.length + ' 组');
  const same = A.bytes.equals(B.bytes);
  ok(same, 'SAW 字节逐字节一致（' + B.bytes.length + ' 字节，单机版引擎 vs 管理系统副本）');
  if (!same) {
    // 找出第一处差异方便定位
    const a = A.bytes, b = B.bytes;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] !== b[i]) { console.log('    第一处差异 @' + i + ': ' + a[i] + ' vs ' + b[i]); break; }
    }
    fs.writeFileSync(path.join(os.tmpdir(), 'saw-A.SAW'), a);
    fs.writeFileSync(path.join(os.tmpdir(), 'saw-B.SAW'), b);
  }
  console.log('=== 2. 真实数据结构断言 ===');
  ok(B.groups.reduce((s, g) => s + g.sheets.length, 0) > 0, '排版出图：' + B.groups.reduce((s, g) => s + g.sheets.length, 0) + ' 张板');
  const lines = B.text.split('\r\n');
  const nPnl = lines.filter(l => l.startsWith('PNL2,')).length;
  const partCount = B.parsed.parts.length;
  ok(nPnl === partCount, 'SAW PNL2 数=板件数（' + nPnl + '/' + partCount + '，一张不少）');
  const refs = [];
  for (const l of lines.filter(l => l.startsWith('PTNR,'))) {
    for (const m of l.match(/\d+/g) || []) refs.push(+m);
  }
  const uniq = new Set(refs);
  ok(refs.length === nPnl && uniq.size === nPnl && Math.max(...refs) === nPnl && Math.min(...refs) === 1,
    'PTNR 序号覆盖 1..' + nPnl + ' 无重复无遗漏');
  let over = 0;
  B.groups.forEach(g => g.sheets.forEach(sh => sh.parts.forEach(p => { if (p.w > sh.L || p.h > sh.W) over++; })));
  ok(over === 0, '无超板尺寸板件');
  // 真实排版 state（模拟浏览器保存到云端的项目 json）
  realState = {
    params: Object.assign({ grainCluster: true, sheetGrain: 'long' }, PARAMS),
    orderName: B.parsed.parts[0].orderName || '真实数据自测',
    groups: B.groups,
    openKey: B.groups[0] ? B.groups[0].key : null,
    clip: [],
  };
} else {
  console.log('  （未找到真实清单文件，跳过引擎对比——在桌面放回 26-11458 清单后可恢复该项）');
}

/* ==================== 3. 服务端真实链路 ==================== */
console.log('=== 3. 服务端真实链路（真实服务 + 临时数据目录） ===');
const PORT = 18690;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-real-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');
let cookie = '';
function req(method, p, { jsonBody, raw } = {}) {
  return new Promise((resolve, reject) => {
    const body = raw != null ? raw : (jsonBody ? Buffer.from(JSON.stringify(jsonBody)) : null);
    const r = http.request(BASE + p, {
      method,
      headers: Object.assign(
        { Cookie: cookie },
        body ? { 'Content-Type': jsonBody ? 'application/json' : 'application/octet-stream', 'Content-Length': body.length } : {}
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

async function main() {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try { const h = await req('GET', '/api/health'); up = h.status === 200 && h.data.ok; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动');
  if (up) {
    const h = await req('GET', '/api/health');
    ok(typeof h.data.dataDir === 'string' && h.data.dataDir.includes(DATA.split(path.sep).pop()),
      'health 返回数据目录（确认连库依据）');
    const lg = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'admin888' } });
    cookie = (lg.headers['set-cookie'][0] || '').split(';')[0];
    ok(lg.status === 200, '登录');
    await req('POST', '/api/me/password', { jsonBody: { old: 'admin888', new: 'admin666888' } });
    const od = await req('POST', '/api/orders', { jsonBody: { customer: '真实数据自测' } });
    ok(od.status === 200 && od.data.order && od.data.order.id, '创建订单');
    const oid = od.data.order.id;
    if (SRC) {
      const bytes = fs.readFileSync(SRC);
      const upl = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent(path.basename(SRC)) + '&kind=checklist', { raw: bytes });
      ok(upl.status === 200 && upl.data.version === 1, '上传真实清单（' + Math.round(bytes.length / 1024) + 'KB）');
      const dl = await req('GET', '/api/files/1');
      ok(dl.status === 200 && Buffer.from(dl.data).equals(bytes), '清单回读字节一致');
    }
    if (realState) {
      const s1 = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: JSON.stringify(realState) } });
      ok(s1.status === 200 && s1.data.version === 1, '保存真实排版项目（' + Math.round(JSON.stringify(realState).length / 1024) + 'KB）');
      const g1 = await req('GET', '/api/orders/' + oid + '/project');
      const rt = g1.data.project && g1.data.project.json;
      const sheetCount = rt && rt.groups ? rt.groups.reduce((s, g) => s + (g.sheets || []).length, 0) : 0;
      ok(sheetCount > 0 && JSON.stringify(rt) === JSON.stringify(realState), '恢复项目且排版结果完整（' + sheetCount + ' 张板）');
      const sawBytes = realState ? Buffer.from('PK-fake-saw-' + Date.now()) : Buffer.from('x');
      const up2 = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('真实自测_SAW包.zip') + '&kind=saw', { raw: sawBytes });
      ok(up2.status === 200, 'SAW 归档上传');
      const st = await req('POST', '/api/orders/' + oid + '/status', { jsonBody: { status: '已出料单' } });
      ok(st.status === 200, '状态流转 已出料单');
      const db = new DatabaseSync(path.join(DATA, 'factory.db'), { readOnly: true });
      const ex = db.prepare('SELECT kind FROM exports WHERE order_id = ?').all(oid);
      ok(ex.some(e => e.kind === 'saw'), 'exports 表记录 SAW 产出');
      db.close();
    }
  }
  srv.kill();
  console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
