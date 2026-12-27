/**
 * CAE 指标看板与月报（纯函数）
 *
 * 口径来源：《CAE 科室任务与报告管理办法》V1.4
 *   第三十八条统计单元（工况）、第四十四条质量与进度指标、第四十五条价值指标、
 *   第四十八条可见范围、附表 7 统计指标字典、附表 8 角色权限矩阵。
 *
 * 数据来源为任务单的审核 / 验收记录与审计留痕：
 *   返工重提后 reviews 会被清空，因此“首轮是否通过”“是否发生过退回”“是否自审”
 *   一律回看 auditLog，保证口径不随重提失真。
 * 数据不足的指标返回 value = null（界面显示“暂不统计”），不估算、不编造。
 */
import type { CaeErrorClass, CaeReview, CaeReviewNode, CaeTask } from './types';
import { ERROR_CLASS_WEIGHT, nextReviewNode } from './workflow';
import { monthOf, summarizeMonth, taskWorkload } from './workload';

const DAY_MS = 86400000;

/** 审计动作：每次提交 / 重提都会写入一条 */
export const SUBMIT_ACTION = '提交报告';
/** 审计动作：批准通过（三节点审核完成，转需求方验收） */
export const APPROVE_ACTION = '批准通过';
/** 需求方验收时限（第二十六条：3 个工作日） */
export const ACCEPT_LIMIT_WORKDAYS = 3;

const REVIEW_NODES: CaeReviewNode[] = ['technical', 'standard', 'approval'];

const REVIEW_ACTION_NODE: Record<string, CaeReviewNode> = {
  技术审核通过: 'technical',
  技术审核退回: 'technical',
  标准化审核通过: 'standard',
  标准化审核退回: 'standard',
  批准通过: 'approval',
  批准退回: 'approval',
};

/** 复杂报告类型（第三十三条：单节点 2 个工作日）；疲劳/耐久未列明，按复杂从宽判定 */
const COMPLEX_TYPES = ['碰撞/安全', 'CFD/热管理', 'NVH', '多学科/轻量化', '疲劳/耐久'];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** 自然日差（天，1 位小数），用于平均审核时长 */
export function daysBetween(fromISO: string, toISO: string): number {
  const delta = Date.parse(toISO) - Date.parse(fromISO);
  return delta > 0 ? round1(delta / DAY_MS) : 0;
}

/** ISO 时间取 UTC 日序号，避免时区造成跨日偏差 */
function dayNumber(iso: string): number {
  return Math.floor(Date.parse(iso.slice(0, 10)) / DAY_MS);
}

/** 工作日差：忽略周六周日；同日为 0，跨一个工作日为 1（第三十三条时限口径） */
export function workdayDiff(fromISO: string, toISO: string): number {
  const from = dayNumber(fromISO);
  const to = dayNumber(toISO);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  let n = 0;
  for (let d = from; d < to; d += 1) {
    const weekDay = new Date(d * DAY_MS).getUTCDay();
    if (weekDay !== 0 && weekDay !== 6) n += 1;
  }
  return n;
}

/** 单节点审核时限（工作日）：关键件/安全件、复杂报告 2 个工作日，其余 1 个工作日 */
export function reviewLimitWorkdays(task: CaeTask): number {
  if (task.grade === 'A' || task.priority === 'P0') return 2;
  return COMPLEX_TYPES.includes(task.analysisType) ? 2 : 1;
}

/* ==================== 审计留痕解析 ==================== */

/** 首次提交报告时间（重提不覆盖） */
export function firstSubmitAt(task: CaeTask): string | null {
  const hit = task.auditLog.find((a) => a.action === SUBMIT_ACTION);
  return hit ? hit.at : null;
}

function lastSubmitIndex(task: CaeTask): number {
  for (let i = task.auditLog.length - 1; i >= 0; i -= 1) {
    if (task.auditLog[i].action === SUBMIT_ACTION) return i;
  }
  return -1;
}

/** 最近一轮的审核签署（节点、签署人、时间） */
export function latestSignatures(
  task: CaeTask,
): { node: CaeReviewNode; byId: string; at: string }[] {
  const start = lastSubmitIndex(task);
  if (start < 0) return [];
  const out: { node: CaeReviewNode; byId: string; at: string }[] = [];
  for (let i = start + 1; i < task.auditLog.length; i += 1) {
    const entry = task.auditLog[i];
    const node = REVIEW_ACTION_NODE[entry.action];
    if (node) out.push({ node, byId: entry.byId, at: entry.at });
  }
  return out;
}

/** 是否已有任一审核签署（任一轮） */
export function hasReviewSignature(task: CaeTask): boolean {
  return task.auditLog.some((a) => !!REVIEW_ACTION_NODE[a.action]);
}

/** 首轮三节点结论：pass 首轮全部通过 / return 首轮即退回 / pending 未出结论 */
export function firstRoundResult(task: CaeTask): 'pass' | 'return' | 'pending' {
  const start = task.auditLog.findIndex((a) => a.action === SUBMIT_ACTION);
  if (start < 0) return 'pending';
  const signed = new Set<CaeReviewNode>();
  for (let i = start + 1; i < task.auditLog.length; i += 1) {
    const entry = task.auditLog[i];
    if (entry.action === SUBMIT_ACTION) break;
    if (entry.action === '需求方验收通过' || entry.action === '需求方验收不通过') break;
    if (entry.action.endsWith('退回')) return 'return';
    const node = REVIEW_ACTION_NODE[entry.action];
    if (node) signed.add(node);
  }
  return REVIEW_NODES.every((n) => signed.has(n)) ? 'pass' : 'pending';
}

/** 是否发生过审核退回（任一节点、任一轮） */
export function everReturned(task: CaeTask): boolean {
  return task.auditLog.some((a) => a.action.endsWith('退回'));
}

/** 最近一次三节点审核完成（批准通过）时间 */
export function approvedAt(task: CaeTask): string | null {
  for (let i = task.auditLog.length - 1; i >= 0; i -= 1) {
    if (task.auditLog[i].action === APPROVE_ACTION) return task.auditLog[i].at;
  }
  return null;
}

/** 自审：报告提交人本人签署了审核节点（第三十一条） */
export function selfReviewed(task: CaeTask): boolean {
  if (!task.assigneeId) return false;
  return task.auditLog.some((a) => !!REVIEW_ACTION_NODE[a.action] && a.byId === task.assigneeId);
}

/** 默认验收：逾期未验收视为通过，记“默认验收”，满意度记“未评价”（第二十六条） */
export function isDefaultAcceptance(task: CaeTask): boolean {
  const a = task.acceptance;
  if (!a) return false;
  return a.score === 0 || /默认验收/.test(a.opinion || '') || /^系统|^自动/.test(a.byName || '');
}

/* ==================== 指标汇总 ==================== */

/** 比率：value 为 0–1；den 为 0 表示数据不足（暂不统计） */
export interface Rate {
  num: number;
  den: number;
  value: number | null;
  /** 尚未出结论 / 尚未到期的数量，仅作说明，不计入分母 */
  pending?: number;
}

function rateOf(num: number, den: number, pending = 0): Rate {
  return { num, den, value: den > 0 ? num / den : null, ...(pending > 0 ? { pending } : {}) };
}

export interface NodeDuration {
  node: CaeReviewNode;
  count: number;
  /** 平均审核时长（自然日） */
  avgDays: number | null;
}

export interface EngineerRow {
  personId: string;
  personName: string;
  position: string;
  taskCount: number;
  conditionCount: number;
  /** 月度加权量（第 39–43 条口径，含支持类计入与评审类） */
  workload: number;
  firstSubmissions: number;
  oncePass: Rate;
  rework: Rate;
  selfReview: Rate;
  submitOnTime: Rate;
  satisfaction: number | null;
}

export interface ProjectRow {
  /** 项目标识（projectId 或项目名），用于表格行键 */
  projectKey: string;
  projectName: string;
  taskCount: number;
  conditionCount: number;
  workload: number;
  firstSubmissions: number;
  oncePass: Rate;
  rework: Rate;
  submitOnTime: Rate;
  satisfaction: number | null;
}

export interface RequesterRow {
  personId: string;
  personName: string;
  /** 本月应验收（已到期或已验收）；未到期的暂不计入，见 pending */
  dueCount: number;
  onTimeCount: number;
  acceptanceRate: Rate;
  satisfaction: number | null;
  defaultCount: number;
}

export interface MonthMetrics {
  month: string;
  newTasks: number;
  conditionCount: number;
  firstSubmissions: number;
  archived: number;
  workloadTotal: number;
  oncePass: Rate;
  rework: Rate;
  selfReview: Rate;
  reviewTimely: Rate;
  overdueNodes: number;
  submitOnTime: Rate;
  acceptanceOnTime: Rate;
  defaultAcceptance: Rate;
  satisfaction: { avg: number | null; count: number };
  /** 问题密度 = Σ错误权重 ÷ 工况数（附表 5、附表 7） */
  problemDensity: { weight: number; conditionCount: number; value: number | null };
  severeErrors: number;
  majorErrors: number;
  nodeDurations: NodeDuration[];
  engineers: EngineerRow[];
  projects: ProjectRow[];
  requesters: RequesterRow[];
  notAvailable: { label: string; reason: string }[];
}

/** 本版数据不足、按第四十五条等口径暂不统计的指标 */
export const NOT_AVAILABLE_METRICS: { label: string; reason: string }[] = [
  { label: '会签执行率', reason: '中心级会签开关默认关闭（第三十二条），当前无会签记录' },
  { label: '需求变更率、需求方响应时长', reason: '变更单与退回补件记录未上线（第十二条、第十七条）' },
  { label: '返工工时占比', reason: '工时填报模块未上线（第十九条）' },
  { label: '科研里程碑达成率、成果转化数', reason: '科研课题登记未上线（第七章）' },
  { label: '抽检不合格率', reason: '质量抽查模块未上线（第九章）' },
  {
    label: '设计采纳率、试验对标合格率、复用后问题率、CAE 拦截问题数',
    reason: '第四十五条明确本版暂不采集',
  },
];

const UNSET_PROJECT = '（未关联项目）';

function taskProjectKey(task: CaeTask): string {
  return task.projectId || (task.projectName ? `name:${task.projectName}` : '');
}

/**
 * 按月计算指标。
 * @param tasks 全部任务单（含已取消，内部会剔除）
 * @param month 统计月份 YYYY-MM
 * @param positions 人员 id → 岗位（用于工作量折算）
 * @param now 当前时间，用于逾期判定（默认取系统时间）
 */
export function computeMonthMetrics(
  tasks: CaeTask[],
  month: string,
  positions: Record<string, string> = {},
  now: string = new Date().toISOString(),
): MonthMetrics {
  const active = tasks.filter((t) => t.status !== 'cancelled');
  const today = now.slice(0, 10);
  const inMonth = (iso?: string | null): boolean => !!iso && iso.slice(0, 7) === month;

  // 报告口径队列：本月首次提交的报告（返工重提不改变队列归属）
  const cohort = active.filter((t) => inMonth(firstSubmitAt(t)));
  // 工作量口径队列：与“工作量”页签一致（已归档按验收月、在途按更新月）
  const monthTasks = active.filter((t) => monthOf(t) === month);
  const workloadRows = summarizeMonth(tasks, month, positions);
  const workloadTotal = round2(workloadRows.reduce((sum, p) => sum + p.total, 0));
  const newTasks = active.filter((t) => inMonth(t.createdAt)).length;
  const conditionCount = monthTasks.reduce((n, t) => n + t.conditions.length, 0);
  const archived = active.filter(
    (t) => t.acceptance?.decision === 'pass' && inMonth(t.acceptance.at),
  ).length;

  // 一次通过率 / 返工率 / 自审比例（报告口径）
  const rounds = cohort.map((t) => firstRoundResult(t));
  const oncePass = rateOf(
    rounds.filter((r) => r === 'pass').length,
    cohort.length,
    rounds.filter((r) => r === 'pending').length,
  );
  const rework = rateOf(cohort.filter(everReturned).length, cohort.length);
  const selfReview = rateOf(
    cohort.filter(selfReviewed).length,
    cohort.filter(hasReviewSignature).length,
  );

  // 按期提交率（归工程师）：分母为承诺日期在本月的任务，未到期的不计入
  const dueTasks = active.filter((t) => t.dueDate && t.dueDate.slice(0, 7) === month);
  const dueOnTime = dueTasks.filter((t) => {
    const at = firstSubmitAt(t);
    return !!at && at.slice(0, 10) <= t.dueDate;
  });
  const dueOpen = dueTasks.filter((t) => !firstSubmitAt(t) && t.dueDate > today);
  const submitOnTime = rateOf(dueOnTime.length, dueTasks.length - dueOpen.length, dueOpen.length);

  // 审核及时率与平均审核时长（按节点，不合并计算）
  const durations: Record<CaeReviewNode, number[]> = { technical: [], standard: [], approval: [] };
  let nodeOnTime = 0;
  let nodeDue = 0;
  let overdueNodes = 0;
  for (const t of active) {
    if (!t.report) continue;
    const limit = reviewLimitWorkdays(t);
    let cursor = t.report.submittedAt;
    for (const r of t.reviews) {
      if (inMonth(r.at)) {
        nodeDue += 1;
        if (workdayDiff(cursor, r.at) <= limit) nodeOnTime += 1;
        durations[r.node].push(daysBetween(cursor, r.at));
      }
      cursor = r.at;
    }
    const next = nextReviewNode(t);
    if (t.status === 'in_review' && next && workdayDiff(cursor, now) > limit) {
      overdueNodes += 1;
      nodeDue += 1;
    }
  }
  const reviewTimely = rateOf(nodeOnTime, nodeDue, overdueNodes);

  // 验收及时率（归需求方）：以“批准通过”为起算点，时限 3 个工作日
  let accOnTime = 0;
  let accDue = 0;
  let accPending = 0;
  const approvals: { task: CaeTask; at: string }[] = [];
  for (const t of active) {
    const at = approvedAt(t);
    if (!at || !inMonth(at)) continue;
    approvals.push({ task: t, at });
    const acc = t.acceptance;
    if (acc && acc.decision === 'pass') {
      accDue += 1;
      if (workdayDiff(at, acc.at) <= ACCEPT_LIMIT_WORKDAYS) accOnTime += 1;
    } else if (workdayDiff(at, now) > ACCEPT_LIMIT_WORKDAYS) {
      accDue += 1;
    } else {
      accPending += 1;
    }
  }
  const acceptanceOnTime = rateOf(accOnTime, accDue, accPending);

  // 满意度与默认验收比例（默认验收记“未评价”，不进入均值）
  const accepted = active.filter((t) => t.acceptance && inMonth(t.acceptance.at));
  const scored = accepted.filter((t) => !isDefaultAcceptance(t));
  const scores = scored
    .map((t) => t.acceptance?.score ?? 0)
    .filter((s) => s >= 1 && s <= 5);
  const satisfaction = {
    avg: scores.length ? round1(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    count: scores.length,
  };
  const defaultAcceptance = rateOf(
    accepted.filter(isDefaultAcceptance).length,
    accepted.length,
  );

  // 问题密度与严重/重大错误（附表 5、第四十七条）：只统计本月已选择错误分级的退回记录
  const reviewRecords: CaeReview[] = [];
  for (const t of active) reviewRecords.push(...(t.reviewHistory ?? t.reviews));
  const monthRejects = reviewRecords.filter(
    (r) => r.decision === 'reject' && !!r.errorClass && inMonth(r.at),
  );
  const problemWeight = round2(
    monthRejects.reduce((sum, r) => sum + ERROR_CLASS_WEIGHT[r.errorClass as CaeErrorClass], 0),
  );
  const cohortConditions = cohort.reduce((n, t) => n + t.conditions.length, 0);
  const problemDensity = {
    weight: problemWeight,
    conditionCount: cohortConditions,
    value: cohortConditions > 0 ? round2(problemWeight / cohortConditions) : null,
  };
  const severeErrors = monthRejects.filter((r) => r.errorClass === 'severe').length;
  const majorErrors = monthRejects.filter((r) => r.errorClass === 'major').length;

  // —— 按工程师
  const personTasks = new Map<string, CaeTask[]>();
  const personCohort = new Map<string, CaeTask[]>();
  const personDue = new Map<string, CaeTask[]>();
  const push = (map: Map<string, CaeTask[]>, id: string, t: CaeTask) => {
    if (!id) return;
    const list = map.get(id);
    if (list) list.push(t);
    else map.set(id, [t]);
  };
  for (const t of monthTasks) push(personTasks, t.assigneeId, t);
  for (const t of cohort) push(personCohort, t.assigneeId, t);
  for (const t of dueTasks) push(personDue, t.assigneeId, t);

  const engineerIds = new Set<string>([
    ...personTasks.keys(),
    ...personCohort.keys(),
    ...personDue.keys(),
    ...workloadRows.map((p) => p.personId),
  ]);
  const engineers: EngineerRow[] = [];
  for (const id of engineerIds) {
    const wl = workloadRows.find((p) => p.personId === id);
    const list = personTasks.get(id) ?? [];
    const coh = personCohort.get(id) ?? [];
    const due = personDue.get(id) ?? [];
    const personRounds = coh.map((t) => firstRoundResult(t));
    const openDue = due.filter((t) => !firstSubmitAt(t) && t.dueDate > today);
    const doneDue = due.filter((t) => {
      const at = firstSubmitAt(t);
      return !!at && at.slice(0, 10) <= t.dueDate;
    });
    const ownScores = accepted
      .filter((t) => t.assigneeId === id && !isDefaultAcceptance(t))
      .map((t) => t.acceptance?.score ?? 0)
      .filter((s) => s >= 1 && s <= 5);
    engineers.push({
      personId: id,
      personName:
        wl?.personName || coh[0]?.assigneeName || list[0]?.assigneeName || id,
      position: wl?.position || positions[id] || '仿真工程师',
      taskCount: wl?.taskCount ?? list.length,
      conditionCount: list.reduce((n, t) => n + t.conditions.length, 0),
      workload:
        wl?.total ?? round2(list.reduce((n, t) => n + taskWorkload(t).total, 0)),
      firstSubmissions: coh.length,
      oncePass: rateOf(
        personRounds.filter((r) => r === 'pass').length,
        coh.length,
        personRounds.filter((r) => r === 'pending').length,
      ),
      rework: rateOf(coh.filter(everReturned).length, coh.length),
      selfReview: rateOf(
        coh.filter(selfReviewed).length,
        coh.filter(hasReviewSignature).length,
      ),
      submitOnTime: rateOf(doneDue.length, due.length - openDue.length, openDue.length),
      satisfaction: ownScores.length
        ? round1(ownScores.reduce((a, b) => a + b, 0) / ownScores.length)
        : null,
    });
  }
  engineers.sort((a, b) => b.workload - a.workload);

  // —— 按项目
  const projectKeys = new Set<string>();
  for (const t of [...monthTasks, ...cohort, ...dueTasks]) projectKeys.add(taskProjectKey(t));
  const projects: ProjectRow[] = [];
  for (const key of projectKeys) {
    const list = monthTasks.filter((t) => taskProjectKey(t) === key);
    const coh = cohort.filter((t) => taskProjectKey(t) === key);
    const due = dueTasks.filter((t) => taskProjectKey(t) === key);
    const projectRounds = coh.map((t) => firstRoundResult(t));
    const openDue = due.filter((t) => !firstSubmitAt(t) && t.dueDate > today);
    const doneDue = due.filter((t) => {
      const at = firstSubmitAt(t);
      return !!at && at.slice(0, 10) <= t.dueDate;
    });
    const ownScores = accepted
      .filter((t) => taskProjectKey(t) === key && !isDefaultAcceptance(t))
      .map((t) => t.acceptance?.score ?? 0)
      .filter((s) => s >= 1 && s <= 5);
    const sample = [...list, ...coh, ...due][0];
    projects.push({
      projectKey: key,
      projectName: sample?.projectName || UNSET_PROJECT,
      taskCount: list.length,
      conditionCount: list.reduce((n, t) => n + t.conditions.length, 0),
      workload: round2(list.reduce((n, t) => n + taskWorkload(t).total, 0)),
      firstSubmissions: coh.length,
      oncePass: rateOf(
        projectRounds.filter((r) => r === 'pass').length,
        coh.length,
        projectRounds.filter((r) => r === 'pending').length,
      ),
      rework: rateOf(coh.filter(everReturned).length, coh.length),
      submitOnTime: rateOf(doneDue.length, due.length - openDue.length, openDue.length),
      satisfaction: ownScores.length
        ? round1(ownScores.reduce((a, b) => a + b, 0) / ownScores.length)
        : null,
    });
  }
  projects.sort((a, b) => b.taskCount - a.taskCount);

  // —— 按需求方（验收及时率、满意度、默认验收）
  interface RequesterAcc {
    personId: string;
    personName: string;
    dueCount: number;
    onTimeCount: number;
    pending: number;
    defaultCount: number;
    scores: number[];
    acceptedCount: number;
  }
  const requesterMap = new Map<string, RequesterAcc>();
  const ensureRequester = (id: string, name: string): RequesterAcc => {
    const exist = requesterMap.get(id);
    if (exist) return exist;
    const acc: RequesterAcc = {
      personId: id,
      personName: name || id,
      dueCount: 0,
      onTimeCount: 0,
      pending: 0,
      defaultCount: 0,
      scores: [],
      acceptedCount: 0,
    };
    requesterMap.set(id, acc);
    return acc;
  };
  for (const { task, at } of approvals) {
    const acc = ensureRequester(task.createdById, task.createdByName);
    const acceptance = task.acceptance;
    if (acceptance && acceptance.decision === 'pass') {
      acc.dueCount += 1;
      if (workdayDiff(at, acceptance.at) <= ACCEPT_LIMIT_WORKDAYS) acc.onTimeCount += 1;
    } else if (workdayDiff(at, now) > ACCEPT_LIMIT_WORKDAYS) {
      acc.dueCount += 1;
    } else {
      acc.pending += 1;
    }
  }
  for (const t of accepted) {
    const acc = ensureRequester(t.createdById, t.createdByName);
    acc.acceptedCount += 1;
    if (isDefaultAcceptance(t)) acc.defaultCount += 1;
    const score = t.acceptance?.score ?? 0;
    if (!isDefaultAcceptance(t) && score >= 1 && score <= 5) acc.scores.push(score);
  }
  const requesters: RequesterRow[] = [...requesterMap.values()]
    .map((acc) => ({
      personId: acc.personId,
      personName: acc.personName,
      dueCount: acc.dueCount,
      onTimeCount: acc.onTimeCount,
      acceptanceRate: rateOf(acc.onTimeCount, acc.dueCount, acc.pending),
      satisfaction: acc.scores.length
        ? round1(acc.scores.reduce((a, b) => a + b, 0) / acc.scores.length)
        : null,
      defaultCount: acc.defaultCount,
    }))
    .sort((a, b) => b.dueCount - a.dueCount);

  return {
    month,
    newTasks,
    conditionCount,
    firstSubmissions: cohort.length,
    archived,
    workloadTotal,
    oncePass,
    rework,
    selfReview,
    reviewTimely,
    overdueNodes,
    submitOnTime,
    acceptanceOnTime,
    defaultAcceptance,
    satisfaction,
    problemDensity,
    severeErrors,
    majorErrors,
    nodeDurations: REVIEW_NODES.map((node) => {
      const list = durations[node];
      return {
        node,
        count: list.length,
        avgDays: list.length ? round1(list.reduce((a, b) => a + b, 0) / list.length) : null,
      };
    }),
    engineers,
    projects,
    requesters,
    notAvailable: NOT_AVAILABLE_METRICS,
  };
}

/* ==================== 月报（Markdown） ==================== */

const NODE_LABEL: Record<CaeReviewNode, string> = {
  technical: '技术审核',
  standard: '标准化审核',
  approval: '批准',
};

/** 比率转文本：数据不足时显示“暂不统计” */
export function formatRate(rate: Rate): string {
  if (rate.value === null) return '暂不统计';
  return `${(rate.value * 100).toFixed(1)}%（${rate.num}/${rate.den}）`;
}

function numOrDash(n: number | null, digits = 1): string {
  return n === null ? '暂不统计' : n.toFixed(digits);
}

function pendingNote(rate: Rate): string {
  return rate.pending ? `，另有 ${rate.pending} 项未出结论/未到期` : '';
}

/** 生成月报正文（Markdown），供导出与留档；数值全部来自 computeMonthMetrics */
export function buildMonthlyMarkdown(m: MonthMetrics): string {
  const lines: string[] = [];
  lines.push(`# CAE 科室月报（${m.month}）`, '');
  lines.push(
    '> 统计口径：《CAE 科室任务与报告管理办法》V1.4 第 38、44、45 条与附表 7；报告口径与工况口径不跨口径比较。',
  );
  lines.push(`> 生成时间：${new Date().toLocaleString('zh-CN')}；数据来源：CAE 任务管理任务单，平台自动汇总。`);
  lines.push('');
  lines.push('## 一、总体情况', '');
  lines.push('| 项目 | 数值 |');
  lines.push('|---|---|');
  lines.push(`| 新建任务单 | ${m.newTasks} 项 |`);
  lines.push(`| 本月首次提交报告 | ${m.firstSubmissions} 份 |`);
  lines.push(`| 本月归档报告 | ${m.archived} 份 |`);
  lines.push(`| 计入工作量的工况数 | ${m.conditionCount} 个 |`);
  lines.push(`| 月度加权量合计 | ${m.workloadTotal.toFixed(2)} |`);
  lines.push('');
  lines.push('## 二、质量与进度指标', '');
  lines.push('| 指标 | 数值 | 说明 |');
  lines.push('|---|---|---|');
  lines.push(`| 一次通过率 | ${formatRate(m.oncePass)} | 首轮三节点全部通过 ÷ 本月首次提交报告${pendingNote(m.oncePass)} |`);
  lines.push(`| 返工率 | ${formatRate(m.rework)} | 发生过审核退回的报告 ÷ 本月首次提交报告 |`);
  lines.push(`| 自审比例 | ${formatRate(m.selfReview)} | 提交人本人签署审核节点的报告 ÷ 已有审核签署的报告 |`);
  lines.push(`| 审核及时率 | ${formatRate(m.reviewTimely)} | 按时完成节点 ÷ 应完成节点；逾期未签 ${m.overdueNodes} 个 |`);
  lines.push(`| 按期提交率 | ${formatRate(m.submitOnTime)} | 承诺日期前首次提交 ÷ 本月到期任务${pendingNote(m.submitOnTime)} |`);
  lines.push(`| 验收及时率 | ${formatRate(m.acceptanceOnTime)} | 3 个工作日内完成验收 ÷ 本月应验收任务${pendingNote(m.acceptanceOnTime)} |`);
  lines.push(`| 默认验收比例 | ${formatRate(m.defaultAcceptance)} | 默认验收任务 ÷ 本月验收任务 |`);
  lines.push(
    `| 需求方满意度 | ${m.satisfaction.avg === null ? '暂不统计' : m.satisfaction.avg.toFixed(1)} 分 | 验收 1–5 分均值，样本 ${m.satisfaction.count} 份 |`,
  );
  lines.push(
    `| 问题密度 | ${m.problemDensity.value === null ? '暂不统计' : m.problemDensity.value.toFixed(2)} | Σ错误权重 ÷ 工况数；本月已分类退回 ${m.problemDensity.weight} 权重 / ${m.problemDensity.conditionCount} 工况 |`,
  );
  lines.push(
    `| 严重/重大错误 | ${m.severeErrors} / ${m.majorErrors} 次 | 退回时选择的错误分级（附表 5、第四十七条） |`,
  );
  lines.push('');
  lines.push('### 平均审核时长（按节点，自然日）', '');
  lines.push('| 节点 | 签署次数 | 平均时长 |');
  lines.push('|---|---|---|');
  for (const d of m.nodeDurations) {
    lines.push(`| ${NODE_LABEL[d.node]} | ${d.count} | ${numOrDash(d.avgDays)} |`);
  }
  lines.push('');
  lines.push('## 三、按工程师', '');
  lines.push('| 工程师 | 岗位 | 任务数 | 工况数 | 加权量 | 首次提交报告 | 一次通过率 | 返工率 | 自审比例 | 按期提交率 | 满意度 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const e of m.engineers) {
    lines.push(
      `| ${e.personName} | ${e.position} | ${e.taskCount} | ${e.conditionCount} | ${e.workload.toFixed(2)} | ${e.firstSubmissions} | ${formatRate(e.oncePass)} | ${formatRate(e.rework)} | ${formatRate(e.selfReview)} | ${formatRate(e.submitOnTime)} | ${numOrDash(e.satisfaction)} |`,
    );
  }
  lines.push('');
  lines.push('## 四、按项目', '');
  lines.push('| 项目 | 任务数 | 工况数 | 加权量 | 首次提交报告 | 一次通过率 | 返工率 | 按期提交率 | 满意度 |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const p of m.projects) {
    lines.push(
      `| ${p.projectName} | ${p.taskCount} | ${p.conditionCount} | ${p.workload.toFixed(2)} | ${p.firstSubmissions} | ${formatRate(p.oncePass)} | ${formatRate(p.rework)} | ${formatRate(p.submitOnTime)} | ${numOrDash(p.satisfaction)} |`,
    );
  }
  lines.push('');
  lines.push('## 五、按需求方', '');
  lines.push('| 需求方 | 应验收 | 按期验收 | 验收及时率 | 满意度 | 默认验收 |');
  lines.push('|---|---|---|---|---|---|');
  for (const r of m.requesters) {
    lines.push(
      `| ${r.personName} | ${r.dueCount} | ${r.onTimeCount} | ${formatRate(r.acceptanceRate)} | ${numOrDash(r.satisfaction)} | ${r.defaultCount} |`,
    );
  }
  lines.push('');
  lines.push('## 六、暂不统计指标', '');
  lines.push('| 指标 | 原因 |');
  lines.push('|---|---|');
  for (const n of m.notAvailable) {
    lines.push(`| ${n.label} | ${n.reason} |`);
  }
  lines.push('');
  lines.push('注：个人管理数据仅本人与室主任可见（第四十八条）；自审、代理、会签分别统计（第四十九条）。');
  lines.push('');
  return lines.join('\n');
}
