/* ============================================================
 * 余料标签渲染（M4 Phase1.5）—— 885×531，与板件标签（LabelJpg）同版式风格：
 * 白底黑字（热敏可打）、右上角状态、左侧大字尺寸、中部信息行、右下二维码（=余料编号，扫码可查）
 * 二维码绘制复用 LabelJpg.drawQR（与板件标签同一渲染引擎，全厂标签版式统一）
 * 用法：RemnantLabel.renderLabel(remnant, ctx, 885, 531) → canvas.toDataURL → Labels 打印
 * ============================================================ */
(function (root) {
  'use strict';

  function renderLabel(r, ctx, W, H) {
    r = r || {};
    W = W || 885; H = H || 531;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    const F = function (size, bold) { ctx.font = (bold ? 'bold ' : '') + size + 'px "Microsoft YaHei", sans-serif'; };
    ctx.fillStyle = '#000';

    // 顶部：标题「余料」+ 编号；非在库状态加角标提醒
    F(36, true);
    ctx.fillText('余料', 28, 22);
    F(30, true);
    ctx.fillText(String(r.code || ''), 130, 28);
    if (r.status && r.status !== '在库') {
      ctx.textAlign = 'right';
      F(32, true);
      ctx.fillText('【' + String(r.status) + '】', W - 28, 26);
      ctx.textAlign = 'left';
    }

    // 左侧大字：尺寸（车间一眼看到长宽，单位 mm）
    F(110, true);
    ctx.fillText(String(r.L || '?') + '×' + String(r.W || '?'), 28, 92);

    // 中部信息行
    const lines = [];
    const mat = [r.material, r.color].filter(Boolean).join(' / ');
    if (mat) lines.push('材质：' + mat);
    if (r.from_order) lines.push('来源订单：' + r.from_order);
    if (r.location) lines.push('存放位置：' + r.location);
    if (r.created_at) lines.push('入库日期：' + String(r.created_at).slice(0, 10));
    if (r.note) lines.push('备注：' + String(r.note));
    F(30, true);
    let y = 240;
    for (const ln of lines.slice(0, 5)) { ctx.fillText(ln, 28, y); y += 46; }

    // 右下：二维码 = 余料编号（扫码在系统里查这块余料），下方配编号文字
    if (root.LabelJpg && root.LabelJpg.drawQR) {
      root.LabelJpg.drawQR(ctx, String(r.code || 'EMPTY'), W - 218, H - 210, 180);
      ctx.textAlign = 'center';
      F(26, true);
      ctx.fillText(String(r.code || ''), W - 128, H - 26);
      ctx.textAlign = 'left';
    }
  }

  root.RemnantLabel = { renderLabel };
})(typeof self !== 'undefined' ? self : this);
