/* M1-13 开料进度统计 + 状态联动测试：起真实服务 → 保存排版项目（含勾「已开料」）→ 验证 cut_stats 与状态自动流转
 * 运行：node test/test_m16_cutstatus.js
 */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ADMIN_PW = 'newpass1';
const PORT = 18689;
const BASE = 'http://127.0.0.1:' + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m16-'));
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

/* 造一个排版项目 state：groups 按 importer 结构（key=厚度|材质, material, thickness, sheets[]） */
function projectJson(spec) {
  // spec: [{ mat:'混油', thk:18, total:8, cut:2, route:'电子锯' }, ...]（M1-53：key 带产线第三段+sheets 带 L/W 面积）
  return JSON.stringify({
    groups: spec.map(s => ({
      key: s.thk + 'mm|' + s.mat + (s.route ? '|' + s.route : ''),
      material: s.mat,
      thickness: s.thk,
      route: s.route || '',
      sheets: Array.from({ length: s.total }, (_, i) => ({ label: '第' + (i + 1) + '张', cut: i < s.cut, L: 2440, W: 1220 })),
    })),
  });
}

async function main() {
  console.log('=== M1-13 开料进度/状态联动测试（临时数据目录 ' + tmp + '） ===');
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

  r = await req('POST', '/api/orders/import', { jsonBody: { order_no: '26-TEST-M13-01', customer: '开料进度测试' } });
  ok(r.status === 200, '创建测试订单');
  const oid = r.data.order.id;

  /* 1. 首次保存：3 组 16 张大板（电子锯 11+雕刻机 5），勾了 2 张 → 生产中 */
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: projectJson([
    { mat: '混油', thk: 18, total: 8, cut: 2, route: '电子锯' },
    { mat: '木皮', thk: 5, total: 5, cut: 0, route: '雕刻机' },
    { mat: '免漆', thk: 18, total: 3, cut: 0, route: '电子锯' },
  ]) } });
  ok(r.status === 200 && r.data.version === 1, '保存排版项目 v1');
  ok(r.data.status === '生产中', '部分勾「已开料」→ 状态自动变「生产中」（实际：' + r.data.status + '）');
  ok(r.data.cut_stats && r.data.cut_stats.total === 16 && r.data.cut_stats.cut === 2, 'cut_stats 总数16/已开2');
  const g18 = (r.data.cut_stats.groups || []).find(g => g.mat === '混油');
  ok(g18 && g18.cut === 2 && g18.total === 8, '分组统计：混油18mm 2/8');
  /* M1-53 产线拆分小计 + 面积（用户 2026-12-24：电子锯/雕刻机分别多少张、开了多少、面积） */
  const rtSaw = (r.data.cut_stats.routes || []).find(x => String(x.route).includes('电子锯'));
  const rtCnc = (r.data.cut_stats.routes || []).find(x => String(x.route).includes('雕刻机'));
  ok(rtSaw && rtSaw.total === 11 && rtSaw.cut === 2, '产线小计：电子锯 2/11 张');
  ok(rtCnc && rtCnc.total === 5 && rtCnc.cut === 0, '产线小计：雕刻机 0/5 张');
  ok(rtSaw && rtSaw.areaTotal === 32.74 && rtSaw.areaCut === 5.95, '电子锯面积：板合计 32.74㎡（11×2440×1220）/ 已开 5.95㎡（2 张）');
  ok(rtSaw && (r.data.cut_stats.groups || []).filter(g => g.route === '电子锯').every(g => typeof g.areaCut === 'number'), '分组级带 route/areaCut/areaTotal 字段');

  /* 2. 订单列表直接带 cut_stats（不用逐单解析项目） */
  r = await req('GET', '/api/orders');
  const row = r.data.orders.find(o => o.id === oid);
  ok(row && row.cut_stats && JSON.parse(row.cut_stats).cut === 2, '订单列表行带 cut_stats');
  ok(r.data.statuses.includes('生产中') && r.data.statuses.includes('开料完成'), '状态表含新状态 生产中/开料完成');

  /* 3. 全部勾上 → 开料完成 */
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: projectJson([
    { mat: '混油', thk: 18, total: 8, cut: 8 },
    { mat: '木皮', thk: 5, total: 5, cut: 5 },
    { mat: '免漆', thk: 18, total: 3, cut: 3 },
  ]) } });
  ok(r.data.status === '开料完成', '全部勾「已开料」→ 状态自动变「开料完成」（实际：' + r.data.status + '）');
  ok(r.data.cut_stats.cut === 16, 'cut_stats 16/16');

  /* 4. 取消一张 → 退回生产中（允许后退，开料记录为准） */
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: projectJson([
    { mat: '混油', thk: 18, total: 8, cut: 7 },
    { mat: '木皮', thk: 5, total: 5, cut: 5 },
    { mat: '免漆', thk: 18, total: 3, cut: 3 },
  ]) } });
  ok(r.data.status === '生产中', '取消一张勾选 → 状态退回「生产中」（实际：' + r.data.status + '）');

  /* 5. 全部取消 → 退回排版中 */
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: projectJson([
    { mat: '混油', thk: 18, total: 8, cut: 0 },
    { mat: '木皮', thk: 5, total: 5, cut: 0 },
    { mat: '免漆', thk: 18, total: 3, cut: 0 },
  ]) } });
  ok(r.data.status === '排版中', '全部取消勾选 → 状态退回「排版中」（实际：' + r.data.status + '）');

  /* 6. 打包中保护：状态到了打包阶段后，开料联动不再改状态（但统计照常更新） */
  await req('POST', '/api/orders/' + oid + '/status', { jsonBody: { status: '打包中' } });
  r = await req('PUT', '/api/orders/' + oid + '/project', { jsonBody: { json: projectJson([
    { mat: '混油', thk: 18, total: 8, cut: 3 },
    { mat: '木皮', thk: 5, total: 5, cut: 0 },
    { mat: '免漆', thk: 18, total: 3, cut: 0 },
  ]) } });
  ok(r.data.status === '打包中', '已到打包中 → 开料联动不再改状态（实际：' + r.data.status + '）');
  ok(r.data.cut_stats.cut === 3, '打包中时 cut_stats 照常更新 3/16');

  /* 7. 手动状态接口接受新状态 */
  r = await req('POST', '/api/orders/' + oid + '/status', { jsonBody: { status: '开料完成' } });
  ok(r.status === 200, '手动设置「开料完成」合法');

  /* 8. 订单详情返回 cut_stats */
  r = await req('GET', '/api/orders/' + oid);
  ok(r.status === 200 && r.data.order.cut_stats && JSON.parse(r.data.order.cut_stats).total === 16, '订单详情带 cut_stats');

  /* 9. 空项目（没有sheets）→ 统计为空不报错，状态不受影响 */
  r = await req('POST', '/api/orders', { jsonBody: { customer: '空项目测试' } });
  const oid2 = r.data.order.id;
  r = await req('PUT', '/api/orders/' + oid2 + '/project', { jsonBody: { json: JSON.stringify({ groups: [{ key: '18mm|混油', material: '混油', thickness: 18, sheets: [] }] }) } });
  ok(r.status === 200 && (r.data.cut_stats === null) && r.data.status === '排版中', '无大板项目：统计为空、状态走首次保存默认流转（排版中）');

  /* 9.5 订单名（清单）→ 列表直出：打包导入写 pack_meta.order_name_src，GET /api/orders 带 order_name_src */
  r = await req('POST', '/api/orders/' + oid + '/panels/import', { jsonBody: {
    items: [{ name: '层板', L: 600, W: 400, T: '18', qty: 2 }],
    meta: { orderName: '宁海至臻府6号楼' },
  } });
  ok(r.status === 200, '打包板件导入（带清单订单名）');
  r = await req('GET', '/api/orders');
  ok((r.data.orders.find(o => o.id === oid).order_name_src) === '宁海至臻府6号楼', '订单列表行带 order_name_src（清单订单名）');

  srv.kill();
  setTimeout(() => {
    console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
    process.exit(fail ? 1 : 0);
  }, 300);
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
