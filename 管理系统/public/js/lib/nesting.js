/* ============================================================
 * nesting.js — 电子锯刀式排版核心算法
 *
 * 约束：guillotine（每一刀必须切穿当前区域，符合电子锯工艺）
 * 输入：板件组（厚度+材质相同的矩形件）、大板规格池（优先级排序）、参数
 * 输出：排版方案（每张板的板件坐标、利用率、余料、未排件及原因）
 * 无浏览器依赖，可在 node 中单元测试。
 * ============================================================ */
(function (root) {
  'use strict';

  /** 参数默认值 */
  const DEFAULT_PARAMS = {
    kerf: 4.5,        // 锯缝宽度 mm（2026-12-14 用户定：默认 4.5，两端一致）
    minRemnant: 100,  // 余料最小保留尺寸 mm（双向都 >= 此值才算余料）
    rotatable: true,  // 无纹理板件是否允许旋转（有纹理一律禁止）
    passes: 6,        // 多轮策略数
    grainCluster: true,  // 对纹排版总开关（板件备注「对纹N」的组自动同板相邻）
    sheetGrain: 'long',  // 大板纹理方向：'long'=沿长边2440（木皮大板常规）| 'short'=沿短边1220
    trim: 0,          // M1-29 大板四边修边 mm（每边各修掉此宽度；页面默认 5，引擎默认 0 兼容既有调用）
    fillFull: false,  // M1-62 满板优先（默认关，参数设置开启）：末板利用率<50%时把末板件逐件回迁前板，压低末板/撤空板——「先排满一张再开下一张」
  };

  /** 生成板件的唯一实例（数量展开） */
  function expandParts(parts) {
    const out = [];
    parts.forEach(function (p, gi) {
      const qty = Math.max(1, parseInt(p.qty, 10) || 1);
      for (let q = 0; q < qty; q++) {
        out.push({
          id: qty > 1 ? p.id + '#' + (q + 1) : p.id,
          pid: p.id,
          name: p.name,
          L: +p.L, W: +p.W,           // 下料尺寸：L 沿板长方向
          grain: p.grain || '',        // 竖纹/横纹/'' —— 非空禁止旋转
          grainGroup: p.grainGroup || '', // 对纹组号（板件备注「对纹N」）
          data: p,
        });
      }
    });
    return out;
  }

  /* ---------- 对纹打包 ---------- */

  /** 单件在「纹坐标系」的尺寸：u=沿大板纹理方向、v=垂直纹方向；rot=相对自然朝向（L沿板长X）是否旋转 */
  function grainUV(it) {
    const g = String(it.grain || '');
    if (g.indexOf('横') >= 0) return { u: it.W, v: it.L, rot: true };
    return { u: it.L, v: it.W, rot: false }; // 竖纹或空白：L 沿纹
  }

  /**
   * 把同「对纹组」的板件打包成一块组合件（一次排版保证同板、相邻、组内纹路朝向一致）。
   * 排布规则（对齐车间实际做法）：
   *  1. 首选「长边沿大板长度方向串接」：组内每件以较长边沿 X、按清单顺序首尾相接
   *     （如 2320×282×2 → 4644×282；159×602×4 → 每件横放 602×159 → 2420×159），
   *     串联块需要多长的大板由用户在规格池里添加（如 4650×1220），本算法不做跨板分段。
   *  2. 串联块放不进任何规格 → 退回「纵排」：每件纹路对齐大板纹理方向、沿 Y 叠放（块 = 最长件 × Σ宽）。
   *  3. 还放不进 → 整组退回单件排版（不丢件）。
   * params.grainCluster === false 时总开关关闭，全部按单件排版。
   * 返回 { singles, pseudoList, map, short }
   */
  function packGrainClusters(items, params, boards) {
    const kerf = (params && params.kerf) != null ? params.kerf : DEFAULT_PARAMS.kerf;
    const short = !!(params && params.sheetGrain === 'short');
    if (params && params.grainCluster === false) {
      return { singles: items, pseudoList: [], map: null, short: short };
    }
    let maxL = 0, maxW = 0;
    (boards || []).forEach(function (b) {
      maxL = Math.max(maxL, b.L, b.W); maxW = Math.max(maxW, Math.min(b.L, b.W));
    });
    const groups = {};
    items.forEach(function (it) {
      const gg = it.grainGroup || (it.data && it.data.grainGroup) || '';
      if (!gg) return;
      (groups[gg] = groups[gg] || []).push(it);
    });
    const singlesSet = {};
    const map = {};
    const pseudoList = [];
    const notes = []; // 纵排回退提示（串联放不下时告知用户需添加长规格）
    let seq = 0;
    Object.keys(groups).forEach(function (gg) {
      const mem = groups[gg];
      if (mem.length < 2) return;
      // 单件就超尺（任何朝向都放不进最大板）的不参与打包，按单件走超尺逻辑
      const usable = mem.filter(it => Math.max(it.L, it.W) <= maxL && Math.min(it.L, it.W) <= maxW);
      if (usable.length < 2) return;
      // 组内长宽方向是否一致（长边规则下保证组内纹路朝向一致）
      const allLW = usable.every(it => it.L >= it.W);
      const allWL = usable.every(it => it.W >= it.L);
      // 候选块：children 局部坐标(lx,ly,lw,lh,crot) 以「大板纹沿长边」为基准空间
      // cand1: 长边沿 X 串接（长宽比一致的组；对纹1=2320×282×2→4644×282、对纹3=159×602×4→2420×159）
      // cand2: 纹路对齐串接（竖纹 L 沿 X / 横纹 W 沿 X，接缝⊥纹）——混比组或 cand1 放不下时用
      // cand3: 纹路对齐纵排（沿 Y 叠放，接缝∥纹，块 = 最长件 × Σ宽）
      function buildCands() {
        const list = [];
        if (allLW || allWL) {
          let acc = 0, maxV = 0;
          const ch = usable.map(function (it, idx) {
            const lw = Math.max(it.L, it.W), lh = Math.min(it.L, it.W);
            const gap = idx ? kerf : 0; // 组内件间锯缝
            const c = { it: it, lx: acc + gap, ly: 0, lw: lw, lh: lh, crot: it.W > it.L };
            acc += gap + lw; maxV = Math.max(maxV, lh);
            return c;
          });
          list.push({ children: ch, cl: acc, cw: maxV });
        }
        for (let mode = 0; mode < 2; mode++) {
          // mode 0 = 沿 X 串接；mode 1 = 沿 Y 纵排
          let acc = 0, maxU = 0;
          const ch = usable.map(function (it, idx) {
            const cross = String(it.grain || '').indexOf('横') >= 0; // 横纹：纹沿 W，W 对齐大板纹理
            const lw = cross ? it.W : it.L, lh = cross ? it.L : it.W;
            const gap = idx ? kerf : 0; // 组内件间锯缝
            const c = mode === 0
              ? { it: it, lx: acc + gap, ly: 0, lw: lw, lh: lh, crot: cross }
              : { it: it, lx: 0, ly: acc + gap, lw: lw, lh: lh, crot: cross };
            acc += gap + (mode === 0 ? lw : lh);
            maxU = Math.max(maxU, mode === 0 ? lh : lw);   // M1-27 修复：mode0 的垂直纹方向取 lh（原误取 lw 致伪件声明宽偏小、子件越界与邻件重叠——对纹16/17 重叠事故）
            return c;
          });
          list.push(mode === 0
            ? { children: ch, cl: acc, cw: maxU }
            : { children: ch, cl: maxU, cw: acc });
        }
        return list;
      }
      const cands = buildCands();
      // 大板纹沿短边模式：整体转置（块与子件坐标换轴、子件旋转翻转）
      function transpose(c) {
        return {
          children: c.children.map(o => ({ it: o.it, lx: o.ly, ly: o.lx, lw: o.lh, lh: o.lw, crot: !o.crot })),
          cl: c.cw, cw: c.cl,
        };
      }
      let chosen = null, chosenIdx = -1;
      for (let ci = 0; ci < cands.length; ci++) {
        const c = short ? transpose(cands[ci]) : cands[ci];
        // ★ 纹路方向守卫（M1-26，江湾四季对纹16/17 事故）：竖纹子件最终朝向必须纹沿大板纹方向，
        //   横纹相反。cand1「长边沿X串接」对「竖纹+宽>长」的组会把纹排成 ⊥ 大板纹且抢先生效——
        //   不合方向的候选整块跳过（组内空白/无纹理件不拦）。
        //   竖纹最终 crot 必须 === grainWant（长边模式 false / 短边模式 true，即纹沿大板纹方向）
        const grainWant = short;
        const grainBad = c.children.some(function (o) {
          const g = String(o.it.grain || '');
          if (g.indexOf('竖') >= 0) return !!o.crot !== grainWant;
          if (g.indexOf('横') >= 0) return !!o.crot === grainWant;
          return false;
        });
        if (grainBad) continue;
        // 组合块整体不可旋转（组内纹路朝向已统一），按板长边方向判定
        const fit = (boards || []).some(b => c.cl <= b.L && c.cw <= b.W);
        if (fit) { chosen = c; chosenIdx = ci; break; }
      }
      if (!chosen) return; // 全部候选都放不下 → 整组退回单件排版
      // 串接候选（前两个）都放不下、只能纵排时，提示用户可添加长规格实现串联
      if (chosenIdx === 2) {
        const need = cands[0];
        notes.push({
          gg: gg,
          need: need.cl + '×' + need.cw,
          msg: '对纹组「' + gg + '」沿长边串联需 ' + need.cl + '×' + need.cw + ' 的大板，当前规格池放不下，已按纵排相邻排版；如需串联请在「大板规格」里添加对应长度的规格（如 ' + Math.ceil(need.cl / 10) * 10 + '×' + Math.max(1220, need.cw) + '）',
        });
      }
      const pid = '__gc' + (++seq);
      const pseudo = {
        id: pid, pid: pid,
        name: '【' + gg + '】' + usable.length + '件组合',
        L: chosen.cl, W: chosen.cw,
        grain: '竖纹', // 组合块整体不旋转
        grainGroup: gg,
        data: { grainGroup: gg, cluster: true },
      };
      map[pid] = { pseudo: pseudo, children: chosen.children };
      pseudoList.push(pseudo);
      usable.forEach(it => { singlesSet[it.id] = 1; });
    });
    return {
      singles: items.filter(it => !singlesSet[it.id]),
      pseudoList: pseudoList,
      map: map,
      short: short,
      notes: notes,
    };
  }

  /** 把排版结果里的组合块拆回独立板件（含未排列表），子件带 locked 保持相对位置 */
  function expandClusters(res, map) {
    if (!map || !Object.keys(map).length) return;
    res.sheets.forEach(function (sh) {
      if (!(sh.parts || []).some(p => map[p.id])) return;
      const newParts = [];
      sh.parts.forEach(function (part) {
        const info = map[part.id];
        if (!info) { newParts.push(part); return; }
        info.children.forEach(function (c) {
          let cp;
          if (part.rot) {
            // 组合块整体旋转 90°（顺时针）：局部(lx,ly) → (ly, cl-lx-lw)
            cp = { x: part.x + c.ly, y: part.y + (info.pseudo.L - c.lx - c.lw), w: c.lh, h: c.lw, rot: !c.crot };
          } else {
            cp = { x: part.x + c.lx, y: part.y + c.ly, w: c.lw, h: c.lh, rot: c.crot };
          }
          newParts.push({
            pid: c.it.pid, id: c.it.id, name: c.it.name,
            x: cp.x, y: cp.y, w: cp.w, h: cp.h, rot: cp.rot,
            L: c.it.L, W: c.it.W, grain: c.it.grain,
            grainGroup: c.it.grainGroup || info.pseudo.grainGroup,
            locked: true, data: c.it.data,
          });
        });
      });
      sh.parts = newParts;
    });
    if (res.unplaced && res.unplaced.length) {
      const newUn = [];
      res.unplaced.forEach(function (u) {
        const info = map[u.item.id];
        if (!info) { newUn.push(u); return; }
        const gg = info.pseudo.grainGroup;
        info.children.forEach(function (c) {
          newUn.push({
            item: c.it,
            /* M1-40：已有原因（如单板重排的"当前板剩余空间放不下"）优先保留，不再误导为规格问题 */
            reason: u.reason || '对纹组「' + gg + '」整组 ' + info.pseudo.L + '×' + info.pseudo.W + ' 放不进任何大板规格，请添加更长的大板规格（如 4650×1220）或关闭对纹开关',
          });
        });
      });
      /* M1-40 原地替换（用户 2026-12-15 报告"恢复并重排没用"根因）：调用方传的是
         { unplaced: 原数组 } 包装对象，此处若直接赋值 res.unplaced = newUn 只改包装对象，
         原数组引用（bestTmp.unplaced / best.unplaced）仍是伪件条目 → 幽灵组合块
         「【对纹4】2件组合」进未排清单、真实件被锁死无法恢复。必须原地清空重填。 */
      res.unplaced.length = 0;
      newUn.forEach(function (u) { res.unplaced.push(u); });
    }
  }

  /**
   * 排一个板件序列到若干张大板上（同一规格池内多张）
   * boards: [{id, L, W}] 优先级顺序（数组前面的先开）
   * 返回 {sheets, unplaced}
   */
  function nestParts(items, boards, params) {
    params = Object.assign({}, DEFAULT_PARAMS, params || {});
    const kerf = params.kerf;
    // 对纹组打包成组合件（放不下整组时自动退回单件）
    const packed = packGrainClusters(items, params, boards);
    const workItems = packed.singles.concat(packed.pseudoList);
    let best = null;

    // 多轮：不同排序 + 不同分割顺序
    const allStrategies = [
      { key: 'area',  desc: '面积降序' },
      { key: 'long',  desc: '最长边降序' },
      { key: 'width', desc: '宽度(短边)降序' },
      { key: 'area',  desc: '面积降序-竖条优先', verticalFirst: true },
      { key: 'long',  desc: '最长边降序-竖条优先', verticalFirst: true },
      { key: 'width', desc: '短边降序-竖条优先', verticalFirst: true },
    ];
    const strategies = allStrategies.slice(0, Math.max(1, Math.min(params.passes, allStrategies.length)));

    for (const st of strategies) {
      const sorted = sortItems(workItems, st.key);
      const res = nestOnce(sorted, boards, kerf, st.verticalFirst, params);
      if (!best || res.score > best.score) best = res;
    }
    // 组合件拆回独立板件，重算利用率/余料（组合件内部锯缝不算可用面积）
    expandClusters(best, packed.map, kerf, packed.short);
    /* M1-62 满板优先（用户 2026-12-24 确认立项，默认关）：末板利用率低时把末板件逐件回迁前板，
       压低末板利用率/撤掉空板——「先排满一张再开下一张」。回填在 expandClusters 之后、
       统一归一/finalize 之前：迁移目标板由 renestSheet 重排（内部已归一），未动板随后统一归一。
       锯台还原安全：nestParts 产物 sheets 全部无锁定件 → 迁移全走 6 策略整板重排行带结构；
       renestSheet 内部 nestParts 只传单板（sheets.length>=2 条件不满足）→ 天然无递归。 */
    if (params.fillFull && !params._noFill && best.sheets.length >= 2) fillFrontSheets(best.sheets, params);
    /* M1-38 锯台序归一（V3 锯台实测定案的规则）：锯台还原 SAW 时会自行重排行带内板件顺序，
       系统必须产出同一顺序才能「系统排版图 = 锯台样图」。只动带内排列、不动带组成
       （剩余宽判断与次序无关），张数与利用率不变。归一含 free 重算，之后 finalize 用新 free */
    best.sheets.forEach(function (sh) { normalizeSawOrder(sh, kerf, params); });
    finalize(best.sheets, params);
    /* M1-62：回填可能撤板/改变各板占用——score（总利用率）按最终 sheets 重算 */
    {
      let used = 0, area = 0;
      best.sheets.forEach(function (sh) { used += sh.usedArea || 0; area += sh.L * sh.W; });
      best.score = area > 0 ? used / area : 0;
    }
    best.grainNotes = packed.notes || [];
    return best;
  }

  function sortItems(items, key) {
    const arr = items.slice();
    if (key === 'area') arr.sort((a, b) => b.L * b.W - a.L * a.W || b.L - a.L);
    else if (key === 'long') arr.sort((a, b) => Math.max(b.L, b.W) - Math.max(a.L, a.W) || b.L * b.W - a.L * a.W);
    else arr.sort((a, b) => Math.min(b.L, b.W) - Math.min(a.L, a.W) || b.L * b.W - a.L * a.W);
    return arr;
  }

  /** 单件是否可旋转：
   *  - 手动单件例外（allowRot）优先
   *  - 空白 / 无纹理 / 无 → 受参数开关控制
   *  - 横纹 → 不可随意旋转，但长宽可对调（等效两种朝向可选）
   *  - 竖纹及其它纹理值 → 永不旋转 */
  function canRotate(it, params) {
    if (it.data && it.data.allowRot) return true;
    const g = String(it.grain || '').trim();
    if (!g || g === '无纹理' || g === '无') return !!params.rotatable;
    if (g.indexOf('横') >= 0) return true;
    return false;
  }

  /** 单轮排版
   *  boards: [{id,L,W,label,oversizeOnly}] —— oversizeOnly 的板默认只接收「超尺小板」
   *  超尺小板 = 在最小规格板上放不下的板件；超尺件排到能放下它、面积最接近的板 */
  function nestOnce(items, boards, kerf, verticalFirst, params) {
    const sheets = [];
    const unplaced = [];
    // M1-32 行带排版会话状态：sheet → 行带列表 [{y, xUsed, h}]（行带沿 Y 堆叠、带内沿 X 追排）
    const rowMap = new Map();
    // M1-29 修边：容量判断一律用「可用区尺寸」uL/uW（板件永不排进修边带）；
    // 板件坐标仍相对整板（free 起点已含修边偏移），sheet.L/W 保持整板尺寸
    const trim = Math.max(0, Math.min(200, +params.trim || 0));
    const specPool = boards.map(function (b, i) {
      return { id: b.id, L: +b.L, W: +b.W, label: b.label || ('板' + (i + 1)), priority: i, oversizeOnly: !!b.oversizeOnly,
               uL: +b.L - 2 * trim, uW: +b.W - 2 * trim };
    });
    // 基准板 = 面积最小的启用规格（超尺判定基准）
    const base = specPool.reduce(function (m, s) { return (s.L * s.W < m.L * m.W) ? s : m; }, specPool[0]);
    // 规格池最大「可用区」尺寸（判断「沿短边横放」是否物理可行）
    const maxSpecL = Math.max.apply(null, specPool.map(s => s.uL));
    const maxSpecW = Math.max.apply(null, specPool.map(s => s.uW));

    for (const it of items) {
      // 大板纹沿短边时：竖纹单件整体横放（纹对齐大板短边方向）；组合件方向已在打包时定好。
      // 横放后放不进任何规格（件长 > 板宽）时放弃横放，退回正放
      const rotatableFit = it.W <= maxSpecL && it.L <= maxSpecW;
      const forceRot = params.sheetGrain === 'short' && rotatableFit &&
        String(it.grain || '').indexOf('竖') >= 0 &&
        !(it.data && (it.data.allowRot || it.data.cluster));
      // M1-28 横纹语义（用户澄清）：横纹「可以」对调长宽，不是必须——两个朝向都参与比较，
      // 放不下时任一朝向能放就放（利用率优先）；竖纹仍禁转。基准回到 L 沿板长(X)。
      const pw = forceRot ? it.W : it.L, ph = forceRot ? it.L : it.W; // L 沿板长(X)
      const canRot = forceRot ? false : canRotate(it, params);
      // 对纹分段互斥：同组其他段已占用的板不再排入
      const itExcl = it.excl || (it.data && it.data.xg) || '';
      // 超尺判定：在基准板「可用区」上任何允许朝向都放不下
      const isOv = !((base.uL >= pw && base.uW >= ph) || (canRot && base.uL >= ph && base.uW >= pw));
      // 板是否接收该件：超尺专用板只收超尺件；互斥段不进已有同组段的板
      const accepts = sp => isOv || !sp.oversizeOnly;
      let placed = false;

      /* M1-32 行带对齐排版（电子锯友好）：电子锯按 SAW 的行带结构还原排版图（一级行带沿 Y 堆叠、
         带内板件沿 X 排列、行带高=带内最高板件、带间与件间加锯缝）。要「系统排版图=锯台排版图」
         逐毫米一致，排版必须只产出纯行带布局：所有板件顶对齐在自己的行带上、新行带整幅下移。
         此前用自由矩形最佳适配，会产生交错布局（板件竖跨多个行带），锯台还原必然变形或空白。 */

      // 1) 加入已有行带：沿 X 追排（顶对齐）；在所有可选中挑「排入后剩余宽度最小」的行带。
      //    行带加高仅限该板最后一行（否则会压到下面已有的行带）
      let best = null; // {sh, sp, row, rows, w, h, rot, left}
      for (const sh of sheets) {
        if (itExcl && sh.parts.some(q => q.excl === itExcl)) continue;
        const sp = specPool.find(s => s.id === sh.specId);
        if (sp && !accepts(sp)) continue;
        const rows = rowMap.get(sh) || [];
        rows.forEach(function (r, ri) {
          const isLast = ri === rows.length - 1;
          const gap = r.xUsed > 0 ? kerf : 0;
          // 正放：宽 pw 高 ph
          if (r.xUsed + gap + pw <= sp.uL && (ph <= r.h + 0.01 || (isLast && r.y - trim + ph <= sp.uW + 0.01))) {
            const left = sp.uL - r.xUsed - gap - pw;
            if (!best || left < best.left) best = { sh, sp, row: r, rows, w: pw, h: ph, rot: forceRot ? true : false, left };
          }
          // 旋转：宽 ph 高 pw
          if (canRot && r.xUsed + gap + ph <= sp.uL && (pw <= r.h + 0.01 || (isLast && r.y - trim + pw <= sp.uW + 0.01))) {
            const left = sp.uL - r.xUsed - gap - ph;
            if (!best || left < best.left) best = { sh, sp, row: r, rows, w: ph, h: pw, rot: true, left };
          }
        });
      }
      if (best) {
        const r = best.row;
        const gap = r.xUsed > 0 ? kerf : 0;
        shPush(best.sh, trim + r.xUsed + gap, r.y, best.w, best.h, it, best.rot);
        r.xUsed += gap + best.w;
        if (best.h > r.h) r.h = best.h;   // 最后一行允许加高（上面已校验不超可用区）
        placed = true;
      }

      // 2) 已有板开新行带（整幅宽、紧贴上一行带下移）；按开板顺序取第一张放得下的
      if (!placed) {
        for (const sh of sheets) {
          if (itExcl && sh.parts.some(q => q.excl === itExcl)) continue;
          const sp = specPool.find(s => s.id === sh.specId);
          if (sp && !accepts(sp)) continue;
          const rows = rowMap.get(sh) || [];
          const last = rows[rows.length - 1];
          const y = last ? last.y + last.h + kerf : trim;
          if (pw <= sp.uL && y + ph <= trim + sp.uW + 0.01) {
            shPush(sh, trim, y, pw, ph, it, forceRot ? true : false);
            rows.push({ y: y, xUsed: pw, h: ph });
            rowMap.set(sh, rows);
            placed = true;
            break;
          }
          if (canRot && ph <= sp.uL && y + pw <= trim + sp.uW + 0.01) {
            shPush(sh, trim, y, ph, pw, it, true);
            rows.push({ y: y, xUsed: ph, h: pw });
            rowMap.set(sh, rows);
            placed = true;
            break;
          }
        }
      }

      // 3) 开新板：可用区能放下且愿意接收的规格里，选面积最小（最接近），同面积按用户顺序
      if (!placed) {
        const cands = specPool
          .map(sp => ({ sp, fitsA: sp.uL >= pw && sp.uW >= ph, fitsB: canRot && sp.uL >= ph && sp.uW >= pw }))
          .filter(c => (c.fitsA || c.fitsB) && accepts(c.sp))
          .sort((a, b) => (a.sp.L * a.sp.W) - (b.sp.L * b.sp.W) || a.sp.priority - b.sp.priority);
        if (!cands.length) {
          unplaced.push({
            item: it,
            reason: isOv
              ? '尺寸超出现有大板规格（' + pw + '×' + ph + '）'
              : '无可用规格（超尺专用板不接收常规件，请勾掉「仅超尺」或加常规规格）',
          });
          continue;
        }
        const c = cands[0];
        const sh = newSheet(c.sp, params.trim);
        if (!c.fitsA && !c.fitsB) { unplaced.push({ item: it, reason: '尺寸超出大板' }); continue; }
        const rot = forceRot ? true : !c.fitsA; // 基准朝向放不下时旋转（需要 canRot）；强制横放件恒为旋转态
        if (rot && !canRot && !forceRot) { unplaced.push({ item: it, reason: '大板放不下且板件有纹理不能旋转' }); continue; }
        // forceRot 件的 pw/ph 已按横放交换过，直接用；普通旋转件才需要 ph/pw 对调
        const w0 = forceRot ? pw : (rot ? ph : pw), h0 = forceRot ? ph : (rot ? pw : ph);
        shPush(sh, trim, trim, w0, h0, it, rot);
        rowMap.set(sh, [{ y: trim, xUsed: w0, h: h0 }]);
        sheets.push(sh);
      }
    }

    /* 重算自由区：从可用区挖去全部板件矩形（供余料判定/手动调整）。
       行带排版下自由区=各带右端条+板尾剩余，合并相邻矩形 */
    for (const sh of sheets) {
      let free = [{ x: trim, y: trim, w: sh.L - 2 * trim, h: sh.W - 2 * trim }];
      for (const p of sh.parts) {
        const next = [];
        for (const fr of free) next.push.apply(next, subtractRect(fr, p, kerf));
        free = next;
      }
      sh.free = mergeFreeRects(free.filter(r => r.w > 0 && r.h > 0), kerf);
    }

    // 统计
    let usedArea = 0, boardArea = 0;
    for (const sh of sheets) {
      for (const p of sh.parts) usedArea += p.w * p.h;
      boardArea += sh.L * sh.W;
    }
    const score = boardArea > 0 ? usedArea / boardArea : 0;
    finalize(sheets, params);
    return { sheets, unplaced, score, desc: strategiesDesc() };

    function strategiesDesc() { return ''; }

    /** 行带放置：板件矩形入 sheet.parts（字段与 doPlace 一致），不动 free（ nestOnce 末尾统一重算） */
    function shPush(sh, x, y, w, h, item, rot) {
      sh.parts.push({
        pid: item.pid, id: item.id, name: item.name,
        x: x, y: y, w: w, h: h, rot: rot,
        L: item.L, W: item.W, grain: item.grain,
        grainGroup: item.grainGroup || '',
        route: (item.data && item.data.route) || item.route || '',   // M1-40 开料去向随件传递
        excl: item.excl || (item.data && item.data.xg) || '',
      });
    }
  }

  function newSheet(sp, trim) {
    // M1-29 大板四边修边：可用区从 (trim,trim) 起，长宽各减 2×trim——板件永不排进修边区
    const tr = Math.max(0, Math.min(200, +trim || 0));
    const uw = sp.L - 2 * tr, uh = sp.W - 2 * tr;
    return {
      id: 'S' + (++newSheet._seq),
      specId: sp.id, label: sp.label,
      L: sp.L, W: sp.W,
      parts: [],          // {pid,name,x,y,w,h,rot,L,W,grain}
      free: uw > 0 && uh > 0 ? [{ x: tr, y: tr, w: uw, h: uh }] : [],
      locked: false,
    };
  }
  newSheet._seq = 0;

  function fits(fr, w, h) { return w <= fr.w && h <= fr.h; }

  /** 放置 + 刀式分割（一刀切穿：右侧条 + 下方块，或 下方条 + 右侧块） */
  function doPlace(sh, fr, w, h, item, rot, kerf, verticalFirst) {
    sh.parts.push({
      pid: item.pid, id: item.id, name: item.name,
      x: fr.x, y: fr.y, w: w, h: h, rot: rot,
      L: item.L, W: item.W, grain: item.grain,
      grainGroup: item.grainGroup || '',
      route: (item.data && item.data.route) || item.route || '',   // M1-40 开料去向随件传递
      excl: item.excl || (item.data && item.data.xg) || '',
    });
    // 移除被占用的 free rect
    sh.free = sh.free.filter(r => r !== fr);
    // 剩余区域刀式二分：先 X 方向切穿（右条），再 Y 方向切穿（下块）
    const remW = fr.w - w - kerf, remH = fr.h - h - kerf;
    let r1, r2;
    if (verticalFirst) {
      r1 = { x: fr.x, y: fr.y + h + kerf, w: fr.w, h: remH };          // 下条（整宽）
      r2 = { x: fr.x + w + kerf, y: fr.y, w: remW, h: h };             // 右块
    } else {
      r1 = { x: fr.x + w + kerf, y: fr.y, w: remW, h: fr.h };          // 右条（整高）
      r2 = { x: fr.x, y: fr.y + h + kerf, w: w, h: remH };             // 下块
    }
    if (r1.w > 0 && r1.h > 0) sh.free.push(r1);
    if (r2.w > 0 && r2.h > 0) sh.free.push(r2);
  }

  /* ---------- M1-38 锯台序归一 ---------- */
  /**
   * 锯台重建式归一（M1-38，用户 2026-12-14 定：点「锯台序归一」= 还原成与导入电子锯完全一样的排版图）。
   * 锯台还原规则（V1~V3 实测 + 5.3.S）：行带按 y 序紧凑堆叠（行间只留锯缝，不留间隙）、
   *   带内板件从可用区左缘起按锯台序排列——深度最大（=带内最大 h）的垫底到带尾（其间长降），
   *   其余按长度降序、同长并列按高度降序（作业9 实测更正，稳定排序同规格对纹对保持相对次序）。
   * 两个执行档：
   *   A. 完整重建（默认）：板内无锚定带、且行带总高/带宽都能装进修边后可用区 →
   *      行带紧凑堆叠 + 带内锯台序 + x/y 全部按锯台方式重摆 —— 系统排版图=锯台样图逐毫米一致。
   *   B. 兜底（板上有锚定带 / 内容超界装不下）：退回带内就地重排——只调带内 x（起点=组内最左），
   *      右边界护栏 + 碰撞护栏（y 严格重叠判碰撞，x 要求锯缝间距）。
   * 分组：按 y ±1 分组（与 sawexport.groupRows 完全一致——锯台看到的一条行带就是一组）。
   * anchorField（可选）：'locked' 时把 p.locked 板件也视为锚定件（renestSheet 单板重排路径）；
   *   默认（锯台序归一按钮）：**p.ulock 用户锁定带 = 锚定带，整带不归一**（M1-52 新口径，
   *   用户 2026-12-21 确认：锁定优先级最高，锁定的板件任何排版/归一都不能动它的位置；
   *   含锁定件的带整带保持手动布局，未锁定带正常还原锯台真实序——代价=锁定带的系统图
   *   与锯台实际切割序不再逐毫米一致，开料现场该带以锯台屏幕为准）；
   *   只认 p.ulock 不认 p.locked——组合块子件的内部 locked 锚定标记不阻止归一
   *   （M1-38 字段分离：否则新排版对纹带全部跳过，功能失效）。
   * 归一后重算 sh.free（从修边后可用区挖除全部板件，与 nestOnce 同法）。
   * 返回位置实际变化的行带组数。
   */
  function normalizeSawOrder(sh, kerf, params, anchorField) {
    const K = Math.max(0, +kerf || 0);
    const EPS = 0.01;
    const tr = params ? Math.max(0, Math.min(200, +params.trim || 0)) : 0;
    // 1) 按 y ±1 分组（等价 groupRows——锯台按这些组还原行带）
    const groups = [];
    const sorted = sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    for (const p of sorted) {
      const g = groups.find(r => Math.abs(r[0].y - p.y) <= 1);
      if (g) g.push(p); else groups.push([p]);
    }
    // 锚定带判定（M1-52 新口径）：renestSheet 路径（anchorField='locked'）认 p.locked 带；
    // 锯台序归一按钮（默认）认 p.ulock 用户锁定带——整带不归一，锁定件绝对不动
    /* M1-53g（用户 2026-12-24 定）：归一锚定带 = ulock 用户锁定 OR locked 引擎锚定（一键排版后
       对纹件默认打 locked——用户要求默认锁定的对纹件归一也不许动）。renestSheet 路径
       （anchorField='locked'）语义不变；按钮路径（默认参数）ulock+locked 都冻结。 */
    const isAnchorBand = g => anchorField === 'locked' ? g.some(p => p.locked) : g.some(p => p.ulock || p.locked);
    // 2) 每条行带生成锯台序（锚定带不动；单件带无需排序但参与堆叠）
    const plans = groups.map(function (g) {
      if (isAnchorBand(g)) return { band: g, seq: null, anchor: true };
      let seq = null;
      if (g.length >= 2) {
        const H = Math.max.apply(null, g.map(p => p.h));
        const deep = g.filter(p => p.h >= H - 0.01).sort((a, b) => b.w - a.w);
        const rest = g.filter(p => p.h < H - 0.01).sort((a, b) => b.w - a.w || b.h - a.h);
        seq = rest.concat(deep);
      }
      return { band: g, seq: seq, anchor: false };
    });
    let n = 0;
    // 3) 档 A：完整锯台重建（无锚定带 + 总高/带宽都装得下可用区）
    const hasAnchor = plans.some(pl => pl.anchor);
    if (!hasAnchor && plans.length) {
      const stackH = plans.reduce((s, pl) => s + Math.max.apply(null, pl.band.map(p => p.h)), 0) + (plans.length - 1) * K;
      const rowOK = plans.every(pl => pl.band.reduce((s, p) => s + p.w, 0) + (pl.band.length - 1) * K <= sh.L - 2 * tr + EPS);
      if (stackH <= sh.W - 2 * tr + EPS && rowOK) {
        let y = tr, changedN = 0;
        for (const pl of plans) {
          const bh = Math.max.apply(null, pl.band.map(p => p.h));
          const seq = pl.seq || pl.band.slice().sort((a, b) => a.x - b.x);
          let x = tr;
          for (const p of seq) {
            if (Math.abs(p.x - x) > 0.01 || Math.abs(p.y - y) > 0.01) changedN++;
            p.x = x; p.y = y;
            x += p.w + K;
          }
          y += bh + K;
        }
        // 数组顺序与位置对齐 + 重算自由区（挖除法，与 nestOnce 一致）
        sh.parts.sort((a, b) => a.y - b.y || a.x - b.x);
        if (sh.parts.length) {
          let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
          for (const p of sh.parts) {
            const next = [];
            for (const fr of free) next.push.apply(next, subtractRect(fr, p, K));
            free = next;
          }
          sh.free = mergeFreeRects(free.filter(r => r.w > 0 && r.h > 0), K);
        }
        return changedN ? plans.length : 0;
      }
    }
    // 4) 档 B：带内就地重排兜底（有锚定带 / 内容超界的板）
    for (const pl of plans) {
      const g = pl.band;
      if (!pl.seq) continue;                          // 单件带无需排序 / 锚定带不归一
      // 右边界护栏：重摆后不得超过修边后可用区右缘（手动无缝拼板允许向右扩——2026-12-14 作业16 修复）
      const x0 = Math.min.apply(null, g.map(p => p.x));
      const span = pl.seq.reduce((s, p) => s + p.w, 0) + (pl.seq.length - 1) * K;
      if (x0 + span > sh.L - 2 * tr + EPS) continue;
      const others = sh.parts.filter(p => g.indexOf(p) < 0);
      const trial = [];
      let x = x0;
      for (const p of pl.seq) { trial.push({ p: p, x: x }); x += p.w + K; }
      const collide = trial.some(function (t) {
        return others.some(function (o) {
          // y 方向用严格重叠（不带锯缝余量）：兜底档从不改 y，行带间 0 缝紧贴的手动板
          // 不能因此被判碰撞（2026-12-14 作业16 二次事故）；x 方向仍要求锯缝间距
          return t.x < o.x + o.w + K - EPS && t.x + t.p.w + K > o.x + EPS &&
                 t.p.y < o.y + o.h - EPS && t.p.y + t.p.h > o.y + EPS;
        });
      });
      if (collide) continue;                          // 与组外件碰撞（补排件/异形布局），整组跳过
      const changed = trial.some(t => Math.abs(t.x - t.p.x) > 0.01);
      for (const t of trial) t.p.x = t.x;
      if (changed) n++;                               // 仅统计位置实际变化的组
    }
    // 数组顺序与位置对齐（渲染/导出均按坐标排序，这里仅保持数组可读性一致）
    sh.parts.sort((a, b) => a.y - b.y || a.x - b.x);
    // 5) 重算自由区（挖除法，与 nestOnce 一致）
    if (sh.parts.length) {
      let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
      for (const p of sh.parts) {
        const next = [];
        for (const fr of free) next.push.apply(next, subtractRect(fr, p, K));
        free = next;
      }
      sh.free = mergeFreeRects(free.filter(r => r.w > 0 && r.h > 0), K);
    }
    return n;
  }

  /** M1-38 检查一张板的行带序与锯台自动排序的差异：返回不一致的行带数（0=已是锯台序）。
   *  用于「手动序」标识（卡片角标/排版图PDF/导出提醒）——纯几何判定，无需记忆标记位 */
  function sawOrderMismatch(sh, kerf) {
    const groups = [];
    sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(function (p) {
      const g = groups.find(r => Math.abs(r[0].y - p.y) <= 1);
      if (g) g.push(p); else groups.push([p]);
    });
    let bad = 0;
    for (const g of groups) {
      if (g.length < 2) continue;                     // 单件带顺序无意义
      const H = Math.max.apply(null, g.map(p => p.h));
      const deep = g.filter(p => p.h >= H - 0.01);
      const rest = g.filter(p => p.h < H - 0.01);
      let okb = true;
      for (let i = 1; i < rest.length && okb; i++) {
        if (rest[i].w > rest[i - 1].w + 0.01) okb = false;                              // 须长降
        else if (Math.abs(rest[i].w - rest[i - 1].w) <= 0.01 && rest[i].h > rest[i - 1].h + 0.01) okb = false; // 同长高降（作业9 实测更正）
      }
      for (let i = 1; i < deep.length && okb; i++) {
        if (deep[i].w > deep[i - 1].w + 0.01) okb = false;                              // 垫底组内长降
      }
      if (!okb) bad++;
    }
    return bad;
  }

  /** 计算每张板的利用率与余料 */
  function finalize(sheets, params) {
    const minR = params.minRemnant || 0;
    for (const sh of sheets) {
      let used = 0;
      for (const p of sh.parts) used += p.w * p.h;
      sh.usedArea = used;
      const area = sh.L * sh.W;
      sh.util = (isFinite(used) && area > 0) ? used / area : 0;   // M1-40 防 NaN（坏数据不再显示 NaN%）
      sh.remnants = sh.free
        .filter(r => r.w >= minR && r.h >= minR)
        .sort((a, b) => b.w * b.h - a.w * a.h);
      sh.waste = sh.L * sh.W - used - sh.remnants.reduce((s, r) => s + r.w * r.h, 0);
    }
  }

  /* ---------- M1-62 满板优先回填（默认关，params.fillFull 开启） ---------- */
  /**
   * 末板利用率 < 0.5 时，把末板件逐件（面积升序，小件先迁易成功）试迁前板：
   * 每件对每张前板 renestSheet 试算（nestParts 产物板全部无锁定件 → 全走 6 策略整板
   * 重排，行带结构锯台可还原）；迁走一件 = 前板接受重排结果、末板移除该件并重算指标。
   * 末板搬空 → 撤销该板（少开一张）；一轮无进展 → 停止（防死循环）。
   * 只改 best.sheets 内部分配，不新增/丢失板件（守恒由迁移试算 unplaced 空保证）。
   */
  function fillFrontSheets(sheets, params) {
    const kerf = Math.max(0, +params.kerf || 0);
    const tr = Math.max(0, Math.min(200, +params.trim || 0));
    /* M1-72：行带总高复算（与 sawFixOverflow 1093-1099 完全同口径：y±1 聚带、Σ带最高件高
       + (带数-1)×锯缝）——回填采纳迁移前的双保险校验用 */
    const bandStackH = function (sh) {
      const bands = [];
      (sh.parts || []).slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
        const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
        if (b) b.push(p); else bands.push([p]);
      });
      if (!bands.length) return 0;
      return bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * kerf;
    };
    // 末板移除件后重算 free（从修边后可用区挖除剩余板件，与 normalizeSawOrder 同法）
    const rebuildFree = function (sh) {
      let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
      for (const p of sh.parts) {
        const next = [];
        for (const fr of free) next.push.apply(next, subtractRect(fr, p, kerf));
        free = next.filter(r => r.w > 0 && r.h > 0);
      }
      sh.free = mergeFreeRects(free, kerf);
    };
    for (let round = 0; round < sheets.length + 1; round++) {
      const last = sheets[sheets.length - 1];
      if (!last || sheets.length < 2 || !(last.parts || []).length) break;
      if ((last.util || 0) >= 0.5) break;   // 末板利用率达标 → 不再回填
      let moved = 0;
      const candidates = last.parts.slice().sort((a, b) => a.w * a.h - b.w * b.h);
      for (const item of candidates) {
        if (!last.parts.some(p => p.id === item.id)) continue;   // 已在前面迭代中迁走
        for (let ti = 0; ti < sheets.length - 1; ti++) {
          const front = sheets[ti];
          const trial = renestSheet(front, [{
            id: item.id, pid: item.pid, name: item.name, L: item.L, W: item.W,
            grain: item.grain, grainGroup: item.grainGroup || '', excl: item.excl || '',
            route: item.route || '', data: item.data || {},
          }], Object.assign({}, params, { _noFill: true, bandOnly: true }));   // ★ 防递归 _noFill；M1-72 bandOnly 禁非行带兜底
          if ((trial.unplaced || []).length || !(trial.parts || []).length) continue;   // 装不下 → 换下一张前板
          /* M1-72 双保险：采纳前按 sawFixOverflow 同口径复算行带总高，超界一律拒绝迁移
             （bandOnly 已保证行带结构，此校验防御未来重排路径的回归——宁可少回填一件） */
          if (bandStackH(trial) > trial.W - 2 * tr + 0.01) continue;
          // 迁移成功：前板应用整板重排结果（renestSheet 内部已归一+finalize）
          front.parts = trial.parts; front.free = trial.free;
          front.util = trial.util; front.usedArea = trial.usedArea; front.waste = trial.waste; front.remnants = trial.remnants;
          last.parts = last.parts.filter(p => p.id !== item.id);
          rebuildFree(last);
          moved++;
          break;
        }
      }
      finalize(sheets, params);
      if (!(last.parts || []).length) { sheets.pop(); continue; }   // 末板搬空 → 撤销，继续压新末板
      if (!moved) break;                                            // 一件都迁不走 → 停止
      if ((sheets[sheets.length - 1].util || 0) >= 0.5) break;      // 新末板达标 → 停止
    }
  }


  /* ---------- 手动调整支持 ---------- */

  /**
   * 对单张板重排：locked 板件保持原位，其余板件（含外部补充件）重新刀式排入剩余空间。
   * 无锁定件时走主算法多策略整板重排（比单遍贪心强得多，移入/并入成功率高）。
   * 返回 {parts, free, unplaced, util, ...}
   */
  function renestSheet(sheet, extraItems, params) {
    params = Object.assign({}, DEFAULT_PARAMS, params || {});
    const kerf = params.kerf;
    const locked = sheet.parts.filter(p => p.locked);
    const moving = sheet.parts.filter(p => !p.locked).map(p => ({
      id: p.id, pid: p.pid, name: p.name, L: p.L, W: p.W, grain: p.grain,
      grainGroup: p.grainGroup || '', excl: p.excl || '', route: p.route || '', data: p.data,
    })).concat(extraItems || []);

    // 无锁定件：主算法 6 策略整板重排，全部装下一张板才采用
    if (!locked.length) {
      const res = nestParts(moving, [{ id: sheet.id, L: sheet.L, W: sheet.W }], params);
      if (res.sheets.length === 1 && !(res.unplaced || []).length) {
        const tmp = res.sheets[0];
        tmp.id = sheet.id; tmp.specId = sheet.specId; tmp.label = sheet.label;
        tmp.unplaced = [];
        return tmp;
      }
      /* M1-72（用户 2026-12-26 确认，订单 261203-187 十九件退回未排事故）：bandOnly=true
         （满板优先回填 fillFrontSheets 专用）——6 策略行带重排装不下时禁止落到贪心自由矩形兜底。
         兜底产出「几何合法但非行带」的布局（件嵌进其它行带的空隙），回填照单全收后，
         收尾 sawFixOverflow 按行带语义（y±1 聚带 Σ带高）把嵌套件判成垂直堆叠超界 → 整带退回未排。
         bandOnly 直接报全部件放不下，由调用方放弃迁移——回填产出的板 100% 行带结构、锯台可还原。 */
      if (params.bandOnly) {
        return {
          id: sheet.id, specId: sheet.specId, label: sheet.label, L: sheet.L, W: sheet.W,
          parts: [], free: [], usedArea: 0, util: 0, waste: sheet.L * sheet.W, remnants: [],
          unplaced: (res.unplaced || []).length ? res.unplaced
            : moving.map(it => ({ item: it, reason: '行带式重排装不下（满板优先放弃迁移，避免非行带布局）' })),
        };
      }
      // 多策略也装不下 → 走下面的贪心路径，由调用方报出放不下的件
    }

    // 计算锁定件之外的自由区（从「可用区」开始——M1-29 修边带不参与，挖去锁定矩形）
    const rsTrim = Math.max(0, Math.min(200, +params.trim || 0));
    const buildFree = function () {
      let free = [{ x: rsTrim, y: rsTrim, w: sheet.L - 2 * rsTrim, h: sheet.W - 2 * rsTrim }];
      for (const lk of locked) {
        const next = [];
        for (const fr of free) {
          next.push.apply(next, subtractRect(fr, lk, kerf));
        }
        free = next;
      }
      return mergeFreeRects(free.filter(r => r.w > 0 && r.h > 0), kerf).map(function (r) {
        /* M1-40 补充6（2026-12-15 用户确认）：锁定件左右侧块的顶边对齐锁定件 y。
           原实现顶边=锁定件 y−锯缝，上一行板件恰好填满上方条带时与侧块内板件 0 缝贴死，
           且与锁定件所在行错开锯缝 → 被护栏判成两条行带 → 拖动避让误报「重排会超界」。 */
        for (const lk of locked) {
          if (Math.abs(r.y - (lk.y - kerf)) < 0.01 &&
              (r.x + r.w <= lk.x + 0.01 || r.x >= lk.x + lk.w + kerf - 0.01) &&
              r.y + r.h > lk.y + 0.01) {
            r.h -= (lk.y - r.y); r.y = lk.y;
          }
        }
        return r;
      });
    };

    // 贪心路径：多种排序各试一遍，取「未排最少、利用率最高」的结果，避免单一排序把细长条挤出
    // 对纹组同样打包成组合件参与，落位后拆回
    const orders = ['area', 'long', 'hard'];
    let bestTmp = null;
    const packedG = packGrainClusters(moving, params, [{ L: sheet.L, W: sheet.W }]);
    const workG = packedG.singles.concat(packedG.pseudoList);
    for (const orderKey of orders) {
      const tmp = { id: sheet.id, specId: sheet.specId, label: sheet.label, L: sheet.L, W: sheet.W, parts: locked.slice(), free: buildFree(), locked: true };
      const unplaced = [];
      let sorted = sortItems(workG, orderKey === 'long' ? 'long' : 'area');
      if (orderKey === 'hard') {
        // 难放件优先：长度超过板长一半的长条/细条先排，再按面积降序
        const hard = sorted.filter(it => Math.max(it.L, it.W) >= sheet.L / 2);
        const rest = sorted.filter(it => Math.max(it.L, it.W) < sheet.L / 2);
        sorted = hard.concat(rest);
      }
      for (const it of sorted) {
        // 对纹分段互斥：同组其他段已在此板上则不放
        const itExcl = it.excl || (it.data && it.data.xg) || '';
        if (itExcl && tmp.parts.some(q => q.excl === itExcl)) {
          unplaced.push({ item: it, reason: '对纹分段互斥：同组其他段已在此板上' });
          continue;
        }
        // 每件放置前合并相邻空闲矩形，避免切割分割把长条空间切碎
        tmp.free = mergeFreeRects(tmp.free, kerf);
        const fRot0 = it.W <= sheet.L && it.L <= sheet.W; // 横放物理可行才横放
        const fRot = params.sheetGrain === 'short' && fRot0 &&
          String(it.grain || '').indexOf('竖') >= 0 &&
          !(it.data && (it.data.allowRot || it.data.cluster));
        const pw = fRot ? it.W : it.L, ph = fRot ? it.L : it.W;
        const canRot = fRot ? false : canRotate(it, params);
        let best = null;
        for (const fr of tmp.free) {
          if (fits(fr, pw, ph)) {
            const waste = fr.w * fr.h - pw * ph;
            if (!best || waste < best.waste) best = { fr, w: pw, h: ph, rot: false, waste };
          }
          if (canRot && fits(fr, ph, pw)) {
            const waste = fr.w * fr.h - ph * pw;
            if (!best || waste < best.waste) best = { fr, w: ph, h: pw, rot: true, waste };
          }
        }
        if (best) doPlace(tmp, best.fr, best.w, best.h, it, fRot ? true : best.rot, kerf, false);
        else if (packedG.map && packedG.map[it.id]) {
          /* M1-40 组合块放不下 → 拆回子件逐个试放（2026-12-15 用户场景：1080+810 组合 1894.5
             放不进 1219.5 剩余空间，但单件都放得下——拆开单放即成功，不再整块退未排） */
          packedG.map[it.id].children.forEach(function (c) {
            const cit = c.it;
            const itExcl = cit.excl || (cit.data && cit.data.xg) || '';
            if (itExcl && tmp.parts.some(q => q.excl === itExcl)) {
              unplaced.push({ item: cit, reason: '对纹分段互斥：同组其他段已在此板上' });
              return;
            }
            const cfRot0 = cit.W <= sheet.L && cit.L <= sheet.W;
            const cfRot = params.sheetGrain === 'short' && cfRot0 &&
              String(cit.grain || '').indexOf('竖') >= 0 &&
              !(cit.data && (cit.data.allowRot || cit.data.cluster));
            const cw0 = cfRot ? cit.W : cit.L, ch0 = cfRot ? cit.L : cit.W;
            const cCanRot = cfRot ? false : canRotate(cit, params);
            let cbest = null;
            for (const fr of tmp.free) {
              if (fits(fr, cw0, ch0)) {
                const waste = fr.w * fr.h - cw0 * ch0;
                if (!cbest || waste < cbest.waste) cbest = { fr, w: cw0, h: ch0, rot: false, waste };
              }
              if (cCanRot && fits(fr, ch0, cw0)) {
                const waste = fr.w * fr.h - ch0 * cw0;
                if (!cbest || waste < cbest.waste) cbest = { fr, w: ch0, h: cw0, rot: true, waste };
              }
            }
            if (cbest) doPlace(tmp, cbest.fr, cbest.w, cbest.h, cit, cfRot ? true : cbest.rot, kerf, false);
            else unplaced.push({ item: cit, reason: '当前板剩余空间放不下（对纹组合块拆开单放仍不足）' });
          });
        }
        else unplaced.push({ item: it, reason: '当前板剩余空间放不下' });
      }
      finalize([tmp], params);
      tmp.unplaced = unplaced;
      if (!bestTmp || unplaced.length < bestTmp.unplaced.length || (unplaced.length === bestTmp.unplaced.length && tmp.util > bestTmp.util)) {
        bestTmp = tmp;
      }
    }
    /* M1-40 修复（用户 2026-12-15 报告"对纹件挪不动且无提示"）：expandClusters 期望
       {sheets,unplaced} 结果结构，此前直接传单张板对象——moving 里有 ≥2 件同组对纹
       （目标板未锁定件+移入件打包成组合块）时 map 非空 → 读 res.sheets 抛 TypeError，
       浏览器里异常被点击处理器吞掉 → 移动/粘贴/拖拽全部静默失败。包一层结果结构。 */
    expandClusters({ sheets: [bestTmp], unplaced: bestTmp.unplaced }, packedG.map, kerf, packedG.short);
    /* M1-38 锯台序归一：贪心路径产出的是自由矩形布局，按同 y 分组归一（碰撞护栏保护
       锁定件周边补排件等非行带几何），归一后 free 由 normalizeSawOrder 内部重算。
       anchorField='locked'：本路径的锚定件（用户锁定件+组合块子件）原位不动，所在行带不归一 */
    normalizeSawOrder(bestTmp, kerf, params, 'locked');
    finalize([bestTmp], params);
    return bestTmp;
  }

  /** 合并相邻的空闲矩形（同 y 同高左右相邻 / 同 x 同宽上下相邻，间隙 ≤ 锯缝），避免空间碎片化 */
  function mergeFreeRects(free, kerf) {
    const eps = 0.01;
    let changed = true;
    while (changed) {
      changed = false;
      outer:
      for (let i = 0; i < free.length; i++) {
        for (let j = i + 1; j < free.length; j++) {
          const a = free[i], b = free[j];
          // 水平相邻：同一 y、同高
          if (Math.abs(a.y - b.y) < eps && Math.abs(a.h - b.h) < eps) {
            const lo = a.x <= b.x ? a : b, hi = a.x <= b.x ? b : a;
            if (hi.x - (lo.x + lo.w) <= kerf + eps && hi.x + hi.w > lo.x) {
              const merged = { x: lo.x, y: a.y, w: hi.x + hi.w - lo.x, h: a.h };
              free.splice(j, 1); free.splice(i, 1, merged);
              changed = true;
              break outer;
            }
          }
          // 垂直相邻：同一 x、同宽
          if (Math.abs(a.x - b.x) < eps && Math.abs(a.w - b.w) < eps) {
            const lo = a.y <= b.y ? a : b, hi = a.y <= b.y ? b : a;
            if (hi.y - (lo.y + lo.h) <= kerf + eps && hi.y + hi.h > lo.y) {
              const merged = { x: a.x, y: lo.y, w: a.w, h: hi.y + hi.h - lo.y };
              free.splice(j, 1); free.splice(i, 1, merged);
              changed = true;
              break outer;
            }
          }
        }
      }
    }
    return free;
  }

  /** 从矩形 fr 中挖去 rk（含锯缝间距），返回剩余矩形数组 */
  function subtractRect(fr, rk, kerf) {
    const out = [];
    const rx1 = fr.x, ry1 = fr.y, rx2 = fr.x + fr.w, ry2 = fr.y + fr.h;
    const kx1 = Math.max(rx1, rk.x - kerf), ky1 = Math.max(ry1, rk.y - kerf);
    const kx2 = Math.min(rx2, rk.x + rk.w + kerf), ky2 = Math.min(ry2, rk.y + rk.h + kerf);
    if (kx2 <= kx1 || ky2 <= ky1) { out.push(fr); return out; } // 不相交
    // 上条
    if (ky1 - ry1 > 0) out.push({ x: rx1, y: ry1, w: fr.w, h: ky1 - ry1 });
    // 下条
    if (ry2 - ky2 > 0) out.push({ x: rx1, y: ky2, w: fr.w, h: ry2 - ky2 });
    // 左块
    if (kx1 - rx1 > 0) out.push({ x: rx1, y: ky1, w: kx1 - rx1, h: ky2 - ky1 });
    // 右块
    if (rx2 - kx2 > 0) out.push({ x: kx2, y: ky1, w: rx2 - kx2, h: ky2 - ky1 });
    return out;
  }

  /** 校验一组放置是否互不重叠且在板内（手动操作后的安全检查） */
  function validateSheet(sheet, kerf) {
    kerf = kerf || 0;
    const ps = sheet.parts;
    for (const p of ps) {
      if (p.x < 0 || p.y < 0 || p.x + p.w > sheet.L || p.y + p.h > sheet.W) return '板件超出大板: ' + p.name;
    }
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j];
        if (a.x + a.w + kerf > b.x && b.x + b.w + kerf > a.x &&
            a.y + a.h + kerf > b.y && b.y + b.h + kerf > a.y) {
          return '板件重叠: ' + a.name + ' ↔ ' + b.name;
        }
      }
    }
    return null;
  }

  /** M1-30 超尺兜底自愈：检查 items 在 boards（可用区=扣四边修边 trim）上是否都放得下，
   *  有放不下的则自动补一块 大件尺寸+2×修边 的超尺专用板。
   *  背景：老项目自动大板=最大件正好尺寸（修边前口径），M1-29 加修边后可用区小 2×trim 塞不下。
   *  返回 { boards, added, spec }（boards=原数组或追加后的新数组，added=true 时 spec=新加规格） */
  function ensureOversizeSpec(boards, items, trim) {
    const tr = Math.max(0, Math.min(200, +trim || 0));
    if (!items || !items.length || !boards || !boards.length) return { boards, added: false };
    const needL = Math.max.apply(null, items.map(p => +p.L || 0));
    const needW = Math.max.apply(null, items.map(p => +p.W || 0));
    const canHold = boards.some(b => b.active === false ? false :
      (+b.L - 2 * tr >= needL && +b.W - 2 * tr >= needW));
    if (canHold) return { boards, added: false };
    const bigL = Math.max(3050, needL + 2 * tr), bigW = Math.max(1220, needW + 2 * tr);
    if (boards.some(b => +b.L === bigL && +b.W === bigW)) return { boards, added: false };
    const spec = { L: bigL, W: bigW, label: bigL + '×' + bigW, active: true, oversizeOnly: true };
    return { boards: boards.concat([spec]), added: true, spec };
  }

  /** M1-33 锁定板补排：把 items 依次塞进 targets（含锁定件保留板，带 free 空闲矩形）的空隙，
   *  每件选"浪费最小"的空闲矩形（doPlace 语义放置，targets.parts/free 原地更新）。
   *  items: [{pid,id,name,L,W,grain,grainGroup,excl,data}] 或已落位件（带 w,h,rot，按已定朝向塞）。
   *  对纹件（grainGroup 非空）由调用方过滤——对纹邻接由组块逻辑管理，不参与补排。
   *  可旋转性按 grain 判定（竖纹禁转；横纹/无纹理可对调）。
   *  返回 { placedCount, results: [{item, targetIndex}] }，没放下的件留在 items 里由调用方处理 */
  /** M1-39 锁定板补排 v2（2026-12-14 根因修复）：只允许「行带结构内」的放置——
   *  ① 追加到某行带末尾（x=带右缘+锯缝，y=带 y）；② 新行带紧贴堆叠（y=当前总高+锯缝，x=左缘）。
   *  旧版往 free 矩形（口袋）里塞件 → 产生行带交错/总高超界，锯台按行堆叠还原必然错位。
   *  放置后重算各板 free（挖除法），结果天然锯台可还原。 */
  function fillSheets(targets, items, params, order) {
    params = Object.assign({}, DEFAULT_PARAMS, params || {});
    const kerf = Math.max(0, +params.kerf || 0);
    const tr = Math.max(0, Math.min(200, +params.trim || 0));
    const EPSF = 0.01;
    const list = (targets || []).slice();
    const pending = (items || []).slice();
    // 回填顺序（M1-51 用户 2026-12-21 确认方案A）：order='desc' 大件优先（面积降序）——
    // 大件最依赖行带容量（带高/带尾宽度），先占位防被小件抢占导致大件几何全拦；
    // 默认 'asc' 小件优先塞缝（未排件场景，行为不变）。
    const desc = order === 'desc';
    pending.sort(function (a, b) {
      const av = (a.w != null && a.h != null) ? a.w * a.h : a.L * a.W;
      const bv = (b.w != null && b.h != null) ? b.w * b.h : b.L * b.W;
      return desc ? bv - av : av - bv;
    });
    const results = [];
    for (const it of pending) {
      const hasPlaced = it.w != null && it.h != null;
      const g0 = String(it.grain || '').trim();
      const canRot = hasPlaced ? false :
        !!(it.data && it.data.allowRot) || !g0 || g0 === '无纹理' || g0 === '无' || g0.indexOf('横') >= 0;
      const orients = hasPlaced
        ? [{ w: it.w, h: it.h, rot: !!it.rot }]
        : (canRot ? [{ w: it.L, h: it.W, rot: false }, { w: it.W, h: it.L, rot: true }]
                  : [{ w: it.L, h: it.W, rot: false }]);
      const excl0 = it.excl || (it.data && it.data.xg) || '';
      let best = null;
      list.forEach(function (sh, ti) {
        if (excl0 && (sh.parts || []).some(q => q.excl === excl0)) return;  // 对纹分段互斥
        // 行带分组（y±1，与 groupRows 同法）
        const bands = [];
        (sh.parts || []).slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
          const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
          if (b) b.push(p); else bands.push([p]);
        });
        const usableR = sh.L - tr, usableB = sh.W - tr;
        // ① 行带末尾追加（带内最右缘 + 锯缝；带高不增长——M1-40 补充6（2026-12-15 用户确认）：
        //    高件追加到矮行带会与下一行带交错（几何不重叠但锯台逐带切割必切坏邻带），
        //    nestGroup 收尾护栏被迫退件 → 「恢复并重排」死循环。更高件一律走 ② 新行带）
        for (const b of bands) {
          const by = b[0].y;
          const bh = Math.max.apply(null, b.map(p => p.h));
          const bx = Math.max.apply(null, b.map(p => p.x + p.w));
          for (const o of orients) {
            const nx = bx + kerf, ny = by;
            if (o.h <= bh + EPSF && nx + o.w <= usableR + EPSF && ny + Math.max(o.h, bh) <= usableB + EPSF) {
              const waste = usableR - nx - o.w;
              if (!best || waste < best.waste) best = { sh, ti, x: nx, y: ny, o, waste };
            }
          }
        }
        // ② 新行带紧贴堆叠（y=当前内容最低点+锯缝，x=左缘）
        const bottom = bands.length ? Math.max.apply(null, bands.map(b => Math.max.apply(null, b.map(p => p.y + p.h)))) : tr;
        const ny2 = (bands.length ? bottom + kerf : tr);
        for (const o of orients) {
          // M1-51 修复：新行带从左缘起排，件宽必须 ≤ 可用宽（此前未校验，超宽件靠排序顺序
          // 巧合被拦，desc 下会真放进去导致超界——A3 2500 宽放进 2440 板实锤）
          if (o.w <= usableR + EPSF && ny2 + o.h <= usableB + EPSF) {
            const waste = usableB - ny2 - o.h;
            if (!best || waste < best.waste) best = { sh, ti, x: tr, y: ny2, o, waste };
          }
        }
      });
      if (!best) continue;
      doPlace(best.sh, { x: best.x, y: best.y, w: best.o.w, h: best.o.h }, best.o.w, best.o.h, it, best.o.rot, kerf, false);
      results.push({ item: it, targetIndex: best.ti });
    }
    // 放置完毕：重算各板 free（挖除法——doPlace 的二分 free 在行带放置下无意义）
    const touched = {};
    results.forEach(r => touched[r.targetIndex] = list[r.targetIndex]);
    Object.keys(touched).forEach(k => {
      const sh = touched[k];
      if (!(sh.parts || []).length) return;
      let free = [{ x: tr, y: tr, w: sh.L - 2 * tr, h: sh.W - 2 * tr }];
      for (const p of sh.parts) {
        const next = [];
        for (const fr of free) next.push.apply(next, subtractRect(fr, p, kerf));
        free = next;
      }
      sh.free = mergeFreeRects(free.filter(r => r.w > 0 && r.h > 0), kerf);
    });
    return { placedCount: results.length, results };
  }

  /** M1-39 超界自愈（2026-12-14 用户定：装不下的板一开始就不该排在一起）：
   *  行带总高超可用区 → 从最底部的行带退回板件，重复直到装得下。
   *  keepLocked=true（一键排版路径）：不重建、只退非锁定件（裁板保留语义——锁定件原位）；
   *  keepLocked=false（默认）：先锯台重建再退带（重建会把锁定件一并重排）。
   *  返回 { evicted: [板件...], overflow: bool }——evicted 由调用方退回未排清单；
   *  overflow=true 表示能退的都退了仍超（单件超尺/全是锁定件），由调用方决定处理。 */
  function sawFixOverflow(sh, kerf, params, keepLocked) {
    const tr = params ? Math.max(0, Math.min(200, +params.trim || 0)) : 0;
    const evicted = [];
    let overflow = false;
    for (let guard = 0; guard < 500; guard++) {
      if (!keepLocked) normalizeSawOrder(sh, kerf, params);
      const bands = [];
      sh.parts.slice().sort((a, b) => a.y - b.y || a.x - b.x).forEach(p => {
        const b = bands.find(x => Math.abs(x[0].y - p.y) <= 1);
        if (b) b.push(p); else bands.push([p]);
      });
      if (!bands.length) break;
      const stackH = bands.reduce((s, b) => s + Math.max.apply(null, b.map(p => p.h)), 0) + (bands.length - 1) * Math.max(0, +kerf || 0);
      if (stackH <= sh.W - 2 * tr + 0.01) { overflow = false; break; }
      overflow = true;
      // 候选带：keepLocked 时只退含非锁定件的带（纯锁定带动不了）
      const cand = keepLocked ? bands.filter(b => b.some(p => !p.locked && !p.ulock)) : bands;
      if (!cand.length) break;
      const last = cand[cand.length - 1];
      if (!keepLocked && bands.length === 1) {
        // 只剩一条带仍超 → 从面积最大的板件开始逐件退
        last.sort((a, b) => (b.w * b.h) - (a.w * a.h));
        const idx = sh.parts.indexOf(last[0]);
        if (idx >= 0) evicted.push(sh.parts.splice(idx, 1)[0]);
        continue;
      }
      let evictedN = 0;
      for (const p of last) {
        if (keepLocked && (p.locked || p.ulock)) continue;   // 只退非锁定件
        const idx = sh.parts.indexOf(p);
        if (idx >= 0) { evicted.push(p); sh.parts.splice(idx, 1); evictedN++; }
      }
      if (!evictedN) break;   // 该带退不出东西（异常），防死循环
    }
    return { evicted: evicted, overflow: overflow };
  }

  /** M1-38 修边区护栏（2026-12-14 用户确认）：手动落位坐标钳制在修边后可用区内。
   *  背景：修边=锯台开料先铣掉四边 trim mm，板件压修边线会被修边刀切伤或位置漂移。
   *  板件比可用区还大时钳到可用区左上角（tr,tr）。 */
  function clampToUsable(sh, p, x, y, params) {
    const tr = params ? Math.max(0, Math.min(200, +params.trim || 0)) : 0;
    const maxX = sh.L - tr - p.w, maxY = sh.W - tr - p.h;   // 可用区=[tr, L-tr]，右/下缘只留一个 trim
    return {
      x: Math.max(tr, Math.min(x, Math.max(tr, maxX))),
      y: Math.max(tr, Math.min(y, Math.max(tr, maxY))),
    };
  }

  const Nesting = {
    DEFAULT_PARAMS, expandParts, nestParts, renestSheet, validateSheet,
    packGrainClusters, ensureOversizeSpec, fillSheets, normalizeSawOrder, sawOrderMismatch, sawFixOverflow,
    clampToUsable,
    _internals: { newSheet, doPlace, subtractRect, sortItems, expandClusters },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Nesting;
  else root.Nesting = Nesting;
})(typeof self !== 'undefined' ? self : this);
