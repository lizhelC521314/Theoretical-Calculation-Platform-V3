/**
 * 岗位角色与模块权限（纯函数）
 *
 * 角色划分（暂定）：
 *   技术部长 / 技术总工   —— 标准版本权限
 *   CAE室主任             —— 全部权限 + 任务分配 + 任务需求 + 任务管理
 *   产品工程师            —— 标准版本权限 + 任务需求
 *   CAE工程师             —— 标准版本权限 + 任务管理
 *
 * 账号旧字段 role 只保留 admin / engineer 两档：
 * 仅 CAE室主任为 admin（拥有设置、FMEA 库管理等管理权限），其余为 engineer。
 */

export const JOB_ROLES = ['技术部长', '技术总工', 'CAE室主任', '产品工程师', 'CAE工程师'] as const;

export type JobRole = (typeof JOB_ROLES)[number];

/** CAE任务管理的三个子模块 */
export type CaeModule = 'assign' | 'manage' | 'demand';

/** 各角色的职责说明（注册与设置页展示） */
export const JOB_ROLE_DUTY: Record<JobRole, string> = {
  技术部长: '标准版本权限',
  技术总工: '标准版本权限',
  CAE室主任: '全部权限，并负责任务分配、任务需求与任务管理',
  产品工程师: '标准版本权限，可提交任务需求',
  CAE工程师: '标准版本权限，可处理任务管理中的本人任务',
};

/** 角色 → 可访问的 CAE 任务管理子模块 */
const ROLE_MODULES: Record<JobRole, CaeModule[]> = {
  技术部长: [],
  技术总工: [],
  CAE室主任: ['assign', 'manage', 'demand'],
  产品工程师: ['demand'],
  CAE工程师: ['manage'],
};

export const CAE_MODULE_LABEL: Record<CaeModule, string> = {
  assign: '任务分配',
  manage: '任务管理',
  demand: '任务需求',
};

/** 兼容旧账号：管理员视为 CAE室主任，其余视为 CAE工程师 */
export function resolveJobRole(user: { role: 'admin' | 'engineer'; jobRole?: string }): JobRole {
  const saved = user.jobRole;
  if (saved && (JOB_ROLES as readonly string[]).includes(saved)) return saved as JobRole;
  return user.role === 'admin' ? 'CAE室主任' : 'CAE工程师';
}

/** 旧账号 role 字段由岗位角色决定 */
export function legacyRoleOf(jobRole: JobRole): 'admin' | 'engineer' {
  return jobRole === 'CAE室主任' ? 'admin' : 'engineer';
}

/** 岗位角色可访问的 CAE 子模块（按固定顺序） */
export function caeModulesOf(user: { role: 'admin' | 'engineer'; jobRole?: string }): CaeModule[] {
  return ROLE_MODULES[resolveJobRole(user)];
}

export function canUseCaeModule(
  user: { role: 'admin' | 'engineer'; jobRole?: string },
  module: CaeModule,
): boolean {
  return caeModulesOf(user).includes(module);
}

/** 是否为 CAE室主任（派工、审核、验收兜底等管理动作） */
export function isCaeLeader(user: { role: 'admin' | 'engineer'; jobRole?: string }): boolean {
  return resolveJobRole(user) === 'CAE室主任';
}
