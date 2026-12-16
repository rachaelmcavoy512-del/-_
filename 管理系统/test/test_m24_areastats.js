/* M1-24 材质×去向面积统计测试（方案A）：
 * 1) 引擎纯函数 ConvertEngine.computeAreaStats：合成 AOA → 材质分组/数量/面积/去向分组/缺列兜底
 * 2) 服务端回环（真实服务+临时数据目录）：登录→建单→POST area-stats→GET /api/orders 列表直读→坏格式拒绝
 * 运行：node test/test_m24_areastats.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const r4 = x => Math.round(x * 1e4) / 1e4;

/* ==================== 1. 引擎纯函数 ==================== */
console.log('=== 1. computeAreaStats 纯函数 ===');
const CE = require(path.join(ROOT, 'public/js/lib/convert-engine.js')).ConvertEngine;

const HEAD = ['板件名称', '长度', '宽度', '数量', '材质', '开料去向'];
const mkAoa = rows => [HEAD].concat(rows);

const st1 = CE.computeAreaStats(mkAoa([
  ['A1', 688, 517, 2, '免漆板', '电子锯'],        // 0.711392
  ['A2', 1200, 600, 1, '混油白', '雕刻机'],       // 0.72
  ['A3', 100, 50, 1, '木皮水曲柳', '雕刻机'],     // 0.005
  ['A4', 600, 500, 1, '铝合金', '电子锯'],        // 0.3 → 其它
  ['A5', '', '', 1, '免漆板', '电子锯'],          // 无尺寸 → 跳过
  ['A6', 800, 400, 3, '免漆板', '雕刻机'],        // 0.96
]));
ok(!!st1 && st1.total.n === 5, '块数按行计：5 块（无尺寸行跳过，数量不进块数）');
ok(r4(st1.total.area) === r4(688 * 517 * 2 / 1e6 + 0.72 + 0.005 + 0.3 + 0.96), '总面积 = Σ长×宽×数量 ÷1e6');
const rElec = st1.routes.find(r => r.route === '电子锯');
const rCnc = st1.routes.find(r => r.route === '雕刻机');
ok(st1.routes.length === 2 && rElec && rCnc, '按去向分 2 组');
ok(rElec.n === 2 && r4(rElec.area) === r4(688 * 517 * 2 / 1e6 + 0.3), '电子锯：2 块 · ' + r4(688 * 517 * 2 / 1e6 + 0.3) + ' ㎡');
ok(rCnc.mats['免漆'].n === 1 && r4(rCnc.mats['免漆'].area) === 0.96, '雕刻机×免漆：材质归组正确（含「免漆」字样）');
ok(rElec.mats['其它'].n === 1 && rCnc.mats['混油'].n === 1 && rCnc.mats['木皮'].n === 1, '免漆/混油/木皮/其它 四组归到位');
ok(st1.mats.join(',') === '免漆,混油,木皮,其它', '材质轴顺序固定');

const st2 = CE.computeAreaStats([['板件名称', '长度', '宽度', '数量', '材质'], ['A1', 688, 517, 2, '免漆板']]);
ok(!!st2 && st2.routes.length === 1 && st2.routes[0].route === '未分流', '无去向列 → 全归「未分流」（老清单可算总面积）');
ok(CE.computeAreaStats([['板件名称', '长度', '材质'], ['A1', 688, '免漆板']]) === null, '缺宽度列 → null');
ok(CE.computeAreaStats([['板件名称', '长度', '宽度'], ['A1', 688, 517]]) === null, '缺材质列 → null');
ok(CE.computeAreaStats([]) === null && CE.computeAreaStats(null) === null, '空/入参 → null');

/* ==================== 2. 服务端回环 ==================== */
console.log('=== 2. 服务端 area-stats 存取回环 ===');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m24-'));
for (const d of ['data', 'files', 'backup']) fs.mkdirSync(path.join(TMP, d));
const PORT = 18824;

function req(method, p2, body, cookie, raw) {
  return new Promise((resolve, reject) => {
    const data = raw ? raw : (body != null ? Buffer.from(JSON.stringify(body)) : null);
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p2, method: method, headers: Object.assign(
      data ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', 'Content-Length': data.length } : {},
      cookie ? { Cookie: cookie } : {}) }, res => {
      let buf = [];
      res.on('data', c => buf.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(buf).toString(), json: (() => { try { return JSON.parse(Buffer.concat(buf).toString()); } catch (e) { return null; } })() }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const waitHealth = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  (function ping() {
    req('GET', '/api/health').then(r => r.status === 200 ? resolve(r) : setTimeout(ping, 300)).catch(() => {
      if (Date.now() - t0 > 15000) reject(new Error('服务启动超时')); else setTimeout(ping, 300);
    });
  })();
});

async function main() {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: path.join(TMP, 'data'), FILES_DIR: path.join(TMP, 'files'), BACKUP_DIR: path.join(TMP, 'backup') }),
  });
  try {
    await waitHealth();
    ok(true, '测试服务已启动 :' + PORT);

    /* 登录（全新库默认 admin/admin888） */
    const lg = await req('POST', '/api/login', { username: 'admin', password: 'admin888' });
    ok(lg.status === 200, 'admin 登录');
    const cookie = (lg.headers['set-cookie'] || [''])[0].split(';')[0];
    ok(!!cookie && cookie.includes('fms_token='), '拿到会话 cookie');

    /* 全新库 admin 有强制改密门槛 → 先改密解锁 */
    const pw = await req('POST', '/api/me/password', { old: 'admin888', new: 'test246888' }, cookie);
    ok(pw.status === 200, '首次改密解锁（admin888 → test246888）');

    /* 建导入订单 */
    const od = await req('POST', '/api/orders/import', { order_no: 'BD-TEST-M24-01', customer: '测试客户', address: '测试地址', designer: '', remark: '' }, cookie);
    ok(od.status === 200 && od.json && od.json.order && od.json.order.id > 0, '建导入订单 BD-TEST-M24-01' + (od.status !== 200 ? '（响应：' + od.status + ' ' + od.text.slice(0, 200) + '）' : ''));
    const oid = od.json.order.id;

    /* 存统计 */
    const stats = CE.computeAreaStats(mkAoa([
      ['A1', 688, 517, 2, '免漆板', '电子锯'],
      ['A2', 1200, 600, 1, '混油白', '雕刻机'],
    ]));
    const sv = await req('POST', '/api/orders/' + oid + '/area-stats', { stats: stats }, cookie);
    ok(sv.status === 200 && sv.json && sv.json.ok === true, 'POST area-stats 成功');

    /* 订单列表直读（o.* 含 area_stats） */
    const ls = await req('GET', '/api/orders', null, cookie);
    const o1 = (ls.json.orders || []).find(x => x.order_no === 'BD-TEST-M24-01');
    ok(!!o1 && !!o1.area_stats, '订单列表返回 area_stats 字段');
    const got = JSON.parse(o1.area_stats);
    ok(got.total.n === 2 && r4(got.total.area) === r4(688 * 517 * 2 / 1e6 + 0.72), '列表里的统计数字正确（2 块 · ' + r4(688 * 517 * 2 / 1e6 + 0.72) + ' ㎡）');

    /* 详情直读 */
    const dt = await req('GET', '/api/orders/' + oid, null, cookie);
    ok(dt.json.order && JSON.parse(dt.json.order.area_stats).total.n === 2, '订单详情返回同一份统计');

    /* 覆盖（一键重算路径） */
    const stats2 = CE.computeAreaStats(mkAoa([['A1', 1000, 500, 1, '免漆板', '电子锯']]));
    await req('POST', '/api/orders/' + oid + '/area-stats', { stats: stats2 }, cookie);
    const ls2 = await req('GET', '/api/orders', null, cookie);
    const o2 = (ls2.json.orders || []).find(x => x.order_no === 'BD-TEST-M24-01');
    ok(JSON.parse(o2.area_stats).total.area === 0.5, '重算覆盖：0.5 ㎡');

    /* 坏格式拒绝 */
    const bad = await req('POST', '/api/orders/' + oid + '/area-stats', { stats: { foo: 1 } }, cookie);
    ok(bad.status === 400, '坏格式 → 400');
    const noAuth = await req('POST', '/api/orders/' + oid + '/area-stats', { stats: stats }, '');
    ok(noAuth.status === 401 || noAuth.status === 403, '未登录 → 拒绝');
  } finally {
    srv.kill();
    /* Windows EBUSY 重试删除（老坑） */
    await new Promise(resolve => {
      let n = 0;
      (function rm() {
        try { fs.rmSync(TMP, { recursive: true, force: true }); resolve(); } catch (e) {
          if (++n > 10) { console.log('  （临时目录清理失败，不影响结果）'); resolve(); } else setTimeout(rm, 500);
        }
      })();
    });
  }
  console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.log('  ✗ 测试异常：' + e.message); process.exit(1); });
