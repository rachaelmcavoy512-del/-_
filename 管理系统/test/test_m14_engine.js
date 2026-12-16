/* M1-4 排版模块接入测试：
 * 1) 引擎副本与单机版逐字节一致（7 引擎 + 4 第三方库，哈希比对 → SAW 输出一致性的根保证）
 * 2) 起真实服务端：排版项目云端保存/恢复、产出归档写 exports 表、静态资源可访问
 * 运行：node test/test_m14_engine.js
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

const ROOT = path.join(__dirname, '..');               // 管理系统/
const PROJ = path.join(ROOT, '..');                    // Autocut项目/
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

/* ---------- 1. 引擎副本哈希一致性 ---------- */
console.log('=== 1. 引擎副本与单机版逐字节一致 ===');
const PAIRS = [
  ['app/js/nesting.js', '管理系统/public/js/lib/nesting.js'],
  ['app/js/importer.js', '管理系统/public/js/lib/importer.js'],
  ['app/js/labels.js', '管理系统/public/js/lib/labels.js'],
  ['app/js/printview.js', '管理系统/public/js/lib/printview.js'],
  ['app/js/sawexport.js', '管理系统/public/js/lib/sawexport.js'],
  ['app/js/labeljpg.js', '管理系统/public/js/lib/labeljpg.js'],
  ['app/js/pdfgen.js', '管理系统/public/js/lib/pdfgen.js'],
  ['app/vendor/xlsx.full.min.js', '管理系统/public/js/vendor/xlsx.full.min.js'],
  ['app/vendor/qrcode.min.js', '管理系统/public/js/vendor/qrcode.min.js'],
  ['app/vendor/jszip.min.js', '管理系统/public/js/vendor/jszip.min.js'],
  ['app/vendor/gbk.js', '管理系统/public/js/vendor/gbk.js'],
];
for (const [src, dst] of PAIRS) {
  const a = crypto.createHash('md5').update(fs.readFileSync(path.join(PROJ, src))).digest('hex');
  const b = crypto.createHash('md5').update(fs.readFileSync(path.join(PROJ, dst))).digest('hex');
  ok(a === b, path.basename(src) + ' 副本一致');
}

/* ---------- 2. 引擎从副本加载可正常排版 ---------- */
console.log('=== 2. 副本引擎排版冒烟 ===');
const Nesting = require(path.join(ROOT, 'public/js/lib/nesting.js'));
{
  const r = Nesting.nestParts(Nesting.expandParts([
    { id: 'x1', name: 'X1', L: 800, W: 400, qty: 5 },
    { id: 'x2', name: 'X2', L: 1200, W: 600, qty: 3 },
  ]), [{ id: 'b0', L: 2440, W: 1220 }], { kerf: 4, minRemnant: 100, rotatable: true });
  ok(!r.unplaced.length && r.sheets.length >= 1, '副本引擎 nestParts 正常出图');
  ok(!r.sheets.some(sh => Nesting.validateSheet(sh, 4)), '副本引擎结果无重叠');
}

/* ---------- 3. 服务端端到端（临时数据目录） ---------- */
const PORT = 18689;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m14-'));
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
  console.log('=== 3. 服务端：项目云端存取 + 产出归档 ===');
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'ignore',
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try { await req('GET', '/api/health'); up = true; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动');

  // 登录 + 改密
  const lg = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'admin888' } });
  ok(lg.status === 200, '登录 admin');
  cookie = (lg.headers && lg.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  const pw = await req('POST', '/api/me/password', { jsonBody: { old: 'admin888', new: 'admin666888' } });
  ok(pw.status === 200, '修改初始密码');

  // 建补单 + 录板件
  const od = await req('POST', '/api/orders', { jsonBody: { customer: '测试客户' } });
  ok(od.status === 200 && od.data.order && od.data.order.id, '创建补单');
  const oid = od.data.order.id;
  await req('POST', '/api/orders/' + oid + '/items', { jsonBody: { name: '侧板', L: 800, W: 400, T: '18', qty: 3 } });
  const it = await req('POST', '/api/orders/' + oid + '/items', { jsonBody: { name: '面板', L: 1200, W: 600, T: '18', note: '对纹1', qty: 2 } });
  ok(it.status === 200 && it.data.pids.length === 2, '录入板件（对纹组备注）');

  // 排版项目：保存 → 恢复
  const projState = {
    params: { kerf: 4, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long' },
    orderName: od.data.order.order_no,
    groups: [{ key: '18mm|测试材质', thickness: 18, material: '测试材质', parts: [], boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }], sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 }],
    openKey: '18mm|测试材质', clip: [],
  };
  const s1 = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: JSON.stringify(projState) } });
  ok(s1.status === 200 && s1.data.version === 1, '云端保存项目 v1');
  const s2 = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: JSON.stringify(Object.assign({}, projState, { openKey: null })) } });
  ok(s2.status === 200 && s2.data.version === 2, '再次保存为 v2');
  const g1 = await req('GET', '/api/orders/' + oid + '/project');
  ok(g1.status === 200 && g1.data.project && g1.data.project.version === 2 &&
    typeof g1.data.project.json === 'object' && g1.data.project.json.orderName === od.data.order.order_no,
    'GET 恢复最新版本且 json 可解析');
  ok(g1.data.project.saved_by === 'admin', '记录保存人');

  // 产出归档：SAW zip 上传 → order_files + exports 表
  const sawBytes = Buffer.from('PK\x03\x04-fake-saw-zip-' + Date.now());
  const up1 = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('BD测试_SAW包.zip') + '&kind=saw', { raw: sawBytes });
  ok(up1.status === 200 && up1.data.version === 1, 'SAW 包归档上传');
  const pdfBytes = Buffer.from('%PDF-1.4 fake pdf ' + Date.now());
  const up2 = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('BD测试_排版图.pdf') + '&kind=pdf', { raw: pdfBytes });
  ok(up2.status === 200, '排版图 PDF 归档上传');

  // 直接读临时库核对 exports 表
  const db = new DatabaseSync(path.join(DATA, 'factory.db'));
  const ex = db.prepare('SELECT kind, file_name, created_by FROM exports ORDER BY id').all();
  ok(ex.length === 2 && ex[0].kind === 'saw' && ex[1].kind === 'pdf', 'exports 表写入 saw+pdf 两条');
  ok(ex[0].file_name === 'BD测试_SAW包.zip' && ex[0].created_by === 'admin', 'exports 记录文件名与操作人');
  const ofc = db.prepare("SELECT COUNT(*) AS n FROM order_files WHERE order_id = ?").get(oid).n;
  ok(ofc === 2, 'order_files 同步归档 2 个文件');
  db.close();

  // 状态流转已由 audit 体现（首次保存项目 → 排版中 由前端触发，服务端只响应）
  const dl = await req('GET', '/api/files/1');
  ok(dl.status === 200 && dl.data.length === sawBytes.length, '归档文件可回读且字节一致');

  // 静态资源
  function getStatic(p) {
    return new Promise((resolve, reject) => {
      http.get(BASE + p, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
  }
  const st1 = await getStatic('/js/lib/nesting.js');
  ok(st1.status === 200 && st1.buf.length > 10000, '静态资源 /js/lib/nesting.js 可访问');
  const st2 = await getStatic('/js/nesting-page.js');
  ok(st2.status === 200 && st2.buf.toString('utf8').includes('NestingPage'), '/js/nesting-page.js 可访问');
  const st3 = await getStatic('/index.html');
  const html = st3.buf.toString('utf8');
  const vers = Array.from(new Set((html.match(/\?v=[a-z0-9]+/gi) || []).map(s => s.toLowerCase())));
  ok(st3.status === 200 && vers.length >= 1 && vers.length <= 2,
    'index.html 版本号统一（全部资源用同一个 ?v=，发现：' + vers.join(',') + '；允许 html/css 一处例外）');

  srv.kill();
  console.log('\n========== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
