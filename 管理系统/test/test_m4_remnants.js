/* M4 Phase1.5 测试：规格库 + 余料库 API 全流程（真实服务 + 临时数据目录）
 * 覆盖：规格 CRUD 与权限、余料入库自动编号/批量、状态流转、筛选、审计
 * 运行：node test/test_m4_remnants.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PORT = 18689;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m4-test-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');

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
let cookie = '';        // admin
let cookieW = '';       // workshop 账号

async function main() {
  console.log('=== M4 规格库+余料库测试（临时数据目录 ' + tmp + '） ===');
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
  ok((await req('GET', '/api/me', { cookie })).data.user.modules.includes('remnants'), 'admin 模块含 remnants');

  // 建 workshop 账号（测权限）
  await req('POST', '/api/users', { jsonBody: { username: 'chejian', password: 'cj123456', display_name: '车间小王', role: 'workshop' }, cookie });
  r = await req('POST', '/api/login', { jsonBody: { username: 'chejian', password: 'cj123456' } });
  cookieW = (r.headers['set-cookie'] || [''])[0].split(';')[0];
  await req('POST', '/api/me/password', { jsonBody: { old: 'cj123456', new: 'cj123456x' }, cookie: cookieW });
  r = await req('GET', '/api/me', { cookie: cookieW });
  ok(r.status === 200 && r.data.user.modules.includes('remnants'), 'workshop 模块含 remnants（可查余料）');

  console.log('\n== 规格库 ==');
  r = await req('GET', '/api/specs', { cookie });
  ok(r.status === 200 && r.data.specs.length === 5, '初始化默认 5 个规格');
  const first = r.data.specs[0];
  ok(!!(first && first.name && first.L > 0 && first.W > 0), '规格字段完整（name/L/W）');
  r = await req('POST', '/api/specs', { jsonBody: { L: 3000, W: 1500, material: '颗粒板', color: '原木色' }, cookie });
  ok(r.status === 200 && r.data.spec.name === '3000×1500' && r.data.spec.material === '颗粒板', '新增规格（不填名自动 L×W）');
  const specId = r.data.spec.id;
  r = await req('POST', '/api/specs', { jsonBody: { L: -5, W: 100 }, cookie });
  ok(r.status === 400, '非法尺寸被拒（400）');
  r = await req('PUT', '/api/specs/' + specId, { jsonBody: { W: 1220, enabled: false }, cookie });
  ok(r.status === 200 && r.data.spec.W === 1220 && r.data.spec.enabled === 0, '修改规格尺寸/停用');
  r = await req('POST', '/api/specs', { jsonBody: { L: 1, W: 1 }, cookie: cookieW });
  ok(r.status === 403, 'workshop 写规格库被拒（403，只读）');
  r = await req('DELETE', '/api/specs/' + specId, { cookie });
  ok(r.status === 200 && !(await req('GET', '/api/specs', { cookie })).data.specs.some(s => s.id === specId), '删除规格');

  console.log('\n== 余料入库 ==');
  const ymd = new Date();
  const ymdStr = ymd.getFullYear() + String(ymd.getMonth() + 1).padStart(2, '0') + String(ymd.getDate()).padStart(2, '0');
  r = await req('POST', '/api/remnants', {
    jsonBody: { items: [
      { L: 1200, W: 300, material: '颗粒板', color: '原木色', from_order: '26-11409宁海至臻府', location: '料架A1' },
      { L: 800, W: 400, material: '颗粒板', color: '白色', from_order: '26-11409宁海至臻府' },
    ] }, cookie: cookieW });
  ok(r.status === 200 && r.data.remnants.length === 2, '批量入库 2 块（workshop 可入库）');
  ok(r.data.remnants[0].code === 'YL-' + ymdStr + '-001' && r.data.remnants[1].code === 'YL-' + ymdStr + '-002', '余料编号当日连号 001/002');
  ok(r.data.remnants[0].status === '在库', '初始状态=在库');
  const rid = r.data.remnants[0].id, rcode = r.data.remnants[0].code;
  r = await req('POST', '/api/remnants', { jsonBody: { L: 600, W: 250, material: '颗粒板', from_order: '26-11409宁海至臻府' }, cookie });
  ok(r.status === 200 && r.data.remnants[0].code === 'YL-' + ymdStr + '-003', '单条入库编号接续 003');
  r = await req('POST', '/api/remnants', { jsonBody: { L: 0, W: 100 }, cookie });
  ok(r.status === 400, '非法尺寸入库被拒');

  console.log('\n== 余料查询/筛选 ==');
  r = await req('GET', '/api/remnants', { cookie: cookieW });
  ok(r.status === 200 && r.data.remnants.length === 3 && r.data.statuses.includes('在库'), '列表 3 块 + 状态枚举返回');
  r = await req('GET', '/api/remnants?kw=' + encodeURIComponent('YL-' + ymdStr + '-001'), { cookie: cookieW });
  ok(r.status === 200 && r.data.remnants.length === 1 && r.data.remnants[0].code === rcode, '按编号搜索（扫码枪回车即查）');
  r = await req('GET', '/api/remnants?status=' + encodeURIComponent('在库'), { cookie });
  ok(r.status === 200 && r.data.remnants.length === 3, '按状态筛选=在库');

  console.log('\n== 余料修改与状态流转 ==');
  r = await req('PUT', '/api/remnants/' + rid, { jsonBody: { location: '料架B2', note: '边条完好' }, cookie: cookieW });
  ok(r.status === 200 && r.data.remnant.location === '料架B2' && r.data.remnant.note === '边条完好', '改位置/备注（workshop 可操作）');
  r = await req('PUT', '/api/remnants/' + rid, { jsonBody: { status: '排版中' }, cookie: cookieW });
  ok(r.status === 200 && r.data.remnant.status === '排版中', '状态→排版中（被排版任务选中）');
  r = await req('PUT', '/api/remnants/' + rid, { jsonBody: { status: '在库', L: 900 }, cookie: cookieW });
  ok(r.status === 200 && r.data.remnant.status === '在库' && r.data.remnant.L === 900, '没用完回库+更新尺寸');
  r = await req('PUT', '/api/remnants/' + rid, { jsonBody: { status: '已用' }, cookie: cookieW });
  ok(r.status === 200 && r.data.remnant.status === '已用', '状态→已用（整块用掉）');
  r = await req('PUT', '/api/remnants/' + rid, { jsonBody: { status: '不存在' }, cookie: cookieW });
  ok(r.status === 400, '非法状态被拒');
  r = await req('PUT', '/api/remnants/99999', { jsonBody: { location: 'x' }, cookie: cookieW });
  ok(r.status === 404, '不存在的余料 404');

  console.log('\n== 审计 ==');
  r = await req('GET', '/api/audit?limit=100', { cookie });
  ok(r.status === 200 && r.data.logs.some(l => l.action === 'remnant-in'), '审计记录余料入库');
  ok(r.data.logs.some(l => l.action === 'spec-create'), '审计记录规格新增');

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
