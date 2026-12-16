# -*- coding: utf-8 -*-
"""
报价单转换工具 v3
料单Excel导出数据(.xlsx) -> 报价单(.xlsx，含"油漆"/"免漆"/"汇总"/"免漆板材种类"四个sheet)
v3 新增：
  1. "免漆板材种类" sheet：A列 = 免漆表 板件类型+颜色 组合去重（静态清单），B列手填单价
  2. 免漆 sheet 单价列 =IFERROR(XLOOKUP(F&G,免漆板材种类!A:A,免漆板材种类!B:B),"")
     （免漆金额公式相应改为 =IFERROR(ROUND(L*O,2),"")，未填单价时显示空而非报错）
用法: python convert_quote.py 源文件.xlsx [输出目录]
"""
import os
import sys
import copy
import re
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.styles.colors import Color
from openpyxl.worksheet.cell_range import CellRange
from openpyxl.utils import get_column_letter

# ---------------- 可调常量 ----------------
TITLE = "林涛&墨厘家居科技有限公司报价单"
HIDE_COLS = ["A", "D", "H", "Q", "R", "S"]   # 隐藏列（2026-12-16 用户定：D柜体隐藏、G颜色显示）
REPLACE_WORDS = ["单开门01", "未填写", "@", "_"]
COL_WIDTHS = {"N": 7, "O": 9, "P": 14, "U": 35.9}
SHEET_YQ = "油漆"
SHEET_MQ = "免漆"
SHEET_SUM = "汇总"
SHEET_BOARD = "免漆板材种类"
MAX_COL = 21  # A..U

REMARKS = [
    "1、木饰面为量身定制产品,产品实物与确认色板可能会有色差,以最终大货实物为准。",
    "2、以上价格不含任何五金（柜子连接件为标配件）。",
    "3、以上价格不含运输，不含安装，不含税金。",
    "4、交货周期：按甲方确认签字的生产深化图纸之日起35天内完成（特殊情况例外）。",
    "5、付款方式:报价确认后，下单前预付一半，发货前付清。",
    "6、结算方式:较大的订单项目，以最终的工程量为准。",
]
PAY_TEXT = "中国工商银行 鄞州下应支行   账号：621226 3901011914609  账户名：谭志霞"
SIGN_LABEL = "供货方签字（签章）："
SIGN_VALUE = "购货方签字："
MAKER_LABEL = "制表人:"
MAKER_VALUE = "制表日期:"

GREEN_FILL = PatternFill(fill_type="solid", fgColor=Color(indexed=11))  # 亮绿 00FF00
THIN = Side(style="thin")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
LEFT = Alignment(horizontal="left", vertical="center", wrap_text=True)

NUM_RE = re.compile(r"^\d+(\.\d+)?$")


def to_num(x):
    """尽量转 float，失败返回 None"""
    if isinstance(x, (int, float)):
        return float(x)
    if isinstance(x, str):
        try:
            return float(x.strip())
        except ValueError:
            return None
    return None


def to_number_if_numeric(x):
    """纯数字文本 -> 数值；保留带前导零的纯整数文本（如编号0123）；其他原样返回"""
    if isinstance(x, str):
        s = x.strip()
        if NUM_RE.fullmatch(s):
            if "." in s:
                return float(s)
            if len(s) > 1 and s[0] == "0":
                return x
            return int(s)
    return x


def apply_replacements(x):
    if isinstance(x, str):
        for w in REPLACE_WORDS:
            x = x.replace(w, "")
    return x


def compute_unit(row_vals):
    """
    单位规则（row_vals: 原始行 A..R 的值列表）
      成品高度(I) 或 成品宽度(J) <= 50 且 板件类型(F)不含"免漆" -> m
      否则 -> m²
    """
    ftype = str(row_vals[5]) if row_vals[5] is not None else ""
    h = to_num(row_vals[8])    # I 成品高度
    w = to_num(row_vals[9])    # J 成品宽度
    if "免漆" not in ftype and (
            (h is not None and h <= 50) or (w is not None and w <= 50)):
        return "m"
    return "m²"


def compute_area(row_vals, unit):
    """
    成品面积(L/第12列)计算规则，返回修正后的面积值
      1) 单位为 m 时: 面积 = max(成品高度, 成品宽度) / 1000（不受下限规则影响）
      2) 单位为 m² 时: 板件类型(F)含"免漆" -> 最小值 0.1
                       板件类型(F)含"混油"或"木皮" -> 最小值 0.15
    """
    area = to_num(row_vals[11])
    if area is None:
        return row_vals[11]
    ftype = str(row_vals[5]) if row_vals[5] is not None else ""
    if unit == "m":
        h = to_num(row_vals[8])
        w = to_num(row_vals[9])
        if h is not None and w is not None:
            return max(h, w) / 1000.0
    if "免漆" in ftype and area < 0.1:
        return 0.1
    if ("混油" in ftype or "木皮" in ftype) and area < 0.15:
        return 0.15
    return area


def find_header_row(ws):
    """定位表头行（含'板号'的行）"""
    for r in range(1, min(20, ws.max_row) + 1):
        for c in range(1, min(ws.max_column, 30) + 1):
            if ws.cell(r, c).value == "板号":
                return r
    raise RuntimeError("未找到表头行（含'板号'）")


def _copy_row(tpl, tgt, src_r, dst_r, max_col=MAX_COL):
    """整行复制值+样式+行高"""
    for c in range(1, max_col + 1):
        s = tpl.cell(src_r, c)
        d = tgt.cell(dst_r, c)
        d.value = s.value
        if s.has_style:
            d._style = copy.copy(s._style)
    rd = tpl.row_dimensions.get(src_r)
    if rd is not None and rd.height:
        tgt.row_dimensions[dst_r].height = rd.height


def _fill_merged_values(ws, first_data, last_data):
    """
    解除数据区内的合并单元格，并把左上角的值填进区域内每个单元格。
    返回 [(min_col, max_col, min_row, max_row), ...] 供拆分后重建合并区。
    """
    ranges = []
    for m in list(ws.merged_cells.ranges):
        if m.max_row < first_data or m.min_row > last_data:
            continue
        v = ws.cell(m.min_row, m.min_col).value
        rng = str(m)
        ws.unmerge_cells(rng)
        ranges.append((m.min_col, m.max_col, m.min_row, m.max_row))
        if v is None:
            continue
        for r in range(m.min_row, m.max_row + 1):
            for c in range(m.min_col, m.max_col + 1):
                ws.cell(r, c).value = v
    return ranges


def _split_data_merges(tgt, data_merges, row_map):
    """把填值前记录的数据区合并区按保留行重算到目标sheet（不连续的拆成多段）。
    row_map: {源行号: 输出行号}"""
    for mc0, mc1, mr0, mr1 in data_merges:
        kept = sorted(nr for sr, nr in row_map.items() if mr0 <= sr <= mr1)
        if not kept:
            continue
        runs, run, prev = [], [], None
        for nr in kept:
            if prev is not None and nr == prev + 1:
                run.append(nr)
            else:
                if run:
                    runs.append(run)
                run = [nr]
            prev = nr
        if run:
            runs.append(run)
        for run in runs:
            if len(run) > 1:  # 单行无需合并
                tgt.merge_cells(start_row=run[0], start_column=mc0,
                                end_row=run[-1], end_column=mc1)


def build_sheet_from_template(wb, tpl, name, kept_rows, first_data, last_data,
                              data_merges=(), amount_col=16,
                              area_letter="L", price_letter="O"):
    """
    按模板生成单个分类sheet：表头区原样、数据区取kept_rows、底部区平移并重算合计。
    amount_col: 金额列号；area_letter/price_letter: 面积与单价列字母（用于重写金额公式行号）
    """
    tgt = wb.create_sheet(name)
    row_map = {sr: first_data + i for i, sr in enumerate(kept_rows)}
    # 1. 标题/信息/表头区（1 ~ first_data-1）
    for r in range(1, first_data):
        _copy_row(tpl, tgt, r, r)
    # 2. 数据区
    nr = first_data
    for sr in kept_rows:
        _copy_row(tpl, tgt, sr, nr)
        ac = tgt.cell(nr, amount_col)
        if isinstance(ac.value, str) and ac.value.startswith("="):
            ac.value = f"=ROUND({area_letter}{nr}*{price_letter}{nr},2)"
        nr += 1
    new_last = nr - 1
    # 3. 底部内容区（合计/备注/付款/签字/制表人）整体平移
    offset = new_last - last_data
    for sr in range(last_data + 1, tpl.max_row + 1):
        _copy_row(tpl, tgt, sr, sr + offset)
    # 4. 重算合计公式
    r0_new = last_data + 1 + offset
    al = get_column_letter(amount_col)
    if kept_rows:
        tgt.cell(r0_new, amount_col).value = f"=SUM({al}{first_data}:{al}{new_last})"
    else:  # 该分类无数据
        tgt.cell(r0_new, amount_col).value = 0
    # 5. 合并区：标题区原样；底部区平移；数据区按保留行重算
    for m in list(tpl.merged_cells.ranges):
        if m.max_row < first_data:
            tgt.merge_cells(str(m))
        elif m.min_row > last_data:
            tgt.merge_cells(start_row=m.min_row + offset, start_column=m.min_col,
                            end_row=m.max_row + offset, end_column=m.max_col)
    _split_data_merges(tgt, data_merges, row_map)
    # 6. 隐藏列 / 列宽（照搬模板设置，兼容不同版式）
    for key, d in tpl.column_dimensions.items():
        td = tgt.column_dimensions[key]
        if d.hidden:
            td.hidden = True
        if d.width:
            td.width = d.width
    return new_last


def build_summary_sheet(wb, yq_total_row, mq_total_row, amount_letter="P"):
    """生成"汇总"sheet：油漆合计 / 免漆合计 / 总计（跨sheet活公式）"""
    ws = wb.create_sheet(SHEET_SUM)
    ws.merge_cells("A1:B1")
    t = ws["A1"]
    t.value = "报价汇总"
    t.font = Font(name="宋体", size=18, bold=True)
    t.alignment = CENTER
    ws.row_dimensions[1].height = 30
    ws["A3"] = "分类"
    ws["B3"] = "合计金额（元）"
    ws["A4"] = SHEET_YQ
    ws["B4"] = f"='{SHEET_YQ}'!{amount_letter}{yq_total_row}"
    ws["A5"] = SHEET_MQ
    ws["B5"] = f"='{SHEET_MQ}'!{amount_letter}{mq_total_row}"
    ws["A6"] = "总计"
    ws["B6"] = "=B4+B5"
    head_fill = PatternFill(fill_type="solid", fgColor="FFF2F2F2")
    for r in range(3, 7):
        for c in (1, 2):
            cell = ws.cell(r, c)
            cell.border = BORDER
            cell.alignment = CENTER
            if r == 3:
                cell.font = Font(name="宋体", size=12, bold=True)
                cell.fill = head_fill
            elif r == 6:
                cell.font = Font(name="宋体", size=14, bold=True)
            else:
                cell.font = Font(name="宋体", size=12)
            if c == 2:
                cell.number_format = "0.00"
    ws.column_dimensions["A"].width = 14
    ws.column_dimensions["B"].width = 24
    return ws


def build_board_price_sheet(wb, combos):
    """
    生成"免漆板材种类" sheet（版式与用户确认的样例一致）：
      行1: 标题（A1:B1合并，宋体14粗居中）
      行2: A2==免漆!A2（项目地址，宋体14粗居中）
      行3: A3==免漆!A3（客户名称，宋体14粗居中）
      行4: 表头 板材种类（类型+颜色）/单价
      行5起: 免漆sheet 板件类型(F)+颜色(G) 组合去重静态清单（按首次出现顺序）
      B列留空，用户按组合手填单价；免漆sheet的单价公式按 F&G 到本表A/B列查找
    注意：不用 =UNIQUE() 动态数组公式——openpyxl 写入的公式缺少溢出元数据，
    打开时只会显示第一个值（合并区陷阱），静态清单才能保证品种完整。
    """
    ws = wb.create_sheet(SHEET_BOARD)
    ws.merge_cells("A1:B1")
    t = ws["A1"]
    t.value = f"{SHEET_BOARD}（按免漆表 板件类型+颜色 组合去重，B列填单价）"
    t.font = Font(name="宋体", size=14, bold=True)
    t.alignment = CENTER
    ws.row_dimensions[1].height = 57
    # 行2/3: 项目地址、客户名称（引用免漆sheet，随源自动更新）
    info_font = Font(name="宋体", size=14, bold=True)
    for i, src in ((2, "A2"), (3, "A3")):
        for c in (1, 2):
            cell = ws.cell(i, c)
            cell.border = BORDER
            if c == 1:
                cell.value = f"={SHEET_MQ}!{src}"
                cell.font = info_font
                cell.alignment = CENTER
        ws.row_dimensions[i].height = 18.45
    # 行4: 表头
    ws["A4"] = "板材种类（类型+颜色）"
    ws["B4"] = "单价"
    head_fill = PatternFill(fill_type="solid", fgColor="FFF2F2F2")
    for c in (1, 2):
        cell = ws.cell(4, c)
        cell.font = Font(name="宋体", size=12, bold=True)
        cell.fill = head_fill
        cell.border = BORDER
        cell.alignment = CENTER
    # 行5起: 静态去重清单
    body_font = Font(name="宋体", size=12)
    for i, combo in enumerate(combos):
        r = 5 + i
        cell = ws.cell(r, 1)
        cell.value = combo
        cell.font = body_font
        cell.border = BORDER
        cell.alignment = Alignment(horizontal="left", vertical="center")
        bcell = ws.cell(r, 2)
        bcell.font = body_font
        bcell.border = BORDER
        bcell.alignment = Alignment(horizontal="right", vertical="center")
        bcell.number_format = "0.00"
    ws.column_dimensions["A"].width = 48.2
    ws.column_dimensions["B"].width = 12
    return ws


def convert(src_path, out_dir=None):
    src_path = os.path.abspath(src_path)
    wb = openpyxl.load_workbook(src_path)
    ws = wb[wb.sheetnames[0]]

    # 输入保护：已生成的报价单不能再次作为料单输入
    if ws.cell(1, 1).value == TITLE:
        raise ValueError(
            f"输入文件“{os.path.basename(src_path)}”已经是生成的报价单，不是原始料单。\n"
            "请使用《柜体拆单...料单Excel导出数据.xlsx》文件作为输入。")

    header_row = find_header_row(ws)
    first_data = header_row + 1

    # ---------- 1. 记录需删除的行（B列为空） ----------
    empty_rows = []
    for r in range(first_data, ws.max_row + 1):
        v = ws.cell(r, 2).value
        if v is None or (isinstance(v, str) and v.strip() == ""):
            empty_rows.append(r)

    # ---------- 2. 处理合并单元格：删除区内的先解除 ----------
    for rng in list(ws.merged_cells.ranges):
        if any(rng.min_row <= r <= rng.max_row for r in empty_rows):
            ws.unmerge_cells(str(rng))

    # ---------- 3. 删除空B行（按连续段从后往前） ----------
    i = 0
    while i < len(empty_rows):
        j = i
        while j + 1 < len(empty_rows) and empty_rows[j + 1] == empty_rows[j] + 1:
            j += 1
        ws.delete_rows(empty_rows[i], j - i + 1)
        i = j + 1

    last_data = ws.max_row
    while last_data >= first_data:
        v = ws.cell(last_data, 2).value
        if v is not None and not (isinstance(v, str) and v.strip() == ""):
            break
        last_data -= 1

    # ---------- 4. 全表字符串替换 ----------
    n_replaced = 0
    for row in ws.iter_rows():
        for cell in row:
            v = cell.value
            if isinstance(v, str):
                nv = v
                for w in REPLACE_WORDS:
                    if w in nv:
                        nv = nv.replace(w, "")
                if nv != v:
                    cell.value = nv
                    n_replaced += 1

    # ---------- 4.5 数据区数字文本 -> 数值格式 ----------
    n_numconv = 0
    for r in range(first_data, last_data + 1):
        for c in range(1, ws.max_column + 1):
            cell = ws.cell(r, c)
            v = cell.value
            if isinstance(v, str):
                nv = to_number_if_numeric(v)
                if nv is not v:
                    cell.value = nv
                    n_numconv += 1
                    if isinstance(nv, int) and nv >= 10 ** 11:
                        cell.number_format = "0"
                    elif cell.number_format == "@":
                        cell.number_format = "General"

    # ---------- 5. 插入三列 N/O/P：单位/单价/金额（先解除合并，插完按平移重建） ----------
    old_merges = [str(r) for r in ws.merged_cells.ranges]
    for s in old_merges:
        ws.unmerge_cells(s)
    ws.insert_cols(14, 3)
    for s in old_merges:
        cr = CellRange(s)
        if cr.min_col >= 14:
            cr.min_col += 3
            cr.max_col += 3
        elif cr.max_col >= 14:
            cr.max_col += 3
        ws.merge_cells(str(cr))

    # ---------- 6. 新列表头与样式（N=单位 O=单价 P=金额） ----------
    for c_new, text in ((14, "单位"), (15, "单价"), (16, "金额")):
        dst = ws.cell(header_row, c_new)
        dst._style = copy.copy(ws.cell(header_row, 13)._style)
        dst.value = text
    for r in range(1, header_row):
        for c_new in (14, 15, 16):
            ws.cell(r, c_new)._style = copy.copy(ws.cell(r, 13)._style)

    # ---------- 7. 正文字号 11 -> 12 ----------
    for r in range(2, last_data + 1):
        for c in range(1, MAX_COL + 1):
            cell = ws.cell(r, c)
            f = cell.font
            if f and f.size == 11:
                cell.font = Font(name=f.name, size=12, bold=f.bold, italic=f.italic,
                                 color=f.color, underline=f.underline, strike=f.strike)

    # ---------- 8. 数据行：单位 + 面积修正 + 单价/金额 ----------
    for r in range(first_data, last_data + 1):
        # 插列后布局: 1..13=原A..M | 14..16=新列 | 17..21=原N..R
        row_vals = ([ws.cell(r, c).value for c in range(1, 14)]
                    + [ws.cell(r, c).value for c in range(17, 22)])
        unit = compute_unit(row_vals)
        cn = ws.cell(r, 14)
        cn._style = copy.copy(ws.cell(r, 13)._style)
        cn.value = unit
        ws.cell(r, 12).value = compute_area(row_vals, unit)
        co = ws.cell(r, 15)
        co._style = copy.copy(ws.cell(r, 13)._style)
        co.value = 0
        cp = ws.cell(r, 16)
        cp._style = copy.copy(ws.cell(r, 12)._style)
        cp.value = f"=ROUND(L{r}*O{r},2)"
        cp.font = Font(name="宋体", size=10)
        cp.number_format = "0.00"

    # ---------- 9. 标题 ----------
    a1 = ws.cell(1, 1)
    a1.value = TITLE
    a1.font = Font(name="宋体", size=26, bold=True)
    a1.alignment = CENTER
    ws.row_dimensions[1].height = 36

    # ---------- 10. 底部内容块（模板用，随后按分类平移复制） ----------
    r0 = last_data + 1
    ws.merge_cells(start_row=r0, start_column=2, end_row=r0, end_column=15)
    lab = ws.cell(r0, 2)
    lab.value = "合计："
    lab.font = Font(name="宋体", size=16, bold=True)
    lab.alignment = CENTER
    tot = ws.cell(r0, 16)
    tot.value = f"=SUM(P{first_data}:P{last_data})"
    tot.font = Font(name="宋体", size=16, bold=True)
    tot.number_format = "0.00"
    tot.alignment = CENTER
    for c in range(1, MAX_COL + 1):
        ws.cell(r0, c).border = BORDER

    rb = r0 + 1
    ws.merge_cells(start_row=rb, start_column=2, end_row=rb + 5, end_column=5)
    ws.cell(rb, 2).value = "备注:"
    for i, text in enumerate(REMARKS):
        r = rb + i
        ws.merge_cells(start_row=r, start_column=6, end_row=r, end_column=MAX_COL)
        ws.cell(r, 6).value = text
    for r in range(rb, rb + 6):
        for c in range(1, MAX_COL + 1):
            cell = ws.cell(r, c)
            cell.font = Font(name="黑体", size=12)
            cell.border = BORDER
            cell.alignment = CENTER if c < 6 else LEFT

    rp = rb + 6
    ws.merge_cells(start_row=rp, start_column=2, end_row=rp, end_column=5)
    ws.cell(rp, 2).value = "付款方式:"
    ws.merge_cells(start_row=rp, start_column=6, end_row=rp, end_column=MAX_COL)
    ws.cell(rp, 6).value = PAY_TEXT
    for c in range(1, MAX_COL + 1):
        cell = ws.cell(rp, c)
        cell.font = Font(name="黑体", size=12, bold=(c >= 6))
        cell.border = BORDER
        cell.alignment = CENTER if c < 6 else LEFT
        if c >= 6:
            cell.fill = GREEN_FILL

    for off, (lab_t, val_t, val_bold) in enumerate(
            [(SIGN_LABEL, SIGN_VALUE, True), (MAKER_LABEL, MAKER_VALUE, False)], start=7):
        r = rb + off
        ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=5)
        ws.cell(r, 2).value = lab_t
        ws.merge_cells(start_row=r, start_column=6, end_row=r, end_column=MAX_COL)
        ws.cell(r, 6).value = val_t
        for c in range(1, MAX_COL + 1):
            cell = ws.cell(r, c)
            cell.font = Font(name="黑体", size=12, bold=(c >= 6 and val_bold))
            cell.border = BORDER
            cell.alignment = CENTER

    # ---------- 11. 模板sheet收尾（随后被两个分类sheet替代） ----------
    for col in HIDE_COLS:
        ws.column_dimensions[col].hidden = True
    for col, wdt in COL_WIDTHS.items():
        ws.column_dimensions[col].width = wdt
    ws.title = "报价单_模板"

    # ---------- 12. 按板件类型拆分为 油漆/免漆/汇总/免漆板材种类 ----------
    data_merges = _fill_merged_values(ws, first_data, last_data)
    part = {SHEET_YQ: [], SHEET_MQ: []}
    for r in range(first_data, last_data + 1):
        f = str(ws.cell(r, 6).value or "")
        (part[SHEET_MQ] if "免漆" in f else part[SHEET_YQ]).append(r)
    # 行序（2026-12-16 用户定）：房间升序 → 板号数值升序 → 条码兜底，输出顺序确定性
    def _row_key(r):
        room = str(ws.cell(r, 3).value or "")
        no = ws.cell(r, 2).value
        try:
            no_k = (0, float(no))
        except (TypeError, ValueError):
            no_k = (1, str(no or "").encode("gbk", errors="replace"))
        code = str(ws.cell(r, 15).value or "").strip()
        return (room.encode("gbk", errors="replace"), no_k, code.encode("gbk", errors="replace"))
    part[SHEET_YQ].sort(key=_row_key)
    part[SHEET_MQ].sort(key=_row_key)
    totals = {}
    for name, rows in ((SHEET_YQ, part[SHEET_YQ]), (SHEET_MQ, part[SHEET_MQ])):
        new_last = build_sheet_from_template(
            wb, ws, name, rows, first_data, last_data,
            data_merges=data_merges, amount_col=16,
            area_letter="L", price_letter="O")
        totals[name] = new_last + 1
    # 免漆 sheet：单价改为 XLOOKUP 到"免漆板材种类"取价（B列填单价即自动出总价）
    if part[SHEET_MQ]:
        ws_m = wb[SHEET_MQ]
        mq_last = totals[SHEET_MQ] - 1
        for r in range(first_data, mq_last + 1):
            ws_m.cell(r, 15).value = (
                f'=IFERROR(XLOOKUP(F{r}&G{r},{SHEET_BOARD}!A:A,{SHEET_BOARD}!B:B),"")')
            ws_m.cell(r, 16).value = f'=IFERROR(ROUND(L{r}*O{r},2),"")'
    build_summary_sheet(wb, totals[SHEET_YQ], totals[SHEET_MQ], amount_letter="P")
    # 板材种类去重清单：按首次出现顺序静态写入（不用UNIQUE动态数组公式）
    combos, seen = [], set()
    if part[SHEET_MQ]:
        ws_m = wb[SHEET_MQ]
        mq_last = totals[SHEET_MQ] - 1
        for r in range(first_data, mq_last + 1):
            f = ws_m.cell(r, 6).value
            g = ws_m.cell(r, 7).value
            combo = ("" if f is None else str(f)) + ("" if g is None else str(g))
            if combo not in seen:
                seen.add(combo)
                combos.append(combo)
    build_board_price_sheet(wb, combos)
    wb.remove(ws)

    # ---------- 12.5 样式更新（2026-12-16 用户定）：全表框线 + C/E/F 自适应列宽 ----------
    def _disp_units(v):
        """文本显示宽度（CJK/全角=2，半角=1），取多行中最长行"""
        s = "" if v is None else str(v)
        best = 0
        for seg in s.split("\n"):
            u = sum(2 if ord(ch) > 127 else 1 for ch in seg)
            if u > best:
                best = u
        return best

    thin = Side(style="thin")
    frame = Border(left=thin, right=thin, top=thin, bottom=thin)

    def _edge(cell, **sides):
        """在保留现有边框的基础上补指定边"""
        b = cell.border
        kw = dict(left=b.left, right=b.right, top=b.top, bottom=b.bottom)
        kw.update(sides)
        cell.border = Border(**kw)

    for name in (SHEET_YQ, SHEET_MQ):
        wsx = wb[name]
        # 全表框线：r2 信息区起到底部固定区（标题行不加，参照用户样例）
        for row in wsx.iter_rows(min_row=2, max_row=wsx.max_row, max_col=MAX_COL):
            for cell in row:
                cell.border = frame
        # 合并区补外框（openpyxl 保存时只保留上下边，左右边需显式写在边缘格上）
        for m in wsx.merged_cells.ranges:
            if m.min_row < 2:
                continue
            for c in range(m.min_col, m.max_col + 1):
                _edge(wsx.cell(m.min_row, c), top=thin)
                _edge(wsx.cell(m.max_row, c), bottom=thin)
            for r in range(m.min_row, m.max_row + 1):
                _edge(wsx.cell(r, m.min_col), left=thin)
                _edge(wsx.cell(r, m.max_col), right=thin)
        # 隐藏列显式设置（不依赖模板拷贝）
        for col in HIDE_COLS:
            wsx.column_dimensions[col].hidden = True
        wsx.column_dimensions["G"].hidden = False
        # C房间/E名称/F板件类型 自适应宽度（只扫表头+数据区，避免底部固定区长文本撑爆；
        # 数据区12号字：显示单位×12/11 + 2 边距）
        data_last = totals[name] - 1
        for col_idx, letter in ((3, "C"), (5, "E"), (6, "F")):
            m = 0
            for r in range(header_row, data_last + 1):
                u = _disp_units(wsx.cell(r, col_idx).value)
                if u > m:
                    m = u
            wsx.column_dimensions[letter].width = min(max(m * 12 / 11.0 + 2, 8), 60)
    wb.active = 0

    # ---------- 13. 输出 ----------
    base = os.path.splitext(os.path.basename(src_path))[0]
    prefix = base.split("_柜体拆单")[0]
    out_name = f"{prefix}_报价单.xlsx"
    out_dir = os.path.abspath(out_dir) if out_dir else os.path.dirname(src_path)
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, out_name)
    if os.path.abspath(out_path) == src_path:
        raise RuntimeError("输出路径与源文件相同，已中止以保护源数据")
    wb.save(out_path)
    return out_path, dict(header_row=header_row, first_data=first_data,
                          last_data=last_data, deleted=len(empty_rows),
                          replaced=n_replaced, numconv=n_numconv,
                          n_youqi=len(part[SHEET_YQ]), n_mianqi=len(part[SHEET_MQ]))


# ================= 验证（数据安全双保险） =================
def verify(src_path, out_path):
    errs, infos = [], []
    wbo = openpyxl.load_workbook(src_path)
    wso = wbo[wbo.sheetnames[0]]
    wb_out = openpyxl.load_workbook(out_path)

    # 1. sheet 结构
    if wb_out.sheetnames != [SHEET_YQ, SHEET_MQ, SHEET_SUM, SHEET_BOARD]:
        errs.append(f"工作表结构错误: {wb_out.sheetnames}，"
                    f"应为 ['{SHEET_YQ}', '{SHEET_MQ}', '{SHEET_SUM}', '{SHEET_BOARD}']")
        return errs, infos, {}

    hr = find_header_row(wso)
    fd = hr + 1
    # 原始保留行快照（A..R，替换+数值化+单位/面积期望值），记录源行号
    keep = []
    for r in range(fd, wso.max_row + 1):
        v = wso.cell(r, 2).value
        if v is None or (isinstance(v, str) and v.strip() == ""):
            continue
        vals = [to_number_if_numeric(apply_replacements(wso.cell(r, c).value)) for c in range(1, 19)]
        unit = compute_unit(vals)
        vals[11] = compute_area(vals, unit)
        keep.append((r, vals, unit))

    # 源数据区合并区"非左上角"坐标：这些格子读出来是None属正常；
    # 且拆分后可能成为输出中新合并段的段首（有值），因此两侧都跳过比对
    skip_src = set()
    for m in wso.merged_cells.ranges:
        if m.max_row < fd or m.min_row > wso.max_row:
            continue
        for r in range(m.min_row, m.max_row + 1):
            for c in range(m.min_col, m.max_col + 1):
                if (r, c) != (m.min_row, m.min_col):
                    skip_src.add((r, c))

    # 2. 按免漆分类
    expect = {SHEET_YQ: [], SHEET_MQ: []}
    for sr, vals, unit in keep:
        ftype = str(vals[5]) if vals[5] is not None else ""
        (expect[SHEET_MQ] if "免漆" in ftype else expect[SHEET_YQ]).append((sr, vals, unit))
    # 行序与 convert() 保持一致（2026-12-16 用户定：房间升序→板号数值升序→条码兜底）
    def _verify_row_key(item):
        vals = item[1]
        room = str(vals[2] or "")
        no = vals[1]
        try:
            no_k = (0, float(no))
        except (TypeError, ValueError):
            no_k = (1, str(no or "").encode("gbk", errors="replace"))
        code = str(vals[14] or "").strip()
        return (room.encode("gbk", errors="replace"), no_k, code.encode("gbk", errors="replace"))
    for name in (SHEET_YQ, SHEET_MQ):
        expect[name].sort(key=_verify_row_key)

    def norm(x):
        return None if x == "" else x

    # 3. 逐sheet核对
    for name in (SHEET_YQ, SHEET_MQ):
        ws = wb_out[name]
        rows = expect[name]
        last = fd + len(rows) - 1  # 数据末行（无数据时=fd-1）
        # 输出sheet数据区合并区非左上角坐标
        skip_out = set()
        for m in ws.merged_cells.ranges:
            if m.max_row < fd or m.min_row > last:
                continue
            for rr in range(m.min_row, m.max_row + 1):
                for cc in range(m.min_col, m.max_col + 1):
                    if (rr, cc) != (m.min_row, m.min_col):
                        skip_out.add((rr, cc))

        # 标题/表头
        if ws.cell(1, 1).value != TITLE:
            errs.append(f"[{name}] 标题错误: {ws.cell(1,1).value}")
        for c, cname in ((13, "数量/块"), (14, "单位"), (15, "单价"), (16, "金额"), (21, "备注")):
            if ws.cell(hr, c).value != cname:
                errs.append(f"[{name}] 表头列{c} 应为 {cname}, 实际 {ws.cell(hr,c).value}")
        # 隐藏列
        hid = {k for k, d in ws.column_dimensions.items() if d.hidden}
        if hid != set(HIDE_COLS):
            errs.append(f"[{name}] 隐藏列不符: 实际{sorted(hid)}")
        # 数据逐格对比
        mismatch = 0
        for i, (sr, vals, unit) in enumerate(rows):
            r = fd + i
            row_expect = list(vals[:13]) + [unit, 0, f"=ROUND(L{r}*O{r},2)"] + vals[13:]
            for c in range(1, MAX_COL + 1):
                if c in (15, 16):
                    continue
                if (sr, c) in skip_src or (r, c) in skip_out:
                    continue  # 合并区非左上角，跳过（拆分后新段首另行处理，值已由填值保证）
                got, exp = norm(ws.cell(r, c).value), norm(row_expect[c - 1])
                if isinstance(got, float) and isinstance(exp, (int, float)):
                    ok = abs(float(got) - float(exp)) < 1e-9
                else:
                    ok = got == exp
                if not ok:
                    mismatch += 1
                    if mismatch <= 3:
                        errs.append(f"[{name}] 行{r}列{c}: {got!r} != {exp!r} (源行{sr})")
        if mismatch:
            errs.append(f"[{name}] 共 {mismatch} 处数据不一致")
        # 单价/公式专项（油漆：单价0+金额公式；免漆：XLOOKUP取价+金额容错公式）
        is_mq = (name == SHEET_MQ)
        bad_f = 0
        for i in range(len(rows)):
            r = fd + i
            if is_mq:
                want_o = f'=IFERROR(XLOOKUP(F{r}&G{r},{SHEET_BOARD}!A:A,{SHEET_BOARD}!B:B),"")'
                want_p = f'=IFERROR(ROUND(L{r}*O{r},2),"")'
            else:
                want_o = 0
                want_p = f"=ROUND(L{r}*O{r},2)"
            if ws.cell(r, 15).value != want_o:
                errs.append(f"[{name}] O{r} 单价不符, 实际 {ws.cell(r,15).value!r} 应为 {want_o!r}")
            if ws.cell(r, 16).value != want_p:
                bad_f += 1
        if bad_f:
            errs.append(f"[{name}] 共 {bad_f} 个金额公式错误")
        # 残留词
        if rows:
            for row in ws.iter_rows(min_row=fd, max_row=last):
                for cell in row:
                    if isinstance(cell.value, str):
                        for w in REPLACE_WORDS:
                            if w in cell.value:
                                errs.append(f"[{name}] {cell.coordinate} 残留 '{w}'")
        # 合计公式
        tot_cell = ws.cell(last + 1, 16).value
        want = f"=SUM(P{fd}:P{last})" if rows else 0
        if tot_cell != want:
            errs.append(f"[{name}] 合计公式错误: {tot_cell!r} 应为 {want!r}")
        # 合并区抽查
        merges = {str(m) for m in ws.merged_cells.ranges}
        needs = ["A1:U1", "M2:U2", f"B{last+1}:O{last+1}"]
        if rows:
            needs += [f"B{last+2}:E{last+7}"]
            needs += [f"F{last+2+i}:U{last+2+i}" for i in range(6)]
        needs += [f"B{last+8+i}:E{last+8+i}" for i in range(3)]
        needs += [f"F{last+8+i}:U{last+8+i}" for i in range(3)]
        for need in needs:
            if need not in merges:
                errs.append(f"[{name}] 缺少合并区: {need}")
        # 底部内容
        if ws.cell(last + 8, 6).value != PAY_TEXT:
            errs.append(f"[{name}] 付款方式内容不符")
        if rows and ws.cell(last + 2, 6).value != REMARKS[0]:
            errs.append(f"[{name}] 备注第1条不符")
        infos.append(f"[{name}] 数据 {len(rows)} 行"
                     + (f"，数据末行{last}，合计公式={ws.cell(last+1,16).value}" if rows else "（该分类无数据，合计=0）"))

    # 4. 总量守恒
    total = sum(len(v) for v in expect.values())
    if total != len(keep):
        errs.append(f"分类总行数 {total} != 保留行数 {len(keep)}")

    # 5. 汇总sheet核对（油漆/免漆合计行号 = 各sheet数据末行+1）
    ws_sum = wb_out[SHEET_SUM]
    tot_y = fd + len(expect[SHEET_YQ]) - 1 + 1  # 油漆合计行
    tot_m = fd + len(expect[SHEET_MQ]) - 1 + 1  # 免漆合计行
    for addr, want in (("B4", f"='{SHEET_YQ}'!P{tot_y}"),
                       ("B5", f"='{SHEET_MQ}'!P{tot_m}"),
                       ("B6", "=B4+B5")):
        if ws_sum[addr].value != want:
            errs.append(f"[汇总] {addr} 公式错误: {ws_sum[addr].value!r} 应为 {want!r}")
    infos.append(f"[汇总] 油漆合计引用P{tot_y}、免漆合计引用P{tot_m}、总计=两者相加")

    # 6. 免漆板材种类 sheet 核对（行2/3引用免漆信息、行4表头、行5起静态去重清单）
    ws_bp = wb_out[SHEET_BOARD]
    if ws_bp["A2"].value != f"={SHEET_MQ}!A2" or ws_bp["A3"].value != f"={SHEET_MQ}!A3":
        errs.append(f"[{SHEET_BOARD}] A2/A3 引用公式错误: A2={ws_bp['A2'].value!r} A3={ws_bp['A3'].value!r}")
    if ws_bp["A4"].value != "板材种类（类型+颜色）" or ws_bp["B4"].value != "单价":
        errs.append(f"[{SHEET_BOARD}] 表头错误: A4={ws_bp['A4'].value!r} B4={ws_bp['B4'].value!r}")
    exp_combos, seen_c = [], set()
    for _sr, vals, _unit in expect[SHEET_MQ]:
        combo = ("" if vals[5] is None else str(vals[5])) + ("" if vals[6] is None else str(vals[6]))
        if combo not in seen_c:
            seen_c.add(combo)
            exp_combos.append(combo)
    got_combos = [ws_bp.cell(5 + i, 1).value for i in range(len(exp_combos))]
    extra = ws_bp.cell(5 + len(exp_combos), 1).value
    if got_combos != exp_combos:
        errs.append(f"[{SHEET_BOARD}] A列清单与免漆表去重组合不符: {got_combos!r} 应为 {exp_combos!r}")
    if extra not in (None, ""):
        errs.append(f"[{SHEET_BOARD}] A列多余条目: {extra!r}")
    if exp_combos:
        infos.append(f"[{SHEET_BOARD}] 板材种类 {len(exp_combos)} 项（静态去重清单），B列填单价后免漆合计自动出")
    else:
        infos.append(f"[{SHEET_BOARD}] 免漆无数据，清单为空")

    return errs, infos, dict(keep_rows=len(keep),
                             n_youqi=len(expect[SHEET_YQ]), n_mianqi=len(expect[SHEET_MQ]))


def pause_if_exe():
    """打包成 exe 运行结束时暂停，让用户看到结果"""
    if getattr(sys, "frozen", False):
        try:
            input("\n按回车键退出...")
        except EOFError:
            pass


# ================= 拆分已有报价单（保留手填单价） =================
def split_existing(src_path, out_dir=None):
    """
    输入：已生成/手工调整过的单sheet报价单（含单价、金额公式）。
    输出：油漆/免漆/汇总 三个sheet，数据原样保留（单价照搬，金额公式按新行号重写）。
    """
    src_path = os.path.abspath(src_path)
    wb = openpyxl.load_workbook(src_path)
    if SHEET_YQ in wb.sheetnames and SHEET_MQ in wb.sheetnames:
        raise ValueError("该文件已经是拆分后的报价单（含油漆/免漆sheet），无需再次拆分。")
    ws = wb[wb.sheetnames[0]]

    header_row = find_header_row(ws)
    fd = header_row + 1
    # 数据末行 = 底部区第一行（B列含"合计"）的前一行；找不到则退回B列非空最后一行
    total_row = None
    for r in range(fd, ws.max_row + 1):
        v = ws.cell(r, 2).value
        if isinstance(v, str) and "合计" in v:
            total_row = r
            break
    if total_row is not None:
        last = total_row - 1
    else:
        last = ws.max_row
        while last >= fd:
            v = ws.cell(last, 2).value
            if v is not None and not (isinstance(v, str) and v.strip() == ""):
                break
            last -= 1
    if last < fd:
        raise ValueError("未找到数据行（板号列为空）")

    # 按表头名定位关键列（兼容不同版式：单位列位置可能不同）
    heads = {}
    for c in range(1, ws.max_column + 1):
        v = ws.cell(header_row, c).value
        if v is not None:
            heads[str(v).strip()] = c
    col_ft = heads.get("板件类型")
    col_amt = heads.get("金额")
    col_area = next((c for h, c in heads.items() if h.startswith("成品面积")), None)
    col_price = heads.get("单价")
    if not all((col_ft, col_amt, col_area, col_price)):
        raise ValueError("表头缺少 板件类型/金额/成品面积/单价 列，无法拆分。")
    la, lp = get_column_letter(col_area), get_column_letter(col_price)

    # 数据区合并区填值（板件分类等纵向合并）
    data_merges = _fill_merged_values(ws, fd, last)

    part = {SHEET_YQ: [], SHEET_MQ: []}
    for r in range(fd, last + 1):
        f = str(ws.cell(r, col_ft).value or "")
        (part[SHEET_MQ] if "免漆" in f else part[SHEET_YQ]).append(r)
    totals = {}
    for name, rows in ((SHEET_YQ, part[SHEET_YQ]), (SHEET_MQ, part[SHEET_MQ])):
        new_last = build_sheet_from_template(
            wb, ws, name, rows, fd, last,
            data_merges=data_merges, amount_col=col_amt,
            area_letter=la, price_letter=lp)
        totals[name] = new_last + 1
    build_summary_sheet(wb, totals[SHEET_YQ], totals[SHEET_MQ],
                        amount_letter=get_column_letter(col_amt))
    wb.remove(ws)
    wb.active = 0

    base = os.path.splitext(os.path.basename(src_path))[0]
    prefix = base.split("_报价单")[0]
    out_name = f"{prefix}_报价单_拆分.xlsx"
    out_dir = os.path.abspath(out_dir) if out_dir else os.path.dirname(src_path)
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, out_name)
    if os.path.abspath(out_path) == src_path:
        raise RuntimeError("输出路径与源文件相同，已中止以保护源数据")
    wb.save(out_path)
    return out_path, dict(first_data=fd, last_data=last,
                          n_youqi=len(part[SHEET_YQ]), n_mianqi=len(part[SHEET_MQ]),
                          n_yq_total=totals[SHEET_YQ], n_mq_total=totals[SHEET_MQ],
                          amount_letter=get_column_letter(col_amt))


def verify_split(src_path, out_path):
    """拆分模式验证：逐行逐格与源文件比对 + 公式/汇总核对"""
    errs, infos = [], []
    wbs = openpyxl.load_workbook(src_path)
    wss = wbs[wbs.sheetnames[0]]
    hr = find_header_row(wss)
    fd = hr + 1
    # 数据末行：与 split_existing 相同的检测逻辑
    total_row = None
    for r in range(fd, wss.max_row + 1):
        v = wss.cell(r, 2).value
        if isinstance(v, str) and "合计" in v:
            total_row = r
            break
    if total_row is not None:
        last = total_row - 1
    else:
        last = wss.max_row
        while last >= fd:
            v = wss.cell(last, 2).value
            if v is not None and not (isinstance(v, str) and v.strip() == ""):
                break
            last -= 1
    heads = {}
    for c in range(1, wss.max_column + 1):
        v = wss.cell(hr, c).value
        if v is not None:
            heads[str(v).strip()] = c
    col_ft = heads.get("板件类型")
    col_amt = heads.get("金额")
    col_area = next((c for h, c in heads.items() if h.startswith("成品面积")), None)
    col_price = heads.get("单价")
    if not all((col_ft, col_amt, col_area, col_price)):
        return [f"源文件表头缺少关键列: {heads}"], [], {}
    la, lp = get_column_letter(col_area), get_column_letter(col_price)

    def merge_skip(ws_, r0, r1):
        """数据区合并区内"非左上角"坐标集合（这些格子读出来是None属正常）"""
        skip = set()
        for m in ws_.merged_cells.ranges:
            if m.max_row < r0 or m.min_row > r1:
                continue
            for r in range(m.min_row, m.max_row + 1):
                for c in range(m.min_col, m.max_col + 1):
                    if (r, c) != (m.min_row, m.min_col):
                        skip.add((r, c))
        return skip

    skip_src = merge_skip(wss, fd, last)
    expect = {SHEET_YQ: [], SHEET_MQ: []}
    for r in range(fd, last + 1):
        f = str(wss.cell(r, col_ft).value or "")
        (expect[SHEET_MQ] if "免漆" in f else expect[SHEET_YQ]).append(r)

    wb_out = openpyxl.load_workbook(out_path)
    if wb_out.sheetnames != [SHEET_YQ, SHEET_MQ, SHEET_SUM]:
        return [f"工作表结构错误: {wb_out.sheetnames}"], [], {}

    def norm(x):
        return None if x == "" else x

    max_col = wss.max_column
    for name in (SHEET_YQ, SHEET_MQ):
        ws = wb_out[name]
        rows = expect[name]
        new_last_ = fd + len(rows) - 1
        skip_out = merge_skip(ws, fd, new_last_)
        mismatch = 0
        for i, sr in enumerate(rows):
            r = fd + i
            for c in range(1, max_col + 1):
                if c == col_amt:
                    continue  # 金额公式按新行号重写，行号必然不同，单独核对
                if (sr, c) in skip_src or (r, c) in skip_out:
                    continue  # 合并区非左上角，两侧均为空属正常
                got, exp = norm(ws.cell(r, c).value), norm(wss.cell(sr, c).value)
                if isinstance(got, float) and isinstance(exp, (int, float)):
                    ok = abs(float(got) - float(exp)) < 1e-9
                else:
                    ok = got == exp
                if not ok:
                    mismatch += 1
                    if mismatch <= 3:
                        errs.append(f"[{name}] 行{r}列{c}: {got!r} != 源行{sr} {exp!r}")
            # 金额公式按新行号重写
            want_f = f"=ROUND({la}{r}*{lp}{r},2)"
            if ws.cell(r, col_amt).value != want_f:
                errs.append(f"[{name}] 行{r} 金额公式错误: {ws.cell(r,col_amt).value!r} 应为 {want_f!r}")
        if mismatch:
            errs.append(f"[{name}] 共 {mismatch} 处数据不一致")
        new_last = fd + len(rows) - 1
        tot_row = new_last + 1
        want_sum = f"=SUM({get_column_letter(col_amt)}{fd}:{get_column_letter(col_amt)}{new_last})" if rows else 0
        if ws.cell(tot_row, col_amt).value != want_sum:
            errs.append(f"[{name}] 合计公式错误: {ws.cell(tot_row,col_amt).value!r} 应为 {want_sum!r}")
        infos.append(f"[{name}] 数据 {len(rows)} 行，合计公式={ws.cell(tot_row, col_amt).value}")

    ws_sum = wb_out[SHEET_SUM]
    tot_y = fd + len(expect[SHEET_YQ]) - 1 + 1
    tot_m = fd + len(expect[SHEET_MQ]) - 1 + 1
    am = get_column_letter(col_amt)
    for addr, want in (("B4", f"='{SHEET_YQ}'!{am}{tot_y}"),
                       ("B5", f"='{SHEET_MQ}'!{am}{tot_m}"),
                       ("B6", "=B4+B5")):
        if ws_sum[addr].value != want:
            errs.append(f"[汇总] {addr} 公式错误: {ws_sum[addr].value!r} 应为 {want!r}")
    infos.append(f"[汇总] 油漆合计引用{am}{tot_y}、免漆合计引用{am}{tot_m}、总计=两者相加")
    return errs, infos, dict(n_youqi=len(expect[SHEET_YQ]), n_mianqi=len(expect[SHEET_MQ]))


def pick_file_and_dir():
    """双击 exe 时：弹窗选择料单文件与输出目录"""
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        src = filedialog.askopenfilename(
            title="选择Excel文件（料单或已填单价的报价单均可）",
            filetypes=[("Excel文件", "*.xlsx")])
        if not src:
            return None, None
        out_dir = filedialog.askdirectory(title="选择输出目录（点取消 = 输出到源文件同目录）")
        return src, (out_dir or None)
    except Exception as e:
        print(f"[提示] 打开选择窗口失败({e})，请改用拖拽方式：把料单文件拖到本程序图标上")
        return None, None


if __name__ == "__main__":
    # Windows GBK 控制台打不出 m² 的 ² 等字符 -> 容错模式，避免打印崩溃
    try:
        sys.stdout.reconfigure(errors="replace")
        sys.stderr.reconfigure(errors="replace")
    except Exception:
        pass
    if len(sys.argv) >= 2:
        src = sys.argv[1]
        out_dir = sys.argv[2] if len(sys.argv) > 2 else None
    else:
        src, out_dir = pick_file_and_dir()
        if not src:
            print("未选择文件，退出。")
            pause_if_exe()
            sys.exit(1)
    if not os.path.isfile(src):
        print(f"[错误] 文件不存在: {src}")
        pause_if_exe()
        sys.exit(1)
    # 输入类型判定：标题为报价单 -> 拆分模式；否则按料单转换
    try:
        wb_chk = openpyxl.load_workbook(src)
        first_title = wb_chk[wb_chk.sheetnames[0]].cell(1, 1).value
        wb_chk.close()
    except Exception as e:
        print(f"[错误] 无法读取文件: {e}")
        pause_if_exe()
        sys.exit(1)
    mode = "split" if first_title == TITLE else "convert"
    print(f"[模式] {'拆分已有报价单（保留手填单价）' if mode == 'split' else '料单转换'}")
    try:
        if mode == "convert":
            out, stats = convert(src, out_dir)
        else:
            out, stats = split_existing(src, out_dir)
    except PermissionError:
        print("[错误] 输出文件被占用（可能正在Excel中打开），请关闭后重试，或换一个输出目录。")
        pause_if_exe()
        sys.exit(3)
    except ValueError as e:
        print(f"[错误] {e}")
        pause_if_exe()
        sys.exit(4)
    except RuntimeError as e:
        print(f"[错误] {e}")
        pause_if_exe()
        sys.exit(5)
    print(f"[完成] 已生成: {out}")
    if mode == "convert":
        print(f"  表头行={stats['header_row']}  数据行 {stats['last_data'] - stats['first_data'] + 1} "
              f"(删除{stats['deleted']}行)  替换{stats['replaced']}处  数字转数值{stats['numconv']}处")
        print(f"  分sheet: {SHEET_YQ} {stats['n_youqi']}行 / {SHEET_MQ} {stats['n_mianqi']}行 / {SHEET_SUM} / {SHEET_BOARD}")
    else:
        print(f"  数据行 {stats['last_data'] - stats['first_data'] + 1} "
              f"(油漆 {stats['n_youqi']}行 / 免漆 {stats['n_mianqi']}行)  单价保留原值")
    try:
        errs, infos, vstats = (verify(src, out) if mode == "convert"
                               else verify_split(src, out))
    except Exception as e:
        print(f"[警告] 自动验证环节出错: {e}（文件已生成，请人工核对）")
        pause_if_exe()
        sys.exit(0)
    for s in infos:
        print("  信息:", s)
    if errs:
        print(f"[失败] {len(errs)} 个问题:")
        for e in errs:
            print("  -", e)
        print("请勿使用此次生成的文件！")
        pause_if_exe()
        sys.exit(2)
    print("[验证通过] 所有数据核对无误")
    pause_if_exe()
