
"use strict";
/* ---------- 工具 ---------- */
const $ = s => document.querySelector(s);
let toastTimer;
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'),2600); }
function esc(s){ return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

/* ---------- 常量 ---------- */
const OPS = [
  {v:'>=', label:'≥ 大于等于'}, {v:'>', label:'＞ 大于'},
  {v:'<=', label:'≤ 小于等于'}, {v:'<', label:'＜ 小于'},
  {v:'==', label:'＝ 等于'},
  {v:'contains', label:'包含'}, {v:'notcontains', label:'不包含'},
  {v:'empty', label:'空值'}, {v:'notempty', label:'非空值'},
];
const SIZE_OPS = ['empty','notempty']; // 这两个操作符不需要填"值"
const ANY_COL = '__any__';
const LS_KEY = 'kailiao_convert_rules_v1';

const CAT_COLORS = ['#e67e22','#e74c3c','#16a34a','#2563eb','#7c3aed','#0d9488','#be185d','#b45309'];
let colorCursor = 0;
function nextColor(){ return CAT_COLORS[colorCursor++ % CAT_COLORS.length]; }

function defaultRules(){
  colorCursor = 0;
  return {
    categories: [
      { id:'yixing', name:'异形', color:nextColor(), groups:[
        { match:'any', rules:[
          {col:ANY_COL, op:'contains', value:'圆弧', lenAdd:0, widAdd:0},
          {col:ANY_COL, op:'contains', value:'外协', lenAdd:0, widAdd:0},
        ]},
      ]},
      { id:'feibiao', name:'非标尺寸', color:nextColor(), groups:[
        { match:'any', rules:[
          {col:'长度', op:'>=', value:'2790', lenAdd:0, widAdd:0},
          {col:'宽度', op:'>=', value:'1210', lenAdd:0, widAdd:0},
          {col:'厚度', op:'>',  value:'27',  lenAdd:10, widAdd:10},
        ]},
      ]},
      { id:'biaozhun', name:'标准尺寸', color:nextColor(), groups:[] },
    ],
    fallback: 'biaozhun',
    textCols: ['数字条码'],
  };
}

/* ---------- 状态 ---------- */
const state = {
  fileName:'', baseName:'', sheetNames:[], sheetName:'',
  headers:[], headerRowIndex:0,
  rows:[],                 // [{cells:[cleaned values]}]
  rules: null,             // {categories, fallback}
  auto: new Map(),         // rowIdx -> catId（自动判定）
  manual: new Map(),       // rowIdx -> catId（手动指定）
  dirty: false,            // 有文件已加载
  dirHandle: null,         // 拖入的 saw 文件夹句柄（导出写回目标）
};

/* ---------- 规则读取/保存 ---------- */
/* 规则归一化：
   ① 兼容旧版扁平规则（cat.rules + cat.match）→ 条件组模型；
   ② 兼容旧版组级 match（任一/全部）→ 逐条 link（第 2 条起与上一条的关系：or/and）；
      旧"任一条件"→ 全部 or；旧"全部条件"→ 全部 and；
   ③ 兼容空值/非空值操作符（无需 value） */
function normalizeRules(obj){
  if(!obj || !Array.isArray(obj.categories) || !obj.categories.length) throw new Error('不是有效的规则文件');
  obj.categories.forEach(c=>{
    if(!Array.isArray(c.groups)){
      c.groups = [{ match: c.match==='all' ? 'all' : 'any', rules: Array.isArray(c.rules) ? c.rules : [] }];
    }
    c.groups.forEach(g=>{
      const legacyMatch = g.match==='all' ? 'all' : 'any';
      g.rules = Array.isArray(g.rules) ? g.rules : [];
      g.rules.forEach((r,i)=>{
        if(i===0) r.link = 'or';                       // 第 1 条只是起始，无连接词
        else if(r.link!=='and' && r.link!=='or') r.link = legacyMatch==='all' ? 'and' : 'or';
        r.lenAdd = parseFloat(r.lenAdd)||0; r.widAdd = parseFloat(r.widAdd)||0;
        r.orEmpty = !!r.orEmpty;                       // 「或空值」：满足条件或该格为空都算命中
        r.offsetOnly = !!r.offsetOnly;                 // 「仅加分」：不参与分类，命中时只加 长+/宽+ 偏移
        // 双条件行：两个子条件用 inner（并且/或者）连接，整体作为一条参与组内组合
        if(r.pair){
          r.inner = r.inner==='or' ? 'or' : 'and';
          r.sub = [0,1].map(k=>{
            const s = (Array.isArray(r.sub) && r.sub[k]) || {};
            return { col:s.col||ANY_COL, op:s.op||'contains', value:s.value==null?'':s.value,
                     orEmpty:!!s.orEmpty, lenAdd:0, widAdd:0 };
          });
        }
      });
    });
    delete c.rules; delete c.match;
  });
  if(!Array.isArray(obj.textCols)) obj.textCols = ['数字条码'];
  if(!obj.fallback || !obj.categories.some(c=>c.id===obj.fallback)) obj.fallback = obj.categories[obj.categories.length-1].id;
  return obj;
}
function loadRules(){
  try{
    const raw = localStorage.getItem(LS_KEY);
    if(raw){
      const obj = JSON.parse(raw);
      if(obj && Array.isArray(obj.categories) && obj.categories.length) return normalizeRules(obj);
    }
  }catch(e){}
  return normalizeRules(defaultRules());
}
state.rules = loadRules();

/* ---------- 文件解析 ---------- */
$('#dropzone').addEventListener('click', ()=>$('#fileInput').click());
$('#dropzone').addEventListener('dragover', e=>{e.preventDefault();$('#dropzone').classList.add('drag');});
$('#dropzone').addEventListener('dragleave', ()=>$('#dropzone').classList.remove('drag'));
$('#dropzone').addEventListener('drop', e=>{
  e.preventDefault(); $('#dropzone').classList.remove('drag');
  handleDropped(e.dataTransfer.items, e.dataTransfer.files);
});
$('#fileInput').addEventListener('change', e=>{ if(e.target.files.length) handleFile(e.target.files[0]); e.target.value=''; });

function handleFile(file){
  const reader = new FileReader();
  reader.onload = ev => parseBuffer(ev.target.result, file.name);
  reader.readAsArrayBuffer(file);
}

/* 拖放入口：优先识别拖入的「文件夹」（可写回），其次识别拖入的单个文件 */
async function handleDropped(items, files){
  let dirH = null, fileH = null;
  const list = Array.from(items||[]);
  if(list.length && typeof list[0].getAsFileSystemHandle === 'function'){
    const hs = [];
    for(const it of list){
      try{ const h = await it.getAsFileSystemHandle(); if(h) hs.push(h); }catch(e){}
    }
    dirH = hs.find(h=>h.kind==='directory') || null;
    fileH = hs.find(h=>h.kind==='file') || null;
  }
  if(dirH){
    state.dirHandle = dirH;
    // 在拖入的文件夹里自动找开料清单
    const candidates = [];
    try{
      for await (const [name, h] of dirH.entries()){
        if(h.kind==='file' && /\.(xlsx|xls|csv)$/i.test(name)) candidates.push(name);
      }
    }catch(e){}
    if(!candidates.length){
      renderFileInfo();
      toast(`已锁定文件夹「${dirH.name}」，但里面没找到 开料清单(.xls/.xlsx/.csv)，请手动选择文件`);
      return;
    }
    const pick = candidates.find(n=>/^开料清单/i.test(n)) || candidates[0];
    try{
      const fh = await dirH.getFileHandle(pick);
      const file = await fh.getFile();
      const buf = await file.arrayBuffer();
      renderFileInfo();
      parseBuffer(buf, file.name);
    }catch(err){
      console.error(err);
      toast('读取文件夹内文件失败：' + err.message);
    }
    return;
  }
  try{
    const f = fileH ? await fileH.getFile() : (files && files[0]);
    if(!f){ toast('未识别到文件（若拖的是文件夹，请改用较新的 Chrome/Edge）'); return; }
    const buf = await f.arrayBuffer();
    parseBuffer(buf, f.name);
  }catch(err){ toast('读取文件失败：' + err.message); }
}

function parseBuffer(buffer, name){
  try{
    const wb = XLSX.read(new Uint8Array(buffer), {type:'array', cellDates:false});
    const names = wb.SheetNames;
    if(!names.length){ toast('文件里没有工作表'); return; }
    if(names.length > 1){
      const pick = prompt('该文件包含多个工作表：\n' + names.map((n,i)=>`${i+1}. ${n}`).join('\n') + '\n\n请输入要处理的工作表序号（默认 1）：', '1');
      const idx = parseInt(pick,10);
      if(isNaN(idx) || idx<1 || idx>names.length){ toast('已取消'); return; }
      state.sheetName = names[idx-1];
    } else state.sheetName = names[0];
    state.fileName = name;
    state.baseName = name.replace(/\.(xlsx|xls|csv)$/i,'');
    state.sheetNames = names;
    parseSheet(wb.Sheets[state.sheetName]);
  }catch(err){
    console.error(err); toast('解析失败：' + err.message);
  }
}

function detectHeaderRow(aoa){
  const limit = Math.min(aoa.length, 10);
  for(let r=0;r<limit;r++){
    const row = aoa[r]||[];
    const texts = row.map(v=>String(v==null?'':v).replace(/[\t\s]/g,''));
    if(texts.includes('长度') && texts.includes('宽度')) return r;
  }
  for(let r=0;r<limit;r++){
    const cnt = (aoa[r]||[]).filter(v=>v!=null && String(v).trim()!=='').length;
    if(cnt>=3) return r;
  }
  return 0;
}

function parseSheet(ws){
  const aoa = XLSX.utils.sheet_to_json(ws, {header:1, raw:true, defval:''});
  if(!aoa.length){ toast('工作表为空'); return; }
  state.rawAoa = aoa;
  applyAoa(aoa);
  toast(`解析完成：${state.rows.length} 行数据，${state.headers.length} 列`);
}

function applyAoa(aoa){
  const hIdx = detectHeaderRow(aoa);
  const clean = $('#optClean').checked;
  state.headerRowIndex = hIdx;
  state.headers = (aoa[hIdx]||[]).map(v=>cleanVal(v,clean).toString());
  state.rows = [];
  for(let r=hIdx+1;r<aoa.length;r++){
    const raw = aoa[r]||[];
    // 整行全空则跳过
    if(raw.every(v=>v==null||String(v).trim()==='')) continue;
    const cells = state.headers.map((_,c)=> cleanVal(raw[c], clean));
    state.rows.push({cells});
  }
  state.dirty = true;
  reclassify();
  renderFileInfo();
  renderAll();
}

function cleanVal(v, clean){
  if(v==null) return '';
  if(typeof v==='number') return v;
  let s = String(v);
  if(clean){
    s = s.replace(/^[\t ]+|[\t ]+$/g,'');
    if(s!=='' && !isNaN(Number(s))) return Number(s);
  } else {
    if(s!=='' && !isNaN(Number(s))) { const n=Number(s); return n; }
  }
  return s;
}

/* ---------- 分类判定 ---------- */
function colIndexOf(name){
  if(name===ANY_COL) return ANY_COL;
  return state.headers.indexOf(name);
}
function testRule(rule, cells){
  // 双条件行：两个子条件按 inner（并且/或者）组合，整体算一条
  if(rule.pair){
    const res = rule.sub.map(s=>testRule(s, cells));
    return rule.inner==='and' ? (res[0] && res[1]) : (res[0] || res[1]);
  }
  const cIdx = colIndexOf(rule.col);
  const op = rule.op;
  // 「或空值」：勾选后，该格为空也算命中（仅对指定列生效；任意列无"该格"概念）
  if(rule.orEmpty && cIdx!==ANY_COL){
    const v0 = cells[cIdx];
    if(v0==null || String(v0).trim()==='') return true;
  }
  if(op==='empty' || op==='notempty'){
    if(cIdx===ANY_COL){
      // 任意列：至少有一格非空 → 非空值；整行全空 → 空值
      const anyFilled = cells.some(c=>c!=null && String(c).trim()!=='');
      return op==='notempty' ? anyFilled : !anyFilled;
    }
    const v = cells[cIdx];
    const isEmpty = (v==null || String(v).trim()==='');
    return op==='empty' ? isEmpty : !isEmpty;
  }
  if(op==='contains' || op==='notcontains'){
    const kw = String(rule.value||'').trim();
    if(!kw) return op==='notcontains';
    if(cIdx===ANY_COL){
      const hay = cells.map(c=>String(c)).join('\u0001');
      const hit = hay.includes(kw);
      return op==='contains' ? hit : !hit;
    }
    const hay = String(cells[cIdx]??'');
    const hit = hay.includes(kw);
    return op==='contains' ? hit : !hit;
  }
  // 数值比较
  const target = parseFloat(rule.value);
  if(isNaN(target)) return false;
  const get = cIdx===ANY_COL
    ? cells.map(c=>parseFloat(c)).find(n=>!isNaN(n))
    : parseFloat(cells[cIdx]);
  if(get===undefined || isNaN(get)) return false;
  switch(op){
    case '>=': return get>=target;
    case '>':  return get>target;
    case '<=': return get<=target;
    case '<':  return get<target;
    case '==': return get===target;
    default: return false;
  }
}
function matchCategory(cat, cells){
  if(!cat.groups || !cat.groups.length) return false; // 无条件组的分类只作为兜底
  // 只统计参与分类的规则（offsetOnly「仅加分」条件不参与分类，只算导出偏移）
  if(!cat.groups.some(g=>(g.rules||[]).some(r=>!r.offsetOnly))) return false;
  // 组与组之间是"且"：所有条件组都要满足；空条件组视为不限制
  // 组内：从第 2 条起按每条自带的 link（or/and）与前面结果从左到右依次结合
  return cat.groups.every(g=>{
    const eff = (g.rules||[]).filter(r=>!r.offsetOnly);
    if(!eff.length) return true;   // 整组都是「仅加分」条件 → 不限制
    let result = testRule(eff[0], cells);
    for(let i=1;i<eff.length;i++){
      const t = testRule(eff[i], cells);
      result = (eff[i].link==='and') ? (result && t) : (result || t);
    }
    return result;
  });
}
function autoClassify(cells){
  for(const cat of state.rules.categories){
    if(matchCategory(cat, cells)) return cat.id;
  }
  return state.rules.fallback;
}
function reclassify(){
  state.auto = new Map();
  state.rows.forEach((row,i)=> state.auto.set(i, autoClassify(row.cells)));
}
function rowCatId(i){
  return state.manual.get(i) ?? state.auto.get(i);
}
function catById(id){ return state.rules.categories.find(c=>c.id===id); }

/* 偏移量：某分类中命中规则的 行，导出时长/宽各加多少（多条命中取最大值） */
function ruleOffsets(cat, cells){
  if(!cat || !cat.groups) return {len:0, wid:0};
  let len=0, wid=0;
  cat.groups.forEach(g=>(g.rules||[]).forEach(r=>{
    if(testRule(r, cells)){
      len = Math.max(len, parseFloat(r.lenAdd)||0);
      wid = Math.max(wid, parseFloat(r.widAdd)||0);
    }
  }));
  return {len, wid};
}
function rowOffsets(i){
  return ruleOffsets(catById(rowCatId(i)), state.rows[i].cells);
}

/* ---------- 渲染：规则编辑 ---------- */
function renderRules(){
  const box = $('#catList');
  box.innerHTML = state.rules.categories.map((cat,ci)=>{
    const groups = cat.groups || [];
    const totalRules = groups.reduce((n,g)=>n+(g.rules?g.rules.length:0),0);
    const groupsHtml = groups.length ? groups.map((g,gi)=>{
      const linkSel = (r,ci,gi,ri)=> (ri===0
        ? '<span class="sep">如果</span>'
        : `<select data-act="link" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" title="与上一条条件（或上一组括号）的关系">
             <option value="or" ${r.link!=='and'?'selected':''}>或者</option>
             <option value="and" ${r.link==='and'?'selected':''}>并且</option>
           </select>`);
      const tailHtml = (r,ci,gi,ri)=>`
          <span class="sep" title="命中此条件的行，导出时「长度」列加上该数值">长+</span><input type="text" class="rule-len" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" value="${esc(r.lenAdd||0)}" placeholder="0" style="width:48px">
          <span class="sep" title="命中此条件的行，导出时「宽度」列加上该数值">宽+</span><input type="text" class="rule-wid" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" value="${esc(r.widAdd||0)}" placeholder="0" style="width:48px">
          <label class="oremp" title="勾选后：此条件不参与分类判定（不会把行分到本分类），只在命中时加上 长+/宽+ 的偏移">
            <input type="checkbox" class="rule-offsetonly" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" ${r.offsetOnly?'checked':''}>仅加分
          </label>
          <button class="ghost" data-act="delRule" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" title="删除条件">✕</button>`;
      const subHtml = (s,ci,gi,ri,si)=>`
        ${colSelect(s.col, ci, gi, ri, si)}
        ${opSelect(s.op, ci, gi, ri, si)}
        ${SIZE_OPS.includes(s.op) ? '' : `<input type="text" class="rule-value" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" data-si="${si}" value="${esc(s.value)}" placeholder="值" style="width:70px">`}
        ${orEmptyLabel(s, ci, gi, ri, si)}`;
      const rulesHtml = (g.rules||[]).map((r,ri)=>{
        if(r.pair){
          // 双条件行：两个子条件在括号内用 inner 连接，整体作为一条
          return `
        <div class="rule-row" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}">
          ${linkSel(r,ci,gi,ri)}
          <span class="pair-box" title="括号内两个条件先按中间的关系组合，整体再作为一条参与上面「或者/并且」的组合">
            ${subHtml(r.sub[0], ci, gi, ri, 0)}
            <select class="inner-sel" data-act="inner" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" title="括号内两个条件的关系">
              <option value="and" ${r.inner==='and'?'selected':''}>并且</option>
              <option value="or" ${r.inner!=='and'?'selected':''}>或者</option>
            </select>
            ${subHtml(r.sub[1], ci, gi, ri, 1)}
          </span>
          ${tailHtml(r,ci,gi,ri)}
        </div>`;
        }
        return `
        <div class="rule-row" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}">
          ${linkSel(r,ci,gi,ri)}
          ${colSelect(r.col, ci, gi, ri)}
          ${opSelect(r.op, ci, gi, ri)}
          ${SIZE_OPS.includes(r.op) ? '' : `<input type="text" class="rule-value" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}" value="${esc(r.value)}" placeholder="值" style="width:80px">`}
          ${orEmptyLabel(r, ci, gi, ri)}
          ${tailHtml(r,ci,gi,ri)}
        </div>`;
      }).join('');
      return `
      ${gi>0?'<div class="group-sep"><span>且</span></div>':''}
      <div class="rule-group">
        <div class="group-head">
          <span class="group-tag">条件组 ${gi+1}</span>
          <span class="sep" style="font-size:12px;color:var(--muted)">组内每条可选「或者 / 并且」，从左到右依次成立</span>
          <span style="flex:1"></span>
          <button data-act="addRule" data-ci="${ci}" data-gi="${gi}">＋条件</button>
          <button data-act="addPair" data-ci="${ci}" data-gi="${gi}" title="添加一行双条件：两个条件在括号内用「并且/或者」连接，整体作为一条参与组内组合，不影响组内其它条件">＋双条件</button>
          <button class="ghost" data-act="delGroup" data-ci="${ci}" data-gi="${gi}" title="删除条件组" ${groups.length<=1?'disabled':''}>🗑</button>
        </div>
        ${rulesHtml || '<div class="hint" style="margin-top:6px">空条件组 = 不限制</div>'}
      </div>`;
    }).join('') : '<div class="hint">无条件组 —— 仅作为兜底分类使用</div>';
    const bodyHtml = cat.folded
      ? `<div class="fold-hint">已折叠 · ${groups.length} 个条件组 / ${totalRules} 条条件（点左侧 ▸ 展开）</div>`
      : `<div>${groupsHtml}</div>`;
    return `
    <div class="cat-card" data-ci="${ci}">
      <div class="cat-head">
        <button class="ghost fold-btn" data-act="toggleFold" data-ci="${ci}" title="${cat.folded?'展开':'折叠'}">${cat.folded?'▸':'▾'}</button>
        <span class="cat-dot" style="background:${cat.color}"></span>
        <input class="cat-name" data-ci="${ci}" value="${esc(cat.name)}" title="分类名称">
        <span style="flex:1"></span>
        <button data-act="addGroup" data-ci="${ci}" title="添加一个条件组，组与组之间是'且'的关系">＋条件组</button>
        <button class="ghost" data-act="catUp" data-ci="${ci}" title="优先级上移" ${ci===0?'disabled':''}>↑</button>
        <button class="ghost" data-act="catDown" data-ci="${ci}" title="优先级下移" ${ci===state.rules.categories.length-1?'disabled':''}>↓</button>
        <button class="ghost" data-act="delCat" data-ci="${ci}" title="删除分类" ${state.rules.categories.length<=2?'disabled':''}>🗑</button>
      </div>
      ${bodyHtml}
    </div>`;
  }).join('');
  const anyOpen = state.rules.categories.some(c=>!c.folded);
  const foldAll = $('#btnFoldAll');
  if(foldAll) foldAll.textContent = anyOpen ? '⇕ 折叠全部' : '⇕ 展开全部';
  const rs = $('#rulesSummary');
  if(rs) rs.textContent = `（${state.rules.categories.length} 个分类 · 点标题可整体折叠）`;

  $('#fallbackRow').innerHTML = `
    <span>以上都不满足时，归入：</span>
    <select id="fallbackSel">${state.rules.categories.map(c=>`<option value="${c.id}" ${c.id===state.rules.fallback?'selected':''}>${esc(c.name)}</option>`).join('')}</select>`;
}
function colSelect(cur, ci, gi, ri, si){
  const sAttr = (si===undefined || si===null) ? '' : ` data-si="${si}"`;
  const opts = [`<option value="${ANY_COL}" ${cur===ANY_COL?'selected':''}>任意列</option>`]
    .concat(state.dirty ? state.headers.map(h=>`<option value="${esc(h)}" ${cur===h?'selected':''}>${esc(h)}</option>`) : []);
  return `<select data-act="col" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}"${sAttr}>${opts.join('')}</select>`;
}
function opSelect(cur, ci, gi, ri, si){
  const sAttr = (si===undefined || si===null) ? '' : ` data-si="${si}"`;
  return `<select data-act="op" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}"${sAttr}>${OPS.map(o=>`<option value="${o.v}" ${cur===o.v?'selected':''}>${o.label}</option>`).join('')}</select>`;
}
/* 「或空值」勾选框：仅指定列、且非空值/非空值操作符时有意义 */
function orEmptyLabel(r, ci, gi, ri, si){
  if(SIZE_OPS.includes(r.op) || r.col===ANY_COL) return '';
  const sAttr = (si===undefined || si===null) ? '' : ` data-si="${si}"`;
  return `<label class="oremp" title="勾选后：满足此条件 或 该格为空，都算命中">
            <input type="checkbox" class="rule-orempty" data-ci="${ci}" data-gi="${gi}" data-ri="${ri}"${sAttr} ${r.orEmpty?'checked':''}>或空值
          </label>`;
}

$('#catList').addEventListener('click', e=>{
  const btn = e.target.closest('button[data-act]');
  if(!btn) return;
  const ci = +btn.dataset.ci;
  const cats = state.rules.categories;
  switch(btn.dataset.act){
    case 'toggleFold': cats[ci].folded = !cats[ci].folded; renderRules(); return;
    case 'addRule': {
      const g = cats[ci].groups[+btn.dataset.gi];
      g.rules.push({col:ANY_COL, op:'contains', value:'', link:'or', orEmpty:false, offsetOnly:false, lenAdd:0, widAdd:0});
      cats[ci].folded = false; break;
    }
    case 'addPair': {
      const g = cats[ci].groups[+btn.dataset.gi];
      g.rules.push({pair:true, inner:'and', link:'or', offsetOnly:false, lenAdd:0, widAdd:0,
        sub:[{col:ANY_COL, op:'contains', value:'', orEmpty:false},
             {col:ANY_COL, op:'contains', value:'', orEmpty:false}]});
      cats[ci].folded = false; break;
    }
    case 'delRule': {
      const g = cats[ci].groups[+btn.dataset.gi];
      g.rules.splice(+btn.dataset.ri,1);
      // 组空了且还有其它组，顺手删掉空组
      if(!g.rules.length && cats[ci].groups.length>1) cats[ci].groups.splice(cats[ci].groups.indexOf(g),1);
      break;
    }
    case 'addGroup': cats[ci].groups.push({match:'any', rules:[]}); cats[ci].folded = false; break;
    case 'delGroup': if(cats[ci].groups.length>1) cats[ci].groups.splice(+btn.dataset.gi,1); break;
    case 'catUp': [cats[ci-1],cats[ci]]=[cats[ci],cats[ci-1]]; break;
    case 'catDown': [cats[ci+1],cats[ci]]=[cats[ci],cats[ci+1]]; break;
    case 'delCat': {
      if(cats.length<=2) return;
      const removed = cats.splice(ci,1)[0];
      if(state.rules.fallback===removed.id) state.rules.fallback = cats[0].id;
      break;
    }
  }
  afterRuleChange();
});
$('#catList').addEventListener('change', e=>{
  const t = e.target;
  const ci = +t.dataset.ci, gi = +t.dataset.gi, ri = +t.dataset.ri;
  const cat = state.rules.categories[ci];
  if(!cat) return;
  const rule = cat.groups[gi] && cat.groups[gi].rules[ri];
  if(!rule) return;
  const si = (t.dataset.si !== undefined && t.dataset.si !== '') ? +t.dataset.si : null;
  const target = (si!==null && rule.pair) ? rule.sub[si] : rule;
  if(t.dataset.act==='link'){ rule.link = t.value; }
  else if(t.dataset.act==='inner'){ rule.inner = t.value; }
  else if(t.dataset.act==='col'){ target.col = t.value; }
  else if(t.dataset.act==='op'){ target.op = t.value; }
  else if(t.classList.contains('rule-orempty')){ target.orEmpty = t.checked; }
  else if(t.classList.contains('rule-offsetonly')){ rule.offsetOnly = t.checked; }
  else return;
  afterRuleChange();
});
$('#catList').addEventListener('input', e=>{
  const t = e.target;
  const ci = +t.dataset.ci, gi = +t.dataset.gi, ri = +t.dataset.ri;
  if(t.classList.contains('cat-name')){
    state.rules.categories[ci].name = t.value;
    renderFallbackOnly(); renderStats(); renderTableIfFile();
    return;
  }
  const rule = state.rules.categories[ci]?.groups[gi]?.rules[ri];
  if(!rule) return;
  const si = (t.dataset.si !== undefined && t.dataset.si !== '') ? +t.dataset.si : null;
  const target = (si!==null && rule.pair) ? rule.sub[si] : rule;
  if(t.classList.contains('rule-value')){ target.value = t.value; debounceApply(); }
  else if(t.classList.contains('rule-len')){ rule.lenAdd = parseFloat(t.value)||0; debounceApply(); }
  else if(t.classList.contains('rule-wid')){ rule.widAdd = parseFloat(t.value)||0; debounceApply(); }
});
function renderFallbackOnly(){
  const sel = $('#fallbackSel');
  if(sel){
    sel.innerHTML = state.rules.categories.map(c=>`<option value="${c.id}" ${c.id===state.rules.fallback?'selected':''}>${esc(c.name)}</option>`).join('');
  }
}
$('#fallbackRow').addEventListener('change', e=>{
  if(e.target.id==='fallbackSel'){ state.rules.fallback = e.target.value; afterRuleChange(); }
});
$('#btnAddCat').addEventListener('click', ()=>{
  state.rules.categories.push({ id:'cat_'+Date.now(), name:'新分类', color:nextColor(), groups:[{match:'any', rules:[]}] });
  afterRuleChange();
});
$('#btnFoldAll').addEventListener('click', ()=>{
  const anyOpen = state.rules.categories.some(c=>!c.folded);
  state.rules.categories.forEach(c=>{ c.folded = anyOpen; });
  renderRules();
  toast(anyOpen ? '已折叠全部分类' : '已展开全部分类');
});
$('#btnSaveDefault').addEventListener('click', ()=>{
  localStorage.setItem(LS_KEY, JSON.stringify(state.rules));
  toast('已保存为默认规则 ✓ 下次打开自动套用');
});
$('#btnResetDefault').addEventListener('click', ()=>{
  if(!confirm('恢复出厂默认规则？当前规则修改将被丢弃。')) return;
  state.rules = defaultRules();
  localStorage.removeItem(LS_KEY);
  afterRuleChange();
  toast('已恢复出厂默认规则');
});
$('#btnExportRules').addEventListener('click', ()=>{
  const blob = new Blob([JSON.stringify(state.rules, null, 2)], {type:'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '分类转换规则备份.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  toast('规则已导出为 JSON 文件，收好这个文件就能在别的电脑还原');
});
$('#btnImportRules').addEventListener('click', ()=>$('#rulesFile').click());
$('#rulesFile').addEventListener('change', e=>{
  const f = e.target.files[0]; e.target.value='';
  if(!f) return;
  const rd = new FileReader();
  rd.onload = ev=>{
    try{
      const obj = normalizeRules(JSON.parse(ev.target.result));
      state.rules = obj;
      afterRuleChange();
      toast('规则已导入 ✓ 记得点"保存为默认规则"存到这台电脑');
    }catch(err){ toast('导入失败：' + err.message); }
  };
  rd.readAsText(f, 'utf-8');
});
let applyTimer;
function debounceApply(){ clearTimeout(applyTimer); applyTimer=setTimeout(()=>{ reclassify(); renderStats(); renderTableIfFile(); },300); }
function afterRuleChange(){
  syncTextCols();
  renderRules();
  reclassify();
  renderStats();
  renderTableIfFile();
}

/* ---------- 渲染：统计/表格 ---------- */
function groupCounts(){
  const counts = new Map();
  state.rules.categories.forEach(c=>counts.set(c.id,0));
  let manualCount = 0;
  state.rows.forEach((_,i)=>{
    const id = rowCatId(i);
    if(!counts.has(id)) counts.set(id,0);
    counts.set(id, counts.get(id)+1);
    if(state.manual.has(i)) manualCount++;
  });
  return {counts, manualCount};
}
function renderStats(){
  const box = $('#stats');
  if(!state.dirty){ box.innerHTML = '<span class="hint">上传文件后这里会显示各分类的行数统计。</span>'; return; }
  const {counts, manualCount} = groupCounts();
  const total = state.rows.length;
  const sum = [...counts.values()].reduce((a,b)=>a+b,0);
  const ok = sum===total;
  box.innerHTML =
    `<span class="chip"><b>${total}</b>&nbsp;总行数</span>` +
    state.rules.categories.map(c=>`<span class="chip"><span class="dot" style="background:${c.color}"></span>${esc(c.name)}<b>${counts.get(c.id)||0}</b></span>`).join('') +
    (manualCount? `<span class="chip" style="border-color:#fcd34d">手动调整 <b>${manualCount}</b> 行</span>`:'') +
    `<span class="chip ${ok?'check-ok':'check-bad'}">${ok?'✓ 校验通过':'✕ 行数不平衡'} ${sum}/${total}</span>`;
  // 筛选下拉
  const fc = $('#filterCat');
  const cur = fc.value;
  fc.innerHTML = `<option value="">全部行</option>` + state.rules.categories.map(c=>`<option value="${c.id}" ${cur===c.id?'selected':''}>仅看：${esc(c.name)}</option>`).join('');
}
function renderTableIfFile(){ if(state.dirty) renderTable(); }
function renderTable(){
  const filter = $('#filterCat').value;
  const t = $('#dataTable');
  const li = state.headers.indexOf('长度'), wi = state.headers.indexOf('宽度');
  const headHtml = `<thead><tr><th style="min-width:150px">分类</th>` + state.headers.map(h=>`<th>${esc(h)}</th>`).join('') + `</tr></thead>`;
  let body = '';
  state.rows.forEach((row,i)=>{
    const id = rowCatId(i);
    if(filter && id!==filter) return;
    const cat = catById(id);
    const isManual = state.manual.has(i);
    const off = rowOffsets(i);
    body += `<tr class="${isManual?'manual':''}"><td>
      <select class="rowcat" data-row="${i}" style="border-color:${cat?cat.color:'#ccc'}">
        ${state.rules.categories.map(c=>`<option value="${c.id}" ${c.id===id?'selected':''}>${esc(c.name)}</option>`).join('')}
      </select>${isManual?'<span class="badge-manual">手动</span>':''}
    </td>${row.cells.map((c,cidx)=>{
      const isNum = typeof c==='number';
      let disp = c, tip = String(c), adj = false;
      if(cidx===li && off.len && isNum){ disp = c+off.len; tip = `原始 ${c} → 导出 ${c+off.len}（长度+${off.len}）`; adj = true; }
      else if(cidx===wi && off.wid && isNum){ disp = c+off.wid; tip = `原始 ${c} → 导出 ${c+off.wid}（宽度+${off.wid}）`; adj = true; }
      return `<td class="${isNum?'num':''} ${adj?'adj':''}" title="${esc(tip)}">${esc(disp)}</td>`;
    }).join('')}</tr>`;
  });
  t.innerHTML = headHtml + `<tbody>${body}</tbody>`;
}
$('#dataTable').addEventListener('change', e=>{
  if(e.target.classList.contains('rowcat')){
    const i = +e.target.dataset.row;
    state.manual.set(i, e.target.value);
    renderStats(); renderTable();
  }
});
$('#btnClearManual').addEventListener('click', ()=>{
  if(!state.manual.size){ toast('没有手动调整过的行'); return; }
  state.manual.clear();
  renderStats(); renderTableIfFile();
  toast('已清除全部手动调整');
});
$('#filterCat').addEventListener('change', renderTableIfFile);

/* ---------- 导出 ---------- */
$('#optClean').addEventListener('change', ()=>{
  if(state.dirty){
    toast('清洗选项已切换，正在按新设置重新解析…');
    // 重新用当前 workbook 解析：为简单起见，重新读取缓存的原数据
    if(state.rawAoa){
      applyAoa(state.rawAoa);
      renderFileInfo(); renderAll();
      toast('已按新清洗设置重新处理');
    }
  }
});
function syncTextCols(){
  const el = $('#textColsInput');
  if(document.activeElement !== el) el.value = (state.rules.textCols||[]).join('，');
}
$('#textColsInput').addEventListener('change', e=>{
  state.rules.textCols = e.target.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
  toast('文本列已更新；点"保存为默认规则"可长期生效');
});
$('#btnExportZip').addEventListener('click', ()=>doExport('zip'));
$('#btnExportDir').addEventListener('click', ()=>doExport('dir'));
$('#btnExportSrv').addEventListener('click', ()=>doExport('srv'));
if(window.__KAILIAO_SERVER__) $('#btnExportSrv').classList.remove('hidden');

/* 名称清洗：去掉「未填写@」和「_单开门01」；dedupe=true 时再去掉下划线分隔的重复段
   例：未填写@护墙板0201_未填写@护墙板0201_单开门01 → 护墙板0201_护墙板0201 → 护墙板0201
   注意：不同内容的段（如 柜门0401_左开）会原样保留 */
function cleanNameCell(v, dedupe){
  if(v==null || typeof v!=='string') return v;   // 数字/空值不处理
  let s = v;
  if(s==='') return v;
  s = s.split('未填写@').join('').split('_单开门01').join('');
  if(dedupe){
    const segs = s.split('_'), seen = new Set(), out = [];
    segs.forEach(seg=>{ if(!seen.has(seg)){ seen.add(seg); out.push(seg); } });
    s = out.join('_');
  }
  return s;
}

function doExport(mode){
  if(!state.dirty){ toast('请先上传文件'); return; }
  const {counts} = groupCounts();
  const total = state.rows.length;
  const sum = [...counts.values()].reduce((a,b)=>a+b,0);
  if(sum!==total){ toast(`导出中止：行数校验未通过（${sum}/${total}）`); return; }
  const groups = new Map();
  state.rows.forEach((row,i)=>{
    const id = rowCatId(i);
    if(!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(row);
  });
  const L = state.headers.indexOf('长度'), W = state.headers.indexOf('宽度');
  // 强制文本列：按表头名匹配
  const textIdx = (state.rules.textCols||[]).map(s=>String(s).trim()).filter(Boolean)
    .map(name=>state.headers.indexOf(name)).filter(i=>i>=0);
  // 名称清洗：单元柜名称 + 板件名称（按表头名匹配，即 A 列和 C 列）
  const nameClean = !!($('#optNameClean') && $('#optNameClean').checked);
  const cabIdx = state.headers.indexOf('单元柜名称'), partIdx = state.headers.indexOf('板件名称');
  const modIdx = state.headers.indexOf('模块名称'); // B 列：板件名称去重叠的参照列
  // 材质附加颜色：材质含「木皮」或「免漆」时，把「颜色」追加到材质后面
  const matColor = !!($('#optMatColor') && $('#optMatColor').checked);
  const matIdx = state.headers.indexOf('材质'), clrIdx = state.headers.indexOf('颜色');
  let adjusted = 0;
  const emptyCats = [], jobs = [];
  state.rules.categories.forEach(cat=>{
    const rows = groups.get(cat.id)||[];
    if(!rows.length){ emptyCats.push(cat.name); return; } // 空分类直接忽略，不导出
    const aoa = [state.headers.slice()].concat(rows.map(r=>{
      const off = ruleOffsets(cat, r.cells);
      const cells = r.cells.slice();
      if(L>=0 && off.len && typeof cells[L]==='number'){ cells[L] = cells[L] + off.len; adjusted++; }
      if(W>=0 && off.wid && typeof cells[W]==='number'){ cells[W] = cells[W] + off.wid; }
      // 文本列：转字符串写入（t:'s'），保留完整条码
      textIdx.forEach(c=>{ if(cells[c]!=='' && cells[c]!=null) cells[c] = String(cells[c]).trim(); });
      // 名称清洗：板件名称先去掉与「模块名称」重叠的前缀部分（C 以 B 开头时删掉 B 及紧随的 _）
      // 再去掉「未填写@」「_单开门01」，板件名去重复段
      if(nameClean){
        if(partIdx>=0 && modIdx>=0){
          const b = String(cells[modIdx]??'').trim(), c = String(cells[partIdx]??'').trim();
          if(b && c && c.startsWith(b)) cells[partIdx] = c.slice(b.length).replace(/^_+/, '');
        }
        if(cabIdx>=0)  cells[cabIdx]  = cleanNameCell(cells[cabIdx],  false);
        if(partIdx>=0) cells[partIdx] = cleanNameCell(cells[partIdx], true);
      }
      // 材质附加颜色：材质含木皮/免漆 且 颜色非空 → 颜色拼在材质后面
      if(matColor && matIdx>=0 && clrIdx>=0){
        const m = String(cells[matIdx]??'').trim();
        let c = String(cells[clrIdx]??'').trim();
        if(c && (m.includes('木皮') || m.includes('免漆'))){
          // 木皮材质：颜色形如「木皮N-M」（如 木皮2-1）→ 去掉木皮后面的编号N和"-"，只留"-"后的数字（→ 木皮1）
          if(m.includes('木皮')) c = c.replace(/^(木皮)\d+-(.+)$/, '$1$2');
          cells[matIdx] = m + c;
        }
      }
      return cells;
    }));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = state.headers.map((_,c)=>{
      const dispLen = v => String(v??'').replace(/[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/g,'__').length;
      let w = dispLen(state.headers[c]);
      rows.forEach(r=>{ const l = dispLen(r.cells[c]); if(l>w) w=l; });
      return {wch: Math.min(Math.max(w+2, 8), 40)};
    });
    jobs.push({fname:`${state.baseName}_${cat.name}.xlsx`, ws, aoa, catName:cat.name, catId:cat.id, n:rows.length});
  });
  // ---------- 回读校验：逐格比对，通过才允许保存 ----------
  const dispLen = v => String(v??'').trim();
  for(const job of jobs){
    if(job.skipVerify) continue;
    const wb = wb0(job.ws);
    job.bin = XLSX.write(wb, {type:'array', bookType:'xlsx'});
    const back = XLSX.utils.sheet_to_json(XLSX.read(job.bin, {type:'array'}).Sheets['Sheet1'], {header:1, raw:true, defval:''});
    if(back.length !== job.aoa.length){
      alert(`【${job.catName}】校验失败：文件读回 ${back.length-1} 行，应为 ${job.aoa.length-1} 行。导出已中止，请检查数据。`);
      return;
    }
    for(let r=0;r<job.aoa.length;r++){
      for(let c=0;c<state.headers.length;c++){
        const exp = dispLen(job.aoa[r][c]), got = dispLen(back[r]&&back[r][c]);
        if(exp !== got){
          alert(`【${job.catName}】校验失败：第 ${r} 行第 "${state.headers[c]}" 列\n应为 "${exp}"，实际 "${got}"。\n导出已中止，请检查数据。`);
          return;
        }
      }
    }
    // 文本列类型复核：读回必须是字符串
    for(const c of textIdx){
      for(let r=1;r<job.aoa.length;r++){
        const v = back[r]&&back[r][c];
        if(job.aoa[r][c]!=='' && typeof v!=='string'){
          alert(`【${job.catName}】校验失败：第 ${r} 行 "${state.headers[c]}" 列未按文本写入（读回类型 ${typeof v}）。导出已中止。`);
          return;
        }
      }
    }
  }
  // ---------- 生成校验汇总报告 ----------
  let warnMsg = '';
  if($('#optReport').checked){
    try{
      const warn = buildVerifyReport(jobs, {total, adjusted, textIdx, emptyCats});
      if(warn) warnMsg = ' ⚠ ' + warn;
    }catch(err){ console.error(err); toast('校验报告生成失败：' + err.message); }
  }
  // ---------- 全部通过，一次性保存 ----------
  if(mode==='srv'){ serverSave(jobs, {total, adjusted, textIdx, emptyCats, warnMsg}); return; }
  saveAll(jobs, {total, adjusted, textIdx, emptyCats, warnMsg}, mode);
}

/* 车间模式：通过本机服务（kailiao_server.ps1）直接写盘，任何浏览器可用 */
function bytesToBase64(buf){
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  const CH = 0x8000;
  for(let i=0;i<u8.length;i+=CH) s += String.fromCharCode.apply(null, u8.subarray(i, i+CH));
  return btoa(s);
}
async function serverSave(jobs, info){
  try{
    const payload = { files: jobs.map(j=>({name:j.fname, data:bytesToBase64(j.bin)})) };
    const resp = await fetch('/save', {
      method:'POST',
      headers:{'Content-Type':'application/json', 'X-Kailiao-Token': window.__KAILIAO_SERVER__.token},
      body: JSON.stringify(payload)
    });
    const r = await resp.json();
    if(r.ok){
      toast(`已导出 ${jobs.length} 个文件（含校验报告）到「${r.path}」，共 ${info.total} 行全部通过逐格校验 ✓`
        + (info.adjusted? `（${info.adjusted} 行长/宽已按规则加偏移）`:'')
        + (info.emptyCats.length? `。空分类已忽略：${info.emptyCats.join('、')}`:'')
        + (info.warnMsg||''));
    } else {
      toast('导出未完成：' + (r.error||'未知错误'));
    }
  }catch(err){
    toast('本机服务未响应：' + err.message + '（请确认已双击启动「开料清单转换服务.bat」）');
  }
}

/* 校验汇总报告：3 个工作表 —— 校验汇总 / 分配明细 / 异常与提醒 */
function buildVerifyReport(jobs, info){
  const {total, adjusted, textIdx, emptyCats} = info;
  const li = state.headers.indexOf('长度'), wi = state.headers.indexOf('宽度'), ti = state.headers.indexOf('厚度');
  const ni = state.headers.indexOf('数量'), pi = state.headers.indexOf('板件名称');
  const codeIdx = state.headers.indexOf('数字条码')>=0 ? state.headers.indexOf('数字条码') : state.headers.indexOf('条形码');
  const {counts} = groupCounts();

  // 源数据内重复条码（进电子锯的重大隐患，提前暴露）
  const dups = [];
  if(codeIdx>=0){
    const cnt = new Map();
    state.rows.forEach((r,i)=>{
      const k = String(r.cells[codeIdx]).trim();
      if(k==='') return;
      if(!cnt.has(k)) cnt.set(k,[]);
      cnt.get(k).push(state.headerRowIndex + 2 + i);
    });
    cnt.forEach((xlsRows,k)=>{ if(xlsRows.length>1) dups.push({k, xlsRows}); });
  }
  // 长宽厚无法解析为数字的单元格
  const badSize = [];
  ['长度','宽度','厚度'].forEach(name=>{
    const idx = state.headers.indexOf(name);
    if(idx<0) return;
    state.rows.forEach((r,i)=>{
      if(isNaN(parseFloat(r.cells[idx]))) badSize.push({row: state.headerRowIndex + 2 + i, col:name, v:r.cells[idx]});
    });
  });
  // 每行归类明细（含偏移后的导出值），与源文件行号一一对应
  const catFile = new Map();
  state.rules.categories.forEach(cat=>{
    const job = jobs.find(j=>j.catId===cat.id);
    catFile.set(cat.id, job ? job.fname : '');
  });
  const detail = [['源文件行号','板件名称','条形码','导出长度','导出宽度','厚度','数量','归入分类','输出文件','长宽调整','手动指定']];
  state.rows.forEach((row,i)=>{
    const id = rowCatId(i);
    const cat = catById(id);
    const off = rowOffsets(i);
    const c = row.cells;
    const expL = (li>=0 && off.len && typeof c[li]==='number') ? c[li]+off.len : c[li];
    const expW = (wi>=0 && off.wid && typeof c[wi]==='number') ? c[wi]+off.wid : c[wi];
    detail.push([
      state.headerRowIndex + 2 + i,
      pi>=0? c[pi]:'', codeIdx>=0? c[codeIdx]:'', expL, expW,
      ti>=0? c[ti]:'', ni>=0? c[ni]:'',
      cat?cat.name:id,
      catFile.get(id) || '（空分类，未导出）',
      (off.len||off.wid)? `长+${off.len} 宽+${off.wid}` : '—',
      state.manual.has(i)? '是':'',
    ]);
  });
  // 校验汇总表
  const sum = [
    ['开料清单分类转换 · 导出校验汇总'],
    ['生成时间', new Date().toLocaleString('zh-CN')],
    ['源文件', `${state.fileName}（工作表：${state.sheetName}）`],
    ['源数据行数', total],
    ['导出文件数', jobs.length],
    ['忽略的空分类', emptyCats.length? emptyCats.join('、') : '无'],
    [],
    ['校验项','结果','说明'],
    ['① 行数守恒', '✓ 通过', `各分类文件行数之和 = 源数据行数 = ${total}，无遗漏`],
    ['② 逐格回读比对', '✓ 全部通过', '每个导出文件写入后重新读回，与源数据逐格比对一致'],
    ['③ 重复分配', '✓ 无', '每一行仅归入一个分类，不存在一行出现在多个文件'],
    ['④ 长宽偏移', adjusted? `${adjusted} 行已按规则偏移` : '未启用', '偏移后取值见"分配明细"表'],
    ['⑤ 强制文本列', textIdx.length? textIdx.map(i=>state.headers[i]).join('、') : '无', '按文本写入，条码不受科学计数法影响'],
    [],
    ['分类','行数',''],
    ...state.rules.categories.map(c=>[c.name, counts.get(c.id)||0, '']),
    [],
    ['警示项','数量','说明'],
    ['源数据内重复条码', dups.length? `${dups.length} 个`:'无 ✓', dups.length? '同一数字条码出现在多行——若不是真实重复板件，请回查源文件，明细见"异常与提醒"':''],
    ['尺寸非数值的行', badSize.length? `${badSize.length} 处`:'无 ✓', badSize.length? '长度/宽度/厚度存在解析不出数字的单元格，电子锯可能无法读取，明细见"异常与提醒"':''],
    ['手动调整的行', state.manual.size? `${state.manual.size} 行`:'无', '手动指定的行不受规则影响，请确认是有意为之'],
  ];
  // 异常与提醒表
  const ex = [['类型','位置','内容/说明']];
  dups.forEach(d=> ex.push(['重复条码', `源行 ${d.xlsRows.join(', ')}`, d.k]));
  badSize.forEach(b=> ex.push(['尺寸非数值', `源行 ${b.row} · ${b.col} 列`, String(b.v)]));
  if(!dups.length && !badSize.length) ex.push(['—','—','未发现异常']);

  const wb = XLSX.utils.book_new();
  const mk = arr => XLSX.utils.aoa_to_sheet(arr);
  XLSX.utils.book_append_sheet(wb, mk(sum), '校验汇总');
  XLSX.utils.book_append_sheet(wb, mk(detail), '分配明细');
  XLSX.utils.book_append_sheet(wb, mk(ex), '异常与提醒');
  jobs.push({fname:`${state.baseName}_导出校验报告.xlsx`, bin: XLSX.write(wb, {type:'array', bookType:'xlsx'}), skipVerify:true, catName:'校验报告'});
  const warns = [];
  if(dups.length) warns.push(`${dups.length} 个重复条码`);
  if(badSize.length) warns.push(`${badSize.length} 处尺寸异常`);
  return warns.join('、');
}

/* 一次性保存所有文件：mode='dir' 写回拖入的文件夹（点一次「允许」）；mode='zip' 打包下载 */
function saveAll(jobs, info, mode){
  const summary = where => toast(`已导出 ${jobs.length} 个文件（含校验报告）${where}，共 ${info.total} 行全部通过逐格校验 ✓`
    + (info.adjusted? `（${info.adjusted} 行长/宽已按规则加偏移）`:'')
    + (info.textIdx.length? `（文本列：${info.textIdx.map(i=>state.headers[i]).join('、')}）`:'')
    + (info.emptyCats.length? `。空分类已忽略：${info.emptyCats.join('、')}`:'')
    + (info.warnMsg||''));
  const anchorDownload = (blob, name)=>{
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  };
  const fallbackZip = ()=>{
    if(typeof JSZip === 'undefined'){ // 极旧浏览器兜底：逐个触发下载
      let d = 0;
      jobs.forEach(j=>{
        setTimeout(()=>{
          anchorDownload(new Blob([j.bin], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}), j.fname);
        }, d); d += 450;
      });
      summary('（逐个下载）');
      return;
    }
    const zip = new JSZip();
    jobs.forEach(j=> zip.file(j.fname, j.bin));
    zip.generateAsync({type:'blob'}).then(blob=>{
      anchorDownload(blob, `${state.baseName}_分类导出.zip`);
      summary('（已打包为 ZIP，解压后使用）');
    }).catch(err=>{ console.error(err); toast('打包失败：' + err.message); });
  };
  async function writeAll(dir){
    for(const j of jobs){
      const fh = await dir.getFileHandle(j.fname, {create:true});
      const w = await fh.createWritable();
      await w.write(j.bin); await w.close();
    }
    summary(`到文件夹「${dir.name}」`);
  }
  if(mode==='dir'){
    const dir = state.dirHandle;
    if(!dir || !window.showDirectoryPicker){
      toast('请先拖入 saw 文件夹（而不是只拖文件），导出才会写回原目录；本次先打包 ZIP');
      fallbackZip();
      return;
    }
    (async ()=>{
      let perm = 'denied';
      try{
        perm = await dir.queryPermission({mode:'readwrite'});
        if(perm==='prompt') perm = await dir.requestPermission({mode:'readwrite'});
      }catch(e){ perm = 'denied'; }
      if(perm!=='granted'){ toast('未获得文件夹写入权限，改为打包 ZIP'); fallbackZip(); return; }
      try{ await writeAll(dir); }
      catch(err){
        console.error(err);
        toast('写入文件夹失败（网络盘/旧系统不支持），改为打包 ZIP');
        fallbackZip();
      }
    })();
  } else fallbackZip();
}
function wb0(ws){ const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1'); return wb; }

/* ---------- 文件信息 ---------- */
function renderFileInfo(){
  const box = $('#fileInfo');
  box.classList.remove('hidden');
  const dirInfo = state.dirHandle ? `<span style="color:var(--ok)">📁 导出目标：${esc(state.dirHandle.name)} 文件夹（写回拖入位置）</span>` : '';
  box.innerHTML = `<span>📄 <b>${esc(state.fileName)}</b></span><span>工作表：<b>${esc(state.sheetName)}</b></span><span>数据 <b>${state.rows.length}</b> 行 × <b>${state.headers.length}</b> 列</span>${dirInfo}`;
}
function renderAll(){ renderRules(); renderStats(); renderTableIfFile(); $('#btnExportZip').disabled = false; $('#btnExportDir').disabled = false; $('#btnExportSrv').disabled = false; }

/* ---------- 大区块折叠（点卡片标题） ---------- */
function foldLSKey(){ return 'kailiao_fold_v1'; }
function loadFolds(){ try{ return JSON.parse(localStorage.getItem(foldLSKey()))||{}; }catch(e){ return {}; } }
function applyFolds(){
  const f = loadFolds();
  document.querySelectorAll('.card[id]').forEach(card=>{
    const collapsed = !!f[card.id];
    card.classList.toggle('collapsed', collapsed);
    const chev = card.querySelector('.chev');
    if(chev) chev.textContent = collapsed ? '▸' : '▾';
  });
}
function saveFolds(){
  const f = {};
  document.querySelectorAll('.card[id]').forEach(card=>{ if(card.classList.contains('collapsed')) f[card.id]=true; });
  localStorage.setItem(foldLSKey(), JSON.stringify(f));
}
document.querySelectorAll('.card[id] > h2').forEach(h=>{
  h.addEventListener('click', ()=>{
    const card = h.closest('.card');
    card.classList.toggle('collapsed');
    const chev = card.querySelector('.chev');
    if(chev) chev.textContent = card.classList.contains('collapsed') ? '▸' : '▾';
    saveFolds();
  });
});

/* ---------- 启动 ---------- */
syncTextCols();
applyFolds();
renderRules();
renderStats();
