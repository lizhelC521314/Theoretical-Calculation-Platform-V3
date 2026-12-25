# -*- coding: utf-8 -*-
"""check_compat.py - 检查 Abaqus 2023(Py2.7) / 2026(Py3.10) 双版本兼容性。

用法: python check_compat.py [文件...]
     默认检查同目录的 abaqus_modal.py 与 extract_report.py。

检查项:
  1. 语法可编译（当前解释器）
  2. 不含 Py3 专有语法: f-string / 类型注解 / keyword-only 参数 / async / yield from
"""
from __future__ import print_function

import ast
import io
import os
import sys

TARGETS = ['abaqus_modal.py', 'extract_report.py']


def scan(path):
    """返回 [(行号, 问题描述), ...]。"""
    with io.open(path, 'r', encoding='utf-8') as f:
        src = f.read()
    try:
        tree = ast.parse(src, path)
    except SyntaxError as exc:
        return [(exc.lineno or 0, 'syntax error: %s' % exc.msg)]
    bad = []
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr):
            bad.append((node.lineno, 'f-string（Py2 不支持）'))
        elif isinstance(node, ast.AnnAssign):
            bad.append((node.lineno, '变量类型注解（Py2 不支持）'))
        elif isinstance(node, ast.YieldFrom):
            bad.append((node.lineno, 'yield from（Py2 不支持）'))
        elif node.__class__.__name__ == 'AsyncFunctionDef':
            bad.append((node.lineno, 'async def（Py2 不支持）'))
        elif isinstance(node, ast.arguments):
            if getattr(node, 'kwonlyargs', None):
                bad.append((node.lineno if hasattr(node, 'lineno') else 0,
                            'keyword-only 参数（Py2 不支持）'))
            for a in list(node.args) + list(getattr(node, 'kwonlyargs', [])):
                if getattr(a, 'annotation', None) is not None:
                    bad.append((getattr(a, 'lineno', 0), '参数类型注解（Py2 不支持）'))
        elif isinstance(node, ast.FunctionDef):
            if getattr(node, 'returns', None) is not None:
                bad.append((node.lineno, '返回类型注解（Py2 不支持）'))
    return bad


def main(argv):
    base = os.path.dirname(os.path.abspath(__file__))
    files = argv[1:] or [os.path.join(base, t) for t in TARGETS]
    rc = 0
    for p in files:
        if not os.path.exists(p):
            print('[SKIP] %s 不存在' % p)
            continue
        bad = scan(p)
        if bad:
            rc = 1
            print('[FAIL] %s' % os.path.basename(p))
            for line, msg in bad[:20]:
                print('   L%-5d %s' % (line, msg))
        else:
            print('[OK] %s 双版本语法检查通过' % os.path.basename(p))
    return rc


if __name__ == '__main__':
    sys.exit(main(sys.argv))
