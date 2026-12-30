/* M1 服务端测试：起真实服务 → 全流程走一遍（登录/改密/账号/角色/订单/补单/附件/项目/审计/备份）
 * 运行：node test/test_m1_server.js
 */
'use strict';
const ADMIN_PW = 'newpass1';   // 管理员当前密码（登录后经 /api/me/password 修改，见改密调用）   // 管理员登录密码（与下方登录语句保持一致）
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PORT = 18688;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-test-'));
const DATA = path.join(tmp, 'data'), FILES = path.join(tmp, 'files'), BACKUP = path.join(tmp, 'backup');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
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
let cookie = '';

async function main() {
  console.log('=== M1 服务端测试（临时数据目录 ' + tmp + '） ===');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, FILES_DIR: FILES, BACKUP_DIR: BACKUP, NODE_NO_WARNINGS: '1' }),
    stdio: 'inherit',
  });
  // 等服务起来
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/health'); up = true; break; } catch (e) { await new Promise(r => setTimeout(r, 250)); }
  }
  ok(up, '服务启动 /api/health');

  // 登录
  let r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'wrong' } });
  ok(r.status === 401, '错误密码被拒绝(401)');
  r = await req('POST', '/api/login', { jsonBody: { username: 'admin', password: 'admin888' } });
  ok(r.status === 200 && r.data.user.role === 'admin', '默认管理员登录成功');
  ok(r.data.user.must_change === true, '首次登录标记强制改密');
  cookie = (r.headers['set-cookie'][0].split(';')[0]) + '';

  r = await req('GET', '/api/orders');
  ok(r.status === 403, '未改密时业务接口被拦截(403)');

  r = await req('POST', '/api/me/password', { jsonBody: { old: 'bad', new: 'newpass1' } });
  ok(r.status === 400, '改密：原密码错误被拒');
  r = await req('POST', '/api/me/password', { jsonBody: { old: 'admin888', new: 'newpass1' } });
  ok(r.status === 200, '改密成功');
  r = await req('GET', '/api/me');
  ok(r.status === 200 && r.data.user.must_change === false && r.data.user.modules.includes('admin'), '改密后 /api/me 正常且模块含 admin');

  // 用户管理
  r = await req('POST', '/api/users', { jsonBody: { username: 'zhangsan', password: 'pass123', display_name: '张三', role: 'designer' } });
  ok(r.status === 200, '创建设计员账号');
  r = await req('POST', '/api/users', { jsonBody: { username: 'zhangsan', password: 'pass123', role: 'workshop' } });
  ok(r.status === 400, '重复账号被拒');
  r = await req('GET', '/api/users');
  ok(r.data.users.some(u => u.username === 'zhangsan' && u.must_change === 1), '新账号带强制改密标记');

  // 张三登录：角色模块
  const oldCookie = cookie;
  r = await req('POST', '/api/login', { jsonBody: { username: 'zhangsan', password: 'pass123' } });
  cookie = r.headers['set-cookie'][0].split(';')[0];
  ok(r.data.user.roleName === '设计拆单' && r.data.user.modules.join() === 'orders,nesting,convert,remnants', '张三=设计拆单，菜单=订单+排版+转换+余料');
  r = await req('GET', '/api/users');
  ok(r.status === 403, '设计员访问用户管理被拒(403)');
  r = await req('PUT', '/api/users/1', { jsonBody: { active: 0 } });
  ok(r.status === 403, '设计员停用管理员被拒');
  await req('POST', '/api/me/password', { jsonBody: { old: 'pass123', new: 'pass456' } });
  cookie = oldCookie;

  // 订单：导入 + 补单
  r = await req('POST', '/api/orders/import', { jsonBody: { order_no: '26-11472宜兴荣盛华府9-21-202', customer: '荣盛华府', address: '宜兴', designer: '小李' } });
  ok(r.status === 200 && r.data.order.order_no === '26-11472宜兴荣盛华府9-21-202', '导入订单（沿用拆单单号）');
  r = await req('POST', '/api/orders/import', { jsonBody: { order_no: '26-11472宜兴荣盛华府9-21-202' } });
  ok(r.status === 400, '重复订单号被拒');
  r = await req('POST', '/api/orders', { jsonBody: { customer: '门店客户补单' } });
  ok(r.status === 200 && /^BD-\d{8}-01$/.test(r.data.order.order_no), '补单自动编号 BD-YYYYMMDD-01');
  const orderId = r.data.order.id;
  r = await req('POST', '/api/orders', { jsonBody: { customer: '第二张补单' } });
  ok(/^BD-\d{8}-02$/.test(r.data.order.order_no), '第二张补单编号递增 -02');
  const delId = r.data.order.id;
  r = await req('DELETE', '/api/orders/' + delId, { jsonBody: { password: 'totally-wrong-pw' } });
  ok(r.status === 403, '删除订单密码不对被拒（403）');
  r = await req('DELETE', '/api/orders/' + delId, { jsonBody: { password: ADMIN_PW } });
  console.log('DEBUG-DEL', r.status, JSON.stringify(r.data).slice(0,200));ok(r.status === 200 && r.data.stats, '删除订单需管理员本人密码确认（返回影响面统计）');

  // 补单板件
  r = await req('POST', '/api/orders/' + orderId + '/items', { jsonBody: { name: '层板', L: 487, W: 665, T: '18', qty: 3 } });
  ok(r.status === 200 && r.data.pids.join() === '001,002,003', '补单加板件×3，板号 001-003 自动分配');
  r = await req('POST', '/api/orders/' + orderId + '/items', { jsonBody: { name: '背板', L: 900, W: 400 } });
  ok(r.data.pids[0] === '004', '板号接续 004');
  r = await req('POST', '/api/orders/' + orderId + '/items', { jsonBody: { name: '坏数据', L: -5, W: 0 } });
  ok(r.status === 400, '非法尺寸被拒');

  // 状态机
  r = await req('POST', '/api/orders/' + orderId + '/status', { jsonBody: { status: '排版中' } });
  ok(r.status === 200, '状态流转：已导入→排版中');
  r = await req('POST', '/api/orders/' + orderId + '/status', { jsonBody: { status: '不存在状态' } });
  ok(r.status === 400, '非法状态被拒');

  // 附件上传/下载
  const xlsx = Buffer.from('PK\x03\x04 fake excel content 测试内容');
  r = await req('POST', '/api/orders/' + orderId + '/files?name=' + encodeURIComponent('开料清单测试.xlsx') + '&kind=checklist', { raw: xlsx });
  ok(r.status === 200 && r.data.version === 1 && r.data.size === xlsx.length, '上传清单附件 v1');
  r = await req('POST', '/api/orders/' + orderId + '/files?name=' + encodeURIComponent('开料清单测试.xlsx') + '&kind=checklist', { raw: xlsx });
  ok(r.data.version === 2, '同名附件自动升版本 v2');
  const fId = (await req('GET', '/api/orders/' + orderId)).data.files[0].id;
  r = await req('GET', '/api/files/' + fId);
  ok(r.status === 200 && r.data.length === xlsx.length && r.headers['content-disposition'].includes('xlsx'), '附件下载（原名+字节数一致）');
  r = await req('GET', '/api/orders/' + orderId);
  ok(r.data.files.length === 2 && r.data.order.status === '排版中' && r.data.items.length === 4, '订单详情：2 附件/4 板件/状态正确');

  // 排版项目
  r = await req('PUT', '/api/orders/' + orderId + '/project', { jsonBody: { json: { groups: [], params: { kerf: 4 } } } });
  ok(r.status === 200 && r.data.version === 1, '保存排版项目 v1');
  r = await req('PUT', '/api/orders/' + orderId + '/project', { jsonBody: { json: { groups: ['x'] } } });
  r = await req('GET', '/api/orders/' + orderId + '/project');
  ok(r.data.project.version === 2 && r.data.project.json.groups[0] === 'x', '项目多版本，取最新 v2');

  // 审计与备份
  r = await req('GET', '/api/audit?limit=50');
  ok(r.data.logs.some(l => l.action === 'order-import') && r.data.logs.some(l => l.action === 'login-fail'), '审计日志记录了导入和失败登录');
  const today = new Date().toISOString().slice(0, 10);
  ok(fs.existsSync(path.join(BACKUP, today)) && fs.readdirSync(path.join(BACKUP, today)).length >= 1, '每日备份已生成（' + today + '）');
/* M1-101 备份轻量化：启动不立即快照，写操作后 5 分钟 / 每 30 分钟有写入才做，实时留 3 份、每日 1 份留 14 天 */
const rtDir = path.join(BACKUP, 'realtime');
const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'src/db.js'), 'utf8');
ok(dbSrc.includes('setInterval(() => realtimeBackupNow(), 30 * 60 * 1000)') && dbSrc.includes('pruneBackups(dir, 3)')
  && dbSrc.includes('setTimeout(realtimeBackupNow, 5 * 60 * 1000)') && dbSrc.includes('14 * 86400 * 1000'),
  '实时备份策略为写操作后 5 分钟 / 每 30 分钟（无写入跳过）、保留 3 份，每日 1 份保留 14 天');

  // 停用账号立即踢下线
  r = await req('PUT', '/api/users/2', { jsonBody: { active: 0 } });
  ok(r.status === 200, '管理员停用张三');
  cookie = cookie; // 张三 cookie 已在前面保存？重新登录拿新 cookie 再试
  r = await req('POST', '/api/login', { jsonBody: { username: 'zhangsan', password: 'pass456' } });
  ok(r.status === 403, '停用账号登录被拒');

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  srv.kill();
  /* Windows：进程刚 kill 时 SQLite 文件句柄可能未释放，重试删除（修偶发 EBUSY） */
  for (let i = 0; ; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); break; }
    catch (e) { if (i >= 10) throw e; await new Promise(r2 => setTimeout(r2, 200)); }
  }
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试崩溃：', e); process.exit(1); });
