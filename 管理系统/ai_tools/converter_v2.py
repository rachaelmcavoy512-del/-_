"""
生产加工单转换工具 V2
将柜体拆单Excel按 免漆/木皮/混油 拆分为多个sheet
- 数据行备注列不为空：整行加粗+浅色底纹，板号/房间/柜体/名称列放大到24号
- 按房间升序、备注升序排序
- 列宽固定，内容超宽自动换行并计算行高
- 标题行替换为"木工生产加工单"
"""
import math
import os
import re
import sys
# tkinter 仅服务 GUI（拖放窗口）；服务端集成（run_convert）只调 convert/verify，不依赖 GUI。
# 2026-12-17 改为可选导入：精简版 Python（无 tkinter）也能跑转换，GUI 在无 tkinter 时禁用。
try:
    import tkinter as tk
    from tkinter import filedialog, messagebox
except ImportError:
    tk = None
    filedialog = messagebox = None
try:
    import windnd
except ImportError:
    windnd = None

# 优先使用 tkinterdnd2（原生 OLE 拖放，与资源管理器直接对接）
try:
    from tkinterdnd2 import TkinterDnD, DND_FILES
    HAS_TKDND = True
except ImportError:
    HAS_TKDND = False

import openpyxl
from openpyxl.styles import Alignment, Border, Color, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

SUMMARY_KEYWORDS = ['板材数量汇总', '柜体板封边长', '柜门板封边长']
KEEP_COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 17, 18]
COL_TYPE = 6
COL_COLOR = 7
COL_AREA = 12
OUT_COL_BARCODE = 14
OUT_COL_REMARK = 16
OUT_COL_SPECIAL = 15
OUT_COL_THICK = 11                     # 板厚列（输出第11列）
COL_QTY = 13

DEFAULT_DOUBLE_KWS = ['六面油漆', '柜门', '房门', '门板', '抽面',
                      '横隔板', '顶板', '底板', '中立板', '左立板', '右立板', '移门',
                      '6面油漆', '侧板', '层板']
DEFAULT_SPECIAL_KWS = ['格栅', '圆弧', '小边框', '钉线条', '造型', '拉槽', '花格']

# 转换时对输出所有单元格执行的文本替换（顺序执行）
TEXT_REPLACES = [('未填写@', ''), ('_单开门01', '')]


def _clean(v):
    """应用文本替换；非字符串原样返回"""
    if isinstance(v, str):
        for old, new in TEXT_REPLACES:
            v = v.replace(old, new)
    return v

# ===== 模板样式常量 =====
TITLE_TEXT = '木工生产加工单'          # 替换原标题
FONT_NAME = '黑体'
TITLE_FONT_SIZE = 48
HEAD_FONT_SIZE = 28                    # 表头区(2~表头行)
BODY_FONT_SIZE = 26                    # 数据行默认
BIG_FONT_SIZE = 26                     # 备注行的 板号/房间/柜体/名称 列
THICK_FONT_SIZE = 30                   # 板厚列数字放大字号
BASE_ROW_H = 58                        # 数据行基准行高（26号字）
LINE_H = 36.0                          # 每行换行高度（26号字）
HEAD_H1, HEAD_H2, HEAD_H4, HEAD_H5 = 59, 55, 78, 55   # 第1/2/4/表头行行高
# 固定列宽（输出第1~16列）
FIXED_WIDTHS = {1: 23.4, 2: 12.43, 3: 53.49, 4: 30.91, 5: 53.49, 6: 34.26,
                7: 25.32, 8: 23.4, 9: 23.4, 10: 23.4, 11: 12.43, 12: 29.88,
                13: 20.69, 14: 31.61, 15: 30.47, 16: 63.51}
# （原备注行浅灰底纹已按需求取消，不再使用）
# 备注行中放大到24号的列（板号/房间/柜体/名称）
BIG_COLS = {2, 3, 4, 5}
# =======================

THIN = Side(style='thin')
ALL_BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


def est_lines(text, width, font_size):
    """估算文本在固定列宽下的换行行数"""
    if text is None or str(text).strip() == '':
        return 1
    cap = max(width - 1.0, 1.0)
    total = 0
    for seg in str(text).split('\n'):
        units = sum(2 if ord(ch) > 127 else 1 for ch in seg) * font_size / 11.0
        total += max(1, math.ceil(units / cap - 1e-9))
    return total


def convert(src_path, dst_path, double_kws=None, special_kws=None):
    double_kws = double_kws or DEFAULT_DOUBLE_KWS
    special_kws = special_kws or DEFAULT_SPECIAL_KWS
    wb = openpyxl.load_workbook(src_path, data_only=True)
    ws = wb.active

    # 定位表头行（A列包含"板件分类"）
    header_row = None
    for r in range(1, ws.max_row + 1):
        v = ws.cell(r, 1).value
        if v and '板件分类' in str(v):
            header_row = r
            break
    if header_row is None:
        raise ValueError('未找到A列包含"板件分类"的表头行')

    # 定位汇总截断行
    cut_row = None
    for r in range(header_row + 1, ws.max_row + 1):
        v = ws.cell(r, 1).value
        if v and any(k in str(v) for k in SUMMARY_KEYWORDS):
            cut_row = r
            break

    # 拆分表头以下的合并单元格并填充值
    for mr in list(ws.merged_cells.ranges):
        if mr.min_row > header_row:
            val = ws.cell(mr.min_row, mr.min_col).value
            ws.unmerge_cells(str(mr))
            for rr in range(mr.min_row, mr.max_row + 1):
                for cc in range(mr.min_col, mr.max_col + 1):
                    ws.cell(rr, cc).value = val

    # 删除汇总区
    if cut_row:
        ws.delete_rows(cut_row, ws.max_row - cut_row + 1)

    # 收集数据行
    data_rows = []
    for r in range(header_row + 1, ws.max_row + 1):
        t = str(ws.cell(r, COL_TYPE).value or '')
        c = ws.cell(r, COL_COLOR).value
        data_rows.append((r, t, c))

    # ===== 分类（按第6列板件分类，命中即停）：免漆 → 混油 → 木皮 → 其它 =====
    mianqi_rows, mu_rows, hun_rows, other_rows = [], [], [], []
    for x in data_rows:
        t = x[1]
        if '免漆' in t:
            mianqi_rows.append(x)
        elif '混油' in t:
            hun_rows.append(x)
        elif '木皮' in t:
            mu_rows.append(x)
        else:
            other_rows.append(x)

    def sort_group(grp):
        # 房间(原第3列)升序 → 板号(原第2列)数值升序 → 条码(原第15列)兜底（保证确定性输出）
        # 中文按拼音排序（GBK编码字节序与拼音序一致，同Excel中文排序规则）
        def key(x):
            room = str(ws.cell(x[0], 3).value or '')
            no = ws.cell(x[0], 2).value
            try:
                no_k = (0, float(no))
            except (TypeError, ValueError):
                no_k = (1, str(no or '').encode('gbk', errors='replace'))
            code = str(ws.cell(x[0], 15).value or '').strip()
            return (room.encode('gbk', errors='replace'), no_k, code.encode('gbk', errors='replace'))
        return sorted(grp, key=key)

    def class_groups(rows):
        """类内按第7列颜色分组（保持首次出现顺序），返回 [(颜色键, 行列表), ...]"""
        order, buckets = [], {}
        for x in rows:
            key = str(x[2]) if x[2] is not None else ''
            if key not in buckets:
                buckets[key] = []
                order.append(key)
            buckets[key].append(x)
        return [(k, buckets[k]) for k in order]

    def natural_key(s):
        """颜色名自然排序：数字段按数值比较（2-1 < 2-2 < 10-1），文本段按GBK拼音序；空颜色排最后"""
        s = str(s).strip()
        if s == '':
            return ((2,),)
        parts = re.split(r'(\d+)', s)
        return tuple((0, int(p)) if p.isdigit() else (1, p.encode('gbk', errors='replace'))
                     for p in parts if p != '')

    mu_groups = sorted(class_groups(mu_rows), key=lambda g: natural_key(g[0]))
    hun_groups = sorted(class_groups(hun_rows), key=lambda g: natural_key(g[0]))
    oth_groups = sorted(class_groups(other_rows), key=lambda g: natural_key(g[0]))

    # 总sheet数 = 免漆(有则1) + 木皮组数 + 混油组数（其它不计入）
    total_sheets = (1 if mianqi_rows else 0) + len(mu_groups) + len(hun_groups)

    # sheet命名：木皮/混油/其它直接用颜色字段名称；颜色为空用"未填写颜色"；重名自动加序号
    used_names = set()

    def color_sheet_name(ck):
        base = str(ck).strip() if ck is not None and str(ck).strip() != '' else '未填写颜色'
        name = f'{total_sheets}-{base}'
        k = 2
        while name in used_names:
            name = f'{total_sheets}-{base}({k})'
            k += 1
        used_names.add(name)
        return name

    # sheet顺序：免漆 → 木皮 → 混油 → 其它
    groups = []
    if mianqi_rows:
        groups.append((f'{total_sheets}-免漆1-1', sort_group(mianqi_rows), True))
    for ck, grp in mu_groups:
        groups.append((color_sheet_name(ck), sort_group(grp), False))
    for ck, grp in hun_groups:
        groups.append((color_sheet_name(ck), sort_group(grp), False))
    for ck, grp in oth_groups:
        groups.append((color_sheet_name(ck), sort_group(grp), False))

    out = openpyxl.Workbook()
    out.remove(out.active)

    for sheet_name, grp, is_mianqi in groups:
        osheet = out.create_sheet(sheet_name)
        area_sum = 0.0
        double_extra = 0.0
        special_area = 0.0

        for r, _, _ in grp:
            try:
                area = float(ws.cell(r, COL_AREA).value or 0)
            except (TypeError, ValueError):
                area = 0.0
            try:
                qty = float(ws.cell(r, COL_QTY).value or 1)
            except (TypeError, ValueError):
                qty = 1.0
            area_sum += area * qty
            if is_mianqi:
                continue
            txt = ''.join(str(ws.cell(r, c).value or '') for c in (4, 5, 18))
            try:
                h = float(ws.cell(r, 9).value or 0)
            except (TypeError, ValueError):
                h = 0.0
            try:
                w = float(ws.cell(r, 10).value or 0)
            except (TypeError, ValueError):
                w = 0.0
            face = h * w * qty / 1000000
            if any(k in txt for k in double_kws):
                double_extra += face
            if any(k in txt for k in special_kws):
                special_area += face

        a4_val = None
        if not is_mianqi:
            a4_val = f'单双面总面积：{area_sum + double_extra:.2f}\n异形面积：{special_area:.2f}'

        # 复制表头区（1~header_row行），标题替换、面积摘要覆写
        for r in range(1, header_row + 1):
            for nc, oc in enumerate(KEEP_COLS, 1):
                val = _clean(ws.cell(r, oc).value)
                if r == 1 and oc == 1:
                    val = f'{TITLE_TEXT}-{sheet_name}'
                elif r == 4 and oc == 1:
                    val = a4_val
                elif r == 4 and oc == 7:
                    val = f'面积：{area_sum:.2f}'
                if isinstance(val, str) and '0000-00-00' in val:
                    val = val.replace('0000-00-00 00:00:00', '').replace('0000-00-00', '')
                osheet.cell(r, nc).value = val

        last_col = len(KEEP_COLS)
        osheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
        for r in range(2, header_row):
            osheet.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
            osheet.merge_cells(start_row=r, start_column=7, end_row=r, end_column=12)
            osheet.merge_cells(start_row=r, start_column=13, end_row=r, end_column=last_col)

        # 写数据行
        for i, (r, _, _) in enumerate(grp):
            for nc, oc in enumerate(KEEP_COLS, 1):
                val = _clean(ws.cell(r, oc).value)
                cell = osheet.cell(header_row + 1 + i, nc)
                if nc == OUT_COL_BARCODE and val is not None:
                    cell.value = str(val)
                    cell.number_format = '@'
                    continue
                cell.value = val

        last_row = header_row + len(grp)

        # 固定列宽
        for nc in range(1, last_col + 1):
            osheet.column_dimensions[get_column_letter(nc)].width = FIXED_WIDTHS[nc]

        # 隐藏辅助列：第1列(板件分类)、第14列(标签条码)、第15列(特殊工艺)
        # 1~4行的标题/项目地址/客户名称/摘要均为跨列合并单元格，内容不受影响；
        # 第5行(表头)中这三列的列头随列一起隐藏
        for _hc in (1, OUT_COL_BARCODE, OUT_COL_SPECIAL):
            osheet.column_dimensions[get_column_letter(_hc)].hidden = True

        # 全表边框
        for row in osheet.iter_rows(min_row=1, max_row=last_row, min_col=1, max_col=last_col):
            for cell in row:
                cell.border = ALL_BORDER

        # 表头区样式
        title_cell = osheet.cell(1, 1)
        title_cell.font = Font(name=FONT_NAME, bold=True, size=TITLE_FONT_SIZE)
        title_cell.alignment = Alignment(horizontal='center', vertical='center')
        osheet.row_dimensions[1].height = HEAD_H1
        for r in range(2, header_row + 1):
            for nc in range(1, last_col + 1):
                osheet.cell(r, nc).font = Font(name=FONT_NAME, bold=True, size=HEAD_FONT_SIZE)
            osheet.row_dimensions[r].height = HEAD_H5
        if a4_val:
            a4 = osheet.cell(4, 1)
            a4.alignment = Alignment(wrap_text=True, vertical='center')
            osheet.row_dimensions[4].height = HEAD_H4

        # 数据行样式：默认26号不加粗；备注非空行整行加粗（无底纹）；板厚列放大
        f_big = Font(name=FONT_NAME, bold=True, size=BIG_FONT_SIZE)
        f_thick = Font(name=FONT_NAME, bold=False, size=THICK_FONT_SIZE)
        f_thick_bold = Font(name=FONT_NAME, bold=True, size=THICK_FONT_SIZE)
        for i, (r, _, _) in enumerate(grp):
            orow = header_row + 1 + i
            rk = osheet.cell(orow, OUT_COL_REMARK).value
            has_remark = rk is not None and str(rk).strip() != ''
            max_lines = 1
            for nc in range(1, last_col + 1):
                cell = osheet.cell(orow, nc)
                if has_remark:
                    cell.font = Font(name=FONT_NAME, bold=True, size=BODY_FONT_SIZE)
                    if nc in BIG_COLS:
                        cell.font = f_big
                else:
                    cell.font = Font(name=FONT_NAME, bold=False, size=BODY_FONT_SIZE)
                if nc == OUT_COL_THICK:  # 板厚列数字放大
                    cell.font = f_thick_bold if has_remark else f_thick
                if nc == OUT_COL_REMARK:
                    cell.font = Font(name=FONT_NAME, bold=True, size=BODY_FONT_SIZE)
                    cell.alignment = Alignment(wrap_text=True, vertical='center')
                else:
                    cell.alignment = Alignment(wrap_text=True)
                fs = cell.font.sz or BODY_FONT_SIZE
                if nc != OUT_COL_SPECIAL:  # 特殊工艺列不拉高行高
                    max_lines = max(max_lines, est_lines(cell.value, FIXED_WIDTHS[nc], fs))
            osheet.row_dimensions[orow].height = max(BASE_ROW_H, LINE_H * max_lines)

    out.save(dst_path)
    return [name for name, _, _ in groups], len(data_rows)


def main():
    global path_var, status_var, double_var, special_var
    root = TkinterDnD.Tk() if HAS_TKDND else tk.Tk()
    root.title('生产加工单转换工具V4')
    root.geometry('560x400')
    root.resizable(False, False)

    path_var = tk.StringVar()
    status_var = tk.StringVar(value='请选择要转换的Excel文件')
    double_var = tk.StringVar(value='，'.join(DEFAULT_DOUBLE_KWS))
    special_var = tk.StringVar(value='，'.join(DEFAULT_SPECIAL_KWS))

    if len(sys.argv) > 1 and sys.argv[1].lower().endswith(('.xlsx', '.xlsm')):
        set_file(sys.argv[1])

    tk.Label(root, text='原始文件（可直接把Excel文件拖到下方框内）：').pack(
        anchor='w', padx=15, pady=(15, 0))

    frame = tk.Frame(root)
    frame.pack(fill='x', padx=15, pady=5)
    entry = tk.Entry(frame, textvariable=path_var, state='readonly')
    entry.pack(side='left', fill='x', expand=True)
    tk.Button(frame, text='浏览...', command=pick, width=8).pack(side='left', padx=(8, 0))

    drop_area = tk.Label(root, text='将Excel文件拖到这里', bg='#f0f0f0',
                         relief='groove', bd=2, fg='#666666')
    drop_area.pack(fill='x', padx=15, pady=(0, 5), ipady=10)
    if HAS_TKDND:
        # OLE 原生拖放：整窗任意位置可拖入
        for _w in (root, frame, drop_area):
            _w.drop_target_register(DND_FILES)
            _w.dnd_bind('<<Drop>>', _tk_drop)
    elif windnd:
        # 后备方案：windnd 老式挂钩
        windnd.hook_dropfiles(root, func=on_drop)
        windnd.hook_dropfiles(frame, func=on_drop)
        windnd.hook_dropfiles(drop_area, func=on_drop)

    tk.Label(root, text='单双面面积关键字（用逗号隔开，可修改）：').pack(anchor='w', padx=15)
    tk.Entry(root, textvariable=double_var).pack(fill='x', padx=15)
    tk.Label(root, text='异形面积关键字（用逗号隔开，可修改）：').pack(anchor='w', padx=15)
    tk.Entry(root, textvariable=special_var).pack(fill='x', padx=15)

    tk.Button(root, text='开始转换', command=run, width=15, height=2).pack(pady=10)
    tk.Label(root, textvariable=status_var, fg='gray').pack()

    root.mainloop()


def verify(src_path, dst_path):
    """转换结果自动对账：行数对账、逐行16列内容比对、数量/面积合计对账。
    返回 (ok, 报告行列表)。任何一项对不上即返回 False。"""
    from collections import Counter

    def _norm(v):
        # 空字符串与 None 在Excel中显示完全相同（openpyxl写入''会存为None），视为等价
        if v == '':
            return None
        # 源侧同样应用文本替换口径（输出侧已替换，对账须一致）
        if isinstance(v, str):
            v = _clean(v)
            if v == '':
                return None
        return round(v, 9) if isinstance(v, float) else v

    # ---- 源侧：与 convert 相同的定位/合并拆分逻辑，只读不写 ----
    wb = openpyxl.load_workbook(src_path, data_only=True)
    ws = wb.active
    header_row = None
    for r in range(1, ws.max_row + 1):
        v = ws.cell(r, 1).value
        if v and '板件分类' in str(v):
            header_row = r
            break
    if header_row is None:
        return False, ['源文件缺少"板件分类"表头，无法校验']
    cut_row = None
    for r in range(header_row + 1, ws.max_row + 1):
        v = ws.cell(r, 1).value
        if v and any(k in str(v) for k in SUMMARY_KEYWORDS):
            cut_row = r
            break
    for mr in list(ws.merged_cells.ranges):
        if mr.min_row > header_row:
            val = ws.cell(mr.min_row, mr.min_col).value
            ws.unmerge_cells(str(mr))
            for rr in range(mr.min_row, mr.max_row + 1):
                for cc in range(mr.min_col, mr.max_col + 1):
                    ws.cell(rr, cc).value = val
    data_end = (cut_row - 1) if cut_row else ws.max_row

    expected = Counter()
    src_rows = src_qty = src_area = 0
    for r in range(header_row + 1, data_end + 1):
        vals = []
        for oc in KEEP_COLS:
            v = ws.cell(r, oc).value
            if oc == 15 and v is not None:  # 条码列统一为文本（与输出一致）
                v = str(v)
            vals.append(_norm(v))
        expected[tuple(vals)] += 1
        src_rows += 1
        try:
            q = float(ws.cell(r, COL_QTY).value or 1)
        except (TypeError, ValueError):
            q = 1.0
        try:
            a = float(ws.cell(r, COL_AREA).value or 0)
        except (TypeError, ValueError):
            a = 0.0
        src_qty += q
        src_area += a * q

    # ---- 输出侧：逐 sheet 收集数据行 ----
    wo = openpyxl.load_workbook(dst_path, data_only=True)
    actual = Counter()
    out_rows = out_qty = out_area = 0
    sheet_lines = []
    for sheet in wo.worksheets:
        hr = None
        for r in range(1, sheet.max_row + 1):
            v = sheet.cell(r, 1).value
            if v and '板件分类' in str(v):
                hr = r
                break
        n = sq = sa = 0
        if hr:
            for r in range(hr + 1, sheet.max_row + 1):
                vals = tuple(_norm(sheet.cell(r, c).value) for c in range(1, 17))
                actual[vals] += 1
                n += 1
                try:
                    q = float(vals[12] or 1)
                except (TypeError, ValueError):
                    q = 1.0
                try:
                    a = float(vals[11] or 0)
                except (TypeError, ValueError):
                    a = 0.0
                sq += q
                sa += a * q
        out_rows += n
        out_qty += sq
        out_area += sa
        sheet_lines.append('    %s：%d行' % (sheet.title, n))

    lines = []
    ok = True
    # 1) 行数对账
    if src_rows != out_rows:
        ok = False
        lines.append('✗ 行数不一致：源 %d 行 vs 输出 %d 行' % (src_rows, out_rows))
    else:
        lines.append('✓ 行数对账：源 %d 行 = 输出 %d 行，无遗漏' % (src_rows, out_rows))
    # 2) 逐行16列内容比对（多重集合比较，与分组排序无关）
    missing = expected - actual
    extra = actual - expected
    if missing or extra:
        ok = False
        lines.append('✗ 内容比对发现差异：缺失 %d 行，多出 %d 行' % (
            sum(missing.values()), sum(extra.values())))
        for vals in list(missing)[:5]:
            lines.append('    缺失: 板号%s 条码%s' % (vals[1], vals[13]))
        for vals in list(extra)[:5]:
            lines.append('    多出: 板号%s 条码%s' % (vals[1], vals[13]))
    else:
        lines.append('✓ 内容比对：%d 行 × 16 列内容与源表完全一致（含条码文本格式）' % src_rows)
    # 3) 数量/面积合计对账
    if abs(src_qty - out_qty) > 1e-6 or abs(src_area - out_area) > 1e-6:
        ok = False
        lines.append('✗ 合计不一致：数量 %.0f→%.0f 块，面积 %.2f→%.2f ㎡' % (
            src_qty, out_qty, src_area, out_area))
    else:
        lines.append('✓ 合计对账：数量合计 %.0f 块、面积合计 %.2f ㎡，源与输出一致' % (src_qty, src_area))
    lines.extend(sheet_lines)
    return ok, lines


def parse_kws(s):
    return [x for x in re.split(r'[,，、\s]+', s.strip()) if x]


def _tk_drop(event):
    """tkdnd 的 <<Drop>> 事件处理：解析拖入的文件路径并填入程序"""
    try:
        paths = list(event.widget.tk.splitlist(event.data))
    except Exception:
        paths = [event.data]
    if not paths:
        return
    p = str(paths[0])
    if not p.lower().endswith(('.xlsx', '.xlsm')):
        messagebox.showwarning('提示', '请拖入 .xlsx 格式的Excel文件')
        return
    set_file(p)


def set_file(p):
    path_var.set(p)
    status_var.set('已选择文件，点击"开始转换"')


def pick():
    p = filedialog.askopenfilename(title='选择原始Excel文件',
                                   filetypes=[('Excel文件', '*.xlsx *.xlsm')])
    if p:
        set_file(p)


def on_drop(files):
    p = files[0].decode('gbk', errors='ignore')
    if not p.lower().endswith(('.xlsx', '.xlsm')):
        messagebox.showwarning('提示', '请拖入 .xlsx 格式的Excel文件')
        return
    set_file(p)


def run():
    src = path_var.get()
    if not src:
        messagebox.showwarning('提示', '请先选择原始Excel文件')
        return
    dst = filedialog.asksaveasfilename(
        title='保存转换后的文件',
        initialfile=os.path.splitext(os.path.basename(src))[0] + '_转换.xlsx',
        initialdir=os.path.dirname(src),
        defaultextension='.xlsx',
        filetypes=[('Excel文件', '*.xlsx')])
    if not dst:
        return
    try:
        names, total = convert(src, dst, parse_kws(double_var.get()),
                               parse_kws(special_var.get()))
        # 自动对账：转换完成后立即校验输出与源数据的一致性
        vok, vlines = verify(src, dst)
        if vok:
            messagebox.showinfo(
                '转换完成',
                f'转换完成，共处理{total}行数据\n已生成 {len(names)} 个sheet：\n'
                + '\n'.join(names)
                + '\n\n✅ 数据校验通过（可放心送车间）：\n' + '\n'.join(vlines)
                + '\n\n保存位置：\n' + dst)
            status_var.set('转换完成（校验通过）')
        else:
            messagebox.showerror(
                '转换完成，但数据校验未通过！',
                '⚠️ 输出文件与源数据对不上，请勿用于生产！\n\n'
                + '\n'.join(vlines)
                + '\n\n保存位置：\n' + dst
                + '\n\n请重新转换；若反复失败请联系开发者。')
            status_var.set('转换完成（校验未通过，请勿使用！）')
    except Exception as e:
        messagebox.showerror('转换失败', str(e))


if __name__ == '__main__':
    main()
