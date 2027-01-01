# -*- coding: utf-8 -*-
"""
AI 工具 · 常驻转换工作进程（M1-46）
解决：服务进程反复 spawn 短命 python 偶发退出码 5/ENOENT 的环境问题——
只 spawn 本进程一次，之后所有转换走 stdin/stdout JSON 行协议，模块只加载一次。

协议（每行一个 JSON 对象）：
  收: {"id": <请求序号>, "cmd": "convert", ...convert_core 所需字段}
  回: {"id": <对应序号>, "ok": bool, ...convert_core 返回字段 或 error}
启动: 第一行输出 {"ready": true/false, "error": ...}（依赖自检后）
"""
import json
import os
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def main():
    # 依赖自检 + 模块预热（import 转换工具，GUI 依赖已可选化不影响）
    try:
        import openpyxl   # noqa: F401
        import converter_v2   # noqa: F401
        import convert_quote   # noqa: F401
        import run_convert   # noqa: F401
        import merge_prod   # noqa: F401
        emit({'ready': True})
    except Exception as e:
        emit({'ready': False, 'error': '依赖自检失败: %r' % (e,)})
        return
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get('id')
            if req.get('cmd') == 'merge_prod':
                import merge_prod
                res = merge_prod.merge_core(req)
            else:
                import run_convert
                res = run_convert.convert_core(req)
        except Exception as e:
            traceback.print_exc(file=sys.stderr)
            res = {'ok': False, 'rows': 0, 'file_name': '', 'abs_path': '',
                   'stats': {}, 'verify_lines': [], 'error': str(e)}
        emit({'id': rid, **res})


if __name__ == '__main__':
    main()
