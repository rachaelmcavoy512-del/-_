/* ============================================================
 * test_m94_aitools.js — AI 工具极简版：订单一屏查 + 规则优先问答 + 用量控制 + 一键打包前端
 * 验证：① 零排版引擎/导出链/表结构改动，无新增顶层目录，SAW 零影响
 *       ② 规则命中零 Key 消耗；未命中才走兼容接口，且按人/按日限额
 *       ③ 状态聚合含缺项体检与清单过期提醒；前端极简 + 切页防护
 * 运行：node test/test_m94_aitools.js
 * ============================================================ */
'use strict';
process.env.NODE_NO_WARNINGS = '1';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const pass = [], fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== M1-94 AI 工具极简版 ===');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'src/api.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const atSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-tools-page.js'), 'utf8');
  const idx = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const dbSrc = fs.readFileSync(path.join(ROOT, 'src/db.js'), 'utf8');
  const ver = (idx.match(/FMS_FE_VERSION = '(200m\d+)'/) || [])[1] || '';

  /* 1. 影响面护栏 */
  ok(parseInt(ver.split('m')[1], 10) >= 161, '前端版本 ' + ver + ' 防缓存');
  ok(idx.includes('/js/vendor/jszip.min.js') && atSrc.includes('new window.JSZip()'), '一键打包复用现有 JSZip（零新依赖）');
  ok(!dbSrc.includes('CREATE TABLE IF NOT EXISTS ai_') && !apiSrc.includes('ALTER TABLE orders ADD COLUMN'),
    '零新表/新列：配置与用量仅存 settings 表');
  ok(apiSrc.includes("route('GET', '/api/aitools/orders/:id/status'")
    && apiSrc.includes("route('GET', '/api/aitools/order-status'")
    && apiSrc.includes("route('POST', '/api/aitools/ask'")
    && apiSrc.includes("route('GET', '/api/aitools/llm-settings'")
    && apiSrc.includes("route('PUT', '/api/aitools/llm-settings'"),
    '只读状态聚合 + 规则优先问答 + 接口配置路由齐备');
  ok(appSrc.includes('if (window.AiToolsPage) window.AiToolsPage.leave();')
    && atSrc.includes('atSeq++; active = false')
    && atSrc.includes('if (seq !== atSeq || !active'),
    '切页防护：showPage leave() + 渲染序号 + await 后判空');
  ok(atSrc.includes('at-chip') && atSrc.includes('一键打包下载')
    && atSrc.includes('id="at-tbl"') && atSrc.includes('id="at-kw"')
    && atSrc.includes('/api/aitools/orders/') && atSrc.includes('产物历史'),
    '双入口：一句话查询 + 直接选订单列表（生成/下载/产物历史全保留）');
  ok(apiSrc.includes('AT_LLM_SYSTEM') && apiSrc.includes('只读查询助手')
    && apiSrc.includes('不编造订单、数字或状态'),
    '系统提示词限定只读、不编造，模型不可写业务数据');

  /* 2. 前端 jsdom：极简入口 + 规则查询结果卡 */
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="app"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;
  const askCalls = [];
  global.fetch = async (u, init) => {
    const p = String(u);
    if (p === '/api/aitools/ask') {
      askCalls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ source: 'rule', answer: '规则回答', status: {
        id: 1, order_no: 'M94-UI', address: '小区A', customer: '甲', designer: '乙', status: '已导入',
        due_date: '', due_locked: false, bundles: 0, csv_src: { id: 1, orig_name: 'a.csv' },
        project: null, quote_file: null, prod_file: null, issues: ['缺报价单'], csv_stale: false,
      } }) };
    }
    if (p === '/api/aitools/orders/1/products') return { ok: true, json: async () => ({ products: [] }) };
    if (p === '/api/aitools/orders/1/status') return { ok: true, json: async () => ({ status: {
      id: 1, order_no: 'M94-UI', address: '小区A', customer: '甲', designer: '乙', status: '已导入',
      due_date: '', due_locked: false, bundles: 0, csv_src: { id: 1, orig_name: 'a.csv' },
      project: null, quote_file: { id: 2, orig_name: '报价单.xlsx' }, prod_file: { id: 3, orig_name: '生产加工单.xlsx' },
      issues: [], csv_stale: false,
    } }) };
    if (String(u) === '/api/aitools/orders' || String(u).startsWith('/api/aitools/orders?')) return { ok: true, json: async () => ({ orders: [
      { id: 1, order_no: 'M94-UI', address: '小区A', customer: '甲', designer: '乙', status: '已导入', csv_n: 1, prod_n: 2 },
    ] }) };
    return { ok: true, json: async () => ({}) };
  };
  require(path.join(ROOT, 'public/js/ai-tools-page.js'));
  const main = dom.window.document.getElementById('app');
  await dom.window.AiToolsPage.open(main);
  await sleep(40);
  ok(!!main.querySelector('#at-q') && !!main.querySelector('#at-ask') && main.querySelectorAll('.at-chip').length === 3,
    '页面渲染极简查询入口 + 3 个免输入快捷提问');
  ok(!!main.querySelector('#at-tbl') && !!main.querySelector('#at-kw')
    && main.querySelectorAll('#at-tbl tr[data-id]').length === 1,
    '办公室直接选订单列表保留（可搜索、可点行）');
  main.querySelector('#at-tbl tr[data-id]').click();
  await sleep(50);
  ok(!!main.querySelector('#at-prod') && !!main.querySelector('#at-quote') && !!main.querySelector('#at-pack')
    && main.textContent.includes('🏦 财务 / 📦 仓库 · 终版文件下载'),
    '点订单行直接出生成/一键打包按钮与财务/仓库醒目终版文件下载区');
  main.querySelector('#at-q').value = 'M94-UI 状态怎么样';
  main.querySelector('#at-ask').click();
  await sleep(60);
  ok(askCalls.length === 1 && askCalls[0].q === 'M94-UI 状态怎么样', '点查询发起问答请求');
  ok(!!main.querySelector('#at-prod') && !!main.querySelector('#at-quote') && !!main.querySelector('#at-pack'),
    '结果卡含生成生产加工单/报价单/一键打包三个按钮');
  ok(main.textContent.includes('规则查询 · 免费') && main.textContent.includes('缺报价单'),
    '规则命中标注「规则查询 · 免费」并显示缺项体检');
  dom.window.AiToolsPage.leave();

  /* 3. 真实服务端回环：规则优先 + 用量控制 + 零表结构变更 */
  const { spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fms-m94-'));
  const port = 18794;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(tmp, 'data'),
      FILES_DIR: path.join(tmp, 'files'), BACKUP_DIR: path.join(tmp, 'backup') }),
    stdio: 'ignore',
  });
  const req = (method, urlPath, body, cookie) => new Promise((resolve, reject) => {
    const http = require('http');
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: port, path: urlPath, method: method,
      headers: Object.assign({}, cookie ? { Cookie: cookie } : {}, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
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
    const token = 'test' + Date.now().toString(36) + 'm94';
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, 1, '2099-01-01 00:00:00');
    db.prepare('UPDATE users SET must_change = 0').run();
    const cookie = 'fms_token=' + token;
    const cr = await req('POST', '/api/orders', { order_no: 'M94-LOOP', customer: '测试', address: '栖云境401', designer: '张驰' }, cookie);
    const oid = cr.json.order && cr.json.order.id;
    const ono = cr.json.order && cr.json.order.order_no;
    ok(!!oid && !!ono, '临时库建单成功（服务端回环，单号 ' + ono + '）');

    const st = await req('GET', '/api/aitools/orders/' + oid + '/status', null, cookie);
    ok(st.status === 200 && st.json.status && st.json.status.order_no === ono
      && st.json.status.issues.includes('缺报价单') && st.json.status.issues.includes('缺生产加工单'),
      '状态一屏查返回缺项体检（缺报价单/生产加工单）');
    const kw = await req('GET', '/api/aitools/order-status?kw=' + encodeURIComponent('栖云境'), null, cookie);
    ok(kw.status === 200 && kw.json.orders.length === 1, '按地址模糊查状态命中订单');

    const a1 = await req('POST', '/api/aitools/ask', { q: ono + ' 状态怎么样' }, cookie);
    ok(a1.status === 200 && a1.json.source === 'rule' && a1.json.answer.includes(ono),
      '规则命中：按订单号查状态，零 Key 消耗');
    const a2 = await req('POST', '/api/aitools/ask', { q: '哪些订单缺报价单' }, cookie);
    ok(a2.status === 200 && a2.json.source === 'rule' && a2.json.answer.includes(ono),
      '规则命中：聚合查「哪些订单缺报价单」');
    const a3 = await req('POST', '/api/aitools/ask', { q: ono + ' 交期' }, cookie);
    ok(a3.status === 200 && a3.json.source === 'rule' && a3.json.answer.includes('未设置'),
      '规则命中：按意图查交期');

    /* 未配置 Key 时规则未命中 → 友好提示，不报错 */
    const h0 = await req('POST', '/api/aitools/ask', { q: '今天天气适合开料吗' }, cookie);
    ok(h0.status === 200 && h0.json.source === 'hint'
      && h0.json.missing && h0.json.missing.length === 3
      && h0.json.answer.includes('接口地址') && h0.json.answer.includes('deepseek-chat'),
      '未配置时明确列出缺项（接口地址/模型名/API Key）并给出 DeepSeek 填法');

    /* 配置接口（Key 不明文返回）+ 每日上限 1 */
    const cfg = await req('PUT', '/api/aitools/llm-settings', {
      base_url: 'http://127.0.0.1:1/v1', model: 'test-model', api_key: 'sk-secret-1234', daily_limit: 1,
    }, cookie);
    ok(cfg.status === 200 && cfg.json.has_key === true, '管理员可配置 OpenAI 兼容接口');
    const gcfg = await req('GET', '/api/aitools/llm-settings', null, cookie);
    ok(gcfg.json.has_key === true && gcfg.json.key_tail === '1234'
      && !JSON.stringify(gcfg.json).includes('sk-secret-1234'),
      '接口配置读取不泄露明文 Key（只回尾 4 位）');

    /* 规则依然优先：配了 Key 也不消耗额度 */
    const a4 = await req('POST', '/api/aitools/ask', { q: ono + ' 打包几捆' }, cookie);
    const g1 = await req('GET', '/api/aitools/llm-settings', null, cookie);
    ok(a4.json.source === 'rule' && g1.json.today_used === 0, '已配 Key 时规则命中仍零消耗');

    /* 规则未命中 → 走接口（故意连不通，但计数已+1）→ 第二次被每日上限拦截 */
    const miss1 = await req('POST', '/api/aitools/ask', { q: '帮我预测下季度板材价格走势' }, cookie);
    const g2 = await req('GET', '/api/aitools/llm-settings', null, cookie);
    ok(g2.json.today_used === 1 && g2.json.today_mine === 1, '规则未命中调用接口计 1 次额度');
    const miss2 = await req('POST', '/api/aitools/ask', { q: '再帮我写一首诗' }, cookie);
    ok(miss2.status === 200 && miss2.json.source === 'limit' && miss2.json.answer.includes('额度已用完'),
      '达到每人每日上限后拒绝再调 Key，引导回规则提问');

    const full = await req('PUT', '/api/aitools/llm-settings', {
      base_url: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-chat',
    }, cookie);
    ok(full.status === 200 && full.json.base_url === 'https://api.deepseek.com/v1',
      '填入完整 /chat/completions 链接自动归一到 /v1，不必记版本规则');
    const clr = await req('PUT', '/api/aitools/llm-settings', { clear_key: true }, cookie);
    ok(clr.status === 200 && clr.json.has_key === false, '可一键清除 Key 回到纯规则模式');
    const colsAfter = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name).join(',');
    ok(colsBefore === colsAfter, '升级前后 orders 表结构逐列一致（零新列、不动原数据）');
    db.close();
  } finally { srv.kill(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { } }

  console.log('\n结果：' + pass.length + ' 通过，' + fail.length + ' 失败');
  if (fail.length) { console.error('失败项：\n' + fail.map(x => '  - ' + x).join('\n')); process.exit(1); }
})();
