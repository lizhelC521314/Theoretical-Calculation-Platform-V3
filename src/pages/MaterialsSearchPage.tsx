import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type CtrUser } from '@app/api';
import { clearUnsaved, markUnsaved, registerSaveHandler } from '../unsaved';
import { IS_STANDARD } from '../edition';
import { MaterialCurvePlot } from '../components/MaterialCurvePlot';
import {
  buildMaterialRecord,
  draftFromRecord,
  FLUID_TABLE_HEADER,
  fluidFileName,
  porousFileName,
  MATERIAL_CURVE_FIELDS,
  MATERIAL_FIELDS,
  MATERIAL_STATE_LABEL,
  MATERIAL_TYPE_LABEL,
  materialCsvFileName,
  materialFileName,
  materialRecordToCsv,
  parseCurveCsv,
  parseMaterialFileName,
  parseMaterialRecord,
  validateMaterialDraft,
  syncCurveDerived,
  type MaterialCurve,
  type MaterialCurveKey,
  type MaterialDraft,
  type MaterialRecord,
  type MaterialState,
  type MaterialType,
} from '../report/material';
import { UNC_MATERIAL_LIB } from '../report/materialCommon';

interface Props {
  user: CtrUser;
}

interface MaterialFile {
  name: string;
  size: number;
  mtime: string;
  fullPath: string;
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 曲线横纵轴名称（编辑表头使用） */
const CURVE_AXIS: Record<MaterialCurveKey, { x: string; y: string }> = {
  engineeringStressStrainCurve: { x: '应变 (%)', y: '应力 (MPa)' },
  stressStrainCurve: { x: '应变 (%)', y: '应力 (MPa)' },
  plasticStressStrainCurve: { x: '应变 (%)', y: '应力 (MPa)' },
  fatigueCurve: { x: '寿命 (cycles)', y: '应力 (MPa)' },
  absorptionCurve: { x: '频率 (Hz)', y: '吸声系数' },
};

/** 复制曲线时可选的列：cae = 应变 ÷ 100（CAE 用的无量纲应变） */
type CopyColumnId = 'x' | 'y' | 'cae';

const CURVE_COPY_COLUMNS: Record<MaterialCurveKey, Array<{ id: CopyColumnId; label: string }>> = {
  engineeringStressStrainCurve: [
    { id: 'x', label: '应变 (%)' },
    { id: 'y', label: '应力 (MPa)' },
  ],
  stressStrainCurve: [
    { id: 'x', label: '应变 (%)' },
    { id: 'y', label: '应力 (MPa)' },
  ],
  plasticStressStrainCurve: [
    { id: 'x', label: '应变 (%)' },
    { id: 'y', label: '应力 (MPa)' },
    { id: 'cae', label: '应变（CAE）' },
  ],
  fatigueCurve: [
    { id: 'x', label: '寿命 (cycles)' },
    { id: 'y', label: '应力 (MPa)' },
  ],
  absorptionCurve: [
    { id: 'x', label: '频率 (Hz)' },
    { id: 'y', label: '吸声系数' },
  ],
};

const copyColumnValue = (p: { x: number; y: number }, id: CopyColumnId) =>
  id === 'cae' ? Number((p.x / 100).toPrecision(12)) : id === 'x' ? p.x : p.y;

/**
 * 曲线数据点输入框：以字符串承载输入过程，失焦或回车时提交数值，
 * 避免输入 "0." / "-" 等中间态被立即解析成 NaN 而无法继续输入。
 */
function CurvePointInput({ value, onCommit }: { value: number; onCommit: (n: number) => void }) {
  const toText = (v: number) => (Number.isFinite(v) ? String(v) : '');
  const [text, setText] = useState(() => toText(value));
  useEffect(() => {
    setText(toText(value));
  }, [value]);
  const commit = () => {
    const raw = text.trim();
    onCommit(raw === '' ? NaN : Number(raw));
  };
  return (
    <input
      className="mat-cell-input"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

/** 材料检索：布局与试验报告检索一致 —— 上方列表（可拖动调高），下方预览选中的材料记录 */
export function MaterialsSearchPage({ user }: Props) {
  const [files, setFiles] = useState<MaterialFile[]>([]);
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [keyword, setKeyword] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | MaterialType>('all');
  const [stateFilter, setStateFilter] = useState<'all' | MaterialState>('all');
  const [tempFilter, setTempFilter] = useState('23'); // 温度筛选默认 23℃
  const [modulusMin, setModulusMin] = useState(''); // 弹性模量 ≥ 输入值
  const [supplierFilter, setSupplierFilter] = useState(''); // 供应商筛选（逗号分隔多关键词 OR 匹配）
  const [selected, setSelected] = useState<MaterialFile | null>(null);
  const [record, setRecord] = useState<MaterialRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [readBusy, setReadBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // 编辑已导入记录（修正导入错误）
  const [editDraft, setEditDraft] = useState<MaterialDraft | null>(null);
  const [editIssues, setEditIssues] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // 流体属性表编辑：以字符串矩阵承载单元格，保存时解析为数值
  const [editFluidCells, setEditFluidCells] = useState<string[][]>([]);

  // 列表区 / 预览区 高度比例（0.15 ~ 0.85，默认 0.4，与试验报告检索一致）
  const [listRatio, setListRatio] = useState<number>(() => {
    const v = window.localStorage.getItem('ctr.materialSearchListRatio');
    const n = v ? Number(v) : 0.4;
    return Number.isFinite(n) && n >= 0.15 && n <= 0.85 ? n : 0.4;
  });

  useEffect(() => {
    window.localStorage.setItem('ctr.materialSearchListRatio', String(listRatio));
  }, [listRatio]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2600);
  };

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const ping = await api.db.ping();
      setReachable(ping.reachable);
      const res = await api.db.list({ libType: 'material' });
      if (res.ok) setFiles(res.files || []);
      else setError(res.message || '读取材料库失败');
    } catch (e) {
      setError(`读取材料库失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 供应商列与弹性模量筛选都需要记录内容（文件名里没有），进入页面后逐批读取并缓存
  const [recCache, setRecCache] = useState<Record<string, MaterialRecord | null>>({});
  const [cacheBusy, setCacheBusy] = useState(false);
  // 勾选的材料文件，用于导出部分明细；为空时导出当前筛选结果
  const [checked, setChecked] = useState<Set<string>>(new Set());

  useEffect(() => {
    const todo = files.filter((f) => !(f.fullPath in recCache));
    if (!todo.length) return;
    let cancelled = false;
    setCacheBusy(true);
    (async () => {
      // 每次并发 6 个，避免 UNC 共享目录上同时打开过多文件
      for (let i = 0; i < todo.length; i += 6) {
        const batch = todo.slice(i, i + 6);
        const part = await Promise.all(
          batch.map(async (f) => {
            try {
              const res = await api.db.readText({ fullPath: f.fullPath });
              return [f.fullPath, res.ok && res.text ? parseMaterialRecord(res.text) : null] as const;
            } catch {
              return [f.fullPath, null] as const;
            }
          }),
        );
        if (cancelled) return;
        setRecCache((prev) => {
          const next = { ...prev };
          part.forEach(([k, v]) => {
            next[k] = v;
          });
          return next;
        });
      }
      if (!cancelled) setCacheBusy(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [files, recCache]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const temp = tempFilter.trim() === '' ? null : Number(tempFilter);
    const eMin = modulusMin.trim() === '' ? null : Number(modulusMin);
    const suppKw = supplierFilter
      .split(/[,，]/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return files
      .map((f) => {
        // 记录读回后以记录为准（新命名不含类型/状态段，文件名反解仅作加载前兜底）
        const rec = recCache[f.fullPath];
        const meta = rec
          ? {
              type: rec.type,
              name: rec.name,
              grade: rec.grade,
              series: rec.series,
              supplier: rec.supplier,
              temperature: rec.temperature,
              state: rec.state,
            }
          : { ...parseMaterialFileName(f.name), name: '' };
        return { file: f, meta };
      })
      .filter((r) => (typeFilter === 'all' ? true : r.meta.type === typeFilter))
      .filter((r) => (stateFilter === 'all' ? true : r.meta.state === stateFilter))
      // 温度：等于操作者输入值（允许 0.01 误差），留空表示不限
      .filter((r) =>
        temp == null || !Number.isFinite(temp)
          ? true
          : r.meta.temperature != null && Math.abs(r.meta.temperature - temp) < 0.01,
      )
      // 弹性模量：≥ 操作者输入值，未记录模量的记录不参与
      .filter((r) => {
        if (eMin == null || !Number.isFinite(eMin)) return true;
        const rec = recCache[r.file.fullPath];
        return rec != null && rec.elasticModulus != null && rec.elasticModulus >= eMin;
      })
      // 供应商：逗号分隔多关键词 OR 匹配，任一命中即保留；留空表示不限
      .filter((r) => {
        if (!suppKw.length) return true;
        const s = (r.meta.supplier || '').toLowerCase();
        return suppKw.some((k) => s.includes(k));
      })
      .filter((r) =>
        kw
          ? r.meta.grade.toLowerCase().includes(kw) ||
            r.meta.series.toLowerCase().includes(kw) ||
            r.meta.name.toLowerCase().includes(kw) ||
            (r.meta.supplier || '').toLowerCase().includes(kw) ||
            r.file.name.toLowerCase().includes(kw)
          : true,
      )
      .sort((a, b) => b.file.mtime.localeCompare(a.file.mtime));
  }, [files, keyword, typeFilter, stateFilter, tempFilter, modulusMin, supplierFilter, recCache]);

  const typeOf = (f: MaterialFile) =>
    recCache[f.fullPath]?.type ?? parseMaterialFileName(f.name).type;
  const convCount = files.filter((f) => typeOf(f) === 'conventional').length;
  const hyperCount = files.filter((f) => typeOf(f) === 'hyperelastic').length;
  const fluidCount = files.length - convCount - hyperCount;
  const allFilteredChecked =
    filtered.length > 0 && filtered.every((r) => checked.has(r.file.fullPath));

  // 预览请求序号：防止快速切换行时，较慢的旧请求覆盖新选中的内容
  const reqSeq = useRef(0);

  /** 单击：读取 Parquet 记录并在下方预览 */
  const selectFile = useCallback(async (f: MaterialFile) => {
    const seq = ++reqSeq.current;
    setSelected(f);
    setRecord(null);
    setEditDraft(null);
    setEditIssues([]);
    clearUnsaved();
    setError('');
    setReadBusy(true);
    const stale = () => seq !== reqSeq.current;
    try {
      const res = await api.db.readText({ fullPath: f.fullPath });
      if (stale()) return;
      if (!res.ok || !res.text) {
        setError(`材料记录读取失败：${res.message || '无法读取'}`);
        return;
      }
      const rec = parseMaterialRecord(res.text);
      if (!rec) {
        setError('材料记录格式无法识别');
        return;
      }
      setRecord(rec);
    } catch (e) {
      if (!stale()) setError(`读取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (!stale()) setReadBusy(false);
    }
  }, []);

  /** 双击：调用系统默认程序打开原文 */
  const openFile = useCallback(async (f: MaterialFile) => {
    const res = await api.app.openPath(f.fullPath);
    if (!res.ok) setError(`无法用本地程序打开：${res.message || '未知错误'}`);
  }, []);

  /** 删除材料记录：二次确认 → 主进程删除 → 刷新列表并清理选中态 */
  const removeFile = useCallback(
    async (f: MaterialFile) => {
      if (!window.confirm(`确定删除该材料记录吗？\n\n${f.name}\n\n删除后无法恢复。`)) return;
      setBusy(true);
      setError('');
      try {
        const res = await api.db.remove({ fullPath: f.fullPath });
        if (res.ok) {
          if (selected?.fullPath === f.fullPath) {
            reqSeq.current += 1; // 使进行中的预览请求失效
            setSelected(null);
            setRecord(null);
            setReadBusy(false);
          }
          showToast('已删除该材料记录');
          await refresh();
        } else {
          setError(`删除失败：${res.message || '未知错误'}`);
        }
      } catch (e) {
        setError(`删除失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBusy(false);
      }
    },
    [refresh, selected],
  );

  // 列表/预览水平拖动
  const handleListResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const container = (e.currentTarget.parentElement as HTMLElement) || null;
      if (!container) return;
      const startY = e.clientY;
      const startRatio = listRatio;
      const startH = container.getBoundingClientRect().height;
      const minR = 0.15,
        maxR = 0.85;
      const onMove = (ev: MouseEvent) => {
        const deltaY = ev.clientY - startY;
        const next = startRatio + deltaY / startH;
        setListRatio(Math.min(maxR, Math.max(minR, next)));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
    },
    [listRatio],
  );

  const selectedMeta = selected ? parseMaterialFileName(selected.name) : null;

  // 保存修改后（可能改名）等列表刷新完成，用新文件对象替换选中项，保证头部信息准确
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingPath) return;
    const f = files.find((x) => x.fullPath === pendingPath);
    if (f) {
      setSelected(f);
      setPendingPath(null);
    }
  }, [files, pendingPath]);

  /** 检索处下载格式为 CSV（与 Parquet 同名，扩展名 .csv） */
  const downloadCsv = async () => {
    if (!record) return;
    const res = await api.file.save({
      defaultName: materialCsvFileName(record),
      content: materialRecordToCsv(record),
    });
    if (res.ok) showToast('CSV 已保存');
    else if (!res.canceled) showToast('保存 CSV 失败');
  };

  /** 导出材料明细（仅文件名）：优先导出勾选项，否则导出当前筛选结果 */
  const exportDetails = async () => {
    const rows = checked.size
      ? files.filter((f) => checked.has(f.fullPath))
      : filtered.map((r) => r.file);
    if (!rows.length) {
      showToast('没有可导出的材料');
      return;
    }
    const content = [
      '\uFEFF文件名',
      ...rows.map((f) => `"${f.name.replace(/"/g, '""')}"`),
    ].join('\r\n');
    const stamp = new Date().toISOString().slice(0, 10);
    const res = await api.file.save({
      defaultName: `材料明细_${stamp}.csv`,
      content,
    });
    if (res.ok) showToast(`已导出 ${rows.length} 条材料明细`);
    else if (!res.canceled) showToast('导出明细失败');
  };

  const toggleChecked = (fullPath: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(fullPath)) next.delete(fullPath);
      else next.add(fullPath);
      return next;
    });
  };


  /** 复制曲线数据：先勾选列，再只复制选中列（未勾选列不写入剪贴板） */
  const [copyState, setCopyState] = useState<{
    key: MaterialCurveKey;
    curve: MaterialCurve;
    selected: CopyColumnId[];
  } | null>(null);

  const openCopyColumns = useCallback((key: MaterialCurveKey, curve: MaterialCurve | null) => {
    if (!curve?.points.length) return;
    setCopyState({ key, curve, selected: CURVE_COPY_COLUMNS[key].map((c) => c.id) });
  }, []);

  const toggleCopyColumn = (id: CopyColumnId) => {
    setCopyState((prev) =>
      prev
        ? {
            ...prev,
            selected: prev.selected.includes(id)
              ? prev.selected.filter((k) => k !== id)
              : [...prev.selected, id],
          }
        : prev,
    );
  };

  const confirmCopyColumns = () => {
    if (!copyState) return;
    const cols = CURVE_COPY_COLUMNS[copyState.key].filter((c) => copyState.selected.includes(c.id));
    if (!cols.length) {
      showToast('请至少选择一列');
      return;
    }
    const lines = [
      cols.map((c) => c.label).join(','),
      ...copyState.curve.points.map((p) => cols.map((c) => copyColumnValue(p, c.id)).join(',')),
    ];
    navigator.clipboard
      .writeText(lines.join('\n'))
      .then(() => showToast('曲线数据已复制'))
      .catch(() => showToast('复制失败，请检查剪贴板权限'));
    setCopyState(null);
  };

  /** 进入编辑：把记录还原为草稿 */
  const startEdit = () => {
    if (!record) return;
    setEditDraft(draftFromRecord(record));
    setEditIssues([]);
    setEditFluidCells(
      (record.fluidPoints || []).map((p) =>
        [p.temperature, p.density, p.dynamicViscosity, p.thermalConductivity, p.specificHeat].map(
          String,
        ),
      ),
    );
  };

  const FLUID_KEYS = ['temperature', 'density', 'dynamicViscosity', 'thermalConductivity', 'specificHeat'] as const;

  /** 编辑流体单元格：同步字符串矩阵与草稿中的数值（非法输入记为 NaN，保存时校验拦截） */
  const patchFluidCell = (row: number, col: number, raw: string) => {
    markUnsaved();
    setEditFluidCells((prev) => prev.map((r, i) => (i === row ? r.map((c, j) => (j === col ? raw : c)) : r)));
    setEditDraft((prev) => {
      if (!prev) return prev;
      const num = raw.trim() === '' ? NaN : Number(raw);
      const points = (prev.fluidPoints || []).map((p, i) =>
        i === row ? { ...p, [FLUID_KEYS[col]]: num } : p,
      );
      return { ...prev, fluidPoints: points };
    });
  };

  const addFluidRow = () => {
    markUnsaved();
    setEditFluidCells((prev) => [...prev, ['', '', '', '', '']]);
    setEditDraft((prev) =>
      prev
        ? {
            ...prev,
            fluidPoints: [
              ...(prev.fluidPoints || []),
              { temperature: NaN, density: NaN, dynamicViscosity: NaN, thermalConductivity: NaN, specificHeat: NaN },
            ],
          }
        : prev,
    );
  };

  const removeFluidRow = (row: number) => {
    markUnsaved();
    setEditFluidCells((prev) => prev.filter((_, i) => i !== row));
    setEditDraft((prev) =>
      prev ? { ...prev, fluidPoints: (prev.fluidPoints || []).filter((_, i) => i !== row) } : prev,
    );
  };

  const clearFluidRows = () => {
    markUnsaved();
    setEditFluidCells([]);
    setEditDraft((prev) => (prev ? { ...prev, fluidPoints: null } : prev));
  };

  const patchEdit = (key: keyof MaterialDraft, value: string) => {
    markUnsaved();
    setEditDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const patchEditCurve = (key: MaterialCurveKey, curve: MaterialCurve | null) => {
    markUnsaved();
    setEditDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev, [key]: curve };
      return syncCurveDerived(next, key);
    });
  };

  /** 直接编辑曲线数据点（表格内修改 x / y） */
  const patchEditCurvePoint = (key: MaterialCurveKey, index: number, axis: 'x' | 'y', value: number) => {
    markUnsaved();
    setEditDraft((prev) => {
      if (!prev) return prev;
      const curve = prev[key];
      if (!curve) return prev;
      const points = curve.points.map((p, i) => (i === index ? { ...p, [axis]: value } : p));
      const next = { ...prev, [key]: { ...curve, points } };
      return syncCurveDerived(next, key);
    });
  };

  /** 追加一个数据点：横轴按上一行递增（吸声曲线 2 倍频，疲劳曲线 10 倍寿命） */
  const addEditCurvePoint = (key: MaterialCurveKey) => {
    markUnsaved();
    setEditDraft((prev) => {
      if (!prev) return prev;
      const curve = prev[key];
      const points = curve?.points || [];
      const last = points[points.length - 1];
      const base = last && Number.isFinite(last.x) ? last.x : 0;
      const nextX =
        base > 0
          ? key === 'absorptionCurve'
            ? Math.round(base * 2)
            : key === 'fatigueCurve'
              ? base * 10
              : Math.round(base * 10) / 10
          : key === 'absorptionCurve'
            ? 125
            : key === 'fatigueCurve'
              ? 10000
              : 1;
      const next = {
        ...prev,
        [key]: {
          sourceName: curve?.sourceName || '手工录入',
          points: [...points, { x: nextX, y: 0 }],
        },
      };
      return syncCurveDerived(next, key);
    });
  };

  const removeEditCurvePoint = (key: MaterialCurveKey, index: number) => {
    markUnsaved();
    setEditDraft((prev) => {
      if (!prev) return prev;
      const curve = prev[key];
      if (!curve) return prev;
      const points = curve.points.filter((_, i) => i !== index);
      const next = { ...prev, [key]: points.length ? { ...curve, points } : null };
      return syncCurveDerived(next, key);
    });
  };

  const editCurveInputRef = useRef<HTMLInputElement | null>(null);
  const editCurveTarget = useRef<MaterialCurveKey>('stressStrainCurve');

  const pickEditCurveFile = (key: MaterialCurveKey) => {
    editCurveTarget.current = key;
    editCurveInputRef.current?.click();
  };

  const onEditCurveFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = parseCurveCsv(String(reader.result || ''));
      if (res.error) {
        showToast(`曲线解析失败：${res.error}`);
        return;
      }
      const key = editCurveTarget.current;
      patchEditCurve(key, { sourceName: file.name, points: res.points });
      showToast(`已解析 ${res.points.length} 个数据点`);
    };
    reader.onerror = () => showToast('曲线文件读取失败');
    reader.readAsText(file, 'utf-8');
  };

  /** 保存修改：校验 → 重算文件名 → 覆写 Parquet（改名时删除旧文件） */
  const saveEdit = async (): Promise<boolean> => {
    if (!editDraft) return true;
    if (!record || !selected) return false;
    const v = validateMaterialDraft(editDraft);
    if (v.errors.length) {
      setEditIssues(v.errors.map((i) => `${i.field}：${i.message}`));
      showToast('存在校验错误，请先修正');
      return false;
    }
    setSaving(true);
    try {
      const next = buildMaterialRecord(editDraft, {
        username: user.username,
        displayName: user.displayName,
        previous: record,
      });
      const hardness =
        next.type === 'hyperelastic' && next.hardness !== null ? String(next.hardness) : '';
      const newName =
        next.type === 'fluid'
          ? fluidFileName(next.name, next.grade)
          : next.type === 'porous'
            ? porousFileName(next.grade)
            : materialFileName(next.grade, next.series, next.temperature ?? 0, next.supplier, hardness);
      const res = await api.material.write({ record: next, fileName: newName, overwrite: true });
      if (!res.ok) {
        setError(`保存失败：${res.message || '未知错误'}`);
        return false;
      }
      const oldPath = selected.fullPath;
      if (res.filePath && res.filePath !== oldPath) {
        await api.db.remove({ fullPath: oldPath });
      }
      setRecord(next);
      setRecCache((prev) => ({ ...prev, [(res.filePath || oldPath)]: next, [oldPath]: next }));
      // 等列表刷新完成后按新路径重新定位选中项，刷新头部文件名/大小/时间
      setPendingPath(res.filePath || oldPath);
      setEditDraft(null);
      setEditIssues([]);
      clearUnsaved();
      showToast(`已保存修改（第 ${next.revision} 版）`);
      await refresh();
      return true;
    } catch (e) {
      setError(`保存失败：${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // 编辑期间把保存动作注册给退出守卫；字段变化时刷新闭包，保证保存的是最新草稿
  useEffect(() => {
    if (!editDraft) return;
    registerSaveHandler(saveEdit);
    return () => registerSaveHandler(null);
  }, [editDraft]);

  // 离开页面时注销保存回调并清除未保存标记，避免退出确认误判
  useEffect(
    () => () => {
      registerSaveHandler(null);
      clearUnsaved();
    },
    [],
  );

  /** 批量整理已导入材料的文件名：超弹性材料补入硬度段 */
  const normalizeFileNames = async () => {
    if (
      !window.confirm(
        '将按「牌号+系列号+温度+硬度+供应商」重新命名已导入的超弹性材料文件，工程塑料保持不变。\n\n文件较多时可能需要一些时间，是否继续？',
      )
    ) {
      return;
    }
    setBusy(true);
    let renamed = 0;
    let skipped = 0;
    let failed = 0;
    const cacheUpdates: Record<string, MaterialRecord | null> = {};
    try {
      for (const f of files) {
        let rec = recCache[f.fullPath];
        if (rec === undefined) {
          const res = await api.db.readText({ fullPath: f.fullPath });
          rec = res.ok && res.text ? parseMaterialRecord(res.text) : null;
        }
        if (!rec || rec.type !== 'hyperelastic') continue;
        const hardness = rec.hardness !== null ? String(rec.hardness) : '';
        if (!hardness) {
          skipped++;
          continue;
        }
        const expected = materialFileName(
          rec.grade,
          rec.series,
          rec.temperature ?? 0,
          rec.supplier,
          hardness,
        );
        if (expected === f.name) {
          skipped++;
          continue;
        }
        const res = await api.material.write({ record: rec, fileName: expected, overwrite: false });
        if (!res.ok || !res.filePath) {
          failed++;
          continue;
        }
        await api.db.remove({ fullPath: f.fullPath });
        cacheUpdates[res.filePath] = rec;
        if (selected?.fullPath === f.fullPath) {
          setSelected({ ...f, fullPath: res.filePath, name: expected });
        }
        renamed++;
      }
      if (Object.keys(cacheUpdates).length) {
        setRecCache((prev) => ({ ...prev, ...cacheUpdates }));
      }
      showToast(`文件名整理完成：重命名 ${renamed} 个，跳过 ${skipped} 个，失败 ${failed} 个`);
      await refresh();
    } catch (e) {
      setError(`整理文件名失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="test-search">
      <div className="settings-card">
        <div className="ts-head">
          <h3>材料检索</h3>
          <div className="ts-status">
            <span>
              服务器状态：
              {reachable === null ? (
                '检测中…'
              ) : reachable ? (
                <b className="ok">可达</b>
              ) : (
                <b className="warn">不可达，请检查网络或 UNC 路径</b>
              )}
            </span>
            <span className="chip">工程塑料 {convCount}</span>
            <span className="chip">超弹性 {hyperCount}</span>
            <span className="chip">流体 {fluidCount}</span>
            <button
              className="btn-ghost sm"
              onClick={refresh}
              disabled={busy}
            >
              {busy ? '刷新中…' : '刷新'}
            </button>
            {!IS_STANDARD && (
              <button
                className="btn-ghost sm"
                onClick={normalizeFileNames}
                disabled={busy || cacheBusy}
                title="为已导入的超弹性材料文件名补入硬度段（牌号+系列号+温度+硬度+供应商）"
              >
                整理文件名
              </button>
            )}
            <button
              className="btn-ghost sm"
              onClick={exportDetails}
              disabled={busy || files.length === 0}
              title="导出材料文件名明细：勾选后导出勾选项，未勾选时导出当前筛选结果"
            >
              导出明细{checked.size ? `（${checked.size}）` : ''}
            </button>
          </div>
        </div>
        <div className="ts-toolbar">
          <input
            className="search-input"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="输入牌号 / 系列号 / 文件名 关键字过滤"
          />
          <select
            className="tu-project"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | MaterialType)}
          >
            <option value="all">全部类型</option>
            <option value="conventional">工程塑料</option>
            <option value="hyperelastic">超弹性材料</option>
            <option value="fluid">流体</option>
            <option value="porous">多孔介质</option>
          </select>
          <select
            className="tu-project"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value as 'all' | MaterialState)}
            title="按湿态 / 干态筛选"
          >
            <option value="all">全部状态</option>
            <option value="wet">湿态</option>
            <option value="dry">干态</option>
          </select>
          <label className="mat-filter-inline" title="温度筛选，留空表示不限">
            <span>温度</span>
            <input
              className="search-input sm"
              type="number"
              step="0.5"
              value={tempFilter}
              onChange={(e) => setTempFilter(e.target.value)}
              placeholder="全部"
            />
            <span className="small muted">℃</span>
          </label>
          <label className="mat-filter-inline" title="弹性模量 ≥ 输入值，留空表示不限">
            <span>弹性模量 ≥</span>
            <input
              className="search-input sm"
              type="number"
              step="100"
              value={modulusMin}
              onChange={(e) => setModulusMin(e.target.value)}
              placeholder="不限"
            />
            <span className="small muted">MPa</span>
          </label>
          <label className="mat-filter-inline" title="供应商筛选，逗号分隔多关键词 OR 匹配，留空表示不限">
            <span>供应商</span>
            <input
              className="search-input sm"
              type="text"
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              placeholder="如 杜邦, 陶氏"
            />
          </label>
          {(keyword ||
            stateFilter !== 'all' ||
            tempFilter !== '23' ||
            modulusMin ||
            supplierFilter) && (
            <button
              className="btn-link"
              onClick={() => {
                setKeyword('');
                setTypeFilter('all');
                setStateFilter('all');
                setTempFilter('23');
                setModulusMin('');
                setSupplierFilter('');
              }}
            >
              重置筛选
            </button>
          )}
          <span className="lib-count">
            {cacheBusy ? '正在读取材料详情… · ' : ''}筛选结果 {filtered.length} 条 ·{' '}
            {IS_STANDARD ? '双击预览（禁止外部程序打开）' : '双击行可用本地软件打开'}
          </span>
        </div>
      </div>

      {error && <div className="login-error">{error}</div>}

      <div
        className="ts-body"
        style={{ gridTemplateRows: `${Math.round(listRatio * 100)}% 6px minmax(0, 1fr)` }}
      >
        <div className="ts-list-wrap">
          <table className="ts-list">
            <thead>
              <tr>
                <th style={{ width: 40 }} className="center">
                  <input
                    type="checkbox"
                    checked={allFilteredChecked}
                    onChange={() => {
                      setChecked((prev) => {
                        const next = new Set(prev);
                        if (allFilteredChecked) {
                          filtered.forEach((r) => next.delete(r.file.fullPath));
                        } else {
                          filtered.forEach((r) => next.add(r.file.fullPath));
                        }
                        return next;
                      });
                    }}
                    title="全选 / 取消全选当前筛选结果"
                  />
                </th>
                <th style={{ width: 64 }}>类型</th>
                <th style={{ width: '14%' }}>牌号</th>
                <th style={{ width: '15%' }}>系列号</th>
                <th style={{ width: '12%' }}>供应商</th>
                <th style={{ width: 64 }}>状态</th>
                <th style={{ width: 90 }}>温度</th>
                <th style={{ width: 150 }}>归档时间</th>
                <th style={{ width: 82 }}>大小</th>
                <th>完整文件名</th>
                <th style={{ width: 56 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ file, meta }) => {
                const active = selected?.fullPath === file.fullPath;
                return (
                  <tr
                    key={file.fullPath}
                    className={active ? 'active' : ''}
                    onClick={() => {
                      if (selected?.fullPath !== file.fullPath) selectFile(file);
                    }}
                    onDoubleClick={() => openFile(file)}
                    title={IS_STANDARD ? '单击预览，双击预览（禁止外部程序打开）' : '单击预览，双击用本地软件打开'}
                  >
                    <td className="center">
                      <input
                        type="checkbox"
                        checked={checked.has(file.fullPath)}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onChange={() => toggleChecked(file.fullPath)}
                      />
                    </td>
                    <td>
                      {meta.type === 'hyperelastic' ? (
                        <span className="type-badge type-hyper">超弹性</span>
                      ) : meta.type === 'fluid' ? (
                        <span className="type-badge type-fluid">流体</span>
                      ) : meta.type === 'porous' ? (
                        <span className="type-badge type-porous">多孔</span>
                      ) : (
                        <span className="type-badge type-conv">工程</span>
                      )}
                    </td>
                    <td>{meta.type === 'fluid' ? meta.name || '—' : meta.grade || '—'}</td>
                    <td>
                      {meta.type === 'fluid' ? meta.grade || '—' : meta.series || '—'}
                    </td>
                    <td>
                      {meta.supplier ||
                        (recCache[file.fullPath] === undefined ? (
                          <span className="muted small">…</span>
                        ) : (
                          '—'
                        ))}
                    </td>
                    <td>
                      <span className={`state-badge state-${meta.state}`}>
                        {MATERIAL_STATE_LABEL[meta.state]}
                      </span>
                    </td>
                    <td>{meta.temperature == null ? '—' : `${meta.temperature} °C`}</td>
                    <td className="small">{file.mtime}</td>
                    <td className="small">{formatSize(file.size)}</td>
                    <td className="mono">{file.name}</td>
                    <td className="center">
                      {!IS_STANDARD && (
                        <button
                          className="btn-link danger"
                          title="删除该材料记录"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFile(file);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          删除
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={11} className="center settings-hint">
                    {files.length === 0
                      ? IS_STANDARD
                        ? '材料库暂无记录，请联系管理员导入'
                        : '材料库暂无记录，请先在「材料数据导入」模块录入'
                      : '无匹配结果'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="ts-resizer" onMouseDown={handleListResize} />

        <div className="preview-area">
          {!selected && (
            <div className="preview-empty">
              <div className="pe-icon">🔍</div>
              <div className="pe-title">从上方列表选中一条材料记录</div>
              <div className="pe-sub">
                点击列表行即可在下方预览物性参数与曲线。归档目录：
                <span className="mono"> {UNC_MATERIAL_LIB} </span>。
                {reachable === false && (
                  <span className="pe-warn">
                    {IS_STANDARD
                      ? '浏览器调试模式下无法访问服务器，请在桌面版安装包中使用检索功能。'
                      : '浏览器调试模式下无法访问本地数据目录，请在桌面版安装包中使用检索功能。'}
                  </span>
                )}
              </div>
            </div>
          )}

          {selected && selectedMeta && (
            <>
              <div className="preview-head">
                <h3>{selected.name}</h3>
                <div className="preview-meta">
                  <span className="chip">类型：{MATERIAL_TYPE_LABEL[selectedMeta.type]}</span>
                  {record?.type === 'fluid' ? (
                    <>
                      <span className="chip">名称：{record.name || '—'}</span>
                      <span className="chip">牌号：{record.grade || '—'}</span>
                    </>
                  ) : record?.type === 'porous' ? (
                    <>
                      <span className="chip">牌号：{record.grade || '—'}</span>
                      <span className="chip">系列号：{record.series || '—'}</span>
                    </>
                  ) : (
                    <>
                      <span className="chip">牌号：{selectedMeta.grade || '—'}</span>
                      <span className="chip">系列号：{selectedMeta.series || '—'}</span>
                      <span className="chip">
                        状态：
                        {record
                          ? MATERIAL_STATE_LABEL[record.state === 'dry' ? 'dry' : 'wet']
                          : MATERIAL_STATE_LABEL[selectedMeta.state]}
                      </span>
                      <span className="chip">
                        温度：{selectedMeta.temperature == null ? '—' : `${selectedMeta.temperature} °C`}
                      </span>
                    </>
                  )}
                  {record && <span className="chip">版本：第 {record.revision} 版</span>}
                  <span className="chip">
                    {formatSize(selected.size)} · {new Date(selected.mtime).toLocaleString('zh-CN')}
                  </span>
                  <button className="btn-ghost sm" onClick={downloadCsv} disabled={!record}>
                    下载 CSV
                  </button>
                  {!IS_STANDARD && (
                    <button className="btn-ghost sm" onClick={startEdit} disabled={!record || !!editDraft}>
                      编辑
                    </button>
                  )}
                  <button className="btn-ghost sm" onClick={() => openFile(selected)}>
                    打开文件
                  </button>
                </div>
              </div>

              {readBusy ? (
                <div className="preview-loading">正在读取材料记录…</div>
              ) : !record ? (
                <div className="preview-empty">
                  <div className="pe-icon">📋</div>
                  <div className="pe-title">未能解析该材料记录</div>
                  <div className="pe-sub">文件可能损坏，或不是 ctr-material-v1 格式</div>
                </div>
              ) : editDraft ? (
                <div className="mat-edit-card">
                  <input
                    ref={editCurveInputRef}
                    type="file"
                    accept=".csv,.txt"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onEditCurveFile(f);
                      e.currentTarget.value = '';
                    }}
                  />
                  <div className="mat-edit-grid">
                    {(MATERIAL_FIELDS[editDraft.type] as Array<{ key: string; label: string; unit?: string; note?: string }>).map(
                      (f) => (
                        <label className="field" key={f.key}>
                          <span className="mat-field-label">
                            <span className="mat-field-name">{f.label}</span>
                            <span className="mat-field-unit">
                              {f.unit ? `（${f.unit}${f.note ? ` · ${f.note}` : ''}）` : '\u00A0'}
                            </span>
                          </span>
                          <input
                            value={String((editDraft as unknown as Record<string, unknown>)[f.key] ?? '')}
                            onChange={(e) => patchEdit(f.key as keyof MaterialDraft, e.target.value)}
                          />
                        </label>
                      ),
                    )}
                    {(editDraft.type === 'conventional' || editDraft.type === 'hyperelastic') && (
                      <label className="field">
                        <span className="mat-field-label">
                          <span className="mat-field-name">状态</span>
                          <span className="mat-field-unit">{'\u00A0'}</span>
                        </span>
                        <select value={editDraft.state} onChange={(e) => patchEdit('state', e.target.value)}>
                          <option value="wet">{MATERIAL_STATE_LABEL.wet}</option>
                          <option value="dry">{MATERIAL_STATE_LABEL.dry}</option>
                        </select>
                      </label>
                    )}
                  </div>

                  {editDraft.type === 'fluid' && (
                    <div className="mat-edit-curves">
                      <div className="mat-edit-curve">
                        <div className="mat-edit-curve-head">
                          <b>流体属性表</b>
                          <span className="small muted">
                            {editFluidCells.length ? `${editFluidCells.length} 行` : '未提供'}
                          </span>
                          <button className="btn-ghost sm" onClick={addFluidRow}>
                            添加行
                          </button>
                          <button
                            className="btn-link danger sm"
                            onClick={clearFluidRows}
                            disabled={!editFluidCells.length}
                          >
                            清空
                          </button>
                        </div>
                        <div className="mat-curve-table-wrap mat-table-lg">
                          <table className="mat-curve-table">
                            <thead>
                              <tr>
                                <th style={{ width: 56 }}>#</th>
                                {FLUID_TABLE_HEADER.map((h) => (
                                  <th key={h}>{h}</th>
                                ))}
                                <th style={{ width: 48 }}></th>
                              </tr>
                            </thead>
                            <tbody>
                              {editFluidCells.map((row, i) => (
                                <tr key={i}>
                                  <td>{i + 1}</td>
                                  {row.map((cell, j) => (
                                    <td key={j}>
                                      <input
                                        className="mat-cell-input"
                                        value={cell}
                                        onChange={(e) => patchFluidCell(i, j, e.target.value)}
                                      />
                                    </td>
                                  ))}
                                  <td>
                                    <button
                                      className="btn-link danger sm"
                                      title="删除此行"
                                      onClick={() => removeFluidRow(i)}
                                    >
                                      ×
                                    </button>
                                  </td>
                                </tr>
                              ))}
                              {!editFluidCells.length && (
                                <tr>
                                  <td colSpan={7} style={{ textAlign: 'center', color: '#a3b1c2' }}>
                                    暂无数据，点击「添加行」录入
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                        <div className="settings-hint small">
                          直接在表格中修改数值；表格 5 列：{FLUID_TABLE_HEADER.join('、')}；保存时会逐项校验取值范围
                        </div>
                      </div>
                    </div>
                  )}

                  {MATERIAL_CURVE_FIELDS[editDraft.type].length > 0 && (
                  <div className="mat-edit-curves">
                    {MATERIAL_CURVE_FIELDS[editDraft.type].map(({ key, label, hint }) => {
                      const curve = editDraft[key];
                      const axis = CURVE_AXIS[key];
                      return (
                        <div className="mat-edit-curve" key={key}>
                          <div className="mat-edit-curve-head">
                            <b>{label}</b>
                            <span className="small muted">
                              {curve?.points.length ? `${curve.points.length} 个数据点` : '未提供'}
                            </span>
                            <button className="btn-ghost sm" onClick={() => pickEditCurveFile(key)}>
                              上传曲线 CSV
                            </button>
                            <button className="btn-ghost sm" onClick={() => addEditCurvePoint(key)}>
                              添加点
                            </button>
                            <button
                              className="btn-link danger sm"
                              onClick={() => patchEditCurve(key, null)}
                              disabled={!curve?.points.length}
                            >
                              清空
                            </button>
                          </div>
                          {curve?.points.length ? (
                            <>
                              <MaterialCurvePlot curve={curve} kind={key} />
                              <div className="mat-curve-table-wrap mat-table-lg">
                                <table className="mat-curve-table">
                                  <thead>
                                    <tr>
                                      <th style={{ width: 48 }}>#</th>
                                      <th>{axis.x}</th>
                                      <th>{axis.y}</th>
                                      <th style={{ width: 48 }}></th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {curve.points.map((p, i) => (
                                      <tr key={i}>
                                        <td>{i + 1}</td>
                                        <td>
                                          <CurvePointInput
                                            value={p.x}
                                            onCommit={(v) => patchEditCurvePoint(key, i, 'x', v)}
                                          />
                                        </td>
                                        <td>
                                          <CurvePointInput
                                            value={p.y}
                                            onCommit={(v) => patchEditCurvePoint(key, i, 'y', v)}
                                          />
                                        </td>
                                        <td>
                                          <button
                                            className="btn-link danger sm"
                                            title="删除此点"
                                            onClick={() => removeEditCurvePoint(key, i)}
                                          >
                                            ×
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </>
                          ) : (
                            <div className="settings-hint small">
                              暂无数据，点击「添加点」手工录入，或上传 / 粘贴 CSV。
                            </div>
                          )}
                          <div className="settings-hint small">{hint}</div>
                        </div>
                      );
                    })}
                  </div>
                  )}

                  {editIssues.length > 0 && (
                    <div className="mat-edit-issues">
                      {editIssues.map((m) => (
                        <div key={m}>· {m}</div>
                      ))}
                    </div>
                  )}

                  <div className="mat-edit-actions">
                    <button className="btn-primary sm" onClick={saveEdit} disabled={saving}>
                      {saving ? '保存中…' : '保存修改'}
                    </button>
                    <button
                      className="btn-ghost sm"
                      onClick={() => {
                        setEditDraft(null);
                        setEditIssues([]);
                        clearUnsaved();
                      }}
                      disabled={saving}
                    >
                      取消
                    </button>
                    <span className="small muted">
                      保存后覆盖原记录并升版；若牌号 / 系列号 / 温度 / 供应商变化，文件名会同步更新
                    </span>
                  </div>
                </div>
              ) : record.type === 'fluid' ? (
                <>
                  <div className="mat-preview-3col" style={{ gridTemplateColumns: '260px 1fr' }}>
                    {/* 左：基本信息 */}
                    <div className="mat-preview-col">
                      <div className="mat-preview-col-head">基本信息</div>
                      <div className="mat-preview-col-body">
                        <div className="mat-detail-grid" style={{ gridTemplateColumns: '1fr', gap: 4 }}>
                          {(MATERIAL_FIELDS.fluid as Array<{ key: string; label: string; unit?: string }>).map((f) => {
                            const value = (record as unknown as Record<string, unknown>)[f.key];
                            if (value == null || value === '') return null;
                            return (
                              <div className="mat-detail-item" key={f.key}>
                                <span>{f.label}{f.unit ? ` (${f.unit})` : ''}</span>
                                <b>{`${String(value)}${f.unit ? ` ${f.unit}` : ''}`}</b>
                              </div>
                            );
                          })}
                          <div className="mat-detail-item">
                            <span>录入人</span>
                            <b>{record.createdByDisplay || record.createdBy || '—'}</b>
                          </div>
                          <div className="mat-detail-item">
                            <span>更新时间</span>
                            <b>{record.updatedAt ? record.updatedAt.replace('T', ' ').slice(0, 19) : '—'}</b>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 右：流体属性表 */}
                    <div className="mat-preview-col">
                      <div className="mat-preview-col-head">
                        流体属性表
                        <button
                          className="btn-link sm"
                          onClick={async () => {
                            const pts = record.fluidPoints || [];
                            const text = [
                              FLUID_TABLE_HEADER.join(','),
                              ...pts.map((p) =>
                                [p.temperature, p.density, p.dynamicViscosity, p.thermalConductivity, p.specificHeat].join(','),
                              ),
                            ].join('\n');
                            try {
                              await navigator.clipboard.writeText(text);
                              showToast(`已复制 ${pts.length} 行属性数据`);
                            } catch {
                              showToast('复制失败，请检查剪贴板权限');
                            }
                          }}
                          disabled={!record.fluidPoints?.length}
                          style={{ marginLeft: 'auto', fontSize: 12 }}
                        >
                          复制数据
                        </button>
                      </div>
                      {record.fluidPoints?.length ? (
                        <div className="mat-preview-col-body">
                          <div className="mat-curve-table-wrap">
                            <table className="mat-curve-table">
                              <thead>
                                <tr>
                                  <th style={{ width: 56 }}>#</th>
                                  {FLUID_TABLE_HEADER.map((h) => (
                                    <th key={h}>{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {record.fluidPoints.map((p, i) => (
                                  <tr key={i}>
                                    <td>{i + 1}</td>
                                    <td>{p.temperature}</td>
                                    <td>{p.density}</td>
                                    <td>{p.dynamicViscosity}</td>
                                    <td>{p.thermalConductivity}</td>
                                    <td>{p.specificHeat}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ) : (
                        <div className="preview-empty" style={{ padding: 30 }}>
                          <div className="pe-sub">该流体未提供属性表</div>
                        </div>
                      )}
                    </div>
                  </div>

                  <p className="settings-hint small" style={{ marginTop: 10 }}>
                    记录文件：<span className="mono">{selected.fullPath}</span> · 当前登录：
                    {user.displayName || user.username}
                  </p>
                </>
              ) : record.type === 'porous' ? (
                <>
                  <div
                    className="mat-preview-3col"
                    style={{
                      gridTemplateColumns: record.absorptionCurve?.points.length
                        ? 'minmax(300px, 420px) minmax(0, 1fr)'
                        : 'minmax(300px, 420px)',
                    }}
                  >
                    <div className="mat-preview-col">
                      <div className="mat-preview-col-head">基本信息</div>
                      <div className="mat-preview-col-body">
                        <div className="mat-detail-grid" style={{ gridTemplateColumns: '1fr', gap: 4 }}>
                          {(MATERIAL_FIELDS.porous as Array<{ key: string; label: string; unit?: string }>).map(
                            (f) => {
                              const topLevel = new Set([
                                'grade',
                                'series',
                                'supplier',
                                'temperature',
                                'density',
                                'arealDensity',
                                'thickness',
                              ]);
                              const value = topLevel.has(f.key)
                                ? (record as unknown as Record<string, unknown>)[f.key]
                                : f.key === 'remark'
                                  ? record.porousProps?.remark || ''
                                  : ((record.porousProps as unknown as Record<string, unknown> | null)?.[
                                      f.key
                                    ] ?? null);
                              if (value == null || value === '') return null;
                              return (
                                <div className="mat-detail-item" key={f.key}>
                                  <span>
                                    {f.label}
                                    {f.unit ? ` (${f.unit})` : ''}
                                  </span>
                                  <b>{`${String(value)}${f.unit ? ` ${f.unit}` : ''}`}</b>
                                </div>
                              );
                            },
                          )}
                          <div className="mat-detail-item">
                            <span>录入人</span>
                            <b>{record.createdByDisplay || record.createdBy || '—'}</b>
                          </div>
                          <div className="mat-detail-item">
                            <span>更新时间</span>
                            <b>{record.updatedAt ? record.updatedAt.replace('T', ' ').slice(0, 19) : '—'}</b>
                          </div>
                        </div>
                      </div>
                    </div>

                    {record.absorptionCurve?.points.length ? (
                      <div className="mat-preview-col">
                        <div className="mat-preview-col-head">
                          吸声系数曲线
                          <button
                            className="btn-link sm"
                            onClick={() => openCopyColumns('absorptionCurve', record.absorptionCurve)}
                            style={{ marginLeft: 'auto', fontSize: 12 }}
                          >
                            复制数据
                          </button>
                        </div>
                        <div className="mat-preview-col-body mat-curve-body">
                          <div className="mat-curve-figure">
                            <MaterialCurvePlot curve={record.absorptionCurve} kind="absorptionCurve" square />
                          </div>
                          <div className="mat-curve-table-wrap mat-curve-table-narrow">
                            <table className="mat-curve-table">
                              <thead>
                                <tr><th style={{ width: 40 }}>#</th><th>频率 (Hz)</th><th>吸声系数 α</th></tr>
                              </thead>
                              <tbody>
                                {record.absorptionCurve.points.map((p, i) => (
                                  <tr key={i}>
                                    <td>{i + 1}</td>
                                    <td>{p.x.toLocaleString()}</td>
                                    <td>{p.y}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <p className="settings-hint small" style={{ marginTop: 10 }}>
                    记录文件：<span className="mono">{selected.fullPath}</span> · 当前登录：
                    {user.displayName || user.username}
                  </p>
                </>
              ) : (
                <>
                  <div className="mat-preview-3col" style={{
                    gridTemplateColumns: `260px repeat(${1 + (record.type === 'conventional' ? 2 : 0) + (record.fatigueCurve?.points.length ? 1 : 0) + (record.absorptionCurve?.points.length ? 1 : 0)}, minmax(0, 1fr))`,
                  }}>
                    {/* 左：基本信息 */}
                    <div className="mat-preview-col">
                      <div className="mat-preview-col-head">基本信息</div>
                      <div className="mat-preview-col-body">
                        <div className="mat-detail-grid" style={{ gridTemplateColumns: '1fr', gap: 4 }}>
                          <div className="mat-detail-item">
                            <span>状态</span>
                            <b>{MATERIAL_STATE_LABEL[record.state === 'dry' ? 'dry' : 'wet']}</b>
                          </div>
                          {(MATERIAL_FIELDS[record.type] as Array<{ key: string; label: string; unit?: string }>).map((f) => {
                            const value = (record as unknown as Record<string, unknown>)[f.key];
                            if (value == null || value === '') return null;
                            return (
                              <div className="mat-detail-item" key={f.key}>
                                <span>{f.label}{f.unit ? ` (${f.unit})` : ''}</span>
                                <b>{`${String(value)}${f.unit ? ` ${f.unit}` : ''}`}</b>
                              </div>
                            );
                          })}
                          <div className="mat-detail-item">
                            <span>录入人</span>
                            <b>{record.createdByDisplay || record.createdBy || '—'}</b>
                          </div>
                          <div className="mat-detail-item">
                            <span>更新时间</span>
                            <b>{record.updatedAt ? record.updatedAt.replace('T', ' ').slice(0, 19) : '—'}</b>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 工程应力应变曲线 + 数据表（工程塑料） */}
                    {record.type === 'conventional' && (
                      <div className="mat-preview-col">
                        <div className="mat-preview-col-head">
                          工程应力应变曲线
                          <button
                            className="btn-link sm"
                            onClick={() => openCopyColumns('engineeringStressStrainCurve', record.engineeringStressStrainCurve)}
                            disabled={!record.engineeringStressStrainCurve?.points.length}
                            style={{ marginLeft: 'auto', fontSize: 12 }}
                          >
                            复制数据
                          </button>
                        </div>
                        {record.engineeringStressStrainCurve?.points.length ? (
                          <div className="mat-preview-col-body mat-curve-body">
                            <div className="mat-curve-figure">
                              <MaterialCurvePlot curve={record.engineeringStressStrainCurve} kind="engineeringStressStrainCurve" square />
                            </div>
                            <div className="mat-curve-table-wrap mat-curve-table-narrow">
                              <table className="mat-curve-table">
                                <thead>
                                  <tr><th style={{ width: 40 }}>#</th><th>应变 (%)</th><th>应力 (MPa)</th></tr>
                                </thead>
                                <tbody>
                                  {record.engineeringStressStrainCurve.points.map((p, i) => (
                                    <tr key={i}>
                                      <td>{i + 1}</td>
                                      <td>{p.x}</td>
                                      <td>{p.y}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        ) : (
                          <div className="preview-empty" style={{ padding: 30 }}>
                            <div className="pe-sub">该材料未提供工程应力应变曲线</div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 中：真实应力应变曲线 + 数据表 */}
                    <div className="mat-preview-col">
                      <div className="mat-preview-col-head">
                        {record.type === 'conventional' ? '真实应力应变曲线' : '应力应变曲线'}
                        <button
                          className="btn-link sm"
                          onClick={() => openCopyColumns('stressStrainCurve', record.stressStrainCurve)}
                          disabled={!record.stressStrainCurve?.points.length}
                          style={{ marginLeft: 'auto', fontSize: 12 }}
                        >
                          复制数据
                        </button>
                      </div>
                      {record.stressStrainCurve?.points.length ? (
                        <div className="mat-preview-col-body mat-curve-body">
                          <div className="mat-curve-figure">
                            <MaterialCurvePlot curve={record.stressStrainCurve} kind="stressStrainCurve" square />
                          </div>
                          <div className="mat-curve-table-wrap mat-curve-table-narrow">
                            <table className="mat-curve-table">
                              <thead>
                                <tr><th style={{ width: 40 }}>#</th><th>应变 (%)</th><th>应力 (MPa)</th></tr>
                              </thead>
                              <tbody>
                                {record.stressStrainCurve.points.map((p, i) => (
                                  <tr key={i}>
                                    <td>{i + 1}</td>
                                    <td>{p.x}</td>
                                    <td>{p.y}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ) : (
                        <div className="preview-empty" style={{ padding: 30 }}>
                          <div className="pe-sub">
                            {record.type === 'conventional'
                              ? '该材料未提供真实应力应变曲线'
                              : '该材料未提供应力应变曲线'}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 塑性应力应变曲线 + 数据表（工程塑料） */}
                    {record.type === 'conventional' && (
                      <div className="mat-preview-col">
                        <div className="mat-preview-col-head">
                          塑性应力应变曲线
                          <button
                            className="btn-link sm"
                            onClick={() => openCopyColumns('plasticStressStrainCurve', record.plasticStressStrainCurve)}
                            disabled={!record.plasticStressStrainCurve?.points.length}
                            style={{ marginLeft: 'auto', fontSize: 12 }}
                          >
                            复制数据
                          </button>
                        </div>
                        {record.plasticStressStrainCurve?.points.length ? (
                          <div className="mat-preview-col-body mat-curve-body">
                            <div className="mat-curve-figure">
                              <MaterialCurvePlot curve={record.plasticStressStrainCurve} kind="plasticStressStrainCurve" square />
                            </div>
                            <div className="mat-curve-table-wrap mat-curve-table-narrow">
                              <table className="mat-curve-table">
                                <thead>
                                  <tr><th style={{ width: 40 }}>#</th><th>应变 (%)</th><th>应力 (MPa)</th><th>应变（CAE）</th></tr>
                                </thead>
                                <tbody>
                                  {record.plasticStressStrainCurve.points.map((p, i) => (
                                    <tr key={i}>
                                      <td>{i + 1}</td>
                                      <td>{p.x}</td>
                                      <td>{p.y}</td>
                                      <td>{Number((p.x / 100).toPrecision(12))}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        ) : (
                          <div className="preview-empty" style={{ padding: 30 }}>
                            <div className="pe-sub">该材料未提供塑性应力应变曲线</div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 右：疲劳曲线 + 数据表（只有存在才渲染） */}
                    {record.fatigueCurve?.points.length && (
                      <div className="mat-preview-col">
                        <div className="mat-preview-col-head">
                          疲劳寿命曲线
                          <button
                            className="btn-link sm"
                            onClick={() => openCopyColumns('fatigueCurve', record.fatigueCurve)}
                            disabled={!record.fatigueCurve?.points.length}
                            style={{ marginLeft: 'auto', fontSize: 12 }}
                          >
                            复制数据
                          </button>
                        </div>
                        <div className="mat-preview-col-body mat-curve-body">
                          <div className="mat-curve-figure">
                            <MaterialCurvePlot curve={record.fatigueCurve} kind="fatigueCurve" square />
                          </div>
                          <div className="mat-curve-table-wrap mat-curve-table-narrow">
                            <table className="mat-curve-table">
                              <thead>
                                <tr><th style={{ width: 40 }}>#</th><th>寿命 (cycles)</th><th>应力 (MPa)</th></tr>
                              </thead>
                              <tbody>
                                {record.fatigueCurve.points.map((p, i) => (
                                  <tr key={i}>
                                    <td>{i + 1}</td>
                                    <td>{p.x.toLocaleString()}</td>
                                    <td>{p.y}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 吸声系数曲线 + 数据表（存在数据时显示） */}
                    {record.absorptionCurve?.points.length ? (
                      <div className="mat-preview-col">
                        <div className="mat-preview-col-head">
                          吸声系数曲线
                          <button
                            className="btn-link sm"
                            onClick={() => openCopyColumns('absorptionCurve', record.absorptionCurve)}
                            style={{ marginLeft: 'auto', fontSize: 12 }}
                          >
                            复制数据
                          </button>
                        </div>
                        <div className="mat-preview-col-body mat-curve-body">
                          <div className="mat-curve-figure">
                            <MaterialCurvePlot curve={record.absorptionCurve} kind="absorptionCurve" square />
                          </div>
                          <div className="mat-curve-table-wrap mat-curve-table-narrow">
                            <table className="mat-curve-table">
                              <thead>
                                <tr><th style={{ width: 40 }}>#</th><th>频率 (Hz)</th><th>吸声系数 α</th></tr>
                              </thead>
                              <tbody>
                                {record.absorptionCurve.points.map((p, i) => (
                                  <tr key={i}>
                                    <td>{i + 1}</td>
                                    <td>{p.x.toLocaleString()}</td>
                                    <td>{p.y}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  <p className="settings-hint small" style={{ marginTop: 10 }}>
                    记录文件：<span className="mono">{selected.fullPath}</span> · 当前登录：
                    {user.displayName || user.username}
                  </p>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {copyState && (
        <div className="exec-log-overlay" onClick={() => setCopyState(null)}>
          <div className="copy-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="exec-log-head">
              <b>选择要复制的列</b>
            </div>
            <div className="copy-dialog-cols">
              {CURVE_COPY_COLUMNS[copyState.key].map((c) => (
                <label key={c.id} className="copy-dialog-col">
                  <input
                    type="checkbox"
                    checked={copyState.selected.includes(c.id)}
                    onChange={() => toggleCopyColumn(c.id)}
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </div>
            <div className="copy-dialog-actions">
              <button className="btn-ghost sm" onClick={() => setCopyState(null)}>
                取消
              </button>
              <button className="btn-primary sm" onClick={confirmCopyColumns}>
                复制选中列
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast show">{toast}</div>}
    </div>
  );
}
