/**
 * test_m54_verify.js — M1-53 数据完整性校验器（verify.js）回归
 * 运行：node test/test_m54_verify.js
 */
'use strict';
const path = require('path');
const { Integrity } = require(path.join(__dirname, '..', 'public/js/lib/verify.js'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log('  ✓ ' + msg); } else { fail++; console.log('  ✗ ' + msg); } }

const CK = [
  ['数字条码', '板件名称', '开料去向'],
  ['9001', '门板01', '电子锯'],
  ['9002', '门板02', '电子锯'],
  ['9003', '抽面01', '雕刻机'],
];

console.log('=== 1. 守恒全过场景 ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', route: '电子锯', sheets: [{ label: '第1张', parts: [
      { pid: 'p1_9001', name: '门板01' }, { pid: 'p2_9002', name: '门板02' }] }] },
    { key: '18mm|混油|雕刻机', route: '雕刻机', sheets: [{ label: '第1张', parts: [
      { pid: 'p3_9003', name: '抽面01' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  ok(r.ok && r.summary.errN === 0, '守恒场景零错误');
  ok(r.summary.sheetPartN === 3 && r.summary.checklistN === 3, '3 件落位 / 3 行清单');
}

console.log('=== 2. 条码重复落位（同一件在两张板） ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [{ pid: 'p1_9001', name: '门板01' }] }] },
    { key: '18mm|混油|雕刻机', sheets: [{ label: '第1张', parts: [{ pid: 'p4_9001', name: '门板01副本' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  const dup = r.issues.find(i => i.what.indexOf('条码重复') >= 0);
  ok(!!dup, '检出条码重复落位');
  ok(dup && dup.detail.indexOf('9001') >= 0, '明细含条码与两处位置');
}

console.log('=== 3. 幽灵件（板上条码清单里没有） ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [
      { pid: 'p1_9001', name: '门板01' }, { pid: 'p9_9999', name: '来路不明件' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  const ghost = r.issues.find(i => i.what.indexOf('幽灵件') >= 0);
  ok(!!ghost && ghost.detail.indexOf('9999') >= 0, '检出幽灵件 9999（清单无此条码）');
}

console.log('=== 4. 清单行丢失（清单有、系统任何位置都没有） ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [{ pid: 'p1_9001', name: '门板01' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  const lost = r.issues.find(i => i.what.indexOf('丢失') >= 0);
  ok(!!lost && lost.detail.indexOf('9002') >= 0 && lost.detail.indexOf('9003') >= 0, '检出 9002/9003 两行丢失');
}

console.log('=== 5. 去向不一致（改判未回写 → 警告级） ===');
{
  const st = { groups: [
    /* 清单里 9001 是「电子锯」，实际排到雕刻机组（局部清单只含 9001，排除丢失干扰） */
    { key: '18mm|混油|雕刻机', sheets: [{ label: '第1张', parts: [{ pid: 'p1_9001', name: '门板01' }] }] },
  ] };
  const ck5 = [['数字条码', '板件名称', '开料去向'], ['9001', '门板01', '电子锯']];
  const r = Integrity.checkProject(st, ck5);
  const warn = r.issues.find(i => i.what.indexOf('去向') >= 0 && i.sev === 'warn');
  ok(!!warn && r.summary.errN === 0, '去向不一致=警告级（不是硬错误）');
  ok(warn && warn.detail.indexOf('清单=电子锯') >= 0 && warn.detail.indexOf('实际=雕刻机') >= 0, '明细给出两侧去向');
}

console.log('=== 6. 板件双重落位（既在板上又在未排清单） ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [{ pid: 'p1_9001', name: '门板01' }] }],
      unplaced: [{ item: { pid: 'p1_9001', name: '门板01' }, reason: '重复' }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  ok(r.issues.some(i => i.what.indexOf('双重落位') >= 0), '检出双重落位');
}

console.log('=== 7. 无条码件（清单对不上号） ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [{ pid: 'p1_', name: '无条码件' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  ok(r.issues.some(i => i.what.indexOf('无条码') >= 0), '检出板上无条码件');
}

/* ===== M1-53d：UMD 浏览器分支挂载名（页面裸引用 Integrity 的真实路径——2026-12-24
   「点数据校验无反应」事故根因：UMD 挂的是 IntegrityLib.Integrity，页面引用裸 Integrity
   → ReferenceError → async handler 静默死亡。测试基建当时手动 global.Integrity 掩盖了此路径） ===== */
console.log('=== 6. UMD 浏览器分支挂载名 ===');
{
  const fs2 = require('fs'), path2 = require('path');
  const src = fs2.readFileSync(path2.join(__dirname, '..', 'public', 'js', 'lib', 'verify.js'), 'utf8');
  const fakeWin = {};
  new Function('window', 'module', src)(fakeWin, undefined);   // 模拟浏览器：无 module
  ok(typeof fakeWin.Integrity === 'object' && typeof fakeWin.Integrity.checkProject === 'function',
    '浏览器分支挂载 window.Integrity.checkProject（页面裸引用不再 ReferenceError——「点校验无反应」根因回归锁）');
  ok(typeof fakeWin.Integrity.parseChecklist === 'function', '浏览器分支 parseChecklist 同样可用');
}

/* ===== M1-53d：issues 带 bc 字段（下载问题清单按条码抽原始行的依据） ===== */
console.log('=== 7. issues 带 bc 字段 ===');
{
  const st = { groups: [
    { key: '18mm|混油|电子锯', sheets: [{ label: '第1张', parts: [{ pid: 'p1_9001', name: '门板01' }] }] },
    { key: '18mm|混油|电子锯', sheets: [{ label: '第2张', parts: [{ pid: 'p2_9001', name: '门板01副本' }] }] },
  ] };
  const r = Integrity.checkProject(st, CK);
  const dup = r.issues.find(i => i.what.indexOf('条码重复落位') >= 0);
  ok(!!dup && dup.bc === '9001', '条码重复落位 issue 带 bc=9001');
}

console.log('\n==== 结果: ' + pass + ' 通过, ' + fail + ' 失败 ====');