# -*- coding: utf-8 -*-
"""
AI 工具 · 转换 runner（工厂管理系统服务端专用）
数据链：CSV(柜柜样表32列, GBK/UTF-8 自动识别) -> 中间料单xlsx(仿真实料单18列布局)
        -> 调用转换工具源码(convert() 零改动) -> verify() 内置对账
stdout: 最后一行 ##RESULT##{json}  供 Node 端解析
退出码: 0=成功且verify通过  2=verify未过(输出不得交付)  1=转换异常

名称列规则（用户 2026-12-16 定）：CSV E列板件名称 删除房间前缀（柜体保留），
  '未填写@'/'_单开门01' 等替换由两个工具内置 TEXT_REPLACES / REPLACE_WORDS 自动完成。
"""
import argparse
import csv
import json
import os
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

LIAO_HEADERS = ['板件分类', '板号', '房间', '柜体', '名称', '板件类型', '颜色', '开料纹理',
                '成品高度', '成品宽度', '板厚', '成品面积/m²', '数量/块', '封边', '标签条码',
                '铰链孔位', '特殊工艺', '备注']


def read_csv(path):
    """GBK/UTF-8 自动识别读取 CSV，返回二维数组"""
    last_err = None
    for enc in ('utf-8-sig', 'gbk', 'gb18030'):
        try:
            with open(path, 'r', encoding=enc, newline='') as f:
                rows = list(csv.reader(f))
            if rows:
                return rows
        except UnicodeDecodeError as e:
            last_err = e
    raise ValueError('无法识别 CSV 编码: %s' % last_err)


def num(v, default=None):
    """文本转数值；空/非法返回 default"""
    if v is None:
        return default
    s = str(v).strip().replace(',', '')
    if s == '':
        return default
    try:
        f = float(s)
        if abs(f) >= 1e15:
            return s
        return int(f) if f == int(f) else f
    except ValueError:
        return default


def strip_room(name, room):
    """名称列规则①：删除房间前缀（房间_柜体_件名 -> 柜体_件名），柜体保留"""
    s = '' if name is None else str(name).strip()
    r = '' if room is None else str(room).strip()
    if r and s.startswith(r + '_'):
        return s[len(r) + 1:]
    return s


def edge_text(r, idx):
    """封边列：CSV 前/后/左/右封边 -> '前1后1左1右1' 风格（空/0 段跳过）"""
    parts = []
    for label, key in (('前', '前封边'), ('后', '后封边'), ('左', '左封边'), ('右', '右封边')):
        i = idx.get(key)
        v = '' if i is None or i >= len(r) else str(r[i]).strip()
        if v and v not in ('0', '0.0'):
            parts.append(label + v)
    return ''.join(parts)


def parse_kws(s):
    arr = [k.strip() for k in str(s or '').split(',') if k.strip()]
    return arr or None   # None = 工具用默认关键字


def build_mid_xlsx(rows, out_path, info):
    """构造中间料单（布局仿真实料单：r1 标题 / r2-r4 信息区 / r5 列头 / r6 起数据）"""
    import openpyxl
    hdr = rows[0]
    idx = {}
    for i, name in enumerate(hdr):
        idx[str(name).strip()] = i

    def g(r, key, d=''):
        i = idx.get(key)
        if i is None or i >= len(r):
            return d
        v = r[i]
        return d if v is None else str(v).strip()

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'sheet1'
    ws.cell(1, 1, '柜体拆单表')
    ws.cell(2, 1, '项目地址：' + info.get('address', ''))
    ws.cell(2, 7, '工厂单号：' + info.get('order_no', ''))
    ws.cell(2, 13, '设计师：' + info.get('designer', ''))
    ws.cell(3, 1, '客户名称：' + info.get('customer', ''))
    ws.cell(3, 7, '测量日期：')
    ws.cell(3, 13, '交货日期：')
    ws.cell(4, 1, '柜体投影面积：')
    ws.cell(4, 7, '门板面积：')
    ws.cell(4, 13, '订单备注：')
    for c, h in enumerate(LIAO_HEADERS, 1):
        ws.cell(5, c, h)
    # 表头区合并区仿真实料单（verify 会核对报价单输出的合并区）
    for rng in ('A1:R1', 'A2:F2', 'G2:L2', 'M2:R2', 'A3:F3', 'G3:L3', 'M3:R3',
                'A4:F4', 'G4:L4', 'M4:R4'):
        ws.merge_cells(rng)
    rn = 6
    for r in rows[1:]:
        bh = g(r, '板号')
        if bh == '':
            continue   # 跳过空行（行数守恒由 verify 兜底）
        door = g(r, '门板')
        ws.cell(rn, 1, '柜门板' if door == '门板' else '柜体板')
        ws.cell(rn, 2, num(bh, bh))
        ws.cell(rn, 3, g(r, '房间'))
        ws.cell(rn, 4, g(r, '柜体'))
        ws.cell(rn, 5, strip_room(g(r, '板件名称'), g(r, '房间')))
        mat = g(r, '材质')
        t = g(r, '厚度')
        ws.cell(rn, 6, (str(t) + mat) if mat else t)
        ws.cell(rn, 7, g(r, '颜色'))
        ws.cell(rn, 8, g(r, '纹理'))
        ws.cell(rn, 9, num(g(r, '成品长度')))
        ws.cell(rn, 10, num(g(r, '成品宽度')))
        ws.cell(rn, 11, t)
        ws.cell(rn, 12, num(g(r, '成品面积(㎡)')))
        q = num(g(r, '数量'), 1)
        try:
            ws.cell(rn, 13, int(q))
        except (TypeError, ValueError):
            ws.cell(rn, 13, 1)
        ws.cell(rn, 14, edge_text(r, idx))
        bc = g(r, '板件条码')
        c15 = ws.cell(rn, 15, bc)
        c15.number_format = '@'   # 条码文本格式防科学计数法
        ws.cell(rn, 16, '')       # 铰链孔位：CSV 无此数据，留空
        ws.cell(rn, 17, g(r, '特殊工艺'))
        ws.cell(rn, 18, g(r, '板件备注'))
        rn += 1
    wb.save(out_path)
    return rn - 6


def convert_core(req):
    """执行一次转换。req: {tool, src, outdir, address, order_no, designer,
    customer, double_kws, special_kws} -> result dict（ok/file_name/abs_path/...）
    worker.py 常驻进程与本 CLI 共用此核心。"""
    tmpdir = os.path.join(req['outdir'], '_mid')
    os.makedirs(tmpdir, exist_ok=True)
    safe = ''.join(ch for ch in (req.get('address') or '订单') if ch not in '\\/:*?"<>|').strip() or '订单'
    mid_path = os.path.join(tmpdir, safe + '_柜体拆单_料单Excel导出数据.xlsx')

    rows = read_csv(req['src'])
    if len(rows) < 2:
        raise ValueError('CSV 无数据行')
    n = build_mid_xlsx(rows, mid_path, req)
    dkws = parse_kws(req.get('double_kws'))
    skws = parse_kws(req.get('special_kws'))
    tool = req['tool']
    if tool == 'prod':
        import converter_v2 as mod
        out_path = os.path.join(req['outdir'], safe + '_生产加工单.xlsx')
        sheets, total = mod.convert(mid_path, out_path, double_kws=dkws, special_kws=skws)
        ok, lines = mod.verify(mid_path, out_path)
        stats = {'sheets': len(sheets), 'total_rows': total}
    else:
        import convert_quote as mod
        out_path, stats = mod.convert(mid_path, req['outdir'])
        errs, infos, vstats = mod.verify(mid_path, out_path)
        ok = (len(errs) == 0)
        lines = errs
    return {
        'ok': bool(ok),
        'rows': n,
        'file_name': os.path.basename(out_path),
        'abs_path': out_path,
        'stats': stats,
        'verify_lines': ([] if ok else [str(x) for x in lines[:20]]),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tool', choices=['prod', 'quote'], required=True)
    ap.add_argument('--src', required=True, help='原始样表 CSV 绝对路径')
    ap.add_argument('--outdir', required=True)
    ap.add_argument('--address', default='')
    ap.add_argument('--order-no', default='')
    ap.add_argument('--designer', default='')
    ap.add_argument('--customer', default='')
    ap.add_argument('--double-kws', default='')
    ap.add_argument('--special-kws', default='')
    args = ap.parse_args()

    try:
        result = convert_core(vars(args))
    except SystemExit:
        raise
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        print('##RESULT##' + json.dumps({
            'ok': False, 'rows': 0, 'file_name': '', 'abs_path': '',
            'stats': {}, 'verify_lines': [], 'error': str(e),
        }, ensure_ascii=False))
        sys.exit(1)
    print('##RESULT##' + json.dumps(result, ensure_ascii=False))
    sys.exit(0 if result['ok'] else 2)


if __name__ == '__main__':
    main()
