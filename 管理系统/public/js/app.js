/* 工厂管理系统 前端（零依赖 vanilla JS，与排版工具同风格） */
'use strict';
(function () {
  const app = document.getElementById('app');
  let me = null;            // 当前登录用户 {id,username,role,modules,...}
  let page = { name: 'orders', orderId: null };

  /* ---------------- API 封装 ---------------- */
  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.json != null) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    if (opts.raw != null) { init.headers['Content-Type'] = 'application/octet-stream'; init.body = opts.raw; }
    const r = await fetch(path, init);
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) { const err = new Error(data.error || ('HTTP ' + r.status)); err.status = r.status; throw err; }
    return data;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toast(msg, bad) {
    let t = document.getElementById('fms-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fms-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 3200);
  }
  function fmtTime(s) { return (s || '').replace('T', ' ').slice(0, 16); }
  /* M1-13 开料进度单元格（排版选单列表 + 订单详情共用）：cut_stats 由服务端保存排版项目时算好存库 */
  function cutCell(o) {
    let cs = null;
    try { cs = o && o.cut_stats ? JSON.parse(o.cut_stats) : null; } catch (e) { }
    if (!cs || !cs.total) return '<span class="hint">—</span>';
    const per = (cs.groups || []).map(g =>
      esc((g.thk ? g.thk + 'mm' : '') + '|' + (g.mat ? g.mat : '未指定')) + ' ' + g.cut + '/' + g.total).join('　');
    return '<b style="color:' + (cs.cut >= cs.total ? '#389e0d' : cs.cut > 0 ? '#d48806' : '#999') + '">已开 ' + cs.cut + '/' + cs.total + ' 张</b>' +
      '<div class="hint" style="font-size:11px;margin-top:2px">剩 ' + (cs.total - cs.cut) + ' 张未开<br>' + per + '</div>';
  }

  /* ---------------- M1-24 材质×去向面积统计（方案A：导入时前端算好存 orders.area_stats，详情页可一键重算） ---------------- */
  function parseAreaStats(o) {
    try {
      const s = o && o.area_stats ? JSON.parse(o.area_stats) : null;
      if (s && s.total && typeof s.total.area === 'number') return s;
    } catch (e) { }
    return null;
  }
  /* 订单列表「总面积」单元格 */
  function areaCell(o) {
    const s = parseAreaStats(o);
    if (!s) return '<span class="hint">—</span>';
    return '<b>' + Number(s.total.area).toFixed(2) + ' ㎡</b><div class="hint" style="font-size:11px;margin-top:2px">' + s.total.n + ' 块</div>';
  }
  /* 详情页统计表（开料去向 × 材质，样式与清单转换页统计表一致） */
  function areaStatsTableHtml(s) {
    if (!s || !s.routes || !s.routes.length) return '<p class="hint">暂无统计数据 — 导入「清单转换」处理过的订单会自动生成；也可点右上角「🔄 一键重算」按当前清单现算。</p>';
    const mats = s.mats || ['免漆', '混油', '木皮', '其它'];
    const cell = x => x ? (x.n + ' 块 · ' + Number(x.area).toFixed(2) + ' ㎡') : '<span class="hint">—</span>';
    let totN = 0, totA = 0;
    const rowsHtml = s.routes.map(rt => {
      totN += rt.n; totA += Number(rt.area);
      return '<tr><td><b>' + esc(rt.route) + '</b></td>' + mats.map(m => '<td>' + cell(rt.mats[m]) + '</td>').join('') +
        '<td><b>' + rt.n + ' 块 · ' + Number(rt.area).toFixed(2) + ' ㎡</b></td></tr>';
    }).join('');
    return '<table class="tbl" style="font-size:12px"><thead><tr><th style="text-align:left">开料去向</th>' +
      mats.map(m => '<th>' + m + '</th>').join('') + '<th>合计</th></tr></thead><tbody>' + rowsHtml +
      '<tr style="background:#f5f8ff"><td><b>合计</b></td>' + mats.map(m => {
        let n = 0, a = 0;
        s.routes.forEach(rt => { if (rt.mats[m]) { n += rt.mats[m].n; a += Number(rt.mats[m].area); } });
        return '<td><b>' + (n ? n + ' 块 · ' + a.toFixed(2) + ' ㎡' : '<span class="hint">—</span>') + '</b></td>';
      }).join('') + '<td><b>' + totN + ' 块 · ' + totA.toFixed(2) + ' ㎡</b></td></tr></tbody></table>';
  }
  async function postAreaStats(oid, stats) {
    return api('/api/orders/' + oid + '/area-stats', { method: 'POST', json: { stats: stats } });
  }

  /* ---------------- 启动：检测登录态 ---------------- */
  async function boot() {
    try {
      const d = await api('/api/me');
      me = d.user;
      renderShell();
    } catch (e) {
      renderLogin();
    }
  }

  /* ---------------- 登录页 ---------------- */
  function renderLogin() {
    app.innerHTML =
      '<div class="login-wrap"><div class="login-card">' +
      '<h1>板到成功</h1><p class="sub">油漆免漆双工艺 · 电子锯雕刻机双设备<br>定制家具工厂管理系统就找板到成功</p>' +
      '<label>账号</label><input id="lg-user" autocomplete="username" autofocus>' +
      '<label>密码</label><input id="lg-pass" type="password" autocomplete="current-password">' +
      '<button id="lg-btn" class="btn primary">登 录</button>' +
      '<p class="err" id="lg-err"></p>' +
      '<p class="hint">首次使用请找管理员开通账号</p>' +
      '</div></div>';
    const doLogin = async () => {
      const btn = document.getElementById('lg-btn');
      btn.disabled = true; btn.textContent = '登录中…';
      try {
        const d = await api('/api/login', { method: 'POST', json: { username: document.getElementById('lg-user').value.trim(), password: document.getElementById('lg-pass').value } });
        me = d.user;
        renderShell();
      } catch (e) {
        document.getElementById('lg-err').textContent = e.message;
      }
      btn.disabled = false; btn.textContent = '登 录';
    };
    document.getElementById('lg-btn').onclick = doLogin;
    document.getElementById('lg-pass').onkeydown = e => { if (e.key === 'Enter') doLogin(); };
    document.getElementById('lg-user').onkeydown = e => { if (e.key === 'Enter') document.getElementById('lg-pass').focus(); };
  }

  /* ---------------- 强制改密页 ---------------- */
  function renderMustChange() {
    app.innerHTML =
      '<div class="login-wrap"><div class="login-card">' +
      '<h1>修改初始密码</h1><p class="sub">为了账号安全，请先设置新密码</p>' +
      '<label>原密码</label><input id="pw-old" type="password">' +
      '<label>新密码（至少6位）</label><input id="pw-new" type="password">' +
      '<label>再输一遍新密码</label><input id="pw-new2" type="password">' +
      '<button id="pw-btn" class="btn primary">保存并进入系统</button>' +
      '<p class="err" id="pw-err"></p>' +
      '<a class="link" id="pw-logout">退出登录</a>' +
      '</div></div>';
    document.getElementById('pw-logout').onclick = doLogout;
    document.getElementById('pw-btn').onclick = async () => {
      const n1 = document.getElementById('pw-new').value, n2 = document.getElementById('pw-new2').value;
      if (n1 !== n2) { document.getElementById('pw-err').textContent = '两次新密码不一致'; return; }
      try {
        await api('/api/me/password', { method: 'POST', json: { old: document.getElementById('pw-old').value, new: n1 } });
        me.must_change = false;
        renderShell();
        toast('密码已修改');
      } catch (e) { document.getElementById('pw-err').textContent = e.message; }
    };
  }

  /* ---------------- 主壳：侧栏菜单 + 内容区 ---------------- */
  /* 菜单不再硬编码：业务模块从 /api/me 的 catalog（后端模块目录）动态渲染，见 renderShell */
  function renderShell() {
    if (me.must_change) return renderMustChange();
    /* 菜单 = 模块目录（后端下发，新模块自动出现）按本账号可见模块过滤 + 固定项 */
    const mods = me.modules || [];
    const biz = (me.catalog || []).filter(m => mods.includes(m.key));
    const fixed = [
      { key: 'users', icon: '👥', label: '账号管理', need: 'admin' },
      { key: 'audit', icon: '📝', label: '操作日志', need: 'admin' },
      { key: 'about', icon: 'ℹ️', label: '关于系统' },
    ];
    const items = biz.concat(fixed).filter(m => (m.need ? me.role === m.need : true));
    app.innerHTML =
      '<div class="layout">' +
      '<aside class="side"><div class="logo"><b>板到成功</b><div class="sub">定制家具工厂管理系统</div></div>' +
      '<div class="who"><b>' + esc(me.display_name) + '</b><span>' + esc(me.roleName) + '</span><a id="out">退出</a></div>' +
      '<nav>' + items.map(m =>
        '<a class="mi" data-page="' + m.key + '">' + m.icon + ' ' + m.label + (m.phase ? ' <i class="tag">Phase' + m.phase + '</i>' : '') + '</a>'
      ).join('') + '</nav>' +
      '<div class="ver" id="side-ver">前端 ' + esc(window.FMS_FE_VERSION || '') + '</div></aside>' +
      '<main id="main" class="main"></main>' +
      '</div>';
    fetch('/api/health').then(r => r.json()).then(h => {
      const el = document.getElementById('side-ver');
      if (el && h.version) el.textContent = h.version + ' · 前端 ' + (window.FMS_FE_VERSION || '');
    }).catch(() => { });
    document.getElementById('out').onclick = doLogout;
    app.querySelectorAll('.mi').forEach(a => {
      a.onclick = () => showPage(a.getAttribute('data-page'));
    });
    showPage(page.name);
  }
  async function doLogout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { }
    me = null;
    renderLogin();
  }
  function showPage(name, arg) {
    if (window.NestingPage) NestingPage.leave();   // 切页时补交排版项目的待存改动
    if (name === 'nesting') page = { name, orderId: arg || null };
    else page = { name, orderId: arg || (page.orderId || null) };
    app.querySelectorAll('.mi').forEach(a => a.classList.toggle('on', a.getAttribute('data-page') === name));
    const main = document.getElementById('main');
    if (name === 'orders') renderOrders(main);
    else if (name === 'orderDetail') renderOrderDetail(main, page.orderId);
    else if (name === 'users') renderUsers(main);
    else if (name === 'audit') renderAudit(main);
    else if (name === 'remnants') renderRemnants(main);
    else if (name === 'convert') { if (window.ConvertPage) ConvertPage.open(main, me); else main.innerHTML = '<h2>📄 清单转换</h2><div class="card">模块加载失败（缺少 convert-page.js）</div>'; }
    else if (name === 'about') renderAbout(main);
    else if (name === 'nesting') {
      if (page.orderId && window.NestingPage) NestingPage.open(main, page.orderId);
      else renderNestingPicker(main);
    }
    else if (name === 'packing') {
      if (window.PackingPage) PackingPage.enter(main);
      else main.innerHTML = '<h2>📦 分拣打包</h2><div class="card">模块加载失败（缺少 packing-page.js）</div>';
    }
    else if (name === 'quote') {
      if (window.AiToolsPage) AiToolsPage.open(main, me);
      else main.innerHTML = '<h2>🤖 AI 工具</h2><div class="card">模块加载失败（缺少 ai-tools-page.js）</div>';
    }
    else main.innerHTML = '<h2>建设中</h2><div class="card">该模块按 PRD 排期在后续 Phase 交付。</div>';
  }

  /* 排版入口：选订单进入排版（订单号/订单名/客户搜索 + 分页 + 每页条数 + 列宽拖拽自动保存） */
  const NS_COLW_KEY = 'fms_ns_colw', NS_SIZE_KEY = 'fms_ns_pagesize';
  function nsSavedColw() { try { return JSON.parse(localStorage.getItem(NS_COLW_KEY) || '{}') || {}; } catch (e) { return {}; } }
  async function renderNestingPicker(main) {
    main.innerHTML = '<h2>🔨 开料排版</h2>' +
      '<div class="card"><p class="hint">选择一个订单进入排版。项目保存在服务端：任何电脑打开同一订单，都能接着上次的进度排。勾选「已开料」后这里会显示各材质大板的开料进度。</p></div>' +
      '<div class="card"><div class="toolbar">' +
      '<input id="ns-kw" placeholder="搜订单号/订单名/客户" style="width:240px">' +
      '<button class="btn" id="ns-refresh">🔍 查询</button>' +
      '<span class="hint">列宽在表头右缘拖拽调整，自动保存</span>' +
      '</div>' +
      '<table class="tbl" id="ns-tbl"><thead><tr>' +
      '<th data-k="no">订单号</th><th data-k="oname">订单名</th><th data-k="src">来源</th><th data-k="cust">客户</th><th data-k="st">状态</th><th data-k="cut">开料进度</th><th data-k="proj">排版项目</th><th data-k="ops">操作</th>' +
      '</tr></thead><tbody><tr><td colspan="8">加载中…</td></tr></tbody></table>' +
      '<div class="toolbar" id="ns-pager" style="border-top:1px solid #f0f0f0;padding-top:8px"></div></div>';

    let orders = [], page = 1, size = parseInt(localStorage.getItem(NS_SIZE_KEY) || '20', 10) || 20;
    if (![10, 20, 50, 100].includes(size)) size = 20;

    /* 列宽：有保存过就按保存的宽度锁定布局；表头右缘拖拽可调，松手自动保存 */
    function applyColWidths() {
      const saved = nsSavedColw();
      const tbl = document.getElementById('ns-tbl');
      const keys = Array.prototype.map.call(tbl.querySelectorAll('thead th'), th => th.getAttribute('data-k'));
      const has = keys.some(k => saved[k]);
      if (has) {
        let cg = tbl.querySelector('colgroup');
        if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
        cg.innerHTML = keys.map(k => '<col style="width:' + (saved[k] ? saved[k] + 'px' : 'auto') + '">').join('');
        tbl.style.tableLayout = 'fixed';
      }
      tbl.querySelectorAll('thead th').forEach(th => {
        const key = th.getAttribute('data-k');
        const grip = document.createElement('div');
        grip.className = 'col-grip'; grip.title = '拖动调整列宽（自动保存）';
        th.style.position = 'relative'; th.appendChild(grip);
        grip.addEventListener('mousedown', function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          const ths = Array.prototype.slice.call(tbl.querySelectorAll('thead th'));
          const idx = ths.indexOf(th);
          const startWidths = ths.map(t => t.getBoundingClientRect().width);
          let cg = tbl.querySelector('colgroup');
          if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
          cg.innerHTML = startWidths.map(w => '<col style="width:' + w + 'px">').join('');
          tbl.style.tableLayout = 'fixed';
          const startX = ev.clientX, startW = startWidths[idx];
          function move(e2) { const w = Math.max(40, startW + (e2.clientX - startX)); cg.children[idx].style.width = w + 'px'; }
          function up() {
            document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
            const w = nsSavedColw();
            keys.forEach((k, i) => { w[k] = Math.round(parseFloat(cg.children[i].style.width) || startWidths[i]); });
            try { localStorage.setItem(NS_COLW_KEY, JSON.stringify(w)); } catch (e) { }
            toast('列宽已保存');
          }
          document.addEventListener('mousemove', move);
          document.addEventListener('mouseup', up);
        });
      });
    }

    function orderNameOf(o) { return (o.order_name_src && o.order_name_src.trim()) || o.address || ''; }
    function filtered() {
      const kw = document.getElementById('ns-kw').value.trim().toLowerCase();
      if (!kw) return orders;
      return orders.filter(o =>
        (o.order_no || '').toLowerCase().includes(kw) ||
        orderNameOf(o).toLowerCase().includes(kw) ||
        (o.customer || '').toLowerCase().includes(kw));
    }

    function renderPage() {
      const rows = filtered();
      const pages = Math.max(1, Math.ceil(rows.length / size));
      if (page > pages) page = pages;
      const slice = rows.slice((page - 1) * size, page * size);
      const tb = document.querySelector('#ns-tbl tbody');
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">' + (orders.length ? '没有匹配的订单 — 换个关键词试试' : '没有订单 — 先到「订单管理」导入清单或建补单') + '</td></tr>'; }
      else tb.innerHTML = slice.map(o =>
        '<tr data-id="' + o.id + '">' +
        '<td><b>' + esc(o.order_no) + '</b></td>' +
        '<td>' + (orderNameOf(o) ? esc(orderNameOf(o)) : '<span class="hint">—</span>') + '</td>' +
        '<td>' + (o.source === 'manual' ? '<span class="tag orange">补单</span>' : '<span class="tag blue">导入</span>') + '</td>' +
        '<td>' + esc(o.customer) + '</td>' +
        '<td><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
        '<td class="ns-cut">' + cutCell(o) + '</td>' +
        '<td class="ns-proj">…</td>' +
        '<td class="ns-ops"><a class="lnk" data-act="nest">🔨 进入排版</a> <a class="lnk" data-act="detail">详情</a></td></tr>'
      ).join('');
      /* 逐单查排版项目版本（只查当前页可见的行） */
      slice.forEach(o => {
        api('/api/orders/' + o.id + '/project').then(p => {
          const cell = tb.querySelector('tr[data-id="' + o.id + '"] .ns-proj');
          if (cell) cell.innerHTML = p.project && p.project.version
            ? '<span class="tag blue">云端 v' + p.project.version + '</span>'
            : '<span class="hint">未排版</span>';
        }).catch(e => { /* 略 */ });
      });
      tb.querySelectorAll('a[data-act=nest]').forEach(a => {
        a.onclick = () => showPage('nesting', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
      tb.querySelectorAll('a[data-act=detail]').forEach(a => {
        a.onclick = () => showPage('orderDetail', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
      /* 分页条 */
      const pg = document.getElementById('ns-pager');
      if (!orders.length) { pg.innerHTML = ''; return; }
      pg.innerHTML =
        '<button class="btn sm" id="ns-prev"' + (page <= 1 ? ' disabled' : '') + '>⬅ 上一页</button>' +
        '<span>第 ' + page + ' / ' + pages + ' 页 · 共 ' + rows.length + ' 单</span>' +
        '<button class="btn sm" id="ns-next"' + (page >= pages ? ' disabled' : '') + '>下一页 ➡</button>' +
        '<span style="flex:1"></span>' +
        '<label>每页 <select id="ns-size">' + [10, 20, 50, 100].map(n => '<option' + (n === size ? ' selected' : '') + '>' + n + '</option>').join('') + '</select> 单</label>';
      document.getElementById('ns-prev').onclick = () => { page--; renderPage(); };
      document.getElementById('ns-next').onclick = () => { page++; renderPage(); };
      document.getElementById('ns-size').onchange = e => {
        size = parseInt(e.target.value, 10); page = 1;
        try { localStorage.setItem(NS_SIZE_KEY, String(size)); } catch (er) { }
        renderPage();
      };
    }

    const load = async () => {
      const d = await api('/api/orders');
      orders = d.orders || [];
      page = 1;
      renderPage();
    };
    document.getElementById('ns-refresh').onclick = () => load().catch(e => toast(e.message, 1));
    document.getElementById('ns-kw').oninput = () => { page = 1; renderPage(); };
    load().catch(e => toast(e.message, 1));
    applyColWidths();
  }

  /* ---------------- 订单管理 ---------------- */
  async function renderOrders(main) {
    main.innerHTML = '<h2>📋 订单管理</h2>' +
      '<div class="toolbar">' +
      '<input id="od-kw" placeholder="搜订单号/客户/地址" style="width:220px">' +
      '<select id="od-status"><option value="">全部状态</option></select>' +
      '<select id="od-source"><option value="">全部来源</option><option value="import">导入订单</option><option value="manual">补单</option></select>' +
      '<button class="btn" id="od-refresh">🔍 查询</button>' +
      '<span style="flex:1"></span>' +
      '<button class="btn primary" id="od-new">＋ 新建补单</button>' +
      '<button class="btn" id="od-import">⬆ 导入清单建订单</button>' +
      '</div>' +
      '<div class="card"><table class="tbl" id="od-tbl"><thead><tr>' +
      '<th>订单号</th><th>来源</th><th>客户</th><th>地址</th><th>状态</th><th>总面积</th><th>更新时间</th><th>操作</th>' +
      '</tr></thead><tbody><tr><td colspan="8">加载中…</td></tr></tbody></table></div>';
    const sel = document.getElementById('od-status');
    sel.innerHTML = '<option value="">全部状态</option>' + ['已导入', '排版中', '已出料单', '生产中', '开料完成', '车间生产', '打包中', '已全部打包', '已发货', '已取消'].map(s => '<option>' + s + '</option>').join('');
    const load = async () => {
      const kw = document.getElementById('od-kw').value.trim();
      const q = new URLSearchParams();
      if (kw) q.set('kw', kw);
      if (sel.value) q.set('status', sel.value);
      if (document.getElementById('od-source').value) q.set('source', document.getElementById('od-source').value);
      const d = await api('/api/orders?' + q.toString());
      const tb = document.querySelector('#od-tbl tbody');
      if (!d.orders.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">没有订单 — 点右上角导入清单或新建补单</td></tr>'; return; }
      tb.innerHTML = d.orders.map(o =>
        '<tr data-id="' + o.id + '">' +
        '<td><b>' + esc(o.order_no) + '</b></td>' +
        '<td>' + (o.source === 'manual' ? '<span class="tag orange">补单</span>' : '<span class="tag blue">导入</span>') + '</td>' +
        '<td>' + esc(o.customer) + '</td><td>' + esc(o.address) + '</td>' +
        '<td><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
        '<td>' + areaCell(o) + '</td>' +
        '<td>' + fmtTime(o.status_at) + '</td>' +
        '<td><a class="lnk" data-act="open">详情</a></td></tr>'
      ).join('');
      tb.querySelectorAll('a[data-act=open]').forEach(a => {
        a.onclick = () => showPage('orderDetail', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
    };
    document.getElementById('od-refresh').onclick = load;
    for (const id of ['od-kw', 'od-status', 'od-source']) document.getElementById(id).onchange = load;
    document.getElementById('od-new').onclick = () => orderDialog(null);
    document.getElementById('od-import').onclick = () => importListDialog();
    load().catch(e => toast(e.message, 1));
  }

  /* 批量导入清单建订单：拖入/选择一个或多个清单 Excel，自动读取订单号/客户名称/订单名(=小区地址)，一次创建全部订单并上传清单附件 */
  /* 删除订单：仅管理员 + 输本人密码确认；显示会一并删除的影响面（附件/排版/打包数据） */
  function deleteOrderDialog(id, o) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal"><h3 style="color:#d4380d">🗑 删除订单 ' + esc(o.order_no) + '</h3>' +
      '<div id="dl-impact" style="margin:6px 0 4px;font-size:13px;line-height:1.8"><span class="hint">正在统计影响面…</span></div>' +
      '<p style="color:#d4380d;font-size:13px;margin:6px 0">以上数据将<b>全部删除且不可恢复</b>（数据库与附件文件同时清除）。</p>' +
      '<label>输入你的登录密码确认（<b>' + esc(me.username) + '</b>）</label><input id="dl-pwd" type="password" autocomplete="current-password">' +
      '<p class="err" id="dl-err"></p>' +
      '<div class="mfoot"><button class="btn" id="dl-cancel">取消</button><button class="btn danger" id="dl-ok" disabled>永久删除</button></div></div>';
    document.body.appendChild(dlg);
    const errEl = dlg.querySelector('#dl-err'), pwdEl = dlg.querySelector('#dl-pwd'), okBtn = dlg.querySelector('#dl-ok'), impEl = dlg.querySelector('#dl-impact');
    dlg.querySelector('#dl-cancel').onclick = () => dlg.remove();
    pwdEl.oninput = () => { okBtn.disabled = !pwdEl.value; };
    (async () => {
      const po = (await api('/api/pack/orders')).orders.find(x => x.id === id);
      const pf = po ? po.prog : null;
      impEl.innerHTML =
        '<p>📋 清单附件与排版项目：<b>全部删除</b></p>' +
        (po && po.has_panels
          ? '<p>📦 打包数据：板件 <b>' + po.panels_total + '</b> 件（已打包 <b>' + po.panels_packed + '</b> 件）、捆包 <b>' + (po.bundle_count || 0) + '</b> 捆 —— <b style="color:#d4380d">将一并删除！</b></p>' +
            '<p class="hint">混油 ' + ((pf && pf['混油'] && pf['混油'].packed) || 0) + '/' + ((pf && pf['混油'] && pf['混油'].total) || 0) +
            ' · 木皮 ' + ((pf && pf['木皮'] && pf['木皮'].packed) || 0) + '/' + ((pf && pf['木皮'] && pf['木皮'].total) || 0) +
            ' · 免漆 ' + ((pf && pf['免漆'] && pf['免漆'].packed) || 0) + '/' + ((pf && pf['免漆'] && pf['免漆'].total) || 0) + '</p>'
          : '<p class="hint">该订单暂无打包数据。</p>');
    })().catch(() => { impEl.innerHTML = '<p class="hint">影响面统计失败（不影响删除功能）。</p>'; });
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try {
        const d = await api('/api/orders/' + id, { method: 'DELETE', json: { password: pwdEl.value } });
        dlg.remove(); toast('订单 ' + o.order_no + ' 已删除（附件 ' + (d.stats ? d.stats.files : '?') + ' 个、捆包 ' + (d.stats ? d.stats.bundles : '?') + ' 捆一并清除）');
        showPage('orders');
      } catch (e) {
        errEl.textContent = e.message; okBtn.disabled = false;
      }
    };
  }

  function importListDialog() {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:560px"><h3>导入清单建订单</h3>' +
      '<p class="hint" style="margin:0 0 8px">把一个或多个开料清单 Excel 拖到下面方框（或点击选择）。<b>支持新版拆单样表 CSV</b>（自动按分流规则转换：开料尺寸算好、板件分电子锯/雕刻机，原 CSV 与雕刻机清单一并存档）。订单号/客户/小区地址自动从清单读取。设计师可以现在填（对本批全部订单生效）或留空以后在详情页补充。</p>' +
      '<div id="il-drop" style="border:2px dashed #b8c4d0;border-radius:10px;padding:22px;text-align:center;cursor:pointer;background:#f8fafc">' +
      '<b>⬆ 拖拽开料清单到这里</b><br><span class="hint">或点击选择文件（可多选，.xlsx/.xls/.csv）</span></div>' +
      '<input type="file" id="il-file" accept=".xlsx,.xls,.csv" multiple style="display:none">' +
      '<label style="margin-top:10px">设计师（可选，对本批全部订单生效）</label><input id="il-dsg" placeholder="留空则导入后在订单详情补充">' +
      '<div id="il-list" style="max-height:260px;overflow:auto;margin-top:8px"></div>' +
      '<p class="err" id="il-err"></p>' +
      '<div class="mfoot"><button class="btn" id="il-cancel">取消</button><button class="btn primary" id="il-ok" disabled>创建订单</button></div></div></div>';
    document.body.appendChild(dlg);
    const drop = dlg.querySelector('#il-drop'), fi = dlg.querySelector('#il-file'), listEl = dlg.querySelector('#il-list'), errEl = dlg.querySelector('#il-err'), okBtn = dlg.querySelector('#il-ok');
    let rows = [];
    dlg.querySelector('#il-cancel').onclick = () => dlg.remove();
    drop.onclick = () => fi.click();
    fi.onchange = () => handleFiles(fi.files);
    dlg.addEventListener('dragover', e => { e.preventDefault(); drop.style.borderColor = '#2f6fed'; });
    dlg.addEventListener('dragleave', () => { drop.style.borderColor = '#b8c4d0'; });
    dlg.addEventListener('drop', e => { e.preventDefault(); drop.style.borderColor = '#b8c4d0'; handleFiles(e.dataTransfer.files); });

    async function handleFiles(fl) {
      errEl.textContent = '';
      const existing = new Set((await api('/api/orders')).orders.map(o => o.order_no));
      rows = [];
      for (const f of fl) {
        if (/\.csv$/i.test(f.name)) {
          /* M1-17：新版拆单样表 CSV → 按分流规则自动转换成标准清单 */
          try {
            const buf = new Uint8Array(await f.arrayBuffer());
            let text = new TextDecoder('utf-8').decode(buf);
            if (text.includes('\uFFFD')) { try { text = new TextDecoder('gbk').decode(buf); } catch (e) { } }
            const cv = window.ConvertEngine.run({ text: text });
            const wb = window.ConvertEngine.buildWorkbook(XLSX, cv.fullAoa, cv.rules);
            const parsed = Importer.parseWorkbook(XLSX.read(XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
            const p0 = (parsed.parts || [])[0];
            if (!p0) { rows.push({ file: f, err: 'CSV 里没有板件行' }); continue; }
            const no = String(p0.orderNo || '').trim() || f.name.replace(/\.(xlsx|xls|csv)$/i, '');
            /* 雕刻机 CSV（GBK 字节）随订单存档，随时可下载拿去雕刻机系统 */
            const cncFiles = Object.entries(cv.cncText).map(([name, t]) => ({
              name: f.name.replace(/\.csv$/i, '') + '_' + name + '.csv',
              bytes: window.__gbkEncode ? new Uint8Array(window.__gbkEncode(t)) : new Uint8Array(new TextEncoder().encode(t)),
            }));
            const fullBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
            rows.push({ file: f, no: no, cus: String(p0.customer || '').trim(), addr: String(p0.orderName || '').trim(), panels: (parsed.parts || []).length, dup: existing.has(no), err: '',
              cv: { fullBytes: fullBytes, fullName: f.name.replace(/\.csv$/i, '') + '_标准清单.xlsx', rawBuf: buf, cncFiles: cncFiles,
                    areaStats: window.ConvertEngine.computeAreaStats(cv.fullAoa),
                    stats: Object.entries(cv.stats).map(([k, v]) => k + ' ' + v).join('、') } });
          } catch (e) { rows.push({ file: f, err: 'CSV 转换失败：' + e.message }); }
          continue;
        }
        if (!/\.(xlsx|xls)$/i.test(f.name)) { rows.push({ file: f, err: '不是 Excel 文件' }); continue; }
        try {
          const buf = await f.arrayBuffer();
          const parsed = Importer.parseWorkbook(XLSX.read(buf));
          const p0 = (parsed.parts || [])[0];
          if (!p0) { rows.push({ file: f, err: '清单里没有板件行' }); continue; }
          const no = String(p0.orderNo || '').trim() || f.name.replace(/\.(xlsx|xls)$/i, '');
          rows.push({ file: f, no: no, cus: String(p0.customer || '').trim(), addr: String(p0.orderName || '').trim(), panels: (parsed.parts || []).length, dup: existing.has(no), err: '' });
        } catch (e) { rows.push({ file: f, err: '解析失败：' + e.message }); }
      }
      renderRows();
    }
    function renderRows() {
      if (!rows.length) { listEl.innerHTML = ''; okBtn.disabled = true; return; }
      listEl.innerHTML = '<table class="tbl" style="font-size:12px"><thead><tr><th>清单文件</th><th>订单号</th><th>客户</th><th>小区/地址</th><th>板件</th><th>状态</th></tr></thead><tbody>' +
        rows.map((r, i) => '<tr' + (r.err || r.dup ? ' style="background:#fdf3f0"' : '') + '><td>' + esc(r.file.name) + '</td>' +
          '<td><b>' + esc(r.no || '—') + '</b></td><td>' + esc(r.cus || '—') + '</td><td>' + esc(r.addr || '—') + '</td>' +
          '<td>' + (r.panels || '—') + '</td>' +
          '<td>' + (r.err ? '<span class="tag red">' + esc(r.err) + '</span>' : r.dup ? '<span class="tag orange">订单号已存在，跳过</span>' : '<span class="tag blue">待创建</span>') + '</td></tr>').join('') +
        '</tbody></table>';
      okBtn.disabled = !rows.some(r => !r.err && !r.dup);
    }
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      const designer = dlg.querySelector('#il-dsg').value.trim();
      let made = 0, attached = 0; const fails = [];
      for (const r of rows) {
        if (r.err || r.dup) continue;
        try {
          const d = await api('/api/orders/import', { method: 'POST', json: { order_no: r.no, customer: r.cus, address: r.addr, designer: designer, remark: '' } });
          made++;
          try {
            if (r.cv) {
              /* CSV 转换路径：附件=转换后标准清单(checklist) + 原样CSV存档 + 雕刻机清单存档 */
              await api('/api/orders/' + d.order.id + '/files?name=' + encodeURIComponent(r.cv.fullName) + '&kind=checklist', { method: 'POST', raw: r.cv.fullBytes });
              await api('/api/orders/' + d.order.id + '/files?name=' + encodeURIComponent(r.file.name) + '&kind=csv-src', { method: 'POST', raw: r.cv.rawBuf });
              for (const c of r.cv.cncFiles) {
                await api('/api/orders/' + d.order.id + '/files?name=' + encodeURIComponent(c.name) + '&kind=cnc-csv', { method: 'POST', raw: c.bytes });
              }
              attached++;
              /* M1-24：材质×去向面积统计随导入存库（失败不影响订单创建） */
              if (r.cv.areaStats && r.cv.areaStats.total.n) {
                try { await postAreaStats(d.order.id, r.cv.areaStats); } catch (e2) { fails.push(r.no + ' 面积统计保存失败：' + e2.message); }
              }
            } else {
              const buf = await r.file.arrayBuffer();
              await api('/api/orders/' + d.order.id + '/files?name=' + encodeURIComponent(r.file.name) + '&kind=checklist', { method: 'POST', raw: buf });
              attached++;
            }
          } catch (e) { fails.push(r.no + ' 清单上传失败：' + e.message); }
        } catch (e) { fails.push(r.no + '：' + e.message); }
      }
      dlg.remove();
      toast('已创建 ' + made + ' 个订单' + (attached ? '，清单附件 ' + attached + ' 份' : '') + (fails.length ? '；' + fails.length + ' 个失败：' + fails[0] : ''));
      showPage('orders');
    };
  }

  function orderDialog(mode, edit) {
    const isImport = mode === 'import';
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal"><h3>' + (isImport ? '导入清单建订单' : (edit ? '编辑订单' : '新建补单')) + '</h3>' +
      (isImport
        ? '<label>订单号（拆单单号，必填）</label><input id="dl-no">' : '')
      +
      '<label>客户名称</label><input id="dl-cus" value="' + esc(edit ? edit.customer : '') + '">' +
      '<label>小区/地址</label><input id="dl-addr" value="' + esc(edit ? edit.address : '') + '">' +
      '<label>设计师</label><input id="dl-dsg" value="' + esc(edit ? edit.designer : '') + '">' +
      '<label>备注</label><input id="dl-rmk" value="' + esc(edit ? edit.remark : '') + '">' +
      '<p class="err" id="dl-err"></p>' +
      '<div class="mfoot"><button class="btn" id="dl-cancel">取消</button><button class="btn primary" id="dl-ok">' + (isImport ? '创建订单' : '保存') + '</button></div></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#dl-cancel').onclick = () => dlg.remove();
    dlg.querySelector('#dl-ok').onclick = async () => {
      const body = {
        customer: dlg.querySelector('#dl-cus').value.trim(),
        address: dlg.querySelector('#dl-addr').value.trim(),
        designer: dlg.querySelector('#dl-dsg').value.trim(),
        remark: dlg.querySelector('#dl-rmk').value.trim(),
      };
      try {
        if (isImport) {
          body.order_no = dlg.querySelector('#dl-no').value.trim();
          const d = await api('/api/orders/import', { method: 'POST', json: body });
          dlg.remove(); toast('订单 ' + d.order.order_no + ' 已创建，请在详情页上传清单');
          showPage('orderDetail', d.order.id);
        } else if (edit) {
          await api('/api/orders/' + edit.id, { method: 'PUT', json: body });
          dlg.remove(); toast('已保存'); showPage(page.name, page.orderId);
        } else {
          const d = await api('/api/orders', { method: 'POST', json: body });
          dlg.remove(); toast('补单 ' + d.order.order_no + ' 已创建');
          showPage('orderDetail', d.order.id);
        }
      } catch (e) { dlg.querySelector('#dl-err').textContent = e.message; }
    };
  }

  /* 订单详情：信息/状态/清单文件/补单板件 */
  async function renderOrderDetail(main, id) {
    main.innerHTML = '<h2>订单详情</h2><div class="card" id="odbox">加载中…</div>';
    let d;
    try { d = await api('/api/orders/' + id); } catch (e) { document.getElementById('odbox').textContent = e.message; return; }
    const o = d.order;
    const isManual = o.source === 'manual';
    const canEdit = me.role === 'admin' || me.role === 'designer';
    main.innerHTML = '<h2>订单 <span class="mono">' + esc(o.order_no) + '</span> ' +
      (isManual ? '<span class="tag orange">补单</span>' : '<span class="tag blue">导入</span>') + '</h2>' +

      '<div class="grid2">' +
      '<div class="card"><h3>订单信息</h3>' +
      '<p><b>客户：</b>' + esc(o.customer) + '　<b>地址：</b>' + esc(o.address) + '　<b>设计师：</b>' + esc(o.designer) + '</p>' +
      '<p><b>备注：</b>' + esc(o.remark) + '　<b>创建：</b>' + fmtTime(o.created_at) + '（' + esc(o.created_by) + '）</p>' +
      '<p><b>当前状态：</b><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span>　' +
      '<select id="dt-status">' + d.statuses.map(s => '<option' + (s === o.status ? ' selected' : '') + '>' + s + '</option>').join('') + '</select>' +
      (canEdit ? ' <button class="btn sm" id="dt-edit">✏️ 编辑信息</button>' : '') +
      (me.role === 'admin' ? ' <button class="btn sm danger" id="dt-del">🗑 删除订单</button>' : '') +
      ((me.modules || []).includes('nesting') ? ' <button class="btn sm primary" id="dt-nest">🔨 进入排版</button>' : '') +
      '</p></div>' +

      '<div class="card"><h3>排版项目</h3>' +
      (d.project
        ? '<p>最新版本 v' + d.project.version + ' · 保存于 ' + fmtTime(d.project.saved_at) + '（' + esc(d.project.saved_by) + '）</p>' +
          (cutCell(d.order) !== '<span class="hint">—</span>' ? '<p>开料进度：' + cutCell(d.order) + '</p>' : '') +
          '<p class="hint">点「进入排版」继续排：项目存在服务端，任何电脑都能接着上次的进度。</p>'
        : '<p class="hint">还没有排版项目。点「进入排版」开始：系统会自动读取清单（补单自动读板件明细）。</p>') +
      '</div></div>' +

      '<div class="card"><h3>📐 材质 × 去向面积统计<button class="btn sm" id="dt-rearea" style="float:right">🔄 一键重算</button></h3>' +
      '<div id="dt-areabox">' + areaStatsTableHtml(parseAreaStats(o)) + '</div>' +
      '<p class="hint">导入「清单转换」处理过的订单自动生成；「一键重算」按当前最新标准清单（⭐ 那份）重新计算并覆盖。面积 = 开料长 × 开料宽 × 数量。</p>' +
      '</div>' +

      '<div class="card"><h3>清单 / 附件</h3>' +
      '<div class="toolbar"><button class="btn sm primary" id="dt-up">⬆ 上传清单 Excel</button><input type="file" id="dt-file" accept=".xlsx,.xls" style="display:none">' +
      '<span class="hint">排版自动使用<b>最新上传</b>的那份清单（下表标 ⭐ 的）；上传新清单会自动取代旧的。</span></div>' +
      (d.files.length
        ? '<table class="tbl"><thead><tr><th>文件名</th><th>类型</th><th>版本</th><th>大小</th><th>上传</th><th></th></tr></thead><tbody>' +
          (() => {
            const activeId = (d.files.find(f => f.kind === 'checklist') || {}).id;   // 最新 checklist = 排版用
            return d.files.map(f =>
              '<tr' + (f.id === activeId ? ' style="background:#f2f7ff"' : '') + '><td>' + esc(f.orig_name) +
              (f.id === activeId ? ' <span class="tag blue">⭐ 排版用这份</span>' : '') + '</td><td>' + esc(f.kind) + '</td><td>v' + f.version + '</td>' +
              '<td>' + Math.round(f.size / 1024) + 'KB</td><td>' + fmtTime(f.uploaded_at) + '（' + esc(f.uploaded_by) + '）</td>' +
              '<td><a class="lnk" href="/api/files/' + f.id + '">下载</a></td></tr>').join('');
          })() + '</tbody></table>'
        : '<p class="empty">还没有附件 — 导入订单请在这里上传清单 Excel（可传多版本）</p>') +
      '</div>' +

      (isManual
        ? '<div class="card"><h3>板件明细（补单录入）</h3>' +
          (canEdit
            ? '<div class="toolbar"><input id="it-name" placeholder="板件名称" style="width:150px">' +
              '<input id="it-L" type="number" placeholder="长mm" style="width:90px">' +
              '<input id="it-W" type="number" placeholder="宽mm" style="width:90px">' +
              '<input id="it-T" type="text" placeholder="厚18" style="width:70px" value="18">' +
              '<input id="it-qty" type="number" placeholder="数量" style="width:70px" value="1">' +
              '<button class="btn sm primary" id="it-add">＋ 添加</button>' +
              '<span class="hint">板号自动按顺序分配（001、002…），与电子锯全局板号对齐</span></div>'
            : '') +
          (d.items.length
            ? '<table class="tbl"><thead><tr><th>板号</th><th>名称</th><th>长×宽×厚</th><th>材质</th><th>备注</th><th></th></tr></thead><tbody>' +
              d.items.map(it =>
                '<tr><td class="mono">' + esc(it.pid) + '</td><td>' + esc(it.name) + '</td>' +
                '<td class="mono">' + it.L + '×' + it.W + '×' + esc(it.T) + '</td><td>' + esc(it.material) + '</td><td>' + esc(it.note) + '</td>' +
                '<td>' + (canEdit ? '<a class="lnk danger" data-del="' + it.id + '">删除</a>' : '') + '</td></tr>').join('') +
              '</tbody></table>'
            : '<p class="empty">还没有板件 — 上面逐条添加（支持一次添加多件同规格）</p>') +
          '</div>'
        : '<div class="card"><h3>板件明细</h3><p class="hint">导入订单的板件以清单 Excel 为准，排版时从清单导入（M1-4 打通）。</p></div>');

    document.getElementById('dt-status').onchange = async e => {
      try {
        await api('/api/orders/' + id + '/status', { method: 'POST', json: { status: e.target.value } });
        toast('状态已改为「' + e.target.value + '」');
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    const up = document.getElementById('dt-up');
    const fi = document.getElementById('dt-file');
    if (up) up.onclick = () => fi.click();
    if (fi) fi.onchange = async () => {
      const f = fi.files[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        await api('/api/orders/' + id + '/files?name=' + encodeURIComponent(f.name) + '&kind=checklist', { method: 'POST', raw: buf });
        toast('清单已上传：' + f.name);
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    const ed = document.getElementById('dt-edit');
    if (ed) ed.onclick = () => orderDialog(null, o);
    const nest = document.getElementById('dt-nest');
    if (nest) nest.onclick = () => showPage('nesting', id);
    const del = document.getElementById('dt-del');
    if (del) del.onclick = () => deleteOrderDialog(id, o);
    /* M1-24 一键重算面积统计：读最新 checklist 附件 → 引擎 computeAreaStats → 覆盖存库 */
    const rearea = document.getElementById('dt-rearea');
    if (rearea) rearea.onclick = async () => {
      const cf = d.files.find(f => f.kind === 'checklist');   // files 按 id 倒序，第一个=最新
      if (!cf) { toast('该订单还没有清单附件，无法重算', 1); return; }
      rearea.disabled = true; rearea.textContent = '⏳ 计算中…';
      try {
        const rr = await fetch('/api/files/' + cf.id);
        if (!rr.ok) throw new Error('读取清单失败 HTTP ' + rr.status);
        const buf = new Uint8Array(await rr.arrayBuffer());
        const wb = XLSX.read(buf, { type: 'array' });
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
        const st = window.ConvertEngine.computeAreaStats(aoa);
        if (!st || !st.total.n) throw new Error('清单里没有可统计的板件行（需要 长度/宽度/材质 列）');
        await postAreaStats(id, st);
        toast('统计已重算：' + st.total.n + ' 块 · ' + st.total.area.toFixed(2) + ' ㎡');
        renderOrderDetail(main, id);
      } catch (e) {
        toast('重算失败：' + e.message, 1);
        rearea.disabled = false; rearea.textContent = '🔄 一键重算';
      }
    };
    const add = document.getElementById('it-add');
    if (add) add.onclick = async () => {
      const body = {
        name: document.getElementById('it-name').value,
        L: document.getElementById('it-L').value,
        W: document.getElementById('it-W').value,
        T: document.getElementById('it-T').value,
        qty: document.getElementById('it-qty').value,
      };
      try {
        const d2 = await api('/api/orders/' + id + '/items', { method: 'POST', json: body });
        toast('已添加板件 ' + d2.pids.join('、'));
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    main.querySelectorAll('a[data-del]').forEach(a => {
      a.onclick = async () => {
        if (!confirm('删除这块板件？')) return;
        try { await api('/api/orders/' + id + '/items/' + a.getAttribute('data-del'), { method: 'DELETE' }); renderOrderDetail(main, id); } catch (e) { toast(e.message, 1); }
      };
    });
  }

  /* ---------------- 账号管理 ---------------- */
  async function renderUsers(main) {
    const d = await api('/api/users');
    const cat = me.catalog || [];
    const lbl = k => { const m = cat.find(x => x.key === k); return m ? m.label : k; };
    main.innerHTML = '<h2>👥 账号管理</h2>' +
      '<div class="toolbar"><button class="btn primary" id="us-new">＋ 新建账号</button><span class="hint">角色定默认模块；可为每个账号单独勾选可见模块（不勾=按角色默认）</span></div>' +
      '<div class="card"><table class="tbl"><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>可见模块</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>' +
      d.users.map(u =>
        '<tr><td class="mono">' + esc(u.username) + '</td><td>' + esc(u.display_name) + '</td>' +
        '<td>' + esc(u.roleName || u.role) + '</td>' +
        '<td style="font-size:12px;line-height:1.7">' + (u.eff || []).map(k => esc(lbl(k))).join('、') + '</td>' +
        '<td>' + (u.active ? '<span class="st st-正常">正常</span>' : '<span class="st st-已取消">停用</span>') + '</td>' +
        '<td>' + fmtTime(u.created_at) + '</td>' +
        '<td><a class="lnk" data-act="edit" data-id="' + u.id + '">编辑</a> <a class="lnk danger" data-act="del" data-id="' + u.id + '">删除</a></td></tr>').join('') +
      '</tbody></table></div>';
    const roles = { admin: '管理员', designer: '设计拆单', workshop: '车间', packing: '库房打包', sales: '业务' };
    const dlg = (edit) => {
      const u = edit || {};
      const m = document.createElement('div');
      m.className = 'modal-mask';
      m.innerHTML = '<div class="modal"><h3>' + (edit ? '编辑账号' : '新建账号') + '</h3>' +
        (edit ? '' : '<label>账号（字母/数字）</label><input id="m-user">') +
        '<label>姓名</label><input id="m-name" value="' + esc(u.display_name || '') + '">' +
        '<label>角色</label><select id="m-role">' + Object.keys(roles).map(k => '<option value="' + k + '"' + (u.role === k ? ' selected' : '') + '>' + roles[k] + '</option>').join('') + '</select>' +
        '<label>可见模块（勾选该账号能看到哪些模块）</label><div id="m-mods" style="display:flex;flex-wrap:wrap;gap:8px 16px;padding:6px 0"></div>' +
        '<p class="hint" id="m-mods-hint" style="margin:-2px 0 6px"></p>' +
        '<label>' + (edit ? '重置密码（留空不改）' : '初始密码（至少6位，首次登录会要求修改）') + '</label><input id="m-pass" type="password">' +
        '<label class="ck"><input type="checkbox" id="m-active"' + (u.active !== 0 ? ' checked' : '') + '> 启用账号</label>' +
        '<p class="err" id="m-err"></p>' +
        '<div class="mfoot"><button class="btn" id="m-cancel">取消</button><button class="btn primary" id="m-ok">保存</button></div></div>';
      document.body.appendChild(m);
      const rd = me.role_defaults || {};
      const catKeys = cat.map(x => x.key);
      /* 模块勾选区的值：优先该账号已存的自定义勾选，否则按角色默认预填 */
      function renderMods() {
        const role = m.querySelector('#m-role').value;
        const box = m.querySelector('#m-mods'), hint = m.querySelector('#m-mods-hint');
        if (role === 'admin') {
          box.innerHTML = cat.map(x => '<label class="ck" style="opacity:.55"><input type="checkbox" checked disabled> ' + x.icon + ' ' + esc(x.label) + (x.phase ? ' <i class="tag">Phase' + x.phase + '</i>' : '') + '</label>').join('');
          hint.textContent = '管理员始终可见全部模块（含账号管理/操作日志）';
          return;
        }
        let checked;
        if (edit && String(u.modules || '').trim()) {
          checked = String(u.modules).split(',').map(s => s.trim()).filter(k => catKeys.includes(k));   // 沿用已存勾选
          hint.textContent = '该账号已自定义模块勾选（空勾选=无业务模块可见）';
        } else {
          checked = (rd[role] || []).filter(k => catKeys.includes(k));
          hint.textContent = '当前按角色「' + roles[role] + '」默认勾选，可自由增减；全部不勾=该账号进系统后看不到任何业务模块';
        }
        box.innerHTML = cat.map(x =>
          '<label class="ck"><input type="checkbox" data-mod="' + x.key + '"' + (checked.includes(x.key) ? ' checked' : '') + '> ' + x.icon + ' ' + esc(x.label) + (x.phase ? ' <i class="tag">Phase' + x.phase + '</i>' : '') + '</label>').join('');
      }
      renderMods();
      m.querySelector('#m-role').onchange = renderMods;
      m.querySelector('#m-cancel').onclick = () => m.remove();
      m.querySelector('#m-ok').onclick = async () => {
        const mods = Array.prototype.map.call(m.querySelectorAll('input[data-mod]:checked'), c => c.getAttribute('data-mod'));
        try {
          if (edit) {
            await api('/api/users/' + u.id, {
              method: 'PUT',
              json: {
                display_name: m.querySelector('#m-name').value,
                role: m.querySelector('#m-role').value,
                modules: mods,
                active: m.querySelector('#m-active').checked,
                password: m.querySelector('#m-pass').value || undefined,
              },
            });
          } else {
            await api('/api/users', {
              method: 'POST',
              json: {
                username: m.querySelector('#m-user').value.trim(),
                display_name: m.querySelector('#m-name').value,
                role: m.querySelector('#m-role').value,
                modules: mods,
                password: m.querySelector('#m-pass').value,
              },
            });
          }
          m.remove(); toast('已保存（模块权限刷新页面后生效）'); renderUsers(main);
        } catch (e) { m.querySelector('#m-err').textContent = e.message; }
      };
    };
    document.getElementById('us-new').onclick = () => dlg(null);
    main.querySelectorAll('a[data-act=edit]').forEach(a => {
      a.onclick = () => dlg(d.users.find(x => x.id === parseInt(a.getAttribute('data-id'), 10)));
    });
    main.querySelectorAll('a[data-act=del]').forEach(a => {
      a.onclick = async () => {
        if (!confirm('确定删除该账号？')) return;
        try { await api('/api/users/' + a.getAttribute('data-id'), { method: 'DELETE' }); toast('已删除'); renderUsers(main); } catch (e) { toast(e.message, 1); }
      };
    });
  }

  /* ---------------- 操作日志 ---------------- */
  async function renderAudit(main) {
    const d = await api('/api/audit?limit=300');
    main.innerHTML = '<h2>📝 操作日志（最近 ' + d.logs.length + ' 条）</h2>' +
      '<div class="card"><table class="tbl"><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>内容</th><th>IP</th></tr></thead><tbody>' +
      d.logs.map(l => '<tr><td>' + fmtTime(l.at) + '</td><td>' + esc(l.username) + '</td><td class="mono">' + esc(l.action) + '</td><td>' + esc(l.detail) + '</td><td>' + esc(l.ip) + '</td></tr>').join('') +
      '</tbody></table></div>';
  }

  /* ---------------- 余料库（M4 Phase1.5） ---------------- */
  async function renderRemnants(main) {
    const canWrite = (me.modules || []).includes('remnants');
    const statuses = ['在库', '排版中', '已用', '用完'];
    main.innerHTML = '<h2>♻️ 余料库</h2>' +
      '<div class="toolbar">' +
      '<input id="rm-kw" placeholder="扫码或搜编号/材质/订单/位置，回车即查" style="width:300px">' +
      '<select id="rm-status"><option value="">全部状态</option></select>' +
      '<button class="btn" id="rm-refresh">🔍 查询</button>' +
      '<span style="flex:1"></span>' +
      (canWrite ? '<button class="btn primary" id="rm-add">＋ 手工入库</button>' : '') +
      '<button class="btn" id="rm-print">🖨 打印选中标签</button>' +
      '</div>' +
      '<div class="card"><p class="hint">排完一块板剩下的可用料都记在这里：下个订单排版时点「♻️ 选用余料」直接挑着用；标签与板件标签同版式，二维码扫出来的就是余料编号。</p>' +
      '<table class="tbl" id="rm-tbl"><thead><tr>' +
      '<th style="width:26px"></th><th>编号</th><th>尺寸(mm)</th><th>材质/颜色</th><th>来源订单</th><th>位置</th><th>状态</th><th>入库时间</th><th>备注</th><th>操作</th>' +
      '</tr></thead><tbody><tr><td colspan="10">加载中…</td></tr></tbody></table></div>' +
      '<div id="rm-modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:50">' +
      '<div class="card" style="width:420px;margin:80px auto">' +
      '<h3 id="rm-modal-title" style="margin-top:0">手工入库</h3>' +
      '<p><label>长(mm)　<input id="rm-f-L" type="number" style="width:120px"></label>　<label>宽(mm)　<input id="rm-f-W" type="number" style="width:120px"></label></p>' +
      '<p><label>材质　<input id="rm-f-material" style="width:140px"></label>　<label>颜色　<input id="rm-f-color" style="width:110px"></label></p>' +
      '<p><label>来源订单　<input id="rm-f-order" style="width:220px"></label></p>' +
      '<p><label>存放位置　<input id="rm-f-location" placeholder="如 料架A3" style="width:160px"></label>　<label>状态　<select id="rm-f-status"></select></label></p>' +
      '<p><label>备注　<input id="rm-f-note" style="width:320px"></label></p>' +
      '<p style="text-align:right"><button class="btn" id="rm-cancel">取消</button> <button class="btn primary" id="rm-save">保存</button></p>' +
      '</div></div>';
    document.getElementById('rm-status').innerHTML = '<option value="">全部状态</option>' + statuses.map(s => '<option>' + s + '</option>').join('');
    document.getElementById('rm-f-status').innerHTML = statuses.map(s => '<option>' + s + '</option>').join('');

    const selIds = {};
    const load = async () => {
      const q = new URLSearchParams();
      const kw = document.getElementById('rm-kw').value.trim();
      if (kw) q.set('kw', kw);
      const st = document.getElementById('rm-status').value;
      if (st) q.set('status', st);
      const d = await api('/api/remnants?' + q.toString());
      lastRows = d.remnants;
      const tb = document.querySelector('#rm-tbl tbody');
      if (!d.remnants.length) { tb.innerHTML = '<tr><td colspan="10" class="empty">余料库是空的 — 排版页排完板点「📦 余料入库」，或点右上角手工入库</td></tr>'; return; }
      tb.innerHTML = d.remnants.map(r =>
        '<tr data-id="' + r.id + '">' +
        '<td><input type="checkbox" class="rm-chk" data-id="' + r.id + '"></td>' +
        '<td><b class="mono">' + esc(r.code) + '</b></td>' +
        '<td><b>' + r.L + '×' + r.W + '</b></td>' +
        '<td>' + esc([r.material, r.color].filter(Boolean).join(' / ')) + '</td>' +
        '<td>' + esc(r.from_order) + '</td>' +
        '<td>' + esc(r.location) + '</td>' +
        '<td><span class="tag ' + (r.status === '在库' ? 'blue' : r.status === '排版中' ? 'orange' : 'gray') + '">' + esc(r.status) + '</span></td>' +
        '<td>' + esc(String(r.created_at).slice(0, 16)) + '</td>' +
        '<td>' + esc(r.note) + '</td>' +
        '<td class="mono">' +
        '<a class="lnk" data-act="print">标签</a>' +
        (canWrite ? ' <a class="lnk" data-act="edit">编辑</a>' +
          (r.status === '在库' || r.status === '排版中' ? ' <a class="lnk" data-act="used">用掉</a> <a class="lnk" data-act="gone">用完</a>' : '') +
          (r.status !== '在库' ? ' <a class="lnk" data-act="back">回库</a>' : '') : '') +
        '</td></tr>'
      ).join('');
      tb.querySelectorAll('a[data-act]').forEach(a => {
        const id = parseInt(a.closest('tr').getAttribute('data-id'), 10);
        const row = d.remnants.find(x => x.id === id);
        const act = a.getAttribute('data-act');
        a.onclick = async () => {
          try {
            if (act === 'print') return printOne(row);
            if (act === 'edit') return openModal(row);
            if (act === 'used') return setStatus(row, '已用', '确认这块余料已整块用掉？');
            if (act === 'gone') return setStatus(row, '用完', '确认这块余料已用完（不再可用）？');
            if (act === 'back') return setStatus(row, '在库', '把这块余料恢复为在库？');
          } catch (e) { toast(e.message, 1); }
        };
      });
      tb.querySelectorAll('.rm-chk').forEach(c => {
        c.onchange = () => { if (c.checked) selIds[c.getAttribute('data-id')] = 1; else delete selIds[c.getAttribute('data-id')]; };
      });
    };
    let lastRows = [];
    function printOne(row) {
      const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
      RemnantLabel.renderLabel(row, cv.getContext('2d'), 885, 531);
      Labels.printHTML(Labels.buildImgDoc(['<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">']));
    }
    document.getElementById('rm-print').onclick = () => {
      const ids = Object.keys(selIds);
      if (!ids.length) { toast('先勾选要打印标签的余料', 1); return; }
      const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
      const imgs = [];
      ids.forEach(id => {
        const row = lastRows.find(x => String(x.id) === id);
        if (!row) return;
        RemnantLabel.renderLabel(row, cv.getContext('2d'), 885, 531);
        imgs.push('<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">');
      });
      if (!imgs.length) { toast('选中的余料已不在当前列表，重新查询后再打印', 1); return; }
      Labels.printHTML(Labels.buildImgDoc(imgs));
    };
    document.getElementById('rm-refresh').onclick = () => load().catch(e => toast(e.message, 1));
    document.getElementById('rm-kw').onkeydown = e => { if (e.key === 'Enter') load().catch(e2 => toast(e2.message, 1)); };
    document.getElementById('rm-status').onchange = () => load().catch(e => toast(e.message, 1));
    load().catch(e => toast(e.message, 1));

    async function setStatus(row, status, msg) {
      if (!confirm(msg)) return;
      await api('/api/remnants/' + row.id, { method: 'PUT', jsonBody: { status } });
      toast(row.code + ' → ' + status);
      load().catch(() => {});
    }

    /* 手工入库 / 编辑 弹窗 */
    let editing = null;
    function openModal(row) {
      editing = row || null;
      document.getElementById('rm-modal-title').textContent = row ? '编辑余料 ' + row.code : '手工入库';
      document.getElementById('rm-f-L').value = row ? row.L : '';
      document.getElementById('rm-f-W').value = row ? row.W : '';
      document.getElementById('rm-f-material').value = row ? row.material : '';
      document.getElementById('rm-f-color').value = row ? row.color : '';
      document.getElementById('rm-f-order').value = row ? row.from_order : '';
      document.getElementById('rm-f-location').value = row ? row.location : '';
      document.getElementById('rm-f-note').value = row ? row.note : '';
      document.getElementById('rm-f-status').value = row ? row.status : '在库';
      document.getElementById('rm-f-status').parentElement.style.display = row ? '' : 'none';
      document.getElementById('rm-modal').style.display = '';
    }
    if (canWrite) {
      document.getElementById('rm-add').onclick = () => openModal(null);
      document.getElementById('rm-cancel').onclick = () => { document.getElementById('rm-modal').style.display = 'none'; };
      document.getElementById('rm-save').onclick = async () => {
        const bodyF = {
          L: document.getElementById('rm-f-L').value,
          W: document.getElementById('rm-f-W').value,
          material: document.getElementById('rm-f-material').value,
          color: document.getElementById('rm-f-color').value,
          from_order: document.getElementById('rm-f-order').value,
          location: document.getElementById('rm-f-location').value,
          note: document.getElementById('rm-f-note').value,
        };
        try {
          if (editing) {
            bodyF.status = document.getElementById('rm-f-status').value;
            await api('/api/remnants/' + editing.id, { method: 'PUT', jsonBody: bodyF });
            toast('余料 ' + editing.code + ' 已更新');
          } else {
            const d = await api('/api/remnants', { method: 'POST', jsonBody: bodyF });
            toast('已入库 ' + d.remnants.map(r => r.code).join('、'));
            if (confirm('打印刚入库的余料标签？')) {
              const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
              const imgs = d.remnants.map(r => { RemnantLabel.renderLabel(r, cv.getContext('2d'), 885, 531); return '<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">'; });
              Labels.printHTML(Labels.buildImgDoc(imgs));
            }
          }
          document.getElementById('rm-modal').style.display = 'none';
          load().catch(() => {});
        } catch (e) { toast(e.message, 1); }
      };
    }
  }

  /* ---------------- 关于 ---------------- */
  function renderAbout(main) {
    fetch('/api/health').then(r => r.json()).then(h => {
      main.innerHTML = '<h2>ℹ️ 关于系统</h2><div class="card">' +
        '<p><b>板到成功</b>（定制家具工厂管理系统） ' + esc(h.version || '') + '　<span class="hint">前端构建：' + esc(window.FMS_FE_VERSION || '未知') + '（浏览器刷新后如果这里没变化，说明页面被缓存）</span></p>' +
        '<p class="hint">油漆免漆双工艺 · 电子锯雕刻机双设备——定制家具工厂管理系统就找板到成功</p>' +
        '<p><b>当前数据目录：</b><span class="mono">' + esc(h.dataDir || '未知') + '</span>　' +
        '<span class="hint">如果重启后找不到订单，先核对这个路径——说明启动方式连错了数据库</span></p>' +
        '<p>模块规划：订单管理 → 开料排版 → 分拣打包 → AI 工具 → 收货发货 → 采购/报表（按 PRD 逐步交付）</p>' +
        '<p>服务器时间：' + esc(h.time) + '</p>' +
        '<p class="hint">数据每日自动备份保留 30 天。更新系统：服务器上双击 app\\deploy\\更新系统.bat（老版本自动归档）；' +
        '出问题双击 回滚系统.bat 一键退回老版本，数据目录永远不受更新影响。</p></div>';
    });
  }

  boot();
})();
