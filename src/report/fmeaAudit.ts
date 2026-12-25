/**
 * FMEA 字段级审计日志（《FMEA 库建立策略》9.5「审计日志」）
 *
 * 创建 / 修改 / 流转 / 引用 / 导出 / 变更审批 / 权限调整都在条目上追加一条留痕：
 * 时间、操作人、动作、版本、字段（原值 → 新值）、备注；入库按时间正序，界面按倒序展示。
 *
 * 说明：日志随卡片 Parquet 一起保存（auditJson 列），可被有写权限的人覆盖，
 * 不是不可篡改的独立审计库；独立审计文件与签名校验留待后续项。
 */
import { FMEA_STATUS_META, type FmeaDraft, type FmeaRecord, type FmeaStatus } from './fmea';
import { diffFmeaDraft } from './fmeaChanges';
import type { FmeaActor } from './fmeaPermissions';

/** 审计动作（内容 / 流程 / 使用 / 管理 四类） */
export const FMEA_AUDIT_ACTIONS = [
  '创建',
  '修改',
  '提交评审',
  '评审通过',
  '打回',
  '发布',
  '应用',
  '待复审',
  '升版',
  '作废',
  '归档',
  '引用',
  '导出',
  '变更申请',
  '变更审批',
  '变更生效',
  '变更驳回',
  '权限变更',
] as const;

export type FmeaAuditAction = (typeof FMEA_AUDIT_ACTIONS)[number];

/** 动作类别：内容（改了什么）/ 流程（状态流转）/ 使用（引用导出）/ 管理（变更单与权限） */
export type FmeaAuditCategory = '内容' | '流程' | '使用' | '管理';

/** 动作元数据：展示名 + 配色类别 */
export const FMEA_AUDIT_ACTION_META: Record<
  FmeaAuditAction,
  { label: string; category: FmeaAuditCategory }
> = {
  创建: { label: '创建', category: '内容' },
  修改: { label: '修改', category: '内容' },
  升版: { label: '升版', category: '内容' },
  提交评审: { label: '提交评审', category: '流程' },
  评审通过: { label: '评审通过', category: '流程' },
  打回: { label: '打回', category: '流程' },
  发布: { label: '发布', category: '流程' },
  应用: { label: '应用', category: '流程' },
  待复审: { label: '待复审', category: '流程' },
  作废: { label: '作废', category: '流程' },
  归档: { label: '归档', category: '流程' },
  引用: { label: '引用', category: '使用' },
  导出: { label: '导出', category: '使用' },
  变更申请: { label: '变更申请', category: '管理' },
  变更审批: { label: '变更审批', category: '管理' },
  变更生效: { label: '变更生效', category: '管理' },
  变更驳回: { label: '变更驳回', category: '管理' },
  权限变更: { label: '权限变更', category: '管理' },
};

/** 类别 → 样式后缀（.fmea-audit-chip.<tone>，沿用现有配色） */
const CATEGORY_TONE: Record<FmeaAuditCategory, string> = {
  内容: 'content',
  流程: 'flow',
  使用: 'use',
  管理: 'mgmt',
};

/** 查动作元数据：未知动作按「内容」类展示 */
export function auditActionMeta(action: string): {
  label: string;
  category: FmeaAuditCategory;
  tone: string;
} {
  const hit = FMEA_AUDIT_ACTION_META[action as FmeaAuditAction];
  if (hit) return { label: hit.label, category: hit.category, tone: CATEGORY_TONE[hit.category] };
  return { label: String(action || '—'), category: '内容', tone: CATEGORY_TONE['内容'] };
}

/** 单条审计记录（追加，不覆盖） */
export interface FmeaAuditEntry {
  id: string;
  at: string; // ISO 时间
  by: string; // 操作人（display name 或 username）
  action: string; // FMEA_AUDIT_ACTIONS 之一
  version?: string; // 操作时的条目版本
  field?: string; // 字段 key（逐字段修改 / 状态变更时有值）
  fieldLabel?: string; // 字段中文名
  before?: string; // 原值（空值显示「空」）
  after?: string; // 新值
  note?: string; // 备注：变更单号 / 引用项目 / 批量说明等
}

/** 每张卡片保留的审计条数上限（超出裁剪最早的记录） */
export const FMEA_AUDIT_CAP = 500;

/** 逐字段修改条目上限（与变更单字段差异上限一致） */
export const MAX_FIELD_AUDIT = 200;

/** 空值占位（与变更单差异展示保持一致） */
const EMPTY_TEXT = '空';

/** 审计 id 自增序号：同一毫秒内的多条记录也能区分 */
let auditSeq = 0;

function nextAuditId(at: string, action: string): string {
  auditSeq += 1;
  return `${at}#${action}#${auditSeq}`;
}

/** 操作人：允许直接传姓名，也允许传权限主体 */
function actorName(actor: FmeaActor | string | null | undefined): string {
  if (!actor) return '';
  if (typeof actor === 'string') return actor.trim();
  return String(actor.username || '').trim();
}

/** 新建条目的输入（id 由模块统一生成） */
export interface FmeaAuditInput {
  at?: string;
  by: string;
  action: string;
  version?: string;
  field?: string;
  fieldLabel?: string;
  before?: string;
  after?: string;
  note?: string;
}

/** 规范化文本：去首尾空白，空串返回 undefined */
function text(v: unknown): string | undefined {
  const s = String(v ?? '').trim();
  return s ? s : undefined;
}

/** 生成一条审计记录（补 id / 时间 / 动作兜底） */
export function newAuditEntry(input: FmeaAuditInput): FmeaAuditEntry {
  const at = text(input.at) || new Date().toISOString();
  const action = text(input.action) || '修改';
  return {
    id: nextAuditId(at, action),
    at,
    by: String(input.by || '').trim(),
    action,
    version: text(input.version),
    field: text(input.field),
    fieldLabel: text(input.fieldLabel),
    before: text(input.before),
    after: text(input.after),
    note: text(input.note),
  };
}

/** 可携带审计日志的记录（最小结构，便于单测构造） */
export interface FmeaAuditHolder {
  auditLog?: FmeaAuditEntry[] | null;
}

/**
 * 追加审计记录并裁剪：超过 cap 时丢弃最早的记录，返回新数组（不改原数组）。
 */
export function appendAudit(
  record: FmeaAuditHolder | null | undefined,
  entries: FmeaAuditEntry | FmeaAuditEntry[] | null | undefined,
  cap = FMEA_AUDIT_CAP,
): FmeaAuditEntry[] {
  const limit = Number.isFinite(cap) && cap > 0 ? Math.trunc(cap) : FMEA_AUDIT_CAP;
  const base = Array.isArray(record?.auditLog) ? (record.auditLog as FmeaAuditEntry[]) : [];
  const add = (Array.isArray(entries) ? entries : [entries]).filter(
    (e): e is FmeaAuditEntry => !!e && typeof e === 'object',
  );
  const merged = [...base, ...add];
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

/**
 * 逐字段「修改」条目：复用变更单的差异算法（同一套忽略字段与字段中文名），
 * 空值显示「空」，最多 limit 条（默认 200）。
 */
export function diffAuditEntries(
  prev: FmeaRecord,
  next: FmeaDraft,
  actor: FmeaActor | string,
  at = new Date().toISOString(),
  limit = MAX_FIELD_AUDIT,
): FmeaAuditEntry[] {
  const by = actorName(actor);
  const max = Number.isFinite(limit) && limit >= 0 ? Math.trunc(limit) : MAX_FIELD_AUDIT;
  return diffFmeaDraft(prev, next)
    .slice(0, max)
    .map((d) =>
      newAuditEntry({
        at,
        by,
        action: '修改',
        field: d.key,
        fieldLabel: d.label,
        before: d.before || EMPTY_TEXT,
        after: d.after || EMPTY_TEXT,
      }),
    );
}

/** 特定流转对的动作（其余按目标状态归类） */
const TRANSITION_ACTIONS: Record<string, FmeaAuditAction> = {
  'draft>review': '提交评审',
  'review>published': '发布',
  'review>draft': '打回',
  'published>applied': '应用',
};

/** 状态 → 展示名（未知状态保留原文） */
function statusLabel(status: string): string {
  return FMEA_STATUS_META[status as FmeaStatus]?.label || status || '—';
}

/**
 * 状态流转 → 审计条目：
 * 草稿→评审 提交评审；评审→发布 发布；评审→草稿 打回；发布→应用 应用；
 * 目标为待复审 / 作废 / 归档 / 升版 时按目标归类；其余用「修改」。
 */
export function auditEntryFromStatus(
  from: string,
  to: string,
  actor: FmeaActor | string,
  at = new Date().toISOString(),
  note?: string,
  version?: string,
): FmeaAuditEntry {
  const fromKey = String(from || '');
  const toKey = String(to || '');
  const action: FmeaAuditAction =
    TRANSITION_ACTIONS[`${fromKey}>${toKey}`] ||
    (toKey === 'review'
      ? '提交评审' // 待复审 / 已修订 / 归档 → 重新评审，同样记为提交评审
      : toKey === 'reviewDue'
        ? '待复审'
        : toKey === 'voided'
          ? '作废'
          : toKey === 'archived'
            ? '归档'
            : toKey === 'revised'
              ? '升版'
              : '修改');
  return newAuditEntry({
    at,
    by: actorName(actor),
    action,
    version,
    field: 'status',
    fieldLabel: '状态',
    before: statusLabel(fromKey),
    after: statusLabel(toKey),
    note,
  });
}

/** 解析单条审计记录（缺字段按默认值补齐，完全无法识别时丢弃） */
function normalizeAuditEntry(raw: unknown, index: number): FmeaAuditEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const action = str(obj.action);
  const at = str(obj.at);
  if (!action && !at) return null;
  return {
    id: str(obj.id) || `${at || 'unknown'}#${index}`,
    at,
    by: str(obj.by),
    action: action || '修改',
    version: str(obj.version) || undefined,
    field: str(obj.field) || undefined,
    fieldLabel: str(obj.fieldLabel) || undefined,
    before: str(obj.before) || undefined,
    after: str(obj.after) || undefined,
    note: str(obj.note) || undefined,
  };
}

/**
 * 解析审计数组：兼容 JSON 字符串（Parquet JSON 列）与数组两种形态；
 * 旧记录缺该字段 / 内容损坏时返回空数组，不抛错。
 */
export function parseFmeaAudit(raw: unknown): FmeaAuditEntry[] {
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
    .map(normalizeAuditEntry)
    .filter((e): e is FmeaAuditEntry => !!e);
}

/** ISO 时间 → YYYY-MM-DD HH:mm（界面统一展示口径） */
export function formatAuditTime(at?: string): string {
  return at ? at.replace('T', ' ').slice(0, 16) : '—';
}

/** 审计筛选条件：动作（all / 空 = 全部）+ 关键字（操作人 / 字段 / 备注 / 版本） */
export interface FmeaAuditFilter {
  action?: string;
  keyword?: string;
}

/** 按动作与关键字筛选（关键字不区分大小写，命中任一展示字段即保留） */
export function filterAudit(
  entries: FmeaAuditEntry[],
  filter: FmeaAuditFilter = {},
): FmeaAuditEntry[] {
  const action = String(filter.action || '').trim();
  const keyword = String(filter.keyword || '').trim().toLowerCase();
  return (entries || []).filter((e) => {
    if (!e) return false;
    if (action && action !== 'all' && e.action !== action) return false;
    if (!keyword) return true;
    return [e.action, e.by, e.field, e.fieldLabel, e.note, e.before, e.after, e.version].some((v) =>
      String(v ?? '').toLowerCase().includes(keyword),
    );
  });
}
