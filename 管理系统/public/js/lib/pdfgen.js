/* 排版图 PDF 生成：浏览器端把每张板栅格化为 JPEG，再打包成 A4 横向 PDF（纯 JS，无外部依赖） */
(function (root) {
  'use strict';

  /* ---------- PDF 字节流组装（可在 node 中测试） ----------
   * pages: [{ jpeg: Uint8Array, w: 图像像素宽, h: 图像像素高 }]
   * 页面统一 A4 横向 842×595 pt，图像铺满整页
   */
  function buildPdfBytes(pages) {
    const enc = new (root.TextEncoder || TextEncoder)();
    const chunks = [];
    let offset = 0;
    const pushes = [];
    function push(data) {
      const bytes = typeof data === 'string' ? enc.encode(data) : data;
      pushes.push({ bytes, offset });
      offset += bytes.length;
    }
    // 需要回填 offset 的位置记录（xref 索引 → pushes 下标）
    const objOffsets = {}; // objNum -> pushes index

    push('%PDF-1.4\n');

    const imgStart = 4; // 1=Catalog 2=Pages 3..(3+n*3-1)=每页3个对象
    const n = pages.length;
    const kids = [];
    for (let i = 0; i < n; i++) kids.push((3 + i * 3) + ' 0 R');

    // 1 Catalog
    objOffsets[1] = offset;
    push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    // 2 Pages
    objOffsets[2] = offset;
    push('2 0 obj\n<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>\nendobj\n');

    for (let i = 0; i < n; i++) {
      const pg = 3 + i * 3, ct = pg + 1, im = pg + 2;
      objOffsets[pg] = offset;
      push(pg + ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] ' +
        '/Resources << /XObject << /Im0 ' + im + ' 0 R >> /ProcSet [/PDF /ImageC] >> ' +
        '/Contents ' + ct + ' 0 R >>\nendobj\n');
      // 内容流：整页贴图
      const content = 'q\n842 0 0 595 0 0 cm\n/Im0 Do\nQ\n';
      objOffsets[ct] = offset;
      push(ct + ' 0 obj\n<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream\nendobj\n');
      // JPEG 图像对象
      const jpg = pages[i].jpeg;
      objOffsets[im] = offset;
      push(im + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + pages[i].w + ' /Height ' + pages[i].h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length + ' >>\nstream\n');
      push(jpg);
      push('\nendstream\nendobj\n');
    }

    const xrefStart = offset;
    const total = 2 + n * 3; // 1 Catalog + 1 Pages + 每页3个对象
    let xref = 'xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n';
    for (let o = 1; o <= total; o++) {
      xref += String(objOffsets[o]).padStart(10, '0') + ' 00000 n \n';
    }
    push(xref);
    push('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF');

    // 合并
    const out = new Uint8Array(offset);
    let pos = 0;
    pushes.forEach(function (p) { out.set(p.bytes, pos); pos += p.bytes.length; });
    return out;
  }

  /* ---------- 浏览器端：SVG → JPEG ---------- */
  function svgToJpeg(svgStr, outW, outH, quality) {
    return new Promise(function (resolve, reject) {
      const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = function () {
        const cv = document.createElement('canvas');
        cv.width = outW; cv.height = outH;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
        // 等比缩放居中，四周留 16px 边距
        const m = 16;
        const s = Math.min((outW - m * 2) / img.width, (outH - m * 2) / img.height);
        const dw = img.width * s, dh = img.height * s;
        ctx.drawImage(img, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
        URL.revokeObjectURL(url);
        resolve(cv.toDataURL('image/jpeg', quality || 0.85));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('SVG 渲染失败')); };
      img.src = url;
    });
  }

  /* ---------- 排版图 PDF ---------- */
  const PW = 1684, PH = 1191; // A4 横向 @2x（842×595pt）

  /* 单页页面 SVG：标题 + 排版图（整体等比缩放居中） */
  function pageSvg(sh, orderName, svgOf) {
    const inner = svgOf(sh);
    const title = (orderName || '') + '　' + (sh.groupName || '') + ' · ' + (sh.label || '') +
      '　' + (sh.specText || (sh.L + '×' + sh.W)) + '　利用率 ' + (sh.util * 100).toFixed(1) + '%';
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + PW + '" height="' + PH + '">' +
      '<rect x="0" y="0" width="' + PW + '" height="' + PH + '" fill="#ffffff"/>' +
      '<text x="40" y="52" font-size="30" font-weight="bold" fill="#111" font-family="Microsoft YaHei,sans-serif">' + esc(title) + '</text>' +
      '</svg>';
    const m2 = inner.match(/width="([\d.]+)" height="([\d.]+)"/);
    if (m2) {
      const iw = parseFloat(m2[1]), ih = parseFloat(m2[2]);
      const s = Math.min((PW - 80) / iw, (PH - 140) / ih);
      svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + PW + '" height="' + PH + '">' +
        '<rect x="0" y="0" width="' + PW + '" height="' + PH + '" fill="#ffffff"/>' +
        '<text x="40" y="52" font-size="30" font-weight="bold" fill="#111" font-family="Microsoft YaHei,sans-serif">' + esc(title) + '</text>' +
        '<g transform="translate(' + ((PW - iw * s) / 2) + ',' + (90 + (PH - 140 - ih * s) / 2) + ') scale(' + s + ')">' +
        inner.replace('<svg ', '<svg x="0" y="0" ') + '</g></svg>';
    }
    return svg;
  }

  function dataUrlToBytes(du) {
    const b64 = du.split(',')[1];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function yieldUi() { return new Promise(function (r) { setTimeout(r, 0); }); }

  /* ---------- 排版图 PDF（顺序逐页渲染，带进度回调） ----------
   * sheets: [{label, specText, util, parts, remnants, groupName, L, W}]
   * onProgress: (done, total) → 用于进度条
   * 返回 Promise<Blob>
   * 注意：必须逐页顺序渲染。若一次性并发渲染上百页，
   * 会同时创建上百个 1684×1191 canvas，内存暴涨且主线程被
   * 同步绘制占满，页面整体冻结（表现为点了按钮很久没反应）。
   */
  async function buildLayoutPdf(sheets, orderName, svgOf, onProgress) {
    const total = sheets.length;
    const pages = [];
    for (let i = 0; i < total; i++) {
      const svg = pageSvg(sheets[i], orderName, svgOf);
      const du = await svgToJpeg(svg, PW, PH, 0.85);
      pages.push({ jpeg: dataUrlToBytes(du), w: PW, h: PH });
      if (onProgress) { try { onProgress(i + 1, total); } catch (e) { /* 进度回调异常不影响生成 */ } }
      await yieldUi(); // 让出主线程，刷新进度条
    }
    const bytes = buildPdfBytes(pages);
    return new Blob([bytes], { type: 'application/pdf' });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  const PdfGen = { buildPdfBytes, buildLayoutPdf, svgToJpeg };
  if (typeof module !== 'undefined' && module.exports) module.exports = PdfGen;
  else root.PdfGen = PdfGen;
})(typeof self !== 'undefined' ? self : this);
