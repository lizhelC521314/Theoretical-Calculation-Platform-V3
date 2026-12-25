/**
 * AI · CAE_AI · abaqus
 *
 * Abaqus 模态自动分析：界面内容与独立 CAE-AI 启动器（cae_ai_gui.ps1）一致，
 * 视觉沿用平台样式。功能脚本原样保存在 src/ai/CAE_AI/abaqus，参数读取与判断规则
 * 均按该目录下的脚本实现（材料检查、单元质量、报告命名、作业名等）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type CaeAiInfo,
  type CaeAiInpNameInfo,
  type CaeAiJobInput,
  type CaeAiPanelPrefs,
  type CaeAiPrepareResult,
  type CaeAiPrefs,
  type CaeAiRunMode,
} from '@app/api';

type Tint = 'info' | 'ok' | 'warn' | 'err';

const DEFAULT_STATUS = 'CAE-AI：选择 INP → 设置参数 → 开始计算（自动求解并生成报告）';
const DEFECT_NAMES: Record<string, string> = {
  negative_jacobian: '负体积/负雅可比',
  zero_volume: '零体积',
  duplicate_node: '重复节点',
  duplicate_element: '重叠/重复单元',
};

/** 每个 INP 各自保存一份面板参数（切换队列项时分别设置） */
type PanelSettings = CaeAiPanelPrefs;

interface QueueItem {
  path: string;
  settings: PanelSettings;
}

/** 材料表一行：文本值便于直接编辑，orig* 记录读入时的原值用于判断改动 */
interface MatRow {
  name: string;
  e: string;
  nu: string;
  rho: string;
  origE: string;
  origNu: string;
  origRho: string;
}

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const basename = (p: string) => p.split(/[\\/]/).pop() || p;
const dirOf = (p: string) => (p.includes('\\') || p.includes('/') ? p.replace(/[\\/][^\\/]*$/, '') : '');

const fmtNum = (v: number | null | undefined) => {
  if (v === null || v === undefined) return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(Number(n.toPrecision(6))) : '';
};

const intOr = (v: string, def: number) => {
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? n : def;
};

const numOr = (v: string, def: number) => {
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : def;
};

const DEFAULT_PANEL: PanelSettings = {
  customer: '',
  project: '',
  product: '',
  analyst: '',
  designer: '',
  reviewer: '',
  date: today(),
  version: 'V1.0',
  cpus: '32',
  mem: '0',
  modes: '12',
  filter: '1.0',
  target: '',
  analysis: 'free',
};

export function CaeAiAbaqusPage({ onExit }: { onExit?: () => void }) {
  const [info, setInfo] = useState<CaeAiInfo | null>(null);
  const [inp, setInp] = useState('');
  const [workDir, setWorkDir] = useState('');
  const [template, setTemplate] = useState('');
  const [tempDir, setTempDir] = useState('');
  const [abaqusVersion, setAbaqusVersion] = useState('auto');

  const [customer, setCustomer] = useState(DEFAULT_PANEL.customer);
  const [project, setProject] = useState(DEFAULT_PANEL.project);
  const [product, setProduct] = useState(DEFAULT_PANEL.product);
  const [analyst, setAnalyst] = useState(DEFAULT_PANEL.analyst);
  const [designer, setDesigner] = useState(DEFAULT_PANEL.designer);
  const [reviewer, setReviewer] = useState(DEFAULT_PANEL.reviewer);
  const [date, setDate] = useState(DEFAULT_PANEL.date);
  const [version, setVersion] = useState(DEFAULT_PANEL.version);
  const [cpus, setCpus] = useState(DEFAULT_PANEL.cpus);
  const [mem, setMem] = useState(DEFAULT_PANEL.mem);
  const [modes, setModes] = useState(DEFAULT_PANEL.modes);
  const [filter, setFilter] = useState(DEFAULT_PANEL.filter);
  const [target, setTarget] = useState(DEFAULT_PANEL.target);
  const [analysis, setAnalysis] = useState<'free' | 'constrained'>(DEFAULT_PANEL.analysis);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [currentQueue, setCurrentQueue] = useState('');

  const [matRows, setMatRows] = useState<MatRow[]>([]);
  /** 材料表当前对应的 INP：只允许把该 INP 的改动写回，避免路径切换瞬间写错文件 */
  const [matInp, setMatInp] = useState('');
  const [matDetail, setMatDetail] = useState('选择 INP 后自动检查材料与各单元组的材料属性');

  const [prepResult, setPrepResult] = useState<CaeAiPrepareResult | null>(null);
  const [prepInp, setPrepInp] = useState('');
  const [meshOpen, setMeshOpen] = useState(false);
  /** 材料检查明细默认收起，需要核对时再展开 */
  const [detailOpen, setDetailOpen] = useState(false);
  /** 日志默认收起，避免挤占一屏高度 */
  const [logOpen, setLogOpen] = useState(false);

  const [logs, setLogs] = useState('');
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState('');
  const [statusText, setStatusText] = useState(DEFAULT_STATUS);
  const [tint, setTint] = useState<Tint>('info');

  const logRef = useRef<HTMLPreElement | null>(null);
  const activeRunRef = useRef('');
  const waitersRef = useRef(new Map<string, (code: number | null) => void>());

  const notify = (text: string, t: Tint) => {
    setStatusText(text);
    setTint(t);
  };

  const appendLog = (text: string) => setLogs((prev) => prev + text);

  useEffect(() => {
    let alive = true;
    api.caeAi
      .info()
      .then((res) => {
        if (!alive) return;
        setInfo(res);
        setTemplate((prev) => prev || res.template);
      })
      .catch(() => {
        if (alive) setInfo(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const offLog = api.caeAi.onLog((e) => {
      if (activeRunRef.current && e.runId !== activeRunRef.current) return;
      setLogs((prev) => prev + e.text);
    });
    const offDone = api.caeAi.onDone((e) => {
      if (activeRunRef.current && e.runId !== activeRunRef.current) return;
      const waiter = waitersRef.current.get(e.runId);
      activeRunRef.current = '';
      setRunId('');
      if (waiter) {
        waitersRef.current.delete(e.runId);
        waiter(typeof e.code === 'number' ? e.code : null);
        return;
      }
      // 接回的后台任务（无页面等待者）：直接收尾并允许重新启动
      setRunning(false);
      notify(
        e.code === 0 ? '任务已完成，可在工作目录查看云图与报告' : `任务结束（退出码 ${e.code ?? '未知'}），请查看日志`,
        e.code === 0 ? 'ok' : 'err',
      );
      void api.caeAi.clearRunState();
    });
    return () => {
      offLog();
      offDone();
    };
  }, []);

  /**
   * 页面重新打开时接回主进程保留的任务状态：
   * 仍在执行 → 恢复「执行中」并补齐离开期间的日志；已结束 → 展示结果状态。
   */
  useEffect(() => {
    let alive = true;
    api.caeAi
      .runState()
      .then((res) => {
        if (!alive || !res.ok || !res.run) return;
        const run = res.run;
        // 接回时以主进程缓存补齐；若期间已有新日志到达，保留更长的内容
        setLogs((prev) => (prev.length >= (run.logs || '').length ? prev : run.logs));
        activeRunRef.current = run.runId;
        setRunId(run.runId);
        if (run.status === 'running') {
          setRunning(true);
          const modeText = run.mode === 'prepare' ? '模型准备' : run.mode === 'report' ? '仅重出报告' : '求解与出报告';
          notify(`已接回后台任务（${modeText}），仍在执行，可点「查看日志」或「停止」`, 'info');
        } else {
          setRunning(false);
          notify(
            run.code === 0 ? '上次任务已完成，可在工作目录查看云图与报告' : `上次任务结束（退出码 ${run.code ?? '未知'}），可查看日志`,
            run.code === 0 ? 'ok' : 'err',
          );
          void api.caeAi.clearRunState();
        }
      })
      .catch(() => {
        /* 读取失败时按未运行处理 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs, logOpen]);

  const panelSettings = (): PanelSettings => ({
    customer,
    project,
    product,
    analyst,
    designer,
    reviewer,
    date,
    version,
    cpus,
    mem,
    modes,
    filter,
    target,
    analysis,
  });

  const applyPanel = (s: PanelSettings) => {
    setCustomer(s.customer);
    setProject(s.project);
    setProduct(s.product);
    setAnalyst(s.analyst);
    setDesigner(s.designer);
    setReviewer(s.reviewer);
    setDate(s.date);
    setVersion(s.version);
    setCpus(s.cpus);
    setMem(s.mem);
    setModes(s.modes);
    setFilter(s.filter);
    setTarget(s.target);
    setAnalysis(s.analysis);
  };

  /** 上次输入：软件重新启动或重新进入本页时作为默认值（INP、目录、模板与报告信息） */
  const prefsReadyRef = useRef(false);
  useEffect(() => {
    let alive = true;
    api.caeAi
      .getPrefs()
      .then((res) => {
        if (!alive) return;
        const p: CaeAiPrefs = (res.ok && res.prefs) || {};
        if (p.inp) setInp(p.inp);
        if (p.workDir) setWorkDir(p.workDir);
        if (p.template) setTemplate(p.template);
        if (p.tempDir) setTempDir(p.tempDir);
        if (p.abaqusVersion && ['auto', '2023', '2025', '2026'].includes(p.abaqusVersion)) {
          setAbaqusVersion(p.abaqusVersion);
        }
        if (p.panel) applyPanel({ ...DEFAULT_PANEL, ...p.panel });
        if (Array.isArray(p.queue) && p.queue.length > 0) {
          setQueue(
            p.queue.map((q) => ({
              path: String(q.path || ''),
              settings: { ...DEFAULT_PANEL, ...(q.settings || {}) },
            })),
          );
        }
        if (p.currentQueue) setCurrentQueue(p.currentQueue);
      })
      .catch(() => {
        /* 读取失败时使用默认值 */
      })
      .finally(() => {
        if (alive) prefsReadyRef.current = true;
      });
    return () => {
      alive = false;
    };
  }, []);

  /** 每次渲染记录最新输入，供防抖保存与离开页面时落盘 */
  const prefsPayloadRef = useRef<CaeAiPrefs>({});
  prefsPayloadRef.current = {
    inp,
    workDir,
    template,
    tempDir,
    abaqusVersion,
    panel: panelSettings(),
    queue,
    currentQueue,
  };

  useEffect(() => {
    if (!prefsReadyRef.current) return;
    const timer = setTimeout(() => {
      void api.caeAi.setPrefs(prefsPayloadRef.current);
    }, 600);
    return () => clearTimeout(timer);
  }, [
    inp,
    workDir,
    template,
    tempDir,
    abaqusVersion,
    customer,
    project,
    product,
    analyst,
    designer,
    reviewer,
    date,
    version,
    cpus,
    mem,
    modes,
    filter,
    target,
    analysis,
    queue,
    currentQueue,
  ]);

  // 离开页面时立即落盘，避免刚改完就切页没来得及保存
  useEffect(
    () => () => {
      if (prefsReadyRef.current) void api.caeAi.setPrefs(prefsPayloadRef.current);
    },
    [],
  );

  /** 新加入的 INP：继承面板当前值，再按文件名解析出项目信息（对应 New-QueueSettings） */
  const newQueueSettings = (base: PanelSettings, parsed?: CaeAiInpNameInfo): PanelSettings => {
    if (!parsed) return base;
    return {
      ...base,
      customer: parsed.customer || base.customer,
      project: parsed.project || base.project,
      product: parsed.product || base.product,
      version: parsed.version || base.version,
      date: parsed.date || base.date,
      analysis: parsed.mode === 'constrained' ? 'constrained' : parsed.mode === 'free' ? 'free' : base.analysis,
    };
  };

  const queueStatusText = (items: QueueItem[], cur: string) => {
    if (items.length === 0) return DEFAULT_STATUS;
    const idx = items.findIndex((it) => it.path === cur);
    return `计算队列共 ${items.length} 个 INP，当前第 ${Math.max(idx + 1, 1)} 个（切换队列项可分别设置参与参数）`;
  };

  const invalidatePrepare = () => {
    setPrepResult(null);
    setPrepInp('');
    setMeshOpen(false);
  };

  /** 刷新材料检查：材料表 + 明细 + 结论（红=有错误，橙=有警告，绿=通过） */
  const refreshMaterials = async (path: string) => {
    if (!path) {
      setMatRows([]);
      setMatInp('');
      setMatDetail('选择 INP 后自动检查材料与各单元组的材料属性');
      return;
    }
    const res = await api.caeAi.readMaterials(path);
    if (!res.ok) {
      setMatRows([]);
      setMatInp('');
      setMatDetail(`材料检查失败：${res.message || ''}`);
      notify('材料检查失败，详见材料检查提示', 'err');
      return;
    }
    setMatInp(path);
    const rows: MatRow[] = (res.materials || []).map((m) => {
      const e = fmtNum(m.e);
      const nu = fmtNum(m.nu);
      const rho = m.density ? fmtNum(m.rho) : '';
      return { name: m.name, e, nu, rho, origE: e, origNu: nu, origRho: rho };
    });
    setMatRows(rows);
    setMatDetail(res.detail || '');
    const errors = res.errors || 0;
    const warns = res.warns || 0;
    if (errors > 0) notify(`材料检查：${errors} 个错误、${warns} 个警告（详见材料检查明细）`, 'err');
    else if (warns > 0) notify(`材料检查：${warns} 个警告，未发现错误（详见材料检查明细）`, 'warn');
    else notify('材料检查通过：各单元组的材料均已定义且含密度与刚度', 'ok');
  };

  /**
   * 把表格里改动过的 E / ν / ρ 写回 INP。
   * 返回写入处数；-1 表示数值非法（已提示）或写入失败，调用方应中止后续动作。
   */
  const applyMaterialEdits = async (path: string, silent: boolean): Promise<number> => {
    if (!path) {
      if (!silent) notify('请先选择 INP 文件', 'err');
      return -1;
    }
    // 材料表与当前 INP 不一致（刚切换、还没刷新）时不写回，避免把 A 文件的材料写进 B 文件
    if (path !== matInp) return 0;
    const rows: Array<{ name: string; eText: string; nuText: string; rhoText: string }> = [];
    for (const r of matRows) {
      const pick = (text: string, orig: string) => {
        const t = text.trim();
        return t !== '' && t !== orig ? t : '';
      };
      const eText = pick(r.e, r.origE);
      const nuText = pick(r.nu, r.origNu);
      const rhoText = pick(r.rho, r.origRho);
      for (const [label, v] of [
        ['E', eText],
        ['ν', nuText],
        ['ρ', rhoText],
      ] as const) {
        if (v && !Number.isFinite(Number(v))) {
          notify(`材料 ${r.name} 的 ${label} 不是有效数字：${v}`, 'err');
          return -1;
        }
      }
      if (eText || nuText || rhoText) rows.push({ name: r.name, eText, nuText, rhoText });
    }
    if (rows.length === 0) {
      if (!silent) notify('没有改动：请先修改表格里的 E / ν / ρ 再确认', 'warn');
      return 0;
    }
    const res = await api.caeAi.writeMaterials({ inp: path, rows });
    if (!res.ok) {
      notify(`写入 INP 失败：${res.message || ''}`, 'err');
      return -1;
    }
    const changed = res.changed || 0;
    if (res.mismatches && res.mismatches.length > 0) {
      notify(`写入后回读校验不一致：${res.mismatches.join('；')}，请确认 INP 是否被其它程序占用/只读`, 'err');
      return changed;
    }
    if (!silent) {
      if (changed > 0) notify(`已写入 ${changed} 处材料参数（已回读校验）。原文件备份：${res.backup || ''}`, 'ok');
      else notify('未写入任何修改（数值与原文件一致）', 'warn');
    }
    await refreshMaterials(path);
    return changed;
  };

  /** 切换队列项：先把面板参数与材料改动存回上一个 INP，再载入新 INP 的参数 */
  const loadItem = async (items: QueueItem[], idx: number) => {
    const item = items[idx];
    if (!item) return;
    if (currentQueue && currentQueue !== item.path) {
      const prev = currentQueue;
      const settings = panelSettings();
      setQueue((list) => list.map((q) => (q.path === prev ? { ...q, settings } : q)));
      await applyMaterialEdits(prev, true);
    }
    setCurrentQueue(item.path);
    setInp(item.path);
    applyPanel(item.settings);
    setWorkDir(dirOf(item.path));
    invalidatePrepare();
    await refreshMaterials(item.path);
    notify(queueStatusText(items, item.path), 'info');
  };

  const selectQueue = async (idx: number) => {
    if (running) return;
    await loadItem(queue, idx);
  };

  /** 选择 INP（可多选）：全部加入计算队列，并选中第一个（对应启动器浏览按钮） */
  const pickInp = async () => {
    if (running) return;
    const res = await api.caeAi.pickInp();
    if (!res.ok || !res.paths || res.paths.length === 0) {
      if (res.message) notify(res.message, 'err');
      return;
    }
    const base = panelSettings();
    const added: QueueItem[] = [];
    for (const p of res.paths) {
      if (queue.some((q) => q.path === p) || added.some((q) => q.path === p)) continue;
      const parsed = await api.caeAi.parseInpName(p);
      added.push({ path: p, settings: newQueueSettings(base, parsed.ok ? parsed.info : undefined) });
    }
    if (added.length === 0) return;
    const next = [...queue, ...added];
    setQueue(next);
    await loadItem(next, 0);
  };

  /** 手工输入 INP 路径：刷新材料检查，并按文件名补齐留空的报告信息 */
  const loadManualInp = async (path: string) => {
    if (!path) return;
    if (queue.some((q) => q.path === path)) return;
    invalidatePrepare();
    await refreshMaterials(path);
    const parsed = await api.caeAi.parseInpName(path);
    const name = parsed.ok ? parsed.info : undefined;
    if (!name) return;
    setCustomer((v) => v || name.customer);
    setProject((v) => v || name.project);
    setProduct((v) => v || name.product);
    setVersion((v) => v || name.version);
    if (name.date) setDate((v) => (v === DEFAULT_PANEL.date ? name.date : v));
    if (name.mode) setAnalysis(name.mode);
  };

  const removeQueueItem = async () => {
    if (running) return;
    const idx = queue.findIndex((q) => q.path === currentQueue);
    if (idx < 0) return;
    const next = queue.filter((_, i) => i !== idx);
    setQueue(next);
    if (next.length > 0) {
      const pick = Math.min(idx, next.length - 1);
      setCurrentQueue('');
      await loadItem(next, pick);
    } else {
      setCurrentQueue('');
      setInp('');
      setMatRows([]);
      setMatInp('');
      setMatDetail('选择 INP 后自动检查材料与各单元组的材料属性');
      invalidatePrepare();
      notify(DEFAULT_STATUS, 'info');
    }
  };

  const clearQueue = () => {
    if (running) return;
    setQueue([]);
    setCurrentQueue('');
    setInp('');
    setMatRows([]);
    setMatInp('');
    setMatDetail('选择 INP 后自动检查材料与各单元组的材料属性');
    invalidatePrepare();
    notify(DEFAULT_STATUS, 'info');
  };

  const pickWorkDir = async () => {
    const res = await api.caeAi.pickDir();
    if (!res.ok || !res.path) {
      if (res.message) notify(res.message, 'err');
      return;
    }
    setWorkDir(res.path);
  };

  const pickTemplate = async () => {
    const res = await api.caeAi.pickTemplate();
    if (!res.ok || !res.path) {
      if (res.message) notify(res.message, 'err');
      return;
    }
    setTemplate(res.path);
  };

  const pickTempDir = async () => {
    const res = await api.caeAi.pickDir();
    if (!res.ok || !res.path) {
      if (res.message) notify(res.message, 'err');
      return;
    }
    setTempDir(res.path);
  };

  /** 面板参数校验（数值范围与启动器一致），返回错误文案 */
  const validatePanel = (): string => {
    const c = intOr(cpus, 0);
    if (c < 1 || c > 256) return 'CPU 核数需为 1~256 的整数。';
    if (intOr(mem, -1) < 0) return '内存需为 0 或正整数 (GB)。';
    const m = intOr(modes, 0);
    if (m < 1 || m > 200) return '模态阶数需为 1~200 的整数。';
    if (numOr(filter, -1) < 0) return '过滤下限需为非负数字。';
    if (target.trim() !== '' && numOr(target, 0) <= 0) return '一阶目标频率需为正数，留空表示不判定。';
    return '';
  };

  const jobInput = (path: string, settings: PanelSettings, work: string): CaeAiJobInput => {
    const targetText = settings.target.trim();
    return {
      inp: path,
      workDir: work,
      template,
      customer: settings.customer,
      project: settings.project,
      product: settings.product,
      designer: settings.designer,
      reviewer: settings.reviewer,
      analyst: settings.analyst,
      version: settings.version,
      date: settings.date,
      analysisType: settings.analysis,
      cpus: intOr(settings.cpus, 32),
      memGb: intOr(settings.mem, 0),
      numEigen: intOr(settings.modes, 12),
      filterMinHz: numOr(settings.filter, 1),
      targetHz: targetText === '' ? null : numOr(targetText, 0),
      tempDir: tempDir.trim(),
      abaqusVersion,
    };
  };

  /** 启动任务并等待结束，返回退出码（null = 进程未能启动） */
  const runAndWait = async (jobPath: string, mode: CaeAiRunMode): Promise<number | null> => {
    const res = await api.caeAi.run({ jobPath, mode, abaqusVersion });
    if (!res.ok || !res.runId) throw new Error(res.message || '启动任务失败');
    const id = res.runId;
    activeRunRef.current = id;
    setRunId(id);
    return new Promise<number | null>((resolve) => {
      waitersRef.current.set(id, resolve);
    });
  };

  const settingsFor = (path: string): PanelSettings => {
    if (path === currentQueue) return panelSettings();
    const found = queue.find((q) => q.path === path);
    return found ? found.settings : panelSettings();
  };

  /** 模型准备：导入 INP → 单元升阶 → 网格质量检查（不求解） */
  const runPrepare = async (openPanel: boolean): Promise<boolean> => {
    if (!inp) {
      notify('请选择存在的 INP 文件。', 'err');
      return false;
    }
    await applyMaterialEdits(inp, true);
    await refreshMaterials(inp);
    const work = workDir.trim() || dirOf(inp);
    const prep = await api.caeAi.createPrepareJob({
      inp,
      workDir: work,
      tempDir: tempDir.trim(),
      abaqusVersion,
    });
    if (!prep.ok || !prep.jobPath) {
      notify(prep.message || '模型准备任务创建失败', 'err');
      return false;
    }
    if (work !== workDir) setWorkDir(work);
    notify('模型准备中：导入 INP → 单元升阶 → 网格质量检查，请稍候…', 'info');
    const code = await runAndWait(prep.jobPath, 'prepare');
    const res = await api.caeAi.readPrepare(prep.workDir || work);
    if (!res.ok || !res.result) {
      notify(`模型准备失败（退出码 ${code ?? '未知'}）：未生成 prepare_result.json`, 'err');
      return false;
    }
    if (!res.result.ok) {
      notify(`模型准备失败：${res.result.message || ''}`, 'err');
      return false;
    }
    setPrepResult(res.result);
    setPrepInp(inp);
    if (openPanel) setMeshOpen(true);
    const q = res.result.quality || {};
    notify(
      `模型准备完成：单元 ${q.elements ?? 0} 个，质量超限 ${q.over_limit ?? 0} 个，错误单元 ${q.defects?.total ?? 0} 个（点「单元质量检查」查看）`,
      'ok',
    );
    return true;
  };

  const prepareModel = async () => {
    if (running) return;
    setRunning(true);
    try {
      appendLog(`\n[INFO] 模型准备：${inp}\n`);
      await runPrepare(true);
    } catch (err) {
      notify(String((err as Error).message || err), 'err');
    } finally {
      setRunning(false);
    }
  };

  /** 开始计算：按「计算队列」顺序逐个串行求解并出报告 */
  const startSolve = async () => {
    if (running) return;
    const one = inp.trim();
    let list = queue.map((q) => q.path);
    if (list.length === 0) {
      if (one) list = [one];
    } else if (!list.includes(one) && one) {
      // 文本框被手工改成别的路径：只算这一个
      list = [one];
    }
    if (list.length === 0) {
      notify('请选择存在的 INP 文件。', 'err');
      return;
    }
    const err = validatePanel();
    if (err) {
      notify(err, 'err');
      return;
    }
    if (!template.trim()) {
      notify('请选择存在的报告模板 (.pptx)。', 'err');
      return;
    }
    const settings = panelSettings();
    setQueue((cur) => cur.map((q) => (q.path === currentQueue ? { ...q, settings } : q)));

    setRunning(true);
    const fails: string[] = [];
    try {
      for (let i = 0; i < list.length; i++) {
        const path = list[i];
        const st = settingsFor(path) || settings;
        const tag = `第 ${i + 1}/${list.length} 个：${basename(path)}`;
        const work = list.length === 1 ? workDir.trim() || dirOf(path) : dirOf(path);
        if (path === inp) {
          const applied = await applyMaterialEdits(path, true);
          if (applied < 0) {
            fails.push(`${basename(path)}（材料参数非法，已中止）`);
            continue;
          }
        }
        notify(`${tag} 准备中...`, 'info');
        appendLog(`\n[INFO] ${tag}\n`);
        const job = await api.caeAi.createJob(jobInput(path, st, work));
        if (!job.ok || !job.jobPath) {
          fails.push(`${basename(path)}（${job.message || '生成任务失败'}）`);
          continue;
        }
        if (job.warning) appendLog(`[WARN] ${job.warning}\n`);
        notify(`${tag} 求解中…`, 'info');
        const code = await runAndWait(job.jobPath, 'solve');
        if (code !== 0) fails.push(`${basename(path)}（退出码 ${code ?? '未知'}）`);
      }
      const okCount = list.length - fails.length;
      if (fails.length === 0) {
        notify(`全部完成：${okCount}/${list.length} 个成功，结果在各 INP 目录下。`, 'ok');
      } else {
        notify(`完成 ${okCount}/${list.length} 个，失败 ${fails.length} 个：${fails.join('、')}`, 'err');
      }
    } catch (err2) {
      notify(String((err2 as Error).message || err2), 'err');
    } finally {
      setRunning(false);
      waitersRef.current.clear();
    }
  };

  /** 仅重出报告：不重新求解，用上次结果与云图重做 PPT */
  const reportOnly = async () => {
    if (running) return;
    const err = validatePanel();
    if (err) {
      notify(err, 'err');
      return;
    }
    if (!template.trim()) {
      notify('请选择存在的报告模板 (.pptx)。', 'err');
      return;
    }
    setRunning(true);
    try {
      const path = inp.trim();
      const work = workDir.trim() || dirOf(path);
      notify('正在补齐上次求解结果并重建任务文件…', 'info');
      const res = await api.caeAi.createReportJob(jobInput(path, panelSettings(), work));
      if (!res.ok || !res.jobPath) {
        notify(res.message || '无法仅重出报告', 'err');
        return;
      }
      appendLog(`\n[INFO] 仅重出报告：${res.jobPath}\n`);
      notify('重出报告中：重新导出云图并生成 PPT，请稍候…', 'info');
      const code = await runAndWait(res.jobPath, 'report');
      if (code === 0) notify(`报告已重出：${res.reportPath || ''}`, 'ok');
      else notify(`重出报告失败（退出码 ${code ?? '未知'}），见日志与命令行输出`, 'err');
    } catch (err2) {
      notify(String((err2 as Error).message || err2), 'err');
    } finally {
      setRunning(false);
    }
  };

  /** 删除错误单元 → 自动重新做模型准备与质量检查 */
  const removeBadElements = async () => {
    if (running || !prepResult) return;
    const items = prepResult.quality?.defects?.items || [];
    if (items.length === 0) return;
    const ok = window.confirm(
      `将删除 ${items.length} 个错误单元并写入 INP（首次自动备份 .caeai-bak），是否继续？`,
    );
    if (!ok) return;
    setRunning(true);
    try {
      const res = await api.caeAi.removeBadElements({ inp, items });
      if (!res.ok) {
        notify(res.message || '删除错误单元失败', 'err');
        return;
      }
      appendLog(`[INFO] 已删除 ${res.removed} 个错误单元，正在重新检查…\n`);
      await runPrepare(true);
    } catch (err) {
      notify(String((err as Error).message || err), 'err');
    } finally {
      setRunning(false);
    }
  };

  const openWorkDir = async () => {
    const target = workDir.trim() || dirOf(inp);
    if (!target) {
      notify('请先选择工作目录', 'err');
      return;
    }
    const res = await api.caeAi.openOutput(target);
    if (!res.ok) notify(res.message || '打开工作目录失败', 'err');
  };

  const handleExit = () => {
    if (running) {
      if (!window.confirm('任务正在执行，退出将停止当前计算，确定退出？')) return;
      if (runId) void api.caeAi.stop(runId);
    }
    onExit?.();
  };

  const meshReady = Boolean(prepResult && prepResult.ok && prepInp === inp);
  const defectsItems = prepResult?.quality?.defects?.items || [];

  const meshText = useMemo(() => {
    if (!prepResult || !prepResult.quality) return '（暂无质量检查结果）';
    const q = prepResult.quality;
    const defs = q.defects || {};
    const dtotal = defs.total || 0;
    const lines: string[] = [];
    lines.push(`单元总数：${q.elements ?? 0}    质量超限：${q.over_limit ?? 0}    优秀：${q.excellent ?? 0}`);
    lines.push('');
    for (const p of q.parts || []) {
      lines.push(`== 部件 ${p.part}  ${p.element_type}  单元 ${p.elements}`);
      lines.push(
        `   纵横比 max ${p.aspect_max} / 平均 ${p.aspect_mean}    Jacobian min ${p.jac_min ?? '—'}    歪斜度 max ${p.skew_max ?? '—'}`,
      );
      const angle = `   内角 ${p.angle_min ?? '—'}°~${p.angle_max ?? '—'}°`;
      lines.push(p.warp_max === null || p.warp_max === undefined ? angle : `${angle}    翘曲 max ${p.warp_max}°`);
      lines.push(`   合格 ${Math.max(p.elements - p.over_limit, 0)} 个，优秀 ${p.excellent} 个，错误单元 ${p.defect_count} 个`);
      lines.push('');
    }
    if (dtotal > 0) {
      lines.push(`== 错误单元 ${dtotal} 个（负体积/负雅可比、零体积、重复节点、重叠单元）`);
      for (const it of defs.items || []) {
        const names = (it.types || []).map((t) => DEFECT_NAMES[t] || t).join('/');
        lines.push(`   部件 ${it.part}  单元 ${it.label}  [${names}]`);
      }
    } else {
      lines.push('未发现错误单元。');
    }
    return lines.join('\n');
  }, [prepResult]);

  const updateMatRow = (idx: number, key: 'e' | 'nu' | 'rho', value: string) => {
    setMatRows((rows) => rows.map((r, i) => (i === idx ? { ...r, [key]: value } : r)));
  };

  return (
    <div className="caeai-page dense-page">
      <div className="caeai-head">
        <div className="caeai-head-title">
          <h2>CAE-AI 模态分析</h2>
          <span>自动导入 INP → 升阶 → 质量检查 → 求解 → 云图与 PPT 报告</span>
        </div>
        <div className="caeai-head-tags">
          <span className="caeai-chip">自动计算</span>
          <span className="caeai-chip">自动出报告</span>
          <span className={`caeai-chip ${info && info.abaqus ? '' : 'warn'}`}>
            {info && info.abaqus ? `Abaqus：${info.abaqus}` : '未检测到 abaqus.bat'}
          </span>
        </div>
      </div>

      <section className="caeai-card">
        <h3 className="panel-title">输入与输出</h3>
        <div className="caeai-row2">
          <div className="caeai-field">
            <span>INP 文件（可多选，自动加入计算队列）</span>
            <div className="caeai-pick">
              <input
                value={inp}
                onChange={(e) => setInp(e.target.value)}
                onBlur={() => void loadManualInp(inp)}
                placeholder="如 D:/auto_modal/work/客户_项目代号_产品_自由模态_V1.0_20261222.inp"
                disabled={running}
              />
              <button className="btn-ghost sm" onClick={pickInp} disabled={running}>
                浏览…
              </button>
            </div>
          </div>
          <div className="caeai-field">
            <span>工作目录</span>
            <div className="caeai-pick">
              <input
                value={workDir}
                onChange={(e) => setWorkDir(e.target.value)}
                placeholder="结果、日志与报告输出目录（多任务排队时各自用 INP 所在目录）"
                disabled={running}
              />
              <button className="btn-ghost sm" onClick={pickWorkDir} disabled={running}>
                浏览…
              </button>
            </div>
          </div>
        </div>
        <div className="caeai-row2">
          <div className="caeai-field">
            <span>报告模板</span>
            <div className="caeai-pick">
              <input
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                placeholder="随包模板或自选模板（PPTX）"
                disabled={running}
              />
              <button className="btn-ghost sm" onClick={pickTemplate} disabled={running}>
                浏览…
              </button>
            </div>
          </div>
          <div className="caeai-field">
            <span>临时目录</span>
            <div className="caeai-pick">
              <input
                value={tempDir}
                onChange={(e) => setTempDir(e.target.value)}
                placeholder="过程文件存放目录，留空使用 %TEMP%\\CAE-AI"
                disabled={running}
              />
              <button className="btn-ghost sm" onClick={pickTempDir} disabled={running}>
                浏览…
              </button>
            </div>
          </div>
        </div>
        <div className="caeai-grid caeai-grid-params">
          <label className="caeai-field">
            <span>CPU 核数</span>
            <input value={cpus} onChange={(e) => setCpus(e.target.value)} disabled={running} />
          </label>
          <label className="caeai-field">
            <span>内存 (GB)</span>
            <input value={mem} onChange={(e) => setMem(e.target.value)} placeholder="0 = 不指定" disabled={running} />
          </label>
          <label className="caeai-field">
            <span>模态阶数</span>
            <input value={modes} onChange={(e) => setModes(e.target.value)} disabled={running} />
          </label>
          <label className="caeai-field">
            <span>Abaqus 版本</span>
            <select value={abaqusVersion} onChange={(e) => setAbaqusVersion(e.target.value)} disabled={running}>
              <option value="auto">自动（按 PATH 查找）</option>
              <option value="2026">2026</option>
              <option value="2025">2025</option>
              <option value="2023">2023</option>
            </select>
          </label>
          <label className="caeai-field">
            <span>过滤下限 (Hz)</span>
            <input value={filter} onChange={(e) => setFilter(e.target.value)} disabled={running} />
          </label>
          <label className="caeai-field">
            <span>一阶目标 ≥ (Hz)</span>
            <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="空 = 不判定" disabled={running} />
          </label>
          <div className="caeai-field">
            <span>模态类型</span>
            <div className="caeai-radio">
              <label>
                <input
                  type="radio"
                  name="caeai-analysis"
                  checked={analysis === 'free'}
                  onChange={() => setAnalysis('free')}
                  disabled={running}
                />
                自由模态
              </label>
              <label>
                <input
                  type="radio"
                  name="caeai-analysis"
                  checked={analysis === 'constrained'}
                  onChange={() => setAnalysis('constrained')}
                  disabled={running}
                />
                约束模态
              </label>
            </div>
          </div>
        </div>
      </section>

      <div className="caeai-split">
        <section className="caeai-card">
          <h3 className="panel-title">报告信息</h3>
          <div className="caeai-grid caeai-grid-2">
            <label className="caeai-field">
              <span>客户</span>
              <input value={customer} onChange={(e) => setCustomer(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>项目代号</span>
              <input value={project} onChange={(e) => setProject(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>产品</span>
              <input value={product} onChange={(e) => setProduct(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>分析人员</span>
              <input value={analyst} onChange={(e) => setAnalyst(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>设计人员</span>
              <input value={designer} onChange={(e) => setDesigner(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>审核人员</span>
              <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} disabled={running} />
            </label>
            <label className="caeai-field">
              <span>时间</span>
              <input value={date} onChange={(e) => setDate(e.target.value)} placeholder="yyyy-MM-dd" disabled={running} />
            </label>
            <label className="caeai-field">
              <span>版本</span>
              <input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="V1.0" disabled={running} />
            </label>
          </div>
        </section>

        <section className="caeai-card">
          <h3 className="panel-title">INP 材料检查</h3>
          <div className="caeai-mat-wrap">
            <table className="caeai-mat">
              <thead>
                <tr>
                  <th>材料</th>
                  <th>E</th>
                  <th>ν</th>
                  <th>ρ</th>
                </tr>
              </thead>
              <tbody>
                {matRows.length === 0 && (
                  <tr>
                    <td colSpan={4} className="caeai-mat-empty">
                      选择 INP 后自动检查材料与各单元组的材料属性
                    </td>
                  </tr>
                )}
                {matRows.map((r, i) => (
                  <tr key={r.name}>
                    <td className="caeai-mat-name" title={r.name}>
                      {r.name}
                    </td>
                    <td>
                      <input value={r.e} onChange={(e) => updateMatRow(i, 'e', e.target.value)} disabled={running} />
                    </td>
                    <td>
                      <input value={r.nu} onChange={(e) => updateMatRow(i, 'nu', e.target.value)} disabled={running} />
                    </td>
                    <td>
                      <input value={r.rho} onChange={(e) => updateMatRow(i, 'rho', e.target.value)} disabled={running} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="caeai-hintrow">
            <button
              className="btn-ghost sm"
              onClick={() => void applyMaterialEdits(inp, false)}
              disabled={running || !inp || matRows.length === 0}
            >
              确认修改
            </button>
            <button className="btn-ghost sm" onClick={() => setDetailOpen((v) => !v)} disabled={!inp}>
              {detailOpen ? '收起明细' : '检查明细'}
            </button>
            <span>改完 E / ν / ρ 后点此写入 INP</span>
          </div>
          {detailOpen && <pre className="caeai-check">{matDetail}</pre>}
        </section>
      </div>

      <section className="caeai-card">
        <h3 className="panel-title">计算队列</h3>
        <div className="caeai-queue">
          <div className="caeai-queue-list">
            {queue.length === 0 && <span className="caeai-empty">暂无排队任务：选择 INP 时会自动加入计算队列</span>}
            {queue.map((it, i) => (
              <button
                key={it.path}
                type="button"
                className={`caeai-queue-item ${it.path === currentQueue ? 'active' : ''}`}
                onClick={() => void selectQueue(i)}
                disabled={running}
                title={it.path}
              >
                <b>{i + 1}</b>
                <span>{basename(it.path)}</span>
              </button>
            ))}
          </div>
          <div className="caeai-queue-actions">
            <button className="btn-ghost sm" onClick={() => void removeQueueItem()} disabled={running || queue.length === 0}>
              移除选中
            </button>
            <button className="btn-ghost sm" onClick={clearQueue} disabled={running || queue.length === 0}>
              清空队列
            </button>
          </div>
        </div>
      </section>

      {meshOpen && meshReady && (
        <section className="caeai-card">
          <div className="caeai-mesh-head">
            <b>单元质量检查结果</b>
            <div className="caeai-actions">
              <button
                className="btn-ghost sm"
                onClick={() => void removeBadElements()}
                disabled={running || defectsItems.length === 0}
              >
                删除错误单元
              </button>
              <button className="btn-ghost sm" onClick={() => setMeshOpen(false)}>
                关闭
              </button>
            </div>
          </div>
          <pre className="caeai-mesh-text">{meshText}</pre>
        </section>
      )}

      {logOpen && (
        <div className="exec-log-overlay" onClick={() => setLogOpen(false)}>
          <div className="exec-log-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="exec-log-head">
              <b>执行日志</b>
              <div className="exec-bar-actions">
                <button className="btn-ghost sm" onClick={() => setLogOpen(false)}>
                  关闭
                </button>
              </div>
            </div>
            <pre className="exec-log" ref={logRef}>
              {logs || '（暂无日志，点击下方按钮开始执行）'}
            </pre>
          </div>
        </div>
      )}

      <div className="exec-bar">
        <div className={`exec-bar-status ${tint}`} title={statusText}>
          {statusText}
        </div>
        <div className="exec-bar-actions">
          <button className="btn-ghost sm" onClick={() => setLogOpen((v) => !v)}>
            {logOpen ? '收起日志' : '查看日志'}
          </button>
          <button className="btn-ghost sm" onClick={() => void prepareModel()} disabled={running}>
            模型准备
          </button>
          <button
            className="btn-ghost sm"
            onClick={() => setMeshOpen(true)}
            disabled={running || !meshReady}
            title={meshReady ? '查看模型准备得到的单元质量结果' : '请先点「模型准备」完成导入与单元升阶'}
          >
            单元质量检查
          </button>
          <button className="btn-ghost sm" onClick={() => void reportOnly()} disabled={running}>
            仅重出报告
          </button>
          <button className="btn-primary sm" onClick={() => void startSolve()} disabled={running}>
            开始计算
          </button>
          <button className="btn-ghost sm" onClick={() => void openWorkDir()} disabled={running}>
            打开工作目录
          </button>
          <button className="btn-ghost sm" onClick={handleExit}>
            退出
          </button>
        </div>
      </div>
    </div>
  );
}
