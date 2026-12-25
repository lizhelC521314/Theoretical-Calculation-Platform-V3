/**
 * 导出审批、水印与批量导出登记（《FMEA 库建立策略》9.x「外发控制」/ 12.4-6）
 *
 * 规则：
 *   1. 每次导出都登记（谁、何时、导出了哪些条目、密级、用途、接收方），可审计；
 *   2. 含「秘密 / 机密」条目、或批量 ≥ 20 条 → 登记为「待复核」，由库管理员 / 批准人复核；
 *   3. 导出文件追加水印块（# 开头的注释行，回导时自动跳过），载明来源、导出人、时间、密级、用途与接办方。
 * 本文件只放纯函数，便于单测。
 */

/** 导出用途选项（登记时必选其一或填自定义） */export const EXPORT_PURPOSES = ['项目评审', '设计输入', '供应商交流', '质量分析', '培训教材', '其他'];

/** 触发复核的批量阈值（条） */
export const EXPORT_APPROVAL_BATCH = 20;

/** 触发复核的密级 */
const APPROVAL_LEVELS = ['秘密', '机密'];

/** 密级由低到高（用于取最高密级） */
const LEVEL_RANK: Record<string, number> = { 公开: 1, 内部: 2, 秘密: 3, 机密: 4 };

/** 水印行前缀：CSV 回导时按该前缀跳过 */
export const WATERMARK_PREFIX = '#';

/** 水印元信息 */
export interface ExportWatermarkMeta {
  /** 导出人（显示名 + 账号） */
  by: string;
  /** 导出时间（ISO） */
  at: string;
  /** 本次导出涉及的最高密级 */
  confidentiality: string;
  /** 平台标识（名称 + 版本） */
  platform: string;
  /** 导出类型：单条 / 所选条目 / 工作表 / 历史版本 / KPI */
  kind: string;
  /** 导出用途 */
  purpose: string;
  /** 接收方 */
  recipient: string;
}

/** 导出登记（落盘在应用数据里，供库管理员复核） */
export interface FmeaExportLog {
  id: string;
  at: string;
  by: string;
  kind: string;
  count: number;
  ids: string[];
  maxConfidentiality: string;
  purpose: string;
  recipient: string;
  /** 是否需要复核（秘密/机密或大批量） */
  needsApproval: boolean;
  /** 待复核 / 已批准 / 已驳回 / 已登记 */
  status: string;
}

/** 参与导出的条目最小信息（策略字段用字符串，兼容旧数据） */
interface Exportable {
  id?: string;
  confidentiality?: string;
}

/** 取一批条目的最高密级（识别不了按「内部」） */
export function maxConfidentialityOf(records: Array<{ confidentiality?: string }>): string {
  let level = '';
  let rank = 0;
  for (const rec of records || []) {
    const cur = String(rec?.confidentiality || '').trim();
    const r = LEVEL_RANK[cur] || 0;
    if (r > rank) {
      rank = r;
      level = cur;
    }
  }
  return level || '内部';
}

/** 是否需要复核：含秘密/机密，或批量条数达到阈值 */
export function exportNeedsApproval(
  records: Exportable[],
  options: { batchLimit?: number } = {},
): { required: boolean; reason: string } {
  const limit = Math.max(1, Math.trunc(options.batchLimit ?? EXPORT_APPROVAL_BATCH));
  const level = maxConfidentialityOf(records);
  if (APPROVAL_LEVELS.includes(level)) {
    return { required: true, reason: `含「${level}」级条目，需库管理员复核` };
  }
  if ((records || []).length >= limit) {
    return { required: true, reason: `批量导出 ${(records || []).length} 条（≥ ${limit} 条），需库管理员复核` };
  }
  return { required: false, reason: '' };
}

/** 水印块（CSV 注释行，回导时跳过） */
export function watermarkLines(meta: ExportWatermarkMeta): string[] {
  const at = String(meta.at || '').replace('T', ' ').slice(0, 16);
  return [
    `${WATERMARK_PREFIX} ══════ 导出水印 ══════`,
    `${WATERMARK_PREFIX} 来源：${meta.platform}｜导出类型：${meta.kind}`,
    `${WATERMARK_PREFIX} 导出人：${meta.by}｜导出时间：${at}`,
    `${WATERMARK_PREFIX} 最高密级：${meta.confidentiality}｜用途：${meta.purpose}｜接收方：${meta.recipient}`,
    `${WATERMARK_PREFIX} 本文件仅供内部使用，禁止外传；导出行为已登记留痕`,
  ];
}

/** 去掉已有水印块（避免重复追加） */
export function stripExportWatermark(csv: string): string {
  return String(csv || '')
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(WATERMARK_PREFIX))
    .join('\r\n')
    .replace(/(\r\n)+$/, '');
}

/** 追加水印块（幂等：先去掉旧水印再追加） */
export function withExportWatermark(csv: string, meta: ExportWatermarkMeta): string {
  const body = stripExportWatermark(csv);
  return `${body}\r\n${watermarkLines(meta).join('\r\n')}\r\n`;
}

/** 生成导出登记（id 由主进程补） */
export function buildExportLog(
  meta: ExportWatermarkMeta,
  records: Exportable[],
): Omit<FmeaExportLog, 'id'> {
  const { required } = exportNeedsApproval(records);
  return {
    at: meta.at || new Date().toISOString(),
    by: meta.by,
    kind: meta.kind,
    count: (records || []).length,
    ids: (records || []).map((r) => String(r?.id || '')).filter(Boolean).slice(0, 200),
    maxConfidentiality: maxConfidentialityOf(records),
    purpose: meta.purpose,
    recipient: meta.recipient,
    needsApproval: required,
    status: required ? '待复核' : '已登记',
  };
}

/** 待复核条数（工具条徽标用） */
export function countPendingExportLogs(logs: FmeaExportLog[]): number {
  return (logs || []).filter((l) => l.status === '待复核').length;
}
