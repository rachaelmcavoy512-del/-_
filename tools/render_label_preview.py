# -*- coding: utf-8 -*-
"""按浏览器 labeljpg.js 同版式渲染标签预览（视觉确认用）
v2：区域=模块名称(B列)；产品板号(R列)在二维码上方；柜体备注(AA列)居中大字水印
"""
import openpyxl
from PIL import Image, ImageDraw, ImageFont
import qrcode

wb = openpyxl.load_workbook(r'C:\Users\change\Desktop\柜柜\排版订单\26-11458新一会所\saw\开料清单_木皮非标尺寸.xlsx')
ws = wb['Sheet1']
headers = [str(c.value).strip() for c in ws[1]]
rows = []
for row in ws.iter_rows(min_row=2, values_only=True):
    d = {headers[i]: (str(row[i]).strip() if row[i] is not None else '') for i in range(len(headers))}
    if d.get('板件名称') and d.get('长度'):
        rows.append(d)
    if len(rows) >= 3:
        break

W, H = 885, 531
FONT_R = 'C:/Windows/Fonts/msyh.ttc'
FONT_B = 'C:/Windows/Fonts/msyhbd.ttc'

def f(sz, bold=False):
    return ImageFont.truetype(FONT_B if bold else FONT_R, sz)

for i, r in enumerate(rows):
    img = Image.new('RGB', (W, H), '#ffffff')
    dr = ImageDraw.Draw(img)

    def T(pos, s, sz=38, bold=True, fill='#000', anchor='la'):
        dr.text(pos, s, font=f(sz, bold), fill=fill, anchor=anchor)

    # 0. 柜体备注 —— 居中大字水印（先画，垫底）
    wm = (r.get('柜体备注') or '').strip()
    if wm:
        sz = 384
        while sz > 96 and dr.textlength(wm, font=f(sz, True)) > W - 60:
            sz -= 24
        dr.text((W // 2, H // 2), wm, font=f(sz, True), fill='#d0d0d0', anchor='mm')

    L, Wd = int(float(r['长度'])), int(float(r['宽度']))
    TH = r['厚度']
    x, y = 28, 14
    T((x, y), '地址：' + r['订单名'], 46); y += 62
    dr.rectangle([x, y + 2, W - 240, y + 6], fill='#000'); y += 16
    T((x, y), '板质：' + TH + 'mm' + r['材质'], 40); y += 54
    T((x, y), '颜色：' + r['颜色'], 40); y += 54
    T((x, y), '区域：' + (r.get('模块名称') or r.get('单元柜名称') or ''), 40); y += 54
    T((x, y), '部件：' + r['板件名称'][:14], 38); y += 54
    T((x, y), '开料：' + str(L) + '*' + str(Wd) + '*' + TH + '【' + TH + '】', 38); y += 52
    T((x, y), '完工：' + r['成品长度'] + '*' + r['成品宽度'] + '*' + TH, 38); y += 56
    # 5. 备注（自适应大字，不溢出）
    note = (r['板件备注'] or '').strip()
    if note:
        note_y = y
        max_h = H - note_y - 8
        max_w = W - x - 26
        sz = 40
        while sz >= 20:
            fnt = f(sz, True)
            lines = []
            line = ''
            for ch in note:
                if dr.textlength(line + ch, font=fnt) > max_w:
                    lines.append(line); line = ch
                else:
                    line += ch
            if line:
                lines.append(line)
            if len(lines) * sz * 1.25 <= max_h:
                break
            sz -= 4
        for li, ln in enumerate(lines[:4]):
            dr.text((x, note_y + li * sz * 1.25), ln, font=f(sz, True), fill='#000')

    # 右侧：产品板号(R列)在二维码上方，右对齐
    pno = (r.get('产品板号') or '').strip()
    if pno:
        dr.text((W - 16, 114), '板号:' + pno, font=f(28, True), fill='#000', anchor='ra')
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=1, box_size=3)
    qr.add_data(r['数字条码'])
    qr.make()
    qimg = qr.make_image().resize((180, 180))
    img.paste(qimg, (W - 225, 150))
    dr.text((W - 20, 338), r['数字条码'], font=f(26, True), fill='#000', anchor='ra')
    # 封边：上下左右一横排，右对齐
    e = r['封边工艺(前|后|左|右)'].split(',')
    et = '上下左右:' + (e[0] if e else '0') + '|' + (e[1] if len(e) > 1 else '0') + '|' + (e[2] if len(e) > 2 else '0') + '|' + (e[3] if len(e) > 3 else '0')
    dr.text((W - 16, 374), et, font=f(24, True), fill='#000', anchor='ra')
    img.save('test/output/标签效果预览%d.jpg' % (i + 1), quality=92)

print('OK: 标签效果预览1-3.jpg（新版式）')
