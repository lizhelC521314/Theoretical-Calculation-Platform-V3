# -*- coding: utf-8 -*-
"""probe_view.py - 只读诊断：ODB 位移场能否取到节点与坐标。

用法（不需要 CAE，几秒完成）:
    abq2023 python probe_view.py <odb路径>

输出：U 场 values 数量、单条记录含哪些属性、最大位移点与包围盒、实例节点表大小。
不修改任何文件。
"""
import os
import sys
import types

PROG = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROG)

# abaqus python 下没有 CAE 的 abaqus 模块，先塞桩再导入 abaqus_modal
class _NS(object):
    pass


abq = types.ModuleType('abaqus')
abq.session = _NS()
abq.mdb = None
sys.modules['abaqus'] = abq
consts = types.ModuleType('abaqusConstants')
for _n in ('PERSPECTIVE', 'ORTHOGRAPHIC', 'PNG', 'OFF', 'ON', 'UNDEFORMED',
           'CONTOURS_ON_DEF', 'FEATURE'):
    setattr(consts, _n, _n)
sys.modules['abaqusConstants'] = consts

import abaqus_modal as am
from odbAccess import openOdb


def _pick_odb(path):
    """参数可以是 odb 文件，也可以是其所在文件夹（自动选最新的 .odb）。"""
    if os.path.isdir(path):
        cands = [os.path.join(path, f) for f in os.listdir(path)
                 if f.lower().endswith('.odb')]
        if not cands:
            return None
        cands.sort(key=lambda p: os.path.getmtime(p))
        return cands[-1]
    return path


try:
    _text_type = unicode
except NameError:
    # Python 3（Abaqus 2026）没有 unicode 内置
    _text_type = str


def _to_text(p):
    if isinstance(p, _text_type):
        return p
    for enc in ('mbcs', 'utf-8', 'latin-1'):
        try:
            return p.decode(enc)
        except Exception:
            continue
    return p


def _is_ascii(upath):
    try:
        upath.encode('ascii')
        return True
    except Exception:
        return False


def _ascii_copy(path):
    """中文路径先复制成 ASCII 临时文件：Abaqus 2023 的 openOdb 打不开中文名。"""
    upath = _to_text(path)
    if _is_ascii(upath):
        return upath
    import ctypes
    from ctypes import wintypes
    dst = os.path.join(os.environ.get('TEMP') or u'C:\\', u'cae_ai_probe.odb')
    k = ctypes.windll.kernel32
    fn = k.CopyFileW
    fn.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.BOOL]
    fn.restype = wintypes.BOOL
    if not fn(upath, dst, False):
        raise IOError('copy odb to ascii path failed: %s -> %s' % (upath, dst))
    print('copied to ascii temp: %s' % dst)
    return dst


def main():
    if len(sys.argv) < 2:
        print('usage: abaqus python probe_view.py <odb path or folder>')
        return 2
    odb_path = _pick_odb(sys.argv[1])
    print('odb=%s' % (_to_text(odb_path) if odb_path else odb_path))
    if not odb_path or not os.path.exists(odb_path):
        print('odb not found: %s' % (sys.argv[1],))
        return 2
    odb_path = _ascii_copy(odb_path)
    try:
        odb = openOdb(str(odb_path), readOnly=True)
    except Exception as exc:
        print('[probe] readOnly open failed: %s' % exc)
        print('[probe] retry read-write (may clear stale write-in-progress flag)')
        odb = openOdb(str(odb_path))
    try:
        names = list(odb.steps.keys())
        print('steps=%s' % (names,))
        if not names:
            return 3
        step_name = names[0]
        step = odb.steps[step_name]
        frames = step.frames
        print('frames=%d' % len(frames))
        fr = len(frames) - 1
        u = frames[fr].fieldOutputs['U']
        vals = list(u.values)
        print('U values=%d' % len(vals))
        if vals:
            v0 = vals[0]
            print('sample: type=%s node=%s nodeLabel=%s inst=%s data=%s' % (
                type(v0).__name__,
                getattr(v0, 'node', None),
                getattr(v0, 'nodeLabel', None),
                getattr(getattr(v0, 'instance', None), 'name', None),
                getattr(v0, 'data', None)))
            n_node = 0
            n_label = 0
            for v in vals[:500]:
                if getattr(v, 'node', None) is not None:
                    n_node += 1
                if getattr(v, 'nodeLabel', None) is not None:
                    n_label += 1
            print('first 500: with node=%d, with nodeLabel=%d' % (n_node, n_label))
        info = am._max_disp_point(odb, step_name, fr)
        print('max disp info=%s' % (info,))
        try:
            insts = list(odb.rootAssembly.instances.keys())
            print('instances=%s' % (insts,))
            for nm in insts[:3]:
                nodes = getattr(odb.rootAssembly.instances[nm], 'nodes', None)
                print('  %s nodes=%s' % (nm, 'None' if nodes is None else len(nodes)))
        except Exception as exc:
            print('[WARN] read instances failed: %s' % exc)
    finally:
        odb.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
