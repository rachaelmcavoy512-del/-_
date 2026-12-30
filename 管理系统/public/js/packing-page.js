/* ============================================================
 * 分拣打包模块（M5 Phase2 v2）—— 工厂管理系统内置版
 * 对标老打包软件（Dabao V32）功能全集：
 *   扫码打包（扫码记录/部分数量/模糊匹配/语音/蜂鸣）
 *   M1-77 起「打捆包装」页合并入「扫码打包」：订单信息条（五金/备注/解锁）+ 已打捆旁导出清单
 *   板件管理（搜索/筛选/编辑/手工加板/删板/单张与批量标签）
 *   标签报表（订单汇总/捆包明细/批量打印全部标签）
 *   系统设置（纸皮尺寸/每捆层数/捆包标签尺寸）
 * 订单元信息：五金状态/打包备注/打包完成自动锁定（解锁需管理员）
 * 标签：板件标签 = 排版标签同一渲染引擎（LabelJpg 885×531，清单全字段）；
 *       捆包标签 = 老打包软件 printLabel 原版式（100×100，区域/名称/尺寸/数/条码，超行自动分页）
 * ============================================================ */
(function () {
  'use strict';
  let main = null, orderId = null, order = null, active = false;
  let panels = [], bundles = [], draft = null, meta = null;
  let settings = { cardboard_length: 2500, cardboard_width: 1200, max_layers: 3, bundle_label_w: 100, bundle_label_h: 100 };
  let tab = 'scan';
  let packer = '', voiceOn = true;
  const PACKER_KEY = 'fms_pack_packer', PACKERS_KEY = 'fms_pack_packers';
  try { packer = localStorage.getItem(PACKER_KEY) || ''; } catch (e) { }
  function packersHistory() { try { return JSON.parse(localStorage.getItem(PACKERS_KEY) || '[]') || []; } catch (e) { return []; } }
  function persistPacker(name) { try { localStorage.setItem(PACKER_KEY, name || ''); } catch (e) { } }
  function rememberPacker(name) {
    name = String(name || '').trim();
    persistPacker(name);
    if (!name) return;
    try {
      const h = packersHistory().filter(x => x !== name);
      h.unshift(name);
      localStorage.setItem(PACKERS_KEY, JSON.stringify(h.slice(0, 8)));
    } catch (e) { }
  }
  /* 语音播报模板（全厂共用，系统设置可配）：{柜体} {名称} {板号} {数量} {板件备注} {本捆累计}
     字段来源=打包导入的清单行：柜体=cabinet（单元柜名称）、名称=name（板件名称）、板号=panel_no（产品板号）、板件备注=note */
  function voiceTemplate() { return (settings && settings.voice_template != null) ? settings.voice_template : '{柜体}，{名称}'; }
  function buildSpeakText(p, qtyIn) {
    if (!p) return '';
    return voiceTemplate()
      .replace(/{柜体}/g, p.cabinet || '')
      .replace(/{名称}/g, p.name || '')
      .replace(/{板号}/g, p.panel_no || p.pid || '')
      .replace(/{数量}/g, String(qtyIn || 1))
      .replace(/{板件备注}/g, p.note || '')
      .replace(/{本捆累计}/g, String(draftItems().reduce((s, x) => s + x.qtyIn, 0)))
      .replace(/^[，,、\s]+|[，,、\s]+$/g, '');
  }
  function speakPanel(p, qtyIn) { speak(buildSpeakText(p, qtyIn)); }
  let scanEntries = [];        // 本次扫码作业记录（本地回显，服务端真身在草稿捆里）
  let myRole = '';
  let pkRenderSeq = 0;         /* M1-92 切页渲染序号：离开/重进即作废旧异步回调，防止切页后读不到 #pk-kw 报 null.value */
  let pkListCache = null;      /* M1-100 切页秒开：缓存上次 /api/pack/orders 列表，进页面先直出再静默拉最新 */
  const PK_FE_VERSION = (typeof window !== 'undefined' && window.FMS_FE_VERSION) || '200m21';   // 前端版本号：页头可见，用于排查浏览器缓存（旧页面会显示旧号）
  const fstateScan = { conds: [], logic: 'and' };      // 扫码页多条件筛选状态（切页保留）
  const fstateBundle = { conds: [], logic: 'and' };    // M1-75：已打捆列表「查板件在哪一捆」筛选状态
  let scanMoreOpen = false;                            // M1-79：顶栏「更多操作」展开状态
  let scanFilterOpen = false;                          // M1-79：待打包「更多筛选」展开状态
  let bundleFilterOpen = false;                        // M1-79：已打捆「查板件在哪一捆」展开状态
  const VOICE_KEY = 'fms_pack_voice';
  try { voiceOn = localStorage.getItem(VOICE_KEY) !== '0'; } catch (e) { }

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
    t._timer = setTimeout(function () { t.style.display = 'none'; }, 3200);
  }
  /* 扫码结果大字提示条（车间远看/戴手套也看得清）：ok=绿 err=红 warn=黄，保持到下一次扫码 */
  function setBanner(kind, msg) {
    const b = $('pk-scanbanner');
    if (!b) return;
    if (!kind) { b.style.display = 'none'; return; }
    b.className = 'pk-banner pk-banner-' + kind;
    b.innerHTML = msg;
    b.style.display = 'block';
  }
  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.json != null) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    const r = await fetch(path, init);
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) { const err = new Error(data.error || ('HTTP ' + r.status)); err.status = r.status; throw err; }
    return data;
  }
  function speak(text) {
    if (!voiceOn || !window.speechSynthesis) return;
    try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch (e) { }
  }
  let _audioCtx = null;
  function playBeep(kind) {
    if (!voiceOn) return;
    try {
      _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const ctx = _audioCtx, now = ctx.currentTime;
      const notes = kind === 'ok' ? [880, 1320] : kind === 'warn' ? [660, 660] : [220, 160];
      notes.forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = f;
        osc.connect(gain); gain.connect(ctx.destination);
        const t0 = now + i * 0.12;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
        osc.start(t0); osc.stop(t0 + 0.12);
      });
    } catch (e) { }
  }
  function typeTag(type) {
    if (!type) return '<span class="hint">未导入</span>';
    const cls = type === '油漆' ? 'orange' : type === '免漆' ? 'blue' : 'red';
    return '<span class="tag ' + cls + '">' + esc(type) + '</span>';
  }
  function bundleNoStr(no) { return 'B' + String(no).padStart(3, '0'); }
  function totalPacked() { return panels.reduce((s, p) => s + Math.min(p.packed_qty, p.qty), 0); }
  function totalCount() { return panels.reduce((s, p) => s + p.qty, 0); }
  function draftItems() { return draft ? JSON.parse(draft.panels_json || '[]') : []; }
  function allDone() { return panels.length > 0 && panels.every(p => p.status === '已打包'); }
  function orderType() {
    const mats = new Set();
    panels.forEach(p => {
      const m = String(p.material || '');
      if (/木皮|混油/.test(m)) mats.add('油漆');
      else if (/免漆/.test(m)) mats.add('免漆');
    });
    return mats.size === 0 ? '' : (mats.size === 1 ? Array.from(mats)[0] : '混合');
  }

  /* ---------------- 扫码匹配（移植老软件 matchPanelByCode） ---------------- */
  function extractCodeCandidates(raw) {
    const out = [];
    const add = v => { const s = String(v == null ? '' : v).trim(); if (s) out.push(s); };
    add(raw);
    try {
      const obj = JSON.parse(raw);
      const walk = v => {
        if (v == null) return;
        if (typeof v === 'string' || typeof v === 'number') add(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (typeof v === 'object') Object.keys(v).forEach(k => { add(k); walk(v[k]); });
      };
      walk(obj);
    } catch (e) { }
    String(raw).split(/[|,，;；\s]+/).forEach(add);
    return out.filter((v, i) => out.indexOf(v) === i);
  }
  function matchPanelByCode(code, list) {
    const cands = extractCodeCandidates(code);
    const norm = s => String(s == null ? '' : s).trim().toUpperCase();
    const getters = [p => p.barcode, p => p.qrcode, p => p.panel_no, p => p.pid];
    for (const getter of getters) {
      for (const c of cands) {
        const hit = list.find(p => { const v = getter(p); return v && norm(v) === norm(c); });
        if (hit) return { panel: hit };
      }
    }
    const matches = [];
    list.forEach(p => {
      getters.forEach(g => {
        const v = norm(g(p));
        if (v.length < 3) return;
        for (const c of cands) {
          const cu = norm(c);
          if (cu.length < 3) continue;
          if (cu === v || cu.includes(v) || v.includes(cu)) matches.push({ id: p.id, score: v.length });
        }
      });
    });
    if (!matches.length) return null;
    const top = Math.max.apply(null, matches.map(m => m.score));
    const topIds = Array.from(new Set(matches.filter(m => m.score === top).map(m => m.id)));
    if (topIds.length === 1) return { panel: list.find(p => p.id === topIds[0]) };
    return { ambiguous: true };
  }

  /* ---------------- 列配置与多条件筛选（对标老软件高级筛选） ---------------- */
  /* 列=原始清单字段（字段名与导入清单一致），src_json 里才有的字段走 srcOf 取 */
  function srcOf(p) {
    if (p._srcCache !== undefined) return p._srcCache;
    let s = {};
    try { s = JSON.parse(p.src_json || '{}') || {}; } catch (e) { }
    p._srcCache = s;
    return s;
  }
  function edgeStr(p) {
    let e = p.edge;
    if ((!e || e === '[]' || e === '') && p.src_json) e = srcOf(p).edge || [];
    if (typeof e === 'string') { try { e = JSON.parse(e); } catch (er) { e = []; } }
    if (!Array.isArray(e)) e = [];
    return e.map(v => v || '0').join('/') || '';
  }
  const PK_COL_DEFS = [
    { key: 'area', label: '区域', get: p => p.module || p.cabinet || '' },
    { key: 'module', label: '模块名称', get: p => p.module || '' },
    { key: 'cabinet', label: '单元柜名称', get: p => p.cabinet || '' },
    { key: 'panel_no', label: '产品板号', get: p => p.panel_no || '' },
    { key: 'name', label: '板件名称', get: p => p.name || '' },
    { key: 'L', label: '长度', get: p => p.L },
    { key: 'W', label: '宽度', get: p => p.W },
    { key: 'T', label: '厚度', get: p => p.T || '' },
    { key: 'qty', label: '数量', get: p => p.qty },
    { key: 'color', label: '颜色', get: p => p.color || '' },
    { key: 'material', label: '材质', get: p => p.material || '' },
    { key: 'grain', label: '纹理', get: p => p.grain || srcOf(p).grain || '' },
    { key: 'qrcode', label: '数字条码', get: p => p.qrcode || p.barcode || '' },
    { key: 'barcode', label: '条形码', get: p => p.barcode || p.qrcode || '' },
    { key: 'edge', label: '封边工艺', get: edgeStr },
    { key: 'finish', label: '成品尺寸', get: p => (p.finish_l && p.finish_w) ? p.finish_l + '×' + p.finish_w : '' },
    { key: 'finishL', label: '成品长', get: p => p.finish_l || 0 },
    { key: 'finishW', label: '成品宽', get: p => p.finish_w || 0 },
    { key: 'slot', label: '开槽', get: p => p.slot || srcOf(p).slot || '' },
    { key: 'holes', label: '开孔', get: p => p.holes || srcOf(p).holes || '' },
    { key: 'special', label: '是否异形', get: p => p.special ? '是' : '' },
    { key: 'sets', label: '套数', get: p => p.sets || srcOf(p).sets || '' },
    { key: 'note', label: '板件备注', get: p => p.note || '' },
    { key: 'cabNote', label: '柜体备注', get: p => p.cabNote || srcOf(p).cabNote || '' },
    { key: 'orderName', label: '订单名', get: p => (meta && meta.order_name_src) || srcOf(p).orderName || '' },
    { key: 'customer', label: '客户名称', get: p => (order && order.customer) || '' },
  ];
  const PK_COLS_DEFAULT = ['area', 'name', 'L', 'W', 'T', 'qty', 'qrcode', 'note'];
  const COLS_KEY = 'fms_pack_cols_v2';   // v2 字段集变化，重新给默认列
  /* 订单列表（picker）分页与列宽：独立 key，不与待打包列配置混用 */
  const PK_SIZE_KEY = 'fms_pk_pagesize', PK_COLW_KEY = 'fms_pk_colw';
  function pkSavedColw() { try { return JSON.parse(localStorage.getItem(PK_COLW_KEY) || '{}') || {}; } catch (e) { return {}; } }
  let visibleCols = null;
  function loadVisibleCols() {
    if (visibleCols) return visibleCols;
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) || 'null');
      if (Array.isArray(saved) && saved.length) visibleCols = saved.filter(k => PK_COL_DEFS.some(d => d.key === k));
    } catch (e) { }
    if (!visibleCols || !visibleCols.length) visibleCols = PK_COLS_DEFAULT.slice();
    return visibleCols;
  }
  function saveVisibleCols() { try { localStorage.setItem(COLS_KEY, JSON.stringify(visibleCols)); } catch (e) { } }
  /* 列宽：拖拽表头右缘调整，松手自动保存（localStorage，两张表共用） */
  const COLW_KEY = 'fms_pack_colw_v1';
  let colWidths = null;
  function loadColWidths() {
    if (colWidths) return colWidths;
    try { colWidths = JSON.parse(localStorage.getItem(COLW_KEY) || '{}') || {}; } catch (e) { colWidths = {}; }
    return colWidths;
  }
  function saveColWidths(w) { colWidths = w; try { localStorage.setItem(COLW_KEY, JSON.stringify(w)); } catch (e) { } }
  /* 渲染表头：withChk=false 时不渲染勾选列（扫码页已取消勾选框）；有保存宽度则固定布局，并给数据列挂拖拽手柄 */
  function renderColsHead(table, cols, opsLabel, withChk) {
    const thead = table.querySelector('thead tr');
    if (!thead) return;
    if (withChk === undefined) withChk = true;
    const saved = loadColWidths();
    const keys = (withChk ? ['__chk'] : []).concat(cols.map(c => c.key)).concat(['__ops']);
    const hasWidths = cols.every(c => saved[c.key]);
    const colW = k => k === '__chk' ? 28 : (k === '__ops' ? Math.max(saved[k] || 0, 132) : (saved[k] || 120));
    thead.innerHTML = (withChk ? '<th data-colw="__chk" style="width:28px' + (saved.__chk ? ';' + saved.__chk + 'px' : '') + '"></th>' : '') +
      cols.map(c => '<th data-colw="' + c.key + '"' + (hasWidths && saved[c.key] ? ' style="width:' + saved[c.key] + 'px"' : '') + '>' + c.label + '</th>').join('') +
      '<th data-colw="__ops" class="pk-fix-r" style="min-width:132px">' + (opsLabel || '操作') + '</th>';
    const table_el = table;
    if (hasWidths) {
      let cg = table_el.querySelector('colgroup');
      if (!cg) { cg = document.createElement('colgroup'); table_el.insertBefore(cg, table_el.firstChild); }
      cg.innerHTML = keys.map(k => '<col style="width:' + colW(k) + 'px">').join('');
      table_el.style.tableLayout = 'fixed';
    } else {
      const cg = table_el.querySelector('colgroup');
      if (cg) cg.remove();
      table_el.style.tableLayout = 'auto';
    }
    // 拖拽手柄
    thead.querySelectorAll('th[data-colw]').forEach(th => {
      const key = th.getAttribute('data-colw');
      if (key === '__chk') return;
      const grip = document.createElement('div');
      grip.className = 'col-grip';
      grip.title = '拖动调整列宽（自动保存）';
      if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative';
      th.appendChild(grip);
      grip.addEventListener('mousedown', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        const ths = Array.prototype.slice.call(thead.querySelectorAll('th'));
        const idx = ths.indexOf(th);
        const startWidths = ths.map(t => t.getBoundingClientRect().width);
        // 切固定布局，锁住其它列
        let cg = table_el.querySelector('colgroup');
        if (!cg) { cg = document.createElement('colgroup'); table_el.insertBefore(cg, table_el.firstChild); }
        cg.innerHTML = startWidths.map(w => '<col style="width:' + w + 'px">').join('');
        table_el.style.tableLayout = 'fixed';
        const startX = ev.clientX, startW = startWidths[idx];
        function move(e2) {
          const w = Math.max(36, startW + (e2.clientX - startX));
          cg.children[idx].style.width = w + 'px';
        }
        function up() {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          const w = {};
          keys.forEach((k, i) => { w[k] = Math.round(parseFloat(cg.children[i].style.width) || startWidths[i]); });
          saveColWidths(w);
        }
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    });
  }
  function colConfigModal(onDone) {
    let cur = loadVisibleCols().slice();
    function apply() { visibleCols = cur.slice(); saveVisibleCols(); if (onDone) onDone(); }
    function bodyHtml() {
      // 显示顺序 = 已选列按当前顺序在前，未选列按定义顺序在后；已选列可上下移动
      const rows = [];
      cur.forEach(k => { const d = PK_COL_DEFS.find(x => x.key === k); if (d) rows.push({ d, on: true }); });
      PK_COL_DEFS.forEach(d => { if (cur.indexOf(d.key) < 0) rows.push({ d, on: false }); });
      return '<div class="pk-form-note" style="max-height:300px">' + rows.map((r, i) =>
        '<div class="pk-editrow">' +
        '<label style="display:flex;align-items:center;gap:6px;flex:1">' +
        '<input type="checkbox" data-col="' + r.d.key + '"' + (r.on ? ' checked' : '') + '> ' + r.d.label + '</label>' +
        (r.on ? '<button class="np-btn sm" data-move="up" data-i="' + i + '"' + (i === 0 ? ' disabled' : '') + ' title="上移">↑</button>' +
          '<button class="np-btn sm" data-move="down" data-i="' + i + '"' + (i === cur.length - 1 ? ' disabled' : '') + ' title="下移">↓</button>' : '') +
        '</div>').join('') + '</div>' +
        '<p class="hint" style="margin:8px 0 0">勾选显示、↑↓移动顺序，每一步自动保存；列宽在表头右缘拖拽调整，同样自动保存。</p>';
    }
    openModal('设置显示列（原始清单全部字段）', '<div id="pk-colbody">' + bodyHtml() + '</div>', () => {
      apply(); closeModal(); toast('显示列已保存');
    });
    const bodyEl = main.querySelector('#pk-colbody');
    if (!bodyEl) return;
    const rerender = () => { bodyEl.innerHTML = bodyHtml(); };
    bodyEl.addEventListener('change', e => {
      const key = e.target.getAttribute && e.target.getAttribute('data-col');
      if (!key) return;
      if (e.target.checked) { if (cur.indexOf(key) < 0) cur.push(key); }
      else cur = cur.filter(k => k !== key);
      if (!cur.length) { toast('至少保留一列', 1); e.target.checked = true; cur.push(key); }
      apply(); rerender();
    });
    bodyEl.addEventListener('click', e => {
      const btn = e.target.closest && e.target.closest('[data-move]');
      if (!btn) return;
      const i = parseInt(btn.getAttribute('data-i'), 10), dir = btn.getAttribute('data-move');
      const j = dir === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= cur.length) return;
      const t = cur[i]; cur[i] = cur[j]; cur[j] = t;
      apply(); rerender();
    });
  }
  /* 筛选字段 = 原始清单全部字段（用户 2026-12-11：清单所有字段都可以搜索）。
     直接复用 PK_COL_DEFS 的取值函数；数量=剩余数量（qty-packed，与旧筛选语义一致）。
     老页面保存的筛选 key（name/cabinet/material/…）都在字段集内，完全兼容。 */
  const PK_NUM_FIELD_KEYS = ['L', 'W', 'T', 'qty', 'finishL', 'finishW'];
  const PK_FILTER_FIELDS = PK_COL_DEFS
    .filter(d => d.key !== 'finish')   // 成品尺寸拆成 finishL/finishW 数字筛选，组合文本列不进筛选
    .map(d => ({
      key: d.key,
      label: d.label,
      type: PK_NUM_FIELD_KEYS.indexOf(d.key) >= 0 ? 'num' : 'text',
      get: d.key === 'qty' ? (p => p.qty - p.packed_qty) : d.get,
    }));
  const PK_OPS_TEXT = [['contains', '包含'], ['notcontains', '不包含'], ['eq', '等于'], ['ne', '不等于'], ['empty', '为空'], ['notempty', '不为空']];
  const PK_OPS_NUM = [['eq', '='], ['ne', '≠'], ['gt', '>'], ['ge', '≥'], ['lt', '<'], ['le', '≤'], ['between', '介于'], ['empty', '为空'], ['notempty', '不为空']];
  function evalCond(c, p) {
    const f = PK_FILTER_FIELDS.find(x => x.key === c.field);
    if (!f) return true;
    const raw = f.get ? f.get(p) : (p[c.field] != null ? String(p[c.field]) : '');
    if (c.op === 'empty') return String(raw || '').trim() === '';
    if (c.op === 'notempty') return String(raw || '').trim() !== '';
    if (f.type === 'num') {
      const v = Number(raw) || 0;
      if (c.op === 'between') { const a = Number(c.val) || 0, b = Number(c.val2) || 0; return v >= Math.min(a, b) && v <= Math.max(a, b); }
      const t = Number(c.val) || 0;
      if (c.op === 'eq') return v === t;
      if (c.op === 'ne') return v !== t;
      if (c.op === 'gt') return v > t;
      if (c.op === 'ge') return v >= t;
      if (c.op === 'lt') return v < t;
      if (c.op === 'le') return v <= t;
      return true;
    }
    const s = String(raw || ''), t = String(c.val || '');
    if (c.op === 'contains') return s.indexOf(t) >= 0;
    if (c.op === 'notcontains') return s.indexOf(t) < 0;
    if (c.op === 'eq') return s === t;
    if (c.op === 'ne') return s !== t;
    return true;
  }
  function filterPanels(fs, list) {
    if (!fs.conds.length) return list;
    return list.filter(p => {
      const rs = fs.conds.map(c => evalCond(c, p));
      return fs.logic === 'or' ? rs.some(Boolean) : rs.every(Boolean);
    });
  }
  function renderFilterBar(containerId, fs, onChange) {
    const box = typeof containerId === "string" ? $(containerId) : containerId;
    if (!box || !box.querySelectorAll) return;
    if (!box) return;
    let html = '<div class="pk-filter">';
    fs.conds.forEach((c, i) => {
      const f = PK_FILTER_FIELDS.find(x => x.key === c.field) || PK_FILTER_FIELDS[0];
      const ops = f.type === 'num' ? PK_OPS_NUM : PK_OPS_TEXT;
      const noVal = c.op === 'empty' || c.op === 'notempty';
      html += '<div class="pk-frow"><span class="hint">#' + (i + 1) + '</span>' +
        '<select data-fi="' + i + '" data-fk="field">' + PK_FILTER_FIELDS.map(x => '<option value="' + x.key + '"' + (x.key === c.field ? ' selected' : '') + '>' + x.label + '</option>').join('') + '</select>' +
        '<select data-fi="' + i + '" data-fk="op">' + ops.map(o => '<option value="' + o[0] + '"' + (o[0] === c.op ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
        (noVal ? '' : '<input data-fi="' + i + '" data-fk="val" placeholder="' + (f.type === 'num' ? '数字' : '文字') + '" value="' + esc(c.val || '') + '">' +
          (c.op === 'between' ? '<input data-fi="' + i + '" data-fk="val2" placeholder="到" value="' + esc(c.val2 || '') + '">' : '')) +
        '<a class="lnk" data-fdel="' + i + '" style="color:#d4380d">✕</a></div>';
    });
    html += '<div class="pk-frow2">' +
      '<button class="np-btn sm" data-fadd>➕ 添加条件</button>' +
      '<button class="np-btn sm" data-fclear>重置</button>' +
      '<span style="flex:1"></span>' +
      '<span class="hint">多条件之间：</span>' +
      '<button class="np-btn sm' + (fs.logic === 'and' ? ' pri' : '') + '" data-logic="and">全部满足</button>' +
      '<button class="np-btn sm' + (fs.logic === 'or' ? ' pri' : '') + '" data-logic="or">任一满足</button>' +
      '</div></div>';
    box.innerHTML = html;
    box.querySelectorAll('select[data-fi]').forEach(el => {
      // 字段/运算符切换：会改变输入框类型，需要重建筛选条（select 无输入焦点问题）
      el.onchange = () => {
        const i = parseInt(el.getAttribute('data-fi'), 10);
        const k = el.getAttribute('data-fk');
        fs.conds[i][k] = el.value;
        if (k === 'field') { fs.conds[i].op = (PK_FILTER_FIELDS.find(x => x.key === el.value) || {}).type === 'num' ? 'ge' : 'contains'; fs.conds[i].val = ''; fs.conds[i].val2 = ''; }
        renderFilterBar(box, fs, onChange);
        onChange();
      };
    });
    box.querySelectorAll('input[data-fi]').forEach(el => {
      // ★ 修输入 bug（2026-12-11）：值输入只更新状态、不重建筛选条——此前每敲一键就 innerHTML 重建，
      //   输入框焦点丢失导致不能连续输入、中文输入法被组合打断。onChange 回调只重渲染列表区，不碰筛选条。
      el.oninput = () => {
        const i = parseInt(el.getAttribute('data-fi'), 10);
        const k = el.getAttribute('data-fk');
        fs.conds[i][k] = el.value;
        onChange();
      };
    });
    box.querySelectorAll('[data-fdel]').forEach(a => {
      a.onclick = () => { fs.conds.splice(parseInt(a.getAttribute('data-fdel'), 10), 1); renderFilterBar(box, fs, onChange); onChange(); };
    });
    const add = box.querySelector('[data-fadd]');
    if (add) add.onclick = () => { fs.conds.push({ field: 'name', op: 'contains', val: '', val2: '' }); renderFilterBar(box, fs, onChange); onChange(); };
    const clear = box.querySelector('[data-fclear]');
    if (clear) clear.onclick = () => { fs.conds = []; renderFilterBar(box, fs, onChange); onChange(); };
    box.querySelectorAll('[data-logic]').forEach(b => {
      b.onclick = () => { fs.logic = b.getAttribute('data-logic'); renderFilterBar(box, fs, onChange); onChange(); };
    });
  }

  /* ---------------- 标签：板件标签 = 排版标签（逐参数一致） ---------------- */
  function grainSeqMap() {
    const byGroup = {};
    panels.forEach(p => {
      const gg = String(p.grain_group || '');
      if (!gg) return;
      (byGroup[gg] = byGroup[gg] || []).push(String(p.pid || p.id));
    });
    const map = {};
    Object.keys(byGroup).forEach(gg => {
      byGroup[gg].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
      byGroup[gg].forEach((pid, i) => { map[pid] = i + 1; });
    });
    return map;
  }
  function panelSrc(p) {
    // 完整清单行：导入时存的 src_json 优先；手工板从列字段重建
    if (p.src_json && p.src_json !== '{}') {
      try { return JSON.parse(p.src_json); } catch (e) { }
    }
    let edge = [];
    try { edge = JSON.parse(p.edge || '[]'); } catch (e) { }
    return {
      name: p.name, cabinet: p.cabinet, module: p.module || '', material: p.material, color: p.color,
      grain: p.grain || '', note: p.note, productNo: p.panel_no || '',
      finishL: p.finish_l || 0, finishW: p.finish_w || 0, edge: edge,
      T: Number(p.T) || 0, qrcode: p.qrcode, barcode: p.barcode,
      orderName: (meta && meta.order_name_src) || (order ? order.order_no : ''), cabNote: '', special: !!p.special,
    };
  }
  function printPanelLabels(list, opts) {
    // ★ 与开料排版页「打印标签」完全同一条代码路径：
    //   jobs 队列 → 分块异步渲染 → 同一 canvas → 同参数调用 LabelJpg.renderLabel → buildImgDoc 打印
    //   src=完整清单行（导入时存入 src_json，与排版导入的行同构），extra 四项同源
    opts = opts || {};
    const gsMap = grainSeqMap();
    const jobs = [];
    const emptyRows = [];
    list.forEach(p => {
      const src = panelSrc(p);
      // 防呆：清单字段全空（旧版导入的数据）不打空白标签，给出明确指引
      if (!String(src.name || '').trim() && !String(src.material || '').trim() && !String(src.productNo || p.panel_no || '').trim() && !String(src.note || '').trim()) {
        emptyRows.push(p);
        return;
      }
      const copies = Math.max(1, parseInt(opts.copies || p.qty, 10) || 1);
      for (let i = 0; i < copies; i++) {
        jobs.push({
          row: src,
          p: { name: src.name || p.name, w: p.L, h: p.W },
          thickness: src.T || p.T || '',
          material: (src.T != null && src.T !== '' ? src.T + 'mm' + (src.material || '') : (src.material || p.material || '')),
          orderName: src.orderName || (meta && meta.order_name_src) || (order ? order.order_no : ''),
          labelId: src.qrcode || src.barcode || p.qrcode || p.barcode || '',
          grainSeq: gsMap[String(src.pid || p.pid)] || '',
        });
      }
    });
    if (emptyRows.length === list.length) {
      toast('板件缺清单字段（旧版导入的数据）——请先点「导入打包板件」重新导入再打标签', 1);
      return;
    }
    if (emptyRows.length) toast('有 ' + emptyRows.length + ' 种板件缺清单字段已跳过（建议重新导入补全）', 1);
    if (!jobs.length) { toast('没有可打印的板件', 1); return; }
    const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
    const ctx = cv.getContext('2d');
    const imgs = [];
    let i = 0;
    (function next() {
      const t0 = Date.now();
      try {
        while (i < jobs.length && Date.now() - t0 < 40) {
          const j = jobs[i++];
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.textAlign = 'left';
          LabelJpg.renderLabel(j.p, j.row, ctx, 885, 531, {
            thickness: j.thickness,
            material: j.material,
            orderName: j.orderName,
            labelId: j.labelId,
            grainSeq: j.grainSeq,
          });
          imgs.push('<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">');
        }
      } catch (err) { toast('标签生成失败：' + err.message, 1); return; }
      if (i < jobs.length) { toast('正在生成标签 ' + i + ' / ' + jobs.length + ' …'); setTimeout(next, 0); return; }
      Labels.printHTML(Labels.buildImgDoc(imgs));
      toast('已发送 ' + imgs.length + ' 张板件标签到打印（与排版标签同版式）');
    })();
  }
  function printAllPanelLabels() {
    const list = panels.filter(p => p.qty - p.packed_qty > 0);
    if (!list.length) { toast('没有待打包的板件', 1); return; }
    const total = list.reduce((s, p) => s + (p.qty - p.packed_qty), 0);
    if (!confirm('共 ' + list.length + ' 种板件，按剩余数量共 ' + total + ' 张板件标签，确定全部打印吗？')) return;
    printPanelLabels(list.map(p => ({ src_json: p.src_json, name: p.name, L: p.L, W: p.W, T: p.T, material: p.material, color: p.color, cabinet: p.cabinet, module: p.module, note: p.note, panel_no: p.panel_no, pid: p.pid, qrcode: p.qrcode, barcode: p.barcode, finish_l: p.finish_l, finish_w: p.finish_w, edge: p.edge, grain: p.grain, grain_group: p.grain_group, qty: p.qty - p.packed_qty })));
  }
  /* 捆包标签明细行：尺寸=成品长×成品宽（优先数据库最新板件行 finish，旧快照缺失回退开料 L×W） */
  function bundleRowsOf(b) {
    const byId = {};
    panels.forEach(p => { byId[p.id] = p; });
    return JSON.parse(b.panels_json || '[]').map(x => {
      const live = byId[x.panelId];
      const fl = Number((live && live.finish_l) || x.finishL || 0), fw = Number((live && live.finish_w) || x.finishW || 0);
      return {
        area: x.area || x.module || x.cabinet || '', name: x.name,
        size: (fl > 0 && fw > 0) ? fl + '×' + fw : (x.L + '×' + x.W),
        qty: x.qtyIn, barcode: x.barcode || x.qrcode || '',
      };
    });
  }
  /* 区域大数字：取各区域名的前导数字、去前导零（003沙发背景→3），多区域用 | 连接（3|5）；无数字前缀的区域忽略 */
  function bundleAreaDigits(b) {
    const areas = [];
    JSON.parse(b.panels_json || '[]').forEach(x => {
      const a = String(x.area || x.module || x.cabinet || '').trim();
      if (a && areas.indexOf(a) < 0) areas.push(a);
    });
    const digits = areas.map(a => { const m = a.match(/^(\d+)/); return m ? String(parseInt(m[1], 10)) : ''; }).filter(Boolean);
    return digits.join('|');
  }
  /* 区域数字水印：正中央、纯黑细线空心、整串按宽度硬约束等比缩（不设下限，绝不出标签）。
     缩放公式：vw=字数×46+30（viewBox 宽）；hmm=min(67×f, 可用宽×130/vw)；wmm=hmm×vw/130。
     宽度上限=标签宽−10×f（默认100mm→90mm），所以 wmm 恒 ≤ 可用宽，再长的串也只是变扁，不会出框。
     线宽固定 2/130≈1.5% 字号（板件标签水印同款细线）。 */
  function bundleWatermark(bigNum, W, H) {
    if (!bigNum) return null;
    const f = Math.min(W || 100, H || 100) / 100;
    const vw = String(bigNum).length * 46 + 30;
    const maxW = (W || 100) - 10 * f;
    const maxH = 67 * f;
    const hmm = Math.min(maxH, maxW * 130 / vw);
    const wmm = hmm * vw / 130;
    const svg = '<svg class="wm" width="' + wmm.toFixed(2) + 'mm" height="' + hmm.toFixed(2) +
      'mm" viewBox="0 0 ' + vw + ' 130"><text x="' + (vw / 2) + '" y="108" text-anchor="middle" ' +
      'font-family="Arial,sans-serif" font-weight="bold" font-size="130" fill="none" stroke="#000" ' +
      'stroke-width="2">' + String(bigNum).replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text></svg>';
    return { vw: vw, wmm: Number(wmm.toFixed(2)), hmm: Number(hmm.toFixed(2)), svg: svg };
  }
  function bundleLabelPayloads(list) {
    const sorted = list.slice().sort((a, b) => a.bundle_no - b.bundle_no);
    return sorted.map((b, idx) => ({
      title: bundleNoStr(b.bundle_no) + ' ' + ((meta && meta.order_name_src) || order.order_no || ''),
      orderNo: order.order_no || '', customer: order.customer || '',
      bigNum: bundleAreaDigits(b),
      /* 包数=捆号本身（B005→第5包，业务真源）；不能用打印列表下标——单捆打印时下标恒为 0 会永远显示「第1包」 */
      packNo: (function () { const n = parseInt(b.bundle_no, 10); return isNaN(n) ? idx + 1 : n; })(),
      panelCount: JSON.parse(b.panels_json || '[]').reduce((s, x) => s + x.qtyIn, 0),
      panels: bundleRowsOf(b),
    }));
  }
  function printBundleLabels(list) {
    if (!list.length) { toast('没有可打印的捆包', 1); return; }
    const W = Number(settings.bundle_label_w) || 100, H = Number(settings.bundle_label_h) || 100;
    const f = Math.min(W, H) / 100;
    const pad = (3 * f).toFixed(1), titleFs = (6 * f).toFixed(1), rowFs = (3.4 * f).toFixed(1), tblFs = (2.7 * f).toFixed(1), cellPad = (0.6 * f).toFixed(1);
    const payloads = bundleLabelPayloads(list);
    /* 中央水印：在 outer 侧算好 SVG（含宽度硬约束），注入 payload 供打印窗直接插入 DOM */
    payloads.forEach(p => { p.wm = bundleWatermark(p.bigNum, W, H); });
    const payload = JSON.stringify({ W, H, pad, titleFs, rowFs, tblFs, cellPad, f, list: payloads })
      .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const w = window.open('', '_blank');
    if (!w) { toast('浏览器拦截了打印窗口，请允许本站弹出窗口后重试', 1); return; }
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>捆包标签 ' + payloads.length + ' 捆</title>' +
      '<style>' +
      '@page { size: ' + W + 'mm ' + H + 'mm; margin: 0; }' +
      '* { box-sizing: border-box; } html,body{margin:0;padding:0;} body{font-family:"Microsoft YaHei",Arial;}' +
      '.measure{position:absolute;left:-9999px;top:0;}' +
      '.label{width:' + W + 'mm;height:' + H + 'mm;border:0.4mm solid #000;padding:' + pad + 'mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page;position:relative;}' +
      '.label-auto{width:' + W + 'mm;border:0.4mm solid #000;padding:' + pad + 'mm;display:flex;flex-direction:column;}' +
      '.label.last{page-break-after:auto;break-after:auto;}' +
      '.title{font-size:' + titleFs + 'mm;font-weight:bold;text-align:center;border-bottom:0.4mm solid #000;padding-bottom:' + (1.2 * f).toFixed(1) + 'mm;margin-bottom:' + (1.2 * f).toFixed(1) + 'mm;word-break:break-all;}' +
      /* 区域大数字=正中央细线空心水印（2026-12-22 定稿，板件标签水印同款：纯黑 stroke、线宽≈字号1.5%）：
         热敏纸只认黑白，浅灰会消失→数字必须纯黑；SVG stroke 空心是验证过的可靠路径（text-stroke 打印会丢）；
         水印绝对居中、z-index 压在文字上层（细线只从字缝穿过，不挡阅读）；整串宽度硬约束等比缩，绝不出标签 */
      '.area-row{display:flex;align-items:flex-start;}' +
      '.wm{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:3;line-height:1;pointer-events:none;}' +
      /* 明细页码：文档流内 4mm 右对齐行，margin-top:auto 把剩余空白推到表格与页码之间，
         页码紧贴标签底部（仅留 padding），不压条码、不出框；行高与测量模板预留同高 */
      '.pgno{height:' + (4 * f).toFixed(1) + 'mm;flex-shrink:0;margin-top:auto;display:flex;align-items:flex-end;justify-content:flex-end;font-size:' + rowFs + 'mm;font-weight:bold;color:#000;}' +
      '.body{flex:1;display:flex;flex-direction:column;position:relative;}' +
      '.row{font-size:' + rowFs + 'mm;line-height:1.4;margin:' + (0.7 * f).toFixed(1) + 'mm 0;word-break:break-all;position:relative;z-index:2;} .row b{display:inline-block;}' +
      'table{width:100%;border-collapse:collapse;margin-top:' + (1 * f).toFixed(1) + 'mm;font-size:' + tblFs + 'mm;table-layout:fixed;position:relative;z-index:2;}' +
      'th,td{border:0.3mm solid #000;padding:' + cellPad + 'mm;text-align:left;word-break:break-all;overflow:hidden;}' +
      'td.bc{white-space:nowrap;}' +
      'th{background:rgba(240,240,240,0.45);}' +
      /* 打印窗顶部模板版本标记：仅屏幕可见（@media print 隐藏），用于一眼判断打印预览出自哪版模板——旧版/新版扯皮时看这里 */
      '.pv-tip{background:#fffbe6;color:#ad6800;padding:6px 10px;font-size:13px;border-bottom:1px solid #ffe58f;font-family:"Microsoft YaHei",Arial;}' +
      '@media print{.pv-tip{display:none;}}' +
      '</style></head><body>' +
      '<div class="pv-tip">📌 打印模板版本 ' + (window.FMS_FE_VERSION || '未知') + ' —— 此标记只在屏幕显示、不会印在标签上；如果这里的版本号比「关于系统」里的旧，请回主页面 Ctrl+F5 刷新后重新打印。</div>' +
      '<div id="measure" class="measure">' +
      '<div class="label" id="probe"><div class="body"></div></div>' +
      '<div class="label-auto" id="mMulti"><div class="title" id="tMulti">X</div><div class="body">' +
      '<div class="area-row"><div class="ar-l"><div class="row"><b>订单号:</b><span id="oMulti">X</span></div><div class="row"><b>包数:</b>第99包　板件：999件</div></div></div>' +
      '<div style="height:' + (4 * f).toFixed(1) + 'mm"></div>' +
      '<table><thead><tr><th style="width:22%">区域</th><th style="width:34%">名称</th><th style="width:18%">尺寸</th><th style="width:26%">条码</th></tr></thead><tbody id="bMulti"></tbody></table>' +
      '</div></div>' +
      '<div class="label-auto" id="mSingle"><div class="title" id="tSingle">X</div><div class="body">' +
      '<div class="area-row"><div class="ar-l"><div class="row"><b>订单号:</b><span id="oSingle">X</span></div><div class="row"><b>客户:</b><span id="cSingle">X</span></div><div class="row"><b>包数:</b>第99包　板件：999件</div></div></div>' +
      '<div style="height:' + (4 * f).toFixed(1) + 'mm"></div>' +
      '<table><thead><tr><th style="width:22%">区域</th><th style="width:34%">名称</th><th style="width:18%">尺寸</th><th style="width:26%">条码</th></tr></thead><tbody id="bSingle"></tbody></table>' +
      '</div></div></div><div id="out"></div>' +
      '<script>' +
      'window.__D__ = ' + payload + ';' +
      'function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c];});}' +
      'function rowHtml(p){return "<tr><td>"+esc(p.area)+"</td><td>"+esc(p.name)+"</td><td>"+esc(p.size)+"</td><td class=\\"bc\\">"+esc(p.barcode)+"</td></tr>";}' +
      'function run(){' +
      'var D=window.__D__;' +
      /* 测量模板必须填最长真实标题：旧版一直是占位「X」(一行)，长标题折成两行时多出约 6mm，
         导致每页行数多算、整页内容超出标签，页码被顶到条码上或掉出标签外 */
      'var tLong="";D.list.forEach(function(b){if((b.title||"").length>tLong.length)tLong=b.title;});' +
      'document.getElementById("tMulti").textContent=tLong||"X";' +
      'document.getElementById("tSingle").textContent=tLong||"X";' +
      /* 逐行量真实高度 + 逐捆贪心装箱：比「最长行高×行数」更精确，一页能塞到最满而不越界 */
      'var allPanels=[],offs=[];D.list.forEach(function(b){offs.push(allPanels.length);allPanels=allPanels.concat(b.panels);});' +
      'document.getElementById("bMulti").innerHTML=allPanels.map(rowHtml).join("");' +
      'var trs=document.getElementById("bMulti").querySelectorAll("tr"),hs=[];' +
      'for(var i=0;i<trs.length;i++)hs.push(trs[i].offsetHeight);' +
      'D.list.forEach(function(b,i){b._hs=hs.slice(offs[i],offs[i]+b.panels.length);});' +
      'var safety=Math.ceil(1*96/25.4);' +
      'document.getElementById("bMulti").innerHTML="";document.getElementById("bSingle").innerHTML="";' +
      'var Hpx=document.getElementById("probe").clientHeight;' +
      'var fixedMulti=document.getElementById("mMulti").offsetHeight;' +
      'var fixedSingle=document.getElementById("mSingle").offsetHeight;' +
      'var availMulti=Hpx-fixedMulti-safety,availSingle=Hpx-fixedSingle-safety;' +
      'function packRows(hs,avail){var sizes=[],cur=0,st=0;for(var k=0;k<hs.length;k++){' +
      'if(cur+hs[k]>avail&&k>st){sizes.push(k-st);st=k;cur=hs[k];}else{cur+=hs[k];}}sizes.push(hs.length-st);return sizes;}' +
      'var head="<thead><tr><th style=\\"width:22%\\">区域</th><th style=\\"width:34%\\">名称</th><th style=\\"width:18%\\">尺寸</th><th style=\\"width:26%\\">条码</th></tr></thead>";' +
      'var pages=[];' +
      'D.list.forEach(function(b){' +
      'var hs=b._hs||[],s1=packRows(hs,availSingle);' +
      'var sizes=s1.length===1?s1:packRows(hs,availMulti),bPages=sizes.length,st=0;' +
      'for(var pi=0;pi<bPages;pi++){' +
      'var slice=b.panels.slice(st,st+sizes[pi]);st+=sizes[pi];' +
      'var info="<div class=\\"row\\"><b>订单号:</b>"+esc(b.orderNo)+"</div>";' +
      'if(bPages===1&&b.customer)info+="<div class=\\"row\\"><b>客户:</b>"+esc(b.customer)+"</div>";' +
      'info+="<div class=\\"row\\"><b>包数:</b>第"+b.packNo+"包　板件："+b.panelCount+"件</div>";' +
      /* 中央水印：outer 侧已算好宽度硬约束的 SVG（含细线空心），直接压在 body 内文字上层 */
      'pages.push("<div class=\\"label\\"><div class=\\"title\\">"+esc(b.title)+"</div><div class=\\"body\\">"+(b.wm?b.wm.svg:"")+"<div class=\\"area-row\\"><div class=\\"ar-l\\">"+info+"</div></div><table>"+head+"<tbody>"+slice.map(rowHtml).join("")+"</tbody></table>"+("<div class=\\"pgno\\">明细 "+(pi+1)+"/"+bPages+"</div>")+"</div></div>");' +
      '}' +
      '});' +
      'if(pages.length>0)pages[pages.length-1]=pages[pages.length-1].replace("<div class=\\"label\\">","<div class=\\"label last\\">");' +
      'document.getElementById("out").innerHTML=pages.join("");' +
      'document.getElementById("measure").style.display="none";' +
      'setTimeout(function(){window.print();},150);' +
      '}' +
      'window.onload=function(){setTimeout(run,50);};' +
      '<\/script></body></html>');
    w.document.close();
    toast('已发送 ' + payloads.length + ' 捆的捆包标签到打印');
  }

  /* ---------------- 数据加载 ---------------- */
  async function loadPanels() {
    const d = await api('/api/orders/' + orderId + '/panels');
    panels = d.panels; bundles = d.bundles.filter(b => b.bundle_no > 0);
    draft = d.bundles.find(b => b.bundle_no === 0) || null;
    meta = d.meta || { locked: 0, hardware_status: '五金未完成', packing_remark: '', order_name_src: '', designer: '' };
  }
  async function loadSettings() {
    try { const d = await api('/api/pack/settings'); Object.assign(settings, d.settings); } catch (e) { }
  }
  async function enterOrder(id, keepTab, seq) {
    if (seq == null) seq = ++pkRenderSeq;
    /* M1-100 权限兜底：进具体打包工作台前确保 myRole 已就绪（选单页已秒开不等待） */
    if (!myRole) {
      try { const m = await api('/api/me'); myRole = (m.user && m.user.role) || ''; } catch (e) { }
      if (seq !== pkRenderSeq || !active) return;
    }
    const d = await api('/api/orders/' + id);
    if (seq !== pkRenderSeq || !active) return;   /* 切页后丢弃过期响应 */
    orderId = id; order = d.order;
    await Promise.all([loadPanels(), loadSettings()]);
    if (seq !== pkRenderSeq || !active) return;
    if (!keepTab) tab = 'scan';
    renderShell();
    /* M1-75 清单更新检测（用户 2026-12-26 确认）：打包板件对应的清单附件版本 ≠ 订单最新清单
       → 进打包主动提醒并给一键重新导入（保留已打捆进度），不再靠打包员自己记得点导入。
       与「开料排版」M1-74 同口径：都以订单最新 kind='checklist' 附件 id 为准。 */
    const latestCheck = (d.files || []).find(f => f.kind === 'checklist');
    const importedFileId = Number(meta && meta.checklist_file_id) || 0;
    if (!panels.length) { toast('该订单还没导入打包板件'); importDialog(); return; }
    if (!latestCheck || importedFileId === latestCheck.id) return;
    if (!importedFileId) {
      // 老打包数据无版本记录：静默补记当前版本，不打扰、不改板件
      api('/api/orders/' + orderId + '/pack-checklist-version', { method: 'POST', json: { checklistFileId: latestCheck.id } }).catch(() => { });
      return;
    }
    if (confirm('该订单的清单已更新（板件可能发生变化）。\n为避免按旧板件打包，需要重新导入打包板件。\n\n点「确定」立即按最新清单刷新（保留已打捆进度）；\n点「取消」继续沿用旧板件，可随时点工具栏「⬆ 导入打包板件」。')) {
      await importFromAttachment(true);
    } else {
      toast('提醒：当前打包板件基于旧版清单，与最新清单可能不一致——请尽快点「⬆ 导入打包板件」', 1);
    }
  }
  async function refresh() { await loadPanels(); renderShell(); }

  /* ---------------- 根渲染 ---------------- */
  function render() {
    if (!orderId) { renderOrderPicker().catch(() => { }); }
    else renderShell();
  }
  async function renderOrderPicker(seq, cached) {
    if (seq == null) seq = ++pkRenderSeq;
    main.innerHTML = '<h2>📦 分拣打包</h2>' +
      '<p class="page-sub">按订单进入打包工作台：扫码打包、冲正、打印捆包标签；进度条实时反映每条产线的打包完成度。</p>' +
      '<div class="info-bar">打包数据存服务器：油漆件、免漆件全部放在一起打包，所有电脑打开同一个网址就是同一份数据。打包清单与排版共用同一份文件。板件标签与排版标签同版式；捆包标签沿用老打包软件版式。</div>' +
      '<div class="card"><div class="toolbar">' +
      '<input id="pk-kw" placeholder="搜订单号/订单名/客户" style="width:240px">' +
      '<select id="pk-status"><option value="">全部状态</option>' +
      ['已导入', '排版中', '已出料单', '生产中', '开料完成', '车间生产', '打包中', '已全部打包', '已发货', '已取消'].map(s => '<option>' + s + '</option>').join('') +
      '</select>' +
      '<button class="btn" id="pk-refresh">🔍 查询</button>' +
      '<span class="hint">列宽在表头右缘拖拽调整，自动保存；右侧「进入打包」列固定不动</span>' +
      '</div>' +
      '<div id="pk-list-wrap">' +
      '<table class="tbl" id="pk-tbl"><thead><tr>' +
      '<th data-k="no">订单号</th><th data-k="oname">订单名</th><th data-k="cust">客户</th><th data-k="phy">混油打包进度</th><th data-k="wood">木皮打包进度</th><th data-k="mel">免漆打包进度</th><th data-k="other">其它</th><th data-k="bnd">捆数</th><th data-k="hw">五金</th><th data-k="st">订单状态</th><th data-k="ops">操作</th>' +
      '</tr></thead><tbody><tr><td colspan="11">加载中…</td></tr></tbody></table></div>' +
      '<div class="toolbar" id="pk-pager" style="border-top:1px solid #f0f0f0;padding-top:8px"></div></div>';

    let orders = [], page = 1;
    let size = parseInt(localStorage.getItem(PK_SIZE_KEY) || '20', 10) || 20;
    if (![10, 20, 50, 100].includes(size)) size = 20;

    /* 列宽拖拽（与开料排版选单同款）：有保存过就锁布局，拖完自动保存 */
    function applyColWidths() {
      const saved = pkSavedColw();
      const tbl = main.querySelector('#pk-tbl');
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
        if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative'; th.appendChild(grip);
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
            const w = pkSavedColw();
            keys.forEach((k, i) => { w[k] = Math.round(parseFloat(cg.children[i].style.width) || startWidths[i]); });
            try { localStorage.setItem(PK_COLW_KEY, JSON.stringify(w)); } catch (e) { }
            toast('列宽已保存');
          }
          document.addEventListener('mousemove', move);
          document.addEventListener('mouseup', up);
        });
      });
    }

    const orderNameOf = o => (o.order_name_src && o.order_name_src.trim()) || o.address || '';
    function filtered() {
      const kwEl = main.querySelector('#pk-kw');
      const kw = ((kwEl && kwEl.value) || '').trim().toLowerCase();
      const st = (main.querySelector('#pk-status') || { value: '' }).value;
      return orders.filter(o => {
        if (st && o.status !== st) return false;
        if (!kw) return true;
        return (o.order_no || '').toLowerCase().includes(kw) ||
          orderNameOf(o).toLowerCase().includes(kw) ||
          (o.customer || '').toLowerCase().includes(kw);
      });
    }

    function renderPage() {
      const rows = filtered();
      const pages = Math.max(1, Math.ceil(rows.length / size));
      if (page > pages) page = pages;
      const slice = rows.slice((page - 1) * size, page * size);
      const tb = main.querySelector('#pk-tbl tbody');
      if (!tb) return;   /* 页面已切走，绝不继续写 DOM */
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="11" class="empty">' + (orders.length ? '没有匹配的订单 — 换个关键词试试' : '没有订单 — 先到「订单管理」导入清单') + '</td></tr>'; }
      else {
        /* 进度=数字 + 细进度条；100% 绿色 */
        const progStr = v => v.total
          ? '<div class="pk-prog' + (v.packed >= v.total ? ' pk-prog-done' : '') + '"><b>' + v.packed + '</b>/' + v.total + '（' + Math.round(v.packed / v.total * 100) + '%）<div class="pk-progbar"><i style="width:' + Math.min(100, Math.round(v.packed / v.total * 100)) + '%"></i></div></div>'
          : '<span class="hint">—</span>';
        tb.innerHTML = slice.map(o => {
          const pr = o.prog || {};
          return '<tr data-id="' + o.id + '">' +
          '<td><b>' + esc(o.order_no) + '</b>' + (o.locked ? ' 🔒' : '') + '</td>' +
          '<td title="' + esc(orderNameOf(o)) + '">' + (orderNameOf(o) ? esc(orderNameOf(o)) : '<span class="hint">—</span>') + '</td>' +
          '<td>' + esc(o.customer) + '</td>' +
          '<td>' + progStr(pr['混油'] || { total: 0, packed: 0 }) + '</td>' +
          '<td>' + progStr(pr['木皮'] || { total: 0, packed: 0 }) + '</td>' +
          '<td>' + progStr(pr['免漆'] || { total: 0, packed: 0 }) + '</td>' +
          '<td>' + progStr(pr['其它'] || { total: 0, packed: 0 }) + '</td>' +
          '<td>' + (o.bundle_count || 0) + '</td>' +
          '<td>' + (o.hardware_status === '五金打包完成' ? '<span class="tag blue">五金完成</span>' : '<span class="hint">未完成</span>') + '</td>' +
          '<td><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
          '<td><a class="lnk" data-act="enter">📦 进入打包</a></td></tr>';
        }).join('');
      }
      tb.querySelectorAll('a[data-act=enter]').forEach(a => {
        a.onclick = () => enterOrder(parseInt(a.closest('tr').getAttribute('data-id'), 10)).catch(e => toast('进入打包失败：' + e.message, 1));
      });
      /* 分页条 */
      const pg = main.querySelector('#pk-pager');
      if (!pg) return;
      if (!orders.length) { pg.innerHTML = ''; return; }
      pg.innerHTML =
        '<button class="btn sm" id="pk-prev"' + (page <= 1 ? ' disabled' : '') + '>⬅ 上一页</button>' +
        '<span>第 ' + page + ' / ' + pages + ' 页 · 共 ' + rows.length + ' 单</span>' +
        '<button class="btn sm" id="pk-next"' + (page >= pages ? ' disabled' : '') + '>下一页 ➡</button>' +
        '<span style="flex:1"></span>' +
        '<label>每页 <select id="pk-size">' + [10, 20, 50, 100].map(n => '<option' + (n === size ? ' selected' : '') + '>' + n + '</option>').join('') + '</select> 单</label>';
      main.querySelector('#pk-prev').onclick = () => { page--; renderPage(); };
      main.querySelector('#pk-next').onclick = () => { page++; renderPage(); };
      main.querySelector('#pk-size').onchange = e => {
        size = parseInt(e.target.value, 10); page = 1;
        try { localStorage.setItem(PK_SIZE_KEY, String(size)); } catch (er) { }
        renderPage();
      };
    }

    /* M1-100 缓存直出：有上次列表立刻填表（不等待网络），随后静默拉最新覆盖 */
    if (Array.isArray(cached) && cached.length) { orders = cached; page = 1; renderPage(); }
    try {
      const d = await api('/api/pack/orders');
      if (seq !== pkRenderSeq || !active) return;   /* 切页后丢弃过期响应，不再读已不存在的 #pk-kw */
      orders = d.orders || [];
      pkListCache = orders;
      page = 1;
      renderPage();
    } catch (e) { if (seq === pkRenderSeq && active && $('pk-kw')) main.innerHTML += '<div class="card">' + esc(e.message) + '</div>'; }
    const refreshBtn = $('pk-refresh'), kwEl = $('pk-kw'), stSel = $('pk-status');
    if (refreshBtn) refreshBtn.onclick = async () => {
      try { const d = await api('/api/pack/orders'); if (seq !== pkRenderSeq || !active) return; orders = d.orders || []; pkListCache = orders; page = 1; renderPage(); } catch (er) { toast('查询失败：' + er.message, 1); }
    };
    if (kwEl) kwEl.oninput = () => { page = 1; renderPage(); };
    if (stSel) stSel.onchange = () => { page = 1; renderPage(); };
    applyColWidths();
  }

  const TABS = [
    { key: 'scan', icon: '🔍', label: '扫码打包' },
    { key: 'panels', icon: '🗂', label: '板件管理' },
    { key: 'labels', icon: '🔖', label: '标签报表' },
    { key: 'settings', icon: '⚙️', label: '系统设置' },
  ];
  function renderShell() {
    const packed = totalPacked(), total = totalCount();
    const pct = total ? Math.round(packed / total * 100) : 0;
    const tabsHtml = TABS.map(t =>
      '<button class="pk-tab' + (tab === t.key ? ' on' : '') + '" data-tab="' + t.key + '">' + t.icon + ' ' + t.label + '</button>').join('');
    main.innerHTML = '<div class="pk-wrap">' +
      '<div class="pk-head">' +
      '<span class="np-order">📦 ' + esc(order.order_no) + '</span>' +
      ((meta && meta.order_name_src) ? '<b style="font-size:15px">' + esc(meta.order_name_src) + '</b>' : '') +
      '<span class="hint">' + esc(order.customer || '') + '</span>' +
      '<span class="st st-' + esc(order.status) + '">' + esc(order.status) + '</span>' +
      (meta.locked === 1 ? '<span class="tag red">🔒 已锁定</span>' : '') +
      '<b id="pk-progress">' + packed + '/' + total + '（' + pct + '%）</b>' +
      '<span class="hint" style="font-size:11px">前端 ' + PK_FE_VERSION + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="btn" id="pk-back">← 返回列表</button>' +
      '</div>' +
      '<div class="pk-tabs">' + tabsHtml + '</div>' +
      '<div id="pk-body"></div></div>';
    $('pk-back').onclick = () => { orderId = null; render(); };
    main.querySelectorAll('.pk-tab').forEach(b => {
      b.onclick = () => { tab = b.getAttribute('data-tab'); renderShell(); };
    });
    const body = $('pk-body');
    if (tab === 'scan' || tab === 'packing') renderScan(body);   // M1-77：旧「打捆包装」tab 已合并，回退扫码页
    else if (tab === 'panels') renderPanelsTab(body);
    else if (tab === 'labels') renderLabelsTab(body);
    else if (tab === 'settings') renderSettingsTab(body);
  }
  function refreshProgress() {
    const packed = totalPacked(), total = totalCount();
    const pct = total ? Math.round(packed / total * 100) : 0;
    const el = $('pk-progress');
    if (el) el.textContent = packed + '/' + total + '（' + pct + '%）';
  }

  /* ================= 扫码打包 ================= */
  /* M1-79：新手步骤引导条——根据真实进度高亮当前该做哪一步；①可点击直接导入板件 */
  function stepBarHtml() {
    const hasPanels = panels.length > 0;
    const draftCount = draftItems().reduce((s, x) => s + (Number(x.qtyIn) || 1), 0);
    const hasBundles = bundles.length > 0;
    const s1 = hasPanels ? 'done' : 'on';
    const s2 = draftCount > 0 ? 'done' : (hasPanels && !hasBundles ? 'on' : '');
    const s3 = hasBundles ? 'done' : (draftCount > 0 ? 'on' : '');
    const s4 = allDone() ? 'done' : (hasBundles ? 'on' : '');
    return '<div class="pk-steps" id="pk-steps">' +
      '<button type="button" class="pk-step ' + s1 + '" id="pk-step-import" title="点击导入或刷新打包板件">① 导入板件' + (hasPanels ? ' ✓' : '') + '</button>' +
      '<i class="pk-step-arrow">›</i>' +
      '<span class="pk-step ' + s2 + '">② 扫码计入' + (draftCount ? ' · 本捆 ' + draftCount + ' 件' : '') + '</span>' +
      '<i class="pk-step-arrow">›</i>' +
      '<span class="pk-step ' + s3 + '">③ 完成打捆</span>' +
      '<i class="pk-step-arrow">›</i>' +
      '<span class="pk-step ' + s4 + '">④ 标签 / 清单</span>' +
      '</div>';
  }
  function renderScan(body) {
    body.innerHTML = stepBarHtml() +
      '<div class="np-toolbar pk-primarybar">' +
      '<input id="pk-scan" class="pk-scaninput" placeholder="扫码枪扫板件标签二维码，或输入条码/板号，回车计入本捆" autofocus>' +
      '<button class="np-btn pri" id="pk-scanbtn">扫码计入</button>' +
      '<button class="np-btn pri" id="pk-finish">✅ 完成打捆</button>' +
      '<span style="flex:1"></span>' +
      '<button class="np-btn sm" id="pk-more-toggle">' + (scanMoreOpen ? '▲ 收起操作' : '⋯ 更多操作') + '</button>' +
      '</div>' +
      '<div class="pk-morebar" id="pk-morebar"' + (scanMoreOpen ? '' : ' style="display:none"') + '>' +
      '<button class="np-btn" id="pk-import">⬆ 导入打包板件</button>' +
      '<button class="np-btn" id="pk-bulkscan">⚡ 一键扫码</button>' +
      '<button class="np-btn" id="pk-undolast">↩ 撤销上一件</button>' +
      '<button class="np-btn" id="pk-cleardraft">清空本捆</button>' +
      '</div>' +
      '<div class="card pk-infobar">' +
      '<div class="pk-infoline"><b>📌 订单信息</b>' +
      '五金：<button class="np-btn sm' + (meta.hardware_status !== '五金打包完成' ? ' pri' : '') + '" id="pk-hw-no">未完成</button>' +
      '<button class="np-btn sm' + (meta.hardware_status === '五金打包完成' ? ' pri' : '') + '" id="pk-hw-ok">五金打包完成</button>' +
      '<span style="flex:1"></span>' +
      (meta.locked === 1
        ? '<span class="tag red">🔒 已锁定</span>' + (myRole === 'admin' ? '<button class="np-btn sm" id="pk-unlock">🔓 解锁</button>' : '<span class="hint">解锁需管理员</span>')
        : '') +
      '</div>' +
      '<div class="pk-remarkbar' + (meta.packing_remark ? '' : ' empty') + '" id="pk-remarkview">' +
      (meta.packing_remark
        ? '<b>📢 打包备注：</b><span>' + esc(meta.packing_remark) + '</span>'
        : '<span class="hint">📢 暂无打包备注（给车间打包员看的特殊信息）</span>') +
      '<span style="flex:1"></span><a class="lnk" id="pk-remark-edit">' + (meta.packing_remark ? '✏️ 修改' : '✏️ 添加备注') + '</a></div>' +
      '</div>' +
      '<div id="pk-scanbanner" class="pk-banner" style="display:none"></div>' +
      '<div class="pk-layout">' +
      '<div class="pk-left"><h3>待打包板件 <a class="lnk" id="pk-cols" style="font-size:12px">⚙ 列设置</a> <button class="np-btn sm" id="pk-exportpending" style="margin-left:6px">⬇ 下载清单</button></h3>' +
      '<div class="toolbar"><input id="pk-kw" placeholder="搜名称/柜体/条码" style="width:180px"><select id="pk-cab"><option value="">全部柜体</option></select>' +
      '<label class="hint">打包人 <input id="pk-packer" value="' + esc(packer) + '" list="pk-packerlist" style="width:90px"></label>' +
      '<datalist id="pk-packerlist">' + packersHistory().map(n => '<option value="' + esc(n) + '">').join('') + '</datalist>' +
      '<label class="hint"><input type="checkbox" id="pk-voice"' + (voiceOn ? ' checked' : '') + '> 语音</label>' +
      '<button class="np-btn sm" id="pk-morefilter">' + (scanFilterOpen || fstateScan.conds.length ? '▲ 收起筛选' : '🔽 更多筛选' + (fstateScan.conds.length ? ' (' + fstateScan.conds.length + ')' : '')) + '</button></div>' +
      '<div id="pk-filterbox"' + (scanFilterOpen || fstateScan.conds.length ? '' : ' style="display:none"') + '></div>' +
      '<div class="card" style="max-height:52vh;overflow:auto"><table class="tbl" id="pk-ptbl"><thead id="pk-pthead"><tr></tr></thead><tbody></tbody></table></div></div>' +
      '<div class="pk-right">' +
      '<h3>📝 扫码记录（本次作业）<span id="pk-entcount" class="pk-count"></span></h3><div id="pk-entries"></div>' +
      '<h3>📋 本捆（待成捆）<span id="pk-draftcount" class="pk-count"></span></h3><div id="pk-draftbox"></div>' +
      '<div class="pk-bundletitle"><h3>✅ 已打捆</h3><span style="flex:1"></span>' +
      '<button class="np-btn sm" id="pk-bundlefind">' + (bundleFilterOpen || hasBundleQuery() ? '▲ 收起板件查询' : '🔍 查板件在哪一捆') + '</button> ' +
      '<button class="np-btn sm" id="pk-exportlist">⬇ 导出打包清单 Excel</button></div>' +
      '<div id="pk-bundlefilter"' + (bundleFilterOpen || hasBundleQuery() ? '' : ' style="display:none"') + '></div>' +
      '<div class="card" id="pk-bundlebox" style="max-height:30vh;overflow:auto"></div>' +
      '</div></div>';
    const cabs = Array.from(new Set(panels.map(p => p.cabinet).filter(Boolean)));
    $('pk-cab').innerHTML = '<option value="">全部柜体</option>' + cabs.map(c => '<option>' + esc(c) + '</option>').join('');
    $('pk-voice').onchange = function () {
      voiceOn = this.checked;
      try { localStorage.setItem(VOICE_KEY, voiceOn ? '1' : '0'); } catch (e) { }
    };
    $('pk-packer').onchange = function () { packer = this.value.trim(); persistPacker(packer); };
    $('pk-scan').onkeydown = e => { if (e.key === 'Enter') doScan(); };
    $('pk-scanbtn').onclick = doScan;
    $('pk-cleardraft').onclick = async () => {
      if (!draftItems().length) { toast('本捆是空的'); return; }
      if (!confirm('清空本捆已扫的板件？（板件回到待打包）')) return;
      await api('/api/orders/' + orderId + '/bundle/draft', { method: 'DELETE' });
      scanEntries = [];
      await refresh(); toast('本捆已清空');
      setBanner('warn', '↩ 本捆已清空');
    };
    $('pk-undolast').onclick = undoLastScan;
    $('pk-finish').onclick = finishDraft;
    $('pk-import').onclick = () => importDialog();
    $('pk-bulkscan').onclick = bulkScanFiltered;
    $('pk-cols').onclick = () => colConfigModal(() => renderPending());
    $('pk-exportpending').onclick = exportPendingList;
    $('pk-kw').oninput = () => renderPending();
    $('pk-cab').onchange = () => renderPending();
    // 订单信息条：五金/解锁/打包备注（迁入自原「打捆包装」页，备注常驻醒目黄条）
    $('pk-hw-no').onclick = () => saveMeta({ hardware_status: '五金未完成' });
    $('pk-hw-ok').onclick = () => saveMeta({ hardware_status: '五金打包完成' });
    const unlockBtn = $('pk-unlock');
    if (myRole === 'admin' && unlockBtn) {
      unlockBtn.onclick = async () => {
        if (!confirm('确定解锁该订单的打包数据？解锁后可修改。')) return;
        await saveMeta({ unlock: 1 });
        toast('已解锁');
      };
    }
    $('pk-remark-edit').onclick = openRemarkEdit;
    $('pk-exportlist').onclick = exportPackingList;
    // M1-79：主次归组切换（不改变任何功能，只折叠次级操作与高级筛选）
    $('pk-step-import').onclick = () => importDialog();
    $('pk-more-toggle').onclick = () => {
      scanMoreOpen = !scanMoreOpen;
      $('pk-morebar').style.display = scanMoreOpen ? '' : 'none';
      $('pk-more-toggle').textContent = scanMoreOpen ? '▲ 收起操作' : '⋯ 更多操作';
    };
    $('pk-morefilter').onclick = () => {
      scanFilterOpen = !scanFilterOpen;
      const show = scanFilterOpen || fstateScan.conds.length > 0;
      $('pk-filterbox').style.display = show ? '' : 'none';
      $('pk-morefilter').textContent = show ? '▲ 收起筛选' : '🔽 更多筛选';
    };
    $('pk-bundlefind').onclick = () => {
      bundleFilterOpen = !bundleFilterOpen;
      const show = bundleFilterOpen || hasBundleQuery();
      $('pk-bundlefilter').style.display = show ? '' : 'none';
      $('pk-bundlefind').textContent = show ? '▲ 收起板件查询' : '🔍 查板件在哪一捆';
    };
    renderFilterBar('pk-filterbox', fstateScan, () => renderPending());
    renderFilterBar('pk-bundlefilter', fstateBundle, () => renderBundles());
    renderPending();
    renderEntries();
    renderDraft();
    renderBundles();
    const si = $('pk-scan'); if (si) si.focus();
  }
  /* 打包备注原地编辑：不重建整页，保存后由 saveMeta→renderShell 恢复醒目常显状态 */
  function openRemarkEdit() {
    const box = $('pk-remarkview');
    if (!box) return;
    box.className = 'pk-remarkbar';
    box.innerHTML = '<b>📢 打包备注：</b><input id="pk-remark-input" value="' + esc(meta.packing_remark || '') +
      '" style="flex:1;min-width:160px" placeholder="填写给车间打包员看的特殊信息">' +
      '<button class="np-btn sm pri" id="pk-remark-save">保存</button> <button class="np-btn sm" id="pk-remark-cancel">取消</button>';
    const inp = $('pk-remark-input');
    if (inp) inp.focus();
    $('pk-remark-save').onclick = () => saveMeta({ packing_remark: inp.value.trim() });
    $('pk-remark-cancel').onclick = () => renderShell();
  }
  function renderEntries() {
    const box = $('pk-entries');
    if (!box) return;
    const cnt = $('pk-entcount');
    if (cnt) {
      const total = scanEntries.reduce((s, e) => s + e.count, 0);
      cnt.innerHTML = scanEntries.length ? '　已扫 <b>' + total + '</b> 块 · ' + scanEntries.length + ' 种' : '';
    }
    if (!scanEntries.length) {
      box.className = 'pk-empty-line';
      box.style.maxHeight = ''; box.style.overflow = '';
      box.innerHTML = '还没有扫码。扫一次记一件，同板件重复扫 = 数量+1。';
      return;
    }
    box.className = 'card'; box.style.maxHeight = '20vh'; box.style.overflow = 'auto';
    box.innerHTML = '<table class="tbl"><tbody>' + scanEntries.map((e, i) =>
      '<tr><td>' + (i + 1) + '</td><td class="mono">' + esc(e.code) + '</td><td>' + esc(e.name) + '</td><td><b>×' + e.count + '</b></td>' +
      '<td><a class="lnk" data-dec="' + e.panelId + '" title="从本捆减 1 件">-1</a></td></tr>').join('') +
      '</tbody></table>';
    box.querySelectorAll('[data-dec]').forEach(a => {
      a.onclick = () => decEntry(parseInt(a.getAttribute('data-dec'), 10));
    });
  }
  /* 扫多了一眼减掉：从草稿捆移除 1 件（不影响已成捆的） */
  async function decEntry(panelId) {
    if (!draft) { toast('本捆是空的'); return; }
    try {
      await api('/api/bundles/' + draft.id, { method: 'PUT', json: { remove: [{ panelId: panelId, qtyIn: 1 }] } });
      const e = scanEntries.find(x => x.panelId === panelId);
      if (e) { e.count--; if (e.count <= 0) scanEntries.splice(scanEntries.indexOf(e), 1); }
      await loadPanels();
      renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
      setBanner('warn', '↩ 已减 1 件');
      playBeep('warn');
    } catch (e) { toast(e.message, 1); }
  }
  async function doScan() {
    const input = $('pk-scan');
    const code = input.value.trim();
    if (!code) return;
    const pending = panels.filter(p => p.qty - p.packed_qty > 0);
    const m = matchPanelByCode(code, pending) || matchPanelByCode(code, panels);
    if (!m) { setBanner('err', '✖ 没有匹配的板件：<span class="mono">' + esc(code) + '</span>'); toast('没有匹配的板件：' + code, 1); speak('没有找到板件'); playBeep('err'); input.select(); return; }
    if (m.ambiguous) { setBanner('err', '✖ 扫码匹配到多块板件，请用完整条码'); toast('扫码匹配到多块板件，请用完整条码', 1); speak('匹配到多块板件'); playBeep('err'); input.select(); return; }
    const hit = m.panel;
    if (hit.qty - hit.packed_qty <= 0) { setBanner('err', '✖ 「' + esc(hit.name) + '」已全部打包'); toast('「' + hit.name + '」已全部打包', 1); speak(hit.name + '，已经打包过了'); playBeep('warn'); input.select(); return; }
    input.select();
    try {
      await api('/api/orders/' + orderId + '/bundle/draft', { method: 'POST', json: { panelId: hit.id, qtyIn: 1 } });
      const e = scanEntries.find(x => x.panelId === hit.id);
      if (e) e.count++;
      else scanEntries.push({ panelId: hit.id, code: hit.barcode || hit.qrcode || hit.panel_no || code, name: hit.name, count: 1 });
      await loadPanels();
      const inDraft = draftItems().reduce((s, x) => s + x.qtyIn, 0);
      setBanner('ok', '✔ <b>' + esc(hit.name) + '</b> 已计入 ｜ 本捆已扫 <b>' + inDraft + '</b> 块 · 还剩 <b>' + (totalCount() - totalPacked()) + '</b> 块待打包');
      renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
      playBeep('ok');
      speakPanel(hit, 1);
    } catch (e) { setBanner('err', '✖ ' + esc(e.message)); toast(e.message, 1); speak('错误，' + e.message); playBeep('err'); }
  }
  async function undoLastScan() {
    const last = scanEntries[scanEntries.length - 1];
    if (!last) { toast('没有可撤销的扫码记录'); return; }
    if (!draft) { toast('本捆是空的'); return; }
    try {
      await api('/api/bundles/' + draft.id, { method: 'PUT', json: { remove: [{ panelId: last.panelId, qtyIn: 1 }] } });
      last.count--;
      if (last.count <= 0) scanEntries.pop();
      await loadPanels();
      renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
      setBanner('warn', '↩ 已撤销：' + esc(last.name));
      toast('已撤销：' + last.name);
      playBeep('warn');
    } catch (e) { toast(e.message, 1); }
  }
  async function finishDraft() {
    if (!draftItems().length) { toast('本捆是空的，先扫码或勾选板件', 1); return; }
    packer = ($('pk-packer') && $('pk-packer').value.trim()) || packer;
    rememberPacker(packer);
    try {
      const d = await api('/api/orders/' + orderId + '/bundles', { method: 'POST', json: { packer: packer || '扫码打包' } });
      scanEntries = [];
      playBeep('ok');
      speak('第' + d.bundle.bundle_no + '捆，打包完成');
      await loadPanels();
      const n = JSON.parse(d.bundle.panels_json).reduce((s, x) => s + x.qtyIn, 0);
      toast(bundleNoStr(d.bundle.bundle_no) + ' 成捆！共 ' + n + ' 块，纸皮 ' + d.bundle.cb_L + '×' + d.bundle.cb_W + 'mm');
      renderShell();
      setBanner('ok', '🎉 <b>' + bundleNoStr(d.bundle.bundle_no) + '</b> 成捆！共 <b>' + n + '</b> 块 · 纸皮 <b>' + d.bundle.cb_L + '×' + d.bundle.cb_W + '</b>mm');
      if (d.locked) toast('🎉 本订单板件已全部打包完成，订单已自动锁定（管理员可解锁）');
      else if (allDone()) { toast('🎉 本订单板件已全部打包完成！'); speak('这个订单，全部打包完成'); }
      if (confirm('打印第 ' + d.bundle.bundle_no + ' 捆的捆包标签？')) printBundleLabels([d.bundle]);
      /* M1-77：打完最后一捆时主动提醒核对五金，防车间漏五金 */
      if ((d.locked || allDone()) && meta.hardware_status !== '五金打包完成') {
        setBanner('warn', '⚠️ 本单板件已全部打包完成，但「五金」仍标为未完成，请核对五金是否齐备');
        if (confirm('⚠️ 本订单板件已全部打包完成，但「五金」仍标为未完成。\n请核对五金是否齐备：点「确定」标记为「五金打包完成」，点「取消」保持未完成。')) {
          await saveMeta({ hardware_status: '五金打包完成' });
        }
      }
    } catch (e) { setBanner('err', '✖ ' + esc(e.message)); toast(e.message, 1); playBeep('err'); }
  }
  /* 勾选打印已随扫码页取消勾选框而移除（批量打印走「标签报表」页签） */
  async function addDraft(panelId) {
    const p = panels.find(x => x.id === panelId);
    let qtyIn = p ? (p.qty - p.packed_qty) : 1;
    if (p && qtyIn > 1 && !confirm('「' + p.name + '」待打包 ' + qtyIn + ' 件。确定全部计入本捆？（取消=只计 1 件）')) qtyIn = 1;
    try {
      await api('/api/orders/' + orderId + '/bundle/draft', { method: 'POST', json: { panelId: panelId, qtyIn: qtyIn } });
      const e = scanEntries.find(x => x.panelId === panelId);
      const code = p ? (p.barcode || p.qrcode || p.panel_no || '') : '';
      if (e) e.count += qtyIn;
      else scanEntries.push({ panelId: panelId, code: code, name: p ? p.name : '', count: qtyIn });
      await loadPanels();
      const inDraft = draftItems().reduce((s, x) => s + x.qtyIn, 0);
      if (p) setBanner('ok', '✔ <b>' + esc(p.name) + '</b> 已计入 ×' + qtyIn + ' ｜ 本捆已扫 <b>' + inDraft + '</b> 块');
      renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
      playBeep('ok');
      if (p) speakPanel(p, qtyIn);
    } catch (e) { setBanner('err', '✖ ' + esc(e.message)); toast(e.message, 1); playBeep('err'); }
  }
  function filteredPending() {
    const kw = ($('pk-kw') && $('pk-kw').value.trim()) || '';
    const cab = ($('pk-cab') && $('pk-cab').value) || '';
    return filterPanels(fstateScan, panels.filter(p => p.status !== '已打包')
      .filter(p => (!kw || (p.name + p.cabinet + p.barcode + p.qrcode + p.panel_no + p.pid + p.note + (p.module || '')).indexOf(kw) >= 0))
      .filter(p => (!cab || p.cabinet === cab)));
  }
  function renderPending() {
    const list = filteredPending();
    const cols = loadVisibleCols().map(k => PK_COL_DEFS.find(d => d.key === k)).filter(Boolean);
    /* 本捆草稿里的板件 → 行高亮（部分计入=浅黄，全部计入=深橙）；数量列显示 已计/总数 */
    const din = {};
    draftItems().forEach(x => { din[x.panelId] = (din[x.panelId] || 0) + x.qtyIn; });
    const table = $('pk-ptbl');
    if (table) renderColsHead(table, cols, '操作', false);
    const tb = $('pk-ptbl').querySelector('tbody');
    if (!list.length) { tb.innerHTML = '<tr><td colspan="' + (cols.length + 1) + '" class="empty">' + (allDone() ? '🎉 全部打包完成！' : '没有符合条件的待打包板件') + '</td></tr>'; updateBulkBtn(0); return; }
    tb.innerHTML = list.map(p => {
      const d = din[p.id] || 0;
      const rem = p.qty - p.packed_qty;
      const cls = d > 0 ? (rem - d <= 0 ? 'pk-hl-full' : 'pk-hl-part') : '';
      return '<tr data-id="' + p.id + '"' + (cls ? ' class="' + cls + '"' : '') + '>' +
        cols.map(c => {
          let v = String(c.get(p));
          if (c.key === 'qty') {
            const done = Math.min(p.qty, p.packed_qty + d);
            if (done > 0) v = done + '/' + p.qty;
          }
          return '<td class="' + (c.key === 'panel_no' || c.key === 'qrcode' || c.key === 'barcode' || c.key === 'L' || c.key === 'W' || c.key === 'T' || c.key === 'qty' ? 'mono' : '') + '">' + esc(v) + '</td>';
        }).join('') +
        '<td class="pk-fix-r"><a class="lnk" data-act="scan">➕ 计入</a> <a class="lnk" data-act="label">🔖标签</a></td></tr>';
    }).join('');
    tb.querySelectorAll('a[data-act]').forEach(a => {
      const id = parseInt(a.closest('tr').getAttribute('data-id'), 10);
      const act = a.getAttribute('data-act');
      a.onclick = async () => {
        if (act === 'scan') return addDraft(id);
        if (act === 'label') {
          const p = panels.find(x => x.id === id);
          printPanelLabels([p]);
        }
      };
    });
    updateBulkBtn(list.length);
  }
  function updateBulkBtn(n) {
    const b = $('pk-bulkscan');
    if (b) b.textContent = '⚡ 一键扫码' + (n ? '（' + n + '）' : '');
  }
  async function bulkScanFiltered() {
    if (meta.locked === 1) { toast('订单已锁定，如需修改请先解锁', 1); return; }
    const list = filteredPending();
    if (!list.length) { toast('筛选结果里没有待打包板件', 1); return; }
    const total = list.reduce((s, p) => s + (p.qty - p.packed_qty), 0);
    if (!confirm('把筛选结果 ' + list.length + ' 种板件（共 ' + total + ' 块）全部计入本捆？')) return;
    let done = 0, failed = 0;
    for (const p of list) {
      try {
        await api('/api/orders/' + orderId + '/bundle/draft', { method: 'POST', json: { panelId: p.id, qtyIn: p.qty - p.packed_qty } });
        done++;
      } catch (e) { failed++; }
      if (done > 0 && done % 50 === 0) toast('已计入 ' + done + ' / ' + list.length + ' …');
    }
    await loadPanels();
    scanEntries = draftItems().map(x => ({ panelId: x.panelId, code: x.barcode || x.qrcode || x.panelNo || '', name: x.name, count: x.qtyIn }));
    renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
    playBeep('ok');
    speak('一键扫码完成，共' + done + '种板件');
    setBanner('ok', '⚡ 一键扫码完成：<b>' + done + '</b> 种板件（共 ' + total + ' 块）已计入本捆' + (failed ? '，<b>' + failed + '</b> 种失败' : ''));
    toast('一键扫码完成：' + done + ' 种板件已计入本捆' + (failed ? '（' + failed + ' 种失败）' : ''));
  }
  function renderDraft() {
    const box = $('pk-draftbox');
    if (!box) return;
    const cnt = $('pk-draftcount');
    const items = draftItems();
    const count = items.reduce((s, x) => s + x.qtyIn, 0);
    if (cnt) cnt.innerHTML = items.length ? '　共 <b>' + count + '</b> 块 · ' + items.length + ' 种' : '';
    if (!items.length) {
      box.className = 'pk-empty-line';
      box.innerHTML = '本捆是空的 — 扫码或点待打包板件的「计入本捆」。';
      return;
    }
    box.className = 'card';
    const d = draft || { L: 0, W: 0, H: 0, cb_L: 0, cb_W: 0 };
    box.innerHTML = '<table class="tbl"><thead><tr><th>板号</th><th>名称</th><th>尺寸</th><th>计入</th><th></th></tr></thead><tbody>' +
      items.map(x => '<tr><td class="mono">' + esc(x.panelNo || x.pid || '') + '</td><td>' + esc(x.name) + '</td>' +
        '<td class="mono">' + x.L + '×' + x.W + '×' + x.T + '</td><td><b>×' + x.qtyIn + '</b></td>' +
        '<td><a class="lnk" data-rm="' + x.panelId + '">移除</a></td></tr>').join('') +
      '</tbody></table>' +
      '<p style="margin:8px 0 0;font-size:13px">共 <b>' + count + '</b> 块 · 捆尺寸 <b>' + d.L + '×' + d.W + '×' + d.H + '</b> · 纸皮 <b>' + d.cb_L + '×' + d.cb_W + '</b></p>';
    box.querySelectorAll('[data-rm]').forEach(a => {
      a.onclick = async () => {
        const pid = parseInt(a.getAttribute('data-rm'), 10);
        await api('/api/bundles/' + draft.id, { method: 'PUT', json: { remove: [{ panelId: pid, qtyIn: 999 }] } });
        const e = scanEntries.find(x => x.panelId === pid);
        if (e) scanEntries.splice(scanEntries.indexOf(e), 1);
        await loadPanels();
        renderEntries(); renderDraft(); renderPending(); refreshProgress(); renderBundles();
        toast('已移出本捆');
      };
    });
  }
  /* M1-75：把捆内快照项转成 PK_COL_DEFS/PK_FILTER_FIELDS 期待的板件形状，
     查询字段与待打包区下拉完全一致（区域/板件名称/产品板号/长宽厚/颜色/材质/条码/成品长宽…） */
  function bundleItemAsPanel(x) {
    const src = x.src || {};
    return Object.assign({}, src, x, {
      panel_no: x.panelNo || src.productNo || src.panel_no || '',
      qrcode: x.qrcode || x.barcode || '',
      barcode: x.barcode || x.qrcode || '',
      finish_l: x.finishL != null ? x.finishL : (src.finishL || src.finish_l || 0),
      finish_w: x.finishW != null ? x.finishW : (src.finishW || src.finish_w || 0),
      qty: x.qtyIn != null ? x.qtyIn : (x.qty || 1),
      packed_qty: 0,
      special: x.special || src.special || 0,
      edge: x.edge || src.edge || [],
      grain: x.grain || src.grain || '',
      slot: src.slot || '', holes: src.holes || '', sets: src.sets || '',
      cabNote: src.cabNote || '', orderName: src.orderName || '',
    });
  }
  function hasBundleQuery() {
    return fstateBundle.conds.some(c => c.op === 'empty' || c.op === 'notempty' ||
      String(c.val || '').trim() !== '' || String(c.val2 || '').trim() !== '');
  }
  function queryBundledPanels() {
    const out = [];
    bundles.slice().sort((a, b) => b.bundle_no - a.bundle_no).forEach(b => {
      let items = [];
      try { items = JSON.parse(b.panels_json || '[]'); } catch (e) { }
      items.forEach(x => {
        const p = bundleItemAsPanel(x);
        if (filterPanels(fstateBundle, [p]).length) out.push({ b: b, x: x, p: p });
      });
    });
    return out;
  }
  function renderBundles() {
    const box = $('pk-bundlebox');
    if (!box) return;
    if (!bundles.length) { box.innerHTML = '<p class="hint">还没有打好捆。扫码计入板件后点「✅ 完成打捆」。</p>'; return; }
    const querying = hasBundleQuery();
    const hits = querying ? queryBundledPanels() : [];
    let html = '';
    if (querying) {
      const qf = PK_FILTER_FIELDS.find(z => z.key === (fstateBundle.conds[0] || {}).field);
      const hitBundles = new Set(hits.map(h => h.b.id));
      const hitQty = hits.reduce((s, h) => s + (Number(h.x.qtyIn) || 1), 0);
      html += '<div style="border:1px solid #b7d8ff;background:#f0f8ff;border-radius:8px;padding:8px 10px;margin-bottom:8px">' +
        '<div class="hint" style="margin-bottom:4px">🔍 查到 <b>' + hitQty + '</b> 块板件，分布在 <b>' + hitBundles.size + '</b> 捆' + (hitBundles.size ? '' : '（无匹配）') + '</div>' +
        hits.slice(0, 30).map(h => {
          const fv = qf ? qf.get(h.p) : '';
          return '<div style="font-size:12px;line-height:1.6"><a class="lnk" data-gobundle="' + h.b.id + '"><b>' + bundleNoStr(h.b.bundle_no) + '</b></a>' +
            ' · ' + esc(h.x.name || '') + (h.x.panelNo ? '（' + esc(h.x.panelNo) + '）' : '') +
            (fv !== '' && fv != null ? ' · ' + esc(qf.label) + '=' + esc(String(fv)) : '') +
            ' ×' + (h.x.qtyIn || 1) + '</div>';
        }).join('') +
        (hits.length > 30 ? '<div class="hint">还有 ' + (hits.length - 30) + ' 条未显示，请细化条件</div>' : '') + '</div>';
    }
    const shown = querying ? bundles.slice().sort((a, b) => b.bundle_no - a.bundle_no).filter(b => hits.some(h => h.b.id === b.id)) : bundles.slice().sort((a, b) => b.bundle_no - a.bundle_no);
    html += shown.map(b => {
      const items = JSON.parse(b.panels_json || '[]');
      const bHits = querying ? hits.filter(h => h.b.id === b.id) : [];
      const shownItems = querying ? bHits.map(h => h.x) : items;
      const count = items.reduce((s, x) => s + x.qtyIn, 0);
      return '<div class="bundle-card" data-id="' + b.id + '" style="border:1px solid ' + (querying ? '#1890ff' : '#d0d8e0') + ';background:' + (querying ? '#f0f8ff' : 'transparent') + ';border-radius:8px;padding:8px 10px;margin-bottom:8px">' +
        '<div style="display:flex;align-items:baseline;gap:8px"><b style="font-size:16px">' + bundleNoStr(b.bundle_no) + '</b>' +
        '<span class="hint">' + count + ' 块 · ' + b.L + '×' + b.W + '×' + b.H + ' · 纸皮 ' + b.cb_L + '×' + b.cb_W + '</span>' +
        '<span style="flex:1"></span><span class="hint">' + esc(String(b.created_at || '').slice(0, 16)) + (b.packer ? ' · ' + esc(b.packer) : '') + '</span></div>' +
        '<div class="hint" style="margin-top:2px">' + shownItems.slice(0, 6).map(x => esc((x.panelNo || x.name) + '×' + x.qtyIn)).join('、') + (shownItems.length > 6 ? ' 等 ' + shownItems.length + ' 种' : '') + '</div>' +
        '<div style="margin-top:6px">' +
        '<a class="lnk" data-bact="label">🖨 捆包标签</a> ' +
        '<a class="lnk" data-bact="panelslabel">🔖 板件标签</a> ' +
        '<a class="lnk" data-bact="edit">编辑</a> ' +
        '<a class="lnk" data-bact="del" style="color:#d4380d">撤销</a></div></div>';
    }).join('');
    box.innerHTML = html;
    box.querySelectorAll('[data-gobundle]').forEach(a => {
      a.onclick = () => {
        const card = box.querySelector('.bundle-card[data-id="' + a.getAttribute('data-gobundle') + '"]');
        if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
      };
    });
    box.querySelectorAll('[data-bact]').forEach(a => {
      const bid = parseInt(a.closest('.bundle-card').getAttribute('data-id'), 10);
      const b = bundles.find(x => x.id === bid);
      const act = a.getAttribute('data-bact');
      a.onclick = async () => {
        if (act === 'label') return printBundleLabels([b]);
        if (act === 'panelslabel') return printBundlePanelLabels(b);
        if (act === 'del') return removeBundle(b);
        if (act === 'edit') return editBundleDialog(b);
      };
    });
  }
  function printBundlePanelLabels(b) {
    const items = JSON.parse(b.panels_json || '[]');
    if (!items.length) { toast('捆内没有板件', 1); return; }
    if (!confirm('按捆内数量共 ' + items.reduce((s, x) => s + x.qtyIn, 0) + ' 张板件标签，确定打印吗？')) return;
    // 优先用数据库最新板件行（含 src_json 完整清单行）——旧捆包快照字段不全也能打出完整标签
    const byId = {};
    panels.forEach(p => { byId[p.id] = p; });
    const rows = items.map(x => {
      const live = byId[x.panelId];
      const base = live || {
        src_json: '', name: x.name, L: x.L, W: x.W, T: String(x.T),
        material: x.material, color: x.color, cabinet: x.cabinet, module: x.module || '',
        note: x.note, panel_no: x.panelNo, pid: x.pid, qrcode: x.qrcode, barcode: x.barcode,
        finish_l: x.finishL, finish_w: x.finishW, edge: JSON.stringify(x.edge || []),
      };
      return Object.assign({}, base, { qty: x.qtyIn });
    });
    printPanelLabels(rows);
  }

  /* ================= 订单元信息（五金/备注/锁定） ================= */
  async function saveMeta(fields) {
    try {
      const d = await api('/api/pack/meta/' + orderId, { method: 'PUT', json: fields });
      meta = d.meta;
      renderShell();
      toast('已保存');
    } catch (e) { toast(e.message, 1); }
  }
  function editBundleDialog(b) {
    const items = JSON.parse(b.panels_json || '[]');
    const pending = panels.filter(p => p.status !== '已打包');
    // 筛选状态挂在函数属性上：加入/移出后弹窗重建时保留用户筛选（重置按钮可清空）
    if (!editBundleDialog.fsL) editBundleDialog.fsL = { conds: [], logic: 'and' };
    if (!editBundleDialog.fsR) editBundleDialog.fsR = { conds: [], logic: 'and' };
    const headCells = '<span style="min-width:84px">条码</span><span style="min-width:104px">名称</span>' +
      '<span style="min-width:64px">柜体</span><span style="min-width:88px">材质/颜色</span>' +
      '<span style="min-width:40px;text-align:right">长</span><span style="min-width:40px;text-align:right">宽</span>' +
      '<span style="min-width:28px;text-align:right">厚</span>';
    const rowCells = p =>
      '<span class="mono" style="min-width:84px">' + esc(String(p.qrcode || p.barcode || '')) + '</span>' +
      '<span style="min-width:104px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name || '') + '</span>' +
      '<span class="hint" style="min-width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.cabinet || '') + '</span>' +
      '<span class="hint" style="min-width:88px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc((p.material || '') + (p.color ? '/' + p.color : '')) + '</span>' +
      '<span class="mono" style="min-width:40px;text-align:right">' + (p.L || '') + '</span>' +
      '<span class="mono" style="min-width:40px;text-align:right">' + (p.W || '') + '</span>' +
      '<span class="mono" style="min-width:28px;text-align:right">' + esc(p.T || '') + '</span>';
    openModal('编辑 ' + bundleNoStr(b.bundle_no) + '（捆号不变）', '<div class="pk-cols">' +
      '<div><h3 style="margin:0 0 6px">捆内板件</h3><div id="pkEdLf"></div><div class="pk-editlist" style="max-height:52vh">' +
      '<div class="pk-editrow" style="color:#6b7a8d;font-size:12px">' + headCells + '<span style="min-width:48px">数量</span><span style="min-width:34px"></span></div>' +
      '<div id="pkEdListL"></div></div></div>' +
      '<div><h3 style="margin:0 0 6px">待打包板件（点「加入」）</h3><div id="pkEdRf"></div><div class="pk-editlist" style="max-height:52vh">' +
      '<div class="pk-editrow" style="color:#6b7a8d;font-size:12px">' + headCells + '<span style="min-width:48px">余</span><span style="min-width:34px"></span></div>' +
      '<div id="pkEdListR"></div></div></div></div>', null, { wide: true });
    // 只重渲染两个列表区（不动筛选条——输入框焦点保持，中文可连续输入）
    function renderLists() {
      const leftRows = items.map(x => ({ x, p: panels.find(pp => pp.id === x.panelId) })).filter(r => r.p);
      const leftShown = filterPanels(editBundleDialog.fsL, leftRows.map(r => r.p));
      $('pkEdListL').innerHTML = leftShown.length ? leftShown.map(p => {
        const row = leftRows.find(r => r.p.id === p.id);
        return '<div class="pk-editrow">' + rowCells(p) + '<b style="min-width:40px">×' + row.x.qtyIn + '</b>' +
          '<a class="lnk" data-ritem="' + row.x.panelId + '" style="min-width:34px">移出</a></div>';
      }).join('') : '<p class="hint" style="padding:8px">（无匹配板件）</p>';
      const rightShown = filterPanels(editBundleDialog.fsR, pending);
      $('pkEdListR').innerHTML = rightShown.length ? rightShown.map(p =>
        '<div class="pk-editrow">' + rowCells(p) + '<span class="hint" style="min-width:40px">余' + (p.qty - p.packed_qty) + '</span>' +
        '<a class="lnk" data-aitem="' + p.id + '" style="min-width:34px">加入</a></div>'
      ).join('') : '<p class="hint" style="padding:8px">（无匹配板件）</p>';
      const modal = main.querySelector('.pk-modal');
      modal.querySelectorAll('[data-ritem]').forEach(a => {
        a.onclick = async () => {
          await api('/api/bundles/' + b.id, { method: 'PUT', json: { remove: [{ panelId: parseInt(a.getAttribute('data-ritem'), 10), qtyIn: 999 }] } });
          await refresh();
          const nb = bundles.find(x => x.id === b.id);
          if (!nb) { closeModal(); return; }
          editBundleDialog(nb);
        };
      });
      modal.querySelectorAll('[data-aitem]').forEach(a => {
        a.onclick = async () => {
          const pid = parseInt(a.getAttribute('data-aitem'), 10);
          const p = panels.find(x => x.id === pid);
          try {
            await api('/api/bundles/' + b.id, { method: 'PUT', json: { add: [{ panelId: pid, qtyIn: p ? p.qty - p.packed_qty : 1 }] } });
            await refresh();
            const nb = bundles.find(x => x.id === b.id);
            if (nb) editBundleDialog(nb);
          } catch (e) { toast(e.message, 1); }
        };
      });
    }
    renderLists();
    renderFilterBar('pkEdLf', editBundleDialog.fsL, renderLists);
    renderFilterBar('pkEdRf', editBundleDialog.fsR, renderLists);
  }
  async function removeBundle(b) {
    if (meta.locked === 1) { toast('订单已锁定，撤销捆包请点顶部「🔓 解锁」按钮（管理员）', 1); return; }
    if (!confirm('确定删除捆包 ' + bundleNoStr(b.bundle_no) + ' 吗？捆内板件将恢复为待打包。')) return;
    await api('/api/bundles/' + b.id, { method: 'DELETE' });
    playBeep('warn');
    await refresh();
    toast('已撤销 ' + bundleNoStr(b.bundle_no));
  }
  /* ================= 板件管理 ================= */
  function renderPanelsTab(body) {
    body.innerHTML = '<div class="np-toolbar">' +
      '<input id="pkp-kw" placeholder="搜名称/板号/柜体/条码" style="width:220px">' +
      '<select id="pkp-st"><option value="">全部状态</option><option>待打包</option><option>已打包</option></select>' +
      (myRole === 'admin' ? '<button class="np-btn pri" id="pkp-add">➕ 手工加板</button>' : '') +
      '<button class="np-btn" id="pkp-printsel">🔖 打印勾选板件标签</button>' +
      '<button class="np-btn" id="pkp-export">⬇ 导出板件 Excel</button>' +
      '</div>' +
      '<div class="card" style="max-height:64vh;overflow:auto"><table class="tbl" id="pkp-tbl"><thead><tr>' +
      '<th style="width:24px"></th><th>板号</th><th>名称</th><th>尺寸</th><th>完工</th><th>柜体/区域</th><th>材质/颜色</th><th>数量</th><th>进度</th><th>条码</th><th>操作</th>' +
      '</tr></thead><tbody><tr><td colspan="11">加载中…</td></tr></tbody></table></div>';
    $('pkp-kw').oninput = renderPanelsRows;
    $('pkp-st').onchange = renderPanelsRows;
    const addBtn = $('pkp-add');
    if (addBtn) addBtn.onclick = () => panelModal(null);
    $('pkp-printsel').onclick = () => {
      const sel = main.querySelectorAll('.pkp-chk:checked');
      const ids = Array.prototype.map.call(sel, c => parseInt(c.getAttribute('data-id'), 10));
      const list = panels.filter(p => ids.includes(p.id));
      if (!list.length) { toast('先勾选板件', 1); return; }
      printPanelLabels(list);
    };
    $('pkp-export').onclick = exportPanels;
    renderPanelsRows();
  }
  function renderPanelsRows() {
    const kw = ($('pkp-kw') && $('pkp-kw').value.trim()) || '';
    const st = ($('pkp-st') && $('pkp-st').value) || '';
    const list = panels
      .filter(p => (!st || p.status === st))
      .filter(p => (!kw || (p.name + p.cabinet + p.module + p.barcode + p.qrcode + p.panel_no + p.pid + p.material).indexOf(kw) >= 0));
    const tb = $('pkp-tbl').querySelector('tbody');
    if (!list.length) { tb.innerHTML = '<tr><td colspan="11" class="empty">没有板件</td></tr>'; return; }
    tb.innerHTML = list.map(p => {
      const remain = p.qty - p.packed_qty;
      return '<tr data-id="' + p.id + '">' +
        '<td><input type="checkbox" class="pkp-chk" data-id="' + p.id + '"></td>' +
        '<td class="mono">' + esc(p.panel_no || '') + '</td>' +
        '<td>' + esc(p.name) + '</td>' +
        '<td class="mono">' + p.L + '×' + p.W + '×' + esc(p.T) + '</td>' +
        '<td class="mono">' + (p.finish_l ? p.finish_l + '×' + p.finish_w : '—') + '</td>' +
        '<td>' + esc((p.cabinet || '') + (p.module ? ' / ' + p.module : '')) + '</td>' +
        '<td class="mono">' + esc((p.material || '') + ' ' + (p.color || '')) + '</td>' +
        '<td>' + p.qty + '</td>' +
        '<td>' + (remain > 0 ? '<b>' + remain + '</b> 待打包' : '<span class="tag blue">已打包</span>') + '</td>' +
        '<td class="mono" style="font-size:12px">' + esc(p.barcode || p.qrcode || '') + '</td>' +
        '<td>' + (myRole === 'admin' ? '<a class="lnk" data-act="edit">编辑</a> ' : '') +
        '<a class="lnk" data-act="label">🔖</a>' +
        (myRole === 'admin' && p.packed_qty === 0 ? ' <a class="lnk" data-act="del" style="color:#d4380d">删</a>' : '') + '</td></tr>';
    }).join('');
    tb.querySelectorAll('a[data-act]').forEach(a => {
      const id = parseInt(a.closest('tr').getAttribute('data-id'), 10);
      const p = panels.find(x => x.id === id);
      const act = a.getAttribute('data-act');
      a.onclick = async () => {
        if (act === 'edit') return panelModal(p);
        if (act === 'label') return printPanelLabels([p]);
        if (act === 'del') {
          if (!confirm('删除板件「' + p.name + '」？')) return;
          try { await api('/api/pack-panels/' + p.id, { method: 'DELETE' }); await refresh(); toast('已删除'); }
          catch (e) { toast(e.message, 1); }
        }
      };
    });
  }
  function panelModal(p) {
    const isNew = !p;
    const v = k => (p && p[k] != null ? p[k] : '');
    openModal(isNew ? '手工加板' : '编辑板件：' + p.name, '<div class="pk-form pk-form2">' +
      '<label>板件名称 *<input id="pf-name" value="' + esc(v('name')) + '"></label>' +
      '<label>产品板号<input id="pf-no" value="' + esc(v('panel_no')) + '"></label>' +
      '<label>长 mm *<input id="pf-L" value="' + esc(v('L')) + '"></label>' +
      '<label>宽 mm *<input id="pf-W" value="' + esc(v('W')) + '"></label>' +
      '<label>厚 mm<input id="pf-T" value="' + esc(v('T') || '18') + '"></label>' +
      '<label>数量<input id="pf-qty" value="' + esc(v('qty') || 1) + '"></label>' +
      '<label>完工长<input id="pf-fL" value="' + esc(v('finish_l')) + '"></label>' +
      '<label>完工宽<input id="pf-fW" value="' + esc(v('finish_w')) + '"></label>' +
      '<label>柜体<input id="pf-cab" value="' + esc(v('cabinet')) + '"></label>' +
      '<label>区域<input id="pf-module" value="' + esc(v('module')) + '"></label>' +
      '<label>材质<input id="pf-material" value="' + esc(v('material')) + '"></label>' +
      '<label>颜色<input id="pf-color" value="' + esc(v('color')) + '"></label>' +
      '<label>条形码<input id="pf-bc" value="' + esc(v('barcode')) + '" placeholder="留空自动分配"></label>' +
      '<label>加工备注<input id="pf-note" value="' + esc(v('note')) + '"></label>' +
      '</div>', async () => {
      const body = {
        name: $('pf-name').value.trim(), panel_no: $('pf-no').value.trim(),
        L: $('pf-L').value, W: $('pf-W').value, T: $('pf-T').value, qty: $('pf-qty').value,
        finishL: $('pf-fL').value, finishW: $('pf-fW').value,
        cabinet: $('pf-cab').value.trim(), module: $('pf-module').value.trim(),
        material: $('pf-material').value.trim(), color: $('pf-color').value.trim(),
        barcode: $('pf-bc').value.trim(), note: $('pf-note').value.trim(),
      };
      if (isNew) await api('/api/orders/' + orderId + '/panels', { method: 'POST', json: body });
      else await api('/api/pack-panels/' + p.id, { method: 'PUT', json: body });
      await refresh();
      closeModal();
      toast(isNew ? '已加板' : '已保存');
    });
  }

  /* ================= 标签报表 ================= */
  function renderLabelsTab(body) {
    const totalCb = bundles.reduce((s, b) => s + b.cb_L * b.cb_W, 0);
    const packers = Array.from(new Set(bundles.map(b => b.packer).filter(Boolean)));
    const packed = totalPacked();
    body.innerHTML = '<div class="card"><b>' + esc(order.order_no) + '</b>　' + typeTag(orderType()) +
      '　捆数 <b>' + bundles.length + '</b>　板件 <b>' + packed + '</b>/' + totalCount() +
      '　打包进度 <b>' + (totalCount() ? Math.round(packed / totalCount() * 100) : 0) + '%</b>' +
      '　纸皮总面积 <b>' + (Math.round(totalCb / 1000000 * 1000) / 1000) + '</b> ㎡' +
      '　打包人：' + esc(packers.join('、') || '—') +
      '　五金：' + esc(meta.hardware_status) + '</div>' +
      '<div class="np-toolbar">' +
      '<button class="np-btn pri" id="pkl-allbundles">🖨 批量打印全部捆包标签</button>' +
      '<button class="np-btn" id="pkl-allpanels">🔖 打印全部板件标签（按剩余数量）</button>' +
      '<input id="pkl-kw" placeholder="按捆号/打包人筛选" style="width:180px">' +
      '</div>' +
      '<div class="card" style="max-height:60vh;overflow:auto"><table class="tbl" id="pkl-tbl"><thead><tr>' +
      '<th>捆号</th><th>明细</th><th>块数</th><th>捆尺寸</th><th>纸皮</th><th>打包人</th><th>时间</th><th>操作</th>' +
      '</tr></thead><tbody></tbody></table></div>';
    $('pkl-allbundles').onclick = () => { if (bundles.length) printBundleLabels(bundles); else toast('还没有捆包', 1); };
    $('pkl-allpanels').onclick = printAllPanelLabels;
    $('pkl-kw').oninput = renderLabelRows;
    renderLabelRows();
  }
  function renderLabelRows() {
    const kw = (($('pkl-kw') && $('pkl-kw').value.trim().toLowerCase()) || '');
    const tb = $('pkl-tbl').querySelector('tbody');
    const list = bundles.filter(b => (!kw || (bundleNoStr(b.bundle_no) + ' ' + (b.packer || '')).toLowerCase().indexOf(kw) >= 0));
    if (!list.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">没有捆包</td></tr>'; return; }
    tb.innerHTML = list.map(b => {
      const items = JSON.parse(b.panels_json || '[]');
      const count = items.reduce((s, x) => s + x.qtyIn, 0);
      return '<tr data-id="' + b.id + '"><td><b>' + bundleNoStr(b.bundle_no) + '</b></td>' +
        '<td style="max-width:340px" class="hint">' + esc(items.slice(0, 5).map(x => (x.panelNo || x.name) + '×' + x.qtyIn).join('、')) + (items.length > 5 ? ' 等' + items.length + '种' : '') + '</td>' +
        '<td><b>' + count + '</b></td>' +
        '<td class="mono">' + b.L + '×' + b.W + '×' + b.H + '</td>' +
        '<td class="mono">' + b.cb_L + '×' + b.cb_W + '</td>' +
        '<td>' + esc(b.packer || '') + '</td>' +
        '<td class="hint">' + esc(String(b.created_at || '').slice(0, 16)) + '</td>' +
        '<td><a class="lnk" data-act="print">🖨 打印</a> <a class="lnk" data-act="panels">🔖 板件标签</a></td></tr>';
    }).join('');
    tb.querySelectorAll('a[data-act]').forEach(a => {
      const bid = parseInt(a.closest('tr').getAttribute('data-id'), 10);
      const b = bundles.find(x => x.id === bid);
      const act = a.getAttribute('data-act');
      a.onclick = () => {
        if (act === 'print') printBundleLabels([b]);
        else printBundlePanelLabels(b);
      };
    });
  }

  /* ================= 系统设置 ================= */
  function renderSettingsTab(body) {
    body.innerHTML = '<div class="card"><h3 style="margin-top:0">打包参数（全厂共用）</h3><div class="pk-form pk-form2">' +
      '<label>大纸皮长 mm<input id="ps-cbl" value="' + esc(settings.cardboard_length) + '"></label>' +
      '<label>大纸皮宽 mm<input id="ps-cbw" value="' + esc(settings.cardboard_width) + '"></label>' +
      '<label>每捆最大层数<input id="ps-layers" value="' + esc(settings.max_layers) + '"></label>' +
      '<label>捆包标签宽 mm<input id="ps-lw" value="' + esc(settings.bundle_label_w) + '"></label>' +
      '<label>捆包标签高 mm<input id="ps-lh" value="' + esc(settings.bundle_label_h) + '"></label>' +
      '</div><p class="hint">纸皮尺寸 =（捆长+2×捆高）×（捆宽+2×捆高）；利用率按大纸皮面积算。捆包标签尺寸按打印机纸卷调（默认 100×100）。</p>' +
      '<button class="np-btn pri" id="ps-save">💾 保存设置</button></div>' +
      '<div class="card"><h3 style="margin-top:0">语音设置（全厂共用）</h3><div class="pk-form">' +
      '<label>扫码播报模板<input id="ps-voice" value="' + esc(voiceTemplate()) + '" style="max-width:420px"></label></div>' +
      '<p class="hint">扫码成功后念出的内容，字段都来自打包导入的清单行：<b>{柜体}</b>=柜体列（单元柜名称）、<b>{名称}</b>=名称列（板件名称）、<b>{板号}</b>=产品板号、<b>{板件备注}</b>=板件备注列、<b>{数量}</b>=本次计入件数、<b>{本捆累计}</b>=本捆已扫总块数。示例：<b>{柜体}，{名称}，{板件备注}，本捆已扫{本捆累计}块</b>。某字段为空自动跳过；留空 = 扫码只响蜂鸣不播报。</p>' +
      '<button class="np-btn pri" id="ps-voicesave">💾 保存语音设置</button> ' +
      '<button class="np-btn" id="ps-voice-test">🔊 试听</button> <span class="hint">试听用示例板件数据，需电脑接了音箱/耳机</span></div>' +
      '<div class="card"><h3 style="margin-top:0">说明</h3>' +
      '<p class="hint">· 板件标签与排版标签同一版式（885×531 热敏），数据来自清单全字段，打包打的和排版打的完全一样。</p>' +
      '<p class="hint">· 捆包标签为老打包软件原版式（捆号+订单名标题、订单号、客户、包数、区域大数字+区域/名称/尺寸/条码表格），超行自动分页续打，每页带区域大数字。</p>' +
      '<p class="hint">· <b>打印机分工建议</b>：浏览器会记住"上次使用的打印机"——建议用 <b>Chrome 专打板件标签、Edge 专打捆包标签</b>，各自打一次选好打印机后，以后打印时目的地自动就是上次那台（网页无权自动切换打印机，这是浏览器安全限制；弹窗里选好直接回车即可）。</p>' +
      '<p class="hint">· 板件全部打包完成后订单自动锁定防误改；解锁需要管理员账号。</p></div>';
    $('ps-save').onclick = async () => {
      try {
        const d = await api('/api/pack/settings', {
          method: 'PUT',
          json: {
            cardboard_length: $('ps-cbl').value, cardboard_width: $('ps-cbw').value,
            max_layers: $('ps-layers').value, bundle_label_w: $('ps-lw').value, bundle_label_h: $('ps-lh').value,
            voice_template: $('ps-voice').value,
          },
        });
        Object.assign(settings, d.settings);
        toast('设置已保存');
      } catch (e) { toast(e.message, 1); }
    };
    $('ps-voicesave').onclick = async () => {
      try {
        const d = await api('/api/pack/settings', { method: 'PUT', json: { voice_template: $('ps-voice').value } });
        Object.assign(settings, d.settings);
        toast('语音设置已保存');
      } catch (e) { toast(e.message, 1); }
    };
    $('ps-voice-test').onclick = () => {
      const t = ($('ps-voice').value || '')
        .replace(/{柜体}/g, '厨房柜A1').replace(/{名称}/g, '竖隔板01').replace(/{板号}/g, '008')
        .replace(/{数量}/g, '1').replace(/{板件备注}/g, '对纹1').replace(/{本捆累计}/g, '12')
        .replace(/^[，,、\s]+|[，,、\s]+$/g, '');
      if (!t.trim()) { toast('模板是空的，扫码时只响蜂鸣', 1); return; }
      try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(t)); } catch (e) { toast('这台电脑不支持语音合成', 1); }
    };
  }

  /* ---------------- 导入打包板件 ---------------- */
  function importDialog() {
    const v = prompt('导入打包板件（打包清单与排版共用同一份）：\n\n' +
      '1 = 从订单的清单附件导入（排版用的那份 Excel）\n' +
      '2 = 从补单板件明细导入（手工录入的板件）\n' +
      '直接回车/取消 = 不导入', '1');
    if (v === '1') importFromAttachment();
    else if (v === '2') importFromItems();
  }
  async function importFromAttachment(skipProgressConfirm) {
    try {
      toast('正在读取订单清单附件…');
      const d = await api('/api/orders/' + orderId);
      const files = (d.files || []).filter(f => f.kind === 'checklist');
      if (!files.length) { toast('该订单没有清单附件 — 先在订单管理里导入清单，或改用补单明细导入', 1); return; }
      const f = files[0];
      const resp = await fetch('/api/files/' + f.id);
      const buf = await resp.arrayBuffer();
      const wb = XLSX.read(new Uint8Array(buf), { type: 'array' });
      const parsed = Importer.parseWorkbook(wb);
      if (!parsed.ok) { toast('清单解析失败：' + (parsed.error || '未知错误'), 1); return; }
      const parts = parsed.parts;
      const meta0 = { orderName: (parts[0] && parts[0].orderName) || '', designer: (parts[0] && parts[0].designer) || '' };
      const items = parts.map(p => ({
        pid: p.id, panelNo: p.productNo, name: p.name, cabinet: p.cabinet, module: p.module,
        area: p.module || p.cabinet,
        L: p.L, W: p.W, T: String(p.T || '18'), qty: p.qty || 1,
        material: p.material, color: p.color, barcode: p.barcode, qrcode: p.qrcode, note: p.note,
        finishL: p.finishL, finishW: p.finishW, edge: p.edge, grain: p.grain,
        grainGroup: p.grainGroup || '', special: p.special, src: p,
      }));
      await submitImport(items, parts.length, meta0, f.id, skipProgressConfirm);
    } catch (e) { toast('导入失败：' + e.message, 1); }
  }
  async function importFromItems() {
    try {
      const d = await api('/api/orders/' + orderId);
      const latestCheck = (d.files || []).find(f => f.kind === 'checklist');
      if (!(d.items || []).length) { toast('补单没有板件明细 — 到订单详情录入板件，或改用清单附件导入', 1); return; }
      /* M1-59：补齐颜色/区域/条码/封边等字段（行数与 qty 口径完全不变） */
      const items = d.items.map(it => ({
        pid: it.pid, panelNo: it.product_no || it.pid, name: it.name,
        cabinet: it.cabinet || '', module: it.module || '', area: it.module || it.cabinet || '',
        L: it.L, W: it.W, T: String(it.T || '18'), qty: it.qty || 1,
        material: it.material, color: it.color || '', barcode: it.barcode || '', qrcode: it.barcode || '',
        note: it.note, edge: String(it.edge || '').split('|').map(v => v.trim()),
        grain: it.grain || '', grainGroup: it.grain_group || '',
        special: /异形|是/.test(String(it.special || '')), src: null,
      }));
      await submitImport(items, items.length, {}, latestCheck ? latestCheck.id : 0);
    } catch (e) { toast('导入失败：' + e.message, 1); }
  }
  async function submitImport(items, expect, meta0, checklistFileId, skipProgressConfirm) {
    if (!skipProgressConfirm && panels.some(p => p.packed_qty > 0) && !confirm('该订单已有打包进度。重新导入会把同条码板件的清单字段刷新为清单最新内容（打包进度保留）。确定？')) return;
    const d = await api('/api/orders/' + orderId + '/panels/import', {
      method: 'POST',
      json: { items: items, meta: meta0 || {}, force: panels.some(p => p.packed_qty > 0) ? 1 : 0, checklistFileId: checklistFileId || 0 },
    });
    await refresh();
    toast('导入完成：新增 ' + d.added + ' 件' + (d.updated ? '，刷新清单字段 ' + d.updated + ' 件' : '') + '（预期 ' + expect + '）');
    speak('板件导入完成，共' + d.added + '件');
  }

  /* ---------------- 导出 Excel ---------------- */
  function exportPackingList() {
    if (!bundles.length) { toast('该订单暂无捆包', 1); return; }
    const rows = [];
    bundles.slice().sort((a, b) => a.bundle_no - b.bundle_no).forEach(b => {
      JSON.parse(b.panels_json || '[]').forEach(x => {
        rows.push([bundleNoStr(b.bundle_no), b.L, b.W, b.H, b.cb_L, b.cb_W, b.packer || '', String(b.created_at || '').slice(0, 19),
          x.area || x.module || x.cabinet || '', x.name, x.L, x.W, x.T, x.qtyIn, x.barcode || x.qrcode || '']);
      });
    });
    const aoa = [['捆号', '捆长', '捆宽', '捆高', '纸皮长', '纸皮宽', '打包人', '成捆时间', '区域', '板件名称', '长', '宽', '厚', '数量', '条码']].concat(rows);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '打包清单');
    /* 区域汇总（工地分货用）：一捆涉及多个区域时，每个区域各计 1 包（捆号两边都会列出） */
    const byArea = {};
    bundles.slice().sort((a, b) => a.bundle_no - b.bundle_no).forEach(b => {
      JSON.parse(b.panels_json || '[]').forEach(x => {
        const area = x.area || x.module || x.cabinet || '(未填区域)';
        if (!byArea[area]) byArea[area] = { packs: 0, bnos: [], panels: 0 };
        const rec = byArea[area];
        rec.panels += x.qtyIn || 0;
      });
      const areas = [];
      JSON.parse(b.panels_json || '[]').forEach(x => {
        const area = x.area || x.module || x.cabinet || '(未填区域)';
        if (areas.indexOf(area) < 0) areas.push(area);
      });
      areas.forEach(area => { byArea[area].packs++; byArea[area].bnos.push(bundleNoStr(b.bundle_no)); });
    });
    const aoa2 = [(meta && meta.order_name_src) ? [meta.order_name_src + '　区域汇总'] : ['区域汇总'],
      ['区域', '包数', '捆号（第几包）', '板件件数']].concat(
      Object.keys(byArea).sort().map(area => [area, byArea[area].packs, byArea[area].bnos.join('、'), byArea[area].panels]));
    const ws2 = XLSX.utils.aoa_to_sheet(aoa2);
    ws2['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
    ws2['!cols'] = [{ wch: 16 }, { wch: 8 }, { wch: 42 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(wb, ws2, '区域汇总');
    XLSX.writeFile(wb, (order.order_no || '订单') + '_打包清单.xlsx');
    toast('打包清单已导出（含区域汇总 sheet）');
  }
  function exportPanels() {
    if (!panels.length) { toast('没有可导出的板件', 1); return; }
    const aoa = [['板号', '名称', '长', '宽', '厚', '数量', '已打包', '状态', '柜体', '区域', '材质', '颜色', '完工长', '完工宽', '条形码', '备注']].concat(
      panels.map(p => [p.panel_no, p.name, p.L, p.W, p.T, p.qty, p.packed_qty, p.status, p.cabinet, p.module, p.material, p.color, p.finish_l, p.finish_w, p.barcode || p.qrcode, p.note]));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '板件');
    XLSX.writeFile(wb, (order.order_no || '订单') + '_打包板件.xlsx');
    toast('板件已导出');
  }
  /* M1-77：扫码打包「待打包板件」随时下载清单（按当前筛选，全字段 + 待打包数量） */
  function exportPendingList() {
    const list = filteredPending();
    if (!list.length) { toast('没有可下载的待打包板件', 1); return; }
    const cols = PK_COL_DEFS;
    const aoa = [cols.map(c => c.label).concat(['待打包数量'])].concat(
      list.map(p => cols.map(c => c.get(p)).concat([p.qty - p.packed_qty])));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '待打包板件');
    XLSX.writeFile(wb, (order.order_no || '订单') + '_待打包清单.xlsx');
    toast('已下载待打包清单（' + list.length + ' 种）');
  }
  function pendingExportAoa(list) {
    const cols = PK_COL_DEFS;
    return [cols.map(c => c.label).concat(['待打包数量'])].concat(
      list.map(p => cols.map(c => c.get(p)).concat([p.qty - p.packed_qty])));
  }

  /* ---------------- 弹窗 ---------------- */
  function openModal(title, html, onOk, opts) {
    closeModal();
    const ov = document.createElement('div');
    ov.className = 'pk-modal';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(20,30,40,0.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    ov.innerHTML = '<div class="pk-modal-box" style="background:#fff;border-radius:10px;min-width:420px;max-width:' + ((opts && opts.wide) ? '1080px' : '760px') + ';max-height:82vh;overflow:auto;padding:18px 20px;box-shadow:0 8px 30px rgba(0,0,0,0.25)">' +
      '<div style="display:flex;align-items:center;margin-bottom:10px"><b style="font-size:16px">' + esc(title) + '</b><span style="flex:1"></span>' +
      '<a class="lnk" data-mclose>✕ 关闭</a></div>' + html +
      '<div style="margin-top:14px;display:flex;gap:8px;justify-content:flex-end">' +
      (onOk ? '<button class="np-btn pri" id="pk-modal-ok">确定</button>' : '') + '</div></div>';
    main.appendChild(ov);
    ov.querySelector('[data-mclose]').onclick = closeModal;
    if (onOk) ov.querySelector('#pk-modal-ok').onclick = () => Promise.resolve(onOk()).catch(e => toast(e.message, 1));
  }
  function closeModal() {
    const ov = main && main.querySelector('.pk-modal');
    if (ov) ov.remove();
  }

  /* ---------------- 对外接口 ---------------- */
  window.PackingPage = {
    async enter(container, id) {
      const seq = ++pkRenderSeq;
      main = container; active = true;
      /* M1-100 不再 await /api/me：先同步画骨架+缓存直出，权限后台补齐，服务端慢也不「没反应」 */
      api('/api/me').then(d => { if (seq === pkRenderSeq && active) myRole = (d.user && d.user.role) || ''; }).catch(() => { });
      if (id) await enterOrder(id, false, seq).catch(e => { if (seq === pkRenderSeq) { toast(e.message, 1); renderOrderPicker(seq, pkListCache).catch(() => { }); } });
      else await renderOrderPicker(seq, id ? null : pkListCache);
    },
    leave() { active = false; pkRenderSeq++; },
    /* 测试钩子（jsdom 用）：暴露筛选纯函数与编辑弹窗，不影响正常 UI */
    _test: {
      renderFilterBar, evalCond, filterPanels, PK_FILTER_FIELDS, editBundleDialog,
      renderScan, renderPending, renderEntries, renderDraft, renderBundles, setBanner, voiceTemplate, buildSpeakText, decEntry,
      bundleAreaDigits, bundleRowsOf, exportPackingList, bundleLabelPayloads, bundleWatermark,
      bundleItemAsPanel, queryBundledPanels, hasBundleQuery, fstateBundle, enterOrder, importFromAttachment,
      renderShell, renderPanelsTab, renderPanelsRows, exportPendingList, pendingExportAoa, openRemarkEdit, finishDraft, filteredPending, TABS, stepBarHtml,
      setState(o) {
        if (o.myRole !== undefined) myRole = o.myRole;
        if (o.fstateScan) { fstateScan.conds = o.fstateScan.conds || []; fstateScan.logic = o.fstateScan.logic || 'and'; }
        if (o.panels) panels = o.panels;
        if (o.bundles) bundles = o.bundles;
        if (o.meta) meta = o.meta;
        if (o.order) order = o.order;
        if (o.main) main = o.main;
        if (o.draft !== undefined) draft = o.draft;
        if (o.settings) Object.assign(settings, o.settings);
        if (o.scanEntries) scanEntries = o.scanEntries;
        if (o.orderId !== undefined) orderId = o.orderId;
      },
      resetEditFs() { editBundleDialog.fsL = null; editBundleDialog.fsR = null; },
    },
  };
})();
