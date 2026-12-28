/* ============================================================
 * printview.js — 排版图打印 / 锯切清单 Excel 导出
 * ============================================================ */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /**
   * 单张板 SVG 排版图
   * sheet: {label,L,W,parts,util,remnants}
   * scale: px per mm
   */
  function sheetSvg(sheet, scale, showParts, grainDir) {
    scale = scale || 0.12;
    const W = sheet.L * scale, H = sheet.W * scale;
    const pad = 30;
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + (W + pad * 2) + '" height="' + (H + pad * 2) + '" style="background:#fff">';
    // 大板外框
    svg += '<rect x="' + pad + '" y="' + pad + '" width="' + W + '" height="' + H + '" fill="#fdfdfd" stroke="#333" stroke-width="1.5"/>';
    // 尺寸标注
    svg += '<text x="' + (pad + W / 2) + '" y="' + (pad - 8) + '" text-anchor="middle" font-size="11" fill="#333">' + sheet.L + ' mm</text>';
    svg += '<text x="' + (pad - 8) + '" y="' + (pad + H / 2) + '" text-anchor="middle" font-size="11" fill="#333" transform="rotate(-90 ' + (pad - 8) + ' ' + (pad + H / 2) + ')">' + sheet.W + ' mm</text>';
    // 板件
    (sheet.parts || []).forEach(function (p) {
      const x = pad + p.x * scale, y = pad + p.y * scale, w = p.w * scale, h = p.h * scale;
      const fill = p.locked ? '#d8e6f3' : '#eef3f8';
      // M1-38：手动移动过的板件橙色描边 + ⚠ 角标（车间据此在锯台手动调整切割顺序）
      const movedStroke = p.moved ? '#e6820a' : '#4878a8';
      svg += '<rect x="' + x + '" y="' + y + '" width="' + Math.max(w, 0.5) + '" height="' + Math.max(h, 0.5) + '" fill="' + fill + '" stroke="' + movedStroke + '" stroke-width="' + (p.moved ? 1.2 : 0.8) + '"/>';
      if (p.moved) svg += '<text x="' + (x + w - 9) + '" y="' + (y + 9) + '" font-size="9" font-weight="bold" fill="#e65100">⚠</text>';
      const fz = Math.min(h - 2, 9);
      if (w > 46 && h > 12 && fz > 5) {
        const shortName = String(p.name || '').length > 12 ? String(p.name).slice(0, 12) + '…' : p.name;
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz + 2) + '" font-size="' + fz + '" fill="#123">' + esc(shortName) + '</text>';
        svg += '<text x="' + (x + 2) + '" y="' + (y + fz * 2 + 3) + '" font-size="' + fz + '" fill="#567">' + p.w + '×' + p.h + (p.rot ? '(转)' : '') + '</text>';
      } else if (w > 18 && h > 9) {
        svg += '<text x="' + (x + 1) + '" y="' + (y + h - 1.5) + '" font-size="6" fill="#567">' + p.w + '×' + p.h + '</text>';
      }
    });
    // 对纹组标识：同组板件外围画虚线框 + 组名（无对纹组时完全不输出，不影响原版式）
    const gcBoxes = {};
    (sheet.parts || []).forEach(function (p) {
      if (!p.grainGroup) return;
      const o = gcBoxes[p.grainGroup] = gcBoxes[p.grainGroup] || { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity, n: 0 };
      o.x1 = Math.min(o.x1, p.x); o.y1 = Math.min(o.y1, p.y);
      o.x2 = Math.max(o.x2, p.x + p.w); o.y2 = Math.max(o.y2, p.y + p.h); o.n++;
    });
    Object.keys(gcBoxes).forEach(function (k) {
      const o = gcBoxes[k];
      if (o.n < 2) return;
      svg += '<rect x="' + (pad + o.x1 * scale - 3) + '" y="' + (pad + o.y1 * scale - 3) + '" width="' + ((o.x2 - o.x1) * scale + 6) + '" height="' + ((o.y2 - o.y1) * scale + 6) + '" rx="4" fill="none" stroke="#c26a1c" stroke-width="1" stroke-dasharray="5,3"/>';
      svg += '<text x="' + (pad + o.x1 * scale - 2) + '" y="' + (pad + o.y1 * scale - 5) + '" font-size="9" fill="#c26a1c">' + esc(k) + '</text>';
    });
    // 余料区
    (sheet.remnants || []).forEach(function (r) {
      const x = pad + r.x * scale, y = pad + r.y * scale, w = r.w * scale, h = r.h * scale;
      svg += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="#f6f6ee" stroke="#b8a848" stroke-width="0.6" stroke-dasharray="3,2"/>';
      if (w > 60 && h > 14) svg += '<text x="' + (x + 3) + '" y="' + (y + 10) + '" font-size="8" fill="#887733">余料 ' + r.w + '×' + r.h + '</text>';
    });
    /* M1-75 木皮/免漆大板纹路双箭头虚线（用户 2026-12-28 确认方案A）：沿纹路方向贯穿板面中央，
       两端箭头=木纤维延伸方向（横=纹沿板长/竖=纹沿板宽），半透明虚线不遮挡板件，黑白打印清晰。
       无文字标注（用户定）；混油大板无纹路不画（调用方传 grainDir=null）。
       M1-75b 用户反馈排满时不明显：线缩短到板面中央 45%、箭头翼加大(10px)、线加粗、虚线段加大。 */
    if (grainDir === 'long' || grainDir === 'short') {
      const hh = 10;
      svg += '<g class="np-grain-line" pointer-events="none" opacity="0.6">';
      if (grainDir === 'long') {
        const cy = pad + H / 2, seg = W * 0.45, x1 = pad + (W - seg) / 2, x2 = x1 + seg;
        svg += '<line x1="' + x1 + '" y1="' + cy + '" x2="' + x2 + '" y2="' + cy + '" stroke="#333" stroke-width="2.4" stroke-dasharray="11,7"/>';
        svg += '<polyline points="' + (x1 + hh) + ',' + (cy - hh) + ' ' + x1 + ',' + cy + ' ' + (x1 + hh) + ',' + (cy + hh) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '<polyline points="' + (x2 - hh) + ',' + (cy - hh) + ' ' + x2 + ',' + cy + ' ' + (x2 - hh) + ',' + (cy + hh) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
      } else {
        const cx = pad + W / 2, seg = H * 0.45, y1 = pad + (H - seg) / 2, y2 = y1 + seg;
        svg += '<line x1="' + cx + '" y1="' + y1 + '" x2="' + cx + '" y2="' + y2 + '" stroke="#333" stroke-width="2.4" stroke-dasharray="11,7"/>';
        svg += '<polyline points="' + (cx - hh) + ',' + (y1 + hh) + ' ' + cx + ',' + y1 + ' ' + (cx + hh) + ',' + (y1 + hh) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
        svg += '<polyline points="' + (cx - hh) + ',' + (y2 - hh) + ' ' + cx + ',' + y2 + ' ' + (cx + hh) + ',' + (y2 - hh) + '" fill="none" stroke="#333" stroke-width="2.2"/>';
      }
      svg += '</g>';
    }
    svg += '</svg>';
    return svg;
  }

  /**
   * 排版图打印文档（A4 横向，每张板一页）
   * sheets: [{label, specText, util, parts, remnants, groupName}]
   */
  function buildLayoutDoc(sheets, orderName, groupName) {
    let body = '';
    sheets.forEach(function (sh) {
      body += '<div class="pg">' +
        '<div class="pg-head"><b>' + esc(orderName || '') + '</b>　' + esc(groupName || '') +
        '　|　<b>' + esc(sh.label) + '</b>' + (sh.specText ? '（' + esc(sh.specText) + '）' : '') +
        (sh.grainText ? '　|　<b style="color:#1a5276">' + esc(sh.grainText) + '</b>' : '') +
        '　|　板件 ' + (sh.parts ? sh.parts.length : 0) + ' 块　|　利用率 <b>' + (sh.util * 100).toFixed(1) + '%</b></div>' +
        '<div class="pg-svg">' + sheetSvg(sh, 0.28, true, sh.grainDir) + '</div>' +
        '<table class="pg-tbl"><tr><th>#</th><th>板件名称</th><th>X起点</th><th>Y起点</th><th>切长</th><th>切宽</th><th>旋转</th></tr>';
      (sh.parts || []).forEach(function (p, i) {
        body += '<tr><td>' + (i + 1) + '</td><td class="nm">' + esc(p.name) + '</td><td>' + p.x + '</td><td>' + p.y + '</td><td>' + p.w + '</td><td>' + p.h + '</td><td>' + (p.rot ? '是' : '否') + '</td></tr>';
      });
      body += '</table></div>';
    });
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>排版图</title><style>' +
      '@page { size: A4 landscape; margin: 8mm; }' +
      'body { font-family:"Microsoft YaHei","PingFang SC",sans-serif; margin:0; color:#222; }' +
      '.pg { page-break-after:always; }' +
      '.pg-head { font-size:12px; margin-bottom:4px; }' +
      '.pg-svg svg { max-width:100%; max-height:150mm; }' +
      '.pg-tbl { width:100%; border-collapse:collapse; font-size:9px; margin-top:4px; }' +
      '.pg-tbl th,.pg-tbl td { border:0.5px solid #999; padding:1px 3px; text-align:left; }' +
      '.pg-tbl th { background:#eee; } .pg-tbl td.nm { max-width:320px; overflow:hidden; white-space:nowrap; }' +
      '</style></head><body>' + body + '</body></html>';
  }

  /** 锯切清单 + 采购清单 Excel 导出（浏览器下载） */
  /** 构建锯切清单工作簿（汇总/锯切清单/采购用板清单/余料登记），供导出与打包复用 */
  function routeOf(g) {
    const m = /\|(电子锯|雕刻机)$/.exec(String(g.key));
    return m ? m[1] : (g.route || '');
  }
  function buildWorkbook(groups, orderName, opts) {
    opts = opts || {};
    const wb = XLSX.utils.book_new();

    // Sheet1 汇总（每张板一行——M1-53g 用户 2026-12-24 定格式：分组/产线/第几张/板长/板宽/厚度/利用率/数量/纹路标识/对纹标识/对纹组/备注）
    // 第几张 = 产线分段编号（与界面一致）；纹路标识 = 本板纹向沿长边/短边（与卡片按钮同式「沿2440/沿1220」，
    //   值=板实际长/宽，采购据此区分板型）；对纹标识 = 引擎对纹组号（自动）；对纹组 = 卡片输入框手动输入（sh.sheetTag）；
    //   备注 = 纹沿短边（横贴大板）自动标「横贴」。需购张数列删除（用户 2026-12-24 定）。
    const sum = [['分组', '产线', '第几张', '板长', '板宽', '厚度', '利用率', '数量', '纹路标识', '对纹标识', '对纹组', '备注']];
    /* M1-72（用户 2026-12-26 确认）：第几张 = 产线分段编号——电子锯/雕刻机各自从 1 编号
       （先统计后编号），与界面卡片/排版图 PDF 的 sheetNos 完全同口径。
       此前全板连续计数，双产线订单从第一张雕刻机板起与排版图错位。 */
    const totals = {}, seq = {};
    groups.forEach(function (g) {
      const route = routeOf(g) || '电子锯';
      totals[route] = (totals[route] || 0) + (g.sheets || []).length;
    });
    groups.forEach(function (g) {
      const route = routeOf(g) || '电子锯';
      seq[route] = seq[route] || 0;
      const sheets = g.sheets || [];
      sheets.forEach(function (sh) {
        const gn = ++seq[route];
        const grains = [];
        (sh.parts || []).forEach(function (p) { if (p.grainGroup && grains.indexOf(p.grainGroup) < 0) grains.push(p.grainGroup); });
        const gd = sh.grainDir || opts.defaultGrainDir || 'long';
        sum.push([g.key, route, '第' + gn + '张', sh.L, sh.W, g.thickness || '',
          ((isFinite(sh.util) ? sh.util : 0) * 100).toFixed(2) + '%', 1,
          '沿' + (gd === 'short' ? sh.W : sh.L), grains.sort().join('、'), sh.sheetTag || '',
          gd === 'short' ? '横贴' : '']);
      });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), '汇总');

    // Sheet2 锯切清单（每张板的板件坐标）
    const cut = [['分组', '大板号', '大板规格', '序号', '板件名称', 'X起点', 'Y起点', '切长', '切宽', '旋转', '条形码', '板件所在位置']];
    groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh, si) {
        (sh.parts || []).forEach(function (p, i) {
          cut.push([g.key, sh.label, sh.L + '×' + sh.W, i + 1, p.name, p.x, p.y, p.w, p.h, p.rot ? '是' : '否', p.qr || '', 'X:' + p.x + ' Y:' + p.y]);
        });
      });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cut), '锯切清单');

    // Sheet3 采购用板清单（按规格统计 + 平均利用率 + 对纹板数——每板明细看汇总 sheet）
    const buyMap = {};
    groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh) {
        const k = g.key + ' | ' + sh.L + '×' + sh.W;
        if (!buyMap[k]) buyMap[k] = { group: g.key, route: routeOf(g), L: sh.L, W: sh.W, T: g.thickness, n: 0, utilSum: 0, grainBoards: 0 };
        buyMap[k].n++;
        buyMap[k].utilSum += (isFinite(sh.util) ? sh.util : 0);
        if ((sh.parts || []).some(p => p.grainGroup)) buyMap[k].grainBoards++;
      });
    });
    const buy = [['分组', '产线', '板长', '板宽', '厚度', '需购张数', '平均利用率', '对纹板数']];
    Object.values(buyMap).forEach(function (b) {
      buy.push([b.group, b.route, b.L, b.W, b.T, b.n, (b.utilSum / b.n * 100).toFixed(2) + '%', b.grainBoards]);
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(buy), '采购用板清单');

    // Sheet4 余料登记
    const rem = [['分组', '大板号', '余料长', '余料宽', '面积m²']];
    groups.forEach(function (g) {
      (g.sheets || []).forEach(function (sh) {
        (sh.remnants || []).forEach(function (r) {
          rem.push([g.key, sh.label, r.w, r.h, (r.w * r.h / 1e6).toFixed(2)]);
        });
      });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rem), '余料登记');

    return wb;
  }

  function exportExcel(groups, orderName, opts) {
    XLSX.writeFile(buildWorkbook(groups, orderName, opts), (orderName || '开料') + '_锯切清单.xlsx');
  }

  root.PrintView = { sheetSvg, buildLayoutDoc, buildWorkbook, exportExcel };
})(typeof self !== 'undefined' ? self : this);
