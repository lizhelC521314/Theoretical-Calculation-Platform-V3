# -*- coding: utf-8 -*-
"""probe_view_cae.py - 在 CAE 环境里诊断 ODB 的位移场与视图对准信息。

用法:
    abq2023 cae noGUI=D:\...\probe_view_cae.py -- --odb D:\CAE-AI-TEST

和 abaqus_modal 使用同一个 session.openOdb 打开方式，只读，不修改任何文件。
"""
from __future__ import print_function

import io
import os
import sys

_LOG = []


def _say(msg=u''):
    """CAE noGUI 会吞 stdout，这里同时写文件，最后落到 %TEMP%\\cae_ai_probe.txt。"""
    try:
        _LOG.append(u'%s' % (msg,))
    except Exception:
        pass
    try:
        sys.__stdout__.write(u'%s\n' % (msg,))
        sys.__stdout__.flush()
    except Exception:
        pass


print = _say

PROG = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROG)

import abaqus_modal as am  # noqa: E402
from abaqus import session  # noqa: E402


def _pick(path):
    if path and os.path.isdir(path):
        cands = [os.path.join(path, f) for f in os.listdir(path)
                 if f.lower().endswith('.odb') and not f.lower().startswith('probe')]
        if not cands:
            return None
        cands.sort(key=lambda p: os.path.getmtime(p))
        return cands[-1]
    return path


def main():
    argv = sys.argv[1:]
    target = am.get_arg(argv, '--odb', None)
    if not target:
        for a in reversed(argv):
            if os.path.isdir(a) or a.lower().endswith('.odb'):
                target = a
                break
    path = _pick(target)
    upath = am._to_text(path) if path else u''
    print('[probe] odb=%s' % upath)
    if not path or not os.path.exists(path):
        print('[probe] odb not found')
        return 2
    odb = session.openOdb(name=am.native_str(upath), readOnly=True)
    try:
        names = list(odb.steps.keys())
        print('[probe] steps=%s' % (names,))
        if not names:
            return 3
        step_name = names[0]
        step = odb.steps[step_name]
        print('[probe] frames=%d' % len(step.frames))
        fr = len(step.frames) - 1
        u = step.frames[fr].fieldOutputs['U']
        vals = list(u.values)
        print('[probe] U values=%d' % len(vals))
        if vals:
            v0 = vals[0]
            print('[probe] sample: type=%s node=%s nodeLabel=%s inst=%s data=%s' % (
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
            print('[probe] first 500: with node=%d, with nodeLabel=%d' % (n_node, n_label))
        info = am._max_disp_point(odb, step_name, fr)
        print('[probe] max disp info=%s' % (info,))
        try:
            insts = list(odb.rootAssembly.instances.keys())
            print('[probe] instances=%s' % (insts,))
            for nm in insts[:3]:
                nodes = getattr(odb.rootAssembly.instances[nm], 'nodes', None)
                print('[probe]   %s nodes=%s' % (nm, 'None' if nodes is None else len(nodes)))
        except Exception as exc:
            print('[probe] read instances failed: %s' % exc)
    finally:
        try:
            odb.close()
        except Exception:
            pass
    return 0


if __name__ == '__main__':
    rc = main()
    try:
        p = os.path.join(os.environ.get('TEMP') or u'C:\\', u'cae_ai_probe.txt')
        with io.open(p, 'w', encoding='utf-8') as f:
            f.write(u'\n'.join(_LOG))
        _say(u'[probe] report saved: %s' % p)
    except Exception:
        pass
    try:
        os._exit(rc)
    except Exception:
        sys.exit(rc)
