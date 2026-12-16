/* M1-14 账号模块权限测试：起真实服务 → 创建账号勾选模块 → 该账号登录 /api/me 验证可见模块
 * 运行：node test/test_m17_modules.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ADMIN_PW = 'newpass1';
const PORT = 18690;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m17-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
function req(method, p, { jsonBody, headers } = {}) {
  return new Promise((resolve, reject) => {
    const body = jsonBody ? Buffer.from(JSON.stringify(jsonBody)) : null;
    const r = http.request(BASE + p, {
      method,
      headers: Object.assign(
        { Cookie: cookie },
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
  console.log('=== M1-14 账号模块权限测试（临时数据目录 ' + tmp + '） ===');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'inherit',
  });
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/health'); up = true; break; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动 /api/health');

  let r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'admin888' } });
  cookie = (r.headers['set-cookie'][0].split(';')[0]) + '';
  await req('POST', '/api/me/password', { jsonBody: { old: 'admin888', new: ADMIN_PW } });

  /* 1. /api/me 带 catalog + role_defaults（新模块自动加入的源头） */
  r = await req('GET', '/api/me');
  const cat = r.data.user.catalog || [];
  ok(cat.length >= 6 && cat.every(m => m.key && m.label && m.icon), 'me.catalog 模块目录下发（' + cat.length + ' 个模块）');
  ok((r.data.user.role_defaults || {}).designer !== undefined, 'me.role_defaults 角色默认下发');
  ok(r.data.user.modules.includes('admin') && r.data.user.modules.length === cat.length + 1, 'admin 可见全部模块');
  ok(cat.some(m => m.key === 'convert') && r.data.user.modules.includes('convert'), '新模块「清单转换」已自动进入目录与默认模块');

  /* 0.5 M1-17 转换规则：保存/读取/非JSON拒绝 */
  r = await req('PUT', '/api/convert/settings', { jsonBody: { rules: JSON.stringify({ categories: [{ id: 'cnc', name: '雕刻机', groups: [] }], fallback: 'saw' }) } });
  ok(r.status === 200, '保存转换规则');
  r = await req('GET', '/api/convert/settings');
  ok(r.status === 200 && JSON.parse(r.data.rules).fallback === 'saw', '读取转换规则（fallback=saw）');
  r = await req('PUT', '/api/convert/settings', { jsonBody: { rules: '{not-json' } });
  ok(r.status === 400, '非法 JSON 规则被拒绝');

  /* 2. 创建账号：勾选部分模块（含非法 key 应被过滤） */
  r = await req('POST', '/api/users', { jsonBody: {
    username: 'zhang01', display_name: '张车间', role: 'workshop', password: 'pass123',
    modules: ['orders', 'nesting', 'hacker_key'],
  } });
  ok(r.status === 200, '创建账号（勾选 orders/nesting + 1个非法key）');

  /* 3. 列表带 eff（实际生效模块）且非法key被过滤 */
  r = await req('GET', '/api/users');
  const z = r.data.users.find(x => x.username === 'zhang01');
  ok(z && JSON.stringify(z.eff) === JSON.stringify(['orders', 'nesting']), '列表 eff = 勾选模块（非法key已过滤）');
  ok(z.modules === 'orders,nesting', 'users.modules 存储值正确');

  /* 4. 该账号登录 → /api/me.modules 与勾选一致 */
  let saveCookie = cookie;
  r = await req('POST', '/api/login', { jsonBody: { username: 'zhang01', password: 'pass123' } });
  cookie = (r.headers['set-cookie'][0].split(';')[0]) + '';
  await req('POST', '/api/me/password', { jsonBody: { old: 'pass123', new: 'newpass9' } });
  r = await req('GET', '/api/me');
  ok(JSON.stringify(r.data.user.modules) === JSON.stringify(['orders', 'nesting']), '账号登录后菜单模块 = 自定义勾选');
  cookie = saveCookie;

  /* 5. 不勾模块 → 按角色默认 */
  r = await req('POST', '/api/users', { jsonBody: { username: 'li02', display_name: '李业务', role: 'sales', password: 'pass123' } });
  ok(r.status === 200, '创建账号（不勾模块）');
  r = await req('GET', '/api/users');
  const li = r.data.users.find(x => x.username === 'li02');
  ok(JSON.stringify(li.eff) === JSON.stringify(['orders', 'quote']), 'sales 角色默认 = orders+quote');

  /* 6. PUT 改模块 → 立即生效（会话实时读库） */
  r = await req('PUT', '/api/users/' + li.id, { jsonBody: { modules: ['packing', 'quote'] } });
  ok(r.status === 200, 'PUT 修改 li02 模块勾选');
  saveCookie = cookie;
  r = await req('POST', '/api/login', { jsonBody: { username: 'li02', password: 'pass123' } });
  cookie = (r.headers['set-cookie'][0].split(';')[0]) + '';
  await req('POST', '/api/me/password', { jsonBody: { old: 'pass123', new: 'newpass9' } });
  r = await req('GET', '/api/me');
  ok(JSON.stringify(r.data.user.modules) === JSON.stringify(['packing', 'quote']), 'li02 登录后模块 = 新勾选（packing/quote）');
  cookie = saveCookie;

  /* 7. 改角色为 admin → 模块恢复全部（admin 恒全部） */
  r = await req('PUT', '/api/users/' + li.id, { jsonBody: { role: 'admin' } });
  ok(r.status === 200, 'li02 升为 admin');
  r = await req('GET', '/api/users');
  const li2 = r.data.users.find(x => x.username === 'li02');
  ok(li2.modules === '' && li2.eff.length === cat.length + 1, 'admin 角色 modules 清空、eff=全部模块');

  /* 8. 降回业务角色 → modules 存过空串？降级时前端总是传 modules，这里传勾选验证 */
  r = await req('PUT', '/api/users/' + li.id, { jsonBody: { role: 'sales', modules: ['orders'] } });
  ok(r.status === 200, 'li02 降回 sales 并勾选 orders');
  r = await req('GET', '/api/users');
  ok(JSON.stringify(r.data.users.find(x => x.username === 'li02').eff) === JSON.stringify(['orders']), '降级后按新勾选生效');

  srv.kill();
  setTimeout(() => {
    console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
    process.exit(fail ? 1 : 0);
  }, 300);
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
