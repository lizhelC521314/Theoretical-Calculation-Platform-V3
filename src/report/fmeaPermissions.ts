/**
 * FMEA 库的角色权限与密级可见性（纯函数，可单测）。
 * 依据《FMEA 库建立策略》第 9 章「角色与密级」：
 * 库管理员负责库的整体维护，家族负责人对本产品族条目负责，分析师编写条目，
 * 评审人负责技术评审，批准人负责发布与作废；密级按 公开 < 内部 < 秘密 < 机密
 * 分级管控，阅读、编辑、导出、流转各环节都不得越级。
 */
import type { FmeaConfidentiality, FmeaLayer, FmeaStatus } from './fmea';
import type { FmeaSignoffLevel } from './fmeaSignoff';

/** FMEA 库角色（与账号角色 user.role 相互独立：账号角色只区分管理员 / 工程师） */
export type FmeaRole = '库管理员' | '家族负责人' | '分析师' | '评审人' | '批准人';

/** 允许的 FMEA 角色（下拉选项 / 主进程枚举校验共用） */
export const FMEA_ROLES: FmeaRole[] = ['库管理员', '家族负责人', '分析师', '评审人', '批准人'];

/** 密级（与 FMEA 记录 confidentiality 同一套取值） */
export type FmeaClearance = FmeaConfidentiality;

/**
 * 允许的密级（下拉选项 / 主进程枚举校验共用）。
 * 在权限模块内直接定义，不从 fmea.ts 取运行时值，避免循环依赖时求值为 undefined。
 */
export const FMEA_CLEARANCES: FmeaClearance[] = ['公开', '内部', '秘密', '机密'];

/** 密级等级：数值越大越敏感（可见性与导出判定按等级比较） */
export const CLEARANCE_RANK: Record<FmeaClearance, number> = {
  公开: 0,
  内部: 1,
  秘密: 2,
  机密: 3,
};

/** 角色说明（设置页与提示文案共用） */
export const FMEA_ROLE_META: Record<FmeaRole, { label: string; duty: string }> = {
  库管理员: { label: '库管理员', duty: '维护整个 FMEA 库：任意密级的查看 / 编辑 / 流转 / 导出' },
  家族负责人: { label: '家族负责人', duty: '负责本产品族：编写与修订基础层、家族层条目，推进应用 / 复审 / 归档' },
  分析师: { label: '分析师', duty: '编写条目：仅可修改本人创建、且处于草稿或已修订状态的记录' },
  评审人: { label: '评审人', duty: '技术评审：通过评审发布或打回草稿，不改动条目的技术内容' },
  批准人: { label: '批准人', duty: '发布与作废把关：批准发布、作废条目，可导出秘密 / 机密记录' },
};

/** 权限判定的操作者（登录用户的最小信息） */
export interface FmeaActor {
  username: string;
  role: 'admin' | 'engineer';
  fmeaRole?: FmeaRole;
  clearance?: FmeaClearance;
  /** 项目 / 产线范围：按「关联项目」字段包含匹配；空数组或缺省 = 不限 */
  fmeaScopes?: string[];
}

/** 权限判定只依赖记录的这几个字段，便于测试时构造最小对象 */
export interface FmeaPermRecord {
  confidentiality?: string;
  layer?: string;
  status?: string;
  createdBy?: string;
  preparedBy?: string;
  /** 关联项目 / 型号 / 产线：项目范围权限按它判定 */
  linkedProject?: string;
}

/**
 * 审核 / 批准签核权限（《FMEA 库建立策略》9.4「审批流与职责分离」）：
 * 审核 → 评审人 / 库管理员；批准 → 批准人 / 库管理员。
 * 职责分离：编制人不能审核自己的条目，审核人不能同时批准（自审自批一律拒绝）。
 * 例外：账号角色为 admin 的管理员可代签（用于单人试点 / 值班场景），签名串照常留痕。
 * 返回 { ok, reason }：ok=false 时 reason 直接用于界面提示。
 */
export function canSignoff(
  record: FmeaPermRecord,
  actor: FmeaActor,
  level: FmeaSignoffLevel,
  reviewerBy?: string,
): { ok: boolean; reason: string } {
  const role = resolveFmeaRole(actor);
  const allowedRoles: FmeaRole[] = level === '审核' ? ['评审人', '库管理员'] : ['批准人', '库管理员'];
  if (!allowedRoles.includes(role)) {
    return {
      ok: false,
      reason: `${level}需由${allowedRoles.filter((r) => r !== '库管理员').join(' / ')}或库管理员执行（当前角色：${role}）`,
    };
  }
  // 管理员代签：跳过职责分离检查（界面上会标注「管理员代签」）
  if (actor.role === 'admin') return { ok: true, reason: '' };
  const author = String(record.createdBy || '').trim();
  if (level === '审核' && author && author === actor.username) {
    return { ok: false, reason: '职责分离：编制人不能审核自己编制的条目' };
  }
  if (level === '批准') {
    if (author && author === actor.username) {
      return { ok: false, reason: '职责分离：编制人不能批准自己编制的条目' };
    }
    const reviewer = String(reviewerBy || '').trim();
    if (reviewer && reviewer === actor.username) {
      return { ok: false, reason: '职责分离：审核人不能同时批准（自审自批）' };
    }
  }
  return { ok: true, reason: '' };
}

/** 推导 FMEA 角色：缺字段时管理员视为库管理员，其余视为分析师（只在内存推导，不改盘） */
export function resolveFmeaRole(actor: Pick<FmeaActor, 'role' | 'fmeaRole'>): FmeaRole {
  if (actor.fmeaRole && FMEA_ROLES.includes(actor.fmeaRole)) return actor.fmeaRole;
  return actor.role === 'admin' ? '库管理员' : '分析师';
}

/** 推导密级：缺字段时管理员视为机密，其余视为内部（只在内存推导，不改盘） */
export function resolveClearance(actor: Pick<FmeaActor, 'role' | 'clearance'>): FmeaClearance {
  if (actor.clearance && FMEA_CLEARANCES.includes(actor.clearance)) return actor.clearance;
  return actor.role === 'admin' ? '机密' : '内部';
}

/** 记录密级（缺省按「内部」） */
function recordClearance(record: FmeaPermRecord): FmeaClearance {
  const v = String(record.confidentiality || '');
  return (FMEA_CLEARANCES as string[]).includes(v) ? (v as FmeaClearance) : '内部';
}

/** 记录层级（缺省按「案例层」） */
function recordLayer(record: FmeaPermRecord): FmeaLayer {
  const v = String(record.layer || '');
  return (['基础层', '家族层', '项目层', '案例层'] as string[]).includes(v) ? (v as FmeaLayer) : '案例层';
}

/** 记录状态（缺省按草稿） */
function recordStatus(record: FmeaPermRecord): FmeaStatus {
  return (record.status || 'draft') as FmeaStatus;
}

/* ============ 项目 / 产线范围（《FMEA 库建立策略》9.2 权限范围维度） ============ */

/** 规范化范围列表：去空、去重，最多 20 项（与主进程保存口径一致） */
export function resolveFmeaScopes(actor: Pick<FmeaActor, 'fmeaScopes'>): string[] {
  const list = Array.isArray(actor.fmeaScopes) ? actor.fmeaScopes : [];
  const out: string[] = [];
  for (const item of list) {
    const s = String(item || '').trim();
    if (!s || out.includes(s)) continue;
    out.push(s);
    if (out.length >= 20) break;
  }
  return out;
}

/** 是否拥有全库范围：系统管理员、库管理员、或未配置范围（空 = 不限） */
export function hasFullScope(actor: FmeaActor): boolean {
  if (actor.role === 'admin') return true;
  if (resolveFmeaRole(actor) === '库管理员') return true;
  return resolveFmeaScopes(actor).length === 0;
}

/** 范围摘要：用于界面提示（全库 / A项目、B产线） */
export function fmeaScopeSummary(actor: FmeaActor): string {
  if (hasFullScope(actor)) return '全库';
  return resolveFmeaScopes(actor).join('、');
}

/**
 * 项目 / 产线是否落在授权范围内（包含匹配、不区分大小写）。
 * 关联项目为空视为「通用条目 / 通用项目」，不按项目维度隔离，避免存量条目全部被挡。
 */
export function isProjectInScope(project: string, actor: FmeaActor): boolean {
  if (hasFullScope(actor)) return true;
  const target = String(project || '').trim().toLowerCase();
  if (!target) return true;
  return resolveFmeaScopes(actor).some((s) => target.includes(s.toLowerCase()));
}

/** 记录是否落在授权范围内（按「关联项目 / 型号 / 产线」字段判定） */
export function isRecordInScope(record: FmeaPermRecord, actor: FmeaActor): boolean {
  if (hasFullScope(actor)) return true;
  return isProjectInScope(String(record.linkedProject || ''), actor);
}

/**
 * 是否可删除（移入回收站）：
 * 库管理员 / 系统管理员可删；家族负责人仅限基础层 / 家族层；分析师不可删。
 * 已发布条目删除同样进回收站，不做物理删除（9.x 删除管控）。
 */
export function canDelete(record: FmeaPermRecord, actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  if (role === '库管理员' || actor.role === 'admin') return true;
  if (!isRecordInScope(record, actor)) return false;
  if (role === '家族负责人') return record.layer === '基础层' || record.layer === '家族层';
  return false;
}

/** 是否可彻底销毁回收站条目：仅库管理员 / 系统管理员 */
export function canPurge(actor: FmeaActor): boolean {
  return resolveFmeaRole(actor) === '库管理员' || actor.role === 'admin';
}

/** 是否为本人创建 */
function isOwner(record: FmeaPermRecord, actor: FmeaActor): boolean {
  return !!record.createdBy && record.createdBy === actor.username;
}

/**
 * 是否可查看该记录：管理员与库管理员恒可；
 * 其他角色按密级等级比较，操作者密级等级 ≥ 记录密级等级才可查看；
 * 配置了项目 / 产线范围的账号，还要落在范围内（见 isRecordInScope）。
 */
export function canView(record: FmeaPermRecord, actor: FmeaActor): boolean {
  if (actor.role === 'admin' || resolveFmeaRole(actor) === '库管理员') return true;
  if (!isRecordInScope(record, actor)) return false;
  return CLEARANCE_RANK[resolveClearance(actor)] >= CLEARANCE_RANK[recordClearance(record)];
}

/** 只按密级判定的可见性（不含项目范围），用于界面统计「范围外被隐藏」条数 */
export function canViewIgnoringScope(record: FmeaPermRecord, actor: FmeaActor): boolean {
  if (actor.role === 'admin' || resolveFmeaRole(actor) === '库管理员') return true;
  return CLEARANCE_RANK[resolveClearance(actor)] >= CLEARANCE_RANK[recordClearance(record)];
}

/** 是否可新增记录（导入 / 手工录入）：库管理员、家族负责人、分析师 */
export function canCreate(actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  return role === '库管理员' || role === '家族负责人' || role === '分析师';
}

/**
 * 是否可编辑记录内容：
 * 库管理员恒可；家族负责人可改基础层 / 家族层或本人创建的条目；
 * 分析师仅可改本人创建且处于 草稿 / 已修订 的记录；评审人、批准人不改内容。
 */
export function canEdit(record: FmeaPermRecord, actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  // 范围外记录一律不可改（即使本人创建，换了项目也得先由范围内负责人接手）
  if (!isRecordInScope(record, actor)) return false;
  if (role === '库管理员') return true;
  if (role === '家族负责人') {
    const layer = recordLayer(record);
    return layer === '基础层' || layer === '家族层' || isOwner(record, actor);
  }
  if (role === '分析师') {
    const status = recordStatus(record);
    return isOwner(record, actor) && (status === 'draft' || status === 'revised');
  }
  return false;
}

/**
 * 是否可把记录流转到目标状态（与状态机 tryTransitStatus 叠加使用）：
 * 提交评审 → 本人创建 / 家族负责人 / 库管理员；
 * 发布、打回草稿 → 评审人 / 批准人 / 库管理员；
 * 作废 → 批准人 / 库管理员；
 * 应用、待复审、修订、归档 → 家族负责人 / 批准人 / 库管理员。
 */
export function canChangeStatus(record: FmeaPermRecord, actor: FmeaActor, target: FmeaStatus): boolean {
  const role = resolveFmeaRole(actor);
  // 项目 / 产线范围外的记录不允许流转
  if (!isRecordInScope(record, actor)) return false;
  if (target === 'review') {
    return isOwner(record, actor) || role === '家族负责人' || role === '库管理员';
  }
  if (target === 'published' || target === 'draft') {
    return role === '评审人' || role === '批准人' || role === '库管理员';
  }
  if (target === 'voided') {
    return role === '批准人' || role === '库管理员';
  }
  if (
    target === 'applied' ||
    target === 'reviewDue' ||
    target === 'revised' ||
    target === 'archived'
  ) {
    return role === '家族负责人' || role === '批准人' || role === '库管理员';
  }
  return false;
}

/**
 * 是否可导出该记录：库管理员恒可；
 * 秘密 / 机密记录仅批准人与库管理员可导出；其余按可查看判定。
 */
export function canExport(record: FmeaPermRecord, actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  if (role === '库管理员') return true;
  // 范围外记录不允许导出（外发控制与查看范围保持一致）
  if (!isRecordInScope(record, actor)) return false;
  const level = recordClearance(record);
  if (level === '秘密' || level === '机密') return role === '批准人';
  return canView(record, actor);
}

/**
 * 是否可把记录密级设为 level：管理员与库管理员可设任意等级；
 * 其他角色只能设置不高于自身密级（clearance）的等级。
 */
export function canSetConfidentiality(level: FmeaClearance, actor: FmeaActor): boolean {
  if (actor.role === 'admin' || resolveFmeaRole(actor) === '库管理员') return true;
  return CLEARANCE_RANK[level] <= CLEARANCE_RANK[resolveClearance(actor)];
}
