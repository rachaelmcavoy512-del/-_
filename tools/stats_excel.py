# -*- coding: utf-8 -*-
"""统计开料清单关键字段分布"""
import json
from collections import Counter
import openpyxl, xlrd

P1 = r"C:\Users\change\Desktop\柜柜\排版订单\26-11458新一会所\saw\开料清单_木皮非标尺寸.xlsx"
P2 = r"C:\Users\change\Desktop\柜柜\排版订单\26-11458新一会所\saw\开料清单.xls"

def clean(v):
    if v is None: return ""
    return str(v).strip().replace("\t", "")

def stats(rows, label):
    out = [ "="*60, f"[{label}] 板件行数: {len(rows)}" ]
    out.append("厚度分布: " + json.dumps(Counter(r["厚度"] for r in rows), ensure_ascii=False))
    out.append("纹理分布: " + json.dumps(Counter(r["纹理"] for r in rows), ensure_ascii=False))
    out.append("材质分布: " + json.dumps(Counter(r["材质"] for r in rows), ensure_ascii=False))
    out.append("数量分布: " + json.dumps(Counter(r["数量"] for r in rows), ensure_ascii=False))
    out.append("是否异形: " + json.dumps(Counter(r["是否异形"] for r in rows), ensure_ascii=False))
    lens = sorted((float(r["长度"]), float(r["宽度"])) for r in rows if r["长度"])
    if lens:
        out.append(f"长度范围: {lens[0][0]} ~ {lens[-1][0]}  宽度范围: {min(l[1] for l in lens)} ~ {max(l[1] for l in lens)}")
        big = [l for l in lens if l[0] > 2440]
        out.append(f"超2440长的板件数: {len(big)}")
    # 封边样式
    out.append("封边样式(前5种): " + json.dumps(Counter(r["封边工艺(前|后|左|右)"] for r in rows).most_common(5), ensure_ascii=False))
    return "\n".join(out)

# xlsx
wb = openpyxl.load_workbook(P1, data_only=True)
ws = wb["Sheet1"]
headers = [clean(c.value) for c in ws[1]]
rows1 = []
for row in ws.iter_rows(min_row=2, values_only=True):
    d = {headers[i]: clean(row[i]) for i in range(len(headers))}
    if d.get("板件名称") or d.get("长度"):
        rows1.append(d)

book = xlrd.open_workbook(P2)
sh = book.sheet_by_index(0)
headers2 = [clean(sh.cell_value(0, c)) for c in range(sh.ncols)]
rows2 = []
for i in range(1, sh.nrows):
    d = {headers2[c]: clean(sh.cell_value(i, c)) for c in range(sh.ncols)}
    if d.get("板件名称") or d.get("长度"):
        rows2.append(d)

text = "\n\n".join([stats(rows1, "开料清单_木皮非标尺寸.xlsx"), stats(rows2, "开料清单.xls")])
with open(r"D:\work Buddy默认储存空间\我的workbuddy\Autocut项目\探查输出.txt", "a", encoding="utf-8") as f:
    f.write("\n\n" + text)
print(text)
