/* ============================================================
 * labeljpg.js — 标签 JPG 渲染（885×531 = 74×45mm @300dpi）
 * 版式参考木搜云样例标签，内容全部来自开料清单
 * ============================================================ */
(function (root) {
  'use strict';

  function escLess(s) { return String(s == null ? '' : s); }

  /** 把二维码画到 canvas 上 */
  function drawQR(ctx, text, x, y, size) {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(String(text || 'EMPTY'));
      qr.make();
      const n = qr.getModuleCount();
      const cell = size / n;
      ctx.fillStyle = '#000';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) {
            ctx.fillRect(x + c * cell, y + r * cell, Math.ceil(cell), Math.ceil(cell));
          }
        }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function wrapText(ctx, text, maxWidth) {
    const lines = [];
    let line = '';
    for (const ch of String(text || '')) {
      if (ctx.measureText(line + ch).width > maxWidth) {
        lines.push(line); line = ch;
      } else line += ch;
    }
    if (line) lines.push(line);
    return lines;
  }

  /**
   * 在 885×531 canvas 上画一张标签
   * p: 排版后的板件（w,h 为开料尺寸） src: 清单原始行
   * extra: { thickness, material, orderName, labelId }
   */
  function renderLabel(p, src, ctx, W, H, extra) {
    extra = extra || {};
    const F = function (size, bold) {
      ctx.font = (bold ? 'bold ' : '') + size + 'px "Microsoft YaHei", sans-serif';
    };
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000';   // ★ 白底后画笔必须立即回黑：否则无柜体备注且无对纹的板件，左侧文字全白隐形（2026-12-10 锦悦湾 53/126 块标签空白事故）

    // 0. 对纹编号圆圈 —— 底层：白底黑描边圆圈最先画，黑描边保证热敏打印机可打出；
    //    其它内容（含超长地址）盖上来也不影响识读；直径约 5mm
    //    圆圈文字跟随板件备注：「对纹」→「对」、「对纹1」→「对1」、「对纹2」→「对2」…
    //    备注里没有对纹字样但有组序号时退回「对N」（兜底，正常流程走不到）
    const gm = /对纹\s*([0-9]*)/.exec(String((src && src.note) || ''));
    if (extra.grainSeq || gm) {
      const gcx = W - 85, gcy = 448, gr = 30;
      ctx.beginPath();
      ctx.arc(gcx, gcy, gr, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.fillStyle = '#000';
      ctx.font = 'bold 25px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('对' + (gm ? gm[1] : String(extra.grainSeq || '')), gcx, gcy);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#000';
    }

    const left = 28;
    ctx.textBaseline = 'top';

    // 0. 柜体备注 —— 大字水印，先画（垫底）。黑色描边空心字：
    //    热敏打印机只能打纯黑，浅灰实心字打不出来；空心轮廓既能在热敏上显现，又不挡其它文字
    const wm = escLess(src.cabNote || '');
    if (wm) {
      let wmSize = 384;
      // 字数多则自动缩小，保证单行放得下
      while (wmSize > 96 && wmSize * wm.length * 0.62 > W - 60) wmSize -= 24;
      ctx.font = 'bold ' + wmSize + 'px "Microsoft YaHei", sans-serif';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 6;
      ctx.textAlign = 'center';
      ctx.strokeText(wm, W / 2, H / 2 - wmSize * 0.55);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#000';
    }
    ctx.textBaseline = 'top';

    let y = 14;

    // 1. 地址行
    F(46, true);
    ctx.fillText('地址：' + escLess(extra.orderName || src.orderName || ''), left, y);
    y += 60;
    ctx.fillRect(left, y + 4, W - 240, 4); y += 16;

    // 2. 板质 / 颜色 / 区域
    F(40, true);
    ctx.fillText('板质：' + escLess(extra.material || src.material || ''), left, y);
    y += 52;
    F(40, true);
    ctx.fillText('颜色：' + escLess(src.color || ''), left, y);
    y += 52;
    ctx.fillText('区域：' + escLess(src.module || src.cabinet || ''), left, y);
    y += 52;

    // 3. 部件（板件名，截断）
    F(38, true);
    const nameAll = escLess(src.name || p.name || '');
    ctx.fillText('部件：' + nameAll.slice(0, 14), left, y);
    y += 52;

    // 4. 开料 / 完工
    const T = extra.thickness || src.T || '';
    F(38, true);
    ctx.fillText('开料：' + p.w + '*' + p.h + '*' + T, left, y);
    y += 50;
    ctx.fillText('完工：' + (src.finishL || p.w + 1) + '*' + (src.finishW || p.h + 1) + '*' + T, left, y);
    y += 54;

    // 5. 备注（板件备注：车间施工提醒，尽量大——自适应字号，不溢出）
    const noteText = String(src.note || '');
    if (noteText) {
      const noteY = y;
      const maxH = H - noteY - 8, maxW = W - left - 26;
      let size = 40, lines = null;
      while (size >= 20) {
        F(size, true);
        const ls = wrapText(ctx, noteText, maxW);
        if (ls.length * size * 1.25 <= maxH) { lines = ls; break; }
        size -= 4;
      }
      if (!lines) { F(20, true); lines = wrapText(ctx, noteText, maxW); }
      lines.slice(0, 4).forEach(function (ln, li) {
        ctx.fillText(ln, left, noteY + li * size * 1.25);
      });
    }

    // 右侧：产品板号 + QR + 编号 + 封边（一横排）
    const rx = W - 225, ry = 150;
    // 产品板号（车间找小板用），放在二维码上方，右对齐防溢出
    F(28, true);
    const pno = escLess(src.productNo || '');
    if (pno) {
      ctx.textAlign = 'right';
      ctx.fillText('板号:' + pno, W - 16, ry - 36);
      ctx.textAlign = 'left';
    }
    drawQR(ctx, extra.labelId || src.qrcode || src.barcode || '', rx, ry, 180);
    F(24, true);
    const codeText = escLess(extra.labelId || src.qrcode || '');
    ctx.fillText(codeText, W - 20 - ctx.measureText(codeText).width, ry + 188);
    // 封边：上下左右一横排，右对齐
    const edge = (src.edge && src.edge.length ? src.edge : []);
    F(24, true);
    const edgeText = '上下左右:' + (edge[0] || '0') + '|' + (edge[1] || '0') + '|' + (edge[2] || '0') + '|' + (edge[3] || '0');
    ctx.textAlign = 'right';
    ctx.fillText(edgeText, W - 16, ry + 224);
    ctx.textAlign = 'left';
  }

  root.LabelJpg = { renderLabel, drawQR };
})(typeof self !== 'undefined' ? self : this);
