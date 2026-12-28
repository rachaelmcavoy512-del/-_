/* ============================================================
 * app.js — 开料排版工具 主控
 * ============================================================ */
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const LS_KEY = 'kailiao_project_v1';

  /* M1-73（用户 2026-12-26 确认）：开料参数跨订单记忆（与管理系统同机制）——「保存」时整套参数
     存本机，新建/导入新单默认用上次保存的那套；打开文件时文件自带 params 优先。 */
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
    filter: null,        // 🎯 筛选板件：{conds:[{field,op,value,value2}], match:'all'|'any'}，null=全部参与
    openKey: null,       // 当前展开分组
    clip: [],            // 剪贴板：被剪切的板件数组 [{pid,name,L,W,grain,grainGroup,data,excl,fromKey,ghost:{gKey,si,x,y,w,h}}]
    snapshots: [],       // M1-40 第二批：重排前自动布局快照（最多 3 帧，随项目保存）
  };
  let sel = null;        // 选中板件 {gKey, sheetIdx, partId}
  let moveTargets = [];  // 移动目标扁平列表（renderPartPanel 时刷新）

  /* ---------------- 工具 ---------------- */
  let toastTimer = null;
    /* M1-40 全局异常提示：任何未捕获异常立即 toast 报错——此前引擎异常被事件处理器静默吞掉，
     表现为「点了没反应没提示」（用户 2026-12-15 报告的对纹件挪不动即此因） */
  window.addEventListener('error', function (ev) {
    if (ev && ev.message && ev.message.indexOf('Script error') >= 0) return;
    toast('操作出错：' + ((ev && ev.message) || '未知错误') + '（已中断，数据未受影响，请截图反馈）', true);
  });
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg; t.className = bad ? 'show bad' : 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ''; }, 3600);
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------------- 🎯 排版板件筛选（与系统「开料排版」模块同款：只排部分板件，导出SAW/打印/统计只含参与板件） ---------------- */
  const FILTER_FIELDS = [
    { key: 'material', label: '材质', type: 'text' },
    { key: 'name', label: '板件名称', type: 'text' },
    { key: 'color', label: '颜色', type: 'text' },
    { key: 'cabinet', label: '柜体', type: 'text' },
    { key: 'module', label: '模块', type: 'text' },
    { key: 'note', label: '板件备注', type: 'text' },
    { key: 'grain', label: '纹理', type: 'text' },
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
    if (!state.groups.length) { toast('请先导入开料清单再设置筛选'); return; }
    const f = state.filter || { conds: [], match: 'all' };
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(20,30,40,0.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    ov.innerHTML = '<div style="background:#fff;border-radius:10px;min-width:660px;max-width:780px;max-height:86vh;overflow:auto;padding:16px 18px">' +
      '<h3 style="margin:0 0 6px;font-size:16px">🎯 筛选排版板件</h3>' +
      '<p class="hint" style="margin:0 0 10px;font-size:12px;line-height:1.7">设置条件后，<b>符合条件</b>的板件参与排版（排版图 / SAW包 / 打印标签 / 统计只含这些）；不符合的被排除。已排好的板不受影响，重新「排版此组 / 一键排版全部」后按新筛选生效。筛选随「保存项目」一起保存。</p>' +
      '<div id="nf-conds" style="display:flex;flex-direction:column;gap:6px"></div>' +
      '<div style="margin:10px 0;display:flex;align-items:center;gap:14px">' +
      '<button class="btn sm" id="nf-add">＋ 加条件</button>' +
      '<span style="font-size:13px">条件之间：<label style="margin-right:10px"><input type="radio" name="nf-match" value="all"> 全部满足</label>' +
      '<label><input type="radio" name="nf-match" value="any"> 任一满足</label></span></div>' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button class="btn sm" id="nf-clear">清除筛选</button>' +
      '<button class="btn sm" id="nf-cancel">取消</button>' +
      '<button class="btn sm pri" id="nf-ok">应用筛选</button></div></div>';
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
        /* 开料去向：下拉选择实际存在的去向值（电子锯/雕刻机…），不用手打防错别字 */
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
          '<button class="btn sm danger" data-del="' + i + '">删</button></div>';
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
  function save() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* 略 */ }
  }
  /* ---------------- M1-40 第二批（用户 2026-12-15 确认）：重排前自动布局快照 ---------------- */
  /* 排版此组/一键排版全部/恢复并重排/重排本板/锯台序归一/改规格等动作前调用；最多 3 帧。
     恢复时当前状态也会先存一帧，恢复错了还能退回来。 */
  function pushSnapshot(label) {
    try {
      if (!state.groups.some(g => (g.sheets || []).length)) return false;
      state.snapshots = state.snapshots || [];
      state.snapshots.unshift({
        t: new Date().toISOString().replace('T', ' ').slice(0, 19),
        label: label,
        groups: JSON.parse(JSON.stringify(state.groups)),
      });
      if (state.snapshots.length > 3) state.snapshots.length = 3;
      return true;
    } catch (e) { return false; }
  }
  function load() {
    try {
      const s = localStorage.getItem(LS_KEY);
      if (s) {
        Object.assign(state, JSON.parse(s));
        Importer.sortGroups(state.groups);   // M1-34 本地存档按新材质优先级重排（混油→木皮→免漆）
        // 旧项目文件缺新参数时补默认值
        state.params = Object.assign(loadSavedParams(), state.params || {});   /* M1-73：基底=本机记忆，文件自带 params 优先 */
        // 旧版剪贴板是单件对象 → 统一成数组
        if (state.clip && !Array.isArray(state.clip)) state.clip = [state.clip];
        if (!Array.isArray(state.clip)) state.clip = [];
        if (!Array.isArray(state.snapshots)) state.snapshots = [];
        sanitizeFilterRoutes();
        return true;
      }
    } catch (e) { /* 略 */ }
    return false;
  }

  /* ---------------- 导入 ---------------- */
  function importFile(file) {
    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        const wb = XLSX.read(e.target.result, { type: 'array' });
        const parsed = Importer.parseWorkbook(wb);
        if (!parsed.ok) { toast('导入失败：' + parsed.error); return; }
        state.orderName = parsed.parts[0] ? parsed.parts[0].orderName : '';
        const prevGroups = state.groups.slice(); // 上一单的分组（用于继承自定义大板规格）
        state.groups = Importer.groupParts(parsed.parts, state.params.grouping).map(function (g) {
          // 默认大板规格：2440×1220（不限）；2600/2745/2800/3050 仅超尺
          const maxL = Math.max.apply(null, g.parts.map(p => p.L));
          const maxW = Math.max.apply(null, g.parts.map(p => p.W));
          const boards = [
            { L: 2440, W: 1220, label: '2440×1220', active: true, oversizeOnly: false },
            { L: 2600, W: 1220, label: '2600×1220', active: true, oversizeOnly: true },
            { L: 2745, W: 1220, label: '2745×1220', active: true, oversizeOnly: true },
            { L: 2800, W: 1220, label: '2800×1220', active: true, oversizeOnly: true },
            { L: 3050, W: 1220, label: '3050×1220', active: true, oversizeOnly: true },
          ];
          // 同名材质分组：继承之前手动添加的自定义规格（如对纹用的 4650×1220 长板）
      /* M1-40 分组键带去向 后缀——继承自定义规格时按「基键+去向」匹配，兼容升级前的老 key */
      const normKey = k => String(k).replace(/\|(电子锯|雕刻机)$/, '');
      const oldG = prevGroups.find(x => normKey(x.key) === normKey(g.key) && (x.route || '电子锯') === (g.route || '电子锯'));
          if (oldG && oldG.boards) {
            oldG.boards.forEach(function (ob) {
              if (!boards.some(nb => nb.L === ob.L && nb.W === ob.W)) {
                boards.push({ L: ob.L, W: ob.W, label: ob.label || (ob.L + '×' + ob.W), active: ob.active !== false, oversizeOnly: !!ob.oversizeOnly });
              }
            });
          }
          // 板件超过 3050×1220 时自动补一个装得下的规格
          const bigL = Math.max(3050, maxL), bigW = Math.max(1220, maxW);
          if (bigL > 3050 || bigW > 1220) {
            /* M1-30：自动大板尺寸要预留四边修边（2×trim），否则正好等于最大件的板件在可用区放不下 */
            const tr = Math.max(0, Math.min(200, +state.params.trim || 0));
            boards.push({ L: bigL + 2 * tr, W: bigW + 2 * tr, label: (bigL + 2 * tr) + '×' + (bigW + 2 * tr), active: true, oversizeOnly: true });
          }
          return Object.assign(g, { boards, sheets: [], unplaced: [], removed: [], movedOut: [], util: 0 });
        });
        state.openKey = state.groups.length ? state.groups[0].key : null;
        /* 重新导入=新数据：项目文件自带筛选就用项目的；否则沿用本机保存的筛选（如「开料去向=电子锯」） */
        state.filter = loadSavedFilter();
        if (sanitizeFilterRoutes()) { toast('筛选里的去向值与清单不符，已自动改为本单有效去向'); }
        save(); render();
        toast('导入成功：' + parsed.parts.length + ' 块板件，' + state.groups.length + ' 个分组' +
          (parsed.skipped.length ? '；跳过 ' + parsed.skipped.length + ' 行' : '') +
          '。点击「一键排版全部」开始排版。');
      } catch (err) {
        toast('导入失败：' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  /* ---------------- 排版 ---------------- */
  /** 重算一张板剩余的自由矩形（裁板保留用）：全板矩形逐件扣除（引擎 subtractRect）+ 相邻同宽/同高合并 */
  function sheetFreeRects(sh, kerf) {
    const tr = Math.max(0, Math.min(200, +state.params.trim || 0));   // M1-29 修边：重算自由区同样避开修边带
    let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
    for (const p of sh.parts) {
      const next = [];
      for (const fr of free) next.push.apply(next, Nesting._internals.subtractRect(fr, { x: p.x, y: p.y, w: p.w, h: p.h }, kerf));
      free = next;
    }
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
  function nestGroup(g) {
    // 锁定板整体保留（M1-4.3）+ 锁定板件单独保留（M1-27：锁「件」不锁「板」——
    // 锁定件原位不动，其所在板裁掉其它件后保留，其它板件全部自由重排）；➕新增空板仍自动整板锁定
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
    /* M1-40 去向调整的待排版件（g.pending）：排版本组时一起参与；没排进去的留在 pending */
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
      /* M1-45 保险二泛化（与管理系统同步）：ensureOversizeSpec 去重不看启用状态——
         同尺寸【停用】规格会让补规格落空，件被静默留在未排。校验每个待排件都有
         「启用」规格装得下，缺就按件补启用规格（下限 3050×1220）。 */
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
        // 默认：面积大于最小规格的板 = 超尺专用板（只排超尺小板），可手动改
        oversizeOnly: b.oversizeOnly === undefined ? (b.L * b.W > minArea) : !!b.oversizeOnly,
      };
    });
    const res = Nesting.nestParts(Nesting.expandParts(items), boards, state.params);
    /* M1-40 待排版件保底（用户 2026-12-15 定）：去向调整的件必须落在目标去向的板上——
       现有板放不下时自动开新板承接，绝不退回未排（更不会经 reconcileMoved 回原去向） */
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
    // 保留板（整板锁定 + 裁板保留）放最前面，其后是重排的新板，全组统一重新编号
    g.sheets = lockedSheets.concat(strippedSheets).concat(res.sheets);
    g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
    g.unplaced = res.unplaced || [];
    /* M1-40 pending 清理：已排进板的待排版件移出 pending */
    {
      const placedPids = new Set();
      g.sheets.forEach(sh => (sh.parts || []).forEach(p => placedPids.add(p.pid)));
      if ((g.pending || []).length) g.pending = g.pending.filter(it => !placedPids.has(it.id));
    }
    g.util = res.score;
    g.grainNotes = res.grainNotes || []; // 对纹组纵排回退提示（串联需更长的大板规格）
    // 移入件回填：逐件试放新板（保持其锁定标志），放不下的由 reconcileMoved 记账退回源组
    foreign.forEach(function (f) {
      for (const sh of g.sheets) {
        const trial = Nesting.renestSheet(sh, [f], paramsForSheet(sh));   // M1-62：遵循各板纹向
        if (!(trial.unplaced || []).length) {
          sh.parts = trial.parts; sh.free = trial.free; sh.remnants = trial.remnants;
          sh.util = trial.util; sh.usedArea = trial.usedArea; sh.waste = trial.waste;
          return;
        }
      }
      /* M1-41 保底（与管理系统端同步，2026-12-15 定）：现有板塞不下 → 自动开新板承接
         （超尺件连规格一起自动加），绝不静默丢弃。
         ★ 引擎坑：nestParts 超尺判定以传入池内最小板为基准——排超尺件必须传全规格池，
         只传超尺单板会把件误判成常规件被超尺专用板拒收 */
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
          const osFix = Nesting.ensureOversizeSpec(g.boards, [f], state.params.trim);
          if (osFix.added) g.boards = osFix.boards;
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
          /* 绝对兜底：引擎仍没排上（理论上不可达）就按件规格手工建板落位 */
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
        g.sheets = lockedSheets.concat(strippedSheets).concat(res.sheets);
        g.sheets.forEach(function (sh, i) { sh.label = '第' + (i + 1) + '张'; });
        let uA = 0, bA = 0;
        g.sheets.forEach(sh => { uA += sh.usedArea || 0; bA += sh.L * sh.W; });
        g.util = bA ? uA / bA : 0;
      }
    }
    if (lockedSheets.length || strippedSheets.length) {
      toast('「' + g.key + '」已重排：' + lockedSheets.length + ' 张整板锁定 + ' + strippedSheets.length + ' 张含锁定件裁板保留' +
        (filledN ? '，补排回填 ' + filledN + ' 件' : '') +
        '（锁定件 ' + lockedPids.size + ' 件原位不动，其余板件已重排）');
    }
    /* M1-39 锯台可还原保证：排版收尾超界自愈——装不下的行带整带退回未排（锁定件原位保护） */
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
  /** 跨组移动对账：目标板被重排/删除后失去落点的板件，退回源组未排列表 */
  function reconcileMoved() {
    const onSheets = new Set();
    state.groups.forEach(g => (g.sheets || []).forEach(sh => sh.parts.forEach(p => onSheets.add(p.pid))));
    state.groups.forEach(function (g) {
      if (!(g.movedOut || []).length) return;
      const keep = [];
      g.movedOut.forEach(function (pid) {
        if (onSheets.has(pid)) { keep.push(pid); return; }
        /* M1-40：去向调整的待排版件（在任一组 pending 里）不算「丢失」——保底开新板会接住 */
        if (state.groups.some(x => (x.pending || []).some(it => it.id === pid))) { keep.push(pid); return; }
        const p = findSrcAll(pid) || g.parts.find(x => x.id === pid);
        g.unplaced.push({ item: { id: pid, pid: pid, name: p ? p.name : pid, L: p ? p.L : 0, W: p ? p.W : 0, grain: p ? p.grain : '', grainGroup: p ? p.grainGroup : '', data: p ? p.data : undefined }, reason: '原本移到了其他组的板上，那边重排后放不下，需重新安排' });
      });
      g.movedOut = keep;
    });
  }
  function nestAll() {
    if (!state.groups.length) { toast('请先导入开料清单'); return; }
    pushSnapshot('一键排版全部前');
    const t0 = Date.now();
    state.groups.forEach(nestGroup);
    reconcileMoved();
    save(); render();
    // 汇总对纹组的「串联需长规格」提示
    const notes = [];
    state.groups.forEach(g => (g.grainNotes || []).forEach(n => { if (!notes.some(x => x.gg === n.gg)) notes.push(n); }));
    toast('排版完成，耗时 ' + (Date.now() - t0) + 'ms' + (notes.length ? '；⚠ ' + notes.length + ' 个对纹组因无长规格改用纵排（见分组面板提示）' : ''));
  }

  /** 单板重排（锁定件保持原位）；本板设置了大板纹理方向时优先用本板的 */
  function paramsForSheet(sh) {
    const p = Object.assign({}, state.params);
    if (sh && sh.grainDir) p.sheetGrain = sh.grainDir;
    return p;
  }
  function renestSheetAt(g, si, extraItems) {
    const sh = g.sheets[si];
    if (!sh) return;
    const tmp = Nesting.renestSheet(sh, extraItems || [], paramsForSheet(sh));
    /* M1-39 内容超界守卫 */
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

  /* ---------------- 渲染 ---------------- */
  /** 未排清单清洗：剔除已上板的过期条目、去重、补全尺寸（未排列表只反映当前事实） */
  function sanitizeUnplaced() {
    const onSheets = new Set();
    const excl = excludedSet();
    state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => onSheets.add(p.pid))));
    state.groups.forEach(function (g) {
      if (!(g.unplaced || []).length) return;
      const seen = new Set();
      g.unplaced = g.unplaced.filter(function (u) {
        const pid = u.item.pid || u.item.id;
        if (onSheets.has(pid)) return false;                       // 已经排上板了 → 过期条目
        if ((g.removed || []).includes(pid)) return false;         // 已按"手动移出"展示 → 去重
        if (excl.has(pid)) return false;                           // 被筛选排除的件不进未排列表
        if (seen.has(pid)) return false;                           // 同件重复条目
        seen.add(pid);
        const sp = findSrcAll(pid);
        if (sp && !u.item.L) { u.item.L = sp.L; u.item.W = sp.W; u.item.name = sp.name; }
        return true;
      });
    });
  }
  function render() {
    sanitizeUnplaced();
    renderStats();
    renderSidebar();
    renderSheets();
    renderPartPanel();
  }

  function renderStats() {
    let total = 0, placed = 0, boards = 0, area = 0, used = 0, cutDone = 0;
    const excl = excludedSet();
    const matMap = {};   // 各材质大板开料进度：{材质: {total, cut}}
    state.groups.forEach(function (g) {
      // 总数只扣「已删除/被筛选排除」的件；movedOut（跨组移出）的件仍排在别的组的大板上，
      // 分子 placed 会统计到它，所以这里不能扣，否则出现 666/665 这种分母小于分子的错数
      total += g.parts.filter(function (p) {
        return !(g.removed || []).includes(p.id) && !excl.has(p.id);
      }).length;
      boards += (g.sheets || []).length;
      const mat = (g.thickness ? g.thickness + 'mm|' : '') + (g.material || String(g.key).split('|').pop() || '其它');
      if (!matMap[mat]) matMap[mat] = { total: 0, cut: 0 };
      (g.sheets || []).forEach(function (sh) {
        if (sh.cut) { cutDone++; matMap[mat].cut++; }
        matMap[mat].total++;
        placed += sh.parts.length;
        area += sh.L * sh.W; used += sh.usedArea || 0;
      });
    });
    const matStr = Object.keys(matMap).map(k => k + ' ' + matMap[k].cut + '/' + matMap[k].total).join(' · ');
    $('statsBar').innerHTML = '板件 <b>' + placed + '/' + total + '</b>　用板 <b>' + boards + '</b> 张　' +
      (boards ? '<b style="color:#389e0d">已开料 ' + cutDone + '/' + boards + ' 板</b>　' : '') +
      (boards ? '<span style="color:#6b7a8d;font-size:12px">剩 ' + (boards - cutDone) + ' 张未开' + (matStr ? '　' + matStr : '') + '</span>　' : '') +
      (area ? '综合利用率 <b>' + (used / area * 100).toFixed(1) + '%</b>' : '') +
      (function () {
        const cl = clipList();
        if (!cl.length) return '';
        const names = cl.slice(0, 3).map(c => '「' + c.name + '」').join('') + (cl.length > 3 ? ' 等' : '');
        return '　<span style="color:#d4380d">✂ 待粘贴 ' + cl.length + ' 件：' + cl.slice(0, 4).map(c => '<span class="clip-back" data-pid="' + esc(c.pid) + '" title="点击放回原位（取消剪切）">' + esc(c.name) + '</span>').join('、') + (cl.length > 4 ? ' 等' : '') +
          '（点目标板「📋粘贴」一次贴完；点件名放回单件）<button class="btn sm" id="npClipBackAll" title="把剪切列表里的板件全部放回原板原位">全部放回</button></span>';
      })() +
      (state.filter ? '　<span style="color:#2f6fed">🎯 筛选中：已排除 ' + excl.size + ' 件，只排 ' + total + ' 件 <button class="btn sm" id="stFilterClear">清除筛选</button></span>' : '');
    const fc = $('stFilterClear');
    if (fc) fc.onclick = function () { clearFilter(); };
    /* M1-40 剪切暂存区动作：点件名放回单件；「全部放回」一键全部放回原位 */
    const ba = $('npClipBackAll');
    if (ba) ba.onclick = putbackAllClips;
    document.querySelectorAll('.clip-back').forEach(function (s) {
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

  /* 全局大板编号：按分组顺序连续编 1..N（与导出 SAW 的样图顺序一致，
   * 电子锯导入后按 1..N 显示样图，两边数字可直接对照） */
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
     大板的设备=所在组的去向。SAW 只导出「锯」组。老项目（key 无后缀）按电子锯处理。 */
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
    const el = $('sidebar');
    if (!state.groups.length) { el.innerHTML = '<div style="color:#6b7a8d;padding:20px 4px">尚未导入清单</div>'; return; }
    const excl = excludedSet();
    /* M1-33 筛选框：按材质/厚度关键字过滤分组；输入不重建侧栏（不丢焦点），只切换显隐并刷新右侧卡片 */
    let html = '<input type="text" class="grpfilter" id="npGrpFilter" placeholder="🔍 筛选材质/厚度（如 18mm、木皮）" value="' + esc(state.groupFilter || '') + '" title="筛选后右侧只显示匹配分组的排版图；清空恢复全部">';
    html += '<div class="np-grpcount" id="npGrpCount"></div>';
    state.groups.forEach(function (g) {
      const open = g.key === state.openKey;
      const partsN = g.parts.filter(p => !(g.removed || []).includes(p.id) && !excl.has(p.id)).length;
      html += '<div class="grp' + (open ? ' open' : '') + '" data-key="' + esc(g.key) + '">' +
        '<div class="grp-h' + (open ? ' active' : '') + '"><span class="t">' + esc(String(g.key).replace(/\|(电子锯|雕刻机)$/, '')) + '<span class="rt-chip' + (groupRoute(g) === '雕刻机' ? ' cnc' : '') + '">' + (groupRoute(g) === '雕刻机' ? '雕刻机' : '电子锯') + '</span></span>' +
        '<span class="n">' + partsN + '件' + ((g.sheets || []).length ? ' / ' + g.sheets.length + '板' : '') +
        (g.unplaced && g.unplaced.length ? ' / 未排' + g.unplaced.length : '') + '</span></div>' +
        '<div class="grp-b">' + specManagerHTML(g) +
        '<div class="spec-act">' +
        '<button class="btn sm pri" data-act="nest" data-key="' + esc(g.key) + '">排版此组</button>' +
        '<button class="btn sm" data-act="suggest" data-key="' + esc(g.key) + '">建议规格</button>' +
        '<button class="btn sm" data-act="sheetNew" data-key="' + esc(g.key) + '" title="在本组末尾新增一张空白大板（自动锁定）。用途：把对纹件剪切/移动到这张板上锁定，再重排其它板，互不影响">➕ 新增空板</button>' +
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
    let html = '<div style="font-size:12px;color:#6b7a8d;margin-bottom:4px">大板规格（勾选=参与排版，超尺板默认只排超尺小板）　' +
      '<button class="btn sm" data-act="specLib" data-key="' + esc(g.key) + '" title="常用大板规格库（存在本机，跨项目复用）：加入本组 / 增删">📚 规格库</button></div>';
    (g.boards || []).forEach(function (b, i) {
      html += '<div class="spec-row">' +
        '<input type="checkbox" data-act="specToggle" data-key="' + esc(g.key) + '" data-i="' + i + '"' + (b.active ? ' checked' : '') + '>' +
        '<span style="flex:1">' + b.L + ' × ' + b.W + ' mm</span>' +
        '<label class="over-chk" title="勾选=只排放不进最小规格板的超尺小板；取消=常规件也可排入">' +
        '<input type="checkbox" data-act="specOver" data-key="' + esc(g.key) + '" data-i="' + i + '"' + (isOverDef(b) ? ' checked' : '') + '>仅超尺</label>' +
        '<button class="btn sm" data-act="specEdit" data-key="' + esc(g.key) + '" data-i="' + i + '">改</button>' +
        '<button class="btn sm danger" data-act="specDel" data-key="' + esc(g.key) + '" data-i="' + i + '">删</button>' +
        '</div>';
    });
    html += '<div class="spec-add"><input placeholder="长" id="saL-' + esc(g.key) + '"><input placeholder="宽" id="saW-' + esc(g.key) + '"><button class="btn sm" data-act="specAdd" data-key="' + esc(g.key) + '">加规格</button></div>';
    html += '<textarea class="batch" placeholder="批量添加：每行 长度,宽度（如 2440,1220）" id="batch-' + esc(g.key) + '"></textarea>' +
      '<button class="btn sm" style="margin-top:4px" data-act="batchAdd" data-key="' + esc(g.key) + '">批量添加规格</button>';
    return html;
  }

  /* 📚 本地规格库：常用大板规格存本机 localStorage，跨项目复用（与系统版服务端规格库同款交互） */
  const SPEC_LIB_KEY = 'kailiao_spec_lib_v1';
  function specLibAll() { try { return JSON.parse(localStorage.getItem(SPEC_LIB_KEY) || '[]') || []; } catch (e) { return []; } }
  function specLibSave(a) { try { localStorage.setItem(SPEC_LIB_KEY, JSON.stringify(a)); } catch (e) { } }
  function openSpecLib(key) {
    const g = state.groups.find(x => x.key === key);
    if (!g) return;
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(20,30,40,0.45);z-index:9999;display:flex;align-items:center;justify-content:center';
    ov.innerHTML = '<div style="background:#fff;border-radius:10px;min-width:420px;max-width:520px;max-height:80vh;overflow:auto;padding:16px 18px">' +
      '<h3 style="margin:0 0 6px;font-size:16px">📚 大板规格库（本机共用）</h3>' +
      '<p class="hint" style="margin:0 0 10px;font-size:12px">存在这台电脑上，导入任何清单都能直接把规格加入本组参与排版。</p>' +
      '<div id="sl-body" style="max-height:50vh;overflow:auto;font-size:13px"></div>' +
      '<div style="display:flex;gap:6px;align-items:center;margin-top:10px">' +
      '<input id="sl-L" placeholder="长" style="width:80px"><input id="sl-W" placeholder="宽" style="width:80px">' +
      '<button class="btn sm" id="sl-add">存入库</button>' +
      '<span style="flex:1"></span><button class="btn sm" id="sl-close">关闭</button></div></div>';
    document.body.appendChild(ov);
    function renderLib() {
      const lib = specLibAll();
      ov.querySelector('#sl-body').innerHTML = lib.length
        ? lib.map(function (s, i) {
            const joined = (g.boards || []).some(b => b.L === s.L && b.W === s.W && b.active);
            return '<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid #f0f0f0">' +
              '<span style="flex:1">' + s.L + ' × ' + s.W + ' mm</span>' +
              '<button class="btn sm' + (joined ? '' : ' pri') + '" data-slact="join" data-i="' + i + '"' + (joined ? ' disabled' : '') + '>' + (joined ? '已在本组' : '加入本组') + '</button>' +
              '<button class="btn sm danger" data-slact="del" data-i="' + i + '">删</button></div>';
          }).join('')
        : '<div style="color:#6b7a8d;padding:14px 0">库还是空的 — 在下面输入长宽存入第一档规格</div>';
      ov.querySelectorAll('[data-slact]').forEach(function (btn) {
        btn.onclick = function () {
          const i = parseInt(btn.getAttribute('data-i'), 10);
          const lib = specLibAll();
          if (btn.getAttribute('data-slact') === 'del') {
            if (!confirm('从规格库删除 ' + lib[i].L + '×' + lib[i].W + '？（不影响已加入本组的规格）')) return;
            lib.splice(i, 1); specLibSave(lib); renderLib();
          } else {
            const s = lib[i];
            if ((g.boards || []).some(b => b.L === s.L && b.W === s.W)) { toast('本组已有该规格'); return; }
            g.boards.push({ L: s.L, W: s.W, label: s.L + '×' + s.W, active: true });
            save(); render(); renderLib();
            toast('已把 ' + s.L + '×' + s.W + ' 加入「' + g.key + '」并勾选参与排版');
          }
        };
      });
    }
    ov.querySelector('#sl-add').onclick = function () {
      const L = parseFloat(ov.querySelector('#sl-L').value), W = parseFloat(ov.querySelector('#sl-W').value);
      if (!(L > 0 && W > 0)) { toast('请输入有效的长和宽', 1); return; }
      const lib = specLibAll();
      if (lib.some(s => s.L === L && s.W === W)) { toast('库里已有该规格'); return; }
      lib.push({ L: L, W: W });
      lib.sort((a, b) => b.L * b.W - a.L * a.W);
      specLibSave(lib);
      ov.querySelector('#sl-L').value = ''; ov.querySelector('#sl-W').value = '';
      renderLib(); toast('已存入规格库');
    };
    ov.querySelector('#sl-close').onclick = () => ov.remove();
    renderLib();
  }

  /** 板件交互视图 SVG */
  /* M1-75 纹路箭头方向（用户 2026-12-28 确认）：木皮/免漆大板才有纹路——材质含「混油」的板无纹路不画；
     每板独立（手动切换的 grainDir 优先），未设用参数设置的全局方向。 */
  function grainDirFor(g, sh) {
    if ((g.material || '').indexOf('混油') >= 0) return null;
    return sh.grainDir || state.params.sheetGrain || 'long';
  }
  function sheetSvgInteractive(g, sh, si, width) {
    const scale = width / sh.L;
    const W = sh.L * scale, H = sh.W * scale, pad = 6;
    /* M1-40 viewBox + max-width:100%/height:auto：窗口变窄时排版图等比缩放不溢出 */
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + (W + pad * 2) + '" height="' + (H + pad * 2) + '" viewBox="0 0 ' + (W + pad * 2) + ' ' + (H + pad * 2) + '" style="width:100%;height:auto;display:block">';
    svg += '<rect x="' + pad + '" y="' + pad + '" width="' + W + '" height="' + H + '" fill="#fcfcfc" stroke="#333" stroke-width="1.2"/>';
    // 余料区画在板件下层（避免拖动/选中时板件被余料色块盖住）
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
        '<rect class="' + cls + '" data-id="' + esc(p.id) + '" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + fill + '" stroke="' + (isSel ? '#d4380d' : '#4878a8') + '" stroke-width="' + (isSel ? 1.6 : 0.7) + '"/>';
      const fz = Math.min(h - 2, 10);
      if (w > 50 && h > 13 && fz > 5.5) {
        const nm = String(p.name || ''); const short = nm.length > 14 ? nm.slice(0, 14) + '…' : nm;
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz + 2) + '" font-size="' + fz + '" fill="#123" pointer-events="none">' + esc(short) + '</text>';
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz * 2 + 3) + '" font-size="' + fz + '" fill="#567" pointer-events="none">' + p.w + '×' + p.h + (p.rot ? ' ⟳' : '') + (p.locked ? ' 🔒' : '') + '</text>';
      } else if (w > 20 && h > 10) {
        svg += '<text x="' + (x + 1.5) + '" y="' + (y + h - 1.5) + '" font-size="6.5" fill="#567" pointer-events="none">' + p.w + '×' + p.h + '</text>';
      }
      svg += '</g>';
    });
    // 剪切待粘贴：原位画橙色虚线幽灵框（防漏件提醒），点击可取消剪切放回原位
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
    const el = $('main');
    if (!state.groups.length) { el.innerHTML = '<div class="empty-tip">导入开料清单后开始排版</div>'; return; }

    let html = '';
    // 未排件汇总
    const allUn = [];
    state.groups.forEach(function (g) {
      /* M1-40 util 兜底：某些路径改了板件没回填利用率 → 渲染时重算 */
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
          (canRestore ? ' <button class="btn sm" data-act="restore" data-key="' + esc(x.g.key) + '" data-pid="' + esc(pid) + '">恢复并重排</button>' : '') + '</li>';
      });
      if (allUn.length > 30) html += '<li>…共 ' + allUn.length + ' 件</li>';
      html += '</ul></div>';
    }

    html += '<div id="sheets">';
    /* M1-33 分组筛选：只渲染匹配关键字的分组；gi 保留全量索引（跳转定位 shc-gi-si 不受影响） */
    const lf = (state.groupFilter || '').trim().toLowerCase();
    /* M1-39 设备筛选显示：筛选条件生效时，只显示含参与排版板件的大板 */
    const exVis = excludedSet();
    let visN = 0;
    state.groups.forEach(function (g, gi) {
      if (lf && g.key.toLowerCase().indexOf(lf) < 0) return;
      visN++;
      (g.sheets || []).forEach(function (sh, si) {
        /* M1-50 fix1（用户 2026-12-19 确认）：空板（0件）不算「整板全是排除件」——筛选时新增空板也要显示 */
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
          '<button class="btn sm cut-btn' + (sh.cut ? ' done' : '') + '" data-act="cutToggle" data-key="' + esc(g.key) + '" data-si="' + si + '" title="开料记录：这张板拿到电子锯开完料后点一下打勾，记录随项目保存，下次打开还能看到，方便接着上次的活不漏开/多开">' + (sh.cut ? '✅ 已开料' : '☐ 未开料') + '</button></div>' +
          '<div class="sh-svg" data-key="' + esc(g.key) + '" data-si="' + si + '">' + sheetSvgInteractive(g, sh, si, 596) + '</div>' +
          '<div class="sh-foot">' +
          (() => {
            const effDir = sh.grainDir || state.params.sheetGrain || 'long';
            return '<button class="btn sm" data-act="sheetGrain" data-key="' + esc(g.key) + '" data-si="' + si + '" title="本板纹理方向（影响此板重排/粘贴时的对纹与竖纹件摆放）。点击切换；整组重排用参数设置里的全局方向">纹:沿' + (effDir === 'short' ? sh.W : sh.L) + '</button>' +
              '<input class="btn sm sh-tag-in" data-key="' + esc(g.key) + '" data-si="' + si + '" value="' + esc(sh.sheetTag || '') + '" placeholder="对纹组" title="本板对纹组/采购备注（手动输入，随项目保存；导出锯切清单汇总「对纹组」列）" style="width:92px;padding:2px 4px">';
          })() +
          '<button class="btn sm" data-act="renest" data-key="' + esc(g.key) + '" data-si="' + si + '">重排本板</button>' +
          '<button class="btn sm" data-act="sheetLock" data-key="' + esc(g.key) + '" data-si="' + si + '">' + (sh.locked ? '解锁' : '锁定') + '</button>' +
          '<span class="dev-chip' + (sheetDev(g, sh) === 'cnc' ? ' cnc' : '') + '" title="M1-40：设备归属=所在组的「开料去向」。SAW 只导出电子锯组；要改某件的去向，选中板件后用「去向⇄」按钮">' + (sheetDev(g, sh) === 'cnc' ? '去向:雕刻机' : '去向:电子锯') + '</span>' +
          '<button class="btn sm" data-act="sheetResize" data-key="' + esc(g.key) + '" data-si="' + si + '">改板规格</button>' +
          '<button class="btn sm danger" data-act="sheetDel" data-key="' + esc(g.key) + '" data-si="' + si + '">删除此板</button>' +
          '<select class="btn sm" data-msel="' + gi + '.' + si + '" style="padding:2px 4px;max-width:190px">' +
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
          '<button class="btn sm" data-act="sheetMerge" data-key="' + esc(g.key) + '" data-si="' + si + '">整板并入</button>' +
          '<button class="btn sm' + (clipList().length ? ' pri' : '') + '" data-act="paste" data-key="' + esc(g.key) + '" data-si="' + si + '" title="' + (clipList().length ? '把剪切的 ' + clipList().length + ' 件板件一次全部粘贴到本板' : '先选中板件点「剪切」（或 Ctrl+X），再点此粘贴') + '">📋粘贴' + (clipList().length ? '(' + clipList().length + ')' : '') + '</button>' +
          '<span class="sh-count" style="color:#6b7a8d;font-size:12px;margin-left:auto">板件 ' + sh.parts.length + ' / 余料 ' + (sh.remnants || []).length + '</span>' +
          '</div></div>';
      });
    });
    if (lf && !visN) html += '<div class="empty-tip">没有匹配「' + esc(state.groupFilter.trim()) + '」的分组 — 清空上方筛选框恢复全部</div>';
    html += '</div>';
    el.innerHTML = html;
  }

  /** 全局查找板件原始属性（跨组移动后，板件可能挂在别的组） */
  function findSrcAll(pid) {
    for (const gg of state.groups) {
      const p = gg.parts.find(x => x.id === pid);
      if (p) return p;
    }
    return null;
  }

  function renderPartPanel() {
    const pp = $('partPanel');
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
    /* M1-53f：厚度/区域/板号与板件标签同源同值（标签 thickness=g.thickness||row.T、区域=src.module||src.cabinet、板号=src.productNo） */
    $('ppThk').textContent = (g.thickness != null && g.thickness !== '' ? g.thickness + 'mm' : '') || (src.T ? src.T + 'mm' : '-') || '-';
    $('ppZone').textContent = src.module || src.cabinet || '-';
    $('ppPno').textContent = src.productNo || '-';
    $('ppNote').textContent = (src.note || '-') + (src.grain ? '｜纹理:' + src.grain : '') + (p.grainGroup || src.grainGroup ? '｜⚠对纹组:' + (p.grainGroup || src.grainGroup) : '') + (src.allowRot ? '｜已允许旋转' : '');
    /* M1-40 去向显示与切换按钮 */
    const curRoute = groupRoute(g);
    $('ppRoute').textContent = '去向→' + (curRoute === '电子锯' ? '雕刻机' : '电子锯');
    $('ppRouteNow').textContent = curRoute + (p.route && p.route !== curRoute ? '（本件 ' + p.route + '）' : '');

    // 移动目标下拉：扁平列表存索引（分组 key 含 | 不能直接拼进 value）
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

  /* ---------------- 板件操作 ---------------- */
  function findSel() {
    if (!sel) return null;
    const g = state.groups.find(x => x.key === sel.gKey);
    const sh = g && g.sheets[sel.sheetIdx];
    const p = sh && sh.parts.find(x => x.id === sel.partId);
    if (!p) return null;
    return { g, sh, si: sel.sheetIdx, p };
  }

  /** 找板件的所属组（清单里定义它的组）；找不到返回当前组 */
  function ownerGroupOf(pid, fallback) {
    return state.groups.find(x => (x.parts || []).some(q => q.id === pid)) || fallback;
  }
  function removePartFromSheet(ctx, addToRemoved) {
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    const owner = ownerGroupOf(ctx.p.pid, ctx.g);
    if (addToRemoved && owner.removed.indexOf(ctx.p.pid) < 0) owner.removed.push(ctx.p.pid);
    // 移出 = 退出流通：清掉"已移出到其他组"的记账，避免对账时重复入列表
    if (owner.movedOut) owner.movedOut = owner.movedOut.filter(x => x !== ctx.p.pid);
    renestSheetAt(ctx.g, ctx.si);
  }

  /* ---------------- 剪切 / 粘贴（支持多件队列，剪切后原位留虚线幽灵框防漏件） ---------------- */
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
      // 记住原位：排版图上画虚线幽灵框提醒，点它可取消剪切放回原位
      ghost: { gKey: ctx.g.key, si: ctx.si, x: ctx.p.x, y: ctx.p.y, w: ctx.p.w, h: ctx.p.h },
    });
    state.clip = clips;
    // 记账：剪切期间该件不参与所属组重排（贴到哪张板由用户决定）
    if (!(owner.movedOut || []).includes(ctx.p.pid)) (owner.movedOut = owner.movedOut || []).push(ctx.p.pid);
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    // 不整板重排：其它板件位置不动，原位留空（幽灵框正好落在空位上）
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
      // 防重复：该件若已被重新排版排回某张板上，跳过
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
    // 跨组粘贴：记到板件所属组的账上；贴回所属组则清账
    items.forEach(function (it) {
      if (failedIds.has(it.pid)) return;
      const owner = ownerGroupOf(it.pid, g);
      if (g.key !== owner.key) {
        if (!(owner.movedOut || []).includes(it.pid)) (owner.movedOut = owner.movedOut || []).push(it.pid);
      } else if (owner.movedOut) {
        owner.movedOut = owner.movedOut.filter(x => x !== it.pid);
      }
    });
    // 放不下的留在剪贴板（幽灵框继续显示在原板）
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
  /** 取消剪切：点排版图上的虚线幽灵框，板件放回原位 */
  function cancelCut(pid) {
    const clips = clipList();
    const idx = clips.findIndex(c => c.pid === pid);
    if (idx < 0) return;
    const c = clips[idx];
    const g = state.groups.find(x => x.key === c.ghost.gKey);
    const sh = g && g.sheets[c.ghost.si];
    if (!sh) { toast('原来的大板已不存在，无法放回；请用「📋粘贴」贴到其它板'); return; }
    if (dragOverlap(sh, { x: c.ghost.x, y: c.ghost.y, w: c.L, h: c.W }, c.ghost.x, c.ghost.y)) {
      // 原位被占 → 走重排找空位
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

  /* ---------------- 手动旋转 90° ---------------- */
  /** 对纹编号表：同一对纹组内按全局板号顺序 1..n（标签圆圈「对N」用，导出前算一次） */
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
  /** 矩形重叠检查：返回与之重叠的板件或 null（贴边允许） */
  function dragOverlap(sh, p, nx, ny) {
    for (const q of sh.parts) {
      if (q === p) continue;
      if (nx < q.x + q.w - 0.01 && q.x < nx + p.w - 0.01 && ny < q.y + q.h - 0.01 && q.y < ny + p.h - 0.01) return q;
    }
    return null;
  }
  /** 手动挪动/旋转后重算利用率与余料（不再走重排） */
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
  /** 轻量刷新单张板卡片（不动其它几十张卡） */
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

  /* ---------------- 事件绑定 ---------------- */
  $('btnImport').onclick = function () { $('fileInput').click(); };
  $('fileInput').onchange = function (e) {
    if (e.target.files.length) importFile(e.target.files[0]);
    e.target.value = '';
  };
  $('btnNestAll').onclick = nestAll;
  /* M1-53f 整体排版图一键锁定（用户 2026-12-24）：排完版调好后锁住全部板上件，防误点打乱布局。
     全部已锁定时再点=全部解锁（confirm 确认）。 */
  $('btnLockAll').onclick = function () {
    let total = 0, un = 0;
    state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { total++; if (!p.locked) un++; })));
    if (!total) { toast('还没有已排版的板件（先排版再锁定）'); return; }
    if (un) {
      state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { p.locked = true; p.ulock = true; })));
      dirty = true; saveNow(); render();
      toast('🔒 已锁定全部 ' + total + ' 块已排版板件：重排/一键排版/锯台序归一都不会再动它们；需要解锁再点一次本按钮');
    } else if (confirm('全部 ' + total + ' 块板件已处于锁定状态。\n\n要全部解锁吗？（解锁后重排/一键排版会重新分配它们的位置）')) {
      state.groups.forEach(g => (g.sheets || []).forEach(sh => (sh.parts || []).forEach(p => { p.locked = false; delete p.ulock; })));
      dirty = true; saveNow(); render();
      toast('🔓 已解锁全部 ' + total + ' 块板件');
    }
  };
  $('btnSawOrder').onclick = function () {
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
        if (vb.length && vb[0].colTotal > vb[0].usableW) over.push(sheetNoStr(g.key, si));
      });
    });
    state.groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh, si) {
        if (sh.locked || !(sh.parts || []).length) return;
        const bad = Nesting.sawOrderMismatch(sh, state.params.kerf);
        if (bad) targets.push({ sh: sh, label: sheetNoStr(g.key, si) });
        else if ((sh.parts || []).some(function (p) { return p.moved; })) stale++;
      });
    });
    if (!targets.length && !stale && !over.length) { toast('所有未锁定板已经是锯台序，无需归一'); return; }
    if (!confirm('锯台序归一：把所有未锁定板重建为电子锯切割布局\n（行带紧凑堆叠 / 带内深度最大垫底、长度降序、同长高度降序）。\n\n' +
      (targets.length ? '⚠ 这些板的手动调整顺序将被覆盖：\n' + targets.slice(0, 8).map(function (t) { return t.label; }).join('、') + (targets.length > 8 ? '…等共 ' + targets.length + ' 张' : '') + '\n' : '没有需要改序的板。') +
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
          skipped.push(sheetNoStr(g.key, si));
        } else {
          sh.parts.forEach(function (p) { delete p.moved; });   // 已对齐板清除过期标记
        }
        bands += n;
        const minR = state.params.minRemnant || 0;
        sh.remnants = (sh.free || []).filter(r => r.w >= minR && r.h >= minR)
          .sort((a, b) => b.w * b.h - a.w * a.h);
      });
    });
    save(); render();
    const overSet = {}; over.forEach(l => overSet[l] = 1);
    const skippedOnly = skipped.filter(l => !overSet[l]);
    const msgs = [];
    if (bands) msgs.push('已按锯台方式重建 ' + bands + ' 条行带（系统排版图=锯台样图）');
    if (skippedOnly.length) msgs.push(skippedOnly.length + ' 张板无法自动归一（几何冲突，已保留手动序）：' + skippedOnly.slice(0, 4).join('、') + (skippedOnly.length > 4 ? '…等' + skippedOnly.length + '张' : ''));
    if (over.length) msgs.push(over.length + ' 张板内容总高超界（导入锯台会显示异常）——请点「一键排版全部」重新排版：' + over.slice(0, 4).join('、') + (over.length > 4 ? '…等' + over.length + '张' : ''));
    toast(msgs.length ? msgs.join('；') : '所有行带已经是锯台序，无需归一');
  };
  $('btnFilter').onclick = filterDialog;
  /* M1-40 板件搜索定位：回车跳到命中板件所在大板（自动展开组、卡片闪烁高亮、选中件），再按回车跳下一个 */
  $('npSearch').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = this.value.trim().toLowerCase();
    if (!q) return;
    /* M1-49 同步管理系统修复：每次回车按当前布局重新扫描——旧实现按关键词缓存命中结果，
       重排/挪件后缓存不失效 → 定位到老板。state.search 只留「上一个关键词+序号」供连按回车跳下一个。 */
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
      /* M1-40 命中板件高亮：黄色填充 + 闪烁几次（4 秒后自动取消） */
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
  /* M1-40 窗口尺寸变化：防抖后重渲染卡片，排版图随卡片宽度自适应 */
  let _rzT = null;
  window.addEventListener('resize', function () {
    if (_rzT) clearTimeout(_rzT);
    _rzT = setTimeout(function () { if (state.groups && state.groups.length) render(); }, 350);
  });

  /* 对纹排版总开关（工具栏按钮，随时切换） */
  function updateGrainBtn() {
    const b = $('btnGrain');
    const on = !!state.params.grainCluster;
    b.textContent = on ? '🏳️‍🗨️ 对纹排版：开' : '🚫 对纹排版：关';
    b.style.opacity = on ? '1' : '0.55';
    b.title = on ? '对纹排版已开启：备注含「对纹N」的组自动同板相邻。点击关闭' : '对纹排版已关闭：所有板件按普通单件排版。点击开启';
  }
  $('btnGrain').onclick = function () {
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
  updateGrainBtn();

  $('btnParams').onclick = function () {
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
    $('paramModal').className = 'modal show';
  };
  $('pCancel').onclick = function () { $('paramModal').className = 'modal'; };
  $('pOk').onclick = function () {
    state.params.kerf = Math.max(0, parseFloat($('pKerf').value) || 4.5);
    state.params.minRemnant = Math.max(0, parseFloat($('pRem').value) || 0);
    state.params.trim = Math.max(0, parseFloat($('pTrim').value) || 0);
    state.params.rotatable = $('pRot').checked;
    state.params.grainCluster = $('pGrainCluster').checked;
    state.params.lockFill = $('pLockFill').checked;
    state.params.avoidMove = $('pAvoid').checked;
    state.params.fillFull = $('pFillFull').checked;   /* M1-73：满板优先 */
    state.params.sheetGrain = $('pGrainDir').value === 'short' ? 'short' : 'long';
    rememberParams();   /* M1-73：整套参数存本机——新建/导入新单默认用这套（跨订单记忆） */
    updateGrainBtn();
    const newGrouping = $('pGroup').value;
    const regroup = newGrouping !== state.params.grouping && state.groups.length;
    state.params.grouping = newGrouping;
    $('paramModal').className = 'modal';
    if (regroup) {
      const allParts = [];
      state.groups.forEach(g => allParts.push.apply(allParts, g.parts));
      state.groups = Importer.groupParts(allParts, newGrouping).map(function (gg) {
        const maxL = Math.max.apply(null, gg.parts.map(p => p.L));
        const maxW = Math.max.apply(null, gg.parts.map(p => p.W));
        return Object.assign(gg, {
          boards: [{ L: Math.max(2440, maxL), W: Math.max(1220, maxW), label: Math.max(2440, maxL) + '×' + Math.max(1220, maxW), active: true }],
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

  $('btnExportExcel').onclick = function () {
    if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果'); return; }
    PrintView.exportExcel(state.groups, state.orderName, { defaultGrainDir: state.params.sheetGrain });
  };
  $('btnPrintLayout').onclick = function () { $('layoutModal').className = 'modal show'; };
  $('lyCancel').onclick = function () { $('layoutModal').className = 'modal'; };
  $('lyOk').onclick = function () {
    const scope = $('lyScope').value;
    const nos = sheetNos();
    const sheets = [];
    state.groups.forEach(function (g) {
      if (scope === 'group' && g.key !== state.openKey) return;
      (g.sheets || []).forEach(function (sh, si) {
        // 标签用全局编号（与电子锯样图 1..N 一致），打印页可直接对照
        // M1-38：手动序板在排版图标题上标注，车间据此在锯台手动调整切割顺序
        const mm = (sh.parts || []).length > 1 ? Nesting.sawOrderMismatch(sh, state.params.kerf) : 0;
        sheets.push({ label: '第' + nos.map[g.key + '|' + si] + '张/共' + nos.totals[nos.devOf[g.key + '|' + si]] + '张（本组第' + (si + 1) + '张）' + (mm ? ' ⚠手动序' : ''), specText: sh.L + '×' + sh.W + (g.thickness ? '×' + g.thickness : ''), util: sh.util, parts: sh.parts, remnants: sh.remnants, groupName: g.key, L: sh.L, W: sh.W, grainDir: grainDirFor(g, sh), grainText: '纹:沿' + ((sh.grainDir || state.params.sheetGrain || 'long') === 'short' ? sh.W : sh.L) + (sh.sheetTag ? '｜' + sh.sheetTag : '') });
      });
    });
    if (!sheets.length) { toast('没有可打印的排版图'); return; }
    $('layoutModal').className = 'modal';
    Labels.printHTML(PrintView.buildLayoutDoc(sheets, state.orderName));
  };
  $('btnPrintLabels').onclick = function () { $('labelModal').className = 'modal show'; };
  $('lbCancel').onclick = function () { $('labelModal').className = 'modal'; };
  let lbBusy = false;
  $('lbOk').onclick = function () {
    if (lbBusy) { toast('正在生成标签，请稍候…'); return; }
    const scope = $('lbScope').value;
    const scopeG = scope === 'group' ? state.openKey : null;
    // 与「导出豪德SAW包」完全同一渲染器（LabelJpg）：打印出的标签与 SAW 包 labels/*.jpg 版式一致
    // 已排板件用排版后的实际开料尺寸（含旋转后的 w/h），未排板件用清单行尺寸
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
        if (removed.has(row.id)) return; // 手动移出的不出标签
        if (exclAll.has(row.id)) return; // 被筛选排除的件不出标签（与排版/SAW口径一致）
        if (scope === 'sel' && row.id !== selPid) return;
        const placed = placedMap[row.id];
        if (scope === 'placed' && !placed) return;
        const og = placedOwner[row.id] || g; // 跨组移入件：材质/厚度取它所在板的组（与 SAW 导出一致）
        if (scope === 'group') {
          // 本组的板件，或排在当前组板上的外来件
          if (g.key !== scopeG && og.key !== scopeG) return;
        }
        jobs.push({ row: row, p: placed || { w: row.L, h: row.W }, g: og });
      });
    });
    if (!jobs.length) { toast('该范围内没有板件'); return; }
    $('labelModal').className = 'modal';
    // 分块渲染（每块约 40ms 让出主线程），期间提示进度，避免几百张一次画完卡死页面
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
      } catch (err) { lbBusy = false; toast('标签生成失败：' + err.message); return; }
      if (i < jobs.length) { toast('正在生成标签 ' + i + ' / ' + jobs.length + ' …'); setTimeout(next, 0); return; }
      lbBusy = false;
      Labels.printHTML(Labels.buildImgDoc(imgs));
      toast('已发送 ' + imgs.length + ' 张标签到打印（与 SAW 包标签同版式）');
    })();
  };

  // 导出豪德 SAW 包（.SAW + labels/*.jpg 打成 zip）
  $('btnSaw').onclick = function () {
    if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果'); return; }
    if (typeof JSZip === 'undefined') { toast('缺少打包组件'); return; }
    const batch = (state.orderName || '批次').slice(0, 40);
    const opts = { batchName: batch, kerf: state.params.kerf, trim: state.params.trim, fileName: batch + '.SAW' };
      /* M1-39 按设备过滤：SAW 只导出「电子锯」大板 */
      const exportGroups = state.groups
        .map(g => Object.assign({}, g, { sheets: (g.sheets || []).filter(sh => sheetDev(g, sh) === 'saw') }))
        .filter(g => (g.sheets || []).length);
      const cncExcluded = state.groups.reduce((n, g) => n + (g.sheets || []).filter(sh => sheetDev(g, sh) !== 'saw').length, 0);
      if (!exportGroups.length) { toast('没有「电子锯」大板可导出 — 点大板卡片的「设备」按钮调整归属', 1); return; }
      /* M1-31 导出自检：行带还原超出修边后可用区的板，锯台上会显示空排版图 */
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
            manualList.push(sheetNoStr(g.key, si));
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
      if (!(blob instanceof Blob)) { toast('生成失败：' + (blob && blob.message || blob)); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = batch + '_SAW包.zip';
      a.click();
      toast('SAW包已生成。⚠ 校验码为占位值，请先在豪德锯上试导入；若被拒请把生成文件发我分析');
    });
  };

  $('btnSave').onclick = function () {
    save();
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.orderName || '排版项目') + '.json';
    a.click();
  };

  /* M1-40 第二批：恢复布局快照（恢复前当前状态也自动存一帧，可再退回来） */
  $('btnSnap').onclick = function () {
    const snaps = state.snapshots || [];
    if (!snaps.length) { toast('还没有布局快照 —— 「排版/一键排版全部/重排本板/锯台序归一」等重排动作前会自动存一帧'); return; }
    const dlg = document.createElement('div');
    dlg.innerHTML = '<div class="np-snapdlg" id="snapDlg" style="position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:9999;display:flex;align-items:center;justify-content:center">' +
      '<div style="background:#fff;border-radius:8px;padding:18px;width:520px;max-height:70vh;overflow:auto;box-shadow:0 8px 30px rgba(0,0,0,.2)"><h3 style="margin:0 0 8px">⟲ 恢复布局快照</h3>' +
      '<p style="color:#6b7a8d;font-size:12px;margin:0 0 8px">快照=重排动作前的完整布局（随项目保存）。恢复前当前布局也会自动存一帧，恢复错了还能退回来。</p>';
    snaps.forEach(function (s, i) {
      dlg.innerHTML += '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #eee">' +
        '<div style="flex:1"><b>' + s.label + '</b><br><span style="color:#6b7a8d;font-size:12px">' + s.t + ' · ' +
        (s.groups || []).reduce((n, g) => n + (g.sheets || []).length, 0) + ' 张板</span></div>' +
        '<button class="btn sm" data-snap-i="' + i + '">恢复到这一帧</button></div>';
    });
    dlg.innerHTML += '<div style="margin-top:10px;text-align:right"><button class="btn" id="snapClose">关闭</button></div></div></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#snapClose').onclick = function () { dlg.remove(); };
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg) { dlg.remove(); return; }
      const b = e.target.closest ? e.target.closest('button[data-snap-i]') : null;
      if (!b) return;
      const snap = snaps[+b.getAttribute('data-snap-i')];
      if (!snap) return;
      if (!confirm('确定恢复到「' + snap.label + '」（' + snap.t + '）？\n\n当前布局会先自动存一帧快照，恢复错了可再退回。')) return;
      pushSnapshot('恢复布局前（保护现场）');
      state.groups = JSON.parse(JSON.stringify(snap.groups));
      state.openKey = null; sel = null;
      save(); render();
      dlg.remove();
      toast('已恢复到「' + snap.label + '」（' + snap.t + '）的布局 — 当前状态也已存为快照');
    });
  };

  /* 一键下载全部：SAW + labels + 锯切清单Excel + 排版图PDF + 项目文件 → 一个 zip，解压即得完整文件夹 */
  let dlRunning = false;
  function dlFmt(s) { s = Math.round(s); return s >= 60 ? Math.floor(s / 60) + '分' + (s % 60) + '秒' : s + '秒'; }
  $('btnDownloadAll').onclick = async function () {
    if (dlRunning) { toast('正在生成中，请稍候…'); return; }
    if (!state.groups.some(g => (g.sheets || []).length)) { toast('还没有排版结果，请先排版'); return; }
    if (typeof JSZip === 'undefined' || typeof PdfGen === 'undefined') { toast('缺少打包组件'); return; }
    const batch = (state.orderName || '订单').slice(0, 40);
    const t0 = Date.now();
    dlRunning = true;
    $('btnDownloadAll').disabled = true;
    $('dlModal').className = 'modal show';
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
      $('btnDownloadAll').disabled = false;
      $('dlErr').textContent = '生成失败：' + (err && err.message ? err.message : err);
      $('dlErr').style.display = 'block';
      $('dlFoot').style.display = 'flex';
    }
    $('dlClose').onclick = function () { $('dlModal').className = 'modal'; };

    try {
      setOverall(2, '准备排版数据…');
      // 排版图页数据（与打印排版图同源）；标签用全局编号（与电子锯样图 1..N 一致）
      const nosPdf = sheetNos();
      /* M1-39 按设备过滤：一键下载包=给锯台开工的整套资料，只含「电子锯」大板 */
      const exportGroups = state.groups
        .map(g => Object.assign({}, g, { sheets: (g.sheets || []).filter(sh => sheetDev(g, sh) === 'saw') }))
        .filter(g => (g.sheets || []).length);
      if (!exportGroups.length) throw new Error('没有「电子锯」大板可导出');
      const sheets = [];
      exportGroups.forEach(function (g) {
        (g.sheets || []).forEach(function (sh, si) {
          // M1-38：手动序板在 PDF 排版图标题上标注
          const mm = (sh.parts || []).length > 1 ? Nesting.sawOrderMismatch(sh, state.params.kerf) : 0;
          sheets.push({ label: '第' + nosPdf.map[g.key + '|' + si] + '张/共' + nosPdf.totals.saw + '张（本组第' + (si + 1) + '张）' + (mm ? ' ⚠手动序' : ''), specText: sh.L + '×' + sh.W + (g.thickness ? '×' + g.thickness : ''), util: sh.util, parts: sh.parts, remnants: sh.remnants, groupName: g.key, L: sh.L, W: sh.W, grainDir: grainDirFor(g, sh) });
        });
      });

      // 1) Excel 字节
      setOverall(4, '生成锯切清单 Excel…');
      let xlsxData;
      try { xlsxData = XLSX.write(PrintView.buildWorkbook(exportGroups, state.orderName, { defaultGrainDir: state.params.sheetGrain }), { bookType: 'xlsx', type: 'array' }); }
      catch (e) { throw new Error('锯切清单 Excel 生成失败：' + e.message); }
      // 2) 项目文件
      const jsonData = JSON.stringify(state);

      // 3) 排版图 PDF（逐页顺序渲染，阶段权重 5%~45%）
      const pdfBlob = await PdfGen.buildLayoutPdf(sheets, state.orderName, function (sh) {
        return PrintView.sheetSvg(sh, sh.L > 2600 ? 0.155 : 0.175, true, sh.grainDir);   /* M1-75 纹路箭头 */
      }, function (d, t) {
        setOverall(5 + 40 * d / t, '生成排版图 PDF：第 ' + d + ' / ' + t + ' 页');
      });

      // 4) 组装 zip：SAW + labels（阶段权重 45%~95%），打包压缩（95%~100%）
      setOverall(45, '组装 SAW 与标签图片…');
      const zip = new JSZip();
      zip.file(batch + '_锯切清单.xlsx', xlsxData);
      zip.file(batch + '_排版图.pdf', pdfBlob);
      zip.file(batch + '_项目.json', jsonData);
      const opts = { batchName: batch, kerf: state.params.kerf, trim: state.params.trim, fileName: batch + '.SAW', zip: zip };
      /* M1-31 导出自检（一键下载同样把关） */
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

      // 5) 下载
      setOverall(100, '✅ 生成完成，已开始下载');
      $('dlFoot').style.display = 'flex';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zipBlob);
      a.download = batch + '_一键下载.zip';
      a.click();
      toast('已生成：解压后一个文件夹包含 SAW+labels+锯切清单+排版图PDF+项目文件');
    } catch (e) {
      fail(e);
    } finally {
      dlRunning = false;
      $('btnDownloadAll').disabled = false;
    }
  };

  $('btnOpen').onclick = function () { $('projInput').click(); };
  $('projInput').onchange = function (e) {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = function (ev) {
      try {
        const s = JSON.parse(ev.target.result);
        if (!s.groups) throw new Error('文件格式不对');
        Object.assign(state, s);
        if (!Array.isArray(state.snapshots)) state.snapshots = [];
        Importer.sortGroups(state.groups);   // M1-34 项目文件按新材质优先级重排
        save(); render(); toast('项目已打开');
      } catch (err) { toast('打开失败：' + err.message); }
    };
    r.readAsText(f);
    e.target.value = '';
  };

  /* 侧栏与板件卡片（事件委托） */
  document.body.addEventListener('change', function (e) {
    const inp = e.target.closest('.sh-tag-in');
    if (!inp) return;
    const g = state.groups.find(x => x.key === inp.getAttribute('data-key'));
    const sh = g && g.sheets[parseInt(inp.getAttribute('data-si'), 10)];
    if (!sh) return;
    sh.sheetTag = inp.value.trim();
    dirty = true; save();
  });
  document.body.addEventListener('click', function (e) {
    const t = e.target;
    // 分组头
    const grpH = t.closest('.grp-h');
    if (grpH) {
      const key = grpH.parentElement.getAttribute('data-key');
      state.openKey = state.openKey === key ? null : key;
      render(); return;
    }
    const actEl = t.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.getAttribute('data-act');
    const gKey = actEl.getAttribute('data-key');
    const si = actEl.getAttribute('data-si') != null ? parseInt(actEl.getAttribute('data-si'), 10) : null;
    const idx = actEl.getAttribute('data-i') != null ? parseInt(actEl.getAttribute('data-i'), 10) : null;
    if (!act) return;
    const g = state.groups.find(x => x.key === gKey);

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
    if (act === 'specDel') { g.boards.splice(idx, 1); save(); render(); return; }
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
      g.movedOut = (g.movedOut || []).filter(x => x !== pid); // 剪切后放弃粘贴的件也从剪贴账里放回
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
    if (act === 'specLib') { openSpecLib(g.key); return; }
    if (act === 'cutToggle') {
      const sh = g.sheets[si];
      sh.cut = !sh.cut;
      save(); render();
      toast(sh.cut ? ('✅ ' + sh.label + ' 已标记开料完成（记录已保存项目）') : ('☐ ' + sh.label + ' 已改回未开料'));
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
        grainDir: state.params.sheetGrain || 'long', locked: true, cut: false,
      });
      g.sheets.forEach(function (s2, i2) { s2.label = '第' + (i2 + 1) + '张'; });
      save(); render();
      toast('已新增空白大板（自动锁定）：把对纹件剪切/移动到这张板上，再重排其它板互不影响');
      return;
    }
    if (act === 'sheetLock') {
      const sh = g.sheets[si]; sh.locked = !sh.locked;
      sh.parts.forEach(p => { p.locked = sh.locked; });
      save(); render(); return;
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
      /* M1-40 剪切件保护：这块板上还有剪切待粘贴的虚线框件时先不允许删——防「剪切件找不回」 */
      const nClip = clipList().filter(c => c.ghost.gKey === g.key && c.ghost.si === si).length;
      if (nClip) { toast('这块板还有 ' + nClip + ' 件剪切中的板件（虚线框）——先「📋粘贴」到别的板，或点统计栏「全部放回」，再删除'); return; }
      if (sh.parts.length && !confirm('⚠ 此板还有 ' + sh.parts.length + ' 块小板！\n删除后这些小板会退回「未排版件」列表，需要重新安排后才能开料，否则会漏板。\n\n确认删除此板？')) return;
      // 板件退回未排（跨组移入的件退回其源组）
      sh.parts.forEach(function (p) {
        const owner = state.groups.find(x => (x.parts || []).some(pp => pp.id === p.pid)) || g;
        if ((owner.movedOut || []).includes(p.pid)) return; // 源组已标记移出，对账逻辑会处理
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
  });

  // 板件点击选择：只更新高亮和面板，不整页重绘（全部重绘几十张 SVG 会卡）
  document.body.addEventListener('click', function (e) {
    const r = e.target.closest('.sh-part-rect');
    if (!r) return;
    const holder = r.closest('.sh-svg');
    sel = { gKey: holder.getAttribute('data-key'), sheetIdx: parseInt(holder.getAttribute('data-si'), 10), partId: r.getAttribute('data-id') };
    refreshSelection();
  });

  // 点击剪切幽灵框 → 取消剪切，板件放回原位
  document.body.addEventListener('click', function (e) {
    const gr = e.target.closest('.sh-ghost-rect');
    if (!gr) return;
    cancelCut(gr.getAttribute('data-pid'));
  });

  /* ---------------- 鼠标拖动小板（同板内自由挪动，松手校验重叠） ---------------- */
  let drag = null;
  document.body.addEventListener('pointerdown', function (e) {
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
  /** 磁性吸附：在阈值内把拖动坐标吸附到大板边缘/中心与其他板件边缘/中心。返回 {v, guide} 或 null */
  /* M1-40 吸附留锯缝（用户 2026-12-15 确认）：紧贴候选改为留 kerf 间距——0 缝吸附会造成
     「视觉空位实际差锯缝」的陷阱（41→42 挪件事故根因之一）。tr/kerf 缺省 0 兼容旧调用。 */
  function snapAxis(v, size, limit, others, key, tol, tr, kerf) {
    tr = Math.max(0, tr || 0); kerf = Math.max(0, kerf || 0);
    const cands = [{ v: tr, g: tr }, { v: limit - tr - size, g: limit - tr }, { v: (limit - size) / 2, g: limit / 2 }];
    for (const q of others) {
      const a = q[key], s = q[key === 'x' ? 'w' : 'h'];
      cands.push({ v: a, g: a });                                 // 我的左边对齐它的左边
      cands.push({ v: a + s + kerf, g: a + s + kerf });           // 我的左边贴它的右边——留锯缝
      cands.push({ v: a - kerf - size, g: a - kerf });            // 我的右边贴它的左边——留锯缝
      cands.push({ v: a + s - size, g: a + s });                  // 我的右边对齐它的右边
      cands.push({ v: a + s / 2 - size / 2, g: a + s / 2 });      // 中心对中心
    }
    let best = null;
    for (const c of cands) {
      const d = Math.abs(c.v - v);
      if (d <= tol && (!best || d < best.d)) best = { v: Math.round(c.v), g: c.g, d: d };
    }
    return best;
  }
  /** 拖动辅助层：对齐参考线（橙虚线）+ 坐标提示框 */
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
      /* M1-40 补充7（用户 2026-12-15 确认：对纹以手动调整为准）：拖动不再弹确认窗，
         行带序不一致由卡片「⚠手动序」标识提醒车间。 */
      drag.started = true;
      document.body.classList.add('dragging');
      // 被拖板件提到最上层并半透明，保证拖动全程可见
      const svgEl0 = drag.gEl.ownerSVGElement;
      svgEl0.appendChild(drag.gEl);
      drag.gEl.setAttribute('opacity', '0.75');
      ensureDragHelpers(svgEl0);
    }
    e.preventDefault();
    drag.lastCX = e.clientX; drag.lastCY = e.clientY;   // M1-40 跨板拖拽：记录指针位置供 dragUp 判定目标卡
    const svgEl = drag.gEl.closest('svg');
    const rect = svgEl.getBoundingClientRect();
    const pxPerMm = (rect.width - 12) / drag.sh.L; // 交互图左右 pad 各 6px
    const dx = (e.clientX - drag.startX) / pxPerMm;
    const dy = (e.clientY - drag.startY) / pxPerMm;
    let nx = Math.round(drag.origX + dx), ny = Math.round(drag.origY + dy);
    // 磁性吸附：靠近其他板件/大板的边缘与中心时自动对齐（紧贴候选留锯缝）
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
    // 实时反馈：合法=绿框，重叠=红框
    const bad = dragOverlap(drag.sh, drag.p, nx, ny);
    const rEl = drag.gEl.querySelector('.sh-part-rect');
    rEl.setAttribute('stroke', bad ? '#d4380d' : '#2e7d32');
    rEl.setAttribute('stroke-width', '1.6');
    // 对齐参考线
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
    // 坐标提示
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
  function crossSheetDrop(d, cardEl) {
    refreshSheetCard(d.g, d.si);
    const m = /^shc-(\d+)-(\d+)$/.exec(cardEl.id || '');
    const tg = m && state.groups[+m[1]];
    const tsi = m ? +m[2] : -1;
    const tsh = tg && tg.sheets[tsi];
    if (!tsh) { toast('拖放目标不是大板排版图，已弹回原位'); return; }
    if (tg.key === d.g.key && tsi === d.si) return;
    const owner0 = ownerGroupOf(d.p.pid, d.g);
    const op = ((owner0 && owner0.parts) || []).find(x => x.id === d.p.pid) || findSrcAll(d.p.pid) || d.p;
    const item = { id: d.p.id, pid: d.p.pid, name: d.p.name, L: op.L, W: op.W, grain: op.grain, grainGroup: op.grainGroup || d.p.grainGroup || '', data: op.data };
    /* M1-40 补充7（用户 2026-12-15 确认：对纹以手动调整为准）：跨板不再弹确认窗，
       成功提示里保留对纹检查提醒。 */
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
    if (unlockUsed) tsh.locked = false;
    d.sh.parts = d.sh.parts.filter(x => x.id !== d.p.id);
    renestSheetAt(d.g, d.si);
    const owner = ownerGroupOf(d.p.pid, d.g);
    if (tg.key !== owner.key) {
      if (!(owner.movedOut || []).includes(d.p.pid)) (owner.movedOut = owner.movedOut || []).push(d.p.pid);
    } else if (owner.movedOut) {
      owner.movedOut = owner.movedOut.filter(x => x !== d.p.pid);
    }
    if (unlockUsed) tsh.locked = false;
    tsh.parts = trial.parts; tsh.free = trial.free; tsh.remnants = trial.remnants;
    tsh.util = trial.util; tsh.usedArea = trial.usedArea; tsh.waste = trial.waste;
    sel = null; save(); render();
    toast('已把「' + d.p.name + '」拖到「' + tg.key + '」' + sheetNoStr(tg.key, tsi) +
      (unlockUsed ? '（已解锁目标板全部锁定件并整板重排）' : '') + (item.grainGroup ? '（对纹件跨板，注意对纹检查）' : ''));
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
  function dragUp() {
    if (!drag) { dragEnd(); return; }
    const d = drag;
    drag = null;
    dragEnd();
    if (!d.started || d.aborted) return; // 只是点击选中，未发生拖动
    /* M1-40 跨板拖拽：指针深入另一张大板排版图 ≥40px → 直接移动过去（管线与移动对话框一致） */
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
         原样，目标件弹回、被挤件归位），不再退回未排清单，直接提醒。 */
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
        (evicted.length ? '；「' + evicted.map(x => x.name).join('、') + '」让位后放不下，已退回未排清单（点「排版此组」补排）' : '') +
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

  /* ---------------- 双击旋转 90° ---------------- */
  document.body.addEventListener('dblclick', function (e) {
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

  /* ---------------- 键盘：Ctrl+X 剪切 / Ctrl+V 粘贴 ---------------- */
  document.addEventListener('keydown', function (e) {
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

  /** 轻量刷新：切换选中板件的高亮 + 板件面板，不动排版图 DOM */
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

  /* 板件面板按钮 */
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
  };
  $('ppRemove').onclick = function () {
    const ctx = findSel(); if (!ctx) return;
    if (ctx.p.grainGroup && !confirm('「' + ctx.p.name + '」属于对纹组「' + ctx.p.grainGroup + '」。\n移出后该组纹路将不连续，且此件会退回未排清单。\n\n确定移出？')) return;
    removePartFromSheet(ctx, true);
    sel = null; save(); render();
    toast('已移出到未排（可在未排列表恢复）');
  };
  /* M1-40 去向切换：电子锯⇄雕刻机——件进目标组待排版清单（g.pending），排版该组即排入新板 */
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
    const op = ((owner && owner.parts) || []).find(x => x.id === ctx.p.pid) || findSrcAll(ctx.p.pid) || ctx.p;
    if (!(isFinite(+op.L) && isFinite(+op.W))) { toast('去向切换失败：找不到「' + ctx.p.name + '」的清单行（尺寸缺失），请重新导入清单'); return; }
    tg.pending = tg.pending || [];
    tg.pending.push({
      id: ctx.p.pid, name: ctx.p.name, L: +op.L, W: +op.W,
      grain: op.grain || '', grainGroup: op.grainGroup || '', qty: 1,
      data: Object.assign({}, op.data || {}, { route: target }),
    });
    if (!(owner.movedOut || []).includes(ctx.p.pid)) (owner.movedOut = owner.movedOut || []).push(ctx.p.pid);
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    renestSheetAt(ctx.g, ctx.si);
    sel = null; save(); render();
    toast('「' + ctx.p.name + '」去向已改为「' + target + '」，进了该组待排版清单 — 点该组「排版此组」或「一键排版全部」排入新板');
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
    const tg = state.groups.find(x => x.key === t.gKey);
    const tsh = tg && tg.sheets[t.si];
    if (!tsh) return;
    // 用板件原始属性（含纹理/旋转例外），锁定标志不带走
    const op = ctx.g.parts.find(x => x.id === ctx.p.pid) || findSrcAll(ctx.p.pid) || ctx.p;
    const item = { id: ctx.p.id, pid: ctx.p.pid, name: ctx.p.name, L: op.L, W: op.W, grain: op.grain, grainGroup: op.grainGroup || ctx.p.grainGroup || '', data: op.data };
    // 干跑验证：目标板（保持锁定件不动）能否装下；放不下 → 救援（试算全解锁）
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
    // 从源板移除并重排
    ctx.sh.parts = ctx.sh.parts.filter(x => x.id !== ctx.p.id);
    renestSheetAt(ctx.g, ctx.si);
    // 跨组移动：记到板件所属组的账上（移入件二次移动时归属不变），重排时该组不再包含此件
    const owner = ownerGroupOf(ctx.p.pid, ctx.g);
    if (tg.key !== owner.key) {
      if (!(owner.movedOut || []).includes(ctx.p.pid)) (owner.movedOut = owner.movedOut || []).push(ctx.p.pid);
    } else if (owner.movedOut) {
      // 移回了所属组：清掉记账
      owner.movedOut = owner.movedOut.filter(x => x !== ctx.p.pid);
    }
    // 目标板应用试排结果
    tsh.parts = trial.parts; tsh.free = trial.free; tsh.remnants = trial.remnants;
    tsh.util = trial.util; tsh.usedArea = trial.usedArea; tsh.waste = trial.waste;
    sel = null; save(); render();
    toast('已移动到「' + tg.key + ' · ' + sheetNoStr(tg.key, t.si) + '」' + (unlockUsed ? '（已解锁目标板全部锁定件并整板重排）' : ''));
  };

  /* 整板并入：把一张板的全部板件试排进另一张板，全部装得下才执行（源板删除） */
  function mergeSheet(srcG, srcSi, dstG, dstSi) {
    const srcSh = srcG.sheets[srcSi], dstSh = dstG.sheets[dstSi];
    if (!srcSh || !dstSh) { toast('目标板不存在'); return; }
    if (srcG.key === dstG.key && srcSi === dstSi) return;
    const extra = srcSh.parts.map(p => ({
      id: p.id, pid: p.pid, name: p.name, L: p.L, W: p.W, grain: p.grain, data: p.data,
    }));
    if (!extra.length) { toast('该板没有板件'); return; }
    // 干跑：目标板锁定件保持原位，其余重排 + 并入源板全部板件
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
    // 应用试排结果
    dstSh.parts = trial.parts; dstSh.free = trial.free; dstSh.remnants = trial.remnants;
    dstSh.util = trial.util; dstSh.usedArea = trial.usedArea; dstSh.waste = trial.waste;
    // 跨组：按板件所属组记账（移入件经过中转也归属清晰）
    srcSh.parts.forEach(p => {
      const owner = ownerGroupOf(p.pid, srcG);
      if (owner.key === dstG.key) {
        // 并回了所属组：清掉旧记账
        if (owner.movedOut) owner.movedOut = owner.movedOut.filter(x => x !== p.pid);
        return;
      }
      if (!(owner.movedOut || []).includes(p.pid)) (owner.movedOut = owner.movedOut || []).push(p.pid);
    });
    // 删除源板并重编号
    srcG.sheets.splice(srcSi, 1);
    srcG.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    dstG.sheets.forEach((s2, i2) => { s2.label = '第' + (i2 + 1) + '张'; });
    sel = null; save(); render();
    toast('已整板并入「' + dstG.key + ' · ' + dstSh.label + '」，原板已删除（少用一张板）');
  }

  /* 启动 */
  load();
  // 版本号（发布版由 build_release.js 注入 window.APP_VERSION，开发版显示"开发版"）
  try {
    const av = $('appVer');
    if (av) av.textContent = window.APP_VERSION || '开发版';
  } catch (e) { /* 略 */ }
  render();
})();
