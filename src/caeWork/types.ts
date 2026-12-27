/**
 * CAE 任务管理（工作管理 → CAE任务管理）数据类型
 *
 * 覆盖最小闭环：任务单 → 工况 → 派工 → 接单 → 报告提交 → 技术/标准化/批准三节点审核
 * → 需求方验收 → 归档。
 */

/** 任务状态机 */
export type CaeTaskStatus =
  | 'pending_assign' // 待派工
  | 'assigned' // 已派工，待接单
  | 'in_progress' // 进行中
  | 'in_review' // 审核中（技术 → 标准化 → 批准）
  | 'rework' // 返工
  | 'pending_acceptance' // 待需求方验收
  | 'archived' // 已归档
  | 'cancelled'; // 已取消

/** 审核节点：必须按此顺序签署 */
export type CaeReviewNode = 'technical' | 'standard' | 'approval';

/** 审核结论：通过 / 有条件通过 / 退回 */
export type CaeReviewDecision = 'pass' | 'conditional' | 'reject';

/** 错误分级（附表 5）：轻微 0.5、一般 1、严重 3、重大 10 */
export type CaeErrorClass = 'minor' | 'general' | 'severe' | 'major';

/** 检查清单判定：符合 / 不符合 / 不适用（附表 9 第 7 项允许不适用） */
export type CaeCheckResult = 'pass' | 'fail' | 'na';

/** 检查清单逐项确认结果（附表 9、附表 10、附表 11） */
export interface CaeCheckItem {
  id: string;
  label: string;
  result: CaeCheckResult;
  note?: string;
}


export type CaePriority = 'P0' | 'P1' | 'P2' | 'P3';

/** 任务性质：生产 / 科研 / 支持类（决定计入核心工作量还是支持类） */
export type CaeNature = 'production' | 'research' | 'support';

/** 项目等级（附表 4 难度系数因子） */
export type CaeGrade = 'A' | 'B' | 'C' | 'D';

/** 新工况因子（附表 4） */
export type CaeNovelty = 'new' | 'variant' | 'reuse';

/** 工况（边界条件 + 目标值） */
export interface CaeCondition {
  id: string;
  name: string;
  /** 工况类型，如 静强度 / 模态 / 流场 */
  type: string;
  /** 本分析类型对应的材料 */
  material?: string;
  /** 旧版“标准”字段；现统一使用 target（目标/判据），仅为兼容历史数据保留 */
  standard?: string;
  /** 边界条件描述 */
  boundary: string;
  /** 目标值 / 判据 */
  target: string;
  /** 是否新工况（附表 4）：全新 / 变型 / 复用；缺省按“变型”1.0 计 */
  novelty?: CaeNovelty;
  /** 负责人对该工况的贡献比例（%），缺省 100 */
  share?: number;
}

/** 人员岗位（决定附表 12 的岗位定额） */
export interface CaeMember {
  /** 账号（与登录用户 username 对应） */
  username: string;
  displayName: string;
  /** 岗位名称，取值见 POSITION_QUOTA */
  position: string;
  updatedAt: string;
}

/** 审核签署记录 */
export interface CaeReview {
  node: CaeReviewNode;
  decision: CaeReviewDecision;
  opinion: string;
  reviewerId: string;
  reviewerName: string;
  at: string;
  /** 退回时的错误分类（附表 5），通过时为空 */
  errorClass?: CaeErrorClass;
  /** 节点检查清单逐项确认（附表 9/10；批准节点无清单） */
  checklist?: CaeCheckItem[];
}

/** 已提交的分析报告 */
export interface CaeReport {
  number: string;
  version: string;
  conclusion: string;
  /** 报告原件本地 / 共享盘路径（可为空） */
  attachmentPath: string;
  submittedAt: string;
  /** 提交前自检（附表 11），全部确认后方可提交 */
  selfCheck?: CaeCheckItem[];
}

/** 需求方验收结论 */
export interface CaeAcceptance {
  decision: 'pass' | 'reject';
  /** 1-5 分 */
  score: number;
  opinion: string;
  byId: string;
  byName: string;
  at: string;
}

/** 审计留痕（全过程可追溯） */
export interface CaeAuditEntry {
  at: string;
  byId: string;
  byName: string;
  action: string;
  note: string;
}

export interface CaeTask {
  id: string;
  /** 任务单号，如 CAE-2026-0001 */
  code: string;
  projectId: string | null;
  projectName: string;
  /** 需求信息：客户、项目代号、产品名称与任务节点 */
  customer?: string;
  projectCode?: string;
  productName?: string;
  taskNode?: string;
  title: string;
  analysisType: string;
  priority: CaePriority;
  /** 几何模型文件路径（上传或粘贴，用于审核时核对模型与报告一致性） */
  modelPath?: string;
  /** 任务性质：生产 / 科研 / 支持类；缺省按生产计 */
  nature?: CaeNature;
  /** 项目等级：A/B/C/D；缺省按 B 计 */
  grade?: CaeGrade;
  /** 负责人用户ID（正式账号唯一标识） */
  assigneeId: string;
  /** 负责人用户名快照（账号重装/重新注册后 ID 会变化，按用户名维持关联） */
  assigneeUsername?: string;
  /** 负责人姓名快照，仅用于展示 */
  assigneeName: string;
  /** 需求方用户ID（任务单创建人） */
  createdById: string;
  /** 需求方用户名快照 */
  createdByUsername?: string;
  /** 需求方姓名快照，仅用于展示 */
  createdByName: string;
  dueDate: string;
  conditions: CaeCondition[];
  /** 输入条件是否已由负责人确认 */
  inputConfirmed: boolean;
  acceptanceCriteria: string;
  report: CaeReport | null;
  reviews: CaeReview[];
  /** 审核签署历史：返工重提会清空 reviews，本字段只增不删，供追溯与统计（问题密度等） */
  reviewHistory?: CaeReview[];
  acceptance: CaeAcceptance | null;
  status: CaeTaskStatus;
  auditLog: CaeAuditEntry[];
  createdAt: string;
  updatedAt: string;
}
