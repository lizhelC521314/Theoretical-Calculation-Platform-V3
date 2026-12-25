# -*- coding: utf-8 -*-
"""prepare_mesh.py - 「模型准备」：导入 INP + 单元升阶 + 网格质量检查。

在 Abaqus CAE 下运行（不求解、不出报告）：
    abaqus cae noGUI=prepare_mesh.py -- --job job.json

输出 work_dir/prepare_result.json，供界面展示质量指标与错误单元
（负体积/负雅可比、零体积、重复节点、重叠单元），并给出可直接从 INP 删除的单元标签。
无论成功失败都会写 prepare_result.json（失败时带 message），便于界面提示原因。
"""
from __future__ import print_function

import os
import re
import sys
import time
import traceback

def get_script_dir():
    """Abaqus cae noGUI= 执行时没有 __file__，需从 argv 或 cwd 兜底。"""
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        pass
    for a in sys.argv:
        path = a[6:] if a.lower().startswith('nogui=') else a
        if path.lower().endswith('.py') and os.path.isfile(path):
            return os.path.dirname(os.path.abspath(path))
    return os.getcwd()


SCRIPT_DIR = get_script_dir()
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import abaqus_modal as am  # noqa: E402

from abaqus import mdb  # noqa: E402


def _find_input(job, work_dir):
    """返回 (INP 的 unicode 路径, native 路径)；找不到返回 (None, None)。"""
    input_inp = job.get('input_inp') or u''
    cand_text = None
    if input_inp:
        c = os.path.abspath(input_inp.replace('\\', '/'))
        if os.path.exists(c):
            cand_text = c
        else:
            cand_dir = os.path.dirname(c)
            key = re.sub(r'\s+', '', os.path.splitext(os.path.basename(c))[0]).lower()
            if os.path.isdir(cand_dir):
                for fn in os.listdir(cand_dir):
                    fn = am._to_text(fn)
                    if not fn.lower().endswith('.inp'):
                        continue
                    if re.sub(r'\s+', '', os.path.splitext(fn)[0]).lower() == key:
                        cand_text = os.path.join(cand_dir, fn)
                        am.log(u'[WARN] job.input_inp 不存在，按文件名匹配到: %s' % fn)
                        break
    if cand_text is None:
        for name in ('model_c3d10.inp', 'model_c3d4.inp'):
            c = os.path.join(work_dir, name)
            if os.path.exists(c):
                cand_text = am._to_text(c)
                break
    if cand_text is None:
        return None, None
    return cand_text, am.native_path(cand_text)


def _run_prepare(job, work_dir_text, model_inp_text, model_inp, out_path, result):
    """导入 + 升阶 + 检查；任何异常都写回 prepare_result.json。"""
    try:
        import_path = model_inp
        if not am.is_ascii_path(model_inp_text):
            copied = am.ascii_work_copy(model_inp_text, work_dir_text,
                                        am._to_text(job.get('temp_dir') or u''))
            if copied:
                import_path = am.native_str(copied)
                am.log(u'[INFO] INP 路径含中文，已复制为 ASCII 路径导入: %s'
                       % am._to_text(import_path))

        model_name = 'PREP_MODEL'
        try:
            if model_name in mdb.models.keys():
                del mdb.models[model_name]
        except Exception:
            pass
        t0 = time.time()
        prev_cwd = os.getcwd()
        inp_dir = os.path.dirname(model_inp)
        try:
            if inp_dir and os.path.isdir(inp_dir):
                os.chdir(inp_dir)
            model = mdb.ModelFromInputFile(name=model_name,
                                           inputFileName=am.native_str(import_path))
        finally:
            try:
                os.chdir(prev_cwd)
            except Exception:
                pass
        am.log('import done (%.1fs)' % (time.time() - t0))
        am.convert_quadratic(model)

        stats = {'import_seconds': round(time.time() - t0, 1)}
        try:
            insts = am.as_list(model.rootAssembly.instances)
            stats['instances'] = len(insts)
            if insts:
                stats['nodes'] = len(insts[0].nodes)
                stats['elements'] = len(insts[0].elements)
        except Exception as exc:
            am.log('读取网格统计失败(忽略): %s' % exc)

        quality = am.check_mesh_quality(model, job.get('quality') or {}, collect=True)
        result.update({'ok': True, 'stage': 'ready', 'stats': stats, 'quality': quality})
        defects = quality.get('defects') or {}
        am.log('模型准备完成：单元 %s 个，错误单元 %d 个'
               % (stats.get('elements'), defects.get('total') or 0))
        am.dump_json(out_path, result)
        return 0
    except Exception:
        tb = traceback.format_exc()
        am.log('[ERROR] 模型准备异常:\n%s' % tb)
        lines = [l for l in tb.splitlines() if l.strip()]
        result['ok'] = False
        result['stage'] = 'error'
        result['message'] = u'准备失败：%s' % (lines[-1] if lines else u'未知错误')
        am.dump_json(out_path, result)
        return 1


def prepare(job_path):
    job = am.load_json(job_path)
    work_dir_text = os.path.abspath(job['work_dir'].replace('\\', '/'))
    if not os.path.exists(work_dir_text):
        os.makedirs(work_dir_text)
    am.LOG_FILE = os.path.join(am.native_path(work_dir_text), 'abaqus_modal_run.log')
    os.chdir(am.native_path(work_dir_text))
    am.log('==== prepare %s ====' % time.strftime('%Y-%m-%d %H:%M:%S'))
    am.log('Abaqus version: %s (python %s)' % (am.get_version(), sys.version.split()[0]))

    out_path = os.path.join(work_dir_text, 'prepare_result.json')
    result = {'ok': False, 'stage': 'prepare', 'input_inp': job.get('input_inp') or u'',
              'work_dir': work_dir_text}

    model_inp_text, model_inp = _find_input(job, work_dir_text)
    if model_inp is None:
        msg = u'找不到要准备的 INP: %s' % am._to_text(job.get('input_inp') or u'')
        am.log(msg)
        result['message'] = msg
        am.dump_json(out_path, result)
        return 4
    result['input_inp'] = am._to_text(model_inp_text)
    return _run_prepare(job, work_dir_text, model_inp_text, model_inp, out_path, result)


def main():
    argv = sys.argv[1:]
    job_path = am.get_arg(argv, '--job', os.path.join(SCRIPT_DIR, 'job.json'))
    if not os.path.exists(job_path):
        for cand in (os.path.join(SCRIPT_DIR, 'job.json'),
                     os.path.join(os.getcwd(), 'job.json')):
            if os.path.exists(cand):
                job_path = cand
                break
    if not os.path.exists(job_path):
        print('[ERROR] job.json not found')
        return 2
    try:
        rc = prepare(job_path)
    except Exception:
        am.log('[ERROR] prepare 异常:\n%s' % traceback.format_exc())
        rc = 1
    try:
        os._exit(rc)
    except Exception:
        return rc


if __name__ == '__main__':
    sys.exit(main())
