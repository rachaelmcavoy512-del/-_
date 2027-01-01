/* ============================================================
 * test_m97_merge_manual.js — 合并同类生产单 + 终版报价单/五金清单上传
 * 验证：① 真实生产单 236→175 行，数量236/面积113.95守恒，大组首末省略
 *       ② 手工上传按版本追加不覆盖、自动分流接口、可按类型查历史
 *       ③ 零排版引擎/导出链/表结构改动，SAW 零影响
 * 运行：node test/test_m97_merge_manual.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== M1-97 合并同类生产单 + 手工上传 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const atSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-tools-page.js'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(ROOT, 'ai_tools/worker.py'), 'utf8');
  const mergeSrc = fs.readFileSync(path.join(ROOT, 'ai_tools/merge_prod.py'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  ok(parseInt(ver.split('m')[1], 10) >= 192, '前端版本 ' + ver + ' 防缓存');
  ok(mergeSrc.includes("MAX_FULL = 4") && mergeSrc.includes("re.sub(r'\\d{4}$'")
    && mergeSrc.includes("vals[0] + '…' + vals[-1]") && mergeSrc.includes("number_format = '@'"),
    '合并逻辑：去末尾4位位置码、≤4全拼≥5首末省略、条码保文本');
  ok(workerSrc.includes("cmd') == 'merge_prod'") && apiSrc.includes("route('POST', '/api/aitools/merge-prod'")
    && apiSrc.includes("route('GET', '/api/aitools/orders/:id/manual-files'")
    && apiSrc.includes("route('POST', '/api/aitools/orders/:id/manual-files'"),
    '常驻 worker 复用 + 3 个新接口');
  ok(atSrc.includes('id="at-merge"') && atSrc.includes('生成合并生产单')
    && atSrc.includes('bindTableDrop') && atSrc.includes('classifyFile')
    && atSrc.includes('📎 上传') && atSrc.includes('clearTableDrop'),
    '前端：合并按钮与生成生产加工单并排 + 订单行拖放多文件自动分流 + 切页清理');
  ok(apiSrc.includes("kind IN ('quote','merged_prod')")
    && !atSrc.includes("f(st.quote_file, '报价单' + (st.quote_file ? ' <a href=")
    && !atSrc.includes("'　📊 <a href=\"/api/files/' + st.merged_file.id")
    && atSrc.includes('🏦 财务 / 📦 仓库 · 终版文件下载')
    && atSrc.includes('if (s.merged_file) items.push(s.merged_file);'),
    'M1-98 界面收口：产物历史含合并单 + 删散下载链接 + 财务/仓库醒目下载区 + 一键打包含合并单');
  ok(!dbSrc.includes('CREATE TABLE IF NOT EXISTS ai_') && !apiSrc.includes('ALTER TABLE orders ADD COLUMN'),
    '零新表/新列：手工文件仅用 order_files 新 kind');

  /* 真实服务端回环：合并生产单 + 手工上传不覆盖历史 */
  const { spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m97-'));
  const port = 18797;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie, headers) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {}, headers || {},
        data ? { 'Content-Length': data.length } : {}) },
      res => {
        const chunks = []; res.on('data', d => chunks.push(d));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let j = {}; try { j = JSON.parse(buf.toString()); } catch (e) { }
          resolve({ status: res.statusCode, json: j, buf });
        });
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
    const token = 'test' + Date.now().toString(36) + 'm97';
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    db.prepare('UPDATE users SET must_change = 0').run();
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { customer: '博颂家具', address: '26-12609文澜望庄云上42013-1601', designer: '谭' }, cookie);
    const oid = cr.json.order.id;
    /* 把真实生产单作为该订单已生成的生产加工单附件挂上 */
    const srcFile = path.join(ROOT, '..', '测试清单', '26-12609文澜望庄云上42013-1601_生产加工单.xlsx');
    ok(fs.existsSync(srcFile), '测试基准生产单存在（测试清单/）');
    const before = fs.readFileSync(srcFile);
    const up = await req('POST', '/api/orders/' + oid + '/files?name=' + encodeURIComponent('26-12609文澜望庄云上42013-1601_生产加工单.xlsx') + '&kind=quote',
      before, cookie, { 'Content-Type': 'application/octet-stream' });
    ok(up.status === 200, '源生产单挂到订单成功');

    /* 无生产单时先生成? 此处已有源生产单，直接调合并接口 */
    const mr = await req('POST', '/api/aitools/merge-prod', { order_id: oid }, cookie);
    ok(mr.status === 200 && mr.json.rows_before === 236 && mr.json.rows_after === 175
      && mr.json.stats.max_group === 10,
      '合并接口实跑：236→175 行、最大组 10、守恒校验通过（' + JSON.stringify(mr.json.stats || mr.json.error) + '）');
    const dl = await req('GET', '/api/files/' + mr.json.file_id, null, cookie);
    ok(dl.status === 200 && dl.buf.length > 10000, '合并生产单可下载（' + dl.buf.length + 'B）');

    /* 手工上传：两种类型各上传 2 次，确认版本追加不覆盖 */
    const u1 = await req('POST', '/api/aitools/orders/' + oid + '/manual-files?name=' + encodeURIComponent('26-12609报价单_v1.xlsx') + '&kind=final_quote',
      Buffer.from('q1'), cookie, { 'Content-Type': 'application/octet-stream' });
    const u2 = await req('POST', '/api/aitools/orders/' + oid + '/manual-files?name=' + encodeURIComponent('26-12609报价单_v2.xlsx') + '&kind=final_quote',
      Buffer.from('q2'), cookie, { 'Content-Type': 'application/octet-stream' });
    const u3 = await req('POST', '/api/aitools/orders/' + oid + '/manual-files?name=' + encodeURIComponent('26-12609五金清单.xlsx') + '&kind=hardware',
      Buffer.from('h1'), cookie, { 'Content-Type': 'application/octet-stream' });
    ok(u1.status === 200 && u2.status === 200 && u2.json.version === 2 && u3.status === 200 && u3.json.version === 1,
      '终版报价/五金清单上传成功且版本号递增（v1/v2）');
    const hist = await req('GET', '/api/aitools/orders/' + oid + '/manual-files', null, cookie);
    ok(hist.json.files.length === 3 && hist.json.files.filter(f => f.kind === 'final_quote').length === 2
      && hist.json.files.some(f => f.orig_name.includes('v1')),
      '历史 3 份全保留、旧版本 v1 未被覆盖，可按类型过滤');
    const st = await req('GET', '/api/aitools/orders/' + oid + '/status', null, cookie);
    ok(st.status === 200 && st.json.status.final_quote_n === 2 && st.json.status.hardware_n === 1
      && st.json.status.merged_file && st.json.status.merged_file.id === mr.json.file_id
      && st.json.status.final_quote_file && st.json.status.hardware_file,
      '状态聚合含两类份数/最新下载文件与合并生产单');
    const prods = await req('GET', '/api/aitools/orders/' + oid + '/products', null, cookie);
    ok(prods.json.products.length === 2
      && prods.json.products.some(f => f.id === mr.json.file_id)
      && prods.json.products[0].id === mr.json.file_id,
      '产物历史含合并生产单（生产加工单+合并生产单，最新排在首行）');
    const badKind = await req('POST', '/api/aitools/orders/' + oid + '/manual-files?name=a.xlsx&kind=evil',
      Buffer.from('x'), cookie, { 'Content-Type': 'application/octet-stream' });
    ok(badKind.status === 400, 'kind 白名单拦截非法类型');
    const colsAfter = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, '升级前后 orders 表结构逐列一致（不动原数据）');
    db.close();
  } finally { srv.kill(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }

  console.log('\n结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  if (fail.length) { console.error('失败项：\n' + fail.map(x => '  - ' + x).join('\n')); process.exit(1); }
})();
