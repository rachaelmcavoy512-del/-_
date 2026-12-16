# -*- coding: utf-8 -*-
"""探查两个开料清单 Excel 的结构"""
import json, sys
import openpyxl, xlrd

P1 = r"C:\Users\change\Desktop\柜柜\排版订单\26-11458新一会所\saw\开料清单_木皮非标尺寸.xlsx"
P2 = r"C:\Users\change\Desktop\柜柜\排版订单\26-11458新一会所\saw\开料清单.xls"

out = []
out.append("=" * 70)
out.append("文件1 (xlsx): " + P1)
try:
    wb = openpyxl.load_workbook(P1, data_only=True)
    out.append("sheets: " + json.dumps(wb.sheetnames, ensure_ascii=False))
    for sn in wb.sheetnames:
        ws = wb[sn]
        out.append(f"-- sheet [{sn}] dims={ws.dimensions} max_row={ws.max_row} max_col={ws.max_column}")
        # merged cells
        merged = [str(m) for m in ws.merged_cells.ranges]
        out.append("merged(前15): " + json.dumps(merged[:15], ensure_ascii=False))
        # print first 12 rows, all cols
        for i, row in enumerate(ws.iter_rows(min_row=1, max_row=min(12, ws.max_row), values_only=True)):
            out.append(f"row{i+1}: " + json.dumps([str(c)[:20] if c is not None else "" for c in row], ensure_ascii=False))
except Exception as e:
    out.append("ERROR: " + repr(e))

out.append("=" * 70)
out.append("文件2 (xls): " + P2)
try:
    book = xlrd.open_workbook(P2)
    out.append("sheets: " + json.dumps(book.sheet_names(), ensure_ascii=False))
    for sn in book.sheet_names():
        sh = book.sheet_by_name(sn)
        out.append(f"-- sheet [{sn}] rows={sh.nrows} cols={sh.ncols}")
        # merged cells
        try:
            merged = [str((r1, r2, c1, c2)) for r1, r2, c1, c2 in sh.merged_cells]
            out.append("merged(前15): " + json.dumps(merged[:15], ensure_ascii=False))
        except Exception:
            pass
        for i in range(min(12, sh.nrows)):
            vals = [str(sh.cell_value(i, c))[:20] for c in range(sh.ncols)]
            out.append(f"row{i+1}: " + json.dumps(vals, ensure_ascii=False))
        # last 3 rows
        if sh.nrows > 15:
            out.append("... 末尾3行:")
            for i in range(sh.nrows - 3, sh.nrows):
                vals = [str(sh.cell_value(i, c))[:20] for c in range(sh.ncols)]
                out.append(f"row{i+1}: " + json.dumps(vals, ensure_ascii=False))
except Exception as e:
    out.append("ERROR: " + repr(e))

text = "\n".join(out)
with open(r"D:\work Buddy默认储存空间\我的workbuddy\Autocut项目\探查输出.txt", "w", encoding="utf-8") as f:
    f.write(text)
print(text[:6000])
