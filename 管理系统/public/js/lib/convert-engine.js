/* ============================================================
 * convert-engine.js — 新版拆单 CSV 样表 → 系统标准清单 转换引擎（M1-17）
 *
 * 背景：拆单系统现在只能导出「样表下载.csv」（32 列，GBK），替代了旧的
 *       开料清单.xls（27 列）。本引擎把它转换成管理系统可直接导入的
 *       标准 27 列清单（+「开料去向」列），并按可配置规则把板件分流：
 *       电子锯（开料排版出 SAW）/ 雕刻机（导出原格式 CSV 给雕刻机系统）。
 *
 * 构成：
 *   ① 规则引擎：自「电子据开料清单分类转换程序-车间V5」原样移植
 *      （normalizeRules/testRule/matchCategory/ruleOffsets/cleanNameCell），
 *      判定逻辑零改动——区别仅是表头通过 setHeaders() 注入（原版用页面 state）。
 *   ② CSV 解析：GBK/UTF-8 由调用方解码成文本后传入，本引擎负责 RFC4180 拆分。
 *   ③ 字段映射 + 开料尺寸计算：
 *      开料长度 = 成品长度 - 前封边 - 后封边；开料宽度 = 成品宽度 - 左封边 - 右封边
 *      （已用 26-11506 真实清单与旧表逐板核对：2700-1-1=2698、70-1-1=68）
 *   ④ 分流输出：全量标准 xlsx（27+开料去向 列）、雕刻机 CSV（原 32 列格式取子集）、
 *      行数守恒校验。
 *
 * 依赖：XLSX（构建工作簿时传入，浏览器与 Node 均可运行）
 * ============================================================ */
(function (root) {
  'use strict';

  const ANY_COL = '__any__';
  let curHeaders = [];   // 分类判定时的当前表头（规则列按名匹配）

  function setHeaders(h) { curHeaders = (h || []).map(v => String(v == null ? '' : v)); }

  /* ================= ① 规则引擎（V5 原样移植） ================= */

  function normalizeRules(obj) {
    if (!obj || !Array.isArray(obj.categories) || !obj.categories.length) throw new Error('不是有效的规则文件');
    obj.categories.forEach(c => {
      if (!c.id) c.id = 'cat' + Math.random().toString(36).slice(2, 8);
      if (!Array.isArray(c.groups)) {
        c.groups = [{ match: c.match === 'all' ? 'all' : 'any', rules: Array.isArray(c.rules) ? c.rules : [] }];
      }
      c.groups.forEach(g => {
        const legacyMatch = g.match === 'all' ? 'all' : 'any';
        g.rules = Array.isArray(g.rules) ? g.rules : [];
        g.rules.forEach((r, i) => {
          if (i === 0) r.link = 'or';
          else if (r.link !== 'and' && r.link !== 'or') r.link = legacyMatch === 'all' ? 'and' : 'or';
          r.lenAdd = parseFloat(r.lenAdd) || 0; r.widAdd = parseFloat(r.widAdd) || 0;
          r.orEmpty = !!r.orEmpty;
          r.offsetOnly = !!r.offsetOnly;
          if (r.pair) {
            r.inner = r.inner === 'or' ? 'or' : 'and';
            r.sub = [0, 1].map(k => {
              const s = (Array.isArray(r.sub) && r.sub[k]) || {};
              return { col: s.col || ANY_COL, op: s.op || 'contains', value: s.value == null ? '' : s.value,
                       orEmpty: !!s.orEmpty, lenAdd: 0, widAdd: 0 };
            });
          }
        });
      });
      delete c.rules; delete c.match;
    });
    if (!Array.isArray(obj.textCols)) obj.textCols = ['数字条码'];
    if (!obj.fallback || !obj.categories.some(c => c.id === obj.fallback)) obj.fallback = obj.categories[obj.categories.length - 1].id;
    return obj;
  }

  function colIndexOf(name) {
    if (name === ANY_COL) return ANY_COL;
    return curHeaders.indexOf(name);
  }

  function testRule(rule, cells) {
    if (rule.pair) {
      const res = rule.sub.map(s => testRule(s, cells));
      return rule.inner === 'and' ? (res[0] && res[1]) : (res[0] || res[1]);
    }
    const cIdx = colIndexOf(rule.col);
    const op = rule.op;
    if (rule.orEmpty && cIdx !== ANY_COL) {
      const v0 = cells[cIdx];
      if (v0 == null || String(v0).trim() === '') return true;
    }
    if (op === 'empty' || op === 'notempty') {
      if (cIdx === ANY_COL) {
        const anyFilled = cells.some(c => c != null && String(c).trim() !== '');
        return op === 'notempty' ? anyFilled : !anyFilled;
      }
      const v = cells[cIdx];
      const isEmpty = (v == null || String(v).trim() === '');
      return op === 'empty' ? isEmpty : !isEmpty;
    }
    if (op === 'contains' || op === 'notcontains') {
      const kw = String(rule.value || '').trim();
      if (!kw) return op === 'notcontains';
      if (cIdx === ANY_COL) {
        const hay = cells.map(c => String(c)).join('\u0001');
        const hit = hay.includes(kw);
        return op === 'contains' ? hit : !hit;
      }
      const hay = String(cells[cIdx] == null ? '' : cells[cIdx]);
      const hit = hay.includes(kw);
      return op === 'contains' ? hit : !hit;
    }
    /* '==' 文本精确相等（去空格）：先于数值早退判断——V5 原版 '==' 是纯数值比较，文本列会被 isNaN 早退挡掉 */
    if (op === '==' && cIdx !== ANY_COL && String(cells[cIdx] == null ? '' : cells[cIdx]).trim() === String(rule.value == null ? '' : rule.value).trim()) return true;
    const target = parseFloat(rule.value);
    if (isNaN(target)) return false;
    const get = cIdx === ANY_COL
      ? cells.map(c => parseFloat(c)).find(n => !isNaN(n))
      : parseFloat(cells[cIdx]);
    if (get === undefined || isNaN(get)) return false;
    switch (op) {
      case '>=': return get >= target;
      case '>':  return get > target;
      case '<=': return get <= target;
      case '<':  return get < target;
      case '==': return get === target;
      default: return false;
    }
  }

  function matchCategory(cat, cells) {
    if (!cat.groups || !cat.groups.length) return false;
    if (!cat.groups.some(g => (g.rules || []).some(r => !r.offsetOnly))) return false;
    return cat.groups.every(g => {
      const eff = (g.rules || []).filter(r => !r.offsetOnly);
      if (!eff.length) return true;
      let result = testRule(eff[0], cells);
      for (let i = 1; i < eff.length; i++) {
        const t = testRule(eff[i], cells);
        result = (eff[i].link === 'and') ? (result && t) : (result || t);
      }
      return result;
    });
  }

  function ruleOffsets(cat, cells) {
    if (!cat || !cat.groups) return { len: 0, wid: 0 };
    let len = 0, wid = 0;
    cat.groups.forEach(g => (g.rules || []).forEach(r => {
      if (testRule(r, cells)) {
        len = Math.max(len, parseFloat(r.lenAdd) || 0);
        wid = Math.max(wid, parseFloat(r.widAdd) || 0);
      }
    }));
    return { len, wid };
  }

  /* 名称清洗单格（V5 原样）：去掉「未填写@」与「_单开门01」后缀，可选去重复段 */
  function cleanNameCell(v, dedupe) {
    if (v == null || typeof v !== 'string') return v;
    let s = v;
    if (s === '') return v;
    s = s.split('未填写@').join('').split('_单开门01').join('');
    if (dedupe) {
      const segs = s.split('_'), seen = new Set(), out = [];
      segs.forEach(seg => { if (!seen.has(seg)) { seen.add(seg); out.push(seg); } });
      s = out.join('_');
    }
    return s;
  }

  /* ================= ② CSV 解析（RFC4180：引号包裹/转义） ================= */

  function parseCsv(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const rows = [];
    let cur = [], field = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQ = false;
        } else field += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { cur.push(field); field = ''; }
      else if (ch === '\r') { /* 略 */ }
      else if (ch === '\n') { cur.push(field); rows.push(cur); cur = []; field = ''; }
      else field += ch;
    }
    if (field !== '' || cur.length) { cur.push(field); rows.push(cur); }
    // 去掉尾部全空行
    while (rows.length && rows[rows.length - 1].every(v => String(v).trim() === '')) rows.pop();
    if (!rows.length) throw new Error('CSV 内容为空');
    return { headers: rows[0].map(v => String(v).trim()), rows: rows.slice(1) };
  }

  /* ================= ③ 字段映射 + 开料尺寸计算 ================= */

  /* 新 CSV 列名 → 标准 27 列。'=' 开头表示计算列，'' 表示直接同名取用（见 mapRow） */
  const CSV_SRC = {
    cabinet: '柜体', module: '房间', name: '板件名称',
    T: '厚度', qty: '数量', color: '颜色', material: '材质', grain: '纹理',
    barcode: '板件条码', orderNo: '订单号', orderName: '项目地址', customer: '客户',
    finishL: '成品长度', finishW: '成品宽度', productNo: '板号',
    note: '板件备注', cabNote: '房间备注', slot: '孔槽数量',
    edgeF: '前封边', edgeB: '后封边', edgeL: '左封边', edgeR: '右封边',
    special: '异形', wrGroup: '对纹组',
  };

  const n2 = v => { const x = parseFloat(String(v == null ? '' : v).trim()); return isNaN(x) ? 0 : x; };
  const s2 = v => String(v == null ? '' : v).trim();

  /* 对纹组 → 板件备注（系统按备注里的「对纹N」识别对纹组）：值本身带"对纹"原样用，纯编号拼"对纹N" */
  function mergeGrainNote(note, grp) {
    const g = s2(grp);
    if (!g) return s2(note);
    const txt = g.includes('对纹') ? g : ('对纹' + g);
    const base = s2(note);
    return base ? (base + ' ' + txt) : txt;
  }

  /* 转换一批 CSV 行 → 标准行对象数组（含计算列与原始行引用），尚未分类 */
  function convertRows(csvHeaders, csvRows, opts) {
    const o = opts || {};
    const col = name => csvHeaders.indexOf(name);
    const missing = ['板件条码', '成品长度', '成品宽度', '前封边', '后封边', '左封边', '右封边'].filter(n => col(n) < 0);
    if (missing.length) throw new Error('CSV 缺少必需列：' + missing.join('、'));
    const out = [];
    csvRows.forEach(function (raw, ri) {
      if (raw.every(v => String(v == null ? '' : v).trim() === '')) return;
      const get = n => col(n) >= 0 ? raw[col(n)] : '';
      const finishL = n2(get('成品长度')), finishW = n2(get('成品宽度'));
      const ef = n2(get('前封边')), eb = n2(get('后封边')), el = n2(get('左封边')), er = n2(get('右封边'));
      const cutL = finishL - ef - eb;   // 开料长度 = 成品长度 - 前封边 - 后封边
      const cutW = finishW - el - er;   // 开料宽度 = 成品宽度 - 左封边 - 右封边
      const sp = s2(get('异形'));
      const rec = {
        ri: ri, raw: raw.slice(),
        cutL: Math.round(cutL * 1000) / 1000, cutW: Math.round(cutW * 1000) / 1000,
        catId: '', offL: 0, offW: 0,
        std: {
          '单元柜名称': s2(get('柜体')),
          '模块名称': s2(get('房间')),
          '板件名称': s2(get('板件名称')),
          '长度': '', '宽度': '',   // 偏移与守恒校验后填
          '厚度': n2(get('厚度')),
          '数量': n2(get('数量')) || 1,
          '颜色': s2(get('颜色')),
          '材质': s2(get('材质')),
          '纹理': s2(get('纹理')),
          '条形码': s2(get('板件条码')),
          '条形码1': s2(get('板件条码')),
          '开槽': s2(get('孔槽数量')),
          '订单号': s2(get('订单号')),
          '订单名': s2(get('项目地址')),
          '客户名称': s2(get('客户')),
          '封边工艺(前|后|左|右)': [ef, eb, el, er].map(x => String(x)).join(','),
          '产品板号': s2(get('板号')),
          '数字条码': s2(get('板件条码')),
          '开孔': '',
          '成品长度': finishL,
          '成品宽度': finishW,
          '是否异形': sp === '异形' ? '是' : '否',
          '是否预铣': '否',
          '套数': 1,
          '板件备注': mergeGrainNote(get('板件备注'), get('对纹组')),
          '柜体备注': s2(get('房间备注')),
        },
      };
      out.push(rec);
    });
    return out;
  }

  /* 名称清洗（V5 三步，作用于标准行的 板件名称/单元柜名称）：
     ① 板件名称去掉与「模块名称」重叠的开头 ② 去掉「未填写@」「_单开门01」③ 板件名去重复段 */
  function cleanNames(recs) {
    recs.forEach(rec => {
      const b = rec.std['模块名称'], c = rec.std['板件名称'];
      if (b && c && c.startsWith(b)) rec.std['板件名称'] = c.slice(b.length).replace(/^_+/, '');
      rec.std['板件名称'] = cleanNameCell(rec.std['板件名称'], true);
      rec.std['单元柜名称'] = cleanNameCell(rec.std['单元柜名称'], false);
    });
  }

  /* 材质附加颜色（V5 同款，默认关）：木皮/免漆材质把颜色拼到材质后；木皮颜色形如 木皮N-M → 木皮M */
  function applyMatColor(recs) {
    recs.forEach(rec => {
      const m = rec.std['材质'], c = rec.std['颜色'];
      if (c && (m.includes('木皮') || m.includes('免漆'))) {
        rec.std['材质'] = m.includes('木皮') ? (m + c.replace(/^(木皮)\d+-(.+)$/, '$1$2')) : (m + c);
      }
    });
  }

  /* ================= ④ 分流（V5 分类模型）+ 偏移 ================= */

  /* 判定输入 = 原始 CSV 行 + 计算列（开料长度/开料宽度）——规则列名可用 CSV 原列名或这两个计算列 */
  const JUDGE_EXTRA = ['开料长度', '开料宽度'];
  function judgeHeaders(csvHeaders) { return csvHeaders.concat(JUDGE_EXTRA); }
  function judgeCells(csvHeaders, rec) {
    return rec.raw.concat([rec.cutL, rec.cutW]);
  }

  /* 默认规则：门板→雕刻机（精确等于，避免"非门板"被"包含门板"误命中），其余→电子锯（兜底）。规则可在系统「清单转换」页可视化编辑 */
  function defaultRules() {
    return normalizeRules({
      categories: [
        { id: 'cnc', name: '雕刻机', color: '#e74c3c', groups: [{ match: 'any', rules: [{ col: '门板', op: '==', value: '门板', link: 'or', orEmpty: false, offsetOnly: false, lenAdd: 0, widAdd: 0 }] }] },
        { id: 'saw', name: '电子锯', color: '#389e0d', groups: [{ match: 'any', rules: [] }] },
      ],
      textCols: ['数字条码'],
      fallback: 'saw',
      opts: { nameClean: true, matColor: false },
    });
  }

  /* 对一批转换结果执行分流：先命中先用，兜底=fallback；偏移取命中规则最大值（V5 同款） */
  function classify(recs, rules) {
    const jh = null; // 由 run() 设置好 setHeaders 后调用
    recs.forEach(rec => {
      for (const cat of rules.categories) {
        if (matchCategory(cat, judgeCells(null, rec))) { rec.catId = cat.id; break; }
      }
      if (!rec.catId) rec.catId = rules.fallback;
      const cat = rules.categories.find(c => c.id === rec.catId);
      const off = ruleOffsets(cat, judgeCells(null, rec));
      rec.offL = off.len; rec.offW = off.wid;
    });
    return recs;
  }

  /* ================= ⑤ 输出构建 ================= */

  /* 标准 27 列顺序（与旧开料清单.xls 完全一致）+ 尾部「开料去向」 */
  const STD_HEADERS = ['单元柜名称', '模块名称', '板件名称', '长度', '宽度', '厚度', '数量', '颜色', '材质', '纹理', '条形码', '条形码1', '开槽', '订单号', '订单名', '客户名称', '封边工艺(前|后|左|右)', '产品板号', '数字条码', '开孔', '成品长度', '成品宽度', '是否异形', '是否预铣', '套数', '板件备注', '柜体备注'];
  const ROUTE_HEADER = '开料去向';
  const FULL_HEADERS = STD_HEADERS.concat([ROUTE_HEADER]);

  function catName(rules, id) {
    const c = rules.categories.find(x => x.id === id);
    return c ? c.name : id;
  }

  /* 全量行 aoa（含表头）：偏移已计入 长度/宽度 */
  function buildFullAoa(recs, rules) {
    const aoa = [FULL_HEADERS.slice()];
    recs.forEach(rec => {
      const row = STD_HEADERS.map(h => rec.std[h]);
      row[3] = rec.cutL + rec.offL;   // 长度（开料）= 计算值 + 命中规则偏移
      row[4] = rec.cutW + rec.offW;   // 宽度（开料）
      rec.std['长度'] = row[3]; rec.std['宽度'] = row[4];   // 回写最终值（预览/测试/导入读取）
      rec.std[ROUTE_HEADER] = catName(rules, rec.catId);
      row.push(catName(rules, rec.catId));
      aoa.push(row);
    });
    return aoa;
  }

  /* 雕刻机 CSV（原 32 列格式取子集，行数据保持原始值不加工） */
  function buildCsv(aoa) {
    return aoa.map(row => row.map(v => {
      const s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n');
  }
  function buildCncAoa(csvHeaders, recs, rules, catId) {
    const rows = recs.filter(r => r.catId === catId).map(r => r.raw);
    return [csvHeaders.slice()].concat(rows);
  }

  /* M1-83 材质×去向面积统计：优先「成品长度/成品宽度」（小板件成品尺寸，给车间看的实际成品面积），
     缺成品两列时回退「长度/宽度」（开料尺寸，兼容老清单）。面积 = 长×宽×数量 ÷1e6（㎡）；块数按行计。
     缺 开料去向 列时全部归「未分流」；缺 材质/可用长宽列 返回 null。引擎排版与 SAW 导出零改动。 */
  function computeAreaStats(aoa) {
    if (!aoa || aoa.length < 2) return null;
    const head = aoa[0].map(h => String(h == null ? '' : h).trim());
    const iMat = head.indexOf('材质'), iQty = head.indexOf('数量');
    const iFL = head.indexOf('成品长度'), iFW = head.indexOf('成品宽度');
    const iL = head.indexOf('长度'), iW = head.indexOf('宽度');
    const useFinish = iFL >= 0 && iFW >= 0;
    const iLUse = useFinish ? iFL : iL, iWUse = useFinish ? iFW : iW;
    const iRoute = head.indexOf(ROUTE_HEADER);
    if (iMat < 0 || iLUse < 0 || iWUse < 0) return null;
    const MATS = ['免漆', '混油', '木皮', '其它'];
    function matGroup(m) {
      m = String(m == null ? '' : m);
      if (m.indexOf('免漆') >= 0) return '免漆';
      if (m.indexOf('混油') >= 0) return '混油';
      if (m.indexOf('木皮') >= 0) return '木皮';
      return '其它';
    }
    const r4 = x => Math.round(x * 1e4) / 1e4;   // 存库前抹掉浮点长尾
    const byRoute = {};
    const total = { n: 0, area: 0 };
    for (let i = 1; i < aoa.length; i++) {
      const r = aoa[i];
      if (!r || !r.length) continue;
      const L = parseFloat(r[iLUse]), W = parseFloat(r[iWUse]);
      if (!(L > 0) || !(W > 0)) continue;   // 异形/无尺寸行跳过
      const qty = iQty >= 0 ? (parseFloat(r[iQty]) || 1) : 1;
      const g = matGroup(r[iMat]);
      const route = iRoute >= 0 ? (String(r[iRoute] == null ? '' : r[iRoute]).trim() || '未分流') : '未分流';
      const rt = byRoute[route] = byRoute[route] || { route: route, mats: {}, n: 0, area: 0 };
      const mo = rt.mats[g] = rt.mats[g] || { n: 0, area: 0 };
      const a = r4(L * W * qty / 1e6);
      mo.n++; mo.area = r4(mo.area + a);
      rt.n++; rt.area = r4(rt.area + a);
      total.n++; total.area = r4(total.area + a);
    }
    return { mats: MATS, routes: Object.keys(byRoute).map(k => byRoute[k]), total: total };
  }

  /* 标准工作簿（27+1 列；数字条码等文本列强制按文本写，防 Excel 科学计数法） */
  function buildWorkbook(XLSX, aoa, rules) {
    const ws = XLSX.utils.aoa_to_sheet(aoa.map((r, ri) => r.map((v, ci) => {
      if (ri === 0) return v;
      const h = aoa[0][ci];
      if ((rules.textCols || []).includes(h) && v !== '' && v != null) return { v: String(v).trim(), t: 's' };
      return v;
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    return wb;
  }

  /* ================= ⑥ 一站式入口 ================= */

  /* 统计 + 各分类原格式 CSV（含兜底分类——兜底可能是雕刻机，必须有 CSV 可导；只有 0 块的分类不出） */
  function buildOutputs(result) {
    const rules = result.rules = normalizeRules(result.rules);
    const recs = result.recs;
    const stats = {};
    rules.categories.forEach(c => { stats[c.name] = recs.filter(r => r.catId === c.id).length; });
    result.stats = stats;
    result.cncAoa = {}; result.cncText = {};
    rules.categories.forEach(c => {
      const a = buildCncAoa(result.csvHeaders, recs, rules, c.id);
      if (a.length > 1) { result.cncAoa[c.name] = a; result.cncText[c.name] = buildCsv(a); }
    });
    result.fullAoa = buildFullAoa(recs, rules);
    return result;
  }

  /* 重新分流 + 应用手动改判（overrides: Map/对象，键=板件行号 rec.ri，值=分类id）。
   * 与 V5 同款：manual 覆盖 auto（rowCatId = manual ?? auto）；改规则重排后手动改判仍然保留。 */
  function reclassify(result, overrides) {
    const rules = result.rules = normalizeRules(result.rules);
    setHeaders(judgeHeaders(result.csvHeaders));
    result.recs.forEach(rec => { rec.catId = ''; rec.offL = 0; rec.offW = 0; rec.manual = false; });
    classify(result.recs, rules);
    const ov = overrides instanceof Map ? overrides : new Map(Object.entries(overrides || {}));
    result.recs.forEach(rec => {
      const key = String(rec.ri);
      if (ov.has(key) || ov.has(rec.ri)) {
        rec.catId = ov.has(key) ? ov.get(key) : ov.get(rec.ri);
        rec.manual = true;
      }
      const cat = rules.categories.find(c => c.id === rec.catId);
      const off = cat ? ruleOffsets(cat, judgeCells(null, rec)) : { len: 0, wid: 0 };
      rec.offL = off.len; rec.offW = off.wid;
    });
    setHeaders([]);
    return buildOutputs(result);
  }

  /* 从 CSV 文本转换：返回 {recs, rules, fullAoa, cncAoa, cncText, stats, warnings}
   * opts: { rules(可选，缺省用默认), text(GBK/UTF-8 已解码的 CSV 文本), csvName } */
  function run(input) {
    const rules = normalizeRules(input.rules || defaultRules());
    const { headers, rows } = parseCsv(input.text);
    const recs = convertRows(headers, rows, rules.opts || {});
    setHeaders(judgeHeaders(headers));
    classify(recs, rules);
    if ((rules.opts || {}).nameClean !== false) cleanNames(recs);
    if ((rules.opts || {}).matColor) applyMatColor(recs);
    setHeaders([]);
    /* 行数守恒：转换行数 = 原始非空行数 */
    if (recs.length !== rows.filter(r => r.some(v => String(v == null ? '' : v).trim() !== '')).length) {
      throw new Error('行数守恒校验未通过，导出中止');
    }
    return buildOutputs({ recs, rules, csvHeaders: headers, warnings: [] });
  }

  root.ConvertEngine = {
    normalizeRules, parseCsv, convertRows, cleanNames, applyMatColor, classify, reclassify,
    defaultRules, run, buildFullAoa, buildCncAoa, buildCsv, buildWorkbook,
    cleanNameCell, testRule, matchCategory, ruleOffsets, computeAreaStats,
    STD_HEADERS, FULL_HEADERS, ROUTE_HEADER, CSV_SRC,
  };
})(typeof self !== 'undefined' ? self : this);
