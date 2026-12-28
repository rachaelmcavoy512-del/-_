/* M1-80 服务端测试：排版项目保存大请求体修复（用户 2026-12-28 报障：261210-218 订单 296 板
 * 点「一键排版全部」→「云端保存失败: Failed to fetch」）
 * 根因：readBody 默认 2MB 上限 + 超限 req.destroy() 杀连接（浏览器只见网络错误）；
 * 修复：PUT project 上限 64MB（opts.bodyLimit）+ 超限返回 413 中文错误响应（不杀连接）。
 * 运行：node test/test_m80_bigproject.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ADMIN_PW_OLD = 'admin888', ADMIN_PW = 'newpass1';   // 初始密码见 src/db.js 初始化默认管理员
const PORT = 18690;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-test-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
let cookie = '';
function req(method, p, { jsonBody, raw, headers } = {}) {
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

function bigProjectJson(mb) {
  // 构造约 mb 兆的排版项目 JSON（含真实字段结构：groups/sheets/parts）
  const groups = [];
  const padLen = Math.max(0, mb * 1024 * 1024 - 2000);
  const big = 'x'.repeat(Math.floor(padLen));
  groups.push({
    key: '18mm|测试材质|电子锯', route: '电子锯', material: '测试材质', thickness: 18,
    parts: [], boards: [{ L: 2440, W: 1220, label: '2440×1220', active: true }],
    sheets: [{ label: '第1张', L: 2440, W: 1220, parts: [{ id: 'p1', pid: 'P1', name: big.slice(0, 100), x: 5, y: 5, w: 400, h: 300 }], free: [], remnants: [], util: 0.3, note: big }],
    unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
  });
  return { orderName: '大项目测试', groups, params: { kerf: 4.5 } };
}

async function main() {
  console.log('=== M1-80 排版项目大请求体测试（临时目录 ' + tmp + '） ===');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'pipe',
  });
  srv.stdout.on('data', () => { });
  srv.stderr.on('data', d => process.stderr.write(d));
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/health'); up = true; break; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动 /api/health');

  /* 登录 + 解除强制改密 */
  let r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: ADMIN_PW_OLD } });
  ok(r.status === 200 && r.data.user, 'admin 登录');
  cookie = (r.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  await req('POST', '/api/me/password', { jsonBody: { old: ADMIN_PW_OLD, new: ADMIN_PW } });

  /* 建订单（一键导入单） */
  r = await req('POST', '/api/orders/import', { jsonBody: { order_no: 'T261210-218', items: [] } });
  if (r.status !== 200) {
    // 兜底：用普通建单接口
    r = await req('POST', '/api/orders', { jsonBody: { order_no: 'T261210-218', source: 'import' } });
  }
  ok(r.status === 200, '创建测试订单');
  const oid = r.data.order ? r.data.order.id : r.data.id;

  /* ===== ① 回归：小项目保存正常 ===== */
  const small = bigProjectJson(0.01);
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: JSON.stringify(small) } });
  ok(r.status === 200 && r.data.ok, '① 小项目（~10KB）保存 200（回归）');
  ok(r.data.version === 1, '① 保存版本号 v1');

  /* ===== ② 核心场景：3MB 项目保存成功（旧 2MB 上限必败 = 用户报障场景） ===== */
  const mid = bigProjectJson(3);
  const midStr = JSON.stringify(mid);
  const mb = midStr.length / 1024 / 1024;
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: midStr } });
  ok(r.status === 200 && r.data.ok, '② 3MB 项目保存 200（旧上限 2MB 时此处必败→Failed to fetch）实际 ' + mb.toFixed(2) + 'MB');

  /* ===== ③ 保存后读回内容一致 ===== */
  r = await req('GET', '/api/orders/' + oid + '/project');
  ok(r.status === 200 && r.data.project && r.data.project.version === 2, '③ 读回最新项目 v2');
  const back = JSON.stringify(r.data.project.json);
  ok(back.length === midStr.length, '③ 读回内容长度一致（' + (back.length / 1024 / 1024).toFixed(2) + 'MB）');

  /* ===== ④ 超大请求体 → 413 中文错误（不再杀连接致 Failed to fetch） ===== */
  const hugeBuf = Buffer.from(JSON.stringify(bigProjectJson(70)));
  r = await req('PUT', '/api/orders/' + oid + '/project', { raw: hugeBuf, headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 413, '④ 70MB 超限返回 413（旧实现 req.destroy 致连接被杀无响应）');
  ok(r.data && /内容超过大小限制/.test(r.data.error || ''), '④ 错误信息为中文「内容超过大小限制」（浏览器 toast 可直接显示）');

  /* ===== ⑤ 其它接口 2MB 护栏仍在：普通接口传 3MB → 413 正常响应 ===== */
  const junk3m = Buffer.alloc(3 * 1024 * 1024, 'a');
  r = await req('POST', '/api/login', { raw: junk3m, headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 413, '⑤ 其它接口（默认 2MB）传 3MB → 413 护栏仍在');

  /* ===== ⑥ 30MB 业务护栏仍在：50MB（<64MB 传输层）→ 400 项目数据过大（真实前端格式 {json:"..."}） ===== */
  const bizBuf = Buffer.from(JSON.stringify({ json: JSON.stringify(bigProjectJson(50)) }));
  r = await req('PUT', '/api/orders/' + oid + '/project', { raw: bizBuf, headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 400 && /项目数据过大/.test(r.data.error || ''), '⑥ 50MB 触发业务层 30MB 护栏 → 400「项目数据过大」');

  /* ===== ⑦ body.json 缺失 → 400 而非 500 崩溃（M1-80 顺手修：JSON.stringify(undefined)===undefined 致 .length TypeError） ===== */
  r = await req('PUT', '/api/orders/' + oid + '/project', { raw: Buffer.from(JSON.stringify({ foo: 1 })), headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 400 && /缺少项目数据/.test(r.data.error || ''), '⑦ body.json 缺失 → 400「缺少项目数据」（不崩溃）');

  srv.kill();
  console.log('===== M1-80 结果: PASS=' + pass + ' FAIL=' + fail + ' =====');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
