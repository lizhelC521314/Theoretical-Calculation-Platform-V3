# -*- coding: utf-8 -*-
"""abaqus_modal.py - 在 Abaqus/CAE 中导入升阶网格、建自由模态步、求解并导出结果。

运行:
    abaqus cae noGUI=abaqus_modal.py -- --job job.json

兼容 Abaqus 2023(Python 2.7) 与 2026(Python 3.10)。
"""
from __future__ import print_function

import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time

from abaqus import session
try:
    from abaqus import mdb
except Exception:  # Abaqus/Viewer 环境没有 mdb，仅做 ODB 后处理时不需要
    mdb = None
from abaqusConstants import *
try:
    import abaqusConstants  # noqa: 显式绑定模块名，供 getattr 安全查询常量
except Exception:
    pass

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


LOG_FILE = None


def log(msg):
    # 先统一转成 unicode，避免 Python 2.7 下中文常量与 unicode 路径混拼报 ascii 解码错误
    line = u'[abaqus_modal] %s' % _to_text(msg)
    # 先写文件：控制台进入"标记/选择"模式时会阻塞 print，不能因此丢掉日志
    if LOG_FILE:
        try:
            with io.open(LOG_FILE, 'a', encoding='utf-8') as f:
                f.write(_to_text(line) + u'\n')
        except Exception:
            pass
    try:
        out = line
        if sys.version_info[0] < 3:
            out = line.encode('mbcs', 'replace')
        print(out)
        sys.stdout.flush()
    except Exception:
        pass


def get_arg(argv, name, default=None):
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
    return default


def load_json(path):
    with io.open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


try:
    _text_type = unicode  # Python 2.7 (Abaqus 2023)
except NameError:
    _text_type = str       # Python 3.10 (Abaqus 2026)


def _to_text(obj):
    """把 py2 的 str(bytes) 统一转成 unicode，避免 json.dumps 内部 ascii 解码。"""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            out[_to_text(k)] = _to_text(v)
        return out
    if isinstance(obj, (list, tuple)):
        return [_to_text(v) for v in obj]
    if isinstance(obj, _text_type):
        return obj
    if isinstance(obj, bytes):
        for enc in ('utf-8', 'mbcs'):
            try:
                return obj.decode(enc)
            except Exception:
                pass
        return obj.decode('utf-8', 'replace')
    return obj


def dump_json(path, obj):
    text = json.dumps(_to_text(obj), ensure_ascii=False, indent=2)
    with io.open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def same_inp(a, b):
    """校验两个 INP 是否同一文件：文件名一致；都能取到文件大小时大小也必须一致。

    用于「仅重出报告/只导出云图」时防止把别的项目的结果混进来。
    """
    if not a or not b:
        return True
    try:
        pa = (u'%s' % a).replace('\\', '/')
        pb = (u'%s' % b).replace('\\', '/')
    except Exception:
        return True
    if os.path.basename(pa).lower() != os.path.basename(pb).lower():
        return False
    try:
        if os.path.exists(pa) and os.path.exists(pb):
            return os.path.getsize(pa) == os.path.getsize(pb)
    except Exception:
        pass
    return True


def as_list(repo):
    try:
        return list(repo.values())
    except Exception:
        return [repo[k] for k in repo.keys()]


def job_name_from_inp(path):
    """作业名取 INP 文件名（去扩展名），非法字符替换为下划线。"""
    stem = os.path.splitext(os.path.basename(path))[0]
    safe = re.sub(r'[^0-9A-Za-z_-]', '_', stem)
    if not safe:
        safe = 'MODAL'
    if not safe[0].isalpha():
        safe = 'JOB_' + safe
    return safe[:60]


def native_str(value):
    """Abaqus 2023 的 API 只接受 str(bytes)，把 JSON 的 unicode 转成本地编码。"""
    if sys.version_info[0] >= 3:
        return value if isinstance(value, str) else str(value)
    if isinstance(value, _text_type):
        try:
            return value.encode('mbcs')
        except Exception:
            return value.encode('utf-8', 'replace')
    return value


def short_path_ascii(text):
    """取 Windows 8.3 短路径：把含中文的路径变成纯 ASCII，规避 Py2 编码问题。"""
    if sys.version_info[0] >= 3:
        return None
    try:
        import ctypes
        from ctypes import wintypes
        func = ctypes.windll.kernel32.GetShortPathNameW
        func.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD]
        func.restype = wintypes.DWORD
        need = func(text, None, 0)
        if not need:
            return None
        buf = ctypes.create_unicode_buffer(need)
        if not func(text, buf, need):
            return None
        return buf.value.encode('ascii')  # 非 ASCII 时抛异常，由上层回退
    except Exception:
        return None


def native_path(path):
    """转成 Abaqus API 可用的本机路径：优先纯 ASCII 短路径，其次 mbcs/utf-8。"""
    text = path if isinstance(path, _text_type) else _to_text(path)
    short = short_path_ascii(text)
    if short:
        return short
    return native_str(text)


def is_ascii_path(path):
    try:
        _to_text(path).encode('ascii')
        return True
    except Exception:
        return False


def copy_unicode(src, dst):
    """用 Win32 宽字符 API 复制文件：Py2 的 open/shutil 依赖 ACP 编码，中文路径会失败。"""
    if sys.version_info[0] >= 3:
        shutil.copyfile(src, dst)
        return
    try:
        import ctypes
        from ctypes import wintypes
        func = ctypes.windll.kernel32.CopyFileW
        func.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.BOOL]
        func.restype = wintypes.BOOL
        if not func(_to_text(src), _to_text(dst), False):
            raise IOError('CopyFileW failed')
        return
    except Exception:
        pass
    shutil.copyfile(src, dst)


def ascii_work_copy(src, work_dir, temp_dir=u'', name='_cae_ai_input.inp'):
    """把 INP 复制到纯 ASCII 路径：优先操作者指定的临时目录，其次工作目录，
    都含中文时退到系统盘 CAE-AI_tmp。"""
    dirs = []
    if temp_dir:
        dirs.append(temp_dir)
    dirs.append(work_dir)
    dirs.append(os.path.join((os.environ.get('SystemDrive') or 'C:') + os.sep,
                             'CAE-AI_tmp'))
    for d in dirs:
        if not d or not is_ascii_path(d):
            continue
        if not os.path.isdir(d):
            try:
                os.makedirs(d)
            except Exception:
                pass
        dst = os.path.join(d, name)
        try:
            copy_unicode(src, dst)
            return dst
        except Exception:
            continue
    return None


def get_version():
    for getter in (lambda: session.version, lambda: __import__('abaqus').version):
        try:
            v = getter()
            if v:
                return str(v)
        except Exception:
            pass
    return 'unknown'


def adjust_constraints(model, analysis_type):
    """自由模态删除 INP 里的位移边界；约束模态沿用 INP 自带约束。"""
    names = []
    try:
        names = list(model.boundaryConditions.keys())
    except Exception:
        pass
    if analysis_type == 'constrained':
        if names:
            log('约束模态：沿用 INP 自带边界条件 %s' % names)
        else:
            log('[WARN] 约束模态：INP 中没有 *BOUNDARY，计算结果与自由模态相同')
        return
    removed = 0
    for name in names:
        try:
            del model.boundaryConditions[name]
            removed += 1
        except Exception as exc:
            log('[WARN] 删除边界条件 %s 失败: %s' % (name, exc))
    if removed:
        log('自由模态：已删除 %d 个边界条件' % removed)


def setup_step(model, name, num_eigen, modal):
    name = native_str(name)
    if name in model.steps.keys():
        del model.steps[name]
    solver = str(modal.get('eigensolver') or modal.get('eigen_solver') or 'LANCZOS').upper()
    eigensolver = SUBSPACE if solver == 'SUBSPACE' else LANCZOS
    base = dict(name=name, previous='Initial',
                numEigen=int(num_eigen),
                eigensolver=eigensolver,
                normalization=MASS,
                acousticCoupling=AC_ON)
    # minEigen=0 会被写成 "12, 0.," 显式最小特征值，Lanczos 会因此走奇异路径并段错误；
    # 未明确要求下限时不传该参数，保持与 CAE 默认一致
    min_eig = float(modal.get('min_eigen') or 0.0)
    if min_eig > 0:
        base['minEigen'] = min_eig
    created = False
    # sim=ON 对应 CAE 里"Use SIM-based linear dynamics procedures"，旧版本不支持该参数
    for extra in ({'sim': ON}, {}):
        kw = dict(base)
        kw.update(extra)
        try:
            model.FrequencyStep(**kw)
            created = True
            break
        except Exception as exc:
            log('[WARN] FrequencyStep 参数不被支持(%s)，降级重试' % exc)
    if not created:
        model.FrequencyStep(**base)
    try:
        model.FieldOutputRequest(name='F-Output-1', createStepName=name, variables=('U',))
    except Exception:
        pass
    return solver


# 单元升阶规则：四面体 C3D4/C3D10 -> C3D10M；六面体 C3D8/C3D8R/C3D20 -> C3D20R
UPGRADE_MAP = {
    'C3D4': 'C3D10M',
    'C3D10': 'C3D10M',
    'C3D8': 'C3D20R',
    'C3D8R': 'C3D20R',
    'C3D20': 'C3D20R',
}


def upgrade_target(etype):
    """返回目标二阶单元类型；返回空字符串表示按规则不转换（C3D10M/C3D20R 等）。"""
    return UPGRADE_MAP.get((etype or '').upper(), '')


def convert_quadratic(model):
    """按单元类型升阶：C3D4/C3D10 -> C3D10M；C3D8/C3D8R/C3D20 -> C3D20R；
    已是 C3D10M / C3D20R 的部件不转换，其它类型保持原样。"""
    codes = {'C3D10M': C3D10M, 'C3D20R': C3D20R}
    ets = {}
    total = 0
    for pname in model.parts.keys():
        part = model.parts[pname]
        try:
            if not part.elements:
                continue
            etype = str(part.elements[0].type).upper()
        except Exception:
            continue
        target = upgrade_target(etype)
        if not target:
            log('部件 %s 为 %s，按规则不做转换' % (pname, etype))
            continue
        if target not in ets:
            try:
                import mesh
                ets[target] = mesh.ElemType(elemCode=codes[target], elemLibrary=STANDARD)
            except Exception as exc:
                log('[WARN] 无法构造 %s 单元类型: %s' % (target, exc))
                return
        try:
            part.setElementType(regions=(part.elements,), elemTypes=(ets[target],))
            total += len(part.elements)
            log('部件 %s: %s -> %s (%d 个单元)' % (pname, etype, target, len(part.elements)))
        except Exception as exc:
            log('[WARN] 部件 %s 单元类型转换失败: %s' % (pname, exc))
    log('单元升阶完成，共 %d 个单元' % total)


# 升阶后网格质量统计：取首阶角点的棱长比（max/min），只提示不阻断求解
TET_EDGES = ((0, 1), (1, 2), (2, 0), (0, 3), (1, 3), (2, 3))
HEX_EDGES = ((0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (5, 6), (6, 7), (7, 4),
             (0, 4), (1, 5), (2, 6), (3, 7))

# 网格质量判定阈值（收紧值；只提示不阻断求解，不写入报告）
QUALITY_CRITERIA = {
    'tet': {'aspect_good': 3.0, 'aspect_ok': 5.0,
            'jac_good': 0.6, 'jac_ok': 0.5,
            'skew_good': 0.5, 'skew_ok': 0.7,
            'angle_ok': (20.0, 150.0)},
    'hex': {'aspect_good': 3.0, 'aspect_ok': 4.0,
            'jac_good': 0.6, 'jac_ok': 0.5,
            'skew_good': 0.5, 'skew_ok': 0.6,
            'angle_ok': (45.0, 135.0),
            'warp_good': 5.0, 'warp_ok': 10.0},
}

# 六面体角点相邻棱（角点 -> 三个相邻角点）与 6 个面
HEX_CORNERS = ((0, 1, 3, 4), (1, 0, 2, 5), (2, 1, 3, 6), (3, 0, 2, 7),
               (4, 0, 5, 7), (5, 1, 4, 6), (6, 2, 5, 7), (7, 3, 4, 6))
HEX_FACES = ((0, 1, 2, 3), (4, 7, 6, 5), (0, 1, 5, 4),
             (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))


def _shape_info(etype):
    """返回 ('tet'/'hex', 角点数)；其它单元返回 ('', 0)。"""
    t = (etype or '').upper()
    if t.startswith('C3D4') or t.startswith('C3D10'):
        return 'tet', 4
    if t.startswith('C3D8') or t.startswith('C3D20'):
        return 'hex', 8
    return '', 0


def _metrics_numpy(coords, conn, shape):
    """批量计算纵横比 / 缩放雅可比 / 歪斜度 / 内角（六面体另算翘曲角）。"""
    import numpy as np
    P = np.asarray(coords, dtype=float)
    C = np.asarray(conn)
    ncorner = 4 if shape == 'tet' else 8
    if C.ndim != 2 or C.shape[1] < ncorner:
        return None
    idx = C[:, :ncorner].astype(int)
    if idx.size and (idx.min() < 0 or idx.max() >= P.shape[0]):
        return None
    Q = P[idx]
    eps = 1e-30

    def norm(v):
        return np.sqrt((v * v).sum(axis=1))

    # 纵横比：角点棱长 max/min
    emin = emax = None
    for a, b in (TET_EDGES if shape == 'tet' else HEX_EDGES):
        L = norm(Q[:, a] - Q[:, b])
        emin = L.copy() if emin is None else np.minimum(emin, L)
        emax = L.copy() if emax is None else np.maximum(emax, L)
    aspect = emax / np.maximum(emin, eps)

    if shape == 'tet':
        # 缩放雅可比：4 个顶点取最小
        sj = None
        for a, b, c, d in ((0, 1, 2, 3), (1, 0, 2, 3), (2, 0, 1, 3), (3, 0, 1, 2)):
            p = Q[:, a]
            v1, v2, v3 = Q[:, b] - p, Q[:, c] - p, Q[:, d] - p
            det_s = (np.cross(v1, v2) * v3).sum(axis=1)
            s = np.abs(det_s) / np.maximum(norm(v1) * norm(v2) * norm(v3), eps)
            sj = s if sj is None else np.minimum(sj, s)
        sj = np.clip(sj, 0.0, 1.0)
        # 带符号体积：顶点 0 处的行列式（负值 = 单元反转/负体积）
        p0 = Q[:, 0]
        signed = (np.cross(Q[:, 1] - p0, Q[:, 2] - p0) * (Q[:, 3] - p0)).sum(axis=1)
        # 二面角：4 个面法向两两求交（法向统一翻转不影响夹角）
        faces = ((1, 2, 3, 0), (0, 2, 3, 1), (0, 1, 3, 2), (0, 1, 2, 3))
        nm = []
        for a, b, c, o in faces:
            nrm = np.cross(Q[:, b] - Q[:, a], Q[:, c] - Q[:, a])
            f = np.sign((nrm * (Q[:, o] - Q[:, a])).sum(axis=1))
            f[f == 0] = 1.0
            nrm = nrm * f[:, None]
            nm.append(nrm / np.maximum(norm(nrm), eps)[:, None])
        angs = []
        for f, g in ((2, 3), (1, 3), (1, 2), (0, 3), (0, 2), (0, 1)):
            dot = np.clip((nm[f] * nm[g]).sum(axis=1), -1.0, 1.0)
            angs.append(180.0 - np.degrees(np.arccos(dot)))
        A = np.vstack(angs)
        warp = None
    else:
        # 六面体缩放雅可比：8 个角点取最小
        sj = None
        for k, a, b, c in HEX_CORNERS:
            p = Q[:, k]
            v1, v2, v3 = Q[:, a] - p, Q[:, b] - p, Q[:, c] - p
            det_s = (np.cross(v1, v2) * v3).sum(axis=1)
            s = np.abs(det_s) / np.maximum(norm(v1) * norm(v2) * norm(v3), eps)
            sj = s if sj is None else np.minimum(sj, s)
        sj = np.clip(sj, 0.0, 1.0)
        # 带符号体积：角点 0 处到 1/3/4 的棱（负值 = 单元反转/负体积）
        p0 = Q[:, 0]
        signed = (np.cross(Q[:, 1] - p0, Q[:, 3] - p0) * (Q[:, 4] - p0)).sum(axis=1)
        # 面内角（45~135°）与面翘曲角（三角形两半法向夹角）
        angs = []
        warps = []
        for a, b, c, d in HEX_FACES:
            for i, j, k in ((b, c, a), (c, d, b), (d, a, c), (a, b, d)):
                u = Q[:, j] - Q[:, i]
                v = Q[:, k] - Q[:, i]
                dot = np.clip((u * v).sum(axis=1)
                              / np.maximum(norm(u) * norm(v), eps), -1.0, 1.0)
                angs.append(np.degrees(np.arccos(dot)))
            n1 = np.cross(Q[:, b] - Q[:, a], Q[:, c] - Q[:, a])
            n2 = np.cross(Q[:, c] - Q[:, a], Q[:, d] - Q[:, a])
            dot = np.clip((n1 * n2).sum(axis=1)
                          / np.maximum(norm(n1) * norm(n2), eps), -1.0, 1.0)
            warps.append(np.degrees(np.arccos(dot)))
        A = np.vstack(angs)
        warp = np.vstack(warps).max(axis=0)
    # 缺陷判定：重复节点（单元内重复引用）、重复/重叠单元（角点集相同）、零体积
    ne = Q.shape[0]
    S = np.sort(idx, axis=1)
    dup_node = (np.diff(S, axis=1) == 0).any(axis=1)
    dup_elem = np.zeros(ne, dtype=bool)
    if ne > 1:
        # 不用 tuple(generator)：CAE 内核不接受生成器
        keys = []
        for k in range(S.shape[1] - 1, -1, -1):
            keys.append(S[:, k])
        order = np.lexsort(keys)
        Ss = S[order]
        same = (Ss[1:] == Ss[:-1]).all(axis=1)
        flags = np.zeros(ne, dtype=bool)
        flags[1:] = same
        dup_elem[order] = flags
    zero_vol = np.abs(signed) <= 1e-10 * np.maximum(emax ** 3, 1e-12)
    return {'elements': int(Q.shape[0]), 'aspect': aspect,
            'jac': sj, 'skew': np.clip(1.0 - sj, 0.0, 1.0),
            'ang_min': A.min(axis=0), 'ang_max': A.max(axis=0),
            'warp': warp, 'signed': signed,
            'zero_vol': zero_vol, 'dup_node': dup_node, 'dup_elem': dup_elem}


def _quality_python(part, ncorner, edges):
    """没有 numpy 时逐单元计算；失败返回 None。"""
    ratios = []
    emin_all = None
    nodes = part.nodes
    for el in part.elements:
        try:
            row = el.connectivity
            pts = [nodes[int(k)].coordinates for k in row[:ncorner]]
        except Exception:
            continue
        el_min = el_max = None
        for a, b in edges:
            dx = pts[a][0] - pts[b][0]
            dy = pts[a][1] - pts[b][1]
            dz = pts[a][2] - pts[b][2]
            L = math.sqrt(dx * dx + dy * dy + dz * dz)
            el_min = L if el_min is None else min(el_min, L)
            el_max = L if el_max is None else max(el_max, L)
        if el_min is None or el_min <= 0:
            continue
        ratios.append(el_max / el_min)
        emin_all = el_min if emin_all is None else min(emin_all, el_min)
    if not ratios:
        return None
    return ratios, (emin_all or 0.0), len(ratios)


def _grade(m, crit):
    """返回 (超限单元数, 优秀单元数)；没有详细指标时只按纵横比判定。"""
    jac = m.get('jac')
    if jac is None:
        ratios = m['aspect']
        # 不用 sum(generator)：CAE 内核的 sum 不接受生成器
        nbad = len([r for r in ratios if r > crit['aspect_ok'] + 1e-9])
        ngood = len([r for r in ratios if r <= crit['aspect_good'] + 1e-9])
        return nbad, ngood
    lo, hi = crit['angle_ok']
    ok = (m['aspect'] <= crit['aspect_ok']) & (jac >= crit['jac_ok'])
    good = (m['aspect'] <= crit['aspect_good']) & (jac >= crit['jac_good'])
    ok = ok & (m['skew'] <= crit['skew_ok'])
    good = good & (m['skew'] <= crit['skew_good'])
    ok = ok & (m['ang_min'] >= lo) & (m['ang_max'] <= hi)
    good = good & (m['ang_min'] >= lo) & (m['ang_max'] <= hi)
    if m.get('warp') is not None:
        ok = ok & (m['warp'] <= crit['warp_ok'])
        good = good & (m['warp'] <= crit['warp_good'])
    return int((~ok).sum()), int(good.sum())


def check_mesh_quality(model, qcfg=None, collect=False):
    """升阶后按收紧阈值检查网格质量：只提示不阻断，也不写入报告。
    collect=True 时额外返回错误单元（负体积/负雅可比、零体积、重复节点、重叠单元）标签。"""
    parts_out = []
    all_defects = []
    n_bad_total = 0
    n_good_total = 0
    n_ele_total = 0
    for pname in model.parts.keys():
        part = model.parts[pname]
        try:
            if not part.elements:
                continue
            etype = str(part.elements[0].type).upper()
        except Exception:
            continue
        shape, ncorner = _shape_info(etype)
        if not shape:
            log('[INFO] 网格质量：部件 %s 单元 %s 不在统计范围' % (pname, etype))
            continue
        m = None
        try:
            coords = part.nodes.getCoordinates()
            conn = part.elements.getConnectivity()
            m = _metrics_numpy(coords, conn, shape)
        except Exception:
            m = None
        if m is None:
            got = _quality_python(part, ncorner, TET_EDGES if shape == 'tet' else HEX_EDGES)
            if got is None:
                log('[WARN] 网格质量：部件 %s 无法统计（网格数据读取失败）' % pname)
                continue
            ratios, _, ne = got
            m = {'elements': int(ne), 'aspect': ratios, 'jac': None, 'skew': None,
                 'ang_min': None, 'ang_max': None, 'warp': None}
            log('[WARN] 网格质量：numpy 不可用，部件 %s 仅统计纵横比' % pname)
        crit = QUALITY_CRITERIA[shape]
        asp = m['aspect']
        a_max = float(max(asp))
        a_mean = float(sum(asp)) / float(len(asp))
        j_min = float(m['jac'].min()) if m['jac'] is not None else None
        s_max = float(m['skew'].max()) if m['skew'] is not None else None
        ang_lo = float(m['ang_min'].min()) if m['ang_min'] is not None else None
        ang_hi = float(m['ang_max'].max()) if m['ang_max'] is not None else None
        warp_max = float(m['warp'].max()) if m['warp'] is not None else None
        nbad, ngood = _grade(m, crit)
        # 错误单元定位（负体积/负雅可比、零体积、重复节点、重叠单元）
        part_defects = []
        if collect and m.get('signed') is not None:
            try:
                import numpy as np
                bad = ((m['signed'] < 0) | m['zero_vol'] | m['dup_node'] | m['dup_elem'])
                for i in np.nonzero(bad)[0].tolist():
                    types = []
                    if m['signed'][int(i)] < 0:
                        types.append('negative_jacobian')
                    if m['zero_vol'][int(i)]:
                        types.append('zero_volume')
                    if m['dup_node'][int(i)]:
                        types.append('duplicate_node')
                    if m['dup_elem'][int(i)]:
                        types.append('duplicate_element')
                    try:
                        lab = int(part.elements[int(i)].label)
                    except Exception:
                        lab = -1
                    if lab > 0:
                        part_defects.append({'part': pname, 'label': lab, 'types': types})
            except Exception as exc:
                log('[WARN] 错误单元定位失败: %s' % exc)
        all_defects.extend(part_defects)
        bits = ['纵横比 max %.2f（优秀<%.0f 合格<%.0f）'
                % (a_max, crit['aspect_good'], crit['aspect_ok'])]
        if j_min is not None:
            bits.append('Jacobian min %.2f（优秀>%.1f 合格>%.1f）'
                        % (j_min, crit['jac_good'], crit['jac_ok']))
            bits.append('歪斜度 max %.2f（优秀<%.1f 合格<%.1f）'
                        % (s_max, crit['skew_good'], crit['skew_ok']))
            bits.append('内角 %.1f°~%.1f°（合格 %.0f~%.0f°）'
                        % (ang_lo, ang_hi, crit['angle_ok'][0], crit['angle_ok'][1]))
        if warp_max is not None:
            bits.append('翘曲 max %.1f°（优秀<%.0f 合格<%.0f）'
                        % (warp_max, crit['warp_good'], crit['warp_ok']))
        log('网格质量：部件 %s %s %d 单元，%s'
            % (pname, etype, int(len(asp)), '，'.join(bits)))
        log('  判定：合格 %d 个，优秀 %d 个，超限 %d 个（只提示，继续求解）'
            % (int(len(asp)) - nbad, ngood, nbad))
        parts_out.append({'part': pname, 'element_type': etype, 'shape': shape,
                          'elements': int(len(asp)),
                          'aspect_max': round(a_max, 2), 'aspect_mean': round(a_mean, 2),
                          'jac_min': (round(j_min, 2) if j_min is not None else None),
                          'skew_max': (round(s_max, 2) if s_max is not None else None),
                          'angle_min': (round(ang_lo, 1) if ang_lo is not None else None),
                          'angle_max': (round(ang_hi, 1) if ang_hi is not None else None),
                          'warp_max': (round(warp_max, 1) if warp_max is not None else None),
                          'over_limit': nbad, 'excellent': ngood,
                          'defect_count': len(part_defects)})
        n_bad_total += nbad
        n_good_total += ngood
        n_ele_total += int(len(asp))
    out = {'checked': bool(parts_out), 'elements': n_ele_total,
           'over_limit': n_bad_total, 'excellent': n_good_total,
           'criteria': QUALITY_CRITERIA, 'parts': parts_out,
           'defects': {'total': len(all_defects), 'items': all_defects}}
    if n_bad_total:
        log('[WARN] 网格质量：%d 个单元超出合格线（建议局部细化，继续求解）' % n_bad_total)
    elif parts_out:
        log('[OK] 网格质量：全部单元在合格线内（优秀 %d / %d）'
            % (n_good_total, n_ele_total))
    return out


def total_memory_mb():
    """取物理内存总量(MB)；取不到返回 0。"""
    try:
        import ctypes

        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [('dwLength', ctypes.c_ulong),
                        ('dwMemoryLoad', ctypes.c_ulong),
                        ('ullTotalPhys', ctypes.c_ulonglong),
                        ('ullAvailPhys', ctypes.c_ulonglong),
                        ('ullTotalPageFile', ctypes.c_ulonglong),
                        ('ullAvailPageFile', ctypes.c_ulonglong),
                        ('ullTotalVirtual', ctypes.c_ulonglong),
                        ('ullAvailVirtual', ctypes.c_ulonglong),
                        ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]

        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return 0
        return int(st.ullTotalPhys // (1024 * 1024))
    except Exception:
        return 0


def job_memory_mb(job_cfg):
    """mdb.Job 的 memory 只接受整数(MB)，把 memory_percent 折算成 MB。
    两者都没配置时返回 0，表示用 Abaqus 默认值。"""
    explicit = job_cfg.get('memory_mb')
    if explicit:
        return int(explicit)
    if job_cfg.get('memory_percent') is None:
        return 0
    total = total_memory_mb()
    pct = float(job_cfg.get('memory_percent'))
    if total:
        return int(total * pct / 100.0)
    return 8000


def find_abaqus():
    """定位 abaqus 命令：环境变量 -> PATH -> SIMULIA 常见安装路径。"""
    for key in ('ABAQUS_BAT_PATH', 'ABAQUS_COMMAND'):
        p = os.environ.get(key)
        if p and os.path.exists(p):
            return p
    names = ('abaqus.bat', 'abaqus.cmd', 'abaqus')
    dirs = [d for d in (os.environ.get('PATH') or '').split(os.pathsep) if d]
    for root in (os.environ.get('SIMULIA'), r'D:\SIMULIA', r'C:\SIMULIA'):
        if not root:
            continue
        dirs.append(os.path.join(root, 'Commands'))
        dirs.append(os.path.join(root, 'Abaqus', 'Commands'))
    for d in dirs:
        for n in names:
            p = os.path.join(d, n)
            if os.path.exists(p):
                return p
    return None


def _parse_cpu_cap(text):
    """从 Abaqus 输出里解析许可证允许的最大 CPU 数：
    'The number of cpus (32) exceeds the number of cpus available (8).' -> 8。
    解析不到返回 None。"""
    if not text:
        return None
    m = re.search(r'exceeds the number of cpus available\s*\(\s*(\d+)\s*\)', text)
    if not m:
        return None
    try:
        return int(m.group(1))
    except Exception:
        return None


def run_job_external(job_cfg, job_name, work_dir, mem_mb):
    """用 abaqus 命令行提交求解（控制台可实时看到求解器输出），返回退出码。"""
    cmd = find_abaqus()
    if not cmd:
        return None
    args = [cmd,
            'job=' + job_name,
            'input=' + job_name + '.inp',
            'interactive',
            'ask_delete=OFF',
            'cpus=%d' % int(job_cfg.get('cpus', 4))]
    if mem_mb > 0:
        args.append('memory=%d' % mem_mb)
    # Abaqus/Standard 不接受 domains 选项（域级并行仅 Explicit 支持），默认只用多线程
    if job_cfg.get('use_domains'):
        args.append('domains=%d' % int(job_cfg.get('num_domains', 1)))
    if job_cfg.get('mp_mode'):
        args.append('mp_mode=' + str(job_cfg['mp_mode']).upper())
    log('external: %s' % ' '.join(args))
    # 子进程输出同时落到 .out 文件，便于定位 abaqus 命令本身的报错
    out_path = os.path.join(work_dir, job_name + '.out')
    fout = None
    try:
        fout = io.open(out_path, 'wb')
    except Exception:
        pass
    try:
        rc = subprocess.call(args, cwd=work_dir, stdout=fout,
                             stderr=subprocess.STDOUT)
    finally:
        if fout is not None:
            try:
                fout.close()
            except Exception:
                pass
    log('external finished rc=%d' % rc)
    txt = read_text(out_path)
    if txt:
        lines = txt.splitlines()[-20:]
        log('abaqus command output tail (%s):\n%s' % (_to_text(out_path),
                                                       u'\n'.join(lines)))
    return rc


def patch_frequency_sim(inp_path):
    """CAE 2023 的 *Frequency 默认带 sim 标记（SIM-based 线性动力学），
    但该版本 Python API 不接受 sim 参数，这里在导出的 inp 上补回。"""
    enc, raw = read_bytes(inp_path)
    if raw is None or not raw:
        return
    try:
        txt = raw.decode(enc)
    except Exception:
        return
    if not txt or '*frequency' not in txt.lower():
        return
    lines = txt.splitlines(True)
    changed = 0
    for i, ln in enumerate(lines):
        low = ln.strip().lower()
        if not low.startswith('*frequency'):
            continue
        opts = [o.strip() for o in low.split(',')[1:]]
        if 'sim' in opts:
            continue
        eol = '\r\n' if ln.endswith('\r\n') else '\n'
        lines[i] = ln.rstrip('\r\n') + ', sim' + eol
        changed += 1
    if not changed:
        return
    try:
        with open(inp_path, 'wb') as f:
            f.write((''.join(lines)).encode(enc))
        log('*Frequency 追加 sim 标记 %d 处' % changed)
    except Exception as exc:
        log('[WARN] 补写 sim 标记失败: %s' % exc)


def submit(job_cfg, model_name, job_name, work_dir):
    job_name = native_str(job_name)
    model_name = native_str(model_name)
    for j in (job_name,):
        if j in mdb.jobs.keys():
            del mdb.jobs[j]
    mem_mb = job_memory_mb(job_cfg)
    log('job %s memory=%d MB cpus=%d' % (
        job_name, mem_mb, int(job_cfg.get('cpus', 4))))
    # 清掉上一次同名作业的残留文件，避免把旧 odb/log 误当成本次结果
    for ext in ('odb', 'dat', 'lck', 'sta', 'msg', 'sim', 'prt', 'com', 'ipm',
                'mdl', 'stt', 'log', 'env', 'out'):
        stale = os.path.join(work_dir, '%s.%s' % (job_name, ext))
        if os.path.exists(stale):
            try:
                os.remove(stale)
            except Exception:
                pass
    try:
        import glob
        for p in glob.glob(os.path.join(work_dir, job_name + '.*.exception')):
            try:
                os.remove(p)
            except Exception:
                pass
    except Exception:
        pass
    # mdb.Job 只用于导出 inp；并行参数在外部 abaqus 命令里指定
    job = mdb.Job(name=job_name, model=model_name, type=ANALYSIS,
                  numCpus=1, numDomains=1,
                  memory=mem_mb if mem_mb > 0 else 8000)
    job.writeInput(consistencyChecking=OFF)
    patch_frequency_sim(os.path.join(work_dir, job_name + '.inp'))
    t0 = time.time()
    log('submitting job %s ...' % job_name)
    cfg = dict(job_cfg)
    rc = run_job_external(cfg, job_name, work_dir, mem_mb)
    if rc is not None:
        # abaqus 命令在求解失败时也可能返回 0，需按输出文件内容判定
        odb_path = os.path.join(work_dir, job_name + '.odb')

        def _judge():
            fail = False
            cap_found = None
            for ext in ('out', 'msg', 'dat'):
                txt = read_text(os.path.join(work_dir, '%s.%s' % (job_name, ext)))
                if cap_found is None:
                    cap_found = _parse_cpu_cap(txt)
                if 'exited with an error' in txt or '***ERROR' in txt:
                    fail = True
            return fail, cap_found

        failed, cap = _judge()
        # 许可证 CPU 上限不足：自动降到 Abaqus 报告的可用核数，重试一次
        req_cpus = int(cfg.get('cpus', 4))
        if ((failed or not os.path.exists(odb_path))
                and cap is not None
                and cap > 0
                and cap < req_cpus):
            log('[WARN] 请求 %d 核超过 Abaqus 许可证可用 %d 核，自动降级到 %d 核重试'
                % (req_cpus, cap, cap))
            cfg['cpus'] = cap
            for ext in ('odb', 'dat', 'lck', 'sta', 'msg', 'sim', 'prt', 'com',
                        'ipm', 'mdl', 'stt', 'log', 'env', 'out'):
                stale = os.path.join(work_dir, '%s.%s' % (job_name, ext))
                if os.path.exists(stale):
                    try:
                        os.remove(stale)
                    except Exception:
                        pass
            rc = run_job_external(cfg, job_name, work_dir, mem_mb)
            failed, cap = _judge()
        if failed or not os.path.exists(odb_path):
            status = 'FAILED(rc=%d)' % rc
        else:
            status = 'COMPLETED'
        log('job %s status=%s (%.0fs)' % (job_name, status, time.time() - t0))
        if status != 'COMPLETED':
            log('analyze errors:\n%s' % analyze_errors(
                os.path.join(work_dir, job_name + '.dat')))
            mt = tail(os.path.join(work_dir, job_name + '.msg'), 20).strip()
            if mt and not mt.startswith(u'<读取失败'):
                log('msg tail:\n%s' % mt)
    else:
        log('[WARN] 未找到 abaqus 命令，回退到 job.submit()')
        job.submit(consistencyChecking=OFF)
        # noGUI 下 job.waitForCompletion() 会立即返回，改为自行轮询
        status = wait_job(job, job_name, work_dir, int(job_cfg.get('timeout_minutes', 600)))
        log('job %s status=%s (%.0fs)' % (job_name, status, time.time() - t0))
    try:
        files = []
        for fn in sorted(os.listdir(work_dir)):
            if fn.startswith(job_name):
                files.append(u'%s(%d)' % (_to_text(fn),
                                          os.path.getsize(os.path.join(work_dir, fn))))
        log('job files: %s' % files)
    except Exception:
        pass
    return job, status


def solver_processes():
    """返回当前存在的 Abaqus 求解进程名，便于判断作业是否真的在跑。"""
    found = []
    try:
        for name in ('pre.exe', 'standard.exe', 'explicit.exe', 'package.exe'):
            out = os.popen('tasklist /fi "imagename eq %s" /nh' % name).read()
            if name.lower() in (out or '').lower():
                found.append(name)
    except Exception:
        pass
    return found


def wait_job(job, job_name, work_dir, timeout_minutes):
    """轮询等待 Abaqus 作业结束：status 变化，或 .lck 出现过又消失。"""
    lck = os.path.join(work_dir, job_name + '.lck')
    odb = os.path.join(work_dir, job_name + '.odb')
    deadline = time.time() + max(1, timeout_minutes) * 60
    status = None
    seen_running = False
    waited = 0
    while time.time() < deadline:
        time.sleep(5)
        waited += 5
        try:
            status = str(job.status)
        except Exception:
            status = None
        if status in ('COMPLETED', 'ABORTED', 'TERMINATED', 'CHECK COMPLETED'):
            break
        if os.path.exists(lck):
            seen_running = True
        elif seen_running:
            break  # 作业已启动且锁文件消失 = 结束
        if waited % 30 == 0:
            size = 0
            try:
                size = os.path.getsize(odb) // 1024
            except Exception:
                pass
            log('waiting %ds status=%s lck=%s odb=%dKB procs=%s' % (
                waited, status, os.path.exists(lck), size, solver_processes()))
    else:
        log('[WARN] 等待作业超过 %d 分钟，按超时处理' % timeout_minutes)
    return status


def read_text(path):
    """读取日志文本（Abaqus 输出可能是 utf-8 或本地编码）。"""
    enc, raw = read_bytes(path)
    if raw is None or not raw:
        return u''
    try:
        return raw.decode(enc)
    except Exception:
        return u''


def read_bytes(path):
    """读取原始字节，返回 (编码, 字节)；编码按 utf-8/mbcs/gbk/latin-1 顺序探测。
    写回 INP 时用同一编码重编码，避免把中文节点/集合名重写成乱码。"""
    try:
        with open(path, 'rb') as f:
            raw = f.read()
    except Exception:
        return None, b''
    for enc in ('utf-8', 'mbcs', 'gbk', 'latin-1'):
        try:
            raw.decode(enc)
            return enc, raw
        except Exception:
            continue
    return None, raw


def tail(path, n=15):
    """取文件末尾若干行，用于把 Abaqus 作业日志带进自己的日志。"""
    try:
        lines = read_text(path).splitlines()
        return u'\n'.join(lines[-n:]) + u'\n'
    except Exception as exc:
        return u'<读取失败: %s>' % _to_text(exc)


def analyze_errors(path):
    """从 .dat 中截取 ***ERROR 附近的上下文，便于定位输入文件错误。"""
    txt = read_text(path)
    if not txt:
        return u'<%s 不存在或无法读取>' % _to_text(path)
    lines = txt.splitlines()
    for i, ln in enumerate(lines):
        if '***ERROR' in ln.upper():
            return u'\n'.join(lines[max(0, i - 6):i + 12])
    return u'\n'.join(lines[-15:])


def read_frequencies(odb_path, step_name):
    """从 ODB 读全部特征频率；若 ODB 不可用则回退 DAT。"""
    freqs = []
    try:
        from odbAccess import openOdb
        odb = openOdb(native_str(odb_path), readOnly=True)
        step = odb.steps[native_str(step_name)]
        for i, frame in enumerate(step.frames):
            try:
                freqs.append(float(frame.frequency))
            except Exception:
                freqs.append(None)
        odb.close()
        return [f for f in freqs if f is not None], 'odb'
    except Exception as exc:
        log('ODB 读取失败: %s' % exc)
    dat = odb_path[:-4] + '.dat'
    if os.path.exists(dat):
        with io.open(dat, 'r', encoding='utf-8', errors='ignore') as f:
            lines = f.readlines()
        in_block = False
        for ln in lines:
            # Abaqus 的 .dat 把标题写成 "E I G E N V A L U E   O U T P U T"
            norm = ''.join(ln.split()).upper()
            if 'EIGENVALUEOUTPUT' in norm:
                in_block = True
                continue
            if not in_block:
                continue
            # 不用 any(generator)：CAE 内核不接受生成器
            head = False
            for key in ('MODE', 'EIGENVALUE', 'FREQUENCY', 'RAD/TIME', 'CYCLES/TIME'):
                if key in norm:
                    head = True
                    break
            if head:
                continue
            parts = ln.split()
            if len(parts) >= 3:
                try:
                    vals = [float(p) for p in parts[1:]]
                except ValueError:
                    vals = []
                if len(vals) >= 2:
                    # 列顺序: MODE, EIGENVALUE, FREQ(rad/time), FREQ(cycles/time=Hz)
                    freqs.append(vals[-1])
                    continue
            if freqs:
                in_block = False
        if freqs:
            return freqs, 'dat'
    return [], 'none'


def _feature_edge():
    """特征边常量（不同版本常量名/位置兼容）。"""
    for name in ('FEATURE', 'FEATURE_EDGES'):
        if name in globals():
            return globals()[name]
    try:
        import abaqusConstants
        for name in ('FEATURE', 'FEATURE_EDGES'):
            if hasattr(abaqusConstants, name):
                return getattr(abaqusConstants, name)
    except Exception:
        pass
    return 'FEATURE'


def _hide_triad(vp):
    """按 Viewport Annotation Options：只显示图例与文字箭头，
    关闭 compass / triad / title block / state block。
    Abaqus 里对象名是 viewportAnnotationOptions（旧代码写成 viewAnnotationOptions 一直无效）。"""
    opts = None
    for attr in ('viewportAnnotationOptions', 'viewAnnotationOptions'):
        try:
            opts = getattr(vp, attr)
            if opts is not None:
                break
        except Exception:
            opts = None
    if opts is None:
        log('[WARN] 找不到视口注释设置对象，无法隐藏注释')
        return
    for key, val in (('compass', OFF), ('triad', OFF), ('title', OFF),
                     ('state', OFF)):
        try:
            opts.setValues(**{key: val})
        except Exception as exc:
            log('[WARN] 设置视图注释 %s 失败: %s' % (key, exc))
    # Show text and arrows（不同版本参数名不同）
    for key in ('annotations', 'textAndArrows', 'showAnnotations'):
        try:
            opts.setValues(**{key: ON})
            break
        except Exception:
            pass


def _apply_feature_edges(vp):
    """只显示特征边，隐藏每个单元的网格线（不同版本 API 不同，逐个尝试）。"""
    feature = _feature_edge()
    for setter in (lambda: vp.odbDisplay.commonOptions.setValues(visibleEdges=feature),
                   lambda: vp.odbDisplay.display.setValues(visibleEdges=feature),
                   lambda: vp.odbDisplay.setValues(visibleEdges=feature),
                   lambda: vp.odbDisplay.setValues(visibleEdges='FEATURE')):
        try:
            setter()
            return True
        except Exception:
            pass
    return False


_NODE_COORDS_CACHE = {}


def _instance_node_coords(odb, inst_name):
    """实例的 {nodeLabel: (x,y,z)}；CAE 2023 下 v.node 为空时用它换算坐标。

    结果按 (odb, 实例) 缓存：4 阶模态共用一份，避免每阶重建 30 万节点字典。
    """
    key = (getattr(odb, 'name', ''), inst_name)
    hit = _NODE_COORDS_CACHE.get(key)
    if hit is not None:
        return hit
    out = {}
    try:
        nodes = getattr(odb.rootAssembly.instances[inst_name], 'nodes', None)
        if nodes is not None and len(nodes) > 0:
            for n in nodes:
                try:
                    out[n.label] = tuple(n.coordinates)
                except Exception:
                    continue
    except Exception:
        out = {}
    _NODE_COORDS_CACHE[key] = out
    return out


def _frame_ids(step):
    """当前分析步所有 frame 的编号，用于日志诊断。"""
    ids = []
    try:
        for fr in step.frames:
            ids.append(int(getattr(fr, 'frameId', -1)))
    except Exception:
        pass
    return ids


def _frame_by_id(step, fid):
    """按帧序号取帧。

    配置里传的 frame_index 是 0 基序号（与 read_frequencies 的 enumerate 下标、
    step.frames 的下标一致），不是 frameId。Abaqus 模态 ODB 的 frameId 常退化成
    [0,1,1,...]（不是模态阶号），所以必须按序号取：序号在范围内直接返回
    step.frames[want]；越界才退回 frameId 匹配与 want-1。绝不静默用错帧。
    """
    try:
        want = int(fid)
    except Exception:
        return None
    n = 0
    try:
        n = len(step.frames)
    except Exception:
        n = 0
    # 1) 按序号索引（配置传的是 0 基序号）——优先，最可靠
    if 0 <= want < n:
        try:
            return step.frames[want]
        except Exception:
            pass
    # 2) 退回 frameId 精确匹配（兼容少数按 frameId 传值的旧调用）
    try:
        for fr in step.frames:
            try:
                if int(getattr(fr, 'frameId', -1)) == want:
                    return fr
            except Exception:
                continue
    except Exception:
        pass
    # 3) 最后退回 want-1（常见约定：frames[0] 即 frame 1）
    if 0 <= want - 1 < n:
        try:
            return step.frames[want - 1]
        except Exception:
            pass
    return None


def _get_mode_frame(odb, step_name, frame_idx):
    """解析模态步并按序号取帧对象；失败返回 (step_name_or_None, None)。"""
    name, st = _resolve_modal_step(odb, step_name)
    if st is None:
        return None, None
    fr = _frame_by_id(st, frame_idx)
    if fr is None:
        return name, None
    return name, fr


def _set_mode_frame(vp, odb, step_name, frame_idx):
    """把视口刷新到指定模态帧。

    优先传 Frame 对象给 setFrame（模态 ODB 的 frameId/frameValue 常退化，
    传 int 会被静默钳到第 0 帧，导致四阶图完全相同）；Frame 对象失败时才
    退回按编号调用。成功返回 True。
    """
    name, fr = _get_mode_frame(odb, step_name, frame_idx)
    if fr is None:
        return False
    try:
        vp.odbDisplay.setFrame(step=name, frame=fr)
        return True
    except Exception:
        pass
    try:
        vp.odbDisplay.setFrame(step=0, frame=frame_idx)
        return True
    except Exception:
        return False


def _log_odb_inventory(odb):
    """打印 ODB 的分析步/帧/场输出清单（每步一行），用于定位"取不到帧"。

    典型排查：模态 ODB 应有多个分析步帧（如 frame 1..10），若只有 1 帧(id=[0])，
    说明该 ODB 不含模态结果（不完整/中断/仅 datacheck），需要重新求解。
    """
    try:
        keys = list(odb.steps.keys())
    except Exception as exc:
        log('[WARN] 读取 ODB 分析步失败: %s' % exc)
        return
    log('ODB 清单: %d 个分析步 %s' % (len(keys), keys))
    for k in keys:
        try:
            st = odb.steps[k]
        except Exception:
            continue
        try:
            n = len(st.frames)
        except Exception:
            n = 0
        ids = _frame_ids(st)
        fields = ''
        try:
            if n:
                fields = ','.join(list(st.frames[n - 1].fieldOutputs.keys()))
        except Exception:
            fields = '?'
        log('  step %-14s frames=%d id=%s fields(last)=[%s]' % (k, n, ids, fields))


def _resolve_modal_step(odb, step_name):
    """挑真正装模态结果的分析步：优先含 U 场，其次帧数最多。返回 (名称, 步对象)。"""
    cands = []
    try:
        for k in list(odb.steps.keys()):
            st = odb.steps[k]
            try:
                n = len(st.frames)
            except Exception:
                n = 0
            has_u = 0
            try:
                if n and 'U' in st.frames[n - 1].fieldOutputs.keys():
                    has_u = 1
            except Exception:
                has_u = 0
            cands.append((has_u, n, k, st))
    except Exception:
        return None, None
    if not cands:
        return None, None
    # 配置的步名若存在且帧数够，优先尊重配置
    if step_name:
        for c in cands:
            if c[2] == step_name and c[1] > 1:
                return c[2], c[3]
    cands.sort(key=lambda t: (t[0], t[1]), reverse=True)
    return cands[0][2], cands[0][3]


def _remap_frames(odb, step_name, frames):
    """校验配置的帧序号是否落在本 ODB 范围内；越界时按末 N 帧序号重映射，
    帧数确实不够则明确报错。

    配置传进来的是 0 基帧序号(frame_index)，与 step.frames 下标、
    read_frequencies 的 enumerate 下标一致。注意：Abaqus 模态 ODB 的 frameId
    常常退化成 [0,1,1,...]（不是模态阶号），所以绝不能拿 frame_index 去和
    frameId 比对——否则会把本来正确的序号误判为"缺失"而错误重映射，导致
    四阶模态图全部指向同一帧（完全相同）。
    """
    name, st = _resolve_modal_step(odb, step_name)
    if st is None:
        return frames
    try:
        n = len(st.frames)
    except Exception:
        n = 0
    ids = _frame_ids(st)
    want = []
    for _m, f in frames:
        try:
            want.append(int(f))
        except Exception:
            want.append(f)
    # 全部序号在范围内 -> 原样使用（最常见、最正确的情形）
    in_range = bool(n)
    for w in want:
        if not isinstance(w, int) or not (0 <= w < n):
            in_range = False
            break
    if in_range:
        return frames
    # 有序号越界：退回到末 N 帧的"序号"
    if n >= len(frames):
        picked = list(range(n - len(frames), n))
        new = []
        for i, (m, _f) in enumerate(frames):
            new.append((m, picked[i]))
        log('[WARN] frame 序号越界(配置=%s, 本步 %s 共 %d 帧 id=%s)，按末 %d 帧序号重映射 -> %s'
            % (want, name, n, ids, len(frames), new))
        return new
    log('[ERROR] 分析步 %s 只有 %d 帧(id=%s)，装不下 %d 阶模态；该 ODB 很可能不含'
        '模态结果（求解中断/仅 datacheck），请重新求解后再出报告'
        % (name, n, ids, len(frames)))
    # 结构诊断：若多个分析步都只有 1 帧，模态是按"每阶一个分析步"存的，
    # 此时 setFrame(step=0, frame=N) 会被钳制到第 0 步，四阶图会完全一样。
    try:
        one = []
        for k in list(odb.steps.keys()):
            try:
                if len(odb.steps[k].frames) <= 1:
                    one.append(k)
            except Exception:
                continue
        if len(one) >= 2:
            log('[ERROR] 检测到 %d 个分析步各只有 1 帧（%s）：模态疑似按"每阶一个'
                '分析步"存放，需要按步取帧，而不是按 frame 编号'
                % (len(one), one[:6]))
    except Exception:
        pass
    _IMAGE_TRACE.append('FRAMES MISSING: step=%s frames=%d ids=%s want=%s'
                        % (name, len(ids), ids, want))
    return frames


def _max_disp_point(odb, step_name, frame_idx):
    """位移幅值最大（最红）的节点位置。
    返回 {'hot':(x,y,z), 'inst':名称, 'bbox':(6 元组) 或 None}；失败返回 None。"""
    try:
        names = list(odb.steps.keys())
        if not names:
            log('[WARN] ODB 中没有分析步，跳过视图对准')
            return None
        step = odb.steps[step_name] if step_name in odb.steps.keys() else odb.steps[names[0]]
        fr = _frame_by_id(step, frame_idx)
        if fr is None:
            # 配置里的分析步名可能与实际模态步不一致：按 frameId 换步再找一次
            for k in names:
                alt = odb.steps[k]
                try:
                    same = (alt is step)
                except Exception:
                    same = False
                if same:
                    continue
                fr = _frame_by_id(alt, frame_idx)
                if fr is not None:
                    step = alt
                    log('模态步回退: frame %s 取自分析步 %s' % (frame_idx, k))
                    break
        if fr is None:
            log('[WARN] ODB 取不到 frame %s（共 %d 帧，id=%s），跳过视图对准'
                % (frame_idx, len(step.frames), _frame_ids(step)))
            return None
        u = fr.fieldOutputs['U']
    except Exception as exc:
        log('[WARN] 对准视图失败(读取 U 场): %s' % exc)
        return None
    best_mag = -1.0
    best_c = None
    best_inst = None
    best_label = None
    best_uvec = None
    box = [1e30, 1e30, 1e30, -1e30, -1e30, -1e30]
    count = 0
    for v in u.values:
        data = getattr(v, 'data', None)
        # data 是 numpy 数组，不能用 if not data（多元素时布尔判断会抛异常）
        if data is None or len(data) < 3:
            continue
        count += 1
        # 不用 sum(generator)：CAE 内核的 sum 不接受生成器
        mag = math.sqrt(float(data[0]) * float(data[0])
                        + float(data[1]) * float(data[1])
                        + float(data[2]) * float(data[2]))
        c = None
        node = getattr(v, 'node', None)
        if node is not None:
            try:
                c = node.coordinates
            except Exception:
                c = None
        if c is not None and len(c) >= 3:
            box[0] = min(box[0], c[0])
            box[1] = min(box[1], c[1])
            box[2] = min(box[2], c[2])
            box[3] = max(box[3], c[0])
            box[4] = max(box[4], c[1])
            box[5] = max(box[5], c[2])
        if mag > best_mag:
            best_mag = mag
            best_c = c
            best_label = getattr(v, 'nodeLabel', None)
            best_inst = getattr(getattr(v, 'instance', None), 'name', None)
            best_uvec = (float(data[0]), float(data[1]), float(data[2]))
    if count == 0:
        log('[WARN] U 位移场没有节点值，跳过视图对准')
        return None
    coords = None
    # 先用实例节点表换算（带缓存）：2023 下 v.node 常为空，不必为此再全量扫一遍
    if best_c is None and best_label is not None and best_inst:
        coords = _instance_node_coords(odb, best_inst)
        best_c = coords.get(best_label)
        if best_c is not None:
            log('热点坐标由节点表换算: label=%s（跳过二次扫描）' % best_label)
    # 第二遍：节点表里也查不到时才扫 NODAL 子集；2023 下默认 values 有时不带 node
    if best_c is None:
        try:
            for v in u.getSubset(position=NODAL).values:
                data = getattr(v, 'data', None)
                node = getattr(v, 'node', None)
                if data is None or len(data) < 3 or node is None:
                    continue
                c = node.coordinates
                if c is None or len(c) < 3:
                    continue
                mag = math.sqrt(float(data[0]) * float(data[0])
                                + float(data[1]) * float(data[1])
                                + float(data[2]) * float(data[2]))
                box[0] = min(box[0], c[0])
                box[1] = min(box[1], c[1])
                box[2] = min(box[2], c[2])
                box[3] = max(box[3], c[0])
                box[4] = max(box[4], c[1])
                box[5] = max(box[5], c[2])
                if mag > best_mag:
                    best_mag = mag
                    best_c = c
                    best_label = getattr(v, 'nodeLabel', None)
                    best_inst = getattr(getattr(v, 'instance', None), 'name', None)
                    best_uvec = (float(data[0]), float(data[1]), float(data[2]))
            log('NODAL subset scanned: best=%s mag=%.3f' % (best_label, best_mag))
        except Exception as exc:
            log('[WARN] NODAL 子集读取失败: %s' % exc)
    if best_c is None or len(best_c) < 3:
        log('[WARN] 无法定位最大位移节点坐标，跳过视图对准')
        return None
    if box[3] < box[0]:
        if coords is None and best_inst:
            coords = _instance_node_coords(odb, best_inst)
        for c in (coords or {}).values():
            if c is None or len(c) < 3:
                continue
            box[0] = min(box[0], c[0])
            box[1] = min(box[1], c[1])
            box[2] = min(box[2], c[2])
            box[3] = max(box[3], c[0])
            box[4] = max(box[4], c[1])
            box[5] = max(box[5], c[2])
    log('max disp node: label=%s inst=%s mag=%.3f at (%.2f, %.2f, %.2f)' % (
        best_label, best_inst, best_mag, best_c[0], best_c[1], best_c[2]))
    # 峰值附近（>=99.9% 峰值）的节点：其所属单元组一律禁藏，
    # 这样即使单点归属判错，也不会把峰值所在组藏掉。
    peaks = []
    try:
        thr = best_mag * 0.999
        for v in u.values:
            data = getattr(v, 'data', None)
            if data is None or len(data) < 3:
                continue
            mag = math.sqrt(float(data[0]) * float(data[0])
                            + float(data[1]) * float(data[1])
                            + float(data[2]) * float(data[2]))
            if mag >= thr:
                lb = getattr(v, 'nodeLabel', None)
                if lb is not None:
                    peaks.append(lb)
    except Exception as exc:
        log('[WARN] 统计峰值节点失败(忽略): %s' % exc)
    if best_label is not None and best_label not in peaks:
        peaks.append(best_label)
    log('峰值节点数(>=99.9%%): %d' % len(peaks))
    return {'hot': (float(best_c[0]), float(best_c[1]), float(best_c[2])),
            'label': best_label,
            'peaks': peaks,
            'inst': best_inst,
            'uvec': best_uvec,
            'bbox': (None if box[3] < box[0]
                     else tuple([float(x) for x in box]))}


def _place_camera(vp, center, diag, direction, up=None, shift=0.25):
    """相机沿 direction 看向 center；shift>0 时模型右移（左侧留给图例）。"""
    vx, vy, vz = direction
    n = math.sqrt(vx * vx + vy * vy + vz * vz)
    if n < 1e-12 or diag <= 0:
        return False
    vx, vy, vz = vx / n, vy / n, vz / n
    if up is None:
        up = (0.0, 0.0, 1.0) if abs(vz) < 0.9 else (0.0, 1.0, 0.0)
    dist = diag * 2.8
    cam = (center[0] + vx * dist, center[1] + vy * dist, center[2] + vz * dist)
    tgt = center
    rx = up[1] * (-vz) - up[2] * (-vy)
    ry = up[2] * (-vx) - up[0] * (-vz)
    rz = up[0] * (-vy) - up[1] * (-vx)
    rlen = (rx * rx + ry * ry + rz * rz) ** 0.5
    if rlen > 1e-12 and shift:
        sx = rx / rlen * diag * shift
        sy = ry / rlen * diag * shift
        sz = rz / rlen * diag * shift
        cam = (cam[0] - sx, cam[1] - sy, cam[2] - sz)
        tgt = (center[0] - sx, center[1] - sy, center[2] - sz)
    try:
        proj = PERSPECTIVE
    except Exception:
        proj = None
    plans = ({'cameraPosition': cam, 'cameraTarget': tgt,
              'cameraUpVector': up, 'projection': proj},
             {'cameraPosition': cam, 'cameraTarget': tgt,
              'cameraUpVector': up},
             {'cameraPosition': cam, 'cameraTarget': tgt, 'projection': proj},
             {'cameraPosition': cam, 'cameraTarget': tgt})
    for kwargs in plans:
        try:
            vp.view.setValues(**kwargs)
            return True
        except Exception:
            continue
    return False


def _aim_at_max_disp(vp, odb, step_name, frame_idx):
    """把视角对准最红区域；返回 {'center','diag','hot'} 供多视角兜底，失败返回 None。"""
    info = _max_disp_point(odb, step_name, frame_idx)
    if info is None:
        try:
            vp.view.fitView()
        except Exception:
            pass
        return None
    hot = info['hot']
    bbox = info['bbox']
    if bbox:
        cx = (bbox[0] + bbox[3]) / 2.0
        cy = (bbox[1] + bbox[4]) / 2.0
        cz = (bbox[2] + bbox[5]) / 2.0
        diag = math.sqrt((bbox[3] - bbox[0]) ** 2 + (bbox[4] - bbox[1]) ** 2 +
                         (bbox[5] - bbox[2]) ** 2)
    else:
        cx, cy, cz = hot
        diag = max(1.0, abs(hot[0]) + abs(hot[1]) + abs(hot[2]))
    # 装配体：只显示最大值所在部件，避免被外部部件遮挡
    try:
        inst_names = list(odb.rootAssembly.instances.keys())
        if info.get('inst') and len(inst_names) > 1:
            try:
                vp.odbDisplay.setValues(visibleInstances=(info['inst'],))
            except Exception:
                vp.odbDisplay.visibleInstances = (info['inst'],)
            log('only instance %s shown (avoid occlusion)' % info['inst'])
    except Exception:
        pass
    d = (hot[0] - cx, hot[1] - cy, hot[2] - cz)
    if not _place_camera(vp, (cx, cy, cz), diag, d):
        log('[WARN] 设置相机失败，改用 fitView')
        try:
            vp.view.fitView()
        except Exception:
            pass
        return None
    log('view aimed at max disp point (diag=%.1f)' % diag)
    return {'center': (cx, cy, cz), 'diag': diag, 'hot': hot,
            'label': info.get('label'), 'peaks': info.get('peaks') or [],
            'inst': info.get('inst'), 'uvec': info.get('uvec')}


def _red_ratios(pngs):
    """用 PowerShell(System.Drawing) 统计红色像素占比；失败返回 {}。"""
    if not pngs:
        return {}
    try:
        script = os.path.join(SCRIPT_DIR, 'red_ratio.ps1')
        if not os.path.exists(script):
            return {}
        cmd = ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
               '-File', script, '-Files', ','.join(pngs)]
        try:
            out = subprocess.check_output(cmd, timeout=90)
        except TypeError:
            # Python 2.7（Abaqus 2023）的 subprocess 不支持 timeout 参数
            out = subprocess.check_output(cmd)
        # Python 3（Abaqus 2026）返回 bytes，Python 2.7 返回 str
        out = _to_text(out) if not isinstance(out, str) else out
        ratios = {}
        for line in out.splitlines():
            parts = line.split('\t')
            if len(parts) >= 2:
                try:
                    ratios[parts[1].strip()] = float(parts[0])
                except Exception:
                    continue
        return ratios
    except Exception as exc:
        log('[WARN] 红色占比统计失败(忽略): %s' % exc)
        return {}


def _red_centroids(pngs):
    """统计每张 PNG 红区重心与占比；返回 {path: (cx, cy, ratio, W, H)}，失败返回 {}。

    与 _red_ratios 共用 red_ratio.ps1，一次调用批量处理所有候选图。
    """
    if not pngs:
        return {}
    try:
        script = os.path.join(SCRIPT_DIR, 'red_ratio.ps1')
        if not os.path.exists(script):
            return {}
        cmd = ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
               '-File', script, '-Files', ','.join(pngs)]
        try:
            out = subprocess.check_output(cmd, timeout=120)
        except TypeError:
            out = subprocess.check_output(cmd)
        out = _to_text(out) if not isinstance(out, str) else out
        res = {}
        for line in out.splitlines():
            parts = line.split('\t')
            if len(parts) >= 7 and parts[0].strip() == 'CENTROID':
                try:
                    path = parts[1].strip()
                    res[path] = (float(parts[2]), float(parts[3]),
                                 float(parts[4]), int(parts[5]), int(parts[6]))
                except Exception:
                    continue
        return res
    except Exception as exc:
        log('[WARN] 红区重心统计失败(忽略): %s' % exc)
        return {}


def _content_sizes(pngs, right=True):
    """读取 PNG 中非白色内容的像素宽/高，返回 {path: (w, h, W, H)}。

    right=True 时只统计右侧 72% 宽度带（左侧留给图例）。宽、高都返回，
    供 _fit_fill 同时按两个方向限幅，防止宽扁视图被放大到压图例。
    """
    if not pngs:
        return {}
    try:
        script = os.path.join(SCRIPT_DIR, 'red_ratio.ps1')
        if not os.path.exists(script):
            return {}
        cmd = ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass',
               '-File', script, '-Files', ','.join(pngs)]
        try:
            out = subprocess.check_output(cmd, timeout=120)
        except TypeError:
            out = subprocess.check_output(cmd)
        out = _to_text(out) if not isinstance(out, str) else out
        tag = 'SIZER' if right else 'SIZEF'
        res = {}
        for line in out.splitlines():
            parts = line.split('\t')
            if len(parts) >= 6 and parts[0].strip() == tag:
                try:
                    res[parts[1].strip()] = (int(parts[2]), int(parts[3]),
                                             int(parts[4]), int(parts[5]))
                except Exception:
                    continue
        return res
    except Exception as exc:
        log('[WARN] 内容宽高统计失败(忽略): %s' % exc)
        return {}


def _fit_fill(vp, png, fill=0.85, right=True, max_iter=2):
    """出图后微调相机距离，让内容尽量占满画布，同时宽、高都不越界。

    高、宽各设一个上限：高度目标 fill*H，宽度上限=右侧内容带宽*0.96。
    缩放系数取 k=max(k_高, k_宽)——先撞到上限的那个方向决定停手，
    这样宽扁视图不会为了凑高度被放大到压住图例或被画布裁切。
    """
    for _k in range(max_iter + 1):
        info = _content_sizes([png], right=right).get(png)
        if not info:
            return
        w, h, W, H = info
        if H <= 0 or W <= 0 or h <= 0 or w <= 0:
            return
        cap_h = fill * H
        band = 0.72 if right else 1.0
        cap_w = band * W * 0.96
        k_h = float(h) / cap_h
        k_w = float(w) / cap_w
        k = k_h if k_h > k_w else k_w
        if abs(k - 1.0) <= 0.02:
            return
        if k < 0.25:
            k = 0.25
        if k > 4.0:
            k = 4.0
        try:
            cam = vp.view.cameraPosition
            tgt = vp.view.cameraTarget
        except Exception as exc:
            log('[WARN] 读取相机失败，跳过取景微调: %s' % exc)
            return
        ncam = (tgt[0] + (cam[0] - tgt[0]) * k,
                tgt[1] + (cam[1] - tgt[1]) * k,
                tgt[2] + (cam[2] - tgt[2]) * k)
        try:
            vp.view.setValues(cameraPosition=ncam)
        except Exception as exc:
            log('[WARN] 调整相机失败，跳过取景微调: %s' % exc)
            return
        try:
            session.printToFile(fileName=native_str(png), format=PNG,
                                canvasObjects=(vp,))
        except Exception as exc:
            log('[WARN] 取景微调出图失败: %s' % exc)
            return
        log('取景微调: 内容 %dx%d / 画布 %dx%d -> 相机距离 x%.2f' % (
            w, h, W, H, k))


def _camera_center_diag(vp):
    """从当前相机推算模型中心与对角线，供读不到位移场时的多视角兜底使用。"""
    try:
        cam = vp.view.cameraPosition
        tgt = vp.view.cameraTarget
    except Exception as exc:
        log('[WARN] 读取相机失败，跳过候选视角: %s' % exc)
        return None
    try:
        dx = float(cam[0]) - float(tgt[0])
        dy = float(cam[1]) - float(tgt[1])
        dz = float(cam[2]) - float(tgt[2])
    except Exception as exc:
        log('[WARN] 相机坐标不可用，跳过候选视角: %s' % exc)
        return None
    # 不用 sum(generator)：CAE 内核的 sum 不接受生成器
    d = math.sqrt(dx * dx + dy * dy + dz * dz)
    if d <= 1e-9:
        return None
    return ((float(tgt[0]), float(tgt[1]), float(tgt[2])), d / 2.8)


def _best_candidate_view(vp, aimed, out_dir, mode_no, ratio_now):
    """多视角兜底：绕竖轴 6 个方位、仰角 20 度，选红色占比最高的视角。"""
    center = aimed['center']
    diag = aimed['diag']
    temp = []
    idx = 0
    # 红色区常在底面/下方，俯角要同时覆盖仰视（-25°）和俯视（+25°）
    for elev_deg in (-25.0, 25.0):
        for k in range(4):
            theta = math.pi * 2.0 * k / 4.0
            elev = math.radians(elev_deg)
            d = (math.cos(theta) * math.cos(elev),
                 math.sin(theta) * math.cos(elev),
                 math.sin(elev))
            if not _place_camera(vp, center, diag, d):
                continue
            try:
                vp.view.fitView()
            except Exception:
                pass
            p = os.path.join(out_dir, '_cand_%02d_%d.png' % (mode_no, idx))
            session.printToFile(fileName=native_str(p), format=PNG, canvasObjects=(vp,))
            temp.append((idx, d, p))
            idx += 1
    if not temp:
        return False
    ratios = _red_ratios([t[2] for t in temp])
    best = (ratio_now, -1, None)
    for k, d, p in temp:
        r = ratios.get(p, -1.0)
        if r > best[0]:
            best = (r, k, d)
    for k, d, p in temp:
        try:
            os.remove(p)
        except Exception:
            pass
    if best[2] is None:
        log('multi-view: keep aimed view (ratio=%.4f)' % ratio_now)
        return False
    log('multi-view: picked candidate %d ratio=%.4f (aimed %.4f)' %
        (best[1], best[0], ratio_now))
    if not _place_camera(vp, center, diag, best[2]):
        return False
    try:
        vp.view.fitView()
    except Exception:
        pass
    return True

def _set_legend(vp, state):
    """单独控制 show legend（图例只在“1 号图”里出现）。"""
    for attr in ('viewportAnnotationOptions', 'viewAnnotationOptions'):
        try:
            opts = getattr(vp, attr)
        except Exception:
            continue
        try:
            opts.setValues(legend=state)
            return True
        except Exception as exc:
            log('[WARN] 设置图例 %s 失败: %s' % (state, exc))
    return False


# 模态云图单图布局：画布固定（默认 11cm x 6cm），模型与图例在同一画布内定位，
# 避免“模型截图 + 图例截图 + 外部拼图”。参数可在 job.json 的 image_layout 覆盖。
DEFAULT_IMAGE_LAYOUT = {
    'canvas_cm': [11.0, 6.0],
    'dpi': 300,
    # width_scale: 相对于 fitView 的视图宽度系数，<1 放大、>1 缩小（1.15 ≈ 完整留边）
    # offset_x > 0 = 模型右移（单位：视口宽度的比例，由 view.pan 实现）
    'model': {'width_scale': 1.15, 'offset_x': 0.16, 'offset_y': 0.0},
    # position: (左边缘%, 上边缘距底部%)，必须是整数百分比（Abaqus 只接受 int）
    # font: 图例字号（Abaqus 字体单位，120 = 默认 12pt；660 为 11x6cm@300dpi 下的可读尺寸）
    'legend': {'position': [2, 96], 'font': 660, 'box': True,
               'background': 'transparent'},
    # FE 模型页：装配图（等轴测、带 triad）+ 实体单元组 45° 分图（不带 triad）
    # 装配图 8x8cm 放 PPT 上半区右半（可用高度 9.525cm），分图 7x7cm 放下半区
    'fe_sets': {'assembly_cm': [8.0, 8.0], 'set_cm': [7.0, 7.0], 'dpi': 300,
                'elevation_deg': 45.0, 'zoom': 1.0,
                'fit': True, 'assembly_fill': 0.90, 'set_fill': 0.95,
                # 内部热点隐藏策略：surface_tol_mm=0 表示按模型高度的 2% 自动取
                'surface_tol_mm': 0.0, 'red_ratio_min': 0.002,
                'use_visibility': False},
}


def _merge_layout(user):
    """把 job.json 里的 image_layout 合并到默认值（只覆盖存在且合法的键）。"""
    out = {
        'canvas_cm': list(DEFAULT_IMAGE_LAYOUT['canvas_cm']),
        'dpi': DEFAULT_IMAGE_LAYOUT['dpi'],
        'model': dict(DEFAULT_IMAGE_LAYOUT['model']),
        'legend': dict(DEFAULT_IMAGE_LAYOUT['legend']),
        'fe_sets': dict(DEFAULT_IMAGE_LAYOUT['fe_sets']),
    }
    if not isinstance(user, dict):
        return out
    cc = user.get('canvas_cm')
    if isinstance(cc, (list, tuple)) and len(cc) == 2:
        try:
            out['canvas_cm'] = [float(cc[0]), float(cc[1])]
        except Exception:
            pass
    if user.get('dpi'):
        try:
            out['dpi'] = int(user['dpi'])
        except Exception:
            pass
    um = user.get('model')
    if isinstance(um, dict):
        for k in ('width_scale', 'offset_x', 'offset_y'):
            if k in um:
                try:
                    out['model'][k] = float(um[k])
                except Exception:
                    pass
    ul = user.get('legend')
    if isinstance(ul, dict):
        pos = ul.get('position')
        if isinstance(pos, (list, tuple)) and len(pos) == 2:
            try:
                out['legend']['position'] = [float(pos[0]), float(pos[1])]
            except Exception:
                pass
        if 'box' in ul:
            out['legend']['box'] = bool(ul['box'])
        if 'font' in ul:
            try:
                out['legend']['font'] = int(round(float(ul['font'])))
            except Exception:
                pass
        if ul.get('background'):
            out['legend']['background'] = str(ul['background'])
    uf = user.get('fe_sets')
    if isinstance(uf, dict):
        for k in ('assembly_cm', 'set_cm'):
            v = uf.get(k)
            if isinstance(v, (list, tuple)) and len(v) == 2:
                try:
                    out['fe_sets'][k] = [float(v[0]), float(v[1])]
                except Exception:
                    pass
        for k in ('dpi', 'elevation_deg', 'zoom', 'assembly_fill', 'set_fill',
                  'surface_tol_mm', 'red_ratio_min'):
            if k in uf:
                try:
                    out['fe_sets'][k] = (int(uf[k]) if k == 'dpi' else float(uf[k]))
                except Exception:
                    pass
        for k in ('fit', 'use_visibility'):
            if k in uf:
                out['fe_sets'][k] = bool(uf[k])
        hs = uf.get('hide_sets')
        if isinstance(hs, list):
            out['fe_sets']['hide_sets'] = [str(x) for x in hs]
    return out


def _anno_opts(vp):
    """取视口注释设置对象（不同版本属性名不同）。"""
    for attr in ('viewportAnnotationOptions', 'viewAnnotationOptions'):
        try:
            opts = getattr(vp, attr)
            if opts is not None:
                return opts
        except Exception:
            continue
    return None


def _set_legend_ex(vp, legend_cfg):
    """打开图例并按配置定位/缩放。
    位置为视口百分比：(左边缘%, 上边缘距底部%)，Abaqus 只接受整数。"""
    opts = _anno_opts(vp)
    if opts is None:
        return False
    pos = legend_cfg.get('position', [0, 96])
    try:
        opts.setValues(legend=ON)
    except Exception as exc:
        log('[WARN] 打开图例失败: %s' % exc)
    try:
        # 注意：legendPosition 必须是 int，传 float 会抛 TypeError 导致定位失效
        opts.setValues(legendPosition=(int(round(float(pos[0]))),
                                       int(round(float(pos[1])))))
    except Exception as exc:
        log('[WARN] 设置 legendPosition 失败: %s' % exc)
    # 图例字号：Abaqus 字体单位（120 = 默认 12pt），调大可让图例整体变宽变高
    try:
        font_size = int(round(float(legend_cfg.get('font', 120))))
    except Exception:
        font_size = 120
    if font_size != 120:
        try:
            opts.setValues(legendFont='-*-verdana-medium-r-normal-*-*-%d-*-*-*-*-*-*'
                           % font_size)
        except Exception as exc:
            log('[WARN] 设置图例字号失败: %s' % exc)
    try:
        opts.setValues(legendBox=OFF if not legend_cfg.get('box', False) else ON)
    except Exception:
        pass
    bg_name = str(legend_cfg.get('background', 'transparent')).lower()
    bg_const = getattr(abaqusConstants,
                       'OPAQUE' if bg_name == 'opaque' else 'TRANSPARENT', None)
    if bg_const is not None:
        try:
            opts.setValues(legendBackgroundStyle=bg_const)
        except Exception:
            pass
    return True


def _apply_mode_layout(vp, layout):
    """锁定视口比例=画布比例，摆放模型（缩放+平移）与图例位置。"""
    cw, ch = layout['canvas_cm']
    dpi = int(layout.get('dpi', 300))
    # 视口尺寸必须等于最终输出图片的像素尺寸：否则图例位置是按画布百分比定位、
    # 却按视口百分比渲染，会出现系统性偏移（实测偏移 +17% 且比例 0.63）而无法贴近边缘。
    px_w = max(1, int(round(cw / 2.54 * dpi)))
    px_h = max(1, int(round(ch / 2.54 * dpi)))
    try:
        vp.setValues(origin=(0, 0), width=px_w, height=px_h)
    except Exception as exc:
        log('[WARN] 设置视口尺寸失败: %s' % exc)
    try:
        vp.view.fitView()
    except Exception:
        pass
    m = layout.get('model', {})
    kw = {}
    try:
        w0 = float(vp.view.width)
        kw['width'] = w0 * float(m.get('width_scale', 0.8))
    except Exception:
        pass
    kw['viewOffsetX'] = float(m.get('offset_x', 0.0))
    kw['viewOffsetY'] = float(m.get('offset_y', 0.0))
    try:
        vp.view.setValues(**kw)
    except Exception as exc:
        log('[WARN] 设置视图缩放/平移失败: %s' % exc)
    # viewOffsetX/Y 在 2026 下几乎不生效，改用 pan 平移模型位置
    # offset_x > 0 = 模型右移，offset_y > 0 = 模型上移（单位：视口宽/高的比例）
    ox = float(m.get('offset_x', 0.0))
    oy = float(m.get('offset_y', 0.0))
    if ox or oy:
        try:
            vp.view.pan(ox, oy)
        except Exception as exc:
            log('[WARN] 平移视图失败: %s' % exc)
    _set_legend_ex(vp, layout.get('legend', {}))


# ---------- FE 模型页：装配图（等轴测、带 triad）+ 实体单元组 45° 分图 ----------
# 每个实体单元组一种颜色（装配图与分图一致），按 z 中点从下到上排序，
# 分图规则：① 隐藏最上组 → 俯视 45°；② 隐藏最下组 → 仰视 45°；
#           ③ 单元组 >2 时隐藏上、下组，只留中间组 → 俯视 45°。
FE_SET_PALETTE = ['#4C78A8', '#F58518', '#54A24B', '#E45756',
                  '#72B7B2', '#B279A2', '#EECA3B', '#9D755D']

_DGO = [None]


def _dgo():
    """displayGroupOdbToolset 只在可视化模块加载后可用，延迟 import 一次。"""
    if _DGO[0] is None:
        try:
            import displayGroupOdbToolset as dgo
            _DGO[0] = dgo
        except Exception as exc:
            log('[WARN] import displayGroupOdbToolset 失败: %s' % exc)
    return _DGO[0]


def _grow_box(box, c):
    """把坐标 c 并入包围盒 [xmin,ymin,zmin,xmax,ymax,zmax]。"""
    if c is None or len(c) < 3:
        return box
    if box is None:
        return [c[0], c[1], c[2], c[0], c[1], c[2]]
    if c[0] < box[0]:
        box[0] = c[0]
    if c[1] < box[1]:
        box[1] = c[1]
    if c[2] < box[2]:
        box[2] = c[2]
    if c[0] > box[3]:
        box[3] = c[0]
    if c[1] > box[4]:
        box[4] = c[1]
    if c[2] > box[5]:
        box[5] = c[2]
    return box


def _union_box(boxes):
    out = None
    for b in boxes:
        if b is None:
            continue
        if out is None:
            out = list(b)
            continue
        for i in (0, 1, 2):
            if b[i] < out[i]:
                out[i] = b[i]
            if b[i + 3] > out[i + 3]:
                out[i + 3] = b[i + 3]
    return out


def _box_center_diag(box):
    """包围盒 → (中心点, 对角线长度)。"""
    if box is None:
        return None, 0.0
    cx = (box[0] + box[3]) / 2.0
    cy = (box[1] + box[4]) / 2.0
    cz = (box[2] + box[5]) / 2.0
    diag = math.sqrt((box[3] - box[0]) ** 2 + (box[4] - box[1]) ** 2 +
                     (box[5] - box[2]) ** 2)
    return (cx, cy, cz), diag


_SOLID_SETS_CACHE = {}


def _enum_solid_sets(odb):
    """枚举实例上的实体单元组（只取 C3D*），按 z 中点从下到上排序。"""
    cache_key = getattr(odb, 'name', '')
    cached = _SOLID_SETS_CACHE.get(cache_key)
    if cached:
        return cached
    sets = []
    try:
        inst_names = list(odb.rootAssembly.instances.keys())
    except Exception as exc:
        log('[WARN] 枚举实例失败: %s' % exc)
        return sets
    for inst_name in inst_names:
        try:
            ins = odb.rootAssembly.instances[inst_name]
            set_names = list(ins.elementSets.keys())
        except Exception:
            continue
        if not set_names:
            continue
        coords = _instance_node_coords(odb, inst_name)
        for sn in set_names:
            try:
                es = ins.elementSets[sn]
                els = es.elements
                n_el = len(els)
            except Exception:
                continue
            if not n_el:
                continue
            try:
                etype = '%s' % (els[0].type,)
            except Exception:
                etype = ''
            if not etype.upper().startswith('C3D'):
                continue  # 只关心实体单元组
            box = None
            labels = None
            try:
                nodes = es.nodes
                if nodes is not None and len(nodes):
                    labels = [n.label for n in nodes]
            except Exception:
                labels = None
            if labels:
                for lb in labels:
                    box = _grow_box(box, coords.get(lb))
            else:
                for e in els:
                    for lb in e.connectivity:
                        box = _grow_box(box, coords.get(lb))
            if box is None:
                continue
            sets.append({'name': sn, 'inst': inst_name,
                         'leaf': '%s.%s' % (inst_name, sn), 'nel': n_el,
                         'type': etype, 'box': box,
                         'zmid': (box[2] + box[5]) / 2.0})
    sets.sort(key=lambda d: d['zmid'])
    for i, s in enumerate(sets):
        s['color'] = FE_SET_PALETTE[i % len(FE_SET_PALETTE)]
    for s in sets:
        log('solid set %s: nel=%d type=%s z=%.2f..%.2f color=%s' % (
            s['leaf'], s['nel'], s['type'], s['box'][2], s['box'][5], s['color']))
    _SOLID_SETS_CACHE[cache_key] = sets
    return sets


def _make_leaf(names):
    """按 '实例.单元组' 名构造 display group 的 leaf。"""
    dgo = _dgo()
    if dgo is None:
        return None
    makers = ('LeafFromElementSets', 'LeafFromOdbElementSets')
    for maker in makers:
        fn = getattr(dgo, maker, None)
        if fn is None:
            continue
        try:
            return fn(elementSets=tuple(names))
        except Exception as exc:
            log('[WARN] %s(%s) 失败: %s' % (maker, names, exc))
    return None


def _apply_visible(vp, names):
    """只显示 names 指定的单元组；返回可见单元数（失败返回 -1）。"""
    dg_name = 'CAE_AI_FE_VIS'
    leaf = _make_leaf(names)
    if leaf is None:
        return -1
    try:
        if dg_name in session.displayGroups.keys():
            del session.displayGroups[dg_name]
    except Exception:
        pass
    try:
        dg = session.DisplayGroup(name=dg_name, leaf=leaf)
    except Exception as exc:
        log('[WARN] 创建 display group 失败: %s' % exc)
        return -1
    try:
        # 注意：visibleDisplayGroups 要传 DisplayGroup 对象，传名字会报
        # "found string, expecting DisplayGroup"
        vp.odbDisplay.setValues(visibleDisplayGroups=(dg,))
    except Exception as exc:
        log('[WARN] 设置可见 display group 失败: %s' % exc)
        return -1
    try:
        labels = vp.getActiveElementLabels()
        if isinstance(labels, dict):
            # 不能写 sum(len(v) for v in ...)：CAE 内核的 sum 不接受生成器
            # （报 arg1; found 'generator', expecting a recognized type）
            total = 0
            for v in labels.values():
                total += len(v)
            return total
        return len(labels)
    except Exception as exc:
        log('[WARN] 查询可见单元数失败(显示组已设置): %s' % exc)
        return -1


def _show_all(vp):
    try:
        vp.odbDisplay.setValues(
            visibleDisplayGroups=(session.displayGroups['All'],))
        return True
    except Exception as exc:
        log('[WARN] 恢复全部可见失败: %s' % exc)
        return False


def _color_sets(vp, sets):
    """给单元组着色（装配图与分图共用同一 palette，因此两处颜色一致）。
    实测唯一生效路径（2026 noGUI）：
        cmap = vp.colorMappings['Set']          # SET_MAP
        cmap.updateOverrides(overrides={...})   # 键必须带实例名: 'PART-1-1.DOWN-SOLID'
        vp.setColor(colorMapping=cmap)          # 这一步才把 colorMode 切到 ELSET_MAP_COLORS
    注意：不能用 vp.enableMultipleColors()（会让渲染整幅变白）。
    """
    if not sets:
        return False
    try:
        cmap = vp.colorMappings['Set']
        ov = {}
        for s in sets:
            ov[s['leaf']] = (True, s['color'], 'Default', s['color'])
        cmap.updateOverrides(overrides=ov)
        vp.setColor(colorMapping=cmap)
        try:
            vp.enableColorCodeUpdates()
            vp.disableMultipleColors()
        except Exception:
            pass
        vp.forceRefresh()
        return True
    except Exception as exc:
        log('[WARN] 单元组着色失败: %s' % exc)
    return False


def _show_triad(vp):
    """只打开 triad（装配图需要方向参照）。"""
    opts = _anno_opts(vp)
    if opts is None:
        return False
    for key, val in (('triad', ON), ('compass', OFF), ('title', OFF),
                     ('state', OFF)):
        try:
            opts.setValues(**{key: val})
        except Exception:
            pass
    return True


def _fe_canvas(vp, cm, dpi):
    """视口像素与输出像素都锁成 cm@dpi（否则图例会错位、比例失真）。"""
    px_w = max(1, int(round(cm[0] / 2.54 * dpi)))
    px_h = max(1, int(round(cm[1] / 2.54 * dpi)))
    try:
        vp.setValues(origin=(0, 0), width=px_w, height=px_h)
    except Exception as exc:
        log('[WARN] 设置 FE 视口尺寸失败: %s' % exc)
    try:
        session.pngOptions.setValues(imageSize=(px_w, px_h))
    except Exception as exc:
        log('[WARN] 设置 FE pngOptions 失败: %s' % exc)
    return px_w, px_h


def _fe_camera(vp, box, direction, zoom=1.0):
    """按包围盒中心/对角线摆相机（direction 为相机相对模型的方向）。"""
    center, diag = _box_center_diag(box)
    if center is None or diag <= 0:
        return False
    diag = diag * float(zoom)
    return _place_camera(vp, center, diag, direction, up=(0.0, 0.0, 1.0),
                         shift=0.0)


def _fe_fit(vp, fill=1.0):
    """fitView 让当前可见模型自适应充满画布；fill<1 时按比例留边。

    fill=0.90 表示模型约占充满尺寸的 90%（留约 10% 边距），不会裁切模型。
    """
    try:
        vp.view.fitView()
    except Exception as exc:
        log('[WARN] FE fitView 失败: %s' % exc)
        return
    try:
        s = float(fill)
        if s > 0 and abs(s - 1.0) > 1e-6:
            w0 = float(vp.view.width)
            vp.view.setValues(width=w0 / s)
    except Exception as exc:
        log('[WARN] FE 边距缩放失败: %s' % exc)


def _fe_shot(vp, path):
    # FE 图由 _fe_fit (fitView + 边距) 取景，已保证整个可见模型完整、不被裁切。
    # 这里不再叠加 _fit_fill：它只按“内容高度”放大到画布的 85%，对宽扁投影
    # （如空滤器上盖俯视，宽 > 高）会因高度偏小而过度放大，使宽度溢出画布、
    # 两侧/四周被裁掉，表现为“FE 模型图部分区域被遮挡”。
    session.printToFile(fileName=native_str(path), format=PNG, canvasObjects=(vp,))
    log('exported %s' % path)
    return path


def _plan_fe_set_shots(sets, all_box, down_dir, up_dir):
    """规划实体单元组分图，返回 [{'role','vis':[leaf...],'dir'}]。

    三张分图（sets 已按 z 中点从下到上排序）：
      hide_top    俯视，展示下半部分 = 排序后前 half 组
      hide_bottom 仰视，展示上半部分 = 排序后后 (n-half) 组
      hide_both    俯视，展示中间内部 = 去掉最上、最下各一组（仅 >=3 组时）

    之所以按排序位置对半分，而不是只隐藏最上/最下各一组：对 >=3 组的模型
    （如油罐有 up/down/shell/bracket 四组），原方案 hide_top 只去掉最上 1 组、
    其余 3 组全保留，分图与装配图几乎无区别，看起来像“下半区出现了装配图”。
    对半分后每张分图都只含约一半组，明显不同于装配图。
    N=2 时 half=1，hide_top=最下组、hide_bottom=最上组，与原行为一致（不回归）。
    """
    shots = []
    n = len(sets)
    if n < 2:
        return shots
    half = n // 2
    lower = [s['leaf'] for s in sets[:half]]
    upper = [s['leaf'] for s in sets[half:]]
    # 兜底：n>=2 时两侧理论上都非空，极端情况取端组
    if not lower:
        lower = [sets[0]['leaf']]
    if not upper:
        upper = [sets[-1]['leaf']]
    shots.append({'role': 'hide_top', 'vis': lower, 'dir': down_dir})
    shots.append({'role': 'hide_bottom', 'vis': upper, 'dir': up_dir})
    if n > 2:
        mid = [s['leaf'] for s in sets[1:-1]]
        if mid:
            shots.append({'role': 'hide_both', 'vis': mid, 'dir': down_dir})
    return shots


def export_fe_sets(odb, vp, out_dir, job_name, cfg):
    """导出装配图（8x8cm 等轴测、带 triad）与实体单元组分图（7x7cm、45°）。

    返回 {'assembly': png 或 None, 'sets': [{'name','leaf','role','file'}]}。
    """
    res = {'assembly': None, 'sets': []}
    cfg = cfg or {}
    dpi = int(cfg.get('dpi', 300))
    elev = float(cfg.get('elevation_deg', 45.0))
    zoom = float(cfg.get('zoom', 1.0))
    fit = bool(cfg.get('fit', True))
    asm_fill = float(cfg.get('assembly_fill', 0.90))
    set_fill = float(cfg.get('set_fill', 0.95))
    asm_cm = cfg.get('assembly_cm', [8.0, 8.0])
    set_cm = cfg.get('set_cm', [7.0, 7.0])
    sets = _enum_solid_sets(odb)
    if not sets:
        log('未找到实体单元组，跳过装配图/分图')
        return res
    col = {s['leaf']: s for s in sets}
    all_box = _union_box([s['box'] for s in sets])

    # 1) 装配图：全部可见 + 等轴测（Z 上、X 左上、Y 右下）+ triad
    try:
        _fe_canvas(vp, asm_cm, dpi)
        _show_all(vp)
        _set_legend(vp, OFF)
        _show_triad(vp)
        if not _fe_camera(vp, all_box, (1.0, 1.0, 1.0), zoom):
            vp.view.fitView()
        # 配色放在视角确定之后：实测先配色再摆相机会丢掉颜色
        colored = _color_sets(vp, sets)
        log('单元组着色: %s' % ('OK' if colored else 'FAILED(图仍可导出)'))
        if fit:
            _fe_fit(vp, asm_fill)
        png = os.path.join(out_dir, '%s_assembly.png' % job_name)
        res['assembly'] = _fe_shot(vp, png)
    except Exception as exc:
        log('[WARN] 装配图导出失败(忽略): %s' % exc)

    # 2) 分图：① 俯视看下半 ② 仰视看上半 ③ 俯视看中间内部（>=3 组时）
    t = math.tan(math.radians(max(1.0, min(89.0, elev))))
    h = 1.0 / math.sqrt(2.0)
    down_dir = (h, h, h * t)      # 从上往下 45°
    up_dir = (h, h, -h * t)       # 从下往上 45°
    shots = _plan_fe_set_shots(sets, all_box, down_dir, up_dir)
    for i, shot in enumerate(shots):
        png = os.path.join(out_dir, '%s_set_%d_%s.png' % (
            job_name, i + 1, shot['role']))
        try:
            _fe_canvas(vp, set_cm, dpi)
            n_act = _apply_visible(vp, shot['vis'])
            _set_legend(vp, OFF)
            _hide_triad(vp)
            box = _union_box([col[k]['box'] for k in shot['vis']])
            if not _fe_camera(vp, box, shot['dir'], zoom):
                vp.view.fitView()
            _color_sets(vp, [col[k] for k in shot['vis']])
            if fit:
                _fe_fit(vp, set_fill)
            _fe_shot(vp, png)
            res['sets'].append({'name': '+'.join(shot['vis']),
                                'role': shot['role'], 'file': png,
                                'visible_sets': list(shot['vis']),
                                'active_elements': n_act})
            log('分图 %d: %s -> %s' % (i + 1, shot['role'], png))
        except Exception as exc:
            log('[WARN] 分图 %d 导出失败(忽略): %s' % (i + 1, exc))
    try:
        _show_all(vp)
        _hide_triad(vp)
    except Exception:
        pass
    return res


_HOT_GROUP_CACHE = {}
_IMAGE_TRACE = []
_FS_CFG = {}


def _write_trace(work_dir, odb_path, n_images):
    """自证文件：本次是否真的重导了云图、每阶隐藏了哪一组。"""
    try:
        stamp = os.path.join(work_dir, '_cloud_export.txt')
        rows = ['time: %s' % time.strftime('%Y-%m-%d %H:%M:%S'),
                'build: 2026-12-14x',
                'odb: %s' % odb_path,
                'images: %d' % n_images]
        rows.extend(_IMAGE_TRACE)
        fh = open(stamp, 'wb')
        try:
            fh.write(('\r\n'.join(rows) + '\r\n').encode('utf-8'))
        finally:
            fh.close()
        log('trace -> %s' % stamp)
    except Exception as exc:
        log('[WARN] 写自证文件失败: %s' % exc)


def _set_node_labels(odb, leaf):
    """单元组的节点 label 集合（判断热点归属哪个组用）。"""
    key = (getattr(odb, 'name', ''), leaf)
    if key in _HOT_GROUP_CACHE:
        return _HOT_GROUP_CACHE[key]
    labels = set()
    try:
        inst_name, set_name = leaf.split('.', 1)
        es = odb.rootAssembly.instances[inst_name].elementSets[set_name]
        nodes = None
        try:
            nodes = es.nodes
        except Exception:
            nodes = None
        if nodes is not None and len(nodes):
            for n in nodes:
                labels.add(n.label)
        if not labels:
            for e in es.elements:
                for lb in e.connectivity:
                    labels.add(lb)
    except Exception as exc:
        log('[WARN] 读取单元组节点失败 %s: %s' % (leaf, exc))
    _HOT_GROUP_CACHE[key] = labels
    return labels


def _hot_group_leaf(odb, sets, label, hot):
    """返回包含热点节点的单元组 leaf，即峰值本体，永远禁止隐藏。

    共节点时取包围盒体积最小的一组：内管与上盖在法兰处共节点，
    内管体积小，才是真正承受最大位移的本体。
    """
    if label is None:
        return None

    def _vol(s):
        b = s['box']
        return max(1e-12, (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]))

    # 按包围盒体积从小到大找，第一个命中的即"体积最小的含热点组"，
    # 命中后立即返回，避免为所有大组都构建节点集合。
    ordered = sorted(sets, key=_vol)
    for s in ordered:
        try:
            if label in _set_node_labels(odb, s['leaf']):
                if s['leaf'] != ordered[0]['leaf']:
                    log('热点节点 %s 归属按体积最小取 %s（同类: %s）' % (
                        label, s['leaf'], ','.join([x['leaf'] for x in ordered])))
                return s['leaf']
        except Exception:
            continue
    return None


def _vote_focus_leaf(odb, sets, peaks, keep):
    """1B：用峰值节点(>=99.9%)对**可见组**做多数表决，选出"最红区域所在单元组"。

    共节点时单个热点归属不可靠（44235 落在 UP/TUBE 重叠区），改用全部峰值
    节点投票；只统计可见组，避免把被隐藏的组当成展示目标。返回 (leaf, hit)。
    """
    keepset = set(keep or [])
    lb_list = list(peaks or [])
    best_leaf = None
    best_hit = 0
    for s in sets:
        if s['leaf'] not in keepset:
            continue
        try:
            labs = _set_node_labels(odb, s['leaf'])
        except Exception:
            continue
        hit = 0
        for lb in lb_list:
            if lb in labs:
                hit += 1
        if hit > best_hit:
            best_hit = hit
            best_leaf = s['leaf']
    return best_leaf, best_hit


def _reset_visibility(vp, sets):
    """每阶开头强制恢复全部单元组可见，不复用上一阶的隐藏状态。"""
    try:
        vp.odbDisplay.setValues(
            visibleDisplayGroups=(session.displayGroups['All'],))
        return True
    except Exception as exc:
        log('[WARN] All 显示组不可用(%s)，改按实体单元组重建' % exc)
    if not sets:
        return False
    try:
        if _apply_visible(vp, [s['leaf'] for s in sets]) > 0:
            log('可见性复位：按 %d 个实体单元组重建' % len(sets))
            return True
    except Exception as exc:
        log('[WARN] 重建可见性失败: %s' % exc)
    return False


def _enclosing_sets(sets, hot, hot_leaf):
    """包住热点、但不是峰值本体的单元组（挡在热点外面的壳体）。"""
    out = []
    for s in sets:
        if hot_leaf is not None and s['leaf'] == hot_leaf:
            continue
        b = s['box']
        if (b[0] <= hot[0] <= b[3] and b[1] <= hot[1] <= b[4]
                and b[2] <= hot[2] <= b[5]):
            out.append(s)
    return out


def _reassert_contour(vp, odb, step_name, frame_idx):
    """切换显示组或相机后，Abaqus 可能把 plotState 退回未变形状态；
    这里重新设为「变形云图 + U 幅值」，并刷新到当前模态帧（按序号取帧对象，
    避免 frameId 退化导致 setFrame 静默钳到第 0 帧）。"""
    try:
        vp.odbDisplay.setPrimaryVariable(variableLabel='U', outputPosition=NODAL,
                                         refinement=(INVARIANT, 'Magnitude'))
    except Exception:
        pass
    try:
        vp.odbDisplay.display.setValues(plotState=(CONTOURS_ON_DEF,))
    except Exception as exc:
        log('[WARN] 恢复云图状态失败: %s' % exc)
    if not _set_mode_frame(vp, odb, step_name, frame_idx):
        log('[WARN] 刷新帧失败: frame=%s' % frame_idx)
    return True


def _occluders_along(sets, hot, dvec, forbidden):
    """沿视线 dvec（由热点指向相机）挡在热点前面的单元组。

    Abaqus 里"上盖在腔体上方"这种情况，上盖的包围盒并不包含热点，
    但它确实挡在视线里，所以按「从热点沿视线发出的射线是否穿过该组
    包围盒」判断，而不是三维包含判断。
    """
    nx, ny, nz = dvec
    ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
    d = (nx / ln, ny / ln, nz / ln)
    out = []
    for s in sets:
        if s['leaf'] in forbidden:
            continue
        b = s['box']
        # 热点在盒子内部时藏掉该组会连带藏掉峰值，必须跳过
        if (b[0] <= hot[0] <= b[3] and b[1] <= hot[1] <= b[4]
                and b[2] <= hot[2] <= b[5]):
            continue
        tmin, tmax, hit = 0.0, 1e18, True
        for i in range(3):
            o = hot[i]
            dd = d[i]
            lo, hi = b[i], b[i + 3]
            if abs(dd) < 1e-12:
                if o < lo or o > hi:
                    hit = False
                    break
            else:
                t1 = (lo - o) / dd
                t2 = (hi - o) / dd
                if t1 > t2:
                    t1, t2 = t2, t1
                if t1 > tmin:
                    tmin = t1
                if t2 < tmax:
                    tmax = t2
                if tmin > tmax:
                    hit = False
                    break
        if hit and tmax > 1e-6:
            out.append(s)
    return out


def _fit_plane(points):
    """点云最小二乘平面：返回 (nx, ny, nz, d, rms)，法向朝 +Z。"""
    n = len(points)
    if n < 8:
        return None
    sx = sy = sz = 0.0
    for p in points:
        sx += p[0]
        sy += p[1]
        sz += p[2]
    cx, cy, cz = sx / n, sy / n, sz / n
    m = [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
    for p in points:
        dx, dy, dz = p[0] - cx, p[1] - cy, p[2] - cz
        m[0][0] += dx * dx
        m[0][1] += dx * dy
        m[0][2] += dx * dz
        m[1][1] += dy * dy
        m[1][2] += dy * dz
        m[2][2] += dz * dz
    m[1][0] = m[0][1]
    m[2][0] = m[0][2]
    m[2][1] = m[1][2]
    tr = m[0][0] + m[1][1] + m[2][2]
    # B = tr*I - M，其最大特征向量即 M 的最小特征向量（最小二乘平面法向）
    b = [[(tr if i == j else 0.0) - m[i][j] for j in range(3)] for i in range(3)]
    bi = max(range(3), key=lambda i: abs(b[i][0]) + abs(b[i][1]) + abs(b[i][2]))
    v = [b[bi][0], b[bi][1], b[bi][2]]
    nv = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)
    if nv < 1e-12:
        return None
    v = [v[0] / nv, v[1] / nv, v[2] / nv]
    for _k in range(30):
        w = [0.0, 0.0, 0.0]
        for i in range(3):
            s = 0.0
            for j in range(3):
                s += b[i][j] * v[j]
            w[i] = s
        nw = math.sqrt(w[0] ** 2 + w[1] ** 2 + w[2] ** 2)
        if nw < 1e-12:
            break
        v = [w[0] / nw, w[1] / nw, w[2] / nw]
    nx, ny, nz = v
    if nz < 0:
        nx, ny, nz = -nx, -ny, -nz
    d = -(nx * cx + ny * cy + nz * cz)
    s2 = 0.0
    for p in points:
        t = nx * p[0] + ny * p[1] + nz * p[2] + d
        s2 += t * t
    return (nx, ny, nz, d, math.sqrt(s2 / n))


_PEAK_PATCH_CACHE = {}


def _peak_patch_coords(odb, inst, leaf, peak_label):
    """峰值节点周围一圈邻域节点坐标（含峰值本身），按 (odb,inst,leaf,label) 缓存。

    不再遍历全部单元 connectivity（百万级单元在 Py2.7 下要读几十分钟），
    改为复用已缓存的实例节点坐标表，按到峰值的距离取最近的一批节点。
    leaf 非空时只在本体组内取邻域，避免拿到遮挡壳体的节点。
    """
    key = (getattr(odb, 'name', ''), inst, leaf, peak_label)
    hit = _PEAK_PATCH_CACHE.get(key)
    if hit is not None:
        return hit
    pts = []
    try:
        coords = _instance_node_coords(odb, inst)
        hc = coords.get(peak_label)
        if hc is None or len(hc) < 3:
            _PEAK_PATCH_CACHE[key] = pts
            return pts
        hx, hy, hz = float(hc[0]), float(hc[1]), float(hc[2])
        # 本体组节点标签（leaf 非空时），否则用全实例节点
        labels = None
        if leaf:
            try:
                labels = _set_node_labels(odb, leaf)
            except Exception:
                labels = None
        src = labels if labels else coords.keys()
        dists = []
        for lb in src:
            c = coords.get(lb)
            if c is None or len(c) < 3:
                continue
            dx = float(c[0]) - hx
            dy = float(c[1]) - hy
            dz = float(c[2]) - hz
            dists.append((dx * dx + dy * dy + dz * dz, c))
        dists.sort(key=lambda t: t[0])
        # 取最近 32 个节点（含峰值），构成局部邻域用于平面拟合
        for d2, c in dists[:32]:
            pts.append((float(c[0]), float(c[1]), float(c[2])))
    except Exception as exc:
        log('[WARN] 读取峰值邻域节点失败: %s' % exc)
    _PEAK_PATCH_CACHE[key] = pts
    return pts


def _peak_surface_normal(odb, aimed, hot_leaf):
    """峰值所在表面的单位法向：取峰值节点周围一圈节点拟合最小二乘平面。

    朝向定号（几何判据）：法向取"背离模型包围盒中心"一侧，即从峰值指向模型
    外部。模态振型 U 与 -U 等价，不能用位移向量 uvec 定号。失败返回 None。
    """
    if not aimed:
        return None
    label = aimed.get('label')
    inst = aimed.get('inst')
    hot = aimed.get('hot')
    if label is None or not inst or hot is None:
        return None
    pts = _peak_patch_coords(odb, inst, hot_leaf, label)
    if len(pts) < 8:
        log('[WARN] 峰值邻域节点不足(%d)，无法拟合表面法向' % len(pts))
        return None
    pl = _fit_plane(pts)
    if pl is None:
        log('[WARN] 峰值表面平面拟合失败')
        return None
    nx, ny, nz = pl[0], pl[1], pl[2]
    # 几何定号：法向取背离包围盒中心一侧（从峰值指向模型外部）。
    # 模态振型 U 与 -U 等价，不能用 uvec 定号（符号任意会翻反）。
    ref = None
    cc = aimed.get('center')
    if cc is not None:
        dx, dy, dz = hot[0] - cc[0], hot[1] - cc[1], hot[2] - cc[2]
        dl = math.sqrt(dx * dx + dy * dy + dz * dz)
        if dl > 1e-9:
            ref = (dx / dl, dy / dl, dz / dl)
    if ref is not None:
        dot = nx * ref[0] + ny * ref[1] + nz * ref[2]
        if dot < 0:
            nx, ny, nz = -nx, -ny, -nz
    # 峰值恰在中心时 ref 缺失，保留 _fit_plane 的 +Z 默认朝向
    log('峰值表面法向: n=(%.3f,%.3f,%.3f) rms=%.3f (邻域%d点)' % (
        nx, ny, nz, pl[4], len(pts)))
    return (nx, ny, nz)


def _shell_interface(odb, leaf_a, leaf_b):
    """两壳体组的真实接触面：节点交集 + 拟合平面。"""
    a = _set_node_labels(odb, leaf_a)
    b = _set_node_labels(odb, leaf_b)
    shared = a & b
    if len(shared) < 8:
        return None
    coords = _instance_node_coords(odb, leaf_a.split('.')[0])
    pts = [coords[lb] for lb in shared if coords.get(lb)]
    if len(pts) < 8:
        return None
    pl = _fit_plane(pts)
    if pl is None:
        return None
    return {'plane': pl, 'n_nodes': len(shared)}


def _volume_sides(odb, inst_name, leaf, plane):
    """单元组按分界面分侧的体积（正侧为 V_up）。"""
    nx, ny, nz, d = plane[0], plane[1], plane[2], plane[3]
    coords = _instance_node_coords(odb, inst_name)
    set_name = leaf.split('.', 1)[1]
    es = odb.rootAssembly.instances[inst_name].elementSets[set_name]
    v_up = v_dn = 0.0
    for e in es.elements:
        conn = e.connectivity
        if len(conn) < 4:
            continue
        p = []
        ok = True
        for lb in conn[:4]:
            c = coords.get(lb)
            if c is None:
                ok = False
                break
            p.append(c)
        if not ok:
            continue
        (x1, y1, z1) = p[0]
        (x2, y2, z2) = p[1]
        (x3, y3, z3) = p[2]
        (x4, y4, z4) = p[3]
        ax, ay, az = x2 - x1, y2 - y1, z2 - z1
        bx, by, bz = x3 - x1, y3 - y1, z3 - z1
        cx, cy, cz = x4 - x1, y4 - y1, z4 - z1
        det = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx)
               + az * (bx * cy - by * cx))
        vol = abs(det) / 6.0
        mx = (x1 + x2 + x3 + x4) / 4.0
        my = (y1 + y2 + y3 + y4) / 4.0
        mz = (z1 + z2 + z3 + z4) / 4.0
        if nx * mx + ny * my + nz * mz + d >= 0:
            v_up += vol
        else:
            v_dn += vol
    return v_up, v_dn


def _pick_by_volume(odb, sets, shells, hot_leaf, mode_no):
    """按「壳体接触面 + 峰值组体积分侧」决定隐藏哪一侧壳体。

    内部件体积主要在上侧 -> 藏下壳体；主要在下侧 -> 藏上壳体。
    两侧相差不足 10% 视为跨越分界面，返回空表交给调用方回退。
    """
    peak = [s for s in sets if s['leaf'] == hot_leaf]
    if not peak or len(shells) < 2:
        return []
    itf = None
    for i in range(len(shells)):
        for j in range(i + 1, len(shells)):
            cur = _shell_interface(odb, shells[i]['leaf'], shells[j]['leaf'])
            if cur is None:
                continue
            if itf is None or cur['n_nodes'] > itf[1]['n_nodes']:
                itf = ((shells[i], shells[j]), cur)
    if itf is None:
        log('mode %d: 未找到壳体接触面，交回视线法' % mode_no)
        _IMAGE_TRACE.append('mode %d no interface -> ray' % mode_no)
        return []
    pair, info = itf[0], itf[1]
    pl = info['plane']
    v_up, v_dn = _volume_sides(odb, peak[0]['inst'], peak[0]['leaf'], pl)
    tot = v_up + v_dn
    if tot <= 0:
        return []
    log('mode %d 分界面: 节点 %d 个 法向 (%.3f,%.3f,%.3f) 残差 %.2f；'
        '峰值组体积 上 %.0f / 下 %.0f (%.0f%%)' % (
            mode_no, info['n_nodes'], pl[0], pl[1], pl[2], pl[4],
            v_up, v_dn, 100.0 * v_up / tot))
    _IMAGE_TRACE.append('mode %d volume up=%.0f down=%.0f if_nodes=%d' % (
        mode_no, v_up, v_dn, info['n_nodes']))
    if abs(v_up - v_dn) / tot < 0.10:
        log('mode %d 峰值组跨越分界面（差 %.0f%%），交回视线法' % (
            mode_no, 100.0 * abs(v_up - v_dn) / tot))
        return []
    lower = pair[0] if pair[0]['zmid'] <= pair[1]['zmid'] else pair[1]
    upper = pair[1] if lower is pair[0] else pair[0]
    hide = lower if v_up > v_dn else upper
    log('mode %d 体积偏%s -> 隐藏%s壳体 %s' % (
        mode_no, '上' if v_up > v_dn else '下',
        '下' if hide is lower else '上', hide['leaf']))
    return [hide]


def _sweep_best_view(vp, center, diag, base_dir, png, mode_no, normal=None,
                     focus_box=None):
    """以基准方位（峰值表面法向=几何正面）为中心扫一圈，选“红且居中”的机位。

    方位覆盖基准 ±180°（步长 45°），仰角在基准基础上试 -0.5 / 0 / +0.5 弧度。
    判据：score = ratio_norm - 0.5 * dn（ratio_norm=占比/本批最大值，归一化避免量纲碾压）；
    若传入 normal（峰值表面法向），再加正对奖励 +0.8*max(0, dot(dir, normal))，
    让"红 + 居中 + 正面"才拿高分；硬门槛 ratio<0.3*max_ratio 直接淘汰。

    focus_box 非 None 时启用"隐藏分支面积择优"：额外把目标组最薄轴的 ± 方向
    加入候选（投影面积最大方向），红门槛提到 0.5，判据改为
    score = 0.6*area_norm + 0.4*ratio_norm - 0.4*dn，先保证最红可见、
    再让最红区域所在单元组的展示面积最大。不传 focus_box 的调用（Path B、
    FE 图）行为与原来完全一致。
    """
    bx, by, bz = base_dir
    lxy = math.sqrt(bx * bx + by * by)
    az0 = math.atan2(by, bx) if lxy > 1e-9 else math.atan2(1.0, 1.0)
    el0 = math.atan2(bz, lxy) if lxy > 1e-9 else 0.0
    el_lo, el_hi = math.radians(-89.0), math.radians(89.0)
    temp = []
    for da in range(-180, 180, 45):
        a = az0 + math.radians(da)
        for de in (-0.5, 0.0, 0.5):
            e = el0 + de
            if e > el_hi:
                e = el_hi
            elif e < el_lo:
                e = el_lo
            ce, se = math.cos(e), math.sin(e)
            d = (math.cos(a) * ce, math.sin(a) * ce, se)
            if not _place_camera(vp, center, diag, d, shift=0.0):
                continue
            try:
                vp.view.fitView()
            except Exception:
                pass
            p = os.path.join(os.path.dirname(png),
                             '_rot_%02d_%d_%d.png' % (mode_no, da + 180,
                                                       int((de + 0.5) * 10)))
            try:
                session.printToFile(fileName=native_str(p), format=PNG,
                                    canvasObjects=(vp,))
                temp.append((p, d))
            except Exception as exc:
                log('[WARN] 旋转候选出图失败: %s' % exc)
    # 4A：目标组最薄轴的 ± 方向 = 投影面积最大的方向，补进候选
    fext = None
    if focus_box is not None:
        try:
            fx = abs(float(focus_box[3]) - float(focus_box[0]))
            fy = abs(float(focus_box[4]) - float(focus_box[1]))
            fz = abs(float(focus_box[5]) - float(focus_box[2]))
            if fx > 1e-9 and fy > 1e-9 and fz > 1e-9:
                fext = (fx, fy, fz)
        except Exception:
            fext = None
    if fext is not None:
        axes = [(1.0, 0.0, 0.0, fext[0]), (0.0, 1.0, 0.0, fext[1]),
                (0.0, 0.0, 1.0, fext[2])]
        axes.sort(key=lambda t: t[3])
        ax = axes[0]
        for sgn in (1.0, -1.0):
            d = (ax[0] * sgn, ax[1] * sgn, ax[2] * sgn)
            if not _place_camera(vp, center, diag, d, shift=0.0):
                continue
            try:
                vp.view.fitView()
            except Exception:
                pass
            p = os.path.join(os.path.dirname(png),
                             '_rot_%02d_ax_%d.png' % (mode_no,
                                                      1 if sgn > 0 else 0))
            try:
                session.printToFile(fileName=native_str(p), format=PNG,
                                    canvasObjects=(vp,))
                temp.append((p, d))
            except Exception as exc:
                log('[WARN] 面积候选出图失败: %s' % exc)
    if not temp:
        return base_dir
    stats = _red_centroids([t[0] for t in temp])
    # 本批最大占比：用于归一化与硬门槛
    max_ratio = 0.0
    for p, _d in temp:
        st = stats.get(p)
        if st is not None and st[2] > max_ratio:
            max_ratio = st[2]
    # 目标组投影面积（仅隐藏分支）：area(d)=AB|dz|+BC|dx|+CA|dy|，盒体精确值
    max_area = 0.0
    if fext is not None:
        for p, d in temp:
            a = (fext[0] * fext[1] * abs(d[2])
                 + fext[1] * fext[2] * abs(d[0])
                 + fext[2] * fext[0] * abs(d[1]))
            if a > max_area:
                max_area = a
    # 峰值表面法向（单位向量）：用于"正对"奖励；缺失则不奖励
    nxn = nyn = nzn = 0.0
    has_n = False
    if normal is not None:
        try:
            nxn, nyn, nzn = float(normal[0]), float(normal[1]), float(normal[2])
            nl = math.sqrt(nxn * nxn + nyn * nyn + nzn * nzn)
            if nl > 1e-9:
                nxn, nyn, nzn = nxn / nl, nyn / nl, nzn / nl
                has_n = True
        except Exception:
            has_n = False
    best_score = -1e18
    best_d = base_dir
    best_ratio = -1.0
    best_dn = -1.0
    fb_ratio = -1.0
    fb_d = base_dir
    for p, d in temp:
        st = stats.get(p)
        if st is None:
            continue
        cx, cy, ratio, W, H = st
        if max_ratio <= 0 or cx < 0 or H <= 0:
            continue
        # 最红机位兜底（门槛全灭时用）
        if ratio > fb_ratio:
            fb_ratio = ratio
            fb_d = d
        # 硬门槛：隐藏分支要求 0.5（红必须够多），其他路径沿用 0.3
        gate = 0.5 if fext is not None else 0.3
        if ratio < gate * max_ratio:
            continue
        tx, ty = 0.5 * W, 0.5 * H
        dist = math.sqrt((cx - tx) * (cx - tx) + (cy - ty) * (cy - ty))
        dn = dist / float(H)
        ratio_norm = ratio / max_ratio
        if fext is not None and max_area > 0:
            # 先红后面积：面积为主、红色为辅、居中作惩罚
            a = (fext[0] * fext[1] * abs(d[2])
                 + fext[1] * fext[2] * abs(d[0])
                 + fext[2] * fext[0] * abs(d[1]))
            score = 0.6 * (a / max_area) + 0.4 * ratio_norm - 0.4 * dn
        else:
            score = ratio_norm - 0.5 * dn
            if has_n:
                dot = d[0] * nxn + d[1] * nyn + d[2] * nzn
                if dot > 0.0:
                    score += 0.8 * dot
        if score > best_score:
            best_score = score
            best_d = d
            best_ratio = ratio
            best_dn = dn
    for p, _d in temp:
        try:
            os.remove(p)
        except Exception:
            pass
    # 门槛全部淘汰时回退到"最红"机位；连红都没有则保持基准方位
    if best_score <= -1e17 and fb_ratio > 0:
        best_d = fb_d
        best_ratio = fb_ratio
        log('mode %d 面积/红色门槛下无候选，回退最红机位(r=%.4f)' % (
            mode_no, fb_ratio))
    if fext is not None and best_ratio > 0:
        log('mode %d 面积择优: 目标组盒 %.1fx%.1fx%.1f 最终 r=%.4f 方向=(%.2f,%.2f,%.2f)' % (
            mode_no, fext[0], fext[1], fext[2], best_ratio,
            best_d[0], best_d[1], best_d[2]))
    # 全部被门槛淘汰时（max_ratio<=0），best_d 保持基准方位，安全回退
    if not _place_camera(vp, center, diag, best_d, shift=0.0):
        pass
    try:
        vp.view.fitView()
    except Exception:
        pass
    log('mode %d 方位择优: 基准±180°×仰角3档，max_r=%.4f，最佳 r=%.4f 重心偏差=%.3f score=%.4f' % (
        mode_no, max_ratio, best_ratio, best_dn, best_score))
    return best_d


def _hide_occluders(vp, odb, step_name, hot, hot_leaf, peaks, frame_idx, png,
                    mode_no, r0, base_normal=None):
    """只隐藏包住热点的外壳组，绝不隐藏任何含峰值节点的组。

    峰值本体始终可见，因此不会出现「藏掉峰值后换一块区域当最大值」。
    返回 'occluder_top'/'occluder_bottom'，无需隐藏时返回 None。
    """
    sets = _enum_solid_sets(odb)
    if len(sets) < 2:
        _IMAGE_TRACE.append('mode %d hide=NONE (solid sets=%d)' % (mode_no, len(sets)))
        return None
    forced = [str(x) for x in (_FS_CFG.get('hide_sets') or [])]
    # 禁藏集合：含任一旁峰节点（>=99.9% 峰值）的单元组，外加峰值本体
    forbidden = set()
    if hot_leaf:
        forbidden.add(hot_leaf)
    # 只有"多数峰值节点"落在某组内，才认为该组是峰值本体；
    # 仅共缝接触（少量共用节点）不应把整块壳体列为禁藏。
    lb_list = list(peaks or [])
    if len(lb_list) >= 2:
        for s in sets:
            if s['leaf'] in forbidden:
                continue
            try:
                labs = _set_node_labels(odb, s['leaf'])
            except Exception:
                continue
            hit = 0
            for lb in lb_list:
                if lb in labs:
                    hit += 1
            if hit * 2 > len(lb_list):
                forbidden.add(s['leaf'])
    if not forbidden and not forced:
        log('[WARN] mode %d 无法确定峰值所在组，为避免藏掉峰值，保持整机外观' % mode_no)
        _IMAGE_TRACE.append('mode %d hide=NONE (peak group unknown)' % mode_no)
        return None
    up_choice = None
    hx = hy = 1.0 / math.sqrt(2.0)
    if forced:
        wanted = set(x.upper() for x in forced)
        occ = [s for s in sets
               if (s['leaf'].split('.')[-1].upper() in wanted
                   or s['leaf'].upper() in wanted)
               and s['leaf'] not in forbidden]
        log('mode %d: 按指定 hide_sets 隐藏 %s' % (
            mode_no, ','.join([s['leaf'] for s in occ]) or '(无可隐藏)'))
    else:
        occ = []
        shells = [s for s in sets if s['leaf'] not in forbidden]
        if hot is not None:
            cbox = _union_box([s['box'] for s in sets])
            cc = _box_center_diag(cbox)[0] if cbox is not None else None
            if cc is not None:
                vx, vy = hot[0] - cc[0], hot[1] - cc[1]
                ln = math.sqrt(vx * vx + vy * vy)
                if ln > 1e-6:
                    hx, hy = vx / ln, vy / ln
            # 外表面闸门：热点不落在任何其它组的包围盒内 -> 峰值在壳体外部
            inside = []
            for s in sets:
                if s['leaf'] in forbidden:
                    continue
                b = s['box']
                if (b[0] <= hot[0] <= b[3] and b[1] <= hot[1] <= b[4]
                        and b[2] <= hot[2] <= b[5]):
                    inside.append(s)
            if not inside:
                log('mode %d: 峰值不在任何壳体组内，保持整机外观' % mode_no)
                _IMAGE_TRACE.append('mode %d hide=NONE (peak outside shell)' % mode_no)
                return None
            log('mode %d: 峰值位于 %s 包围盒内 -> 判为内部峰值' % (
                mode_no, ','.join([s['leaf'] for s in inside])))
            # 内部峰值：按「壳体接触面 + 内部件体积分侧」决定藏哪一侧壳体
            occ = _pick_by_volume(odb, sets, shells, hot_leaf, mode_no)
        if not occ:
            # 体积法无法判定（跨界面/无接触面）时，回退到视线遮挡
            best = None
            for up_try in (True, False):
                dvec = (hx, hy, 1.0 if up_try else -1.0)
                cand = _occluders_along(sets, hot, dvec, forbidden)
                if cand and (best is None or len(cand) < len(best[0])):
                    best = (cand, up_try)
            if best is not None:
                occ, up_choice = best
                log('mode %d: 视线遮挡组 %s（%s），禁藏 %s' % (
                    mode_no, ','.join([s['leaf'] for s in occ]),
                    '上往下' if up_choice else '下往上',
                    ','.join(sorted(forbidden))))
        if not occ:
            # 朝外看没有东西挡着：若热点仍被某个外壳组的包围盒裹住，
            # 说明它在腔体内部，需要去掉这层外壳；否则保持整机外观。
            occ = [s for s in _enclosing_sets(sets, hot, None)
                   if s['leaf'] not in forbidden]
            if occ:
                log('mode %d: 热点被 %s 包裹，隐藏该外壳组' % (
                    mode_no, ','.join([s['leaf'] for s in occ])))
    if not occ:
        log('mode %d: 无可隐藏的遮挡组（峰值在自身表面或受禁藏保护），保持整机外观'
            % mode_no)
        _IMAGE_TRACE.append('mode %d hide=NONE (no occluder outside %s)'
                            % (mode_no, ','.join(sorted(forbidden))))
        return None
    hid = set([s['leaf'] for s in occ])
    keep = [s['leaf'] for s in sets if s['leaf'] not in hid]
    _IMAGE_TRACE.append('mode %d occ=%s keep=%s' % (
        mode_no, ','.join([s['leaf'] for s in occ]), ','.join(keep)))
    if not keep:
        _IMAGE_TRACE.append('mode %d hide=NONE (occluders cover all sets)' % mode_no)
        return None
    nvis = _apply_visible(vp, keep)
    # -1 表示“可见单元数查询失败”，不是“没有可见单元”，不能据此回退
    if nvis == 0:
        log('[WARN] mode %d 隐藏遮挡组后无可见单元，恢复整机外观' % mode_no)
        _IMAGE_TRACE.append('mode %d hide=NONE (apply_visible=0)' % mode_no)
        _reset_visibility(vp, sets)
        return None
    log('mode %d 应用可见组: keep=%s (nvis=%s)' % (mode_no, ','.join(keep), nvis))
    box = _union_box([s['box'] for s in sets if s['leaf'] not in hid])
    # 1B：多数表决确定展示目标组（必须可见），供面积择优使用
    focus_leaf, focus_hit = _vote_focus_leaf(odb, sets, peaks, keep)
    if focus_leaf is None and hot_leaf in keep:
        focus_leaf = hot_leaf
        focus_hit = 0
    focus_box = None
    for s in sets:
        if s['leaf'] == focus_leaf:
            focus_box = s['box']
            break
    if focus_box is not None:
        log('mode %d 面积择优目标组: %s（峰值命中 %d/%d）' % (
            mode_no, focus_leaf, focus_hit, len(peaks or [])))
    z_lo = 1e30
    z_hi = -1e30
    for s in sets:
        if s['box'][2] < z_lo:
            z_lo = s['box'][2]
        if s['box'][5] > z_hi:
            z_hi = s['box'][5]
    up = True if hot is None else ((z_hi - hot[2]) <= (hot[2] - z_lo))
    if up_choice is not None:
        up = up_choice
    elif occ and hot is not None:
        # 藏的是上方壳体 -> 从上方看；否则从下方看
        _zsum = 0.0
        for s in occ:
            _zsum += s['zmid']
        hz = _zsum / float(len(occ))
        up = hz > hot[2]
    # 基准方位：峰值表面法向提供水平方位，垂直方向与"被隐藏壳体"耦合；
    # 法向缺失时退化为"从热点所在一侧看"。目标点落在峰值上，峰值居中。
    cn, cdiag = _box_center_diag(box)
    if base_normal is not None and hot is not None:
        # 以真实表面法向为基准方向（保留 nz），让最红区域能正面朝向镜头。
        # 隐藏壳体只是为了把它露出来，不再用固定 vz=±0.6 把视角掰离真实法向。
        nx, ny, nz = base_normal
        nl = math.sqrt(nx * nx + ny * ny + nz * nz)
        if nl > 1e-9:
            direction = (nx / nl, ny / nl, nz / nl)
        else:
            direction = (hx, hy, 0.4 if up else -0.4)
        vc = hot
    else:
        direction = (hx, hy, 0.4 if up else -0.4)
        vc = cn
        if cn is not None and hot is not None:
            vc = (0.6 * cn[0] + 0.4 * hot[0],
                  0.6 * cn[1] + 0.4 * hot[1],
                  0.6 * cn[2] + 0.4 * hot[2])
    placed = False
    if cn is not None and cdiag > 0:
        # up=None 让 _place_camera 依据方向自动选 up，避免近正法向时 up 与视线平行退化
        placed = _place_camera(vp, vc, cdiag, direction, up=None, shift=0.0)
    if not placed:
        _fe_camera(vp, box, direction, 1.0)
    _reassert_contour(vp, odb, step_name, frame_idx)
    try:
        vp.view.fitView()
    except Exception:
        pass
    # 隐藏并露出最大位移后，再做一次多角度旋转：先保证最红可见，再让目标组正对镜头
    if placed and vc is not None:
        _sweep_best_view(vp, vc, cdiag, direction, png, mode_no,
                         normal=base_normal, focus_box=focus_box)
    session.printToFile(fileName=native_str(png), format=PNG, canvasObjects=(vp,))
    r1 = _red_ratios([png]).get(png)
    log('mode %d: 隐藏遮挡组 %s（从热点%s方看），红色占比 %s -> %s' % (
        mode_no, ','.join([s['leaf'] for s in occ]),
        '上' if up else '下', r0, r1))
    _IMAGE_TRACE.append('mode %d hide=%s r0=%s r1=%s' % (
        mode_no, ','.join([s['leaf'] for s in occ]), r0, r1))
    # 回退保护只在"整机外观本来就有红"时才生效：r0<=red_min 说明整机外观
    # 也几乎没红，此时隐藏后占比低不是"隐藏害的"，不应撤销隐藏。
    red_min = float(_FS_CFG.get('red_ratio_min', 0.002))
    if r0 is not None and r0 > red_min and r1 is not None and r1 < r0 * 0.9:
        log('[WARN] mode %d 隐藏后红色明显变少(r0=%.4f r1=%.4f)，恢复整机外观' % (
            mode_no, r0, r1))
        _IMAGE_TRACE.append('mode %d hide=%s REVERTED (red down)'
                            % (mode_no, ','.join([s['leaf'] for s in occ])))
        _reset_visibility(vp, sets)
        _reassert_contour(vp, odb, step_name, frame_idx)
        try:
            vp.view.fitView()
        except Exception:
            pass
        session.printToFile(fileName=native_str(png), format=PNG, canvasObjects=(vp,))
        return None
    return 'occluder_top' if up else 'occluder_bottom'

def export_images(model, odb_path, step_name, frames, out_dir, job_name, layout=None):
    """尽力导出 FE 模型图与模态云图；失败不影响求解结果。
    layout: job.json 的 image_layout（默认 11x6cm 画布，模型+图例同画布定位）。"""
    layout = _merge_layout(layout)
    images = {'fe_model': None, 'assembly': None, 'fe_sets': [], 'modes': {}}
    if 'Viewport: 1' in session.viewports.keys():
        vp = session.viewports['Viewport: 1']
    else:
        vp = session.Viewport(name='Viewport: 1', origin=(0, 0),
                              width=120, height=80)
    try:
        # 用 session.openOdb 打开，odb 才会注册到 session，viewport 才能直接显示
        odb = None
        try:
            odb = session.openOdb(name=native_str(odb_path), readOnly=True)
        except Exception as exc:
            log('[WARN] session.openOdb 失败(%s)，改用 odbAccess' % exc)
            from odbAccess import openOdb
            odb = openOdb(native_str(odb_path), readOnly=True)
        # CAE/Viewer 懒加载可视化模块：不导入时视口不接受 Odb 作为 displayedObject
        try:
            import visualization  # noqa: F401
            log('visualization module loaded')
        except Exception as exc:
            log('[WARN] import visualization 失败: %s' % exc)
        log('odb type=%s, session odbs=%s, viewport type=%s' % (
            type(odb).__name__, list(session.odbs.keys()) if hasattr(session, 'odbs') else '?',
            type(vp).__name__))
        _log_odb_inventory(odb)
        try:
            vp.setValues(displayedObject=odb)
        except Exception as exc:
            log('[WARN] displayedObject=odb 失败: %s；尝试 odb.rootAssembly' % exc)
            vp.setValues(displayedObject=odb.rootAssembly)
        vp.odbDisplay.setFrame(step=0, frame=0)
        vp.makeCurrent()
        # 视口像素尺寸必须等于输出图片像素尺寸：图例位置按视口百分比定位，
        # 两者不一致会导致图例被系统性缩放+偏移（实测 +17% 偏移、0.63 倍比例），
        # 表现为 legendPosition 怎么调都贴不到画布边缘。
        try:
            vp.setValues(origin=(0, 0), width=1800, height=1320)
        except Exception as exc:
            log('[WARN] 设置 FE 视口尺寸失败: %s' % exc)
        session.printOptions.setValues(vpDecorations=OFF)
        session.pngOptions.setValues(imageSize=(1800, 1320))  # 9:6.6，与报告图框一致
        _hide_triad(vp)
        # FE 模型页：装配图 + 实体单元组分图（每个单元组一种颜色）
        try:
            vp.odbDisplay.display.setValues(plotState=(UNDEFORMED,))
            _apply_feature_edges(vp)
            fe = export_fe_sets(odb, vp, out_dir, job_name, layout.get('fe_sets'))
            images['assembly'] = fe.get('assembly')
            images['fe_sets'] = fe.get('sets') or []
            images['fe_model'] = fe.get('assembly')
        except Exception as exc:
            log('FE 模型图/分图导出失败(忽略): %s' % exc)
        if not images.get('fe_model'):
            # 兜底：老的单张 FE 模型图
            try:
                _fe_canvas(vp, (9.0, 6.6), 300)
                _show_all(vp)
                _hide_triad(vp)
                _set_legend(vp, OFF)
                vp.view.fitView()
                png = os.path.join(out_dir, '%s_fe.png' % job_name)
                _fe_shot(vp, png)
                images['fe_model'] = png
            except Exception as exc:
                log('FE 模型图导出失败(忽略): %s' % exc)
        # FE 页为了区分单元组把 colorMode 切到 SET_MAP_COLORS，云图前必须切回默认配色，
        # 否则部分版本会把云图渲染成单元组单色（位移看起来“没显示”）
        try:
            vp.setColor(colorMapping=vp.colorMappings['Default'])
            log('配色已切回默认(colorMode=%s)' % vp.colorMode)
        except Exception as exc:
            log('[WARN] 切回默认配色失败: %s' % exc)
        vp.odbDisplay.display.setValues(plotState=(CONTOURS_ON_DEF,))
        _apply_feature_edges(vp)
        _hide_triad(vp)
        # 模态图：固定画布（默认 11cm x 6cm），模型与图例在同一画布内精准定位，
        # 每阶只导出一张图，不再单独截图例再外部拼图。
        cw, ch = layout['canvas_cm']
        dpi = layout['dpi']
        px_w = max(1, int(round(cw / 2.54 * dpi)))
        px_h = max(1, int(round(ch / 2.54 * dpi)))
        try:
            session.pngOptions.setValues(imageSize=(px_w, px_h))
            log('modal canvas: %.1f x %.1f cm (%d dpi) -> %d x %d px' % (
                cw, ch, dpi, px_w, px_h))
        except Exception as exc:
            log('[WARN] 设置模态图 pngOptions 失败: %s' % exc)
        fs_cfg = layout.get('fe_sets') or {}
        _FS_CFG.clear()
        _FS_CFG.update(fs_cfg)
        # 工作目录里的 _hide_sets.txt：手工指定每阶要隐藏的单元组（GUI 重建
        # job.json 也不会丢），一行一组，逗号或换行分隔，# 开头为注释。
        try:
            hs_path = os.path.join(out_dir, '_hide_sets.txt')
            if os.path.isfile(hs_path):
                fh = open(hs_path, 'rb')
                try:
                    raw = fh.read().decode('utf-8', 'ignore')
                finally:
                    fh.close()
                names = []
                for ln in raw.replace(';', ',').replace('\r', '\n').split('\n'):
                    for part in ln.split(','):
                        part = part.strip()
                        if part and not part.startswith('#'):
                            names.append(part)
                if names:
                    _FS_CFG['hide_sets'] = names
                    log('读取 _hide_sets.txt：%s' % ','.join(names))
        except Exception as exc:
            log('[WARN] 读取 _hide_sets.txt 失败: %s' % exc)
        # 配置里的 frame 编号可能与本 ODB 不一致；对不上时按末 N 帧重映射，
        # 帧数确实不够则打 ERROR 说明 ODB 不含模态结果（不再静默出重复图）。
        frames = _remap_frames(odb, step_name, frames)
        for mode_no, frame_idx in frames:
            _IMAGE_TRACE.append('mode %s frame=%s begin' % (mode_no, frame_idx))
            try:
                if not _set_mode_frame(vp, odb, step_name, frame_idx):
                    log('[WARN] mode %d 切帧失败(frame=%s)，仍尝试出图' % (mode_no, frame_idx))
                if not _reset_visibility(vp, _enum_solid_sets(odb)):
                    log('[ERROR] mode %d 无法恢复全部单元组显示，跳过该阶出图' % mode_no)
                    raise RuntimeError('visibility reset failed')
                # 每阶都把最红（位移最大）区域转到正面；必要时隐藏遮挡部件
                aimed = None
                try:
                    aimed = _aim_at_max_disp(vp, odb, step_name, frame_idx)
                except Exception as exc:
                    log('[WARN] 对准最大位移区域失败(忽略): %s' % exc)
                _hide_triad(vp)
                # 红色占比统计与多视角择优必须在“关闭图例”时进行，
                # 否则图例里的红/橙色会污染红色占比判定。
                _set_legend(vp, OFF)
                _reassert_contour(vp, odb, step_name, frame_idx)
                try:
                    vp.view.fitView()
                except Exception as exc:
                    log('[WARN] fitView 失败: %s' % exc)
                png = os.path.join(out_dir, '%s_mode_%02d.png' % (job_name, mode_no))
                session.printToFile(fileName=native_str(png), format=PNG, canvasObjects=(vp,))
                hidden_side = None
                r0 = None
                try:
                    r0 = _red_ratios([png]).get(png)
                    log('red ratio of mode %d: %s' % (mode_no, r0))
                except Exception as exc:
                    log('[WARN] 红色占比统计失败(忽略): %s' % exc)
                # 先锁定该阶峰值本体（禁藏），再只隐藏包住热点的外壳组；
                # 峰值本体始终可见，绝不会「藏掉峰值后换一块区域当最大值」。
                red_min = float(fs_cfg.get('red_ratio_min', 0.002))
                use_vis = bool(fs_cfg.get('use_visibility', False))
                try:
                    hot_pt = (aimed or {}).get('hot')
                    hot_lb = (aimed or {}).get('label')
                    base_normal = None
                    _IMAGE_TRACE.append('mode %d aimed=%s hot=%s peaks=%d' % (
                        mode_no, aimed is not None, hot_pt,
                        len((aimed or {}).get('peaks') or [])))
                    if hot_pt is not None or _FS_CFG.get('hide_sets'):
                        hot_leaf = None
                        if hot_pt is not None:
                            hot_leaf = _hot_group_leaf(odb, _enum_solid_sets(odb),
                                                       hot_lb, hot_pt)
                        if aimed is not None:
                            base_normal = _peak_surface_normal(odb, aimed, hot_leaf)
                        allow = True
                        if use_vis and r0 is not None and r0 >= red_min:
                            allow = False
                            log('mode %d 红色区域可见(r=%.4f)，不隐藏' % (mode_no, r0))
                        if allow:
                            peaks = (aimed or {}).get('peaks') or []
                            log('mode %d 峰值本体: %s，峰值节点 %d 个' % (
                                mode_no, hot_leaf, len(peaks)))
                            hidden_side = _hide_occluders(vp, odb, step_name, hot_pt,
                                                          hot_leaf, peaks, frame_idx,
                                                          png, mode_no, r0,
                                                          base_normal=base_normal)
                except Exception as exc:
                    log('[WARN] 遮挡判定失败(忽略): %s' % exc)
                    _IMAGE_TRACE.append('mode %d hide ERROR: %s' % (mode_no, exc))
                    try:
                        _reset_visibility(vp, _enum_solid_sets(odb))
                        _reassert_contour(vp, odb, step_name, frame_idx)
                        vp.view.fitView()
                    except Exception:
                        pass
                try:
                    better = False
                    if hidden_side is not None:
                        log('mode %d 已隐藏单元组，跳过多视角择优（隐藏分支已择优）' % mode_no)
                    elif aimed is not None and base_normal is not None:
                        # 无隐藏（峰值在外表面）：沿峰值表面法向做正面择优，
                        # 保证最红区域正对镜头且居中
                        _sweep_best_view(vp, aimed['hot'], aimed['diag'],
                                         base_normal, png, mode_no,
                                         normal=base_normal)
                        better = True
                    elif aimed is not None:
                        if r0 is not None and r0 < 0.002:
                            better = _best_candidate_view(vp, aimed, out_dir, mode_no, r0)
                    else:
                        # 读不到位移场时也要换角度：用当前相机推算中心与对角线
                        base = _camera_center_diag(vp)
                        if base:
                            log('no aim info, trying candidate views around model center')
                            better = _best_candidate_view(
                                vp, {'center': base[0], 'diag': base[1]},
                                out_dir, mode_no, r0 if r0 is not None else -1.0)
                    if better:
                        try:
                            vp.view.fitView()
                        except Exception:
                            pass
                        log('mode %d view changed to a better candidate' % mode_no)
                except Exception as exc:
                    log('[WARN] 多视角择优失败(忽略): %s' % exc)
                    try:
                        import traceback
                        log(traceback.format_exc())
                    except Exception:
                        pass
                # 视角确定后，锁定模型摆放 + 图例位置，导出最终单张图（覆盖上面的占位图）
                _apply_mode_layout(vp, layout)
                session.printToFile(fileName=native_str(png), format=PNG, canvasObjects=(vp,))
                # 统一取景：让可见内容占画布高度约 85%，四阶图比例一致
                _fit_fill(vp, png, right=True)
                images['modes'][str(mode_no)] = png
                images.setdefault('mode_hidden', {})[str(mode_no)] = hidden_side
                log('exported %s' % png)
                try:
                    rf = _red_ratios([png]).get(png)
                    if rf is not None and rf < 0.001:
                        log('[WARN] mode %d 最终图没有可见云图色带(r=%.4f)，请检查 U 场与 plotState'
                            % (mode_no, rf))
                except Exception:
                    pass
                _set_legend(vp, OFF)
            except Exception as exc:
                log('模态 %d 图导出失败(忽略): %s' % (mode_no, exc))
                _IMAGE_TRACE.append('mode %s EXPORT ERROR: %s' % (mode_no, exc))
                try:
                    import traceback as _tb
                    _IMAGE_TRACE.append(_tb.format_exc().strip().split('\n')[-1])
                except Exception:
                    pass
        odb.close()
    except Exception as exc:
        log('云图显示失败(忽略): %s' % exc)
        _IMAGE_TRACE.append('EXPORT FATAL: %s' % exc)
    _IMAGE_TRACE.append('modes exported: %d, fe_sets: %d'
                        % (len(images.get('modes') or {}), len(images.get('fe_sets') or [])))
    return images


def images_only(job, work_dir):
    """只从已有 ODB 导云图，不重新求解。"""
    res_path = os.path.join(work_dir, 'abaqus_result.json')
    if not os.path.exists(res_path):
        log('[ERROR] 缺少 abaqus_result.json，无法只导出云图')
        return 4
    res = load_json(res_path)
    # A：结果必须属于当前 INP，否则说明工作目录/备份里是别的项目的结果
    if not same_inp(job.get('input_inp'), res.get('input_inp')):
        log('[ERROR] 结果与当前 INP 不一致：结果来自「%s」，当前 INP 为「%s」。'
            '请先对当前项目重新求解，不要直接复用其它项目的结果。' % (
                res.get('input_inp'), job.get('input_inp')))
        return 5
    job_name = native_str(res.get('job_name') or job.get('job', {}).get('name', 'MODAL_AUTO'))
    odb_path = os.path.join(work_dir, job_name + '.odb')
    if not os.path.exists(odb_path):
        log('[ERROR] 找不到 ODB: %s' % odb_path)
        return 4
    sel = res.get('selected') or []
    if not sel:
        log('[ERROR] abaqus_result.json 中没有有效模态，先完成求解')
        return 4
    frames = [(int(m['mode']), int(m['frame_index'])) for m in sel]
    log('images-only: odb=%s frames=%s' % (odb_path, frames))
    res['images'] = export_images(None, odb_path, res.get('step_name'), frames,
                                  work_dir, job_name, layout=job.get('image_layout'))
    dump_json(res_path, res)
    img = res.get('images') or {}
    n_modes = len(img.get('modes') or {}) if isinstance(img, dict) else 0
    if n_modes <= 0:
        log('[ERROR] 没有任何模态云图导出成功：报告不会重建，避免沿用旧图。')
        _write_trace(work_dir, odb_path, 0)
        return 6
    # 自证文件：本次是否真的重导了云图、每阶藏了哪一组（供排查“报告没变化”）
    _write_trace(work_dir, odb_path, n_modes)
    log('images-only done -> %s' % res_path)
    return 0


def _close_odbs():
    """退出前关闭所有 ODB。os._exit 会跳过 Abaqus 的清理，未关闭的 ODB 会被
    标记为“写入中”，之后用 odbAccess / 查看器打开会报 WipReporter != 0。"""
    try:
        for name in list(getattr(session, 'odbs', {}).keys()):
            try:
                session.odbs[name].close()
            except Exception:
                pass
    except Exception:
        pass
    if mdb is None:
        return
    try:
        for name in list(mdb.jobs.keys()):
            try:
                odb = getattr(mdb.jobs[name], 'odb', None)
                if odb is not None:
                    odb.close()
            except Exception:
                pass
    except Exception:
        pass


def main():
    global LOG_FILE
    argv = sys.argv[1:]
    job_path = get_arg(argv, '--job', os.path.join(SCRIPT_DIR, 'job.json'))
    if not os.path.exists(job_path):
        # 路径敲错或 job.json 被移动时，回退到脚本目录/当前目录
        for cand in (os.path.join(SCRIPT_DIR, 'job.json'),
                     os.path.join(os.getcwd(), 'job.json')):
            if os.path.exists(cand):
                job_path = cand
                break
    if not os.path.exists(job_path):
        print('[ERROR] job.json not found')
        return 2
    job = load_json(job_path)
    # 路径一律先用 unicode 判断/创建（Py2 下走 Windows 宽字符 API，中文路径可靠），
    # 交给 Abaqus API 时再用 native_path() 转成短路径/本地编码的 str
    work_dir_text = os.path.abspath(job['work_dir'].replace('\\', '/'))
    if not os.path.exists(work_dir_text):
        os.makedirs(work_dir_text)
    work_dir = native_path(work_dir_text)
    LOG_FILE = os.path.join(work_dir, 'abaqus_modal_run.log')
    # Abaqus 作业文件生成在 CAE 当前目录，切到 work_dir 保证 odb/dat 落在同一处
    os.chdir(work_dir)
    log('==== run %s (cwd=%s) ====' % (time.strftime('%Y-%m-%d %H:%M:%S'), os.getcwd()))
    log('Abaqus version: %s (python %s)' % (get_version(), sys.version.split()[0]))
    log('CAE-AI build 2026-12-14x (abaqus_modal)')

    if '--images-only' in argv:
        try:
            return images_only(job, work_dir)
        except Exception:
            import traceback
            log('[ERROR] images-only 异常:\n%s' % traceback.format_exc())
            return 1

    upgrade = job.get('upgrade', {})
    rep_path = os.path.join(work_dir, 'upgrade_report.json')

    # 优先用 job.input_inp（GUI 选择的文件），否则退回 work_dir 里的约定文件名
    model_inp = None
    model_inp_text = None
    input_inp = job.get('input_inp') or u''
    if input_inp:
        cand_text = os.path.abspath(input_inp.replace('\\', '/'))
        if os.path.exists(cand_text):
            model_inp_text = cand_text
            model_inp = native_path(cand_text)
        else:
            # 中文文件名可能因空格（半角/全角）差异或编码问题判断失败，
            # 再按"去掉所有空白后同名"在该目录里找一次
            cand_dir = os.path.dirname(cand_text)
            key = re.sub(r'\s+', '', os.path.splitext(os.path.basename(cand_text))[0]).lower()
            if os.path.isdir(cand_dir):
                for fn in os.listdir(cand_dir):
                    fn = _to_text(fn)
                    if not fn.lower().endswith('.inp'):
                        continue
                    if re.sub(r'\s+', '', os.path.splitext(fn)[0]).lower() == key:
                        model_inp_text = os.path.join(cand_dir, fn)
                        model_inp = native_path(model_inp_text)
                        log(u'[WARN] job.input_inp 不存在，按文件名匹配到: %s' % fn)
                        break
            if model_inp is None:
                log(u'[WARN] job.input_inp 不存在: %s' % cand_text)
    if model_inp is None:
        for name in ('model_c3d10.inp', 'model_c3d4.inp'):
            cand = os.path.join(work_dir, name)
            if os.path.exists(cand):
                model_inp = cand
                model_inp_text = _to_text(cand)
                break

    if model_inp is None:
        msg = (u'找不到 INP: job.input_inp=%s，且 work_dir 下没有 model_c3d10.inp / '
               u'model_c3d4.inp: %s。请检查 job.json。' % (_to_text(input_inp), _to_text(work_dir)))
        log(msg)
        dump_json(os.path.join(work_dir, 'abaqus_result.json'),
                  {'ok': False, 'stage': 'precheck', 'message': msg,
                   'work_dir': work_dir})
        return 4

    rep = {}
    if os.path.exists(rep_path):
        rep = load_json(rep_path)
    else:
        log(u'[WARN] 未找到 upgrade_report.json，跳过升阶门禁，直接求解 %s' % _to_text(model_inp))

    if upgrade.get('enabled', True) and rep and not rep.get('gate', {}).get('gate_ok'):
        msg = u'升阶节点门禁未通过: %s' % _to_text(rep.get('gate', {}).get('reason'))
        log(msg)
        dump_json(os.path.join(work_dir, 'abaqus_result.json'),
                  {'ok': False, 'stage': 'gate', 'message': msg})
        if upgrade.get('hypermesh_fallback', True):
            log('请改用 HyperMesh 升阶后重跑；或设置 upgrade.enabled=false 用 C3D4 求解')
        return 5

    qg = rep.get('quality_gate', {})
    if qg.get('status') == 'warn':
        log('[WARN] 网格质量存在超限单元(建议局部重建)，继续求解；详见 upgrade_report.json')

    model_name = 'MODAL_MODEL'
    if model_name in mdb.models.keys():
        del mdb.models[model_name]
    # 中文路径交给 Abaqus(Py2) 时可能静默读不到内容（导入结果为空模型），
    # 8.3 短名也常被禁用，因此用宽字符 API 把 INP 复制成纯 ASCII 文件名导入
    import_path = model_inp
    copied_src = None
    if not is_ascii_path(model_inp_text):
        copied_src = ascii_work_copy(model_inp_text, work_dir,
                                     _to_text(job.get('temp_dir') or u''))
        if copied_src:
            import_path = native_str(copied_src)
            log(u'[INFO] INP 路径含中文，已复制为 ASCII 路径导入: %s' % _to_text(import_path))
        else:
            log(u'[WARN] 无法创建 ASCII 副本，仍用原路径导入（可能得到空模型）')
    log(u'import %s' % _to_text(import_path))
    t0 = time.time()
    prev_cwd = os.getcwd()
    inp_dir = os.path.dirname(model_inp)
    try:
        # Abaqus 里 *INCLUDE 的相对路径以当前目录为基准，先切到 INP 所在目录
        if inp_dir and os.path.isdir(inp_dir):
            os.chdir(inp_dir)
        model = mdb.ModelFromInputFile(name=model_name,
                                       inputFileName=native_str(import_path))
    finally:
        try:
            os.chdir(prev_cwd)
        except Exception:
            pass
    log('import done (%.1fs)' % (time.time() - t0))
    convert_quadratic(model)

    stats = {'import_seconds': round(time.time() - t0, 1)}
    try:
        insts = as_list(model.rootAssembly.instances)
        stats['instances'] = len(insts)
        inst = insts[0]
        stats['nodes'] = len(inst.nodes)
        stats['elements'] = len(inst.elements)
    except Exception as exc:
        log('读取网格统计失败(忽略): %s' % exc)

    # 升阶后的网格质量检查：只提示不阻断
    try:
        stats['mesh_quality'] = check_mesh_quality(model, job.get('quality') or {})
    except Exception as exc:
        log('[WARN] 网格质量统计失败(忽略): %s' % exc)

    if not stats.get('elements'):
        # 空模型继续求解只会得到无意义的报错，这里直接停下并给出 INP 诊断信息
        size = -1
        try:
            size = os.path.getsize(model_inp_text)
        except Exception:
            pass
        head = u''
        try:
            with open(import_path, 'rb') as f:
                head = _to_text(f.read(2048))
        except Exception:
            pass
        log(u'[ERROR] 模型中没有单元（INP 大小 %d 字节，INP 目录 %s）' % (size, _to_text(inp_dir)))
        log(u'INP 开头内容:\n%s' % head)
        dump_json(os.path.join(work_dir, 'abaqus_result.json'),
                  {'ok': False, 'stage': 'import_empty', 'input_inp': model_inp,
                   'message': 'INP 未包含网格：可能不是完整模型，或 *INCLUDE 子文件找不到'})
        return 4

    modal = job['modal']
    analysis_type = str(modal.get('analysis_type') or 'free').lower()
    if analysis_type not in ('free', 'constrained'):
        analysis_type = 'free'
    log('分析类型: %s' % ('约束模态' if analysis_type == 'constrained' else '自由模态'))
    adjust_constraints(model, analysis_type)
    step_name = native_str(modal.get('step_name', 'Modal'))
    num_eigen = int(modal.get('num_eigen', 16))
    existing = None
    for sname in model.steps.keys():
        try:
            st = model.steps[sname]
        except Exception:
            continue
        if hasattr(st, 'eigensolver') and hasattr(st, 'numEigen'):
            existing = (sname, st)
            break
    if existing is not None:
        # inp 自带频率步时直接沿用，避免在模型中再叠加一个频率步导致求解器异常
        step_name = native_str(existing[0])
        try:
            num_eigen = int(existing[1].numEigen)
        except Exception:
            pass
        log('使用模型自带频率步 %s numEigen=%d eigensolver=%s' % (
            step_name, num_eigen, existing[1].eigensolver))
    else:
        solver = setup_step(model, step_name, num_eigen, modal)
        log('FrequencyStep %s numEigen=%d eigensolver=%s' % (step_name, num_eigen, solver))

    job_cfg = job.get('job', {})
    base_name = native_str(job_cfg.get('name') or job_name_from_inp(model_inp))
    results = {'ok': False, 'stage': 'solve', 'abaqus_version': get_version(),
               'python_version': sys.version, 'stats': stats,
               'analysis_type': analysis_type,
               'input_inp': model_inp, 'input_copy': copied_src,
               'frequencies_hz': [], 'modes': [],
               'images': {}}

    attempts = [(base_name, num_eigen)]
    if int(modal.get('retry_num_eigen', 24)) > num_eigen:
        attempts.append((base_name + '_R%d' % int(modal['retry_num_eigen']),
                         int(modal['retry_num_eigen'])))

    for job_name, n_eig in attempts:
        if n_eig != num_eigen:
            log('模态数不足，重算 numEigen=%d' % n_eig)
            setup_step(model, step_name, n_eig, modal)
        _job, status = submit(job_cfg, model_name, job_name, work_dir)
        odb_path = os.path.join(work_dir, job_name + '.odb')
        if not os.path.exists(odb_path):
            # 作业文件可能落在别的目录，依次找
            for d in (work_dir, os.getcwd()):
                cand = os.path.join(d, job_name + '.odb')
                if os.path.exists(cand):
                    odb_path = cand
                    break
        freqs, source = read_frequencies(odb_path, step_name)
        log('job=%s status=%s freq_source=%s freq_count=%d odb=%s' % (
            job_name, status, source, len(freqs), odb_path))
        log('freqs=%s' % [round(f, 2) for f in freqs[:40]])
        if not freqs:
            for d in (work_dir, os.getcwd()):
                lp = os.path.join(d, job_name + '.log')
                if os.path.exists(lp):
                    txt = tail(lp)
                    log('Abaqus job log tail (%s):\n%s' % (_to_text(lp), txt))
                    results['job_log'] = lp
                    results['job_log_tail'] = txt
                    break
        results['job_name'] = job_name
        results['job_status'] = status
        results['freq_source'] = source
        results['frequencies_hz'] = [round(f, 3) for f in freqs]
        filter_hz = float(modal.get('filter_min_hz', 1.0))
        need = int(modal.get('required_modes', 10))
        selected = [(i + 1, f) for i, f in enumerate(freqs) if f > filter_hz][:need]
        if len(selected) >= need:
            results['ok'] = True
            results['selected'] = [
                {'mode': order + 1, 'abaqus_mode': eig_no, 'frame_index': eig_no - 1,
                 'frequency_hz': round(f, 3)}
                for order, (eig_no, f) in enumerate(selected)]
            try:
                results['images'] = export_images(
                    model, odb_path, step_name,
                    [(order + 1, eig_no - 1) for order, (eig_no, _) in enumerate(selected)],
                    work_dir, job_name, layout=job.get('image_layout'))
            except Exception as exc:
                log('图像导出阶段异常(忽略): %s' % exc)
            break
        log('仅得到 %d 阶 >%.1f Hz，需要 %d 阶' % (len(selected), filter_hz, need))

    if results['ok']:
        results['stage'] = 'done'
    else:
        results['stage'] = 'insufficient_modes'
        results['message'] = '过滤后模态数不足，已停止(不伪造报告数据)'

    dump_json(os.path.join(work_dir, 'abaqus_result.json'), results)
    log('result -> %s (ok=%s)' % (os.path.join(work_dir, 'abaqus_result.json'), results['ok']))
    return 0 if results['ok'] else 6


if __name__ == '__main__':
    _rc = 0
    try:
        _rc = main()
    except Exception:
        import traceback
        tb = traceback.format_exc()
        try:
            print(tb)
        except Exception:
            pass
        # 保证异常一定落到日志文件里：main 里没来得及设置 LOG_FILE 时写到脚本目录
        if LOG_FILE:
            log('未捕获异常:\n%s' % tb)
        else:
            try:
                with io.open(os.path.join(SCRIPT_DIR, 'abaqus_modal_run.log'),
                             'a', encoding='utf-8') as f:
                    f.write(_to_text(tb) + u'\n')
            except Exception:
                pass
        _rc = 1
    # Abaqus/CAE 的 noGUI 会把 sys.exit()/SystemExit 当成异常，报
    # "cae exited with an error. Exit code: 1"；成功时让解释器自然结束即可
    if _rc:
        _close_odbs()
        sys.exit(_rc)
    # 成功时强制结束 CAE 进程：2023 版 noGUI 在导图后偶发不退出（kernel 挂起），
    # 会让外层 bat 一直停在 [1/2]；日志与结果 json 均已落盘，可安全强制退出
    _close_odbs()
    try:
        os._exit(0)
    except Exception:
        pass
