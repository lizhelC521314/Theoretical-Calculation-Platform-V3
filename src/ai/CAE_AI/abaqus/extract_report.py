# -*- coding: utf-8 -*-
"""extract_report.py - 用求解结果填充 PPTX 模板，生成模态分析报告。

不依赖任何第三方库：直接解包模板 pptx（zip + XML 字符串），
按形状名替换文字、交换图片引用，再重新打包。可在 Abaqus 自带 Python 2.7 下运行。

数据全部来自本次运行: preflight.json(材料/模型)、upgrade_report.json(网格质量)、
abaqus_result.json(频率/云图)。缺数据时拒绝编造。

用法:
    python extract_report.py [--job job.json] [--output x.pptx]
"""
from __future__ import print_function

import datetime
import io
import json
import os
import re
import shutil
import struct
import sys
import zipfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

SHAPE_TAGS = ('p:sp', 'p:pic', 'p:graphicFrame')

# 报告版式（单位 cm）。模板形状微调时只改这里，业务代码不再写魔法数
SECTION_LAYOUT = {
    'p2_table_top_cm': 8.62,      # 第 2 页材料表格顶边距页面顶部
    'p2_row_h_cm': 1.44,          # 材料表格数据行高
    'p2_head_h_cm': 2.88,         # 材料表格标题行 + 表头高度
    'p2_bottom_cm': 18.40,        # 表格允许到达的最低位置（留页脚余量）
    'p3_asm_right_pad_cm': 4.0,   # 装配图距页面右边界（1cm 边距 + 左移 3cm）
    'p3_asm_down_cm': 1.0,        # 装配图相对上半区垂直居中后下移
    'p3_set_gap_cm': 2.0,         # 第 3 页下半区相邻分图间距
}


def get_arg(argv, name, default=None):
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
    return default


def load_json(path):
    with io.open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def same_inp(a, b):
    """校验两个 INP 是否同一文件：文件名一致；都能取到文件大小时大小也必须一致。"""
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


def fmt_num(v, nd=0):
    if v is None:
        return u'—'
    if nd == 0:
        return u'%d' % round(v)
    return (u'%.' + str(nd) + u'f') % v


def fmt_wan(v):
    return u'%.1f 万' % (float(v) / 10000.0) if v else u'—'


def fmt_hz_int(v):
    """模态频率取整数部分：直接截断，不四舍五入。"""
    try:
        return u'%d' % int(float(v))
    except (TypeError, ValueError):
        return u'—'


def esc(text):
    return (text.replace(u'&', u'&amp;').replace(u'<', u'&lt;')
                .replace(u'>', u'&gt;').replace(u'"', u'&quot;'))


def decode(b):
    for enc in ('utf-8', 'mbcs', 'latin-1'):
        try:
            return b.decode(enc)
        except Exception:
            continue
    return b.decode('latin-1', 'ignore')


try:
    _text_type = unicode  # Python 2.7 (Abaqus 2023)
except NameError:
    _text_type = str       # Python 3.10 (Abaqus 2026)


def say(msg):
    """安全输出：Abaqus Python 控制台编码不确定，中文/中文路径打印失败不应中断出报告。"""
    if not isinstance(msg, _text_type):
        msg = decode(msg) if isinstance(msg, bytes) else _text_type(msg)
    try:
        sys.stdout.write(msg + u'\n')
        sys.stdout.flush()
        return
    except Exception:
        pass
    try:
        enc = getattr(sys.stdout, 'encoding', None) or 'mbcs'
        line = (msg + u'\n').encode(enc, 'replace')
        sys.stdout.write(line if sys.version_info[0] < 3 else line.decode(enc, 'replace'))
        sys.stdout.flush()
    except Exception:
        pass


def _is_ascii(text):
    try:
        (text if isinstance(text, _text_type) else decode(text)).encode('ascii')
        return True
    except Exception:
        return False


_RUN_TMP_DIR = []


def ascii_tmp_dir(temp_hint=u''):
    """临时目录：操作者指定且为 ASCII 时优先，否则系统盘 CAE-AI_tmp。

    每次进程使用独立的 run_<pid> 子目录：上次异常退出留下的只读文件不会
    再导致 PermissionError（同名目录在首次使用时清理）。
    """
    if _RUN_TMP_DIR:
        return _RUN_TMP_DIR[0]
    base = u''
    if temp_hint and _is_ascii(temp_hint):
        base = temp_hint
    else:
        base = os.path.join((os.environ.get('SystemDrive') or 'C:') + os.sep,
                            'CAE-AI_tmp')
    d = os.path.join(base, 'run_%d' % os.getpid())
    try:
        if not os.path.isdir(base):
            os.makedirs(base)
    except Exception:
        pass
    try:
        if os.path.isdir(d):
            shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
    except Exception:
        pass
    if not os.path.isdir(d):
        d = base if os.path.isdir(base) else os.path.join(base, '')
    _RUN_TMP_DIR.append(d)
    return d


def win_copy(src, dst, move=False):
    """Py2 的 open/zipfile 依赖 ACP 编码，中文路径用 Win32 宽字符 API 复制/移动。"""
    s = src if isinstance(src, _text_type) else decode(src)
    d = dst if isinstance(dst, _text_type) else decode(dst)
    if sys.version_info[0] >= 3:
        try:
            if move:
                if os.path.exists(d):
                    os.remove(d)
                shutil.move(s, d)
            else:
                shutil.copyfile(s, d)
            return
        except (IOError, OSError):
            # 上次运行残留的只读/占用文件会报 PermissionError：删掉目标再试一次
            if os.path.exists(d):
                try:
                    os.remove(d)
                except Exception:
                    raise
                if move:
                    shutil.move(s, d)
                else:
                    shutil.copyfile(s, d)
                return
            raise
    try:
        import ctypes
        from ctypes import wintypes
        k = ctypes.windll.kernel32
        if move:
            fn = k.MoveFileExW
            fn.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD]
            fn.restype = wintypes.BOOL
            ok = fn(s, d, 1)  # MOVEFILE_REPLACE_EXISTING
        else:
            fn = k.CopyFileW
            fn.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.BOOL]
            fn.restype = wintypes.BOOL
            ok = fn(s, d, False)
        if not ok:
            raise IOError('win32 file op failed: %s -> %s' % (s, d))
        return
    except Exception:
        pass
    if move:
        shutil.move(s, d)
    else:
        shutil.copyfile(s, d)


def pad_title(text):
    """两字/三字标题中间补空格，视觉宽度与四字标题一致。"""
    t = text.strip()
    if len(t) == 2:
        return t[0] + u'    ' + t[1]
    if len(t) == 3:
        return t[0] + u'  ' + t[1] + u'  ' + t[2]
    return t


class Pptx(object):
    """极简 pptx 编辑器：按形状名改文字、换图片。"""

    def __init__(self, path):
        self.zf = zipfile.ZipFile(path, 'r')
        self.entries = {}
        self.order = []
        for info in self.zf.infolist():
            self.entries[info.filename] = self.zf.read(info.filename)
            self.order.append((info.filename, info.compress_type))
        self.slides = self._slide_names()
        self._pic_seq = 0
        # 页面尺寸（厘米），用于把组合图贴齐页面中线与右边界
        self.page_w_cm = 33.867
        self.page_h_cm = 19.05
        try:
            m = re.search(r'<p:sldSz cx="(\d+)" cy="(\d+)"',
                          decode(self.entries['ppt/presentation.xml']))
            if m:
                self.page_w_cm = int(m.group(1)) / 360000.0
                self.page_h_cm = int(m.group(2)) / 360000.0
        except Exception:
            pass
        # 克隆形状时需要唯一的 cNvPr id，先取全文档最大值
        self._max_id = 1
        try:
            ids = []
            for n in self.slides:
                ids.extend(int(x) for x in
                           re.findall(r'<p:cNvPr id="(\d+)"', decode(self.entries[n])))
            if ids:
                self._max_id = max(ids)
        except Exception:
            pass

    def _slide_names(self):
        names = [n for n in self.entries if re.match(r'ppt/slides/slide\d+\.xml$', n)]
        names.sort(key=lambda n: int(re.search(r'slide(\d+)\.xml', n).group(1)))
        return names

    def slide_xml(self, idx):
        return decode(self.entries[self.slides[idx]])

    def set_slide_xml(self, idx, xml):
        self.entries[self.slides[idx]] = xml.encode('utf-8')

    # ---------- 定位 ----------
    def _span(self, xml, name, nth=0):
        key = u'name="%s"' % name
        pos = -1
        start = 0
        for _ in range(nth + 1):
            pos = xml.find(key, start)
            if pos < 0:
                return None
            start = pos + len(key)
        best = (-1, None)
        for tag in SHAPE_TAGS:
            i = xml.rfind(u'<' + tag, 0, pos)
            if i > best[0]:
                best = (i, tag)
        if best[1] is None:
            return None
        start, tag = best
        end = xml.find(u'</%s>' % tag, pos)
        if end < 0:
            return None
        return start, end + len(tag) + 3

    # ---------- 文字 ----------
    @staticmethod
    def _fill_texts(block, lines):
        """把 block 内各段落的文字依次换成 lines（段落不够时复制最后一个）。"""
        p_re = re.compile(r'<a:p\b.*?</a:p>', re.S)
        paras = list(p_re.finditer(block))
        if not paras:
            return block
        t_re = re.compile(r'(<a:t\b[^>]*>)(.*?)(</a:t>)', re.S)

        def fill(p_xml, text):
            first = [True]

            def rep(mm):
                if first[0]:
                    first[0] = False
                    return mm.group(1) + esc(text) + mm.group(3)
                return mm.group(1) + u'' + mm.group(3)
            return t_re.sub(rep, p_xml)

        out = []
        last = 0
        for i, m in enumerate(paras):
            out.append(block[last:m.start()])
            text = lines[i] if i < len(lines) else u''
            if i < len(paras) - 1:
                out.append(fill(m.group(0), text))
            else:
                # 最后一段：若还有多余的行，复制这一段
                tail_lines = lines[i:]
                out.append(fill(m.group(0), tail_lines[0] if tail_lines else u''))
                for extra in tail_lines[1:]:
                    out.append(fill(m.group(0), extra))
            last = m.end()
        out.append(block[last:])
        return u''.join(out)

    def _warn_missing(self, idx, name):
        """模板里找不到形状时提示可用名称，避免模板改版后内容静默不写入。"""
        seen = getattr(self, '_warned', None)
        if seen is None:
            seen = set()
            self._warned = seen
        key = (idx, name)
        if key in seen:
            return
        seen.add(key)
        try:
            xml = self.slide_xml(idx)
        except Exception:
            return
        names = [n for n in re.findall(r'<p:cNvPr\b[^>]*name="([^"]*)"', xml) if n.strip()]
        say(u'[WARN] 第%d页找不到形状 %s，该处内容未写入（可用: %s）' % (
            idx + 1, name, u', '.join(names[:10]) or u'无'))

    def set_shape_lines(self, idx, name, lines, nth=0):
        xml = self.slide_xml(idx)
        span = self._span(xml, name, nth)
        if span is None:
            self._warn_missing(idx, name)
            return False
        block = xml[span[0]:span[1]]
        new_block = self._fill_texts(block, lines)
        self.set_slide_xml(idx, xml[:span[0]] + new_block + xml[span[1]:])
        return True

    def set_shape_text(self, idx, name, text, nth=0):
        return self.set_shape_lines(idx, name, [text], nth)

    def set_cell(self, idx, table_name, row, col, text):
        xml = self.slide_xml(idx)
        span = self._span(xml, table_name)
        if span is None:
            self._warn_missing(idx, table_name)
            return False
        block = xml[span[0]:span[1]]
        trs = list(re.finditer(r'<a:tr\b.*?</a:tr>', block, re.S))
        if row >= len(trs):
            return False
        tr = trs[row]
        tcs = list(re.finditer(r'<a:tc\b.*?</a:tc>', tr.group(0), re.S))
        if col >= len(tcs):
            return False
        tc = tcs[col]
        new_tc = self._fill_texts(tc.group(0), [text])
        new_tr = tr.group(0)[:tc.start()] + new_tc + tr.group(0)[tc.end():]
        new_block = block[:tr.start()] + new_tr + block[tr.end():]
        self.set_slide_xml(idx, xml[:span[0]] + new_block + xml[span[1]:])
        return True

    def clone_table_rows(self, idx, table_name, count):
        """把表格最后一行（数据行）复制 count 份追加到表尾，保留边框/填充/字号。"""
        if count <= 0:
            return False
        xml = self.slide_xml(idx)
        span = self._span(xml, table_name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        trs = list(re.finditer(r'<a:tr\b.*?</a:tr>', block, re.S))
        if not trs:
            return False
        last = trs[-1]
        new_block = block[:last.end()] + last.group(0) * count + block[last.end():]
        self.set_slide_xml(idx, xml[:span[0]] + new_block + xml[span[1]:])
        return True

    def set_table_rows_height(self, idx, table_name, heights_cm):
        """按行重设表格行高；heights_cm 中为 None 的行保持原高度。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, table_name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        trs = list(re.finditer(r'<a:tr\b[^>]*>', block))
        cur = []
        for m in trs:
            mm = re.search(r'h="(\d+)"', m.group(0))
            cur.append(int(mm.group(1)) if mm else 0)
        for i in range(min(len(trs), len(heights_cm))):
            if heights_cm[i] is not None:
                cur[i] = int(round(heights_cm[i] * 360000))
        new_block = block
        for i in range(len(trs) - 1, -1, -1):
            tag = trs[i].group(0)
            if u'h="' in tag:
                new_tag = re.sub(r'h="\d+"', u'h="%d"' % cur[i], tag, count=1)
            else:
                new_tag = tag.replace(u'<a:tr', u'<a:tr h="%d"' % cur[i], 1)
            new_block = new_block[:trs[i].start()] + new_tag + new_block[trs[i].end():]
        # 同步表格外框高度（部分阅读器按 graphicFrame 的 ext 裁剪，不同步会显示不全）
        new_block = re.sub(r'(<a:ext\b[^>]*?)cy="\d+"',
                           r'\g<1>cy="%d"' % sum(cur), new_block, count=1)
        self.set_slide_xml(idx, xml[:span[0]] + new_block + xml[span[1]:])
        return True

    @staticmethod
    def _style_runs(block, size, font, color=None, bold=False):
        sz = u'%d' % int(size * 100)

        def fix_tag(m):
            tag = m.group(0)
            if tag.endswith(u'/>'):
                return tag
            tag = re.sub(r'\s(?:sz|b)="[^"]*"', u'', tag)
            tag = tag[:-1] + u' sz="%s"' % sz
            if bold:
                tag += u' b="1"'
            return tag + u'>'

        block = re.sub(r'<a:rPr\b[^>]*>', fix_tag, block)
        block = re.sub(r'<a:endParaRPr\b[^>]*>', fix_tag, block)

        def fix_fonts(m):
            inner = m.group(2)
            if u'<a:latin' in inner:
                inner = re.sub(r'<a:latin\b[^>]*/>',
                               u'<a:latin typeface="%s"/>' % font, inner)
            else:
                inner += u'<a:latin typeface="%s"/>' % font
            if u'<a:ea' in inner:
                inner = re.sub(r'<a:ea\b[^>]*/>',
                               u'<a:ea typeface="%s"/>' % font, inner)
            else:
                inner += u'<a:ea typeface="%s"/>' % font
            if color:
                fill = u'<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % color
                if u'<a:solidFill>' in inner:
                    inner = re.sub(r'<a:solidFill>.*?</a:solidFill>', fill,
                                   inner, flags=re.S)
                else:
                    inner = fill + inner
            return m.group(1) + inner + m.group(3)

        return re.sub(r'(<a:rPr\b[^>]*>)(.*?)(</a:rPr>)', fix_fonts, block,
                      flags=re.S)

    def style_cell(self, idx, table_name, row, col, size, font=u'微软雅黑',
                   color=None, bold=False):
        xml = self.slide_xml(idx)
        span = self._span(xml, table_name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        trs = list(re.finditer(r'<a:tr\b.*?</a:tr>', block, re.S))
        if row >= len(trs):
            return False
        tr = trs[row]
        tcs = list(re.finditer(r'<a:tc\b.*?</a:tc>', tr.group(0), re.S))
        if col >= len(tcs):
            return False
        tc = tcs[col]
        new_tc = self._style_runs(tc.group(0), size, font, color, bold)
        new_tr = tr.group(0)[:tc.start()] + new_tc + tr.group(0)[tc.end():]
        new_block = block[:tr.start()] + new_tr + block[tr.end():]
        self.set_slide_xml(idx, xml[:span[0]] + new_block + xml[span[1]:])
        return True

    def remove_shape(self, idx, name):
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        self.set_slide_xml(idx, xml[:span[0]] + xml[span[1]:])
        return True

    def center_shape(self, idx, name):
        """把形状水平居中到页面中线（y 不变）。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        off = re.search(r'<a:off x="(-?\d+)" y="(-?\d+)"', block)
        ext = re.search(r'<a:ext cx="(\d+)" cy="(\d+)"', block)
        if not off or not ext:
            return False
        nx = int((self.page_w_cm * 360000 - int(ext.group(1))) / 2)
        block = block.replace(off.group(0),
                              '<a:off x="%d" y="%s"' % (nx, off.group(2)), 1)
        self.set_slide_xml(idx, xml[:span[0]] + block + xml[span[1]:])
        return True

    def set_shape_color(self, idx, name, color_hex):
        """把形状内文字颜色改成指定值（模板里"结论"是白字，白底上不可见）。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        block = re.sub(r'<a:solidFill>.*?</a:solidFill>',
                       '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % color_hex,
                       block, flags=re.S)
        self.set_slide_xml(idx, xml[:span[0]] + block + xml[span[1]:])
        return True

    def set_shape_position(self, idx, name, x_cm, y_cm):
        """按页面左上角为原点设置形状位置（厘米）。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        off = re.search(r'<a:off x="(-?\d+)" y="(-?\d+)"', block)
        if not off:
            return False
        block = block.replace(
            off.group(0),
            '<a:off x="%d" y="%d"' % (int(x_cm * 360000), int(y_cm * 360000)), 1)
        self.set_slide_xml(idx, xml[:span[0]] + block + xml[span[1]:])
        return True

    def bring_to_front(self, idx, name):
        """把形状移到最顶层（spTree 末尾）。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        rest = xml[:span[0]] + xml[span[1]:]
        pos = rest.rfind(u'</p:spTree>')
        if pos < 0:
            return False
        self.set_slide_xml(idx, rest[:pos] + block + rest[pos:])
        return True

    # ---------- 字体 ----------
    @staticmethod
    def _style_block(block, size, font):
        sz = u'%d' % int(size * 100)

        def fix_tag(m):
            tag = m.group(0)
            if tag.endswith(u'/>'):
                return tag
            if u'sz="' in tag:
                return re.sub(r'sz="\d+"', u'sz="%s"' % sz, tag)
            return tag[:-1] + u' sz="%s">' % sz

        block = re.sub(r'<a:rPr\b[^>]*>', fix_tag, block)
        block = re.sub(r'<a:endParaRPr\b[^>]*>', fix_tag, block)

        def fix_fonts(m):
            inner = m.group(2)
            if u'<a:latin' in inner:
                inner = re.sub(r'<a:latin\b[^>]*/>',
                               u'<a:latin typeface="%s"/>' % font, inner)
            else:
                inner += u'<a:latin typeface="%s"/>' % font
            if u'<a:ea' in inner:
                inner = re.sub(r'<a:ea\b[^>]*/>',
                               u'<a:ea typeface="%s"/>' % font, inner)
            else:
                inner += u'<a:ea typeface="%s"/>' % font
            return m.group(1) + inner + m.group(3)

        return re.sub(r'(<a:rPr\b[^>]*>)(.*?)(</a:rPr>)', fix_fonts, block,
                      flags=re.S)

    @staticmethod
    def _indent_first(block):
        """第一段第一行前空四格（半角空格）。"""
        for m in re.finditer(r'(<a:t\b[^>]*>)(.*?)(</a:t>)', block, re.S):
            if m.group(2).strip():
                return block[:m.start(2)] + u'    ' + block[m.start(2):]
        return block

    def style_shape(self, idx, name, size, font=u'微软雅黑', nth=0, indent=False):
        xml = self.slide_xml(idx)
        span = self._span(xml, name, nth)
        if span is None:
            return False
        block = self._style_block(xml[span[0]:span[1]], size, font)
        if indent:
            block = self._indent_first(block)
        self.set_slide_xml(idx, xml[:span[0]] + block + xml[span[1]:])
        return True

    # ---------- 图片 ----------
    def replace_picture(self, idx, name, img_bytes, size_cm=None, align='center',
                        src_rect=None, place_cm=None):
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        m = re.search(r'<a:blip[^>]*r:embed="(rId\d+)"', block)
        if not m:
            return False
        self._pic_seq += 1
        media_name = 'auto_modal_s%d_%d.png' % (idx + 1, self._pic_seq)
        media_path = 'ppt/media/' + media_name
        self.entries[media_path] = img_bytes
        if (media_path, zipfile.ZIP_DEFLATED) not in self.order:
            self.order.append((media_path, zipfile.ZIP_DEFLATED))
        # 位置/尺寸：place_cm 直接指定（用于同图双裁切分栏），否则按 size_cm 或等比缩放
        try:
            ext = re.search(r'<a:ext cx="(\d+)" cy="(\d+)"', block)
            off = re.search(r'<a:off x="(-?\d+)" y="(-?\d+)"', block)
            if place_cm:
                nw = int(place_cm[2] * 360000)   # 1cm = 360000 EMU
                nh = int(place_cm[3] * 360000)
                nx = int(place_cm[0] * 360000)
                ny = int(place_cm[1] * 360000)
                if ext:
                    block = re.sub(r'<a:ext cx="\d+" cy="\d+"',
                                   '<a:ext cx="%d" cy="%d"' % (nw, nh), block, count=1)
                if off:
                    block = re.sub(r'<a:off x="-?\d+" y="-?\d+"',
                                   '<a:off x="%d" y="%d"' % (nx, ny), block, count=1)
            elif ext and off:
                cx, cy = int(ext.group(1)), int(ext.group(2))
                ox, oy = int(off.group(1)), int(off.group(2))
                if size_cm:
                    nw = int(size_cm[0] * 360000)
                    nh = int(size_cm[1] * 360000)
                else:
                    iw, ih = struct.unpack('>II', img_bytes[16:24])
                    scale = min(float(cx) / iw, float(cy) / ih)
                    nw, nh = int(iw * scale), int(ih * scale)
                nx, ny = ox + (cx - nw) // 2, oy + (cy - nh) // 2
                if align == 'right':
                    nx = ox + cx - nw
                elif align == 'left':
                    nx = ox
                block = block.replace(ext.group(0), '<a:ext cx="%d" cy="%d"' % (nw, nh))
                block = block.replace(off.group(0), '<a:off x="%d" y="%d"' % (nx, ny))
        except Exception:
            pass
        # 裁剪：src_rect=(左, 上, 右, 下)，0-1 比例，写入 blipFill 的 a:srcRect
        if src_rect:
            l, t, r, b = [int(round(v * 100000)) for v in src_rect]
            src = '<a:srcRect l="%d" t="%d" r="%d" b="%d"/>' % (l, t, r, b)
            if '<a:srcRect' in block:
                block = re.sub(r'<a:srcRect[^/]*/>', src, block)
            else:
                block = re.sub(r'(<a:blip\b[^>]*/>)',
                               lambda mm: mm.group(1) + src, block, count=1)
        self.set_slide_xml(idx, xml[:span[0]] + block + xml[span[1]:])
        self._point_rel(idx, m.group(1), media_name)
        self._ensure_png_type()
        return True

    def picture_box(self, idx, name):
        """返回图片形状的位置与尺寸（厘米）：(x, y, w, h)。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return None
        block = xml[span[0]:span[1]]
        off = re.search(r'<a:off x="(-?\d+)" y="(-?\d+)"', block)
        ext = re.search(r'<a:ext cx="(\d+)" cy="(\d+)"', block)
        if not off or not ext:
            return None
        return (int(off.group(1)) / 360000.0, int(off.group(2)) / 360000.0,
                int(ext.group(1)) / 360000.0, int(ext.group(2)) / 360000.0)

    def _add_rel(self, idx, media_name):
        """在 slide rels 中新增一条图片关系，返回新 rId。"""
        rels_name = re.sub(r'slides/(slide\d+\.xml)$', r'slides/_rels/\1.rels',
                           self.slides[idx])
        rels = decode(self.entries.get(rels_name, b''))
        if not rels:
            return None
        used = [int(v) for v in re.findall(r'Id="rId(\d+)"', rels)]
        rid = 'rId%d' % ((max(used) if used else 0) + 1)
        rel = ('<Relationship Id="%s" Type="http://schemas.openxmlformats.org/'
               'officeDocument/2006/relationships/image" Target="../media/%s"/>'
               % (rid, media_name))
        rels = rels.replace('</Relationships>', rel + '</Relationships>')
        self.entries[rels_name] = rels.encode('utf-8')
        return rid

    def add_picture(self, idx, name, img_bytes, place_cm, src_rect=None):
        """在 name 形状之上叠加一张新图片（新注册媒体与关系，z-order 在上层）。"""
        xml = self.slide_xml(idx)
        span = self._span(xml, name)
        if span is None:
            return False
        block = xml[span[0]:span[1]]
        self._pic_seq += 1
        media_name = 'auto_modal_ov_%d_%d.png' % (idx + 1, self._pic_seq)
        media_path = 'ppt/media/' + media_name
        self.entries[media_path] = img_bytes
        if (media_path, zipfile.ZIP_DEFLATED) not in self.order:
            self.order.append((media_path, zipfile.ZIP_DEFLATED))
        rid = self._add_rel(idx, media_name)
        new_block = block
        self._max_id += 1
        new_block = re.sub(r'(<p:cNvPr id=")\d+(")',
                           r'\g<1>%d\g<2>' % self._max_id, new_block, count=1)
        new_block = re.sub(r'(<p:cNvPr[^>]*name=")[^"]*(")',
                           r'\g<1>CAE_AI_MODEL\g<2>', new_block, count=1)
        if rid:
            new_block = re.sub(r'(<a:blip[^>]*r:embed=")rId\d+(")',
                               r'\g<1>%s\g<2>' % rid, new_block, count=1)
        if src_rect:
            l, t, r, b = [int(round(v * 100000)) for v in src_rect]
            src = '<a:srcRect l="%d" t="%d" r="%d" b="%d"/>' % (l, t, r, b)
            if '<a:srcRect' in new_block:
                new_block = re.sub(r'<a:srcRect[^/]*/>', src, new_block)
            else:
                new_block = re.sub(r'(<a:blip\b[^>]*/>)',
                                   lambda mm: mm.group(1) + src, new_block, count=1)
        else:
            new_block = re.sub(r'<a:srcRect[^/]*/>', u'', new_block)
        x, y, w, h = [int(round(v * 360000)) for v in place_cm]
        new_block = re.sub(r'<a:off x="-?\d+" y="-?\d+"',
                           '<a:off x="%d" y="%d"' % (x, y), new_block, count=1)
        new_block = re.sub(r'<a:ext cx="\d+" cy="\d+"',
                           '<a:ext cx="%d" cy="%d"' % (w, h), new_block, count=1)
        self._ensure_png_type()
        self.set_slide_xml(idx, xml[:span[1]] + new_block + xml[span[1]:])
        return True

    def _point_rel(self, idx, rid, media_name):
        rels_name = re.sub(r'slides/(slide\d+\.xml)$', r'slides/_rels/\1.rels',
                           self.slides[idx])
        rels = decode(self.entries.get(rels_name, b''))
        if not rels:
            return
        pat = re.compile(r'<Relationship[^>]*Id="%s"[^>]*/>' % rid)
        m = pat.search(rels)
        if not m:
            return
        new = re.sub(r'Target="[^"]*"',
                     'Target="../media/%s"' % media_name, m.group(0))
        rels = rels[:m.start()] + new + rels[m.end():]
        self.entries[rels_name] = rels.encode('utf-8')

    def _ensure_png_type(self):
        name = '[Content_Types].xml'
        ct = decode(self.entries.get(name, b''))
        if not ct:
            return
        if 'Extension="png"' not in ct and "Extension='png'" not in ct:
            ct = ct.replace('</Types>',
                            '<Default Extension="png" '
                            'ContentType="image/png"/></Types>')
            self.entries[name] = ct.encode('utf-8')

    def save(self, path):
        out = zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED)
        for fname, ctype in self.order:
            data = self.entries.get(fname)
            if data is None:
                continue
            out.writestr(fname, data, compress_type=ctype)
        out.close()


def read_inp_text(path, depth=0):
    """读取 INP 文本，并展开 *INCLUDE（相对路径按当前 INP 所在目录解析）。"""
    p = path if isinstance(path, _text_type) else decode(path)
    try:
        with open(p, 'rb') as f:
            raw = f.read()
    except Exception:
        # Py2 下中文路径偶发打不开：用 Win32 宽字符 API 复制到 ASCII 临时路径再读
        # （ascii_tmp_dir / win_copy / _text_type 均在文件前部定义）
        try:
            tmp = os.path.join(ascii_tmp_dir(u''), '_cae_ai_read.inp')
            win_copy(p, tmp)
            with open(tmp, 'rb') as f:
                raw = f.read()
        except Exception:
            return u''
    text = decode(raw)
    if depth >= 5 or '*include' not in text.lower():
        return text
    base = os.path.dirname(os.path.abspath(path))
    out = []
    for ln in text.splitlines():
        m = re.match(r'^\s*\*include\s*,\s*input\s*=\s*(.+?)\s*$', ln, re.I)
        if not m:
            out.append(ln)
            continue
        inc = m.group(1).strip().strip(u'"\'')
        inc = inc.replace('\\', '/')
        inc_path = inc if os.path.isabs(inc) else os.path.join(base, inc)
        sub = read_inp_text(inc_path, depth + 1)
        if sub:
            out.append(sub)
    return u'\n'.join(out)


def _to_g_cm3(v):
    """密度换算到 g/cm3：兼容 t/mm3、kg/mm3、kg/m3、g/cm3 四种常见单位制。"""
    if v is None or v <= 0:
        return None
    if v >= 100:          # kg/m3
        return v / 1000.0
    if v >= 0.01:         # g/cm3
        return v
    if v >= 1e-7:         # kg/mm3
        return v * 1e6
    return v * 1e9        # t/mm3


def _to_mpa(v, density=None):
    """弹性模量换算到 MPa：兼容 Pa、MPa、GPa。

    优先按密度推断的单位制决定量级，避免把软材料的 5 MPa 误当作 5 GPa 放大 1000 倍：
      · 密度 >= 100 视为 kg/m3 体系，弹性模量是 Pa
      · 密度 < 1e-7 视为 t/mm3 体系，弹性模量本身就是 MPa
      · 其它（g/cm3 等）或密度未知时，退回按数量级猜测
    """
    if v is None or v <= 0:
        return None
    if density is not None and density > 0:
        if density >= 100:                  # kg/m3：E 为 Pa
            return v / 1e6
        if density < 1e-7:                  # t/mm3：E 为 MPa
            return v
    if v >= 1e6:          # Pa
        return v / 1e6
    if v >= 1e3:          # MPa
        return v
    return v * 1000.0     # GPa


def parse_materials_from_inp(path):
    """从 INP 读取全部材料（含密度/弹性模量），按出现顺序返回列表。"""
    text = read_inp_text(path)
    if not text:
        return []
    mats = []
    cur = None
    kw = None
    for raw_ln in text.splitlines():
        ln = raw_ln.strip()
        if not ln or ln.startswith(u'**'):
            continue
        if ln.startswith(u'*'):
            parts = [p.strip() for p in ln[1:].split(u',')]
            kw = parts[0].lower()
            opts = {}
            for p in parts[1:]:
                if u'=' in p:
                    k, v = p.split(u'=', 1)
                    opts[k.strip().lower()] = v.strip().strip(u'"\'')
            if kw == u'material':
                cur = {'name': opts.get(u'name') or u'', 'density': None, 'elastic': None}
                mats.append(cur)
            elif kw not in (u'density', u'elastic'):
                kw = None
            elif cur is None or cur[kw] is not None:
                kw = None
            continue
        if cur is None or kw is None:
            continue
        if kw == u'density':
            try:
                cur['density'] = float(ln.split(u',')[0].strip())
            except ValueError:
                pass
            kw = None
        elif kw == u'elastic':
            vals = []
            for p in ln.split(u','):
                p = p.strip()
                if not p:
                    break
                try:
                    vals.append(float(p))
                except ValueError:
                    break
            if len(vals) >= 2:
                cur['elastic'] = (vals[0], vals[1])
            kw = None
    out_list = []
    for m in mats:
        if m['density'] is None and m['elastic'] is None:
            continue
        out = {'name': m['name'] or u'—'}
        d = _to_g_cm3(m['density'])
        if d is not None:
            out['density_g_cm3'] = d
            out['density_raw'] = m['density']
        if m['elastic'] is not None:
            e = _to_mpa(m['elastic'][0], m['density'])
            if e is not None:
                out['youngs_modulus_mpa'] = e
            out['poisson_ratio'] = m['elastic'][1]
        out_list.append(out)
    return out_list


def parse_material_from_inp(path):
    """兼容旧调用：只返回第一个材料。"""
    mats = parse_materials_from_inp(path)
    return mats[0] if mats else {}


# 与 abaqus_modal.py 的升阶规则一致：C3D4/C3D10 -> C3D10M；C3D8/C3D8R/C3D20 -> C3D20R
ELEM_UPGRADE = {'C3D4': 'C3D10M', 'C3D10': 'C3D10M',
                'C3D8': 'C3D20R', 'C3D8R': 'C3D20R', 'C3D20': 'C3D20R'}
ELEM_LABEL = {'C3D10M': u'Tetra10M (C3D10M)', 'C3D20R': u'Hex20R (C3D20R)'}


def solved_elem_type_from_inp(path):
    """按 INP 的 *ELEMENT 类型叠加升阶规则，得到实际求解使用的单元类型。"""
    text = read_inp_text(path)
    if not text:
        return u''
    seen = []
    for ln in text.splitlines():
        s = ln.strip()
        if not s.lower().startswith(u'*element'):
            continue
        m = re.search(r'(?i)type\s*=\s*([A-Za-z0-9]+)', s)
        if not m:
            continue
        t = ELEM_UPGRADE.get(m.group(1).upper(), m.group(1).upper())
        if t not in seen:
            seen.append(t)
    return u' + '.join(ELEM_LABEL.get(t, t) for t in seen)


def parse_heading_from_inp(path):
    """读取 INP 的 *HEADING 标题行，用于报告封面标题。"""
    text = read_inp_text(path)
    if not text:
        return u''
    lines = text.splitlines()
    for i, ln in enumerate(lines):
        if not ln.strip().lower().startswith(u'*heading'):
            continue
        for nxt in lines[i + 1:]:
            t = nxt.strip()
            if not t or t.startswith(u'**'):
                continue
            if t.startswith(u'*'):
                break
            return t
        break
    return u''


def parse_counts_from_inp(path):
    """统计 INP 中 *ELEMENT / *NODE 的数据行数（含 *INCLUDE）。"""
    counts = {'elements': 0, 'nodes': 0}
    text = read_inp_text(path)
    if not text:
        return counts
    kw = None
    for raw in text.splitlines():
        ln = raw.strip()
        if not ln or ln.startswith(u'**'):
            continue
        if ln.startswith(u'*'):
            name = ln[1:].split(u',')[0].strip().lower()
            kw = name if name in (u'element', u'node') else None
            continue
        if kw == u'element':
            counts['elements'] += 1
        elif kw == u'node':
            counts['nodes'] += 1
    return counts


def version_from_inp(path):
    """从 INP 文件名解析版本号（V1.0 / V2.1 等）。"""
    m = re.search(r'[Vv](\d+(?:\.\d+)+)', os.path.basename(path or u''))
    return (u'V' + m.group(1)) if m else u''


def cleanup_intermediate(job, res, work_dir, report_path):
    """报告生成后清理本次计算/出报告产生的中间文件，只保留 inp、odb、报告。

    只删除已知产物清单，不扫描目录，避免误删用户的其它文件。"""
    job_name = res.get('job_name') or (job.get('job') or {}).get('name') or u''
    keep = set(os.path.abspath(p) for p in (
        res.get('input_inp') or job.get('input_inp') or u'', report_path) if p)
    targets = []
    for ext in ('.dat', '.msg', '.sta', '.com', '.prt', '.sim', '.out', '.env',
                '.lck', '.odb_f', '.mdl', '.stt', '.res', '.abq', '.ipm',
                '.log', '.rpy', '.rec', '.inp'):
        if job_name:
            targets.append(os.path.join(work_dir, job_name + ext))
    images = res.get('images') or {}
    targets.append(images.get('fe_model'))
    targets.extend((images.get('modes') or {}).values())
    targets.extend((images.get('legends') or {}).values())
    targets.append(os.path.join(work_dir, 'abaqus_result.json'))
    targets.append(os.path.join(work_dir, 'job.json'))
    targets.append(os.path.join(work_dir, 'abaqus_modal_run.log'))
    targets.append(os.path.join(work_dir, 'prepare_result.json'))
    targets.append(os.path.join(work_dir, 'preflight.json'))
    targets.append(os.path.join(work_dir, 'upgrade_report.json'))
    targets.append(os.path.join(work_dir, '_cae_ai_run.bat'))
    targets.append(os.path.join(work_dir, '_cae_ai_report.bat'))
    targets.append(os.path.join(work_dir, 'mode_compose.json'))
    for key in (images.get('modes') or {}).keys():
        targets.append(os.path.join(work_dir, '_cae_ai_mode%s.png' % key))
    temp_dir = job.get('temp_dir')
    if not temp_dir:
        temp_dir = os.path.join(os.environ.get('TEMP') or work_dir, u'CAE-AI')
        try:
            if not os.path.isdir(temp_dir):
                os.makedirs(temp_dir)
        except Exception:
            temp_dir = u''
    # 清理前把本次产物留一份到临时目录，便于事后排查与「仅重出报告」：
    # 日志按时间戳多份保留（只留最近 5 份），结果 JSON 与云图只留最新一套。
    debug_dir = os.path.join(temp_dir, 'CAE-AI_last_run') if temp_dir else u''
    if debug_dir:
        try:
            if not os.path.isdir(debug_dir):
                os.makedirs(debug_dir)
            stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
            src_log = os.path.join(work_dir, 'abaqus_modal_run.log')
            if os.path.exists(src_log):
                win_copy(src_log, os.path.join(
                    debug_dir, 'abaqus_modal_run_%s.log' % stamp))
            for name in ('abaqus_result.json', 'job.json',
                         'mode_compose.json', 'prepare_result.json'):
                src = os.path.join(work_dir, name)
                if os.path.exists(src):
                    win_copy(src, os.path.join(debug_dir, name))
            # 云图与拼接图也留一份：重出报告时无需重新求解
            imgs = []
            if images.get('fe_model'):
                imgs.append(images['fe_model'])
            for key in (images.get('modes') or {}):
                imgs.append(images['modes'][key])
                imgs.append(os.path.join(work_dir, '_cae_ai_mode%s.png' % key))
            for key in (images.get('legends') or {}):
                imgs.append(images['legends'][key])
            for path in imgs:
                if path and os.path.isfile(path):
                    win_copy(path, os.path.join(debug_dir, os.path.basename(path)))
            # 日志只保留最近 5 份（文件名带时间戳，倒序即最新在前）
            logs = [fn for fn in os.listdir(debug_dir)
                    if fn.startswith('abaqus_modal_run') and fn.lower().endswith('.log')]
            logs.sort(reverse=True)
            for fn in logs[5:]:
                try:
                    os.remove(os.path.join(debug_dir, fn))
                except Exception:
                    pass
        except Exception:
            pass
    if temp_dir:
        targets.append(os.path.join(temp_dir, '_cae_ai_input.inp'))
        targets.append(os.path.join(temp_dir, '_cae_ai_report.pptx'))
    removed = 0
    for path in targets:
        if not path:
            continue
        full = os.path.abspath(path)
        if full in keep or not os.path.isfile(full):
            continue
        if os.path.splitext(full)[1].lower() in ('.inp', '.odb', '.pptx'):
            continue
        try:
            os.remove(full)
            removed += 1
        except Exception:
            pass
    say(u'[OK] 已清理中间文件 %d 个（保留 inp / odb / 报告）' % removed)


def main():
    say(u'[extract_report] build 2026-12-11c')
    argv = sys.argv[1:]
    job_path = get_arg(argv, '--job', os.path.join(SCRIPT_DIR, 'job.json'))
    job = load_json(job_path)
    work_dir = os.path.abspath(job['work_dir'].replace('\\', '/'))
    pre_path = os.path.join(work_dir, 'preflight.json')
    upg_path = os.path.join(work_dir, 'upgrade_report.json')
    prep_path = os.path.join(work_dir, 'prepare_result.json')
    pre = load_json(pre_path) if os.path.exists(pre_path) else {}
    upg = load_json(upg_path) if os.path.exists(upg_path) else {}
    prep = load_json(prep_path) if os.path.exists(prep_path) else {}
    res_path = os.path.join(work_dir, 'abaqus_result.json')
    if not os.path.exists(res_path):
        say(u'[ERROR] 缺少求解结果 %s：请先完成求解（abaqus_modal.py），或检查工作目录。' % res_path)
        return 3
    res = load_json(res_path)

    # A：结果必须属于当前 INP，防止把别的项目的云图/频率写进报告
    if not same_inp(job.get('input_inp'), res.get('input_inp')):
        say(u'[ERROR] 求解结果与当前 INP 不一致：结果来自「%s」，当前 INP 为「%s」。'
            u'拒绝生成报告，请先对当前项目重新求解。' % (
                res.get('input_inp'), job.get('input_inp')))
        return 5

    if not res.get('ok'):
        say(u'[ERROR] 求解结果未成功(ok=%s stage=%s)：不生成报告，避免编造数据。' % (
            res.get('ok'), res.get('stage')))
        return 4
    modes = res.get('selected') or []
    need = int(job.get('modal', {}).get('required_modes', 4))
    if len(modes) < need:
        say(u'[ERROR] 有效模态不足 %d 阶(%d)，不生成报告。' % (need, len(modes)))
        return 4

    rep_cfg = job['report']
    template = os.path.abspath(get_arg(argv, '--template', rep_cfg['template']).replace('\\', '/'))
    stem = os.path.splitext(os.path.basename(
        res.get('input_inp') or job.get('input_inp') or u'report'))[0]
    # 报告文件名 = 封面标题-版本-日期（不含空格）
    rep_title = re.sub(r'\s+', u'', rep_cfg.get('title') or u'')
    rep_ver = rep_cfg.get('version') or u''
    rep_day = rep_cfg.get('date') or datetime.date.today().isoformat()
    if rep_day in (None, '', 'auto'):
        rep_day = datetime.date.today().isoformat()
    if rep_title:
        name_base = rep_title
        if rep_ver:
            name_base += u'-' + rep_ver
        name_base += u'-' + rep_day
    else:
        name_base = stem + u'_模态分析报告'
    name_base = re.sub(r'[\\/:*?"<>|\s]+', u'_', name_base)
    default_out = os.path.join(work_dir, name_base + u'.pptx')
    output = get_arg(argv, '--output', rep_cfg.get('output') or default_out)
    if output in ('auto', '', None):
        output = default_out
    output = os.path.abspath(output.replace('\\', '/'))
    if not os.path.exists(template):
        say(u'[ERROR] 模板不存在: %s' % template)
        return 2

    criterion = dict(job.get('criterion', {}))
    cli_hz = get_arg(argv, '--criterion-hz')
    if cli_hz is not None:
        criterion['value_hz'] = float(cli_hz)
    crit_value = criterion.get('value_hz')
    crit_mode = int(criterion.get('mode', 1))
    crit_op = criterion.get('operator', '>=')
    op_disp = {'>=': u'≥', '>': u'>', '<=': u'≤', '<': u'<', '==': u'='}.get(crit_op, crit_op)
    analysis_type = str(res.get('analysis_type')
                        or job.get('modal', {}).get('analysis_type') or 'free').lower()
    analysis_disp = u'约束模态' if analysis_type == 'constrained' else u'自由模态'

    # 材料参数一律以“原始 INP”为准（操作者可能在 GUI 里改过材料），
    # 依次尝试 job.input_inp → 求解时的 ASCII 副本 → 结果里的 input_inp；
    # preflight.json 只在 INP 完全读不到时兜底，避免沿用上一次的旧材料。
    inp_src = u''
    for cand in (job.get('input_inp'), res.get('input_copy'), res.get('input_inp')):
        if cand and os.path.exists(cand):
            inp_src = cand
            break
    if not inp_src:
        inp_src = job.get('input_inp') or res.get('input_inp') or u''
    mat = {}
    mats = []
    for cand in (inp_src, res.get('input_copy'), res.get('input_inp')):
        if not cand:
            continue
        # 不先用 exists 过滤：Py2 下个别中文路径 exists 可能误判，交给读取函数判断
        mats = parse_materials_from_inp(cand)
        if mats:
            mat = mats[0]
            say(u'[INFO] materials from INP (%d 个): %s' % (len(mats), cand))
            break
    if not mat:
        mat = pre.get('material') or {}
        mats = [mat] if mat else []
        if mat:
            say(u'[WARN] INP 读取不到材料参数，退回 preflight.json（可能不是最新）：%s' % inp_src)
        else:
            say(u'[WARN] 未能从 INP 读取材料参数: %s' % inp_src)
    # 质量数据优先用升阶报告；GUI 默认不升阶时回退到 prepare 的质量检查结果，避免 FE 页显示占位 2 mm
    quality = upg.get('quality') or prep.get('quality') or {}
    upgrade_ok = bool((upg.get('gate') or {}).get('gate_ok')) and job.get('upgrade', {}).get('enabled', True)
    input_name = os.path.basename(pre.get('input_inp') or res.get('input_inp') or u'')
    elem_type = (solved_elem_type_from_inp(inp_src) if inp_src else u'') or u'Tetra10M (C3D10M)'
    # 单元数量按 INP 中 *ELEMENT 数据行统计；INP 不可读时回退求解统计
    inp_counts = parse_counts_from_inp(inp_src) if inp_src and os.path.exists(inp_src) else {}
    elem_count = (inp_counts.get('elements')
                  or (res.get('stats') or {}).get('elements')
                  or upg.get('elements') or prep.get('elements') or pre.get('elements'))
    node_count = ((res.get('stats') or {}).get('nodes')
                  or (upg.get('gate') or {}).get('nodes_out')
                  or (prep.get('stats') or {}).get('nodes') or pre.get('nodes'))
    today = rep_cfg.get('date', 'auto')
    if today in (None, '', 'auto'):
        today = datetime.date.today().isoformat()

    temp_hint = rep_cfg.get('temp_dir') or job.get('temp_dir') or u''
    template_read = template
    if not _is_ascii(template):
        # 中文模板路径在 Py2 下 zipfile 可能打不开，先复制到 ASCII 临时目录
        template_read = os.path.join(ascii_tmp_dir(temp_hint), '_cae_ai_template.pptx')
        win_copy(template, template_read)
    doc = Pptx(template_read)

    # ---------- 第 1 页 封面 ----------
    # 标题以 INP 文件名生成的标题(job.json report.title)为准，*HEADING 仅作回退
    heading = parse_heading_from_inp(inp_src) if inp_src and os.path.exists(inp_src) else u''
    title = rep_cfg.get('title') or heading or u''
    title = re.sub(r'\s+', u'', title)
    if title:
        doc.set_shape_text(0, u'文本框 1', title)
    doc.set_cell(0, u'表格 5', 1, 1, rep_cfg.get('project_code') or rep_cfg.get('project') or u'—')
    doc.set_cell(0, u'表格 5', 2, 1, rep_cfg.get('analyst') or u'—')
    doc.set_cell(0, u'表格 5', 3, 1, rep_cfg.get('designer') or u'—')
    doc.set_cell(0, u'表格 5', 4, 1, rep_cfg.get('reviewer') or u'—')
    doc.set_cell(0, u'表格 5', 5, 1, today)
    doc.set_cell(0, u'表格 5', 6, 1, rep_cfg.get('version') or ('AUTO-' + today.replace('-', '')))

    # ---------- 第 2 页 目标/材料 ----------
    # 分析目标：封面标题去掉“分析报告”后 + 第N阶模态 ≥ 目标Hz
    title_base = (re.sub(u'分析报告$', u'', title)
                  or rep_cfg.get('project_code') or rep_cfg.get('project') or u'')
    if crit_value is None:
        crit_text = u'%s 输出 >%.1fHz 过滤后的前 %d 阶模态（未设频率判据）' % (
            title_base, float(job.get('modal', {}).get('filter_min_hz', 1.0)), need)
    else:
        crit_text = u'%s 第%d阶模态 %s %s Hz' % (
            title_base, crit_mode, op_disp, fmt_num(crit_value))
    doc.set_shape_text(1, u'矩形 29', crit_text)
    # 材料表格：模板只有 1 行数据，材料多于 1 个时复制数据行，并在可用高度内压缩行高
    mat_rows = max(1, len(mats))
    if mat_rows > 1:
        doc.clone_table_rows(1, u'表格 7', mat_rows - 1)
        # 可用高度 = 页面下限 - 表格顶边 - 标题行/表头
        avail_h = max(1.2, SECTION_LAYOUT['p2_bottom_cm']
                      - SECTION_LAYOUT['p2_table_top_cm']
                      - SECTION_LAYOUT['p2_head_h_cm'])
        doc.set_table_rows_height(
            1, u'表格 7',
            [None, None] + [min(SECTION_LAYOUT['p2_row_h_cm'], avail_h / mat_rows)]
            * mat_rows)
    for i in range(mat_rows):
        m = mats[i] if i < len(mats) else {}
        doc.set_cell(1, u'表格 7', 2 + i, 0, m.get('name') or u'—')
        doc.set_cell(1, u'表格 7', 2 + i, 1, fmt_num(m.get('density_g_cm3'), 2))
        doc.set_cell(1, u'表格 7', 2 + i, 2, fmt_num(m.get('youngs_modulus_mpa'), 0))
        doc.set_cell(1, u'表格 7', 2 + i, 3, fmt_num(m.get('poisson_ratio'), 2))

    # ---------- 第 3 页 FE 模型 ----------
    fe_lines = [
        u'分析类型：%s' % analysis_disp,
        u'单元类型：%s' % elem_type,
        u'单元尺寸：%s' % (
            u'%.2f mm' % quality['mean_edge_length_mm']
            if quality.get('mean_edge_length_mm') else u'2 mm'),
        u'单元数量：%s' % fmt_wan(elem_count),
    ]
    doc.set_shape_lines(2, u'文本框 2', fe_lines)
    imgs3 = res.get('images') or {}
    asm_img = imgs3.get('assembly')
    set_shots = [it.get('file') for it in (imgs3.get('fe_sets') or [])
                 if it.get('file') and os.path.exists(it.get('file'))]
    if asm_img and os.path.exists(asm_img):
        # 上下平分：装配图 8x8cm 放上半区右半；下半区按分图数量分区放 7x7cm 分图
        pw, ph = doc.page_w_cm, doc.page_h_cm
        mid = ph / 2.0
        asm_cm = 8.0
        # 右边界留 1cm 后再左移 3cm；上半区垂直居中后下移 1cm（见 SECTION_LAYOUT）
        ax = pw - asm_cm - SECTION_LAYOUT['p3_asm_right_pad_cm']
        ay = max(0.2, (mid - asm_cm) / 2.0 + SECTION_LAYOUT['p3_asm_down_cm'])
        doc.replace_picture(2, u'图片 7', open(asm_img, 'rb').read(),
                            place_cm=(ax, ay, asm_cm, asm_cm))
        slots = [u'图片 8', u'图片 6']
        n = len(set_shots)
        if n:
            band_h = ph - mid
            margin, gap = 1.0, SECTION_LAYOUT['p3_set_gap_cm']
            usable_w = pw - 2 * margin
            size = 7.0
            if n * size + (n - 1) * gap > usable_w:
                size = (usable_w - (n - 1) * gap) / float(n)
            size = min(size, band_h - 0.6)
            total = n * size + (n - 1) * gap
            x0 = (pw - total) / 2.0
            y0 = mid + (band_h - size) / 2.0
            for i, f in enumerate(set_shots):
                px = x0 + i * (size + gap)
                data = open(f, 'rb').read()
                if i < len(slots):
                    doc.replace_picture(2, slots[i], data,
                                        place_cm=(px, y0, size, size))
                else:
                    doc.add_picture(2, u'图片 7', data,
                                    place_cm=(px, y0, size, size))
        for i in range(min(n, len(slots)), len(slots)):
            doc.remove_shape(2, slots[i])
    else:
        # 旧结果回退：只有一张 FE 模型图
        fe_img = imgs3.get('fe_model') or os.path.join(work_dir, 'fe_model.png')
        if os.path.exists(fe_img):
            n_inst = int((res.get('stats') or {}).get('instances') or 1)
            if n_inst <= 1:
                doc.replace_picture(
                    2, u'图片 7', open(fe_img, 'rb').read(),
                    place_cm=(doc.page_w_cm - 12.0 - 1.5,
                              (doc.page_h_cm - 12.0) / 2.0, 12.0, 12.0))
            else:
                doc.replace_picture(2, u'图片 7', open(fe_img, 'rb').read(),
                                    size_cm=(10, 10), align='right')
        doc.remove_shape(2, u'图片 8')
        doc.remove_shape(2, u'图片 6')

    # ---------- 第 4 页 结果 1-4 阶 ----------
    pic_names = [u'图片 7', u'图片 9', u'图片 11', u'图片 12']
    label_names = [u'文本框 10', u'文本框 15', u'文本框 16', u'文本框 2']
    images = (res.get('images') or {}).get('modes') or {}
    legends = (res.get('images') or {}).get('legends') or {}
    for i in range(min(len(pic_names), len(modes))):
        mode = modes[i]
        png = images.get(str(mode['mode']))
        label = u'第%d阶模态 %sHz' % (mode['mode'], fmt_hz_int(mode['frequency_hz']))
        if not (png and os.path.exists(png)):
            label += u'（云图未生成）'
        doc.set_shape_text(3, label_names[i], label)
        if png and os.path.exists(png):
            model_data = open(png, 'rb').read()
            box = doc.picture_box(3, pic_names[i]) or (0.0, 0.0, 9.0, 6.6)
            y0 = box[1]
            lg = legends.get(str(mode['mode']))
            # 优先：拼图脚本生成的单图（旧流程产物 mode_compose.json）
            comp = None
            try:
                cc_path = os.path.join(work_dir, 'mode_compose.json')
                if os.path.exists(cc_path):
                    cc = load_json(cc_path)
                    if cc.get('ok'):
                        comp = (cc.get('modes') or {}).get(str(mode['mode']))
            except Exception:
                comp = None
            if comp and comp.get('file') and os.path.exists(comp['file']):
                # 拼接后的单图固定显示尺寸 11×6cm；整体水平左移 1cm
                pic_w, pic_h = 11.0, 6.0
                if i % 2 == 0:
                    cx = doc.page_w_cm / 2.0 - pic_w
                else:
                    cx = doc.page_w_cm - pic_w
                cx -= 1.0
                doc.replace_picture(3, pic_names[i], open(comp['file'], 'rb').read(),
                                    place_cm=(cx, y0, pic_w, pic_h))
            elif lg and os.path.exists(lg):
                # 兼容旧结果：模型图与图例图分开，走叠加布局
                ldata = open(lg, 'rb').read()
                try:
                    liw, lih = struct.unpack('>II', ldata[16:24])
                except Exception:
                    liw, lih = 4, 3
                lh = 5.76
                h_keep = 0.379
                lw = lh * (0.25 * liw) / (h_keep * lih) if (liw and lih) else 7.2
                combo_w = lw + 9.0
                if i % 2 == 0:
                    cx = doc.page_w_cm / 2.0 - combo_w
                else:
                    cx = doc.page_w_cm - combo_w
                doc.replace_picture(3, pic_names[i], ldata,
                                    place_cm=(cx, y0, lw, lh),
                                    src_rect=(0.0, 0.0, 0.75, 1 - h_keep))
                try:
                    miw, mih = struct.unpack('>II', model_data[16:24])
                except Exception:
                    miw, mih = 4, 3
                mw = 9.0
                mh = mw * mih / float(miw) if miw else 6.6
                doc.add_picture(3, pic_names[i], model_data,
                                place_cm=(cx + lw, y0 + (lh - mh) / 2.0 + 0.5, mw, mh))
            else:
                # 新流程：单张图已在画布内摆好模型+图例，直接按 11×6cm 插入
                pic_w, pic_h = 11.0, 6.0
                if i % 2 == 0:
                    cx = doc.page_w_cm / 2.0 - pic_w
                else:
                    cx = doc.page_w_cm - pic_w
                cx -= 1.0
                doc.replace_picture(3, pic_names[i], model_data,
                                    place_cm=(cx, y0, pic_w, pic_h))
    for i in range(len(modes), len(pic_names)):
        doc.remove_shape(3, pic_names[i])
        doc.set_shape_text(3, label_names[i], u'')

    # ---------- 第 5 页 结论 ----------
    first = modes[0]
    if crit_value is None:
        target_disp = u'未设置'
        conclusion = u'仅输出模态结果（未设频率判据）'
    else:
        target_disp = u'%s%sHz' % (op_disp, fmt_num(crit_value))
        crit_entry = None
        for m in modes:
            if int(m['mode']) == crit_mode:
                crit_entry = m
                break
        if crit_entry is None:
            conclusion = u'未判定（缺少第%d阶）' % crit_mode
        else:
            v = float(crit_entry['frequency_hz'])
            ok = {'>=': v >= crit_value, '>': v > crit_value,
                  '<=': v <= crit_value, '<': v < crit_value,
                  '==': abs(v - crit_value) < 1e-9}.get(crit_op, v >= crit_value)
            conclusion = u'OK' if ok else u'NG'
    # 方案列 = 项目版本号：界面/文件名解析值，最后回退日期
    ver = (rep_cfg.get('version') or version_from_inp(
        res.get('input_inp') or job.get('input_inp')) or today)
    doc.set_cell(4, u'表格 7', 1, 0, ver)
    doc.set_cell(4, u'表格 7', 1, 1, u'%sHz' % fmt_hz_int(first['frequency_hz']))
    doc.set_cell(4, u'表格 7', 1, 2, target_disp)
    doc.set_cell(4, u'表格 7', 1, 3, conclusion)
    # 结论 NG 红字、OK 绿字：微软雅黑 18 号加粗
    if conclusion == u'OK':
        doc.style_cell(4, u'表格 7', 1, 3, 18, color=u'00B050', bold=True)
    elif conclusion == u'NG':
        doc.style_cell(4, u'表格 7', 1, 3, 18, color=u'FF0000', bold=True)

    # ---------- 统一字体 ----------
    # 页标题：微软雅黑 20 号；两字/三字标题中间补空格，与四字标题等宽
    doc.set_shape_text(1, u'标题 1', pad_title(u'分析目标'), 0)
    doc.set_shape_text(1, u'标题 1', pad_title(u'材料'), 1)
    doc.set_shape_text(2, u'标题 1', pad_title(u'FE 模型'))
    doc.set_shape_text(3, u'文本框 1', pad_title(u'分析结果'))
    # 「结论」两字之间补 3 个空格（比默认少一个）
    doc.set_shape_text(4, u'矩形 5', u'结' + u' ' * 3 + u'论')
    for idx, name, nth in ((1, u'标题 1', 0), (1, u'标题 1', 1), (2, u'标题 1', 0),
                           (3, u'文本框 1', 0)):
        doc.style_shape(idx, name, 20, nth=nth)
    # 第 5 页「结论」：微软雅黑 30 号白字，置于 (2.43, 8.80)cm，最顶层
    doc.style_shape(4, u'矩形 5', 30)
    doc.set_shape_color(4, u'矩形 5', u'FFFFFF')
    doc.set_shape_position(4, u'矩形 5', 2.43, 8.80)
    doc.bring_to_front(4, u'矩形 5')
    # 正文：微软雅黑 18 号（第 3 页 FE 信息不缩进；第 4 页标签框窄，不缩进）
    doc.style_shape(1, u'矩形 29', 18, indent=True)
    doc.style_shape(2, u'文本框 2', 18)
    for name in (u'文本框 10', u'文本框 15', u'文本框 16', u'文本框 2'):
        doc.style_shape(3, name, 18)

    out_dir = os.path.dirname(output)
    if out_dir and not os.path.isdir(out_dir):
        os.makedirs(out_dir)
    if _is_ascii(output):
        doc.save(output)
    else:
        # 先写到 ASCII 临时文件，再用宽字符 API 移到中文目标路径
        tmp_out = os.path.join(ascii_tmp_dir(temp_hint), '_cae_ai_report.pptx')
        doc.save(tmp_out)
        try:
            win_copy(tmp_out, output, move=True)
        except Exception as exc:
            # 目标被 PowerPoint/WPS 打开时会锁文件：换个名字保存，不让整条流程失败
            say(u'[WARN] cannot overwrite %s (%s)' % (output, exc))
            base, ext = os.path.splitext(output)
            alt = u'%s_new%s' % (base, ext)
            try:
                win_copy(tmp_out, alt, move=True)
                output = alt
                say(u'[WARN] report saved as %s (close the old file and rename if needed)' % alt)
            except Exception as exc2:
                say(u'[ERROR] report save failed: %s' % exc2)
                raise
    say(u'[OK] report -> %s' % output)
    say(u'     materials(%d): %s' % (len(mats), u'; '.join(
        u'%s rho=%s E=%s nu=%s' % (m.get('name'), m.get('density_g_cm3'),
                                   m.get('youngs_modulus_mpa'),
                                   m.get('poisson_ratio')) for m in mats)))
    say(u'     criterion: mode %d %s %s -> %s' % (crit_mode, crit_op, crit_value, conclusion))
    # 清理本次产生的中间文件，只保留 inp、odb、报告
    cleanup_intermediate(job, res, work_dir, output)
    return 0


if __name__ == '__main__':
    sys.exit(main())
