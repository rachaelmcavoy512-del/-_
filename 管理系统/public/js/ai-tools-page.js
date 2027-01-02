/* ============================================================
 * AI 工具模块（M1-94 修正版）—— 双入口，办公室不丢老习惯
 *   ① 一句话查询：规则优先（零 Key），未命中才走 OpenAI 兼容接口（只读、限额）
 *   ② 直接选订单：一键生成/下载生产加工单、报价单、资料包（前端 JSZip）
 *   · 切页防护：atSeq 渲染序号 + leave() + await 后 DOM 判空
 * ============================================================ */
(function () {
  'use strict';
  let main = null, active = false, atSeq = 0;
  let orders = [], selId = null, kwTimer = null, curStatus = null, productsOpen = false;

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
    main = container; active = true; curStatus = null; productsOpen = false;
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
      '<div class="card"><b>📄 直接选订单（生成 / 下载报价单与生产加工单；文件可拖到订单行上传）</b>' +
      '<div class="toolbar"><input id="at-kw" placeholder="搜订单号/订单名/客户/设计师" style="width:260px">' +
      '<button class="btn primary" id="at-new-supp">＋ 新建补单</button>' +
      '<button class="btn" id="at-import-list">⬆ 导入清单建订单</button>' +
      '<label style="display:inline-flex;align-items:center;gap:4px;font-weight:normal;margin-left:6px">' +
      '<input type="checkbox" id="at-only-fq"> 仅看有终版报价</label>' +
      '<label style="display:inline-flex;align-items:center;gap:4px;font-weight:normal;margin-left:6px">' +
      '<input type="checkbox" id="at-only-hw"> 仅看有五金清单</label></div>' +
      '<div style="max-height:260px;overflow:auto"><table class="tbl" id="at-tbl"><thead><tr>' +
      '<th>订单号</th><th>订单名</th><th>客户</th><th>设计师</th><th>状态</th><th>原始清单</th><th>已生成</th>' +
      '<th>📝 终版报价</th><th>🔩 五金清单</th><th>上传</th>' +
      '</tr></thead><tbody>' + orderRows() + '</tbody></table></div></div>';
    const q = $('at-q'), ask = $('at-ask'), kw = $('at-kw');
    if (ask) ask.onclick = function () { doAsk(seq); };
    if (q) q.onkeydown = function (e) { if (e.key === 'Enter') doAsk(seq); };
    if (kw) kw.oninput = function () { clearTimeout(kwTimer); kwTimer = setTimeout(function () { loadOrders(seq); }, 350); };
    const onlyFq = $('at-only-fq'), onlyHw = $('at-only-hw');
    if (onlyFq) onlyFq.onchange = function () { loadOrders(seq); };
    if (onlyHw) onlyHw.onchange = function () { loadOrders(seq); };
    main.querySelectorAll('.at-chip').forEach(b => {
      b.onclick = function () { if (q) q.value = b.getAttribute('data-q'); doAsk(seq); };
    });
    bindRows(seq);
    bindTableDrop(seq);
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
    if (!orders.length) return '<tr><td colspan="10" class="hint">没有订单</td></tr>';
    return orders.map(o =>
      '<tr data-id="' + o.id + '" style="cursor:pointer' + (o.id === selId ? ';background:var(--accent-bg,#eef)"' : '"') + '>' +
      '<td>' + esc(o.order_no) + '</td><td>' + esc(o.address) + '</td><td>' + esc(o.customer) + '</td>' +
      '<td>' + esc(o.designer || '—') + '</td><td>' + esc(o.status) + '</td>' +
      '<td>' + (o.csv_n ? '✔ 有' : '— 无') + '</td><td>' + (o.prod_n || 0) + ' 份</td>' +
      '<td>' + (o.fq_n ? o.fq_n + ' 份' : '—') + '</td><td>' + (o.hw_n ? o.hw_n + ' 份' : '—') + '</td>' +
      '<td><button class="btn sm at-up" data-id="' + o.id + '">📎 上传</button></td></tr>'
    ).join('');
  }
  function bindRows(seq) {
    const tbl = $('at-tbl');
    if (tbl) tbl.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.onclick = function () { showOrder(parseInt(tr.getAttribute('data-id'), 10), seq); };
      const up = tr.querySelector('.at-up');
      if (up) up.onclick = function (e) { e.stopPropagation(); openManualDialog(parseInt(tr.getAttribute('data-id'), 10), seq); };
    });
  }
  /* 订单行拖放上传：一次多选，按文件名自动分流终版报价单 / 五金清单 */
  function bindTableDrop(seq) {
    const tbl = $('at-tbl');
    if (!tbl) return;
    tbl._atDrop = function (e) {
      const tr = e.target.closest && e.target.closest('tr[data-id]');
      if (tr) tr.style.background = 'var(--accent-bg,#eef)';
    };
    tbl._atLeave = function (e) {
      const tr = e.target.closest && e.target.closest('tr[data-id]');
      if (tr) tr.style.background = parseInt(tr.getAttribute('data-id'), 10) === selId ? 'var(--accent-bg,#eef)' : '';
    };
    tbl._atOver = function (e) { e.preventDefault(); };
    tbl._atDropFiles = function (e) {
      e.preventDefault();
      const tr = e.target.closest && e.target.closest('tr[data-id]');
      if (!tr || !e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      uploadManualFiles(parseInt(tr.getAttribute('data-id'), 10), e.dataTransfer.files, seq);
    };
    tbl.addEventListener('dragover', tbl._atOver);
    tbl.addEventListener('dragleave', tbl._atLeave);
    tbl.addEventListener('drop', tbl._atDropFiles);
  }
  function clearTableDrop() {
    const tbl = $('at-tbl');
    if (!tbl || !tbl._atDrop) return;
    tbl.removeEventListener('dragover', tbl._atOver);
    tbl.removeEventListener('dragleave', tbl._atLeave);
    tbl.removeEventListener('drop', tbl._atDropFiles);
    tbl._atDrop = null;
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
      const onlyFq = $('at-only-fq'), onlyHw = $('at-only-hw');
      if (onlyFq && onlyFq.checked) orders = orders.filter(o => (o.fq_n || 0) > 0);
      if (onlyHw && onlyHw.checked) orders = orders.filter(o => (o.hw_n || 0) > 0);
      if (selId && !orders.some(o => o.id === selId)) selId = null;
      const tb = $('at-tbl') && $('at-tbl').querySelector('tbody');
      if (tb) { tb.innerHTML = orderRows(); bindRows(seq); }
    } catch (e) { toast('订单列表加载失败：' + e.message, true); }
  }
  async function showOrder(id, seq) {
    const box = $('at-answer');
    if (!box) return;
    selId = id; highlight(); productsOpen = false;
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
      '<p>' + f(st.csv_src, '原始清单') +
      (st.csv_src ? ' <a class="btn sm" style="text-decoration:none;margin-left:2px" href="/api/files/' + st.csv_src.id + '">⬇️ 下载原始清单</a>' : '') +
      '　' + f(st.project, '排版' + (st.project ? ' v' + st.project.version : '')) +
      '　' + f(st.quote_file, '报价单') + '　' + f(st.prod_file, '生产加工单') + '</p>' +
      (st._partial ? '<p class="hint">⏳ 正在补全状态…</p>' : (st.issues.length ? '<p class="hint" style="color:#b26a00">⚠️ 待补：' + esc(st.issues.join('、')) + '</p>' : '')) +
      (st.csv_stale ? '<p class="hint" style="color:#b26a00">⚠️ 原始清单比报价单新，建议重新生成</p>' : '') +
      /* 财务 / 仓库专用醒目下载区：直达最新终版报价单与五金清单 */
      '<div style="margin:10px 0;padding:12px 14px;border:2px solid #2f6fed;border-radius:10px;background:#f0f6ff">' +
      '<b style="font-size:15px;color:#1a4ea8">🏦 财务 / 📦 仓库 · 终版文件下载</b>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:8px">' +
      (st.final_quote_file
        ? '<a class="btn primary" style="font-size:14px;padding:8px 14px;text-decoration:none;display:inline-block" href="/api/files/' + st.final_quote_file.id + '">💰 下载终版报价单（' + st.final_quote_n + ' 份·最新）</a>'
        : '<button class="btn" id="at-up-fq">💰 终版报价单：未上传（点此上传）</button>') +
      (st.hardware_file
        ? '<a class="btn primary" style="font-size:14px;padding:8px 14px;text-decoration:none;display:inline-block" href="/api/files/' + st.hardware_file.id + '">🔩 下载五金清单（' + st.hardware_n + ' 份·最新）</a>'
        : '<button class="btn" id="at-up-hw">🔩 五金清单：未上传（点此上传）</button>') +
      '<button class="btn sm" id="at-manual">📎 全部历史 / 上传</button>' +
      '</div></div>' +
      '<div class="toolbar">' +
      '<button id="at-prod" class="btn" ' + (st.csv_src ? '' : 'disabled') + '>🏭 ' + (st.prod_file ? '重新生成生产加工单' : '生成生产加工单') + '</button>' +
      '<button id="at-merge" class="btn" ' + (st.prod_file ? '' : 'disabled') + '>📊 生成合并生产单</button>' +
      '<button id="at-quote" class="btn" ' + (st.csv_src ? '' : 'disabled') + '>💰 ' + (st.quote_file ? '重新生成报价单' : '生成报价单') + '</button>' +
      '<button id="at-pack" class="btn primary" ' + (st.csv_src ? '' : 'disabled') + '>📦 一键打包下载</button>' +
      '</div><div id="at-busy" class="hint" style="display:none">⏳ 处理中…</div><div id="at-msg"></div>' +
      /* 产物历史默认收起，点标题展开/收起，界面更清爽 */
      '<div id="at-prod-list" style="margin-top:8px">' +
      '<div id="at-prod-head" style="cursor:pointer;display:flex;align-items:center;gap:6px;user-select:none">' +
      '<span id="at-prod-arrow">' + (productsOpen ? '▼' : '▶') + '</span><b>产物历史</b><span id="at-prod-cnt" class="hint"></span></div>' +
      '<div id="at-plist" style="display:' + (productsOpen ? 'block' : 'none') + ';margin-top:6px">加载中…</div></div>' +
      '</div>';
    const bp = $('at-prod'), bq = $('at-quote'), bk = $('at-pack'), bm = $('at-merge'), bman = $('at-manual');
    const bfq = $('at-up-fq'), bhw = $('at-up-hw'), ph = $('at-prod-head');
    if (ph) ph.onclick = function () {
      const list = $('at-plist'), arrow = $('at-prod-arrow');
      if (!list) return;
      productsOpen = list.style.display === 'none';
      list.style.display = productsOpen ? 'block' : 'none';
      if (arrow) arrow.textContent = productsOpen ? '▼' : '▶';
    };
    if (bp) bp.onclick = function () { doConvert('prod', seq); };
    if (bq) bq.onclick = function () { doConvert('quote', seq); };
    if (bk) bk.onclick = function () { doBundle(seq); };
    if (bm) bm.onclick = function () { doMerge(seq); };
    if (bman) bman.onclick = function () { openManualDialog(st.id, seq); };
    if (bfq) bfq.onclick = function () { openManualDialog(st.id, seq); };
    if (bhw) bhw.onclick = function () { openManualDialog(st.id, seq); };
    loadProducts(st.id, seq);
  }

  async function doConvert(tool, seq) {
    const st = curStatus;
    if (!st) return;
    setBusy(true);
    try {
      const d = await api('/api/aitools/convert', { method: 'POST', json: { order_id: st.id, tool: tool } });
      if (seq !== atSeq || !active || !$('at-msg')) return;
      $('at-msg').innerHTML = '<p style="color:#0a7d32">✅ 已生成 <b>' + esc(d.file_name) + '</b>（' + d.rows + ' 板件，对账通过），已在下方「产物历史」中列出</p>';
      toast('生成完成：' + d.file_name);
      productsOpen = true;   /* 刚生成完自动展开产物历史便于核对下载 */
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
      if (s.merged_file) items.push(s.merged_file);   /* M1-98 合并生产单一并打包 */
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

  /* 生成合并同类生产单（基于该订单已生成的生产加工单，面积/数量求和，守恒校验） */
  async function doMerge(seq) {
    const st = curStatus;
    if (!st) return;
    setBusy(true);
    try {
      const d = await api('/api/aitools/merge-prod', { method: 'POST', json: { order_id: st.id } });
      if (seq !== atSeq || !active || !$('at-msg')) return;
      $('at-msg').innerHTML = '<p style="color:#0a7d32">✅ 已生成 <b>' + esc(d.file_name) + '</b>（' +
        d.rows_before + ' 行 → ' + d.rows_after + ' 行，数量/面积守恒），已在下方「产物历史」中列出</p>';
      toast('合并生产单已生成：' + d.rows_before + '→' + d.rows_after + ' 行');
      productsOpen = true;
      await refreshStatus(st.order_no, seq);
    } catch (e) {
      if (seq !== atSeq || !active || !$('at-msg')) return;
      $('at-msg').innerHTML = '<p style="color:#b3261e">❌ ' + esc(e.message) + '</p>';
    } finally { setBusy(false); }
  }

  /* 文件名自动分流：报价 / 五金；认不出时让用户二选一 */
  function classifyFile(name) {
    const s = String(name || '').toLowerCase();
    if (/五金|hardware|wj/.test(s)) return 'hardware';
    if (/报价|quote|price|bj/.test(s)) return 'final_quote';
    return '';
  }
  async function uploadManualFiles(orderId, fileList, seq) {
    const files = Array.from(fileList || []).filter(f => /\.(xlsx|xls|csv)$/i.test(f.name));
    if (!files.length) { toast('仅支持 .xlsx / .xls / .csv 文件', true); return; }
    let okN = 0; const fails = [];
    for (const f of files) {
      let kind = classifyFile(f.name);
      if (!kind) {
        const ans = window.confirm('文件「' + f.name + '」无法自动判断类型：\n点「确定」= 终版报价单，点「取消」= 五金清单');
        kind = ans ? 'final_quote' : 'hardware';
      }
      try {
        const buf = await f.arrayBuffer();
        const r = await fetch('/api/aitools/orders/' + orderId + '/manual-files?name=' + encodeURIComponent(f.name) + '&kind=' + kind,
          { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
        okN++;
      } catch (e) { fails.push(f.name + '：' + e.message); }
    }
    if (seq !== atSeq || !active) return;
    toast(okN ? '已上传 ' + okN + ' 个文件（历史版本全部保留）' + (fails.length ? '；' + fails.length + ' 个失败' : '') : '上传失败：' + (fails[0] || '未知'), !!fails.length);
    await loadOrders(seq);
    if (curStatus && curStatus.id === orderId) await refreshStatus(curStatus.order_no, seq);
    const box = document.getElementById('at-manual-list');
    if (box) loadManualHistory(orderId);
  }
  async function loadManualHistory(orderId) {
    const box = document.getElementById('at-manual-list');
    if (!box) return;
    try {
      const d = await api('/api/aitools/orders/' + orderId + '/manual-files');
      const files = d.files || [];
      if (!files.length) { box.innerHTML = '<span class="hint">还没有上传过终版报价单或五金清单</span>'; return; }
      const label = k => k === 'final_quote' ? '📝 终版报价' : '🔩 五金清单';
      box.innerHTML = '<table class="tbl"><thead><tr><th>类型</th><th>文件</th><th>版本</th><th>大小</th><th>上传人</th><th>时间</th><th></th></tr></thead><tbody>' +
        files.map((f, i) => '<tr><td>' + label(f.kind) + '</td><td>' + esc(f.orig_name) + (i === 0 || files.find(x => x.kind === f.kind) === f ? ' <i class="tag">最新</i>' : '') +
          '</td><td>v' + f.version + '</td><td>' + Math.round(f.size / 1024) + ' KB</td><td>' + esc(f.uploaded_by) + '</td><td>' + esc(f.uploaded_at) +
          '</td><td><a href="/api/files/' + f.id + '">⬇️ 下载</a></td></tr>').join('') + '</tbody></table>';
    } catch (e) { box.innerHTML = '<span class="hint">历史加载失败</span>'; }
  }
  function openManualDialog(orderId, seq) {
    const old = document.getElementById('at-manual-mask');
    if (old) old.remove();
    const o = orders.find(x => x.id === orderId) || {};
    const mask = document.createElement('div');
    mask.id = 'at-manual-mask'; mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal" style="min-width:640px"><h3>📎 终版报价单 / 五金清单 · ' + esc(o.order_no || '') + '</h3>' +
      '<p class="hint">可一次多选或把多个文件拖进下面方框：文件名含「报价」自动归终版报价单，含「五金」自动归五金清单，认不出会问你一次。' +
      '每次上传都<b>新增版本、不覆盖旧记录</b>，历史版本全部可下载。</p>' +
      '<div id="at-manual-drop" style="border:2px dashed #b8c4d0;border-radius:10px;padding:18px;text-align:center;cursor:pointer;background:#f8fafc">' +
      '<b>⬆ 拖拽多个文件到这里</b><br><span class="hint">或点击选择（.xlsx / .xls / .csv，可多选）</span></div>' +
      '<input type="file" id="at-manual-file" accept=".xlsx,.xls,.csv" multiple style="display:none">' +
      '<div id="at-manual-list" style="max-height:280px;overflow:auto;margin-top:10px"><span class="hint">加载中…</span></div>' +
      '<div class="mfoot"><button class="btn" id="at-manual-close">关闭</button></div></div>';
    document.body.appendChild(mask);
    const drop = mask.querySelector('#at-manual-drop'), fi = mask.querySelector('#at-manual-file');
    mask.querySelector('#at-manual-close').onclick = () => mask.remove();
    drop.onclick = () => fi.click();
    fi.onchange = () => { uploadManualFiles(orderId, fi.files, seq); };
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.style.borderColor = '#2f6fed'; });
    drop.addEventListener('dragleave', () => { drop.style.borderColor = '#b8c4d0'; });
    drop.addEventListener('drop', e => { e.preventDefault(); drop.style.borderColor = '#b8c4d0'; uploadManualFiles(orderId, e.dataTransfer.files, seq); });
    loadManualHistory(orderId);
  }

  function setBusy(on) {
    const b = $('at-busy'), bp = $('at-prod'), bq = $('at-quote'), bk = $('at-pack'), bm = $('at-merge');
    if (b) b.style.display = on ? 'block' : 'none';
    [bp, bq, bk, bm].forEach(x => { if (x) x.disabled = !!on; });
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
      const cnt = $('at-prod-cnt');
      if (cnt) cnt.textContent = '（' + (d.products ? d.products.length : 0) + ' 份）';
      if (!d.products || !d.products.length) { $('at-plist').innerHTML = '<span class="hint">还没有生成记录</span>'; return; }
      $('at-plist').innerHTML = '<table class="tbl"><thead><tr><th>文件</th><th>大小</th><th>生成人</th><th>时间</th><th></th></tr></thead><tbody>' +
        d.products.map(f =>
          '<tr><td>' + esc(f.orig_name) + '</td><td>' + Math.round(f.size / 1024) + ' KB</td>' +
          '<td>' + esc(f.uploaded_by) + '</td><td>' + esc(f.uploaded_at) + '</td>' +
          '<td><a href="/api/files/' + f.id + '">⬇️ 下载</a></td></tr>'
        ).join('') + '</tbody></table>';
    } catch (e) { if ($('at-plist')) $('at-plist').innerHTML = '<span class="hint">产物列表加载失败</span>'; }
  }

  function leave() {
    atSeq++; active = false; curStatus = null; orders = []; selId = null;
    clearTableDrop();
    const m = document.getElementById('at-manual-mask');
    if (m) m.remove();
  }
  window.AiToolsPage = { open: open, leave: leave };
})();
