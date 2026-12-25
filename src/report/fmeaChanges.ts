/**
 * FMEA 变更单（《FMEA 库建立策略》7.3「变更管理」）
 *
 * 流程：变更申请 → 影响评估 → 评审 → 批准 → 发布新版本 → 旧版归档 → 留痕。
 * 已发布条目的实质修改（内容、方法、措施、引用关系）必须挂变更单，
 * 变更单与失效反馈单统一编号（CHG-{条目编号去掉 FM- 前缀}-{两位序号}）。
 *
 * 本文件只放与界面无关的纯函数（编号 / 差异 / 流转 / 权限 / 解析），便于单测。
 * 注意：旧版本文件归档（覆盖保存前保留历史文件）尚未实现，留待后续审计项。
 */
import {
  deriveFmeaVersionFromRevision,
  FMEA_FIELDS,
  normalizeFmeaVersion,
  type FmeaDraft,
  type FmeaRecord,
} from './fmea';
import { canEdit, resolveFmeaRole, type FmeaActor } from './fmeaPermissions';

/** 变更类型（对应策略表 7-2 的七类触发场景） */
export type FmeaChangeType = '升版' | '回写' | '方法更新' | '措施变更' | '引用调整' | '纠错' | '作废';

export const FMEA_CHANGE_TYPES: FmeaChangeType[] = [
  '升版',
  '回写',
  '方法更新',
  '措施变更',
  '引用调整',
  '纠错',
  '作废',
];

/** 变更类型说明：触发场景 + 处理要求（表单下拉提示与卡片标题共用） */
export const FMEA_CHANGE_TYPE_META: Record<
  FmeaChangeType,
  { label: string; trigger: string; requirement: string }
> = {
  升版: {
    label: '升版',
    trigger: '内容实质修订：失效链、评分、适用范围等发生变化',
    requirement: '走完整评审链路，发布前校验通过后升版（次版本 +1），保留原结论对照',
  },
  回写: {
    label: '失效反馈回写',
    trigger: '现场 / 售后失效、返修索赔数据需要回写到条目',
    requirement: '附失效证据与数据来源，评审确认后回写，不删除原有结论',
  },
  方法更新: {
    label: '标准方法更新',
    trigger: 'AIAG&VDA 换版、企业标准或评分锚点修订',
    requirement: '按新方法重算 S/O/D 与 AP，注明方法版本，同族条目批量处理',
  },
  措施变更: {
    label: '措施有效性',
    trigger: '措施验证结果回写、措施方案调整或计划日期变更',
    requirement: '附验证结论（有效 / 无效），无效需重新给出措施与计划完成日期',
  },
  引用调整: {
    label: '引用关联调整',
    trigger: '项目引用关系变化、替代条目登记或关联项目调整',
    requirement: '只调整引用 / 替代关系，不改技术内容，保留引用留痕',
  },
  纠错: {
    label: '纠错文字修订',
    trigger: '错别字、编号、单位、格式等非实质错误',
    requirement: '不改变技术结论，可简化评审，但必须留痕可追溯',
  },
  作废: {
    label: '作废',
    trigger: '结论被证伪、条目被替代或不再适用',
    requirement: '由批准人把关，登记替代条目；作废后条目进入终态并归档',
  },
};

/** 变更单状态：草稿 → 审批中 → 已批准 → 已生效（审批中被驳回 → 已驳回） */
export type FmeaChangeStatus = '草稿' | '审批中' | '已批准' | '已生效' | '已驳回';

export const FMEA_CHANGE_STATUSES: FmeaChangeStatus[] = ['草稿', '审批中', '已批准', '已生效', '已驳回'];

export const FMEA_CHANGE_STATUS_META: Record<FmeaChangeStatus, { label: string; hint: string }> = {
  草稿: { label: '草稿', hint: '变更申请已登记，尚未提交审批' },
  审批中: { label: '审批中', hint: '等待评审 / 批准，记录的修改尚未生效' },
  已批准: { label: '已批准', hint: '已批准，等待发布生效' },
  已生效: { label: '已生效', hint: '变更已生效，可作为审计依据' },
  已驳回: { label: '已驳回', hint: '审批未通过，可按意见修改后重新提交' },
};

/** 字段差异（字段 key + 中文标签 + 原值 / 新值，空值显示「空」） */
export interface FmeaChangeFieldDiff {
  key: string;
  label: string;
  before: string;
  after: string;
}

/** 变更单 */
export interface FmeaChange {
  id: string;
  /** 统一编号：CHG-{条目编号去掉 FM-}-{两位序号} */
  changeNo: string;
  /** 关联条目编号 */
  recordId: string;
  /** 变更类型（FMEA_CHANGE_TYPES 之一，缺失按「升版」） */
  type: string;
  /** 变更说明（必填） */
  summary: string;
  /** 影响范围（必填） */
  impact: string;
  status: FmeaChangeStatus;
  versionFrom: string;
  versionTo: string;
  fieldDiffs: FmeaChangeFieldDiff[];
  requestedBy: string;
  requestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  effectiveAt?: string;
  /** 驳回原因 / 审批意见 */
  note?: string;
}

/** 差异对比最多保留的字段条数 */
const MAX_DIFFS = 200;
/** 空值占位 */
const EMPTY_TEXT = '空';

/**
 * 不参与差异比较的非内容字段：
 * 状态、状态历史、图片（dataURL / 标记）、引用记录、统计类元数据。
 */
const IGNORED_DIFF_KEYS = new Set([
  'status',
  'statusHistory',
  'failureModeImage',
  'actionImage',
  'citations',
  'changes',
  'revision',
  'useCount',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
]);

/** 文本归一：折叠空白（含换行），用于比较与展示 */
function flatText(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 生成变更单编号：`CHG-{recordId 去掉 FM- 前缀}-{两位序号}`，
 * 序号按同一记录已有变更单的最大序号 +1（作废不回收，保证留痕连续）。
 */
export function nextChangeNo(recordId: string, changes: FmeaChange[]): string {
  const base = `CHG-${String(recordId || '').trim().replace(/^FM-/i, '')}`;
  let max = 0;
  for (const change of changes || []) {
    const no = String(change?.changeNo || '');
    if (!no.startsWith(`${base}-`)) continue;
    const n = Number(no.slice(base.length + 1));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${base}-${String(max + 1).padStart(2, '0')}`;
}

/**
 * 比较「原记录」与「编辑后的草稿」，按 FMEA_FIELDS 的中文标签输出字段差异。
 * 忽略 status / statusHistory / 图片 / 引用记录等非内容字段；最多 200 条。
 */
export function diffFmeaDraft(prev: FmeaRecord, next: FmeaDraft): FmeaChangeFieldDiff[] {
  const diffs: FmeaChangeFieldDiff[] = [];
  for (const field of FMEA_FIELDS) {
    if (diffs.length >= MAX_DIFFS) break;
    if (IGNORED_DIFF_KEYS.has(String(field.key))) continue;
    const before = flatText((prev as unknown as Record<string, unknown>)[field.key as string]);
    const after = flatText((next as unknown as Record<string, unknown>)[field.key as string]);
    if (before === after) continue;
    diffs.push({
      key: String(field.key),
      label: field.label,
      before: before || EMPTY_TEXT,
      after: after || EMPTY_TEXT,
    });
  }
  return diffs;
}

/** 发起变更单的输入（表单） */
export interface FmeaChangeInput {
  type?: string;
  summary: string;
  impact: string;
  /** 字段差异：编辑时自动计算，手工发起可留空 */
  fieldDiffs?: FmeaChangeFieldDiff[];
  note?: string;
}

/** 记录当前版本（缺 version 时按 revision 推导，与实际展示一致） */
function versionOf(record: FmeaRecord): string {
  return normalizeFmeaVersion(record.version) || deriveFmeaVersionFromRevision(record.revision);
}

/**
 * 生成草稿变更单（不改变记录内容）：
 * 写入申请人 / 申请时间、原版本 → 新版本、字段差异，
 * 编号按已有变更单顺延。
 */
export function createChange(
  record: FmeaRecord,
  actor: FmeaActor,
  input: FmeaChangeInput,
  nextVersion: string,
  now = new Date().toISOString(),
): FmeaChange {
  const changeNo = nextChangeNo(record.id, record.changes || []);
  const versionFrom = versionOf(record);
  return {
    id: changeNo,
    changeNo,
    recordId: record.id,
    type: FMEA_CHANGE_TYPES.includes(input.type as FmeaChangeType) ? String(input.type) : '升版',
    summary: String(input.summary || '').trim(),
    impact: String(input.impact || '').trim(),
    status: '草稿',
    versionFrom,
    versionTo: normalizeFmeaVersion(String(nextVersion || '')) || versionFrom,
    fieldDiffs: (input.fieldDiffs || []).slice(0, MAX_DIFFS),
    requestedBy: actor.username,
    requestedAt: now,
    note: input.note ? String(input.note).trim() : undefined,
  };
}

/** 流转结果：成功返回新的变更单（不改原对象），失败返回原因 */
export type FmeaChangeResult = { ok: true; change: FmeaChange } | { ok: false; reason: string };

/** 提交审批：草稿 / 已驳回 → 审批中（提交时间留待后续审计项，暂不入库） */
export function submitChange(
  change: FmeaChange,
  _actor: FmeaActor,
  _now = new Date().toISOString(),
): FmeaChangeResult {
  if (change.status !== '草稿' && change.status !== '已驳回') {
    return { ok: false, reason: `只有草稿或已驳回的变更单可以提交审批（当前：${change.status}）` };
  }
  // 重新提交：清掉上一轮驳回的评审痕迹，但保留驳回意见（note）作为审计依据
  return {
    ok: true,
    change: { ...change, status: '审批中', reviewedBy: undefined, reviewedAt: undefined },
  };
}

/** 批准：审批中 → 已批准 */
export function approveChange(
  change: FmeaChange,
  actor: FmeaActor,
  now = new Date().toISOString(),
): FmeaChangeResult {
  if (change.status !== '审批中') {
    return { ok: false, reason: `只有审批中的变更单可以批准（当前：${change.status}）` };
  }
  return {
    ok: true,
    change: { ...change, status: '已批准', approvedBy: actor.username, approvedAt: now },
  };
}

/** 驳回：审批中 → 已驳回（必须填写原因） */
export function rejectChange(
  change: FmeaChange,
  actor: FmeaActor,
  reason: string,
  now = new Date().toISOString(),
): FmeaChangeResult {
  if (change.status !== '审批中') {
    return { ok: false, reason: `只有审批中的变更单可以驳回（当前：${change.status}）` };
  }
  const note = String(reason || '').trim();
  if (!note) return { ok: false, reason: '请填写驳回原因' };
  return {
    ok: true,
    change: { ...change, status: '已驳回', reviewedBy: actor.username, reviewedAt: now, note },
  };
}

/** 生效：已批准 → 已生效 */
export function effectChange(
  change: FmeaChange,
  _actor: FmeaActor,
  now = new Date().toISOString(),
): FmeaChangeResult {
  if (change.status !== '已批准') {
    return { ok: false, reason: `只有已批准的变更单可以生效（当前：${change.status}）` };
  }
  return { ok: true, change: { ...change, status: '已生效', effectiveAt: now } };
}

/** 发起变更单：能编辑该记录即可发起 */
export function canRequestChange(record: FmeaRecord, actor: FmeaActor): boolean {
  return canEdit(record, actor);
}

/** 提交审批：申请人本人或库管理员 */
export function canSubmitChange(change: FmeaChange, actor: FmeaActor): boolean {
  return change.requestedBy === actor.username || resolveFmeaRole(actor) === '库管理员';
}

/** 批准：批准人或库管理员（评审人只能驳回，不能批准） */
export function canDecideChange(_change: FmeaChange | null, actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  return role === '批准人' || role === '库管理员';
}

/** 驳回：评审人 / 批准人 / 库管理员 */
export function canRejectChange(_change: FmeaChange | null, actor: FmeaActor): boolean {
  const role = resolveFmeaRole(actor);
  return role === '评审人' || role === '批准人' || role === '库管理员';
}

/**
 * 已发布条目的实质修改必须走变更单：
 * 已发布 / 应用中 / 待复审 / 已修订 四种状态返回 true。
 */
export function requiresChangeOrder(status: string): boolean {
  return status === 'published' || status === 'applied' || status === 'reviewDue' || status === 'revised';
}

/** 待批变更数（审批中） */
export function pendingChangeCount(changes?: FmeaChange[] | null): number {
  return (changes || []).filter((c) => c && c.status === '审批中').length;
}

/** 是否存在待批（审批中）变更单 */
export function hasPendingChange(changes?: FmeaChange[] | null): boolean {
  return pendingChangeCount(changes) > 0;
}

/** 解析单条变更单（字段缺失按默认值补齐，状态非法退回草稿） */
function normalizeChange(raw: unknown): FmeaChange | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const changeNo = str(obj.changeNo);
  const id = str(obj.id) || changeNo;
  if (!changeNo && !id) return null;
  const diffs = Array.isArray(obj.fieldDiffs)
    ? obj.fieldDiffs
        .filter((d) => d && typeof d === 'object')
        .map((d) => {
          const item = d as Record<string, unknown>;
          const key = str(item.key);
          return { key, label: str(item.label) || key, before: str(item.before), after: str(item.after) };
        })
        .filter((d) => !!d.key)
    : [];
  const status = (FMEA_CHANGE_STATUSES as string[]).includes(str(obj.status))
    ? (str(obj.status) as FmeaChangeStatus)
    : '草稿';
  return {
    id,
    changeNo: changeNo || id,
    recordId: str(obj.recordId),
    type: str(obj.type) || '升版',
    summary: str(obj.summary),
    impact: str(obj.impact),
    status,
    versionFrom: str(obj.versionFrom),
    versionTo: str(obj.versionTo),
    fieldDiffs: diffs.slice(0, MAX_DIFFS),
    requestedBy: str(obj.requestedBy),
    requestedAt: str(obj.requestedAt),
    reviewedBy: str(obj.reviewedBy) || undefined,
    reviewedAt: str(obj.reviewedAt) || undefined,
    approvedBy: str(obj.approvedBy) || undefined,
    approvedAt: str(obj.approvedAt) || undefined,
    effectiveAt: str(obj.effectiveAt) || undefined,
    note: str(obj.note) || undefined,
  };
}

/**
 * 解析变更单数组：兼容 JSON 字符串（Parquet JSON 列）与数组两种形态；
 * 旧记录缺该字段 / 内容损坏时返回空数组，不抛错。
 */
export function parseFmeaChanges(raw: unknown): FmeaChange[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map(normalizeChange)
    .filter((c): c is FmeaChange => !!c);
}
