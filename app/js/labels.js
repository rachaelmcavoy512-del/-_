/* ============================================================
 * labels.js — 板件标签（佳博 GP-3120TU，74×45mm 热敏标签纸）
 * 内容全部来自开料清单字段；二维码内容 = 数字条码
 * ============================================================ */
(function (root) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** 生成单个二维码 SVG */
  function qrSvg(text, cellSize) {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(String(text));
      qr.make();
      return qr.createSvgTag(cellSize || 2, 0);
    } catch (e) {
      return '<div style="color:#c00;font-size:6px">QR溢出</div>';
    }
  }

  /**
   * label 数据准备：一块物理板件 = 一个标签
   * part 为清单行；sheetNo/boardNo 为所在大板编号（可选）
   */
  function makeLabel(part, boardNo) {
    const dims = (part.finishL || part.L) + '*' + (part.finishW || part.W) + '*' + part.T;
    return {
      title: part.cabinet || part.module || '',
      name: part.name,
      module: part.module || '',
      dims: dims,
      material: part.material || '',
      color: part.color || '',
      grain: part.grain || '',
      edge: part.edge && part.edge.join(' ').trim() ? part.edge.join(' ') : '',
      productNo: part.productNo || '',
      qr: part.qrcode || part.barcode || '',
      barcode: part.barcode || '',
      orderName: part.orderName || '',
      boardNo: boardNo || '',
    };
  }

  /** 单个标签 HTML（74×45mm） */
  function labelHTML(d) {
    return '<div class="lbl">' +
      '<div class="l-top">' + (d.orderName ? '地址：' + esc(d.orderName) : '') + '</div>' +
      '<div class="l-main">' +
        '<div class="l-left">' +
          '<div class="l-title">' + esc(d.title) + '</div>' +
          '<div class="l-name">板件名称：' + esc(d.name) + '</div>' +
          (d.module && d.module !== d.name ? '<div class="l-module">' + esc(d.module) + '</div>' : '') +
          '<div class="l-dims">成品尺寸：' + esc(d.dims) + '</div>' +
          '<div class="l-meta">材质：' + esc(d.material) + (d.color ? '&nbsp;&nbsp;颜色：' + esc(d.color) : '') + '</div>' +
          (d.grain ? '<div class="l-grain">' + esc(d.grain) + '</div>' : '') +
        '</div>' +
        '<div class="l-right">' +
          '<div class="l-bno">板号:' + esc(d.productNo) + '#</div>' +
          '<div class="l-qr">' + qrSvg(d.qr || 'EMPTY', 2) + '</div>' +
          '<div class="l-bc">' + esc(d.barcode) + '</div>' +
          (d.edge ? '<div class="l-edge">' + esc(d.edge) + '</div>' : '') +
        '</div>' +
      '</div>' +
      (d.boardNo ? '<div class="l-board">大板：' + esc(d.boardNo) + '</div>' : '') +
    '</div>';
  }

  /**
   * 生成标签打印文档
   * labels: makeLabel() 数组
   */
  function buildLabelDoc(labels) {
    const body = labels.map(labelHTML).join('');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>板件标签</title><style>' +
      '@page { size: 74mm 45mm; margin: 0; }' +
      'html,body { margin:0; padding:0; font-family:"Microsoft YaHei","PingFang SC",sans-serif; }' +
      '.lbl { width:74mm; height:45mm; box-sizing:border-box; padding:1.2mm 1.8mm; overflow:hidden; page-break-after:always; display:flex; flex-direction:column; }' +
      '.l-top { font-size:7.5pt; font-weight:bold; white-space:nowrap; overflow:hidden; }' +
      '.l-main { flex:1; display:flex; gap:1mm; min-height:0; }' +
      '.l-left { flex:1; min-width:0; display:flex; flex-direction:column; justify-content:space-between; padding:.4mm 0; }' +
      '.l-title { font-size:11pt; font-weight:bold; white-space:nowrap; overflow:hidden; }' +
      '.l-name { font-size:9pt; font-weight:bold; white-space:nowrap; overflow:hidden; }' +
      '.l-module { font-size:7.5pt; white-space:nowrap; overflow:hidden; }' +
      '.l-dims { font-size:9pt; font-weight:bold; white-space:nowrap; overflow:hidden; }' +
      '.l-meta { font-size:7.5pt; white-space:nowrap; overflow:hidden; }' +
      '.l-grain { font-size:8pt; font-weight:bold; }' +
      '.l-right { width:24mm; text-align:center; display:flex; flex-direction:column; align-items:center; justify-content:space-between; }' +
      '.l-bno { font-size:8pt; font-weight:bold; white-space:nowrap; }' +
      '.l-qr svg { width:14mm; height:14mm; }' +
      '.l-bc { font-size:6pt; white-space:nowrap; }' +
      '.l-edge { font-size:6.5pt; text-align:right; width:100%; white-space:nowrap; }' +
      '.l-board { font-size:6.5pt; text-align:right; }' +
      '</style></head><body>' + body + '</body></html>';
  }

  /** 标签图片打印文档：直接打印 JPG（由 LabelJpg 同一渲染器出图，版式与 SAW 包完全一致） */
  function buildImgDoc(imgs) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>板件标签</title><style>' +
      '@page { size: 74mm 45mm; margin: 0; }' +
      'html,body { margin:0; padding:0; }' +
      'img { width:74mm; height:45mm; display:block; page-break-after:always; }' +
      '</style></head><body>' + imgs.join('') + '</body></html>';
  }

  /** 打开隐藏 iframe 并调起打印 */
  function printHTML(html) {
    let f = document.getElementById('print-frame');
    if (!f) {
      f = document.createElement('iframe');
      f.id = 'print-frame';
      f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
      document.body.appendChild(f);
    }
    const doc = f.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    setTimeout(function () { f.contentWindow.focus(); f.contentWindow.print(); }, 300);
  }

  root.Labels = { makeLabel, labelHTML, buildLabelDoc, buildImgDoc, printHTML, qrSvg };
})(typeof self !== 'undefined' ? self : this);
