/* ============================================================
 * test_m19_page.js — 清单转换页 jsdom 集成测试（M1-19/20）
 * 目标：抓"点了没反应"类 DOM 事件 bug（如全选框失灵），并验证
 *       首行筛选（下拉条件+值）→ 全选 → 批量改判 的完整交互链路。
 * 运行：node test_m19_page.js（需 npm i jsdom）
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const pass = [];
const fail = [];
function ok(cond, name) { (cond ? pass : fail).push(name); console.log((cond ? '  ✓ ' : '  ✗ ') + name); }

const ROOT = path.join(__dirname, '..');
const XLSX_PATH = path.join(ROOT, 'public', 'js', 'vendor', 'xlsx.full.min.js');
const CSV_PATH = 'C:/Users/change/Desktop/261207-209-26-12508宁波保利印江南42-605油漆.csv';   // 用户 2026-12-10 发的最新格式清单（旧样表文件已弃用，换文件只改此行）

async function main() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="main"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.HTMLElement = dom.window.HTMLElement;
  global.Event = dom.window.Event;

  global.XLSX = require(XLSX_PATH);
  const CE = require(path.join(ROOT, 'public', 'js', 'lib', 'convert-engine.js')).ConvertEngine;
  global.window.ConvertEngine = CE;
  global.window.XLSX = global.XLSX;
  (new Function('self', fs.readFileSync(path.join(ROOT, 'public', 'js', 'vendor', 'gbk.js'), 'utf8')))(dom.window);   // 载入 __gbkEncode（返回普通数组——正是 M1-23 要防的坑）

  /* fetch 桩：GET settings 返回默认规则；订单/附件接口记录调用（验证一键导入） */
  const apiCalls = [];
  global.fetch = async (p, init) => {
    if (p === '/api/convert/settings') return { ok: true, json: async () => ({ rules: null }) };
    if (p === '/api/orders') return { ok: true, json: async () => ({ orders: [{ id: 1, order_no: 'OTHER-1' }] }) };
    if (p === '/api/orders/import') { apiCalls.push(['import', String(init.body)]); return { ok: true, json: async () => ({ order: { id: 99, order_no: ORDER_NO } }) }; }
    if (String(p).indexOf('/files?') > 0) { apiCalls.push(['upload', String(p), init ? init.body : null]); return { ok: true, json: async () => ({}) }; }
    return { ok: true, json: async () => ({}) };
  };

  const CP = require(path.join(ROOT, 'public', 'js', 'convert-page.js'));

  const mainEl = document.getElementById('main');
  await CP.open(mainEl, { role: 'admin', username: 'admin' });

  /* 拖入真实 CSV */
  if (!fs.existsSync(CSV_PATH)) {
    console.log('（跳过：清单文件不在桌面 ' + CSV_PATH + ' —— 用户发最新清单后重跑）');
    console.log('\n=== 结果：0 过 / 0 挂（跳过） ===');
    process.exit(0);
  }
  const csvText = new TextDecoder('gbk').decode(fs.readFileSync(CSV_PATH));
  const base0 = CE.run({ text: csvText });   // 引擎先算基准：行数/订单号动态化（换最新清单文件不用改测试）
  const N = base0.recs.length;
  const ORDER_NO = String((base0.recs[0].std['订单号']) || '').trim();
  const file = new dom.window.File([csvText], '样表.csv', { type: 'text/csv' });
  const dropEv = new dom.window.Event('drop', { bubbles: true });
  dropEv.dataTransfer = { files: [file] };
  mainEl.dispatchEvent(dropEv);
  await new Promise(r => setTimeout(r, 50));   // handleFile 异步完成

  const rows = () => mainEl.querySelectorAll('#cv-tbody tr[data-ri]');
  ok(rows().length === N, '拖入 CSV 渲染 N 行（实际 ' + rows().length + '）');

  const setSelall = async checked => {
    const sel = document.getElementById('cv-selall');
    sel.checked = checked;
    sel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
  };
  const checkedN = () => mainEl.querySelectorAll('#cv-tbody input[type=checkbox]:checked').length;

  /* ★ 全选（首次渲染） */
  await setSelall(true);
  ok(checkedN() === N, '全选后 N 行全部勾选（实际 ' + checkedN() + '）');
  await setSelall(false);
  ok(checkedN() === 0, '取消全选生效');

  /* ★ 全选（拖动列位置重建表头后仍有效——M1-20 修复的 bug） */
  const targetTh = mainEl.querySelector('th[data-col="材质"]');
  const dragEv = new dom.window.Event('drop', { bubbles: true });
  dragEv.preventDefault = () => { };
  dragEv.dataTransfer = { setData() { }, getData: () => '厚度' };
  Object.defineProperty(dragEv, 'clientX', { value: 0 });
  targetTh.ondragstart({ dataTransfer: { setData() { } }, target: targetTh });   // 置 state._dragCol='厚度'
  targetTh.ondrop(dragEv);                                                        // 重建表头
  await new Promise(r => setTimeout(r, 20));
  ok(!!document.getElementById('cv-selall'), '重建表头后全选框存在');
  await setSelall(true);
  ok(checkedN() === N, '拖列重建表头后全选仍有效（实际 ' + checkedN() + '）');
  await setSelall(false);

  /* ★ M1-108 多条件筛选：材质 包含 木皮 且 开料长度 > 2000（引擎侧算基准） */
  mainEl.querySelector('#cv-morefilter').click();
  addCond(mainEl, '材质', 'contains', '木皮');
  addCond(mainEl, '长度', '>', '2000');
  await new Promise(r => setTimeout(r, 360));
  const base = CE.run({ text: csvText });   // 引擎独立算基准（同条件：开料长>2000 且 材质含混油）
  const expect = base.recs.filter(x => x.cutL > 2000 && String(x.std['材质']).includes('木皮')).length;
  ok(rows().length === expect, '筛选「开料长度>2000 且 材质包含混油」命中 ' + expect + ' 块（实际显示 ' + rows().length + '）');

  /* ★ 全选（筛选结果）→ 批量改判到电子锯 */
  await setSelall(true);
  const batchSel = mainEl.querySelector('#cv-batch-cat');
  const sawOpt = [...batchSel.options].find(o => o.textContent === '电子锯');
  batchSel.value = sawOpt.value;
  mainEl.querySelector('#cv-batch-go').click();
  await new Promise(r => setTimeout(r, 20));
  const alreadySaw = base.recs.filter(x => x.cutL > 2000 && String(x.std['材质']).includes('木皮') && x.catId === 'saw').length;
  const expectCnc = base.stats['电子锯'] + (expect - alreadySaw);   // 已在雕刻机的板改判不增数（setOverride 撤销改判）
  const statText = mainEl.querySelector('#cv-statline').textContent;
  const cncN = parseInt((statText.match(/电子锯 (\d+)/) || [])[1], 10);
  ok(cncN === expectCnc, '批改后电子锯 ' + expectCnc + ' 块（实际 ' + cncN + '，其中 ' + alreadySaw + ' 块原本就是电子锯不改）');
  ok(mainEl.querySelectorAll('#cv-tbody .tag.orange').length > 0, '手动标记显示');

  /* 重置筛选 → 恢复 180 行显示（改判保留） */
  mainEl.querySelector('#cv-filterbox [data-clear]').click();
  await new Promise(r => setTimeout(r, 20));
  ok(rows().length === N, '清掉筛选恢复 N 行');

  /* ★ 一键导入订单管理（M1-22）：创建订单 + 附件三件套 */
  dom.window.confirm = () => true;
  global.confirm = () => true;   // jsdom 里裸 confirm 未定义
  mainEl.querySelector('#cv-import-order').click();
  await new Promise(r => setTimeout(r, 50));
  const importCall = apiCalls.find(c => c[0] === 'import');
  ok(!!importCall && importCall[1].includes(ORDER_NO), '一键导入：创建订单「' + ORDER_NO + '」');
  const uploads = apiCalls.filter(c => c[0] === 'upload').map(c => c[1]);
  ok(uploads.some(u => u.includes('kind=checklist')), '附件：标准清单已挂（checklist）');
  ok(uploads.some(u => u.includes('kind=csv-src')), '附件：原 CSV 已挂（csv-src）');
  ok(uploads.some(u => u.includes('kind=cnc-csv')), '附件：雕刻机/电子锯原格式 CSV 已挂（cnc-csv）');
  ok(uploads.length === 4, '附件共 4 份 = checklist + csv-src + 电子锯 + 雕刻机（实际 ' + uploads.length + '）');
  /* ★ M1-23 回归：rawUpload body 必须是二进制字节（曾因 __gbkEncode 返回普通数组被 fetch 转成
     "176,229,…" 数字文本存库 → 下载的 CSV 用 Excel 打开报"数据长度超出工作表外"） */
  const cncUp = apiCalls.filter(c => c[0] === 'upload' && c[1].includes('cnc-csv'));
  ok(cncUp.length === 2 && cncUp.every(c => c[2] instanceof global.Uint8Array), 'cnc-csv 上传 body 是 Uint8Array（' + cncUp.map(c => c[2] && c[2].constructor.name).join('/') + '）');
  const gbkHead = cncUp.every(c => c[2][0] === 176 && c[2][1] === 229 && c[2][2] === 186 && c[2][3] === 197);
  ok(gbkHead, 'cnc-csv 内容 = GBK 字节（"板号"=176,229,186,197 开头），非数字文本');
  const srcUp = apiCalls.find(c => c[0] === 'upload' && c[1].includes('csv-src'));
  ok(!!srcUp && srcUp[2] instanceof global.Uint8Array && srcUp[2][0] === 176, 'csv-src 同样按 GBK 字节上传（与原文件编码一致）');

  /* ★ 材质/面积统计表（M1-23）：行=去向，列=免漆/混油/木皮/其它，格=块数+面积 */
  const matstat = mainEl.querySelector('#cv-matstat').textContent;
  ok(matstat.includes('合计') && matstat.includes('㎡'), '材质/面积统计表渲染（含合计与㎡）');
  const matG = (m) => CP._matGroup(m);
  ok(matG('免漆多层板') === '免漆' && matG('混油5-1多层板') === '混油' && matG('木皮1-1') === '木皮' && matG('实木颗粒板') === '其它', '材质归类规则：免漆/混油/木皮/其它');
  /* 面积基准：Σ 开料长×宽×数量 / 1e6，与统计表合计一致（±0.05 容差） */
  const areaBase = CE.run({ text: new TextDecoder('gbk').decode(fs.readFileSync(CSV_PATH)) }).recs
    .reduce((a, x) => a + x.cutL * x.cutW * (x.std['数量'] || 1), 0) / 1e6;
  const nums = [...matstat.matchAll(/([\d.]+) ㎡/g)];   // 文本流里最后一个㎡ = 合计行总计
  const totalShown = nums.length ? parseFloat(nums[nums.length - 1][1]) : NaN;
  ok(Math.abs(totalShown - areaBase) < 0.05, '合计面积 ' + totalShown + ' ㎡ ≈ 基准 ' + areaBase.toFixed(2) + ' ㎡');

  /* ★ 清除手动调整（M1-23）：批改过的板件恢复自动分流 */
  dom.window.confirm = () => true;
  const clrBtn = mainEl.querySelector('#cv-clrovr');
  ok(/清除手动调整\(/.test(clrBtn.textContent), '清除按钮显示手动数量（' + clrBtn.textContent.trim() + '）');
  clrBtn.click();
  await new Promise(r => setTimeout(r, 30));
  const autoCnc = parseInt((mainEl.querySelector('#cv-statline').textContent.match(/雕刻机 (\d+)/) || [])[1], 10);
  ok(autoCnc === base.stats['雕刻机'], '清除后回到自动分流（雕刻机 ' + autoCnc + ' = ' + base.stats['雕刻机'] + '）');

  /* ★ M1-108 表头🔎整体筛选：颜色列 → 弹窗列出各颜色数量 → 勾选单值=精确筛选 */
  const colorDistinct = new Set(base.recs.map(x => String(x.std['颜色']).trim()).filter(Boolean)).size;
  const colorBtn = mainEl.querySelector('#cv-thead button[data-cvfilter="颜色"]');
  ok(!!colorBtn, '颜色列表头旁有🔎整体筛选按钮');
  colorBtn.click();
  await new Promise(r => setTimeout(r, 20));
  const distOv = document.getElementById('cv-distov');
  ok(!!distOv && distOv.textContent.includes('共 ' + colorDistinct + ' 种'), '整体筛选弹窗：颜色共 ' + colorDistinct + ' 种');
  const firstRow = distOv.querySelector('.cv-dist-item');
  const firstVal = firstRow.getAttribute('data-dv');
  const expectN = base.recs.filter(x => (String(x.std['颜色']).trim() || '(空)') === firstVal).length;
  distOv.querySelector('#cv-dist-none').click();
  firstRow.querySelector('input[type=checkbox]').checked = true;
  distOv.querySelector('#cv-dist-ok').click();
  await new Promise(r => setTimeout(r, 30));
  ok(rows().length === expectN, '勾选颜色「' + firstVal + '」→ 精确筛选 ' + expectN + ' 块（实际 ' + rows().length + '）');

  console.log('\n=== 结果：' + pass.length + ' 过 / ' + fail.length + ' 挂 ===');
  process.exit(fail.length ? 1 : 0);
}

/* M1-108 新增一条多条件：点「添加条件」→ 选字段 → 选运算符 → 填值（每次 select change 会重建筛选条，按索引重取） */
function addCond(mainEl, colKey, op, value) {
  const box = mainEl.querySelector('#cv-filterbox');
  if (!box) throw new Error('找不到多条件筛选区');
  const add = box.querySelector('[data-cadd]');
  if (!add) throw new Error('找不到添加条件按钮');
  const idx = box.querySelectorAll('.pk-frow').length;
  add.click();
  const row = () => mainEl.querySelectorAll('#cv-filterbox .pk-frow')[idx];
  const fs = row().querySelector('select[data-ck="field"]');
  fs.value = colKey;
  fs.dispatchEvent(new Event('change', { bubbles: true }));
  const os = row().querySelector('select[data-ck="op"]');
  os.value = op;
  os.dispatchEvent(new Event('change', { bubbles: true }));
  const vi = row().querySelector('input[data-ck="val"]');
  if (!vi) throw new Error('该运算符不需要值：' + op);
  vi.value = value;
  vi.dispatchEvent(new Event('input', { bubbles: true }));
}

main().catch(e => { console.error('[异常]', e); process.exit(1); });
