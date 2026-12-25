# -*- coding: utf-8 -*-
"""reimage.py - 不重新求解，直接用已有 ODB 重新导出云图（验证视角逻辑用）。

用法:
    abq2023 cae noGUI=D:\auto_modal\abaqus2026_2023\reimage.py -- --work D:\CAE-AI-TEST

参数:
    --work  工作目录（INP/ODB 所在目录）
    --res   结果 JSON，默认 <work>\\abaqus_result.json；
            也可指向 D:\\temp\\CAE-AI_last_run\\abaqus_result.json（备份）

只更新图片和 abaqus_result.json 的 images 字段，不删除任何文件。
"""
import io
import json
import os
import sys

def _script_dir():
    """noGUI= 执行时没有 __file__，从 argv 的 noGUI= 路径兜底。"""
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        pass
    for a in sys.argv:
        p = a[6:] if a.lower().startswith('nogui=') else a
        if p.lower().endswith('.py') and os.path.isfile(p):
            return os.path.dirname(os.path.abspath(p))
    return os.getcwd()


PROG = _script_dir()
sys.path.insert(0, PROG)

import abaqus_modal as am  # noqa: E402


def _arg(argv, name, default=None):
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
    return default


def main():
    argv = sys.argv[1:]
    work = _arg(argv, '--work')
    if not work:
        print('[reimage] missing --work')
        return 2
    work_text = am._to_text(work)
    work_native = am.native_path(work_text)
    res_path = _arg(argv, '--res', os.path.join(work_text, u'abaqus_result.json'))
    res_path_text = am._to_text(res_path)
    if not os.path.exists(res_path_text):
        print('[reimage] result json not found: %s' % res_path_text)
        return 2
    with io.open(res_path_text, 'r', encoding='utf-8') as f:
        res = json.load(f)
    if not res.get('ok'):
        print('[reimage] result ok=false, refuse')
        return 3
    job_name = am._to_text(res.get('job_name') or u'MODAL')
    odb_text = os.path.join(work_text, job_name + u'.odb')
    if not os.path.exists(odb_text):
        print('[reimage] odb not found: %s' % odb_text)
        return 4
    sel = res.get('selected') or []
    if not sel:
        print('[reimage] no selected modes')
        return 5
    frames = [(int(m['mode']), int(m['frame_index'])) for m in sel]
    am.LOG_FILE = os.path.join(work_native, 'reimage_run.log')
    am.log('==== reimage build 2026-12-11c ====')
    am.log('odb=%s frames=%s' % (odb_text, frames))
    res['images'] = am.export_images(None, os.path.join(work_native, job_name + '.odb'),
                                     res.get('step_name'), frames,
                                     work_native, job_name)
    out_json = os.path.join(work_text, u'abaqus_result.json')
    with io.open(out_json, 'w', encoding='utf-8') as f:
        f.write(am._to_text(json.dumps(res, ensure_ascii=False, indent=1)))
    am.log('[reimage] images updated -> %s' % out_json)
    return 0


if __name__ == '__main__':
    rc = main()
    am._close_odbs()
    try:
        os._exit(rc)
    except Exception:
        sys.exit(rc)
