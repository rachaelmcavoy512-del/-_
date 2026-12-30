/* ============================================================
 * test_m102_route_apply_fast.js — 定线一次事务 + 详情缓存直出 + 备份防抖拉长
 * 运行：node test/test_m102_route_apply_fast.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== 1. 源码级：请求合并 / 防抖 / 详情缓存 ===');
  const api = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const cv = fs.readFileSync(path.join(ROOT, 'public/js/convert-page.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const db = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.slice(4), 10) >= 176, '前端版本 ' + ver + ' 防缓存');
  ok(cv.includes('o.body = JSON.stringify(o.json)') && cv.includes("'Content-Type': 'application/json'"),
    'convert-page 的 api() 真正把 json 序列化进 fetch body（修复「附件数量不对」）');
  ok(api.includes("route('POST', '/api/orders/:id/route-apply', { bodyLimit: 64 * 1024 * 1024 }")
    && api.includes("db.exec('BEGIN IMMEDIATE')"), '服务端新增单次事务定线接口（64MB 上限）');
  ok(cv.includes('function toB64(bytes)') && cv.includes("'/route-apply'")
    && cv.includes("btn.textContent = '⏳ 生成清单…';"),
    '定线前端由 5 个串行请求改为 1 次 route-apply 并带阶段提示');
  ok(app.includes('let odDetailCache = null;') && app.includes('if (odDetailCache && odDetailCache.id === id) paint(odDetailCache.d);')
    && app.includes('odDetailCache = { id: id, d: d };'),
    '订单详情缓存直出 + 后台静默刷新');
  ok(db.includes('setTimeout(realtimeBackupNow, 5 * 60 * 1000)'), '实时备份防抖由 30 秒拉长到 5 分钟');

  console.log('=== 2. 真实服务端回环：一次请求完成定线 ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m102-'));
  const port = 18802;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {},
        data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
      res => {
        let s = ''; res.on('data', d => s += d);
        res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch (e) { } resolve({ status: res.statusCode, json: j }); });
      });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      try { const h = await req('GET', '/api/health'); if (h.status === 200) break; } catch (e) { }
      await sleep(80);
    }
    const dbh = new DatabaseSync(path.join(tmp, 'data', 'factory.db'));
    const colsBefore = dbh.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    const token = 'test' + Date.now().toString(36) + 'm102';
    dbh.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    dbh.prepare('UPDATE users SET must_change = 0 WHERE id = 1').run();
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { order_no: 'M102-LOOP', customer: '测试', address: '小区A' }, cookie);
    const oid = cr.json.order && cr.json.order.id;
    ok(!!oid, '临时库建单成功');

    const b64 = s => Buffer.from(s, 'utf8').toString('base64');
    const base = 'M102-LOOP-26-99999小区A';
    const stats = { total: { n: 1, area: 0.45 }, mats: [], routes: [{ route: '电子锯', mats: {}, n: 1, area: 0.45 }] };
    const r = await req('POST', '/api/orders/' + oid + '/route-apply', {
      files: [
        { name: base + '_标准清单.xlsx', kind: 'checklist', b64: b64('XLSX-CONTENT') },
        { name: base + '_电子锯.csv', kind: 'cnc-csv', b64: b64('板号,材质\nP1,混油板') },
        { name: base + '_雕刻机.csv', kind: 'cnc-csv', b64: b64('板号,材质\n') },
      ],
      stats: stats, manual_n: 2,
    }, cookie);
    ok(r.status === 200 && r.json.count === 3 && r.json.route_confirmed.includes(oid),
      '单次 route-apply 返回成功且含定线标记');

    const files = dbh.prepare('SELECT orig_name, kind FROM order_files WHERE order_id = ? ORDER BY id').all(oid);
    ok(files.length === 3 && files[0].orig_name === base + '_标准清单.xlsx'
      && files.some(f => f.orig_name === base + '_电子锯.csv') && files.some(f => f.orig_name === base + '_雕刻机.csv'),
      '三件套附件一次落库，文件名与一键导入一致（带地址）');

    const o = dbh.prepare('SELECT area_stats, lock_trace FROM orders WHERE id = ?').get(oid);
    ok(!!o && o.area_stats && o.area_stats.indexOf('"area":0.45') >= 0, '面积统计同事务写入');
    let trace = [];
    try { trace = JSON.parse(o.lock_trace || '[]'); } catch (e) { }
    ok(trace.some(t => t.act === 'route-manual' && t.n === 2), '手工改判块数同事务记入已有 lock_trace（M1-109，零新列不回刷历史）');
    const audit = dbh.prepare("SELECT count(*) n FROM audit_log WHERE action='order-route-apply'").get().n;
    ok(audit === 1, '只记一条合并审计（原 5 个请求各记一次）');

    const det = await req('GET', '/api/orders/' + oid, null, cookie);
    ok(det.status === 200 && det.json.files.length === 3 && det.json.order.area_stats,
      '订单详情接口一次读回全部新附件与统计');

    const bad = await req('POST', '/api/orders/' + oid + '/route-apply', {
      files: [{ name: 'x.csv', kind: 'csv-src', b64: b64('bad') }],
    }, cookie);
    ok(bad.status === 400, '非法附件类型被拒（不允许借本接口改原始清单 csv-src）');

    const colsAfter = dbh.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, 'orders 表结构逐列一致（零新列、不动原数据）');
    dbh.close();
  } finally {
    srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
