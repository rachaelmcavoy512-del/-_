/* ============================================================
 * nesting-page.js — 开料排版模块（M1-4）
 * 引擎 100% 复用单机版（public/js/lib/），存储层换成服务端：
 *   · 项目自动保存 → PUT /api/orders/:id/project（多电脑共享）
 *   · 清单从订单附件读取（或补单板件明细直接进排版）
 *   · SAW/PDF/ZIP 产出自动归档到订单（POST files + exports 表）
 * ============================================================ */
'use strict';
(function () {
  let active = false;        // 页面是否激活（键盘快捷键守卫）
  let orderId = null;
  let order = null;          // {id, order_no, source, status, customer, ...}
  /* M1-110 已开料闸门信息：电子锯/雕刻机已完成或已有大板标记开料（防覆盖已开记录、重复开料） */
  function cutLockedInfo() {
    if (!order) return [];
    let cs = null;
    try { cs = order.cut_stats ? JSON.parse(order.cut_stats) : null; } catch (e) { }
    const n = cs && +cs.cut > 0 ? +cs.cut : 0;
    const parts = [];
    if (order.saw_done) parts.push('电子锯已完成');
    if (order.cnc_cut) parts.push('雕刻机已开料');
    if (n > 0) parts.push('已开 ' + n + ' 张大板');
    return parts;
  }
  let hadProject = false;    // 打开时云端是否已有项目
  let cloudVersion = 0;
  let dirty = false;
  let saving = false;
  let saveTimer = null;
  let root = null;           // 页面容器 div.np

  /* M1-73（用户 2026-12-26 确认）：开料参数跨订单记忆——「保存并重新排版」时把整套参数
     存本机（localStorage fms_np_params_v1），以后打开任何新订单/老项目缺参数字段时
     默认用上次保存的那套，不再每单重新调。云端项目自带的 params 仍优先（换电脑打开
     同一订单用该订单保存过的参数，数据正确性不受影响）。与 M1-20 筛选板件「本机记忆」同款机制。
     满板优先不再特殊默认关——跟其它参数一样跟随上次保存的值。 */
  const NP_PARAMS_KEY = 'fms_np_params_v1';
  function loadSavedParams() {
    const base = { kerf: 4.5, minRemnant: 100, rotatable: true, grouping: 'material', grainCluster: true, sheetGrain: 'long', trim: 5 };
    try {
      const saved = JSON.parse(localStorage.getItem(NP_PARAMS_KEY) || 'null');
      if (saved && typeof saved === 'object') return Object.assign(base, saved);
    } catch (e) { /* 本机记忆损坏 → 出厂默认 */ }
    return base;
  }
  function rememberParams() {
    try { localStorage.setItem(NP_PARAMS_KEY, JSON.stringify(state.params)); } catch (e) { /* 存不上不致命 */ }
  }

  const state = {
    params: loadSavedParams(),
    orderName: '',
    groups: [],
    openKey: null,
    clip: [],
    snapshots: [],   /* M1-40 第二批：重排前自动布局快照（最多 3 帧，随项目存云端，换电脑可恢复） */
    routeWrites: [], /* M1-40 第二批：去向改动待回写队列 {barcode,name,to}（1.2s 合并一批，回写标准清单+两份CSV+面积统计） */
    filter: null,   // 排版板件筛选 {conds:[{field,op,value,value2}], match:'all'|'any'}；被排除的板件不进排版/SAW/标签，打包仍用完整清单
  };
  let sel = null;
  let moveTargets = [];

  /* ---------------- 基础工具 ---------------- */
  function $(id) { return root ? root.querySelector('#' + id) : null; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
    /* M1-40 全局异常提示：任何未捕获异常立即 toast 报错——此前引擎异常被事件处理器静默吞掉，
     表现为「点了没反应没提示」（用户 2026-12-15 报告的对纹件挪不动即此因） */
  window.addEventListener('error', function (ev) {
    if (ev && ev.message && ev.message.indexOf('Script error') >= 0) return;
    toast('操作出错：' + ((ev && ev.message) || '未知错误') + '（已中断，数据未受影响，请截图反馈）', true);
  });
  function toast(msg, bad) {
    let t = document.getElementById('fms-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fms-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 3600);
  }

  /* ---------------- 排版板件筛选（只排部分板件；打包始终用整份清单） ---------------- */
  const FILTER_FIELDS = [
    { key: 'material', label: '材质', type: 'text' },
    { key: 'name', label: '板件名称', type: 'text' },
    { key: 'color', label: '颜色', type: 'text' },
    { key: 'cabinet', label: '柜体', type: 'text' },
    { key: 'module', label: '模块', type: 'text' },
    { key: 'note', label: '板件备注', type: 'text' },
    { key: 'grain', label: '纹理', type: 'text' },
    { key: 'route', label: '开料去向', type: 'text' },
    { key: 'orderName', label: '订单名', type: 'text' },
    { key: 'T', label: '厚度', type: 'num' },
    { key: 'L', label: '长度', type: 'num' },
    { key: 'W', label: '宽度', type: 'num' },
    { key: 'qty', label: '数量', type: 'num' },
    { key: 'finishL', label: '成品长', type: 'num' },
    { key: 'finishW', label: '成品宽', type: 'num' },
  ];
  const FILTER_TEXT_OPS = [['contains', '包含'], ['ncontains', '不包含'], ['eq', '等于'], ['ne', '不等于'], ['empty', '为空'], ['nempty', '不为空']];
  const FILTER_NUM_OPS = [['eq', '='], ['ne', '≠'], ['gt', '＞'], ['gte', '≥'], ['lt', '＜'], ['lte', '≤'], ['between', '介于'], ['empty', '为空'], ['nempty', '不为空']];
  function condMatch(p, c) {
    const raw = p[c.field];
    if (c.op === 'empty') return String(raw == null ? '' : raw).trim() === '';
    if (c.op === 'nempty') return String(raw == null ? '' : raw).trim() !== '';
    const f = FILTER_FIELDS.find(x => x.key === c.field);
    if (f && f.type === 'num') {
      const v = Number(raw) || 0, a = Number(c.value) || 0, b = Number(c.value2) || 0;
      if (c.op === 'eq') return v === a;
      if (c.op === 'ne') return v !== a;
      if (c.op === 'gt') return v > a;
      if (c.op === 'gte') return v >= a;
      if (c.op === 'lt') return v < a;
      if (c.op === 'lte') return v <= a;
      if (c.op === 'between') return v >= Math.min(a, b) && v <= Math.max(a, b);
      return true;
    }
    const sv = String(raw == null ? '' : raw), tv = String(c.value == null ? '' : c.value);
    if (c.op === 'contains') return sv.indexOf(tv) >= 0;
    if (c.op === 'ncontains') return sv.indexOf(tv) < 0;
    if (c.op === 'eq') return sv === tv;
    if (c.op === 'ne') return sv !== tv;
    return true;
  }
  function partExcluded(p) {
    const f = state.filter;
    if (!f || !f.conds || !f.conds.length) return false;
    const rs = f.conds.map(c => condMatch(p, c));
    return f.match === 'any' ? !rs.some(Boolean) : !rs.every(Boolean);
  }
  function excludedSet() {
    const s = new Set();
    if (!state.filter) return s;
    state.groups.forEach(g => (g.parts || []).forEach(p => { if (partExcluded(p)) s.add(p.id); }));
    return s;
  }
  /* 筛选条件本机保存（fms_ns_filter_v1）：设置一次，以后导入的每个订单自动沿用——
     例如「开料去向=电子锯」设好后，新订单导入即只排电子锯件，不用每单重设 */
  const NS_FILTER_KEY = 'fms_ns_filter_v1';
  function loadSavedFilter() {
    try {
      const f = JSON.parse(localStorage.getItem(NS_FILTER_KEY) || 'null');
      return (f && f.conds && f.conds.length) ? f : null;
    } catch (e) { return null; }
  }
  function saveFilterPrefs() {
    try {
      if (state.filter) localStorage.setItem(NS_FILTER_KEY, JSON.stringify(state.filter));
      else localStorage.removeItem(NS_FILTER_KEY);
    } catch (e) { }
  }
  function clearFilter(silent) {
    state.filter = null;
    saveFilterPrefs();
    if (!silent) { save(); render(); toast('已清除筛选，全部板件参与排版'); }
  }
  /* 校正筛选里的去向值：历史保存的值（如错别字"电子据"）在本单数据里不存在时，
     自动改成第一个有效去向——防止"看起来对、实际全部排除" */
  function sanitizeFilterRoutes() {
    const f = state.filter;
    if (!f || !f.conds) return false;
    const routes = [];
    state.groups.forEach(g => (g.parts || []).forEach(function (p) {
      const v = String(p.route || '').trim();
      if (v && routes.indexOf(v) < 0) routes.push(v);
    }));
    if (!routes.length) return false;
    let changed = false;
    f.conds.forEach(function (c) {
      if (c.field === 'route' && c.op !== 'empty' && c.op !== 'nempty') {
        const v = String(c.value || '').trim();
        if (v && routes.indexOf(v) < 0) { c.value = routes[0]; changed = true; }
      }
    });
    if (changed) { saveFilterPrefs(); save(); }
    return changed;
  }
  function filterDialog() {
    const f = state.filter || { conds: [], match: 'all' };
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(20,30,40,0.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    ov.innerHTML = '<div style="background:#fff;border-radius:10px;min-width:660px;max-width:780px;max-height:86vh;overflow:auto;padding:16px 18px">' +
      '<h3 style="margin:0 0 6px;font-size:16px">🎯 筛选排版板件</h3>' +
      '<p class="hint" style="margin:0 0 10px;font-size:12px;line-height:1.7">设置条件后，<b>符合条件</b>的板件参与排版（排版图 / SAW包 / 打印标签 / 统计只含这些）；不符合的被排除。<b>打包模块不受影响</b>——始终用整份清单。已排好的板不受影响，重新「排版此组 / 一键排版全部」后按新筛选生效。</p>' +
      '<div id="nf-conds" style="display:flex;flex-direction:column;gap:6px"></div>' +
      '<div style="margin:10px 0;display:flex;align-items:center;gap:14px">' +
      '<button class="np-btn sm" id="nf-add">＋ 加条件</button>' +
      '<span style="font-size:13px">条件之间：<label style="margin-right:10px"><input type="radio" name="nf-match" value="all"> 全部满足</label>' +
      '<label><input type="radio" name="nf-match" value="any"> 任一满足</label></span></div>' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button class="np-btn" id="nf-clear">清除筛选</button>' +
      '<button class="np-btn" id="nf-cancel">取消</button>' +
      '<button class="np-btn pri" id="nf-ok">应用筛选</button></div></div>';
    document.body.appendChild(ov);
    const condsEl = ov.querySelector('#nf-conds');
    let conds = (f.conds || []).map(c => Object.assign({}, c));
    if (!conds.length) conds.push({ field: 'material', op: 'contains', value: '', value2: '' });
    function opOptions(type, cur) {
      const ops = type === 'num' ? FILTER_NUM_OPS : FILTER_TEXT_OPS;
      return ops.map(o => '<option value="' + o[0] + '"' + (cur === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('');
    }
    function renderConds() {
      condsEl.innerHTML = conds.map(function (c, i) {
        const fd = FILTER_FIELDS.find(x => x.key === c.field) || FILTER_FIELDS[0];
        const needVal = c.op !== 'empty' && c.op !== 'nempty';
        /* 开料去向：下拉选择实际存在的去向值（全部/电子锯/雕刻机…），不用手打防错别字 */
        let valHtml;
        if (c.field === 'route' && needVal) {
          const routes = [];
          state.groups.forEach(g => (g.parts || []).forEach(function (p) {
            const v = String(p.route || '').trim();
            if (v && routes.indexOf(v) < 0) routes.push(v);
          }));
          if (!routes.length) routes.push('电子锯', '雕刻机');
          if (routes.indexOf(String(c.value || '').trim()) < 0) c.value = routes[0];   // 历史保存的错值（如"电子据"）自动纠正
          valHtml = '<select data-ci="' + i + '" data-k="value" style="width:140px">' +
            routes.map(v => '<option value="' + esc(v) + '"' + (String(c.value) === v ? ' selected' : '') + '>' + esc(v) + '</option>').join('') + '</select>';
        } else {
          valHtml = (needVal
            ? '<input data-ci="' + i + '" data-k="value" value="' + esc(c.value == null ? '' : c.value) + '" placeholder="值" style="width:120px">' +
              (c.op === 'between' ? ' ～ <input data-ci="' + i + '" data-k="value2" value="' + esc(c.value2 == null ? '' : c.value2) + '" placeholder="值2" style="width:90px">' : '')
            : '<span class="hint">（无需值）</span>');
        }
        return '<div class="nf-row" style="display:flex;align-items:center;gap:6px">' +
          '<select data-ci="' + i + '" data-k="field" style="width:110px">' +
          FILTER_FIELDS.map(x => '<option value="' + x.key + '"' + (x.key === c.field ? ' selected' : '') + '>' + x.label + '</option>').join('') +
          '</select>' +
          '<select data-ci="' + i + '" data-k="op" style="width:80px">' + opOptions(fd.type, c.op) + '</select>' +
          valHtml +
          '<button class="np-btn sm danger" data-del="' + i + '">删</button></div>';
      }).join('');
      condsEl.querySelectorAll('select,input').forEach(el => {
        const ci = parseInt(el.getAttribute('data-ci'), 10);
        const k = el.getAttribute('data-k');
        if (!k) return;
        el.onchange = el.oninput = function () {
          if (k === 'field') {
            const fd = FILTER_FIELDS.find(x => x.key === el.value);
            conds[ci].field = el.value;
            conds[ci].op = (fd && fd.type === 'num') ? 'gte' : (el.value === 'route' ? 'eq' : 'contains');
            conds[ci].value = ''; conds[ci].value2 = '';
            renderConds();
            return;
          }
          conds[ci][k] = el.value;
        };
      });
      condsEl.querySelectorAll('[data-del]').forEach(btn => {
        btn.onclick = function () {
          conds.splice(parseInt(btn.getAttribute('data-del'), 10), 1);
          if (!conds.length) conds.push({ field: 'material', op: 'contains', value: '', value2: '' });
          renderConds();
        };
      });
    }
    renderConds();
    ov.querySelectorAll('input[name=nf-match]').forEach(r => { r.checked = (r.value === (f.match || 'all')); });
    ov.querySelector('#nf-add').onclick = function () {
      conds.push({ field: 'material', op: 'contains', value: '', value2: '' });
      renderConds();
    };
    ov.querySelector('#nf-cancel').onclick = () => ov.remove();
    ov.querySelector('#nf-clear').onclick = function () { ov.remove(); clearFilter(); };
    ov.querySelector('#nf-ok').onclick = function () {
      const match = (ov.querySelector('input[name=nf-match]:checked') || {}).value || 'all';
      if (conds.some(c => (c.op !== 'empty' && c.op !== 'nempty' && String(c.value || '').trim() === '' && c.op !== 'between') || (c.op === 'between' && String(c.value || '').trim() === '' && String(c.value2 || '').trim() === ''))) {
        toast('有条件没填值，请填写或删除该条件', 1);
        return;
      }
      state.filter = { conds: conds, match: match };
      saveFilterPrefs();   // 本机记住这套筛选，以后导入的订单自动沿用
      const excl = excludedSet();
      ov.remove();
      save(); render();
      toast('筛选已应用：排除 ' + excl.size + ' 件，参与排版 ' + (state.groups.reduce((s, g) => s + g.parts.length, 0) - excl.size) + ' 件。重新排版后生效');
    };
  }
  function hue(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
    return h;
  }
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

  /* ---------------- 云端项目存储 ---------------- */
  function setCloud(mode, ver) {
    const el = $('npCloud');
    if (!el) return;
    if (mode === 'saved') { el.textContent = '☁ 已保存云端 v' + ver; el.className = 'np-cloud saved'; }
    else if (mode === 'saving') { el.textContent = '☁ 保存中…'; el.className = 'np-cloud'; }
    else if (mode === 'pending') { el.textContent = '☁ 有改动待保存…'; el.className = 'np-cloud'; }
    else if (mode === 'error') { el.textContent = '☁ 保存失败（将重试）'; el.className = 'np-cloud'; el.style.color = '#d4380d'; return; }
    el.style.color = '';
  }
  function save() {  // 兼容单机版全部 save() 调用点：改为云端防抖保存
    if (!orderId || !active) return;
    dirty = true;
    if (!saving) setCloud('pending');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 1200);
  }
  /* ---------------- M1-40 第二批（用户 2026-12-15 确认）：布局快照 + 去向回写 ---------------- */
  /* 重排前自动存布局快照：排版此组/一键排版全部/恢复并重排/重排本板/锯台序归一等动作前调用。
     最多 3 帧（随项目存云端），恢复时当前状态也会先存一帧，恢复错了还能退回来。 */
  function pushSnapshot(label) {
    try {
      if (!state.groups.some(g => (g.sheets || []).length)) return false;   // 还没排过版，无需快照
      state.snapshots = state.snapshots || [];
      state.snapshots.unshift({
        t: new Date().toISOString().replace('T', ' ').slice(0, 19),
        label: label,
        groups: JSON.parse(JSON.stringify(state.groups)),
      });
      if (state.snapshots.length > 3) state.snapshots.length = 3;
      dirty = true;
      return true;
    } catch (e) { return false; }   // 快照失败不阻塞重排本身
  }
  /* 去向改动回写：ppRoute 入队 → 1.2s 合并一批 → 重跑转换管线（csv-src + 服务器规则），
     以当前标准清单「开料去向」列为基准（保留清单转换里的手动改判）+ 应用本次改动，
     重新生成 标准清单xlsx + 电子锯CSV + 雕刻机CSV（各上新版本，总行数不变只换分配）
     → 面积统计自动重算存库（不再需要手点「一键重算」）。 */
  let routeWriteTimer = null, routeWriting = false;
  function queueRouteWrite(barcode, name, to) {
    if (!barcode) { toast('该板件没有条码（找不到清单行），去向改动只保存在排版项目里，未回写清单', 1); return; }
    state.routeWrites = state.routeWrites || [];
    const ex = state.routeWrites.find(x => x.barcode === barcode);
    if (ex) ex.to = to; else state.routeWrites.push({ barcode: barcode, name: name, to: to });
    /* M1-53 回写确认制（用户 2026-12-24 确认）：产线调整不再自动回写（每调一块就生成一版附件，
       调一批板件会产生大量版本）——只入队+黄条提示，点「立即回写」/「一键排版全部」完成/
       离开页面确认时才真正回写。附件内容与格式不变，只改触发时机。 */
    renderRouteBanner();
  }
  /* 回写确认黄条：routeWrites 队列非空时常驻工具栏下方，一键直达回写 */
  function renderRouteBanner() {
    const bar = document.getElementById('npRouteBanner');
    if (!bar) return;
    const n = (state.routeWrites || []).length;
    if (!n) { bar.style.display = 'none'; bar.innerHTML = ''; return; }
    bar.style.display = 'flex';
    bar.innerHTML = '<span>⚠ 有 <b>' + n + '</b> 处产线调整未回写——清单附件（标准清单/电子锯CSV/雕刻机CSV）还是旧版，拿去开料前请先回写</span>' +
      '<button class="np-btn pri" id="npBtnFlushRoute">立即回写</button>';
    const btn = document.getElementById('npBtnFlushRoute');
    if (btn) btn.onclick = function () { flushRouteWrites(); };
  }
  async function flushRouteWrites() {
    if (routeWriting || !(state.routeWrites || []).length) return;
    routeWriting = true;
    const writes = state.routeWrites.slice();
    try {
      const d = await api('/api/orders/' + orderId);
      const files = d.files || [];
      const cf = files.find(x => x.kind === 'checklist');
      const srcF = files.find(x => x.kind === 'csv-src');
      if (!cf || !srcF) throw new Error('订单缺少 标准清单/原始CSV 附件，无法回写');
      /* 1. 读原始样表 CSV（BOM→utf8，否则 gbk）+ 服务器转换规则 → 重跑转换管线 */
      const buf = new Uint8Array(await (await fetch('/api/files/' + srcF.id)).arrayBuffer());
      let csvText;
      if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) csvText = new TextDecoder('utf-8').decode(buf);
      else { try { csvText = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { csvText = new TextDecoder('gbk').decode(buf); } }
      const st0 = await api('/api/convert/settings').catch(() => ({}));
      const rules = st0 && st0.rules ? JSON.parse(st0.rules) : undefined;
      const result = ConvertEngine.run({ text: csvText, rules: rules });
      /* 2. 当前分配基准 = 最新标准清单的「开料去向」列（按数字条码对行），再应用本次改动 */
      const cbuf = new Uint8Array(await (await fetch('/api/files/' + cf.id)).arrayBuffer());
      const cwb = XLSX.read(cbuf, { type: 'array' });
      const aoa = XLSX.utils.sheet_to_json(cwb.Sheets[cwb.SheetNames[0]], { header: 1, raw: true });
      const head = aoa[0] || [];
      const iQr = head.indexOf('数字条码'), iRoute = head.indexOf('开料去向');
      if (iQr < 0 || iRoute < 0) throw new Error('标准清单缺「数字条码/开料去向」列，无法回写');
      const routeMap = {};
      for (let r = 1; r < aoa.length; r++) {
        const bc = String(aoa[r][iQr] == null ? '' : aoa[r][iQr]).trim();
        const rt = String(aoa[r][iRoute] == null ? '' : aoa[r][iRoute]).trim();
        if (bc && rt) routeMap[bc] = rt;
      }
      let changed = 0;
      writes.forEach(w => { routeMap[w.barcode] = w.to; changed++; });
      /* 3. 全量覆盖式改判（row→catId 按 checklist 基准+改动），重分流重建三份产物 */
      const ov = {};
      result.recs.forEach(function (rec) {
        const bc = String(rec.std['数字条码'] || '').trim();
        const rt = routeMap[bc];
        if (!rt) return;
        const cat = result.rules.categories.find(c => c.name === rt);
        if (cat) ov[String(rec.ri)] = cat.id;
      });
      const rebuilt = ConvertEngine.reclassify(result, ov);   // 内部已重建 fullAoa/cncText（含手动改判保留逻辑）
      /* 4. 上传附件（同名新版本）：标准清单 + 各去向 CSV（GBK 编码，与导入时一致）。
         M1-53d（用户 2026-12-24 严肃要求）：标准清单若与线上逐格一致（净变化为零，如改过去又改回来）
         则跳过上传不升版本——清单版本号必须真实反映内容变化，避免「明明没变还涨版本」干扰核对。 */
      function aoaSame(a, b) {
        if (!a || !b || a.length !== b.length) return false;
        for (let r = 0; r < a.length; r++) {
          const ra = a[r] || [], rb = b[r] || [];
          const n = Math.max(ra.length, rb.length);
          for (let c = 0; c < n; c++) {
            const va = ra[c], vb = rb[c];
            if (va == null && vb == null) continue;
            if (typeof va === 'number' || typeof vb === 'number') { if (Number(va) !== Number(vb)) return false; }
            else if (String(va == null ? '' : va).trim() !== String(vb == null ? '' : vb).trim()) return false;
          }
        }
        return true;
      }
      const checklistSame = aoaSame(rebuilt.fullAoa, aoa);
      if (!checklistSame) {
        const wb = ConvertEngine.buildWorkbook(XLSX, rebuilt.fullAoa, result.rules);
        const xlsxOut = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
        await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(cf.orig_name) + '&kind=checklist', { method: 'POST', raw: new Uint8Array(xlsxOut) });
      }
      const csvNames = {};
      files.filter(x => x.kind === 'cnc-csv').forEach(x => {
        const m = /^(.*)_(电子锯|雕刻机)\.csv$/.exec(x.orig_name || '');
        if (m) csvNames[m[2]] = m[1];
      });
      for (const catName of Object.keys(rebuilt.cncText || {})) {
        const base = csvNames[catName] || cf.orig_name.replace(/_标准清单\.xlsx$/, '');
        const bytes = window.__gbkEncode ? new Uint8Array(window.__gbkEncode(rebuilt.cncText[catName])) : new TextEncoder().encode(rebuilt.cncText[catName]);
        await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(base + '_' + catName + '.csv') + '&kind=cnc-csv', { method: 'POST', raw: bytes });
      }
      /* 5. 面积统计同步（实时化：不再依赖手点「一键重算」） */
      const stats = ConvertEngine.computeAreaStats(rebuilt.fullAoa);
      if (stats && stats.total && stats.total.n) {
        await api('/api/orders/' + orderId + '/area-stats', { method: 'POST', json: { stats: stats } }).catch(() => {});
      }
      state.routeWrites = (state.routeWrites || []).filter(x => !writes.some(w => w.barcode === x.barcode));
      renderRouteBanner();
      toast('✅ 去向改动已回写：' + changed + ' 件 → ' + (checklistSame ? '标准清单内容无变化未升版本；' : '标准清单已更新为新版本；') + '电子锯CSV/雕刻机CSV 已更新' + (stats && stats.total ? '，面积统计已同步' : '') + '（「⬇ 雕刻机清单」导出的即最新分配）');
    } catch (e) {
      toast('去向回写失败（改动已保留，下次保存时自动重试）：' + e.message, 1);
      clearTimeout(routeWriteTimer);
      routeWriteTimer = setTimeout(flushRouteWrites, 5000);
    } finally { routeWriting = false; }
  }
  async function saveNow() {
    if (!orderId || !active) return;
    clearTimeout(saveTimer);
    if (!dirty && cloudVersion) return;
    dirty = false; saving = true; setCloud('saving');
    try {
      const d = await api('/api/orders/' + orderId + '/project', { method: 'PUT', json: { json: JSON.stringify(state) } });
      cloudVersion = d.version; setCloud('saved', d.version);
      // 服务端按开料记录联动了状态（生产中/开料完成）→ 同步本地，页头显示保持一致
      if (order && d.status && d.status !== order.status) {
        /* M1-110 重新排版把已完成状态拉回时强提醒：防师傅忘点完成导致重复开料 */
        const ci = cutLockedInfo();
        if (['生产中', '开料完成'].includes(order.status) && ['排版中', '已出料单'].includes(d.status) && ci.length) {
          toast('⚠ 本单已开料（' + ci.join('、') + '），重新排版已把订单状态退回「' + d.status + '」——请与车间确认确实要重开，避免同一批料重复开', 1);
        }
        order.status = d.status;
      }
      // 首次保存且订单还在「已导入」→ 自动流转到「排版中」
      if (!hadProject && order && order.status === '已导入') {
        try { await api('/api/orders/' + orderId + '/status', { method: 'POST', json: { status: '排版中' } }); order.status = '排版中'; } catch (e) { /* 状态流转失败不阻塞 */ }
      }
    } catch (e) {
      dirty = true; setCloud('error');
      toast('云端保存失败：' + e.message + '（改动还在页面里，会自动重试）', 1);
    }
    saving = false;
    if (dirty) save();
    /* M1-53 回写确认制：保存云端项目不再自动触发回写（原「回写失败过的去向改动随保存自动
       重试」取消）——回写只由「立即回写」按钮 / 「一键排版全部」完成 / 离开页面确认触发；
       已确认回写中途失败的重试仍由 flushRouteWrites 内部 5s 自动重试兜底 */
  }
  async function setStatus(st, ask) {
    if (ask && !confirm('是否把订单状态改为「' + st + '」？')) return;
    try {
      await api('/api/orders/' + orderId + '/status', { method: 'POST', json: { status: st } });
      order.status = st;
      toast('订单状态已改为「' + st + '」');
    } catch (e) { toast('状态修改失败：' + e.message, 1); }
  }
  /* M1-73 锁定/解锁/SAW 导出留痕与状态联动（服务端统一收口，页面零额外弹窗）：
     lock→已出料单（可交车间）、unlock→排版中（重排中）、saw→SAW 版本 +1，均写操作日志 */
  async function traceLock(act) {
    if (!orderId || !active) return;
    try {
      const d = await api('/api/orders/' + orderId + '/lock-trace', { method: 'POST', json: { act: act, v: cloudVersion || 1 } });
      if (order) {
        if (d.status) order.status = d.status;
        if (d.lock_trace) order.lock_trace = JSON.stringify(d.lock_trace);
        if (d.saw_ver != null) order.saw_ver = d.saw_ver;
      }
    } catch (e) { toast('留痕记录失败：' + e.message, 1); }
  }
  /** 产出归档：SAW/PDF/ZIP 上传到订单文件库（服务端同时写 exports 表） */
  async function uploadArchive(blob, name, kind) {
    try {
      const buf = await blob.arrayBuffer();
      await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(name) + '&kind=' + kind, { method: 'POST', raw: buf });
      toast('「' + name + '」已归档到订单');
    } catch (e) { toast('归档失败：' + e.message + '（文件已下载到本机）', 1); }
  }

  /* ---------------- 打开页面 ---------------- */
  async function open(main, oid) {
    /* M1-53 回写确认制：离开当前订单前，未回写的产线调整弹窗确认（附件是旧版，拿去开料有风险） */
    if (active && orderId && (state.routeWrites || []).length) {
      if (confirm('当前订单有 ' + state.routeWrites.length + ' 处产线调整未回写——清单附件（标准清单/电子锯CSV/雕刻机CSV）还是旧版。\n\n现在回写吗？\n「确定」= 回写后再离开；「取消」= 不回写直接离开（附件保持旧版，可在数据校验里看到）。')) {
        await flushRouteWrites();
      } else {
        toast('已跳过回写——当前订单的清单附件保持旧版', 1);
      }
    }
    const seq = ++nsOpenSeq;
    active = true; orderId = oid;
    hadProject = false; cloudVersion = 0; dirty = false; sel = null;
    state.groups = []; state.openKey = null; state.clip = []; state.orderName = '';
    state.snapshots = []; state.routeWrites = []; state.checklistFileId = 0;
    state.params = loadSavedParams();   /* M1-73：新订单默认=上次保存的参数（跨订单记忆） */
    main.innerHTML = '<h2>🔨 开料排版</h2><div class="card">加载中…</div>';
    let d;
    try { d = await api('/api/orders/' + oid); }
    catch (e) { if (seq === nsOpenSeq && active) main.innerHTML = '<div class="card">' + esc(e.message) + '</div>'; return; }
    if (seq !== nsOpenSeq || !active) return;   /* 切页后丢弃过期响应，不覆盖当前页面 */
    order = d.order;
    buildShell(main, d);
    refreshSpecLibCache();   /* M1-49 规格库缓存：导入/重置默认规格用（异步，不阻塞打开） */
    // 恢复云端项目
    try {
      const pr = await api('/api/orders/' + oid + '/project');
      if (seq !== nsOpenSeq || !active) return;   /* 切页后停止恢复项目与 render() */
      const pj = pr.project && pr.project.json;
      if (pj && Array.isArray(pj.groups) && pj.groups.length) {
        Object.assign(state, pj);
        migrateLedger();   /* M1-45：先迁移旧台账（不依赖排序，且不能被后面的异常吞掉） */
        Importer.sortGroups(state.groups);   // M1-34 老项目按新材质优先级重排（混油→木皮→免漆）
        state.params = Object.assign(loadSavedParams(), pj.params || {});   /* M1-73：基底=本机记忆（老项目缺字段补齐），项目自带 params 优先 */
        if (state.clip && !Array.isArray(state.clip)) state.clip = [state.clip];
        if (!Array.isArray(state.clip)) state.clip = [];
        /* M1-40 第二批：老项目无快照/回写队列字段 → 补默认 */
        if (!Array.isArray(state.snapshots)) state.snapshots = [];
        if (!Array.isArray(state.routeWrites)) state.routeWrites = [];
        migrateLedger();   /* M1-45：老项目 movedOut 台账 → 清单行真实搬家（幂等） */
        hadProject = true; cloudVersion = pr.project.version;
        setCloud('saved', cloudVersion);
        toast('已恢复云端排版项目 v' + cloudVersion + '（' + (pr.project.saved_by || '') + ' 保存于 ' + (pr.project.saved_at || '').replace('T', ' ').slice(0, 16) + '）');
      } else if (pj) { hadProject = true; cloudVersion = pr.project.version; }
    } catch (e) { /* 无项目或读取失败 → 走导入 */ }
    renderRouteBanner();   /* M1-53：恢复云端项目后刷新回写黄条（未回写队列随项目持久化） */
    if (!state.groups.length) autoImport(d);
    else {
      /* M1-74 标准清单更新检测（用户 2026-12-26 确认，订单 261226-293 事故）：推广到全部单型。
         M1-60 只检测补单（source==='manual'），导入单（一键导入创建）第二次上传清单后进排版
         无任何提示——排版继续按旧清单的产线分组（雕刻机组还在），「一键排版全部」只重排
         现有组内板件不重建去向，数据校验才暴露「清单=电子锯 实际=雕刻机」33 件不一致。
         现在：当前排版对应的 checklist 版本 ≠ 最新 checklist → 弹窗问是否重新导入
         （会清空当前排版按新清单重建分组）；取消=保持现状（数据校验继续兜底提醒）。 */
      const latestCheck = (d.files || []).find(f => f.kind === 'checklist');
      if (latestCheck) {
        if (state.checklistFileId && state.checklistFileId !== latestCheck.id) {
          const singleName = order.source === 'manual' ? '这张补单' : '这张订单';
          if (confirm(singleName + '的标准清单已更新（开料尺寸 / 开料去向可能变化）。\n是否重新导入排版？重新导入会清空当前排版结果，按最新清单重建。\n\n点「取消」继续沿用当前排版项目。')) {
            autoImport(d);
          } else {
            toast('提示：当前排版仍基于旧版清单，与最新清单可能不一致——可点「✓数据校验」查看明细', 1);
          }
        } else if (!state.checklistFileId) {
          state.checklistFileId = latestCheck.id; dirty = true; save();
        }
      }
      /* 无 checklist 的老补单兜底：只并入新增明细，不动已排好的板；有 checklist 时绝不走此通道（防重复板件） */
      if (order.source === 'manual' && !latestCheck && (d.items || []).length) mergeNewSupplementItems(d.items);
      if (sanitizeFilterRoutes()) { toast('筛选里的去向值与清单不符，已自动改为本单有效去向'); }
      updateGrainBtn(); render();
    }
  }
  let nsOpenSeq = 0;   /* M1-93 切页渲染序号：作废旧 open() 的异步响应，防止切走后覆盖当前页面 */
  function leave() {
    nsOpenSeq++;
    const lockDlg = document.getElementById('np-lock-next');
    if (lockDlg) lockDlg.remove();   /* M1-105 切页时清掉一键锁定后的续操作弹窗 */
    if (!active) return;
    active = false;
    clearTimeout(saveTimer);
    if (dirty) {  // 切页前把待存改动补交（fetch keepalive，切页也能送达）
      dirty = false;
      try {
        fetch('/api/orders/' + orderId + '/project', {
          method: 'PUT', keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ json: JSON.stringify(state) }),
        }).catch(() => { });
      } catch (e) { /* 略 */ }
    }
  }

  /** 自动导入：导入订单→取最新清单附件；补单→用板件明细直接进排版 */
  async function autoImport(d) {
    const files = (d.files || []).filter(f => f.kind === 'checklist');
    if (files.length) {
      const f = files[0];  // 列表按 id 倒序，第一个=最新版本
      state.checklistFileId = f.id;   // M1-60：记录当前排版对应的标准清单版本
      toast('正在从清单「' + f.orig_name + '」导入板件…');
      try {
        const r = await fetch('/api/files/' + f.id);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = await r.arrayBuffer();
        importWorkbook(XLSX.read(buf, { type: 'array' }), false);
      } catch (e) { toast('清单读取失败：' + e.message, 1); }
    } else if (order.source === 'manual' && (d.items || []).length) {
      importParts(partsFromItems(d.items), false);
      toast('已载入补单板件 ' + d.items.length + ' 件（板号 ' + d.items[0].pid + ' 起）。点击「一键排版全部」开始排版。');
    } else {
      updateGrainBtn(); render();
      toast(order.source === 'manual'
        ? '补单还没有板件 — 请先到订单详情录入板件明细'
        : '请先到订单详情上传清单 Excel，再回到这里排版');
    }
  }

  /* ---------------- 导入解析（同单机版） ---------------- */
  function importWorkbook(wb, confirmOverwrite) {
    /* M1-110 已开料提醒：师傅忘点完成时重复导入会让已开记录对不上——醒目反悔机会（不拦死，确认可继续） */
    const ci = cutLockedInfo();
    if (ci.length && !confirm('⚠ 本单已开料（' + ci.join('、') + '）。\n重新导入清单会让「已开记录」与新版排版对不上——开料师傅忘记点完成时的补救操作才需要继续。\n确认要重新导入吗？')) {
      toast('已取消导入——如需恢复完成标记请在订单管理重新标记'); return;
    }
    try {
      const parsed = Importer.parseWorkbook(wb);
      if (!parsed.ok) { toast('导入失败：' + parsed.error); return; }
      importParts(parsed.parts, confirmOverwrite);
      toast('导入成功：' + parsed.parts.length + ' 块板件，' + state.groups.length + ' 个分组' +
        (parsed.skipped.length ? '；跳过 ' + parsed.skipped.length + ' 行' : '') +
        '。点击「一键排版全部」开始排版。');
    } catch (err) { toast('导入失败：' + err.message, 1); }
  }
  function importParts(parts, confirmOverwrite) {
    if (confirmOverwrite && state.groups.some(g => (g.sheets || []).length) &&
      !confirm('重新导入会清空当前排版结果（云端项目会存新版本）。确定？')) return;
    state.orderName = parts[0] && parts[0].orderName ? parts[0].orderName : order.order_no;
    /* 重新导入=新数据：云端项目自带筛选就用项目的；否则沿用本机保存的筛选（如「开料去向=电子锯」） */
    state.filter = loadSavedFilter();
    const prevGroups = state.groups.slice(); // 继承自定义大板规格
    state.groups = Importer.groupParts(parts, state.params.grouping).map(function (g) {
      const maxL = Math.max.apply(null, g.parts.map(p => p.L));
      const maxW = Math.max.apply(null, g.parts.map(p => p.W));
      /* M1-49 规格库默认规格（用户 2026-12-17 确认）：规格库里勾了「默认」且材质匹配（空=通用）→
         规格池以规格库为准，不再继承旧组自定义规格（避免厂里没货的规格滚雪球）；
         未配置默认 → 维持原行为（内置清单 + 继承旧自定义规格）。 */
      let boards = defaultBoardsFor(g.key);
      const libDefaultsOn = !!boards;
      if (!boards) {
        boards = [
          { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
          { L: 2600, W: 1220, label: '2600×1220', active: true, oversizeOnly: true },
          { L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: true },
          { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: true },
          { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
        ];
      }
      /* M1-40 分组键带去向 后缀——继承自定义规格时按「基键+去向」匹配，兼容升级前的老 key */
      const normKey = k => String(k).replace(/\|(电子锯|雕刻机)$/, '');
      const oldG = prevGroups.find(x => normKey(x.key) === normKey(g.key) && (x.route || '电子锯') === (g.route || '电子锯'));
      if (!libDefaultsOn && oldG && oldG.boards) {
        oldG.boards.forEach(function (ob) {
          if (!boards.some(nb => nb.L === ob.L && nb.W === ob.W)) {
            boards.push({ L: ob.L, W: ob.W, label: ob.label || (ob.L + '×' + ob.W), active: ob.active !== false, oversizeOnly: !!ob.oversizeOnly });
          }
        });
      }
      const bigL = Math.max(3050, maxL), bigW = Math.max(1220, maxW);
      if (bigL > 3050 || bigW > 1220) {
        /* M1-30：自动大板尺寸要预留四边修边（2×trim），否则正好等于最大件的板件在可用区放不下 */
        const tr = Math.max(0, Math.min(200, +state.params.trim || 0));
        boards.push({ L: bigL + 2 * tr, W: bigW + 2 * tr, label: (bigL + 2 * tr) + '×' + (bigW + 2 * tr), active: true, oversizeOnly: true });
      }
      return Object.assign(g, { boards, sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 });
    });
    /* M1-66：首次导入清单也走 sortGroups（木皮1/木皮2 种类聚拢），与恢复云端项目/重进同口径；
       否则一维 groupParts 旧序会让首次排版木皮顺序交错，退出重进才变对。 */
    Importer.sortGroups(state.groups);
    state.openKey = state.groups.length ? state.groups[0].key : null;
    sel = null;
    if (sanitizeFilterRoutes()) { toast('筛选里的去向值与清单不符，已自动改为本单有效去向'); }
    save(); render();
  }
  /** 补单板件明细 → importer 同构 part 列表（M1-59：读全字段，标签地址/颜色/区域/条码不再为空） */
  function partsFromItems(items) {
    const RAW_COLS = ['板号', '项目地址', '房间', '柜体', '板件名称', '材质', '颜色', '成品长度', '成品宽度', '厚度', '数量', '成品面积(㎡)', '纹理', '开门方向', '板件备注', '对纹组', '前封边', '后封边', '左封边', '右封边', '异形', '板件条码', '客户', '房间备注', '板件名称(不含房间柜体)', '订单备注', '孔槽数量', '门板', '铰链数据', '高光板', '特殊工艺', '订单号'];
    return items.map(function (it, i) {
      let raw = null; try { raw = JSON.parse(it.raw_json || 'null'); } catch (e) { }
      const g = k => {
        if (!Array.isArray(raw)) return '';
        const ci = RAW_COLS.indexOf(k);
        return ci >= 0 && raw[ci] != null ? String(raw[ci]).trim() : '';
      };
      const bc = it.barcode || g('板件条码') || it.pid || '';
      const p = {
        id: 'p' + i + (it.pid ? '_' + it.pid : '_' + i),
        cabinet: it.cabinet || g('柜体'), module: it.module || g('房间'),
        name: it.name || g('板件名称') || ('板件' + (it.pid || i + 1)),
        L: it.L, W: it.W, T: parseFloat(it.T) || 18, qty: it.qty || 1,
        color: it.color || g('颜色'), material: it.material || g('材质'), grain: it.grain || g('纹理'),
        barcode: bc, qrcode: bc,
        orderNo: order.order_no, orderName: it.order_name || g('项目地址') || order.order_no,
        customer: order.customer || g('客户') || '',
        edgeRaw: it.edge || ['前封边', '后封边', '左封边', '右封边'].map(k => g(k) || '0').join('|'),
        productNo: it.product_no || g('板号') || '', finishL: 0, finishW: 0,
        special: /异形|是/.test(String(it.special || g('异形'))),
        note: it.note || g('板件备注'), cabNote: g('房间备注'),
        door: it.door || g('门板'), specialProcess: it.special_process || g('特殊工艺'),
      };
      p.edge = p.edgeRaw ? String(p.edgeRaw).split(/[,，|]/).map(v => v.trim()) : [];
      while (p.edge.length < 4) p.edge.push('');
      const gg = (it.grain_group || '') || (p.note.match(/对纹\s*([0-9]+)/) ? '对纹' + p.note.match(/对纹\s*([0-9]+)/)[1] : '');
      if (gg) p.grainGroup = gg;
      return p;
    });
  }
  /** 补单已有云端排版项目时，只并入新增板件明细，已排好的大板一律不动（M1-59） */
  function mergeNewSupplementItems(items) {
    const existingPids = new Set();
    (state.groups || []).forEach(g => (g.parts || []).forEach(p => {
      const m = String(p.id || '').match(/_(\d{3,})$/);
      if (m) existingPids.add(m[1]);
    }));
    const fresh = (items || []).filter(it => !existingPids.has(String(it.pid || '').padStart(3, '0')));
    if (!fresh.length) return;
    const newGroups = Importer.groupParts(partsFromItems(fresh), state.params.grouping);
    newGroups.forEach(ng => {
      const g = (state.groups || []).find(x => x.key === ng.key);
      if (g) {
        const have = new Set((g.parts || []).map(p => p.id));
        ng.parts.forEach(p => { if (!have.has(p.id)) g.parts.push(p); });
      } else {
        state.groups.push(Object.assign(ng, {
          boards: defaultBoardsFor(ng.key) || [
            { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
            { L: 2600, W: 1220, label: '2600×1220', active: true, oversizeOnly: true },
            { L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: true },
            { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: true },
            { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
          ],
          sheets: [], unplaced: [], removed: [], movedOut: [], util: 0,
        }));
      }
    });
    Importer.sortGroups(state.groups);
    dirty = true; save();
    toast('已自动并入 ' + fresh.length + ' 块新增补单板件（已排好的板未动）');
  }

  /* ---------------- 排版（同单机版） ---------------- */
  /* M1-68：同一分组内大板按规格从小到大聚拢（面积升序 → 长升序 → 宽升序，稳定排序）。
     整张板对象一起移动：板属性/已开料勾选/纹向/板内小板件位置全部随板走；
     锁定板也参与顺序调整（锁定只冻结板内布局，不锁大板顺序）。
     排版图/SAW/电子锯导入顺序同源，三者仍完全一致。 */
  function sortSheetsBySpec(sheets) {
    return (sheets || []).map(function (sh, i) { return { sh: sh, i: i }; })
      .sort(function (a, b) {
        const A = a.sh, B = b.sh;
        return ((+A.L * +A.W) - (+B.L * +B.W)) || ((+A.L) - (+B.L)) || ((+A.W) - (+B.W)) || (a.i - b.i);
      }).map(function (x) { return x.sh; });
  }
  function nestGroup(g) {
    // 锁定板整体保留（M1-4.3）+ 锁定板件单独保留（M1-27：锁「件」不锁「板」——
    // 锁定件原位不动，其所在板裁掉其它件后保留，其它板件全部自由重排）
    const lockedSheets = (g.sheets || []).filter(sh => sh.locked);
    const lockedPids = new Set();
    lockedSheets.forEach(sh => (sh.parts || []).forEach(p => lockedPids.add(p.pid)));
    // 捕获其它组移入到本组板上的板件（不属于本组清单）——重排后要尽量放回，不能弄丢
    // （锁定件除外：它们随所在板保留，不参与回填）
    const foreign = [];
    (g.sheets || []).forEach(function (sh) {
      if (sh.locked) return;  // 锁定板上的移入件已在板上，重排后仍在，不参与回填
      (sh.parts || []).forEach(p => {
        if (p.locked) return;  // M1-27 锁定件随所在板保留
        const owner = state.groups.find(x => (x.parts || []).some(q => q.id === p.pid));
        if (!owner || owner.key !== g.key) {
          foreign.push({ id: p.id, pid: p.pid, name: p.name, L: p.L, W: p.W, grain: p.grain, grainGroup: p.grainGroup || '', data: p.data, locked: p.locked });
        }
      });
    });
    // 含锁定件的板（非整板锁定）：裁板保留——只留锁定件（位置原样），其余区域作为空位可继续手工用
    const strippedOrig = new Set();
    const strippedSheets = [];
    (g.sheets || []).forEach(function (sh) {
      if (sh.locked) return;
      const lps = (sh.parts || []).filter(p => p.locked);
      if (!lps.length) return;
      lps.forEach(p => lockedPids.add(p.pid));
      strippedOrig.add(sh);
      const keep = { L: sh.L, W: sh.W, label: sh.label, parts: lps, cut: !!sh.cut, locked: false, remnants: [], grainDir: sh.grainDir };
      keep.free = sheetFreeRects(keep, state.params.kerf);
      strippedSheets.push(keep);
    });
    const excl = excludedSet();
    /* M1-40 去向调整的待排版件（g.pending）：M1-45 后新改判不再产生 pending（清单行直接搬家），
       此处兼容旧项目/迁移残余。排版版本组时一起参与排版；没排进去的继续留在 pending */
    const items = g.parts.filter(function (p) {
      return !(g.removed || []).includes(p.id) && !(g.movedOut || []).includes(p.id) && !lockedPids.has(p.id) && !excl.has(p.id);
    }).concat(g.pending || []);
    /* M1-30 超尺兜底自愈（引擎纯函数 ensureOversizeSpec）：有板件在所有启用规格的
       可用区（扣四边修边）都放不下时，自动补一块 大件尺寸+2×修边 的超尺专用板。
       老项目里按修边前口径存的规格在 M1-29 加修边后会被治好，无需重新导入 */
    {
      const osFix = Nesting.ensureOversizeSpec(g.boards, items, state.params.trim);
      if (osFix.added) {
        g.boards = osFix.boards;
        toast('「' + g.key + '」有板件超出所有规格的可用区（含修边 ' + (Math.max(0, +state.params.trim || 0)) + 'mm），已自动加大板 ' + osFix.spec.label);
      }
      /* M1-45 保险二泛化（用户 2026-12-17 免漆欧松板场景）：ensureOversizeSpec 对同尺寸规格
         去重时不看启用状态——库里有一条同尺寸【停用】规格会让补规格落空，件被静默留在未排。
         校验每个待排件都有「启用」规格装得下，缺就按件补启用规格（下限 3050×1220）。 */
      {
        const trim = Math.max(0, +state.params.trim || 0);
        const missing = items.filter(it => !(g.boards || []).some(b => b.active &&
          +it.L <= b.L - 2 * trim + 0.01 && +it.W <= b.W - 2 * trim + 0.01));
        missing.forEach(function (it) {
          const bigL = Math.max(3050, Math.ceil(+it.L) + 2 * trim), bigW = Math.max(1220, Math.ceil(+it.W) + 2 * trim);
          g.boards = (g.boards || []).concat([{ L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true }]);
          toast('「' + g.key + '」板件「' + it.name + '」现有启用规格装不下（可能有同尺寸停用规格），已自动加大板 ' + bigL + '×' + bigW);
        });
      }
    }
    const act = (g.boards || []).filter(b => b.active);
    if (!act.length) { toast('分组 ' + g.key + ' 没有可用大板规格'); return; }
    const minArea = Math.min.apply(null, act.map(b => b.L * b.W));
    const boards = act.map(function (b, i) {
      return {
        id: 'b' + i, L: b.L, W: b.W, label: b.L + '×' + b.W,
        oversizeOnly: b.oversizeOnly === undefined ? (b.L * b.W > minArea) : !!b.oversizeOnly,
      };
    });
    const res = Nesting.nestParts(Nesting.expandParts(items), boards, state.params);
    /* M1-40 待排版件保底（用户 2026-12-15 定）：去向调整的件必须落在目标去向的板上——
       现有板放不下时自动开新板承接，绝不退回未排（更不会经 reconcileMoved 回原去向）。
       超尺件已由上方 ensureOversizeSpec（items 含 pending）兜出专用规格，此处理论上必落位 */
    {
      const pendIds = new Set((g.pending || []).map(it => it.id));
      if (pendIds.size) {
        const left = (res.unplaced || []).filter(u => u.item && pendIds.has(u.item.pid));
        if (left.length) {
          res.unplaced = res.unplaced.filter(u => !(u.item && pendIds.has(u.item.pid)));
          /* u.item 已是展开态（id/L/W/grain/data 齐），直接排——再过 expandParts 会把 data 包 deeper 丢 route */
          const res2 = Nesting.nestParts(left.map(u => u.item), boards, state.params);
          res2.sheets.forEach(function (sh) { res.sheets.push(sh); });
          (res2.unplaced || []).forEach(function (u) { res.unplaced.push(u); });
        }
      }
    }
    res.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
    // 开料记录跨重排保留：参与重排的旧板（非整板锁定、非裁板保留）的勾选按顺序带回新板（数量变了以能带的为准）
    const oldCut = (g.sheets || []).filter(sh => !sh.locked && !strippedOrig.has(sh)).map(sh => !!sh.cut);
    /* M1-62（用户 2026-12-24 定）：手动切换的单板纹向跨重排保留——用户手动调整的大板纹路
       不能跟着重排变回全局默认（沿2440）。旧板 grainDir 与 oldCut 同源同序带回新板。 */
    const oldGrain = (g.sheets || []).filter(sh => !sh.locked && !strippedOrig.has(sh)).map(sh => sh.grainDir || null);
    let ci = 0;
    res.sheets.forEach(function (sh, i) {
      sh.label = '第' + (i + 1) + '张';
      sh.cut = oldCut[ci++] || false;
      if (oldGrain[i]) sh.grainDir = oldGrain[i];
    });
    // M1-68：锁定板/裁板保留板与重排新板一起按规格从小到大聚拢，全组统一重新编号
    g.sheets = sortSheetsBySpec(lockedSheets.concat(strippedSheets).concat(res.sheets));
    g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
    g.unplaced = res.unplaced || [];
    /* M1-40 pending 清理：已排进板的待排版件移出 pending */
    {
      const placedPids = new Set();
      g.sheets.forEach(sh => (sh.parts || []).forEach(p => placedPids.add(p.pid)));
      if ((g.pending || []).length) g.pending = g.pending.filter(it => !placedPids.has(it.id));
    }
    g.util = res.score;
    g.grainNotes = res.grainNotes || [];
    foreign.forEach(function (f) {
      for (const sh of g.sheets) {
        const trial = Nesting.renestSheet(sh, [f], paramsForSheet(sh));   // M1-62：遵循各板纹向
        if (!(trial.unplaced || []).length) {
          sh.parts = trial.parts; sh.free = trial.free; sh.remnants = trial.remnants;
          sh.util = trial.util; sh.usedArea = trial.usedArea; sh.waste = trial.waste;
          return;
        }
      }
      /* M1-41 保底扩展（用户 2026-12-15 实测反馈：改去向的件第二次重排时被静默丢弃，
         经 reconcileMoved 登记回原去向未排清单）：现有板都塞不下 → 自动开新板承接
         （超尺件连规格一起自动加），绝不静默丢弃——去向调整的件必须留在目标去向的板上 */
      let placed = false;
      {
        const trim = Math.max(0, +state.params.trim || 0);
        const fits = (g.boards || []).filter(b => b.active &&
          f.L <= b.L - 2 * trim + 0.01 && f.W <= b.W - 2 * trim + 0.01)
          .sort((a, b) => a.L * a.W - b.L * b.W);
        if (fits.length) {
          const b2 = { id: 'fx', L: fits[0].L, W: fits[0].W, label: fits[0].L + '×' + fits[0].W, oversizeOnly: !!fits[0].oversizeOnly };
          const r2 = Nesting.nestParts([f], [b2], state.params);
          const sh2 = (r2.sheets || [])[0];
          if (sh2 && (sh2.parts || []).length) {
            sh2.cut = false;
            g.sheets.push(sh2);
            g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
            placed = true;
          }
        } else {
          /* 超尺件：先补规格，再传【全规格池】——引擎的超尺判定以池内最小板为基准，
             只传超尺单板会把件误判成常规件而被超尺专用板拒收 */
          const osFix = Nesting.ensureOversizeSpec(g.boards, [f], state.params.trim);
          if (osFix.added) g.boards = osFix.boards;
          /* 保险二（用户 2026-12-15 定：目标就是排过去，不是提示）：补完规格必须真有「启用」
             规格装得下 f——ensureOversizeSpec 对同尺寸规格去重时不看启用状态，可能补了个寂寞；
             装不下就按引擎同口径（长宽=件+2×修边，下限 3050×1220）直接补一块启用规格 */
          if (!(g.boards || []).some(b => b.active && f.L <= b.L - 2 * trim + 0.01 && f.W <= b.W - 2 * trim + 0.01)) {
            const bigL = Math.max(3050, Math.ceil(f.L) + 2 * trim), bigW = Math.max(1220, Math.ceil(f.W) + 2 * trim);
            g.boards = (g.boards || []).concat([{ L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true }]);
          }
          toast('「' + g.key + '」移入件「' + f.name + '」现有规格装不下，已自动加大板承接');
          const act2 = (g.boards || []).filter(b => b.active);
          const minA = Math.min.apply(null, act2.map(b => b.L * b.W));
          const all2 = act2.map(function (b, i) {
            return { id: 'b' + i, L: b.L, W: b.W, label: b.L + '×' + b.W, oversizeOnly: b.oversizeOnly === undefined ? (b.L * b.W > minA) : !!b.oversizeOnly };
          });
          const r2 = Nesting.nestParts([f], all2, state.params);
          const sh2 = (r2.sheets || []).find(s => (s.parts || []).some(p => p.pid === f.pid));
          if (sh2) {
            sh2.cut = false;
            g.sheets.push(sh2);
            g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
            placed = true;
          }
          /* 保险三（绝对兜底，用户 2026-12-15 定）：引擎仍没排上（理论上不可达）就按件规格
             手工建板落位——绝不退回未排，改去向的件一定留在目标组的板上 */
          if (!placed) {
            const sp = (g.boards || []).filter(b => b.active &&
              f.L <= b.L - 2 * trim + 0.01 && f.W <= b.W - 2 * trim + 0.01)
              .sort((a, b) => a.L * a.W - b.L * b.W)[0] ||
              { L: Math.max(3050, Math.ceil(f.L) + 2 * trim), W: Math.max(1220, Math.ceil(f.W) + 2 * trim), oversizeOnly: true };
            const sh3 = { L: sp.L, W: sp.W, label: '', cut: false, locked: false, remnants: [],
              parts: [{ id: f.id, pid: f.pid, name: f.name, L: f.L, W: f.W, w: f.L, h: f.W, x: trim, y: trim, grain: f.grain, grainGroup: f.grainGroup || '', data: f.data }] };
            sh3.free = sheetFreeRects(sh3, state.params.kerf);
            const used3 = f.L * f.W;
            sh3.usedArea = used3;
            sh3.util = used3 / (sp.L * sp.W);
            const minR = state.params.minRemnant || 0;
            sh3.remnants = (sh3.free || []).filter(r => r.w >= minR && r.h >= minR).sort((a, b) => b.w * b.h - a.w * a.h);
            sh3.waste = sp.L * sp.W - used3 - sh3.remnants.reduce((s, r) => s + r.w * r.h, 0);
            g.sheets.push(sh3);
            g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
            placed = true;
            toast('「' + g.key + '」移入件「' + f.name + '」已在新板 ' + sp.label + ' 上排入');
          }
        }
      }
    });
    /* M1-33 锁定板补排开关：开启后把"未排件 + 新板上的小件"回填进含锁定件板的剩余空隙，提高利用率。
       对纹件不参与（邻接由组块逻辑管理）；放置用引擎 fillSheets（doPlace 语义，free 同步更新） */
    let filledN = 0;
    if (state.params.lockFill && strippedSheets.length) {
      const minR = state.params.minRemnant || 0;
      const refresh = function (sh) {
        let used = 0; (sh.parts || []).forEach(p => used += p.w * p.h);
        sh.usedArea = used; sh.util = used / (sh.L * sh.W);
        sh.remnants = (sh.free || []).filter(r => r.w >= minR && r.h >= minR).sort((a, b) => b.w * b.h - a.w * a.h);
        sh.waste = sh.L * sh.W - used - sh.remnants.reduce((s, r) => s + r.w * r.h, 0);
      };
      // ① 未排件优先（对纹件跳过）
      const unItems = (g.unplaced || []).filter(u => !u.item.grainGroup).map(u => u.item);
      const r1 = unItems.length ? Nesting.fillSheets(strippedSheets, unItems, state.params) : { placedCount: 0, results: [] };
      // ② 新板上的小板件回填（对纹件/锁定件跳过；M1-51 方案A：大件优先——大件最依赖行带容量，先占位防被小件抢占）
      const mvParts = [];
      res.sheets.forEach(sh => sh.parts.forEach(p => { if (!p.grainGroup && !p.locked) mvParts.push(p); }));
      const r2 = mvParts.length ? Nesting.fillSheets(strippedSheets, mvParts, state.params, 'desc') : { placedCount: 0, results: [] };
      filledN = r1.placedCount + r2.placedCount;
      if (filledN) {
        if (r1.placedCount) {
          const doneIds = new Set(r1.results.map(x => x.item.id));
          g.unplaced = (g.unplaced || []).filter(u => !doneIds.has(u.item.id));
        }
        if (r2.placedCount) {
          const moved = new Set(r2.results.map(x => x.item.id));
          res.sheets = res.sheets.filter(function (sh) {
            sh.parts = sh.parts.filter(p => !moved.has(p.id));
            if (!sh.parts.length) return false;          // 板清空 → 删除
            sh.free = sheetFreeRects(sh, state.params.kerf);
            return true;
          });
        }
        res.sheets.forEach(refresh);
        strippedSheets.forEach(refresh);
        g.sheets = sortSheetsBySpec(lockedSheets.concat(strippedSheets).concat(res.sheets));
        g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
        let uA = 0, bA = 0;
        g.sheets.forEach(sh => { uA += sh.usedArea || 0; bA += sh.L * sh.W; });
        g.util = bA ? uA / bA : 0;
      }
    }
    if (lockedSheets.length || strippedSheets.length) {
      toast('「' + g.key + '」已重排：' + lockedSheets.length + ' 张整板锁定 + ' + strippedSheets.length + ' 张含锁定件裁板保留' +
        (filledN ? '，补排回填 ' + filledN + ' 件' : '') +
        '（锁定件 ' + lockedPids.size + ' 件原位不动，其余板件已重排；大板按规格从小到大聚拢，锁定板仅锁板内布局）');
    }
    /* M1-39 锯台可还原保证（用户 2026-12-14 定：装不下的板一开始就不该排在一起）：
       排版收尾对每张板做超界自愈——行带总高超可用区时，从最底部的行带整带退回未排清单。
       keepLocked=true：锁定件原位保护（一键排版的裁板保留语义），只退非锁定件。 */
    let evictedN = 0;
    (g.sheets || []).forEach(function (sh) {
      if (!(sh.parts || []).length) return;
      const fx = Nesting.sawFixOverflow(sh, state.params.kerf, state.params, true);
      fx.evicted.forEach(function (p) {
        evictedN++;
        g.unplaced.push({ item: { id: p.id, pid: p.pid, name: p.name, L: p.L, W: p.W, grain: p.grain, grainGroup: p.grainGroup || '', data: p.data }, reason: '锯台行带装不下（内容总高超界），已退回未排' });
      });
      if (fx.evicted.length) sh.free = sheetFreeRects(sh, state.params.kerf);
    });
    if (evictedN) toast('「' + g.key + '」有 ' + evictedN + ' 件装不进锯台行带，已退回未排（点「一键排版全部」可把它们排到新板）');
  }
  function reconcileMoved() {
    const onSheets = new Set();
    state.groups.forEach(g => (g.sheets || []).forEach(sh => sh.parts.forEach(p => onSheets.add(p.pid))));
    state.groups.forEach(function (g) {
      if (!(g.movedOut || []).length) return;
      const keep = [];
      g.movedOut.forEach(function (pid) {
        if (onSheets.has(pid)) { keep.push(pid); return; }
        /* M1-40：去向调整的待排版件（在任一组 pending 里）不算「丢失」——
           nestGroup 保底会自动开新板承接，这里不能清账（清了就会回原去向重排） */
        if (state.groups.some(x => (x.pending || []).some(it => it.id === pid))) { keep.push(pid); return; }
        const p = findSrcAll(pid) || g.parts.find(x => x.id === pid);
        g.unplaced.push({ item: { id: pid, pid: pid, name: p ? p.name : pid, L: p ? p.L : 0, W: p ? p.W : 0, grain: p ? p.grain : '', grainGroup: p ? p.grainGroup : '', data: p ? p.data : undefined }, reason: '原本移到了其他组的板上，那边重排后放不下，需重新安排' });
      });
      g.movedOut = keep;
    });
  }
  /* M1-45 清单行真实搬家（方案B，用户 2026-12-17 确认）：板件换产线时清单行从原组 parts
     挪到目标组 parts（户口跟着人走），movedOut 台账退役——原组件数立即减少、新组立即增加，
     左栏显示/排版 items/汇总统计自然正确。movedOut 机制保留仅为兼容旧项目（打开时自动迁移）。
     同组（回老家）时只清台账不动 parts。 */
  function movePartOwnership(pid, toG) {
    const from = ownerGroupOf(pid, toG);
    if (from && from.movedOut) from.movedOut = from.movedOut.filter(x => x !== pid);
    if (!from || from.key === toG.key) return;
    const idx = (from.parts || []).findIndex(p => p.id === pid);
    if (idx < 0) return;
    const part = from.parts.splice(idx, 1)[0];
    if (!(toG.parts || []).some(p => p.id === pid)) (toG.parts = toG.parts || []).push(part);
    /* M1-53d 回写收口（用户 2026-12-24 定为严肃红线）：板件真实换组（产线变更）必须进回写队列。
       统一收口在函数内部而非调用点——历史上 6 条调用路径有 4 条散写遗漏（拖拽/移动/粘贴/整板并入），
       清单「开料去向」列与排版脱节 → 车间按旧清单多开料。今后新增任何调用路径自动覆盖，不可能再漏。 */
    const bc = String(pid || '').split('_')[1];
    queueRouteWrite(bc, part.name, toG.route || String(toG.key).split('|')[2] || '');
  }
  /* M1-45 旧台账迁移（打开项目/恢复快照后跑一次，幂等）：把 movedOut 里登记的件按物理位置
     （任一组板上 / 任一组 pending）把清单行搬到实际所在组，并销台账、消费 pending——
     pending 件的家定下后清单行入 parts，pending 条目删除（否则排版会双重落位）。
     物理位置都找不到的（数据异常）保留台账交给 reconcileMoved。 */
  function migrateLedger() {
    state.groups.forEach(function (g) {
      if (!(g.movedOut || []).length) return;
      g.movedOut.slice().forEach(function (pid) {
        let home = null, pendingG = null;
        state.groups.forEach(function (x) {
          (x.sheets || []).forEach(function (sh) {
            if ((sh.parts || []).some(p => p.pid === pid)) home = x;
          });
          if (!pendingG && (x.pending || []).some(it => (it.id === pid || it.pid === pid))) pendingG = x;
        });
        const target = home || pendingG;
        if (!target) return;
        const idx = (g.parts || []).findIndex(p => p.id === pid);
        if (idx >= 0 && target.key !== g.key) {
          const part = g.parts.splice(idx, 1)[0];
          if (!(target.parts || []).some(p => p.id === pid)) (target.parts = target.parts || []).push(part);
        }
        if (pendingG) pendingG.pending = pendingG.pending.filter(it => (it.id !== pid && it.pid !== pid));
        g.movedOut = g.movedOut.filter(x => x !== pid);
      });
    });
  }
  function nestAll() {
    if (!state.groups.length) { toast('请先导入开料清单'); return; }
    pushSnapshot('一键排版全部前');
    const t0 = Date.now();
    state.groups.forEach(nestGroup);
    reconcileMoved();
    save(); render();
    /* M1-53 回写确认制：一键排版全部完成后，把排版期间累计的产线调整自动回写一次（兜底，
       用户 2026-12-24 确认）——附件清单与最新排版保持同步 */
    if ((state.routeWrites || []).length) {
      renderRouteBanner();
      flushRouteWrites();
    }
    const notes = [];
    state.groups.forEach(g => (g.grainNotes || []).forEach(n => { if (!notes.some(x => x.gg === n.gg)) notes.push(n); }));
    toast('排版完成，耗时 ' + (Date.now() - t0) + 'ms' + (notes.length ? '；⚠ ' + notes.length + ' 个对纹组因无长规格改用纵排（见分组面板提示）' : ''));
  }
  function paramsForSheet(sh) {
    const p = Object.assign({}, state.params);
    if (sh && sh.grainDir) p.sheetGrain = sh.grainDir;
    return p;
  }
  function renestSheetAt(g, si, extraItems) {
    const sh = g.sheets[si];
    if (!sh) return;
    const tmp = Nesting.renestSheet(sh, extraItems || [], paramsForSheet(sh));
    /* M1-39 内容超界守卫：重排结果装不进锯台行带结构 → 拒绝 */
    if (stackOverflows(tmp)) {
      toast('放不下：会使「' + sh.label + '」内容总高超界（锯台无法还原），已取消');
      return;
    }
    sh.parts = tmp.parts; sh.free = tmp.free; sh.remnants = tmp.remnants;
    sh.util = tmp.util; sh.usedArea = tmp.usedArea; sh.waste = tmp.waste;
    if (tmp.unplaced && tmp.unplaced.length) {
      tmp.unplaced.forEach(function (u) {
        g.unplaced.push({ item: { id: u.item.id, pid: u.item.pid, name: u.item.name, L: u.item.L, W: u.item.W, grain: u.item.grain, grainGroup: u.item.grainGroup || '', data: u.item.data }, reason: '放不进「' + sh.label + '」剩余空间' });
      });
    }
  }

  /* ---------------- 渲染（同单机版，np- 前缀） ---------------- */
  function sanitizeUnplaced() {
    const onSheets = new Set();
    const excl = excludedSet();
    state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => onSheets.add(p.pid))));
    state.groups.forEach(function (g) {
      if (!(g.unplaced || []).length) return;
      const seen = new Set();
      g.unplaced = g.unplaced.filter(function (u) {
        const pid = u.item.pid || u.item.id;
        if (onSheets.has(pid)) return false;
        if ((g.removed || []).includes(pid)) return false;
        if (excl.has(pid)) return false;
        if (seen.has(pid)) return false;
        seen.add(pid);
        const sp = findSrcAll(pid);
        if (sp && !u.item.L) { u.item.L = sp.L; u.item.W = sp.W; u.item.name = sp.name; }
        return true;
      });
    });
  }
  function render() {
    if (!root) return;
    /* M1-49 搜索缓存失效（用户 2026-12-17：改产线/重排后搜索还定位老位置）：任何布局变化都走 render，
       清掉按关键词缓存的命中结果——同一关键词再按回车会按当前布局重新找，位置永远新鲜 */
    state.search = null;
    sanitizeUnplaced();
    buildSrcIndex();
    renderStats();
    renderSidebar();
    renderSheets();
    renderPartPanel();
  }
  function renderStats() {
    const el = $('npStats');
    if (!el) return;
    let total = 0, placed = 0, boards = 0, area = 0, used = 0, cutDone = 0;
    const excl = excludedSet();
    state.groups.forEach(function (g) {
      total += g.parts.filter(function (p) {
        return !(g.removed || []).includes(p.id) && !excl.has(p.id);
      }).length;
      boards += (g.sheets || []).length;
      (g.sheets || []).forEach(function (sh) {
        if (sh.cut) cutDone++;
        placed += sh.parts.length;
        area += sh.L * sh.W; used += sh.usedArea || 0;
      });
    });
    el.innerHTML = '板件 <b>' + placed + '/' + total + '</b>　用板 <b>' + boards + '</b> 张　' +
      (boards ? '<b style="color:#389e0d">已开料 <span id="npCutCnt">' + cutDone + '/' + boards + '</span> 板</b>　' : '') +
      (area ? '综合利用率 <b>' + (used / area * 100).toFixed(1) + '%</b>' : '') +
      (function () {
        const cl = clipList();
        if (!cl.length) return '';
        const names = cl.slice(0, 4).map(c => '<span class="clip-back" data-pid="' + esc(c.pid) + '" title="点击放回原位（取消剪切）">' + esc(c.name) + '</span>').join('、') + (cl.length > 4 ? ' 等' : '');
        return '　<span style="color:#d4380d">✂ 待粘贴 ' + cl.length + ' 件：' + names +
          '（点目标板「📋粘贴」一次贴完；点件名放回单件）<button class="np-btn sm" id="npClipBackAll" title="把剪切列表里的板件全部放回原板原位">全部放回</button></span>';
      })() +
      (state.filter ? '　<span style="color:#2f6fed">🎯 筛选中：已排除 ' + excl.size + ' 件，只排 ' + total + ' 件（打包不受影响）；排版图只显示相关大板，重排后生效 <button class="np-btn sm" id="npFilterClear">清除筛选</button></span>' : '');
    const fc = el.querySelector('#npFilterClear');
    if (fc) fc.onclick = function () { clearFilter(); };
    /* M1-40 剪切暂存区动作：点件名放回单件；「全部放回」一键全部放回原位 */
    const ba = el.querySelector('#npClipBackAll');
    if (ba) ba.onclick = putbackAllClips;
    el.querySelectorAll('.clip-back').forEach(function (s) {
      s.onclick = function () { cancelCut(this.getAttribute('data-pid')); };
    });
  }
  /* M1-40 一键全部放回：能放回原位的直接放回；原板没了/放不下的留在剪切列表并点名 */
  function putbackAllClips() {
    const clips = clipList();
    if (!clips.length) { toast('剪切列表是空的'); return; }
    let okN = 0;
    const failPids = [], failNames = [];
    clips.forEach(function (c) {
      const g = state.groups.find(x => x.key === c.ghost.gKey);
      const sh = g && g.sheets[c.ghost.si];
      let done = false;
      if (sh && !dragOverlap(sh, { x: c.ghost.x, y: c.ghost.y, w: c.L, h: c.W }, c.ghost.x, c.ghost.y)) {
        sh.parts.push({ id: c.pid, pid: c.pid, name: c.name, L: c.L, W: c.W, x: c.ghost.x, y: c.ghost.y, w: c.L, h: c.W, grain: c.grain, grainGroup: c.grainGroup, excl: c.excl, data: c.data, rot: false });
        refreshSheetMetrics(sh);
        done = true;
      } else if (sh) {
        const item = { id: c.pid, pid: c.pid, name: c.name, L: c.L, W: c.W, grain: c.grain, grainGroup: c.grainGroup, excl: c.excl, data: c.data };
        const trial = Nesting.renestSheet(sh, [item], paramsForSheet(sh));
        if (!(trial.unplaced || []).length && !stackOverflows(trial)) {
          sh.parts = trial.parts; sh.free = trial.free; sh.remnants = trial.remnants;
          sh.util = trial.util; sh.usedArea = trial.usedArea; sh.waste = trial.waste;
          done = true;
        }
      }
      if (done) {
        okN++;
        const owner = ownerGroupOf(c.pid, g);
        if (owner && owner.movedOut) owner.movedOut = owner.movedOut.filter(x => x !== c.pid);
      } else { failPids.push(c.pid); failNames.push('「' + c.name + '」'); }
    });
    state.clip = clipList().filter(c => failPids.includes(c.pid));
    sel = null; save(); render();
    toast('已放回 ' + okN + ' 件' + (failPids.length ? '；' + failPids.length + ' 件放不回（' + failNames.join('') + '）仍在剪切列表，可粘贴到其它板' : '，剪贴板已清空'));
  }
  /* M1-53c 产线分段编号（用户 2026-12-24 定）：电子锯/雕刻机各自从 1 编号，
     界面序号=导入电子锯的板序（SAW 树序=组排序×组内排版序），锯台与界面直接对上。
     实时计算——换线/删板/重排后自动刷新。 */
  function sheetNos() {
    const map = {}, devOf = {};
    const totals = { saw: 0, cnc: 0 };
    state.groups.forEach(function (g) {
      const dev = groupRoute(g) === '雕刻机' ? 'cnc' : 'saw';
      totals[dev] += (g.sheets || []).length;   /* 先统计总数——编号时要用最终值（单遍历累加会取到中间值） */
    });
    const seq = { saw: 0, cnc: 0 };
    state.groups.forEach(function (g) {
      const dev = groupRoute(g) === '雕刻机' ? 'cnc' : 'saw';
      (g.sheets || []).forEach(function (sh, si) {
        const k = g.key + '|' + si;
        map[k] = ++seq[dev];
        devOf[k] = dev;
      });
    });
    return { map: map, devOf: devOf, totals: totals, total: totals.saw + totals.cnc };
  }
  function sheetNoStr(gKey, si) {
    const nos = sheetNos();
    const k = gKey + '|' + si;
    return '第' + nos.map[k] + '张/共' + nos.totals[nos.devOf[k]] + '张';
  }
  /* M1-40 设备归属改组级：分组键带「开料去向」后缀（电子锯/雕刻机各自成组、各自排版），
     大板的设备=所在组的去向。SAW 只导出「锯」组，雕刻机清单只出「雕刻机」组。
     老项目（key 无后缀）按电子锯处理，行为与升级前一致。 */
  function groupRoute(g) {
    if (g.route) return String(g.route).trim() || '电子锯';
    return /\|(电子锯|雕刻机)$/.test(String(g.key || '')) ? String(g.key).replace(/^.*\|/, '') : '电子锯';
  }
  function sheetDev(g, sh) {
    return groupRoute(g) === '雕刻机' ? 'cnc' : 'saw';
  }
  /* M1-39 内容超界判定：行带总高（Σ带高+带间锯缝）> 修边后可用区 → 锯台无法还原 */
  function stackOverflows(sh) {
    const tr = Math.max(0, Math.min(200, +state.params.trim || 0));
    const bands = [];
    (sh.parts || []).slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
      const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
      if (b) b.push(p); else bands.push([p]);
    });
    const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + Math.max(0, bands.length - 1) * Math.max(0, +state.params.kerf || 0);
    return stackH > sh.W - 2 * tr + 0.01;
  }
  function renderSidebar() {
    const el = $('npSidebar');
    if (!state.groups.length) { el.innerHTML = '<div style="color:#6b7a8d;padding:20px 4px">尚未导入清单</div>'; return; }
    const excl = excludedSet();
    /* M1-33 筛选框：按材质/厚度关键字过滤分组；输入不重建侧栏（不丢焦点），只切换显隐并刷新右侧卡片 */
    let html = '<input type="text" class="np-grpfilter" id="npGrpFilter" placeholder="🔍 筛选材质/厚度（如 18mm、木皮）" value="' + esc(state.groupFilter || '') + '" title="筛选后右侧只显示匹配分组的排版图；清空恢复全部">';
    html += '<div class="np-grpcount" id="npGrpCount"></div>';
    state.groups.forEach(function (g) {
      const open = g.key === state.openKey;
      /* M1-45：搬空/无内容的产线组不再显示（用户 2026-12-17：换了产线，之前产线就不要显示）——
         组仍保留在 state.groups（回写/规格库/再搬回都用），仅渲染层隐藏 */
      if (!open && !(g.parts || []).length && !(g.sheets || []).length &&
          !(g.pending || []).length && !(g.unplaced || []).length) return;
      const partsN = g.parts.filter(p => !(g.removed || []).includes(p.id) && !excl.has(p.id)).length;
      html += '<div class="grp' + (open ? ' open' : '') + '" data-key="' + esc(g.key) + '">' +
        '<div class="grp-h' + (open ? ' active' : '') + '"><span class="t">' + esc(String(g.key).replace(/\|(电子锯|雕刻机)$/, '')) + '<span class="rt-chip' + (groupRoute(g) === '雕刻机' ? ' cnc' : '') + '">' + (groupRoute(g) === '雕刻机' ? '雕刻机' : '电子锯') + '</span></span>' +
        '<span class="n">' + partsN + '件' + ((g.sheets || []).length ? ' / ' + g.sheets.length + '板' : '') +
        (g.unplaced && g.unplaced.length ? ' / 未排' + g.unplaced.length : '') + '</span></div>' +
        '<div class="grp-b">' + specManagerHTML(g) +
        '<div class="spec-act">' +
        '<button class="np-btn sm pri" data-act="nest" data-key="' + esc(g.key) + '">排版此组</button>' +
        '<button class="np-btn sm" data-act="suggest" data-key="' + esc(g.key) + '">建议规格</button>' +
        '<button class="np-btn sm" data-act="sheetNew" data-key="' + esc(g.key) + '" title="在本组末尾新增一张空白大板（自动锁定）。用途：把对纹件剪切/移动到这张板上锁定，再重排其它板，互不影响">➕ 新增空板</button>' +
        '</div>' +
        ((g.sheets || []).length ? '<div class="grp-util">利用率 ' + (g.util * 100).toFixed(1) + '%</div>' : '') +
        ((g.grainNotes || []).length ? '<div class="grain-notes">' +
          g.grainNotes.map(n => '<div>⚠ ' + esc(n.msg) + '</div>').join('') + '</div>' : '') +
        ((g.sheets || []).length ? '<div class="sheet-list">' +
          g.sheets.map(function (sh, si) {
            const no = sheetNos().map[g.key + '|' + si];
            return '<div class="sheet-link' + (sh.util >= 0.75 ? '' : ' low') + '" data-act="jump" data-key="' + esc(g.key) + '" data-si="' + si + '" title="点击跳转到排版图">' +
              '<b>' + (sh.cut ? '✅ ' : '') + '第' + no + '张</b>（本组' + (si + 1) + '） · ' + sh.L + '×' + sh.W + ' · <b>' + ((isFinite(sh.util) ? sh.util : 0) * 100).toFixed(1) + '%</b></div>';
          }).join('') + '</div>' : '') +
        '</div></div>';
    });
    el.innerHTML = html;
    /* M1-33 筛选交互：不重建侧栏（不丢输入焦点），只切换分组显隐并刷新右侧卡片 */
    const fi = $('npGrpFilter');
    if (fi) {
      const applyFilter = function () {
        state.groupFilter = fi.value;
        const lf = fi.value.trim().toLowerCase();
        let shown = 0;
        el.querySelectorAll('.grp').forEach(function (d) {
          const hit = !lf || (d.getAttribute('data-key') || '').toLowerCase().indexOf(lf) >= 0;
          d.style.display = hit ? '' : 'none';
          if (hit) shown++;
        });
        const cnt = $('npGrpCount');
        if (cnt) cnt.textContent = lf ? ('匹配 ' + shown + ' / ' + state.groups.length + ' 个分组') : '';
        renderSheets();   // 右侧只显示匹配分组的排版图
      };
      fi.oninput = applyFilter;
      applyFilter();   // 打开/重渲染时也按已存关键字过滤
    }
  }
  function specManagerHTML(g) {
    const act = (g.boards || []).filter(b => b.active);
    const minArea = act.length ? Math.min.apply(null, act.map(b => b.L * b.W)) : 0;
    const isOverDef = b => b.oversizeOnly === undefined ? (b.L * b.W > minArea) : !!b.oversizeOnly;
    let html = '<div style="font-size:12px;color:#6b7a8d;margin-bottom:4px">大板规格（勾选=参与排版）　' +
      '<button class="np-btn sm" data-act="specLib" data-key="' + esc(g.key) + '" title="全厂共享的大板规格库：加入本组 / 增删改">📚 规格库</button>' +
      '<button class="np-btn sm" data-act="specReset" data-key="' + esc(g.key) + '" title="M1-49：把本组规格池重置为规格库里勾了「默认」的规格（材质匹配本组或通用）；重置后重新排版生效">重置默认</button></div>';
    (g.boards || []).forEach(function (b, i) {
      html += '<div class="spec-row">' +
        '<input type="checkbox" data-act="specToggle" data-key="' + esc(g.key) + '" data-i="' + i + '"' + (b.active ? ' checked' : '') + '>' +
        '<span style="flex:1">' + b.L + ' × ' + b.W + ' mm' +
        (b.remnantCode ? ' <span class="tag orange" title="来自余料库，导出SAW时会询问用掉还是回库">♻️' + esc(b.remnantCode) + '</span>' : '') + '</span>' +
        '<label class="over-chk" title="勾选=只排放不进最小规格板的超尺小板；取消=常规件也可排入">' +
        '<input type="checkbox" data-act="specOver" data-key="' + esc(g.key) + '" data-i="' + i + '"' + (isOverDef(b) ? ' checked' : '') + '>仅超尺</label>' +
        '<button class="np-btn sm" data-act="specEdit" data-key="' + esc(g.key) + '" data-i="' + i + '">改</button>' +
        '<button class="np-btn sm danger" data-act="specDel" data-key="' + esc(g.key) + '" data-i="' + i + '">删</button>' +
        '</div>';
    });
    html += '<div class="spec-add"><input placeholder="长" id="saL-' + esc(g.key) + '"><input placeholder="宽" id="saW-' + esc(g.key) + '"><button class="np-btn sm" data-act="specAdd" data-key="' + esc(g.key) + '">加规格</button></div>';
    html += '<div class="spec-act" style="margin-top:4px"><button class="np-btn sm" data-act="remPick" data-key="' + esc(g.key) + '" title="从余料库挑一块在库余料，作为本组的一张大板参与排版">♻️ 选用余料</button></div>';
    html += '<textarea class="batch" placeholder="批量添加：每行 长度,宽度（如 2440,1220）" id="batch-' + esc(g.key) + '"></textarea>' +
      '<button class="np-btn sm" style="margin-top:4px" data-act="batchAdd" data-key="' + esc(g.key) + '">批量添加规格</button>';
    return html;
  }
  /** 板件纹路方向：'X'=沿大板长边 / 'Y'=沿短边。竖纹沿 L、横纹沿 W，再按 rot 换算 */
  function grainDirOf(p) {
    const g = String(p.grain || '');
    if (!g) return p.w >= p.h ? 'X' : 'Y';   // 无标记：按长边
    const axNat = g.indexOf('横') >= 0 ? 'Y' : 'X';  // 自然朝向下的纹路轴
    return p.rot ? (axNat === 'X' ? 'Y' : 'X') : axNat;
  }
  /**
   * 对纹板件识别（展示层，不影响引擎自动打包）：
   * 有组号 → 返回组名「对纹1」；备注含「对纹」但没写编号 → 返回「对纹」（备注写错，引擎未自动打包，
   * 排版时需人工调整——剪切/移动到专用板锁定）；其余 → ''（非对纹件）
   * 注意：引擎 doPlace 落位的板件不带 data 字段，原始备注用 srcIndex（pid→清单行）兜底查。
   */
  let srcIndex = null;  // pid -> 清单原始行（render 时重建）
  function buildSrcIndex() {
    srcIndex = new Map();
    state.groups.forEach(g => (g.parts || []).forEach(p => srcIndex.set(p.id, p)));
  }
  function grainTagOf(p) {
    if (p.grainGroup) return String(p.grainGroup);
    let note = (p.data && p.data.note) || '';
    if (!note && srcIndex) {
      const src = srcIndex.get(p.pid);
      note = (src && src.note) || '';
    }
    return note && /对纹/.test(String(note)) ? '对纹' : '';
  }
  /* M1-75 纹路箭头方向（用户 2026-12-28 确认）：木皮/免漆大板才有纹路——材质含「混油」的板无纹路不画；
     每板独立（手动切换的 grainDir 优先），未设用参数设置的全局方向。 */
  function grainDirFor(g, sh) {
    if ((g.material || '').indexOf('混油') >= 0) return null;
    return sh.grainDir || state.params.sheetGrain || 'long';
  }
  function sheetSvgInteractive(g, sh, si, width) {
    const scale = width / sh.L;
    const W = sh.L * scale, H = sh.W * scale, pad = 6;
    /* M1-40 viewBox + CSS max-width:100%/height:auto：窗口变窄时排版图等比缩放不溢出（修复双列显示不全） */
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + (W + pad * 2) + '" height="' + (H + pad * 2) + '" viewBox="0 0 ' + (W + pad * 2) + ' ' + (H + pad * 2) + '" style="width:100%;height:auto;display:block">';
    svg += '<rect x="' + pad + '" y="' + pad + '" width="' + W + '" height="' + H + '" fill="#fcfcfc" stroke="#333" stroke-width="1.2"/>';
    (sh.remnants || []).forEach(function (r) {
      const x = pad + r.x * scale, y = pad + r.y * scale, w = r.w * scale, h = r.h * scale;
      svg += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="#f7f6ea" stroke="#b8a848" stroke-width="0.6" stroke-dasharray="3,2"/>';
      if (w > 64 && h > 15) svg += '<text x="' + (x + 3) + '" y="' + (y + 11) + '" font-size="9" fill="#887733" pointer-events="none">余料 ' + r.w + '×' + r.h + '</text>';
    });
    sh.parts.forEach(function (p) {
      const x = pad + p.x * scale, y = pad + p.y * scale, w = Math.max(p.w * scale, 0.5), h = Math.max(p.h * scale, 0.5);
      const isSel = sel && sel.gKey === g.key && sel.sheetIdx === si && sel.partId === p.id;
      const fill = p.locked ? '#d8e6f3' : 'hsl(' + hue(p.pid) + ',45%,88%)';
      const cls = 'sh-part-rect' + (isSel ? ' sel' : '');
      svg += '<g class="sh-part" data-id="' + esc(p.id) + '">' +
        (p.moved ? '<title>⚠ 手动移动过的板件：电子锯会自动重排行带内顺序，此件的切割位置可能与本图不同（对纹板开料时请对照本图在锯台手动调整）</title>' : '') +
        '<rect class="' + cls + '" data-id="' + esc(p.id) + '" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + fill + '" stroke="' + (p.moved ? '#e6820a' : isSel ? '#d4380d' : '#4878a8') + '" stroke-width="' + (isSel ? 1.6 : 0.7) + '"/>';
      if (p.moved) svg += '<text x="' + (x + w - 8) + '" y="' + (y + 8.5) + '" font-size="8.5" font-weight="bold" fill="#e65100" pointer-events="none" stroke="#fff" stroke-width="1.2" style="paint-order:stroke">⚠</text>';
      const fz = Math.min(h - 2, 10);
      if (w > 50 && h > 13 && fz > 5.5) {
        const nm = String(p.name || ''); const short = nm.length > 14 ? nm.slice(0, 14) + '…' : nm;
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz + 2) + '" font-size="' + fz + '" fill="#123" pointer-events="none">' + esc(short) + '</text>';
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz * 2 + 3) + '" font-size="' + fz + '" fill="#567" pointer-events="none">' + p.w + '×' + p.h + (p.rot ? ' ⟳' : '') + (p.locked ? ' 🔒' : '') + '</text>';
      } else if (w > 20 && h > 10) {
        svg += '<text x="' + (x + 1.5) + '" y="' + (y + h - 1.5) + '" font-size="6.5" fill="#567" pointer-events="none">' + p.w + '×' + p.h + '</text>';
      }
      // 对纹板件标注：纹路方向双向箭头 + 组名（含备注写错没编号的「对纹」件——人工检查调整用）
      const gtag = grainTagOf(p);
      if (gtag) {
        const gdir = grainDirOf(p);
        const horiz = gdir === 'X';
        const cx = x + w / 2, cy = y + h / 2;
        const half = (horiz ? w : h) / 2;
        if (half - 3 >= 9) {
          const ex = horiz ? half - 3 : 0, ey = horiz ? 0 : half - 3;
          const hh = 4.5;
          let a = '<g class="np-grain-arrow" pointer-events="none">';
          a += '<line x1="' + (cx - ex) + '" y1="' + (cy - ey) + '" x2="' + (cx + ex) + '" y2="' + (cy + ey) + '" stroke="#e65100" stroke-width="1.4" opacity="0.85"/>';
          if (horiz) {
            a += '<polyline points="' + (cx - ex + hh) + ',' + (cy - hh) + ' ' + (cx - ex) + ',' + cy + ' ' + (cx - ex + hh) + ',' + (cy + hh) + '" fill="none" stroke="#e65100" stroke-width="1.2" opacity="0.85"/>';
            a += '<polyline points="' + (cx + ex - hh) + ',' + (cy - hh) + ' ' + (cx + ex) + ',' + cy + ' ' + (cx + ex - hh) + ',' + (cy + hh) + '" fill="none" stroke="#e65100" stroke-width="1.2" opacity="0.85"/>';
          } else {
            a += '<polyline points="' + (cx - hh) + ',' + (cy - ey + hh) + ' ' + cx + ',' + (cy - ey) + ' ' + (cx + hh) + ',' + (cy - ey + hh) + '" fill="none" stroke="#e65100" stroke-width="1.2" opacity="0.85"/>';
            a += '<polyline points="' + (cx - hh) + ',' + (cy + ey - hh) + ' ' + cx + ',' + (cy + ey) + ' ' + (cx + hh) + ',' + (cy + ey - hh) + '" fill="none" stroke="#e65100" stroke-width="1.2" opacity="0.85"/>';
          }
          svg += a + '</g>';
        }
        const ggName = gtag;
        const alongLen = horiz ? w : h;
        const acrossLen = horiz ? h : w;
        const fz2 = Math.max(0, Math.min(12, alongLen / (ggName.length + 1.2), acrossLen * 0.5));
        if (fz2 >= 6.5) {
          const rotAttr = horiz ? '' : ' transform="rotate(-90 ' + cx + ' ' + cy + ')"';
          const ty = horiz ? cy - 2.5 : cy;
          svg += '<text x="' + cx + '" y="' + ty + '" font-size="' + fz2.toFixed(1) + '" font-weight="bold" fill="#e65100" text-anchor="middle" pointer-events="none" stroke="#fff" stroke-width="' + (fz2 * 0.22).toFixed(1) + '" style="paint-order:stroke"' + rotAttr + '>' + esc(ggName) + '</text>';
        }
      }
      svg += '</g>';
    });
    clipList().forEach(function (c) {
      if (!c.ghost || c.ghost.gKey !== g.key || c.ghost.si !== si) return;
      const gx = pad + c.ghost.x * scale, gy = pad + c.ghost.y * scale;
      const gw = Math.max(c.ghost.w * scale, 0.5), gh = Math.max(c.ghost.h * scale, 0.5);
      svg += '<g class="sh-ghost"><title>已剪切待粘贴 — 点击放回原位（取消剪切）</title>' +
        '<rect class="sh-ghost-rect" data-pid="' + esc(c.pid) + '" x="' + gx + '" y="' + gy + '" width="' + gw + '" height="' + gh + '" fill="rgba(255,166,0,0.14)" stroke="#e6820a" stroke-width="1.1" stroke-dasharray="5,3"/>';
      if (gw > 46 && gh > 13) svg += '<text x="' + (gx + 3) + '" y="' + (gy + 11) + '" font-size="9" fill="#b25e00" pointer-events="none">✂ 待粘贴</text>';
      svg += '</g>';
    });
    /* M1-75 大板纹路双箭头虚线（木皮/免漆画，混油不画；横=纹沿板长/竖=纹沿板宽；半透明不遮板件、无文字）
       M1-75b 用户反馈排满时不明显：线缩短到板面中央 45%、箭头翼加大(10px)、线加粗、虚线段加大 */
    const gd = grainDirFor(g, sh);
    if (gd) {
      const hh2 = 10;
      if (gd === 'long') {
        const cy = pad + H / 2, seg = W * 0.45, x1 = pad + (W - seg) / 2, x2 = x1 + seg;
        svg += '<g class="np-grain-line" pointer-events="none" opacity="0.6">';
        svg += '<line x1="' + x1 + '" y1="' + cy + '" x2="' + x2 + '" y2="' + cy + '" stroke="#333" stroke-width="2.4" stroke-dasharray="11,7"/>';
        svg += '<polyline points="' + (x1 + hh2) + ',' + (cy - hh2) + ' ' + x1 + ',' + cy + ' ' + (x1 + hh2) + ',' + (cy + hh2) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '<polyline points="' + (x2 - hh2) + ',' + (cy - hh2) + ' ' + x2 + ',' + cy + ' ' + (x2 - hh2) + ',' + (cy + hh2) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '</g>';
      } else {
        const cx = pad + W / 2, seg = H * 0.45, y1 = pad + (H - seg) / 2, y2 = y1 + seg;
        svg += '<g class="np-grain-line" pointer-events="none" opacity="0.6">';
        svg += '<line x1="' + cx + '" y1="' + y1 + '" x2="' + cx + '" y2="' + y2 + '" stroke="#333" stroke-width="2.4" stroke-dasharray="11,7"/>';
        svg += '<polyline points="' + (cx - hh2) + ',' + (y1 + hh2) + ' ' + cx + ',' + y1 + ' ' + (cx + hh2) + ',' + (y1 + hh2) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '<polyline points="' + (cx - hh2) + ',' + (y2 - hh2) + ' ' + cx + ',' + y2 + ' ' + (cx + hh2) + ',' + (y2 - hh2) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '</g>';
      }
    }
    svg += '</svg>';
    return svg;
  }
  function renderSheets() {
    const el = $('npCards');
    if (!state.groups.length) { el.innerHTML = '<div class="empty-tip">还没有排版数据 — 点上方「导入清单」或「一键排版全部」</div>'; return; }
    let html = '';
    const allUn = [];
    state.groups.forEach(function (g) {
      /* M1-40 util 兜底：某些路径改了板件没回填利用率（如截图第39张 0.0%）→ 渲染时重算 */
      (g.sheets || []).forEach(function (sh) { if (sh.util === undefined || sh.usedArea === undefined) refreshSheetMetrics(sh); });
      (g.unplaced || []).forEach(function (u) { allUn.push({ g, u }); });
      (g.removed || []).forEach(function (pid) {
        const p = g.parts.find(x => x.id === pid);
        if (p) allUn.push({ g, u: { item: { id: p.id, pid: p.id, name: p.name, L: p.L, W: p.W }, reason: '手动移出' } });
      });
    });
    if (allUn.length) {
      html += '<div class="unplaced-box"><h3>⚠ 未排版件（' + allUn.length + '）</h3><ul>';
      allUn.slice(0, 30).forEach(function (x) {
        const pid = x.u.item.pid || x.u.item.id;
        const canRestore = (x.g.parts || []).some(p => p.id === pid);
        /* M1-30：未排件显示 材质/颜色/所属分组，方便辨认是哪种板 */
        const p0 = (x.g.parts || []).find(p => p.id === pid);
        const mat = p0 ? [p0.material, p0.color].filter(Boolean).join('/') : '';
        html += '<li>' + esc(x.u.item.name) + '（' + x.u.item.L + '×' + x.u.item.W + '）' +
          (mat ? '<b class="unmat">' + esc(mat) + '</b> · ' : '') +
          '<span class="hint" style="font-size:11px">[' + esc(x.g.key) + ']</span> — ' + esc(x.u.reason) +
          (canRestore ? ' <button class="np-btn sm" data-act="restore" data-key="' + esc(x.g.key) + '" data-pid="' + esc(pid) + '">恢复并重排</button>' : '') + '</li>';
      });
      if (allUn.length > 30) html += '<li>…共 ' + allUn.length + ' 件</li>';
      html += '</ul></div>';
    }
    html += '<div id="sheets">';
    /* M1-33 分组筛选：只渲染匹配关键字的分组；gi 保留全量索引（跳转定位 shc-gi-si 不受影响） */
    const lf = (state.groupFilter || '').trim().toLowerCase();
    /* M1-39 设备筛选显示：筛选条件生效时，只显示含参与排版板件的大板（隐藏全部是排除件的板） */
    const exVis = excludedSet();
    let visN = 0;
    state.groups.forEach(function (g, gi) {
      if (lf && g.key.toLowerCase().indexOf(lf) < 0) return;
      visN++;
      (g.sheets || []).forEach(function (sh, si) {
        /* M1-50 fix1（用户 2026-12-19 确认）：空板（0件）不算「整板全是排除件」——
           筛选时新增空板也要显示（用户要随时看到/删除空板）；只有「有件且全部被排除」的板才隐藏 */
        if (state.filter && (sh.parts || []).length && !(sh.parts || []).some(p => !exVis.has(p.pid))) return;   // 有件且整板都是排除件 → 不显示
        const utilCls = sh.util >= 0.9 ? 'good' : sh.util >= 0.75 ? 'mid' : 'bad';
        // M1-38 手动序标识：行带序与锯台自动排序不一致时显示角标（纯几何判定，归一后自动消失）
        const mmBands = (sh.parts || []).length > 1 ? Nesting.sawOrderMismatch(sh, state.params.kerf) : 0;
        html += '<div class="sh-card' + (sh.locked ? ' locked' : '') + (sh.cut ? ' cut' : '') + '" id="shc-' + gi + '-' + si + '">' +
          '<div class="sh-head"><span class="ttl">' + esc(g.key) + ' · ' + sheetNoStr(g.key, si) +
          (mmBands ? ' <span class="tag orange" style="cursor:help" title="本板有 ' + mmBands + ' 条行带的顺序与电子锯自动切割顺序不一致（锯台按“深度最大垫底/长度降序/同长高度降序”重排）。此板为手动调整序：开料时请在锯台上按本图手动调整切割顺序，或点「⇄ 锯台序归一」改回锯台序">⚠手动序</span>' : '') +
          ' <span style="font-weight:normal;color:#6b7a8d;font-size:11px">（本组第' + (si + 1) + '张）</span></span>' +
          '<span>' + sh.L + '×' + sh.W + '</span>' +
          '<span class="util ' + utilCls + '">' + ((isFinite(sh.util) ? sh.util : 0) * 100).toFixed(1) + '%</span>' +
          '<button class="np-btn sm cut-btn' + (sh.cut ? ' done' : '') + '" data-act="cutToggle" data-key="' + esc(g.key) + '" data-si="' + si + '" title="开料记录：这张板拿到电子锯开完料后点一下打勾，记录随云端项目保存，下次打开还能看到，方便接着上次的活不漏开/多开">' + (sh.cut ? '✅ 已开料' : '☐ 未开料') + '</button></div>' +
          '<div class="sh-svg" data-key="' + esc(g.key) + '" data-si="' + si + '">' + sheetSvgInteractive(g, sh, si, 596) + '</div>' +
          '<div class="sh-foot">' +
          (() => {
            const effDir = sh.grainDir || state.params.sheetGrain || 'long';
            /* M1-53g：纹向文案动态化（用户 2026-12-24）——「沿{板长/板宽}」用实际大板尺寸，
               2745×1600 等非常规大板显示 沿2745/沿1600，不再硬编码 2440/1220；
               加对纹组输入框（手动输入随项目保存，导出锯切清单汇总「对纹组」列）。 */
            return '<button class="np-btn sm" data-act="sheetGrain" data-key="' + esc(g.key) + '" data-si="' + si + '" title="本板纹理方向（影响此板重排/粘贴时的对纹与竖纹件摆放）。点击切换；整组重排用参数设置里的全局方向">纹:沿' + (effDir === 'short' ? sh.W : sh.L) + '</button>' +
              '<input class="np-btn sm sh-tag-in" data-key="' + esc(g.key) + '" data-si="' + si + '" value="' + esc(sh.sheetTag || '') + '" placeholder="对纹组" title="本板对纹组/采购备注（手动输入，随项目保存；导出锯切清单汇总「对纹组」列）" style="width:92px;padding:2px 4px">';
          })() +
          '<button class="np-btn sm" data-act="renest" data-key="' + esc(g.key) + '" data-si="' + si + '">重排本板</button>' +
          '<button class="np-btn sm" data-act="sheetLock" data-key="' + esc(g.key) + '" data-si="' + si + '">' + (sh.locked ? '解锁' : '锁定') + '</button>' +
          '<span class="dev-chip' + (sheetDev(g, sh) === 'cnc' ? ' cnc' : '') + '" title="M1-40：设备归属=所在组的「开料去向」（电子锯/雕刻机各自成组排版）。SAW 包只导出电子锯组，雕刻机组导出雕刻机清单；要改某件的去向，选中板件后用「去向⇄」按钮">' + (sheetDev(g, sh) === 'cnc' ? '去向:雕刻机' : '去向:电子锯') + '</span>' +
          '<button class="np-btn sm" data-act="sheetResize" data-key="' + esc(g.key) + '" data-si="' + si + '">改板规格</button>' +
          '<button class="np-btn sm danger" data-act="sheetDel" data-key="' + esc(g.key) + '" data-si="' + si + '">删除此板</button>' +
          '<select class="np-btn sm" data-msel="' + gi + '.' + si + '" style="padding:2px 4px;max-width:190px">' +
          (() => {
            let o = '<option value="">整板并入到…</option>';
            state.groups.forEach(function (gg, ggi) {
              gg.sheets.forEach(function (s2, s2i) {
                if (ggi === gi && s2i === si) return;
                o += '<option value="' + ggi + '.' + s2i + '">' + esc(gg.key) + ' · ' + sheetNoStr(gg.key, s2i) + '（' + (s2.util * 100).toFixed(0) + '%）</option>';
              });
            });
            return o;
          })() +
          '</select>' +
          '<button class="np-btn sm" data-act="sheetMerge" data-key="' + esc(g.key) + '" data-si="' + si + '">整板并入</button>' +
          '<button class="np-btn sm" data-act="sheetRoute" data-key="' + esc(g.key) + '" data-si="' + si + '" title="M1-41：整张板原样换到另一条产线（电子锯⇄雕刻机）——手动布局不动不重排，清单「开料去向」列/电子锯CSV/雕刻机CSV/面积统计自动回写，换线前自动存布局快照">⇄整板换线</button>' +
          '<button class="np-btn sm' + (clipList().length ? ' pri' : '') + '" data-act="paste" data-key="' + esc(g.key) + '" data-si="' + si + '" title="' + (clipList().length ? '把剪切的 ' + clipList().length + ' 件板件一次全部粘贴到本板' : '先选中板件点「剪切」（或 Ctrl+X），再点此粘贴') + '">📋粘贴' + (clipList().length ? '(' + clipList().length + ')' : '') + '</button>' +
          '<span class="sh-count" style="color:#6b7a8d;font-size:12px;margin-left:auto">板件 ' + sh.parts.length + ' / 余料 ' + (sh.remnants || []).length + '</span>' +
          '</div></div>';
      });
    });
    if (lf && !visN) html += '<div class="empty-tip">没有匹配「' + esc(state.groupFilter.trim()) + '」的分组 — 清空上方筛选框恢复全部</div>';
    html += '</div>';
    el.innerHTML = html;
  }
  function findSrcAll(pid) {
    for (const gg of state.groups) {
      const p = gg.parts.find(x => x.id === pid);
      if (p) return p;
    }
    return null;
  }
  function renderPartPanel() {
    const pp = $('npPartPanel');
    if (!pp) return;
    if (!sel) { pp.className = ''; return; }
    const g = state.groups.find(x => x.key === sel.gKey);
    if (!g) { sel = null; pp.className = ''; return; }
    const sh = g.sheets[sel.sheetIdx];
    const p = sh && sh.parts.find(x => x.id === sel.partId);
    if (!p) { sel = null; pp.className = ''; return; }
    const src = g.parts.find(x => x.id === p.pid) || findSrcAll(p.pid) || {};
    pp.className = 'show';
    $('ppName').textContent = p.name;
    $('ppSize').textContent = p.L + ' × ' + p.W + ' mm（下料）' + (p.rot ? '，已旋转' : '');
    $('ppPos').textContent = sheetNoStr(sel.gKey, sel.sheetIdx) + '（本组第' + (sel.sheetIdx + 1) + '张） @ X:' + p.x + ' Y:' + p.y;
    $('ppCode').textContent = src.qrcode || src.barcode || '-';
    $('ppMat').textContent = (src.material || '-') + ' / ' + (src.color || '-');
    /* M1-53f：厚度/区域/板号与板件标签同源同值（标签渲染 thickness=g.thickness||row.T、区域=src.module||src.cabinet、板号=src.productNo） */
    $('ppThk').textContent = (g.thickness != null && g.thickness !== '' ? g.thickness + 'mm' : '') || (src.T ? src.T + 'mm' : '-') || '-';
    $('ppZone').textContent = src.module || src.cabinet || '-';
    $('ppPno').textContent = src.productNo || '-';
    $('ppNote').textContent = (src.note || '-') + (src.grain ? '｜纹理:' + src.grain : '') + (p.grainGroup || src.grainGroup ? '｜⚠对纹组:' + (p.grainGroup || src.grainGroup) : '') + (src.allowRot ? '｜已允许旋转' : '');
    /* M1-40 去向显示与切换按钮 */
    const curRoute = groupRoute(g);
    $('ppRoute').textContent = '去向→' + (curRoute === '电子锯' ? '雕刻机' : '电子锯');
    $('ppRouteNow').textContent = curRoute + (p.route && p.route !== curRoute ? '（本件 ' + p.route + '）' : '');
    moveTargets = [];
    const same = [], other = [];
    state.groups.forEach(function (gg) {
      gg.sheets.forEach(function (s2, i2) {
        if (gg.key === g.key && i2 === sel.sheetIdx) return;
        const entry = { gKey: gg.key, si: i2, text: gg.key + ' · ' + sheetNoStr(gg.key, i2) + '（余 ' + ((s2.L * s2.W - (s2.usedArea || 0)) / 1e6).toFixed(2) + '㎡）' };
        (gg.key === g.key ? same : other).push(entry);
      });
    });
    moveTargets = same.concat(other);
    const selEl = $('ppMoveSel');
    selEl.innerHTML = moveTargets.map(function (t, i) {
      return '<option value="' + i + '">' + esc(t.text) + '</option>';
    }).join('') || '<option value="">（无其他板）</option>';
  }

  /* ---------------- 板件操作（同单机版） ---------------- */
  function findSel() {
    if (!sel) return null;
    const g = state.groups.find(x => x.key === sel.gKey);
    const sh = g && g.sheets[sel.sheetIdx];
    const p = sh && sh.parts.find(x => x.id === sel.partId);
    if (!p) return null;
    return { g, sh, si: sel.sheetIdx, p };
  }
  function ownerGroupOf(pid, fallback) {
    return state.groups.find(x => (x.parts || []).some(q => q.id === pid)) || fallback;
  }
  function removePartFromSheet(ctx, addToRemoved) {
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    const owner = ownerGroupOf(ctx.p.pid, ctx.g);
    if (addToRemoved && owner.removed.indexOf(ctx.p.pid) < 0) owner.removed.push(ctx.p.pid);
    if (owner.movedOut) owner.movedOut = owner.movedOut.filter(x => x !== ctx.p.pid);
    renestSheetAt(ctx.g, ctx.si);
  }
  function clipList() {
    if (Array.isArray(state.clip)) return state.clip;
    return state.clip ? [state.clip] : [];
  }
  function cutSelected() {
    const ctx = findSel(); if (!ctx) { toast('请先选中一块小板'); return; }
    /* M1-62：锁定件剪切拦截——布局冻结语义（剪切=把件从板上拿走，同样会改变布局） */
    if (ctx.p.locked) {
      toast('板件已锁定（🔒 一键锁定全部板件生效中）：排版图已冻结不能剪切——再点一次「🔒 一键锁定全部板件」解锁后调整', true);
      return;
    }
    const owner = ownerGroupOf(ctx.p.pid, ctx.g);
    const clips = clipList();
    if (clips.some(c => c.pid === ctx.p.pid)) { toast('「' + ctx.p.name + '」已在剪切列表里'); return; }
    clips.push({
      pid: ctx.p.pid, name: ctx.p.name, L: ctx.p.L, W: ctx.p.W, grain: ctx.p.grain,
      grainGroup: ctx.p.grainGroup || '', data: ctx.p.data, excl: ctx.p.excl || '', fromKey: ctx.g.key,
      ghost: { gKey: ctx.g.key, si: ctx.si, x: ctx.p.x, y: ctx.p.y, w: ctx.p.w, h: ctx.p.h },
    });
    state.clip = clips;
    if (!(owner.movedOut || []).includes(ctx.p.pid)) (owner.movedOut = owner.movedOut || []).push(ctx.p.pid);
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    refreshSheetMetrics(ctx.sh);
    sel = null; save(); render();
    toast('✂ 已剪切「' + ctx.p.name + '」，待粘贴共 ' + clips.length + ' 件 — 点目标大板「📋粘贴」或 Ctrl+V 可一次全部贴上；点原位虚线框可取消剪切');
  }
  function pasteTo(g, si) {
    const clips = clipList();
    if (!clips.length) { toast('剪贴板是空的：先选中板件点「✂剪切」（或 Ctrl+X）'); return; }
    const tsh = g.sheets[si];
    if (!tsh) return;
    const items = [], kept = [];
    let stale = 0;
    clips.forEach(function (c) {
      const already = state.groups.some(x => (x.sheets || []).some(sh => sh.parts.some(p => p.pid === c.pid)));
      if (already) { stale++; return; }
      items.push({ id: c.pid, pid: c.pid, name: c.name, L: c.L, W: c.W, grain: c.grain, grainGroup: c.grainGroup, excl: c.excl, data: c.data });
      kept.push(c);
    });
    if (!items.length) {
      state.clip = []; save(); render();
      toast('剪切列表中的板件都已回到排版图，剪贴板已清空');
      return;
    }
    const trial = Nesting.renestSheet(tsh, items, paramsForSheet(tsh));
    /* M1-39 内容超界守卫 */
    if (stackOverflows(trial)) { toast('放不下：粘贴会使「' + tsh.label + '」内容总高超界（锯台无法还原），可换一块板或先重排本板'); return; }
    const failedIds = new Set((trial.unplaced || []).map(u => u.item.pid || u.item.id));
    tsh.parts = trial.parts; tsh.free = trial.free; tsh.remnants = trial.remnants;
    tsh.util = trial.util; tsh.usedArea = trial.usedArea; tsh.waste = trial.waste;
    items.forEach(function (it) {
      if (failedIds.has(it.pid)) return;
      movePartOwnership(it.pid, g);   /* M1-45：跨组粘贴=清单行搬家（同组时仅清旧台账） */
    });
    state.clip = kept.filter(c => failedIds.has(c.pid));
    save(); render();
    const okN = items.length - failedIds.size;
    if (failedIds.size) {
      const failNames = kept.filter(c => failedIds.has(c.pid)).map(c => '「' + c.name + '」').join('');
      toast('已粘贴 ' + okN + ' 件；' + failNames + ' 在「' + tsh.label + '」放不下，保留在剪切列表（原板虚线框仍显示）');
    } else {
      toast('已粘贴 ' + okN + ' 件到「' + g.key + ' · ' + sheetNoStr(g.key, si) + '」' + (stale ? '（另有 ' + stale + ' 件已在排版图中，已跳过）' : ''));
    }
  }
  function cancelCut(pid) {
    const clips = clipList();
    const idx = clips.findIndex(c => c.pid === pid);
    if (idx < 0) return;
    const c = clips[idx];
    const g = state.groups.find(x => x.key === c.ghost.gKey);
    const sh = g && g.sheets[c.ghost.si];
    if (!sh) { toast('原来的大板已不存在，无法放回；请用「📋粘贴」贴到其它板'); return; }
    if (dragOverlap(sh, { x: c.ghost.x, y: c.ghost.y, w: c.L, h: c.W }, c.ghost.x, c.ghost.y)) {
      const item = { id: c.pid, pid: c.pid, name: c.name, L: c.L, W: c.W, grain: c.grain, grainGroup: c.grainGroup, excl: c.excl, data: c.data };
      const trial = Nesting.renestSheet(sh, [item], paramsForSheet(sh));
      if ((trial.unplaced || []).length) { toast('「' + c.name + '」放不回「' + sh.label + '」：剩余空间不足，可粘贴到其它板'); return; }
      sh.parts = trial.parts; sh.free = trial.free; sh.remnants = trial.remnants;
      sh.util = trial.util; sh.usedArea = trial.usedArea; sh.waste = trial.waste;
    } else {
      sh.parts.push({ id: c.pid, pid: c.pid, name: c.name, L: c.L, W: c.W, x: c.ghost.x, y: c.ghost.y, w: c.L, h: c.W, grain: c.grain, grainGroup: c.grainGroup, excl: c.excl, data: c.data, rot: false });
      refreshSheetMetrics(sh);
    }
    const owner = ownerGroupOf(c.pid, g);
    if (owner.movedOut) owner.movedOut = owner.movedOut.filter(x => x !== c.pid);
    clips.splice(idx, 1);
    state.clip = clips;
    sel = { gKey: g.key, sheetIdx: c.ghost.si, partId: c.pid };
    save(); render();
    toast('已取消剪切，「' + c.name + '」放回原位');
  }
  function grainSeqMap(groups) {
    const byGroup = {};
    (groups || state.groups).forEach(function (g) {
      (g.sheets || []).forEach(function (sh) {
        (sh.parts || []).forEach(function (p) {
          const gg = String(p.grainGroup || '');
          if (!gg) return;
          (byGroup[gg] = byGroup[gg] || []).push(p.pid);
        });
      });
    });
    const map = {};
    Object.keys(byGroup).forEach(function (gg) {
      byGroup[gg].sort(function (a, b) {
        return String(a).localeCompare(String(b), undefined, { numeric: true });
      });
      byGroup[gg].forEach(function (pid, i) { map[pid] = i + 1; });
    });
    return map;
  }
  function rotatePartAt(g, si, p) {
    const sh = g.sheets[si];
    const grain = String(p.grain || '');
    if (grain.indexOf('竖') >= 0 || grain.indexOf('横') >= 0) {
      if (!confirm('「' + p.name + '」是' + grain + '板件，旋转90°后它的纹路方向会改变！\n\n确定旋转？')) return false;
    }
    const nw = p.h, nh = p.w;
    let nx = Math.round(p.x + (p.w - nw) / 2), ny = Math.round(p.y + (p.h - nh) / 2);
    /* M1-38 修边区护栏（用户 2026-12-14 确认）：旋转落位钳制在修边后可用区内 */
    const clR = Nesting.clampToUsable(sh, { w: nw, h: nh }, nx, ny, state.params);
    nx = clR.x; ny = clR.y;
    const hit = dragOverlap(sh, p, nx, ny);
    if (hit) { toast('旋转后与「' + hit.name + '」重叠，已取消'); return false; }
    p.w = nw; p.h = nh; p.x = nx; p.y = ny; p.rot = !p.rot;
    return true;
  }
  function dragOverlap(sh, p, nx, ny) {
    for (const q of sh.parts) {
      if (q === p) continue;
      if (nx < q.x + q.w - 0.01 && q.x < nx + p.w - 0.01 && ny < q.y + q.h - 0.01 && q.y < ny + p.h - 0.01) return q;
    }
    return null;
  }
  function refreshSheetMetrics(sh) {
    let free = [{ x: 0, y: 0, w: sh.L, h: sh.W }];
    sh.parts.forEach(function (p) {
      const next = [];
      free.forEach(function (fr) { next.push.apply(next, Nesting._internals.subtractRect(fr, p, state.params.kerf)); });
      free = next.filter(r => r.w > 0 && r.h > 0);
    });
    const minR = state.params.minRemnant || 0;
    sh.usedArea = sh.parts.reduce((s, p) => s + p.w * p.h, 0);
    sh.util = sh.usedArea / (sh.L * sh.W);
    sh.remnants = free.filter(r => r.w >= minR && r.h >= minR).sort((a, b) => b.w * b.h - a.w * a.h);
    sh.waste = sh.L * sh.W - sh.usedArea - sh.remnants.reduce((s, r) => s + r.w * r.h, 0);
  }
  function refreshSheetCard(g, si) {
    const gi = state.groups.indexOf(g);
    const card = document.getElementById('shc-' + gi + '-' + si);
    const sh = g.sheets[si];
    if (sh && (sh.util === undefined || sh.usedArea === undefined)) refreshSheetMetrics(sh);   // M1-40 util 兜底
    if (card) {
      card.querySelector('.sh-svg').innerHTML = sheetSvgInteractive(g, sh, si, 596);
      const utilEl = card.querySelector('.util');
      if (utilEl) {
        utilEl.textContent = ((isFinite(sh.util) ? sh.util : 0) * 100).toFixed(1) + '%';
        utilEl.className = 'util ' + (sh.util >= 0.9 ? 'good' : sh.util >= 0.75 ? 'mid' : 'bad');
      }
      const cntEl = card.querySelector('.sh-count');
      if (cntEl) cntEl.textContent = '板件 ' + sh.parts.length + ' / 余料 ' + (sh.remnants || []).length;
    }
    renderStats(); renderSidebar(); renderPartPanel();
  }

  /* ---------------- 页面骨架与事件绑定 ---------------- */
  function buildShell(main, d) {
    main.innerHTML = '';
    root = document.createElement('div');
    root.className = 'np';
    const isManual = order.source === 'manual';
    root.innerHTML =
      '<div class="np-toolbar">' +
      '<div class="np-row np-row-main">' +
      '<span class="np-order">🔨 ' + esc(order.order_no) + '</span>' +
      (isManual ? '<span class="tag orange">补单</span>' : '<span class="tag blue">导入</span>') +
      '<span class="st st-' + esc(order.status) + '">' + esc(order.status) + '</span>' +
      '<input id="npSearch" placeholder="🔍 件名/编号，回车定位" title="M1-40：按板件名称或编号搜索，回车跳到所在大板并高亮；再按回车跳下一个命中" style="width:240px;padding:5px 8px;border:1px solid #d9dfe6;border-radius:5px;font-size:13px">' +
      '<button class="np-btn pri" id="npBtnNestAll">一键排版全部</button>' +
      '<button class="np-btn pri-em" id="npBtnSaw">导出豪德SAW包</button>' +
      '<button class="np-btn pri-em" id="npBtnExportExcel">导出锯切清单Excel</button>' +
      '<button class="np-btn" id="npBtnVerify" title="M1-53 数据完整性校验（只读不改数据）：条码唯一/板件守恒/幽灵件/清单行丢失/清单去向与实际排版一致性——这是拿去开料的数据，多重身份都要对得上">✓ 数据校验</button>' +
      '<span class="np-cloud" id="npCloud">☁ 未保存</span>' +
      '<span class="np-stats" id="npStats"></span>' +
      '</div>' +
      '<div class="np-row np-row-sub">' +
      '<button class="np-btn" id="npBtnImport">' + (isManual ? '⬇ 重载板件明细' : '⬆ 导入清单') + '</button>' +
      '<button class="np-btn" id="npBtnParams">参数设置</button>' +
      '<button class="np-btn" id="npBtnLockAll" title="M1-68 锁定全部已排版板件的板内布局：重排/一键排版/锯台序归一不会改动板内小板件位置与板属性；大板顺序仍按规格从小到大聚拢。全部已锁定时再点一次=全部解锁">🔒 一键锁定全部板件</button>' +
      '<button class="np-btn" id="npBtnSawOrder" title="M1-38 锯台序归一：把每张板行带内的顺序按锯台切割规则重排（深度最大垫底/长度降序/同长高度降序）。锯台导入后会自行重排行带内顺序，归一后系统排版图=锯台样图">⇄ 锯台序归一</button>' +
      '<button class="np-btn" id="npBtnGrain" title="板件备注含「对纹N」的板件组自动排到同一张板上相邻排列；点击随时开关">🎯 对纹排版：开</button>' +
      '<button class="np-btn" id="npBtnGrainChk" title="列出全部对纹组板件的数量与位置，人工检查有无遗漏、排错">✅ 对纹检查</button>' +
      '<button class="np-btn" id="npBtnFilter" title="只排部分板件：按材质/厚度等条件筛选，被排除的板件不进排版、不进SAW、不打印标签（打包不受影响）">🎯 筛选板件</button>' +
      '<button class="np-btn" id="npBtnCncCsv" title="M1-39：把「雕刻机」大板上的板件导出为雕刻机优化开料清单（cnc-csv 原格式，行数据与原始表逐字节一致）。先把大板用「设备」按钮标好归属">⬇ 雕刻机清单</button>' +
      '<button class="np-btn" id="npBtnSave">保存到云端</button>' +
      '<button class="np-btn" id="npBtnDownloadAll">一键下载全部</button>' +
      '<div class="np-more" id="npMoreWrap">' +
      '<button class="np-btn" id="npBtnMore">更多工具 ▾</button>' +
      '<div class="np-more-menu" id="npMoreMenu">' +
      '<button class="np-btn" id="npBtnPrintLayout">打印排版图</button>' +
      '<button class="np-btn" id="npBtnPrintLabels">打印标签</button>' +
      '<button class="np-btn" id="npBtnRemIn" title="把已排版大板剩下的可用余料登记入库（自动算好候选尺寸），供下一个订单排版选用">📦 余料入库</button>' +
      '<button class="np-btn" id="npBtnSnap" title="M1-40 第二批：每次「排版/一键排版全部/重排本板/锯台序归一/改规格」前会自动存一份布局快照（保留最近 3 帧，随项目存云端）。手动调整被重排覆盖时，点这里一键找回">⟲ 恢复布局</button>' +
      '<button class="np-btn" id="npBtnOpen" title="导入单机版排版工具导出的项目 json（应急/迁移用）">打开项目文件</button>' +
      '</div></div>' +
      '</div>' +
      '</div>' +
      '<div class="np-route-banner" id="npRouteBanner" style="display:none"></div>' +
      '<div class="np-layout">' +
      '<div class="np-sidebar" id="npSidebar"></div>' +
      '<div class="np-cards" id="npCards"><div class="empty-tip">加载中…</div></div>' +
      '</div>' +
      '<input type="file" id="npProjInput" accept=".json" style="display:none">' +

      '<div id="npPartPanel">' +
      '<h3 id="ppName"></h3>' +
      '<div class="row">尺寸：<b id="ppSize"></b></div>' +
      '<div class="row">位置：<b id="ppPos"></b></div>' +
      '<div class="row">条码：<b id="ppCode"></b></div>' +
      '<div class="row">材质/颜色：<b id="ppMat"></b></div>' +
      '<div class="row">厚度：<b id="ppThk"></b></div>' +
      '<div class="row">区域：<b id="ppZone"></b></div>' +
      '<div class="row">板号：<b id="ppPno"></b></div>' +
      '<div class="row">备注：<b id="ppNote"></b></div>' +
      '<div class="row">去向：<b id="ppRouteNow"></b> <button class="np-btn sm" id="ppRoute" title="M1-40：把这件板件改到另一类设备（电子锯⇄雕刻机）——它会进目标组的待排版清单，点该组排版即排入新板；同时回写清单转换结果">去向⇄</button></div>' +
      '<div class="acts">' +
      '<button class="np-btn sm" id="ppRotNow">↻旋转90°</button>' +
      '<button class="np-btn sm" id="ppCut">✂剪切</button>' +
      '<button class="np-btn sm" id="ppRot">切换允许旋转</button>' +
      '<button class="np-btn sm" id="ppLock">锁定/解锁</button>' +
      '<select class="np-btn sm" id="ppMoveSel" style="padding:2px 4px"></select>' +
      '<button class="np-btn sm" id="ppMove">移动到此板</button>' +
      '<button class="np-btn sm danger" id="ppRemove">移出到未排</button>' +
      '<button class="np-btn sm" id="ppClose">关闭</button>' +
      '</div></div>' +

      '<div class="np-modal" id="npParamModal"><div class="box"><h2>开料参数</h2>' +
      '<label>锯缝宽度 (mm)<input type="number" id="pKerf" step="0.5" min="0">每刀占用的锯片宽度</label>' +
      '<label>余料最小保留 (mm)<input type="number" id="pRem" step="10" min="0">长宽都不小于此值的剩余区记为余料</label>' +
      '<label>大板修边 (mm)<input type="number" id="pTrim" step="1" min="0">大板四边各修掉此宽度（默认 5），板件不会排进修边区</label>' +
      '<label><input type="checkbox" id="pRot"> 无纹理板件允许旋转（按清单「纹理」字段：竖纹永不转；横纹仅可长宽对调；空白或"无纹理"受此开关控制；单件可手动例外）</label>' +
      '<label><input type="checkbox" id="pGrainCluster"> 启用对纹排版（备注含「对纹N」的组自动同板相邻；也可用工具栏「对纹排版」按钮随时开关）</label>' +
      '<label><input type="checkbox" id="pLockFill"> 锁定板补排（重排时把未排件和小板件回填进「锁定件所在板」的剩余空隙，提高利用率；关闭=锁定件所在板只保留锁定件）</label>' +
      '<label><input type="checkbox" id="pAvoid"> 移动板件时自动避让（其它板件自动让位腾出空间；关闭=落点有板件时直接弹回，不让其它件挪位）</label>' +
      '<label><input type="checkbox" id="pFillFull"> 满板优先（M1-73 起跟随上次保存的设置）：排版后若最后一张板利用率低于 50%，自动把末板板件逐件回迁到前面的板装满，撤掉能省下的大板——目标是「先排满一张再开下一张」。开启后每次重排的布局都会更紧凑，但可能与手动调整的习惯不同</label>' +
      '<label>大板纹理方向<select id="pGrainDir"><option value="long">沿长边 2440 方向（木皮大板常规）</option><option value="short">沿短边 1220 方向</option></select> 对纹组的排列方向与竖纹板件的摆放跟随此设置</label>' +
      '<label>分组方式<select id="pGroup"><option value="material">厚度 + 材质（推荐）</option><option value="thickness">仅按厚度</option></select></label>' +
      '<div class="foot"><button class="np-btn" id="pCancel">取消</button><button class="np-btn pri" id="pOk">保存并重新排版</button></div>' +
      '</div></div>' +

      '<div class="np-modal" id="npLabelModal"><div class="box"><h2>打印标签（佳博 GP-3120TU · 74×45mm）</h2>' +
      '<label>打印范围<select id="lbScope"><option value="all">全部板件</option><option value="placed">仅已排版件</option><option value="group">仅当前选中分组</option><option value="sel">当前板件（先点击选中）</option></select></label>' +
      '<div style="color:#6b7a8d;font-size:12px">打印对话框中：选择 GP-3120TU 驱动，纸张 74×45mm，缩放 100%，边距无。打印机接哪台电脑就在哪台打印。</div>' +
      '<div class="foot"><button class="np-btn" id="lbCancel">取消</button><button class="np-btn pri" id="lbOk">打印</button></div>' +
      '</div></div>' +

      '<div class="np-modal" id="npLayoutModal"><div class="box"><h2>打印排版图（A4 横向，每板一页）</h2>' +
      '<label>打印范围<select id="lyScope"><option value="all">全部分组</option><option value="group">仅当前选中分组</option></select></label>' +
      '<div class="foot"><button class="np-btn" id="lyCancel">取消</button><button class="np-btn pri" id="lyOk">打印</button></div>' +
      '</div></div>' +

      '<div class="np-modal" id="npGrainModal"><div class="box"><h2>✅ 对纹板件检查</h2>' +
      '<div class="np-toolbar" style="margin:0 0 8px"><button class="np-btn pri" id="gcLockAll" title="锁定全部对纹板件（含未编号对纹件）：重排/一键排版时它们原位不动，其它板件自由重排">🔒 一键锁定全部对纹板件</button>' +
      '<button class="np-btn" id="gcUnlockAll" title="M1-53g 解锁全部对纹板件（锁定+用户锁一起清）：一键排版/锯台序归一会重新分配它们的位置">🔓 一键解锁全部对纹板件</button>' +
      '<span class="hint" style="font-size:12px">锁定的是板件不是大板：重排时锁定件原位不动，其它板件自由重排；单个解锁用点板件后的「锁定/解锁」</span></div>' +
      '<div id="npGrainBody" style="max-height:62vh;overflow:auto;font-size:13px"></div>' +
      '<div class="foot"><button class="np-btn" id="gcClose">关闭</button></div>' +
      '</div></div>' +

      '<div class="np-modal" id="npDlModal"><div class="box" style="width:440px"><h2>正在生成下载文件</h2>' +
      '<div id="dlStage" style="font-size:13px;color:#1f2d3d;min-height:20px">准备中…</div>' +
      '<div class="dl-bar"><div class="dl-fill" id="dlFill"></div></div>' +
      '<div class="dl-meta"><span id="dlPct">0%</span><span id="dlEta"></span></div>' +
      '<div id="dlErr" style="display:none;color:#d4380d;font-size:13px;margin-top:10px;word-break:break-all"></div>' +
      '<div class="foot" id="dlFoot" style="display:none"><button class="np-btn pri" id="dlClose">关闭</button></div>' +
      '</div></div>' +

      '<div class="np-modal" id="npSpecLibModal"><div class="box"><h2>📚 大板规格库（全厂共享）</h2>' +
      '<div id="specLibBody" style="max-height:60vh;overflow:auto;font-size:13px"></div>' +
      '<div class="spec-add" style="margin-top:8px">' +
      '<input placeholder="名称(可空)" id="slName" style="width:90px"><input placeholder="长" id="slL" style="width:70px"><input placeholder="宽" id="slW" style="width:70px"><input placeholder="材质(可空)" id="slMat" style="width:100px"><button class="np-btn sm pri" id="slAdd">加到规格库</button>' +
      '<button class="np-btn sm" id="slClose">关闭</button></div>' +
      '<p class="hint" style="font-size:11px;margin:6px 0 0">「加入本组」把规格加进当前组的排版池；左侧临时输入的尺寸不会入库。改/删规格库需要管理员或设计权限。</p></div></div>' +

      '<div class="np-modal" id="npRemPickModal"><div class="box"><h2>♻️ 选用余料（在库）</h2>' +
      '<input id="rpKw" placeholder="搜编号/尺寸/材质/来源订单" style="width:260px;margin-bottom:6px">' +
      '<div id="remPickBody" style="max-height:60vh;overflow:auto;font-size:13px"></div>' +
      '<div class="foot"><button class="np-btn" id="rpClose">关闭</button></div>' +
      '<p class="hint" style="font-size:11px;margin:6px 0 0">选中的余料作为本组的一张大板参与排版（状态变「排版中」）；导出 SAW 时会询问整块用掉还是没用完回库。</p></div></div>' +

      '<div class="np-modal" id="npRemInModal"><div class="box" style="width:660px"><h2>📦 余料入库（当前订单排完的边料）</h2>' +
      '<label style="font-size:13px">候选余料最小边(mm) <input type="number" id="riMin" value="300" style="width:70px">（长宽都不小于此值才列出，可改小）</label>' +
      '<div id="remInBody" style="max-height:58vh;overflow:auto;font-size:13px;margin-top:8px"></div>' +
      '<div class="foot"><button class="np-btn" id="riClose">关闭</button> <button class="np-btn pri" id="riSubmit">入库勾选的余料</button></div>' +
      '</div></div>';
    main.appendChild(root);
    bindToolbar();
    bindDelegated();
    bindRemnantModals();
  }

  /* ---------------- 规格库 / 余料库联动（M4 Phase1.5） ---------------- */
  let specLibGroup = null, remPickGroup = null;
  let specLibCache = null;   /* M1-49 规格库缓存：open() 时拉一次，弹窗内增删改后刷新；导入/重置默认用 */
  function groupOf(key) { return state.groups.find(x => x.key === key); }

  /* M1-49 默认规格池（用户 2026-12-17）：规格库里勾了「默认」且（材质为空=通用 或 材质=本组材质）
     的规格 → 新组/重新导入/「重置默认」按钮自动套用，不再用硬编码清单（厂里没货的规格也参与优化的问题）。 */
  function defaultBoardsFor(gKey) {
    const mat = String(gKey || '').split('|')[1] || '';
    const specs = (specLibCache || []).filter(s => s.enabled !== 0 && s.is_default &&
      (!s.material || s.material === mat));
    if (!specs.length) return null;
    return specs.map(s => ({ L: s.L, W: s.W, label: s.L + '×' + s.W, active: true, oversizeOnly: false, specLibId: s.id }));
  }
  async function refreshSpecLibCache() {
    try { specLibCache = (await api('/api/specs')).specs; } catch (e) { specLibCache = null; }
  }

  function bindRemnantModals() {
    $('npBtnRemIn').onclick = function () { openRemIn(); };
    $('slClose').onclick = function () { $('npSpecLibModal').className = 'np-modal'; };
    $('slAdd').onclick = async function () {
      const L = parseInt($('slL').value, 10), W = parseInt($('slW').value, 10);
      if (!(L > 0 && W > 0)) { toast('先填长和宽（mm）', 1); return; }
      try {
        await api('/api/specs', { method: 'POST', json: { name: $('slName').value, L: L, W: W, material: $('slMat').value } });
        $('slName').value = ''; $('slL').value = ''; $('slW').value = ''; $('slMat').value = '';
        renderSpecLib();
      } catch (e) { toast(e.message, 1); }
    };
    $('rpClose').onclick = function () { $('npRemPickModal').className = 'np-modal'; };
    $('rpKw').oninput = function () { renderRemPick(); };
    $('riClose').onclick = function () { $('npRemInModal').className = 'np-modal'; };
    $('riMin').onchange = function () { renderRemIn(); };
    $('riSubmit').onclick = async function () {
      const checks = Array.prototype.slice.call(document.querySelectorAll('#remInBody .ri-chk')).filter(c => c.checked);
      if (!checks.length) { toast('先勾选要入库的余料', 1); return; }
      const items = checks.map(c => {
        const g = groupOf(c.getAttribute('data-g') || '');
        const locEl = c.parentElement.querySelector('.ri-loc');
        return {
          L: parseInt(c.getAttribute('data-w'), 10), W: parseInt(c.getAttribute('data-h'), 10),
          material: g ? (g.material || '') : '', color: '',
          from_order: (order && order.order_no) || state.orderName || '',
          location: locEl ? locEl.value : '',
        };
      });
      try {
        const d = await api('/api/remnants', { method: 'POST', json: { items: items } });
        toast('已入库 ' + d.remnants.map(r => r.code).join('、'));
        $('npRemInModal').className = 'np-modal';
        if (confirm('打印刚入库的 ' + d.remnants.length + ' 张余料标签？（与板件标签同版式，74×45mm）')) {
          const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
          const imgs = d.remnants.map(r => { RemnantLabel.renderLabel(r, cv.getContext('2d'), 885, 531); return '<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">'; });
          Labels.printHTML(Labels.buildImgDoc(imgs));
        }
      } catch (e) { toast('入库失败：' + e.message, 1); }
    };
  }

  function openSpecLib(key) { specLibGroup = key; $('npSpecLibModal').className = 'np-modal show'; renderSpecLib().catch(e => toast(e.message, 1)); }
  async function renderSpecLib() {
    const g = groupOf(specLibGroup);
    let specs = [];
    try { specs = (await api('/api/specs')).specs; } catch (e) { $('specLibBody').innerHTML = '<p style="color:#d4380d">' + esc(e.message) + '</p>'; return; }
    specLibCache = specs;   /* M1-49 同步缓存（导入/重置默认用） */
    $('specLibBody').innerHTML = (specs.length ? specs.map(function (s) {
      const joined = g && (g.boards || []).some(b => b.specLibId === s.id);
      return '<div class="spec-row" style="margin:3px 0">' +
        '<span style="flex:1"><b>' + esc(s.name) + '</b>（' + s.L + '×' + s.W + (s.material ? '，' + esc(s.material) : '，通用') + (s.color ? '/' + esc(s.color) : '') + (s.enabled ? '' : '，已停用') + '）</span>' +
        '<label style="white-space:nowrap;cursor:pointer;margin:0 8px 0 10px;font-size:12px" title="勾选后：新组/重新导入/「重置默认」自动套用（材质为空=对所有材质生效）"><input type="checkbox" data-sldef="' + s.id + '"' + (s.is_default ? ' checked' : '') + '>默认</label>' +
        (joined ? '<span class="tag blue">已在本组池中</span>' : '<button class="np-btn sm pri" data-slact="join" data-id="' + s.id + '">加入本组</button>') +
        '<button class="np-btn sm" data-slact="edit" data-id="' + s.id + '">改</button>' +
        '<button class="np-btn sm danger" data-slact="del" data-id="' + s.id + '">删</button></div>';
    }).join('') : '<p class="hint">规格库是空的，在下方加一条（如 2440×1220）。</p>');
    /* M1-49 默认标记切换（权限同改/删，服务端校验 admin/designer） */
    $('specLibBody').querySelectorAll('[data-sldef]').forEach(function (cb) {
      cb.onchange = async function () {
        const id = parseInt(cb.getAttribute('data-sldef'), 10);
        try {
          await api('/api/specs/' + id, { method: 'PUT', json: { isDefault: cb.checked } });
          const s2 = (specLibCache || []).find(x => x.id === id);
          if (s2) s2.is_default = cb.checked ? 1 : 0;
          toast(cb.checked ? '已设为默认规格：新组/重新导入/「重置默认」自动套用（材质匹配本组或通用）' : '已取消默认标记');
        } catch (e) { toast(e.message, 1); cb.checked = !cb.checked; }
      };
    });
    $('specLibBody').querySelectorAll('[data-slact]').forEach(function (btn) {
      btn.onclick = async function () {
        const id = parseInt(btn.getAttribute('data-id'), 10);
        const s = specs.find(x => x.id === id);
        try {
          const act = btn.getAttribute('data-slact');
          if (act === 'join') {
            const g2 = groupOf(specLibGroup);
            g2.boards = g2.boards || [];
            g2.boards.push({ L: s.L, W: s.W, label: s.L + '×' + s.W, active: true, specLibId: s.id });
            toast('已加入本组排版池，点「排版此组」生效');
            save(); renderSidebar(); renderSpecLib();
          } else if (act === 'edit') {
            const v = prompt('修改规格（名称,长,宽）：', s.name + ',' + s.L + ',' + s.W);
            if (!v) return;
            const pp = String(v).split(',');
            await api('/api/specs/' + id, { method: 'PUT', json: { name: pp[0], L: pp[1], W: pp[2] } });
            renderSpecLib();
          } else if (act === 'del') {
            if (!confirm('从规格库删除「' + s.name + '」？（只删库，不影响已加入各组排版池的规格）')) return;
            await api('/api/specs/' + id, { method: 'DELETE' });
            renderSpecLib();
          }
        } catch (e) { toast(e.message, 1); }
      };
    });
  }

  function openRemPick(key) { remPickGroup = key; $('npRemPickModal').className = 'np-modal show'; renderRemPick().catch(e => toast(e.message, 1)); }
  async function renderRemPick() {
    const g = groupOf(remPickGroup);
    let list = [];
    try { list = (await api('/api/remnants?status=' + encodeURIComponent('在库'))).remnants; } catch (e) { $('remPickBody').innerHTML = '<p style="color:#d4380d">' + esc(e.message) + '</p>'; return; }
    const kw = ($('rpKw').value || '').trim();
    if (kw) list = list.filter(r => (r.code + r.L + 'x' + r.W + r.material + r.color + r.from_order + r.location).indexOf(kw) >= 0);
    const gmat = g ? (g.material || '') : '';
    if (gmat) list.sort((a, b) => (b.material === gmat ? 1 : 0) - (a.material === gmat ? 1 : 0));
    $('remPickBody').innerHTML = (list.length ? list.map(function (r) {
      const picked = g && (g.boards || []).some(b => b.remnantId === r.id);
      return '<div class="spec-row" style="margin:3px 0">' +
        '<span style="flex:1"><b class="mono">' + esc(r.code) + '</b>　<b>' + r.L + '×' + r.W + '</b>　' + esc([r.material, r.color].filter(Boolean).join('/')) +
        (r.from_order ? '　来源:' + esc(r.from_order) : '') + (r.location ? '　@' + esc(r.location) : '') + '</span>' +
        (picked ? '<span class="tag blue">已在本组池中</span>' : '<button class="np-btn sm pri" data-rpact="pick" data-id="' + r.id + '">选用</button>') +
        '</div>';
    }).join('') : '<p class="hint">在库余料为空 — 排版完成后点工具栏「📦 余料入库」，或在「余料库」页手工录入。</p>');
    $('remPickBody').querySelectorAll('[data-rpact]').forEach(function (btn) {
      btn.onclick = async function () {
        const id = parseInt(btn.getAttribute('data-id'), 10);
        const r = list.find(x => x.id === id);
        const g2 = groupOf(remPickGroup);
        g2.boards = g2.boards || [];
        g2.boards.push({ L: r.L, W: r.W, label: r.L + '×' + r.W, active: true, remnantId: r.id, remnantCode: r.code });
        toast('余料 ' + r.code + ' 已加入本组排版池（状态→排版中）');
        try { await api('/api/remnants/' + r.id, { method: 'PUT', json: { status: '排版中' } }); } catch (e) { }
        save(); render(); renderRemPick();
      };
    });
  }

  /** 重算一张板剩余的自由矩形（手动拖动后 sh.free 可能不准，用引擎 subtractRect 重算兜底） */
  function sheetFreeRects(sh, kerf) {
    const tr = Math.max(0, Math.min(200, +state.params.trim || 0));   // M1-29 修边：重算自由区同样避开修边带
    let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
    for (const p of sh.parts) {
      const next = [];
      for (const fr of free) next.push.apply(next, Nesting._internals.subtractRect(fr, { x: p.x, y: p.y, w: p.w, h: p.h }, kerf));
      free = next;
    }
    // 相邻同宽/同高矩形合并（与引擎 mergeFreeRects 同思路的简化版）
    for (let i = 0; i < free.length; i++) {
      for (let j = i + 1; j < free.length; j++) {
        const a = free[i], b = free[j];
        let m = null;
        if (a.x === b.x && a.w === b.w && (a.y + a.h === b.y || b.y + b.h === a.y)) m = { x: a.x, y: Math.min(a.y, b.y), w: a.w, h: a.h + b.h };
        else if (a.y === b.y && a.h === b.h && (a.x + a.w === b.x || b.x + b.w === a.x)) m = { x: Math.min(a.x, b.x), y: a.y, w: a.w + b.w, h: a.h };
        if (m) { free.splice(j, 1); free.splice(i, 1, m); j = i; }
      }
    }
    return free.filter(r => r.w > 0 && r.h > 0);
  }

  function openRemIn() {
    if (!state.groups.some(g => (g.sheets || []).length)) { toast('先排版，排完才有余料可入', 1); return; }
    $('npRemInModal').className = 'np-modal show';
    if (!$('riMin').value) $('riMin').value = state.params.minRemnant || 300;
    renderRemIn();
  }
  function renderRemIn() {
    const minE = parseInt($('riMin').value, 10) || 300;
    const kerf = state.params.kerf || 4.5;
    let html = '';
    state.groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh, si) {
        const rects = sheetFreeRects(sh, kerf).filter(r => r.w >= minE && r.h >= minE).sort((a, b) => b.w * b.h - a.w * a.h);
        if (!rects.length) return;
        html += '<div style="margin:8px 0 2px;font-weight:bold">' + esc(sheetNoStr(g.key, si)) + '（' + sh.L + '×' + sh.W + ' · ' + esc(g.key) + '）</div>';
        html += rects.map(r =>
          '<label class="spec-row" style="margin:2px 0">' +
          '<input type="checkbox" class="ri-chk" data-g="' + esc(g.key) + '" data-w="' + r.w + '" data-h="' + r.h + '" checked>' +
          '<span style="flex:1">余料 <b>' + r.w + '×' + r.h + '</b>（约 ' + Math.round(r.w * r.h / 100000) / 10 + ' ㎡）</span>' +
          '<input class="ri-loc" placeholder="位置(可空)" style="width:100px">' +
          '</label>').join('');
      });
    });
    if (!html) html = '<p class="hint">当前排版结果里没有大于最小边的余料 — 把上面"最小边"改小再试，或用下面的手工补录。</p>';
    html += '<div class="spec-add" style="margin-top:10px"><span style="font-size:11px;color:#6b7a8d">手工补录：</span><input placeholder="长" id="riML" style="width:70px"><input placeholder="宽" id="riMW" style="width:70px"><button class="np-btn sm" id="riAddMan">＋ 加入候选</button></div>';
    $('remInBody').innerHTML = html;
    const manBtn = $('riAddMan');
    if (manBtn) manBtn.onclick = function () {
      const L = parseInt($('riML').value, 10), W = parseInt($('riMW').value, 10);
      if (!(L > 0 && W > 0)) { toast('填长和宽（mm）', 1); return; }
      const div = document.createElement('label');
      div.className = 'spec-row'; div.style.margin = '2px 0';
      div.innerHTML = '<input type="checkbox" class="ri-chk" data-w="' + L + '" data-h="' + W + '" checked><span style="flex:1">手工余料 <b>' + L + '×' + W + '</b></span><input class="ri-loc" placeholder="位置(可空)" style="width:100px">';
      $('remInBody').insertBefore(div, manBtn.parentElement);
      $('riML').value = ''; $('riMW').value = '';
    };
  }

  /** SAW 导出成功后结算本订单选用的余料：整块用掉→已用；没用完→回库（PRD M4） */
  async function settleRemnants() {
    const used = {};
    state.groups.forEach(g => (g.boards || []).forEach(b => { if (b.remnantId) used[b.remnantId] = b.remnantCode; }));
    const ids = Object.keys(used);
    if (!ids.length) return;
    for (const id of ids) {
      const code = used[id];
      const useIt = confirm('余料 ' + code + ' 这块板用掉了吗？\n\n确定 = 整块用掉（标记「已用」）\n取消 = 没用完（回库为「在库」）');
      try { await api('/api/remnants/' + id, { method: 'PUT', json: { status: useIt ? '已用' : '在库' } }); } catch (e) { toast('余料状态更新失败：' + e.message, 1); }
    }
    toast('余料结算完成');
  }

  function bindToolbar() {
    /* M1-85 低频工具收进「更多工具」下拉；用 addEventListener 不影响各按钮原有 onclick */
    const moreBtn = $('npBtnMore'), moreMenu = $('npMoreMenu');
    if (moreBtn && moreMenu) {
      moreBtn.onclick = e => {
        e.stopPropagation();
        const open = moreMenu.classList.toggle('on');
        moreBtn.textContent = open ? '更多工具 ▴' : '更多工具 ▾';
      };
      moreMenu.addEventListener('click', e => { e.stopPropagation(); moreMenu.classList.remove('on'); moreBtn.textContent = '更多工具 ▾'; });
      document.addEventListener('click', () => { moreMenu.classList.remove('on'); moreBtn.textContent = '更多工具 ▾'; });
    }
    $('npBtnImport').onclick = async function () {
      if (order.source === 'manual') {
        if (state.groups.length && !confirm('重新载入板件明细会按当前明细重建分组（手动排版结果会清空，云端会存新版本）。确定？')) return;
        try {
          const d = await api('/api/orders/' + orderId);
          if (!(d.items || []).length) { toast('补单还没有板件 — 请先到订单详情录入板件明细', 1); return; }
          importParts(partsFromItems(d.items), false);
          toast('已载入补单板件 ' + d.items.length + ' 件');
        } catch (e) { toast('读取板件失败：' + e.message, 1); }
        return;
      }
      try {
        const d = await api('/api/orders/' + orderId);
        const files = (d.files || []).filter(f => f.kind === 'checklist');
        if (!files.length) { toast('订单还没有清单附件 — 请先到订单详情上传清单 Excel', 1); return; }
        if (state.groups.length && !confirm('重新导入清单会清空当前排版结果（云端项目会存新版本）。确定？')) return;
        const r = await fetch('/api/files/' + files[0].id);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = await r.arrayBuffer();
        importWorkbook(XLSX.read(buf, { type: 'array' }), false);
      } catch (e) { toast('清单读取失败：' + e.message, 1); }
    };
    $('npBtnNestAll').onclick = nestAll;
    /* M1-53g 整体排版图一键锁定（用户 2026-12-24）：排完版调好后锁住全部板上件，防误点打乱布局。
       全部已锁定时再点=全部解锁（confirm 确认）。ulock+locked 双标记：归一冻结口径（ulock||locked）与
       一键排版锁定带都认这组标记，锁定优先级最高。 */
    $('npBtnLockAll').onclick = async function () {
      let total = 0, un = 0;
      state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { total++; if (!p.locked) un++; })));
      if (!total) { toast('还没有已排版的板件（先排版再锁定）'); return; }
      if (un) {
        state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { p.locked = true; p.ulock = true; })));
        dirty = true; await saveNow(); await traceLock('lock'); render();
        /* M1-105 方案A：锁定后给有订单管理权限的人接续操作入口；车间等无权限账号只出原 toast，不弹窗不跳转 */
        const bridge = window.FmsDispatchBridge;
        if (bridge && bridge.canManageOrders()) {
          const dlg = document.createElement('div');
          dlg.id = 'np-lock-next';
          dlg.className = 'modal-mask';
          dlg.innerHTML = '<div class="modal" style="min-width:460px">' +
            '<h3>🔒 已锁定全部 ' + total + ' 块板件</h3>' +
            '<p class="hint">排版图已冻结，重排/归一不改动板内位置；需要重排请再点本按钮解锁。</p>' +
            '<p style="margin:10px 0">接下来要把本单下发车间吗？下发会记录交接时间、操作人，点错可在「下发台账」一键撤回。</p>' +
            '<div class="mfoot"><button class="btn" id="np-lock-later">稍后再说</button>' +
            '<button class="btn" id="np-lock-pick">📋 回订单管理并勾选本单</button>' +
            '<button class="btn primary" id="np-lock-send">📤 直接下发本单</button></div></div>';
          document.body.appendChild(dlg);
          dlg.querySelector('#np-lock-later').onclick = () => dlg.remove();
          dlg.querySelector('#np-lock-pick').onclick = () => { dlg.remove(); bridge.gotoOrdersPicked(orderId); };
          dlg.querySelector('#np-lock-send').onclick = async function () {
            const btn = dlg.querySelector('#np-lock-send');
            btn.disabled = true; btn.textContent = '⏳ 准备中…';
            const ok = await bridge.dispatchOrders(orderId);
            dlg.remove();
            if (!ok) toast('下发未打开，请稍后重试', 1);
          };
        } else {
          toast('🔒 已锁定全部 ' + total + ' 块板件并交车间（订单状态→已出料单）：排版图已冻结，重排/归一不改动板内位置；需要重排请再点本按钮解锁');
        }
      } else if (confirm('全部 ' + total + ' 块板件已处于锁定状态。\n\n要全部解锁吗？\n解锁后订单状态将回到「排版中」并留痕，重排/一键排版会重新分配板件位置。')) {
        state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { p.locked = false; delete p.ulock; })));
        dirty = true; await saveNow(); await traceLock('unlock'); render();
        toast('🔓 已解锁全部 ' + total + ' 块板件（订单状态→排版中，已留痕）');
      }
    };
    $('npBtnSawOrder').onclick = function () {
      // M1-38 锯台序归一：所有未锁定板的行带内顺序按锯台切割规则重排（显示=锯台实际切割位置）
      // 2026-12-14 用户反馈：①归一要确认（防止误点覆盖手动调整）②锁定板不碰（锁定=保护手工排版）
      // ③二次反馈：执行结果要如实汇报——护栏跳过的板要明说，不许误报"无需归一"
      if (!state.groups.length) { toast('还没有排版数据 — 先导入清单并排版'); return; }
      const targets = [];
      let stale = 0;   // 已是锯台序但还挂着 moved ⚠标记的板（过期标记，归一时顺手清掉）
      /* M1-38 内容超界板（行带总高>可用区）：锯台按行堆叠还原必然异常，归一救不了，只能重新排版 */
      const over = [];
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh, si) {
          if (sh.locked || !(sh.parts || []).length) return;
          const vb = SawExport.validateSheets([{ key: g.key, sheets: [sh] }], { kerf: state.params.kerf, trim: state.params.trim });
          if (vb.length && vb[0].colTotal > vb[0].usableW) over.push('「' + g.key + '」' + sheetNoStr(g.key, si));
        });
      });
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh, si) {
          if (sh.locked || !(sh.parts || []).length) return;
          const bad = Nesting.sawOrderMismatch(sh, state.params.kerf);
          if (bad) targets.push({ g: g, sh: sh, si: si, label: '「' + g.key + '」' + sheetNoStr(g.key, si) });
          else if ((sh.parts || []).some(function (p) { return p.moved; })) stale++;
        });
      });
      if (!targets.length && !stale && !over.length) { toast('所有未锁定板已经是锯台序，无需归一'); return; }
      if (!confirm('锯台序归一：把所有未锁定板重建为电子锯切割布局\n（行带紧凑堆叠 / 带内深度最大垫底、长度降序、同长高度降序）。\n\n' +        (targets.length ? '⚠ 这些板的手动调整顺序将被覆盖：\n' + targets.slice(0, 8).map(function (t) { return t.label; }).join('、') + (targets.length > 8 ? '…等共 ' + targets.length + ' 张' : '') + '\n' : '没有需要改序的板。') +
        (stale ? '\n另将清除 ' + stale + ' 张已对齐板上的过期⚠标记' : '') +
        (over.length ? '\n\n⛔ 另有 ' + over.length + ' 张板内容总高超界（归一救不了，导入锯台会显示异常），需点「一键排版全部」重新排版：\n' + over.slice(0, 8).join('、') + (over.length > 8 ? '…等共 ' + over.length + ' 张' : '') : '') +
        '\n（整板锁定的板不受影响；锁定板件也会参与重建——锯台本来就会重排它们，锁定保护的是「一键排版全部」）\n\n确定继续？')) return;
      pushSnapshot('锯台序归一前');
      let bands = 0;
      const skipped = [];
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh, si) {
          if (sh.locked || !(sh.parts || []).length) return;
          const wasBad = Nesting.sawOrderMismatch(sh, state.params.kerf);
          const n = Nesting.normalizeSawOrder(sh, state.params.kerf, state.params);
          if (n) {
            sh.parts.forEach(function (p) { delete p.moved; });
          } else if (wasBad) {
            // 护栏（碰撞/越界）跳过——如实汇报，绝不误报"无需归一"
            skipped.push('「' + g.key + '」' + sheetNoStr(g.key, si));
          } else {
            sh.parts.forEach(function (p) { delete p.moved; });   // 已对齐板清除过期标记
          }
          bands += n;
          const minR = state.params.minRemnant || 0;
          sh.remnants = (sh.free || []).filter(r => r.w >= minR && r.h >= minR)
            .sort((a, b) => b.w * b.h - a.w * a.h);
        });
      });
      const overSet = {}; over.forEach(l => overSet[l] = 1);
      const skippedOnly = skipped.filter(l => !overSet[l]);
      save(); render();
      const msgs = [];
      if (bands) msgs.push('已按锯台方式重建 ' + bands + ' 条行带（系统排版图=锯台样图）');
      if (skippedOnly.length) msgs.push(skippedOnly.length + ' 张板无法自动归一（几何冲突，已保留手动序）：' + skippedOnly.slice(0, 4).join('、') + (skippedOnly.length > 4 ? '…等' + skippedOnly.length + '张' : ''));
      if (over.length) msgs.push(over.length + ' 张板内容总高超界（导入锯台会显示异常）——请点「一键排版全部」重新排版：' + over.slice(0, 4).join('、') + (over.length > 4 ? '…等' + over.length + '张' : ''));
      toast(msgs.length ? msgs.join('；') : '所有行带已经是锯台序，无需归一');
    };
    $('npBtnFilter').onclick = filterDialog;
    /* M1-40 板件搜索定位：回车跳到命中板件所在大板（自动展开组、卡片闪烁高亮、选中件），再按回车跳下一个 */
    $('npSearch').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const q = this.value.trim().toLowerCase();
      if (!q) return;
      /* M1-49 重写（用户 2026-12-17：改产线/重排后搜索还定位老位置）：每次回车都按【当前布局】
         重新扫描——旧实现按关键词缓存命中结果（含组序/板序号），布局变化后缓存不失效，
         定位到老板且因板上没这件而不标黄。state.search 只保留「上一个关键词+命中序号」供连按回车跳下一个命中。 */
      const sameQ = state.search && state.search.q === q;
      const hits = [];
      state.groups.forEach(function (g, gi) {
        (g.sheets || []).forEach(function (sh, si) {
          (sh.parts || []).forEach(function (p) {
            if (String(p.name || '').toLowerCase().indexOf(q) >= 0 || String(p.pid || '').toLowerCase().indexOf(q) >= 0) {
              hits.push({ gKey: g.key, gi: gi, si: si, id: p.id, name: p.name });
            }
          });
        });
      });
      state.search = { q: q, hits: hits, idx: sameQ && state.search.hits.length ? (state.search.idx + 1) % hits.length : 0 };
      const s = state.search;
      if (!s.hits.length) { toast('没找到包含「' + this.value.trim() + '」的板件'); state.search = null; return; }
      const h = s.hits[s.idx];
      const grpEl = document.querySelector('.grp[data-key="' + String(h.gKey).replace(/"/g, '\\"') + '"]');
      if (grpEl) grpEl.classList.add('open');
      const card = document.getElementById('shc-' + h.gi + '-' + h.si);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
        /* M1-40 命中板件高亮：黄色填充 + 闪烁几次，大板上小板多时也能一眼认出（4 秒后自动取消） */
        document.querySelectorAll('.sh-part-rect.np-hit').forEach(r => r.classList.remove('np-hit'));
        const hitRect = card.querySelector('.sh-part-rect[data-id="' + String(h.id).replace(/"/g, '') + '"]');
        if (hitRect) {
          hitRect.classList.add('np-hit');
          clearTimeout(hitRect._hitT);
          hitRect._hitT = setTimeout(function () { hitRect.classList.remove('np-hit'); }, 4000);
        }
      }
      sel = { gKey: h.gKey, sheetIdx: h.si, partId: h.id };
      renderPartPanel();
      toast('🔍 ' + (s.idx + 1) + '/' + s.hits.length + ' 「' + h.name + '」在「' + h.gKey + '」' + sheetNoStr(h.gKey, h.si));
    });
    /* M1-40 窗口尺寸变化：防抖后重渲染卡片，排版图随卡片宽度自适应（配合 viewBox 缩放） */
    let _rzT = null;
    window.addEventListener('resize', function () {
      if (_rzT) clearTimeout(_rzT);
      _rzT = setTimeout(function () { if (state.groups && state.groups.length) render(); }, 350);
    });
    $('npBtnGrain').onclick = function () {
      state.params.grainCluster = !state.params.grainCluster;
      updateGrainBtn();
      save();
      const hasResult = state.groups.some(g => (g.sheets || []).length);
      if (!hasResult) {
        toast(state.params.grainCluster ? '对纹排版已开启：导入/排版时生效' : '对纹排版已关闭');
      } else if (confirm(state.params.grainCluster
        ? '对纹排版已开启。\n\n是否立即重新排版全部？\n（重新排版会清除手动调整的结果，选「取消」则下次点「一键排版全部」时生效）'
        : '对纹排版已关闭。\n\n是否立即按普通排版重排全部？\n（重新排版会清除手动调整的结果，选「取消」则下次点「一键排版全部」时生效）')) {
        nestAll();
      }
    };
    // 对纹检查：列出全部对纹组板件的数量/位置/未排件
    $('npBtnGrainChk').onclick = renderGrainCheck;
    $('gcClose').onclick = function () { $('npGrainModal').className = 'np-modal'; };
    // M1-27 一键锁定全部对纹板件：锁「板件」而非整板——重排时锁定件原位不动，其它板件自由重排
    $('gcLockAll').onclick = function () {
      let total = 0, n = 0;
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh) {
          (sh.parts || []).forEach(function (p) {
            if (!(p.grainGroup || grainTagOf(p))) return;
            total++;
            if (!p.locked) { p.locked = true; n++; }
            p.ulock = true;   // M1-38 用户锁定标记：锯台序归一也不准移动锁定板件（用户 2026-12-14 定）
          });
        });
      });
      if (!total) { toast('当前排版里没有对纹板件'); return; }
      dirty = true; saveNow(); render();
      $('npGrainModal').className = 'np-modal';   // 锁完关掉弹窗，直接看排版图上的 🔒
      toast('已锁定全部 ' + total + ' 件对纹板件' + (n ? '（本次新锁 ' + n + ' 件）' : '（原本已全部锁定）') + '：重排时它们原位不动，其它板件自由重排');
    };
    /* M1-53g 一键解锁全部对纹板件（用户 2026-12-24）：对纹检查里配对补齐的解锁入口——
       一键排版后默认锁定的对纹件（ulock+locked 双标记）也一并清掉，重新排版能自由分配。 */
    $('gcUnlockAll').onclick = function () {
      let total = 0, n = 0;
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh) {
          (sh.parts || []).forEach(function (p) {
            if (!(p.grainGroup || grainTagOf(p))) return;
            total++;
            if (p.locked || p.ulock) { p.locked = false; delete p.ulock; n++; }
          });
        });
      });
      if (!total) { toast('当前排版里没有对纹板件'); return; }
      dirty = true; saveNow(); render();
      if (n) traceLock('unlock');   /* M1-73 对纹件解锁 → 回排版中并留痕 */
      $('npGrainModal').className = 'np-modal';
      toast('已解锁对纹板件 ' + total + ' 件' + (n ? '（本次清掉 ' + n + ' 件锁定标记）' : '（原本就没有锁定的）') + '：一键排版/锯台序归一会重新分配它们');
    };

    $('npBtnParams').onclick = function () {
      $('pKerf').value = state.params.kerf;
      $('pRem').value = state.params.minRemnant;
      $('pTrim').value = state.params.trim != null ? state.params.trim : 5;
      $('pRot').checked = state.params.rotatable;
      $('pGrainCluster').checked = !!state.params.grainCluster;
      $('pLockFill').checked = !!state.params.lockFill;
      $('pAvoid').checked = state.params.avoidMove !== false;   /* M1-53g：避让开关，默认开启 */
      $('pFillFull').checked = !!state.params.fillFull;   /* M1-73：满板优先跟随上次保存的设置（不再特殊默认关） */
      $('pGrainDir').value = state.params.sheetGrain === 'short' ? 'short' : 'long';
      $('pGroup').value = state.params.grouping;
      $('npParamModal').className = 'np-modal show';
    };
    $('pCancel').onclick = function () { $('npParamModal').className = 'np-modal'; };
    $('pOk').onclick = function () {
      state.params.kerf = Math.max(0, parseFloat($('pKerf').value) || 4.5);
      state.params.minRemnant = Math.max(0, parseFloat($('pRem').value) || 0);
      state.params.trim = Math.max(0, parseFloat($('pTrim').value) || 0);
      state.params.rotatable = $('pRot').checked;
      state.params.grainCluster = $('pGrainCluster').checked;
      state.params.lockFill = $('pLockFill').checked;
      state.params.avoidMove = $('pAvoid').checked;
      state.params.fillFull = $('pFillFull').checked;   /* M1-62：满板优先 */
      state.params.sheetGrain = $('pGrainDir').value === 'short' ? 'short' : 'long';
      rememberParams();   /* M1-73：整套参数存本机——以后新订单默认用这套（跨订单记忆） */
      updateGrainBtn();
      const newGrouping = $('pGroup').value;
      const regroup = newGrouping !== state.params.grouping && state.groups.length;
      state.params.grouping = newGrouping;
      $('npParamModal').className = 'np-modal';
      if (regroup) {
        const allParts = [];
        state.groups.forEach(g => allParts.push.apply(allParts, g.parts));
        state.groups = Importer.groupParts(allParts, newGrouping).map(function (gg) {
          const maxL = Math.max.apply(null, gg.parts.map(p => p.L));
          const maxW = Math.max.apply(null, gg.parts.map(p => p.W));
          return Object.assign(gg, {
            /* M1-49 规格库默认规格优先，无默认时用单块兜底大板（原行为） */
            boards: defaultBoardsFor(gg.key) || [{ L: Math.max(2440, maxL), W: Math.max(1220, maxW), label: Math.max(2440, maxL) + '×' + Math.max(1220, maxW), active: true }],
            sheets: [], unplaced: [], removed: [], movedOut: [], util: 0,
          });
        });
        state.openKey = state.groups[0] ? state.groups[0].key : null;
        toast('分组方式已更改，请重新排版');
      } else {
        toast('参数已保存，重新排版生效');
      }
      save(); nestAll();
    };
    $('npBtnExportExcel').onclick = function () {
      if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果'); return; }
      PrintView.exportExcel(state.groups, state.orderName);
    };
    $('npBtnPrintLayout').onclick = function () { $('npLayoutModal').className = 'np-modal show'; };
    $('lyCancel').onclick = function () { $('npLayoutModal').className = 'np-modal'; };
    $('lyOk').onclick = function () {
      const scope = $('lyScope').value;
      const nos = sheetNos();
      const sheets = [];
      state.groups.forEach(function (g) {
        if (scope === 'group' && g.key !== state.openKey) return;
        (g.sheets || []).forEach(function (sh, si) {
          // M1-38：手动序板在排版图标题上标注，车间据此在锯台手动调整切割顺序
          const mm = (sh.parts || []).length > 1 ? Nesting.sawOrderMismatch(sh, state.params.kerf) : 0;
          /* M1-53g：排版图页眉加纹向+对纹组（与卡片按钮同式「沿{板长/板宽}」，手动输入的
             对纹组标识一并印上，车间对照/采购核对用；与单机版逐字一致） */
          sheets.push({ label: '第' + nos.map[g.key + '|' + si] + '张/共' + nos.totals[nos.devOf[g.key + '|' + si]] + '张（本组第' + (si + 1) + '张）' + (mm ? ' ⚠手动序' : ''), specText: sh.L + '×' + sh.W + (g.thickness ? '×' + g.thickness : ''), util: sh.util, parts: sh.parts, remnants: sh.remnants, groupName: g.key, L: sh.L, W: sh.W, grainDir: grainDirFor(g, sh), grainText: '纹:沿' + ((sh.grainDir || state.params.sheetGrain || 'long') === 'short' ? sh.W : sh.L) + (sh.sheetTag ? '｜' + sh.sheetTag : '') });
        });
      });
      if (!sheets.length) { toast('没有可打印的排版图'); return; }
      $('npLayoutModal').className = 'np-modal';
      Labels.printHTML(PrintView.buildLayoutDoc(sheets, state.orderName));
    };
    $('npBtnPrintLabels').onclick = function () { $('npLabelModal').className = 'np-modal show'; };
    $('lbCancel').onclick = function () { $('npLabelModal').className = 'np-modal'; };
    let lbBusy = false;
    $('lbOk').onclick = function () {
      if (lbBusy) { toast('正在生成标签，请稍候…'); return; }
      const scope = $('lbScope').value;
      const scopeG = scope === 'group' ? state.openKey : null;
      const placedMap = {}, placedOwner = {};
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh) {
          sh.parts.forEach(function (p) { placedMap[p.pid] = p; placedOwner[p.pid] = g; });
        });
      });
      const jobs = [];
      const exclAll = excludedSet();
      /* M1-53f：「当前板件」范围=当前点击选中的那一件（面板选中的板件 id=清单行 id） */
      const selPid = scope === 'sel' ? (sel ? sel.partId : null) : null;
      if (scope === 'sel' && !selPid) { toast('请先点击排版图上要打印的板件，再选「当前板件」打印'); return; }
      state.groups.forEach(function (g) {
        const removed = new Set(g.removed || []);
        g.parts.forEach(function (row) {
          if (removed.has(row.id) || exclAll.has(row.id)) return;
          if (scope === 'sel' && row.id !== selPid) return;
          const placed = placedMap[row.id];
          if (scope === 'placed' && !placed) return;
          const og = placedOwner[row.id] || g;
          if (scope === 'group') {
            if (g.key !== scopeG && og.key !== scopeG) return;
          }
          jobs.push({ row: row, p: placed || { w: row.L, h: row.W }, g: og });
        });
      });
      if (!jobs.length) { toast('该范围内没有板件'); return; }
      $('npLabelModal').className = 'np-modal';
      lbBusy = true;
      const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
      const ctx = cv.getContext('2d');
      const gsMap = grainSeqMap();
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
              thickness: j.g.thickness || j.row.T || '',
              material: (j.g.thickness != null && j.g.thickness !== '' ? j.g.thickness + 'mm' + (j.g.material || '') : (j.row.material || '')),
              orderName: state.orderName,
              labelId: j.row.qrcode || j.row.barcode || '',
              grainSeq: gsMap[j.row.id] || '',
            });
            imgs.push('<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">');
          }
        } catch (err) { lbBusy = false; toast('标签生成失败：' + err.message, 1); return; }
        if (i < jobs.length) { toast('正在生成标签 ' + i + ' / ' + jobs.length + ' …'); setTimeout(next, 0); return; }
        lbBusy = false;
        Labels.printHTML(Labels.buildImgDoc(imgs));
        toast('已发送 ' + imgs.length + ' 张标签到打印（与 SAW 包标签同版式）');
      })();
    };

    // 导出豪德 SAW 包：本机下载 + 自动归档到订单（云端存档 + exports 表）
    $('npBtnSaw').onclick = function () {
      if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果'); return; }
      /* M1-110 已开料提醒：防止师傅忘点完成导致同一份料重复开——给出醒目反悔机会 */
      const ci = cutLockedInfo();
      if (ci.length && !confirm('⚠ 本单已开料（' + ci.join('、') + '）。\n重新导出 SAW 交给锯台可能造成同一批料重复开料。\n确认要继续导出吗？（若只是补打/重导同一份排版可继续）')) return;
      if (typeof JSZip === 'undefined') { toast('缺少打包组件'); return; }
      const batch = (state.orderName || order.order_no || '批次').slice(0, 40);
      const opts = { batchName: batch, kerf: state.params.kerf, trim: state.params.trim, fileName: batch + '.SAW' };
      /* M1-39 按设备过滤：SAW 只导出「电子锯」大板（雕刻机板点「导出雕刻机清单」） */
      const exportGroups = state.groups
        .map(g => Object.assign({}, g, { sheets: (g.sheets || []).filter(sh => sheetDev(g, sh) === 'saw') }))
        .filter(g => (g.sheets || []).length);
      const cncExcluded = state.groups.reduce((n, g) => n + (g.sheets || []).filter(sh => sheetDev(g, sh) !== 'saw').length, 0);
      if (!exportGroups.length) { toast('没有「电子锯」大板可导出 — 点大板卡片的「设备」按钮调整归属，或用「导出雕刻机清单」', 1); return; }
      /* M1-31/M1-38 导出自检：行带还原超出修边后可用区，或板件压修边线的板 */
      const badSheets = SawExport.validateSheets(exportGroups, opts);
      if (badSheets.length) {
        const tr = Math.max(0, Math.min(200, +state.params.trim || 0));
        /* 全局编号（与界面「第X张/共N张」一致——b.si 是组内序号，直接显示会跟界面对不上） */
        let gtotal = 0; const gno = {};
        exportGroups.forEach(function (gg) { (gg.sheets || []).forEach(function (s2, i2) { gtotal++; gno[gg.key + '|' + i2] = gtotal; }); });
        const detail = badSheets.slice(0, 6).map(b =>
          '「' + b.gKey + '」第' + (gno[b.gKey + '|' + b.si] || (b.si + 1)) + '张/共' + gtotal + '张（本组第' + (b.si + 1) + '张）：' +
          (b.trimParts && b.trimParts.length
            ? '板件压修边线（' + b.trimParts.join('、') + (b.trimN > 4 ? ' 等' + b.trimN + '件' : '') + '）——请把板件移回修边线内再导出'
            : '还原总高 ' + b.colTotal + ' > 可用 ' + b.usableW)).join('\n');
        const more = badSheets.length > 6 ? '\n…等共 ' + badSheets.length + ' 张' : '';
        if (!confirm('⚠ 检测到 ' + badSheets.length + ' 张板的排版占用了修边区（修边 ' + tr + 'mm），这些板导入电子锯后排版图会显示为空！\n\n' + detail + more +
          '\n\n原因：当前排版是修边功能上线前生成的（或修边值改过），排版用了整板尺寸。\n建议：点「取消」→ 点「一键排版全部」重新排版 → 再导出。\n\n仍要继续导出吗？')) return;
      }
      /* M1-38 手动序提醒：行带序与锯台自动排序不一致的板，车间需按排版图在锯台手动调整 */
      const manualList = [];
      exportGroups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh, si) {
          if ((sh.parts || []).length > 1 && Nesting.sawOrderMismatch(sh, state.params.kerf)) {
            manualList.push('「' + g.key + '」' + sheetNoStr(g.key, si));
          }
        });
      });
      if (manualList.length) {
        const detail = manualList.slice(0, 6).join('、') + (manualList.length > 6 ? ' 等 ' + manualList.length + ' 张' : '');
        if (!confirm('⚠ 检测到 ' + manualList.length + ' 张板为「手动序」（行带顺序与电子锯自动切割顺序不一致）\n\n' + detail +
          '\n\n这些板已标「⚠手动序」：电子锯会按"深度最大垫底/长度降序/同长高度降序"自动重排行带内顺序，\n开料时请车间按排版图在锯台上手动调整切割顺序（对纹板尤其注意）。\n\n仍要继续导出吗？')) return;
      }
      toast('正在生成 SAW 与标签图片…' + (cncExcluded ? '（已排除 ' + cncExcluded + ' 张雕刻机板）' : ''));
      const gsMap = grainSeqMap(exportGroups);
      SawExport.buildZip(exportGroups, opts, function (p, src, ctx, W, H) {
        const g = exportGroups.find(x => (x.sheets || []).some(sh => sh.parts.some(pp => pp.id === p.id)));
        LabelJpg.renderLabel(p, src, ctx, W, H, {
          thickness: g ? g.thickness : (src.T || ''),
          material: g ? (g.thickness + 'mm' + (g.material || '')) : (src.material || ''),
          orderName: state.orderName,
          labelId: src.qrcode || src.barcode || '',
          grainSeq: gsMap[src.id] || '',
        });
      }, function (blob) {
        if (!(blob instanceof Blob)) { toast('生成失败：' + (blob && blob.message || blob), 1); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = batch + '_SAW包.zip';
        a.click();
        toast('SAW包已生成并开始下载，正在归档到订单…');
        uploadArchive(blob, batch + '_SAW包.zip', 'saw').then(() => {
          /* M1-73：SAW 可反复导出（车间核对库存后重导），只记版本留痕，不再改订单状态 */
          traceLock('saw');
          settleRemnants().catch(() => {});
        });
      });
    };

    /* M1-39 导出雕刻机清单：「雕刻机」大板上的板件 → cnc-csv 原格式（行数据与导入时的原始表逐字节一致）。
       数据源=订单文件库里清单转换生成的 cnc-csv（兜底 csv-src），按「板件名称」匹配取原始行，编码原样保留。 */
    $('npBtnCncCsv').onclick = async function () {
      if (!orderId) { toast('请在系统端使用（需要订单附件里的原始表）', 1); return; }
      const cncParts = [];
      const seen = {};
      state.groups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh) {
          if (sheetDev(g, sh) !== 'cnc') return;
          (sh.parts || []).forEach(function (p) { if (!seen[p.pid]) { seen[p.pid] = 1; cncParts.push(p); } });
        });
      });
      if (!cncParts.length) { toast('没有「雕刻机」大板 — 先在大板卡片上用「设备」按钮标好归属', 1); return; }
      toast('正在生成雕刻机清单（' + cncParts.length + ' 件）…');
      try {
        const d = await api('/api/orders/' + orderId);
        /* M1-41 修复（2026-12-15 实测 261214-230：项目板件名=短名，原始表/CSV 板件名称=长名
           → 按名匹配全部落空 → 只导出表头 249B 还归档了空文件）：
           ① 数据源优先 csv-src 原始表（全行都在，与去向分配无关）；缺失再退非归档 cnc-csv；
           ② 匹配钥匙=「板件条码」（pid 内数字条码，与去向回写同钥匙），无条码件按名称兜底；
           ③ 全部落空直接报错，不产出/归档空清单。 */
        const fl = (d.files || []).slice().sort((a, b) => (a.id || 0) - (b.id || 0));
        const f = fl.filter(x => x.kind === 'csv-src').pop()
          || fl.filter(x => x.kind === 'cnc-csv' && !/_雕刻机清单\.csv$/.test(x.orig_name || '')).pop();
        if (!f) { toast('订单里没有原始表 — 请先在「清单转换」完成分流并导入排版', 1); return; }
        const r = await fetch('/api/files/' + f.id);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = new Uint8Array(await r.arrayBuffer());
        // 行切分（按字节区间视图，保留原编码）：CRLF/LF/CR
        // M1-41 修复：原来把行切成普通 Array 再喂 TextDecoder（只接受 TypedArray/ArrayBuffer）→ 导出必报错
        const lineBytes = [];   // 每行 = buf 的 Uint8Array 视图
        let lineStart = 0;
        for (let i = 0; i < buf.length; i++) {
          if (buf[i] === 10) {
            const end = (i > lineStart && buf[i - 1] === 13) ? i - 1 : i;
            lineBytes.push(buf.subarray(lineStart, end));
            lineStart = i + 1;
          }
        }
        lineBytes.push(buf.subarray(lineStart, buf.length));
        while (lineBytes.length && !lineBytes[lineBytes.length - 1].length) lineBytes.pop();
        if (!lineBytes.length) { toast('原始表为空', 1); return; }
        // 编码探测：BOM → utf-8；否则 utf-8 严格解码失败 → gbk
        let dec = 'utf-8';
        if (!(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF)) {
          try { new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, 2000)); dec = 'utf-8'; }
          catch (e) { dec = 'gbk'; }
        }
        const td = new TextDecoder(dec);
        // CSV 行解析（处理引号内逗号/引号转义）
        function splitCsvLine(s) {
          const out = []; let cur = '', q = false;
          for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
            else if (c === '"') q = true;
            else if (c === ',') { out.push(cur); cur = ''; }
            else cur += c;
          }
          out.push(cur);
          return out;
        }
        const header = splitCsvLine(td.decode(lineBytes[0]));
        const iName = header.indexOf('板件名称');
        if (iName < 0) { toast('原始表格式不对（缺「板件名称」列）', 1); return; }
        const iBc = header.indexOf('板件条码');
        const bcMap = new Map(), nameMap = new Map();   // 条码 → [行号...] / 板件名称 → [行号...]
        for (let i = 1; i < lineBytes.length; i++) {
          const fields = splitCsvLine(td.decode(lineBytes[i]));
          if (iBc >= 0) {
            const bc = (fields[iBc] || '').trim();
            if (bc) { if (!bcMap.has(bc)) bcMap.set(bc, []); bcMap.get(bc).push(i); }
          }
          const nm = (fields[iName] || '').trim();
          if (!nm) continue;
          if (!nameMap.has(nm)) nameMap.set(nm, []);
          nameMap.get(nm).push(i);
        }
        // 匹配输出（保持原始行顺序=板号顺序）；每行挂对应板件，用于短名替换
        const outRows = [{ li: 0, part: null }];
        const miss = [];
        cncParts.forEach(function (p) {
          const bc = String(p.pid || '').split('_')[1];
          let arr = (bc && iBc >= 0) ? bcMap.get(bc) : null;
          if (!arr || !arr.length) arr = nameMap.get(String(p.name || '').trim());
          if (arr && arr.length) outRows.push({ li: arr.shift(), part: p });
          else miss.push(p.name);
        });
        if (miss.length >= cncParts.length) {
          toast('导出失败：「' + (f.orig_name || '') + '」按条码/名称都匹配不到板件（' + cncParts.length + ' 件全落空），不产出空清单', 1);
          return;
        }
        /* 短名输出（用户 2026-12-15 定）：输出行的板件名称用排版图短名（项目件名）。
           名字有变的行解码改字段后重序列化（含引号/逗号字段自动转义），未变的行保留原字节。 */
        function csvJoin(fields) {
          return fields.map(function (v) {
            const s = String(v == null ? '' : v);
            return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          }).join(',');
        }
        const crlf = [13, 10];
        let renamed = 0;
        const chunks = outRows.map(function (r) {
          const lb = lineBytes[r.li];
          if (!r.part) return lb;
          const fields = splitCsvLine(td.decode(lb));
          if ((fields[iName] || '').trim() === String(r.part.name || '').trim()) return lb;
          fields[iName] = r.part.name;
          renamed++;
          /* M1-45 体检修复（用户 2026-12-17 确认「导出的应该和导入的保持一致」）：改名行按【源文件探测编码】再编码——
             源是 utf-8 就回 utf-8（TextEncoder），源是 gbk 才用 __gbkEncode（返回 Array，必须包 Uint8Array，M1-23 坑）。
             旧行为固定 GBK 再编码：utf-8 源会混编码（未改名行保 utf-8 原字节 + 改名行变 GBK），下游必有一半乱码。 */
          const joined = csvJoin(fields);
          return dec === 'utf-8' ? new TextEncoder().encode(joined)
            : new Uint8Array(window.__gbkEncode ? window.__gbkEncode(joined) : new TextEncoder().encode(joined));
        });
        const total = chunks.reduce((s, c) => s + c.length, 0) + crlf.length * chunks.length;
        const blob = new Uint8Array(total);
        let w = 0;
        chunks.forEach(function (c) {
          blob.set(c, w); w += c.length;
          blob.set(crlf, w); w += crlf.length;
        });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
        a.download = (order.order_no || '订单') + '_雕刻机清单.csv';
        a.click();
        toast('✅ 雕刻机清单已导出：' + (outRows.length - 1) + ' 行（匹配 ' + cncParts.length + ' 件板件' +
          (renamed ? '，板件名称已用排版图短名' : '') +
          (miss.length ? '；⚠ ' + miss.length + ' 件未匹配到原始行：' + miss.slice(0, 3).join('、') + (miss.length > 3 ? '…' : '') : '') + '）');
        uploadArchive(new Blob([blob], { type: 'text/csv' }), (order.order_no || '订单') + '_雕刻机清单.csv', 'cnc-csv').catch(() => {});
      } catch (e) { toast('导出失败：' + e.message, 1); }
    };

    $('npBtnSave').onclick = function () { dirty = true; saveNow(); };
    /* M1-53 数据完整性校验：拉最新标准清单 → 只读对账 → 结果弹窗（绝不改数据） */
    /* M1-53d 增强（用户 2026-12-24）：①无论有无问题都显示「校验了哪些内容」五项清单+结果
       ②有问题时提供「下载问题板件清单」（问题条码对应的原始清单行+问题说明列，幽灵件用排版数据补行）
       ③整体 try/catch——此前 checkProject 渲染段无保护，任何异常=toast 后静默无反应（verify.js UMD
         挂载名不一致正是这样漏到线上的：页面裸引用 Integrity，UMD 挂的是 IntegrityLib.Integrity） */
    $('npBtnVerify').onclick = async function () {
      toast('正在校验数据完整性…');
      try {
        let aoa = null;
        try {
          const d = await api('/api/orders/' + orderId);
          const cf = (d.files || []).filter(f => f.kind === 'checklist').sort((a, b) => b.id - a.id)[0];
          if (cf) {
            const buf = new Uint8Array(await (await fetch('/api/files/' + cf.id)).arrayBuffer());
            const wb = XLSX.read(buf, { type: 'array' });
            aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
          }
        } catch (e) { toast('读取标准清单失败：' + e.message + '（只校验系统内部）', 1); }
        const r = Integrity.checkProject(state, aoa);
        const s = r.summary;
        /* 五项校验清单：每项=本次校验内容+结果（不管有没有问题都显示） */
        const nOf = re => r.issues.filter(i => re.test(i.what)).length;
        const items = [
          ['条码唯一（同一板件不重复落位）', '条码重复落位|板上件无条码', s.sheetPartN + ' 个落位'],
          ['板件守恒（清单行=板上+未排+待排+排除）', '板件双重落位|清单板件丢失', '清单 ' + s.checklistN + ' 件 / 落位 ' + s.sheetPartN + ' 件'],
          ['幽灵件（板上没有清单行的件）', '幽灵件（清单无此条码）', '逐件对清单条码'],
          ['清单行无丢失（清单每行都能找到件）', '清单板件丢失', '清单 ' + s.checklistN + ' 行'],
          ['去向一致（清单「开料去向」=实际排版产线）', '清单去向与实际排版不一致|未做清单对账', aoa ? '对照最新标准清单' : '未对清单（附件缺失）'],
        ];
        const chkRows = items.map(it => {
          const n = nOf(new RegExp(it[1]));
          const mark = n ? '<span style="color:#d4380d;font-weight:bold">❌ ' + n + ' 个问题</span>' : '<span style="color:#389e0d;font-weight:bold">✓ 通过</span>';
          return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed #eee;font-size:13.5px"><span>' + esc(it[0]) + ' <span class="hint" style="font-size:11.5px">（' + esc(it[2]) + '）</span></span>' + mark + '</div>';
        }).join('');
        const rows = r.issues.map(i => '<tr><td style="color:' + (i.sev === 'error' ? '#d4380d' : '#d48806') + ';font-weight:bold;white-space:nowrap">' +
          (i.sev === 'error' ? '🔴 错误' : '🟡 提醒') + '</td><td style="font-weight:bold;white-space:nowrap">' + esc(i.what) + '</td><td style="font-size:12.5px">' + esc(i.detail) + '</td></tr>').join('');
        /* 问题条码 → 下载问题板件原始清单行（幽灵件清单无行，用排版数据补行并标注） */
        const badBcs = {};
        r.issues.forEach(i => { if (i.bc) (badBcs[i.bc] = badBcs[i.bc] || []).push((i.sev === 'error' ? '[错误]' : '[提醒]') + i.what + '：' + i.detail); });
        const dlg = document.createElement('div');
        dlg.className = 'modal-mask';
        dlg.innerHTML = '<div class="modal" style="min-width:720px;max-width:94vw;max-height:86vh;overflow:auto">' +
          '<h3 style="color:' + (r.ok && !s.warnN ? '#389e0d' : '#d4380d') + '">' + (r.ok && !s.warnN ? '✅ 数据校验通过' : (r.ok ? '⚠ 有提醒（无硬错误）' : '❌ 数据校验发现 ' + s.errN + ' 个错误')) + '</h3>' +
          '<div style="display:flex;gap:18px;font-size:14px;margin:8px 0 12px;flex-wrap:wrap">' +
          '<span>清单板件 <b>' + s.checklistN + '</b> 件</span><span>排版落位 <b>' + s.sheetPartN + '</b> 件</span>' +
          '<span>大板 <b>' + s.groups + '</b> 张</span><span>错误 <b style="color:' + (s.errN ? '#d4380d' : '#389e0d') + '">' + s.errN + '</b></span><span>提醒 <b style="color:' + (s.warnN ? '#d48806' : '#999') + '">' + s.warnN + '</b></span></div>' +
          '<div style="margin:6px 0 10px"><b style="font-size:13.5px">本次校验内容：</b>' + chkRows + '</div>' +
          (r.issues.length ? '<table class="tbl" style="width:100%"><thead><tr><th>级别</th><th>问题</th><th>明细</th></tr></thead><tbody>' + rows + '</tbody></table>' : '') +
          (s.warnN && !s.errN ? '<p class="hint" style="margin-top:8px">🟡 提醒多为「改判后清单未回写」——点顶部黄条「立即回写」后再校验即可消除。</p>' : '') +
          '<div style="text-align:right;margin-top:14px;display:flex;gap:8px;justify-content:flex-end">' +
          (Object.keys(badBcs).length ? '<button class="np-btn" id="verifyDownload">⬇ 下载问题板件清单（' + Object.keys(badBcs).length + ' 件）</button>' : '') +
          '<button class="btn" id="verifyClose">关闭</button></div></div>';
        document.body.appendChild(dlg);
        dlg.querySelector('#verifyClose').onclick = () => dlg.remove();
        const dlBtn = dlg.querySelector('#verifyDownload');
        if (dlBtn) dlBtn.onclick = function () {
          /* 表头+问题行（标准清单原始行+「校验问题」列）；幽灵件补排版数据行 */
          const iBc = aoa ? aoa[0].findIndex(h => String(h).indexOf('条码') >= 0) : -1;
          const head = aoa ? aoa[0].slice() : ['数字条码', '板件名称', '尺寸'];
          const out = [head.concat(['校验问题'])];
          const used = {};
          if (aoa && iBc >= 0) {
            for (let ri = 1; ri < aoa.length; ri++) {
              const row = aoa[ri] || [];
              const bc = String(row[iBc] == null ? '' : row[iBc]).trim();
              if (bc && badBcs[bc]) { out.push(row.concat(['【' + badBcs[bc].join('；') + '】'])); used[bc] = 1; }
            }
          }
          Object.keys(badBcs).forEach(bc => {
            if (used[bc]) return;   // 清单有行的已加
            /* 幽灵件：清单无行——从排版取件信息造行 */
            let name = '', size = '', where = '';
            state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => {
              if (String(p.pid || '').split('_')[1] === bc && !name) { name = p.name || ''; size = (p.L || '') + '×' + (p.W || ''); where = g.key; }
            })));
            out.push([bc, name || '（未知板件）', size, '【' + badBcs[bc].join('；') + '】' + (where ? '；位于 ' + where : '')]);
          });
          const ws = XLSX.utils.aoa_to_sheet(out);
          const wbOut = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wbOut, ws, '问题板件');
          const xlsxOut = XLSX.write(wbOut, { type: 'array', bookType: 'xlsx' });
          const blob = new Blob([xlsxOut], { type: 'application/octet-stream' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = (state.orderName || '订单') + '_校验问题板件_' + new Date().toISOString().slice(0, 10) + '.xlsx';
          a.click();
          URL.revokeObjectURL(a.href);
          toast('问题板件清单已下载：' + (out.length - 1) + ' 行（含原始清单数据+问题说明）');
        };
        dlg.onclick = e => { if (e.target === dlg) dlg.remove(); };
      } catch (e) {
        toast('数据校验失败：' + e.message + ' —— 请截图此提示联系排查', 1);
      }
    };

    /* M1-40 第二批：恢复布局快照（恢复前当前状态也自动存一帧，可再退回来） */
    $('npBtnSnap').onclick = function () {
      const snaps = state.snapshots || [];
      if (!snaps.length) { toast('还没有布局快照 —— 「排版/一键排版全部/重排本板/锯台序归一」等重排动作前会自动存一帧', 1); return; }
      let html = '<div class="np-snapdlg" id="npSnapDlg" style="position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:9999;display:flex;align-items:center;justify-content:center">' +
        '<div class="card" style="width:520px;max-height:70vh;overflow:auto"><h3>⟲ 恢复布局快照</h3>' +
        '<p class="hint" style="margin:0 0 8px">快照=重排动作前的完整布局（随项目存云端）。恢复前当前布局也会自动存一帧，恢复错了还能退回来。手动调整、未排清单、去向分组都会一起回到快照当时的状态。</p>';
      snaps.forEach(function (s, i) {
        html += '<div class="row" style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #eee">' +
          '<div style="flex:1"><b>' + esc(s.label) + '</b><br><span class="hint" style="margin:0">' + esc(s.t) + ' · ' +
          (s.groups || []).reduce((n, g) => n + (g.sheets || []).length, 0) + ' 张板</span></div>' +
          '<button class="np-btn sm" data-snap-i="' + i + '">恢复到这一帧</button></div>';
      });
      html += '<div style="margin-top:10px;text-align:right"><button class="np-btn" id="npSnapClose">关闭</button></div></div></div>';
      const dlg = document.createElement('div');
      dlg.innerHTML = html;
      document.body.appendChild(dlg);
      dlg.querySelector('#npSnapClose').onclick = function () { dlg.remove(); };
      dlg.addEventListener('click', function (e) {
        if (e.target === dlg) { dlg.remove(); return; }
        const b = e.target.closest('button[data-snap-i]');
        if (!b) return;
        const snap = snaps[+b.getAttribute('data-snap-i')];
        if (!snap) return;
        if (!confirm('确定恢复到「' + snap.label + '」（' + snap.t + '）？\n\n当前布局会先自动存一帧快照，恢复错了可再退回。')) return;
        pushSnapshot('恢复布局前（保护现场）');
        state.groups = JSON.parse(JSON.stringify(snap.groups));
        migrateLedger();   /* M1-45：快照可能是旧台账格式 → 恢复后迁移成清单行搬家 */
        state.openKey = null; sel = null;
        save(); render();
        dlg.remove();
        toast('已恢复到「' + snap.label + '」（' + snap.t + '）的布局 — 当前状态也已存为快照');
      });
    };

    // 打开项目文件：兼容单机版导出的 json（应急/迁移）
    $('npBtnOpen').onclick = function () { $('npProjInput').click(); };
    $('npProjInput').onchange = function (e) {
      const f = e.target.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = function (ev) {
        try {
          const s = JSON.parse(ev.target.result);
          if (!s.groups) throw new Error('文件格式不对');
          Object.assign(state, s);
          Importer.sortGroups(state.groups);   // M1-34 项目文件也按新材质优先级重排
          state.params = Object.assign(loadSavedParams(), state.params || {});   /* M1-73：基底=本机记忆 */
          if (!state.orderName) state.orderName = order.order_no;
          migrateLedger();   /* M1-45：项目文件可能是旧台账格式 */
          save(); render(); toast('项目已打开（来自文件），将保存为云端新版本');
        } catch (err) { toast('打开失败：' + err.message, 1); }
      };
      r.readAsText(f);
      e.target.value = '';
    };

    // 一键下载全部（同单机版）+ PDF/ZIP 归档
    let dlRunning = false;
    function dlFmt(s) { s = Math.round(s); return s >= 60 ? Math.floor(s / 60) + '分' + (s % 60) + '秒' : s + '秒'; }
    $('npBtnDownloadAll').onclick = async function () {
      if (dlRunning) { toast('正在生成中，请稍候…'); return; }
      if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果，请先排版'); return; }
      if (typeof JSZip === 'undefined' || typeof PdfGen === 'undefined') { toast('缺少打包组件'); return; }
      const batch = (state.orderName || order.order_no || '订单').slice(0, 40);
      const t0 = Date.now();
      dlRunning = true;
      $('npBtnDownloadAll').disabled = true;
      $('npDlModal').className = 'np-modal show';
      $('dlErr').style.display = 'none';
      $('dlFoot').style.display = 'none';
      function setOverall(pct, stageText) {
        pct = Math.max(0, Math.min(100, pct));
        $('dlFill').style.width = pct.toFixed(1) + '%';
        $('dlPct').textContent = Math.round(pct) + '%';
        if (stageText != null) $('dlStage').textContent = stageText;
        const el = (Date.now() - t0) / 1000;
        let txt = '已用 ' + dlFmt(el);
        if (pct >= 4 && pct < 100) txt += '　预计还需 ' + dlFmt(el / pct * (100 - pct));
        $('dlEta').textContent = txt;
      }
      function fail(err) {
        dlRunning = false;
        $('npBtnDownloadAll').disabled = false;
        $('dlErr').textContent = '生成失败：' + (err && err.message ? err.message : err);
        $('dlErr').style.display = 'block';
        $('dlFoot').style.display = 'flex';
      }
      $('dlClose').onclick = function () { $('npDlModal').className = 'np-modal'; };
      try {
        setOverall(2, '准备排版数据…');
        /* M1-39 按设备过滤：一键下载包=给锯台开工的整套资料，只含「电子锯」大板 */
        const exportGroups = state.groups
          .map(g => Object.assign({}, g, { sheets: (g.sheets || []).filter(sh => sheetDev(g, sh) === 'saw') }))
          .filter(g => (g.sheets || []).length);
        if (!exportGroups.length) throw new Error('没有「电子锯」大板可导出');
        const nosPdf = sheetNos();
        const sheets = [];
        exportGroups.forEach(function (g) {
          (g.sheets || []).forEach(function (sh, si) {
            // M1-38：手动序板在 PDF 排版图标题上标注
            const mm = (sh.parts || []).length > 1 ? Nesting.sawOrderMismatch(sh, state.params.kerf) : 0;
            sheets.push({ label: '第' + nosPdf.map[g.key + '|' + si] + '张/共' + nosPdf.totals.saw + '张（本组第' + (si + 1) + '张）' + (mm ? ' ⚠手动序' : ''), specText: sh.L + '×' + sh.W + (g.thickness ? '×' + g.thickness : ''), util: sh.util, parts: sh.parts, remnants: sh.remnants, groupName: g.key, L: sh.L, W: sh.W, grainDir: grainDirFor(g, sh) });
          });
        });
        setOverall(4, '生成锯切清单 Excel…');
        let xlsxData;
        /* M1-45：锯切清单覆盖双产线全部大板（汇总有产线列区分，采购按全部用板算），SAW/标签仍只含电子锯 */
        const allBoards = state.groups.filter(g => (g.sheets || []).length);
        try { xlsxData = XLSX.write(PrintView.buildWorkbook(allBoards, state.orderName), { bookType: 'xlsx', type: 'array' }); }
        catch (e) { throw new Error('锯切清单 Excel 生成失败：' + e.message); }
        const jsonData = JSON.stringify(state);
        setOverall(5, '生成排版图 PDF…');
        const pdfBlob = await PdfGen.buildLayoutPdf(sheets, state.orderName, function (sh) {
          return PrintView.sheetSvg(sh, sh.L > 2600 ? 0.155 : 0.175, true, sh.grainDir);   /* M1-75 纹路箭头 */
        }, function (d, t) {
          setOverall(5 + 40 * d / t, '生成排版图 PDF：第 ' + d + ' / ' + t + ' 页');
        });
        setOverall(45, '组装 SAW 与标签图片…');
        const zip = new JSZip();
        zip.file(batch + '_锯切清单.xlsx', xlsxData);
        zip.file(batch + '_排版图.pdf', pdfBlob);
        zip.file(batch + '_项目.json', jsonData);
        const opts = { batchName: batch, kerf: state.params.kerf, trim: state.params.trim, fileName: batch + '.SAW', zip: zip };
        /* M1-31 导出自检（一键下载全部同样把关） */
        const badSheets = SawExport.validateSheets(exportGroups, opts);
        if (badSheets.length) {
          const tr = Math.max(0, Math.min(200, +state.params.trim || 0));
          if (!confirm('⚠ 检测到 ' + badSheets.length + ' 张板的排版占用了修边区（修边 ' + tr + 'mm），这些板导入电子锯后排版图会显示为空！\n\n' +
            '建议：点「取消」→ 先「一键排版全部」重新排版，再一键下载。\n\n仍要继续导出吗？')) return;
        }
        opts.onProgress = function (d, t, kind) {
          if (kind === 'labels') setOverall(45 + 50 * d / t, '生成标签图片：' + d + ' / ' + t + ' 张');
          else if (kind === 'zip') setOverall(95 + 5 * d / t, '正在压缩打包 zip…');
        };
        const zipBlob = await new Promise(function (resolve, reject) {
          const gsMap = grainSeqMap(exportGroups);
          SawExport.buildZip(exportGroups, opts, function (p, src, ctx, W, H) {
            const g = exportGroups.find(x => (x.sheets || []).some(sh => sh.parts.some(pp => pp.id === p.id)));
            LabelJpg.renderLabel(p, src, ctx, W, H, {
              thickness: g ? g.thickness : (src.T || ''),
              material: g ? (g.thickness + 'mm' + (g.material || '')) : (src.material || ''),
              orderName: state.orderName,
              labelId: src.qrcode || src.barcode || '',
              grainSeq: gsMap[src.id] || '',
            });
          }, function (blob) {
            if (blob instanceof Blob) resolve(blob);
            else reject(new Error(blob && blob.message ? blob.message : String(blob)));
          });
        });
        setOverall(100, '✅ 生成完成，已开始下载');
        $('dlFoot').style.display = 'flex';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(zipBlob);
        a.download = batch + '_一键下载.zip';
        a.click();
        toast('已生成：解压后一个文件夹包含 SAW+labels+锯切清单+排版图PDF+项目文件；正在归档到订单…');
        // 归档：PDF 单独存档（kind=pdf），完整 zip 存档（kind=zip）
        uploadArchive(pdfBlob, batch + '_排版图.pdf', 'pdf');
        uploadArchive(zipBlob, batch + '_一键下载.zip', 'zip');
      } catch (e) {
        fail(e);
      } finally {
        dlRunning = false;
        $('npBtnDownloadAll').disabled = false;
      }
    };
  }
  /** 对纹检查：每组板件的数量、位置、组内序号；未编号对纹件单独列出；未排版件（漏件风险）告警 */
  function renderGrainCheck() {
    buildSrcIndex();  // 引擎落位件不带 data，原始备注靠索引兜底
    const nos = sheetNos();
    const seq = grainSeqMap();
    const groups = {};  // 组名 -> [{gKey, si, sheetNo, name, pid, x, y, seq, placed, reason}]
    const NOGROUP = '未编号对纹件';
    state.groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh, si) {
        (sh.parts || []).forEach(function (p) {
          const tag = grainTagOf(p);
          if (!tag) return;
          const gg = p.grainGroup ? String(p.grainGroup) : NOGROUP;
          (groups[gg] = groups[gg] || []).push({
            gKey: g.key, si: si, sheetNo: nos.map[g.key + '|' + si],
            name: p.name, pid: p.pid, x: p.x, y: p.y,
            seq: seq[p.pid] || '', placed: true,
          });
        });
      });
      (g.unplaced || []).forEach(function (u) {
        const it = u.item || {};
        const tag = (it.grainGroup || '') || (/对纹/.test(String((it.data && it.data.note) || it.note || it.name || '')) ? '对纹' : '');
        if (!tag) return;
        const gg = it.grainGroup ? String(it.grainGroup) : NOGROUP;
        const pid = it.pid || it.id;
        (groups[gg] = groups[gg] || []).push({
          gKey: g.key, si: null, sheetNo: null,
          name: it.name || pid, pid: pid,
          seq: seq[pid] || '', placed: false, reason: u.reason || '未排版',
        });
      });
    });
    const keys = Object.keys(groups).sort(function (a, b) {
      if (a === NOGROUP) return 1;
      if (b === NOGROUP) return -1;
      const na = parseInt((a.match(/(\d+)/) || [0, 0])[1], 10) || 0;
      const nb = parseInt((b.match(/(\d+)/) || [0, 0])[1], 10) || 0;
      return na - nb || a.localeCompare(b);
    });
    let html = '';
    if (!keys.length) {
      html = '<p style="color:#6b7a8d;padding:10px 0">当前排版里没有对纹板件。<br><span class="hint">板件备注含「对纹N」（如「对纹1」「单面开榫槽对纹2」）才会生成对纹组。</span></p>';
    } else {
      keys.forEach(function (gg) {
        const items = groups[gg].slice().sort(function (a, b) {
          return (a.sheetNo || 9e9) - (b.sheetNo || 9e9) || (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0);
        });
        const placedItems = items.filter(i => i.placed);
        const sheetsSet = new Set(placedItems.map(i => i.sheetNo));
        const missing = items.filter(i => !i.placed);
        const isNogroup = gg === NOGROUP;
        let badges = '<span class="tag blue">共 ' + items.length + ' 件</span>';
        if (isNogroup) {
          badges += ' <span style="color:#e65100">⚠ 备注含「对纹」但没写分组编号，引擎未自动打包 — 请人工调整排版</span>';
        } else if (sheetsSet.size > 1) {
          badges += ' <span style="color:#e65100">⚠ 分散在 ' + sheetsSet.size + ' 张板，请核对纹向是否连续</span>';
        } else if (sheetsSet.size === 1) {
          badges += ' <span style="color:#1a9e5c">✓ 同在第 ' + placedItems[0].sheetNo + ' 张板</span>';
        }
        if (missing.length) badges += ' <span style="color:#d4380d"><b>⛔ ' + missing.length + ' 件未排版（会漏件！）</b></span>';
        const title = isNogroup ? NOGROUP : '对纹组「' + esc(gg) + '」';
        html += '<div style="border:1px solid #d9dfe6;border-radius:6px;padding:8px 10px;margin:8px 0">' +
          '<div style="font-weight:bold;margin-bottom:6px">' + title + '　' + badges + '</div>' +
          '<table class="tbl" style="font-size:12px"><thead><tr><th>位置</th><th>组内序号</th><th>板件</th><th>坐标 (mm)</th><th></th></tr></thead><tbody>' +
          items.map(function (it) {
            const pos = it.placed
              ? '第 ' + it.sheetNo + ' 张 / 共 ' + (nos.totals[nos.devOf[it.gKey + '|' + it.si]] || nos.total) + ' 张'
              : '<span style="color:#d4380d">未排版' + (it.reason ? ' — ' + esc(it.reason) : '') + '</span>';
            const sq = it.seq ? '对' + it.seq : '—';
            const jump = it.placed
              ? '<a class="lnk" data-act="gcJump" data-gg="' + esc(gg) + '" data-gkey="' + esc(it.gKey) + '" data-si="' + it.si + '" data-pid="' + esc(it.pid) + '">跳转查看</a>'
              : '';
            return '<tr><td>' + pos + '</td><td class="mono">' + sq + '</td><td>' + esc(it.name) + '</td>' +
              '<td class="mono">' + (it.placed ? ('X:' + it.x + ' Y:' + it.y) : '—') + '</td><td>' + jump + '</td></tr>';
          }).join('') +
          '</tbody></table></div>';
      });
      html += '<p class="hint">检查要点：① 每组板件是否齐全（对照清单数量）；② 同组是否在同一张板相邻排列（分散提示不代表一定错，组大件多时会分板）；③ 未排版件必须处理完才能出料单。</p>';
    }
    $('npGrainBody').innerHTML = html;
    $('npGrainModal').className = 'np-modal show';
  }

  function updateGrainBtn() {
    const b = $('npBtnGrain');
    if (!b) return;
    const on = !!state.params.grainCluster;
    b.textContent = on ? '🎯 对纹排版：开' : '🚫 对纹排版：关';
    b.style.opacity = on ? '1' : '0.55';
    b.title = on ? '对纹排版已开启：备注含「对纹N」的组自动同板相邻。点击关闭' : '对纹排版已关闭：所有板件按普通单件排版。点击开启';
  }

  /* ---------------- 事件委托（绑定在页面根元素，切页自动销毁） ---------------- */
  function bindDelegated() {
    /* M1-53g 对纹组输入框（事件委托）：卡片「对纹组」手动输入随项目保存（sh.sheetTag），
       导出锯切清单汇总「对纹组」列 / 排版图页眉消费。change 在失焦/回车时触发不干扰输入。 */
    root.addEventListener('change', function (e) {
      const inp = e.target.closest('.sh-tag-in');
      if (!inp) return;
      const g = state.groups.find(x => x.key === inp.getAttribute('data-key'));
      const sh = g && g.sheets[parseInt(inp.getAttribute('data-si'), 10)];
      if (!sh) return;
      sh.sheetTag = inp.value.trim();
      dirty = true; save();
    });
    root.addEventListener('click', function (e) {
      const t = e.target;
      const grpH = t.closest('.grp-h');
      if (grpH) {
        const key = grpH.parentElement.getAttribute('data-key');
        state.openKey = state.openKey === key ? null : key;
        render(); return;
      }
      const actEl = t.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.getAttribute('data-act');
      if (!act) return;
      if (act === 'gcJump') {  // 对纹检查弹窗行跳转（行上没有 data-key，用 data-gkey）
        $('npGrainModal').className = 'np-modal';
        const jgKey = t.getAttribute('data-gkey');
        const jSi = parseInt(t.getAttribute('data-si'), 10);
        const jPid = t.getAttribute('data-pid');
        const jg = state.groups.find(x => x.key === jgKey);
        const jsh = jg && jg.sheets[jSi];
        const part = jsh && jsh.parts.find(x => x.pid === jPid || x.id === jPid);
        if (!jg || !part) { toast('该板件当前不在排版图上（可能已移动或重排），请重新打开对纹检查', 1); return; }
        const gi = state.groups.indexOf(jg);
        const card = document.getElementById('shc-' + gi + '-' + jSi);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
          card.classList.add('flash');
          setTimeout(function () { card.classList.remove('flash'); }, 1600);
        }
        sel = { gKey: jg.key, sheetIdx: jSi, partId: part.id };
        refreshSelection();
        return;
      }
      const gKey = actEl.getAttribute('data-key');
      const si = actEl.getAttribute('data-si') != null ? parseInt(actEl.getAttribute('data-si'), 10) : null;
      const idx = actEl.getAttribute('data-i') != null ? parseInt(actEl.getAttribute('data-i'), 10) : null;
      if (!act) return;
      const g = state.groups.find(x => x.key === gKey);
      if (!g) return;

      if (act === 'nest') { state.openKey = gKey; pushSnapshot('排版「' + g.key + '」前'); nestGroup(g); reconcileMoved(); save(); render(); return; }
      if (act === 'jump') {
        const gi = state.groups.indexOf(g);
        const card = document.getElementById('shc-' + gi + '-' + si);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
          card.classList.add('flash');
          setTimeout(function () { card.classList.remove('flash'); }, 1600);
        }
        return;
      }
      if (act === 'sheetNew') {  // 新增空白大板（自动锁定）：对纹件人工归集专用
        const v = prompt('新增空板规格（长,宽 mm）：', '2440,1220');
        if (v === null) return;
        const a = v.split(/[,\s，]+/).filter(Boolean).map(parseFloat);
        if (!(a[0] > 0 && a[1] > 0)) { toast('输入无效，格式如 2440,1220'); return; }
        g.sheets.push({
          L: a[0], W: a[1], label: '新增空板', parts: [],
          free: [{ x: 0, y: 0, w: a[0], h: a[1] }], remnants: [],
          util: 0, usedArea: 0, waste: a[0] * a[1],
          grainDir: state.params.sheetGrain || 'long', locked: true,
        });
        g.sheets.forEach(function (s2, i2) { s2.label = '第' + (i2 + 1) + '张'; });
        save(); render();
        toast('已新增 ' + a[0] + '×' + a[1] + ' 空板（自动锁定，在本组最后）。把对纹件剪切/移动进去后，点「排版此组」或「一键排版全部」：其它板重排，这张板保持不动。');
        return;
      }
      if (act === 'suggest') {
        const maxL = Math.max.apply(null, g.parts.map(p => p.L));
        const maxW = Math.max.apply(null, g.parts.map(p => p.W));
        const L = Math.max(2440, maxL), W = Math.max(1220, maxW);
        if (!g.boards.some(b => b.L === L && b.W === W && b.active)) {
          g.boards.unshift({ L, W, label: L + '×' + W, active: true });
          toast('已添加建议规格 ' + L + '×' + W + '，点击排版生效');
        } else toast('建议规格已存在');
        save(); render(); return;
      }
      if (act === 'specToggle') { g.boards[idx].active = t.checked; save(); return; }
      if (act === 'specOver') { g.boards[idx].oversizeOnly = t.checked; save(); return; }
      if (act === 'specEdit') {
        const b = g.boards[idx];
        const v = prompt('修改大板规格（长,宽）：', b.L + ',' + b.W);
        if (v) {
          const a = v.split(/[,\s，]+/).map(parseFloat);
          if (a[0] > 0 && a[1] > 0) { b.L = a[0]; b.W = a[1]; b.label = b.L + '×' + b.W; save(); render(); }
          else toast('输入无效');
        }
        return;
      }
      if (act === 'specDel') {
        const delB = g.boards[idx];
        const doDel = function () { g.boards.splice(idx, 1); save(); render(); };
        if (delB && delB.remnantId) {
          if (!confirm('这块板来自余料「' + delB.remnantCode + '」。\n从排版池移除后，把它标记回「在库」吗？\n（取消=只移除不改状态，可在「余料库」页手动处理）')) { doDel(); return; }
          api('/api/remnants/' + delB.remnantId, { method: 'PUT', json: { status: '在库' } }).then(function () { toast('余料 ' + delB.remnantCode + ' 已回库'); }).catch(function (e) { toast('回库失败：' + e.message + '（余料已从池中移除，可到余料库页手动处理）', 1); });
        }
        doDel();
        return;
      }
      if (act === 'specLib') { openSpecLib(gKey); return; }
      if (act === 'specReset') {
        const def = defaultBoardsFor(gKey);
        if (!def) { toast('规格库里没有勾「默认」的规格（材质匹配本组或通用）——先到 📚 规格库 勾选', 1); return; }
        if (!confirm('把本组大板规格池重置为规格库默认（' + def.length + ' 条：' + def.map(b => b.label).join('、') + '）？\n当前自定义规格会被替换（含仅超尺标记）。\n重置后请重新排版本组。')) return;
        const gReset = groupOf(gKey);
        gReset.boards = JSON.parse(JSON.stringify(def));
        save(); render();
        toast('已重置为默认规格池（' + def.length + ' 条），重新排版生效');
        return;
      }
      if (act === 'remPick') { openRemPick(gKey); return; }
      if (act === 'specAdd') {
        const L = parseFloat(document.getElementById('saL-' + gKey).value), W = parseFloat(document.getElementById('saW-' + gKey).value);
        if (L > 0 && W > 0) { g.boards.push({ L, W, label: L + '×' + W, active: true }); save(); render(); }
        else toast('请输入有效的长宽');
        return;
      }
      if (act === 'batchAdd') {
        const ta = document.getElementById('batch-' + gKey);
        const lines = ta.value.split(/\n+/);
        let n = 0;
        lines.forEach(function (ln) {
          const a = ln.split(/[,\s，]+/).filter(Boolean).map(parseFloat);
          if (a.length >= 2 && a[0] > 0 && a[1] > 0) { g.boards.push({ L: a[0], W: a[1], label: a[0] + '×' + a[1], active: true }); n++; }
        });
        toast('已添加 ' + n + ' 个规格'); save(); render(); return;
      }
      if (act === 'restore') {
        const pid = t.getAttribute('data-pid');
        pushSnapshot('恢复并重排「' + g.key + '」前');
        g.removed = (g.removed || []).filter(x => x !== pid);
        g.movedOut = (g.movedOut || []).filter(x => x !== pid);
        nestGroup(g); reconcileMoved(); save(); render();
        toast('已恢复并重排「' + g.key + '」');
        return;
      }
      if (act === 'renest') { pushSnapshot('重排「' + g.key + '」' + sheetNoStr(g.key, si) + '前'); renestSheetAt(g, si); save(); render(); return; }
      if (act === 'sheetGrain') {
        const sh = g.sheets[si];
        const cur = sh.grainDir || state.params.sheetGrain || 'long';
        sh.grainDir = cur === 'short' ? 'long' : 'short';
        pushSnapshot('「' + g.key + '」' + sheetNoStr(g.key, si) + '切纹理方向前');
        renestSheetAt(g, si); save(); render();
        toast('本板纹理方向已切换为沿' + (sh.grainDir === 'short' ? '短边1220' : '长边2440') + '，本板已按新方向重排');
        return;
      }
      if (act === 'paste') { pasteTo(g, si); return; }
      if (act === 'sheetLock') {
        const sh = g.sheets[si]; sh.locked = !sh.locked;
        sh.parts.forEach(p => { p.locked = sh.locked; });
        save(); render();
        if (!sh.locked) traceLock('unlock');   /* M1-73 单张板解锁 → 回排版中并留痕 */
        return;
      }
      if (act === 'cutToggle') {
        const sh = g.sheets[si];
        sh.cut = !sh.cut;
        save(); render();
        toast(sh.cut ? ('✅ ' + sheetNoStr(g.key, si) + ' 已标记开料完成（记录已保存云端）') : ('☐ ' + sheetNoStr(g.key, si) + ' 已改回未开料'));
        return;
      }
      if (act === 'sheetResize') {
        const sh = g.sheets[si];
        const v = prompt('修改此板规格（长,宽）：', sh.L + ',' + sh.W);
        if (v) {
          const a = v.split(/[,\s，]+/).map(parseFloat);
          if (a[0] > 0 && a[1] > 0) {
            pushSnapshot('「' + g.key + '」' + sheetNoStr(g.key, si) + '改规格前');
            sh.L = a[0]; sh.W = a[1];
            sh.free = [{ x: 0, y: 0, w: sh.L, h: sh.W }];
            renestSheetAt(g, si); save(); render();
          } else toast('输入无效');
        }
        return;
      }
      if (act === 'sheetDel') {
        const sh = g.sheets[si];
        /* M1-40 剪切件保护：这块板上还有剪切待粘贴的虚线框件时先不放许删——防「剪切件找不回」 */
        const nClip = clipList().filter(c => c.ghost.gKey === g.key && c.ghost.si === si).length;
        if (nClip) { toast('这块板还有 ' + nClip + ' 件剪切中的板件（虚线框）——先「📋粘贴」到别的板，或点统计栏「全部放回」，再删除'); return; }
        if (sh.parts.length && !confirm('⚠ 此板还有 ' + sh.parts.length + ' 块小板！\n删除后这些小板会退回「未排版件」列表，需要重新安排后才能开料，否则会漏板。\n\n确认删除此板？')) return;
        sh.parts.forEach(function (p) {
          const owner = state.groups.find(x => (x.parts || []).some(pp => pp.id === p.pid)) || g;
          if ((owner.movedOut || []).includes(p.pid)) return;
          owner.unplaced.push({
            item: { id: p.pid, name: p.name, L: p.L, W: p.W, grainGroup: p.grainGroup || '' },
            reason: '原在「' + g.key + ' · ' + sh.label + '」，该板已删除，需重新安排',
            restorable: true,
          });
        });
        g.sheets.splice(si, 1);
        g.sheets.forEach(function (s2, i2) { s2.label = '第' + (i2 + 1) + '张'; });
        reconcileMoved();
        save(); render();
        if (sh.parts.length) toast('已删除「' + sh.label + '」，' + sh.parts.length + ' 块小板已退回未排列表');
        return;
      }
      if (act === 'sheetMerge') {
        const msel = actEl.parentElement.querySelector('select[data-msel]');
        const v = msel ? msel.value : '';
        if (!v) { toast('请先在下拉框选择要并入的目标板'); return; }
        const a = v.split('.').map(x => parseInt(x, 10));
        const dstG = state.groups[a[0]], dstSh = dstG && dstG.sheets[a[1]];
        if (!dstSh) { toast('目标板不存在'); return; }
        mergeSheet(g, si, dstG, a[1]);
        return;
      }
      /* M1-41 整板换产线（用户 2026-12-15：手动调整的产线改判一块块挪太累，一键整板换） */
      if (act === 'sheetRoute') {
        const sh = g.sheets[si];
        if (!sh || !(sh.parts || []).length) { toast('该板没有板件'); return; }
        const target = groupRoute(g) === '电子锯' ? '雕刻机' : '电子锯';
        if (!confirm('把「' + g.key + '」' + sheetNoStr(g.key, si) + '（' + sh.parts.length + ' 件）整板换到「' + target + '」？\n\n' +
          '· 布局原样保留，不重排（坐标/锁定件/对纹带全不动）\n' +
          '· 清单「开料去向」列 + 电子锯CSV + 雕刻机CSV + 面积统计自动回写\n' +
          '· 换线前自动存布局快照，工具栏「⟲ 恢复布局」可退回')) return;
        moveSheetRoute(g, si, target);
        return;
      }
    });

    // 板件点击选择
    root.addEventListener('click', function (e) {
      const r = e.target.closest('.sh-part-rect');
      if (!r) return;
      const holder = r.closest('.sh-svg');
      sel = { gKey: holder.getAttribute('data-key'), sheetIdx: parseInt(holder.getAttribute('data-si'), 10), partId: r.getAttribute('data-id') };
      refreshSelection();
    });
    // 点击幽灵框取消剪切
    root.addEventListener('click', function (e) {
      const gr = e.target.closest('.sh-ghost-rect');
      if (!gr) return;
      cancelCut(gr.getAttribute('data-pid'));
    });

    // 拖动（同单机版：磁性吸附 + 对齐参考线）
    let drag = null;
    root.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      const r = e.target.closest('.sh-part-rect');
      if (!r) return;
      const holder = r.closest('.sh-svg');
      if (!holder) return;
      const gKey = holder.getAttribute('data-key');
      const si = parseInt(holder.getAttribute('data-si'), 10);
      const g = state.groups.find(x => x.key === gKey);
      const sh = g && g.sheets[si];
      if (!sh) return;
      const p = sh.parts.find(x => x.id === r.getAttribute('data-id'));
      if (!p) return;
      /* M1-62（用户 2026-12-24 定）：一键锁定=布局彻底冻结——锁定件不允许拖起（含拖到空位）。
         想调整布局先再点一次「🔒 一键锁定全部板件」全部解锁，改完再锁。 */
      if (p.locked) {
        toast('板件已锁定（🔒 一键锁定全部板件生效中）：排版图已冻结不能拖动——再点一次「🔒 一键锁定全部板件」解锁后调整', true);
        return;
      }
      drag = {
        g, si, sh, p, gEl: r.parentNode,
        startX: e.clientX, startY: e.clientY,
        origX: p.x, origY: p.y, nx: null, ny: null,
        started: false, aborted: false, confirmed: false,
      };
      window.addEventListener('pointermove', dragMove);
      window.addEventListener('pointerup', dragUp);
    });
    /* M1-40 吸附留锯缝（用户 2026-12-15 确认）：紧贴候选改为留 kerf 间距——0 缝吸附会造成
       「视觉空位实际差锯缝」的陷阱（41→42 挪件事故根因之一）。tr/kerf 缺省 0 兼容旧调用。 */
    function snapAxis(v, size, limit, others, key, tol, tr, kerf) {
      tr = Math.max(0, tr || 0); kerf = Math.max(0, kerf || 0);
      const cands = [{ v: tr, g: tr }, { v: limit - tr - size, g: limit - tr }, { v: (limit - size) / 2, g: limit / 2 }];
      for (const q of others) {
        const a = q[key], s = q[key === 'x' ? 'w' : 'h'];
        cands.push({ v: a, g: a });
        cands.push({ v: a + s + kerf, g: a + s + kerf });
        cands.push({ v: a - kerf - size, g: a - kerf });
        cands.push({ v: a + s - size, g: a + s });
        cands.push({ v: a + s / 2 - size / 2, g: a + s / 2 });
      }
      let best = null;
      for (const c of cands) {
        const d = Math.abs(c.v - v);
        if (d <= tol && (!best || d < best.d)) best = { v: Math.round(c.v), g: c.g, d: d };
      }
      return best;
    }
    function ensureDragHelpers(svgEl) {
      const NS = 'http://www.w3.org/2000/svg';
      let g = svgEl.querySelector('.drag-guides');
      if (!g) {
        g = document.createElementNS(NS, 'g');
        g.setAttribute('class', 'drag-guides');
        ['gx', 'gy'].forEach(function (k) {
          const ln = document.createElementNS(NS, 'line');
          ln.setAttribute('class', 'drag-gline drag-' + k);
          ln.setAttribute('visibility', 'hidden');
          g.appendChild(ln);
        });
        svgEl.appendChild(g);
      }
      let tip = document.getElementById('dragTip');
      if (!tip) {
        tip = document.createElement('div');
        tip.id = 'dragTip';
        document.body.appendChild(tip);
      }
      return g;
    }
    function dragMove(e) {
      if (!drag || drag.aborted) return;
      if (!drag.started) {
        if (Math.abs(e.clientX - drag.startX) < 4 && Math.abs(e.clientY - drag.startY) < 4) return;
        drag.started = true;
        document.body.classList.add('dragging');
        const svgEl0 = drag.gEl.ownerSVGElement;
        svgEl0.appendChild(drag.gEl);
        drag.gEl.setAttribute('opacity', '0.75');
        ensureDragHelpers(svgEl0);
      }
      e.preventDefault();
      drag.lastCX = e.clientX; drag.lastCY = e.clientY;   // M1-40 跨板拖拽：记录指针位置供 dragUp 判定目标卡
      const svgEl = drag.gEl.closest('svg');
      const rect = svgEl.getBoundingClientRect();
      const pxPerMm = (rect.width - 12) / drag.sh.L;
      const dx = (e.clientX - drag.startX) / pxPerMm;
      const dy = (e.clientY - drag.startY) / pxPerMm;
      let nx = Math.round(drag.origX + dx), ny = Math.round(drag.origY + dy);
      const tol = 8 / pxPerMm;
      const others = drag.sh.parts.filter(q => q !== drag.p);
      const snapK = Math.max(0, +state.params.kerf || 0), snapTr = Math.max(0, Math.min(200, +state.params.trim || 0));
      const sx = snapAxis(nx, drag.p.w, drag.sh.L, others, 'x', tol, snapTr, snapK);
      const sy = snapAxis(ny, drag.p.h, drag.sh.W, others, 'y', tol, snapTr, snapK);
      if (sx) nx = sx.v;
      if (sy) ny = sy.v;
      /* M1-38 修边区护栏（用户 2026-12-14 确认）：钳制必须放在吸附之后——
         吸附目标含大板边缘(0)，单板时最近目标就是板边，先钳制会被吸附覆盖回 0 */
      const cl = Nesting.clampToUsable(drag.sh, drag.p, nx, ny, state.params);
      nx = cl.x; ny = cl.y;
      drag.nx = nx; drag.ny = ny;
      drag.gEl.setAttribute('transform', 'translate(' + ((nx - drag.origX) * pxPerMm).toFixed(1) + ',' + ((ny - drag.origY) * pxPerMm).toFixed(1) + ')');
      const bad = dragOverlap(drag.sh, drag.p, nx, ny);
      const rEl = drag.gEl.querySelector('.sh-part-rect');
      rEl.setAttribute('stroke', bad ? '#d4380d' : '#2e7d32');
      rEl.setAttribute('stroke-width', '1.6');
      const guides = svgEl.querySelector('.drag-guides');
      if (guides) {
        const H = drag.sh.W * pxPerMm, Wd = drag.sh.L * pxPerMm, pad = 6;
        const glx = guides.querySelector('.drag-gx'), gly = guides.querySelector('.drag-gy');
        if (sx) {
          glx.setAttribute('x1', pad + sx.g * pxPerMm); glx.setAttribute('x2', pad + sx.g * pxPerMm);
          glx.setAttribute('y1', pad); glx.setAttribute('y2', pad + H);
          glx.setAttribute('visibility', 'visible');
        } else glx.setAttribute('visibility', 'hidden');
        if (sy) {
          gly.setAttribute('y1', pad + sy.g * pxPerMm); gly.setAttribute('y2', pad + sy.g * pxPerMm);
          gly.setAttribute('x1', pad); gly.setAttribute('x2', pad + Wd);
          gly.setAttribute('visibility', 'visible');
        } else gly.setAttribute('visibility', 'hidden');
      }
      const tip = document.getElementById('dragTip');
      if (tip) {
        tip.style.display = 'block';
        tip.style.left = (e.clientX + 14) + 'px';
        tip.style.top = (e.clientY + 14) + 'px';
        tip.textContent = 'X:' + nx + '  Y:' + ny + (sx || sy ? '  ⚡已对齐' : '') + (bad ? '  ⛔重叠' : '');
      }
      /* M1-40 补充6：悬停目标板高亮 + 提示"松开移到第N张"（只有指针深入目标排版图 ≥40px 才出现） */
      const hover = crossSheetTarget(drag);
      if (hover !== drag.hoverCard) {
        clearDropHint();
        if (hover) hover.classList.add('np-drop-target');
        drag.hoverCard = hover;
      }
      if (hover && tip) {
        const m = /^shc-(\d+)-(\d+)$/.exec(hover.id || '');
        const hg = m && state.groups[+m[1]];
        if (hg) tip.textContent += '  ⬅ 松开移到「' + hg.key + '」' + sheetNoStr(hg.key, +m[2]);
      }
    }
    function dragEnd() {
      window.removeEventListener('pointermove', dragMove);
      window.removeEventListener('pointerup', dragUp);
      document.body.classList.remove('dragging');
      const tip = document.getElementById('dragTip');
      if (tip) tip.style.display = 'none';
      clearDropHint();
    }
    /* M1-40 跨板拖拽落位：管线与移动对话框一致 */
    /* M1-40 补充6（2026-12-15 用户确认）：跨板目标判定——指针须深入目标板排版图 ≥40px。
       旧判定=指针落在相邻卡片上即算跨板：拖到板缘时板件被修边线挡住、鼠标却可以继续外移，
       很容易滑进相邻卡片被误判跨板，板件"自己跑"到另一张板上。 */
    function crossSheetTarget(d) {
      if (d.lastCX == null) return null;
      const srcId = 'shc-' + state.groups.indexOf(d.g) + '-' + d.si;
      const srcCard = document.getElementById(srcId);
      const cardEl = document.elementsFromPoint(d.lastCX, d.lastCY)
        .find(el => el.classList && el.classList.contains('sh-card') && el !== srcCard && !(srcCard && srcCard.contains(el)));
      if (!cardEl) return null;
      const svg = cardEl.querySelector('.sh-svg');
      if (!svg) return null;
      const r = svg.getBoundingClientRect(), M = 40;
      if (!(d.lastCX > r.left + M && d.lastCX < r.right - M && d.lastCY > r.top + M && d.lastCY < r.bottom - M)) return null;
      return cardEl;
    }
    function clearDropHint() {
      document.querySelectorAll('.sh-card.np-drop-target').forEach(el => el.classList.remove('np-drop-target'));
    }
    /* M1-40 补充7：落点压到锁定件时，试算锁定件四边最近的合法相邻位（留锯缝、界内、
       不压其它锁定件），返回 {x,y} 或 null（四边都容不下）。 */
    function snapOutOfLocked(sh, p, nx, ny) {
      const K = Math.max(0, +state.params.kerf || 0);
      const lk = sh.parts.find(q => q !== p && q.locked &&
        nx < q.x + q.w - 0.01 && q.x < nx + p.w - 0.01 &&
        ny < q.y + q.h - 0.01 && q.y < ny + p.h - 0.01);
      if (!lk) return { x: nx, y: ny };
      const badOnLocked = (x, y) => sh.parts.some(q => q !== p && q.locked &&
        x < q.x + q.w - 0.01 && q.x < x + p.w - 0.01 &&
        y < q.y + q.h - 0.01 && q.y < y + p.h - 0.01);
      const cands = [
        { x: lk.x + lk.w + K, y: ny },    // 右侧
        { x: lk.x - K - p.w, y: ny },     // 左侧
        { x: nx, y: lk.y + lk.h + K },    // 下方
        { x: nx, y: lk.y - K - p.h },     // 上方
      ];
      let best = null;
      for (const c of cands) {
        const cl = Nesting.clampToUsable(sh, p, c.x, c.y, state.params);
        if (badOnLocked(cl.x, cl.y)) continue;
        const dist = Math.abs(cl.x - nx) + Math.abs(cl.y - ny);
        if (!best || dist < best.dist) best = { x: cl.x, y: cl.y, dist };
      }
      return best;
    }
    /* M1-40 挪动救援（用户 2026-12-15 确认）：目标板含锁定件导致直接重排放不下时，
       试算「解锁全部锁定件后能否放下」——能则弹确认，确认后返回解锁重排结果。
       返回 { status: 'none'|'impossible'|'cancelled'|'done', trial? }：
       none=目标板无锁定件（入口走原提示）；done=trial 为全解锁重排结果（入口统一应用+收尾）。 */
    function rescueMoveInto(tg, tsi, item) {
      const tsh = tg.sheets[tsi];
      const lockedParts = (tsh.parts || []).filter(p => p.locked);
      if (!lockedParts.length) return { status: 'none' };
      const tmp = JSON.parse(JSON.stringify(tsh));
      tmp.locked = false;
      tmp.parts.forEach(p => { p.locked = false; });
      const trial = Nesting.renestSheet(tmp, [item], paramsForSheet(tsh));
      if ((trial.unplaced || []).length || stackOverflows(trial)) {
        toast('放不下：目标板有 ' + lockedParts.length + ' 块锁定板件占位，整板重排（解锁全部锁定件）也装不下 ' + item.L + '×' + item.W + '——请换一张目标板，或先解锁/挪出部分板件腾出空间');
        return { status: 'impossible' };
      }
      if (!confirm('直接挪放不下：目标板有 ' + lockedParts.length + ' 块锁定板件占位（重排不能动它们）。\n\n' +
        '试算结果：解锁全部锁定件后可以放下，整板会重新排列成规整布局。\n\n' +
        '是否临时解锁全部锁定件并完成本次挪动？')) return { status: 'cancelled' };
      return { status: 'done', trial: trial };
    }
    function crossSheetDrop(d, cardEl) {
      refreshSheetCard(d.g, d.si);
      const m = /^shc-(\d+)-(\d+)$/.exec(cardEl.id || '');
      const tg = m && state.groups[+m[1]];
      const tsi = m ? +m[2] : -1;
      const tsh = tg && tg.sheets[tsi];
      if (!tsh) { toast('拖放目标不是大板排版图，已弹回原位'); return; }
      if (tg.key === d.g.key && tsi === d.si) return;
      const owner0 = ownerGroupOf(d.p.pid, d.g);
      const op = ((owner0 && owner0.parts) || []).find(x => x.id === d.p.pid) || (srcIndex && srcIndex.get(d.p.pid)) || d.p;
      const item = { id: d.p.id, pid: d.p.pid, name: d.p.name, L: op.L, W: op.W, grain: op.grain, grainGroup: op.grainGroup || d.p.grainGroup || '', data: op.data };
      /* M1-40 补充7（用户 2026-12-15 确认：对纹以手动调整为准）：拖动/跨板不再弹确认窗，
         成功提示里保留对纹检查提醒（卡片「⚠手动序」标识不变）。 */
      let trial = Nesting.renestSheet(tsh, [item], paramsForSheet(tsh));
      let unlockUsed = false;
      if ((trial.unplaced || []).length) {
        const rc = rescueMoveInto(tg, tsi, item);
        if (rc.status === 'none') {
          toast('放不下：「' + tg.key + '」' + sheetNoStr(tg.key, tsi) + ' 装不下 ' + item.L + '×' + item.W +
            (item.grainGroup ? '（对纹件不旋转，占用空间更大）' : '') + '，已弹回原位');
        }
        if (rc.status !== 'done') return;
        trial = rc.trial; unlockUsed = true;
      }
      if (stackOverflows(trial)) {
        toast('放不下：移过去会使「' + tg.key + '」' + sheetNoStr(tg.key, tsi) + ' 内容总高超界（锯台无法还原），已弹回原位');
        return;
      }
      d.sh.parts = d.sh.parts.filter(x => x.id !== d.p.id);
      renestSheetAt(d.g, d.si);
      movePartOwnership(d.p.pid, tg);   /* M1-45：跨板拖拽换组=清单行搬家 */
      if (unlockUsed) tsh.locked = false;   // 救援路径：件已全部解锁，整板锁定标记同步清除
      tsh.parts = trial.parts; tsh.free = trial.free; tsh.remnants = trial.remnants;
      tsh.util = trial.util; tsh.usedArea = trial.usedArea; tsh.waste = trial.waste;
      sel = null; save(); render();
      toast('已把「' + d.p.name + '」拖到「' + tg.key + '」' + sheetNoStr(tg.key, tsi) +
        (unlockUsed ? '（已解锁目标板全部锁定件并整板重排）' : '') + (item.grainGroup ? '（对纹件跨板，注意对纹检查）' : ''));
    }
    function dragUp() {
      if (!drag) { dragEnd(); return; }
      const d = drag;
      drag = null;
      dragEnd();
      if (!d.started || d.aborted) return;
      /* M1-40 跨板拖拽（用户 2026-12-15 确认）：指针落在另一张大板卡片上 → 直接移动过去；
         移动管线与「移动到此板」对话框一致（放不下/超界/对纹确认，失败弹回原位并给原因） */
      if (d.lastCX != null) {
        const cardEl = crossSheetTarget(d);
        if (cardEl) { clearDropHint(); crossSheetDrop(d, cardEl); return; }
      }
      let nx = d.nx != null ? d.nx : d.origX, ny = d.ny != null ? d.ny : d.origY;
      const c2 = Nesting.clampToUsable(d.sh, d.p, nx, ny, state.params);
      nx = c2.x; ny = c2.y;
      /* M1-40 补充7（用户 2026-12-15 确认"手动为准、少限制"）：落点压到锁定件不再直接弹回——
         自动吸附到锁定件最近的合法相邻位（留锯缝）：空位够就直接落位，压到未锁定件走避让，
         吸附后仍压锁定件才拒绝（锁定件不能被顶开，影响开料的硬约束保留）。 */
      const lkAt = (x, y) => d.sh.parts.find(q => q !== d.p && q.locked &&
        x < q.x + q.w - 0.01 && q.x < x + d.p.w - 0.01 &&
        y < q.y + q.h - 0.01 && q.y < y + d.p.h - 0.01);
      let lkHit = lkAt(nx, ny);
      if (lkHit) {
        const snap = snapOutOfLocked(d.sh, d.p, nx, ny);
        if (snap) { nx = snap.x; ny = snap.y; lkHit = lkAt(nx, ny); }
      }
      if (lkHit) {
        toast('放不下：与锁定件「' + lkHit.name + '」重叠，它四周没有能容下 ' + d.p.L + '×' + d.p.W +
          ' 的空位（锁定件不能被顶开）——可先解锁它，或把挡位的板件先挪开', true);
        refreshSheetCard(d.g, d.si);
        return;
      }
      const hit = dragOverlap(d.sh, d.p, nx, ny);
      if (hit) {
        /* M1-40 拖动自动避让（用户 2026-12-15 需求）：落点有板件时不再直接弹回——
           拖动件锚定在新位置，其它未锁定板件整板重排自动让位；锁定件不让位也不许压。
           实现=临时把拖动件标记 locked（renestSheet 的锚定语义：锚定件原位、其余件避让）。
           M1-53g：避让可开关（参数「移动板件时自动避让」）——关闭=落点有件直接弹回不让位。 */
        if (state.params.avoidMove === false) {
          d.p.x = d.origX; d.p.y = d.origY;
          toast('未开启自动避让：落点有板件放不下，已弹回原位（需要避让可在参数设置里开启）');
          refreshSheetCard(d.g, d.si);
          return;
        }
        const prevLocked = d.p.locked;
        d.p.x = nx; d.p.y = ny;
        d.p.locked = true;
        let tmp = null, evErr = null;
        try { tmp = Nesting.renestSheet(d.sh, [], paramsForSheet(d.sh)); } catch (err) { evErr = err; }
        d.p.locked = prevLocked;
        if (evErr || !tmp || stackOverflows(tmp)) {
          d.p.x = d.origX; d.p.y = d.origY;   // 取消：恢复拖动件坐标，整板维持原状
          if (evErr) toast('避让出错：' + evErr.message + '，已弹回原位', true);
          else toast('避让失败：重排会超界（锯台无法还原），已弹回原位');
          refreshSheetCard(d.g, d.si);
          return;
        }
        /* M1-53g（用户 2026-12-24 定）：让位后有件放不下 = 避让失败 → 整次移动回滚（板恢复拖动前
           原样，目标件弹回、被挤件归位），不再退回未排清单，直接提醒（防误以为缺件去补排）。
           ★ 安全顺序：先检查回滚条件，通过后才覆盖 d.sh（先覆盖后判会让板残留避让中间态）。 */
        const evicted = (tmp.unplaced || []).map(u => u.item);
        if (evicted.length) {
          d.p.x = d.origX; d.p.y = d.origY;
          toast('避让失败：「' + evicted.map(x => x.name).join('、') + '」让位后放不下，已恢复拖动前原位（可先挪开挡位的板件再移）', true);
          refreshSheetCard(d.g, d.si);
          return;
        }
        d.sh.parts = tmp.parts; d.sh.free = tmp.free; d.sh.remnants = tmp.remnants;
        d.sh.util = tmp.util; d.sh.usedArea = tmp.usedArea; d.sh.waste = tmp.waste;
        d.p.moved = true;
        refreshSheetMetrics(d.sh);
        refreshSheetCard(d.g, d.si);
        save();
        const mm = Nesting.sawOrderMismatch(d.sh, state.params.kerf);
        toast('已挪到 X:' + nx + ' Y:' + ny + '，其它板件已自动避让' +
          (mm ? '。⚠ 本板有 ' + mm + ' 条行带与锯台自动排序不一致（卡片已标「⚠手动序」）' : ''));
        return;
      }
      d.p.x = nx; d.p.y = ny;
      d.p.moved = true;   // M1-38：手动移动过的板件打标记，SVG/排版图上显示件级 ⚠ 角标
      // M1-38（用户 2026-12-14 定）：拖动后按用户调整显示，不自动归一；
      // 若行带序与锯台自动排序不一致，卡片会显示「⚠手动序」标识，车间据此在锯台上手动调整
      refreshSheetMetrics(d.sh);
      refreshSheetCard(d.g, d.si);
      save();
      const mm = Nesting.sawOrderMismatch(d.sh, state.params.kerf);
      toast('已移动「' + d.p.name + '」到 X:' + nx + ' Y:' + ny +
        (mm ? '。⚠ 本板有 ' + mm + ' 条行带与锯台自动排序不一致（卡片已标「⚠手动序」），车间开料时需按排版图在锯台上手动调整' : '') +
        '（SAW/标签/排版图导出同步更新）');
    }

    // 双击旋转
    root.addEventListener('dblclick', function (e) {
      const r = e.target.closest('.sh-part-rect');
      if (!r) return;
      const holder = r.closest('.sh-svg');
      if (!holder) return;
      const gKey = holder.getAttribute('data-key');
      const si = parseInt(holder.getAttribute('data-si'), 10);
      const g = state.groups.find(x => x.key === gKey);
      const sh = g && g.sheets[si];
      if (!sh) return;
      const p = sh.parts.find(x => x.id === r.getAttribute('data-id'));
      if (!p) return;
      /* M1-62：锁定件双击旋转也拦截——布局冻结语义 */
      if (p.locked) {
        toast('板件已锁定（🔒 一键锁定全部板件生效中）：排版图已冻结不能旋转——再点一次「🔒 一键锁定全部板件」解锁后调整', true);
        return;
      }
      if (rotatePartAt(g, si, p)) {
        refreshSheetMetrics(sh);
        sel = { gKey: g.key, sheetIdx: si, partId: p.id };
        refreshSheetCard(g, si);
        save();
      }
    });

    // 板件面板按钮
    $('ppClose').onclick = function () { sel = null; refreshSelection(); };
    $('ppRotNow').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      /* M1-62：锁定件旋转拦截——布局冻结语义 */
      if (ctx.p.locked) {
        toast('板件已锁定（🔒 一键锁定全部板件生效中）：排版图已冻结不能旋转——再点一次「🔒 一键锁定全部板件」解锁后调整', true);
        return;
      }
      if (rotatePartAt(ctx.g, ctx.si, ctx.p)) {
        refreshSheetMetrics(ctx.sh);
        refreshSheetCard(ctx.g, ctx.si);
        save();
        toast('已旋转 90°：' + ctx.p.w + '×' + ctx.p.h);
      }
    };
    $('ppCut').onclick = cutSelected;
    $('ppRot').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      const src = ctx.g.parts.find(x => x.id === ctx.p.pid);
      if (!src) return;
      src.allowRot = !src.allowRot;
      toast(src.allowRot ? '该板件下次重排时允许旋转' : '该板件已恢复纹理方向锁定');
      save(); renderPartPanel();
    };
    $('ppLock').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      ctx.p.locked = !ctx.p.locked;
      if (ctx.p.locked) ctx.p.ulock = true;   // M1-38 用户锁定标记：归一也不准移动
      else delete ctx.p.ulock;
      save(); render();
      if (!ctx.p.locked) traceLock('unlock');   /* M1-73 单板件解锁 → 回排版中并留痕 */
    };
    $('ppRemove').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      if (ctx.p.grainGroup && !confirm('「' + ctx.p.name + '」属于对纹组「' + ctx.p.grainGroup + '」。\n移出后该组纹路将不连续，且此件会退回未排清单。\n\n确定移出？')) return;
      removePartFromSheet(ctx, true);
      sel = null; save(); render();
      toast('已移出到未排（可在未排列表恢复）');
    };
    $('ppMove').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      /* M1-62：锁定件移动拦截——布局冻结语义 */
      if (ctx.p.locked) {
        toast('板件已锁定（🔒 一键锁定全部板件生效中）：排版图已冻结不能移动——再点一次「🔒 一键锁定全部板件」解锁后调整', true);
        return;
      }
      const t = moveTargets[parseInt($('ppMoveSel').value, 10)];
      if (!t) return;
      if (ctx.p.grainGroup && !confirm('「' + ctx.p.name + '」属于对纹组「' + ctx.p.grainGroup + '」。\n移动后它将离开对纹组的位置，纹路不再连续（系统排版通常已保证对纹板相邻）。\n\n确定移动？')) return;
      const tg = state.groups.find(x => x.key === t.gKey);
      const tsh = tg && tg.sheets[t.si];
      if (!tsh) return;
      const op = ctx.g.parts.find(x => x.id === ctx.p.pid) || findSrcAll(ctx.p.pid) || ctx.p;
      const item = { id: ctx.p.id, pid: ctx.p.pid, name: ctx.p.name, L: op.L, W: op.W, grain: op.grain, grainGroup: op.grainGroup || ctx.p.grainGroup || '', data: op.data };
      let trial = Nesting.renestSheet(tsh, [item], paramsForSheet(tsh));
      let unlockUsed = false;
      if (trial.unplaced && trial.unplaced.length) {
        const rc = rescueMoveInto(tg, t.si, item);
        if (rc.status === 'none') {
          toast('放不下：「' + tg.key + ' · ' + sheetNoStr(tg.key, t.si) + '」剩余空间装不下 ' + item.L + '×' + item.W + '（锁定件占位后余不足）');
        }
        if (rc.status !== 'done') return;
        trial = rc.trial; unlockUsed = true;
      }
      /* M1-39 内容超界守卫 */
      if (stackOverflows(trial)) {
        toast('放不下：移动会使目标板内容总高超界（锯台无法还原），已取消');
        return;
      }
      if (unlockUsed) tsh.locked = false;
      ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
      renestSheetAt(ctx.g, ctx.si);
      movePartOwnership(ctx.p.pid, tg);   /* M1-45：移动对话框换组=清单行搬家 */
      tsh.parts = trial.parts; tsh.free = trial.free; tsh.remnants = trial.remnants;
      tsh.util = trial.util; tsh.usedArea = trial.usedArea; tsh.waste = trial.waste;
      sel = null; save(); render();
      toast('已移动到「' + tg.key + ' · ' + sheetNoStr(tg.key, t.si) + '」' + (unlockUsed ? '（已解锁目标板全部锁定件并整板重排）' : ''));
    };
    /* M1-40 去向切换（用户 2026-12-15 确认；M1-45 改为清单行真实搬家）：电子锯⇄雕刻机——
       件从当前板移出，清单行搬进目标组（户口跟着人走，原组件数立即减少）；
       点目标组「排版此组」或「一键排版全部」即排入新板。回写清单转换结果按条码立即入队。 */
    $('ppRoute').onclick = function () {
      const ctx = findSel(); if (!ctx) return;
      const curRoute = groupRoute(ctx.g);
      const target = curRoute === '电子锯' ? '雕刻机' : '电子锯';
      const base = String(ctx.g.key).replace(/\|(电子锯|雕刻机)$/, '');
      let tg = state.groups.find(x => x.key === base + '|' + target);
      if (!tg) {
        tg = Object.assign({}, ctx.g, {
          key: base + '|' + target, route: target,
          parts: [], sheets: [], unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
          boards: JSON.parse(JSON.stringify(ctx.g.boards || [])),
        });
        state.groups.splice(state.groups.indexOf(ctx.g) + 1, 0, tg);
      }
      const owner = ownerGroupOf(ctx.p.pid, ctx.g);
      const op = ((owner && owner.parts) || []).find(x => x.id === ctx.p.pid) || (srcIndex && srcIndex.get(ctx.p.pid)) || ctx.p;
      if (!(isFinite(+op.L) && isFinite(+op.W))) { toast('去向切换失败：找不到「' + ctx.p.name + '」的清单行（尺寸缺失），请重新导入清单'); return; }
      movePartOwnership(ctx.p.pid, tg);   /* M1-45：清单行搬家（不再走 pending——件在 parts 里，下次排版自然排上，不会双重落位） */
      ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
      renestSheetAt(ctx.g, ctx.si);
      /* M1-40 第二批 + M1-53d：回写队列由 movePartOwnership 内部统一入队（原此处散写入队已收口） */
      sel = null; save(); render();
      toast('「' + ctx.p.name + '」去向已改为「' + target + '」（清单行已搬家）— 点该组「排版此组」或「一键排版全部」排入新板');
    };
  }
  function mergeSheet(srcG, srcSi, dstG, dstSi) {
    const srcSh = srcG.sheets[srcSi], dstSh = dstG.sheets[dstSi];
    if (!srcSh || !dstSh) { toast('目标板不存在'); return; }
    if (srcG.key === dstG.key && srcSi === dstSi) return;
    const extra = srcSh.parts.map(p => ({
      id: p.id, pid: p.pid, name: p.name, L: p.L, W: p.W, grain: p.grain, data: p.data,
    }));
    if (!extra.length) { toast('该板没有板件'); return; }
    const trial = Nesting.renestSheet(dstSh, extra, paramsForSheet(dstSh));
    const failN = (trial.unplaced || []).length;
    if (failN) {
      const names = trial.unplaced.slice(0, 3).map(u => u.item.name).join('、');
      toast('并入失败：' + failN + ' 件放不进「' + dstG.key + ' · ' + dstSh.label + '」（' + names + (failN > 3 ? '…' : '') + '），已取消');
      return;
    }
    /* M1-39 内容超界守卫 */
    if (stackOverflows(trial)) {
      toast('并入失败：会使目标板内容总高超界（锯台无法还原），已取消');
      return;
    }
    dstSh.parts = trial.parts; dstSh.free = trial.free; dstSh.remnants = trial.remnants;
    dstSh.util = trial.util; dstSh.usedArea = trial.usedArea; dstSh.waste = trial.waste;
    srcSh.parts.forEach(p => {
      movePartOwnership(p.pid, dstG);   /* M1-45：整板并入换组=清单行搬家（回老家组仅清台账） */
    });
    srcG.sheets.splice(srcSi, 1);
    srcG.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    dstG.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    sel = null; save(); render();
    toast('已整板并入「' + dstG.key + ' · ' + dstSh.label + '」，原板已删除（少用一张板）');
  }

  /* M1-41 整板换产线：整张板原样转移到目标产线组（布局/坐标/锁定件不动，不重排）。
     M1-45 起账目=清单行逐件真实搬家（movePartOwnership），原组件数立即减少、目标组立即增加。
     目标组缺这块板的规格就自动带上；目标组不存在自动创建（规格库复制源组）。
     回写：queueRouteWrite 按数字条码入队（1.2s 合并 → 标准清单/两份 CSV/面积统计）。 */
  function moveSheetRoute(srcG, srcSi, target) {
    const srcSh = srcG.sheets[srcSi];
    if (!srcSh || !(srcSh.parts || []).length) { toast('该板没有板件'); return; }
    pushSnapshot('整板换线前');
    const base = String(srcG.key).replace(/\|(电子锯|雕刻机)$/, '');
    let tg = state.groups.find(x => x.key === base + '|' + target);
    if (!tg) {
      tg = Object.assign({}, srcG, {
        key: base + '|' + target, route: target,
        parts: [], sheets: [], unplaced: [], removed: [], movedOut: [], pending: [], util: 0, grainNotes: [],
        boards: JSON.parse(JSON.stringify(srcG.boards || [])),
      });
      state.groups.splice(state.groups.indexOf(srcG) + 1, 0, tg);
    Importer.sortGroups(state.groups);   /* M1-53c：换线新组按材质/木皮规则归位（排序自动更新） */
    }
    /* 目标组必须有这块板的规格（缺就带上，仅超尺按面积口径标） */
    if (!(tg.boards || []).some(b => b.active && b.L === srcSh.L && b.W === srcSh.W)) {
      const areas = (tg.boards || []).filter(b => b.active).map(b => b.L * b.W).concat([srcSh.L * srcSh.W]);
      const minA = Math.min.apply(null, areas);
      tg.boards = (tg.boards || []).concat([{ L: srcSh.L, W: srcSh.W, label: srcSh.L + '×' + srcSh.W, active: true, oversizeOnly: srcSh.L * srcSh.W > minA }]);
    }
    srcSh.parts.forEach(p => {
      movePartOwnership(p.pid, tg);   /* M1-45：整板换线=清单行逐件搬家（回老家组自动销账；M1-53d 内部统一入队） */
    });
    srcG.sheets.splice(srcSi, 1);
    srcG.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    tg.sheets.push(srcSh);
    tg.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    sel = null; save(); render();
    toast('✅ 整板已换到「' + target + '」：' + srcSh.parts.length + ' 件布局原样保留，清单/CSV/统计回写中');
  }

  /* 键盘快捷键：全局注册一次，页面激活才响应 */
  document.addEventListener('keydown', function (e) {
    if (!active || !root) return;
    if (!e.ctrlKey || e.shiftKey || e.altKey) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = (e.key || '').toLowerCase();
    if (k === 'x') {
      if (findSel()) { e.preventDefault(); cutSelected(); }
    } else if (k === 'v') {
      e.preventDefault();
      if (sel) pasteTo(state.groups.find(x => x.key === sel.gKey), sel.sheetIdx);
      else toast('先点击目标大板上的一块小板，再 Ctrl+V 粘贴到那张板（或用板工具条「📋粘贴」）');
    }
  });

  /** 轻量刷新选中高亮 */
  function refreshSelection() {
    document.querySelectorAll('.sh-part-rect.sel').forEach(function (el) {
      el.classList.remove('sel');
      el.setAttribute('stroke', '#4878a8');
      el.setAttribute('stroke-width', '0.7');
    });
    if (sel) {
      const holders = document.querySelectorAll('.sh-svg');
      for (const h of holders) {
        if (h.getAttribute('data-key') !== sel.gKey || parseInt(h.getAttribute('data-si'), 10) !== sel.sheetIdx) continue;
        const r = h.querySelector('.sh-part-rect[data-id="' + (window.CSS && CSS.escape ? CSS.escape(sel.partId) : sel.partId) + '"]');
        if (r) {
          r.classList.add('sel');
          r.setAttribute('stroke', '#d4380d');
          r.setAttribute('stroke-width', '1.6');
        }
        break;
      }
    }
    renderPartPanel();
  }

  window.NestingPage = { open, leave };
})();
