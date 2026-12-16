/* ============================================================
 * sawexport.js — 豪德电子锯 .SAW 文件 + 标签 JPG 生成打包
 *
 * 格式依据：分析-SAW格式逆向.md（样例批次 B81892 逆向）
 * ⚠ CHK1 校验码算法未破解，当前填 0000，需实机导入验证
 * ============================================================ */
(function (root) {
  'use strict';

  /* ---------- 文本工具 ---------- */
  // UTF-8 字符串 → GBK 字节（浏览器无原生 GBK，用映射表方式）
  // 方案：借助 TextDecoder 不可行；用动态 <script> 加载 gbk 表太重。
  // 浏览器端技巧：利用 escape/unescape 不行；改用 canvas? 也不行。
  // 实际可靠方案：纯 JS GBK 编码表（约 200KB）。
  // 这里采用精简实现：GBK 双字节区按 Unicode↔GBK 映射表编码。
  let GBK_TAB = null; // 延迟加载 gbk.js（ vendor/gbk.js 提供 __gbkEncode）

  function gbkBytes(str) {
    if (root.__gbkEncode) return root.__gbkEncode(str);
    // 后备：仅 ASCII 可编码
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) out.push(c);
      else out.push(0x3F); // '?'
    }
    return out;
  }

  /** 板件按行带分组：同一行 = y 相同（±1mm） */
  function groupRows(parts) {
    const rows = [];
    const sorted = parts.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    for (const p of sorted) {
      const row = rows.find(r => Math.abs(r[0].y - p.y) <= 1);
      if (row) row.push(p);
      else rows.push([p]);
    }
    rows.forEach(r => r.sort((a, b) => a.x - b.x));
    return rows;
  }

  /** 生成 PTNR 树表达式：每行一个括号组，行内板件逗号排列 */
  function buildPatternTree(rows, seqOf) {
    // 外层：(((row1),(row2),...)) —— 与木搜云原版 SAW 逆向样例逐字符一致（分析-SAW格式逆向.md 第三节）。
    // ★ M1-37 修复：此前结尾多写了一个空段 "), )"（=((rows),) ），锯台解析走偏——把每层节点拆成
    //   独立样图（整板+行带+每块小板各一张）、整板转 90°、下刀程序碎片化导致漏切、样图顺序重排。
    const inner = rows.map(function (row) {
      return '(' + row.map(p => seqOf(p)).join(',') + ')';
    }).join(',');
    return '((' + inner + '))';
  }

  /* ---------- SAW 文本生成 ---------- */
  /**
   * groups: app state.groups（已排版）
   * opts: { batchName, orderName, kerf }
   * 返回 GBK 字节数组（SAW 单文件）
   */
  function buildSawText(groups, opts) {
    opts = opts || {};
    const batch = opts.batchName || state.orderName || '批次';
    const lines = [];
    // 板件全局序号
    const seqOf = (function () {
      let n = 0;
      return function (p) { return ++n; };
    })(); // 注意：按 PNL2 写出顺序编号

    // 1) 头
    lines.push('1,0', '');

    // 2) BRD 段：按 大板规格 汇总（材质描述=厚度mm+材质+尺寸）
    const matKeys = []; // 去重材质 key
    const boardLines = [];
    groups.forEach(function (g) {
      const used = {};
      (g.sheets || []).forEach(function (sh) {
        const k = g.key + '|' + sh.L + 'x' + sh.W;
        used[k] = used[k] || { g, L: sh.L, W: sh.W, n: 0 };
        used[k].n++;
      });
      Object.values(used).forEach(function (u) {
        const desc = u.g.thickness + 'mm' + (u.g.material || '') + '-' + u.L + 'x' + u.W;
        if (matKeys.indexOf(desc) < 0) matKeys.push(desc);
        boardLines.push({ desc, L: u.L, W: u.W, n: u.n });
      });
    });
    lines.push('BRD1,');
    boardLines.forEach(function (b) {
      lines.push('BRD2,,' + b.L + ',' + b.W + ',' + b.n + ',0,' + b.desc.split('mm')[0] + ',' + b.desc + ',,');
    });
    lines.push('');

    // 3) PNL 段
    const pnlRows = []; // {row, seq, desc, L, W, first}
    lines.push('PNL1,');
    // 全局板件索引：跨组移动的板件也能找到原始属性（标签内容不变）
    const allParts = {};
    groups.forEach(function (g) { g.parts.forEach(function (p) { allParts[p.id] = p; }); });
    groups.forEach(function (g) {
      const descOf = function (sh) {
        return g.thickness + 'mm' + (g.material || '') + '-' + sh.L + 'x' + sh.W;
      };
      (g.sheets || []).forEach(function (sh) {
        // 板件在图案中的顺序：按行带重排后写（与 PTNR 一致）
        const rows = groupRows(sh.parts);
        rows.forEach(function (row) {
          row.forEach(function (p) {
            const src = allParts[p.pid] || g.parts.find(x => x.id === p.pid) || {};
            const seq = pnlRows.length + 1;
            pnlRows.push({ seq, p, g, sh, desc: descOf(sh), src });
            lines.push(pnlLine(seq, p, src, g, sh, descOf(sh), batch, opts));
          });
        });
      });
    });
    lines.push('');

    // 4) 参数（克隆样例结构）
    lines.push('PRM2,21,0,100,100,0,0,0,60,60,60');
    lines.push('PRM3,18,0,0,15,15,15,50,1,250,2,450,3,1050,4,1850,5,2650,6,0,7,0,8,0');
    lines.push('');

    // 5) MAT 段
    // 修边值（四边 + 补充参数）：跟随项目「开料参数-大板修边」设置（M1-31）。
    // ★ 此前硬编码 5，与修边功能上线前生成的排版（整板全用）不一致——
    //   锯台按「修边后可用区」还原行带排版，超出可用区的板显示为空（2026-12-10 保利印江南 16/17 张事故）。
    //   现在跟随 state.params.trim：排版用什么修边值，SAW 就声明什么，锯台还原与系统一致。
    //   未传 trim（老调用方）按 5 兜底（车间工艺标准，2026-12 用户确认）。
    const SAW_TRIM = (opts.trim == null) ? 5 : Math.max(0, Math.min(200, +opts.trim || 0));
    matKeys.forEach(function (desc) {
      const t = desc.split('mm')[0];
      lines.push('MAT2,' + desc + ',' + desc + ',' + t + ',1,0,' + (opts.kerf || 4.5) + ',' + (opts.kerf || 4.5) + ',' + (opts.kerf || 4.5) +
        ',0,0,0,' + SAW_TRIM + ',' + SAW_TRIM + ',' + SAW_TRIM + ',' + SAW_TRIM + ',' + SAW_TRIM + ',' + SAW_TRIM + ',' + SAW_TRIM +
        ',0,0,0,1,0,60,1200,0,0,0,0,0,1,1,0,0,0,2,0,0,0,0,30,30,30,5,SPRGM');
    });
    lines.push('');

    // 6) 图案段（按材质分组，逐板一个图案）
    const patLines = [];
    const matIndex = {};
    matKeys.forEach(function (k, i) { matIndex[k] = i + 1; });
    groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh) {
        const desc = g.thickness + 'mm' + (g.material || '') + '-' + sh.L + 'x' + sh.W;
        const rows = groupRows(sh.parts);
        // PTNR 的序号以全局 PNL2 顺序为准
        const seqMap = {};
        pnlRows.forEach(function (r) { seqMap[r.p.id] = r.seq; });
        const tree = buildPatternTree(rows, function (p) { return seqMap[p.id]; });
        const nCol = Math.max.apply(null, rows.map(r => r.length));
        patLines.push({ matIdx: matIndex[desc], nRow: rows.length, nCol, tree });
      });
    });
    patLines.forEach(function (pt) {
      lines.push('PTN2,' + pt.matIdx + ', ,1,1,  0:00,  0:00,' + pt.nRow + ',' + pt.nCol + ',0');
      lines.push('PTNR,' + pt.tree);
    });
    lines.push('');

    // 7) INFO
    const nPanels = pnlRows.length;
    const nPatterns = patLines.length;
    const nBoards = boardLines.reduce((s, b) => s + b.n, 0);
    const area = boardLines.reduce((s, b) => s + b.L * b.W * b.n / 1e6, 0);
    const usedArea = pnlRows.reduce((s, r) => s + r.p.w * r.p.h / 1e6, 0);
    lines.push('INFO1,' + batch.slice(0, 30) + ',' + batch.slice(0, 30) + ',,');
    // 对照三样本：[6]=用板总数 [7]=图案数 [8]=图案数 [9]=板件总面积m²
    lines.push('INFO2,0,0,  0:00,0,' + nPanels + ',' + nBoards + ',' + nPatterns + ',' + nPatterns + ',' + usedArea.toFixed(8) + ',0,0,0,0,0.60,0.94,0');
    lines.push('INFO3,' + patLines.map(function () { return '1'; }).join(','));
    lines.push('INFO4,' + boardLines.map(function (b) { return b.n; }).join(','));
    lines.push('CHK1,0000');
    return lines.join('\r\n') + '\r\n';
  }

  function pnlLine(seq, p, src, g, sh, desc, batch, opts) {
    // 44 字段，参照样例
    const edge = src.edge && src.edge.length ? src.edge : ['', '', '', ''];
    const edgeName = edge.map(function (v) { return v && v !== '0' && v !== '0.0' ? '封边' + v : '0'; });
    const dir = '先短后长';
    const labelId = src.qrcode || src.barcode || ('P' + pad(seq, 12));
    const relDir = '.\\labels\\' + batch;
    const f = [];
    f[0] = 'PNL2';
    f[1] = p.name || ('板件' + seq);
    f[2] = desc;
    f[3] = p.w; f[4] = p.h;
    f[5] = '1'; f[6] = '1';
    f[7] = edgeName[0]; f[8] = edgeName[1]; f[9] = edgeName[2]; f[10] = edgeName[3];
    f[11] = '1'; f[12] = '0.0'; f[13] = '0.0';
    f[14] = f[1]; f[15] = 'Info2';
    f[16] = src.cabinet || src.module || '';
    f[17] = batch;
    f[18] = dir;
    f[19] = relDir.slice(0, 30);
    f[20] = labelId;
    f[21] = (src.finishL || p.w + 1); f[22] = (src.finishW || p.h + 1);
    for (let i = 23; i <= 39; i++) f[i] = '';
    f[40] = p.w; f[41] = p.h; f[42] = p.w;
    f[43] = relDir + '\\' + labelId + '.jpg';
    return f.join(',');
  }

  function pad(n, w) {
    let s = String(n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  /* ---------- 打包（浏览器）：SAW + labels/*.jpg → zip ---------- */
  /**
   * 需要浏览器 canvas 生成标签 JPG
   * groups/opts 同上；labelRenderer: (part, ctx) 由调用方提供绘制函数
   */
  function buildZip(groups, opts, labelRenderer, done) {
    const text = buildSawText(groups, opts);
    const gbk = gbkBytes(text);
    const batch = opts.batchName || '批次';
    const zip = opts.zip || new JSZip(); // 允许外部传入 zip（一键下载全部时共用一个包）
    zip.file(opts.fileName || (batch + '.SAW'), gbk);

    // 标签：与 PNL2 写出顺序一致（buildSawText 内部也按同一顺序）
    const labels = [];
    const allParts2 = {};
    groups.forEach(function (g) { g.parts.forEach(function (p) { allParts2[p.id] = p; }); });
    groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh) {
        groupRows(sh.parts).forEach(function (row) {
          row.forEach(function (p) {
            const src = allParts2[p.pid] || g.parts.find(x => x.pid === p.pid || x.id === p.pid) || {};
            labels.push({ p, src, sh, g });
          });
        });
      });
    });

    const folder = zip.folder('labels').folder(batch);
    const onProgress = opts.onProgress || function () {};
    const cv = document.createElement('canvas');
    cv.width = 885; cv.height = 531;
    const ctx = cv.getContext('2d');
    let i = 0;
    (function next() {
      if (i >= labels.length) {
        zip.generateAsync({ type: 'blob' }, function (md) {
          // JSZip 压缩进度：md.percent 0-100
          onProgress(Math.round(md.percent), 100, 'zip');
        }).then(function (blob) { onProgress(100, 100, 'zip'); done(blob); })
          .catch(done);
        return;
      }
      const it = labels[i];
      try {
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 885, 531);
        labelRenderer(it.p, it.src, ctx, 885, 531);
        const name = (it.src.qrcode || it.src.barcode || 'P' + pad(i + 1, 12)) + '.jpg';
        folder.file(name, cv.toDataURL('image/jpeg', 0.92).split(',')[1], { base64: true });
      } catch (err) {
        // 单张标签失败不能静默断链（否则永远卡住无提示），把错误交给 done
        done(err);
        return;
      }
      i++;
      onProgress(i, labels.length, 'labels');
      setTimeout(next, 0);
    })();
  }

  /** M1-31 导出自检：按锯台的行带还原算法复算每张大板（一级行带沿 Y 堆叠、行带高=带内最高板件、
   *  带间与件间加锯缝）。若还原结果超出「修边后可用区」，该板在锯台上会显示为空排版图。
   *  返回违规板列表：[{gKey, si, nRows, nParts, colTotal, rowMax, usableW, usableL, L, W}] */
  function validateSheets(groups, opts) {
    opts = opts || {};
    const kerf = opts.kerf != null ? +opts.kerf : 4.5;
    const trim = (opts.trim == null) ? 5 : Math.max(0, Math.min(200, +opts.trim || 0));
    const bad = [];
    (groups || []).forEach(function (g) {
      (g.sheets || []).forEach(function (sh, si) {
        if (!(sh.parts || []).length) return;
        const rows = groupRows(sh.parts);
        let colTotal = 0, rowMax = 0;
        rows.forEach(function (rw) {
          colTotal += Math.max.apply(null, rw.map(p => p.h));
          const rowW = rw.reduce((a, p) => a + p.w, 0) + (rw.length - 1) * kerf;
          if (rowW > rowMax) rowMax = rowW;
        });
        colTotal += (rows.length - 1) * kerf;
        const usableW = sh.W - 2 * trim, usableL = sh.L - 2 * trim;
        /* M1-38 修边区检查：板件压修边线（修边刀路线内）→ 导入锯台会被切伤或漂移 */
        const trimHit = sh.parts.filter(p =>
          p.x < trim - 0.01 || p.y < trim - 0.01 ||
          p.x + p.w > sh.L - trim + 0.01 || p.y + p.h > sh.W - trim + 0.01);
        if (trimHit.length || colTotal > usableW + 0.01 || rowMax > usableL + 0.01) {
          bad.push({ gKey: g.key, si, nRows: rows.length, nParts: sh.parts.length,
            colTotal: Math.round(colTotal * 10) / 10, rowMax: Math.round(rowMax * 10) / 10,
            usableW, usableL, L: sh.L, W: sh.W,
            trimParts: trimHit.slice(0, 4).map(p => p.name), trimN: trimHit.length });
        }
      });
    });
    return bad;
  }

  const SawExport = { buildSawText, groupRows, buildPatternTree, buildZip, gbkBytes, validateSheets };
  if (typeof module !== 'undefined' && module.exports) module.exports = SawExport;
  else root.SawExport = SawExport;
})(typeof self !== 'undefined' ? self : this);
