/* ============================================================
 * M1-53 数据完整性校验器（verify.js · 系统独有）
 *
 * 背景（用户 2026-12-24）：清单转换 → 排版 → 调产线 → 开料，全程数据流转
 * 必须可验证——多一件/少一件/改判脱节都会直接造成车间开错料。
 *
 * 定位：**只读对账器**——只报告问题，绝不改数据。全部检查基于当前
 * 排版项目（state）+ 最新标准清单（checklist AOA），纯函数无副作用。
 *
 * 守恒铁律：
 *   1. 条码唯一：同一板件条码不得出现在多张板/多处落位
 *   2. 板件守恒：清单每一行 = 板上件 ∪ 未排 ∪ 待排 ∪ 排除 ∪ 改判台账，不多不少
 *   3. 幽灵件防护：板上每一件都能在标准清单里找到对应行
 *   4. 去向一致（警告级）：清单「开料去向」列 vs 板件实际所在组的产线
 *      ——改判后未回写清单附件时此处必然告警（配合回写黄条）
 * ============================================================ */
'use strict';
(function (self) {
  function barcodeOf(pid) { return String(pid || '').split('_')[1] || ''; }

  /* 从标准清单 AOA 提取 { barcode → { name, route, rowIdx } } */
  function parseChecklist(aoa) {
    const map = {};
    if (!Array.isArray(aoa) || !aoa.length) return map;
    const head = aoa[0] || [];
    const iQ = head.indexOf('数字条码');
    const iR = head.indexOf('开料去向');
    const iN = head.indexOf('板件名称') >= 0 ? head.indexOf('板件名称') : head.indexOf('名称');
    for (let r = 1; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const bc = String(iQ >= 0 ? row[iQ] : '').trim();
      if (!bc) continue;
      map[bc] = { barcode: bc, route: String(iR >= 0 ? row[iR] : '').trim(), name: String(iN >= 0 ? row[iN] : '').trim(), rowIdx: r };
    }
    return map;
  }

  /* 主校验：state = 排版项目状态对象；checklistAoa = 最新标准清单二维表（可空=跳过清单对账） */
  function checkProject(state, checklistAoa) {
    const issues = [];
    const push = (sev, what, detail, bc) => issues.push({ sev: sev, what: what, detail: detail || '', bc: bc || '' });
    const groups = state.groups || [];
    const ck = parseChecklist(checklistAoa);

    /* 收集全项目板件落位 */
    const onSheet = {};      // barcode → [{pid, name, gKey, shLabel}] 板上落位
    const dup = {};          // barcode → 出现次数（板上）
    let ghostN = 0;
    const locatedBcs = {};   // 全部有归属的条码（含未排/待排/排除/台账）
    const track = (bc, where) => {
      if (!bc) return;
      locatedBcs[bc] = (locatedBcs[bc] || 0) + 1;
    };
    let sheetPartN = 0;
    for (const g of groups) {
      const route = String((g.key || '').split('|')[2] || g.route || '').trim();
      for (const sh of (g.sheets || [])) {
        for (const p of (sh.parts || [])) {
          const bc = barcodeOf(p.pid);
          sheetPartN++;
          if (!bc) { ghostN++; push('error', '板上件无条码', (p.name || '') + '（' + g.key + ' ' + (sh.label || '') + '）——清单对不上号'); continue; }
          (onSheet[bc] = onSheet[bc] || []).push({ pid: p.pid, name: p.name, gKey: g.key, route: route, shLabel: sh.label || '' });
          dup[bc] = (dup[bc] || 0) + 1;
          track(bc, g.key);
        }
      }
      for (const u of (g.unplaced || [])) track(u.item ? barcodeOf(u.item.pid) : '', 'unplaced');
      for (const it of (g.pending || [])) track(it ? barcodeOf(it.pid || it.id) : '', 'pending');
      for (const pid of (g.removed || [])) track(barcodeOf(pid), 'removed');
      for (const m of (g.movedOut || [])) track(barcodeOf(m && m.pid), 'movedOut');
    }

    /* 1. 条码唯一：同一条码出现在多张板 */
    for (const bc of Object.keys(dup)) {
      if (dup[bc] > 1) {
        const locs = (onSheet[bc] || []).map(x => x.gKey + ' ' + x.shLabel).join('；');
        push('error', '条码重复落位 ×' + dup[bc], '条码 ' + bc + ' 同时出现在：' + locs, bc);
      }
    }
    /* 2. 幽灵件：板上件在清单里找不到 */
    if (Object.keys(ck).length) {
      for (const bc of Object.keys(onSheet)) {
        if (!ck[bc]) {
          ghostN++;
          push('error', '幽灵件（清单无此条码）', '条码 ' + bc + '「' + (onSheet[bc][0] && onSheet[bc][0].name || '') + '」在 ' + onSheet[bc][0].gKey, bc);
          continue;   /* 幽灵件没有清单行，无从对去向 */
        }
        /* 4. 去向一致（警告级） */
        const loc = onSheet[bc][0];
        const ckRoute = ck[bc].route;
        if (loc && ckRoute && loc.route && !loc.route.includes(ckRoute) && !ckRoute.includes(loc.route)) {
          push('warn', '清单去向与实际排版不一致', '条码 ' + bc + '「' + (loc.name || '') + '」清单=' + ckRoute + ' 实际=' + loc.route + '（改判后未回写清单？）', bc);
        }
      }
    } else {
      push('warn', '未做清单对账', '找不到最新标准清单附件（或读取失败），条码守恒只查了系统内部');
    }
    /* 3. 清单行丢失：清单有但系统无任何落位 */
    if (Object.keys(ck).length) {
      const lost = Object.keys(ck).filter(bc => !locatedBcs[bc]);
      if (lost.length) {
        push('error', '清单板件丢失 ×' + lost.length, '以下条码在排版项目里任何位置（板上/未排/待排/排除/台账）都找不到：' +
          lost.slice(0, 20).map(bc => bc + (ck[bc].name ? '「' + ck[bc].name + '」' : '')).join('、') + (lost.length > 20 ? ' …共 ' + lost.length : ''));
      }
    }
    /* 5. 未排区与板上重复（同一件既在板上又在未排清单） */
    for (const g of groups) {
      const onBd = {};
      for (const sh of (g.sheets || [])) for (const p of (sh.parts || [])) onBd[p.pid] = true;
      for (const u of (g.unplaced || [])) {
        if (u.item && onBd[u.item.pid]) push('error', '板件双重落位', '「' + (u.item.name || '') + '」既在板上又在未排清单（' + g.key + '）', barcodeOf(u.item.pid));
      }
    }

    const errN = issues.filter(i => i.sev === 'error').length;
    return {
      ok: errN === 0,
      issues: issues,
      summary: {
        sheetPartN: sheetPartN,
        checklistN: Object.keys(ck).length,
        ghostN: ghostN,
        groups: groups.filter(g => (g.sheets || []).length).length,
        warnN: issues.filter(i => i.sev === 'warn').length,
        errN: errN,
      },
    };
  }

  self.Integrity = { checkProject: checkProject, parseChecklist: parseChecklist, barcodeOf: barcodeOf };
})(typeof module !== 'undefined' && module.exports ? module.exports : window);   /* 浏览器分支：self=window → window.Integrity=功能对象，页面裸引用 Integrity.checkProject 直接可用 */
