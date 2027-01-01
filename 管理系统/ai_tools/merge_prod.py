# -*- coding: utf-8 -*-
"""合并同类生产单（M1-97，用户 2027-01-02 定口径）

输入 = AI 工具「生成生产加工单」导出的原版 Excel（每 sheet 1-4 行信息区、
第 5 行表头、第 6 行起数据、16 列 A:P）。
口径：忽略 B板号、N标签条码；D柜体、E名称先去掉末尾 4 位数字位置码；
其余 14 列全相同视为同类，合并为一行：B/N 组内拼接（≤4 全拼，≥5 首末省略），
L成品面积/m² 与 M数量/块 求和，其它列取组首行值；不新增字段、不跨 sheet。
"""
import os
import re
import openpyxl

FIRST_DATA = 6
COL_NO = 2        # B 板号
COL_CAB = 4       # D 柜体
COL_NAME = 5      # E 名称
COL_AREA = 12     # L 成品面积/m²
COL_QTY = 13      # M 数量/块
COL_BARCODE = 14  # N 标签条码
MAX_FULL = 4      # ≤4 全拼，≥5 首末省略


def _norm(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def _strip_tail(s):
    return re.sub(r'\d{4}$', '', _norm(s)).strip()


def _join(vals):
    if len(vals) <= MAX_FULL:
        return '|'.join(vals)
    return vals[0] + '…' + vals[-1]


def merge_core(req):
    src = req.get('src') or ''
    out = req.get('out') or ''
    if not src or not out or not os.path.exists(src):
        return {'ok': False, 'error': '源生产单不存在'}
    wb = openpyxl.load_workbook(src)
    total_before = [0.0, 0.0]
    total_after = [0.0, 0.0]
    stats = {'sheets': 0, 'rows_before': 0, 'rows_after': 0,
             'max_group': 0, 'full_groups': 0, 'ellipsis_groups': 0}

    for ws in wb.worksheets:
        last = ws.max_row
        while last >= FIRST_DATA and all(ws.cell(last, c).value in (None, '') for c in range(1, 17)):
            last -= 1
        if last < FIRST_DATA:
            continue
        rows = [[ws.cell(r, c).value for c in range(1, 17)] for r in range(FIRST_DATA, last + 1)]
        stats['rows_before'] += len(rows)
        for row in rows:
            total_before[0] += float(row[COL_QTY - 1] or 0)
            total_before[1] += float(row[COL_AREA - 1] or 0)

        idx_map = {}
        groups = []
        for row in rows:
            key = tuple(
                _strip_tail(row[c - 1]) if c in (COL_CAB, COL_NAME) else _norm(row[c - 1])
                for c in range(1, 17) if c not in (COL_NO, COL_BARCODE)
            )
            if key not in idx_map:
                idx_map[key] = len(groups)
                groups.append([])
            groups[idx_map[key]].append(row)

        merged = []
        for grp in groups:
            first = list(grp[0])
            nos = [_norm(r[COL_NO - 1]) for r in grp]
            bcs = [_norm(r[COL_BARCODE - 1]) for r in grp]
            first[COL_NO - 1] = _join(nos)
            first[COL_BARCODE - 1] = _join(bcs)
            qty = sum(float(r[COL_QTY - 1] or 0) for r in grp)
            area = round(sum(float(r[COL_AREA - 1] or 0) for r in grp), 6)
            first[COL_QTY - 1] = int(qty) if qty.is_integer() else qty
            first[COL_AREA - 1] = area
            total_after[0] += qty
            total_after[1] += area
            stats['max_group'] = max(stats['max_group'], len(grp))
            if len(grp) <= MAX_FULL:
                stats['full_groups'] += 1
            else:
                stats['ellipsis_groups'] += 1
            merged.append(first)

        stats['rows_after'] += len(merged)
        for i, row in enumerate(merged):
            r = FIRST_DATA + i
            for c, v in enumerate(row, 1):
                cell = ws.cell(r, c)
                cell.value = v
                if c == COL_BARCODE:
                    cell.number_format = '@'   # 拼接条码保文本，防 13 位精度丢失
            bc_len = len(str(row[COL_BARCODE - 1]))
            if bc_len > 27:
                need = min(288, 48 * ((bc_len // 14) + 1))
                cur = ws.row_dimensions[r].height or 96
                if cur < need:
                    ws.row_dimensions[r].height = need
        extra = last - (FIRST_DATA + len(merged) - 1)
        if extra > 0:
            ws.delete_rows(FIRST_DATA + len(merged), extra)
        stats['sheets'] += 1

    if abs(total_before[0] - total_after[0]) > 1e-6 or abs(total_before[1] - total_after[1]) > 1e-4:
        return {'ok': False, 'error': '合并前后数量/面积不守恒，已拒绝输出'}
    os.makedirs(os.path.dirname(out), exist_ok=True)
    wb.save(out)
    return {'ok': True, 'rows_before': stats['rows_before'], 'rows_after': stats['rows_after'],
            'stats': stats, 'file_name': os.path.basename(out), 'abs_path': out}
