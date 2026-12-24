/* ============================================================
 * importer.js — 开料清单 Excel 导入解析
 * 支持 27 列标准清单格式（.xls / .xlsx），自动清洗 \t 与空格
 * ============================================================ */
(function (root) {
  'use strict';

  const FIELD_MAP = {
    '单元柜名称': 'cabinet',
    '模块名称': 'module',
    '板件名称': 'name',
    '长度': 'L',
    '宽度': 'W',
    '厚度': 'T',
    '数量': 'qty',
    '颜色': 'color',
    '材质': 'material',
    '纹理': 'grain',
    '条形码': 'barcode',
    '数字条码': 'qrcode',
    '开槽': 'slot',
    '订单号': 'orderNo',
    '订单名': 'orderName',
    '客户名称': 'customer',
    '封边工艺(前|后|左|右)': 'edge',
    '产品板号': 'productNo',
    '开孔': 'holes',
    '成品长度': 'finishL',
    '成品宽度': 'finishW',
    '是否异形': 'special',
    '是否预铣': 'premill',
    '套数': 'sets',
    '板件备注': 'note',
    '柜体备注': 'cabNote',
    '开料去向': 'route',   // M1-17 清单转换：电子锯/雕刻机分流标记（旧清单无此列则忽略）
  };

  const clean = function (s) { return s == null ? '' : String(s).replace(/\t/g, '').trim(); };
  const num = function (s) { const v = parseFloat(clean(s)); return isNaN(v) ? 0 : v; };

  /**
   * 解析工作簿（需已用 XLSX.read 读好）
   * 返回 {ok, parts, skipped, warnings, sheetName}
   * part 字段：id,cabinet,module,name,L,W,T,qty,color,material,grain,barcode,qrcode,
   *            orderNo,orderName,customer,edge(数组4),productNo,finishL,finishW,special,note
   */
  function parseWorkbook(wb) {
    const sn = wb.SheetNames[0];
    const raw = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: '' });
    if (!raw.length) return { ok: false, error: '清单为空' };

    const parts = [], skipped = [], warnings = [];
    const seen = {};
    raw.forEach(function (r0, i) {
      const r = {};
      Object.keys(r0).forEach(function (k) {
        const key = FIELD_MAP[clean(k)];
        if (key) r[key] = r0[k];
      });
      if (!r.name && !r.L) return; // 空行
      const p = {
        id: '', cabinet: clean(r.cabinet), module: clean(r.module), name: clean(r.name),
        L: num(r.L), W: num(r.W), T: num(r.T), qty: num(r.qty) || 1,
        color: clean(r.color), material: clean(r.material), grain: clean(r.grain),
        barcode: clean(r.barcode) || clean(r.qrcode), qrcode: clean(r.qrcode) || clean(r.barcode),
        orderNo: clean(r.orderNo), orderName: clean(r.orderName), customer: clean(r.customer),
        edgeRaw: clean(r.edge), productNo: clean(r.productNo),
        finishL: num(r.finishL), finishW: num(r.finishW),
        special: clean(r.special) === '是', note: clean(r.note),
        cabNote: clean(r.cabNote),
        route: clean(r.route),
      };
      p.edge = p.edgeRaw ? p.edgeRaw.split(/[,，|]/).map(function (v) { return clean(v); }) : [];
      while (p.edge.length < 4) p.edge.push('');

      // 对纹组：板件备注里含「对纹+编号」（如「对纹1」「单面开榫槽对纹1」「…|对纹3|…」）
      // 同编号 = 同组，组内板件排版时必须相邻相接（竖纹上下叠、横纹左右排）
      const gm = p.note.match(/对纹\s*([0-9]+)/);
      if (gm) p.grainGroup = '对纹' + gm[1];

      // 校验
      if (p.L <= 0 || p.W <= 0) { skipped.push({ row: i + 2, name: p.name, reason: '尺寸非法' }); return; }
      // 异形件照常导入（M1-20：不跳过——该不该排除由清单转换规则/排版筛选控制；special 标记保留供显示）
      if (seen[p.qrcode] !== undefined) {
        p.id = 'p' + i + '_' + p.qrcode;
        warnings.push('第' + (i + 2) + '行条形码重复：' + p.qrcode);
      } else {
        seen[p.qrcode] = 1;
        p.id = 'p' + i + (p.qrcode ? '_' + p.qrcode : '_' + i);
      }
      parts.push(p);
    });
    return { ok: true, parts, skipped, warnings, sheetName: sn };
  }

  /** 材质优先级（用户 2026-12-11 定，车间换板开料顺序）：混油 → 木皮 → 免漆 → 其它材质最后。
      归类口径（用户确认）：材质名称**含**「混油/木皮/免漆」即归入对应大类（混油实木芯→混油、双面木皮多层板→木皮）。 */
  function materialRank(m) {
    const s = String(m || '');
    if (s.indexOf('混油') >= 0) return 0;
    if (s.indexOf('木皮') >= 0) return 1;
    if (s.indexOf('免漆') >= 0) return 2;
    return 3;
  }

  /** 分组：厚度+材质（或仅厚度）。排序=材质优先级（混油→木皮→免漆→其它）→ 厚度升序 → 材质名。
      用户 2026-12-11 更正：所有混油排最前（内部按厚度），然后木皮、免漆——材质是第一排序，厚度其次。
      大板种类顺序全链路共用：左栏清单、SAW 包 MAT/BRD 段、锯切清单、排版图 PDF 都按此顺序（车间开料顺序一致）。
      M1-40（用户 2026-12-15 确认）：分组键加「开料去向」后缀——电子锯/雕刻机各自成组、各自排版，
      同材质不再混板。空去向按电子锯。SAW MAT 名用 thickness+material（不含 key），后缀不影响 SAW 字节。 */
  function groupParts(parts, mode) {
    const map = {};
    parts.forEach(function (p) {
      const rt = String(p.route || '').trim() || '电子锯';
      const key = (mode === 'thickness' ? (p.T + 'mm')
        : (p.T + 'mm|' + (p.material || '未指定材质'))) + '|' + rt;
      if (!map[key]) map[key] = { key, thickness: p.T, material: mode === 'thickness' ? '' : (p.material || ''), route: rt, parts: [] };
      map[key].parts.push(p);
    });
    return Object.values(map).sort(function (a, b) {
      const mc = a.material < b.material ? -1 : a.material > b.material ? 1 : 0;
      return materialRank(a.material) - materialRank(b.material) || a.thickness - b.thickness || mc || routeRank(a.route) - routeRank(b.route);
    });
  }
  function routeRank(r) { return r === '雕刻机' ? 1 : 0; }

  /** 就地按「材质优先级→厚度→材质名」排序：云端项目/项目文件等老数据加载后调用，同样享受新排序 */
  /* M1-53c 木皮种类聚拢（用户 2026-12-24 定）：材质含「木皮N」时，木皮类内部先按种类号
     聚拢（木皮1 全部挨着→木皮2→…，同木皮的采购/开料集中统计），种类内再按厚度升序（原规则）；
     无编号的木皮排所有编号木皮之后。混油/免漆/其它类排序不受影响。 */
  function woodSkinNo(m) {
    const m2 = /木皮(\d+)/.exec(String(m || ''));
    return m2 ? +m2[1] : Infinity;
  }
  function sortGroups(groups) {
    (groups || []).sort(function (a, b) {
      const mc = String(a.material || '') < String(b.material || '') ? -1 : String(a.material || '') > String(b.material || '') ? 1 : 0;
      const mr = materialRank(a.material) - materialRank(b.material);
      if (mr) return mr;
      if (materialRank(a.material) === 1) {   /* 木皮类：先按木皮种类聚拢 */
        const wn = woodSkinNo(a.material) - woodSkinNo(b.material);
        if (wn) return wn;
      }
      return ((+a.thickness || 0) - (+b.thickness || 0)) ||
        mc || routeRank(a.route) - routeRank(b.route);
    });
    return groups;
  }

  root.Importer = { parseWorkbook, groupParts, sortGroups, FIELD_MAP };
})(typeof self !== 'undefined' ? self : this);
