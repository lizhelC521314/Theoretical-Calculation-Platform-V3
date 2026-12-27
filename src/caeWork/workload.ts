/**
 * CAE 工作量折算（纯函数，对应《CAE 科室任务与报告管理办法》第三十八～四十三条与附表 4、附表 12、附表 13）
 *
 * 折算口径：
 *   单人工况加权量 = 基础分 1 × 分析类型系数 × 项目等级系数 × 新工况系数 × 个人贡献比例
 *   核心工作量     = 生产任务加权量 + 科研任务加权量
 *   支持类上限     = max(25% × 核心工作量, 岗位支持类月度定额)
 *   支持类计入量   = min(支持类原始加权量, 支持类上限)
 *   个人月度加权量 = 核心工作量 + 支持类计入量 + 评审类工作量
 *   超出部分       = 支持类原始加权量 − 支持类计入量
 */
import type { CaeCondition, CaeGrade, CaeNature, CaeNovelty, CaeTask } from './types';

/** 附表 4：分析类型系数（V1.4 试运行值） */
export const ANALYSIS_COEF: Record<string, number> = {
  // 现行分析类型（按附表 4 邻近类归并，待第四十条系数校准后调整）
  CFD: 1.3,
  TL: 1.3,
  强度: 1.0,
  自由模态: 1.3,
  约束模态: 1.3,
  动刚度: 1.3,
  进气口噪声: 1.3,
  塌陷: 1.2,
  爆破: 1.5,
  频响分析: 1.3,
  随机振动: 1.3,
  疲劳寿命: 1.2,
  蠕变: 1.2,
  其他: 1.0,
  // 兼容早期写法
  '碰撞/安全': 1.5,
  NVH: 1.3,
  'CFD/热管理': 1.3,
  '疲劳/耐久': 1.2,
  '多学科/轻量化': 1.2,
  '强度/刚度': 1.0,
  '模态/NVH': 1.3,
  '流体/热管理': 1.3,
  碰撞安全: 1.5,
};

/** 附表 4：项目等级系数 */
export const GRADE_COEF: Record<CaeGrade, number> = { A: 1.3, B: 1.1, C: 0.9, D: 0.6 };

/** 附表 4：新工况系数 */
export const NOVELTY_COEF: Record<CaeNovelty, number> = { new: 1.2, variant: 1.0, reuse: 0.8 };

export const GRADE_LABEL: Record<CaeGrade, string> = {
  A: 'A：安全件、法规件、量产节点',
  B: 'B：量产开发',
  C: 'C：预研、设计支持',
  D: 'D：内部、培训、重复性支持',
};

export const NOVELTY_LABEL: Record<CaeNovelty, string> = {
  new: '全新工况/新模型',
  variant: '变型工况',
  reuse: '复用/对标/仅换参数',
};

export const NATURE_LABEL: Record<CaeNature, string> = {
  production: '生产任务',
  research: '科研任务',
  support: '支持类',
};

export const NATURES: CaeNature[] = ['production', 'research', 'support'];

/** 附表 12：岗位定额（月度），core 为 null 表示不核定核心工作量 */
export const POSITION_QUOTA: Record<string, { core: number | null; support: number }> = {
  仿真工程师: { core: 9.0, support: 2.0 },
  '高级仿真工程师/技术审核人': { core: 8.0, support: 2.5 },
  '室主任/管理岗': { core: 3.0, support: 4.0 },
  '新人（试用期）': { core: 5.0, support: 2.0 },
  实习生: { core: 3.0, support: 1.5 },
  '行政/支持岗': { core: null, support: 6.0 },
};

export const POSITIONS = Object.keys(POSITION_QUOTA);

/** 缺省岗位：管理员按管理岗，其余按仿真工程师 */
export function defaultPosition(role: 'admin' | 'engineer'): string {
  return role === 'admin' ? '室主任/管理岗' : '仿真工程师';
}

/** 附表 12：支持类月度定额（岗位未知时按仿真工程师） */
export function supportQuota(position: string): number {
  return (POSITION_QUOTA[position] ?? POSITION_QUOTA['仿真工程师']).support;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** 单工况加权量 */
export function conditionWeight(condition: CaeCondition, grade: CaeGrade): number {
  const typeCoef = ANALYSIS_COEF[condition.type] ?? 1.0;
  const gradeCoef = GRADE_COEF[grade] ?? GRADE_COEF.B;
  const noveltyCoef = NOVELTY_COEF[condition.novelty ?? 'variant'] ?? 1.0;
  const share = typeof condition.share === 'number' ? Math.max(0, Math.min(100, condition.share)) : 100;
  return round2(1 * typeCoef * gradeCoef * noveltyCoef * (share / 100));
}

export interface ConditionWorkload {
  id: string;
  name: string;
  typeCoef: number;
  gradeCoef: number;
  noveltyCoef: number;
  share: number;
  weight: number;
}

/** 任务逐工况折算明细 */
export function taskWorkload(task: CaeTask): { rows: ConditionWorkload[]; total: number } {
  const grade = task.grade ?? 'B';
  const rows = task.conditions.map((c) => ({
    id: c.id,
    name: c.name,
    typeCoef: ANALYSIS_COEF[c.type] ?? 1.0,
    gradeCoef: GRADE_COEF[grade] ?? GRADE_COEF.B,
    noveltyCoef: NOVELTY_COEF[c.novelty ?? 'variant'] ?? 1.0,
    share: typeof c.share === 'number' ? c.share : 100,
    weight: conditionWeight(c, grade),
  }));
  return { rows, total: round2(rows.reduce((sum, r) => sum + r.weight, 0)) };
}

/** 附表 1/第四十二条：审核类工作量 = 基础分 + 工况数 × 系数 */
export const REVIEW_WEIGHT_BASE: Record<string, { base: number; per: number }> = {
  technical: { base: 0.1, per: 0.02 },
  standard: { base: 0.05, per: 0.01 },
  approval: { base: 0.05, per: 0.01 },
};

export function reviewWeightOf(node: string, conditionCount: number): number {
  const f = REVIEW_WEIGHT_BASE[node] ?? REVIEW_WEIGHT_BASE.technical;
  return round2(f.base + f.per * Math.max(0, conditionCount));
}

/** 某人全部任务的评审类工作量 */
export function reviewWorkloadOf(tasks: CaeTask[], personId: string): number {
  let sum = 0;
  for (const t of tasks) {
    for (const r of t.reviews) {
      if (r.reviewerId !== personId) continue;
      sum += reviewWeightOf(r.node, t.conditions.length);
    }
  }
  return round2(sum);
}

/** 支持类上限：max(25% × 核心工作量, 岗位支持类月度定额)；行政/支持岗直接取定额 */
export function supportCap(core: number, position: string): number {
  const quota = supportQuota(position);
  const p = POSITION_QUOTA[position] ?? POSITION_QUOTA['仿真工程师'];
  if (p.core === null) return round2(quota);
  return round2(Math.max(0.25 * core, quota));
}

/** 支持类计入量 = min(原始量, 上限) */
export function supportIncluded(raw: number, cap: number): number {
  return round2(Math.min(Math.max(0, raw), Math.max(0, cap)));
}

/** 统计月份：已归档按验收时间，未归档按最后更新时间 */
export function monthOf(task: CaeTask): string {
  const stamp = task.acceptance?.at || task.updatedAt || task.createdAt;
  return (stamp || '').slice(0, 7);
}

export interface PersonWorkload {
  personId: string;
  personName: string;
  position: string;
  /** 生产 / 科研 / 支持类原始加权量 */
  production: number;
  research: number;
  supportRaw: number;
  /** 评审类 */
  review: number;
  /** 核心工作量 = 生产 + 科研 */
  core: number;
  /** 支持类上限与计入量 */
  supportCap: number;
  supportIncluded: number;
  supportOverflow: number;
  /** 个人月度加权量 */
  total: number;
  /** 参与任务单数 */
  taskCount: number;
}

/**
 * 按月汇总人员工作量。
 * @param tasks 全部任务单
 * @param month 统计月份（YYYY-MM）
 * @param positions username -> 岗位（未配置时由调用方按角色给默认值）
 */
export function summarizeMonth(
  tasks: CaeTask[],
  month: string,
  positions: Record<string, string> = {},
): PersonWorkload[] {
  const list = tasks.filter(
    (t) => t.status !== 'cancelled' && monthOf(t) === month && !!t.assigneeId,
  );

  const map = new Map<string, PersonWorkload>();
  const pick = (id: string, name: string): PersonWorkload => {
    const exist = map.get(id);
    if (exist) return exist;
    const person: PersonWorkload = {
      personId: id,
      personName: name,
      position: positions[id] || '仿真工程师',
      production: 0,
      research: 0,
      supportRaw: 0,
      review: 0,
      core: 0,
      supportCap: 0,
      supportIncluded: 0,
      supportOverflow: 0,
      total: 0,
      taskCount: 0,
    };
    map.set(id, person);
    return person;
  };

  for (const t of list) {
    const person = pick(t.assigneeId, t.assigneeName || t.assigneeId);
    const weight = taskWorkload(t).total;
    const nature: CaeNature = t.nature ?? 'production';
    if (nature === 'support') person.supportRaw += weight;
    else if (nature === 'research') person.research += weight;
    else person.production += weight;
    person.taskCount += 1;
  }

  // 评审类：按审核人归集（仅统计本月任务上的签署）
  for (const t of list) {
    for (const r of t.reviews) {
      const person = pick(r.reviewerId, r.reviewerName || r.reviewerId);
      person.review += reviewWeightOf(r.node, t.conditions.length);
    }
  }

  const out = Array.from(map.values()).map((p) => {
    const core = round2(p.production + p.research);
    const cap = supportCap(core, p.position);
    const included = supportIncluded(p.supportRaw, cap);
    return {
      ...p,
      production: round2(p.production),
      research: round2(p.research),
      supportRaw: round2(p.supportRaw),
      review: round2(p.review),
      core,
      supportCap: cap,
      supportIncluded: included,
      supportOverflow: round2(p.supportRaw - included),
      total: round2(core + included + p.review),
    };
  });

  return out.sort((a, b) => b.total - a.total);
}
