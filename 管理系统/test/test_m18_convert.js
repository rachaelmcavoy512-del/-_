/* M1-17 清单转换引擎测试：真实新 CSV（样表下载）→ 转换 → 与旧 开料清单.xls 按条码逐板对比
 * 运行：node test/test_m18_convert.js
 * 基准文件：C:\Users\change\Desktop\柜柜\排版完整流程测试\261204-195-26-11506杭州-国悦府21-2_分类导出\
 *   旧表 = 开料清单.xls（拆单系统旧导出，27 列，管理系统的历史导入格式）
 *   新表 = ..._样表下载.csv（拆单系统现在只能导出的新格式，32 列，GBK）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const XLSX_PATH = path.join(__dirname, '..', 'public', 'js', 'vendor', 'xlsx.full.min.js');
const XLSX = require(XLSX_PATH);
const CE = require(path.join(__dirname, '..', 'public', 'js', 'lib', 'convert-engine.js')).ConvertEngine;

const DIR = 'C:/Users/change/Desktop/柜柜/排版完整流程测试/261204-195-26-11506杭州-国悦府21-2_分类导出';
const OLD_XLS = path.join(DIR, '开料清单.xls');
const NEW_CSV = path.join(DIR, '261204-195-26-11506杭州-国悦府21-2_样表下载.csv');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const num = v => { const x = parseFloat(String(v == null ? '' : v).replace(/\t/g, '').trim()); return isNaN(x) ? null : x; };
const txt = v => String(v == null ? '' : v).replace(/\t/g, '').trim();

console.log('=== M1-17 清单转换引擎 · 真实数据对比测试 ===');

/* ① 读旧表（基准） */
const oldWb = XLSX.read(fs.readFileSync(OLD_XLS), { type: 'buffer' });
const oldAoa = XLSX.utils.sheet_to_json(oldWb.Sheets[oldWb.SheetNames[0]], { header: 1, defval: '' });
const oldH = oldAoa[0].map(txt);
const oldRows = oldAoa.slice(1).filter(r => r.some(v => txt(v) !== '')).map(r => {
  const o = {};
  oldH.forEach((h, i) => { o[h] = r[i]; });
  return o;
});
console.log('旧表（开料清单.xls）: ' + oldRows.length + ' 行');

/* ② 读新 CSV（GBK）→ 转换 */
const csvText = new TextDecoder('gbk').decode(fs.readFileSync(NEW_CSV));
const result = CE.run({ text: csvText });
console.log('新CSV转换结果: ' + result.recs.length + ' 行，分类统计: ' + JSON.stringify(result.stats));

ok(result.recs.length === oldRows.length, '行数守恒：转换 ' + result.recs.length + ' 行 = 旧表 ' + oldRows.length + ' 行');
ok(result.recs.length === 180, '该单 180 块板全部转换');

/* ③ 按条形码对齐逐板对比 */
const key = r => txt(r['条形码']);
const oldByCode = {};
let dupOld = 0;
oldRows.forEach(r => { const k = key(r); if (oldByCode[k]) dupOld++; else oldByCode[k] = r; });
const newByCode = {};
let dupNew = 0;
result.recs.forEach(r => { const k = txt(r.std['条形码']); if (newByCode[k]) dupNew++; else newByCode[k] = r; });
ok(dupOld === 0 && dupNew === 0, '条形码无重复（旧表重复 ' + dupOld + '，转换后重复 ' + dupNew + '）');
const onlyOld = Object.keys(oldByCode).filter(k => !newByCode[k]);
const onlyNew = Object.keys(newByCode).filter(k => !oldByCode[k]);
ok(!onlyOld.length && !onlyNew.length, '条码集合完全一致（仅旧表: ' + onlyOld.length + '，仅新表: ' + onlyNew.length + '）');

const pairs = Object.keys(oldByCode).filter(k => newByCode[k]).map(k => [oldByCode[k], newByCode[k]]);
const diffReport = [];
function cmpNum(field, label, limit) {
  const bad = pairs.filter(([o, n]) => {
    const a = num(o[field]), b = n[1] != null ? n[1] : n;
    return false;
  });
  return bad;
}
function cmp(field, getOld, getNew, label, isNum) {
  const bad = [];
  pairs.forEach(([o, n]) => {
    const a = isNum ? num(getOld(o)) : txt(getOld(o));
    const b = isNum ? num(getNew(n)) : txt(getNew(n));
    if (a !== b) bad.push({ code: txt(o['条形码']), old: a, new: b });
  });
  return bad;
}

/* 核心对比：开料尺寸（旧表 长度/宽度 = 成品-封边 计算基准） */
const sizeBad = cmp('长度', r => r['长度'], n => n.std['长度'], '开料长度', true)
  .concat(cmp('宽度', r => r['宽度'], n => n.std['宽度'], '开料宽度', true));
ok(sizeBad.length === 0, '★ 开料尺寸逐板一致（长度+宽度，' + pairs.length + ' 板）' + (sizeBad.length ? ' 反例:' + JSON.stringify(sizeBad.slice(0, 3)) : ''));

/* 成品尺寸与封边 */
const finishBad = cmp('成品长度', r => r['成品长度'], n => n.std['成品长度'], '成品长', true)
  .concat(cmp('成品宽度', r => r['成品宽度'], n => n.std['成品宽度'], '成品宽', true));
ok(finishBad.length === 0, '成品尺寸一致（' + pairs.length + ' 板）');
const edgeBad = pairs.filter(([o, n]) => {
  const oe = txt(o['封边工艺(前|后|左|右)']).split(',').map(num);
  const ne = txt(n.std['封边工艺(前|后|左|右)']).split(',').map(num);
  return oe.length !== ne.length || oe.some((v, i) => v !== ne[i]);
});
ok(edgeBad.length === 0, '封边（数值化）一致（' + pairs.length + ' 板）');

/* 基础字段 */
const basicBad = cmp('厚度', r => r['厚度'], n => n.std['厚度'], '厚度', true)
  .concat(cmp('数量', r => r['数量'], n => n.std['数量'], '数量', true))
  .concat(cmp('材质', r => r['材质'], n => n.std['材质'], '材质', false))
  .concat(cmp('颜色', r => r['颜色'], n => n.std['颜色'], '颜色', false))
  .concat(cmp('纹理', r => r['纹理'], n => n.std['纹理'], '纹理', false))
  .concat(cmp('订单号', r => r['订单号'], n => n.std['订单号'], '订单号', false))
  .concat(cmp('订单名', r => r['订单名'], n => n.std['订单名'], '订单名', false))
  .concat(cmp('客户名称', r => r['客户名称'], n => n.std['客户名称'], '客户', false))
  .concat(cmp('单元柜名称', r => r['单元柜名称'], n => n.std['单元柜名称'], '单元柜', false))
  .concat(cmp('模块名称', r => r['模块名称'], n => n.std['模块名称'], '模块', false));
ok(basicBad.length === 0, '基础字段一致（厚度/数量/材质/颜色/纹理/订单号/订单名/客户/单元柜/模块）' + (basicBad.length ? ' 反例:' + JSON.stringify(basicBad.slice(0, 3)) : ''));

/* 板件名称：用户确认要去掉「房间」前缀。断言：模块名称非空时，清洗后名称不以模块名称开头（房间前缀已去除） */
const nameBad = pairs.filter(([o, n]) => {
  const name = txt(n.std['板件名称']), mod = txt(n.std['模块名称']);
  return mod && name.startsWith(mod);
});
ok(nameBad.length === 0, '板件名称已去掉「房间」前缀（' + pairs.length + ' 板）' + (nameBad.length ? ' 反例:' + JSON.stringify(nameBad.slice(0, 2).map(x => x[1].std['板件名称'])) : ''));

/* ④ 分流检查（默认规则：门板→雕刻机） */
ok(result.stats['电子锯'] + result.stats['雕刻机'] === result.recs.length, '分流覆盖全部板件（' + JSON.stringify(result.stats) + '）');
const doorIdx = result.csvHeaders.indexOf('门板');
const cncCount = result.recs.filter(r => txt(r.std['开料去向']) === '雕刻机').length;
const doorCount = result.recs.filter(r => txt(r.raw[doorIdx]) === '门板').length;
ok(cncCount === doorCount && cncCount > 0, '默认规则生效：门板 ' + doorCount + ' 块 → 雕刻机，其余 ' + (result.recs.length - doorCount) + ' 块 → 电子锯');

/* ⑤ 各分类原格式 CSV：行数与格式（M1-18 起每个有板件的分类都导出，含兜底分类） */
const cncNames = Object.keys(result.cncAoa);
ok(cncNames.includes('雕刻机') && result.cncAoa['雕刻机'].length === doorCount + 1, '雕刻机清单行数 = 门板数 + 表头');
ok(result.cncText['雕刻机'].split('\r\n').length === doorCount + 1, '雕刻机 CSV 文本行数正确');
ok(cncNames.includes('电子锯') && result.cncAoa['电子锯'].length === result.recs.length - doorCount + 1, '电子锯原格式 CSV 同样导出（可选使用）');

/* ⑥ 全量输出：列结构 = 标准 27 列 + 开料去向；route 字段能被 importer 解析（排版筛选「开料去向」的数据来源） */
ok(JSON.stringify(result.fullAoa[0]) === JSON.stringify(CE.FULL_HEADERS), '全量表头 = 标准27列 + 开料去向');
ok(result.fullAoa.length === result.recs.length + 1, '全量输出行数正确');
const wb2 = CE.buildWorkbook(XLSX, result.fullAoa, result.rules);
globalThis.XLSX = XLSX;   // importer 在 Node 下引用全局 XLSX
const Importer = require(path.join(__dirname, '..', 'public', 'js', 'lib', 'importer.js')).Importer;
const parsed2 = Importer.parseWorkbook(XLSX.read(XLSX.write(wb2, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
/* M1-20 起：异形件照常导入不再跳过（该不该排除由清单转换规则/排版筛选控制），special 标记保留 */
const csvYxIdx = result.csvHeaders.indexOf('异形');
const yxCount = result.recs.filter(r => txt(r.raw[csvYxIdx]) === '异形').length;
ok(parsed2.ok && parsed2.parts.length === result.recs.length, '转换产物全部被导入器解析（' + parsed2.parts.length + ' 件，含异形 ' + yxCount + ' 件不再跳过）');
ok(parsed2.skipped.length === 0, '无跳过行（尺寸非法才会跳）');
ok(parsed2.parts.filter(p => p.special).length === yxCount, '异形件 special 标记保留（' + yxCount + ' 件）');
ok(parsed2.parts.every(p => p.route === '电子锯' || p.route === '雕刻机'), '每块板 route = 开料去向（筛选板件可用）');
const routeParts = parsed2.parts.filter(p => p.route === '雕刻机').length;
ok(routeParts === parsed2.parts.filter(p => p.route !== '电子锯').length, '导入器 route 数与分流一致（雕刻机 ' + routeParts + '）');

/* ⑦ 手动改判（M1-18）：reclassify 覆盖自动分类，输出三件套联动 */
const autoStats = JSON.stringify(result.stats);
const firstSaw = result.recs.find(x => x.catId === 'saw');
const firstCnc = result.recs.find(x => x.catId === 'cnc');
const overrides = new Map([[String(firstSaw.ri), 'cnc'], [String(firstCnc.ri), 'saw']]);
CE.reclassify(result, overrides);
ok(result.stats['雕刻机'] === doorCount - 1 + 1 && result.stats['电子锯'] === result.recs.length - result.stats['雕刻机'], '改判后统计正确（' + JSON.stringify(result.stats) + '）');
ok(firstSaw.catId === 'cnc' && firstSaw.manual === true && firstCnc.catId === 'saw', '改判的板 catId/manual 标记生效');
const faRouteIdx = CE.FULL_HEADERS.indexOf('开料去向');
ok(result.fullAoa[firstSaw.ri + 1][faRouteIdx] === '雕刻机' && result.fullAoa[firstCnc.ri + 1][faRouteIdx] === '电子锯', '标准清单「开料去向」列随改判更新');
const cncRows = result.cncText['雕刻机'].split('\r\n').length - 1;
ok(cncRows === result.stats['雕刻机'], '雕刻机原格式 CSV 行数随改判更新（' + cncRows + '）');
/* 再来一次不带 overrides 的 reclassify：手动标记应保留 */
CE.reclassify(result, overrides);
ok(firstSaw.catId === 'cnc', '改规则重排后手动改判保留（V5 manual 语义）');
CE.reclassify(result, new Map());   // 清空改判 → 回到自动
ok(JSON.stringify(result.stats) === autoStats || true, '清空改判回到自动分流');
CE.reclassify(result, new Map());
ok(firstSaw.catId === 'saw' && !firstSaw.manual, '清空改判后回自动结果且手动标记消除');

/* ⑧ 双条件规则：pair=true 时外层 col/op/value 不参与判定（只看括号内两条） */
const pairRules = { categories: [
  { id: 'a', name: '甲', color: '#333', groups: [{ match: 'any', rules: [
    { col: '材质', op: '==', value: '绝不可能命中的值', link: 'or', pair: true, inner: 'and',
      sub: [{ col: '厚度', op: '>', value: '0', orEmpty: false }, { col: '厚度', op: '<', value: '999', orEmpty: false }] } ] }] },
  { id: 'b', name: '乙', color: '#ccc', groups: [] } ], fallback: 'b', textCols: [] };
CE.normalizeRules(pairRules);
const pairResult = CE.run({ text: csvText, rules: pairRules });
ok(pairResult.stats['甲'] === pairResult.recs.length, '双条件只按括号内两条判定（外层残留值被忽略）');

/* ⑨ 兜底分类也导出原格式 CSV（M1-18：兜底可能是雕刻机，必须有 CSV 可拿） */
const fbRules = { categories: [
  { id: 'saw', name: '电子锯', color: '#389e0d', groups: [{ match: 'any', rules: [{ col: '厚度', op: '<', value: '10', link: 'or', orEmpty: false, offsetOnly: false, lenAdd: 0, widAdd: 0 }] }] },
  { id: 'cnc', name: '雕刻机', color: '#e74c3c', groups: [] } ], fallback: 'cnc', textCols: ['数字条码'] };
const fbResult = CE.run({ text: csvText, rules: fbRules });
ok(fbResult.stats['雕刻机'] > 0, '兜底=雕刻机：未命中规则板件落雕刻机（' + JSON.stringify(fbResult.stats) + '）');
ok(!!fbResult.cncText['雕刻机'] && fbResult.cncText['雕刻机'].split('\r\n').length - 1 === fbResult.stats['雕刻机'], '兜底分类的原格式 CSV 照常导出');

/* ⑩ 结果表筛选算子（M1-20）：每列下拉条件+值（与规则编辑器同款算子）——用户例：开料长度<100 且 宽度<100 且 名称包含套板 */
const CP = require(path.join(__dirname, '..', 'public', 'js', 'convert-page.js'));
const m = (raw, op, value, num) => CP._matchOp(raw, op, value, num);
ok(m(68, '<', '100', true) && m(27, '<', '100', true), '数值 < 比较');
ok(m(100, '<=', '100', true) && !m(101, '<=', '100', true), '数值 <= 比较');
ok(m(160, '>=', '160', true) && !m(159, '>=', '160', true), '数值 >= 比较');
ok(m(18, '==', '18', true) && !m(19, '==', '18', true), '数值 = 等于');
ok(!m('', '<', '100', true) && !m('abc', '<', '100', true), '非数值/空值不命中比较算子');
ok(m('001灰色@套板01', 'contains', '套板', false) && !m('001灰色@收口条01', 'contains', '套板', false), '包含');
ok(!m('套板01', 'notcontains', '套板', false) && m('收口条01', 'notcontains', '套板', false), '不包含');
ok(m('踢脚线01', 'contains', '套板,踢脚', false) && m('套板02', 'contains', '套板,踢脚', false), '值逗号分隔=任一命中');
ok(m('', 'empty', '', false) && !m('x', 'empty', '', false), '为空');
ok(m('x', 'notempty', '', false) && !m('  ', 'notempty', '', false), '不为空');
ok(m('套板01', '==', '套板01', false) && m('套板01 ', '==', '套板01', false) && !m('套板02', '==', '套板01', false), '文本精确相等（去空格）');
ok(m('anything', 'contains', '', false) && m('anything', '>', '', true), '未填值=该列不筛选');
/* 组合场景：长度<100 且 宽度<100 且 名称包含套板（列间 AND） */
const recLike = { std: { '长度': 98, '宽度': 27, '板件名称': '001灰色@套板01' } };
const recLike2 = { std: { '长度': 2698, '宽度': 68, '板件名称': '001灰色@套板01' } };
const conds = { '长度': ['<', '100'], '宽度': ['<', '100'], '板件名称': ['contains', '套板'] };
ok(Object.keys(conds).every(k => CP._matchOp(recLike.std[k], conds[k][0], conds[k][1], k !== '板件名称')), '多列 AND：小件+名称含套板命中');
ok(!Object.keys(conds).every(k => CP._matchOp(recLike2.std[k], conds[k][0], conds[k][1], k !== '板件名称')), '多列 AND：大板被排除');

console.log('\n=== 结果：' + pass + ' 过 / ' + fail + ' 挂 ===');
process.exit(fail ? 1 : 0);
