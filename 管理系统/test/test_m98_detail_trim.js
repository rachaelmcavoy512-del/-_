/* ============================================================
 * test_m98_detail_trim.js — 订单详情精简 + 已锁交期防绕过
 * ①详情页移除重复的「交期录入/材质到位」控件，只保留锁定/解锁/SAW 留痕时间线
 * ②服务端 PUT /api/orders/:id 对已锁定交期拒绝改日期，必须走 /due-unlock 独立密码
 * 运行：node test/test_m98_detail_trim.js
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

async function main() {
  console.log('=== 1. 源码级：详情去重与留痕保留 ===');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const api = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  ok(!app.includes("id=\"dt-dispatch-card\"") && !app.includes("id=\"dt-dispatch-body\"")
    && !app.includes("id=\"dt-due-save\"") && !app.includes("id=\"dt-mr-save\"")
    && !app.includes("id=\"dt-dispatch-fold\""),
    '详情已移除「排产与下发」折叠卡与重复的交期/材质录入控件');
  ok(app.includes("id=\"dt-trace-card\"") && app.includes("🔒 锁定 / 解锁 / SAW 导出留痕") && app.includes('odLockTraceHtml(o)'),
    '详情保留「锁定/解锁/SAW 导出留痕」精简卡片');
  ok(app.includes('odMatTableDialog(') && app.includes('data-act="duelock"') && app.includes('data-act="dueunlock"'),
    '材质到位总表与列表交期直选锁定入口仍在');
  ok(api.includes("if (locked) return json(res, 403, { error: '交期已锁定") && api.includes('m90Trace(o)'),
    '服务端 PUT 订单对已锁交期做了防绕过校验');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';
  ok(parseInt(ver.slice(4), 10) >= 170, '前端版本 ' + ver + ' 已递增防缓存');

  console.log('=== 2. 真实服务端回环：已锁交期不可绕过 ===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m98-'));
  const port = 18798;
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
    const db = new DatabaseSync(path.join(tmp, 'data', 'factory.db'));
    const colsBefore = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    const token = 'test' + Date.now().toString(36) + 'm98';
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    const u = db.prepare('SELECT id FROM users LIMIT 1').get();
    db.prepare('UPDATE users SET must_change = 0 WHERE id = ?').run(u.id);
    db.prepare('UPDATE users SET must_change = 0 WHERE id = 1').run();
    const cookie = 'fms_token=' + token;

    const cr = await req('POST', '/api/orders', { order_no: 'M98-LOOP', customer: '测试', address: '小区T' }, cookie);
    const oid = cr.json.order && cr.json.order.id;
    ok(!!oid, '临时库建单成功');

    const free = await req('PUT', '/api/orders/' + oid, { due_date: '2026-12-30' }, cookie);
    ok(free.status === 200, '未锁定交期：PUT 改日期照常生效');

    await req('PUT', '/api/settings/due-unlock-password', { password: '123' }, cookie);
    const lock = await req('POST', '/api/orders/' + oid + '/due-lock', { due_date: '2026-12-31' }, cookie);
    ok(lock.status === 200 && lock.json.due_date === '2026-12-31', '列表锁定交期成功');

    const bypass = await req('PUT', '/api/orders/' + oid, { due_date: '2027-01-05' }, cookie);
    ok(bypass.status === 403 && String(bypass.json.error || '').includes('交期已锁定'),
      '已锁交期：PUT 改日期被 403 拦截（详情删除后无绕过后门）');

    const same = await req('PUT', '/api/orders/' + oid, { due_date: '2026-12-31' }, cookie);
    ok(same.status === 200, '已锁交期：提交同日期不误伤');

    const other = await req('PUT', '/api/orders/' + oid, { remark: '开料提醒可正常改' }, cookie);
    ok(other.status === 200, '已锁交期：改备注/其它字段不受影响');

    const bad = await req('POST', '/api/orders/' + oid + '/due-unlock', { password: 'wrong' }, cookie);
    const still = await req('PUT', '/api/orders/' + oid, { due_date: '2027-01-06' }, cookie);
    ok(bad.status === 403 && still.status === 403, '错密码解不开，交期仍锁定');

    const unlock = await req('POST', '/api/orders/' + oid + '/due-unlock', { password: '123' }, cookie);
    const after = await req('PUT', '/api/orders/' + oid, { due_date: '2027-01-06' }, cookie);
    ok(unlock.status === 200 && after.status === 200, '独立密码 123 解锁后可正常改交期');

    const colsAfter = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, 'orders 表结构逐列一致（零新列、不动原数据）');
    db.close();
  } finally {
    srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }
  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  if (fail.length) { fail.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
}
main().catch(e => { console.error(e); process.exit(1); });
