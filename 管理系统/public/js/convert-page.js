/* ============================================================
 * convert-page.js — 📄 清单转换模块（M1-17）
 * 新版拆单 CSV 样表 → 系统标准清单（可导入）+ 雕刻机清单（原格式子集）
 * 规则引擎移植自 V5 分类转换工具；规则存服务端 settings（cv_rules），admin 可编辑
 * 依赖：ConvertEngine(convert-engine.js) / XLSX / __gbkEncode(gbk.js) / 全局 me
 * ============================================================ */
(function () {
  'use strict';

  /* 规则编辑器可选列：CSV 标准 32 列 + 计算列（开料长度/开料宽度） */
  const EDIT_COLS = ['板号', '项目地址', '房间', '柜体', '板件名称', '材质', '颜色', '成品长度', '成品宽度', '厚度', '数量', '成品面积(㎡)', '纹理', '开门方向', '板件备注', '对纹组', '前封边', '后封边', '左封边', '右封边', '异形', '板件条码', '客户', '房间备注', '板件名称(不含房间柜体)', '订单备注', '孔槽数量', '门板', '铰链数据', '高光板', '特殊工艺', '订单号', '开料长度', '开料宽度'];
  const OPS = [['>=', '≥ 大于等于'], ['>', '＞ 大于'], ['<=', '≤ 小于等于'], ['<', '＜ 小于'], ['==', '＝ 等于'], ['contains', '包含'], ['notcontains', '不包含'], ['empty', '为空'], ['notempty', '不为空']];

  const state = { csvName: '', csvText: '', result: null, rules: null, root: null, me: null,
    overrides: new Map(),          // 手动改判：ri(板件行号) → catId（与 V5 manual 同款；改规则重排后保留，换文件清空）
    filter: { route: '全部', kw: '' },
    conds: [], condLogic: 'and', filterOpen: false,   /* M1-108 多条件筛选（对标分拣打包） */
    onlyManual: false, routeRestore: null,            /* M1-109 恢复上次定线结果 + 只看手工调整 */
    cols: null, colFilters: {}, _dragCol: null, _cfTimer: null,
    supplementOrder: null };       // M1-60 补单产线调整 / M1-81 普通订单定产线：{id, order_no, csvText, csvName, onApplied, mode:'route'}
  let cvRenderSeq = 0;             /* M1-93 切页渲染序号：作废旧 open() 的异步回调并清理拖放监听 */

  function $(id) { return state.root ? state.root.querySelector('#' + id) : null; }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function toast(msg, bad) {
    let t = document.getElementById('fms-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fms-toast'; document.body.appendChild(t); }
    t.textContent = msg; t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, 3600);
  }
  async function api(path, init) {
    /* M1-102：统一支持 { json } 简写（与 app.js 的 api 同口径），否则 fetch 忽略 json 字段发出空 body */
    const o = Object.assign({}, init || {});
    if (o.json != null) {
      o.body = JSON.stringify(o.json);
      o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
      delete o.json;
    }
    const r = await fetch(path, o);
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  }
  const isAdmin = () => state.me && state.me.role === 'admin';

  async function loadRules() {
    const d = await api('/api/convert/settings');
    if (d.rules) {
      try { return window.ConvertEngine.normalizeRules(JSON.parse(d.rules)); } catch (e) { toast('已存的规则解析失败，改用默认规则（' + e.message + '）', 1); }
    }
    return window.ConvertEngine.defaultRules();
  }

  async function open(main, me, opts) {
    const seq = ++cvRenderSeq;
    if (state._dragCleanup) { state._dragCleanup(); state._dragCleanup = null; }
    state.root = main;
    state.me = me || null;
    state.supplementOrder = (opts && opts.supplementOrder) || null;
    /* 每次进入清单转换页，清空上次残留的筛选条件（不存盘、不留旧值） */
    clearTimeout(state._cfTimer);
    state.colFilters = {}; state.conds = []; state.condLogic = 'and'; state.filterOpen = false;
    state.onlyManual = false; state.routeRestore = null;
    state.filter = { route: '全部', kw: '' };
    const isRoute = !!(state.supplementOrder && state.supplementOrder.mode === 'route');
    main.innerHTML = '<h2>📄 清单转换' + (state.supplementOrder ? (isRoute ? ' · 订单定产线' : ' · 补单产线调整') : '') + '</h2>' +
      '<div class="card"><p class="hint">' +
      (state.supplementOrder
        ? (isRoute
          ? '正在为订单 <b>' + esc(state.supplementOrder.order_no) + '</b> 定产线：按默认规则分好的去向可逐块改或勾选批量改，改好后点「✅ 确认定线」，即把最终去向回写进标准清单与分流 CSV 并记下定线标记。之后进排版按提示重新导入即可；原始清单与 AI 工具生成的报价单/生产单不受影响。'
          : '正在为补单 <b>' + esc(state.supplementOrder.order_no) + '</b> 调整产线：改好去向（单块下拉 / 勾选批量改）后点「📥 应用到此补单」，即按新去向重生成标准清单与分流 CSV。之后进排版按提示重新导入即可。')
        : '把拆单系统新导出的<b>样表 CSV</b> 转换成系统可导入的标准清单（开料长度/开料宽度自动算好），并按规则把板件分流：<b>电子锯</b>（随订单导入、开料排版出 SAW）与<b>雕刻机</b>（导出原格式 CSV 拿到雕刻机系统）。打包不受分流影响——订单导入的是全量清单。规则由管理员在此页编辑保存。') +
      '</p></div>' +
      '<div class="card"><div class="toolbar">' +
      '<input type="file" id="cv-file" accept=".csv" style="display:none">' +
      '<button class="btn primary" id="cv-pick">⬆ 选择样表 CSV</button>' +
      '<span class="hint">自动识别 GBK/UTF-8 编码</span><span style="flex:1"></span>' +
      '<button class="btn" id="cv-editrules">⚙ 编辑分流规则</button>' +
      '</div>' +
      '<div id="cv-drop" style="border:2px dashed #b8c4d0;border-radius:10px;padding:26px;text-align:center;cursor:pointer;background:#f8fafc"><b>⬆ 把样表 CSV 拖到这里</b><br><span class="hint">或点上方按钮选择文件（如 261204-195-…_样表下载.csv）</span></div>' +
      '</div>' +
      '<div id="cv-result"></div>' +
      '<div id="cv-rulepanel"></div>';

    state.rules = await loadRules();
    if (seq !== cvRenderSeq || state.root !== main) return;   /* 切页后丢弃过期响应 */
    const editRules = document.getElementById('cv-editrules');
    const drop = document.getElementById('cv-drop'), fi = document.getElementById('cv-file'), pick = document.getElementById('cv-pick');
    if (!drop || !fi || !pick) return;   /* 页面已被其它模块接管 */
    if (!isAdmin() && editRules) editRules.style.display = 'none';

    pick.onclick = () => fi.click();
    drop.onclick = () => fi.click();
    const onOver = e => { e.preventDefault(); drop.style.borderColor = '#2f6fed'; };
    const onLeave = () => { drop.style.borderColor = '#b8c4d0'; };
    const onDrop = e => {
      e.preventDefault(); drop.style.borderColor = '#b8c4d0';
      if (seq !== cvRenderSeq || state.root !== main) return;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
    };
    main.addEventListener('dragover', onOver);
    main.addEventListener('dragleave', onLeave);
    main.addEventListener('drop', onDrop);
    state._dragCleanup = () => {
      main.removeEventListener('dragover', onOver);
      main.removeEventListener('dragleave', onLeave);
      main.removeEventListener('drop', onDrop);
    };
    fi.onchange = () => { if (fi.files.length) handleFile(fi.files[0]); };
    if (editRules) editRules.onclick = () => renderRuleEditor();
    if (state.supplementOrder && state.supplementOrder.csvText) {
      await loadCsvText(state.supplementOrder.csvText,
        state.supplementOrder.csvName || (state.supplementOrder.order_no + '_补单.csv'),
        { checklistBuf: state.supplementOrder.checklistBuf });
    }
  }

  /* CSV 文本读取：UTF-8 优先，出现替换符 U+FFFD 则按 GBK 重解 */
  async function readCsvText(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let t = new TextDecoder('utf-8').decode(buf);
    if (t.includes('\uFFFD')) {
      try { t = new TextDecoder('gbk').decode(buf); } catch (e) { /* 保底 utf8 */ }
    }
    return t;
  }

  async function handleFile(f) {
    if (!/\.csv$/i.test(f.name)) { toast('请选择 .csv 文件（拆单系统导出的样表）', 1); return; }
    try {
      const text = await readCsvText(f);
      await loadCsvText(text, f.name);
    } catch (e) { toast('转换失败：' + e.message, 1); }
  }
  async function loadCsvText(text, name, opts) {
    state.csvName = name; state.csvText = text;
    clearTimeout(state._cfTimer);
    state.overrides = new Map();   // 换新文件，清空上一份的手动改判
    state.colFilters = {}; state.conds = []; state.condLogic = 'and'; state.filterOpen = false;
    state.onlyManual = false; state.routeRestore = null;
    state.filter = { route: '全部', kw: '' };   // 换文件也清空筛选条件
    state.result = window.ConvertEngine.run({ text: text, rules: state.rules });
    /* M1-109 定产线入口：先从已保存的标准清单还原上次最终去向，绝不默认按当前规则重分 */
    if (opts && opts.checklistBuf) {
      const rr = restoreFromChecklist(state.result, opts.checklistBuf);
      if (rr.restored) {
        state.overrides = rr.overrides;
        window.ConvertEngine.reclassify(state.result, state.overrides);
        state.routeRestore = { ok: true, manualN: state.overrides.size };
      } else {
        state.routeRestore = { ok: false, reason: rr.reason };
      }
    }
    renderResult();
    toast('转换完成：' + state.result.recs.length + ' 块板件，' + Object.entries(state.result.stats).map(([k, v]) => k + ' ' + v).join('、'));
  }

  /* M1-109 从已存标准清单 xlsx 还原上次定线的最终「开料去向」：
     行序与原始 CSV 一致，逐行与当前规则自动结果对比，不同的记为手动改判（overrides） */
  function restoreFromChecklist(result, buf) {
    if (!buf || !window.XLSX) return { restored: false, reason: 'no_file' };
    try {
      const wb = window.XLSX.read(new Uint8Array(buf), { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const aoa = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      if (!aoa || aoa.length < 2) return { restored: false, reason: 'empty' };
      const head = aoa[0].map(x => String(x == null ? '' : x).trim());
      const hi = head.indexOf(window.ConvertEngine.ROUTE_HEADER);
      if (hi < 0) return { restored: false, reason: 'no_col' };
      const rows = aoa.slice(1).filter(r => r && r.some(v => String(v == null ? '' : v).trim() !== ''));
      if (rows.length !== result.recs.length) return { restored: false, reason: 'row_mismatch', got: rows.length, want: result.recs.length };
      const byName = {};
      result.rules.categories.forEach(c => { byName[c.name] = c.id; });
      const ov = new Map();
      rows.forEach((row, i) => {
        const rec = result.recs[i];
        const nm = String(row[hi] == null ? '' : row[hi]).trim();
        const cid = byName[nm];
        if (cid && cid !== rec.catId) ov.set(String(rec.ri), cid);
      });
      return { restored: true, overrides: ov };
    } catch (e) { return { restored: false, reason: 'parse_error', error: e.message }; }
  }

  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function baseName() { return state.csvName.replace(/\.csv$/i, ''); }

  /* ================= 结果表格（全字段 + 列宽/列序/显隐 + 首行逐列筛选） ================= */

  const ROUTE_KEY = '开料去向';
  const COL_LABELS = { '长度': '开料长度', '宽度': '开料宽度' };   // 显示名（导出列名不变）
  const NUM_COLS = ['长度', '宽度', '厚度', '数量', '成品长度', '成品宽度', '产品板号'];
  const COLS_KEY = 'fms_cv_cols_v1';
  const isNumCol = k => NUM_COLS.includes(k);

  /* 列配置：顺序/隐藏/宽度（localStorage，跨电脑各存各的；新字段自动追加到尾部） */
  function loadColCfg(allKeys) {
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem(COLS_KEY) || 'null'); } catch (e) { }
    if (!cfg || !Array.isArray(cfg.order)) cfg = { order: allKeys.slice(), hidden: [], widths: {} };
    allKeys.forEach(k => { if (!cfg.order.includes(k)) cfg.order.push(k); });
    cfg.order = cfg.order.filter(k => allKeys.includes(k));
    if (!Array.isArray(cfg.hidden)) cfg.hidden = [];
    if (!cfg.widths || typeof cfg.widths !== 'object') cfg.widths = {};
    return cfg;
  }
  function saveColCfg() { try { localStorage.setItem(COLS_KEY, JSON.stringify(state.cols)); } catch (e) { } }
  function colVal(rec, key) {
    if (key === ROUTE_KEY) return catNameById(state.result, rec.catId);
    return rec.std[key];
  }

  /* 单列筛选：下拉选条件 + 填值（与规则编辑器同款算子）。数值列比较算子按数字比；
     '=' 数字按数值比、文本按去空格精确相等；包含/不包含支持逗号分隔=任一；为空/不为空不看值 */
  function matchOp(raw, op, value, numeric) {
    value = String(value == null ? '' : value).trim();
    if (op === 'empty' || op === 'notempty') {
      const isEmpty = raw == null || String(raw).trim() === '';
      return op === 'empty' ? isEmpty : !isEmpty;
    }
    if (!value) return true;   // 未填值 = 该列不筛选
    const s = String(raw == null ? '' : raw).trim();
    if (op === 'contains' || op === 'notcontains') {
      const kws = value.split(/[,，]/).map(k => k.trim().toLowerCase()).filter(Boolean);
      const hasEmpty = kws.indexOf('__EMPTY__') >= 0;
      const list = kws.filter(k => k !== '__EMPTY__');
      if (!hasEmpty && !list.length) return true;
      const hay = s.toLowerCase();
      const hit = (hasEmpty && s === '') || list.some(k => hay.includes(k));
      return op === 'contains' ? hit : !hit;
    }
    const num = parseFloat(s), target = parseFloat(value);
    const multiEq = op === '==' && /[,，]/.test(value);
    if (!isNaN(num) && !isNaN(target) && !multiEq) {
      switch (op) {
        case '>=': return num >= target;
        case '>': return num > target;
        case '<=': return num <= target;
        case '<': return num < target;
        default: return Math.abs(num - target) < 1e-9;
      }
    }
    /* M1-108 精确相等支持逗号分隔多值（表头整体筛选多选）+ __EMPTY__ 匹配空值 */
    if (op === '==') {
      const kws = value.split(/[,，]/).map(k => k.trim().toLowerCase()).filter(Boolean);
      const hasEmpty = kws.indexOf('__EMPTY__') >= 0;
      const list = kws.filter(k => k !== '__EMPTY__');
      return (hasEmpty && s === '') || list.some(k => s.toLowerCase() === k);
    }
    return false;   // 文本列配比较算子且不是数字 → 不命中
  }
  function recVal(rec, key) {
    let v = colVal(rec, key);
    if (key === '长度') v = Math.round((rec.cutL + rec.offL) * 1000) / 1000;
    else if (key === '宽度') v = Math.round((rec.cutW + rec.offW) * 1000) / 1000;
    return v;
  }
  function recMatchAll(rec, r, skipField) {
    const routeName = catNameById(r, rec.catId);
    if (state.filter.route !== '全部' && routeName !== state.filter.route) return false;
    const kw = state.filter.kw.trim().toLowerCase();
    if (kw) {
      const hay = (rec.std['模块名称'] + ' ' + rec.std['板件名称'] + ' ' + rec.std['材质'] + ' ' + rec.std['条形码'] + ' ' + rec.std['单元柜名称']).toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    if (state.onlyManual && !rec.manual) return false;   /* M1-109 只看手工调整过的板件 */
    const conds = (state.conds || []).filter(c => c.field && c.field !== skipField);
    if (!conds.length) return true;
    const rs = conds.map(c => matchOp(recVal(rec, c.field), c.op, c.val, isNumCol(c.field)));
    return state.condLogic === 'or' ? rs.some(Boolean) : rs.every(Boolean);
  }

  /* 下载/导入按钮区（renderResult 与手动改判后 refreshStatLine 共用） */
  function buildDlBar(r) {
    return '<button class="btn primary" id="cv-dl-full">⬇ 下载标准清单（导入系统用）</button>' +
      '<button class="btn primary" id="cv-import-order">' + (state.supplementOrder
        ? (state.supplementOrder.mode === 'route' ? '✅ 确认定线' : '📥 应用到此补单')
        : '📥 一键导入订单管理') + '</button>' +
      Object.keys(r.cncText).map(name => '<button class="btn" data-cnc="' + esc(name) + '">⬇ 下载' + esc(name) + '清单（原格式）</button>').join('');
  }
  function bindDlBar(bar, r) {
    bar.querySelector('#cv-dl-full').onclick = () => {
      const wb = window.ConvertEngine.buildWorkbook(window.XLSX, r.fullAoa, r.rules);
      const out = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      download(baseName() + '_标准清单.xlsx', new Blob([out], { type: 'application/octet-stream' }));
    };
    bar.querySelectorAll('[data-cnc]').forEach(btn => {
      btn.onclick = () => {
        const name = btn.getAttribute('data-cnc');
        const bytes = window.__gbkEncode ? window.__gbkEncode(r.cncText[name]) : new TextEncoder().encode(r.cncText[name]);
        download(baseName() + '_' + name + '.csv', new Blob([new Uint8Array(bytes)], { type: 'text/csv' }));
      };
    });
    bar.querySelector('#cv-import-order').onclick = () => importToOrders(r);
  }

  /* M1-82 板件守恒自检：原始行数 = 标准清单行数 = 各去向分流 CSV 行数之和。
     分流只改「开料去向」列，板件长宽/数量/板号等原始字段一字不动；不守恒就中止写入，
     杜绝定线后电子锯/雕刻机小板件数据对不上。 */
  function routeConservation(r) {
    const n = r.recs.length;
    const fullN = (r.fullAoa || []).length - 1;
    let cncN = 0;
    Object.keys(r.cncAoa || {}).forEach(name => { cncN += Math.max(0, r.cncAoa[name].length - 1); });
    return { ok: n === fullN && n === cncN, n: n, fullN: fullN, cncN: cncN };
  }

  /* M1-102 二进制转 base64（供定线一次事务上传，分块避免栈溢出） */
  function toB64(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
    return btoa(s);
  }
  /* 一键导入订单管理：调整好开料去向 → 创建/覆盖订单 + 自动挂三件套附件 */
  async function importToOrders(r) {
    const first = r.recs[0];
    if (!first) { toast('没有可导入的板件', 1); return; }
    const btn = document.getElementById('cv-import-order');
    const isRoute = !!(state.supplementOrder && state.supplementOrder.mode === 'route');
    const label = state.supplementOrder ? (isRoute ? '✅ 确认定线' : '📥 应用到此补单') : '📥 一键导入订单管理';
    /* M1-60 补单产线调整 / M1-81 订单定产线：直接挂到该订单，不新建订单、不触发覆盖密码 */
    if (state.supplementOrder) {
      try {
        btn.disabled = true; btn.textContent = isRoute ? '⏳ 定线中…' : '⏳ 应用中…';
        const sup = state.supplementOrder;
        const cons = routeConservation(r);
        if (!cons.ok) throw new Error('板件守恒校验失败：原始 ' + cons.n + ' 块、标准清单 ' + cons.fullN + ' 行、分流合计 ' + cons.cncN + ' 行，已中止写入');
        /* M1-102 定产线：5 个串行请求合并为 1 次服务端事务（三件套+面积统计+定线标记），只触发一次备份防抖 */
        if (isRoute) {
          btn.textContent = '⏳ 生成清单…';
          const base = state.csvName ? baseName() : sup.order_no;   /* M1-99 带地址文件名 */
          const wb = window.ConvertEngine.buildWorkbook(window.XLSX, r.fullAoa, r.rules);
          const files = [{ name: base + '_标准清单.xlsx', kind: 'checklist',
            b64: toB64(window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) }];
          /* 每个已配置去向都回写一份 CSV；0 块的去向传仅表头空文件覆盖旧文件 */
          for (const c of ((r.rules && r.rules.categories) || [])) {
            const name = c.name;
            const csv = r.cncText[name] != null ? r.cncText[name] : window.ConvertEngine.buildCsv([r.csvHeaders || []]);
            const bytes = window.__gbkEncode ? window.__gbkEncode(csv) : new TextEncoder().encode(csv);
            files.push({ name: base + '_' + name + '.csv', kind: 'cnc-csv', b64: toB64(bytes) });
          }
          const st = window.ConvertEngine.computeAreaStats(r.fullAoa);
          btn.textContent = '⏳ 定线中…';
          await api('/api/orders/' + sup.id + '/route-apply', { method: 'POST', json: { files: files, stats: st && st.total.n ? st : null, manual_n: state.overrides.size } });
          toast('✅ 订单「' + sup.order_no + '」已定线：' + cons.n + ' 块板件守恒（标准清单与分流 CSV 一致），进排版按提示重新导入');
        } else {
          /* 补单产线调整沿用原逐条上传链（含 csv-src 重传），行为不变 */
          const base = sup.order_no;
          const wb = window.ConvertEngine.buildWorkbook(window.XLSX, r.fullAoa, r.rules);
          await rawUpload(sup.id, base + '_标准清单.xlsx', 'checklist', window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), '', false);
          await rawUpload(sup.id, state.csvName, 'csv-src', window.__gbkEncode ? window.__gbkEncode(state.csvText) : new TextEncoder().encode(state.csvText), '', false);
          for (const c of ((r.rules && r.rules.categories) || [])) {
            const name = c.name;
            const csv = r.cncText[name] != null ? r.cncText[name] : window.ConvertEngine.buildCsv([r.csvHeaders || []]);
            const bytes = window.__gbkEncode ? window.__gbkEncode(csv) : new TextEncoder().encode(csv);
            await rawUpload(sup.id, base + '_' + name + '.csv', 'cnc-csv', bytes, '', false);
          }
          const st = window.ConvertEngine.computeAreaStats(r.fullAoa);
          if (st && st.total.n) { try { await api('/api/orders/' + sup.id + '/area-stats', { method: 'POST', json: { stats: st } }); } catch (e2) { } }
          toast('✅ 已应用到补单「' + sup.order_no + '」：标准清单与分流 CSV 已更新，进排版时按提示重新导入');
        }
        /* M1-82：保存已完成，页面刷新回调单独兜底，绝不让回页面异常误报「定线失败」 */
        if (sup.onApplied) { try { sup.onApplied(); } catch (e3) { } }
      } catch (e) { toast((isRoute ? '定线失败：' : '应用失败：') + e.message, 1); }
      finally { btn.disabled = false; btn.textContent = label; }
      return;
    }
    const orderNo = String(first.std['订单号'] || '').trim() || baseName();
    const customer = String(first.std['客户名称'] || '').trim();
    const address = String(first.std['订单名'] || '').trim();
    let pwd = '';
    try {
      btn.disabled = true; btn.textContent = '⏳ 导入中…';
      const d0 = await api('/api/orders');
      const exist = (d0.orders || []).find(o => o.order_no === orderNo);
      let oid;
      if (exist) {
        const auth = await confirmOverwriteDialog(orderNo);
        if (!auth) { btn.disabled = false; btn.textContent = label; return; }
        oid = exist.id; pwd = auth.password || '';
      } else {
        /* M1-83 一键导入不再塞「清单转换一键导入」占位备注，避免醒目开料提醒全是废话 */
        const d = await api('/api/orders/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order_no: orderNo, customer: customer, address: address, designer: '', remark: '' }) });
        oid = d.order.id;
      }
      /* 附件三件套：标准清单（排版自动读取）/ 原 CSV（留档可重转换）/ 各去向原格式 CSV */
      const wb = window.ConvertEngine.buildWorkbook(window.XLSX, r.fullAoa, r.rules);
      const xlsxOut = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      await rawUpload(oid, baseName() + '_标准清单.xlsx', 'checklist', xlsxOut, pwd);
      await rawUpload(oid, state.csvName, 'csv-src', window.__gbkEncode ? window.__gbkEncode(state.csvText) : new TextEncoder().encode(state.csvText), pwd);
      for (const name of Object.keys(r.cncText)) {
        const bytes = window.__gbkEncode ? window.__gbkEncode(r.cncText[name]) : new TextEncoder().encode(r.cncText[name]);
        await rawUpload(oid, baseName() + '_' + name + '.csv', 'cnc-csv', bytes, pwd);
      }
      /* M1-24 材质×去向面积统计（方案A）：按最终转换结果（含手动调整）算好存到订单 */
      const st = window.ConvertEngine.computeAreaStats(r.fullAoa);
      if (st && st.total.n) {
        try { await api('/api/orders/' + oid + '/area-stats', { method: 'POST', json: { stats: st } }); } catch (e2) { toast('面积统计保存失败（不影响订单导入）：' + e2.message, 1); }
      }
      toast('✅ 已导入订单管理：「' + orderNo + '」' + (exist ? '（覆盖为新版本）' : '（新建订单）') + '，开料去向以你调整后的为准。到「开料排版」进入该订单即可排版');
    } catch (e) {
      toast('导入失败：' + e.message, 1);
    } finally {
      btn.disabled = false; btn.textContent = label;
    }
  }
  /* 重复导入覆盖保护（M1-56/57）：查影响面（含已开大板数）+ 按状态分级密码锁。
     「已导入」→ 确认即可覆盖；其它状态 → 还必须输入管理员在「系统设置」设的共享覆盖密码。
     返回 {ok:true, password} 或 null；密码由服务端最终校验，前端只做交互。 */
  function confirmOverwriteDialog(orderNo) {
    return (async () => {
      let impact = null, configured = false;
      try { const d = await api('/api/orders/impact?order_no=' + encodeURIComponent(orderNo)); impact = d.impact; } catch (e) { }
      try { const s = await api('/api/settings/overwrite-password'); configured = !!s.configured; } catch (e) { }
      const cut = impact ? impact.cut_sheets : 0, total = impact ? impact.total_sheets : 0;
      const status = impact ? impact.status : '';
      const needPwd = !!impact && status !== '已导入';
      const dlg = document.createElement('div');
      dlg.className = 'modal-mask';
      dlg.innerHTML = '<div class="modal" style="min-width:520px">' +
        '<h3 style="color:#d4380d">⚠️ 订单「' + esc(orderNo) + '」已存在 — 确认覆盖？</h3>' +
        '<div style="margin:8px 0;font-size:13px;line-height:1.9">' +
          (impact
            ? '<p>当前状态：<b>' + esc(status) + '</b>　客户：' + esc(impact.customer || '—') + '　创建：' + esc(impact.created_at || '') + '</p>' +
              '<p id="cv-impact-cut" style="font-size:15px;padding:8px 10px;border-radius:6px;background:' + (cut > 0 ? '#fff1f0' : '#f6f8fa') + ';color:' + (cut > 0 ? '#cf1322' : '#333') + '">' +
              '🪚 <b>已经开了 ' + cut + ' 张大板</b>（排版共 ' + total + ' 张）' + (cut > 0 ? ' —— 覆盖后新旧清单可能与已开料板件不一致！' : '') + '</p>' +
              '<p>📐 排版项目：<b>' + impact.projects + '</b> 个版本　📎 附件：<b>' + impact.files + '</b> 份（含报价/加工单 ' + impact.quote_files + ' 份）</p>' +
              '<p>📦 打包：板件 <b>' + impact.pack_qty + '</b> 件（已打包 <b>' + impact.packed_qty + '</b> 件）、<b>' + impact.bundles + '</b> 捆</p>'
            : '<p class="hint">影响面统计暂不可用，请谨慎确认。</p>') +
          '<p class="hint">覆盖会把当前转换结果作为<b>新版本附件</b>挂到该订单（旧附件仍在订单详情可回看），「开料排版」重新导入后按新去向生效。已开料/已打包记录不会自动删除。</p>' +
          (needPwd
            ? '<div id="cv-ow-pwdbox" style="margin-top:10px;padding:10px;border-radius:8px;background:#fffbe6;border:1px solid #ffe58f">' +
              (configured
                ? '<label style="font-weight:600;color:#ad6800">🔒 订单状态为「' + esc(status) + '」，需输入覆盖保护密码（管理员在「⚙️ 系统设置」维护）</label>' +
                  '<input id="cv-ow-pwd" type="password" autocomplete="off" placeholder="输入共享覆盖密码">'
                : '<p style="color:#cf1322;margin:0"><b>⛔ 管理员尚未设置覆盖密码，禁止覆盖「' + esc(status) + '」状态的订单。</b><br>请管理员先到「⚙️ 系统设置」设置覆盖密码。</p>') +
              '</div>'
            : '<p class="hint">订单状态为「已导入」，确认后直接覆盖为新版本。</p>') +
        '</div>' +
        '<p class="err" id="cv-ow-err"></p>' +
        '<div class="mfoot"><button class="btn" id="cv-ow-no">取消</button>' +
        '<button class="btn danger" id="cv-ow-yes"' + (needPwd && !configured ? ' disabled' : '') + '>确认覆盖为新版本</button></div></div>';
      document.body.appendChild(dlg);
      return new Promise(resolve => {
        dlg.querySelector('#cv-ow-no').onclick = () => { dlg.remove(); resolve(null); };
        dlg.querySelector('#cv-ow-yes').onclick = () => {
          const p = needPwd ? (dlg.querySelector('#cv-ow-pwd') || {}).value || '' : '';
          if (needPwd && !p.trim()) { dlg.querySelector('#cv-ow-err').textContent = '请输入覆盖保护密码'; return; }
          dlg.remove(); resolve({ ok: true, password: p });
        };
      });
    })();
  }
  function rawUpload(oid, name, kind, bytes, pwd, fromConvert) {
    /* ★ body 必须 Uint8Array：__gbkEncode 返回普通数字数组，fetch 会把它 String() 成
       "176,229,…" 文本存进附件（M1-23 修复的事故：下载的 cnc-csv 打开报"数据长度超出工作表外"） */
    const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (pwd) headers['X-Overwrite-Password'] = pwd;
    const q = '/api/orders/' + oid + '/files?name=' + encodeURIComponent(name) + '&kind=' + kind
      + (fromConvert === false ? '' : '&from=convert&confirm=1');   // 补单产线调整不走覆盖密码链
    return fetch(q, { method: 'POST', headers: headers, body: body })
      .then(rr => { if (!rr.ok) throw new Error('附件上传失败 HTTP ' + rr.status); });
  }

  function renderResult() {
    const r = state.result;
    if (!r) return;
    const el = $('cv-result');
    const cats = r.rules.categories;
    if (!state.cols) state.cols = loadColCfg(window.ConvertEngine.STD_HEADERS.concat([ROUTE_KEY]));
    if (!state.colFilters) state.colFilters = {};
    const statHtml = Object.entries(r.stats).map(([k, v]) => '<span class="tag blue" style="font-size:13px;padding:4px 10px">' + esc(k) + ' ' + v + ' 块</span>').join(' ');
    el.innerHTML = '<div class="card"><h3>「' + esc(state.csvName) + '」转换结果</h3>' +
      '<p style="margin:6px 0" id="cv-statline">' + statHtml + '　共 ' + r.recs.length + ' 块<span class="hint" id="cv-ovcount"></span></p>' +
      '<div id="cv-matstat">' + matStatHtml(r) + '</div>' +
      '<div class="toolbar" id="cv-dlbar">' + buildDlBar(r) + '</div>' +
      '<p class="hint" style="margin:4px 0 8px">调整好开料去向直接点<b>「📥 一键导入订单管理」</b>：自动创建订单并挂好附件，然后到「开料排版」进入该订单排版即可——不用下载再手动导入。<b>若订单号已存在，会先显示影响面（含已开大板数、排版/打包/附件情况）；状态为「已导入」时确认即可覆盖为新版本，其它状态还需输入管理员在「⚙️ 系统设置」设置的覆盖密码</b>。也可点「⬇ 下载标准清单」拿文件到别处用。手动改过的板件改规则重排后仍然保留。表头可<b>拖动换位置</b>、拖<b>表头右缘</b>调宽度；点表头旁的 <b>漏斗图标</b> 可查看该列全部取值并多选筛选；点<b>「🔽 更多筛选」</b>可自由添加条件（全部满足/任一满足）并随时收起。筛选只影响显示，不改变统计与导出的文件内容。</p>' +
      '<div class="toolbar" style="gap:8px;flex-wrap:wrap">' +
      '开料去向 <select id="cv-f-route"><option>全部</option>' + cats.map(c => '<option' + (state.filter.route === c.name ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select>' +
      '<input id="cv-f-kw" placeholder="搜：模块/板件名称/材质/条码" style="width:200px" value="' + esc(state.filter.kw) + '">' +
      '<button class="btn sm" id="cv-colbtn">⚙ 显示列 / 顺序</button>' +
      '<button class="btn sm" id="cv-colreset">恢复默认列</button>' +
      '<button class="btn sm" id="cv-clrovr">🧹 清除手动调整</button>' +
      '<span style="flex:1"></span></div>' +
      '<div id="cv-colpanel" style="display:none;border:1px solid #e3e8ef;border-radius:8px;padding:10px;margin:8px 0;background:#fbfcfe"></div>' +
      '<div class="toolbar" style="gap:8px;padding:4px 0">' +
      '<button class="btn sm" id="cv-morefilter">' + (state.filterOpen ? '▲ 收起筛选' : '🔽 更多筛选' + (state.conds.length ? ' (' + state.conds.length + ')' : '')) + '</button>' +
      '<span class="hint">点表头旁 漏斗图标 看该列全部取值并多选；筛选只影响显示，不改导出文件</span></div>' +
      '<div id="cv-filterbox"' + (state.filterOpen ? '' : ' style="display:none"') + '></div>' +
      '<div id="cv-route-state"></div>' +
      '<div id="cv-batch" class="cv-batch-bar" style="display:none">' +
      '<span class="cv-batch-count">☑ 已选 <b id="cv-selcount">0</b> 块</span>' +
      '<span class="cv-batch-arrow">→ 改为</span>' +
      '<select id="cv-batch-cat">' + cats.map(c => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') + '</select>' +
      '<button class="btn primary" id="cv-batch-go">✅ 应用</button>' +
      '<button class="btn" id="cv-batch-clear">取消勾选</button></div>' +
      '<div style="max-height:520px;overflow:auto;border:1px solid #e3e8ef;border-radius:8px">' +
      '<table class="tbl" id="cv-tbl" style="font-size:12px;border-collapse:collapse;table-layout:fixed"><thead id="cv-thead"></thead><tbody id="cv-tbody"></tbody></table></div>' +
      '<p class="hint" id="cv-filtercount"></p></div>';
    renderHead();
    renderRows();
    renderColPanel(false);
    renderFilterBar();
    renderRouteState();
    document.getElementById('cv-morefilter').onclick = () => {
      state.filterOpen = !state.filterOpen;
      const box = document.getElementById('cv-filterbox');
      const btn = document.getElementById('cv-morefilter');
      if (box) box.style.display = state.filterOpen ? '' : 'none';
      if (btn) btn.textContent = state.filterOpen ? '▲ 收起筛选' : '🔽 更多筛选' + (state.conds.length ? ' (' + state.conds.length + ')' : '');
    };
    document.getElementById('cv-f-route').onchange = e => { state.filter.route = e.target.value; renderRows(); };
    document.getElementById('cv-f-kw').oninput = e => { state.filter.kw = e.target.value; renderRows(); };
    bindDlBar(el.querySelector('#cv-dlbar'), r);
    document.getElementById('cv-batch-go').onclick = () => {
      const catId = document.getElementById('cv-batch-cat').value;
      const sel = [];
      el.querySelectorAll('#cv-tbody tr[data-ri]').forEach(tr => {
        if (tr.querySelector('input[type=checkbox]').checked) sel.push(+tr.getAttribute('data-ri'));
      });
      if (!sel.length) { toast('先勾选要调整的板件', 1); return; }
      /* M1-60 性能：批量改判只更新 overrides，最后统一重算+重绘一次（原先每块一次全表重绘，919 块直接卡死） */
      sel.forEach(ri => setOverrideOnly(ri, catId));
      window.ConvertEngine.reclassify(state.result, state.overrides);
      refreshStatLine(); renderRows();
      toast('已把 ' + sel.length + ' 块板改为「' + catNameById(r, catId) + '」');
    };
    document.getElementById('cv-batch-clear').onclick = () => {
      el.querySelectorAll('#cv-tbody input[type=checkbox]').forEach(cb => { cb.checked = false; });
      updateBatchBar();
    };
    document.getElementById('cv-colbtn').onclick = () => {
      const p = document.getElementById('cv-colpanel');
      p.style.display = p.style.display === 'none' ? 'block' : 'none';
    };
    document.getElementById('cv-clrovr').onclick = clearOverrides;
    document.getElementById('cv-colreset').onclick = () => {
      state.cols = loadColCfg(window.ConvertEngine.STD_HEADERS.concat([ROUTE_KEY]));
      state.cols = { order: window.ConvertEngine.STD_HEADERS.concat([ROUTE_KEY]), hidden: [], widths: {} };
      saveColCfg();
      renderHead(); renderRows(); renderColPanel(false);
      toast('已恢复默认列');
    };
  }

  /* M1-108 多条件筛选运算符（对标分拣打包 + 图4 全集；去重统计改为表头 漏斗图标 按钮） */
  const CV_OPS = [['>=', '≥'], ['>', '＞'], ['<=', '≤'], ['<', '＜'], ['==', '＝'], ['contains', '包含'], ['notcontains', '不含'], ['empty', '为空'], ['notempty', '非空']];
  const CV_OPS_LABEL = Object.fromEntries(CV_OPS);
  /* 蓝色漏斗图标（对标用户参考图），替代原放大镜 */
  const FILTER_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#1890ff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h12l-4.6 5.4v4.2l-2.8 1.1V8.4L2 3z"/></svg>';

  /* 表头：列序 + 宽度拖拽 + 拖动换位 + 首行筛选（下拉条件 + 值） */
  function visibleCols() { return state.cols.order.filter(k => !state.cols.hidden.includes(k)); }

  function renderHead() {
    const r = state.result;
    const thead = $('cv-result').querySelector('#cv-thead');
    const vis = visibleCols();
    let hr1 = '<tr><th style="width:30px"><input type="checkbox" id="cv-selall" title="全选/全不选（当前筛选结果）"></th>';
    vis.forEach(key => {
      const w = state.cols.widths[key] || (isNumCol(key) ? 70 : (key === ROUTE_KEY ? 130 : 110));
      const label = COL_LABELS[key] || key;
      const hasCond = (state.conds || []).some(c => c.field === key);
      hr1 += '<th data-col="' + esc(key) + '" draggable="true" style="width:' + w + 'px;position:relative;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(label) + '（拖动换位置）">' +
        '<span class="cv-th-label">' + esc(label) + '</span>' +
        '<button class="cv-th-filter' + (hasCond ? ' on' : '') + '" data-cvfilter="' + esc(key) + '" draggable="false" title="查看「' + esc(label) + '」全部取值并多选筛选">' + FILTER_ICON + '</button>' +
        '<span class="col-grip" data-grip="' + esc(key) + '" draggable="false" title="拖动调宽度"></span></th>';
    });
    thead.innerHTML = hr1 + '</tr>';
    bindHeadEvents();
  }

  function bindHeadEvents() {
    const thead = $('cv-result').querySelector('#cv-thead');
    /* ★ 全选框绑定在这里（每次重建表头都重绑）——之前只在 renderResult 绑一次，
       拖列位/改列显隐重建表头后全选就失效了 */
    const selall = thead.querySelector('#cv-selall');
    if (selall) {
      selall.onchange = e => {
        const el = $('cv-result');
        el.querySelectorAll('#cv-tbody input[type=checkbox]').forEach(cb => { cb.checked = e.target.checked; });
        updateBatchBar();
      };
    }
    /* M1-108 表头整体筛选按钮：查看该列全部取值并多选 */
    thead.querySelectorAll('[data-cvfilter]').forEach(btn => {
      btn.onclick = e => { e.stopPropagation(); showDistinct(btn.getAttribute('data-cvfilter')); };
    });
    /* 列宽拖拽（复用打包页 col-grip 交互） */
    thead.querySelectorAll('[data-grip]').forEach(grip => {
      grip.onmousedown = e => {
        e.preventDefault(); e.stopPropagation();
        const key = grip.getAttribute('data-grip');
        const th = grip.closest('th');
        const startX = e.clientX, startW = th.offsetWidth;
        const move = ev => {
          const w = Math.max(48, startW + ev.clientX - startX);
          th.style.width = w + 'px';
          state.cols.widths[key] = w;
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          saveColCfg();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      };
    });
    /* 表头拖动换位置 */
    thead.querySelectorAll('th[data-col]').forEach(th => {
      th.ondragstart = e => {
        state._dragCol = th.getAttribute('data-col');
        try { e.dataTransfer.setData('text/plain', state._dragCol); } catch (er) { }
        e.dataTransfer.effectAllowed = 'move';
      };
      th.ondragover = e => {
        if (!state._dragCol || state._dragCol === th.getAttribute('data-col')) return;
        e.preventDefault();
        const rect = th.getBoundingClientRect();
        th.style.borderLeft = (e.clientX < rect.left + rect.width / 2) ? '3px solid #2f6fed' : '';
        th.style.borderRight = (e.clientX >= rect.left + rect.width / 2) ? '3px solid #2f6fed' : '';
      };
      th.ondragleave = () => { th.style.borderLeft = ''; th.style.borderRight = ''; };
      th.ondrop = e => {
        e.preventDefault();
        const from = state._dragCol, to = th.getAttribute('data-col');
        th.style.borderLeft = ''; th.style.borderRight = '';
        if (!from || from === to) return;
        const rect = th.getBoundingClientRect();
        const before = e.clientX < rect.left + rect.width / 2;
        const order = state.cols.order.filter(k => k !== from);
        let idx = order.indexOf(to);
        if (!before) idx += 1;
        order.splice(idx, 0, from);
        state.cols.order = order;
        saveColCfg();
        renderHead(); renderRows();
      };
      th.ondragend = () => {
        state._dragCol = null;
        thead.querySelectorAll('th').forEach(x => { x.style.borderLeft = ''; x.style.borderRight = ''; });
      };
    });
  }

  /* 列设置面板：勾选=显示（顺序在表头拖动调整） */
  function renderColPanel(open) {
    const panel = document.getElementById('cv-colpanel');
    if (!panel) return;
    panel.style.display = open === false ? panel.style.display : 'block';
    panel.innerHTML = '<div class="hint" style="margin-bottom:6px">勾选=显示该列；列的先后顺序直接在表头上拖动调整，宽度拖表头右缘。设置自动保存在本电脑。</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:4px 14px">' +
      state.cols.order.map(key =>
        '<label style="font-size:12px;white-space:nowrap"><input type="checkbox" data-vis="' + esc(key) + '"' + (state.cols.hidden.includes(key) ? '' : ' checked') + '> ' + esc(COL_LABELS[key] || key) + '</label>').join('') +
      '</div>';
    panel.querySelectorAll('input[data-vis]').forEach(cb => {
      cb.onchange = () => {
        const key = cb.getAttribute('data-vis');
        if (cb.checked) state.cols.hidden = state.cols.hidden.filter(k => k !== key);
        else if (state.cols.hidden.includes(key) === false) state.cols.hidden.push(key);
        if (!visibleCols().length) { toast('至少显示一列', 1); cb.checked = true; state.cols.hidden = state.cols.hidden.filter(k => k !== key); return; }
        saveColCfg();
        renderHead(); renderRows();
      };
    });
  }

  function catNameById(r, id) { const c = r.rules.categories.find(x => x.id === id); return c ? c.name : id; }

  /* 只改 overrides、不重算不重绘（供批量改判一次合并） */
  function setOverrideOnly(ri, catId) {
    const rec = state.result.recs.find(x => x.ri === ri);
    if (!rec) return;
    if (rec.catId === catId) state.overrides.delete(String(ri));   // 改回自动结果 = 取消手动标记
    else state.overrides.set(String(ri), catId);
  }
  function setOverride(ri, catId) {
    setOverrideOnly(ri, catId);
    window.ConvertEngine.reclassify(state.result, state.overrides);
    refreshStatLine(); renderRows();
  }

  function refreshStatLine() {
    const r = state.result, el = $('cv-result');
    if (!r || !el) return;
    const statHtml = Object.entries(r.stats).map(([k, v]) => '<span class="tag blue" style="font-size:13px;padding:4px 10px">' + esc(k) + ' ' + v + ' 块</span>').join(' ');
    const n = state.overrides.size;
    el.querySelector('#cv-statline').innerHTML = statHtml + '　共 ' + r.recs.length + ' 块' + (n ? '<span class="hint" id="cv-ovcount">　✋ 手动调整 ' + n + ' 块</span>' : '');
    const ms = el.querySelector('#cv-matstat');
    if (ms) ms.innerHTML = matStatHtml(r);
    const clrBtn = document.getElementById('cv-clrovr');
    if (clrBtn) clrBtn.textContent = n ? '🧹 清除手动调整(' + n + ')' : '🧹 清除手动调整';
    renderRouteState();
    // 下载/导入按钮跟着重建（雕刻机清单与去向变了）
    bindDlBar(el.querySelector('#cv-dlbar'), r);
  }

  function renderRows() {
    const r = state.result, el = $('cv-result');
    if (!r) return;
    const cats = r.rules.categories;
    const vis = visibleCols();
    const tb = el.querySelector('#cv-tbody');
    const shown = r.recs.filter(rec => recMatchAll(rec, r));
    tb.innerHTML = shown.map(rec => {
      const cutL = Math.round((rec.cutL + rec.offL) * 1000) / 1000, cutW = Math.round((rec.cutW + rec.offW) * 1000) / 1000;
      return '<tr data-ri="' + rec.ri + '">' +
        '<td><input type="checkbox" data-sel onchange="void 0"></td>' +
        vis.map(key => {
          if (key === ROUTE_KEY) {
            return '<td><select data-one="' + rec.ri + '"' + (rec.manual ? ' style="outline:2px solid #f59e0b;border-radius:4px"' : '') + ' title="' + (rec.manual ? '手动调整过' : '') + '">' +
              cats.map(c => '<option value="' + esc(c.id) + '"' + (c.id === rec.catId ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select>' +
              (rec.manual ? ' <span class="tag orange" style="font-size:11px">手动</span>' : '') + '</td>';
          }
          let v = colVal(rec, key);
          if (key === '长度') v = cutL;
          else if (key === '宽度') v = cutW;
          return '<td style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(v) + '">' + esc(v) + '</td>';
        }).join('') + '</tr>';
    }).join('') || '<tr><td colspan="' + (vis.length + 1) + '" class="empty">没有符合筛选条件的板件（点「重置」或清除表头 漏斗图标 勾选即可恢复）</td></tr>';
    el.querySelector('#cv-filtercount').textContent = '显示 ' + shown.length + ' / ' + r.recs.length + ' 块';
    tb.querySelectorAll('select[data-one]').forEach(sel => {
      sel.onchange = () => { setOverride(+sel.getAttribute('data-one'), sel.value); };
    });
    tb.querySelectorAll('input[data-sel]').forEach(cb => {
      cb.onchange = () => updateBatchBar();
    });
    updateBatchBar();
  }

  function updateBatchBar() {
    const el = $('cv-result');
    if (!el) return;
    const n = el.querySelectorAll('#cv-tbody input[data-sel]:checked').length;
    el.querySelector('#cv-batch').style.display = n ? 'flex' : 'none';
    el.querySelector('#cv-selcount').textContent = n;
  }

  /* M1-109 定产线恢复提示 / 只看手动调整 / 主动按当前规则重新分流 */
  function renderRouteState() {
    const box = $('cv-route-state');
    if (!box) return;
    const n = state.overrides ? state.overrides.size : 0;
    const isRoute = !!(state.supplementOrder && state.supplementOrder.mode === 'route');
    const rr = state.routeRestore;
    let msg = '', warn = false;
    if (isRoute && rr && rr.ok === false) {
      warn = true;
      msg = '⚠ 未找到可恢复的上次标准清单（' + (rr.reason === 'row_mismatch' ? '板件行数不一致' : '清单缺失或格式不符') +
        '），本次已按当前规则分流；请核对后再点「✅ 确认定线」。';
    } else if (isRoute && rr && rr.ok) {
      msg = n > 0
        ? '✅ 已恢复上次定线结果 · 上次手工调整 <b>' + n + '</b> 块（与当前规则不同的板件，已标「手动」）'
        : '✅ 已恢复上次定线结果 · 本单全按规则自动分流，无手工调整';
    } else if (n > 0) {
      msg = '✋ 本次手工调整 <b>' + n + '</b> 块（标记「手动」）';
    }
    if (!msg) { box.innerHTML = ''; box.className = ''; return; }
    box.className = 'cv-route-state' + (warn ? ' warn' : '');
    box.innerHTML = '<span style="flex:1">' + msg + '</span>' +
      (n > 0 ? '<button class="btn sm' + (state.onlyManual ? ' primary' : '') + '" id="cv-only-manual">' +
        (state.onlyManual ? '✓ 只看手动调整 (' + n + ')' : '🔍 只看手动调整 (' + n + ')') + '</button>' : '') +
      (isRoute ? '<button class="btn sm" id="cv-reset-route" title="放弃上次定线结果，按当前分流规则重新分一遍">🔄 按当前规则重新分流</button>' : '');
    const om = box.querySelector('#cv-only-manual');
    if (om) om.onclick = () => { state.onlyManual = !state.onlyManual; renderRouteState(); renderRows(); };
    const rb = box.querySelector('#cv-reset-route');
    if (rb) rb.onclick = () => {
      if (!confirm('按当前分流规则重新分一遍？\n上次定线的手工调整会在此页面被清空；只要不点「✅ 确认定线」，服务器上的数据不会变。')) return;
      state.overrides = new Map();
      window.ConvertEngine.reclassify(state.result, state.overrides);
      state.routeRestore = { ok: true, manualN: 0, reset: true };
      state.onlyManual = false;
      refreshStatLine(); renderHead(); renderRouteState(); renderRows();
      toast('已按当前规则重新分流（未确认定线前不影响服务器数据）');
    };
  }

  /* M1-108 表头漏斗图标整体筛选：列出该列全部取值+各多少块，支持搜索/全选/清空/多选勾选；
     确认后转为「＝值1,值2」精确任一条件（__EMPTY__ 代表空值），与多条件区共用同一引擎 */
  function showDistinct(key) {
    const r = state.result;
    if (!r) return;
    /* 忽略本列自身条件，保证能看到该列全部可选项再改选 */
    const shown = r.recs.filter(rec => recMatchAll(rec, r, key));
    const dist = {};
    shown.forEach(rec => {
      const v = String(recVal(rec, key) == null ? '' : recVal(rec, key)).trim() || '(空)';
      dist[v] = (dist[v] || 0) + 1;
    });
    const items = Object.entries(dist).sort((a, b) => b[1] - a[1]);
    const label = COL_LABELS[key] || key;
    const cur = (state.conds || []).find(c => c.field === key && c.op === '==');
    const prev = cur ? String(cur.val || '').split(/[,，]/).map(x => x.trim()).filter(Boolean) : [];
    const picked = new Set(!cur || !prev.length ? items.map(([v]) => v) : prev);
    const ov = document.createElement('div');
    ov.id = 'cv-distov';
    ov.className = 'modal-mask';
    /* M1-108b 对标参考「板件筛选」弹窗：搜索框 + 全选 + 值文本列表 + 取消筛选/取消/确认 */
    ov.innerHTML = '<div class="modal" style="max-height:88vh;overflow:auto">' +
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">' +
      '<h3 style="margin:0;flex:1">板件筛选</h3>' +
      '<span class="hint" style="font-size:12px">' + esc(label) + ' · 共 ' + items.length + ' 种（' + shown.length + ' 块板）</span>' +
      '<a class="lnk" id="cv-dist-x" style="font-size:17px;color:#999;line-height:1">✕</a></div>' +
      '<input id="cv-dist-kw" placeholder="🔍 搜索（如：木皮）——不匹配的取值会自动取消勾选，确认=只显示勾选的" style="box-sizing:border-box;margin-bottom:6px">' +
      '<label class="cv-dist-allrow"><input type="checkbox" id="cv-dist-allck"' + (picked.size === items.length ? ' checked' : '') + '> 全选<span class="hint" style="font-weight:normal">（只作用于当前搜索结果）</span>' +
      '<span style="flex:1"></span><span class="hint" id="cv-dist-picked"></span>' +
      '<button class="btn sm" id="cv-dist-none" style="padding:1px 8px">清空</button></label>' +
      '<div id="cv-dist-list" style="max-height:320px;overflow:auto;border:1px solid #edf1f5;border-radius:6px;padding:2px 8px">' +
      items.map(([v, n2]) => '<label class="cv-dist-item" data-dv="' + esc(v) + '">' +
        '<input type="checkbox" data-dv="' + esc(v) + '"' + (picked.has(v) ? ' checked' : '') + '>' +
        '<span class="cv-dv-text" title="' + esc(v) + '">' + esc(v) + '</span>' +
        '<span class="cv-dv-n">' + n2 + ' 块</span></label>').join('') +
      '</div><div class="mfoot"><button class="btn sm" id="cv-dist-reset">↺ 取消筛选</button>' +
      '<button class="btn sm" id="cv-dist-close">取消</button>' +
      '<button class="btn sm primary" id="cv-dist-ok">确认</button></div></div>';
    document.body.appendChild(ov);
    const list = ov.querySelector('#cv-dist-list');
    const kwInp = ov.querySelector('#cv-dist-kw');
    const allck = ov.querySelector('#cv-dist-allck');
    const pickedLabel = ov.querySelector('#cv-dist-picked');
    /* M1-112 全选/清空只作用于当前搜索过滤后可见的取值（Excel 同款）：
       搜「木皮」→ 全选 → 确认 = 只显示木皮板件，而不是勾上全部又变成不筛 */
    const visibleCks = () => Array.prototype.filter.call(list.querySelectorAll('input[data-dv]'),
      c => !c.closest('.cv-dist-item') || c.closest('.cv-dist-item').style.display !== 'none');
    function syncPicked() {
      const cks = list.querySelectorAll('input[data-dv]');
      const sel = Array.prototype.filter.call(cks, c => c.checked).map(c => c.getAttribute('data-dv'));
      pickedLabel.textContent = '已选 ' + sel.length + ' / ' + items.length + ' 种';
      allck.checked = visibleCks().length > 0 && visibleCks().every(c => c.checked);
    }
    syncPicked();
    kwInp.oninput = () => {
      const q = kwInp.value.trim().toLowerCase();
      list.querySelectorAll('.cv-dist-item').forEach(el => {
        const match = !q || el.getAttribute('data-dv').toLowerCase().includes(q);
        el.style.display = match ? '' : 'none';
        /* M1-112b 搜索=缩小选择范围：不匹配的取值自动取消勾选（否则确认时又把全部勾回去=不筛） */
        if (!match) el.querySelector('input[data-dv]').checked = false;
      });
      syncPicked();
    };
    allck.onchange = () => {
      /* 搜索过滤状态下点全选 = 只选可见取值；被搜索隐藏的取值一律取消勾选（否则确认时又被算进筛选） */
      list.querySelectorAll('input[data-dv]').forEach(c => {
        const vis = !c.closest('.cv-dist-item') || c.closest('.cv-dist-item').style.display !== 'none';
        c.checked = vis ? allck.checked : false;
      });
      syncPicked();
    };
    ov.querySelector('#cv-dist-none').onclick = () => { list.querySelectorAll('input[data-dv]').forEach(c => { c.checked = false; }); syncPicked(); };
    list.querySelectorAll('input[data-dv]').forEach(c => { c.onchange = syncPicked; });
    ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
    ov.querySelector('#cv-dist-x').onclick = () => ov.remove();
    ov.querySelector('#cv-dist-close').onclick = () => ov.remove();
    ov.querySelector('#cv-dist-reset').onclick = () => {
      state.conds = (state.conds || []).filter(c => c.field !== key);
      ov.remove(); renderHead(); renderFilterBar(); renderRows();
      toast('已取消「' + label + '」筛选');
    };
    ov.querySelector('#cv-dist-ok').onclick = () => {
      const checked = Array.prototype.map.call(list.querySelectorAll('input[data-dv]:checked'), c => c.getAttribute('data-dv'));
      state.conds = (state.conds || []).filter(c => c.field !== key);
      if (checked.length && checked.length < items.length) {
        state.conds.push({ field: key, op: '==', val: checked.map(v => v === '(空)' ? '__EMPTY__' : v).join(',') });
      }
      ov.remove();
      renderHead(); renderFilterBar(); renderRows();
      /* M1-112/112b toast 语义：全选=不筛（明确说明）、空勾选=不筛（明确说明）、部分勾选=只显示勾选的板件 */
      toast(checked.length === 0
        ? '未勾选任何取值 = 不筛选（显示全部 ' + shown.length + ' 块板）'
        : checked.length < items.length
          ? '已按「' + label + '」显示勾选的 ' + checked.length + ' 种取值（' + r.recs.filter(x => recMatchAll(x, r)).length + ' 块板）'
          : '已选「' + label + '」全部 ' + items.length + ' 种取值 = 不筛选，显示全部 ' + shown.length + ' 块板');
    };
  }

  /* M1-108 多条件筛选区（对标分拣打包）：字段+运算符+值、全部满足/任一满足、可收起 */
  function renderFilterBar() {
    const box = $('cv-filterbox');
    if (!box) return;
    const cols = visibleCols();
    const labelOf = k => COL_LABELS[k] || k;
    const defOp = k => isNumCol(k) ? '>' : 'contains';
    state.conds = (state.conds || []).filter(c => cols.includes(c.field));
    let html = '<div class="pk-filter">';
    state.conds.forEach((c, i) => {
      const noVal = c.op === 'empty' || c.op === 'notempty';
      html += '<div class="pk-frow"><span class="hint">#' + (i + 1) + '</span>' +
        '<select data-ci="' + i + '" data-ck="field">' + cols.map(k => '<option value="' + esc(k) + '"' + (k === c.field ? ' selected' : '') + '>' + esc(labelOf(k)) + '</option>').join('') + '</select>' +
        '<select data-ci="' + i + '" data-ck="op">' + CV_OPS.map(o => '<option value="' + o[0] + '"' + (o[0] === c.op ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
        (noVal ? '' : '<input data-ci="' + i + '" data-ck="val" placeholder="' + (isNumCol(c.field) ? '数字，多个用逗号' : '文字，多个用逗号') + '" value="' + esc(c.val || '') + '">') +
        '<a class="lnk" data-cdel="' + i + '" style="color:#d4380d">✕</a></div>';
    });
    html += '<div class="pk-frow2">' +
      '<button class="btn sm" data-cadd>➕ 添加条件</button>' +
      '<button class="btn sm" data-clear>重置</button>' +
      '<span style="flex:1"></span><span class="hint">多条件之间：</span>' +
      '<button class="btn sm' + (state.condLogic === 'and' ? ' primary' : '') + '" data-clogic="and">全部满足</button>' +
      '<button class="btn sm' + (state.condLogic === 'or' ? ' primary' : '') + '" data-clogic="or">任一满足</button></div></div>';
    box.innerHTML = html;
    box.querySelectorAll('select[data-ci]').forEach(el => {
      el.onchange = () => {
        const i = +el.getAttribute('data-ci'), k = el.getAttribute('data-ck');
        state.conds[i][k] = el.value;
        if (k === 'field') { state.conds[i].op = defOp(el.value); state.conds[i].val = ''; }
        renderFilterBar(); renderHead(); renderRows();
      };
    });
    box.querySelectorAll('input[data-ci]').forEach(el => {
      /* 只更新状态+300ms 防抖重绘列表，不重建筛选条——保输入焦点与中文输入法（M1-36 教训） */
      el.oninput = () => {
        const i = +el.getAttribute('data-ci'), k = el.getAttribute('data-ck');
        state.conds[i][k] = el.value;
        clearTimeout(state._cfTimer);
        state._cfTimer = setTimeout(() => { state._cfTimer = null; renderRows(); }, 300);
      };
    });
    box.querySelectorAll('[data-cdel]').forEach(a => {
      a.onclick = () => { state.conds.splice(+a.getAttribute('data-cdel'), 1); renderFilterBar(); renderHead(); renderRows(); };
    });
    const add = box.querySelector('[data-cadd]');
    if (add) add.onclick = () => {
      const f = cols[0]; if (!f) return;
      state.conds.push({ field: f, op: defOp(f), val: '' });
      renderFilterBar(); renderHead(); renderRows();
    };
    const clr = box.querySelector('[data-clear]');
    if (clr) clr.onclick = () => { state.conds = []; state.condLogic = 'and'; renderFilterBar(); renderHead(); renderRows(); };
    box.querySelectorAll('[data-clogic]').forEach(b => {
      b.onclick = () => { state.condLogic = b.getAttribute('data-clogic'); renderFilterBar(); renderRows(); };
    });
    const mf = $('cv-morefilter');
    if (mf) mf.textContent = state.filterOpen ? '▲ 收起筛选' : '🔽 更多筛选' + (state.conds.length ? ' (' + state.conds.length + ')' : '');
  }

  /* 材质大类：包含免漆→免漆、混油→混油、木皮→木皮，其余→其它 */
  function matGroup(m) {
    m = String(m || '');
    if (m.includes('免漆')) return '免漆';
    if (m.includes('混油')) return '混油';
    if (m.includes('木皮')) return '木皮';
    return '其它';
  }
  function matStatHtml(r) {
    const cats = r.rules.categories.map(c => ({ id: c.id, name: c.name }));
    const mats = ['免漆', '混油', '木皮', '其它'];
    const stat = {};   // catId → mat → {n, area}
    r.recs.forEach(rec => {
      const g = matGroup(rec.std['材质']);
      const area = (rec.cutL + rec.offL) * (rec.cutW + rec.offW) * (rec.std['数量'] || 1) / 1e6;   // ㎡
      const k = rec.catId;
      stat[k] = stat[k] || {}; stat[k][g] = stat[k][g] || { n: 0, area: 0 };
      stat[k][g].n++; stat[k][g].area += area;
    });
    const cell = (o) => o ? (o.n + ' 块 · ' + o.area.toFixed(2) + ' ㎡') : '<span class="hint">—</span>';
    let html = '<table class="tbl" style="font-size:12px;margin:8px 0 2px"><thead><tr><th style="text-align:left">开料去向</th>' +
      mats.map(m => '<th>' + m + '</th>').join('') + '<th>合计</th></tr></thead><tbody>';
    let tot = { n: 0, area: 0 }, byMat = {};
    cats.forEach(c => {
      const s2 = stat[c.id] || {};
      let cn = 0, ca = 0;
      html += '<tr><td><b>' + esc(c.name) + '</b></td>' + mats.map(m => {
        const o = s2[m]; if (o) { cn += o.n; ca += o.area; }
        return '<td>' + cell(o) + '</td>';
      }).join('') + '<td><b>' + cn + ' 块 · ' + ca.toFixed(2) + ' ㎡</b></td></tr>';
      tot.n += cn; tot.area += ca;
      mats.forEach(m => { const o = s2[m]; if (o) { byMat[m] = byMat[m] || { n: 0, area: 0 }; byMat[m].n += o.n; byMat[m].area += o.area; } });
    });
    html += '<tr style="background:#f5f8ff"><td><b>合计</b></td>' + mats.map(m => '<td><b>' + (byMat[m] ? byMat[m].n + ' 块 · ' + byMat[m].area.toFixed(2) + ' ㎡' : '<span class="hint">—</span>') + '</b></td>').join('') +
      '<td><b>' + tot.n + ' 块 · ' + tot.area.toFixed(2) + ' ㎡</b></td></tr></tbody></table>';
    return html;
  }
  function clearOverrides() {
    const n = state.overrides.size;
    if (!n) { toast('没有手动调整过的板件'); return; }
    if (!confirm('清除全部 ' + n + ' 块板的手动调整，恢复按规则的自动分流？')) return;
    state.overrides.clear();
    window.ConvertEngine.reclassify(state.result, state.overrides);
    refreshStatLine(); renderRows();
    toast('已清除 ' + n + ' 块手动调整，恢复自动分流');
  }

  /* ================= 可视化规则编辑器 ================= */
  function ruleRowHtml(ci, gi, ri, rule) {
    /* 双条件：整条规则就是一个括号组（V5 同款）——勾选后外层的单条件输入隐藏，避免看起来像三条 */
    const pairOn = !!rule.pair;
    const needVal = rule.op !== 'empty' && rule.op !== 'notempty';
    const emptyWarn = !pairOn && (rule.op === 'contains' || rule.op === '==') && !String(rule.value || '').trim();
    const notcontainsWarn = !pairOn && rule.op === 'notcontains' && !String(rule.value || '').trim();
    const outerHtml = pairOn ? '' :
      '<select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="col">' + colOpts(rule.col) + '</select>' +
      '<select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="op">' + opOpts(rule.op) + '</select>' +
      (needVal ? '<input data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="value" value="' + esc(rule.value == null ? '' : rule.value) + '" placeholder="值" style="width:90px' + (emptyWarn ? ';border-color:#e74c3c;background:#fff5f5' : '') + '">' : '<span class="hint">无需值</span>');
    const warnHtml = emptyWarn ? '<span class="hint" style="color:#e74c3d">⚠ 关键词为空，这条条件不会命中任何板件</span>'
      : notcontainsWarn ? '<span class="hint" style="color:#e74c3d">⚠ 关键词为空，「不包含空」等于全部命中</span>' : '';
    const linkHtml = ri === 0 ? '<span class="hint" style="width:56px;text-align:center;display:inline-block">首条</span>'
      : '<select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="link"><option value="or"' + (rule.link === 'or' ? ' selected' : '') + '>或者</option><option value="and"' + (rule.link === 'and' ? ' selected' : '') + '>并且</option></select>';
    const pairHtml = pairOn
      ? '<div style="flex-basis:100%;margin:4px 0;padding-left:24px;border-left:3px solid #d0d7e2"><span class="hint">（双条件组——整条规则就是括号里的内容）</span><br>' +
        '( ' + subSel(ci, gi, ri, 0, rule) + ' <select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="inner"><option value="and"' + (rule.inner !== 'or' ? ' selected' : '') + '>并且</option><option value="or"' + (rule.inner === 'or' ? ' selected' : '') + '>或者</option></select> ' + subSel(ci, gi, ri, 1, rule) + ' )</div>'
      : '';
    return '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:5px 0;border-bottom:1px dashed #eee">' +
      linkHtml +
      outerHtml +
      warnHtml +
      '<label style="font-size:12px"><input type="checkbox" data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="orEmpty"' + (rule.orEmpty ? ' checked' : '') + '> 或空值</label>' +
      '<label style="font-size:12px"><input type="checkbox" data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="offsetOnly"' + (rule.offsetOnly ? ' checked' : '') + '> 仅加分</label>' +
      '<span class="hint">长+<input data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="lenAdd" value="' + (rule.lenAdd || 0) + '" style="width:46px"> 宽+<input data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="widAdd" value="' + (rule.widAdd || 0) + '" style="width:46px"></span>' +
      '<label style="font-size:12px"><input type="checkbox" data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-k="pair"' + (pairOn ? ' checked' : '') + '> 双条件</label>' +
      pairHtml +
      '<button class="btn sm danger" data-delrule="' + ci + '.' + gi + '.' + ri + '">删</button></div>';
  }
  function colOpts(sel) { return EDIT_COLS.map(c => '<option value="' + esc(c) + '"' + (sel === c ? ' selected' : '') + '>' + esc(c) + '</option>').join(''); }
  function opOpts(sel) { return OPS.map(o => '<option value="' + o[0] + '"' + (sel === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join(''); }
  function subSel(ci, gi, ri, si, rule) {
    const s = (rule.sub || [])[si] || {};
    return '<select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-sub="' + si + '" data-k="col">' + colOpts(s.col) + '</select>' +
      '<select data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-sub="' + si + '" data-k="op">' + opOpts(s.op) + '</select>' +
      '<input data-ci="' + ci + '" data-g="' + gi + '" data-r="' + ri + '" data-sub="' + si + '" data-k="value" value="' + esc(s.value == null ? '' : s.value) + '" placeholder="值" style="width:80px">';
  }
  function catHtml(cat, ci) {
    const hit = state.result ? (state.result.recs.filter(x => x.catId === cat.id).length) : 0;
    const groups = (cat.groups || []).map((g, gi) =>
      '<div style="border:1px solid #e3e8ef;border-radius:8px;padding:8px;margin:6px 0;background:#fbfcfe">' +
      '<div class="hint" style="margin:0 0 4px">条件组 ' + (gi + 1) + '（组间是「且」——所有组都成立才归类）' +
      '<button class="btn sm danger" style="float:right" data-delgroup="' + ci + '.' + gi + '">删组</button></div>' +
      (g.rules || []).map((rule, ri) => ruleRowHtml(ci, gi, ri, rule)).join('') +
      '<div style="margin-top:6px"><button class="btn sm" data-addrule="' + ci + '.' + gi + '">＋加条件</button></div></div>').join('');
    return '<div style="border:2px solid ' + esc(cat.color || '#ccc') + ';border-radius:10px;padding:10px;margin:10px 0">' +
      '<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">' +
      '<input data-catname="' + ci + '" value="' + esc(cat.name) + '" title="分类名（=导出文件名后缀）" style="width:130px;font-weight:bold">' +
      '<input data-catcolor="' + ci + '" value="' + esc(cat.color || '#cccccc') + '" type="color" style="width:40px;height:26px;padding:0" title="高亮色">' +
      '<span class="hint">命中 ' + hit + ' 块</span>' +
      '<span style="flex:1"></span>' +
      '<button class="btn sm danger" data-delcat="' + ci + '">删除分类</button></div>' +
      groups +
      '<button class="btn sm" data-addgroup="' + ci + '">＋加条件组</button>' +
      '</div>';
  }

  function renderRuleEditor() {
    const panel = $('cv-rulepanel');
    if (!panel) return;
    const r = state.rules;
    panel.innerHTML = '<div class="card"><h3>⚙ 分流规则编辑器</h3>' +
      '<p class="hint" style="margin:0 0 8px">分类按<b>从上到下顺序判定，先命中先用</b>；<b>兜底分类 = 没命中任何条件的板件的去向，务必设置对</b>（例如：特殊板→电子锯、其余全部→雕刻机，就把兜底设为雕刻机）。条件组之间是「且」；组内从第 2 条起选「或者/并且」从左到右依次结合。「双条件」勾选后，整条规则就是括号里那两条（外层单条件输入会隐藏，已填的值自动带入括号第一条）。「仅加分」条件不参与分类，只在命中时给<b>开料长度/开料宽度</b>加上 长+/宽+（多个命中取最大）。改完点「重新分流」预览效果，确认后「保存规则」（全部电脑生效）。</p>' +
      '<div id="cv-cats">' + r.categories.map((c, i) => catHtml(c, i)).join('') + '</div>' +
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px">' +
      '<button class="btn sm" id="cv-addcat">＋加分类</button>' +
      '<label>兜底分类：<select id="cv-fallback">' + r.categories.map(c => '<option value="' + esc(c.id) + '"' + (c.id === r.fallback ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></label>' +
      '<label style="font-size:13px"><input type="checkbox" id="cv-nameclean"' + (r.opts && r.opts.nameClean !== false ? ' checked' : '') + '> 板件名称清洗（去房间前缀/重复段）</label>' +
      '<label style="font-size:13px"><input type="checkbox" id="cv-matcolor"' + (r.opts && r.opts.matColor ? ' checked' : '') + '> 材质附加颜色</label>' +
      '<span style="flex:1"></span>' +
      '<button class="btn sm" id="cv-expRules" title="把当前规则导出为 json 文件备份">⬇ 导出规则</button>' +
      '<button class="btn sm" id="cv-impRules" title="从 json 文件导入规则（覆盖当前）">⬆ 导入规则</button>' +
      '<input type="file" id="cv-impfile" accept=".json" style="display:none">' +
      '<button class="btn" id="cv-reclv">🔄 重新分流</button>' +
      (isAdmin() ? '<button class="btn primary" id="cv-saverules">💾 保存规则</button>' : '<span class="hint">规则修改需管理员保存</span>') +
      '</div></div>';

    /* 事件绑定：数据直接改 state.rules 对象 */
    panel.querySelectorAll('[data-ci][data-k]').forEach(el => {
      const ci = +el.getAttribute('data-ci'), gi = +el.getAttribute('data-g'), ri = +el.getAttribute('data-r'), k = el.getAttribute('data-k');
      const sub = el.getAttribute('data-sub');
      const rule = state.rules.categories[ci].groups[gi].rules[ri];
      if (!rule) return;
      const target = (sub !== null && sub !== undefined && sub !== '') ? (rule.sub = rule.sub || [])[+sub] : rule;
      const apply = v => {
        if (k === 'orEmpty' || k === 'offsetOnly' || k === 'pair') {
          target[k] = el.checked;
          if (k === 'pair') {
            if (target.pair && !target.sub) target.sub = [{ col: target.col, op: target.op, value: target.value, orEmpty: false, lenAdd: 0, widAdd: 0 }, { col: '纹理', op: 'contains', value: '', orEmpty: false, lenAdd: 0, widAdd: 0 }];
            renderRuleEditor();   // 勾选后外层单条件输入隐藏（整条规则=括号组）
          }
        } else if (k === 'lenAdd' || k === 'widAdd') {
          target[k] = parseFloat(v) || 0;
        } else {
          target[k] = v;
        }
      };
      if (el.type === 'checkbox') el.onchange = () => apply(el.checked);
      else el.onchange = el.oninput = () => apply(el.value);
    });
    panel.querySelectorAll('[data-catname]').forEach(el => { el.oninput = () => { state.rules.categories[+el.getAttribute('data-catname')].name = el.value; }; });
    panel.querySelectorAll('[data-catcolor]').forEach(el => { el.oninput = () => { state.rules.categories[+el.getAttribute('data-catcolor')].color = el.value; }; });
    panel.querySelectorAll('[data-delrule]').forEach(btn => {
      btn.onclick = () => { const [ci, gi, ri] = btn.getAttribute('data-delrule').split('.').map(Number); state.rules.categories[ci].groups[gi].rules.splice(ri, 1); renderRuleEditor(); };
    });
    panel.querySelectorAll('[data-addrule]').forEach(btn => {
      btn.onclick = () => { const [ci, gi] = btn.getAttribute('data-addrule').split('.').map(Number); state.rules.categories[ci].groups[gi].rules.push({ col: '材质', op: 'contains', value: '', link: 'or', orEmpty: false, offsetOnly: false, lenAdd: 0, widAdd: 0 }); renderRuleEditor(); };
    });
    panel.querySelectorAll('[data-delgroup]').forEach(btn => {
      btn.onclick = () => { const [ci, gi] = btn.getAttribute('data-delgroup').split('.').map(Number); state.rules.categories[ci].groups.splice(gi, 1); renderRuleEditor(); };
    });
    panel.querySelectorAll('[data-addgroup]').forEach(btn => {
      btn.onclick = () => { state.rules.categories[+btn.getAttribute('data-addgroup')].groups.push({ match: 'any', rules: [{ col: '门板', op: '==', value: '', link: 'or', orEmpty: false, offsetOnly: false, lenAdd: 0, widAdd: 0 }] }); renderRuleEditor(); };
    });
    panel.querySelectorAll('[data-delcat]').forEach(btn => {
      btn.onclick = () => {
        const ci = +btn.getAttribute('data-delcat');
        if (state.rules.categories.length <= 1) { toast('至少保留一个分类', 1); return; }
        if (!confirm('删除分类「' + state.rules.categories[ci].name + '」？')) return;
        const delId = state.rules.categories[ci].id;
        state.rules.categories.splice(ci, 1);
        if (state.rules.fallback === delId) state.rules.fallback = state.rules.categories[0].id;
        renderRuleEditor();
      };
    });
    document.getElementById('cv-addcat').onclick = () => {
      state.rules.categories.push({ id: 'cat' + Date.now().toString(36), name: '新分类', color: '#2f6fed', groups: [{ match: 'any', rules: [{ col: '材质', op: 'contains', value: '', link: 'or', orEmpty: false, offsetOnly: false, lenAdd: 0, widAdd: 0 }] }] });
      renderRuleEditor();
    };
    document.getElementById('cv-fallback').onchange = e => { state.rules.fallback = e.target.value; };
    document.getElementById('cv-nameclean').onchange = e => { state.rules.opts = state.rules.opts || {}; state.rules.opts.nameClean = e.target.checked; };
    document.getElementById('cv-matcolor').onchange = e => { state.rules.opts = state.rules.opts || {}; state.rules.opts.matColor = e.target.checked; };
    document.getElementById('cv-expRules').onclick = () => {
      const blob = new Blob([JSON.stringify(state.rules, null, 1)], { type: 'application/json' });
      download('分流规则备份_' + new Date().toISOString().slice(0, 10) + '.json', blob);
    };
    document.getElementById('cv-impRules').onclick = () => document.getElementById('cv-impfile').click();
    document.getElementById('cv-impfile').onchange = e => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then(t => {
        try {
          state.rules = window.ConvertEngine.normalizeRules(JSON.parse(t));
          renderRuleEditor();
          toast('规则已导入（未保存——点「保存规则」才会对全部电脑生效）');
        } catch (er) { toast('导入失败：' + er.message, 1); }
      });
    };
    document.getElementById('cv-reclv').onclick = () => {
      if (!state.csvText) { toast('先拖入一个样表 CSV 再重新分流', 1); return; }
      try {
        /* 从 CSV 重跑（名称清洗/材质颜色开关也重新生效），再按规则自动分流；
           手动改判(overrides 按行号 ri 记录，同一文件行号不变)保留——与 V5 manual 语义一致 */
        state.result = window.ConvertEngine.run({ text: state.csvText, rules: state.rules });
        window.ConvertEngine.reclassify(state.result, state.overrides);
        renderResult(); renderRuleEditor();
        toast('重新分流完成：' + Object.entries(state.result.stats).map(([k, v]) => k + ' ' + v).join('、') + (state.overrides.size ? '（手动调整 ' + state.overrides.size + ' 块已保留）' : ''));
      } catch (e) { toast('分流失败：' + e.message, 1); }
    };
    const saveBtn = document.getElementById('cv-saverules');
    if (saveBtn) saveBtn.onclick = async () => {
      try {
        await api('/api/convert/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: JSON.stringify(state.rules) }) });
        toast('规则已保存到服务器（全部电脑生效）');
      } catch (e) { toast('保存失败：' + e.message, 1); }
    };
  }

  const apiObj = { open, leave() {
    cvRenderSeq++;
    clearTimeout(state._cfTimer);
    const ov = document.getElementById('cv-distov'); if (ov) ov.remove();   /* M1-108 切页清理整体筛选弹窗 */
    if (state._dragCleanup) { state._dragCleanup(); state._dragCleanup = null; }
  },
    _matchOp: matchOp, _matGroup: matGroup, _confirmOverwrite: confirmOverwriteDialog, _importToOrders: importToOrders };
  if (typeof window !== 'undefined') window.ConvertPage = apiObj;
  /* Node 下供测试引用（浏览器无影响） */
  if (typeof module !== 'undefined' && module.exports) module.exports = apiObj;
})();
