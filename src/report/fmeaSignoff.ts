/**
 * 审核 / 批准两级签核（《FMEA 库建立策略》9.4「审批流与职责分离」）
 *
 * 状态机仍是 草稿 → 评审中 → 已发布；「评审中」内部拆成两步：
 *   ① 评审人「审核」→ ② 批准人「批准」，批准同时发布。
 * 每次签核都记录版本、时间、意见和电子签名串，随记录一起落盘（旧记录按空数组兼容）。
 * 只有最近一次「提交评审」之后的签核才算作本周期结果：打回草稿后重提需重新签核。
 */
import type { FmeaRecord, FmeaStatus } from './fmea';

/** 签核等级：先审核、后批准 */
export type FmeaSignoffLevel = '审核' | '批准';
export const FMEA_SIGNOFF_LEVELS: FmeaSignoffLevel[] = ['审核', '批准'];

/** 一条签核记录 */
export interface FmeaSignoff {
  level: FmeaSignoffLevel;
  /** 操作人账号（username） */
  by: string;
  /** 操作人展示名 */
  byDisplay: string;
  /** 签核时间（ISO） */
  at: string;
  /** 审批意见（可空） */
  opinion: string;
  /** 签核时的条目版本，便于核对「哪个版本被批的」 */
  version: string;
  /** 电子签名串（编号@版本#等级:操作人:时间），人眼可核对，也便于后续做哈希锚点 */
  signature: string;
}

/** 电子签名串 */
export function signoffSignature(input: {
  id: string;
  version: string;
  level: FmeaSignoffLevel;
  by: string;
  at: string;
}): string {
  return `${input.id || ''}@${input.version || ''}#${input.level}:${input.by || ''}:${input.at || ''}`;
}

/** 解析签核数组：兼容 JSON 字符串 / 数组，非法项直接丢弃，不报错 */
export function parseFmeaSignoffs(raw: unknown): FmeaSignoff[] {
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
  const out: FmeaSignoff[] = [];
  for (const item of list) {
    const rec = item as Partial<FmeaSignoff> | null;
    if (!rec || typeof rec !== 'object') continue;
    const level = rec.level;
    if (level !== '审核' && level !== '批准') continue;
    const by = String(rec.by || '').trim();
    const at = String(rec.at || '').trim();
    if (!by || !at) continue;
    const version = String(rec.version || '').trim();
    out.push({
      level,
      by,
      byDisplay: String(rec.byDisplay || by).trim(),
      at,
      opinion: String(rec.opinion || ''),
      version,
      // 旧数据没有签名串时按同口径补算，保证签名始终可核对
      signature:
        String(rec.signature || '').trim() ||
        signoffSignature({ id: '', version, level, by, at }),
    });
  }
  return out;
}

/** 生成一条签核记录 */
export function newFmeaSignoff(input: {
  id: string;
  version: string;
  level: FmeaSignoffLevel;
  username: string;
  displayName?: string;
  at?: string;
  opinion?: string;
}): FmeaSignoff {
  const at = input.at || new Date().toISOString();
  const version = String(input.version || '').trim();
  return {
    level: input.level,
    by: input.username,
    byDisplay: input.displayName || input.username,
    at,
    opinion: String(input.opinion || '').trim(),
    version,
    signature: signoffSignature({ id: input.id, version, level: input.level, by: input.username, at }),
  };
}

/**
 * 本评审周期起点：最近一次「提交评审」（转入 review）的时间。
 * 没有流转历史时返回空串（视为全部签核都有效，兼容手工构造的数据）。
 */
export function signoffCycleStart(record: Pick<FmeaRecord, 'statusHistory'>): string {
  const history = Array.isArray(record.statusHistory) ? record.statusHistory : [];
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    if (!h) continue;
    if (h.to === 'review' && h.from !== 'review') return String(h.at || '');
  }
  return '';
}

/** 两级签核状态 */
export interface FmeaSignoffState {
  /** 本周期审核签核（无则 null） */
  review: FmeaSignoff | null;
  /** 本周期批准签核（无则 null） */
  approve: FmeaSignoff | null;
  /** 待办步骤：评审中才有；null 表示无需签核或已完成 */
  pending: FmeaSignoffLevel | null;
  /** 本周期提交评审时间 */
  submittedAt: string;
}

/** 计算两级签核状态（只看最近一次提交评审之后的签核） */
export function signoffState(
  record: Pick<FmeaRecord, 'status' | 'statusHistory' | 'signoffs'>,
): FmeaSignoffState {
  const submittedAt = signoffCycleStart(record);
  const list = (Array.isArray(record.signoffs) ? record.signoffs : []).filter(
    (s) => !!s && (!submittedAt || String(s.at || '') >= submittedAt),
  );
  const review = [...list].reverse().find((s) => s.level === '审核') || null;
  const approve = [...list].reverse().find((s) => s.level === '批准') || null;
  const status = (record.status || 'draft') as FmeaStatus;
  const pending: FmeaSignoffLevel | null =
    status === 'review' ? (!review ? '审核' : !approve ? '批准' : null) : null;
  return { review, approve, pending, submittedAt };
}

/** 是否已完成两级签核（发布硬条件） */
export function isSignoffComplete(
  record: Pick<FmeaRecord, 'status' | 'statusHistory' | 'signoffs'>,
): boolean {
  const st = signoffState(record);
  return !!st.review && !!st.approve;
}
