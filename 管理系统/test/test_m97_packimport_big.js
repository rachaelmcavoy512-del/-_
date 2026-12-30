/* M1-97 服务端回归：分拣打包「导入清单板件」大请求体 2MB 上限修复
 * 用户报障：订单 261210-218 进分拣打包导入清单，报「导入失败:内容超过大小限制(上限2MB)」。
 * 根因：前端把整份清单板件（含 src 原始行）一次性 JSON 提交到 /api/orders/:id/panels/import，
 *       该接口沿用 readBody 默认 2MB 上限；排版项目接口 M1-80 已放宽 64MB，打包导入漏改。
 * 修复：该接口单独设 bodyLimit: 64MB，其它接口 2MB 护栏不动。
 * 运行：node test/test_m97_packimport_big.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ADMIN_INIT = 'admin888', ADMIN_PW = 'newpass1';
const PORT = 18692;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m97-'));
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

/* 模拟真实清单解析后的板件：每条带完整 src 原始行 */
function bigItems(mb, padPerItem, tag) {
  const n = Math.ceil((mb * 1024 * 1024) / padPerItem);
  const pad = 'x'.repeat(padPerItem);
  const items = [];
  for (let i = 1; i <= n; i++) {
    const bc = '32565' + String(tag === 'small' ? 20000000 + i : 10000000 + i);
    items.push({
      pid: 'P' + i, panelNo: 'P' + i, name: '板件' + i, cabinet: '柜A', module: '区域1',
      area: '区域1', L: 800, W: 400, T: '18', qty: 1,
      material: '多层板', color: '白', barcode: bc, qrcode: bc, note: '',
      finishL: 780, finishW: 380, edge: [], grain: '', grainGroup: '', special: false,
      src: { 订单号: '261210-218', 板号: 'P' + i, 数字条码: bc, 备注: pad },
    });
  }
  return items;
}

async function main() {
  console.log('=== M1-97 打包清单导入大请求体测试（临时目录 ' + tmp + '） ===');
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

  let r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: ADMIN_INIT } });
  ok(r.status === 200 && r.data.user, 'admin 登录');
  cookie = (r.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  await req('POST', '/api/me/password', { jsonBody: { old: ADMIN_INIT, new: ADMIN_PW } });

  r = await req('POST', '/api/orders/import', { jsonBody: { order_no: 'T261210-218', items: [] } });
  if (r.status !== 200) r = await req('POST', '/api/orders', { jsonBody: { order_no: 'T261210-218', source: 'import' } });
  ok(r.status === 200, '创建测试订单');
  const oid = r.data.order ? r.data.order.id : r.data.id;

  /* ① 小清单回归 */
  const small = bigItems(0.02, 2000, 'small');
  r = await req('POST', '/api/orders/' + oid + '/panels/import', {
    jsonBody: { items: small, meta: { orderName: '测试单', designer: '张三' }, checklistFileId: 277 },
  });
  ok(r.status === 200 && r.data.added === small.length, '① 小清单导入 200，新增 ' + small.length + ' 件');

  /* ② 核心场景：超过 2MB 的清单导入（旧上限必报「内容超过大小限制(上限2MB)」） */
  const items3m = bigItems(3, 5000);
  const payload = { items: items3m, meta: { orderName: '测试单', designer: '张三' }, checklistFileId: 281 };
  const buf3m = Buffer.from(JSON.stringify(payload));
  const mb = buf3m.length / 1024 / 1024;
  r = await req('POST', '/api/orders/' + oid + '/panels/import', { raw: buf3m, headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 200 && r.data.added === items3m.length,
    '② ' + mb.toFixed(2) + 'MB 清单导入 200（旧 2MB 上限必败），新增 ' + (r.data && r.data.added) + '/' + items3m.length + ' 件');

  /* ③ 读回持久化与清单版本 */
  r = await req('GET', '/api/orders/' + oid + '/panels');
  ok(r.status === 200 && r.data.panels.length === small.length + items3m.length,
    '③ 板件全部落库：' + (r.data && r.data.panels.length) + ' 件');
  ok(r.data.meta && r.data.meta.checklist_file_id === 281, '③ checklist_file_id=281 已记录（升级检测仍生效）');
  const last = r.data.panels[r.data.panels.length - 1];
  ok(last && JSON.parse(last.src_json).备注.length === 5000, '③ src_json 原始行完整保存');

  /* ④ 超过 64MB → 413 中文错误（护栏仍在，连接不被杀） */
  const huge = Buffer.from(JSON.stringify({ items: [{ src: 'a'.repeat(66 * 1024 * 1024) }] }));
  r = await req('POST', '/api/orders/' + oid + '/panels/import', { raw: huge, headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 413, '④ 66MB 超限返回 413（不是网络错误）');
  ok(r.data && /内容超过大小限制/.test(r.data.error || ''), '④ 413 中文错误「内容超过大小限制」');

  /* ⑤ 其它接口默认 2MB 护栏不动 */
  r = await req('POST', '/api/login', { raw: Buffer.alloc(3 * 1024 * 1024, 'a'), headers: { 'Content-Type': 'application/json' } });
  ok(r.status === 413, '⑤ 其它接口仍为默认 2MB 护栏（3MB → 413）');

  /* ⑥ 大导入后服务仍健康 */
  r = await req('GET', '/api/health');
  ok(r.status === 200, '⑥ 大导入后服务健康');

  srv.kill();
  console.log('===== M1-97 结果: PASS=' + pass + ' FAIL=' + fail + ' =====');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
