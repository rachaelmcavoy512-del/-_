/* ============================================================
 * AI 工具模块（M1-42）—— 原「报价」模块改造
 * 功能：
 *   料单转换（数据源 = 订单的 csv-src 原始样表）：
 *     🏭 生成生产加工单（converter_v2：按 免漆/木皮/混油+颜色 拆 sheet，内置逐格对账）
 *     💰 生成报价单（convert_quote：油漆/免漆/汇总/免漆板材种类，内置逐格对账）
 *   转换设置：单双面/异形面积关键字（可改、可存默认，存服务端 settings）
 *   产物历史：kind=quote 附件列表，点击下载
 *   AI 助手：占位卡（下期接入 API 问订单状态）
 * 名称列规则（用户 2026-12-16 定）：板件名称删房间前缀、柜体保留；
 *   '未填写@'/'_单开门01' 由工具内置替换完成。转换工具源码零改动。
 * ============================================================ */
(function () {
  'use strict';
  let main = null, me = null, active = false;
  let orders = [], selId = null, kwTimer = null;
  let kws = { double_kws: '', special_kws: '' };
  const FEV = (typeof window !== 'undefined' && window.FMS_FE_VERSION) || '200m72';

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return main ? main.querySelector('#' + id) : null; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg, bad) {
    let t = document.getElementById('fms-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fms-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.style.display = 'none'; }, 4200);
  }
  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.json != null) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    const r = await fetch(path, init);
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) { const err = new Error(data.error || ('HTTP ' + r.status)); err.data = data; err.status = r.status; throw err; }
    return data;
  }

  /* ---------------- 页面 ---------------- */
  async function open(container, ctx) {
    main = container; me = ctx; active = true;
    render();
    await Promise.all([loadSettings(), loadOrders()]);
  }

  function render() {
    const sel = orders.find(o => o.id === selId) || null;
    main.innerHTML =
      '<h2>🤖 AI 工具</h2>' +

      /* AI 助手占位 */
      '<div class="card"><b>🤖 AI 助手</b> <i class="tag">即将上线</i>' +
      '<p class="hint">下期接入大模型 API：直接用自然语言询问订单状态、进度、材质统计等。本卡为功能预留入口。</p></div>' +

      /* 转换设置 */
      '<div class="card"><b>⚙️ 转换设置（生产加工单面积摘要关键字）</b>' +
      '<p class="hint">命中「单双面关键字」的板件计入单双面总面积，命中「异形关键字」的计入异形面积。留空则用系统默认。改动即时生效；点「存为默认」后所有人生成时都用这套。</p>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap">' +
      '<div style="flex:1;min-width:280px"><label>单双面关键字（逗号分隔）</label>' +
      '<textarea id="at-dk" rows="3" style="width:100%">' + esc(kws.double_kws) + '</textarea></div>' +
      '<div style="flex:1;min-width:280px"><label>异形关键字（逗号分隔）</label>' +
      '<textarea id="at-sk" rows="3" style="width:100%">' + esc(kws.special_kws) + '</textarea></div>' +
      '</div>' +
      '<div class="toolbar"><button id="at-save-kws" class="btn">💾 存为默认</button></div></div>' +

      /* 订单选择 */
      '<div class="card"><b>📄 选择订单（数据源 = 清单转换导入的原始样表）</b>' +
      '<div class="toolbar"><input id="at-kw" placeholder="搜订单号/订单名/客户/设计师" style="width:260px"></div>' +
      '<div style="max-height:260px;overflow:auto"><table class="tbl" id="at-tbl"><thead><tr>' +
      '<th>订单号</th><th>订单名</th><th>客户</th><th>设计师</th><th>状态</th><th>原始清单</th><th>已生成</th>' +
      '</tr></thead><tbody>' + orderRows() + '</tbody></table></div></div>' +

      /* 转换操作 */
      (sel ?
        '<div class="card" id="at-op"><b>🔧 转换：' + esc(sel.order_no) + '（' + esc(sel.address) + '）</b>' +
        '<p class="hint">订单信息自动带入输出表头：项目地址 / 工厂单号 / 客户 / 设计师（设计师在「订单管理」维护）。' +
        '生成后自动做逐格数据对账，对账不通过不会产出文件。</p>' +
        '<div class="toolbar">' +
        '<button id="at-prod" class="btn" ' + (sel.csv_n ? '' : 'disabled') + '>🏭 生成生产加工单</button>' +
        '<button id="at-quote" class="btn" ' + (sel.csv_n ? '' : 'disabled') + '>💰 生成报价单</button>' +
        (sel.csv_n ? '' : '<span class="hint">⚠️ 该订单没有原始清单附件</span>') +
        '</div><div id="at-busy" class="hint" style="display:none">⏳ 转换中，大单约需几十秒…</div>' +
        '<div id="at-msg"></div>' +
        '<div id="at-prod-list"><b>产物历史</b><div id="at-plist" class="hint">加载中…</div></div>' +
        '</div>' : '') +
      '';
    bind();
    if (sel) loadProducts(sel.id);
  }

  function orderRows() {
    if (!orders.length) return '<tr><td colspan="7" class="hint">没有订单</td></tr>';
    return orders.map(o =>
      '<tr data-id="' + o.id + '" style="cursor:pointer' + (o.id === selId ? ';background:var(--accent-bg,#eef)"' : '"') + '>' +
      '<td>' + esc(o.order_no) + '</td><td>' + esc(o.address) + '</td><td>' + esc(o.customer) + '</td>' +
      '<td>' + esc(o.designer || '—') + '</td><td>' + esc(o.status) + '</td>' +
      '<td>' + (o.csv_n ? '✔ 有' : '— 无') + '</td><td>' + (o.prod_n || 0) + ' 份</td></tr>'
    ).join('');
  }

  function bind() {
    const kw = $('at-kw');
    if (kw) {
      kw.oninput = function () {
        clearTimeout(kwTimer);
        kwTimer = setTimeout(loadOrders, 350);   // 连续输入不重建输入框本身
      };
    }
    const tbl = $('at-tbl');
    if (tbl) {
      tbl.querySelectorAll('tr[data-id]').forEach(tr => {
        tr.onclick = function () { selId = parseInt(tr.getAttribute('data-id'), 10); render(); };
      });
    }
    const sv = $('at-save-kws');
    if (sv) sv.onclick = saveKws;
    const bp = $('at-prod'), bq = $('at-quote');
    if (bp) bp.onclick = function () { doConvert('prod'); };
    if (bq) bq.onclick = function () { doConvert('quote'); };
  }

  async function loadSettings() {
    try {
      const d = await api('/api/aitools/settings');
      if (!active) return;
      kws.double_kws = d.double_kws || '';
      kws.special_kws = d.special_kws || '';
      const dk = $('at-dk'), sk = $('at-sk');
      if (dk && document.activeElement !== dk) dk.value = kws.double_kws;
      if (sk && document.activeElement !== sk) sk.value = kws.special_kws;
    } catch (e) { /* 设置加载失败不阻塞页面 */ }
  }

  async function saveKws() {
    const dk = $('at-dk'), sk = $('at-sk');
    try {
      await api('/api/aitools/settings', { method: 'PUT', json: { double_kws: dk.value, special_kws: sk.value } });
      kws.double_kws = dk.value; kws.special_kws = sk.value;
      toast('已保存为默认关键字');
    } catch (e) { toast('保存失败：' + e.message, true); }
  }

  async function loadOrders() {
    try {
      const kwv = $('at-kw') ? $('at-kw').value.trim() : '';
      const d = await api('/api/aitools/orders' + (kwv ? '?kw=' + encodeURIComponent(kwv) : ''));
      if (!active) return;
      orders = d.orders || [];
      if (selId && !orders.find(o => o.id === selId)) selId = null;
      const tbl = $('at-tbl');
      if (tbl) {
        tbl.querySelector('tbody').innerHTML = orderRows();
        tbl.querySelectorAll('tr[data-id]').forEach(tr => {
          tr.onclick = function () { selId = parseInt(tr.getAttribute('data-id'), 10); render(); };
        });
      }
    } catch (e) { toast('订单列表加载失败：' + e.message, true); }
  }

  async function doConvert(tool) {
    const sel = orders.find(o => o.id === selId);
    if (!sel) return;
    const busy = $('at-busy'), msg = $('at-msg');
    if (busy) busy.style.display = 'block';
    if (msg) msg.innerHTML = '';
    const bp = $('at-prod'), bq = $('at-quote');
    if (bp) bp.disabled = true;
    if (bq) bq.disabled = true;
    try {
      const dk = $('at-dk') ? $('at-dk').value.trim() : '';
      const sk = $('at-sk') ? $('at-sk').value.trim() : '';
      const d = await api('/api/aitools/convert', {
        method: 'POST',
        json: { order_id: sel.id, tool: tool, double_kws: dk, special_kws: sk },
      });
      if (msg) msg.innerHTML = '<p style="color:#0a7d32">✅ 已生成 <b>' + esc(d.file_name) + '</b>（' + d.rows + ' 板件，对账通过）　<a href="/api/files/' + d.file_id + '">⬇️ 点击下载</a></p>';
      toast('生成完成：' + d.file_name);
      await loadOrders();
      await loadProducts(sel.id);
    } catch (e) {
      const vl = (e.data && e.data.verify_lines || []);
      if (msg) msg.innerHTML = '<p style="color:#b3261e">❌ ' + esc(e.message) + '</p>' +
        (vl.length ? '<pre style="white-space:pre-wrap;font-size:12px;background:#fdf2f2;padding:8px;border-radius:6px">' + esc(vl.join('\n')) + '</pre>' : '');
      toast('生成失败', true);
    } finally {
      if (busy) busy.style.display = 'none';
      if (bp) bp.disabled = false;
      if (bq) bq.disabled = false;
    }
  }

  async function loadProducts(orderId) {
    const box = $('at-plist');
    if (!box) return;
    try {
      const d = await api('/api/aitools/orders/' + orderId + '/products');
      if (!d.products || !d.products.length) { box.innerHTML = '<span class="hint">还没有生成记录</span>'; return; }
      box.innerHTML = '<table class="tbl"><thead><tr><th>文件</th><th>大小</th><th>生成人</th><th>时间</th><th></th></tr></thead><tbody>' +
        d.products.map(f =>
          '<tr><td>' + esc(f.orig_name) + '</td><td>' + Math.round(f.size / 1024) + ' KB</td>' +
          '<td>' + esc(f.uploaded_by) + '</td><td>' + esc(f.uploaded_at) + '</td>' +
          '<td><a href="/api/files/' + f.id + '">⬇️ 下载</a></td></tr>'
        ).join('') + '</tbody></table>';
    } catch (e) { box.innerHTML = '<span class="hint">产物列表加载失败</span>'; }
  }

  function leave() { active = false; }

  window.AiToolsPage = { open: open, leave: leave };
})();
