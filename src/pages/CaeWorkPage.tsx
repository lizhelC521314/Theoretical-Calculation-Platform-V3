import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type CtrUser, type Project } from '../api';
import { IS_STANDARD } from '../edition';
import { isCaeLeader } from '../roles';
import type {
  CaeAcceptance,
  CaeCheckItem,
  CaeCheckResult,
  CaeCondition,
  CaeErrorClass,
  CaeGrade,
  CaeMember,
  CaeNature,
  CaeReviewDecision,
  CaeTask,
} from '../caeWork/types';
import { buildTaskProgress } from '../caeWork/progress';
import {
  GRADE_LABEL,
  NATURES,
  NATURE_LABEL,
  NOVELTY_LABEL,
  POSITIONS,
  POSITION_QUOTA,
  defaultPosition,
  summarizeMonth,
  taskWorkload,
} from '../caeWork/workload';
import {
  buildMonthlyMarkdown,
  computeMonthMetrics,
  formatRate,
  type Rate,
} from '../caeWork/metrics';
import {
  ANALYSIS_TYPES,
  ERROR_CLASS_LABEL,
  PRIORITIES,
  REVIEW_DECISION_LABEL,
  REVIEW_NODE_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  SUBMIT_CHECKLIST,
  acceptAssignment,
  acceptResult,
  analysisTypeOf,
  assertAnalysisUnique,
  assignTask,
  bindLegacyAssignee,
  blankChecklist,
  canAcceptAssignment,
  canAcceptResult,
  canAssign,
  canCancel,
  canConfirmInput,
  canReview,
  canSubmitReport,
  cancelTask,
  checklistTemplates,
  confirmInput,
  createTask,
  isAssignee,
  markReportDownloaded,
  nextReviewNode,
  refineDemand,
  rejectAssignment,
  reviewProgress,
  reviewTask,
  submitReport,
} from '../caeWork/workflow';

interface Props {
  user: CtrUser;
  projects: Project[];
  currentProject: Project | null;
  /** 子模块：任务分配（派工）/ 任务管理（执行与统计）/ 任务需求（提需求） */
  mode: 'assign' | 'manage' | 'demand';
}

type Tab = 'mine' | 'assign' | 'review' | 'accept' | 'all' | 'workload' | 'metrics';

const TABS: { key: Tab; label: string }[] = [
  { key: 'mine', label: '我的任务' },
  { key: 'assign', label: '派工' },
  { key: 'review', label: '待审核' },
  { key: 'accept', label: '待验收' },
  { key: 'all', label: '全部任务' },
  { key: 'workload', label: '工作量' },
  { key: 'metrics', label: '指标' },
];

/** 任务管理视图页签（任务分配已独立为子模块）；标准版不提供派工，因此本页签不含派工 */
const MANAGE_TABS = TABS.filter((t) => t.key !== 'assign');

/** 生成下一个任务单号：CAE-年份-流水号 */
function nextCode(tasks: CaeTask[]): string {
  const year = new Date().getFullYear();
  const re = new RegExp(`^CAE-${year}-(\\d+)$`);
  let max = 0;
  for (const t of tasks) {
    const m = re.exec(t.code || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `CAE-${year}-${String(max + 1).padStart(4, '0')}`;
}

/** 将所选模型文件复制到公共盘临时目录，返回可共享的路径 */
async function uploadModelToShared(
  file: File,
  code: string,
): Promise<{ ok: boolean; path?: string; message?: string }> {
  const srcPath = api.file.getPath(file);
  if (!srcPath) return { ok: false, message: '无法读取所选文件路径' };
  return api.caeWork.uploadModel({ srcPath, code });
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function emptyCondition(): CaeCondition {
  return {
    id: newId(),
    name: '',
    type: '强度',
    material: '',
    standard: '',
    boundary: '',
    target: '',
    novelty: 'variant',
    share: 100,
  };
}

/** 试点期负责人候选名单：仅用于排序，未建立正式账号时不提供指派 */
const ASSIGNEE_PRESETS = ['叶云将', '黄悦', '吴凤'];

/** 负责人下拉选项：value 一律为正式账号用户ID，姓名与账户名仅用于展示 */
function assigneeOptions(
  users: CtrUser[],
): { value: string; name: string; username: string; label: string }[] {
  const candidates = users.filter((u) => !!u.id && !u.id.startsWith('preset:'));
  const prioritized: CtrUser[] = [];
  for (const name of ASSIGNEE_PRESETS) {
    for (const u of candidates) {
      if ((u.displayName || u.username) === name) prioritized.push(u);
    }
  }
  const rest = candidates.filter(
    (u) => u.role === 'engineer' && !prioritized.some((p) => p.id === u.id),
  );
  return [...prioritized, ...rest].map((u) => {
    const name = u.displayName || u.username;
    return { value: u.id, name, username: u.username, label: `${name}（${u.username}）` };
  });
}

/** 多选分析项：每次选择都追加一行并保留在页面，同一分析类型允许重复添加 */
function AnalysisItemsEditor({
  items,
  onChange,
}: {
  items: CaeCondition[];
  onChange: (items: CaeCondition[]) => void;
}) {
  const patch = (id: string, value: Partial<CaeCondition>) =>
    onChange(items.map((item) => (item.id === id ? { ...item, ...value } : item)));
  return (
    <div className="cae-analysis-editor">
      <label className="field">
        <span>分析类型（可连续选择，每次选择都会追加到下方）*</span>
        <select
          value=""
          onChange={(e) => {
            const type = e.target.value;
            if (type) onChange([...items, { ...emptyCondition(), type }]);
          }}
        >
          <option value="">请选择分析类型</option>
          {ANALYSIS_TYPES.map((type) => (
            <option key={type} value={type}>{type}</option>
          ))}
        </select>
      </label>
      {items.length === 0 ? (
        <div className="cae-empty">尚未选择分析类型</div>
      ) : (
        <div className="cae-analysis-list">
          {items.map((item, index) => (
            <div className="cae-analysis-item" key={item.id}>
              <div className="cae-analysis-item-head">
                <span>分析项 {index + 1}</span>
                <select value={item.type} onChange={(e) => patch(item.id, { type: e.target.value })}>
                  {ANALYSIS_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
                <button
                  className="btn-link danger"
                  onClick={() => onChange(items.filter((x) => x.id !== item.id))}
                >
                  删除
                </button>
              </div>
              <div className="cae-form-grid">
                <label className="field">
                  <span>材料 *</span>
                  <input
                    value={item.material ?? ''}
                    onChange={(e) => patch(item.id, { material: e.target.value })}
                    placeholder="如：PP-TD20、DC01"
                  />
                </label>
                <label className="field">
                  <span>工况 *</span>
                  <input
                    value={item.name}
                    onChange={(e) => patch(item.id, { name: e.target.value })}
                    placeholder="如：额定工况、极限压力工况"
                  />
                </label>
                <label className="field">
                  <span>目标/判据 *</span>
                  <input
                    value={item.target || item.standard || ''}
                    onChange={(e) => patch(item.id, { target: e.target.value, standard: undefined })}
                    placeholder="如：静压 < 5kPa、应力 < 120MPa"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** CAE 任务管理：需求方提任务单 → 室主任派工 → 工程师接单/提交报告 → 三节点审核 → 需求方验收归档 */
export function CaeWorkPage({ user, projects, currentProject, mode }: Props) {
  const [tasks, setTasks] = useState<CaeTask[]>([]);
  const [users, setUsers] = useState<CtrUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>(mode === 'assign' ? 'assign' : 'mine');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  /** 每个页面实例只尝试迁移一次，避免保存冲突时反复写入 */
  const legacyMigrationAttempted = useRef<Set<string>>(new Set());

  // 新建任务需求表单
  const [form, setForm] = useState({
    customer: currentProject?.customer ?? '',
    projectCode: currentProject?.code ?? '',
    productName: currentProject?.product ?? '',
    taskNode: '',
    priority: 'P2' as CaeTask['priority'],
    nature: 'production' as CaeNature,
    grade: 'B' as CaeGrade,
    dueDate: '',
    acceptanceCriteria: '',
    modelPath: '',
    assigneeId: '',
  });
  const [conditions, setConditions] = useState<CaeCondition[]>([]);

  // 工作量视图：人员岗位、统计月份
  const [members, setMembers] = useState<CaeMember[]>([]);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [positionOpen, setPositionOpen] = useState(false);
  const [positionDraft, setPositionDraft] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.caeWork.list();
      if (!res.ok) {
        setError(res.message ?? '读取任务库失败，请检查共享盘连接');
        return;
      }
      setError('');
      setTasks(res.tasks);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    api.auth
      .list()
      .then((list) => setUsers(list))
      .catch(() => setUsers([]));
  }, []);

  useEffect(() => {
    api.caeWork
      .members()
      .then((res) => {
        if (res.ok) setMembers(res.members);
      })
      .catch(() => setMembers([]));
  }, []);

  // 保存成功提示自动消失，避免一直停留在页面上方
  useEffect(() => {
    if (!msg) return;
    const timer = window.setTimeout(() => setMsg(''), 2400);
    return () => window.clearTimeout(timer);
  }, [msg]);

  /** 账号 → 岗位：未配置时按角色给默认岗位 */
  const positionsById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const u of users) {
      const configured = members.find((m) => m.username === u.username);
      map[u.id] = configured?.position || defaultPosition(u.role);
    }
    return map;
  }, [users, members]);

  /** 按月汇总的工作量 */
  const summary = useMemo(
    () => summarizeMonth(tasks, month, positionsById),
    [tasks, month, positionsById],
  );

  /** 月度指标（第 44 条与附表 7 口径） */
  const metrics = useMemo(
    () => computeMonthMetrics(tasks, month, positionsById),
    [tasks, month, positionsById],
  );

  /** 工程师明细：工程师仅可见本人（第 48 条、附表 8） */
  const engineerRows = useMemo(
    () =>
      isCaeLeader(user)
        ? metrics.engineers
        : metrics.engineers.filter((e) => e.personId === user.id),
    [metrics, user],
  );

  /** 导出月报（Markdown）：科室月报属管理数据，仅室主任可导出（附表 8） */
  const exportMonthlyReport = async () => {
    const res = await api.file.save({
      defaultName: `CAE月报_${month}.md`,
      content: buildMonthlyMarkdown(metrics),
      encoding: 'utf8',
    });
    if (res.ok) setMsg('月报已导出');
    else if (!res.canceled) setError(res.message ?? '导出失败');
  };

  const selected = useMemo(() => tasks.find((t) => t.id === selectedId) ?? null, [tasks, selectedId]);

  /** 当前子模块显示的页签 */
  const modeTabs =
    mode === 'assign' ? TABS.filter((t) => t.key === 'assign') : mode === 'manage' ? MANAGE_TABS : [];

  /** 任务需求：我提交的任务单 */
  const demandList = useMemo(
    () =>
      tasks
        .filter((t) => t.createdById === user.id)
        .slice()
        .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
    [tasks, user],
  );

  /** 尚未绑定正式账号的历史负责人任务数 */
  const legacyAssigneeCount = useMemo(
    () => tasks.filter((t) => t.assigneeId.startsWith('preset:')).length,
    [tasks],
  );

  /** 保存单条任务单（带并发冲突校验） */
  const persist = useCallback(
    async (next: CaeTask, baseUpdatedAt: string): Promise<boolean> => {
      const res = await api.caeWork.save({ task: next, baseUpdatedAt });
      if (!res.ok || !res.task) {
        setError(res.message ?? '保存失败');
        if (res.conflict) void reload();
        return false;
      }
      const saved = res.task;
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === saved.id);
        if (idx < 0) return [saved, ...prev];
        const copy = prev.slice();
        copy[idx] = saved;
        return copy;
      });
      setError('');
      setMsg('已保存');
      return true;
    },
    [reload],
  );

  /** 历史 preset:姓名 任务：室主任登录后，唯一同名正式账号自动迁移为用户ID */
  useEffect(() => {
    if (!isCaeLeader(user) || users.length === 0) return;
    for (const task of tasks) {
      if (!task.assigneeId.startsWith('preset:') || legacyMigrationAttempted.current.has(task.id)) {
        continue;
      }
      const matches = users.filter(
        (u) =>
          !!u.id &&
          !u.id.startsWith('preset:') &&
          (u.displayName || u.username) === task.assigneeName,
      );
      // 无账号或同名账号不唯一时不自动绑定，避免关联到错误人员
      if (matches.length !== 1) continue;
      legacyMigrationAttempted.current.add(task.id);
      const next = bindLegacyAssignee(task, matches[0], user, new Date().toISOString());
      void persist(next, task.updatedAt);
    }
  }, [tasks, users, user, persist]);

  const apply = useCallback(
    async (task: CaeTask, fn: (t: CaeTask) => CaeTask): Promise<boolean> => {
      try {
        const next = fn(task);
        return await persist(next, task.updatedAt);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [persist],
  );

  const counts = useMemo(() => {
    const mine = tasks.filter((t) => isAssignee(t, user) || t.createdById === user.id).length;
    return {
      mine: tasks.length ? mine : 0,
      assign: tasks.filter((t) => t.status === 'pending_assign').length,
      review: tasks.filter((t) => t.status === 'in_review').length,
      accept: tasks.filter(
        (t) => t.status === 'pending_acceptance' && (t.createdById === user.id || isCaeLeader(user)),
      ).length,
      all: tasks.length,
    } as Partial<Record<Tab, number>>;
  }, [tasks, user]);

  const visible = useMemo(() => {
    const list = tasks.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    switch (tab) {
      case 'mine':
        return list.filter((t) => isAssignee(t, user) || t.createdById === user.id);
      case 'assign':
        return list.filter((t) => t.status === 'pending_assign');
      case 'review':
        return list.filter((t) => t.status === 'in_review');
      case 'accept':
        return list.filter(
          (t) => t.status === 'pending_acceptance' && (t.createdById === user.id || isCaeLeader(user)),
        );
      default:
        return list;
    }
  }, [tasks, tab, user]);

  const openCreate = () => {
    setForm({
      customer: currentProject?.customer ?? '',
      projectCode: currentProject?.code ?? '',
      productName: currentProject?.product ?? '',
      taskNode: '',
      priority: 'P2',
      nature: 'production',
      grade: 'B',
      dueDate: '',
      acceptanceCriteria: '',
      modelPath: '',
      assigneeId: '',
    });
    setConditions([]);
    setError('');
    setCreateOpen(true);
  };

  const doCreate = async () => {
    try {
      const customer = form.customer.trim();
      const projectCode = form.projectCode.trim();
      const productName = form.productName.trim();
      const taskNode = form.taskNode.trim();
      if (!productName) throw new Error('请填写产品名称');
      if (conditions.length === 0) throw new Error('请至少选择一个分析类型');
      for (const c of conditions) {
        if (!c.name.trim() || !c.material?.trim() || !(c.target || c.standard)?.trim()) {
          throw new Error('每个分析类型均须填写材料、工况和目标/判据');
        }
      }
      const now = new Date().toISOString();
      // 客户与项目代号一致时自动关联项目；多版本项目再按产品名称精确匹配
      const projectMatches = projects.filter(
        (p) => p.customer.trim() === customer && p.code.trim() === projectCode,
      );
      const project =
        projectMatches.find((p) => p.product.trim() === productName) ??
        (projectMatches.length === 1 ? projectMatches[0] : null);
      const assignee = assigneeOptions(users).find((o) => o.value === form.assigneeId) ?? null;
      const analysisType = analysisTypeOf(conditions);
      const title = [productName, analysisType, taskNode].filter(Boolean).join(' / ');
      const task = createTask(
        {
          id: newId(),
          code: nextCode(tasks),
          projectId: project?.id ?? null,
          projectName: project?.name ?? [customer, projectCode].filter(Boolean).join(' '),
          customer,
          projectCode,
          productName,
          taskNode,
          title,
          analysisType,
          priority: form.priority,
          nature: form.nature,
          grade: form.grade,
          dueDate: form.dueDate,
          acceptanceCriteria: form.acceptanceCriteria,
          modelPath: form.modelPath,
          conditions,
          assignee: assignee ? { id: assignee.value, name: assignee.name, username: assignee.username } : null,
        },
        user,
        now,
      );
      assertAnalysisUnique(tasks, task);
      if (await persist(task, '')) {
        setCreateOpen(false);
        setSelectedId(task.id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const analysisItemsComplete =
    conditions.length > 0 &&
    conditions.every((c) => c.name.trim() && !!c.material?.trim() && !!(c.target || c.standard)?.trim());

  return (
    <div className="page-a cae-page">
      <div className="page-toolbar cae-toolbar">
        {modeTabs.length > 0 && (
          <div className="cae-tabs">
            {modeTabs.map((t) => (
              <button
                key={t.key}
                className={tab === t.key ? 'cae-tab active' : 'cae-tab'}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                {t.key !== 'workload' && t.key !== 'metrics' && (
                  <span className="cae-tab-count">{counts[t.key] ?? 0}</span>
                )}
              </button>
            ))}
          </div>
        )}
        <div className="cae-toolbar-actions">
          <button className="btn-ghost sm" onClick={() => void reload()} disabled={loading}>
            {loading ? '读取中…' : '刷新'}
          </button>
          {mode === 'demand' && (
            <button className="btn-primary sm" onClick={openCreate}>
              新建任务需求
            </button>
          )}
        </div>
      </div>

      {error && <div className="login-error">{error}</div>}
      {msg && !error && <div className="cae-notice">{msg}</div>}
      {legacyAssigneeCount > 0 && (
        <div className="cae-notice">
          有 {legacyAssigneeCount} 条历史任务仍使用姓名负责人；请为对应人员建立唯一正式账号，由室主任登录后自动绑定用户ID。
        </div>
      )}

      {mode === 'demand' ? (
        <div className="page-scroll">
          {demandList.length === 0 ? (
            <div className="cae-empty">{loading ? '正在读取任务库…' : '暂无我提交的任务需求'}</div>
          ) : (
            <div className="table-scroll">
              <table className="cae-table">
                <thead>
                  <tr>
                    <th>任务单号</th>
                    <th>产品名称</th>
                    <th>项目</th>
                    <th>分析类型</th>
                    <th>任务节点</th>
                    <th>负责人</th>
                    <th>状态</th>
                    <th>任务进度</th>
                    <th>交期</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {demandList.map((t) => {
                    const steps = buildTaskProgress(t);
                    const currentStep = steps.find((s) => s.current) ?? steps[steps.length - 1];
                    return (
                      <tr key={t.id} onClick={() => setSelectedId(t.id)}>
                        <td className="cae-code">{t.code}</td>
                        <td>{t.productName || t.title}</td>
                        <td>{t.projectName || '—'}</td>
                        <td>{t.analysisType}</td>
                        <td>{t.taskNode || '—'}</td>
                        <td>{t.assigneeName || '待派工'}</td>
                        <td>
                          <span className={`cae-status ${STATUS_TONE[t.status]}`}>
                            {STATUS_LABEL[t.status]}
                          </span>
                        </td>
                        <td>
                          <span className={`cae-progress-status ${currentStep.tone}`}>
                            {currentStep.label} · {currentStep.statusText}
                          </span>
                        </td>
                        <td>{t.dueDate || '—'}</td>
                        <td className="cae-row-action">
                          <button className="btn-link" onClick={() => setSelectedId(t.id)}>
                            查看
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="cae-wl-note">
            任务需求：申请人选择分析类型并填写对应的材料、工况、目标/判据和模型；同一模型下允许重复分析类型，但材料与工况不得同时相同。提交后由室主任在「任务分配」修改、细化并派工，负责人只读。
          </p>
        </div>
      ) : tab === 'workload' ? (
        <div className="page-scroll">
          <div className="cae-wl-toolbar">
            <label className="cae-wl-field">
              <span>统计月份</span>
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </label>
            <button
              className="btn-ghost sm"
              disabled={!isCaeLeader(user)}
              onClick={() => {
                const draft: Record<string, string> = {};
                for (const u of users) draft[u.username] = positionsById[u.id] || defaultPosition(u.role);
                setPositionDraft(draft);
                setPositionOpen(true);
              }}
            >
              人员岗位设置
            </button>
            <span className="cae-wl-hint">
              口径：第 39 条折算 × 附表 4 系数；支持类上限 max(25% 核心, 附表 12 定额)；评审类按第 42 条
            </span>
          </div>

          {summary.length === 0 ? (
            <div className="cae-empty">{loading ? '正在读取任务库…' : `${month} 无计入工作量的任务单`}</div>
          ) : (
            <div className="table-scroll">
              <table className="cae-table">
                <thead>
                  <tr>
                    <th>人员</th>
                    <th>岗位</th>
                    <th>任务数</th>
                    <th>生产</th>
                    <th>科研</th>
                    <th>核心工作量</th>
                    <th>支持类原始</th>
                    <th>支持类上限</th>
                    <th>支持类计入</th>
                    <th>评审类</th>
                    <th>月度加权量</th>
                    <th>超出部分</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.map((p) => (
                    <tr key={p.personId}>
                      <td>{p.personName}</td>
                      <td>{p.position}</td>
                      <td>{p.taskCount}</td>
                      <td>{p.production.toFixed(2)}</td>
                      <td>{p.research.toFixed(2)}</td>
                      <td>{p.core.toFixed(2)}</td>
                      <td>{p.supportRaw.toFixed(2)}</td>
                      <td>{p.supportCap.toFixed(2)}</td>
                      <td>{p.supportIncluded.toFixed(2)}</td>
                      <td>{p.review.toFixed(2)}</td>
                      <td className="cae-wl-total">{p.total.toFixed(2)}</td>
                      <td>{p.supportOverflow.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="cae-wl-note">
            统计口径：已归档任务按验收月份归集，在途任务按最后更新月份归集，已取消不计入；超出部分只记录不计考核（第 43 条）。
            岗位定额：{POSITIONS.map((p) => `${p} 核心 ${POSITION_QUOTA[p].core ?? '—'} / 支持 ${POSITION_QUOTA[p].support}`).join('；')}。
          </p>
        </div>
      ) : tab === 'metrics' ? (
        <div className="page-scroll">
          <div className="cae-wl-toolbar">
            <label className="cae-wl-field">
              <span>统计月份</span>
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </label>
            <button
              className="btn-ghost sm"
              disabled={!isCaeLeader(user)}
              onClick={() => void exportMonthlyReport()}
            >
              导出月报（Markdown）
            </button>
            <span className="cae-wl-hint">
              口径：第 44 条与附表 7；报告口径与工况口径不跨口径比较
            </span>
          </div>

          <div className="cae-kpi-grid">
            <KpiCard label="一次通过率" rate={metrics.oncePass} />
            <KpiCard label="返工率" rate={metrics.rework} />
            <KpiCard label="自审比例" rate={metrics.selfReview} />
            <KpiCard label="审核及时率" rate={metrics.reviewTimely} />
            <KpiCard label="按期提交率" rate={metrics.submitOnTime} />
            <KpiCard label="验收及时率" rate={metrics.acceptanceOnTime} />
            <KpiCard label="默认验收比例" rate={metrics.defaultAcceptance} />
            <KpiCard
              label="需求方满意度"
              value={
                metrics.satisfaction.avg === null ? '暂不统计' : `${metrics.satisfaction.avg.toFixed(1)} 分`
              }
              sub={metrics.satisfaction.count ? `样本 ${metrics.satisfaction.count} 份` : '暂无验收评分'}
            />
            <KpiCard
              label="问题密度"
              value={
                metrics.problemDensity.value === null
                  ? '暂不统计'
                  : metrics.problemDensity.value.toFixed(2)
              }
              sub={`${metrics.problemDensity.weight} 权重 / ${metrics.problemDensity.conditionCount} 工况`}
            />
            <KpiCard
              label="严重错误"
              value={`${metrics.severeErrors} 次`}
              sub="附表 5 严重（权重 3）"
            />
            <KpiCard
              label="重大错误"
              value={`${metrics.majorErrors} 次`}
              sub="附表 5 重大（权重 10）"
            />
          </div>

          <p className="cae-metrics-sum">
            新建任务单 {metrics.newTasks} 项 · 本月首次提交报告 {metrics.firstSubmissions} 份 · 归档{' '}
            {metrics.archived} 份 · 工况 {metrics.conditionCount} 个 · 加权量合计{' '}
            {metrics.workloadTotal.toFixed(2)}
          </p>

          <div className="cae-subhead">
            <span>平均审核时长（按节点，自然日）</span>
          </div>
          <div className="table-scroll">
            <table className="cae-table">
              <thead>
                <tr>
                  <th>节点</th>
                  <th>本月签署次数</th>
                  <th>平均时长</th>
                </tr>
              </thead>
              <tbody>
                {metrics.nodeDurations.map((d) => (
                  <tr key={d.node}>
                    <td>{REVIEW_NODE_LABEL[d.node]}</td>
                    <td>{d.count}</td>
                    <td>{d.avgDays === null ? '暂不统计' : `${d.avgDays.toFixed(1)} 天`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="cae-subhead">
            <span>按工程师{isCaeLeader(user) ? '' : '（仅本人，第 48 条）'}</span>
          </div>
          {engineerRows.length === 0 ? (
            <div className="cae-empty">{month} 无可统计的工程师数据</div>
          ) : (
            <div className="table-scroll">
              <table className="cae-table">
                <thead>
                  <tr>
                    <th>工程师</th>
                    <th>岗位</th>
                    <th>任务数</th>
                    <th>工况数</th>
                    <th>加权量</th>
                    <th>首次提交报告</th>
                    <th>一次通过率</th>
                    <th>返工率</th>
                    <th>自审比例</th>
                    <th>按期提交率</th>
                    <th>满意度</th>
                  </tr>
                </thead>
                <tbody>
                  {engineerRows.map((e) => (
                    <tr key={e.personId}>
                      <td>{e.personName}</td>
                      <td>{e.position}</td>
                      <td>{e.taskCount}</td>
                      <td>{e.conditionCount}</td>
                      <td>{e.workload.toFixed(2)}</td>
                      <td>{e.firstSubmissions}</td>
                      <td>{formatRate(e.oncePass)}</td>
                      <td>{formatRate(e.rework)}</td>
                      <td>{formatRate(e.selfReview)}</td>
                      <td>{formatRate(e.submitOnTime)}</td>
                      <td>{e.satisfaction === null ? '暂不统计' : e.satisfaction.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {isCaeLeader(user) && (
            <>
              <div className="cae-subhead">
                <span>按项目</span>
              </div>
              {metrics.projects.length === 0 ? (
                <div className="cae-empty">{month} 无项目维度数据</div>
              ) : (
                <div className="table-scroll">
                  <table className="cae-table">
                    <thead>
                      <tr>
                        <th>项目</th>
                        <th>任务数</th>
                        <th>工况数</th>
                        <th>加权量</th>
                        <th>首次提交报告</th>
                        <th>一次通过率</th>
                        <th>返工率</th>
                        <th>按期提交率</th>
                        <th>满意度</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.projects.map((p) => (
                        <tr key={p.projectKey}>
                          <td>{p.projectName}</td>
                          <td>{p.taskCount}</td>
                          <td>{p.conditionCount}</td>
                          <td>{p.workload.toFixed(2)}</td>
                          <td>{p.firstSubmissions}</td>
                          <td>{formatRate(p.oncePass)}</td>
                          <td>{formatRate(p.rework)}</td>
                          <td>{formatRate(p.submitOnTime)}</td>
                          <td>{p.satisfaction === null ? '暂不统计' : p.satisfaction.toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="cae-subhead">
                <span>按需求方（验收及时率归需求方）</span>
              </div>
              {metrics.requesters.length === 0 ? (
                <div className="cae-empty">{month} 无验收记录</div>
              ) : (
                <div className="table-scroll">
                  <table className="cae-table">
                    <thead>
                      <tr>
                        <th>需求方</th>
                        <th>应验收</th>
                        <th>按期验收</th>
                        <th>验收及时率</th>
                        <th>满意度</th>
                        <th>默认验收</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.requesters.map((r) => (
                        <tr key={r.personId}>
                          <td>{r.personName}</td>
                          <td>{r.dueCount}</td>
                          <td>{r.onTimeCount}</td>
                          <td>{formatRate(r.acceptanceRate)}</td>
                          <td>{r.satisfaction === null ? '暂不统计' : r.satisfaction.toFixed(1)}</td>
                          <td>{r.defaultCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          <div className="cae-subhead">
            <span>暂不统计指标</span>
          </div>
          <ul className="cae-metrics-na">
            {metrics.notAvailable.map((n) => (
              <li key={n.label}>
                <b>{n.label}</b>：{n.reason}
              </li>
            ))}
          </ul>
          <p className="cae-wl-note">
            统计口径：一次通过率、返工率、自审比例为报告口径（本月首次提交的报告）；加权量按第 39–43
            条与附表 4 折算；审核及时率按第三十三条（简单 1 个工作日，复杂与关键件 2 个工作日）、验收及时率按第二十六条（3
            个工作日）判定；平均审核时长与审核及时率按任务单现存签署记录统计（返工重提后历史签署不保留）。数据不足的指标显示「暂不统计」，不做估算。
          </p>
        </div>
      ) : (
      <div className="page-scroll">
        {visible.length === 0 ? (
          <div className="cae-empty">
            {loading ? '正在读取任务库…' : '当前视图下暂无任务单'}
          </div>
        ) : (
          <div className="table-scroll">
            <table className="cae-table">
              <thead>
                <tr>
                  <th>任务单号</th>
                  <th>任务名称</th>
                  <th>项目</th>
                  <th>分析类型</th>
                  <th>优先级</th>
                  <th>负责人</th>
                  <th>状态</th>
                  <th>审核进度</th>
                  <th>交期</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {visible.map((t) => {
                  const p = reviewProgress(t);
                  return (
                    <tr key={t.id} onClick={() => setSelectedId(t.id)}>
                      <td className="cae-code">{t.code}</td>
                      <td>{t.title}</td>
                      <td>{t.projectName || '—'}</td>
                      <td>{t.analysisType}</td>
                      <td>{t.priority}</td>
                      <td>{t.assigneeName || '待派工'}</td>
                      <td>
                        <span className={`cae-status ${STATUS_TONE[t.status]}`}>{STATUS_LABEL[t.status]}</span>
                      </td>
                      <td>{p.done}/{p.total}</td>
                      <td>{t.dueDate || '—'}</td>
                      <td className="cae-row-action">
                        <button className="btn-link" onClick={() => setSelectedId(t.id)}>
                          查看
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {positionOpen && (
        <div className="modal-overlay" onClick={() => setPositionOpen(false)}>
          <div className="modal cae-modal cae-position-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head cae-modal-head">
              <h3>人员岗位设置（附表 12 定额口径）</h3>
              <button className="btn-link" onClick={() => setPositionOpen(false)}>
                关闭
              </button>
            </div>
            <div className="modal-body cae-modal-body">
              {users.length === 0 ? (
                <p className="settings-hint">暂无可设置的人员</p>
              ) : (
                <div className="table-scroll">
                  <table className="cae-table">
                    <thead>
                      <tr>
                        <th>账号</th>
                        <th>姓名</th>
                        <th>岗位</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((u) => (
                        <tr key={u.id}>
                          <td>{u.username}</td>
                          <td>{u.displayName || '—'}</td>
                          <td>
                            <select
                              value={positionDraft[u.username] ?? defaultPosition(u.role)}
                              onChange={(e) =>
                                setPositionDraft({ ...positionDraft, [u.username]: e.target.value })
                              }
                            >
                              {POSITIONS.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="modal-foot cae-modal-foot">
              <button className="btn-ghost" onClick={() => setPositionOpen(false)}>
                取消
              </button>
              <button
                className="btn-primary"
                onClick={async () => {
                  const now = new Date().toISOString();
                  let failed = '';
                  for (const u of users) {
                    const position = positionDraft[u.username] ?? defaultPosition(u.role);
                    const res = await api.caeWork.saveMember({
                      member: {
                        username: u.username,
                        displayName: u.displayName || u.username,
                        position,
                        updatedAt: now,
                      },
                    });
                    if (!res.ok) failed = res.message ?? '保存失败';
                  }
                  if (failed) {
                    setError(failed);
                    return;
                  }
                  const list = await api.caeWork.members();
                  if (list.ok) setMembers(list.members);
                  setPositionOpen(false);
                  setMsg('岗位设置已保存');
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
      {createOpen && (
        // 内容较多时禁止点击遮罩关闭，避免误触丢失未提交的任务需求
        <div className="modal-overlay">
          <div className="modal cae-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head cae-modal-head">
              <h3>新建 CAE 任务需求</h3>
              <button className="btn-link" onClick={() => setCreateOpen(false)}>
                关闭
              </button>
            </div>
            <div className="modal-body cae-modal-body">
              <div className="cae-form-grid">
                <label className="field">
                  <span>申请人</span>
                  <input value={user.displayName || user.username} readOnly />
                </label>
                <label className="field">
                  <span>客户</span>
                  <input
                    value={form.customer}
                    onChange={(e) => setForm({ ...form, customer: e.target.value })}
                    placeholder="如：长安"
                  />
                </label>
                <label className="field">
                  <span>项目代号</span>
                  <input
                    value={form.projectCode}
                    onChange={(e) => setForm({ ...form, projectCode: e.target.value })}
                    placeholder="如：CS75-2025"
                  />
                </label>
                <label className="field">
                  <span>产品名称 *</span>
                  <input
                    value={form.productName}
                    onChange={(e) => setForm({ ...form, productName: e.target.value })}
                    placeholder="如：空滤壳体"
                  />
                </label>
                <label className="field">
                  <span>任务节点（年-月-日）</span>
                  <input
                    type="date"
                    value={form.taskNode}
                    onChange={(e) => setForm({ ...form, taskNode: e.target.value })}
                  />
                </label>
              </div>

              <AnalysisItemsEditor items={conditions} onChange={setConditions} />

              <label className="field">
                <span>模型提交（上传到公共盘）</span>
                <div className="cae-inline">
                  <input
                    value={form.modelPath}
                    onChange={(e) => setForm({ ...form, modelPath: e.target.value })}
                    placeholder="上传后自动填入公共盘路径，也可直接粘贴"
                  />
                  <input
                    type="file"
                    onChange={async (e) => {
                      const f = e.target.files && e.target.files[0];
                      if (!f) return;
                      const res = await uploadModelToShared(f, nextCode(tasks));
                      const saved = res.path;
                      if (res.ok && saved) setForm((prev) => ({ ...prev, modelPath: saved }));
                      else setError(res.message || '模型上传失败');
                    }}
                  />
                </div>
                <div className="cae-wl-hint">
                  模型统一保存到公共盘：{'\\\\10.1.1.245\\Product Database\\CAE Work Management\\Models'}
                </div>
              </label>

              <details className="cae-demand-extra">
                <summary>执行与验收信息（优先级 / 任务性质 / 项目等级 / 验收标准，选填）</summary>
                <div className="cae-form-grid">
                <label className="field">
                  <span>优先级</span>
                  <select
                    value={form.priority}
                    onChange={(e) =>
                      setForm({ ...form, priority: e.target.value as CaeTask['priority'] })
                    }
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>任务性质</span>
                  <select
                    value={form.nature}
                    onChange={(e) => setForm({ ...form, nature: e.target.value as CaeNature })}
                  >
                    {NATURES.map((n) => (
                      <option key={n} value={n}>
                        {NATURE_LABEL[n]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>项目等级</span>
                  <select
                    value={form.grade}
                    onChange={(e) => setForm({ ...form, grade: e.target.value as CaeGrade })}
                  >
                    {(Object.keys(GRADE_LABEL) as CaeGrade[]).map((g) => (
                      <option key={g} value={g}>
                        {GRADE_LABEL[g]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>要求完成日期</span>
                  <input
                    type="date"
                    value={form.dueDate}
                    onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                  />
                </label>
                {!IS_STANDARD && (
                  <label className="field">
                    <span>负责人（可选，直接派工）</span>
                    <select
                      value={form.assigneeId}
                      onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
                      disabled={!isCaeLeader(user)}
                    >
                      <option value="">（暂不派工）</option>
                      {assigneeOptions(users).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <label className="field">
                <span>验收标准</span>
                <textarea
                  rows={2}
                  value={form.acceptanceCriteria}
                  onChange={(e) => setForm({ ...form, acceptanceCriteria: e.target.value })}
                  placeholder="如：最大应力 ≤ 材料屈服强度 80%，一阶模态 ≥ 120Hz"
                />
              </label>

              </details>
            </div>
            <div className="modal-foot cae-modal-foot">
              <button className="btn-ghost" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button
                className="btn-primary"
                onClick={() => void doCreate()}
                disabled={!form.productName.trim() || !analysisItemsComplete}
              >
                提交任务需求
              </button>
            </div>
          </div>
        </div>
      )}

      {selected && (
        <TaskDetail
          key={selected.id}
          task={selected}
          tasks={tasks}
          user={user}
          users={users}
          canRefine={mode === 'assign' && isCaeLeader(user) && selected.status === 'pending_assign'}
          demandView={mode === 'demand'}
          onClose={() => setSelectedId(null)}
          apply={(fn) => apply(selected, fn)}
          setError={setError}
        />
      )}
    </div>
  );
}

/** 指标卡：数值 + 分子/分母（或样本）说明，数据不足显示“暂不统计” */
function KpiCard({
  label,
  rate,
  value,
  sub,
}: {
  label: string;
  rate?: Rate;
  value?: string;
  sub?: string;
}) {
  const text = rate
    ? rate.value === null
      ? '暂不统计'
      : `${(rate.value * 100).toFixed(1)}%`
    : value ?? '—';
  const hint = rate
    ? rate.value === null
      ? '数据不足'
      : `${rate.num}/${rate.den}${rate.pending ? ` · 未结 ${rate.pending}` : ''}`
    : sub || '';
  return (
    <div className="cae-kpi">
      <span className="cae-kpi-label">{label}</span>
      <b className="cae-kpi-value">{text}</b>
      <span className="cae-kpi-sub">{hint}</span>
    </div>
  );
}

interface DetailProps {
  task: CaeTask;
  tasks: CaeTask[];
  user: CtrUser;
  users: CtrUser[];
  /** 仅任务分配子模块中的室主任可在待派工阶段细化 */
  canRefine: boolean;
  /** 任务需求：只读需求信息 + 七环节进度 */
  demandView: boolean;
  onClose: () => void;
  apply: (fn: (t: CaeTask) => CaeTask) => Promise<boolean>;
  setError: (text: string) => void;
}

/** 任务单详情：工况、报告、审核、验收、动作与审计时间线 */
function TaskDetail({ task, tasks, user, users, canRefine, demandView, onClose, apply, setError }: DetailProps) {
  const [opinion, setOpinion] = useState('');
  const [score, setScore] = useState(4);
  const [acceptOpinion, setAcceptOpinion] = useState('');
  const [assigneeId, setAssigneeId] = useState(task.assigneeId || '');
  const [cancelReason, setCancelReason] = useState('');
  const [confirmNote, setConfirmNote] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  // 审核记录：优先展示本轮签署；返工后本轮 reviews 清空，则回退到历史签署便于追溯退回原因
  const reviewRecords = task.reviews.length > 0 ? task.reviews : task.reviewHistory ?? [];
  // 需求细化仅 canRefine 时展示；负责人看到的始终是只读详情
  const [refine, setRefine] = useState({
    customer: task.customer ?? '',
    projectCode: task.projectCode ?? '',
    productName: task.productName ?? '',
    taskNode: task.taskNode ?? '',
    modelPath: task.modelPath ?? '',
    conditions: task.conditions.map((c) => ({ ...c })),
    dueDate: task.dueDate,
    acceptanceCriteria: task.acceptanceCriteria,
    priority: task.priority ?? 'P2',
    nature: (task.nature ?? 'production') as CaeNature,
    grade: (task.grade ?? 'B') as CaeGrade,
  });
  const [report, setReport] = useState({
    number: task.report?.number ?? '',
    version: task.report?.version ?? 'V1.0',
    conclusion: task.report?.conclusion ?? '',
    attachmentPath: task.report?.attachmentPath ?? '',
  });
  // 审核检查清单（附表 9/10），节点切换后重置
  const [checklist, setChecklist] = useState<CaeCheckItem[]>(() => {
    const node = nextReviewNode(task);
    return node ? blankChecklist(checklistTemplates(node)) : [];
  });
  const [errorClass, setErrorClass] = useState<CaeErrorClass | ''>('');
  // 提交前自检（附表 11），默认未确认
  const [selfCheck, setSelfCheck] = useState<CaeCheckItem[]>(() =>
    blankChecklist(SUBMIT_CHECKLIST).map((i) => ({ ...i, result: 'fail' as const })),
  );

  useEffect(() => {
    const node = nextReviewNode(task);
    setChecklist(node ? blankChecklist(checklistTemplates(node)) : []);
    setErrorClass('');
  }, [task]);

  const pendingNode = nextReviewNode(task);
  const progress = reviewProgress(task);
  const workload = taskWorkload(task);
  const progressSteps = buildTaskProgress(task);
  const refineItemsComplete =
    refine.conditions.length > 0 &&
    refine.conditions.every((c) => c.name.trim() && !!c.material?.trim() && !!(c.target || c.standard)?.trim());
  const lastRejection = task.status === 'pending_assign'
    ? task.auditLog.slice().reverse().find((entry) => entry.action === '拒绝接受任务')
    : undefined;

  const doReview = async (decision: CaeReviewDecision) => {
    if (!pendingNode) return;
    const now = new Date().toISOString();
    const ok = await apply((t) =>
      reviewTask(t, pendingNode, decision, opinion, user, now, {
        checklist,
        errorClass: errorClass || undefined,
      }),
    );
    if (ok) setOpinion('');
  };

  const doSubmit = async () => {
    const ok = await apply((t) => submitReport(t, report, user, new Date().toISOString(), selfCheck));
    if (ok) {
      setSelfCheck(blankChecklist(SUBMIT_CHECKLIST).map((i) => ({ ...i, result: 'fail' as const })));
    }
  };

  const doAccept = async (decision: CaeAcceptance['decision']) => {
    const now = new Date().toISOString();
    const ok = await apply((t) =>
      acceptResult(t, { decision, score, opinion: acceptOpinion }, user, now),
    );
    if (ok) setAcceptOpinion('');
  };

  const doDownloadReport = async () => {
    const attachmentPath = task.report?.attachmentPath ?? '';
    if (!attachmentPath) {
      setError('报告原件路径未填写，暂不能下载');
      return;
    }
    const defaultName = attachmentPath.split(/[\\/]/).pop() || `${task.code}.pdf`;
    const res = await api.file.copyOut({ srcPath: attachmentPath, defaultName });
    if (!res.ok) {
      if (!res.canceled) setError(res.message ?? '报告下载失败');
      return;
    }
    await apply((t) => markReportDownloaded(t, user, new Date().toISOString()));
  };

  const doRefine = async () => {
    await apply((t) => refineDemand(t, refine, user, new Date().toISOString(), tasks));
  };

  const doReject = async () => {
    if (!rejectReason.trim()) {
      setError('拒绝接受任务时必须填写拒绝理由');
      return;
    }
    const ok = await apply((t) => rejectAssignment(t, user, rejectReason, new Date().toISOString()));
    if (ok) {
      setRejectOpen(false);
      setRejectReason('');
    }
  };

  const patchRefine = (patch: Partial<typeof refine>) => setRefine({ ...refine, ...patch });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal cae-modal cae-detail" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head cae-modal-head">
          <div>
            <h3>
              {task.code} · {task.title}
            </h3>
            <div className="cae-detail-sub">
              <span className={`cae-status ${STATUS_TONE[task.status]}`}>{STATUS_LABEL[task.status]}</span>
              {!demandView && (
                <span className="cae-detail-meta">
                  审核进度 {progress.done}/{progress.total}
                  {pendingNode ? ` · 待${REVIEW_NODE_LABEL[pendingNode]}` : ''}
                </span>
              )}
            </div>
          </div>
          <button className="btn-link" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="modal-body cae-modal-body">
          <div className="cae-kv-grid">
            <div className="cae-kv"><span>申请人</span><b>{task.createdByName}</b></div>
            <div className="cae-kv"><span>客户</span><b>{task.customer || '—'}</b></div>
            <div className="cae-kv"><span>项目代号</span><b>{task.projectCode || '—'}</b></div>
            <div className="cae-kv"><span>产品名称</span><b>{task.productName || task.title}</b></div>
            <div className="cae-kv"><span>分析类型</span><b>{task.analysisType}</b></div>
            <div className="cae-kv"><span>任务节点</span><b>{task.taskNode || '—'}</b></div>
            <div className="cae-kv"><span>关联项目</span><b>{task.projectName || '—'}</b></div>
            <div className="cae-kv"><span>优先级</span><b>{task.priority}</b></div>
            <div className="cae-kv"><span>任务性质</span><b>{NATURE_LABEL[task.nature ?? 'production']}</b></div>
            <div className="cae-kv"><span>项目等级</span><b>{GRADE_LABEL[task.grade ?? 'B']}</b></div>
            <div className="cae-kv"><span>要求完成日期</span><b>{task.dueDate || '—'}</b></div>
            {task.modelPath && (
              <div className="cae-kv cae-kv-wide">
                <span>模型提交</span>
                <b className="cae-path">{task.modelPath}</b>
              </div>
            )}
            <div className="cae-kv"><span>负责人</span><b>{task.assigneeName || '待派工'}</b></div>
            <div className="cae-kv"><span>输入条件</span><b>{task.inputConfirmed ? '已确认' : '未确认'}</b></div>
            <div className="cae-kv"><span>创建时间</span><b>{task.createdAt.slice(0, 16).replace('T', ' ')}</b></div>
          </div>

          {demandView && (
            <section className="cae-section cae-progress-section">
              <h4>任务进度</h4>
              <div className="cae-progress-list">
                {progressSteps.map((step, index) => (
                  <div
                    className={`cae-progress-step ${step.tone}${step.current ? ' current' : ''}`}
                    key={step.key}
                  >
                    <span className="cae-progress-dot">{index + 1}</span>
                    <div className="cae-progress-info">
                      <div className="cae-progress-title">
                        <b>{step.label}</b>
                        <span className={`cae-progress-status ${step.tone}`}>{step.statusText}</span>
                      </div>
                      <span>责任人：{step.owner}</span>
                      {step.done && step.completedAt && (
                        <span>完成时间：{step.completedAt.slice(0, 16).replace('T', ' ')}</span>
                      )}
                      {step.key === 'download' &&
                        ['pending_acceptance', 'archived'].includes(task.status) &&
                        task.createdById === user.id &&
                        (task.report?.attachmentPath ? (
                          <button className="btn-primary sm cae-progress-action" onClick={() => void doDownloadReport()}>
                            {step.done ? '再次下载报告' : '下载报告'}
                          </button>
                        ) : (
                          <span className="cae-progress-warning">报告原件路径未登记，暂不能下载</span>
                        ))}
                      {step.key === 'accept' && canAcceptResult(task, user) && (
                        <div className="cae-progress-accept">
                          <label className="field">
                            <span>验收评分</span>
                            <select value={score} onChange={(e) => setScore(Number(e.target.value))}>
                              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} 分</option>)}
                            </select>
                          </label>
                          <label className="field">
                            <span>验收意见</span>
                            <textarea
                              rows={2}
                              value={acceptOpinion}
                              onChange={(e) => setAcceptOpinion(e.target.value)}
                              placeholder="验收不通过时必须填写意见"
                            />
                          </label>
                          <div className="cae-inline">
                            <button className="btn-primary sm" onClick={() => void doAccept('pass')}>验收通过</button>
                            <button className="btn-ghost sm" onClick={() => void doAccept('reject')}>验收不通过</button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <p className="settings-hint">黑色：未完成；绿色：已完成；红色：超期。超期依据任务的要求完成日期判断。</p>
            </section>
          )}

          {!demandView && (
            <>
          {lastRejection && (
            <div className="login-error">
              负责人拒绝接受：{lastRejection.byName}：{lastRejection.note}
              （{lastRejection.at.slice(0, 16).replace('T', ' ')}）
            </div>
          )}

          {canRefine && (
            <section className="cae-section">
              <h4>需求修改与细化（仅室主任）</h4>
              <p className="settings-hint">待派工阶段可修改主分析项；派工后由负责人按本需求执行，负责人不能修改。</p>
              <div className="cae-form-grid">
                <label className="field">
                  <span>客户</span>
                  <input value={refine.customer} onChange={(e) => patchRefine({ customer: e.target.value })} />
                </label>
                <label className="field">
                  <span>项目代号</span>
                  <input value={refine.projectCode} onChange={(e) => patchRefine({ projectCode: e.target.value })} />
                </label>
                <label className="field">
                  <span>产品名称 *</span>
                  <input value={refine.productName} onChange={(e) => patchRefine({ productName: e.target.value })} />
                </label>
                <label className="field">
                  <span>任务节点（年-月-日）</span>
                  <input
                    type="date"
                    value={/^\d{4}-\d{2}-\d{2}$/.test(refine.taskNode) ? refine.taskNode : ''}
                    onChange={(e) => patchRefine({ taskNode: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>要求完成日期</span>
                  <input
                    type="date"
                    value={refine.dueDate}
                    onChange={(e) => patchRefine({ dueDate: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>优先级</span>
                  <select
                    value={refine.priority}
                    onChange={(e) => patchRefine({ priority: e.target.value as CaeTask['priority'] })}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>任务性质</span>
                  <select
                    value={refine.nature}
                    onChange={(e) => patchRefine({ nature: e.target.value as CaeNature })}
                  >
                    {NATURES.map((n) => (
                      <option key={n} value={n}>
                        {NATURE_LABEL[n]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>项目等级</span>
                  <select
                    value={refine.grade}
                    onChange={(e) => patchRefine({ grade: e.target.value as CaeGrade })}
                  >
                    {(Object.keys(GRADE_LABEL) as CaeGrade[]).map((g) => (
                      <option key={g} value={g}>
                        {GRADE_LABEL[g]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <AnalysisItemsEditor
                items={refine.conditions}
                onChange={(conditions) => patchRefine({ conditions })}
              />
              <label className="field">
                <span>模型提交</span>
                <div className="cae-inline">
                  <input value={refine.modelPath} onChange={(e) => patchRefine({ modelPath: e.target.value })} />
                  <input
                    type="file"
                    onChange={async (e) => {
                      const f = e.target.files && e.target.files[0];
                      if (!f) return;
                      const res = await uploadModelToShared(f, task.code);
                      const saved = res.path;
                      if (res.ok && saved) patchRefine({ modelPath: saved });
                      else setError(res.message || '模型上传失败');
                    }}
                  />
                </div>
              </label>
              <label className="field">
                <span>验收标准</span>
                <textarea
                  rows={2}
                  value={refine.acceptanceCriteria}
                  onChange={(e) => patchRefine({ acceptanceCriteria: e.target.value })}
                />
              </label>
              <div className="cae-inline cae-actions">
                <button
                  className="btn-primary sm"
                  disabled={!refine.productName.trim() || !refineItemsComplete}
                  onClick={() => void doRefine()}
                >
                  保存需求细化
                </button>
              </div>
            </section>
          )}

          <section className="cae-section">
            <h4>工况清单</h4>
            {task.conditions.length === 0 ? (
              <p className="settings-hint">暂无工况</p>
            ) : (
              <div className="table-scroll">
                <table className="cae-table">
                  <thead>
                    <tr>
                      <th>工况</th>
                      <th>分析类型</th>
                      <th>材料</th>
                      <th>目标/判据</th>
                      <th>新工况</th>
                      <th>贡献比例</th>
                    </tr>
                  </thead>
                  <tbody>
                    {task.conditions.map((c) => (
                      <tr key={c.id}>
                        <td>{c.name}</td>
                        <td>{c.type}</td>
                        <td>{c.material || '—'}</td>
                        <td>{c.target || c.standard || '—'}</td>
                        <td>{NOVELTY_LABEL[c.novelty ?? 'variant']}</td>
                        <td>{c.share ?? 100}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {task.acceptanceCriteria && (
              <p className="cae-criteria">验收标准：{task.acceptanceCriteria}</p>
            )}
            {canConfirmInput(task, user) && (
              <div className="cae-inline">
                <input
                  value={confirmNote}
                  onChange={(e) => setConfirmNote(e.target.value)}
                  placeholder="输入确认说明（选填）"
                />
                <button
                  className="btn-primary sm"
                  onClick={() => void apply((t) => confirmInput(t, user, confirmNote, new Date().toISOString()))}
                >
                  确认输入条件
                </button>
              </div>
            )}
          </section>

          <section className="cae-section">
            <h4>工作量折算</h4>
            {workload.rows.length === 0 ? (
              <p className="settings-hint">暂无可折算工况</p>
            ) : (
              <div className="table-scroll">
                <table className="cae-table">
                  <thead>
                    <tr>
                      <th>工况</th>
                      <th>分析类型系数</th>
                      <th>项目等级系数</th>
                      <th>新工况系数</th>
                      <th>贡献比例</th>
                      <th>加权量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workload.rows.map((r) => (
                      <tr key={r.id}>
                        <td>{r.name || '—'}</td>
                        <td>{r.typeCoef.toFixed(1)}</td>
                        <td>{r.gradeCoef.toFixed(1)}</td>
                        <td>{r.noveltyCoef.toFixed(1)}</td>
                        <td>{r.share}%</td>
                        <td>{r.weight.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="cae-criteria">
              本任务加权量合计 <b>{workload.total.toFixed(2)}</b>，计入「{NATURE_LABEL[task.nature ?? 'production']}」。
              口径：基础分 1 × 分析类型 × 项目等级 × 新工况 × 贡献比例（第 39 条、附表 4）。
            </p>
          </section>

          <section className="cae-section">
            <h4>分析报告</h4>
            {task.report ? (
              <div className="cae-kv-grid">
                <div className="cae-kv"><span>版本</span><b>{task.report.version}</b></div>
                <div className="cae-kv"><span>提交时间</span><b>{task.report.submittedAt.slice(0, 16).replace('T', ' ')}</b></div>
                <div className="cae-kv"><span>原件路径</span><b className="cae-path">{task.report.attachmentPath || '—'}</b></div>
                {task.report.conclusion && (
                  <div className="cae-kv cae-kv-wide"><span>结论摘要</span><b>{task.report.conclusion}</b></div>
                )}
                {task.report.selfCheck && (
                  <div className="cae-kv">
                    <span>提交自检</span>
                    <b>
                      {task.report.selfCheck.filter((i) => i.result === 'pass').length}/
                      {task.report.selfCheck.length} 项确认
                    </b>
                  </div>
                )}
              </div>
            ) : (
              <p className="settings-hint">尚未提交分析报告</p>
            )}
            {isAssignee(task, user) &&
              (task.status === 'in_progress' || task.status === 'rework') &&
              !task.inputConfirmed && (
                <p className="settings-hint">
                  请先在「工况清单」中确认输入条件，确认后即可在此提交分析报告。
                </p>
              )}
            {canSubmitReport(task, user) && (
              <div className="cae-report-form">
                <div className="cae-form-grid">
                  <label className="field">
                    <span>版本</span>
                    <input value={report.version} onChange={(e) => setReport({ ...report, version: e.target.value })} />
                  </label>
                </div>
                <label className="field">
                  <span>结论摘要</span>
                  <textarea
                    rows={2}
                    value={report.conclusion}
                    onChange={(e) => setReport({ ...report, conclusion: e.target.value })}
                  />
                </label>
                <div className="cae-subhead">
                  <span>提交前自检（附表 11，全部确认后方可提交）</span>
                  <button
                    className="btn-ghost sm"
                    onClick={() => setSelfCheck(selfCheck.map((i) => ({ ...i, result: 'pass' as const })))}
                  >
                    全部确认
                  </button>
                </div>
                <ul className="cae-check-list">
                  {SUBMIT_CHECKLIST.map((tpl) => {
                    const item = selfCheck.find((i) => i.id === tpl.id);
                    return (
                      <li key={tpl.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={item?.result === 'pass'}
                            onChange={(e) =>
                              setSelfCheck(
                                selfCheck.map((i) =>
                                  i.id === tpl.id
                                    ? { ...i, result: e.target.checked ? 'pass' : 'fail' }
                                    : i,
                                ),
                              )
                            }
                          />
                          {tpl.label}
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <div className="cae-inline">
                  <input
                    value={report.attachmentPath}
                    onChange={(e) => setReport({ ...report, attachmentPath: e.target.value })}
                    placeholder="报告原件路径（可直接粘贴或选择文件）"
                  />
                  <input
                    type="file"
                    onChange={(e) => {
                      const f = e.target.files && e.target.files[0];
                      if (f) setReport({ ...report, attachmentPath: api.file.getPath(f) || f.name });
                    }}
                  />
                  <button className="btn-primary sm" onClick={() => void doSubmit()}>
                    {task.status === 'rework' ? '重新提交报告' : '提交报告'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {(reviewRecords.length > 0 || canReview(task, user)) && (
          <section className="cae-section">
            <h4>审核记录</h4>
            {reviewRecords.length === 0 ? (
              <p className="settings-hint">暂无审核签署记录</p>
            ) : (
              <ul className="cae-review-list">
                {reviewRecords.map((r) => (
                  <li key={`${r.node}-${r.at}`}>
                    <span className="cae-review-node">{REVIEW_NODE_LABEL[r.node]}</span>
                    <span className={`cae-decision ${r.decision}`}>{REVIEW_DECISION_LABEL[r.decision]}</span>
                    <span className="cae-review-by">{r.reviewerName}</span>
                    <span className="cae-review-at">{r.at.slice(0, 16).replace('T', ' ')}</span>
                    {r.errorClass && (
                      <span className="cae-review-tag">错误分级：{ERROR_CLASS_LABEL[r.errorClass]}</span>
                    )}
                    {r.opinion && <div className="cae-review-opinion">{r.opinion}</div>}
                    {r.checklist && r.checklist.some((i) => i.result === 'fail') && (
                      <div className="cae-review-opinion">
                        不符合项：{r.checklist.filter((i) => i.result === 'fail').map((i) => i.label).join('；')}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canReview(task, user) && pendingNode && (
              <div className="cae-review-form">
                {checklist.length > 0 && (
                  <>
                    <div className="cae-subhead">
                      <span>
                        {REVIEW_NODE_LABEL[pendingNode]}检查清单（附表 {pendingNode === 'technical' ? 9 : 10}）
                      </span>
                    </div>
                    <ul className="cae-check-list">
                      {checklist.map((item) => {
                        const tpl = checklistTemplates(pendingNode).find((x) => x.id === item.id);
                        return (
                          <li key={item.id}>
                            <span>{item.label}</span>
                            <select
                              value={item.result}
                              onChange={(e) =>
                                setChecklist(
                                  checklist.map((x) =>
                                    x.id === item.id
                                      ? { ...x, result: e.target.value as CaeCheckResult }
                                      : x,
                                  ),
                                )
                              }
                            >
                              <option value="pass">符合</option>
                              <option value="fail">不符合</option>
                              {tpl?.allowNa && <option value="na">不适用</option>}
                            </select>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
                <label className="field">
                  <span>{REVIEW_NODE_LABEL[pendingNode]}意见</span>
                  <textarea
                    rows={2}
                    value={opinion}
                    onChange={(e) => setOpinion(e.target.value)}
                    placeholder="退回时必须填写意见"
                  />
                </label>
                <label className="field">
                  <span>退回错误分级（退回必选，附表 5）</span>
                  <select
                    value={errorClass}
                    onChange={(e) => setErrorClass(e.target.value as CaeErrorClass | '')}
                  >
                    <option value="">（通过时不填）</option>
                    {(Object.keys(ERROR_CLASS_LABEL) as CaeErrorClass[]).map((k) => (
                      <option key={k} value={k}>
                        {ERROR_CLASS_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="cae-inline">
                  <button className="btn-primary sm" onClick={() => void doReview('pass')}>
                    通过
                  </button>
                  <button className="btn-secondary sm" onClick={() => void doReview('conditional')}>
                    有条件通过
                  </button>
                  <button className="btn-ghost sm" onClick={() => void doReview('reject')}>
                    退回返工
                  </button>
                </div>
              </div>
            )}
          </section>
          )}

          {(task.acceptance || canAcceptResult(task, user)) && (
          <section className="cae-section">
            <h4>需求方验收</h4>
            {task.acceptance ? (
              <div className="cae-kv-grid">
                <div className="cae-kv">
                  <span>验收结论</span>
                  <b>{task.acceptance.decision === 'pass' ? '通过（已归档）' : '不通过（返工）'}</b>
                </div>
                <div className="cae-kv"><span>评分</span><b>{task.acceptance.score} / 5</b></div>
                <div className="cae-kv"><span>验收人</span><b>{task.acceptance.byName}</b></div>
                <div className="cae-kv"><span>验收时间</span><b>{task.acceptance.at.slice(0, 16).replace('T', ' ')}</b></div>
                {task.acceptance.opinion && (
                  <div className="cae-kv cae-kv-wide"><span>验收意见</span><b>{task.acceptance.opinion}</b></div>
                )}
              </div>
            ) : canAcceptResult(task, user) ? (
              <div className="cae-accept-form">
                <label className="field">
                  <span>评分</span>
                  <select value={score} onChange={(e) => setScore(Number(e.target.value))}>
                    {[5, 4, 3, 2, 1].map((n) => (
                      <option key={n} value={n}>
                        {n} 分
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>验收意见</span>
                  <textarea
                    rows={2}
                    value={acceptOpinion}
                    onChange={(e) => setAcceptOpinion(e.target.value)}
                    placeholder="不通过时必须填写意见"
                  />
                </label>
                <div className="cae-inline">
                  <button className="btn-primary sm" onClick={() => void doAccept('pass')}>
                    验收通过并归档
                  </button>
                  <button className="btn-ghost sm" onClick={() => void doAccept('reject')}>
                    验收不通过
                  </button>
                </div>
              </div>
            ) : (
              <p className="settings-hint">三节点审核完成后由需求方验收</p>
            )}
          </section>
          )}

          <section className="cae-section">
            <h4>任务动作</h4>
            <div className="cae-inline cae-actions">
              {!IS_STANDARD && canAssign(task, user) && (
                <>
                  <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                    <option value="">选择负责人</option>
                    {assigneeOptions(users).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn-primary sm"
                    disabled={!assigneeId}
                    onClick={() => {
                      const target = assigneeOptions(users).find((o) => o.value === assigneeId);
                      if (!target) return;
                      setError('');
                      void apply((t) =>
                        assignTask(
                          t,
                          { id: target.value, name: target.name, username: target.username },
                          user,
                          new Date().toISOString(),
                        ),
                      );
                    }}
                  >
                    派工
                  </button>
                </>
              )}
              {canAcceptAssignment(task, user) && (
                <>
                  <button
                    className="btn-primary sm"
                    onClick={() => void apply((t) => acceptAssignment(t, user, new Date().toISOString()))}
                  >
                    确认接受任务
                  </button>
                  <button className="btn-ghost sm" onClick={() => setRejectOpen(true)}>
                    拒绝接受任务
                  </button>
                </>
              )}
              {canCancel(task, user) && (
                <>
                  <input
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="取消原因（选填）"
                  />
                  <button
                    className="btn-ghost sm"
                    onClick={() => void apply((t) => cancelTask(t, user, cancelReason, new Date().toISOString()))}
                  >
                    取消任务
                  </button>
                </>
              )}
            </div>
            {(() => {
              const hasAction =
                canAcceptAssignment(task, user) ||
                canCancel(task, user) ||
                (!IS_STANDARD && canAssign(task, user));
              return hasAction ? null : (
                <p className="settings-hint">
                  当前无可执行的任务动作：待派工时由 CAE室主任 派工，待接单时由任务负责人接受或拒绝。
                </p>
              );
            })()}
            {canAcceptAssignment(task, user) && rejectOpen && (
              <div className="cae-reject-form">
                <label className="field">
                  <span>拒绝理由 *</span>
                  <textarea
                    rows={3}
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="请说明无法承担的原因，如输入缺失、工期冲突或能力不匹配"
                  />
                </label>
                <div className="cae-inline">
                  <button className="btn-primary sm" onClick={() => void doReject()}>
                    确认拒绝并退回室主任
                  </button>
                  <button className="btn-ghost sm" onClick={() => setRejectOpen(false)}>
                    取消
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="cae-section">
            <h4>审计留痕</h4>
            <ul className="cae-audit">
              {task.auditLog
                .slice()
                .reverse()
                .map((a, i) => (
                  <li key={`${a.at}-${i}`}>
                    <span className="cae-audit-at">{a.at.slice(0, 16).replace('T', ' ')}</span>
                    <span className="cae-audit-by">{a.byName}</span>
                    <span className="cae-audit-action">{a.action}</span>
                    {a.note && <span className="cae-audit-note">{a.note}</span>}
                  </li>
                ))}
            </ul>
          </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
