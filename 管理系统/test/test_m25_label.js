/* M1-25 标签画笔回归测试：labeljpg.renderLabel 白底后必须立即回黑
 * 事故（2026-12-10 锦悦湾 261125-159）：无柜体备注且无对纹的板件（53/126 块）左侧
 * 地址/板质/颜色/区域/部件/开料/完工全白隐形——画笔停在白色，全靠水印/圆圈分支碰巧救回。
 * 用假 canvas 记录每次 fillText/fillRect 调用时的 fillStyle，断言全部黑色。
 * 运行：node test/test_m25_label.js
 */
'use strict';
const path = require('path');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const LabelJpg = require(path.join(__dirname, '..', 'public', 'js', 'lib', 'labeljpg.js')).LabelJpg;

function mkCtx() {
  const ops = [];
  const ctx = {
    font: '', textBaseline: 'top', textAlign: 'left', lineWidth: 1, strokeStyle: '', _fill: '#000',
    measureText: s => ({ width: String(s).length * 20 }),
    fillRect: function (x, y, w, h) { ops.push({ op: 'fillRect', x: x, y: y, w: w, h: h, fill: this._fill }); },
    fillText: function (t, x, y) { ops.push({ op: 'fillText', t: String(t), x: x, y: y, fill: this._fill }); },
    strokeText: function (t) { ops.push({ op: 'strokeText', t: String(t) }); },
    beginPath: function () { }, arc: function () { }, fill: function () { }, stroke: function () { },
  };
  Object.defineProperty(ctx, 'fillStyle', { set: function (v) { this._fill = v; }, get: function () { return this._fill; } });
  ctx.ops = ops;
  return ctx;
}

/* ① 裸板件（无柜体备注、无对纹、无 note）——事故场景 */
const srcEmpty = { name: '001@见光板01', material: '木皮多层板', edge: ['0.5', '0.5', '0.5', '0.5'], T: '18' };
let ctx = mkCtx();
LabelJpg.renderLabel({ w: 688, h: 517 }, srcEmpty, ctx, 885, 531, { orderName: '测试订单', labelId: '123', thickness: '18' });
const texts = ctx.ops.filter(o => o.op === 'fillText');
const addr = texts.find(o => o.t.indexOf('地址：') === 0);
ok(!!addr, '裸板件：地址行有绘制');
ok(texts.length >= 7 && texts.every(o => o.fill === '#000'), '裸板件：全部 ' + texts.length + ' 次 fillText 都是黑字（原 bug 会全白）');
const divider = ctx.ops.find(o => o.op === 'fillRect' && o.h === 4 && o.x === 28);
ok(!!divider && divider.fill === '#000', '分隔线也是黑色（原 bug 白线隐形）');
ok(texts.some(o => o.t.indexOf('板质：') === 0) && texts.some(o => o.t.indexOf('部件：') === 0) && texts.some(o => o.t.indexOf('开料：') === 0) && texts.some(o => o.t.indexOf('完工：') === 0), '板质/部件/开料/完工 四行齐全');

/* ② 有柜体备注：水印描边存在，正文仍黑 */
ctx = mkCtx();
LabelJpg.renderLabel({ w: 600, h: 400 }, Object.assign({ cabNote: '衣柜' }, srcEmpty), ctx, 885, 531, {});
ok(ctx.ops.some(o => o.op === 'strokeText' && o.t === '衣柜'), '柜体备注：空心水印描边绘制');
ok(ctx.ops.filter(o => o.op === 'fillText').every(o => o.fill === '#000'), '柜体备注：正文仍全黑');

/* ③ 对纹件：圆圈文字绘制，正文仍黑 */
ctx = mkCtx();
LabelJpg.renderLabel({ w: 600, h: 400 }, Object.assign({ note: '对纹2' }, srcEmpty), ctx, 885, 531, { grainSeq: 1 });
ok(ctx.ops.some(o => o.op === 'fillText' && o.t === '对2'), '对纹件：圆圈「对2」绘制');
ok(ctx.ops.filter(o => o.op === 'fillText').every(o => o.fill === '#000'), '对纹件：正文仍全黑');

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
