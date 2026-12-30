/* ============================================================
 * AI 工具模块（M1-94 修正版）—— 双入口，办公室不丢老习惯
 *   ① 一句话查询：规则优先（零 Key），未命中才走 OpenAI 兼容接口（只读、限额）
 *   ② 直接选订单：一键生成/下载生产加工单、报价单、资料包（前端 JSZip）
 *   · 切页防护：atSeq 渲染序号 + leave() + await 后 DOM 判空
 * ============================================================ */
(function () {
  'use strict';
  let main = null, active = false, atSeq = 0;
  let orders = [], selId = null, kwTimer = null, curStatus = null;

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

  async function open(container) {
    main = container; active = true; curStatus = null;
    const seq = ++atSeq;
    main.innerHTML =
      '<h2>🤖 AI 工具</h2>' +
      '<p class="page-sub">可直接选订单生成/下载报价单与生产加工单，也可输入订单号或一句话查状态。规则能查到的不消耗 AI 额度。</p>' +
      '<div class="card">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<input id="at-q" placeholder="例如：26-11471 状态怎么样、哪些订单缺报价单" style="flex:1;min-width:240px">' +
      '<button id="at-ask" class="btn primary">🔍 查询</button></div>' +
      '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">' +
      '<button class="btn at-chip" data-q="哪些订单缺报价单">缺报价单</button>' +
      '<button class="btn at-chip" data-q="哪些订单尚未下发车间">未下发</button>' +
      '<button class="btn at-chip" data-q="哪些订单资料不齐套">资料不齐</button>' +
      '</div></div>' +
      '<div id="at-answer"></div>' +
      '<div class="card"><b>📄 直接选订单（生成 / 下载报价单与生产加工单）</b>' +
      '<div class="toolbar"><input id="at-kw" placeholder="搜订单号/订单名/客户/设计师" style="width:260px">' +
      '<button class="btn primary" id="at-new-supp">＋ 新建补单</button>' +
      '<button class="btn" id="at-import-list">⬆ 导入清单建订单</button></div>' +
      '<div style="max-height:260px;overflow:auto"><table class="tbl" id="at-tbl"><thead><tr>' +
      '<th>订单号</th><th>订单名</th><th>客户</th><th>设计师</th><th>状态</th><th>原始清单</th><th>已生成</th>' +
      '</tr></thead><tbody>' + orderRows() + '</tbody></table></div></div>';
    const q = $('at-q'), ask = $('at-ask'), kw = $('at-kw');
    if (ask) ask.onclick = function () { doAsk(seq); };
    if (q) q.onkeydown = function (e) { if (e.key === 'Enter') doAsk(seq); };
    if (kw) kw.oninput = function () { clearTimeout(kwTimer); kwTimer = setTimeout(function () { loadOrders(seq); }, 350); };
    main.querySelectorAll('.at-chip').forEach(b => {
      b.onclick = function () { if (q) q.value = b.getAttribute('data-q'); doAsk(seq); };
    });
    bindRows(seq);
    const dNew = $('at-new-supp'), dImp = $('at-import-list');
    if (dNew) dNew.onclick = function () { openCreateDialog('order', seq); };
    if (dImp) dImp.onclick = function () { openCreateDialog('importList', seq); };
    loadOrders(seq);
  }

  /* M1-95：复用「📋 订单管理」原封不动的两个建单弹窗，建完自动选中新订单直接导出 */
  function openCreateDialog(kind, seq) {
    const D = window.FmsOrderDialogs;
    if (!D || !D[kind]) { toast('建单组件未加载，请刷新页面', true); return; }
    D[kind](function (created) {
      if (seq !== atSeq || !active) return;
      const first = Array.isArray(created) ? created[0] : created;
      loadOrders(seq).then(() => {
        if (seq !== atSeq || !active) return;
        if (first && first.id) { selId = first.id; showOrder(first.id, seq); }
      });
    });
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
  function bindRows(seq) {
    const tbl = $('at-tbl');
    if (tbl) tbl.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.onclick = function () { showOrder(parseInt(tr.getAttribute('data-id'), 10), seq); };
    });
  }
  function highlight() {
    const tbl = $('at-tbl');
    if (tbl) tbl.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.style.background = parseInt(tr.getAttribute('data-id'), 10) === selId ? 'var(--accent-bg,#eef)' : '';
    });
  }
  async function loadOrders(seq) {
    try {
      const kwv = $('at-kw') ? $('at-kw').value.trim() : '';
      const d = await api('/api/aitools/orders' + (kwv ? '?kw=' + encodeURIComponent(kwv) : ''));
      if (seq !== atSeq || !active) return;
      orders = d.orders || [];
      const tb = $('at-tbl') && $('at-tbl').querySelector('tbody');
      if (tb) { tb.innerHTML = orderRows(); bindRows(seq); }
    } catch (e) { toast('订单列表加载失败：' + e.message, true); }
  }
  async function showOrder(id, seq) {
    const box = $('at-answer');
    if (!box) return;
    selId = id; highlight();
    /* 先用列表已有数据秒出生成/下载按钮，再后台补全完整状态，办公室点击零等待 */
    const o = orders.find(x => x.id === id);
    if (o) {
      curStatus = {
        id: o.id, order_no: o.order_no, address: o.address, customer: o.customer,
        designer: o.designer || '', status: o.status, due_date: '', due_locked: false,
        bundles: 0, csv_src: o.csv_n ? { id: 0, orig_name: '' } : null,
        project: null, quote_file: null, prod_file: null, issues: [], csv_stale: false, _partial: true,
      };
      renderStatus(curStatus, 'select', seq);
    }
    try {
      const d = await api('/api/aitools/orders/' + id + '/status');
      if (seq !== atSeq || !active || !$('at-answer')) return;
      if (d && d.status) { curStatus = d.status; renderStatus(d.status, 'select', seq); }
    } catch (e) {
      if (seq !== atSeq || !active || !$('at-answer')) return;
      if (!o) box.innerHTML = '<div class="card" style="color:#b3261e">❌ ' + esc(e.message) + '</div>';
    }
  }

  async function doAsk(seq) {
    const q = $('at-q'), box = $('at-answer');
    if (!q || !box) return;
    const text = q.value.trim();
    if (!text) { toast('请输入订单号或要查的问题', true); return; }
    box.innerHTML = '<div class="card hint">⏳ 查询中…</div>';
    try {
      const d = await api('/api/aitools/ask', { method: 'POST', json: { q: text } });
      if (seq !== atSeq || !active || !$('at-answer')) return;
      if (d.status) {
        selId = d.status.id; curStatus = d.status; highlight();
        renderStatus(d.status, d.source, seq);
      } else {
        curStatus = null;
        const tag = d.source === 'ai' ? '<i class="tag">AI 接口</i>' :
          (d.source === 'rule' ? '<i class="tag">规则查询 · 免费</i>' : '<i class="tag">提示</i>');
        box.innerHTML = '<div class="card"><b>🤖 查询结果</b> ' + tag +
          '<pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0 0">' + esc(d.answer || '') + '</pre></div>';
      }
    } catch (e) {
      if (seq !== atSeq || !active || !$('at-answer')) return;
      box.innerHTML = '<div class="card" style="color:#b3261e">❌ ' + esc(e.message) + '</div>';
    }
  }

  function renderStatus(st, source, seq) {
    const box = $('at-answer');
    if (!box) return;
    const f = (ok, label) => (ok ? '✅ ' : '❌ ') + label;
    const tag = source === 'ai' ? '<i class="tag">AI 接口</i>' :
      (source === 'select' ? '' : ' <i class="tag">规则查询 · 免费</i>');
    box.innerHTML =
      '<div class="card"><b>' + esc(st.order_no) + '</b> · ' + esc(st.address || st.customer || '无地址') +
      ' <i class="tag">' + esc(st.status) + '</i>' + tag +
      '<p class="hint">客户：' + esc(st.customer || '—') + '　设计师：' + esc(st.designer || '—') +
      '　交期：' + esc(st.due_date || '未设') + (st.due_date ? (st.due_locked ? '（已锁）' : '（未锁）') : '') +
      '　打包：' + st.bundles + ' 捆</p>' +
      '<p>' + f(st.csv_src, '原始清单') + '　' + f(st.project, '排版' + (st.project ? ' v' + st.project.version : '')) +
      '　' + f(st.quote_file, '报价单' + (st.quote_file ? ' <a href="/api/files/' + st.quote_file.id + '">⬇️ 下载</a>' : '')) +
      '　' + f(st.prod_file, '生产加工单' + (st.prod_file ? ' <a href="/api/files/' + st.prod_file.id + '">⬇️ 下载</a>' : '')) + '</p>' +
      (st._partial ? '<p class="hint">⏳ 正在补全状态与下载链接…</p>' : (st.issues.length ? '<p class="hint" style="color:#b26a00">⚠️ 待补：' + esc(st.issues.join('、')) + '</p>' : '')) +
      (st.csv_stale ? '<p class="hint" style="color:#b26a00">⚠️ 原始清单比报价单新，建议重新生成</p>' : '') +
      '<div class="toolbar">' +
      '<button id="at-prod" class="btn" ' + (st.csv_src ? '' : 'disabled') + '>🏭 ' + (st.prod_file ? '重新生成生产加工单' : '生成生产加工单') + '</button>' +
      '<button id="at-quote" class="btn" ' + (st.csv_src ? '' : 'disabled') + '>💰 ' + (st.quote_file ? '重新生成报价单' : '生成报价单') + '</button>' +
      '<button id="at-pack" class="btn primary" ' + (st.csv_src ? '' : 'disabled') + '>📦 一键打包下载</button>' +
      '</div><div id="at-busy" class="hint" style="display:none">⏳ 处理中…</div><div id="at-msg"></div>' +
      '<div id="at-prod-list"><b>产物历史</b><div id="at-plist" class="hint">加载中…</div></div>' +
      '</div>';
    const bp = $('at-prod'), bq = $('at-quote'), bk = $('at-pack');
    if (bp) bp.onclick = function () { doConvert('prod', seq); };
    if (bq) bq.onclick = function () { doConvert('quote', seq); };
    if (bk) bk.onclick = function () { doBundle(seq); };
    loadProducts(st.id, seq);
  }

  async function doConvert(tool, seq) {
    const st = curStatus;
    if (!st) return;
    setBusy(true);
    try {
      const d = await api('/api/aitools/convert', { method: 'POST', json: { order_id: st.id, tool: tool } });
      if (seq !== atSeq || !active || !$('at-msg')) return;
      $('at-msg').innerHTML = '<p style="color:#0a7d32">✅ 已生成 <b>' + esc(d.file_name) + '</b>（' + d.rows + ' 板件，对账通过）　<a href="/api/files/' + d.file_id + '">⬇️ 下载</a></p>';
      toast('生成完成：' + d.file_name);
      await refreshStatus(st.order_no, seq);
    } catch (e) {
      if (seq !== atSeq || !active || !$('at-msg')) return;
      const vl = (e.data && e.data.verify_lines || []);
      $('at-msg').innerHTML = '<p style="color:#b3261e">❌ ' + esc(e.message) + '</p>' +
        (vl.length ? '<pre style="white-space:pre-wrap;font-size:12px;background:#fdf2f2;padding:8px;border-radius:6px">' + esc(vl.join('\n')) + '</pre>' : '');
    } finally { setBusy(false); }
  }

  /* 一键打包：缺哪种先生成哪种，再用 JSZip 打包生产单+报价单+原始清单 */
  async function doBundle(seq) {
    const st = curStatus;
    if (!st) return;
    setBusy(true);
    try {
      let s = st;
      if (!s.prod_file) {
        await api('/api/aitools/convert', { method: 'POST', json: { order_id: s.id, tool: 'prod' } });
        if (seq !== atSeq || !active) return;
      }
      if (!s.quote_file) {
        await api('/api/aitools/convert', { method: 'POST', json: { order_id: s.id, tool: 'quote' } });
        if (seq !== atSeq || !active) return;
      }
      s = (await api('/api/aitools/orders/' + s.id + '/status')).status;
      if (seq !== atSeq || !active) return;
      const items = [];
      if (s.prod_file) items.push(s.prod_file);
      if (s.quote_file) items.push(s.quote_file);
      if (s.csv_src) items.push(s.csv_src);
      if (!items.length) throw new Error('没有可打包的文件');
      if (!window.JSZip) throw new Error('打包组件未加载，请刷新页面');
      const zip = new window.JSZip();
      for (const it of items) {
        const r = await fetch('/api/files/' + it.id);
        if (!r.ok) throw new Error('读取文件失败：' + it.orig_name);
        zip.file(it.orig_name.replace(/[\\/:*?"<>|]/g, '_'), await r.arrayBuffer());
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const safe = String(s.order_no || '订单').replace(/[\\/:*?"<>|]/g, '_');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = safe + '_资料包.zip';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast('资料包已开始下载（' + items.length + ' 个文件）');
      await refreshStatus(s.order_no, seq);
    } catch (e) {
      if (seq !== atSeq || !active || !$('at-msg')) return;
      $('at-msg').innerHTML = '<p style="color:#b3261e">❌ 打包失败：' + esc(e.message) + '</p>';
    } finally { setBusy(false); }
  }

  function setBusy(on) {
    const b = $('at-busy'), bp = $('at-prod'), bq = $('at-quote'), bk = $('at-pack');
    if (b) b.style.display = on ? 'block' : 'none';
    [bp, bq, bk].forEach(x => { if (x) x.disabled = !!on; });
  }

  async function refreshStatus(orderNo, seq) {
    const d = await api('/api/aitools/order-status?kw=' + encodeURIComponent(orderNo));
    if (seq !== atSeq || !active) return;
    const hit = (d.orders || []).find(x => x.order_no === orderNo) || (d.orders || [])[0];
    if (hit) { curStatus = hit; renderStatus(hit, 'select', seq); }
    loadOrders(seq);
  }

  async function loadProducts(orderId, seq) {
    const box = $('at-plist');
    if (!box || !orderId) return;
    try {
      const d = await api('/api/aitools/orders/' + orderId + '/products');
      if (seq !== atSeq || !active || !$('at-plist')) return;
      if (!d.products || !d.products.length) { $('at-plist').innerHTML = '<span class="hint">还没有生成记录</span>'; return; }
      $('at-plist').innerHTML = '<table class="tbl"><thead><tr><th>文件</th><th>大小</th><th>生成人</th><th>时间</th><th></th></tr></thead><tbody>' +
        d.products.map(f =>
          '<tr><td>' + esc(f.orig_name) + '</td><td>' + Math.round(f.size / 1024) + ' KB</td>' +
          '<td>' + esc(f.uploaded_by) + '</td><td>' + esc(f.uploaded_at) + '</td>' +
          '<td><a href="/api/files/' + f.id + '">⬇️ 下载</a></td></tr>'
        ).join('') + '</tbody></table>';
    } catch (e) { if ($('at-plist')) $('at-plist').innerHTML = '<span class="hint">产物列表加载失败</span>'; }
  }

  function leave() { atSeq++; active = false; curStatus = null; orders = []; selId = null; }
  window.AiToolsPage = { open: open, leave: leave };
})();
