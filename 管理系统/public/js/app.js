/* 工厂管理系统 前端（零依赖 vanilla JS，与排版工具同风格） */
'use strict';
(function () {
  const app = document.getElementById('app');
  let me = null;            // 当前登录用户 {id,username,role,modules,...}
  let page = { name: '', orderId: null };   /* M1-96：空=按角色落到各自首页，不再一律 orders */

  /* ---------------- API 封装 ---------------- */
  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.json != null) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    if (opts.raw != null) { init.headers['Content-Type'] = 'application/octet-stream'; init.body = opts.raw; }
    if (opts.headers) Object.assign(init.headers, opts.headers);
    let timer = null;
    if (opts.timeout) {
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ac) { init.signal = ac.signal; timer = setTimeout(() => ac.abort(), opts.timeout); }
    }
    let r;
    try { r = await fetch(path, init); }
    catch (e) {
      if (e && e.name === 'AbortError') throw new Error('请求超时（' + Math.round(opts.timeout / 1000) + ' 秒），请重试');
      throw e;
    } finally { if (timer) clearTimeout(timer); }
    let data = {};
    try { data = await r.json(); } catch (e) { }
    if (!r.ok) { const err = new Error(data.error || ('HTTP ' + r.status)); err.status = r.status; throw err; }
    return data;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toast(msg, bad) {
    let t = document.getElementById('fms-toast');
    if (!t) { t = document.createElement('div'); t.id = 'fms-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 3200);
  }
  function fmtTime(s) { return (s || '').replace('T', ' ').slice(0, 16); }
  /* M1-13 开料进度单元格（排版选单列表 + 订单详情共用）：cut_stats 由服务端保存排版项目时算好存库。
     M1-53 改造：摘要只显示「合计+两产线拆分」，点「明细」弹大字窗口（用户 2026-12-24：原平铺小字看不清） */
  /* M1-88 解析缓存：按订单对象 + 字段原始字符串缓存 JSON.parse 结果。
     同一次刷新内概览卡/下发看板/可下清单/表格会反复读同一订单的 cut_stats/area_stats/mat_ready/lock_trace，
     缓存后同一字符串只解析一次；源字符串变化（保存/重算/编辑）自动失效，零内存泄漏（WeakMap） */
  const _jsonCache = new WeakMap();
  function parseJsonCached(o, field) {
    if (!o || typeof o !== 'object' || !o[field]) return null;
    const src = o[field];
    let m = _jsonCache.get(o);
    if (!m) { m = {}; _jsonCache.set(o, m); }
    const hit = m[field];
    if (hit && hit.src === src) return hit.val;
    let val = null;
    try { val = JSON.parse(src); } catch (e) { }
    m[field] = { src: src, val: val };
    return val;
  }
  function parseCutStatsRaw(o) { return parseJsonCached(o, 'cut_stats'); }
  function parseCutStats(o) {
    const cs = parseCutStatsRaw(o);
    return cs && cs.total ? cs : null;
  }
  /* 产线拆分：routes 为服务端小计（新）；老数据无 routes 时回退到 groups 按 key 产线段聚合；
     雕刻机没有逐张勾选——已开=cnc_cut 整单标记（点「雕刻机完成」=全部已开） */
  function cutRoutes(cs, o) {
    const cncDone = !!(o && o.cnc_cut);
    let rs = null;
    if (Array.isArray(cs.routes) && cs.routes.length) {
      rs = cs.routes.map(r => Object.assign({}, r));
    } else {
      const map = {};
      (cs.groups || []).forEach(g => {
        const rt = String((g.key || '').split('|')[2] || '').trim() || '未指定';
        const it = map[rt] || (map[rt] = { route: rt, total: 0, cut: 0, areaCut: 0, areaTotal: 0 });
        it.total += g.total || 0; it.cut += g.cut || 0;
        it.areaCut += Number(g.areaCut) || 0; it.areaTotal += Number(g.areaTotal) || 0;
      });
      rs = Object.keys(map).map(k => map[k]);
    }
    rs.forEach(r => {
      if (String(r.route).includes('雕刻机')) {
        r.cut = cncDone ? r.total : 0;            /* 雕刻机整单粒度：完成=全部已开 */
        r.areaCut = cncDone ? (r.areaTotal || r.areaCut || 0) : 0;
        r.done = cncDone;
      } else r.done = r.total > 0 && r.cut >= r.total;
    });
    return rs;
  }
  function cutCell(o) {
    const cs = parseCutStats(o);
    if (!cs) return '<span class="hint">—</span>';
    const rs = cutRoutes(cs, o);
    const split = rs.filter(r => String(r.route).includes('电子锯')).map(r => r.route.includes('电子锯') ? r.cut + '/' + r.total : '').join('');
    const sawR = rs.find(r => String(r.route).includes('电子锯'));
    const cncR = rs.find(r => String(r.route).includes('雕刻机'));
    const brief = (sawR ? '🪚 锯 ' + sawR.cut + '/' + sawR.total : '') + (sawR && cncR ? '　' : '') + (cncR ? '🪛 雕 ' + (cncR.cut ? cncR.total : 0) + '/' + cncR.total : '');
    return '<b style="color:' + (cs.cut >= cs.total ? '#389e0d' : cs.cut > 0 ? '#d48806' : '#999') + '">已开 ' + cs.cut + '/' + cs.total + ' 张</b>' +
      '<div class="hint" style="font-size:12px;margin-top:3px;line-height:1.6">' + (brief || '剩 ' + (cs.total - cs.cut) + ' 张未开') +
      ' · <a class="lnk" data-act="cutdetail" style="font-size:12px;font-weight:bold">📋 明细</a></div>';
  }
  /* 排版选单页紧凑版：与列表版同摘要 */
  function cutCellCompact(o) {
    return cutCell(o);
  }
  /* M1-66 明细弹窗：按「材质/厚度 + 长 + 宽 + 纹路标识」分行，小板件开料面积 + 利用率；
     列顺序/宽度可拖拽并自动保存（本机），可按当前列顺序导出 Excel。 */
  const CD_COLS_KEY = 'fms_cutdetail_cols';
  const CD_COLS = [
    { k: 'mat', t: '材质｜厚度', w: 190 }, { k: 'L', t: '长', w: 80 }, { k: 'W', t: '宽', w: 80 },
    { k: 'grainMark', t: '纹路标识', w: 100 }, { k: 'grainTags', t: '对纹标识', w: 95 },
    { k: 'sheetTags', t: '对纹组', w: 85 }, { k: 'notes', t: '备注', w: 70 },
    { k: 'total', t: '共', w: 60 }, { k: 'cut', t: '已开', w: 60 },
    { k: 'partArea', t: '小板件总面积', w: 130 }, { k: 'util', t: '板材利用率', w: 110 },
  ];
  function cdLoadCols() {
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem(CD_COLS_KEY) || 'null'); } catch (e) { }
    const all = CD_COLS.map(c => c.k);
    if (!cfg || !Array.isArray(cfg.order)) cfg = { order: all.slice(), widths: {} };
    cfg.order = cfg.order.filter(k => all.includes(k));
    all.forEach(k => { if (!cfg.order.includes(k)) cfg.order.push(k); });
    if (!cfg.widths || typeof cfg.widths !== 'object') cfg.widths = {};
    CD_COLS.forEach(c => { if (!cfg.widths[c.k]) cfg.widths[c.k] = c.w; });
    return cfg;
  }
  function cdTitle(k) { const c = CD_COLS.find(x => x.k === k); return c ? c.t : k; }
  function cdVal(d, k, routeKey, done) {
    if (k === 'mat') return (d.thk ? d.thk + 'mm｜' : '') + (d.mat || '未指定');
    if (k === 'grainTags') return (d.grainTags || []).join('、');
    if (k === 'sheetTags') return (d.sheetTags || []).join('、');
    if (k === 'notes') return (d.notes || []).join('、');
    if (k === 'cut') return String(routeKey.includes('雕刻机') ? (done ? d.total : 0) : (d.cut || 0));
    if (k === 'partArea') return (Number(d.partArea || 0) / 1e6).toFixed(2) + ' ㎡';
    if (k === 'util') return d.boardArea > 0 ? (Number(d.partArea || 0) / d.boardArea * 100).toFixed(2) + '%' : '—';
    return d[k] == null ? '' : String(d[k]);
  }
  function cutDetailModal(o) {
    const cs = parseCutStats(o);
    if (!cs) { toast('该订单还没有排版数据'); return; }
    const details = Array.isArray(cs.details) ? cs.details : null;
    const rs = cutRoutes(cs, o);
    const done = !!o.cnc_cut;
    const cfg = cdLoadCols();
    const saveCfg = () => { try { localStorage.setItem(CD_COLS_KEY, JSON.stringify(cfg)); } catch (e) { } };
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:900px;max-width:95vw;max-height:88vh;overflow:auto">' +
      '<h3>📐 开料进度明细 — ' + esc(o.order_no || '') + '</h3>' +
      '<p class="hint" style="font-size:12px;margin:0 0 6px">按「材质/厚度 + 长 + 宽 + 纹路标识」分行；板件面积按开料尺寸计，利用率 = 小板件总面积 ÷ 大板总面积。表头可拖动换位置、右缘拖拽调宽（自动保存）。</p>' +
      '<div id="cd-body"></div>' +
      '<p style="font-size:15px;font-weight:bold;margin:12px 0 0">合计　已开 ' + cs.cut + ' / ' + cs.total + ' 张</p>' +
      '<div style="text-align:right;margin-top:14px">' +
      '<button class="btn primary" id="cd-export"' + (details ? '' : ' disabled') + '>⬇ 导出明细 Excel</button> ' +
      '<button class="btn" id="cutDetailClose">关闭</button></div></div>';
    document.body.appendChild(dlg);
    const body = dlg.querySelector('#cd-body');
    const renderBody = () => {
      if (!details) {
        body.innerHTML = '<p class="hint">该订单为旧版排版统计，暂无明细数据（重新保存排版项目后自动生成）。</p>';
        return;
      }
      const block = routeKey => {
        const rows = details.filter(d => String(d.route || '').includes(routeKey));
        const r = rs.find(x => String(x.route).includes(routeKey));
        if (!rows.length && !r) return '';
        const head = r ? '<div style="font-size:16px;font-weight:bold;margin:10px 0 6px;color:' +
          (r.cut >= r.total ? '#389e0d' : r.cut > 0 ? '#d48806' : '#666') + '">' +
          (routeKey.includes('电子锯') ? '🪚 电子锯' : '🪛 雕刻机') + '　共 ' + r.total + ' 张　·　已开 ' + r.cut + ' 张</div>' : '';
        const ths = cfg.order.map(k => '<th data-cdcol="' + k + '" draggable="true" style="width:' + cfg.widths[k] + 'px;text-align:' +
          (k === 'mat' ? 'left' : 'center') + ';position:relative;cursor:move">' + esc(cdTitle(k)) +
          '<div class="col-grip" data-cdgrip="' + k + '" title="拖动调整列宽（自动保存）"></div></th>').join('');
        const trs = rows.map(d => '<tr>' + cfg.order.map(k => {
          const v = cdVal(d, k, routeKey, done);
          let color = '';
          if (k === 'cut') { const n = Number(v); color = n >= d.total ? '#389e0d' : n > 0 ? '#d48806' : '#999'; }
          return '<td style="font-size:14px;text-align:' + (k === 'mat' ? 'left' : 'center') +
            (color ? ';font-weight:bold;color:' + color : '') + '">' + esc(v) + '</td>';
        }).join('') + '</tr>').join('');
        return head + '<div style="overflow-x:auto"><table class="tbl" style="table-layout:fixed;min-width:' +
          cfg.order.reduce((s, k) => s + cfg.widths[k], 0) + 'px"><thead><tr>' + ths + '</tr></thead><tbody>' + trs + '</tbody></table></div>';
      };
      body.innerHTML = block('电子锯') + block('雕刻机');
      /* 列宽拖拽 */
      body.querySelectorAll('[data-cdgrip]').forEach(grip => {
        grip.onmousedown = e => {
          e.preventDefault(); e.stopPropagation();
          const key = grip.getAttribute('data-cdgrip');
          const th = grip.closest('th');
          const startX = e.clientX, startW = th.offsetWidth;
          const move = ev => { const w = Math.max(48, startW + ev.clientX - startX); th.style.width = w + 'px'; cfg.widths[key] = w; };
          const up = () => {
            document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
            saveCfg(); toast('列宽已保存');
          };
          document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
        };
      });
      /* 表头拖动换位置 */
      let dragKey = null;
      body.querySelectorAll('th[data-cdcol]').forEach(th => {
        th.ondragstart = e => {
          dragKey = th.getAttribute('data-cdcol');
          if (e.dataTransfer) {
            try { e.dataTransfer.setData('text/plain', dragKey); } catch (er) { }
            e.dataTransfer.effectAllowed = 'move';
          }
        };
        th.ondragover = e => { if (dragKey && dragKey !== th.getAttribute('data-cdcol')) e.preventDefault(); };
        th.ondrop = e => {
          e.preventDefault();
          const to = th.getAttribute('data-cdcol');
          if (!dragKey || dragKey === to) return;
          const rect = th.getBoundingClientRect();
          const order = cfg.order.filter(k => k !== dragKey);
          let idx = order.indexOf(to);
          if (e.clientX >= rect.left + rect.width / 2) idx += 1;
          order.splice(idx, 0, dragKey);
          cfg.order = order; dragKey = null; saveCfg(); renderBody(); toast('列顺序已保存');
        };
        th.ondragend = () => { dragKey = null; };
      });
    };
    renderBody();
    dlg.querySelector('#cd-export').onclick = () => {
      if (!details || !window.XLSX) { toast('导出失败：缺少表格组件', 1); return; }
      const aoa = [['开料进度明细 — ' + (o.order_no || '')],
        ['按「材质/厚度 + 长 + 宽 + 纹路标识」分行；板件面积按开料尺寸计，利用率 = 小板件总面积 ÷ 大板总面积']];
      for (const rk of ['电子锯', '雕刻机']) {
        const rows = details.filter(d => String(d.route || '').includes(rk));
        if (!rows.length) continue;
        aoa.push([rk.includes('电子锯') ? '🪚 电子锯' : '🪛 雕刻机']);
        aoa.push(cfg.order.map(cdTitle));
        rows.forEach(d => aoa.push(cfg.order.map(k => cdVal(d, k, rk, done))));
      }
      aoa.push(['合计', '已开 ' + cs.cut + ' / ' + cs.total + ' 张']);
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = cfg.order.map(k => ({ wch: Math.max(8, Math.round(cfg.widths[k] / 8)) }));
      window.XLSX.utils.book_append_sheet(wb, ws, '明细');
      window.XLSX.writeFile(wb, '开料进度明细_' + String(o.order_no || '').replace(/[\\/:*?"<>|]/g, '_') + '.xlsx');
      toast('明细已导出');
    };
    dlg.querySelector('#cutDetailClose').onclick = () => dlg.remove();
    dlg.onclick = e => { if (e.target === dlg) dlg.remove(); };
  }

  /* ---------------- M1-24 材质×去向面积统计（方案A：导入时前端算好存 orders.area_stats，详情页可一键重算） ---------------- */
  function parseAreaStats(o) {
    const s = parseJsonCached(o, 'area_stats');
    if (s && s.total && typeof s.total.area === 'number') return s;
    return null;
  }
  /* 订单列表「总面积」单元格 */
  function areaCell(o) {
    const s = parseAreaStats(o);
    if (!s) return '<span class="hint">—</span>';
    return '<b>' + Number(s.total.area).toFixed(2) + ' ㎡</b><div class="hint" style="font-size:11px;margin-top:2px">' + s.total.n + ' 块</div>';
  }
  /* M1-61 产线/开料信息：area_stats=电子锯/雕刻机块数，cut_stats=已开大板（M1-53 按 routes 产线拆分），cnc_cut=雕刻机人工打勾 */
  function lineInfo(o) {
    const st = parseAreaStats(o);
    let saw = 0, cnc = 0;
    if (st && Array.isArray(st.routes)) {
      for (const r of st.routes) {
        const n = Number(r.n) || 0;
        if (String(r.route).includes('电子锯')) saw += n;
        else if (String(r.route).includes('雕刻机')) cnc += n;
      }
    }
    const cs = parseCutStats(o);
    const rs = cs ? cutRoutes(cs, o) : [];
    const sawR = rs.find(r => String(r.route).includes('电子锯'));
    const cncR = rs.find(r => String(r.route).includes('雕刻机'));
    return { saw, cnc, split: saw > 0 && cnc > 0,
      /* M1-53：电子锯名下只挂电子锯的张数；老数据（无产线小计）回退合计口径保持 M1-58 显示不变 */
      cut: sawR ? sawR.cut : (cs ? cs.cut : 0), total: sawR ? sawR.total : (cs ? cs.total : 0),
      sawArea: sawR ? (sawR.areaCut || 0) : 0, cncArea: cncR ? (cncR.done ? (cncR.areaTotal || 0) : 0) : 0,
      cncDone: !!(o && o.cnc_cut), sawDone: !!(o && o.saw_done) };
  }
  function lineCell(o) {
    const L = lineInfo(o);
    if (!L.saw && !L.cnc) return '<span class="hint">—</span>';
    const tag = L.split ? '<span class="tag blue">✂ 分线</span>'
      : (L.saw ? '<span class="tag">🪚 仅电子锯</span>' : '<span class="tag">🪛 仅雕刻机</span>');
    const sawTxt = L.saw ? '电子锯 ' + L.saw + ' 块' + (L.total ? ' · 已开 ' + L.cut + '/' + L.total + ' 张' + (L.sawArea > 0 ? ' · ' + Number(L.sawArea).toFixed(1) + ' ㎡' : '') : '') +
      ' · ' + (L.sawDone ? '<b style="color:#389e0d">✔已完成</b>' : '<span style="color:#d48806">☐未完成</span>') : '';
    const cncTxt = L.cnc ? '雕刻机 ' + L.cnc + ' 块 · ' + (L.cncDone ? '<b style="color:#389e0d">✔已开</b> · ' + Number(L.cncArea).toFixed(1) + ' ㎡' : '<span style="color:#d48806">☐未开</span>') : '';
    return tag + '<div class="hint" style="font-size:11px;line-height:1.5;margin-top:2px">' + [sawTxt, cncTxt].filter(Boolean).join('<br>') + '</div>';
  }
  /* 订单管理概览：电子锯/雕刻机分别已开与剩余、在手订单；口径与列表「产线/开料」列同源，零后端改动 */
  function odSawStat(o) {
    const L = lineInfo(o);
    const cs = parseCutStatsRaw(o);
    let total = 0, cut = 0, routeKnown = false;
    if (cs && Array.isArray(cs.groups)) {
      for (const g of cs.groups) {
        if (String(g.route || '').includes('电子锯')) { total += +g.total || 0; cut += +g.cut || 0; routeKnown = true; }
      }
    }
    /* 老格式排版数据（key 无产线段）整单兜底：保持列表/筛选旧口径；routeKnown=false 供概览区分「未分线」 */
    const fallback = !total && L.saw > 0 && cs;
    if (fallback) { total = +cs.total || 0; cut = +cs.cut || 0; }
    return { total: total, cut: cut, routeKnown: routeKnown, unsplit: !!(fallback && total > 0) };
  }
  function odSawPending(o) { const L = lineInfo(o); return L.saw > 0 && !L.sawDone && odSawStat(o).cut < odSawStat(o).total; }
  function odCncPending(o) { const L = lineInfo(o); return L.cnc > 0 && !L.cncDone; }
  /* 电子锯「已开完」判定：有排版数据（产线明确）且全部勾开，或整线完成标记 */
  function odSawDone(o) {
    const L = lineInfo(o), st = odSawStat(o);
    return L.saw > 0 && (L.sawDone || (st.routeKnown && st.total > 0 && st.cut >= st.total));
  }
  /* M1-73 材质大板到位判定（与服务端 matReadyOf 同规则）：默认混油有库存可直接开，木皮/免漆/其它外购等大板；
     orders.mat_ready 可逐材质覆盖（{"混油":{"ready":0,"at":""},"木皮":{"ready":1,"at":"2026-12-27"}}） */
  function odMatClass(m) { const s = String(m || ''); return s.includes('混油') ? '混油' : s.includes('木皮') ? '木皮' : s.includes('免漆') ? '免漆' : '其它'; }
  function odMatCfg(o, mat) {
    const ov = parseJsonCached(o, 'mat_ready') || {};
    const cfg = ov && ov[odMatClass(mat)];
    return cfg && typeof cfg === 'object' ? cfg : (cfg != null ? { ready: cfg } : {});
  }
  function odMatReady(o, mat) {
    const cfg = odMatCfg(o, mat);
    if (cfg.none === 1 || cfg.none === true) return false;   /* M1-91 标「无」不参与到位/等板统计 */
    if (cfg.ready === 0 || cfg.ready === 1) return !!cfg.ready;
    if (cfg.ready === false || cfg.ready === true) return cfg.ready;
    return odMatClass(mat) === '混油';
  }
  function odMatArrival(o, mat) { return odMatCfg(o, mat).at || ''; }
  /* M1-91 齐套维度：4 类板材 + 外协 + 五金；三态 到位(ready) / 未到(wait) / 无(none)。
     板材按订单实际清单数据自动判「无」，外协/五金默认「无」由人工标记，全部存 orders.mat_ready 零新列 */
  const OD_KIT_ITEMS = ['混油', '木皮', '免漆', '其它', '外协', '五金'];
  function odActualMats(o) {
    const set = {};
    const a = parseAreaStats(o);
    if (a && Array.isArray(a.routes)) for (const r of a.routes) {
      for (const mc in (r.mats || {})) if ((r.mats[mc] && r.mats[mc].n || 0) > 0) set[odMatClass(mc)] = 1;
    }
    const cs = parseCutStatsRaw(o);
    if (cs && Array.isArray(cs.matAreas)) for (const m of cs.matAreas) if ((+m.sheets || 0) > 0) set[odMatClass(m.mat)] = 1;
    else if (cs && Array.isArray(cs.details)) for (const d of cs.details) if ((+d.total || 0) > 0) set[odMatClass(d.mat)] = 1;
    return Object.keys(set);
  }
  function odMatState(o, mc) {
    const ov = parseJsonCached(o, 'mat_ready') || {};
    const cfg = ov[mc];
    if (cfg && typeof cfg === 'object') {
      if (cfg.none === 1 || cfg.none === true) return { st: 'none', at: '' };
      if (cfg.ready === 0 || cfg.ready === false) return { st: 'wait', at: cfg.at || '' };
      if (cfg.ready === 1 || cfg.ready === true) return { st: 'ready', at: cfg.at || '' };
    }
    if (mc === '外协' || mc === '五金') return { st: 'none', at: '' };
    if (odActualMats(o).indexOf(mc) < 0) return { st: 'none', at: '' };
    return { st: mc === '混油' ? 'ready' : 'wait', at: '' };
  }
  function odLackMats(o) { return OD_KIT_ITEMS.filter(mc => odMatState(o, mc).st === 'wait'); }
  function odMatNone(o, mc) {
    const ov = parseJsonCached(o, 'mat_ready') || {}, cfg = ov[mc];
    return !!(cfg && typeof cfg === 'object' && (cfg.none === 1 || cfg.none === true));
  }
  function odDelivered(o) { return !!(o && !['已导入', '排版中', '已取消'].includes(o.status)); }
  function odLockLog(o) {
    const a = o && o.lock_trace ? parseJsonCached(o, 'lock_trace') : [];
    return Array.isArray(a) ? a : [];
  }
  /* M1-109 上次确认定线时的手工改判块数（零新列，存 orders.lock_trace 的 route-manual 留痕） */
  function odManualN(o) {
    const log = odLockLog(o);
    for (let i = log.length - 1; i >= 0; i--) if (log[i] && log[i].act === 'route-manual') return Math.max(0, parseInt(log[i].n, 10) || 0);
    return 0;
  }
  /* M1-110 已开料闸门：电子锯/雕刻机已完成或已有大板标记开料 → 禁止重新定产线（服务端 route-apply 同样硬拦） */
  function odCutLocked(o) {
    if (!o) return false;
    if (o.saw_done || o.cnc_cut) return true;
    const cs = parseJsonCached(o, 'cut_stats');   /* M1-88 缓存口径：不额外裸 JSON.parse */
    return !!(cs && +cs.cut > 0);
  }
  /* M1-111 排版锁定状态：lock_trace 最后一条 lock=已一键锁定 / unlock=已解锁（默认未锁定）。
     下发前置条件之一：没点过「🔒 一键锁定全部板件」不能下发。 */
  function odNestLocked(o) {
    const log = odLockLog(o);
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i].act === 'lock') return true;
      if (log[i].act === 'unlock') return false;
    }
    return false;
  }
  /* M1-74 订单列表独立「交期」列：逾期红底 / 2 天内橙底 / 已排蓝底 / 未设灰，表头可点排序 */
  function odDueInfo(o) {
    const d = (o && o.due_date) || '';
    if (!d) return { text: '—', cls: 'none', days: null, tip: '' };
    const days = Math.floor((new Date(d + 'T00:00:00').getTime() - Date.now()) / 86400000);
    const cls = days < 0 ? 'over' : days <= 2 ? 'soon' : 'ok';
    const tip = days < 0 ? '逾期' + (-days) + '天' : days === 0 ? '今天' : days <= 2 ? days + '天后' : '';
    return { text: '交期 ' + d, cls: cls, days: days, tip: tip };
  }
  /* M1-90 交期锁定状态（零新列）：看 lock_trace 里最后一条 due-lock / due-unlock；
     锁定后若日期被改过则自动视为未锁定，保守防绕过 */
  function odDueLocked(o) {
    const log = odLockLog(o);
    for (let i = log.length - 1; i >= 0; i--) {
      const t = log[i];
      if (t.act === 'due-lock') return t.due === (o.due_date || '');
      if (t.act === 'due-unlock') return false;
    }
    return false;
  }
  function odCanDispatch(o) { return ['已导入', '排版中', '已出料单'].includes(o.status); }
  function odDispatched(o) {
    const log = odLockLog(o);
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i].act === 'dispatch') return true;
      if (log[i].act === 'dispatch-undo') return false;
    }
    return false;
  }
  function odCanUndoDispatch(o) {
    if (!['已导入', '排版中', '已出料单'].includes(o.status)) return false;
    const log = odLockLog(o);
    for (let i = log.length - 1; i >= 0; i--) {
      if (log[i].act === 'dispatch') return true;
      if (log[i].act === 'dispatch-undo') return false;
    }
    return false;
  }
  function odDueCell(o) {
      const d = odDueInfo(o);
    const badge = d.days == null ? '<span class="od-due-badge none">—</span>'
      : '<span class="od-due-badge ' + d.cls + '"' + (d.tip ? ' title="' + esc(d.tip) + '"' : '') + '>' +
        esc(d.text) + (d.tip ? '<small>' + esc(d.tip) + '</small>' : '') + '</span>';
    if (odDueLocked(o)) {
      return '<div class="od-due-cell">' + badge +
        ' <a class="lnk od-due-act" data-act="dueunlock" title="解锁交期（需交期解锁密码，与管理员账号无关）">🔓</a></div>';
    }
    return '<div class="od-due-cell">' + badge +
      '<div class="od-due-edit"><input type="date" class="od-due-inp" value="' + esc(o.due_date || '') + '" title="直接选择交期">' +
      '<button class="od-due-btn" data-act="duelock" title="锁定交期（锁定后需独立密码才能解锁）">🔒</button></div></div>';
  }
  /* M1-73 订单列表状态列下方的排产小标：等大板材质 / 车间调整留痕（交期已独立成列）
     M1-81 加定线标记：已定线=设计师导入后已由排版负责人确认产线；待定线=仅新导入/排版中且未确认 */
  function odRowExtras(o, routeConfirmed) {
    const parts = [];
    if (routeConfirmed && routeConfirmed.includes(o.id)) {
      parts.push('<span class="od-route-done" title="产线已由排版负责人确认，可进入开料排版">✅ 已定线</span>');
      const mn = odManualN(o);
      if (mn > 0) parts.push('<span class="od-manual-tag" title="上次定线时手工调整过 ' + mn + ' 块板件去向；点「⚙️ 定产线」可恢复并一键只看这些板件">✋ 手工 ' + mn + ' 块</span>');
    } else if (['已导入', '排版中'].includes(o.status)) {
      parts.push('<span class="od-route-wait" title="设计师已导入，产线尚未确认，请先定产线再排版">⏳ 待定线</span>');
    }
    /* M1-91 齐套缺料小标：混油/木皮/免漆/其它/外协/五金 任一标「未到」即醒目提示 */
    const lack = odLackMats(o);
    if (lack.length) parts.push('<span class="od-wait" title="齐套缺料（在「📊 材质到位总表」批量维护）">⚠ 缺' + esc(lack.join('/')) + '</span>');
    const log = odLockLog(o), last = log[log.length - 1];
    if (last && (last.act === 'unlock' || last.act === 'saw')) {
      parts.push('<span class="od-log" title="' + esc((last.t || '') + ' ' + (last.by || '')) + '">' +
        (last.act === 'unlock' ? '🔓 调整过' : '📦 SAW v' + (last.saw || '')) + '</span>');
    }
    return parts.length ? '<div class="od-row-extras">' + parts.join(' ') + '</div>' : '';
  }
  /* M1-98 详情页交期/材质录入已收口到列表交期列与「📊 材质到位总表」，此处只保留锁定/解锁/SAW 留痕时间线 */
  function odLockTraceHtml(o) {
    const log = odLockLog(o).slice(-8).reverse();
    if (!log.length) return '<p class="hint">暂无锁定/解锁/SAW 导出记录。</p>';
    const lbl = { lock: '🔒 锁定全部板件 → 已出料单', unlock: '🔓 解锁重新排版 → 排版中', saw: '📦 导出 SAW 包' };
    return '<table class="tbl"><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>版本</th></tr></thead><tbody>' +
      log.map(t => '<tr><td>' + esc(t.t || '') + '</td><td>' + esc(t.by || '') + '</td><td>' + esc(lbl[t.act] || t.act) + '</td><td>' +
        (t.act === 'saw' ? 'SAW v' + (t.saw || '') : (t.v ? '云端 v' + t.v : '—')) + '</td></tr>').join('') + '</tbody></table>';
  }
  /* M1-71 产线板件面积统计（概览卡）：优先服务端 matAreas（排版保存时逐张精确累加），
     老订单无新字段用 details 近似兜底（partArea×cut/total）；
     M1-73 统一电子锯/雕刻机「已开完」：整线完成标记 或 该产线大板全部勾开 → 面积与张数同时覆盖为全部（不再要求 partTotal>0） */
  /* M1-83 从订单 area_stats（成品尺寸统计）取指定产线×材质的成品面积；老单未重算时返回 0 */
  function odFinishAreaOf(o, kind, mc) {
    const kw = kind === 'saw' ? '电子锯' : '雕刻机';
    const a = parseAreaStats(o);
    if (!a || !Array.isArray(a.routes)) return 0;
    let s = 0;
    for (const rt of a.routes) {
      if (!String(rt.route || '').includes(kw)) continue;
      if (mc && rt.mats && rt.mats[mc]) s += +rt.mats[mc].area || 0;
      else if (!mc) s += +rt.area || 0;
    }
    return s;
  }
  /* M1-88 按「订单 + 产线」复用统计结果：概览卡/下发看板/可下清单/表格筛选各算一遍，
     缓存按输入字段引用比对，订单字段一变即自动重算；返回对象只读，调用方不得修改 */
  const _odRouteCache = new WeakMap();
  function odRouteStat(o, kind) {
    let m = _odRouteCache.get(o);
    if (!m) { m = {}; _odRouteCache.set(o, m); }
    const sig = (m.sig && m.sig.cut_stats === o.cut_stats && m.sig.area_stats === o.area_stats &&
      m.sig.mat_ready === o.mat_ready && m.sig.saw_done === !!o.saw_done &&
      m.sig.cnc_cut === !!o.cnc_cut && m.sig.status === o.status) ? m.sig :
      (m.sig = { cut_stats: o.cut_stats, area_stats: o.area_stats, mat_ready: o.mat_ready,
        saw_done: !!o.saw_done, cnc_cut: !!o.cnc_cut, status: o.status });
    const hit = m[kind];
    if (hit && hit.sig === sig) return hit.val;
    const val = odRouteStatCompute(o, kind);
    m[kind] = { sig: sig, val: val };
    return val;
  }
  function odRouteStatCompute(o, kind) {
    const kw = kind === 'saw' ? '电子锯' : '雕刻机';
    const L = lineInfo(o);
    const mark = kind === 'saw' ? L.sawDone : L.cncDone;
    const cs = parseCutStatsRaw(o);
    const finishMap = {};
    if (cs && Array.isArray(cs.finishMatAreas)) for (const fa of cs.finishMatAreas) {
      if (!String(fa.route || '').includes(kw)) continue;
      finishMap[odMatClass(fa.mat)] = { total: +fa.partTotal || 0, cut: +fa.partCut || 0 };
    }
    const r = { sheetTotal: 0, sheetCut: 0, partTotal: 0, partCut: 0, finishTotal: 0, finishCut: 0,
      mats: {}, csExists: !!cs, routeKnown: false, done: false };
    const matOf = mc => r.mats[mc] || (r.mats[mc] = {
      sheetTotal: 0, sheetCut: 0, partTotal: 0, partCut: 0, finishTotal: 0, finishCut: 0 });
    const add = (mc, st, sc, pt, pc, ft, fc) => {
      const m = matOf(mc);
      m.sheetTotal += st; m.sheetCut += sc; m.partTotal += pt; m.partCut += pc;
      m.finishTotal += ft; m.finishCut += fc;
      r.sheetTotal += st; r.sheetCut += sc; r.partTotal += pt; r.partCut += pc;
      r.finishTotal += ft; r.finishCut += fc;
    };
    const mcOf = m => odMatClass(m);
    if (cs && Array.isArray(cs.matAreas)) {
      for (const ma of cs.matAreas) {
        if (!String(ma.route || '').includes(kw)) continue;
        r.routeKnown = true;
        const st = +ma.sheets || 0, sc = +ma.sheetsCut || 0, pt = +ma.partTotal || 0, pc = +ma.partCut || 0;
        const mc = mcOf(ma.mat);
        const fm = finishMap[mc];
        let ft, fc;
        if (fm && fm.total > 0) { ft = fm.total; fc = fm.cut; }
        else {
          const fa = odFinishAreaOf(o, kind, mc);
          ft = fa > 0 ? fa : pt;   /* 老项目无成品面积时回退原口径，不显示 0 */
          fc = st > 0 ? ft * sc / st : 0;
        }
        add(mc, st, sc, pt, pc, ft, fc);
      }
    } else if (cs && Array.isArray(cs.details)) {
      for (const d of cs.details) {
        if (!String(d.route || '').includes(kw)) continue;
        r.routeKnown = true;
        const t = +d.total || 0, c = +d.cut || 0, pa = (+d.partArea || 0) / 1e6;
        const mc = mcOf(d.mat), fm = finishMap[mc];
        let ft, fc;
        if (fm && fm.total > 0) { ft = fm.total; fc = fm.cut; }
        else { ft = odFinishAreaOf(o, kind, mc) || pa; fc = t > 0 ? ft * c / t : 0; }
        add(mc, t, c, pa, t > 0 ? pa * c / t : 0, ft, fc);
      }
    } else if (cs && Array.isArray(cs.groups)) {
      /* 最早的项目只有 groups：回退按张数统计（无板件面积，不冒充估算值） */
      for (const g of cs.groups) {
        const rt = String((g.key || '').split('|')[2] || g.route || '').trim();
        if (!String(rt).includes(kw)) continue;
        r.routeKnown = true;
        add(mcOf(g.material || (g.key || '').split('|')[1] || ''), +g.total || 0, +g.cut || 0, 0, 0, 0, 0);
      }
    }
    r.done = r.sheetTotal > 0 && (mark || r.sheetCut >= r.sheetTotal);
    if (r.done) {
      r.sheetCut = r.sheetTotal; r.partCut = r.partTotal; r.finishCut = r.finishTotal;
      for (const k in r.mats) {
        r.mats[k].sheetCut = r.mats[k].sheetTotal; r.mats[k].partCut = r.mats[k].partTotal;
        r.mats[k].finishCut = r.mats[k].finishTotal;
      }
    }
    return r;
  }
  /* M1-73 概览卡=车间手上的活：只统计已交车间（状态不在 已导入/排版中/已取消），按「材质 × 到位」拆分
     （可下 / 正在下 / 等大板 / 已开完 / 还剩）。同一订单的混油与木皮可分别落在不同桶，不按整单硬归类 */
  function odLineOverview(orders, kind) {
    const r = { ready: { sheets: 0, sheetsCut: 0, part: 0, partCut: 0, fpart: 0, fpartCut: 0, mats: {}, orders: [] },
      waiting: { sheets: 0, part: 0, fpart: 0, mats: {}, orders: [] },
      pend: { sheets: 0, part: 0, fpart: 0, mats: {}, orders: [] },
      working: { sheets: 0, sheetsCut: 0, part: 0, partCut: 0, fpart: 0, fpartCut: 0, mats: {}, orders: [] },
      done: { sheets: 0, part: 0, fpart: 0, orders: [] },
      mats: {}, leftSheets: 0, leftPart: 0, leftFPart: 0 };
    const addSet = (arr, o) => { const id = o.order_no || o.id; if (arr.indexOf(id) < 0) arr.push(id); };
    const addBucket = (dst, mc, sh, pt, fp, o, cut) => {
      dst.sheets += sh; dst.part += pt; dst.fpart += fp;
      if (cut) { dst.sheetsCut += cut[0]; dst.partCut += cut[1]; dst.fpartCut += cut[2]; }
      const d = dst.mats[mc] || (dst.mats[mc] = { sheets: 0, part: 0, fpart: 0, orders: [] });
      d.sheets += sh; d.part += pt; d.fpart += fp; addSet(d.orders, o); addSet(dst.orders, o);
    };
    for (const o of orders) {
      if (!odDelivered(o)) continue;
      const s = odRouteStat(o, kind);
      if (s.sheetTotal <= 0) continue;
      if (s.done) {
        r.done.sheets += s.sheetTotal; r.done.part += s.partTotal; r.done.fpart += s.finishTotal; addSet(r.done.orders, o);
        /* 已开完订单仍计入材质分列行（已开/总板件成品面积），但不进可下/正在下/等大板 */
        for (const mc in s.mats) {
          const m = s.mats[mc];
          if (!m.partTotal || odMatNone(o, mc)) continue;
          const tm = r.mats[mc] || (r.mats[mc] = { sheets: 0, part: 0, partCut: 0, fpart: 0, fpartCut: 0, ready: false, orders: [] });
          tm.sheets += m.sheetTotal; tm.part += m.partTotal; tm.partCut += m.partCut;
          tm.fpart += m.finishTotal; tm.fpartCut += m.finishCut;
          tm.ready = tm.ready || odMatReady(o, mc); addSet(tm.orders, o);
        }
        continue;
      }
      for (const mc in s.mats) {
        const m = s.mats[mc];
        if ((!m.sheetTotal && !m.partTotal) || odMatNone(o, mc)) continue;
        const tm = r.mats[mc] || (r.mats[mc] = { sheets: 0, part: 0, partCut: 0, fpart: 0, fpartCut: 0, ready: false, orders: [] });
        tm.sheets += m.sheetTotal; tm.part += m.partTotal; tm.partCut += m.partCut;
        tm.fpart += m.finishTotal; tm.fpartCut += m.finishCut;
        tm.ready = tm.ready || odMatReady(o, mc); addSet(tm.orders, o);
        if (!odMatReady(o, mc)) {
          addBucket(r.waiting, mc, m.sheetTotal, m.partTotal, m.finishTotal, o);
          continue;
        }
        addBucket(r.ready, mc, m.sheetTotal, m.partTotal, m.finishTotal, o, [m.sheetCut, m.partCut, m.finishCut]);
        if (m.sheetCut <= 0) addBucket(r.pend, mc, m.sheetTotal, m.partTotal, m.finishTotal, o);
        else if (m.sheetCut < m.sheetTotal) addBucket(r.working, mc, m.sheetTotal, m.partTotal, m.finishTotal, o, [m.sheetCut, m.partCut, m.finishCut]);
      }
    }
    r.leftSheets = r.pend.sheets + Math.max(0, r.working.sheets - r.working.sheetsCut);
    r.leftPart = r.pend.part + Math.max(0, r.working.part - r.working.partCut);
    r.leftFPart = r.pend.fpart + Math.max(0, r.working.fpart - r.working.fpartCut);
    r.pendingOrders = r.ready.orders.concat(r.waiting.orders).filter((v, i, a) => a.indexOf(v) === i);
    return r;
  }
  function odOverview(orders) {
    const r = { total: orders.length, status: {}, saw: odLineOverview(orders, 'saw'), cnc: odLineOverview(orders, 'cnc'),
      sawUnsplit: 0, cncUnsplit: 0, sawNestOrders: 0, cncNestOrders: 0, sawNestParts: 0, cncNestParts: 0,
      sawOrders: [], cncOrders: [], sawDoneOrders: [], cncDoneOrders: [] };
    for (const o of orders) {
      r.status[o.status] = (r.status[o.status] || 0) + 1;
      const L = lineInfo(o);
      if (L.saw > 0 && !odDelivered(o)) {
        const st = odSawStat(o);
        if (st.unsplit) r.sawUnsplit += st.total;
        else { r.sawNestOrders++; r.sawNestParts += L.saw; }
      }
      if (L.cnc > 0 && !odDelivered(o)) {
        const s = odRouteStat(o, 'cnc');
        if (s.csExists) { const u = odOldUnsplitSheets(o); if (u > 0) r.cncUnsplit += u; else { r.cncNestOrders++; r.cncNestParts += L.cnc; } }
        else { r.cncNestOrders++; r.cncNestParts += L.cnc; }
      }
    }
    r.sawOrders = r.saw.pendingOrders; r.cncOrders = r.cnc.pendingOrders;
    r.sawDoneOrders = r.saw.done.orders; r.cncDoneOrders = r.cnc.done.orders;
    return r;
  }
  /* M1-74 可下清单与建议优先级（纯显示/排序，不改订单状态、不碰排版引擎与 SAW 导出链）
     load = 各产线当前「可下 + 正在下」未开完活量（订单数/未开大板张数/板件面积）
     pend = 已交车间 + 大板到位 + 一张未开 的「订单 × 产线 × 材质」条目（与概览卡「可下」同口径）
     wait = 等大板条目（不进可下，附到货日期与已等天数）
     排序：①交期升序（无交期排后）②同交期时该产线当前在手张数较少者优先 ③订单号稳定 */
  function computeDispatch(orders, ov) {
    const lineStat = kind => {
      const L = (ov && ov[kind]) || odLineOverview(orders, kind);
      const ids = {};
      (L.pend.orders || []).concat(L.working.orders || []).forEach(k => { ids[k] = 1; });
      return { kind: kind, orders: Object.keys(ids).length, sheets: Math.round(L.leftSheets), part: L.leftFPart };
    };
    const load = { saw: lineStat('saw'), cnc: lineStat('cnc') };
    const pend = [], wait = [], waitByOrder = {};
    for (const o of orders) {
      if (!odDelivered(o)) continue;
      for (const kind of ['saw', 'cnc']) {
        const s = odRouteStat(o, kind);
        if (s.sheetTotal <= 0 || s.done) continue;
        for (const mc in s.mats) {
          const m = s.mats[mc];
          if (!m.sheetTotal || odMatNone(o, mc)) continue;
          const due = odDueInfo(o), at = odMatArrival(o, mc);
          const base = { order: o, id: o.order_no || o.id, kind: kind, mat: mc,
            routeName: kind === 'saw' ? '🪚 电子锯' : '🪛 雕刻机',
            sheets: m.sheetTotal, part: m.finishTotal, due: o.due_date || '', days: due.days,
            loadSheets: load[kind].sheets, at: at, waitDays: 0 };
          if (!odMatReady(o, mc)) {
            base.waitDays = at ? Math.max(0, Math.floor((Date.now() - new Date(at + 'T00:00:00').getTime()) / 86400000)) : 0;
            wait.push(base);
            const wm = waitByOrder[base.id] || (waitByOrder[base.id] = {});
            wm[mc] = 1;
          } else if (m.sheetCut <= 0) {
            pend.push(base);
          }
        }
      }
    }
    /* M1-76 D：到位材质旁提示同单另在等大板的材质，避免误以为整单齐料 */
    for (const it of pend) it.waitMats = Object.keys(waitByOrder[it.id] || {}).filter(mc => mc !== it.mat);
    pend.sort((a, b) => {
      const da = a.due || '9999-99-99', db = b.due || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      if (a.loadSheets !== b.loadSheets) return a.loadSheets - b.loadSheets;
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
    for (const it of pend) {
      const other = it.kind === 'saw' ? load.cnc : load.saw;
      const lighter = other.orders > 0 && it.loadSheets < other.sheets ? '（较轻）' : '';
      it.tag = it.days != null && it.days <= 2 ? '🔥 建议先开' : it.days != null ? '✅ 可排' : '📌 待定交期';
      const dueTxt = it.due ? '交期 ' + it.due + (it.days < 0 ? '（逾期' + (-it.days) + '天）' : it.days === 0 ? '（今天）' : it.days <= 2 ? '（' + it.days + '天后）' : '')
        : '未设交期';
      it.reason = dueTxt + ' · ' + it.mat + '到位 · ' + it.routeName + '在手' + it.loadSheets + '张' + lighter;
    }
    return { load: load, pend: pend, wait: wait };
  }
  /* 老格式排版数据（M1-53 前格式，key 无产线段解析为「未指定」）的大板张数；非老格式返回 0 */
  function odOldUnsplitSheets(o) {
    const cs = parseCutStatsRaw(o);
    if (!cs) return 0;
    const noRoute = v => { const rt = String(v || '').trim(); return !rt || rt === '未指定'; };
    let old = false;
    if (Array.isArray(cs.matAreas) && cs.matAreas.length) old = cs.matAreas.every(m => noRoute(m.route));
    else if (Array.isArray(cs.details) && cs.details.length) old = cs.details.every(d => noRoute(d.route));
    else if (Array.isArray(cs.groups) && cs.groups.length) {
      old = cs.groups.every(g => { const rt = String((g.key || '').split('|')[2] || g.route || '').trim(); return noRoute(rt); });
    }
    return old ? (+cs.total || 0) : 0;
  }
  /* 详情页统计表（开料去向 × 材质，样式与清单转换页统计表一致） */
  function areaStatsTableHtml(s) {
    if (!s || !s.routes || !s.routes.length) return '<p class="hint">暂无统计数据 — 导入「清单转换」处理过的订单会自动生成；也可点右上角「🔄 一键重算」按当前清单现算。</p>';
    const mats = s.mats || ['免漆', '混油', '木皮', '其它'];
    const cell = x => x ? (x.n + ' 块 · ' + Number(x.area).toFixed(2) + ' ㎡') : '<span class="hint">—</span>';
    let totN = 0, totA = 0;
    const rowsHtml = s.routes.map(rt => {
      totN += rt.n; totA += Number(rt.area);
      return '<tr><td><b>' + esc(rt.route) + '</b></td>' + mats.map(m => '<td>' + cell(rt.mats[m]) + '</td>').join('') +
        '<td><b>' + rt.n + ' 块 · ' + Number(rt.area).toFixed(2) + ' ㎡</b></td></tr>';
    }).join('');
    return '<table class="tbl" style="font-size:12px"><thead><tr><th style="text-align:left">开料去向</th>' +
      mats.map(m => '<th>' + m + '</th>').join('') + '<th>合计</th></tr></thead><tbody>' + rowsHtml +
      '<tr style="background:#f5f8ff"><td><b>合计</b></td>' + mats.map(m => {
        let n = 0, a = 0;
        s.routes.forEach(rt => { if (rt.mats[m]) { n += rt.mats[m].n; a += Number(rt.mats[m].area); } });
        return '<td><b>' + (n ? n + ' 块 · ' + a.toFixed(2) + ' ㎡' : '<span class="hint">—</span>') + '</b></td>';
      }).join('') + '<td><b>' + totN + ' 块 · ' + totA.toFixed(2) + ' ㎡</b></td></tr></tbody></table>';
  }
  async function postAreaStats(oid, stats) {
    return api('/api/orders/' + oid + '/area-stats', { method: 'POST', json: { stats: stats } });
  }

  /* ---------------- 启动：检测登录态 ---------------- */
  async function boot() {
    try {
      const d = await api('/api/me');
      me = d.user;
      renderShell();
    } catch (e) {
      renderLogin();
    }
  }

  /* ---------------- 登录页 ---------------- */
  function renderLogin() {
    app.innerHTML =
      '<div class="login-wrap"><div class="login-card">' +
      '<h1>板到成功</h1><p class="sub">油漆免漆双工艺 · 电子锯雕刻机双设备<br>定制家具工厂管理系统就找板到成功</p>' +
      '<label>账号</label><input id="lg-user" autocomplete="username" autofocus>' +
      '<label>密码</label><input id="lg-pass" type="password" autocomplete="current-password">' +
      '<button id="lg-btn" class="btn primary">登 录</button>' +
      '<p class="err" id="lg-err"></p>' +
      '<p class="hint">首次使用请找管理员开通账号</p>' +
      '</div></div>';
    const doLogin = async () => {
      const btn = document.getElementById('lg-btn');
      btn.disabled = true; btn.textContent = '登录中…';
      try {
        const d = await api('/api/login', { method: 'POST', json: { username: document.getElementById('lg-user').value.trim(), password: document.getElementById('lg-pass').value } });
        me = d.user;
        renderShell();
      } catch (e) {
        document.getElementById('lg-err').textContent = e.message;
      }
      btn.disabled = false; btn.textContent = '登 录';
    };
    document.getElementById('lg-btn').onclick = doLogin;
    document.getElementById('lg-pass').onkeydown = e => { if (e.key === 'Enter') doLogin(); };
    document.getElementById('lg-user').onkeydown = e => { if (e.key === 'Enter') document.getElementById('lg-pass').focus(); };
  }

  /* ---------------- 强制改密页 ---------------- */
  function renderMustChange() {
    app.innerHTML =
      '<div class="login-wrap"><div class="login-card">' +
      '<h1>修改初始密码</h1><p class="sub">为了账号安全，请先设置新密码</p>' +
      '<label>原密码</label><input id="pw-old" type="password">' +
      '<label>新密码（至少6位）</label><input id="pw-new" type="password">' +
      '<label>再输一遍新密码</label><input id="pw-new2" type="password">' +
      '<button id="pw-btn" class="btn primary">保存并进入系统</button>' +
      '<p class="err" id="pw-err"></p>' +
      '<a class="link" id="pw-logout">退出登录</a>' +
      '</div></div>';
    document.getElementById('pw-logout').onclick = doLogout;
    document.getElementById('pw-btn').onclick = async () => {
      const n1 = document.getElementById('pw-new').value, n2 = document.getElementById('pw-new2').value;
      if (n1 !== n2) { document.getElementById('pw-err').textContent = '两次新密码不一致'; return; }
      try {
        await api('/api/me/password', { method: 'POST', json: { old: document.getElementById('pw-old').value, new: n1 } });
        me.must_change = false;
        renderShell();
        toast('密码已修改');
      } catch (e) { document.getElementById('pw-err').textContent = e.message; }
    };
  }

  /* ---------------- 主壳：侧栏菜单 + 内容区 ---------------- */
  /* 菜单不再硬编码：业务模块从 /api/me 的 catalog（后端模块目录）动态渲染，见 renderShell */
  function renderShell() {
    if (me.must_change) return renderMustChange();
    /* 菜单 = 模块目录（后端下发，新模块自动出现）按本账号可见模块过滤 + 固定项 */
    const mods = me.modules || [];
    const biz = (me.catalog || []).filter(m => mods.includes(m.key));
    const fixed = [
      { key: 'settings', icon: '⚙️', label: '系统设置', need: 'admin' },
      { key: 'audit', icon: '📝', label: '操作日志', need: 'admin' },
      { key: 'about', icon: 'ℹ️', label: '关于系统' },
    ];
    const items = biz.concat(fixed).filter(m => (m.need ? me.role === m.need : true));
    app.innerHTML =
      '<div class="layout">' +
      '<aside class="side"><div class="logo"><b>板到成功</b><div class="sub">定制家具工厂管理系统</div></div>' +
      '<div class="who"><b>' + esc(me.display_name) + '</b><span>' + esc(me.roleName) + '</span><a id="out">退出</a></div>' +
      '<nav>' + items.map(m =>
        '<a class="mi" data-page="' + m.key + '">' + m.icon + ' ' + m.label + (m.phase ? ' <i class="tag">Phase' + m.phase + '</i>' : '') + '</a>'
      ).join('') + '</nav>' +
      '<div class="help-anchor"><a class="mi" id="help-btn">❓ 帮助</a>' +
      '<div class="help-pop" id="help-pop">' +
      '<div class="help-item" data-help="faq"><span class="ico">📘</span><span><b>常见问题</b><span>导入失败、清单转换、SAW 导出、忘记密码……不联网也能看</span></span></div>' +
      '<div class="help-item" data-help="guide"><span class="ico">📖</span><span><b>使用教程</b><span>从导入清单到打包发货，一步一步教你用</span></span></div>' +
      '</div></div>' +
      '<div class="ver" id="side-ver">前端 ' + esc(window.FMS_FE_VERSION || '') + '</div>' +
      '<div class="side-grip" id="side-grip" title="拖动调整菜单栏宽度（自动保存）"></div></aside>' +
      '<main id="main" class="main"></main>' +
      '</div>';
    /* M1-107 恢复上次保存的菜单栏宽度 */
    try { const sw = parseInt(localStorage.getItem(SIDE_W_KEY) || '0', 10); if (sw >= 160 && sw <= 340) document.documentElement.style.setProperty('--side-w', sw + 'px'); } catch (e) { }
    const helpBtn = document.getElementById('help-btn'), helpPop = document.getElementById('help-pop');
    if (helpBtn && helpPop) {
      helpBtn.onclick = (e) => { e.stopPropagation(); helpPop.classList.toggle('open'); };
      document.addEventListener('click', function sideHelpClose(ev) {
        if (!helpPop.contains(ev.target) && ev.target !== helpBtn) helpPop.classList.remove('open');
      });
      helpPop.querySelectorAll('.help-item').forEach(it => {
        it.onclick = (e) => { e.stopPropagation(); helpPop.classList.remove('open'); showHelpDialog(it.getAttribute('data-help')); };
      });
    }
    fetch('/api/health').then(r => r.json()).then(h => {
      const el = document.getElementById('side-ver');
      if (el && h.version) el.textContent = h.version + ' · 前端 ' + (window.FMS_FE_VERSION || '');
    }).catch(() => { });
    document.getElementById('out').onclick = doLogout;
    /* M1-107 左侧菜单栏右缘拖拽调宽（160–340px，松手自动保存） */
    const sideGrip = document.getElementById('side-grip');
    if (sideGrip) sideGrip.onmousedown = function (ev) {
      ev.preventDefault();
      const startX = ev.clientX;
      let curW = Math.round(document.querySelector('.side').getBoundingClientRect().width) ||
        parseInt(window.getComputedStyle(document.documentElement).getPropertyValue('--side-w') || '220', 10) || 220;
      const startW = curW;
      function mv(e2) {
        curW = Math.max(160, Math.min(340, Math.round(startW + e2.clientX - startX)));
        document.documentElement.style.setProperty('--side-w', curW + 'px');
      }
      function up() {
        document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up);
        try { localStorage.setItem(SIDE_W_KEY, String(curW)); } catch (e) { }
        toast('菜单栏宽度已保存');
      }
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    };
    app.querySelectorAll('nav .mi').forEach(a => {
      a.onclick = () => showPage(a.getAttribute('data-page'));
    });
    showPage(page.name || defaultPageFor(me, items));
  }
  /* 登录首页按角色分流（M1-96）：管理员→订单管理；设计师/拆单→AI 工具；车间→开料排版；打包→分拣打包；业务→AI 工具。
     若该角色默认首页不在本账号可见模块内，则落到其可见的第一个业务模块，绝不落在看不到的页面上。 */
  const HOME_BY_ROLE = { admin: 'orders', designer: 'quote', workshop: 'nesting', packing: 'packing', sales: 'quote' };
  function defaultPageFor(meObj, items) {
    const keys = (items || []).map(m => m.key);
    const want = HOME_BY_ROLE[meObj && meObj.role];
    if (want && keys.includes(want)) return want;
    return keys.find(k => k !== 'settings' && k !== 'audit' && k !== 'about') || 'about';
  }
  /* ---------------- 帮助浮层内容（常见问题 / 使用教程） ---------------- */
  function showHelpDialog(kind) {
    const old = document.querySelector('.modal-mask'); if (old) old.remove();
    const faq =
      '<h4>1. 导入清单失败 / 乱码？</h4><p>新版拆单样表 CSV 请直接导入（GBK/UTF-8 均支持）；老格式先用「📄 清单转换」转成标准清单。列名被改动、缺列都会被拒收，报错里会写明缺哪一列。</p>' +
      '<h4>2. 重复导入提示需要密码？</h4><p>订单状态不是「已导入」时覆盖导入需要管理员设置的覆盖密码（管理员在「⚙️ 系统设置 → 密码管理」配置）。只看影响面、不输密码是导不进去的，这是防误覆盖的保护。</p>' +
      '<h4>3. 电子锯导入对不上板号？</h4><p>调整产线、改板件或重新排版后，请<b>重新导出 SAW 并重新导入电子锯</b>；板件条码不变，可按条码核对已开板。SAW 文件与系统排版图顺序一致，设备上找不到某块板先按条码查。</p>' +
      '<h4>4. 忘记密码 / 登不进？</h4><p>找管理员在「⚙️ 系统设置 → 账号管理」重置；管理员本人忘记密码需在服务器数据目录按交接文档重置。</p>';
    const guide =
      '<h4>整体流程</h4><p>📄 导入清单建订单 →（需要时）📄 清单转换生成标准清单 → 🔨 开料排版（导出 SAW / 标签 / 锯切清单）→ 📦 分拣打包（扫码打包、打印捆包标签）。</p>' +
      '<h4>📋 订单管理</h4><p>顶部三张概览卡可点击筛选（电子锯 / 雕刻机待开订单）；列宽拖拽自动保存；「详情」列固定在右侧始终可点。</p>' +
      '<h4>🔨 开料排版</h4><p>选单后进入排版：一键排版 → 手动微调（锁定板不动）→ 导出 SAW 给电子锯、标签 JPG 给打印、锯切清单 Excel 给车间。开料参数改动会影响开料结果，导出前系统会自检提醒。</p>' +
      '<h4>📦 分拣打包</h4><p>进入订单后扫码打包：扫码枪扫板件条码自动 +1，可 -1 冲正；整捆完成后打印捆包标签（沿用老打包软件版式）。</p>';
    const body = kind === 'guide' ? guide : faq;
    const title = kind === 'guide' ? '📖 使用教程' : '📘 常见问题';
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal help-dlg"><h3>' + title + '</h3>' + body +
      '<p class="hint" style="margin-top:14px">更多说明见服务器部署目录内的《使用手册》；版本与更新方法在「ℹ️ 关于系统」。</p>' +
      '<div class="mfoot"><button class="btn primary" id="help-ok">我知道了</button></div></div>';
    document.body.appendChild(mask);
    mask.querySelector('#help-ok').onclick = () => mask.remove();
    mask.onclick = (e) => { if (e.target === mask) mask.remove(); };
  }

  async function doLogout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { }
    me = null;
    renderLogin();
  }
  function showPage(name, arg) {
    ++odRenderSeq; ++pageRenderSeq;   /* M1-93 切页即作废所有在途异步渲染 */
    if (window.NestingPage) NestingPage.leave();   // 切页时补交排版项目的待存改动
    if (window.PackingPage) window.PackingPage.leave();   /* M1-92 切页作废分拣打包在途异步渲染 */
    if (window.ConvertPage) window.ConvertPage.leave();   /* M1-93 切页作废清单转换在途异步渲染与拖放监听 */
    if (window.AiToolsPage) window.AiToolsPage.leave();   /* M1-94 切页作废 AI 工具在途问答/打包回调 */
    if (name === 'nesting') page = { name, orderId: arg || null };
    else page = { name, orderId: arg || (page.orderId || null) };
    app.querySelectorAll('.mi').forEach(a => a.classList.toggle('on', a.getAttribute('data-page') === name));
    const main = document.getElementById('main');
    main.onclick = null;   /* M1-86 切页清空订单管理折叠委托，避免残留到其它模块 */
    if (name === 'orders') renderOrders(main);
    else if (name === 'orderDetail') renderOrderDetail(main, page.orderId);
    else if (name === 'settings' || name === 'users') renderSettings(main);   // 账号管理已并入系统设置
    else if (name === 'audit') renderAudit(main);
    else if (name === 'remnants') renderRemnants(main);
    else if (name === 'convert') { if (window.ConvertPage) window.ConvertPage.open(main, me, arg); else main.innerHTML = '<h2>📄 清单转换</h2><div class="card">模块加载失败（缺少 convert-page.js）</div>'; }
    else if (name === 'about') renderAbout(main);
    else if (name === 'nesting') {
      if (page.orderId && window.NestingPage) NestingPage.open(main, page.orderId);
      else renderNestingPicker(main);
    }
    else if (name === 'packing') {
      if (window.PackingPage) window.PackingPage.enter(main);
      else main.innerHTML = '<h2>📦 分拣打包</h2><div class="card">模块加载失败（缺少 packing-page.js）</div>';
    }
    else if (name === 'quote') {
      if (window.AiToolsPage) AiToolsPage.open(main, me);
      else main.innerHTML = '<h2>🤖 AI 工具</h2><div class="card">模块加载失败（缺少 ai-tools-page.js）</div>';
    }
    else main.innerHTML = '<h2>建设中</h2><div class="card">该模块按 PRD 排期在后续 Phase 交付。</div>';
  }

  /* 排版入口：选订单进入排版（订单号/订单名/客户搜索 + 分页 + 每页条数 + 列宽拖拽自动保存） */
  const NS_COLW_KEY = 'fms_ns_colw_v2', NS_SIZE_KEY = 'fms_ns_pagesize';   /* M1-84 列结构改版，独立新键避免旧列宽错配 */
  function nsSavedColw() { try { return JSON.parse(localStorage.getItem(NS_COLW_KEY) || '{}') || {}; } catch (e) { return {}; } }
  async function renderNestingPicker(main) {
    main.innerHTML = '<h2>🔨 开料排版</h2>' +
      '<div class="card"><p class="hint">选订单 → 进入排版；勾选「已开料」自动存进度，电子锯 / 雕刻机开完后在右侧点「指定完成」（需产线密码）。</p></div>' +
      '<div class="card"><div class="toolbar">' +
      '<input id="ns-kw" placeholder="搜订单号/订单名/客户" style="width:240px">' +
      '<select id="ns-line"><option value="">全部产线</option><option value="split">✂ 分线</option><option value="saw">仅电子锯</option><option value="cnc">仅雕刻机</option><option value="none">未分流</option></select>' +
      '<button class="btn" id="ns-refresh">🔍 查询</button>' +
      '<span class="hint">点订单号进详情 · 右侧「操作」列固定 · 开料提醒在订单名下方</span>' +
      '</div>' +
      '<div id="ns-wrap" style="overflow-x:auto;-webkit-overflow-scrolling:touch">' +
      '<table class="tbl" id="ns-tbl" style="min-width:1100px"><thead><tr>' +
      '<th data-k="no">订单号</th><th data-k="oname">订单名 / 开料提醒</th><th data-k="cust">客户</th><th data-k="st">状态</th>' +
      '<th data-k="line">产线 / 开料</th><th data-k="cut">开料进度</th><th data-k="proj">排版项目</th><th data-k="ops">操作</th>' +
      '</tr></thead><tbody><tr><td colspan="8">加载中…</td></tr></tbody></table></div>' +
      '<div class="toolbar" id="ns-pager" style="border-top:1px solid #f0f0f0;padding-top:8px"></div></div>';

    let orders = [], page = 1, size = parseInt(localStorage.getItem(NS_SIZE_KEY) || '20', 10) || 20;
    if (![10, 20, 50, 100].includes(size)) size = 20;

    /* 列宽：有保存过就按保存的宽度锁定布局；表头右缘拖拽可调，松手自动保存 */
    function applyColWidths() {
      const saved = nsSavedColw();
      const tbl = document.getElementById('ns-tbl');
      const keys = Array.prototype.map.call(tbl.querySelectorAll('thead th'), th => th.getAttribute('data-k'));
      const has = keys.some(k => saved[k]);
      if (has) {
        let cg = tbl.querySelector('colgroup');
        if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
        cg.innerHTML = keys.map(k => '<col style="width:' + (saved[k] ? saved[k] + 'px' : 'auto') + '">').join('');
        tbl.style.tableLayout = 'fixed';
      }
      tbl.querySelectorAll('thead th').forEach(th => {
        const key = th.getAttribute('data-k');
        const grip = document.createElement('div');
        grip.className = 'col-grip'; grip.title = '拖动调整列宽（自动保存）';
        if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative'; th.appendChild(grip);
        grip.addEventListener('mousedown', function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          const ths = Array.prototype.slice.call(tbl.querySelectorAll('thead th'));
          const idx = ths.indexOf(th);
          const startWidths = ths.map(t => t.getBoundingClientRect().width);
          let cg = tbl.querySelector('colgroup');
          if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
          cg.innerHTML = startWidths.map(w => '<col style="width:' + w + 'px">').join('');
          tbl.style.tableLayout = 'fixed';
          const startX = ev.clientX, startW = startWidths[idx];
          function move(e2) { const w = Math.max(40, startW + (e2.clientX - startX)); cg.children[idx].style.width = w + 'px'; }
          function up() {
            document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
            const w = nsSavedColw();
            keys.forEach((k, i) => { w[k] = Math.round(parseFloat(cg.children[i].style.width) || startWidths[i]); });
            try { localStorage.setItem(NS_COLW_KEY, JSON.stringify(w)); } catch (e) { }
            toast('列宽已保存');
          }
          document.addEventListener('mousemove', move);
          document.addEventListener('mouseup', up);
        });
      });
    }

    function orderNameOf(o) { return (o.order_name_src && o.order_name_src.trim()) || o.address || ''; }
    function filtered() {
      const kw = document.getElementById('ns-kw').value.trim().toLowerCase();
      const line = document.getElementById('ns-line').value;
      return orders.filter(o => {
        if (kw && !((o.order_no || '').toLowerCase().includes(kw) ||
          orderNameOf(o).toLowerCase().includes(kw) ||
          (o.customer || '').toLowerCase().includes(kw))) return false;
        if (line) {
          const L = lineInfo(o);
          if (line === 'split' && !L.split) return false;
          if (line === 'saw' && !(L.saw > 0 && L.cnc === 0)) return false;
          if (line === 'cnc' && !(L.cnc > 0 && L.saw === 0)) return false;
          if (line === 'none' && !(L.saw === 0 && L.cnc === 0)) return false;
        }
        return true;
      });
    }

    function renderPage() {
      const rows = filtered();
      const pages = Math.max(1, Math.ceil(rows.length / size));
      if (page > pages) page = pages;
      const slice = rows.slice((page - 1) * size, page * size);
      const tb = document.querySelector('#ns-tbl tbody');
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">' + (orders.length ? '没有匹配的订单 — 换个关键词试试' : '没有订单 — 先到「订单管理」导入清单或建补单') + '</td></tr>'; }
      else tb.innerHTML = slice.map(o => {
        const L = lineInfo(o);
        const canMark = ['admin', 'workshop'].includes(me.role);
        /* M1-87 电子锯逐张大板全勾开（如 4/4）→ 自动认定已完成，不再显示「指定完成」按钮；
           取消任意一张后 cut_stats 与 saw_done 同步回落，按钮自动恢复 */
        const cs = parseCutStats(o);
        const rs = cs ? cutRoutes(cs, o) : [];
        const sawR = rs.find(r => String(r.route || '').includes('电子锯'));
        const sawFull = !!(sawR && sawR.done);
        const sawBtn = (canMark && L.saw > 0)
          ? (sawFull
            ? '<span class="ns-done-tag">✓ 锯已开完</span>'
            : '<button class="btn sm ns-mark" data-act="sawdone" title="' +
              (o.saw_done ? '取消电子锯已完成标记' : '标记电子锯指定完成') + '（已设密码需输入）">' +
              (o.saw_done ? '↺ 取消锯' : '电子锯完成') + '</button>')
          : '';
        const cncBtn = (canMark && L.cnc > 0)
          ? '<button class="btn sm ns-mark" data-act="cncdone" title="' +
            (o.cnc_cut ? '取消雕刻机已完成标记' : '标记雕刻机指定完成') + '（已设密码需输入）">' +
            (o.cnc_cut ? '↺ 取消雕' : '雕刻机完成') + '</button>'
          : '';
        return '<tr data-id="' + o.id + '">' +
          '<td title="' + esc(o.order_no) + '"><a class="lnk ns-no" data-act="detail">' + esc(o.order_no) + '</a>' +
            (o.source === 'manual' ? ' <span class="tag orange">补单</span>' : '') + '</td>' +
          '<td class="ns-name-cell"><div class="ns-name-line" title="' + esc(orderNameOf(o)) + '">' +
            (orderNameOf(o) ? esc(orderNameOf(o)) : '<span class="hint">—</span>') + '</div>' +
            '<div class="ns-remind-line">' + odRemindHtml(o, ['admin', 'designer'].includes(me.role)) + '</div></td>' +
          '<td title="' + esc(o.customer) + '">' + esc(o.customer) + '</td>' +
          '<td><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
          '<td class="ns-line">' + lineCell(o) + '</td>' +
          '<td class="ns-cut">' + cutCellCompact(o) + '</td>' +
          '<td class="ns-proj">…</td>' +
          '<td class="ns-ops">' +
            '<a class="lnk ns-go" data-act="nest">进入排版</a>' +
            ((sawBtn || cncBtn) ? '<div class="ns-mark-btns">' + sawBtn + cncBtn + '</div>' : '') +
          '</td></tr>';
      }).join('');
      tb.querySelectorAll('[data-act=remind]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (o) odRemindDialog(o, () => load());
        };
      });
      /* M1-53 开料进度明细 → 大字弹窗（原 inline 小字展开已废弃） */
      tb.querySelectorAll('a[data-act=cutdetail]').forEach(a => {
        a.onclick = () => {
          const tr = a.closest('tr[data-id]');
          const od = slice.find(x => String(x.id) === tr.getAttribute('data-id'));
          if (od) cutDetailModal(od);
        };
      });
      /* 逐单查排版项目版本（只查当前页可见的行） */
      slice.forEach(o => {
        api('/api/orders/' + o.id + '/project').then(p => {
          const cell = tb.querySelector('tr[data-id="' + o.id + '"] .ns-proj');
          if (cell) cell.innerHTML = p.project && p.project.version
            ? '<span class="tag blue">云端 v' + p.project.version + '</span>'
            : '<span class="hint">未排版</span>';
        }).catch(e => { /* 略 */ });
      });
      tb.querySelectorAll('a[data-act=nest]').forEach(a => {
        a.onclick = () => showPage('nesting', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
      tb.querySelectorAll('a[data-act=detail]').forEach(a => {
        a.onclick = () => showPage('orderDetail', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
      /* 电子锯/雕刻机各自独立密码，防止同一界面误点对方按钮 */
      tb.querySelectorAll('button[data-act=sawdone],button[data-act=cncdone]').forEach(b => {
        b.onclick = async () => {
          const o = orders.find(x => x.id === parseInt(b.closest('tr').getAttribute('data-id'), 10));
          if (!o) return;
          const isSaw = b.getAttribute('data-act') === 'sawdone';
          const who = isSaw ? '电子锯' : '雕刻机';
          const done = !(isSaw ? o.saw_done : o.cnc_cut);
          if (!done && !confirm('确定取消「' + who + '已完成」标记？取消后列表会显示未完成，请确认没有重复开料风险。')) return;
          const pwd = await cncCutPwdDialog(done, isSaw ? 'saw' : 'cnc');
          if (!pwd) return;
          try {
            await api('/api/orders/' + o.id + '/' + (isSaw ? 'saw-done' : 'cnc-cut'), {
              method: 'POST', json: { done: done, password: pwd },
            });
            toast(done ? who + '已指定完成' : '已取消' + who + '已完成标记');
            load().catch(() => { });
          } catch (e) { toast(e.message, 1); }
        };
      });
      /* 分页条 */
      const pg = document.getElementById('ns-pager');
      if (!rows.length) { pg.innerHTML = ''; return; }
      pg.innerHTML =
        '<button class="btn sm" id="ns-prev"' + (page <= 1 ? ' disabled' : '') + '>⬅ 上一页</button>' +
        '<span>第 ' + page + ' / ' + pages + ' 页 · 共 ' + rows.length + ' 单</span>' +
        '<button class="btn sm" id="ns-next"' + (page >= pages ? ' disabled' : '') + '>下一页 ➡</button>' +
        '<span style="flex:1"></span>' +
        '<label>每页 <select id="ns-size">' + [10, 20, 50, 100].map(n => '<option' + (n === size ? ' selected' : '') + '>' + n + '</option>').join('') + '</select> 单</label>';
      document.getElementById('ns-prev').onclick = () => { page--; renderPage(); };
      document.getElementById('ns-next').onclick = () => { page++; renderPage(); };
      document.getElementById('ns-size').onchange = e => {
        size = parseInt(e.target.value, 10); page = 1;
        try { localStorage.setItem(NS_SIZE_KEY, String(size)); } catch (er) { }
        renderPage();
      };
    }

    const load = async () => {
      const d = await api('/api/orders');
      orders = d.orders || [];
      page = 1;
      renderPage();
    };
    document.getElementById('ns-refresh').onclick = () => load().catch(e => toast(e.message, 1));
    document.getElementById('ns-kw').oninput = () => { page = 1; renderPage(); };
    document.getElementById('ns-line').onchange = () => { page = 1; renderPage(); };
    load().catch(e => toast(e.message, 1));
    applyColWidths();
  }

  /* ---------------- 订单管理 ---------------- */
  const OD_COLW_KEY = 'fms_od_colw_v2', OD_SIZE_KEY = 'fms_od_pagesize', OD_DES_KEY = 'fms_od_designers';   /* M1-85 列结构改版，独立新键避免旧列宽错配 */
  const DLOG_COLW_KEY = 'fms_dlog_colw_v1';   /* M1-106 下发台账独立列宽键，不碰订单明细/排版选单页已保存列宽 */
  function odSavedColw() { try { return JSON.parse(localStorage.getItem(OD_COLW_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function odDesigners() { try { const a = JSON.parse(localStorage.getItem(OD_DES_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function odDesignersSave(a) { try { localStorage.setItem(OD_DES_KEY, JSON.stringify(a)); } catch (e) { } }
  /* M1-62 设计师名字编辑弹窗：datalist 直接选本机历史，可删除历史记录 */
  function odDesignerDialog(o, onSaved) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    const renderHistory = () => {
      const box = dlg.querySelector('#od-des-hist');
      const list = odDesigners();
      box.innerHTML = list.length
        ? '<p class="hint">本机已保存的设计师（点「×」删除记录）：</p>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap">' + list.map(n =>
            '<span class="tag blue" style="display:inline-flex;align-items:center;gap:4px">' + esc(n) +
            '<a class="lnk danger" data-rm="' + esc(n) + '" style="color:#fff;font-weight:bold" title="删除该历史记录">×</a></span>').join('') + '</div>'
        : '<p class="hint">还没有保存过设计师名字；保存后会自动记在本机，下次直接选。</p>';
      box.querySelectorAll('a[data-rm]').forEach(a => {
        a.onclick = () => {
          const nm = a.getAttribute('data-rm');
          odDesignersSave(odDesigners().filter(x => x !== nm));
          renderHistory(); renderOptions();
        };
      });
    };
    const renderOptions = () => {
      const dl = dlg.querySelector('#od-des-list');
      if (dl) dl.innerHTML = odDesigners().map(n => '<option value="' + esc(n) + '"></option>').join('');
    };
    dlg.innerHTML = '<div class="modal" style="min-width:420px"><h3>✏️ 修改设计师</h3>' +
      '<p class="hint">订单：<b>' + esc(o.order_no) + '</b></p>' +
      '<label>设计师姓名</label><input id="od-des-inp" list="od-des-list" value="' + esc(o.designer || '') + '" placeholder="输入姓名或从历史中选">' +
      '<datalist id="od-des-list"></datalist>' +
      '<p class="err" id="od-des-err"></p>' +
      '<div id="od-des-hist" style="margin:8px 0"></div>' +
      '<div class="mfoot"><button class="btn" id="od-des-no">取消</button><button class="btn primary" id="od-des-ok">保存</button></div></div>';
    document.body.appendChild(dlg);
    renderHistory(); renderOptions();
    dlg.querySelector('#od-des-no').onclick = () => dlg.remove();
    dlg.querySelector('#od-des-ok').onclick = async () => {
      const val = dlg.querySelector('#od-des-inp').value.trim();
      const err = dlg.querySelector('#od-des-err');
      try {
        await api('/api/orders/' + o.id + '/designer', { method: 'POST', json: { designer: val } });
        if (val) {
          const arr = odDesigners().filter(x => x !== val);
          arr.unshift(val);
          odDesignersSave(arr.slice(0, 100));
        }
        dlg.remove(); toast('设计师已保存');
        if (onSaved) onSaved();
      } catch (e) { err.textContent = e.message; }
    };
  }
  /* M1-83 醒目「开料提醒」：复用 orders.remark，点击列表/选单页提醒即可快改，提醒开料师傅 */
  function odRemindHtml(o, canEdit) {
    const txt = String(o.remark || '').trim();
    if (!txt) return canEdit
      ? '<span class="hint" data-act="remind" title="点击填写开料提醒（提醒开料师傅）" style="cursor:pointer">＋ 提醒</span>'
      : '<span class="hint">—</span>';
    return '<span class="od-cut-remind" data-act="remind" title="' + esc(txt) + '（点击修改）">' + esc(txt) + '</span>';
  }
  function odRemindDialog(o, onSaved) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:460px"><h3>⚠️ 开料提醒</h3>' +
      '<p class="hint">订单：<b>' + esc(o.order_no) + '</b>　这段提醒会醒目显示在订单列表与开料排版选单页，给开料师傅看。</p>' +
      '<textarea id="od-rm-inp" rows="3" style="width:100%;padding:8px" placeholder="例如：台面需对纹拼板、靠窗侧封边加厚、避开纹理…">' + esc(o.remark || '') + '</textarea>' +
      '<p class="err" id="od-rm-err"></p>' +
      '<div class="mfoot"><button class="btn" id="od-rm-no">取消</button><button class="btn primary" id="od-rm-ok">保存提醒</button></div></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#od-rm-no').onclick = () => dlg.remove();
    dlg.querySelector('#od-rm-ok').onclick = async () => {
      const val = dlg.querySelector('#od-rm-inp').value.trim();
      const err = dlg.querySelector('#od-rm-err');
      try {
        await api('/api/orders/' + o.id, { method: 'PUT', json: { remark: val } });
        o.remark = val;   /* M1-84：同步内存中的订单对象，避免当前页重绘仍显示旧「＋ 提醒」 */
        dlg.remove(); toast('开料提醒已保存');
        if (onSaved) onSaved();
      } catch (e) { err.textContent = '保存失败：' + e.message; }
    };
    dlg.querySelector('#od-rm-inp').focus();
  }
  /* M1-91 材质到位一屏总表（齐套版）：行=订单、列=混油/木皮/免漆/其它/外协/五金，三态 到位/未到/无，
     板材按实际材质自动判「无」，支持搜索+齐套筛选+批量应用+顶部齐套汇总。
     复用现有 orders.mat_ready 字段与 PUT /api/orders/:id，不改表结构、不改统计口径 */
  async function odMatTableDialog(onSaved) {
    let d;
    try { d = await api('/api/orders'); } catch (e) { toast('读取订单失败：' + e.message, 1); return; }
    const orders = (d.orders || []).filter(o => !['已发货', '已取消'].includes(o.status));
    const MATS = OD_KIT_ITEMS;
    const map = {};
    for (const o of orders) {
      map[o.id] = {};
      for (const mc of MATS) {
        const st = odMatState(o, mc);
        map[o.id][mc] = { st: st.st, at: st.at };
      }
    }
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:1280px;max-width:96vw"><h3>📊 材质到位总表（齐套一屏改）</h3>' +
      '<div id="od-mt-sum" class="hint" style="margin:6px 0"></div>' +
      '<div class="toolbar" style="background:#f7f9fc;border-radius:6px;padding:8px">' +
      '<input id="od-mt-kw" placeholder="🔍 搜订单号 / 地址 / 交期" style="width:240px">' +
      '<select id="od-mt-filter"><option value="">全部订单</option><option value="kit">✅ 齐套</option><option value="lack">⚠ 缺料</option>' +
      '<option value="外协">未到外协</option><option value="五金">未到五金</option></select>' +
      '<span class="hint" id="od-mt-count"></span></div>' +
      /* M1-99 批量应用拆两行：第一行选条件，第二行选动作，日期框与按钮不再挤在一行 */
      '<div class="toolbar" style="background:#f7f9fc;border-radius:6px;padding:8px;gap:10px">' +
      '<b>批量应用：</b><select id="od-mt-mat">' + MATS.map(m => '<option>' + m + '</option>').join('') + '</select>' +
      '<select id="od-mt-ready"><option value="ready">✅ 到位</option><option value="wait">⏳ 未到</option><option value="none">— 无</option></select>' +
      '<label style="display:inline-flex;align-items:center;gap:6px">到货日期 <input type="date" id="od-mt-at"></label>' +
      '</div>' +
      '<div class="toolbar" style="background:#f7f9fc;border-radius:6px;padding:8px;margin-top:-4px;gap:10px">' +
      '<button class="btn sm" id="od-mt-apply-sel">应用到勾选订单</button>' +
      '<button class="btn sm" id="od-mt-apply-all">应用到筛选结果</button>' +
      '<span class="hint">日期留空则不动原到货日期；板材按清单实际材质自动判「无」</span></div>' +
      '<div style="max-height:52vh;overflow:auto"><table class="tbl"><thead><tr><th style="width:34px"><input type="checkbox" id="od-mt-all"></th>' +
      '<th>订单号</th><th>地址</th><th>交期</th>' + MATS.map(m => '<th>' + m + '</th>').join('') + '</tr></thead><tbody id="od-mt-body">' +
      orders.map(o => '<tr data-id="' + o.id + '"><td><input type="checkbox" class="od-mt-ck" value="' + o.id + '"></td>' +
        '<td><b>' + esc(o.order_no) + '</b></td><td title="' + esc(o.address) + '">' + esc(o.address) + '</td>' +
        '<td>' + esc(o.due_date || '—') + '</td>' +
        MATS.map(mc => '<td><select class="od-mt-r" data-id="' + o.id + '" data-mat="' + mc + '">' +
          '<option value="ready"' + (map[o.id][mc].st === 'ready' ? ' selected' : '') + '>到位</option>' +
          '<option value="wait"' + (map[o.id][mc].st === 'wait' ? ' selected' : '') + '>未到</option>' +
          '<option value="none"' + (map[o.id][mc].st === 'none' ? ' selected' : '') + '>无</option>' +
          '</select><input type="date" class="od-mt-at" data-id="' + o.id + '" data-mat="' + mc + '" value="' + esc(map[o.id][mc].at) + '" style="width:118px;font-size:11px"></td>').join('') +
        '</tr>').join('') + '</tbody></table></div>' +
      '<p class="err" id="od-mt-err"></p>' +
      '<div class="mfoot"><button class="btn" id="od-mt-no">取消</button><button class="btn primary" id="od-mt-save">💾 保存全部改动</button></div></div>';
    document.body.appendChild(dlg);
    const sum = () => {
      let kit = 0, lack = 0;
      const lackBy = {};
      for (const o of orders) {
        const ls = MATS.filter(mc => map[o.id][mc].st === 'wait');
        if (ls.length) { lack++; ls.forEach(mc => { lackBy[mc] = (lackBy[mc] || 0) + 1; }); }
        else kit++;
      }
      const per = MATS.map(mc => {
        let ok = 0, wait = 0, none = 0, soon = '';
        for (const o of orders) {
          const v = map[o.id][mc];
          if (v.st === 'ready') ok++;
          else if (v.st === 'wait') { wait++; if (v.at && (!soon || v.at < soon)) soon = v.at; }
          else none++;
        }
        return mc + ' 到位<b>' + ok + '</b> 未到<b>' + wait + '</b> 无<b>' + none + '</b>' + (soon ? '（最早 ' + soon + '）' : '');
      });
      dlg.querySelector('#od-mt-sum').innerHTML =
        '<b style="color:#389e0d">✅ 齐套 ' + kit + ' 单</b> · <b style="color:#d4380d">⚠ 缺料 ' + lack + ' 单</b>' +
        (lack ? '（' + Object.keys(lackBy).map(mc => mc + lackBy[mc] + '单').join('、') + '）' : '') + '<br>' + per.join('　|　');
    };
    /* 搜索 + 齐套筛选：只隐藏行不改 DOM 内容，未保存的改动不丢 */
    const doFilter = () => {
      const kw = dlg.querySelector('#od-mt-kw').value.trim().toLowerCase();
      const f = dlg.querySelector('#od-mt-filter').value;
      let n = 0;
      dlg.querySelectorAll('#od-mt-body tr').forEach(tr => {
        const o = orders.find(x => x.id === +tr.getAttribute('data-id'));
        const txt = (o.order_no + ' ' + o.address + ' ' + (o.due_date || '')).toLowerCase();
        const pass = (!kw || txt.indexOf(kw) >= 0) &&
          (!f || (f === 'kit' && odLackMats2(o).length === 0) || (f === 'lack' && odLackMats2(o).length > 0) ||
           (f === '外协' && map[o.id]['外协'].st === 'wait') || (f === '五金' && map[o.id]['五金'].st === 'wait'));
        tr.style.display = pass ? '' : 'none';
        if (pass) n++;
      });
      dlg.querySelector('#od-mt-count').textContent = '当前显示 ' + n + ' / ' + orders.length + ' 单';
    };
    const odLackMats2 = o => MATS.filter(mc => map[o.id][mc].st === 'wait');
    const visibleIds = () => Array.prototype.filter.call(dlg.querySelectorAll('#od-mt-body tr'),
      tr => tr.style.display !== 'none').map(tr => +tr.getAttribute('data-id'));
    const refreshCells = () => {
      dlg.querySelectorAll('.od-mt-r').forEach(el => {
        el.value = map[+el.getAttribute('data-id')][el.getAttribute('data-mat')].st;
      });
      dlg.querySelectorAll('.od-mt-at').forEach(el => {
        el.value = map[+el.getAttribute('data-id')][el.getAttribute('data-mat')].at;
      });
      sum(); doFilter();
    };
    dlg.querySelectorAll('.od-mt-r').forEach(el => {
      el.onchange = () => {
        const v = map[+el.getAttribute('data-id')][el.getAttribute('data-mat')];
        v.st = el.value; if (v.st === 'none') v.at = '';
        sum(); doFilter();
      };
    });
    dlg.querySelectorAll('.od-mt-at').forEach(el => {
      el.onchange = () => { map[+el.getAttribute('data-id')][el.getAttribute('data-mat')].at = el.value; sum(); };
    });
    dlg.querySelector('#od-mt-kw').oninput = doFilter;
    dlg.querySelector('#od-mt-filter').onchange = doFilter;
    dlg.querySelector('#od-mt-all').onchange = e => {
      const vis = visibleIds();
      dlg.querySelectorAll('.od-mt-ck').forEach(c => { c.checked = e.target.checked && vis.indexOf(+c.value) >= 0; });
    };
    const applyBatch = selOnly => {
      const mc = dlg.querySelector('#od-mt-mat').value, st = dlg.querySelector('#od-mt-ready').value, at = dlg.querySelector('#od-mt-at').value;
      const vis = visibleIds();
      const ids = selOnly
        ? Array.prototype.map.call(dlg.querySelectorAll('.od-mt-ck:checked'), c => +c.value).filter(id => vis.indexOf(id) >= 0)
        : vis;
      if (!ids.length) { toast('当前筛选结果为空，请先调整筛选或勾选订单', 1); return; }
      ids.forEach(id => {
        if (map[id]) { map[id][mc].st = st; map[id][mc].at = st === 'none' ? '' : (at || map[id][mc].at); }
      });
      refreshCells();
      toast('已应用 ' + ids.length + ' 单，点「保存全部改动」生效');
    };
    dlg.querySelector('#od-mt-apply-sel').onclick = () => applyBatch(true);
    dlg.querySelector('#od-mt-apply-all').onclick = () => applyBatch(false);
    dlg.querySelector('#od-mt-no').onclick = () => dlg.remove();
    dlg.querySelector('#od-mt-save').onclick = async () => {
      const btn = dlg.querySelector('#od-mt-save'); btn.disabled = true; btn.textContent = '⏳ 保存中…';
      try {
        let n = 0;
        for (const o of orders) {
          const next = map[o.id];
          let changed = false;
          for (const mc of MATS) {
            const old = odMatState(o, mc);
            if (next[mc].st !== old.st || (next[mc].st !== 'none' && next[mc].at !== old.at)) changed = true;
          }
          if (changed) {
            const payload = {};
            for (const mc of MATS) {
              payload[mc] = next[mc].st === 'none' ? { none: 1 }
                : { ready: next[mc].st === 'ready' ? 1 : 0, at: next[mc].at || '' };
            }
            await api('/api/orders/' + o.id, { method: 'PUT', json: { mat_ready: payload } });
            o.mat_ready = JSON.stringify(payload);   /* 同步内存，概览卡与缺料小标即时更新 */
            n++;
          }
        }
        dlg.remove(); toast('✅ 齐套到位已保存 ' + n + ' 单');
        if (onSaved) onSaved();
      } catch (e) { dlg.querySelector('#od-mt-err').textContent = e.message; btn.disabled = false; btn.textContent = '💾 保存全部改动'; }
    };
    sum(); doFilter();
  }
  const OD_FOLD_KEY = 'fms_od_fold_v2';   /* M1-107 新键：首次打开默认全收起，之后记住每次展开/收起，不被旧版全展开缓存挡住 */
  const SIDE_W_KEY = 'fms_side_w_v1';     /* M1-107 左侧菜单栏宽度记忆 */
  function odFoldState() { try { return JSON.parse(localStorage.getItem(OD_FOLD_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function odFoldSave(s) { try { localStorage.setItem(OD_FOLD_KEY, JSON.stringify(s)); } catch (e) { } }
  let readyKw = '', dlogKw = '', dlogAct = '';   /* M1-107 两个列表的筛选条件，重绘不丢 */
  let odRenderSeq = 0;   /* M1-86 异步渲染序号：旧调用回来后不再覆盖新页面/绑定旧按钮 */
  let pageRenderSeq = 0; /* M1-93 切页统一序号：showPage 每次切换自增，作废订单详情/系统设置等异步渲染 */
  let odListCache = null; /* M1-89 切页秒开：保留最近一次 /api/orders 结果，切回订单管理先直出表格、后台并行刷新 */
  const odSelected = new Set(); /* M1-105 勾选集合提升到模块级：从排版页「回订单管理并勾选本单」切页后仍保留 */
  let odDispatchDialogRef = null; /* M1-105 下发确认弹窗引用，供一键锁定后「直接下发本单」复用 */
  async function renderOrders(main) {
    const seq = ++odRenderSeq;
    const fold = odFoldState();
    let readyFold = fold.ready == null ? true : !!fold.ready;   /* M1-107 首次打开默认全收起，之后按记忆 */
    let listFold = fold.list == null ? true : !!fold.list;
    /* M1-103 批量下发选单：跨页/跨筛选保留已选集合 + 常用「待下发」快捷筛选 */
    let quickPick = '';
    main.innerHTML = '<h2>📋 订单管理</h2>' +
      '<p class="page-sub">按订单跟踪分流、排版、开料与打包状态；顶部三张概览卡可点击筛选对应订单，下方表格支持列宽拖拽（自动保存）。</p>' +
      '<div class="ov-row" id="od-overview"></div>' +
      '<div id="od-dispatch"></div>' +
      '<div id="od-ready"></div>' +
      '<div id="od-dispatch-log"></div>' +
      '<div class="od-fold-hd"><b id="od-list-title">📄 订单明细</b><button class="od-fold" id="od-list-fold">' + (listFold ? '展开 ▸' : '收起 ▾') + '</button></div>' +
      '<div id="od-list-body" class="' + (listFold ? 'od-fold-hidden' : '') + '">' +
      '<div class="toolbar">' +
      '<input id="od-kw" placeholder="搜订单号/客户/地址/设计师" style="width:220px">' +
      '<select id="od-status"><option value="">全部状态</option></select>' +
      '<select id="od-source"><option value="">全部来源</option><option value="import">导入订单</option><option value="manual">补单</option></select>' +
      '<select id="od-line"><option value="">全部产线</option><option value="split">✂ 分线</option><option value="saw">仅电子锯</option><option value="cnc">仅雕刻机</option><option value="none">未分流</option></select>' +
      '<button class="btn" id="od-refresh">🔍 查询</button>' +
      '<span style="flex:1"></span>' +
      '<button class="btn primary" id="od-new">＋ 新建补单</button>' +
      '<button class="btn" id="od-import">⬆ 导入清单建订单</button>' +
      '<button class="btn primary" id="od-dispatch-batch" title="勾选订单后批量下发车间，会记录时间与操作人">📤 下发车间</button>' +
      '<button class="btn" id="od-mat-table" title="一屏维护各订单材质到位与到货日期">📊 材质到位总表</button>' +
      '</div>' +
      '<div class="toolbar" style="padding:4px 0;gap:6px" id="od-quickpick">' +
      '<span class="hint">快捷筛选：</span>' +
      '<button class="btn sm on" data-pick="">全部</button>' +
      '<button class="btn sm" data-pick="routed">✅ 已定线</button>' +
      '<button class="btn sm" data-pick="ready">✅ 齐套可下</button>' +
      '<button class="btn sm" data-pick="never">📤 从未下发</button>' +
      '<button class="btn sm" data-pick="lack">⚠ 缺料</button>' +
      '<span style="flex:1"></span><span id="od-sel-bar" class="hint"></span>' +
      '</div>' +
      '<div class="card"><div class="info-bar">表头复选框可全选当前筛选结果（跨页），勾选会一直保留；右侧「操作」列固定不动，地址悬停可看全文。</div>' +
      '<div id="od-wrap" style="overflow-x:auto;-webkit-overflow-scrolling:touch">' +
      '<table class="tbl" id="od-tbl" style="min-width:1420px"><thead><tr>' +
      '<th data-k="ck" class="od-ck-col"><input type="checkbox" id="od-check-all" title="全选当前筛选结果（跨页）"></th>' +
      '<th data-k="no">订单号</th><th data-k="cus">客户</th><th data-k="addr">地址 / 开料提醒</th>' +
      '<th data-k="dsg">设计师</th><th data-k="st">状态</th>' +
      '<th data-k="due" class="od-sortable" title="点击按交期排序（无交期排最后）"><span id="od-due-arrow">↕</span> 交期</th>' +
      '<th data-k="line">产线 / 开料</th>' +
      '<th data-k="area">总面积</th><th data-k="time">更新时间</th><th data-k="ops">操作</th>' +
      '</tr></thead><tbody><tr><td colspan="11">加载中…</td></tr></tbody></table></div>' +
      '<div class="toolbar" id="od-pager" style="border-top:1px solid #f0f0f0;padding-top:8px"></div></div></div>';
    /* M1-86 折叠按钮统一事件委托（赋值式覆盖，不累积监听、不依赖旧按钮引用） */
    main.onclick = e => {
      const btn = e.target && e.target.closest && e.target.closest('.od-fold');
      if (!btn || !main.contains(btn)) return;
      if (btn.id === 'od-list-fold') {
        listFold = !listFold;
        const f = odFoldState(); f.list = listFold; odFoldSave(f);
        const body = document.getElementById('od-list-body');
        if (body) {
          body.classList.toggle('od-fold-hidden', listFold);
          btn.textContent = listFold ? '展开 ▸' : '收起 ▾';
        } else renderOrders(main);   /* 容器被异步重建时重绘，绝不再 null.classList */
        return;
      }
      if (btn.id === 'od-ready-fold') {
        readyFold = !readyFold;
        const f = odFoldState(); f.ready = readyFold; odFoldSave(f);
        renderReadyList(computeDispatch(orders));   /* 按折叠状态整块重绘，按钮文字与显隐永一致 */
        return;
      }
      if (btn.id === 'od-dlog-fold') {
        const f = odFoldState(); f.dlog = !f.dlog; odFoldSave(f);
        renderDispatchLog();
      }
    };
    const sel = document.getElementById('od-status');
    sel.innerHTML = '<option value="">全部状态</option>' + ['已导入', '排版中', '已出料单', '生产中', '开料完成', '车间生产', '打包中', '已全部打包', '已发货', '已取消'].map(s => '<option>' + s + '</option>').join('');
    const canDetail = ['admin', 'designer', 'sales'].includes(me.role);   // M1-61 详情权限：车间/打包不可进
    let canEditDesigner = false;
    let orders = [], routeConfirmed = [], page = 1, quickFilter = null, dueSort = null, size = parseInt(localStorage.getItem(OD_SIZE_KEY) || '10', 10) || 10;
    if (![10, 20, 50, 100].includes(size)) size = 10;

    /* 概览统计卡：电子锯/雕刻机已开与剩余 + 未开完/已开完筛选按钮，点击卡片/按钮筛选对应订单 */
    /* M1-73 概览卡=车间手上的活 + 下发看板=我手上的活；两者点击按钮均筛出下方订单明细 */
    let ovSets = {};
    function applyFilter(f) {
      quickFilter = quickFilter === f ? null : f;
      page = 1; renderOverview(); renderPage();
    }
    function bindFilterBtns(box) {
      box.querySelectorAll('.ov-fbtn, .dp-btn').forEach(b => {
        b.onclick = (e) => { e.stopPropagation(); applyFilter(b.getAttribute('data-f')); };
      });
    }
    function renderDispatch(v) {
      const box = document.getElementById('od-dispatch');
      if (!box) return;
      const todo = orders.filter(o => !odDelivered(o));
      const readyOrders = orders.filter(o => o.status === '已出料单');
      /* 按材质拆（合并两条产线）：已出料单中同一材质的到位与等大板单数/张数 */
      const matStat = {};
      for (const o of readyOrders) {
        for (const kind of ['saw', 'cnc']) {
          const s = odRouteStat(o, kind);
          for (const mc in s.mats) {
            const m = s.mats[mc];
            if (m.sheetTotal <= 0 || odMatNone(o, mc)) continue;
            const d = matStat[mc] || (matStat[mc] = { ok: [], wait: [], okSheets: 0, waitSheets: 0, waitDays: 0 });
            const id = o.order_no || o.id;
            if (odMatReady(o, mc)) {
              if (d.ok.indexOf(id) < 0) d.ok.push(id);
              d.okSheets += m.sheetTotal;
            } else {
              if (d.wait.indexOf(id) < 0) d.wait.push(id);
              d.waitSheets += m.sheetTotal;
              const at = odMatArrival(o, mc);
              if (at) { const days = Math.max(0, Math.floor((Date.now() - new Date(at + 'T00:00:00').getTime()) / 86400000)); d.waitDays = Math.max(d.waitDays, days); }
            }
          }
        }
      }
      /* M1-76 B：老格式排版（cut_stats 仅 groups、无产线段/材质明细）兜底按 groups 材质拆，
         消除「已排好可交车间 N 单」与「暂无材质数据」自相矛盾；只补显示与筛选，不改统计源与导出 */
      for (const o of readyOrders) {
        if (odRouteStat(o, 'saw').sheetTotal > 0 || odRouteStat(o, 'cnc').sheetTotal > 0) continue;
        const cs = parseCutStatsRaw(o);
        if (!cs || !Array.isArray(cs.groups) || !cs.groups.length) continue;
        const gm = {};
        for (const g of cs.groups) {
          const mat = String(g.material || (g.key || '').split('|')[1] || '').trim();
          if (!mat || /^\d+(\.\d+)?$/.test(mat)) continue;
          const mc = odMatClass(mat);
          gm[mc] = (gm[mc] || 0) + (+g.total || (Array.isArray(g.sheets) ? g.sheets.length : 0));
        }
        const id = o.order_no || o.id;
        for (const mc in gm) {
          if (gm[mc] <= 0) continue;
          const d = matStat[mc] || (matStat[mc] = { ok: [], wait: [], okSheets: 0, waitSheets: 0, waitDays: 0 });
          if (odMatReady(o, mc)) {
            if (d.ok.indexOf(id) < 0) d.ok.push(id);
            d.okSheets += gm[mc];
          } else {
            if (d.wait.indexOf(id) < 0) d.wait.push(id);
            d.waitSheets += gm[mc];
            const at = odMatArrival(o, mc);
            if (at) { const days = Math.max(0, Math.floor((Date.now() - new Date(at + 'T00:00:00').getTime()) / 86400000)); d.waitDays = Math.max(d.waitDays, days); }
          }
        }
      }
      const traced = orders.filter(o => odLockLog(o).some(t => t.act === 'unlock' || t.act === 'saw'));
      ovSets['q-todo'] = todo.map(o => o.order_no || o.id);
      ovSets['q-ready-order'] = readyOrders.map(o => o.order_no || o.id);
      ovSets['q-trace'] = traced.map(o => o.order_no || o.id);
      const chips = ['混油', '木皮', '免漆', '其它'].filter(k => matStat[k]);
      const matHtml = chips.map(k => {
        const d = matStat[k];
        const okBtn = d.ok.length ? '<button class="dp-btn' + (quickFilter === 'q-mat-ready-' + k ? ' on' : '') + '" data-f="q-mat-ready-' + k + '">' + k + ' 可开 <b>' + d.ok.length + '</b> 单 / ' + d.okSheets + ' 张</button>' : '';
        const wtBtn = d.wait.length ? '<button class="dp-btn warn' + (quickFilter === 'q-mat-wait-' + k ? ' on' : '') + '" data-f="q-mat-wait-' + k + '">' + k + ' 等大板 <b>' + d.wait.length + '</b> 单 / ' + d.waitSheets + ' 张' + (d.waitDays ? '（已等' + d.waitDays + '天）' : '') + '</button>' : '';
        if (d.ok.length) ovSets['q-mat-ready-' + k] = d.ok;
        if (d.wait.length) ovSets['q-mat-wait-' + k] = d.wait;
        return okBtn + wtBtn;
      }).join('');
      /* M1-83 按材质按钮左移与留痕按钮同行，省一整行并消除右侧大片空白 */
      box.innerHTML =
        '<div class="dp-bar">' +
          '<div class="dp-row">' +
            '<button class="dp-btn big' + (quickFilter === 'q-todo' ? ' on' : '') + '" data-f="q-todo">待我排版 <b>' + todo.length + '</b> 单</button>' +
            '<button class="dp-btn big ok' + (quickFilter === 'q-ready-order' ? ' on' : '') + '" data-f="q-ready-order">已排好可交车间 <b>' + readyOrders.length + '</b> 单</button>' +
            '<button class="dp-btn' + (quickFilter === 'q-trace' ? ' on' : '') + '" data-f="q-trace">车间调整留痕 <b>' + traced.length + '</b> 单</button>' +
            '<span class="dp-hint">按材质</span>' +
            (matHtml || '<span class="dp-hint">暂无已定稿订单的材质明细（老排版未记录材质分组）</span>') +
          '</div>' +
        '</div>';
      bindFilterBtns(box);
    }
    function renderOverview() {
      const box = document.getElementById('od-overview');
      if (!box) return;
      const v = odOverview(orders);
      ovSets = {};
      const lineCard = (kind, title, icon) => {
        const L = v[kind];
        const f = k => kind + '-' + k;
        const set = (k, arr) => { ovSets[f(k)] = arr; return '<button class="ov-fbtn' + (quickFilter === f(k) ? ' on' : '') + '" data-f="' + f(k) + '">' +
          ({ pend: '可下', working: '正在下', wait: '等大板', done: '✅ 已开完' })[k] + ' ' + arr.length + ' 单</button>'; };
        const matRow = () => {
          const parts = ['木皮', '混油', '免漆', '其它'].filter(k => L.mats[k] && L.mats[k].fpart > 0)
            .map(k => k + ' <b>' + L.mats[k].fpartCut.toFixed(1) + '</b>/' + L.mats[k].fpart.toFixed(1) + (L.mats[k].ready ? '' : '⏳'));
          /* M1-83 板件成品面积（已开/总），避免 0.0/4.8 被误读成已开比总数大 */
          return parts.length ? '<div class="ov-mats">已开/总板件成品面积（㎡）：' + parts.join(' · ') + '</div>' : '';
        };
        /* M1-76 隐藏老排版/待排版兼容提示行（.ov-extra），避免挤占概览卡首屏；统计口径与筛选不变 */
        return '<div class="ov-card' + (quickFilter === kind ? ' on' : '') + '" data-ov="' + kind + '" title="点击筛选该产线手上未开完的订单">' +
          '<div class="ov-top"><span class="ov-title">' + icon + ' ' + title + '</span><span class="ov-num">' + Math.round(L.leftSheets) + ' <small style="font-size:12px;font-weight:normal;color:#8593a4">张 / ' + L.leftFPart.toFixed(1) + ' ㎡ 还剩</small></span></div>' +
          '<div class="ov-sub">可下 <b>' + L.pend.sheets + '</b> 张 · 正在下 <b>' + L.working.sheets + '</b> 张（已开 ' + L.ready.sheetsCut + ' 张） · 等大板 <span class="warn">' + L.waiting.sheets + '</span> 张</div>' +
          matRow() +
          '<div class="ov-btns">' + set('pend', L.pend.orders) + set('working', L.working.orders) + set('wait', L.waiting.orders) + set('done', L.done.orders) + '</div>' +
        '</div>';
      };
      ovSets['saw'] = v.saw.pendingOrders; ovSets['cnc'] = v.cnc.pendingOrders;
      const active = orders.filter(o => o.status !== '已发货' && o.status !== '已取消');
      /* M1-76 A：在手订单清单简化为一行单数，省首屏高度 */
      const ovList = active.length
        ? '<div class="ov-list">在手 <b>' + active.length + '</b> 单</div>'
        : '<div class="ov-list">暂无进行中的订单</div>';
      const prod = (v.status['生产中'] || 0) + (v.status['车间生产'] || 0);
      const done = (v.status['开料完成'] || 0) + (v.status['已发货'] || 0);
      box.innerHTML =
        '<div class="ov-card' + (quickFilter === null ? ' on' : '') + '" data-ov="all" title="点击显示全部订单">' +
          '<div class="ov-top"><span class="ov-title">📋 订单总览</span><span class="ov-num">' + v.total + ' <small style="font-size:12px;font-weight:normal;color:#8593a4">单</small></span></div>' +
          '<div class="ov-sub">生产中 <b>' + prod + '</b>　已开料完成/已发货 <span class="ok">' + done + '</span>　已导入 ' + (v.status['已导入'] || 0) + '</div>' +
          ovList +
        '</div>' +
        lineCard('saw', '电子锯开料', '🪚') +
        lineCard('cnc', '雕刻机开料', '🪛');
      box.querySelectorAll('.ov-card').forEach(c => {
        c.onclick = () => applyFilter(c.getAttribute('data-ov') === 'all' ? null : c.getAttribute('data-ov'));
      });
      bindFilterBtns(box);
      renderDispatch(v);
      renderReadyList(computeDispatch(orders, v));
      renderDispatchLog();
    }
    /* M1-74 可见的「📋 可下清单（建议优先级）」：直接列出当前可开订单，附交期/到位材质/产线/在手负载/建议原因，
       不混入等大板；点「定位」在下方表格筛出该单，点「详情」进排产卡。纯显示层，不改状态与导出链 */
    function renderReadyList(disp) {
      const box = document.getElementById('od-ready');
      if (!box) return;
      const L = disp.load;
      const loadTxt = '车间在手：🪚 电子锯 ' + L.saw.orders + ' 单 / ' + L.saw.sheets + ' 张 / ' + L.saw.part.toFixed(1) +
        ' ㎡ · 🪛 雕刻机 ' + L.cnc.orders + ' 单 / ' + L.cnc.sheets + ' 张 / ' + L.cnc.part.toFixed(1) + ' ㎡';
      const all = disp.pend || [];
      /* M1-107 可下清单搜索：只过滤显示行，不改变顶部统计与车间在手口径；每次重绘按最新 readyKw 重算 */
      function bodyHtml() {
        const kw = readyKw.trim().toLowerCase();
        const items = kw ? all.filter(it => [it.id, it.order && it.order.order_no, it.order && it.order.address,
          it.order && it.order.customer, it.mat, it.routeName, it.reason]
          .some(v => String(v || '').toLowerCase().includes(kw))) : all;
        const body = items.length
          ? '<div style="overflow-x:auto"><table class="tbl od-ready-tbl"><thead><tr>' +
            '<th>建议</th><th>地址</th><th>交期</th><th>到位材质</th><th>产线</th><th>大板</th><th>板件成品面积</th><th>排活依据</th><th>操作</th>' +
            '</tr></thead><tbody>' + items.map(it => {
              const addr = it.order.address || it.id;
              return '<tr><td><span class="od-advice' + (it.days != null && it.days <= 2 ? ' urgent' : it.days == null ? ' none' : '') + '">' + it.tag + '</span></td>' +
                '<td title="' + esc(addr) + '"><span class="od-ready-addr">' + esc(addr) + '</span></td>' +
                '<td>' + (it.due ? '<span class="od-due-badge ' + odDueInfo(it.order).cls + '">' + esc(it.due) + '</span>' : '<span class="hint">未设</span>') + '</td>' +
                '<td>✅ ' + esc(it.mat) + (it.waitMats && it.waitMats.length ? '<div class="od-ready-waitmat">另等大板：' + esc(it.waitMats.join('/')) + '</div>' : '') + '</td><td>' + it.routeName + '</td><td><b>' + it.sheets + '</b> 张</td>' +
                '<td>' + it.part.toFixed(1) + ' ㎡</td><td class="od-reason">' + esc(it.reason) + '</td>' +
                '<td><a class="lnk" data-locate="' + esc(addr) + '">定位</a>' +
                (canDetail ? ' <a class="lnk" data-open-id="' + it.order.id + '">详情</a>' : '') + '</td></tr>';
            }).join('') +
            '</tbody></table></div>'
          : '<p class="hint" style="margin:8px 0">' + (kw ? '没有匹配「' + esc(readyKw) + '」的可下订单 — 清空搜索词试试。' : '当前没有可下的订单（只有「已交车间 + 大板到位 + 尚未开料」的才进这里）。') + '</p>';
        const waitTip = disp.wait.length
          ? '<div class="od-ready-wait">⏳ 另有 ' + disp.wait.length + ' 条等大板（不进可下）：' +
            disp.wait.slice(0, 6).map(w => esc(w.id) + '·' + esc(w.mat) +
              (w.at ? '（到货 ' + esc(w.at) + (w.waitDays ? '，已等' + w.waitDays + '天' : '') + '）' : '')).join('、') +
            (disp.wait.length > 6 ? ' 等' : '') + '</div>'
          : '';
        return body + waitTip;
      }
      function bindBody() {
        /* M1-86 折叠按钮由 renderOrders 的 main.onclick 统一委托处理，避免局部重绘后按钮引用失效 */
        box.querySelectorAll('a[data-locate]').forEach(a => {
          a.onclick = () => { document.getElementById('od-kw').value = a.getAttribute('data-locate'); page = 1; renderPage(); };
        });
        box.querySelectorAll('a[data-open-id]').forEach(a => {
          a.onclick = () => renderOrderDetail(main, +a.getAttribute('data-open-id'));
        });
      }
      box.innerHTML = '<div class="od-ready' + (readyFold ? ' folded' : '') + '"><div class="od-ready-head"><b>📋 可下清单（建议优先级）' +
        '<span class="hint" style="font-weight:normal">可下 ' + all.length + ' 单</span></b>' +
        '<span class="od-ready-load">' + loadTxt + '</span>' +
        '<input id="od-ready-kw" class="od-mini-kw" placeholder="搜地址/订单号/材质/产线" value="' + esc(readyKw) + '">' +
        '<button class="od-fold" id="od-ready-fold">' + (readyFold ? '展开 ▸' : '收起 ▾') + '</button></div>' +
        '<div id="od-ready-body" class="' + (readyFold ? 'od-fold-hidden' : '') + '">' + bodyHtml() + '</div></div>';
      bindBody();
      const kwInp = document.getElementById('od-ready-kw');
      if (kwInp) kwInp.oninput = function () {
        readyKw = this.value;
        const bd = document.getElementById('od-ready-body');
        if (bd) { bd.innerHTML = bodyHtml(); bindBody(); }   /* 只重绘表格体，输入焦点不丢 */
      };
    }

    /* 列宽：有保存过就按保存的宽度锁定布局；表头右缘拖拽可调，松手自动保存（独立键，不碰开料排版选单页） */
    (function applyOdColWidths() {
      const saved = odSavedColw();
      const tbl = document.getElementById('od-tbl');
      const keys = Array.prototype.map.call(tbl.querySelectorAll('thead th'), th => th.getAttribute('data-k'));
      if (keys.some(k => saved[k])) {
        let cg = tbl.querySelector('colgroup');
        if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
        cg.innerHTML = keys.map(k => '<col style="width:' + (saved[k] ? saved[k] + 'px' : 'auto') + '">').join('');
        tbl.style.tableLayout = 'fixed';
      }
      tbl.querySelectorAll('thead th').forEach(th => {
        const grip = document.createElement('div');
        grip.className = 'col-grip'; grip.title = '拖动调整列宽（自动保存）';
        if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative'; th.appendChild(grip);
        grip.addEventListener('mousedown', function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          const ths = Array.prototype.slice.call(tbl.querySelectorAll('thead th'));
          const idx = ths.indexOf(th);
          const startWidths = ths.map(t => t.getBoundingClientRect().width);
          let cg = tbl.querySelector('colgroup');
          if (!cg) { cg = document.createElement('colgroup'); tbl.insertBefore(cg, tbl.firstChild); }
          cg.innerHTML = startWidths.map(w => '<col style="width:' + w + 'px">').join('');
          tbl.style.tableLayout = 'fixed';
          const startX = ev.clientX, startW = startWidths[idx];
          function move(e2) { const w = Math.max(40, startW + (e2.clientX - startX)); cg.children[idx].style.width = w + 'px'; }
          function up() {
            document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
            const w = odSavedColw();
            keys.forEach((k, i) => { w[k] = Math.round(parseFloat(cg.children[i].style.width) || startWidths[i]); });
            try { localStorage.setItem(OD_COLW_KEY, JSON.stringify(w)); } catch (e) { }
            toast('列宽已保存');
          }
          document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
        });
      });
    })();
    /* M1-74 点「交期」表头切换升序/降序/默认，无交期始终排最后；不重建表头、不影响列宽拖拽 */
    const dueTh = document.querySelector('#od-tbl thead th[data-k="due"]');
    if (dueTh) dueTh.onclick = e => {
      if (e.target.closest && e.target.closest('.col-grip')) return;
      dueSort = dueSort === 'asc' ? 'desc' : dueSort === 'desc' ? null : 'asc';
      const arrow = document.getElementById('od-due-arrow');
      if (arrow) arrow.textContent = dueSort === 'asc' ? '↑' : dueSort === 'desc' ? '↓' : '↕';
      page = 1; renderPage();
    };

    function odUpdateSelBar() {
      const bar = document.getElementById('od-sel-bar');
      if (!bar) return;
      const n = odSelected.size;
      bar.innerHTML = n ? '已选 <b style="color:#2f6fed">' + n + '</b> 单 <a class="lnk" id="od-sel-clear">清空选择</a>' : '';
      const clr = document.getElementById('od-sel-clear');
      if (clr) clr.onclick = () => { odSelected.clear(); renderPage(); };
    }
    function filtered() {
      const kw = document.getElementById('od-kw').value.trim().toLowerCase();
      const status = sel.value, source = document.getElementById('od-source').value, line = document.getElementById('od-line').value;
      let rows = orders.filter(o => {
        /* M1-73 所有看板按钮统一走 ovSets（状态/材质/留痕同源，避免各自一套口径） */
        if (quickFilter && ovSets[quickFilter] && ovSets[quickFilter].indexOf(o.order_no || o.id) < 0) return false;
        if (kw && !((o.order_no || '').toLowerCase().includes(kw) || (o.customer || '').toLowerCase().includes(kw) ||
          (o.address || '').toLowerCase().includes(kw) || (o.designer || '').toLowerCase().includes(kw))) return false;
        if (status && o.status !== status) return false;
        if (source && o.source !== source) return false;
        /* M1-103 快捷筛选：按定线/齐套/未下发/缺料快速圈定要下发的单 */
        if (quickPick === 'routed' && !(routeConfirmed || []).includes(o.id)) return false;
        if (quickPick === 'ready' && (!(routeConfirmed || []).includes(o.id) || odLackMats(o).length || !odCanDispatch(o) || odDispatched(o))) return false;
        if (quickPick === 'never' && (!odCanDispatch(o) || odLockLog(o).some(t => t.act === 'dispatch'))) return false;
        if (quickPick === 'lack' && !odLackMats(o).length) return false;
        if (line) {
          const L = lineInfo(o);
          if (line === 'split' && !L.split) return false;
          if (line === 'saw' && !(L.saw > 0 && L.cnc === 0)) return false;
          if (line === 'cnc' && !(L.cnc > 0 && L.saw === 0)) return false;
          if (line === 'none' && !(L.saw === 0 && L.cnc === 0)) return false;
        }
        return true;
      });
      /* M1-74「可下」按钮与「📋 可下清单」同序：交期优先→同交期产线在手较轻者优先（无交期排后）；
         一单一单排版出 SAW 不变。显式点交期表头排序时以表头为准 */
      if (quickFilter && (quickFilter.indexOf('-pend') > 0 || quickFilter.indexOf('q-mat-ready-') === 0)) {
        const disp = computeDispatch(orders), best = {};
        for (const it of disp.pend) {
          const k = it.id, cur = best[k];
          if (!cur || (it.due || '9999-99-99') < (cur.due || '9999-99-99') ||
            ((it.due || '9999-99-99') === (cur.due || '9999-99-99') && it.loadSheets < cur.loadSheets)) best[k] = it;
        }
        rows.sort((a, b) => {
          const ka = best[a.order_no || a.id], kb = best[b.order_no || b.id];
          const da = ka ? (ka.due || '9999-99-99') : '9999-99-99', db = kb ? (kb.due || '9999-99-99') : '9999-99-99';
          if (da !== db) return da < db ? -1 : 1;
          const la = ka ? ka.loadSheets : 1e9, lb = kb ? kb.loadSheets : 1e9;
          return la - lb;
        });
      }
      if (dueSort) {
        const withDue = rows.filter(o => o.due_date), noDue = rows.filter(o => !o.due_date);
        withDue.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0) * (dueSort === 'asc' ? 1 : -1));
        rows = withDue.concat(noDue);
      }
      return rows;
    }
    function renderPage() {
      const rows = filtered();
      const pages = Math.max(1, Math.ceil(rows.length / size));
      if (page > pages) page = pages;
      const slice = rows.slice((page - 1) * size, page * size);
      const tb = document.querySelector('#od-tbl tbody');
      if (!rows.length) { tb.innerHTML = '<tr><td colspan="11" class="empty">' +
        (quickFilter === 'saw' || quickFilter === 'saw-pend' ? '🪚 电子锯暂无可下的订单' :
         quickFilter === 'saw-working' ? '🪚 电子锯暂无正在下的订单' :
         quickFilter === 'saw-wait' ? '🪚 电子锯暂无等大板的订单' :
         quickFilter === 'saw-done' ? '🪚 电子锯暂无已开完的订单' :
         quickFilter === 'cnc' || quickFilter === 'cnc-pend' ? '🪛 雕刻机暂无可下的订单' :
         quickFilter === 'cnc-working' ? '🪛 雕刻机暂无正在下的订单' :
         quickFilter === 'cnc-wait' ? '🪛 雕刻机暂无等大板的订单' :
         quickFilter === 'cnc-done' ? '🪛 雕刻机暂无已开完的订单' :
          (orders.length ? '没有符合条件的订单 — 换个筛选条件试试' : '还没有订单 — 点右上角「导入清单建订单」或「新建补单」')) +
        '</td></tr>'; }
      else tb.innerHTML = slice.map(o => {
        return '<tr data-id="' + o.id + '">' +
          '<td class="od-ck-col"><input type="checkbox" class="od-ck" value="' + o.id + '"' + (odSelected.has(o.id) ? ' checked' : '') + '></td>' +
          '<td title="' + esc(o.order_no) + '"><b>' + esc(o.order_no) + '</b>' +
            (o.source === 'manual' ? ' <span class="tag orange">补单</span>' : '') + '</td>' +
          '<td title="' + esc(o.customer) + '">' + esc(o.customer) + '</td>' +
          '<td class="od-addr-cell"><div class="od-addr-line" title="' + esc(o.address) + '">' +
            (o.address ? esc(o.address) : '<span class="hint">—</span>') + '</div>' +
            '<div class="od-addr-remind">' + odRemindHtml(o, ['admin', 'designer'].includes(me.role)) + '</div></td>' +
          '<td>' + (canEditDesigner
            ? '<span class="od-dsg-edit" data-act="designer" title="点击修改设计师">' + (o.designer ? esc(o.designer) : '<span class="hint">—</span>') + '</span>'
            : (o.designer ? esc(o.designer) : '<span class="hint">—</span>')) + '</td>' +
          '<td><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span>' + odRowExtras(o, routeConfirmed) + '</td>' +
          '<td>' + odDueCell(o) + '</td>' +
          '<td>' + lineCell(o) + '</td>' +
          '<td>' + areaCell(o) + '</td>' +
          '<td>' + fmtTime(o.status_at) + '</td>' +
          '<td class="od-ops-cell">' + (odCutLocked(o)
            ? '<a class="lnk od-route-locked" data-act="routelock" title="该单已开料，重新定线会使已开板件与新版清单对不上；确需调整请先取消对应完成标记（每步留痕）">🔒 已开料禁改</a>'
            : '<a class="lnk" data-act="route" title="读取本单原始清单，调整电子锯/雕刻机去向后确认定线">⚙️ 定产线</a>') +
            (canDetail ? '<a class="lnk" data-act="open">详情</a>' : '') +
            (odCanDispatch(o) ? '<a class="lnk od-dsp-lnk" data-act="dispatch" title="下发车间并记交接时间">📤 下发</a>' : '') +
            (odCanUndoDispatch(o) ? '<a class="lnk od-undo-lnk" data-act="dispatchundo" title="撤回下发（无需密码，自动留痕）">↺ 撤回</a>' : '') +
            '</td></tr>';
      }).join('');
      tb.querySelectorAll('[data-act=remind]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (o) odRemindDialog(o, () => load());
        };
      });
      tb.querySelectorAll('a[data-act=open]').forEach(a => {
        a.onclick = () => showPage('orderDetail', parseInt(a.closest('tr').getAttribute('data-id'), 10));
      });
      tb.querySelectorAll('a[data-act=routelock]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          const why = [];
          if (o && o.saw_done) why.push('电子锯已完成');
          if (o && o.cnc_cut) why.push('雕刻机已开料');
          toast('该单已开料（' + (why.join('、') || '已有大板标记已开') + '），禁止重新定线——防止已开板件与新版清单对不上、重复开料。确需调整：先取消对应完成标记（每步留痕），再重新定线。', 1);
        };
      });
      tb.querySelectorAll('a[data-act=route]').forEach(a => {
        /* M1-82 修复：回调必须整页重进订单管理，不能直接调订单页局部 renderPage——
           此刻 DOM 还在清单转换页，#od-kw 等筛选框不存在，读 .value 会报 null 并把已成功的定线误报成失败 */
        /* M1-104 确认定线后直达该订单详情，省去回列表再搜索 */
        a.onclick = () => {
          const id = parseInt(a.closest('tr').getAttribute('data-id'), 10);
          openOrderRoute(id, () => showPage('orderDetail', id));
        };
      });
      tb.querySelectorAll('[data-act=designer]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (o) odDesignerDialog(o, renderPage);
        };
      });
      /* M1-90 交期列表直选锁定（无需密码）+ 独立密码解锁 */
      tb.querySelectorAll('[data-act=duelock]').forEach(btn => {
        btn.onclick = async () => {
          const tr = btn.closest('tr'), o = orders.find(x => x.id === parseInt(tr.getAttribute('data-id'), 10));
          const inp = tr.querySelector('.od-due-inp');
          if (!o || !inp) return;
          if (!inp.value) { toast('请先选择交期日期', 1); return; }
          try {
            const d = await api('/api/orders/' + o.id + '/due-lock', { method: 'POST', json: { due_date: inp.value } });
            o.due_date = inp.value; o.lock_trace = JSON.stringify(d.lock_trace || []);
            toast('交期已锁定：' + inp.value);
            renderPage();
          } catch (e) { toast('锁定失败：' + e.message, 1); }
        };
      });
      tb.querySelectorAll('[data-act=dueunlock]').forEach(a => {
        a.onclick = async () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (!o) return;
          let cfg = { configured: false };
          try { cfg = await api('/api/settings/due-unlock-password'); } catch (e) { }
          const dlg = document.createElement('div');
          dlg.className = 'modal-mask';
          dlg.innerHTML = '<div class="modal" style="min-width:420px"><h3>🔓 解锁交期</h3>' +
            '<p class="hint">订单 <b>' + esc(o.order_no) + '</b> 当前交期 <b>' + esc(o.due_date || '—') + '</b>。' +
            (cfg.configured ? '请输入<b>交期解锁密码</b>（与登录密码、管理员账号无关）。' : '尚未设置交期解锁密码，点确认即可解锁。') + '</p>' +
            (cfg.configured ? '<label>交期解锁密码</label><input id="od-dup-inp" type="password" autocomplete="off">' : '') +
            '<p class="err" id="od-dup-err"></p>' +
            '<div class="mfoot"><button class="btn" id="od-dup-no">取消</button><button class="btn primary" id="od-dup-ok">确认解锁</button></div></div>';
          document.body.appendChild(dlg);
          dlg.querySelector('#od-dup-no').onclick = () => dlg.remove();
          dlg.querySelector('#od-dup-ok').onclick = async () => {
            const pwd = dlg.querySelector('#od-dup-inp') ? dlg.querySelector('#od-dup-inp').value : '';
            const err = dlg.querySelector('#od-dup-err');
            try {
              const d = await api('/api/orders/' + o.id + '/due-unlock', { method: 'POST', json: { password: pwd } });
              o.lock_trace = JSON.stringify(d.lock_trace || []);
              dlg.remove(); toast('交期已解锁，可重新选择日期并锁定');
              renderPage();
            } catch (e) { err.textContent = e.message; }
          };
          const inp = dlg.querySelector('#od-dup-inp'); if (inp) inp.focus();
        };
      });
      tb.querySelectorAll('[data-act=dispatch]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (o) odDispatchDialog([o]);
        };
      });
      tb.querySelectorAll('[data-act=dispatchundo]').forEach(a => {
        a.onclick = () => {
          const o = orders.find(x => x.id === parseInt(a.closest('tr').getAttribute('data-id'), 10));
          if (o) odUndoDispatchOne(o);
        };
      });
      /* M1-103 勾选跨页/跨筛选保留，表头复选框全选当前筛选结果 */
      tb.querySelectorAll('.od-ck').forEach(c => {
        c.onchange = () => { const id = parseInt(c.value, 10); if (c.checked) odSelected.add(id); else odSelected.delete(id); odUpdateSelBar(); };
      });
      const ckAll = document.getElementById('od-check-all');
      if (ckAll) {
        const vis = filtered(), allSel = vis.length > 0 && vis.every(o => odSelected.has(o.id));
        ckAll.checked = allSel;
        ckAll.indeterminate = !allSel && vis.some(o => odSelected.has(o.id));
        ckAll.onchange = () => {
          filtered().forEach(o => { if (ckAll.checked) odSelected.add(o.id); else odSelected.delete(o.id); });
          renderPage();
        };
      }
      odUpdateSelBar();
      const pg = document.getElementById('od-pager');
      if (!orders.length) { pg.innerHTML = ''; return; }
      pg.innerHTML =
        '<button class="btn sm" id="od-prev"' + (page <= 1 ? ' disabled' : '') + '>⬅ 上一页</button>' +
        '<span>第 ' + page + ' / ' + pages + ' 页 · 共 ' + rows.length + ' 单</span>' +
        '<button class="btn sm" id="od-next"' + (page >= pages ? ' disabled' : '') + '>下一页 ➡</button>' +
        '<span style="flex:1"></span>' +
        '<label>每页 <select id="od-size">' + [10, 20, 50, 100].map(n => '<option' + (n === size ? ' selected' : '') + '>' + n + '</option>').join('') + '</select> 单</label>';
      document.getElementById('od-prev').onclick = () => { page--; renderPage(); };
      document.getElementById('od-next').onclick = () => { page++; renderPage(); };
      document.getElementById('od-size').onchange = e => {
        size = parseInt(e.target.value, 10); page = 1;
        try { localStorage.setItem(OD_SIZE_KEY, String(size)); } catch (er) { }
        renderPage();
      };
    }
    /* M1-89 渲染分级：查询/筛选时先出表格，下一帧再补概览卡/下发看板/可下清单，缩短等待感 */
    const load = async () => {
      const lseq = odRenderSeq;
      const d = await api('/api/orders');
      if (lseq !== odRenderSeq) return;   /* 页面已重渲染，丢弃过期响应 */
      odListCache = d;
      orders = d.orders || []; routeConfirmed = d.route_confirmed || []; page = 1;
      renderPage();
      setTimeout(() => { if (lseq === odRenderSeq) renderOverview(); }, 0);
    };
    document.getElementById('od-refresh').onclick = () => load().catch(e => toast(e.message, 1));
    for (const id of ['od-kw', 'od-status', 'od-source', 'od-line']) document.getElementById(id).onchange = () => load().catch(e => toast(e.message, 1));
    document.getElementById('od-new').onclick = () => orderDialog(null);
    document.getElementById('od-import').onclick = () => importListDialog();
    /* M1-90 下发车间：二次确认弹窗 + 批量下发 + 台账与撤回（无需密码、全程留痕） */
    function odApplyDispatchResult(d) {
      (d.results || []).forEach(r => {
        const o = orders.find(x => x.id === r.id);
        if (o && r.ok) { o.status = r.status; o.lock_trace = JSON.stringify(r.lock_trace || []); }
      });
      renderOverview(); renderPage();
    }
    /* M1-111 下发即视为料已到：把该单缺的材质自动标记为已到（今天），走既有 PUT 接口 */
    async function odAutoMatReady(o, lack) {
      let cur = {};
      try { cur = JSON.parse(o.mat_ready || '{}') || {}; } catch (e) { }
      const t = new Date();
      const today = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
      lack.forEach(m => { cur[m] = Object.assign({}, cur[m] || {}, { ready: 1, at: today }); });
      const s = JSON.stringify(cur);
      await api('/api/orders/' + o.id, { method: 'PUT', json: { mat_ready: s } });
      o.mat_ready = s;
      if (odListCache && odListCache.orders) {
        const c = odListCache.orders.find(x => x.id === o.id);
        if (c) c.mat_ready = s;
      }
    }
    function odDispatchDialog(list) {
      /* M1-111 下发前合规过滤：状态不允许 / 已下发 / 未定线 / 排版未一键锁定一律挡住并给出具体原因；
         缺料不再拦截——确认下发即视为料已到，自动把缺料材质标记为已到 */
      const picked = [], skipped = [];
      for (const o of list) {
        let reason = '';
        if (!odCanDispatch(o)) reason = '状态不允许（已开料/已打包/已发货等）';
        else if (odDispatched(o)) reason = '已下发车间（如需重发请先在台账撤回）';
        else if (!(routeConfirmed || []).includes(o.id)) reason = '尚未确认定产线（先点「⚙️ 定产线」并确认）';
        else if (!odNestLocked(o)) reason = '排版尚未一键锁定（去排版页点「🔒 一键锁定全部板件」）';
        if (reason) skipped.push({ o: o, reason: reason }); else picked.push(o);
      }
      if (!picked.length) {
        toast('所选订单没有符合下发条件的' + (skipped.length && skipped[0].reason ? '（' + skipped[0].reason + '）' : ''), 1);
        return;
      }
      const lacks = {};
      picked.forEach(o => { const l = odLackMats(o); if (l.length) lacks[o.id] = l; });
      const autoN = Object.keys(lacks).length;
      const dlg = document.createElement('div');
      dlg.className = 'modal-mask';
      dlg.innerHTML = '<div class="modal" style="min-width:520px"><h3>📤 下发车间确认</h3>' +
        '<p class="hint">即将下发 <b>' + picked.length + '</b> 单' + (skipped.length ? '，已自动跳过 <b>' + skipped.length + '</b> 单不合规订单' : '') +
        '，系统会记录<b>下发时间、操作人、下发前状态</b>；点错可在「下发台账」一键撤回，撤回无需密码但会留痕。</p>' +
        '<p class="hint" style="background:#fff7e6;border:1px solid #ffd591;border-radius:6px;padding:6px 10px;color:#ad4e00">点击「确认下发车间」即视为<b>缺料已到</b>：系统会自动把缺料材质标记为已到（今天），无需再去「📊 材质到位总表」手动更新' +
        (autoN ? '——本次涉及 ' + autoN + ' 单：' + picked.filter(o => lacks[o.id]).map(o => esc(o.order_no) + '（缺 ' + esc(lacks[o.id].join('/')) + '）').join('、') : '，本次所选订单无缺料') + '。</p>' +
        (skipped.length ? '<p class="hint" style="color:#d4380d">跳过明细：' +
          skipped.slice(0, 8).map(x => esc(x.o.order_no) + '（' + esc(x.reason) + '）').join('、') +
          (skipped.length > 8 ? ' 等 ' + skipped.length + ' 单' : '') + '</p>' : '') +
        '<div style="max-height:260px;overflow:auto"><table class="tbl"><thead><tr><th>订单号</th><th>地址</th><th>交期</th><th>当前状态</th><th>缺料(将自动标记已到)</th></tr></thead><tbody>' +
        picked.map(o => '<tr><td><b>' + esc(o.order_no) + '</b></td><td title="' + esc(o.address) + '">' + esc(o.address) + '</td>' +
          '<td>' + esc(o.due_date || '—') + '</td><td>' + esc(o.status) + '</td>' +
          '<td>' + (lacks[o.id] ? esc(lacks[o.id].join('/')) : '<span class="hint">—</span>') + '</td></tr>').join('') +
        '</tbody></table></div><p class="err" id="od-dsp-err"></p>' +
        '<div class="mfoot"><button class="btn" id="od-dsp-no">取消</button><button class="btn primary" id="od-dsp-ok">确认下发车间</button></div></div>';
      document.body.appendChild(dlg);
      dlg.querySelector('#od-dsp-no').onclick = () => dlg.remove();
      dlg.querySelector('#od-dsp-ok').onclick = async () => {
        const btn = dlg.querySelector('#od-dsp-ok');
        btn.disabled = true; btn.textContent = '⏳ 下发中…';
        try {
          /* M1-111 先把缺料材质自动标记为已到，再下发（任一失败则中止并显示原因） */
          for (const o of picked) {
            if (lacks[o.id] && lacks[o.id].length) await odAutoMatReady(o, lacks[o.id]);
          }
          const d = await api('/api/orders/dispatch', { method: 'POST', json: { ids: picked.map(o => o.id) } });
          dlg.remove();
          odApplyDispatchResult(d);
          const fail = (d.results || []).filter(r => !r.ok).length;
          toast('✅ 已下发 ' + d.okCount + ' 单到车间' + (fail ? '，' + fail + ' 单跳过（状态不允许）' : '')
            + (autoN ? '；缺料已自动标记为已到' : '') + '；交接时间已记入下发台账');
        } catch (e) { dlg.querySelector('#od-dsp-err').textContent = e.message; btn.disabled = false; btn.textContent = '确认下发车间'; }
      };
    }
    odDispatchDialogRef = odDispatchDialog; /* M1-105 暴露给一键锁定后的「直接下发本单」 */
    function odUndoDispatchOne(o) {
      if (!confirm('撤回订单「' + o.order_no + '」的下发？\n状态将精确回到下发前，撤回会留痕；车间已开料/打包的订单不允许撤回。')) return;
      api('/api/orders/' + o.id + '/dispatch-undo', { method: 'POST' }).then(d => {
        o.status = d.status; o.lock_trace = JSON.stringify(d.lock_trace || []);
        toast('已撤回下发，状态回到「' + d.status + '」');
        renderOverview(); renderPage();
      }).catch(e => toast('撤回失败：' + e.message, 1));
    }
    /* 下发台账（默认收起）：交接时间/操作人/订单/动作，未开料的可一键撤回 */
    function renderDispatchLog() {
      const box = document.getElementById('od-dispatch-log');
      if (!box) return;
      const fold = odFoldState(), open = fold.dlog == null ? false : !!fold.dlog;
      const evts = [];
      let sent = 0, undone = 0;
      for (const o of orders) {
        for (const t of odLockLog(o)) {
          if (t.act === 'dispatch') { sent++; evts.push({ t: t, o: o }); }
          else if (t.act === 'dispatch-undo') { undone++; evts.push({ t: t, o: o }); }
        }
      }
      evts.sort((a, b) => String(b.t.t || '').localeCompare(String(a.t.t || '')));
      const todo = orders.filter(o => ['已导入', '排版中'].includes(o.status)).length;
      /* M1-107 台账搜索+动作切换：只过滤显示行，顶部统计仍按全量（过滤在 paintCard 内按最新条件重算） */
      const head = '<div class="od-fold-hd' + (open ? '' : ' folded') + '"><b>📤 下发台账 <span class="hint" style="font-weight:normal">已下发 ' + sent + ' 次 · 撤回 ' + undone + ' 次 · 我手上待排版 ' + todo + ' 单</span></b>' +
        '<span class="od-dlog-tools"><input id="od-dlog-kw" class="od-mini-kw" placeholder="搜订单号/地址/操作人" value="' + esc(dlogKw) + '">' +
        '<span class="od-dlog-acts"><button class="btn sm' + (!dlogAct ? ' on' : '') + '" data-dact="">全部</button>' +
        '<button class="btn sm' + (dlogAct === 'dispatch' ? ' on' : '') + '" data-dact="dispatch">仅下发</button>' +
        '<button class="btn sm' + (dlogAct === 'dispatch-undo' ? ' on' : '') + '" data-dact="dispatch-undo">仅撤回</button></span>' +
        '<button class="od-fold" id="od-dlog-fold">' + (open ? '收起 ▾' : '展开 ▸') + '</button></span></div>';
      if (!open) { box.innerHTML = head; return; }
      /* M1-106 下发台账加「地址」列（同订单列表 o.address）+ 独立列宽拖拽保存 */
      const cols = [
        { k: 'time', label: '时间', w: 145 },
        { k: 'by', label: '操作人', w: 80 },
        { k: 'no', label: '订单号', w: 125 },
        { k: 'addr', label: '地址', w: 260 },
        { k: 'act', label: '动作', w: 115 },
        { k: 'prev', label: '下发前状态', w: 105 },
        { k: 'op', label: '操作', w: 70 },
      ];
      let savedDlog = {};
      try { savedDlog = JSON.parse(localStorage.getItem(DLOG_COLW_KEY) || '{}') || {}; } catch (e) { }
      const cgHtml = '<colgroup>' + cols.map(c => '<col style="width:' + (savedDlog[c.k] || c.w) + 'px">').join('') + '</colgroup>';
      box.innerHTML = head + '<div class="card" id="od-dlog-card" style="margin-top:6px"></div>';
      function paintCard() {
        const card = document.getElementById('od-dlog-card');
        if (!card) return;
        const kw = dlogKw.trim().toLowerCase();
        const rows = evts.filter(e => (!dlogAct || e.t.act === dlogAct) && (!kw ||
          [e.t.t, e.t.by, e.o.order_no, e.o.address, e.t.prev_status, e.t.act === 'dispatch' ? '下发车间' : '撤回下发']
          .some(v => String(v || '').toLowerCase().includes(kw)))).slice(0, 40);
        card.innerHTML = rows.length
          ? '<div style="overflow-x:auto"><table class="tbl" id="od-dlog-tbl" style="table-layout:fixed;min-width:900px">' + cgHtml +
            '<thead><tr>' + cols.map(c => '<th>' + c.label + '</th>').join('') + '</tr></thead><tbody>' +
            rows.map(e => '<tr><td>' + esc(e.t.t || '') + '</td><td>' + esc(e.t.by || '') + '</td><td><b>' + esc(e.o.order_no) + '</b></td>' +
              '<td class="dlog-addr" title="' + esc(e.o.address || '') + '">' + (e.o.address ? esc(e.o.address) : '<span class="hint">—</span>') + '</td>' +
              '<td>' + (e.t.act === 'dispatch' ? '<span class="st st-已出料单">📤 下发车间</span>' : '<span class="st st-排版中">↺ 撤回下发</span>') + '</td>' +
              '<td>' + esc(e.t.prev_status || '—') + '</td><td>' +
              (e.t.act === 'dispatch' && odCanUndoDispatch(e.o) ? '<a class="lnk" data-undo=' + e.o.id + '>↺ 撤回</a>' : '<span class="hint">—</span>') +
              '</td></tr>').join('') + '</tbody></table></div>'
          : '<p class="hint" style="margin:6px 0">' + ((kw || dlogAct)
            ? '没有符合条件的下发记录 — 换关键词或动作筛选试试。'
            : '暂无下发记录。勾选订单点「📤 下发车间」后，这里会记下每一次交接时间与操作人。') + '</p>';
        card.querySelectorAll('a[data-undo]').forEach(a => {
          a.onclick = () => {
            const o = orders.find(x => x.id === parseInt(a.getAttribute('data-undo'), 10));
            if (o) odUndoDispatchOne(o);
          };
        });
        const dlogTbl = card.querySelector('#od-dlog-tbl');
        if (dlogTbl) {
          dlogTbl.querySelectorAll('thead th').forEach((th, idx) => {
            const grip = document.createElement('div');
            grip.className = 'col-grip'; grip.title = '拖动调整列宽（自动保存）';
            if (th.ownerDocument.defaultView.getComputedStyle(th).position === 'static') th.style.position = 'relative';
            th.appendChild(grip);
            grip.addEventListener('mousedown', function (ev) {
              ev.preventDefault(); ev.stopPropagation();
              const cg = dlogTbl.querySelector('colgroup');
              const startX = ev.clientX, startW = parseFloat(cg.children[idx].style.width) || cols[idx].w;
              function move(e2) { cg.children[idx].style.width = Math.max(40, startW + (e2.clientX - startX)) + 'px'; }
              function up() {
                document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
                const w = {};
                try { w = JSON.parse(localStorage.getItem(DLOG_COLW_KEY) || '{}') || {}; } catch (e) { }
                cols.forEach((c, i) => { w[c.k] = Math.round(parseFloat(cg.children[i].style.width) || c.w); });
                try { localStorage.setItem(DLOG_COLW_KEY, JSON.stringify(w)); } catch (e) { }
                toast('列宽已保存');
              }
              document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
            });
          });
        }
      }
      paintCard();
      const kwInp = document.getElementById('od-dlog-kw');
      if (kwInp) kwInp.oninput = function () { dlogKw = this.value; paintCard(); };   /* 只重绘表格，输入焦点不丢 */
      box.querySelectorAll('[data-dact]').forEach(b => {
        b.onclick = () => { dlogAct = b.getAttribute('data-dact') || ''; renderDispatchLog(); };
      });
    }
    document.getElementById('od-quickpick').onclick = e => {
      const b = e.target && e.target.closest && e.target.closest('[data-pick]');
      if (!b) return;
      quickPick = b.getAttribute('data-pick') || '';
      document.querySelectorAll('#od-quickpick [data-pick]').forEach(x => x.classList.toggle('on', x === b));
      page = 1; renderPage();
    };
    document.getElementById('od-dispatch-batch').onclick = () => {
      const list = orders.filter(o => odSelected.has(o.id));
      if (!list.length) { toast('请先勾选要下发的订单（可用快捷筛选 + 表头全选跨页选取）', 1); return; }
      odDispatchDialog(list);
    };
    document.getElementById('od-mat-table').onclick = () => odMatTableDialog(() => { renderOverview(); renderPage(); });
    /* M1-89 切页秒开：有上次列表缓存先直出表格（不等网络），再并行两跳拉权限+最新订单静默刷新 */
    if (odListCache) {
      orders = odListCache.orders || []; routeConfirmed = odListCache.route_confirmed || [];
      renderPage();
      setTimeout(() => { if (seq === odRenderSeq) renderOverview(); }, 0);
    }
    Promise.all([
      api('/api/settings/designer-roles').catch(() => ({ roles: [] })),
      api('/api/orders')
    ]).then(([dr, d]) => {
      if (seq !== odRenderSeq) return;   /* 已有更新的订单管理渲染，旧调用直接退出 */
      canEditDesigner = (dr.roles || []).includes(me.role);
      odListCache = d;
      orders = d.orders || []; routeConfirmed = d.route_confirmed || []; page = 1;
      renderPage();
      setTimeout(() => { if (seq === odRenderSeq) renderOverview(); }, 0);
    }).catch(e => toast(e.message, 1));
  }

  /* 批量导入清单建订单：拖入/选择一个或多个清单 Excel，自动读取订单号/客户名称/订单名(=小区地址)，一次创建全部订单并上传清单附件 */
  /* 删除订单：仅管理员 + 输本人密码确认；显示会一并删除的影响面（附件/排版/打包数据） */
  function deleteOrderDialog(id, o) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal"><h3 style="color:#d4380d">🗑 删除订单 ' + esc(o.order_no) + '</h3>' +
      '<div id="dl-impact" style="margin:6px 0 4px;font-size:13px;line-height:1.8"><span class="hint">正在统计影响面…</span></div>' +
      '<p style="color:#d4380d;font-size:13px;margin:6px 0">以上数据将<b>全部删除且不可恢复</b>（数据库与附件文件同时清除）。</p>' +
      '<label>输入你的登录密码确认（<b>' + esc(me.username) + '</b>）</label><input id="dl-pwd" type="password" autocomplete="current-password">' +
      '<p class="err" id="dl-err"></p>' +
      '<div class="mfoot"><button class="btn" id="dl-cancel">取消</button><button class="btn danger" id="dl-ok" disabled>永久删除</button></div></div>';
    document.body.appendChild(dlg);
    const errEl = dlg.querySelector('#dl-err'), pwdEl = dlg.querySelector('#dl-pwd'), okBtn = dlg.querySelector('#dl-ok'), impEl = dlg.querySelector('#dl-impact');
    dlg.querySelector('#dl-cancel').onclick = () => dlg.remove();
    pwdEl.oninput = () => { okBtn.disabled = !pwdEl.value; };
    (async () => {
      const po = (await api('/api/pack/orders')).orders.find(x => x.id === id);
      const pf = po ? po.prog : null;
      impEl.innerHTML =
        '<p>📋 清单附件与排版项目：<b>全部删除</b></p>' +
        (po && po.has_panels
          ? '<p>📦 打包数据：板件 <b>' + po.panels_total + '</b> 件（已打包 <b>' + po.panels_packed + '</b> 件）、捆包 <b>' + (po.bundle_count || 0) + '</b> 捆 —— <b style="color:#d4380d">将一并删除！</b></p>' +
            '<p class="hint">混油 ' + ((pf && pf['混油'] && pf['混油'].packed) || 0) + '/' + ((pf && pf['混油'] && pf['混油'].total) || 0) +
            ' · 木皮 ' + ((pf && pf['木皮'] && pf['木皮'].packed) || 0) + '/' + ((pf && pf['木皮'] && pf['木皮'].total) || 0) +
            ' · 免漆 ' + ((pf && pf['免漆'] && pf['免漆'].packed) || 0) + '/' + ((pf && pf['免漆'] && pf['免漆'].total) || 0) + '</p>'
          : '<p class="hint">该订单暂无打包数据。</p>');
    })().catch(() => { impEl.innerHTML = '<p class="hint">影响面统计失败（不影响删除功能）。</p>'; });
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try {
        const d = await api('/api/orders/' + id, { method: 'DELETE', json: { password: pwdEl.value } });
        dlg.remove(); toast('订单 ' + o.order_no + ' 已删除（附件 ' + (d.stats ? d.stats.files : '?') + ' 个、捆包 ' + (d.stats ? d.stats.bundles : '?') + ' 捆一并清除）');
        showPage('orders');
      } catch (e) {
        errEl.textContent = e.message; okBtn.disabled = false;
      }
    };
  }

  /* onCreated（M1-95）：可选回调，供「🤖 AI 工具」复用同一弹窗后直接选中新单导出；
     不传则完全沿用「📋 订单管理」原有跳转行为 */
  function importListDialog(onCreated) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:560px"><h3>导入清单建订单</h3>' +
      '<p class="hint" style="margin:0 0 8px">把一个或多个开料清单 Excel 拖到下面方框（或点击选择）。<b>支持新版拆单样表 CSV</b>（自动按分流规则转换：开料尺寸算好、板件分电子锯/雕刻机，原 CSV 与雕刻机清单一并存档）。订单号/客户/小区地址自动从清单读取。<b>设计师必填</b>，将应用到本批全部订单。</p>' +
      '<div id="il-drop" style="border:2px dashed #b8c4d0;border-radius:10px;padding:22px;text-align:center;cursor:pointer;background:#f8fafc">' +
      '<b>⬆ 拖拽开料清单到这里</b><br><span class="hint">或点击选择文件（可多选，.xlsx/.xls/.csv）</span></div>' +
      '<input type="file" id="il-file" accept=".xlsx,.xls,.csv" multiple style="display:none">' +
      '<label style="margin-top:10px">设计师（必填，对本批全部订单生效）</label><input id="il-dsg" placeholder="请输入设计师姓名">' +
      '<div id="il-list" style="max-height:260px;overflow:auto;margin-top:8px"></div>' +
      '<p class="err" id="il-err"></p>' +
      '<div class="mfoot"><button class="btn" id="il-cancel">取消</button><button class="btn primary" id="il-ok" disabled>创建订单</button></div></div></div>';
    document.body.appendChild(dlg);
    const drop = dlg.querySelector('#il-drop'), fi = dlg.querySelector('#il-file'), listEl = dlg.querySelector('#il-list'), errEl = dlg.querySelector('#il-err'), okBtn = dlg.querySelector('#il-ok');
    let rows = [];
    const existing = new Map();   /* M1-96 修：提到弹窗顶层作用域，handleFiles 与 okBtn.onclick 共用 */
    dlg.querySelector('#il-cancel').onclick = () => dlg.remove();
    drop.onclick = () => fi.click();
    fi.onchange = () => handleFiles(fi.files);
    dlg.addEventListener('dragover', e => { e.preventDefault(); drop.style.borderColor = '#2f6fed'; });
    dlg.addEventListener('dragleave', () => { drop.style.borderColor = '#b8c4d0'; });
    dlg.addEventListener('drop', e => { e.preventDefault(); drop.style.borderColor = '#b8c4d0'; handleFiles(e.dataTransfer.files); });

    async function handleFiles(fl) {
      errEl.textContent = '';
      existing.clear();
      (await api('/api/orders')).orders.forEach(o => existing.set(o.order_no, o));
      rows = [];
      for (const f of fl) {
        if (/\.csv$/i.test(f.name)) {
          /* M1-17：新版拆单样表 CSV → 按分流规则自动转换成标准清单 */
          try {
            const buf = new Uint8Array(await f.arrayBuffer());
            let text = new TextDecoder('utf-8').decode(buf);
            if (text.includes('\uFFFD')) { try { text = new TextDecoder('gbk').decode(buf); } catch (e) { } }
            const cv = window.ConvertEngine.run({ text: text });
            const wb = window.ConvertEngine.buildWorkbook(XLSX, cv.fullAoa, cv.rules);
            const parsed = Importer.parseWorkbook(XLSX.read(XLSX.write(wb, { type: 'binary', bookType: 'xlsx' }), { type: 'binary' }));
            const p0 = (parsed.parts || [])[0];
            if (!p0) { rows.push({ file: f, err: 'CSV 里没有板件行' }); continue; }
            const no = String(p0.orderNo || '').trim() || f.name.replace(/\.(xlsx|xls|csv)$/i, '');
            /* 雕刻机 CSV（GBK 字节）随订单存档，随时可下载拿去雕刻机系统 */
            const cncFiles = Object.entries(cv.cncText).map(([name, t]) => ({
              name: f.name.replace(/\.csv$/i, '') + '_' + name + '.csv',
              bytes: window.__gbkEncode ? new Uint8Array(window.__gbkEncode(t)) : new Uint8Array(new TextEncoder().encode(t)),
            }));
            const fullBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
            rows.push({ file: f, no: no, cus: String(p0.customer || '').trim(), addr: String(p0.orderName || '').trim(), panels: (parsed.parts || []).length, dup: existing.has(no), err: '',
              cv: { fullBytes: fullBytes, fullName: f.name.replace(/\.csv$/i, '') + '_标准清单.xlsx', rawBuf: buf, cncFiles: cncFiles,
                    areaStats: window.ConvertEngine.computeAreaStats(cv.fullAoa),
                    stats: Object.entries(cv.stats).map(([k, v]) => k + ' ' + v).join('、') } });
          } catch (e) { rows.push({ file: f, err: 'CSV 转换失败：' + e.message }); }
          continue;
        }
        if (!/\.(xlsx|xls)$/i.test(f.name)) { rows.push({ file: f, err: '不是 Excel 文件' }); continue; }
        try {
          const buf = await f.arrayBuffer();
          const parsed = Importer.parseWorkbook(XLSX.read(buf));
          const p0 = (parsed.parts || [])[0];
          if (!p0) { rows.push({ file: f, err: '清单里没有板件行' }); continue; }
          const no = String(p0.orderNo || '').trim() || f.name.replace(/\.(xlsx|xls)$/i, '');
          rows.push({ file: f, no: no, cus: String(p0.customer || '').trim(), addr: String(p0.orderName || '').trim(), panels: (parsed.parts || []).length, dup: existing.has(no), err: '' });
        } catch (e) { rows.push({ file: f, err: '解析失败：' + e.message }); }
      }
      renderRows();
    }
    const dsgInput = dlg.querySelector('#il-dsg');
    function syncOk() {
      okBtn.disabled = !dsgInput.value.trim() || !rows.some(r => !r.err);
    }
    dsgInput.oninput = () => { errEl.textContent = ''; syncOk(); };
    function renderRows() {
      if (!rows.length) { listEl.innerHTML = ''; syncOk(); return; }
      listEl.innerHTML = '<table class="tbl" style="font-size:12px"><thead><tr><th>清单文件</th><th>订单号</th><th>客户</th><th>小区/地址</th><th>板件</th><th>状态</th></tr></thead><tbody>' +
        rows.map((r, i) => '<tr' + (r.err ? ' style="background:#fdf3f0"' : '') + '><td>' + esc(r.file.name) + '</td>' +
          '<td><b>' + esc(r.no || '—') + '</b></td><td>' + esc(r.cus || '—') + '</td><td>' + esc(r.addr || '—') + '</td>' +
          '<td>' + (r.panels || '—') + '</td>' +
          '<td>' + (r.err ? '<span class="tag red">' + esc(r.err) + '</span>' : r.dup ? '<span class="tag orange">已存在，确认后覆盖</span>' : '<span class="tag blue">待创建</span>') + '</td></tr>').join('') +
        '</tbody></table>';
      syncOk();
    }
    okBtn.onclick = async () => {
      const designer = dsgInput.value.trim();
      if (!designer) { errEl.textContent = '请先填写设计师（必填）'; dsgInput.focus(); return; }
      okBtn.disabled = true;
      errEl.textContent = '⏳ 正在导入，请稍候…';
      let made = 0, overwritten = 0, attached = 0; const fails = []; const madeOrders = [];
      try {
        for (const r of rows) {
          if (r.err) continue;
          let oid = 0, pwd = '', isOverwrite = false;
          if (r.dup) {
            /* M1-96：与「📄 清单转换」共用同一套覆盖保护（影响面确认 + 按状态分级密码锁） */
            const confirm = window.ConvertPage && window.ConvertPage._confirmOverwrite;
            errEl.textContent = '⏳ 等待确认覆盖：' + r.no;
            let auth = null;
            try { auth = confirm ? await confirm(r.no) : null; }
            catch (e2) { fails.push(r.no + ' 覆盖确认异常：' + (e2 && e2.message || e2)); continue; }
            if (!auth) { fails.push(r.no + ' 已取消覆盖'); continue; }
            const ex = existing.get(r.no);
            if (!ex) { fails.push(r.no + ' 订单信息已变化，请重新导入'); continue; }
            oid = ex.id; pwd = auth.password || ''; isOverwrite = true;
            errEl.textContent = '⏳ 正在覆盖 ' + r.no + ' 的清单附件…';
          }
          const up = (name, kind, bytes) => api('/api/orders/' + oid + '/files?name=' + encodeURIComponent(name)
            + '&kind=' + kind + (isOverwrite ? '&from=convert&confirm=1' : ''), {
            method: 'POST', raw: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []),
            headers: isOverwrite && pwd ? { 'X-Overwrite-Password': pwd } : {},
            timeout: 60000,
          });
          try {
            if (!isOverwrite) {
              const d = await api('/api/orders/import', {
                method: 'POST', timeout: 60000,
                json: { order_no: r.no, customer: r.cus, address: r.addr, designer: designer, remark: '' },
              });
              oid = d.order.id; made++; madeOrders.push(d.order);
            }
            if (r.cv) {
              /* CSV 转换路径：附件=转换后标准清单(checklist) + 原样CSV存档 + 雕刻机清单存档 */
              await up(r.cv.fullName, 'checklist', r.cv.fullBytes);
              await up(r.file.name, 'csv-src', r.cv.rawBuf);
              for (const c of r.cv.cncFiles) await up(c.name, 'cnc-csv', c.bytes);
              attached++;
              /* M1-24：材质×去向面积统计逐单更新（仅用户本次导入/覆盖的订单，不做全库回刷） */
              if (r.cv.areaStats && r.cv.areaStats.total.n) {
                try { await postAreaStats(oid, r.cv.areaStats); } catch (e2) { fails.push(r.no + ' 面积统计保存失败：' + e2.message); }
              }
            } else {
              const buf = await r.file.arrayBuffer();
              await up(r.file.name, 'checklist', buf);
              attached++;
            }
            if (isOverwrite) { overwritten++; madeOrders.push(existing.get(r.no)); }
          } catch (e) { fails.push(r.no + (isOverwrite ? ' 覆盖失败：' : ' 清单上传失败：') + e.message); }
        }
      } catch (e) {
        /* 兜底：任何未预期异常都不允许把弹窗卡在灰选态，必须显示具体原因 */
        fails.push('导入中断：' + (e && e.message || e));
        errEl.textContent = '❌ 导入中断：' + (e && e.message || e);
        console.error('[importListDialog]', e);
      } finally {
        okBtn.disabled = false;
        dlg.remove();
        toast((made ? '已创建 ' + made + ' 个订单' : '') + (overwritten ? (made ? '、' : '') + '覆盖 ' + overwritten + ' 个订单' : '') +
          (attached ? '，清单附件 ' + attached + ' 份' : '') + (fails.length ? '；' + fails.length + ' 个失败：' + fails[0] : ''), !!fails.length);
        try { if (onCreated && madeOrders.length) onCreated(madeOrders); else showPage('orders'); }
        catch (e) { console.error('[importListDialog] 完成后跳转失败', e); }
      }
    };
  }

  function orderDialog(mode, edit, onCreated) {
    const isImport = mode === 'import';
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal"><h3>' + (isImport ? '导入清单建订单' : (edit ? '编辑订单' : '新建补单')) + '</h3>' +
      (isImport
        ? '<label>订单号（拆单单号，必填）</label><input id="dl-no">' : '')
      + (!isImport && !edit
        ? '<label>关联正单（可选：输入订单号/客户/地址搜索，选中带出客户/地址/设计师，建单后直接挑板）</label>' +
          '<input id="dl-ps-kw" placeholder="搜索订单号 / 客户 / 地址" style="width:100%">' +
          '<select id="dl-parent" size="6" style="width:100%"><option value="">不关联（空白补单）</option></select>'
        : '')
      +
      '<label>客户名称</label><input id="dl-cus" value="' + esc(edit ? edit.customer : '') + '">' +
      '<label>小区/地址</label><input id="dl-addr" value="' + esc(edit ? edit.address : '') + '">' +
      '<label>设计师</label><input id="dl-dsg" value="' + esc(edit ? edit.designer : '') + '">' +
      '<label>备注</label><input id="dl-rmk" value="' + esc(edit ? edit.remark : '') + '">' +
      '<p class="err" id="dl-err"></p>' +
      '<div class="mfoot"><button class="btn" id="dl-cancel">取消</button><button class="btn primary" id="dl-ok">' + (isImport ? '创建订单' : '保存') + '</button></div></div>';
    document.body.appendChild(dlg);
    let parentOrders = [];
    const ps = dlg.querySelector('#dl-parent'), psKw = dlg.querySelector('#dl-ps-kw');
    if (ps) {
      const fillParents = () => {
        const kw = psKw.value.trim().toLowerCase();
        const list = parentOrders.filter(o => !kw || [o.order_no, o.customer, o.address].join(' ').toLowerCase().includes(kw));
        const cur = ps.value;
        ps.innerHTML = '<option value="">不关联（空白补单）</option>' +
          list.map(o => '<option value="' + o.id + '">' + esc(o.order_no) + ' · ' + esc(o.customer || '') + ' · ' + esc(o.address || '') + '</option>').join('');
        if (list.some(o => String(o.id) === cur)) ps.value = cur;
      };
      api('/api/orders?source=import').then(dd => {
        parentOrders = dd.orders || []; fillParents();
      }).catch(() => { });
      psKw.oninput = fillParents;
      ps.onchange = () => {
        const p = parentOrders.find(x => x.id === parseInt(ps.value, 10));
        if (!p) return;   // 切换正单时直接覆盖带出（允许之后手工改）
        dlg.querySelector('#dl-cus').value = p.customer || '';
        dlg.querySelector('#dl-addr').value = p.address || '';
        dlg.querySelector('#dl-dsg').value = p.designer || '';
      };
    }
    dlg.querySelector('#dl-cancel').onclick = () => dlg.remove();
    dlg.querySelector('#dl-ok').onclick = async () => {
      const body = {
        customer: dlg.querySelector('#dl-cus').value.trim(),
        address: dlg.querySelector('#dl-addr').value.trim(),
        designer: dlg.querySelector('#dl-dsg').value.trim(),
        remark: dlg.querySelector('#dl-rmk').value.trim(),
      };
      if (ps) body.parent_order_id = parseInt(ps.value, 10) || 0;
      try {
        if (isImport) {
          body.order_no = dlg.querySelector('#dl-no').value.trim();
          const d = await api('/api/orders/import', { method: 'POST', json: body });
          dlg.remove(); toast('订单 ' + d.order.order_no + ' 已创建，请在详情页上传清单');
          if (onCreated) onCreated(d.order);
          else showPage('orderDetail', d.order.id);
        } else if (edit) {
          await api('/api/orders/' + edit.id, { method: 'PUT', json: body });
          dlg.remove(); toast('已保存'); showPage(page.name, page.orderId);
        } else {
          const d = await api('/api/orders', { method: 'POST', json: body });
          dlg.remove(); toast('补单 ' + d.order.order_no + ' 已创建');
          if (onCreated) {
            if (body.parent_order_id) importPanelsDialog(d.order.id, body.parent_order_id, () => onCreated(d.order));
            else onCreated(d.order);
          } else {
            showPage('orderDetail', d.order.id);
            if (body.parent_order_id) importPanelsDialog(d.order.id, body.parent_order_id, () => showPage('orderDetail', d.order.id));
          }
        }
      } catch (e) { dlg.querySelector('#dl-err').textContent = e.message; }
    };
  }

  /* ---------------- 补单：从正单勾选板件导入（M1-56） ----------------
   * 不改开料排版/SAW：补单继续读 order_items 明细排版；
   * 额外生成 32 列 GBK csv-src 原始样表附件，供「🤖 AI 工具」直接导出报价/生成加工单。 */
  function parseCsvAoa(text) {
    const rows = []; let row = [], cell = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') inQ = false;
        else cell += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\r') { /* CRLF 的 CR 忽略 */ }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function csvFromAoa(aoa) {
    return aoa.map(r => r.map(v => {
      const s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',')).join('\r\n') + '\r\n';
  }
  function decodeCsvBuf(buf) {
    let t = new TextDecoder('utf-8').decode(buf);
    if (t.includes('\uFFFD')) { try { t = new TextDecoder('gbk').decode(buf); } catch (e) { } }
    return t;
  }
  const RAW_CSV_HEADERS = ['板号', '项目地址', '房间', '柜体', '板件名称', '材质', '颜色', '成品长度', '成品宽度', '厚度', '数量', '成品面积(㎡)', '纹理', '开门方向', '板件备注', '对纹组', '前封边', '后封边', '左封边', '右封边', '异形', '板件条码', '客户', '房间备注', '板件名称(不含房间柜体)', '订单备注', '孔槽数量', '门板', '铰链数据', '高光板', '特殊工艺', '订单号'];
  /* 32 列原始行 ↔ order_items 全字段映射（M1-59 单一数据源 = raw_json） */
  function rawToItem(raw, hdr) {
    const h = hdr || RAW_CSV_HEADERS, idx = {}; h.forEach((x, i) => { idx[x] = i; });
    const g = k => { const i = idx[k]; return i == null || i >= raw.length ? '' : String(raw[i] == null ? '' : raw[i]).trim(); };
    const edge = ['前封边', '后封边', '左封边', '右封边'].map(k => g(k) || '0').join('|');
    return {
      name: g('板件名称'), L: g('成品长度'), W: g('成品宽度'), T: g('厚度') || '18', qty: g('数量') || '1',
      material: g('材质'), color: g('颜色'), grain: g('纹理'), edge: edge,
      note: g('板件备注'), grain_group: g('对纹组'), order_name: g('项目地址'),
      module: g('房间'), cabinet: g('柜体'), barcode: g('板件条码'), product_no: g('板号'),
      special: g('异形'), door: g('门板'), special_process: g('特殊工艺'), raw: raw,
    };
  }
  function itemToRaw(it, hdr) {
    const h = hdr || RAW_CSV_HEADERS, e = String(it.edge || '').split('|');
    const m = {
      '板号': it.product_no || it.pid || '', '项目地址': it.order_name || '', '房间': it.module || '',
      '柜体': it.cabinet || '', '板件名称': it.name || '', '材质': it.material || '', '颜色': it.color || '',
      '成品长度': it.L, '成品宽度': it.W, '厚度': it.T || '18', '数量': it.qty || 1,
      '成品面积(㎡)': (parseFloat(it.L) * parseFloat(it.W) * (parseInt(it.qty, 10) || 1) / 1e6).toFixed(2),
      '纹理': it.grain || '', '板件备注': it.note || '', '对纹组': it.grain_group || '',
      '前封边': e[0] || '', '后封边': e[1] || '', '左封边': e[2] || '', '右封边': e[3] || '',
      '板件条码': it.barcode || '', '异形': it.special || '', '门板': it.door || '',
      '特殊工艺': it.special_process || '',
    };
    return h.map(k => m[k] == null ? '' : m[k]);
  }
  /* 全字段编辑弹窗：32 列全部可编辑，返回新的 32 列数组或 null */
  function editPanelFieldsDialog(rawRow, opts) {
    opts = opts || {};
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    const fields = RAW_CSV_HEADERS.map((h, i) =>
      '<div><label style="font-size:12px">' + esc(h) + '</label>' +
      '<input data-ci="' + i + '" style="width:100%" value="' + esc(rawRow[i] == null ? '' : rawRow[i]) + '"></div>').join('');
    dlg.innerHTML = '<div class="modal" style="min-width:760px;max-width:96vw"><h3>' + esc(opts.title || '编辑板件全字段') + '</h3>' +
      (opts.tip ? '<p class="hint">' + esc(opts.tip) + '</p>' : '') +
      '<div style="max-height:60vh;overflow:auto;display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;padding:4px 2px">' + fields + '</div>' +
      '<p class="err" id="pf-err"></p>' +
      '<div class="mfoot"><button class="btn" id="pf-cancel">取消</button><button class="btn primary" id="pf-ok">保存</button></div></div>';
    document.body.appendChild(dlg);
    return new Promise(resolve => {
      dlg.querySelector('#pf-cancel').onclick = () => { dlg.remove(); resolve(null); };
      dlg.querySelector('#pf-ok').onclick = () => {
        const out = rawRow.slice();
        dlg.querySelectorAll('input[data-ci]').forEach(inp => { out[+inp.getAttribute('data-ci')] = inp.value.trim(); });
        dlg.remove(); resolve(out);
      };
    });
  }
  /* 手工新板件初始 32 列（自动生成 13 位新条码） */
  function newManualRaw(orderNo, orderName) {
    const d = new Date();
    const ymd = String(d.getFullYear()).slice(-2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const bc = '9' + ymd + String(Math.floor(Math.random() * 1e6)).padStart(6, '0').slice(-6);
    const m = {
      '项目地址': orderName || '', '板件名称': '', '材质': '', '颜色': '', '成品长度': '', '成品宽度': '',
      '厚度': '18', '数量': '1', '成品面积(㎡)': '0.00', '板件条码': bc, '异形': '非异形', '订单号': orderNo || '',
    };
    return RAW_CSV_HEADERS.map(h => m[h] == null ? '' : m[h]);
  }
  /* M1-81 普通订单定产线：读取本单 csv-src 原始样表，交给「清单转换」改判界面复用。
     不重传 csv-src、不改状态枚举，AI 工具报价单/生产单与排版导出链均不受影响。 */
  async function orderRouteRawText(orderId) {
    const d = await api('/api/orders/' + orderId);
    const src = (d.files || []).filter(f => f.kind === 'csv-src').sort((a, b) => b.id - a.id)[0];
    if (!src) return { err: '该订单没有原始清单（csv-src）附件，无法定产线' };
    const rr = await fetch('/api/files/' + src.id);
    if (!rr.ok) return { err: '原始清单读取失败（HTTP ' + rr.status + '）' };
    /* M1-109 同时读取最新标准清单（xlsx）用于恢复上次定线的最终去向，避免进入定产线被规则重分洗掉 */
    const cl = (d.files || []).filter(f => f.kind === 'checklist').sort((a, b) => b.id - a.id)[0];
    let checklistBuf = null;
    if (cl) {
      try {
        const cr = await fetch('/api/files/' + cl.id);
        if (cr.ok) checklistBuf = await cr.arrayBuffer();
      } catch (e) { /* 恢复失败时降级为按当前规则分流并提示 */ }
    }
    return {
      csvText: decodeCsvBuf(new Uint8Array(await rr.arrayBuffer())),
      csvName: src.orig_name || (d.order.order_no + '_原始清单.csv'),
      checklistBuf: checklistBuf,
      order: d.order
    };
  }
  async function openOrderRoute(orderId, onDone) {
    try {
      const r = await orderRouteRawText(orderId);
      if (r.err) { toast(r.err, 1); return; }
      showPage('convert', { supplementOrder: {
        mode: 'route', id: r.order.id, order_no: r.order.order_no,
        csvText: r.csvText, csvName: r.csvName, checklistBuf: r.checklistBuf, onApplied: onDone
      } });
    } catch (e) { toast('打开定产线失败：' + e.message, 1); }
  }
  /* 按 order_items 原始 32 列生成补单样表文本；项目地址统一取补单订单的「小区/地址」 */
  async function supplementRawText(orderId, overrideAddress) {
    const d = await api('/api/orders/' + orderId);
    let hdr = RAW_CSV_HEADERS.slice();
    const oldSrc = (d.files || []).find(f => f.kind === 'csv-src');
    if (oldSrc) {
      const rr = await fetch('/api/files/' + oldSrc.id);
      if (rr.ok) {
        const aoa = parseCsvAoa(decodeCsvBuf(new Uint8Array(await rr.arrayBuffer())))
          .filter(r => r.some(x => String(x == null ? '' : x).trim() !== ''));
        if (aoa.length) hdr = aoa[0].map(x => String(x == null ? '' : x).trim());
      }
    }
    const addrIdx = hdr.indexOf('项目地址');
    const addr = overrideAddress || (d.order && d.order.address) || '';
    const rows = (d.items || []).map(it => {
      let raw = null; try { raw = JSON.parse(it.raw_json || 'null'); } catch (e) { }
      const out = Array.isArray(raw) && raw.length ? hdr.map((_, i) => raw[i] == null ? '' : raw[i]) : itemToRaw(it, hdr);
      if (addrIdx >= 0 && addr) out[addrIdx] = addr;   // ★ 所有板件标签地址统一取补单订单地址
      return out;
    });
    return { csvText: csvFromAoa([hdr].concat(rows)), order: d.order, count: rows.length, headers: hdr };
  }
  /* 补单统一走「清单转换」引擎（M1-60）：csv-src → 标准清单 checklist + 分流 CSV + 面积统计。
     与正单走完全相同的转换引擎与规则，开料尺寸=成品尺寸−封边，产线规则自动生效。
     opts.overrides：清单转换页手动改判产线后的 overrides Map(ri→catId)。 */
  async function syncSupplementCsv(orderId, name, opts) {
    opts = opts || {};
    const sup = await supplementRawText(orderId, opts.address);
    const order = sup.order;
    const rawBytes = window.__gbkEncode ? new Uint8Array(window.__gbkEncode(sup.csvText)) : new Uint8Array(new TextEncoder().encode(sup.csvText));
    await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(name || (order.order_no + '_补单.csv')) + '&kind=csv-src', { method: 'POST', raw: rawBytes });
    const CE = window.ConvertEngine;
    if (!CE) throw new Error('清单转换引擎未加载');
    const sd = await api('/api/convert/settings');
    let rules = CE.defaultRules();
    if (sd && sd.rules) { try { rules = CE.normalizeRules(JSON.parse(sd.rules)); } catch (e) { } }
    const r = CE.run({ text: sup.csvText, rules: rules });
    if (opts.overrides && opts.overrides.size) CE.reclassify(r, opts.overrides);
    const wb = CE.buildWorkbook(window.XLSX, r.fullAoa, r.rules);
    const xlsxOut = window.XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(order.order_no + '_标准清单.xlsx') + '&kind=checklist', { method: 'POST', raw: xlsxOut });
    for (const cat of Object.keys(r.cncText || {})) {
      const cb = window.__gbkEncode ? new Uint8Array(window.__gbkEncode(r.cncText[cat])) : new Uint8Array(new TextEncoder().encode(r.cncText[cat]));
      await api('/api/orders/' + orderId + '/files?name=' + encodeURIComponent(order.order_no + '_' + cat + '.csv') + '&kind=cnc-csv', { method: 'POST', raw: cb });
    }
    const st = CE.computeAreaStats(r.fullAoa);
    if (st && st.total.n) { try { await api('/api/orders/' + orderId + '/area-stats', { method: 'POST', json: { stats: st } }); } catch (e) { } }
    return { result: r, count: sup.count };
  }
  /* 标准清单 AOA → 32 列原始样表行（仅正单无 csv-src 时的回退） */
  function stdAoaToRawRows(aoa) {
    const hdr = (aoa[0] || []).map(x => String(x == null ? '' : x).trim());
    const gi = k => hdr.indexOf(k);
    const get = (r, k) => { const i = gi(k); return i < 0 ? '' : String(r[i] == null ? '' : r[i]); };
    return aoa.slice(1).filter(r => r && r.some(x => String(x == null ? '' : x).trim() !== '')).map(r => {
      const L = get(r, '成品长度') || get(r, '长度');
      const W = get(r, '成品宽度') || get(r, '宽度');
      const qty = get(r, '数量') || '1';
      const edge = get(r, '封边工艺(前|后|左|右)').split('|');
      const area = (parseFloat(L) * parseFloat(W) * (parseInt(qty, 10) || 1) / 1e6).toFixed(2);
      const out = {
        '板号': get(r, '产品板号'), '项目地址': get(r, '订单名'), '房间': get(r, '模块名称'),
        '柜体': get(r, '单元柜名称'), '板件名称': get(r, '板件名称'), '材质': get(r, '材质'),
        '颜色': get(r, '颜色'), '成品长度': L, '成品宽度': W, '厚度': get(r, '厚度'),
        '数量': qty, '成品面积(㎡)': area, '纹理': get(r, '纹理'), '板件备注': get(r, '板件备注'),
        '前封边': edge[0] || '', '后封边': edge[1] || '', '左封边': edge[2] || '', '右封边': edge[3] || '',
        '板件条码': get(r, '条形码') || get(r, '数字条码'), '客户': get(r, '客户名称'),
        '订单号': get(r, '订单号'), '异形': get(r, '是否异形'),
      };
      return RAW_CSV_HEADERS.map(h => out[h] || '');
    });
  }
  async function readOrderCsvRows(orderId) {
    const d = await api('/api/orders/' + orderId);
    const src = d.files.find(f => f.kind === 'csv-src') || d.files.find(f => f.kind === 'checklist');
    if (!src) return { err: '正单没有清单附件（csv-src / checklist），请先在「清单转换」导入该正单' };
    const rr = await fetch('/api/files/' + src.id);
    if (!rr.ok) throw new Error('读取正单清单失败 HTTP ' + rr.status);
    const buf = new Uint8Array(await rr.arrayBuffer());
    if (src.kind === 'csv-src') {
      const aoa = parseCsvAoa(decodeCsvBuf(buf)).filter(r => r.some(x => String(x == null ? '' : x).trim() !== ''));
      if (aoa.length < 2) return { err: '正单原始清单没有板件行' };
      return { headers: aoa[0].map(x => String(x == null ? '' : x).trim()), rawRows: aoa.slice(1), name: src.orig_name, order: d.order };
    }
    const wb = XLSX.read(buf, { type: 'array' });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
    return { headers: RAW_CSV_HEADERS.slice(), rawRows: stdAoaToRawRows(aoa), name: src.orig_name, order: d.order };
  }

  async function importPanelsDialog(orderId, parentOrderId, onDone) {
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal" style="min-width:1400px;max-width:98vw"><h3>📥 从正单勾选板件导入补单</h3>' +
      '<p class="hint">勾选要补的板件，行内可快改<b>名称 / 长 / 宽 / 厚 / 数量</b>，点「✏️ 全字段」可编辑<b>全部 32 个字段</b>（含房间、柜体、材质、颜色、纹理、封边、备注、条码等）。<b>标签地址统一取本补单的「小区/地址」，不必逐块改</b>；从正单导入的板件条码与原板件保持一致。导入后自动跑清单转换生成标准清单（开料尺寸按封边计算、产线规则生效）。</p>' +
      '<div class="toolbar"><label>正单</label><select id="ip-parent" style="max-width:340px"></select>' +
      '<input id="ip-kw" placeholder="搜名称/房间/柜体/条码" style="width:200px">' +
      '<button class="btn sm" id="ip-selall">全选筛选结果</button><button class="btn sm" id="ip-unall">取消全选</button></div>' +
      '<div id="ip-box" style="max-height:420px;overflow:auto;white-space:nowrap"><p class="hint">加载中…</p></div>' +
      '<p class="err" id="ip-err"></p>' +
      '<div class="mfoot"><span class="hint" id="ip-count">已选 0 块</span><span style="flex:1"></span>' +
      '<button class="btn" id="ip-cancel">取消</button><button class="btn primary" id="ip-ok">导入选中板件</button></div></div>';
    document.body.appendChild(dlg);
    const parentSel = dlg.querySelector('#ip-parent'), kwEl = dlg.querySelector('#ip-kw'),
      box = dlg.querySelector('#ip-box'), errEl = dlg.querySelector('#ip-err'),
      countEl = dlg.querySelector('#ip-count'), okBtn = dlg.querySelector('#ip-ok');
    dlg.querySelector('#ip-cancel').onclick = () => dlg.remove();
    let hdr = [], rows = [], idx = {};
    const g = (r, k) => { const i = idx[k]; return i == null || i >= r.length ? '' : String(r[i] == null ? '' : r[i]).trim(); };
    function rowHtml(r, ri, checked) {
      return '<tr data-ri="' + ri + '"><td><input type="checkbox" class="ip-cb"' + (checked ? ' checked' : '') + '></td>' +
        '<td class="mono">' + esc(g(r, '板号')) + '</td>' +
        '<td>' + esc(g(r, '房间')) + ' / ' + esc(g(r, '柜体')) + '</td>' +
        '<td><input class="ip-name" style="width:210px" value="' + esc(g(r, '板件名称')) + '"></td>' +
        '<td><input type="number" class="ip-L" style="width:66px" value="' + esc(g(r, '成品长度')) + '"></td>' +
        '<td><input type="number" class="ip-W" style="width:66px" value="' + esc(g(r, '成品宽度')) + '"></td>' +
        '<td><input class="ip-T" style="width:44px" value="' + esc(g(r, '厚度')) + '"></td>' +
        '<td><input type="number" class="ip-qty" style="width:48px" value="' + esc(g(r, '数量') || '1') + '"></td>' +
        '<td>' + esc(g(r, '材质')) + '</td><td>' + esc(g(r, '颜色')) + '</td>' +
        '<td class="mono">' + esc(g(r, '板件条码')) + '</td>' +
        '<td><button type="button" class="btn sm ip-full">✏️ 全字段</button></td></tr>';
    }
    async function loadParent(pid) {
      box.innerHTML = '<p class="hint">正在读取正单板件…</p>'; errEl.textContent = '';
      try {
        const res = await readOrderCsvRows(pid);
        if (res.err) { box.innerHTML = '<p class="empty">' + esc(res.err) + '</p>'; rows = []; return; }
        hdr = res.headers; rows = res.rawRows; idx = {};
        hdr.forEach((h, i) => { idx[h] = i; });
        box.innerHTML = '<table class="tbl" id="ip-tbl" style="font-size:12px;border-collapse:collapse"><thead><tr>' +
          '<th style="min-width:32px">✓</th><th style="min-width:56px">板号</th><th style="min-width:140px">房间/柜体</th>' +
          '<th style="min-width:220px">板件名称</th><th style="min-width:72px">成品长</th><th style="min-width:72px">成品宽</th>' +
          '<th style="min-width:48px">厚</th><th style="min-width:52px">数量</th><th style="min-width:100px">材质</th>' +
          '<th style="min-width:90px">颜色</th><th style="min-width:130px">条码</th><th style="min-width:76px">全字段</th>' +
          '</tr></thead><tbody>' + rows.map((r, ri) => rowHtml(r, ri, false)).join('') + '</tbody></table>';
        bindRows(); filterRows(); updateCount();
      } catch (e) { box.innerHTML = '<p class="empty">读取失败：' + esc(e.message) + '</p>'; rows = []; }
    }
    function bindRows() {
      box.querySelectorAll('#ip-tbl tbody tr[data-ri] input').forEach(inp => {
        inp.onchange = () => { if (inp.classList.contains('ip-cb')) updateCount(); };
      });
      box.querySelectorAll('#ip-tbl tbody tr[data-ri] .ip-full').forEach(btn => {
        btn.onclick = async () => {
          const tr = btn.closest('tr'), ri = +tr.getAttribute('data-ri');
          const checked = tr.querySelector('.ip-cb').checked;
          /* 先把行内快改值同步到 rows[ri]，再打开全字段弹窗 */
          for (const [k, sel] of [['板件名称', '.ip-name'], ['成品长度', '.ip-L'], ['成品宽度', '.ip-W'], ['厚度', '.ip-T'], ['数量', '.ip-qty']]) {
            if (idx[k] != null && idx[k] < rows[ri].length) rows[ri][idx[k]] = tr.querySelector(sel).value.trim();
          }
          const nr = await editPanelFieldsDialog(rows[ri].slice(), {
            title: '编辑板件全字段（第 ' + (ri + 1) + ' 行）',
            tip: '从正单导入的板件条码与原板件保持一致；如需改动项目地址（标签地址行）请在此改「项目地址」列。',
          });
          if (nr) {
            rows[ri] = nr;
            tr.outerHTML = rowHtml(nr, ri, checked);
            bindRows(); filterRows(); updateCount();
          }
        };
      });
    }
    function updateCount() {
      countEl.textContent = '已选 ' + box.querySelectorAll('#ip-tbl tbody .ip-cb:checked').length + ' 块';
    }
    function filterRows() {
      const kw = kwEl.value.trim().toLowerCase();
      box.querySelectorAll('#ip-tbl tbody tr[data-ri]').forEach(tr => {
        const ri = +tr.getAttribute('data-ri'), r = rows[ri];
        const hay = [g(r, '板件名称'), g(r, '房间'), g(r, '柜体'), g(r, '板件条码'), g(r, '材质')].join(' ').toLowerCase();
        tr.style.display = (!kw || hay.includes(kw)) ? '' : 'none';
      });
      updateCount();
    }
    kwEl.oninput = filterRows;
    dlg.querySelector('#ip-selall').onclick = () => {
      box.querySelectorAll('#ip-tbl tbody tr[data-ri]').forEach(tr => {
        if (tr.style.display !== 'none') tr.querySelector('.ip-cb').checked = true;
      });
      updateCount();
    };
    dlg.querySelector('#ip-unall').onclick = () => {
      box.querySelectorAll('#ip-tbl tbody .ip-cb').forEach(cb => { cb.checked = false; });
      updateCount();
    };
    parentSel.onchange = () => loadParent(parseInt(parentSel.value, 10));
    okBtn.onclick = async () => {
      const sel = [];
      box.querySelectorAll('#ip-tbl tbody tr[data-ri]').forEach(tr => {
        if (!tr.querySelector('.ip-cb').checked) return;
        const r = rows[+tr.getAttribute('data-ri')];
        const ed = {
          name: tr.querySelector('.ip-name').value.trim(),
          '成品长度': tr.querySelector('.ip-L').value.trim(),
          '成品宽度': tr.querySelector('.ip-W').value.trim(),
          '厚度': tr.querySelector('.ip-T').value.trim(),
          '数量': tr.querySelector('.ip-qty').value.trim(),
        };
        const nr = r.slice();
        for (const k of Object.keys(ed)) { if (idx[k] != null && idx[k] < nr.length) nr[idx[k]] = ed[k]; }
        if (idx['成品面积(㎡)'] != null) {
          nr[idx['成品面积(㎡)']] = (parseFloat(ed['成品长度']) * parseFloat(ed['成品宽度']) * (parseInt(ed['数量'], 10) || 1) / 1e6).toFixed(2);
        }
        /* 全字段（含地址/颜色/房间/柜体/条码等）统一从 32 列原始行映射，条码与原板件一致 */
        sel.push(Object.assign(rawToItem(nr, hdr), { raw: nr }));
      });
      if (!sel.length) { errEl.textContent = '请先勾选要导入的板件'; return; }
      okBtn.disabled = true; errEl.textContent = '';
      try {
        await api('/api/orders/' + orderId + '/items/import', { method: 'POST', json: { items: sel } });
        const base = String(parentSel.options[parentSel.selectedIndex].text.split(' · ')[0] || '补单');
        await syncSupplementCsv(orderId, base + '_补单.csv');
        dlg.remove();
        toast('已导入 ' + sel.length + ' 块板件，并生成标准清单（开料尺寸/产线已按规则计算）；可到「🤖 AI 工具」导出报价/生成加工单');
        if (onDone) onDone();
      } catch (e) { errEl.textContent = e.message; okBtn.disabled = false; }
    };
    /* 列出导入订单供切换正单（默认选关联正单） */
    try {
      const dd = await api('/api/orders?source=import');
      const list = dd.orders || [];
      if (parentOrderId && !list.find(o => o.id === parentOrderId)) {
        const p = await api('/api/orders/' + parentOrderId);
        list.unshift(p.order);
      }
      parentSel.innerHTML = list.map(o => '<option value="' + o.id + '">' + esc(o.order_no) + ' · ' + esc(o.customer || '') + ' · ' + esc(o.address || '') + '</option>').join('');
      if (parentOrderId) parentSel.value = String(parentOrderId);
    } catch (e) { errEl.textContent = '加载正单列表失败：' + e.message; }
    if (parentSel.value) await loadParent(parseInt(parentSel.value, 10));
  }

  async function cncCutPwdDialog(done, kind) {
    const isSaw = kind === 'saw';
    const who = isSaw ? '电子锯' : '雕刻机';
    /* M1-87 未设专用密码时弹确认框直接指定完成；设了密码才走密码输入 */
    let configured = true;
    try {
      const cfg = await api('/api/settings/' + (isSaw ? 'saw-done-password' : 'cnc-cut-password'));
      configured = !!cfg.configured;
    } catch (e) { }
    if (!configured) {
      return new Promise(resolve => {
        const dlg = document.createElement('div');
        dlg.className = 'modal-mask';
        dlg.innerHTML = '<div class="modal"><h3>' + (done ? '☑ ' + who + '指定完成' : '↺ 取消' + who + '已完成标记') + '</h3>' +
          '<p class="hint">系统未设置' + who + '专用密码。' + (done
            ? '请确认' + who + '板件已全部开完料，再点确认标记完成。'
            : '确定取消' + who + '已完成标记？请确认没有重复开料风险。') + '</p>' +
          '<div class="mfoot"><button class="btn" id="cc-cancel">取消</button><button class="btn primary" id="cc-ok">确认</button></div></div>';
        document.body.appendChild(dlg);
        dlg.querySelector('#cc-cancel').onclick = () => { dlg.remove(); resolve(null); };
        dlg.querySelector('#cc-ok').onclick = () => { dlg.remove(); resolve('__NO_PWD__'); };
      });
    }
    const dlg = document.createElement('div');
    dlg.className = 'modal-mask';
    dlg.innerHTML = '<div class="modal"><h3>' + (done ? '☑ ' + who + '指定完成' : '↺ 取消' + who + '已完成标记') + '</h3>' +
      '<p class="hint">' + (done ? '确认' + who + '板件已开完料后输入' + who + '专用密码打勾。' : '取消已完成标记需谨慎，请输入' + who + '专用密码并再次确认。') + '</p>' +
      '<label>' + who + '完成确认密码</label><input id="cc-pwd" type="password" autocomplete="off">' +
      '<p class="err" id="cc-err"></p>' +
      '<div class="mfoot"><button class="btn" id="cc-cancel">取消</button><button class="btn primary" id="cc-ok">确认</button></div></div>';
    document.body.appendChild(dlg);
    return new Promise(resolve => {
      dlg.querySelector('#cc-cancel').onclick = () => { dlg.remove(); resolve(null); };
      dlg.querySelector('#cc-ok').onclick = () => {
        const p = dlg.querySelector('#cc-pwd').value;
        if (!p) { dlg.querySelector('#cc-err').textContent = '请输入密码'; return; }
        dlg.remove(); resolve(p);
      };
    });
  }

  /* 订单详情：信息/状态/清单文件/补单板件 */
  let odDetailCache = null;   /* M1-102 详情缓存直出：上次打开的数据先显示，后台静默拉最新 */
  async function renderOrderDetail(main, id) {
    const seq = pageRenderSeq;
    /* M1-102 把渲染与事件绑定收进 paint，供缓存直出与最新数据复用 */
    const paint = d => {
    const o = d.order;
    const isManual = o.source === 'manual';
    const canEdit = me.role === 'admin' || me.role === 'designer';
    main.innerHTML = '<h2>订单 <span class="mono">' + esc(o.order_no) + '</span> ' +
      (isManual ? '<span class="tag orange">补单</span>' : '<span class="tag blue">导入</span>') + '</h2>' +

      '<div class="grid2">' +
      '<div class="card"><h3>订单信息</h3>' +
      '<p><b>客户：</b>' + esc(o.customer) + '　<b>地址：</b>' + esc(o.address) + '　<b>设计师：</b>' + esc(o.designer) + '</p>' +
      '<p><b>⚠️ 开料提醒：</b>' + odRemindHtml(o, canEdit) + '　<b>创建：</b>' + fmtTime(o.created_at) + '（' + esc(o.created_by) + '）</p>' +
      (d.parent ? '<p><b>关联正单：</b><a class="lnk" data-act="parent">' + esc(d.parent.order_no) + '</a>（' + esc(d.parent.customer || '') + ' ' + esc(d.parent.address || '') + '）</p>' : '') +
      '<p><b>当前状态：</b><span class="st st-' + esc(o.status) + '">' + esc(o.status) + '</span>　' +
      (canEdit ? '<select id="dt-status">' + d.statuses.map(s => '<option' + (s === o.status ? ' selected' : '') + '>' + s + '</option>').join('') + '</select>' : '') +
      (canEdit ? ' <button class="btn sm" id="dt-edit">✏️ 编辑信息</button>' : '') +
      (me.role === 'admin' ? ' <button class="btn sm danger" id="dt-del">🗑 删除订单</button>' : '') +
      ' <button class="btn sm" id="dt-route" title="读取本单原始清单，由排版负责人确认最终电子锯/雕刻机去向">⚙️ 定产线</button>' +
      ((me.modules || []).includes('nesting') ? ' <button class="btn sm primary" id="dt-nest">🔨 进入排版</button>' : '') +
      '</p></div>' +

      '<div class="card"><h3>排版项目</h3>' +
      (d.project
        ? '<p>最新版本 v' + d.project.version + ' · 保存于 ' + fmtTime(d.project.saved_at) + '（' + esc(d.project.saved_by) + '）</p>' +
          (cutCell(d.order) !== '<span class="hint">—</span>' ? '<p>开料进度：' + cutCell(d.order) + '</p>' : '') +
          '<p class="hint">点「进入排版」继续排：项目存在服务端，任何电脑都能接着上次的进度。</p>'
        : '<p class="hint">还没有排版项目。点「进入排版」开始：系统会自动读取清单（补单自动读板件明细）。</p>') +
      '</div></div>' +

      /* M1-98 交期与材质到位录入已统一收口到订单列表「交期列」与「📊 材质到位总表」，详情只保留完整留痕时间线（默认收起） */
      '<div class="card" id="dt-trace-card"><div class="od-fold-hd"><h3 style="margin:0">🔒 锁定 / 解锁 / SAW 导出留痕</h3>' +
        '<button class="od-fold" id="dt-trace-fold">展开 ▸</button>' +
        '<span class="hint">默认收起，点开查看完整时间线</span></div>' +
      '<div id="dt-trace-body" class="od-fold-hidden">' +
      odLockTraceHtml(o) +
      '</div></div>' +

      '<div class="card"><h3>📐 材质 × 去向面积统计' + (canEdit ? '<button class="btn sm" id="dt-rearea" style="float:right">🔄 一键重算</button>' : '') + '</h3>' +
      '<div id="dt-areabox">' + areaStatsTableHtml(parseAreaStats(o)) + '</div>' +
      '<p class="hint">导入「清单转换」处理过的订单自动生成；「一键重算」按当前最新标准清单（⭐ 那份）按小板件成品尺寸重新计算并覆盖。面积 = 成品长 × 成品宽 × 数量。</p>' +
      '</div>' +


      '<div class="card"><h3>清单 / 附件</h3>' +
      '<div class="toolbar">' + (canEdit ? '<button class="btn sm primary" id="dt-up">⬆ 上传清单 Excel</button><input type="file" id="dt-file" accept=".xlsx,.xls" style="display:none">' : '') +
      '<span class="hint">排版自动使用<b>最新上传</b>的那份清单（下表标 ⭐ 的）；上传新清单会自动取代旧的。</span></div>' +
      (d.files.length
        ? '<table class="tbl"><thead><tr><th>文件名</th><th>类型</th><th>版本</th><th>大小</th><th>上传</th><th></th></tr></thead><tbody>' +
          (() => {
            const activeId = (d.files.find(f => f.kind === 'checklist') || {}).id;   // 最新 checklist = 排版用
            return d.files.map(f =>
              '<tr' + (f.id === activeId ? ' style="background:#f2f7ff"' : '') + '><td>' + esc(f.orig_name) +
              (f.id === activeId ? ' <span class="tag blue">⭐ 排版用这份</span>' : '') + '</td><td>' + esc(f.kind) + '</td><td>v' + f.version + '</td>' +
              '<td>' + Math.round(f.size / 1024) + 'KB</td><td>' + fmtTime(f.uploaded_at) + '（' + esc(f.uploaded_by) + '）</td>' +
              '<td><a class="lnk" href="/api/files/' + f.id + '">下载</a></td></tr>').join('');
          })() + '</tbody></table>'
        : '<p class="empty">还没有附件 — 导入订单请在这里上传清单 Excel（可传多版本）</p>') +
      '</div>' +

      (isManual
        ? '<div class="card"><h3>板件明细（补单录入）</h3>' +
          (canEdit
            ? '<div class="toolbar"><button class="btn sm primary" id="it-from-parent">📥 从正单导入板件</button>' +
              '<button class="btn sm" id="it-add">＋ 手工添加（全字段）</button>' +
              '<button class="btn sm" id="it-lines">⚙️ 调整产线（清单转换）</button>' +
              '<span class="hint">标签地址统一取本订单「小区/地址」；板件明细变更后自动跑清单转换生成标准清单（开料尺寸按封边计算、分流规则生效）。从正单导入的板件条码与原板件一致，手工添加生成新条码</span></div>'
            : '') +
          (d.items.length
            ? '<div style="overflow:auto"><table class="tbl" style="font-size:12px;white-space:nowrap"><thead><tr>' +
              '<th>板号</th><th>项目地址</th><th>房间/柜体</th><th>板件名称</th><th>长×宽×厚</th><th>材质</th><th>颜色</th><th>条码</th><th>备注</th><th></th></tr></thead><tbody>' +
              d.items.map(it =>
                '<tr><td class="mono">' + esc(it.pid) + '</td><td>' + esc(it.order_name || '') + '</td>' +
                '<td>' + esc(it.module || '') + ' / ' + esc(it.cabinet || '') + '</td><td>' + esc(it.name) + '</td>' +
                '<td class="mono">' + it.L + '×' + it.W + '×' + esc(it.T) + '</td><td>' + esc(it.material) + '</td>' +
                '<td>' + esc(it.color || '') + '</td><td class="mono">' + esc(it.barcode || '') + '</td><td>' + esc(it.note) + '</td>' +
                '<td>' + (canEdit ? '<a class="lnk" data-edit="' + it.id + '">编辑</a> <a class="lnk danger" data-del="' + it.id + '">删除</a>' : '') + '</td></tr>').join('') +
              '</tbody></table></div>'
            : '<p class="empty">还没有板件 — 点「📥 从正单导入板件」或直接手工添加</p>') +
          '</div>'
        : '<div class="card"><h3>板件明细</h3><p class="hint">导入订单的板件以清单 Excel 为准，排版时从清单导入（M1-4 打通）。</p></div>');

    const stSel = document.getElementById('dt-status');
    if (stSel) stSel.onchange = async e => {
      try {
        await api('/api/orders/' + id + '/status', { method: 'POST', json: { status: e.target.value } });
        toast('状态已改为「' + e.target.value + '」');
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    const up = document.getElementById('dt-up');
    const fi = document.getElementById('dt-file');
    if (up) up.onclick = () => fi.click();
    if (fi) fi.onchange = async () => {
      const f = fi.files[0];
      if (!f) return;
      try {
        const buf = await f.arrayBuffer();
        await api('/api/orders/' + id + '/files?name=' + encodeURIComponent(f.name) + '&kind=checklist', { method: 'POST', raw: buf });
        toast('清单已上传：' + f.name);
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    const ed = document.getElementById('dt-edit');
    if (ed) ed.onclick = () => orderDialog(null, o);
    const nest = document.getElementById('dt-nest');
    if (nest) nest.onclick = () => showPage('nesting', id);
    const del = document.getElementById('dt-del');
    if (del) del.onclick = () => deleteOrderDialog(id, o);
    /* M1-24 一键重算面积统计：读最新 checklist 附件 → 引擎 computeAreaStats → 覆盖存库 */
    const rearea = document.getElementById('dt-rearea');
    /* M1-53 详情页开料进度「明细」→ 大字弹窗 */
    const dtLink = main.querySelector('a[data-act=cutdetail]');
    if (dtLink) dtLink.onclick = () => cutDetailModal(o);
    if (rearea) rearea.onclick = async () => {
      const cf = d.files.find(f => f.kind === 'checklist');   // files 按 id 倒序，第一个=最新
      if (!cf) { toast('该订单还没有清单附件，无法重算', 1); return; }
      rearea.disabled = true; rearea.textContent = '⏳ 计算中…';
      try {
        const rr = await fetch('/api/files/' + cf.id);
        if (!rr.ok) throw new Error('读取清单失败 HTTP ' + rr.status);
        const buf = new Uint8Array(await rr.arrayBuffer());
        const wb = XLSX.read(buf, { type: 'array' });
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
        const st = window.ConvertEngine.computeAreaStats(aoa);
        if (!st || !st.total.n) throw new Error('清单里没有可统计的板件行（需要 长度/宽度/材质 列）');
        await postAreaStats(id, st);
        toast('统计已重算：' + st.total.n + ' 块 · ' + st.total.area.toFixed(2) + ' ㎡');
        renderOrderDetail(main, id);
      } catch (e) {
        toast('重算失败：' + e.message, 1);
        rearea.disabled = false; rearea.textContent = '🔄 一键重算';
      }
    };
    const fromParent = document.getElementById('it-from-parent');
    if (fromParent) fromParent.onclick = () => importPanelsDialog(id, o.parent_order_id || 0, () => renderOrderDetail(main, id));
    const routeBtn = document.getElementById('dt-route');
    if (routeBtn) routeBtn.onclick = () => {
      if (odCutLocked(d.order)) { toast('该单已开料，禁止重新定线——防止已开板件与新版清单对不上、重复开料。确需调整：先取消对应完成标记（每步留痕），再重新定线。', 1); return; }
      openOrderRoute(id, () => showPage('orderDetail', id));
    };
    /* M1-99 留痕时间线默认收起，点按钮展开/收起 */
    const trFold = document.getElementById('dt-trace-fold');
    if (trFold) trFold.onclick = () => {
      const hidden = document.getElementById('dt-trace-body').classList.toggle('od-fold-hidden');
      trFold.textContent = hidden ? '展开 ▸' : '收起 ▾';
    };
    /* M1-83 详情里的开料提醒亦可点击快改 */
    const rmEl = main.querySelector('[data-act=remind]');
    if (rmEl) rmEl.onclick = () => odRemindDialog(o, () => renderOrderDetail(main, id));
    const linesBtn = document.getElementById('it-lines');
    if (linesBtn) linesBtn.onclick = async () => {
      try {
        const sup = await supplementRawText(id);
        if (!sup.count) { toast('补单还没有板件，先从正单导入或手工添加', 1); return; }
        showPage('convert', { supplementOrder: {
          id: id, order_no: o.order_no, csvText: sup.csvText, csvName: o.order_no + '_补单.csv',
          onApplied: () => showPage('orderDetail', id),
        } });
      } catch (e) { toast('打开产线调整失败：' + e.message, 1); }
    };
    const pLink = main.querySelector('a[data-act=parent]');
    if (pLink) pLink.onclick = () => showPage('orderDetail', o.parent_order_id);
    const syncCsv = async () => {
      const nm = ((d.files || []).find(f => f.kind === 'csv-src') || {}).orig_name || (o.order_no + '_补单.csv');
      try { await syncSupplementCsv(id, nm); } catch (e) { toast('标准清单生成失败：' + e.message, 1); }
    };
    const add = document.getElementById('it-add');
    if (add) add.onclick = async () => {
      const raw = await editPanelFieldsDialog(newManualRaw(o.order_no, o.address), {
        title: '手工添加板件（全部字段）',
        tip: '已自动生成新板件条码；标签「地址」统一取本补单的「小区/地址」，无需逐块填写。',
      });
      if (!raw) return;
      const body = Object.assign(rawToItem(raw), { raw: raw });
      try {
        const d2 = await api('/api/orders/' + id + '/items', { method: 'POST', json: body });
        await syncCsv();
        toast('已添加板件 ' + d2.pids.join('、') + '（新条码 ' + body.barcode + '）');
        renderOrderDetail(main, id);
      } catch (err) { toast(err.message, 1); }
    };
    main.querySelectorAll('a[data-edit]').forEach(a => {
      a.onclick = async () => {
        const it = d.items.find(x => x.id === parseInt(a.getAttribute('data-edit'), 10));
        if (!it) return;
        let raw = null; try { raw = JSON.parse(it.raw_json || 'null'); } catch (e) { }
        if (!Array.isArray(raw) || !raw.length) raw = itemToRaw(it);
        const edited = await editPanelFieldsDialog(raw, {
          title: '编辑板件全字段（' + it.pid + '）',
          tip: '改「项目地址」会同步到板件标签「地址」行与原始清单；从正单导入的板件条码与原板件保持一致。',
        });
        if (!edited) return;
        try {
          await api('/api/orders/' + id + '/items/' + it.id, { method: 'PUT', json: Object.assign(rawToItem(edited), { raw: edited }) });
          await syncCsv();
          toast('板件已保存并同步原始清单');
          renderOrderDetail(main, id);
        } catch (err) { toast(err.message, 1); }
      };
    });
    main.querySelectorAll('a[data-del]').forEach(a => {
      a.onclick = async () => {
        if (!confirm('删除这块板件？')) return;
        try {
          await api('/api/orders/' + id + '/items/' + a.getAttribute('data-del'), { method: 'DELETE' });
          await syncCsv();
          renderOrderDetail(main, id);
        } catch (e) { toast(e.message, 1); }
      };
    });
    };
    if (odDetailCache && odDetailCache.id === id) paint(odDetailCache.d);
    else main.innerHTML = '<h2>订单详情</h2><div class="card" id="odbox">加载中…</div>';
    let d;
    try { d = await api('/api/orders/' + id); }
    catch (e) { const box = seq === pageRenderSeq ? document.getElementById('odbox') : null; if (box) box.textContent = e.message; return; }
    if (seq !== pageRenderSeq) return;
    odDetailCache = { id: id, d: d };
    paint(d);
  }

  /* ---------------- 账号管理（M1-58 并入「⚙️ 系统设置」页，作为第三张卡） ---------------- */
  async function renderUsersCard(container, onReload) {
    const d = await api('/api/users');
    if (!container) return;
    const cat = me.catalog || [];
    const lbl = k => { const m = cat.find(x => x.key === k); return m ? m.label : k; };
    container.innerHTML = '<div class="card"><h3>👥 账号管理</h3>' +
      '<div class="toolbar"><button class="btn primary" id="us-new">＋ 新建账号</button><span class="hint">角色定默认模块；可为每个账号单独勾选可见模块（不勾=按角色默认）</span></div>' +
      '<table class="tbl"><thead><tr><th>账号</th><th>姓名</th><th>角色</th><th>可见模块</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>' +
      d.users.map(u =>
        '<tr><td class="mono">' + esc(u.username) + '</td><td>' + esc(u.display_name) + '</td>' +
        '<td>' + esc(u.roleName || u.role) + '</td>' +
        '<td style="font-size:12px;line-height:1.7">' + (u.eff || []).map(k => esc(lbl(k))).join('、') + '</td>' +
        '<td>' + (u.active ? '<span class="st st-正常">正常</span>' : '<span class="st st-已取消">停用</span>') + '</td>' +
        '<td>' + fmtTime(u.created_at) + '</td>' +
        '<td><a class="lnk" data-act="edit" data-id="' + u.id + '">编辑</a> <a class="lnk danger" data-act="del" data-id="' + u.id + '">删除</a></td></tr>').join('') +
      '</tbody></table></div></div>';
    const roles = { admin: '管理员', designer: '设计拆单', workshop: '车间', packing: '库房打包', sales: '业务' };
    const dlg = (edit) => {
      const u = edit || {};
      const m = document.createElement('div');
      m.className = 'modal-mask';
      m.innerHTML = '<div class="modal"><h3>' + (edit ? '编辑账号' : '新建账号') + '</h3>' +
        (edit ? '' : '<label>账号（字母/数字）</label><input id="m-user">') +
        '<label>姓名</label><input id="m-name" value="' + esc(u.display_name || '') + '">' +
        '<label>角色</label><select id="m-role">' + Object.keys(roles).map(k => '<option value="' + k + '"' + (u.role === k ? ' selected' : '') + '>' + roles[k] + '</option>').join('') + '</select>' +
        '<label>可见模块（勾选该账号能看到哪些模块）</label><div id="m-mods" style="display:flex;flex-wrap:wrap;gap:8px 16px;padding:6px 0"></div>' +
        '<p class="hint" id="m-mods-hint" style="margin:-2px 0 6px"></p>' +
        '<label>' + (edit ? '重置密码（留空不改）' : '初始密码（至少6位，首次登录会要求修改）') + '</label><input id="m-pass" type="password">' +
        '<label class="ck"><input type="checkbox" id="m-active"' + (u.active !== 0 ? ' checked' : '') + '> 启用账号</label>' +
        '<p class="err" id="m-err"></p>' +
        '<div class="mfoot"><button class="btn" id="m-cancel">取消</button><button class="btn primary" id="m-ok">保存</button></div></div>';
      document.body.appendChild(m);
      const rd = me.role_defaults || {};
      const catKeys = cat.map(x => x.key);
      /* 模块勾选区的值：优先该账号已存的自定义勾选，否则按角色默认预填 */
      function renderMods() {
        const role = m.querySelector('#m-role').value;
        const box = m.querySelector('#m-mods'), hint = m.querySelector('#m-mods-hint');
        if (role === 'admin') {
          box.innerHTML = cat.map(x => '<label class="ck" style="opacity:.55"><input type="checkbox" checked disabled> ' + x.icon + ' ' + esc(x.label) + (x.phase ? ' <i class="tag">Phase' + x.phase + '</i>' : '') + '</label>').join('');
          hint.textContent = '管理员始终可见全部模块（含系统设置/操作日志）';
          return;
        }
        let checked;
        if (edit && String(u.modules || '').trim()) {
          checked = String(u.modules).split(',').map(s => s.trim()).filter(k => catKeys.includes(k));   // 沿用已存勾选
          hint.textContent = '该账号已自定义模块勾选（空勾选=无业务模块可见）';
        } else {
          checked = (rd[role] || []).filter(k => catKeys.includes(k));
          hint.textContent = '当前按角色「' + roles[role] + '」默认勾选，可自由增减；全部不勾=该账号进系统后看不到任何业务模块';
        }
        box.innerHTML = cat.map(x =>
          '<label class="ck"><input type="checkbox" data-mod="' + x.key + '"' + (checked.includes(x.key) ? ' checked' : '') + '> ' + x.icon + ' ' + esc(x.label) + (x.phase ? ' <i class="tag">Phase' + x.phase + '</i>' : '') + '</label>').join('');
      }
      renderMods();
      m.querySelector('#m-role').onchange = renderMods;
      m.querySelector('#m-cancel').onclick = () => m.remove();
      m.querySelector('#m-ok').onclick = async () => {
        const mods = Array.prototype.map.call(m.querySelectorAll('input[data-mod]:checked'), c => c.getAttribute('data-mod'));
        try {
          if (edit) {
            await api('/api/users/' + u.id, {
              method: 'PUT',
              json: {
                display_name: m.querySelector('#m-name').value,
                role: m.querySelector('#m-role').value,
                modules: mods,
                active: m.querySelector('#m-active').checked,
                password: m.querySelector('#m-pass').value || undefined,
              },
            });
          } else {
            await api('/api/users', {
              method: 'POST',
              json: {
                username: m.querySelector('#m-user').value.trim(),
                display_name: m.querySelector('#m-name').value,
                role: m.querySelector('#m-role').value,
                modules: mods,
                password: m.querySelector('#m-pass').value,
              },
            });
          }
          m.remove(); toast('已保存（模块权限刷新页面后生效）'); if (onReload) onReload();
        } catch (e) { m.querySelector('#m-err').textContent = e.message; }
      };
    };
    container.querySelector('#us-new').onclick = () => dlg(null);
    container.querySelectorAll('a[data-act=edit]').forEach(a => {
      a.onclick = () => dlg(d.users.find(x => x.id === parseInt(a.getAttribute('data-id'), 10)));
    });
    container.querySelectorAll('a[data-act=del]').forEach(a => {
      a.onclick = async () => {
        if (!confirm('确定删除该账号？')) return;
        try { await api('/api/users/' + a.getAttribute('data-id'), { method: 'DELETE' }); toast('已删除'); if (onReload) onReload(); } catch (e) { toast(e.message, 1); }
      };
    });
  }

  /* ---------------- 操作日志 ---------------- */
  async function renderAudit(main) {
    const d = await api('/api/audit?limit=300');
    main.innerHTML = '<h2>📝 操作日志（最近 ' + d.logs.length + ' 条）</h2>' +
      '<div class="card"><table class="tbl"><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>内容</th><th>IP</th></tr></thead><tbody>' +
      d.logs.map(l => '<tr><td>' + fmtTime(l.at) + '</td><td>' + esc(l.username) + '</td><td class="mono">' + esc(l.action) + '</td><td>' + esc(l.detail) + '</td><td>' + esc(l.ip) + '</td></tr>').join('') +
      '</tbody></table></div>';
  }

  /* ---------------- 余料库（M4 Phase1.5） ---------------- */
  let rmListCache = null;   /* M1-100 切页秒开：缓存最近一次无筛选余料列表，切页先直出再静默刷新 */
  async function renderRemnants(main) {
    const canWrite = (me.modules || []).includes('remnants');
    const statuses = ['在库', '排版中', '已用', '用完'];
    main.innerHTML = '<h2>♻️ 余料库</h2>' +
      '<div class="toolbar">' +
      '<input id="rm-kw" placeholder="扫码或搜编号/材质/订单/位置，回车即查" style="width:300px">' +
      '<select id="rm-status"><option value="">全部状态</option></select>' +
      '<button class="btn" id="rm-refresh">🔍 查询</button>' +
      '<span style="flex:1"></span>' +
      (canWrite ? '<button class="btn primary" id="rm-add">＋ 手工入库</button>' : '') +
      '<button class="btn" id="rm-print">🖨 打印选中标签</button>' +
      '</div>' +
      '<div class="card"><p class="hint">排完一块板剩下的可用料都记在这里：下个订单排版时点「♻️ 选用余料」直接挑着用；标签与板件标签同版式，二维码扫出来的就是余料编号。</p>' +
      '<table class="tbl" id="rm-tbl"><thead><tr>' +
      '<th style="width:26px"></th><th>编号</th><th>尺寸(mm)</th><th>材质/颜色</th><th>来源订单</th><th>位置</th><th>状态</th><th>入库时间</th><th>备注</th><th>操作</th>' +
      '</tr></thead><tbody><tr><td colspan="10">加载中…</td></tr></tbody></table></div>' +
      '<div id="rm-modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:50">' +
      '<div class="card" style="width:420px;margin:80px auto">' +
      '<h3 id="rm-modal-title" style="margin-top:0">手工入库</h3>' +
      '<p><label>长(mm)　<input id="rm-f-L" type="number" style="width:120px"></label>　<label>宽(mm)　<input id="rm-f-W" type="number" style="width:120px"></label></p>' +
      '<p><label>材质　<input id="rm-f-material" style="width:140px"></label>　<label>颜色　<input id="rm-f-color" style="width:110px"></label></p>' +
      '<p><label>来源订单　<input id="rm-f-order" style="width:220px"></label></p>' +
      '<p><label>存放位置　<input id="rm-f-location" placeholder="如 料架A3" style="width:160px"></label>　<label>状态　<select id="rm-f-status"></select></label></p>' +
      '<p><label>备注　<input id="rm-f-note" style="width:320px"></label></p>' +
      '<p style="text-align:right"><button class="btn" id="rm-cancel">取消</button> <button class="btn primary" id="rm-save">保存</button></p>' +
      '</div></div>';
    document.getElementById('rm-status').innerHTML = '<option value="">全部状态</option>' + statuses.map(s => '<option>' + s + '</option>').join('');
    document.getElementById('rm-f-status').innerHTML = statuses.map(s => '<option>' + s + '</option>').join('');

    const selIds = {};
    let lastRows = [];
    /* M1-100 余料库秒开：无筛选时先用上次列表直出，再静默拉最新；切页序号作废旧响应 */
    const rmSeq = pageRenderSeq;
    const paint = list => {
      lastRows = list || [];
      const tb = document.querySelector("#rm-tbl tbody");
      if (!tb) return;
      if (!lastRows.length) { tb.innerHTML = '<tr><td colspan="10" class="empty">余料库是空的 — 排版页排完板点「📦 余料入库」，或点右上角手工入库</td></tr>'; return; }
      tb.innerHTML = lastRows.map(r =>
        '<tr data-id="' + r.id + '">' +
        '<td><input type="checkbox" class="rm-chk" data-id="' + r.id + '"></td>' +
        '<td><b class="mono">' + esc(r.code) + '</b></td>' +
        '<td><b>' + r.L + '×' + r.W + '</b></td>' +
        '<td>' + esc([r.material, r.color].filter(Boolean).join(' / ')) + '</td>' +
        '<td>' + esc(r.from_order) + '</td>' +
        '<td>' + esc(r.location) + '</td>' +
        '<td><span class="tag ' + (r.status === '在库' ? 'blue' : r.status === '排版中' ? 'orange' : 'gray') + '">' + esc(r.status) + '</span></td>' +
        '<td>' + esc(String(r.created_at).slice(0, 16)) + '</td>' +
        '<td>' + esc(r.note) + '</td>' +
        '<td class="mono">' +
        '<a class="lnk" data-act="print">标签</a>' +
        (canWrite ? ' <a class="lnk" data-act="edit">编辑</a>' +
          (r.status === '在库' || r.status === '排版中' ? ' <a class="lnk" data-act="used">用掉</a> <a class="lnk" data-act="gone">用完</a>' : '') +
          (r.status !== '在库' ? ' <a class="lnk" data-act="back">回库</a>' : '') : '') +
        '</td></tr>'
      ).join("");
      tb.querySelectorAll("a[data-act]").forEach(a => {
        const id = parseInt(a.closest("tr").getAttribute("data-id"), 10);
        const row = lastRows.find(x => x.id === id);
        const act = a.getAttribute("data-act");
        a.onclick = async () => {
          try {
            if (act === "print") return printOne(row);
            if (act === "edit") return openModal(row);
            if (act === "used") return setStatus(row, "已用", "确认这块余料已整块用掉？");
            if (act === "gone") return setStatus(row, "用完", "确认这块余料已用完（不再可用）？");
            if (act === "back") return setStatus(row, "在库", "把这块余料恢复为在库？");
          } catch (e) { toast(e.message, 1); }
        };
      });
      tb.querySelectorAll(".rm-chk").forEach(c => {
        c.onchange = () => { if (c.checked) selIds[c.getAttribute("data-id")] = 1; else delete selIds[c.getAttribute("data-id")]; };
      });
    };
    const load = async () => {
      const kwEl = document.getElementById("rm-kw"), stEl = document.getElementById("rm-status");
      if (!kwEl || !stEl || rmSeq !== pageRenderSeq) return;
      const q = new URLSearchParams();
      const kw = kwEl.value.trim();
      if (kw) q.set("kw", kw);
      const st = stEl.value;
      if (st) q.set("status", st);
      const noFilter = !kw && !st;
      if (noFilter && Array.isArray(rmListCache)) paint(rmListCache);   /* 缓存直出，不等网络 */
      try {
        const d = await api("/api/remnants?" + q.toString());
        if (noFilter && !rmListCache) rmListCache = d.remnants || [];   /* 切页后才回来的首次结果补缓存，不覆盖已有 */
        if (rmSeq !== pageRenderSeq) return;
        if (noFilter) rmListCache = d.remnants || [];
        paint(d.remnants);
      } catch (e) { if (rmSeq === pageRenderSeq) toast(e.message, 1); }
    };
    function printOne(row) {
      const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
      RemnantLabel.renderLabel(row, cv.getContext('2d'), 885, 531);
      Labels.printHTML(Labels.buildImgDoc(['<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">']));
    }
    document.getElementById('rm-print').onclick = () => {
      const ids = Object.keys(selIds);
      if (!ids.length) { toast('先勾选要打印标签的余料', 1); return; }
      const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
      const imgs = [];
      ids.forEach(id => {
        const row = lastRows.find(x => String(x.id) === id);
        if (!row) return;
        RemnantLabel.renderLabel(row, cv.getContext('2d'), 885, 531);
        imgs.push('<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">');
      });
      if (!imgs.length) { toast('选中的余料已不在当前列表，重新查询后再打印', 1); return; }
      Labels.printHTML(Labels.buildImgDoc(imgs));
    };
    document.getElementById('rm-refresh').onclick = () => load().catch(e => toast(e.message, 1));
    document.getElementById('rm-kw').onkeydown = e => { if (e.key === 'Enter') load().catch(e2 => toast(e2.message, 1)); };
    document.getElementById('rm-status').onchange = () => load().catch(e => toast(e.message, 1));
    load().catch(e => toast(e.message, 1));

    async function setStatus(row, status, msg) {
      if (!confirm(msg)) return;
      await api('/api/remnants/' + row.id, { method: 'PUT', jsonBody: { status } });
      toast(row.code + ' → ' + status);
      load().catch(() => {});
    }

    /* 手工入库 / 编辑 弹窗 */
    let editing = null;
    function openModal(row) {
      editing = row || null;
      document.getElementById('rm-modal-title').textContent = row ? '编辑余料 ' + row.code : '手工入库';
      document.getElementById('rm-f-L').value = row ? row.L : '';
      document.getElementById('rm-f-W').value = row ? row.W : '';
      document.getElementById('rm-f-material').value = row ? row.material : '';
      document.getElementById('rm-f-color').value = row ? row.color : '';
      document.getElementById('rm-f-order').value = row ? row.from_order : '';
      document.getElementById('rm-f-location').value = row ? row.location : '';
      document.getElementById('rm-f-note').value = row ? row.note : '';
      document.getElementById('rm-f-status').value = row ? row.status : '在库';
      document.getElementById('rm-f-status').parentElement.style.display = row ? '' : 'none';
      document.getElementById('rm-modal').style.display = '';
    }
    if (canWrite) {
      document.getElementById('rm-add').onclick = () => openModal(null);
      document.getElementById('rm-cancel').onclick = () => { document.getElementById('rm-modal').style.display = 'none'; };
      document.getElementById('rm-save').onclick = async () => {
        const bodyF = {
          L: document.getElementById('rm-f-L').value,
          W: document.getElementById('rm-f-W').value,
          material: document.getElementById('rm-f-material').value,
          color: document.getElementById('rm-f-color').value,
          from_order: document.getElementById('rm-f-order').value,
          location: document.getElementById('rm-f-location').value,
          note: document.getElementById('rm-f-note').value,
        };
        try {
          if (editing) {
            bodyF.status = document.getElementById('rm-f-status').value;
            await api('/api/remnants/' + editing.id, { method: 'PUT', jsonBody: bodyF });
            toast('余料 ' + editing.code + ' 已更新');
          } else {
            const d = await api('/api/remnants', { method: 'POST', jsonBody: bodyF });
            toast('已入库 ' + d.remnants.map(r => r.code).join('、'));
            if (confirm('打印刚入库的余料标签？')) {
              const cv = document.createElement('canvas'); cv.width = 885; cv.height = 531;
              const imgs = d.remnants.map(r => { RemnantLabel.renderLabel(r, cv.getContext('2d'), 885, 531); return '<img src="' + cv.toDataURL('image/jpeg', 0.92) + '">'; });
              Labels.printHTML(Labels.buildImgDoc(imgs));
            }
          }
          document.getElementById('rm-modal').style.display = 'none';
          load().catch(() => {});
        } catch (e) { toast(e.message, 1); }
      };
    }
  }

  /* ---------------- 系统设置（M1-57，仅管理员） ---------------- */
  async function renderSettings(main) {
    const seq = pageRenderSeq;
    main.innerHTML = '<h2>⚙️ 系统设置</h2>' +
      '<p class="page-sub">密码、角色与转换关键字由管理员统一配置，对所有登录用户生效；账号信息存在服务器，改动即时生效。</p>' +
      '<div class="st-tabs" id="st-tabs">' +
      '<button class="st-tab on" data-pane="pwd">🔒 密码管理</button>' +
      '<button class="st-tab" data-pane="roles">✏️ 角色权限</button>' +
      '<button class="st-tab" data-pane="kw">🤖 转换关键字</button>' +
      '<button class="st-tab" data-pane="users">👥 账号管理</button>' +
      '</div>' +
      '<div class="st-pane on" id="st-pane-pwd">' +
      '<div class="card"><h3>🔒 清单转换 · 重复导入覆盖密码</h3>' +
      '<p class="hint">在「📄 清单转换」一键导入订单时：若目标订单状态还是<b>「已导入」</b>，看完影响面确认即可覆盖为新版本；' +
      '只要状态不是「已导入」（排版中 / 生产中 / 开料完成 / 打包中 / 已发货等），除影响面确认外还<b>必须输入此密码</b>才能导入。' +
      '这是全体人员共用的一个密码，由管理员设置，服务端只存加密哈希、不明文。未设置密码时，非「已导入」订单一律禁止覆盖。</p>' +
      '<p id="st-cur" class="hint">正在读取配置…</p>' +
      '<label>设置 / 修改覆盖密码（至少 6 位）</label><input id="st-pwd" type="password" autocomplete="new-password">' +
      '<label>再输一遍新密码</label><input id="st-pwd2" type="password" autocomplete="new-password">' +
      '<p class="err" id="st-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-save">💾 保存密码</button>' +
      '<button class="btn danger" id="st-clear">清除密码</button></div></div>' +
      /* 卡2：雕刻机开料确认密码（M1-61） */
      '<div class="card"><h3>🪛 雕刻机开料确认密码</h3>' +
      '<p class="hint">雕刻机开料在「柜柜」软件外完成，系统无法自动感知。负责雕刻机的同事开完料后在<b>「🔨 开料排版」界面点「雕刻机完成」</b>；<b>设置密码后打勾或取消都必须输入此密码</b>，与电子锯密码相互独立、防止误点。未设置密码时点按钮弹确认框即可。</p>' +
      '<p id="st-cc-cur" class="hint">正在读取配置…</p>' +
      '<label>设置 / 修改雕刻机开料密码（至少 6 位）</label><input id="st-cc-pwd" type="password" autocomplete="new-password">' +
      '<label>再输一遍新密码</label><input id="st-cc-pwd2" type="password" autocomplete="new-password">' +
      '<p class="err" id="st-cc-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-cc-save">💾 保存密码</button>' +
      '<button class="btn danger" id="st-cc-clear">清除密码</button></div></div>' +
      /* 卡2.4：电子锯指定完成密码（M1-63，与雕刻机密码独立） */
      '<div class="card"><h3>🪚 电子锯指定完成密码</h3>' +
      '<p class="hint">电子锯师傅开完料后在「🔨 开料排版」界面点「电子锯完成」；此密码与雕刻机密码<b>相互独立</b>，两人同界面作业也不会误点对方按钮。设置密码后打勾或取消都必须输入此密码，未设置密码时点按钮弹确认框即可；大板全部勾开（如 4/4）时系统自动认定完成，无需再点指定完成。</p>' +
      '<p id="st-sw-cur" class="hint">正在读取配置…</p>' +
      '<label>设置 / 修改电子锯完成密码（至少 6 位）</label><input id="st-sw-pwd" type="password" autocomplete="new-password">' +
      '<label>再输一遍新密码</label><input id="st-sw-pwd2" type="password" autocomplete="new-password">' +
      '<p class="err" id="st-sw-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-sw-save">💾 保存密码</button>' +
      '<button class="btn danger" id="st-sw-clear">清除密码</button></div></div>' +
      /* 卡2.6：交期解锁独立密码（M1-90，与管理员账号无关，可设 123 这类简单密码） */
      '<div class="card"><h3>📅 交期解锁密码</h3>' +
      '<p class="hint">订单列表交期直接选日期并点「🔒 锁定」；解锁需输入此<b>独立密码</b>，与登录密码、管理员账号均无关，可设简单密码（如 123）。未设置密码时解锁弹确认框即可。</p>' +
      '<p id="st-due-cur" class="hint">正在读取配置…</p>' +
      '<label>设置 / 修改交期解锁密码（1 位以上即可）</label><input id="st-due-pwd" type="password" autocomplete="new-password">' +
      '<label>再输一遍新密码</label><input id="st-due-pwd2" type="password" autocomplete="new-password">' +
      '<p class="err" id="st-due-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-due-save">💾 保存密码</button>' +
      '<button class="btn danger" id="st-due-clear">清除密码</button></div></div>' +
      '</div>' +
      '<div class="st-pane" id="st-pane-roles">' +
      /* 卡2.5：订单管理允许修改设计师的角色（M1-62） */
      '<div class="card"><h3>✏️ 订单管理 · 允许修改设计师的角色</h3>' +
      '<p class="hint">勾选哪些角色可以在「📋 订单管理」列表直接改订单的设计师姓名；默认仅管理员与设计拆单。以后要增减谁可改，在这里勾一勾保存即可，无需改代码。</p>' +
      '<div id="st-droles" style="display:flex;gap:14px;flex-wrap:wrap;margin:8px 0"></div>' +
      '<p class="err" id="st-droles-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-droles-save">💾 保存角色设置</button></div></div>' +
      '</div>' +
      '<div class="st-pane" id="st-pane-kw">' +
      /* 卡3：AI 工具转换设置（原在「🤖 AI 工具」页） */
      '<div class="card"><h3>⚙️ AI 工具 · 转换设置（生产加工单面积摘要关键字）</h3>' +
      '<p class="hint">命中「单双面关键字」的板件计入单双面总面积，命中「异形关键字」的计入异形面积。留空则用系统默认。改动即时生效；点「存为默认」后所有人生成时都用这套（仅管理员可改）。</p>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap">' +
      '<div style="flex:1;min-width:280px"><label>单双面关键字（逗号分隔）</label>' +
      '<textarea id="st-dk" rows="3" style="width:100%"></textarea></div>' +
      '<div style="flex:1;min-width:280px"><label>异形关键字（逗号分隔）</label>' +
      '<textarea id="st-sk" rows="3" style="width:100%"></textarea></div>' +
      '</div>' +
      '<p class="err" id="st-kwerr"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-save-kws">💾 存为默认</button></div></div>' +
      /* 卡3.2：AI 问答接口（M1-94，规则优先，Key 仅兜底） */
      '<div class="card"><h3>🤖 AI 问答接口（可选 · 规则优先）</h3>' +
      '<p class="hint">「🤖 AI 工具」里能用规则查到的（订单状态、缺报价单、未下发、交期、材质、打包）一律<b>不调用接口、不消耗额度</b>；' +
      '只有规则答不上来时才用这里配置的 OpenAI 兼容接口回答，且<b>只读</b>——模型不能修改任何订单、排版或开料数据。' +
      '不配置也能正常使用全部规则查询。接口调用由服务器发出，员工电脑无需安装任何东西。</p>' +
      '<p id="st-llm-cur" class="hint">正在读取配置…</p>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap">' +
      '<div style="flex:1;min-width:260px"><label>接口地址（DeepSeek 填 https://api.deepseek.com/v1，填到 /v1 为止；填完整链接也能自动识别）</label>' +
      '<input id="st-llm-url" placeholder="https://api.deepseek.com/v1"></div>' +
      '<div style="flex:1;min-width:180px"><label>模型名（如 deepseek-chat）</label>' +
      '<input id="st-llm-model" placeholder="deepseek-chat"></div></div>' +
      '<label>API Key（留空=不修改已保存的 Key）</label><input id="st-llm-key" type="password" autocomplete="new-password">' +
      '<label>每人每日 Key 问答上限（1~200，默认 20；全厂每日硬上限 200）</label>' +
      '<input id="st-llm-limit" type="number" min="1" max="200" style="width:120px">' +
      '<p class="err" id="st-llm-err"></p>' +
      '<div class="toolbar"><button class="btn primary" id="st-llm-save">💾 保存接口配置</button>' +
      '<button class="btn danger" id="st-llm-clear">清除 Key</button></div></div>' +
      '</div>' +
      '<div class="st-pane" id="st-pane-users">' +
      /* 卡3：账号管理（原左侧独立菜单） */
      '<div id="st-users"></div>' +
      '</div>';
    /* tab 切换：只切换显示，绑定与数据加载不受影响 */
    document.querySelectorAll('#st-tabs .st-tab').forEach(t => {
      t.onclick = () => {
        document.querySelectorAll('#st-tabs .st-tab').forEach(x => x.classList.toggle('on', x === t));
        document.querySelectorAll('.st-pane').forEach(p => p.classList.toggle('on', p.id === 'st-pane-' + t.getAttribute('data-pane')));
      };
    });
    const cur = document.getElementById('st-cur'), errEl = document.getElementById('st-err');
    async function load() {
      try {
        const d = await api('/api/settings/overwrite-password');
        if (seq !== pageRenderSeq || !cur) return;
        cur.innerHTML = d.configured
          ? '当前状态：<b style="color:#389e0d">已设置覆盖密码</b>'
          : '当前状态：<b style="color:#d4380d">未设置</b>（非「已导入」订单将被禁止覆盖）';
      } catch (e) { if (seq === pageRenderSeq && cur) cur.textContent = '读取失败：' + e.message; }
    }
    async function loadKws() {
      try {
        const d = await api('/api/aitools/settings');
        if (seq !== pageRenderSeq) return;
        const dk = document.getElementById('st-dk'), sk = document.getElementById('st-sk');
        if (dk && document.activeElement !== dk) dk.value = d.double_kws || '';
        if (sk && document.activeElement !== sk) sk.value = d.special_kws || '';
      } catch (e) { const k = document.getElementById('st-kwerr'); if (seq === pageRenderSeq && k) k.textContent = '读取失败：' + e.message; }
    }
    const ccCur = document.getElementById('st-cc-cur'), ccErr = document.getElementById('st-cc-err');
    async function loadCncPwd() {
      try {
        const d = await api('/api/settings/cnc-cut-password');
        if (seq !== pageRenderSeq || !ccCur) return;
        ccCur.innerHTML = d.configured
          ? '当前状态：<b style="color:#389e0d">已设置雕刻机开料密码</b>'
          : '当前状态：<b style="color:#d4380d">未设置</b>（点「雕刻机完成」弹确认框即可）';
      } catch (e) { if (seq === pageRenderSeq && ccCur) ccCur.textContent = '读取失败：' + e.message; }
    }
    const swCur = document.getElementById('st-sw-cur'), swErr = document.getElementById('st-sw-err');
    async function loadSawPwd() {
      try {
        const d = await api('/api/settings/saw-done-password');
        if (seq !== pageRenderSeq || !swCur) return;
        swCur.innerHTML = d.configured
          ? '当前状态：<b style="color:#389e0d">已设置电子锯完成密码</b>'
          : '当前状态：<b style="color:#d4380d">未设置</b>（点「电子锯完成」弹确认框即可）';
      } catch (e) { if (seq === pageRenderSeq && swCur) swCur.textContent = '读取失败：' + e.message; }
    }
    const dueCur = document.getElementById('st-due-cur'), dueErr = document.getElementById('st-due-err');
    async function loadDuePwd() {
      try {
        const d = await api('/api/settings/due-unlock-password');
        if (seq !== pageRenderSeq || !dueCur) return;
        dueCur.innerHTML = d.configured
          ? '当前状态：<b style="color:#389e0d">已设置交期解锁密码</b>'
          : '当前状态：<b style="color:#d4380d">未设置</b>（解锁交期弹确认框即可）';
      } catch (e) { if (seq === pageRenderSeq && dueCur) dueCur.textContent = '读取失败：' + e.message; }
    }
    const ROLE_NAMES = { admin: '管理员', designer: '设计拆单', sales: '业务', workshop: '车间', packing: '打包' };
    async function loadDesignerRoles() {
      const box = document.getElementById('st-droles');
      try {
        const d = await api('/api/settings/designer-roles');
        if (seq !== pageRenderSeq || !box) return;
        const cur = d.roles || [], all = d.all || Object.keys(ROLE_NAMES);
        box.innerHTML = all.map(r => '<label style="display:inline-flex;align-items:center;gap:5px;font-weight:normal">' +
          '<input type="checkbox" data-role="' + esc(r) + '"' + (cur.includes(r) ? ' checked' : '') + '>' + esc(ROLE_NAMES[r] || r) + '</label>').join('');
      } catch (e) { if (seq === pageRenderSeq && box) box.textContent = '读取失败：' + e.message; }
    }
    const llmCur = document.getElementById('st-llm-cur'), llmErr = document.getElementById('st-llm-err');
    async function loadLlm() {
      try {
        const d = await api('/api/aitools/llm-settings');
        if (seq !== pageRenderSeq || !llmCur) return;
        const miss = [];
        if (!d.base_url) miss.push('接口地址');
        if (!d.model) miss.push('模型名');
        if (!d.has_key) miss.push('API Key');
        llmCur.innerHTML = !miss.length
          ? '当前状态：<b style="color:#389e0d">已启用 AI 兜底</b>（Key 尾号 ' + esc(d.key_tail) + '）｜今日已用 ' + d.today_used + ' / 全厂 ' + d.global_cap + ' 次，你 ' + d.today_mine + ' / ' + d.daily_limit + ' 次'
          : '当前状态：<b style="color:#d4380d">未启用</b>，还缺：' + esc(miss.join('、')) + '（补齐后规则查不到才走 AI；规则查询照常免费可用）';
        const u = document.getElementById('st-llm-url'), m = document.getElementById('st-llm-model'), l = document.getElementById('st-llm-limit');
        if (u && document.activeElement !== u) u.value = d.base_url || '';
        if (m && document.activeElement !== m) m.value = d.model || '';
        if (l && document.activeElement !== l) l.value = d.daily_limit || 20;
      } catch (e) { if (seq === pageRenderSeq && llmCur) llmCur.textContent = '读取失败：' + e.message; }
    }
    const reloadUsers = () => renderUsersCard(main.querySelector('#st-users'), reloadUsers);
    await Promise.all([load(), loadCncPwd(), loadSawPwd(), loadDuePwd(), loadDesignerRoles(), loadKws(), loadLlm(), reloadUsers()]);
    if (seq !== pageRenderSeq) return;
    document.getElementById('st-cc-save').onclick = async () => {
      const p1 = document.getElementById('st-cc-pwd').value, p2 = document.getElementById('st-cc-pwd2').value;
      ccErr.textContent = '';
      if (p1 !== p2) { ccErr.textContent = '两次密码不一致'; return; }
      if (p1.length < 6) { ccErr.textContent = '密码至少 6 位'; return; }
      try {
        await api('/api/settings/cnc-cut-password', { method: 'PUT', json: { password: p1 } });
        document.getElementById('st-cc-pwd').value = ''; document.getElementById('st-cc-pwd2').value = '';
        toast('雕刻机开料密码已保存'); await loadCncPwd();
      } catch (e) { ccErr.textContent = e.message; }
    };
    document.getElementById('st-cc-clear').onclick = async () => {
      if (!confirm('清除雕刻机开料密码？清除后所有人将不能打勾雕刻机已开料。')) return;
      try { await api('/api/settings/cnc-cut-password', { method: 'PUT', json: { clear: true } }); toast('已清除雕刻机开料密码'); await loadCncPwd(); }
      catch (e) { ccErr.textContent = e.message; }
    };
    document.getElementById('st-save').onclick = async () => {
      const p1 = document.getElementById('st-pwd').value, p2 = document.getElementById('st-pwd2').value;
      errEl.textContent = '';
      if (p1 !== p2) { errEl.textContent = '两次密码不一致'; return; }
      if (p1.length < 6) { errEl.textContent = '密码至少 6 位'; return; }
      try {
        await api('/api/settings/overwrite-password', { method: 'PUT', json: { password: p1 } });
        document.getElementById('st-pwd').value = ''; document.getElementById('st-pwd2').value = '';
        toast('覆盖密码已保存'); await load();
      } catch (e) { errEl.textContent = e.message; }
    };
    document.getElementById('st-clear').onclick = async () => {
      if (!confirm('清除覆盖密码？清除后，状态不是「已导入」的订单将一律禁止在「清单转换」重复导入覆盖。')) return;
      try { await api('/api/settings/overwrite-password', { method: 'PUT', json: { clear: true } }); toast('已清除覆盖密码'); await load(); }
      catch (e) { errEl.textContent = e.message; }
    };
    document.getElementById('st-sw-save').onclick = async () => {
      const p1 = document.getElementById('st-sw-pwd').value, p2 = document.getElementById('st-sw-pwd2').value;
      swErr.textContent = '';
      if (p1 !== p2) { swErr.textContent = '两次密码不一致'; return; }
      if (p1.length < 6) { swErr.textContent = '密码至少 6 位'; return; }
      try {
        await api('/api/settings/saw-done-password', { method: 'PUT', json: { password: p1 } });
        document.getElementById('st-sw-pwd').value = ''; document.getElementById('st-sw-pwd2').value = '';
        toast('电子锯完成密码已保存'); await loadSawPwd();
      } catch (e) { swErr.textContent = e.message; }
    };
    document.getElementById('st-sw-clear').onclick = async () => {
      if (!confirm('清除电子锯指定完成密码？清除后所有人将不能标记电子锯已完成。')) return;
      try { await api('/api/settings/saw-done-password', { method: 'PUT', json: { clear: true } }); toast('已清除电子锯完成密码'); await loadSawPwd(); }
      catch (e) { swErr.textContent = e.message; }
    };
    document.getElementById('st-due-save').onclick = async () => {
      const p1 = document.getElementById('st-due-pwd').value, p2 = document.getElementById('st-due-pwd2').value;
      dueErr.textContent = '';
      if (p1 !== p2) { dueErr.textContent = '两次密码不一致'; return; }
      if (!p1) { dueErr.textContent = '请输入密码（可设简单密码，如 123）'; return; }
      try {
        await api('/api/settings/due-unlock-password', { method: 'PUT', json: { password: p1 } });
        document.getElementById('st-due-pwd').value = ''; document.getElementById('st-due-pwd2').value = '';
        toast('交期解锁密码已保存'); await loadDuePwd();
      } catch (e) { dueErr.textContent = e.message; }
    };
    document.getElementById('st-due-clear').onclick = async () => {
      if (!confirm('清除交期解锁密码？清除后解锁交期弹确认框即可。')) return;
      try { await api('/api/settings/due-unlock-password', { method: 'PUT', json: { clear: true } }); toast('已清除交期解锁密码'); await loadDuePwd(); }
      catch (e) { dueErr.textContent = e.message; }
    };
    document.getElementById('st-droles-save').onclick = async () => {
      const roles = Array.prototype.map.call(document.querySelectorAll('#st-droles input[data-role]:checked'), el => el.getAttribute('data-role'));
      const err = document.getElementById('st-droles-err'); err.textContent = '';
      try {
        await api('/api/settings/designer-roles', { method: 'PUT', json: { roles: roles } });
        toast('可修改设计师的角色已保存，相关人员刷新页面后生效');
        await loadDesignerRoles();
      } catch (e) { err.textContent = e.message; }
    };
    document.getElementById('st-save-kws').onclick = async () => {
      const dk = document.getElementById('st-dk').value, sk = document.getElementById('st-sk').value;
      const kwErr = document.getElementById('st-kwerr'); kwErr.textContent = '';
      try {
        await api('/api/aitools/settings', { method: 'PUT', json: { double_kws: dk, special_kws: sk } });
        toast('已保存为默认关键字');
      } catch (e) { kwErr.textContent = e.message; }
    };
    document.getElementById('st-llm-save').onclick = async () => {
      const body = {
        base_url: document.getElementById('st-llm-url').value,
        model: document.getElementById('st-llm-model').value,
        api_key: document.getElementById('st-llm-key').value,
        daily_limit: document.getElementById('st-llm-limit').value,
        enabled: true,
      };
      llmErr.textContent = '';
      try {
        await api('/api/aitools/llm-settings', { method: 'PUT', json: body });
        document.getElementById('st-llm-key').value = '';
        toast('AI 问答接口已保存（规则优先，不配置也能用）');
        await loadLlm();
      } catch (e) { llmErr.textContent = e.message; }
    };
    document.getElementById('st-llm-clear').onclick = async () => {
      if (!confirm('清除 API Key？清除后只保留规则查询，不再调用 AI 接口。')) return;
      try { await api('/api/aitools/llm-settings', { method: 'PUT', json: { clear_key: true } }); toast('已清除 API Key'); await loadLlm(); }
      catch (e) { llmErr.textContent = e.message; }
    };
  }

  /* ---------------- 关于 ---------------- */
  function renderAbout(main) {
    fetch('/api/health').then(r => r.json()).then(h => {
      main.innerHTML = '<h2>ℹ️ 关于系统</h2>' +
        '<p class="page-sub">查看系统版本、数据目录与更新方式；遇到问题先看左侧「❓ 帮助」。</p>' +
        '<div class="card">' +
        '<p><b>板到成功</b>（定制家具工厂管理系统） ' + esc(h.version || '') + '　<span class="hint">前端构建：' + esc(window.FMS_FE_VERSION || '未知') + '（浏览器刷新后如果这里没变化，说明页面被缓存）</span></p>' +
        '<p class="hint">油漆免漆双工艺 · 电子锯雕刻机双设备——定制家具工厂管理系统就找板到成功</p>' +
        '<p><b>当前数据目录：</b><span class="mono">' + esc(h.dataDir || '未知') + '</span>　' +
        '<span class="hint">如果重启后找不到订单，先核对这个路径——说明启动方式连错了数据库</span></p>' +
        '<p>模块规划：订单管理 → 开料排版 → 分拣打包 → AI 工具 → 收货发货 → 采购/报表（按 PRD 逐步交付）</p>' +
        '<p>服务器时间：' + esc(h.time) + '</p>' +
        '<p class="hint">数据每日自动备份保留 30 天。更新系统：服务器上双击 app\\deploy\\更新系统.bat（老版本自动归档）；' +
        '出问题双击 回滚系统.bat 一键退回老版本，数据目录永远不受更新影响。</p></div>';
    });
  }

  /* M1-95 暴露两个既有建单弹窗给「🤖 AI 工具」复用（弹窗逻辑零改动，仅加可选建单回调） */
  window.FmsOrderDialogs = {
    importList: importListDialog,
    order: orderDialog,
    panels: importPanelsDialog,
  };

  /* M1-105 一键锁定后的续操作桥接（方案A）：只给有订单管理权限的人用，车间锁定不弹窗不跳转。
     权限口径 = 可见 orders 模块 且 角色属于可操作订单的 admin/designer（与详情页 canDetail 一致）；
     workshop 默认含 orders 菜单，只判模块会误放行，故必须叠加角色限制。 */
  window.FmsDispatchBridge = {
    canManageOrders: () => !!(me && (me.modules || []).includes('orders') && ['admin', 'designer'].includes(me.role)),
    dispatchOrders: async (ids) => {
      const list = (Array.isArray(ids) ? ids : [ids]).map(x => parseInt(x, 10)).filter(Boolean);
      if (!list.length) return false;
      if (!odDispatchDialogRef) { toast('请先打开一次订单管理，再下发本单', 1); return false; }
      try {
        const d = await api('/api/orders');
        const pick = (d.orders || []).filter(o => list.includes(o.id));
        if (!pick.length) { toast('找不到该订单，请回订单管理刷新后再试', 1); return false; }
        odDispatchDialogRef(pick);
        return true;
      } catch (e) { toast('下发信息加载失败：' + e.message, 1); return false; }
    },
    gotoOrdersPicked: (id) => {
      const oid = parseInt(id, 10);
      if (oid) odSelected.add(oid);
      showPage('orders');
    },
  };

  boot();
})();
