# -*- coding: utf-8 -*-
"""CHK1 校验码差分破解：三样本必须同算法全命中"""
import struct

FILES = {
 'A': r'D:\木搜科技\木搜云客户端\木搜云客户端\tmp\批次-B1345-261029041-26-10386江湾四季55-2烤漆别墅-优化数据\B81078-26-10386江湾四季55-2烤漆别墅.SAW',
 'B': r'D:\木搜科技\木搜云客户端\木搜云客户端\tmp\批次-B1345-261029021-26-10386江湾四季55-2烤漆别墅-优化数据\B81075-26-10386江湾四季55-2烤漆别墅.SAW',
 'C': r'D:\木搜科技\木搜云客户端\木搜云客户端\tmp\批次-B1345-261109011-26-10399公园道10-401第四批-优化数据\B81892-26-10399公园道10-401第四批.SAW',
}
TARGETS = {'A': 0xe76, 'B': 0x2001, 'C': 0xd24a}

def crc16(d, poly, init, refin, refout, xorout):
    c = init
    for b in d:
        if refin:
            b = int(f'{b:08b}'[::-1], 2)
        c ^= b << 8
        for _ in range(8):
            c = ((c << 1) ^ poly) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    if refout:
        c = int(f'{c:016b}'[::-1], 2)
    return c ^ xorout

def fletcher16(d):
    a = b = 0
    for x in d:
        a = (a + x) % 255
        b = (b + a) % 255
    return (b << 8) | a

def adler32(d):
    m = 65521
    a, b = 1, 0
    for x in d:
        a = (a + x) % m
        b = (b + a) % m
    return (b << 16) | a

def slices_for(raw, text):
    lines = text.split('\r\n')
    chk_i = next(i for i, l in enumerate(lines) if l.startswith('CHK1'))
    out = {}
    idx = raw.rfind(b'CHK1')
    out['raw_去CHK1行'] = raw[:idx]
    out['raw_全文'] = raw
    out['txt_去CHK1_CRLF'] = ('\r\n'.join(lines[:chk_i]) + '\r\n').encode('gbk')
    out['txt_去CHK1_CRLF无尾'] = ('\r\n'.join(lines[:chk_i])).encode('gbk')
    out['txt_仅PNL2'] = ('\r\n'.join(l for l in lines if l.startswith('PNL2,')) + '\r\n').encode('gbk')
    out['txt_仅PTN'] = ('\r\n'.join(l for l in lines if l.startswith('PTN')) + '\r\n').encode('gbk')
    out['txt_仅BRD2'] = ('\r\n'.join(l for l in lines if l.startswith('BRD2,')) + '\r\n').encode('gbk')
    out['txt_仅INFO'] = ('\r\n'.join(l for l in lines if l.startswith('INFO')) + '\r\n').encode('gbk')
    out['txt_头'] = b'1,0\r\n'
    return out

ALGOS = {}
def register(name, fn):
    ALGOS[name] = fn

register('sum16', lambda d: sum(d) & 0xFFFF)
register('sum8', lambda d: sum(d) & 0xFF)
register('fletcher16', fletcher16)
register('adler_lo', lambda d: adler32(d) & 0xFFFF)
register('adler_hi', lambda d: (adler32(d) >> 16) & 0xFFFF)
for pname, poly, init, ri, ro, xo in [
    ('ccittF', 0x1021, 0xFFFF, False, False, 0),
    ('xmodem', 0x1021, 0x0000, False, False, 0),
    ('ccitt1D0F', 0x1021, 0x1D0F, False, False, 0),
    ('arc', 0x8005, 0x0000, True, True, 0),
    ('modbus', 0x8005, 0xFFFF, True, True, 0),
    ('dnp', 0x3D65, 0x0000, True, True, 0xFFFF),
    ('kermit', 0x8408, 0x0000, True, True, 0),
    ('mcrf4xx', 0x1021, 0xFFFF, True, True, 0),
]:
    register('crc16_' + pname, (lambda p, i, r1, r2, x: (lambda d: crc16(d, p, i, r1, r2, x)))(poly, init, ri, ro, xo))

def wordsum_le(d):
    n = len(d) // 2
    return sum(struct.unpack('<%dH' % n, d[:n * 2])) & 0xFFFF

def wordsum_be(d):
    n = len(d) // 2
    return sum(struct.unpack('>%dH' % n, d[:n * 2])) & 0xFFFF

register('wordsum_le', wordsum_le)
register('wordsum_be', wordsum_be)

results = {}
for key, path in FILES.items():
    raw = open(path, 'rb').read()
    text = raw.decode('gbk')
    sl = slices_for(raw, text)
    for sname, d in sl.items():
        for aname, fn in ALGOS.items():
            try:
                v = fn(d)
            except Exception:
                continue
            results.setdefault(sname + '|' + aname, {})[key] = v

hits = {k: v for k, v in results.items() if all(v.get(t) == TARGETS[t] for t in TARGETS)}
print('三样本全命中:', hits if hits else '—— 无')

# 降级：两样本命中（找规律线索）
partial = {k: v for k, v in results.items() if sum(1 for t in TARGETS if v.get(t) == TARGETS[t]) >= 2}
if partial:
    print('\n两样本命中:')
    for k, v in partial.items():
        print(' ', k, v)
