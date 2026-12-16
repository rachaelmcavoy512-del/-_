// ===== normalizeRules（自V5原样移植） =====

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

// ===== detectHeaderRow（自V5原样移植） =====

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

// ===== parseSheet（自V5原样移植） =====

function parseSheet(ws){
  const aoa = XLSX.utils.sheet_to_json(ws, {header:1, raw:true, defval:''});
  if(!aoa.length){ toast('工作表为空'); return; }
  state.rawAoa = aoa;
  applyAoa(aoa);
  toast(`解析完成：${state.rows.length} 行数据，${state.headers.length} 列`);
}

// ===== testRule（自V5原样移植） =====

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

// ===== matchCategory（自V5原样移植） =====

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

// ===== autoClassify（自V5原样移植） =====

function autoClassify(cells){
  for(const cat of state.rules.categories){
    if(matchCategory(cat, cells)) return cat.id;
  }
  return state.rules.fallback;
}

// ===== reclassify（自V5原样移植） =====

function reclassify(){
  state.auto = new Map();
  state.rows.forEach((row,i)=> state.auto.set(i, autoClassify(row.cells)));
}

// ===== rowCatId（自V5原样移植） =====

function rowCatId(i){
  return state.manual.get(i) ?? state.auto.get(i);
}

// ===== ruleOffsets（自V5原样移植） =====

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

// ===== cleanNameCell（自V5原样移植） =====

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