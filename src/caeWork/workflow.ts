/**
 * CAE 任务管理状态机（纯函数）
 *
 * 所有状态流转都在这里实现，界面只负责调用；便于单元测试与后续复用。
 * 流转顺序：
 *   pending_assign → assigned → in_progress → in_review
 *   in_review 依次签署 technical → standard → approval 后 → pending_acceptance
 *   任一节点退回 / 验收不通过 → rework（重新提交报告后回到 in_review 并重走三节点）
 *   pending_acceptance → archived
 */
import type {
  CaeCheckItem,
  CaeCondition,
  CaeErrorClass,
  CaeGrade,
  CaeNature,
  CaePriority,
  CaeReview,
  CaeReviewDecision,
  CaeReviewNode,
  CaeTask,
  CaeTaskStatus,
} from './types';

/** 当前操作人（渲染层 CtrUser 的结构子集） */
export interface Actor {
  id: string;
  username: string;
  displayName?: string;
  role: 'admin' | 'engineer';
  /** 岗位角色；缺省时按 role 推导（admin → CAE室主任） */
  jobRole?: string;
}

/** 是否为 CAE室主任：派工、审核等管理动作只允许室主任执行 */
function isLeader(actor: Actor): boolean {
  if (actor.jobRole) return actor.jobRole === 'CAE室主任';
  return actor.role === 'admin';
}

/** 状态机校验失败：message 直接展示给用户 */
export class CaeWorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaeWorkflowError';
  }
}

/** 审核节点必须按此顺序签署 */
export const REVIEW_NODES: CaeReviewNode[] = ['technical', 'standard', 'approval'];

export const REVIEW_NODE_LABEL: Record<CaeReviewNode, string> = {
  technical: '技术审核',
  standard: '标准化审核',
  approval: '批准',
};

export const REVIEW_DECISION_LABEL: Record<CaeReviewDecision, string> = {
  pass: '通过',
  conditional: '有条件通过',
  reject: '退回',
};

/** 附表 5：错误分级与权重（问题密度 = Σ权重 ÷ 工况数） */
export const ERROR_CLASS_WEIGHT: Record<CaeErrorClass, number> = {
  minor: 0.5,
  general: 1,
  severe: 3,
  major: 10,
};

export const ERROR_CLASS_LABEL: Record<CaeErrorClass, string> = {
  minor: '轻微（格式、笔误、图表标注）',
  general: '一般（边界或工况描述不清、附件缺失）',
  severe: '严重（模型简化不当、结论依据不足、未做对标）',
  major: '重大（计算错误导致结论错误、安全件误判）',
};

/** 检查清单模板：判定项 + 是否允许“不适用” */
export interface CheckTemplate {
  id: string;
  label: string;
  allowNa?: boolean;
}

/** 附表 9：技术审核检查清单 */
export const TECHNICAL_CHECKLIST: CheckTemplate[] = [
  { id: 't1', label: '输入确认单已关联，几何版本、材料来源、边界与确认单一致' },
  { id: 't2', label: '模型简化合理，连接、接触、约束设置正确' },
  { id: 't3', label: '单位制统一，材料参数与材料库一致' },
  { id: 't4', label: '网格质量达标，关键区域加密合理，完成网格无关性检查' },
  { id: 't5', label: '求解收敛，能量或质量守恒合理，时间步或迭代设置正确' },
  { id: 't6', label: '结果量级合理，热点与关键路径识别正确，云图与数据一致' },
  { id: 't7', label: '已完成试验或其他分析对标，偏差在约定范围内', allowNa: true },
  { id: 't8', label: '结论由结果支撑，风险与设计建议明确' },
];

/** 附表 10：标准化/质量审核检查清单 */
export const STANDARD_CHECKLIST: CheckTemplate[] = [
  { id: 's1', label: '使用标准模板，章节齐全' },
  { id: 's2', label: '报告编号、版本、命名符合规范' },
  { id: 's3', label: '项目、工况、输入确认单关联完整' },
  { id: 's4', label: '材料库引用记录完整' },
  { id: 's5', label: '附件齐全，模型与结果文件哈希可追溯' },
  { id: 's6', label: '图表编号、引用、单位一致' },
  { id: 's7', label: '密级标注与导出合规' },
  { id: 's8', label: '审核意见与整改记录完整' },
];

/** 附表 11：报告提交前自检清单 */
export const SUBMIT_CHECKLIST: CheckTemplate[] = [
  { id: 'r1', label: '输入确认单已关联' },
  { id: 'r2', label: '工况清单完整，逐工况有结果与结论' },
  { id: 'r3', label: '报告版本正确' },
  { id: 'r4', label: '图表编号与正文引用一致' },
  { id: 'r5', label: '附件上传完整' },
  { id: 'r6', label: '结论与建议明确' },
  { id: 'r7', label: '无占位符、草稿字样、待补内容' },
];

/** 节点对应的检查清单（批准节点无清单） */
export function checklistTemplates(node: CaeReviewNode): CheckTemplate[] {
  if (node === 'technical') return TECHNICAL_CHECKLIST;
  if (node === 'standard') return STANDARD_CHECKLIST;
  return [];
}

/** 按模板生成空白检查清单（默认“符合”，由审核人逐项改判） */
export function blankChecklist(templates: CheckTemplate[]): CaeCheckItem[] {
  return templates.map((t) => ({ id: t.id, label: t.label, result: 'pass' as const }));
}

export const STATUS_LABEL: Record<CaeTaskStatus, string> = {
  pending_assign: '待派工',
  assigned: '待接单',
  in_progress: '进行中',
  in_review: '审核中',
  rework: '返工中',
  pending_acceptance: '待验收',
  archived: '已归档',
  cancelled: '已取消',
};

/** 状态徽标配色（配合 .cae-status 使用） */
export const STATUS_TONE: Record<CaeTaskStatus, string> = {
  pending_assign: 'warn',
  assigned: 'warn',
  in_progress: 'blue',
  in_review: 'blue',
  rework: 'danger',
  pending_acceptance: 'warn',
  archived: 'ok',
  cancelled: 'muted',
};

/** 分析类型：任务需求、任务分配、任务管理共用同一字典 */
export const ANALYSIS_TYPES = [
  'CFD',
  'TL',
  '强度',
  '自由模态',
  '约束模态',
  '动刚度',
  '进气口噪声',
  '塌陷',
  '爆破',
  '频响分析',
  '随机振动',
  '疲劳寿命',
  '蠕变',
  '其他',
];

export const PRIORITIES: CaePriority[] = ['P0', 'P1', 'P2', 'P3'];

function displayNameOf(actor: Actor): string {
  return actor.displayName || actor.username;
}

function clone(task: CaeTask): CaeTask {
  return {
    ...task,
    conditions: task.conditions.map((c) => ({ ...c })),
    reviews: task.reviews.map((r) => ({ ...r })),
    reviewHistory: task.reviewHistory ? task.reviewHistory.map((r) => ({ ...r })) : undefined,
    auditLog: task.auditLog.map((a) => ({ ...a })),
    report: task.report ? { ...task.report } : null,
    acceptance: task.acceptance ? { ...task.acceptance } : null,
  };
}

/** 写入审计留痕并刷新更新时间 */
function touch(task: CaeTask, actor: Actor, action: string, note: string, now: string): CaeTask {
  task.updatedAt = now;
  task.auditLog.push({
    at: now,
    byId: actor.id,
    byName: displayNameOf(actor),
    action,
    note,
  });
  return task;
}

/* ========================= 权限判断 ========================= */

/**
 * 任务负责人 / 需求方识别：
 * 优先按用户ID；本地账号重装或删除后重新注册会生成新ID，此时按任务中保存的用户名快照兜底。
 * 历史预设负责人（preset:）必须先由室主任绑定正式账号，不能凭姓名认领。
 */
export function isAssignee(task: CaeTask, actor: Actor): boolean {
  if (!task.assigneeId || task.assigneeId.startsWith('preset:')) return false;
  if (task.assigneeId === actor.id) return true;
  return !!task.assigneeUsername && task.assigneeUsername === actor.username;
}

export function isRequester(task: CaeTask, actor: Actor): boolean {
  if (!task.createdById) return false;
  if (task.createdById === actor.id) return true;
  return !!task.createdByUsername && task.createdByUsername === actor.username;
}

/** 室主任派工：仅待派工状态 */
export function canAssign(task: CaeTask, actor: Actor): boolean {
  return isLeader(actor) && task.status === 'pending_assign';
}

/** 工程师接单：只有被指派人可接单 */
export function canAcceptAssignment(task: CaeTask, actor: Actor): boolean {
  return task.status === 'assigned' && isAssignee(task, actor);
}

/** 确认输入条件：被指派人 */
export function canConfirmInput(task: CaeTask, actor: Actor): boolean {
  return (
    !task.inputConfirmed &&
    isAssignee(task, actor) &&
    (task.status === 'assigned' || task.status === 'in_progress' || task.status === 'rework')
  );
}

/** 提交报告：被指派人 + 输入已确认 */
export function canSubmitReport(task: CaeTask, actor: Actor): boolean {
  return (
    isAssignee(task, actor) &&
    (task.status === 'in_progress' || task.status === 'rework') &&
    task.inputConfirmed
  );
}

/** 三节点审核：室主任 */
export function canReview(task: CaeTask, actor: Actor): boolean {
  return isLeader(actor) && task.status === 'in_review';
}

/** 需求方验收：任务单创建人（室主任可代验收） */
export function canAcceptResult(task: CaeTask, actor: Actor): boolean {
  if (task.status !== 'pending_acceptance') return false;
  return isRequester(task, actor) || actor.role === 'admin';
}

export function canCancel(task: CaeTask, actor: Actor): boolean {
  if (task.status === 'archived' || task.status === 'cancelled') return false;
  return actor.role === 'admin' || isRequester(task, actor);
}

/* ========================= 进度 ========================= */

/** 下一个待签署节点；全部签署完成返回 null */
export function nextReviewNode(task: CaeTask): CaeReviewNode | null {
  for (const node of REVIEW_NODES) {
    if (!task.reviews.some((r) => r.node === node)) return node;
  }
  return null;
}

/** 已签署节点数 / 总节点数 */
export function reviewProgress(task: CaeTask): { done: number; total: number } {
  return {
    done: task.reviews.filter((r) => REVIEW_NODES.includes(r.node)).length,
    total: REVIEW_NODES.length,
  };
}

/* ========================= 状态流转 ========================= */

function demandKey(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function modelKey(value: string | undefined): string {
  return demandKey(value).replace(/\//g, '\\');
}

/**
 * 同一模型下允许重复分析类型，但同一分析类型的材料与工况不得同时相同。
 * 同时检查当前任务内的工况，以及共享任务库中同一模型的其他任务；已取消任务不参与校验。
 */
export function assertAnalysisUnique(tasks: CaeTask[], candidate: CaeTask, excludeTaskId?: string): void {
  const seen = new Set<string>();
  for (const c of candidate.conditions) {
    if (!c.name.trim()) continue;
    const key = `${demandKey(c.type)}|${demandKey(c.material)}|${demandKey(c.name)}`;
    if (seen.has(key)) {
      throw new CaeWorkflowError(`同一模型下存在重复分析项：${c.type} / ${c.material || '未填材料'} / ${c.name}`);
    }
    seen.add(key);
  }

  const model = modelKey(candidate.modelPath);
  if (!model) return;
  for (const other of tasks) {
    if (other.id === excludeTaskId || other.status === 'cancelled') continue;
    if (modelKey(other.modelPath) !== model) continue;
    for (const c of candidate.conditions) {
      if (!c.name.trim()) continue;
      for (const o of other.conditions) {
        if (
          demandKey(c.type) === demandKey(o.type) &&
          demandKey(c.material) === demandKey(o.material) &&
          demandKey(c.name) === demandKey(o.name)
        ) {
          throw new CaeWorkflowError(
            `与任务单 ${other.code} 重复：同一模型、分析类型、材料和工况不能完全相同`,
          );
        }
      }
    }
  }
}

/** 任务节点统一为 YYYY-MM-DD；空值用于兼容未填写节点的历史任务 */
function taskNodeOf(value?: string): string {
  const text = (value ?? '').trim();
  if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new CaeWorkflowError('任务节点日期格式必须为 YYYY-MM-DD');
  }
  return text;
}

export interface CreateTaskInput {
  id: string;
  code: string;
  projectId: string | null;
  projectName: string;
  customer?: string;
  projectCode?: string;
  productName?: string;
  taskNode?: string;
  title: string;
  analysisType: string;
  priority: CaePriority;
  /** 任务性质，缺省生产 */
  nature?: CaeNature;
  /** 项目等级，缺省 B */
  grade?: CaeGrade;
  dueDate: string;
  acceptanceCriteria: string;
  conditions: CaeCondition[];
  /** 几何模型文件路径（选填） */
  modelPath?: string;
  /** 需求方提交时可直接指定负责人（室主任建单时常见） */
  assignee?: { id: string; name: string; username?: string } | null;
}

/** 创建任务单 */
export function createTask(input: CreateTaskInput, actor: Actor, now: string): CaeTask {
  if (!input.title.trim()) throw new CaeWorkflowError('请填写任务名称');
  const assignee = input.assignee && input.assignee.id ? input.assignee : null;
  if (assignee?.id.startsWith('preset:')) {
    throw new CaeWorkflowError('负责人必须绑定正式账号，不能按姓名指派');
  }
  const task: CaeTask = {
    id: input.id,
    code: input.code,
    projectId: input.projectId,
    projectName: input.projectName,
    customer: (input.customer ?? '').trim(),
    projectCode: (input.projectCode ?? '').trim(),
    productName: (input.productName ?? '').trim(),
    taskNode: taskNodeOf(input.taskNode),
    title: input.title.trim(),
    analysisType: input.analysisType,
    priority: input.priority,
    nature: input.nature ?? 'production',
    grade: input.grade ?? 'B',
    assigneeId: assignee ? assignee.id : '',
    assigneeUsername: assignee ? assignee.username : undefined,
    assigneeName: assignee ? assignee.name : '',
    createdById: actor.id,
    createdByUsername: actor.username,
    createdByName: displayNameOf(actor),
    dueDate: input.dueDate,
    modelPath: (input.modelPath ?? '').trim(),
    conditions: input.conditions
      .filter((c) => c.name.trim())
      .map((c) => ({
        ...c,
        name: c.name.trim(),
        material: c.material?.trim(),
        // 旧版 standard 统一并入 target（目标/判据），避免两套字段并存
        target: (c.target || c.standard || '').trim(),
        standard: undefined,
      })),
    inputConfirmed: false,
    acceptanceCriteria: input.acceptanceCriteria.trim(),
    report: null,
    reviews: [],
    acceptance: null,
    status: assignee ? 'assigned' : 'pending_assign',
    auditLog: [],
    createdAt: now,
    updatedAt: now,
  };
  touch(task, actor, '创建任务单', `任务单 ${task.code}`, now);
  if (assignee) touch(task, actor, '派工', `指派给 ${assignee.name}`, now);
  return task;
}

/** 任务展示用分析类型：多个分析项去重后按选择顺序拼接 */
export function analysisTypeOf(conditions: CaeCondition[]): string {
  return Array.from(new Set(conditions.map((c) => c.type).filter(Boolean))).join('、');
}

/** 室主任在待派工阶段修改、细化需求；负责人不能调用 */
export interface RefineDemandInput {
  customer: string;
  projectCode: string;
  productName: string;
  taskNode: string;
  modelPath: string;
  conditions: CaeCondition[];
  dueDate: string;
  acceptanceCriteria: string;
  /** 优先级 / 任务性质 / 项目等级：室主任可在派工前调整（影响工作量折算） */
  priority: CaePriority;
  nature: CaeNature;
  grade: CaeGrade;
}

export function refineDemand(
  task: CaeTask,
  input: RefineDemandInput,
  actor: Actor,
  now: string,
  tasks: CaeTask[],
): CaeTask {
  if (actor.role !== 'admin' || task.status !== 'pending_assign') {
    throw new CaeWorkflowError('仅室主任可在待派工阶段修改和细化任务需求');
  }
  const productName = input.productName.trim();
  if (!productName) throw new CaeWorkflowError('请填写产品名称');
  if (input.conditions.length === 0) throw new CaeWorkflowError('请至少选择一个分析类型');
  const conditions = input.conditions.map((c) => ({
    ...c,
    name: c.name.trim(),
    material: c.material?.trim() ?? '',
    // 兼容旧数据：standard 只读迁移到 target，保存后只保留目标/判据
    target: (c.target || c.standard || '').trim(),
    standard: undefined,
    boundary: c.boundary.trim(),
  }));
  for (const c of conditions) {
    if (!c.name || !c.material || !c.target) {
      throw new CaeWorkflowError('每个分析类型均须填写材料、工况和目标/判据');
    }
  }
  const t = clone(task);
  t.conditions = conditions;
  t.customer = input.customer.trim();
  t.projectCode = input.projectCode.trim();
  t.productName = productName;
  t.taskNode = taskNodeOf(input.taskNode);
  t.modelPath = input.modelPath.trim();
  t.analysisType = analysisTypeOf(conditions);
  t.title = [productName, t.analysisType, t.taskNode].filter(Boolean).join(' / ');
  t.projectName = [t.customer, t.projectCode].filter(Boolean).join(' ');
  t.dueDate = input.dueDate;
  t.acceptanceCriteria = input.acceptanceCriteria.trim();
  t.priority = input.priority;
  t.nature = input.nature;
  t.grade = input.grade;
  assertAnalysisUnique(tasks, t, task.id);
  return touch(t, actor, '细化任务需求', `${t.analysisType}，共 ${conditions.length} 个分析项`, now);
}

/** 派工 */
export function assignTask(
  task: CaeTask,
  assignee: { id: string; name: string; username?: string },
  actor: Actor,
  now: string,
): CaeTask {
  if (!canAssign(task, actor)) {
    throw new CaeWorkflowError('仅室主任可在「待派工」状态执行派工');
  }
  if (!assignee.id || assignee.id.startsWith('preset:')) {
    throw new CaeWorkflowError('请选择已建立正式账号的负责人');
  }
  const t = clone(task);
  t.assigneeId = assignee.id;
  t.assigneeName = assignee.name;
  if (assignee.username) t.assigneeUsername = assignee.username;
  t.status = 'assigned';
  return touch(t, actor, '派工', `指派给 ${assignee.name}`, now);
}

/** 确认接受任务 */
export function acceptAssignment(task: CaeTask, actor: Actor, now: string): CaeTask {
  if (!canAcceptAssignment(task, actor)) {
    throw new CaeWorkflowError('仅被指派的工程师可在「待接单」状态接单');
  }
  const t = clone(task);
  t.status = 'in_progress';
  return touch(t, actor, '确认接受任务', '', now);
}

/** 拒绝接受任务：理由必填，退回室主任重新派工 */
export function rejectAssignment(task: CaeTask, actor: Actor, reason: string, now: string): CaeTask {
  if (!canAcceptAssignment(task, actor)) {
    throw new CaeWorkflowError('仅被指派的工程师可在「待接单」状态拒绝任务');
  }
  const text = reason.trim();
  if (!text) throw new CaeWorkflowError('拒绝接受任务时必须填写拒绝理由');
  const t = clone(task);
  t.status = 'pending_assign';
  t.inputConfirmed = false;
  return touch(t, actor, '拒绝接受任务', text, now);
}

/** 历史预设负责人迁移：仅室主任可将 preset:姓名 绑定到正式账号用户ID */
export function bindLegacyAssignee(
  task: CaeTask,
  target: Actor,
  actor: Actor,
  now: string,
): CaeTask {
  if (actor.role !== 'admin') throw new CaeWorkflowError('仅室主任可绑定历史负责人账号');
  if (!task.assigneeId.startsWith('preset:')) return clone(task);
  if (!target.id || target.id.startsWith('preset:')) {
    throw new CaeWorkflowError('目标负责人必须是正式账号');
  }
  const previousName = task.assigneeName;
  const t = clone(task);
  t.assigneeId = target.id;
  t.assigneeUsername = target.username;
  t.assigneeName = displayNameOf(target);
  return touch(t, actor, '绑定负责人账号', `${previousName} → ${target.username}`, now);
}

/** 确认输入条件（工况、边界、目标值） */
export function confirmInput(task: CaeTask, actor: Actor, note: string, now: string): CaeTask {
  if (!canConfirmInput(task, actor)) {
    throw new CaeWorkflowError('当前状态下无法确认输入条件');
  }
  const t = clone(task);
  t.inputConfirmed = true;
  return touch(t, actor, '确认输入条件', note.trim(), now);
}

/** 提交报告时的填写内容（提交时间由状态机写入） */
export interface ReportInput {
  number: string;
  version: string;
  conclusion: string;
  attachmentPath: string;
}

/** 需求方验收时的填写内容（验收人与时间由状态机写入） */
export interface AcceptanceInput {
  decision: 'pass' | 'reject';
  score: number;
  opinion: string;
}

/** 报告编号：审核通过后由系统分配，规则 CAE-RPT-年份-任务流水号，与任务编号同源 */
export function reportNumberOf(code: string): string {
  const m = code.match(/^CAE-(\d{4}-\d+)$/);
  return m ? `CAE-RPT-${m[1]}` : `CAE-RPT-${code}`;
}

/** 提交报告：必须完成附表 11 自检，全部确认为“符合”方可提交 */
export function submitReport(
  task: CaeTask,
  report: ReportInput,
  actor: Actor,
  now: string,
  selfCheck: CaeCheckItem[] = [],
): CaeTask {
  if (!canSubmitReport(task, actor)) {
    if (!isAssignee(task, actor)) throw new CaeWorkflowError('仅负责人可提交报告');
    if (!task.inputConfirmed) throw new CaeWorkflowError('请先确认输入条件');
    throw new CaeWorkflowError('当前状态下无法提交报告');
  }
  const missing = SUBMIT_CHECKLIST.filter((tpl) => !selfCheck.some((i) => i.id === tpl.id));
  if (missing.length) {
    throw new CaeWorkflowError(`请完成报告提交前自检（附表 11），缺 ${missing.length} 项`);
  }
  const failed = selfCheck.filter((i) => i.result !== 'pass');
  if (failed.length) {
    throw new CaeWorkflowError(`自检项存在未确认/不符合：${failed.map((i) => i.label).join('；')}`);
  }
  const t = clone(task);
  t.report = {
    number: report.number.trim(),
    version: report.version.trim() || 'V1.0',
    conclusion: report.conclusion.trim(),
    attachmentPath: report.attachmentPath.trim(),
    submittedAt: now,
    selfCheck: selfCheck.map((i) => ({ ...i })),
  };
  // 重新提交一律从头走三节点审核
  t.reviews = [];
  t.status = 'in_review';
  return touch(t, actor, '提交报告', `报告版本 ${t.report.version}`, now);
}

/** 审核签署时的填写内容：检查清单 + 退回错误分级 */
export interface ReviewFormInput {
  /** 检查清单逐项判定（技术/标准化节点必填，批准节点无需） */
  checklist?: CaeCheckItem[];
  /** 退回时的错误分类与严重度（附表 5），退回必填 */
  errorClass?: CaeErrorClass;
}

/** 三节点审核签署（须完成检查清单；退回须选择错误分类） */
export function reviewTask(
  task: CaeTask,
  node: CaeReviewNode,
  decision: CaeReviewDecision,
  opinion: string,
  actor: Actor,
  now: string,
  form: ReviewFormInput = {},
): CaeTask {
  if (!canReview(task, actor)) {
    throw new CaeWorkflowError('仅室主任可在「审核中」状态签署审核意见');
  }
  const expected = nextReviewNode(task);
  if (expected !== node) {
    throw new CaeWorkflowError(
      `请按「技术审核 → 标准化审核 → 批准」顺序签署，当前应签署：${expected ? REVIEW_NODE_LABEL[expected] : '（已完成）'}`,
    );
  }
  const text = opinion.trim();
  if (decision === 'reject' && !text) throw new CaeWorkflowError('退回必须填写审核意见');

  const label = REVIEW_NODE_LABEL[node];
  const templates = checklistTemplates(node);
  if (templates.length) {
    const items = form.checklist ?? [];
    const missing = templates.filter((tpl) => !items.some((i) => i.id === tpl.id));
    if (missing.length) {
      throw new CaeWorkflowError(`请完成「${label}」检查清单（附表 9/10），缺 ${missing.length} 项`);
    }
    if (decision !== 'reject' && items.some((i) => i.result === 'fail')) {
      throw new CaeWorkflowError(`「${label}」检查清单存在不符合项，须退回整改后再通过`);
    }
  }
  if (decision === 'reject' && !form.errorClass) {
    throw new CaeWorkflowError('退回必须选择错误分类与严重度（附表 5）');
  }

  const record: CaeReview = {
    node,
    decision,
    opinion: text,
    reviewerId: actor.id,
    reviewerName: displayNameOf(actor),
    at: now,
    ...(decision === 'reject' && form.errorClass ? { errorClass: form.errorClass } : {}),
    ...(templates.length
      ? {
          checklist: templates.map((tpl) => {
            const item = (form.checklist ?? []).find((i) => i.id === tpl.id);
            return { id: tpl.id, label: tpl.label, result: item?.result ?? 'pass', note: item?.note };
          }),
        }
      : {}),
  };

  const t = clone(task);
  t.reviews.push(record);
  // 只增不删的签署历史：返工重提清空 reviews 后仍可追溯与统计
  t.reviewHistory = [...(t.reviewHistory ?? []), record];
  if (decision === 'reject') {
    // 退回：清空已签节点，返工后需重新确认输入并重新提交报告，重走三节点
    t.reviews = [];
    t.inputConfirmed = false;
    t.status = 'rework';
    return touch(t, actor, `${label}退回`, text, now);
  }
  if (nextReviewNode(t) === null) {
    t.status = 'pending_acceptance';
    // 报告编号在室主任三节点审核全部通过后由系统统一分配，保证唯一、可追溯
    if (t.report && !t.report.number) t.report.number = reportNumberOf(t.code);
    return touch(t, actor, `${label}通过`, text || '三节点审核完成，转需求方验收', now);
  }
  return touch(t, actor, `${label}通过`, text, now);
}

/** 产品设计师下载审核后的报告：仅记录真实下载完成后的留痕 */
export function markReportDownloaded(task: CaeTask, actor: Actor, now: string): CaeTask {
  if (!isRequester(task, actor)) throw new CaeWorkflowError('仅产品设计师可记录报告下载');
  if (!['pending_acceptance', 'archived'].includes(task.status)) {
    throw new CaeWorkflowError('报告审核完成后才能下载');
  }
  if (!task.report?.attachmentPath) throw new CaeWorkflowError('报告原件路径未填写，暂不能下载');
  const t = clone(task);
  return touch(t, actor, '下载报告', task.report.number || task.report.version, now);
}

/** 需求方验收 */
export function acceptResult(
  task: CaeTask,
  acceptance: AcceptanceInput,
  actor: Actor,
  now: string,
): CaeTask {
  if (!canAcceptResult(task, actor)) {
    throw new CaeWorkflowError('仅需求方（或室主任）可在「待验收」状态执行验收');
  }
  const text = acceptance.opinion.trim();
  if (acceptance.decision === 'reject' && !text) throw new CaeWorkflowError('验收不通过必须填写意见');
  const score = Math.max(1, Math.min(5, Math.round(acceptance.score || 0)));
  const t = clone(task);
  t.acceptance = {
    decision: acceptance.decision,
    score,
    opinion: text,
    byId: actor.id,
    byName: displayNameOf(actor),
    at: now,
  };
  t.status = acceptance.decision === 'pass' ? 'archived' : 'rework';
  if (acceptance.decision === 'reject') t.inputConfirmed = false;
  return touch(
    t,
    actor,
    acceptance.decision === 'pass' ? '需求方验收通过' : '需求方验收不通过',
    text,
    now,
  );
}

/** 取消任务 */
export function cancelTask(task: CaeTask, actor: Actor, reason: string, now: string): CaeTask {
  if (!canCancel(task, actor)) {
    throw new CaeWorkflowError('已归档或已取消的任务不能取消');
  }
  const t = clone(task);
  t.status = 'cancelled';
  return touch(t, actor, '取消任务', reason.trim(), now);
}
