/**
 * FMEA 家族层复用与模板化（《FMEA 库建立策略》3.2「家族层」、6.4「复用流程」）
 *
 * 家族层做「骨架复用」：新项目按族检索，复制家族层骨架（失效链 / 措施 / 设计规避）
 * 后在项目层或案例层本地化；每一次复用都登记一条复用关系
 * （引用 / 改编 / 替代 / 案例来源 / 措施对应），既能回溯来源，也能统计复用率。
 * 基础层模板供新建条目套用，模板本身不被改写。
 *
 * 本文件只放与界面无关的纯函数（关系类型 / 解析 / 派生 / 权限 / 统计），便于单测。
 */
import {
  DEFAULT_FMEA_VERSION,
  FMEA_SCHEMA,
  type FmeaConfidentiality,
  type FmeaEntryType,
  type FmeaLayer,
  type FmeaRecord,
} from './fmea';
import { newAuditEntry, type FmeaAuditEntry } from './fmeaAudit';
import {
  canCreate,
  canSetConfidentiality,
  canView,
  resolveClearance,
  resolveFmeaRole,
  type FmeaActor,
} from './fmeaPermissions';

/** 复用关系类型（策略表 6-3：引用 / 改编 / 替代 / 案例来源 / 措施对应） */
export const FMEA_REUSE_RELATION_TYPES = ['引用', '改编', '替代', '案例来源', '措施对应'] as const;

export type FmeaReuseRelationType = (typeof FMEA_REUSE_RELATION_TYPES)[number];

/** 关系类型说明：什么时候用（表单下拉提示与卡片标题共用） */
export const FMEA_REUSE_RELATION_META: Record<
  FmeaReuseRelationType,
  { label: string; hint: string }
> = {
  引用: { label: '引用', hint: '直接引用来源条目的失效链与措施，本地不改写内容' },
  改编: { label: '改编', hint: '复用骨架后按本项目工况改写失效链与评分（最常用）' },
  替代: { label: '替代', hint: '本条替代来源条目：来源已作废或退役，登记替代关系' },
  案例来源: { label: '案例来源', hint: '以来源案例作为事实依据，本条记录本项目的实施结果' },
  措施对应: { label: '措施对应', hint: '只对应来源条目的措施骨架，失效链另行编写' },
};

/** 派生目标层级：家族层只向下派生到项目层 / 案例层，不反向回写基础层 */
export const FMEA_REUSE_TARGET_LAYERS: FmeaLayer[] = ['项目层', '案例层'];

/** 复用关系（一条 = 来源条目 → 派生的目标条目） */
export interface FmeaReuseLink {
  id: string;
  /** 关系类型（FMEA_REUSE_RELATION_TYPES 之一，缺失按「引用」） */
  relationType: string;
  /** 来源条目编号（家族层 / 基础层模板 / 案例） */
  sourceId: string;
  /** 来源条目被复用时的版本号 Vx.y */
  sourceVersion: string;
  /** 派生 / 引用出来的目标条目编号 */
  targetId: string;
  /** 目标条目编号版本（登记时可为空） */
  targetVersion?: string;
  createdAt: string;
  createdBy: string;
  /** 复用说明：本地化了什么 / 为什么这样改 */
  note?: string;
}

/** 关系类型归一：未知值按「引用」处理 */
export function normalizeReuseRelationType(value: unknown): FmeaReuseRelationType {
  const v = String(value || '').trim();
  return (FMEA_REUSE_RELATION_TYPES as readonly string[]).includes(v)
    ? (v as FmeaReuseRelationType)
    : '引用';
}

/** 解析单条复用关系（缺字段按默认值补齐，完全无法识别时丢弃） */
function normalizeReuseLink(raw: unknown, index: number): FmeaReuseLink | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const sourceId = str(obj.sourceId).trim();
  const targetId = str(obj.targetId).trim();
  if (!sourceId && !targetId) return null;
  const createdAt = str(obj.createdAt);
  return {
    id: str(obj.id) || `${sourceId || 'unknown'}->${targetId || 'unknown'}#${index}`,
    relationType: normalizeReuseRelationType(obj.relationType),
    sourceId,
    sourceVersion: str(obj.sourceVersion),
    targetId,
    targetVersion: str(obj.targetVersion) || undefined,
    createdAt,
    createdBy: str(obj.createdBy),
    note: str(obj.note) || undefined,
  };
}

/**
 * 解析复用关系数组：兼容 JSON 字符串（Parquet JSON 列）与数组两种形态；
 * 旧记录缺该字段 / 内容损坏时返回空数组，不抛错。
 */
export function parseFmeaReuse(raw: unknown): FmeaReuseLink[] {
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
    .map(normalizeReuseLink)
    .filter((l): l is FmeaReuseLink => !!l);
}

/** 可携带复用关系的记录（最小结构，便于 UI 与单测构造） */
export interface FmeaReuseHolder {
  id?: string;
  reuseLinks?: FmeaReuseLink[] | null;
}

/** 记录上的复用关系（旧对象可能没有该字段） */
function linksOf(record: FmeaReuseHolder | null | undefined): FmeaReuseLink[] {
  return Array.isArray(record?.reuseLinks) ? (record!.reuseLinks as FmeaReuseLink[]) : [];
}

/** 是否计入「被复用」统计：排除自引用与空链接 */
function isCountableLink(link: FmeaReuseLink | null | undefined): link is FmeaReuseLink {
  return !!link && !!link.sourceId && link.sourceId !== link.targetId;
}

/** 被复用的派生条目（记录 + 那条复用关系） */
export interface FmeaReusedHit {
  record: FmeaRecord;
  link: FmeaReuseLink;
}

/**
 * 扫描库内其他条目，找出派生 / 引用本条的条目（按关系登记时间倒序）。
 * 只统计 sourceId = 本条编号且 targetId ≠ 本条编号的关系。
 */
export function reusedByOf(records: FmeaRecord[], sourceId: string): FmeaReusedHit[] {
  const id = String(sourceId || '').trim();
  if (!id) return [];
  const hits: FmeaReusedHit[] = [];
  for (const rec of records || []) {
    if (!rec) continue;
    for (const link of linksOf(rec)) {
      if (!isCountableLink(link) || link.sourceId !== id) continue;
      hits.push({ record: rec, link });
    }
  }
  return hits.sort((a, b) => String(b.link.createdAt || '').localeCompare(String(a.link.createdAt || '')));
}

/** 统计某条来源条目被其他条目复用的次数（按 reuseLinks.sourceId） */
export function countReusedBy(records: FmeaRecord[], sourceId: string): number {
  const id = String(sourceId || '').trim();
  if (!id) return 0;
  let n = 0;
  for (const rec of records || []) {
    for (const link of linksOf(rec)) {
      if (isCountableLink(link) && link.sourceId === id) n++;
    }
  }
  return n;
}

/** 全库复用次数统计表（编号 → 被复用次数），列表徽标与顶部统计共用 */
export function countReusedMap(records: FmeaRecord[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const rec of records || []) {
    for (const link of linksOf(rec)) {
      if (!isCountableLink(link)) continue;
      map[link.sourceId] = (map[link.sourceId] || 0) + 1;
    }
  }
  return map;
}

/** 复用来源条目（权限判定只看这几个字段） */
export type FmeaReuseSource = Pick<
  FmeaRecord,
  'layer' | 'entryType' | 'confidentiality' | 'status' | 'createdBy'
>;

/**
 * 是否可把该条目作为复用来源：源条目需可查看，且可新建条目；
 * 库管理员 / 家族负责人可复用任意可见条目，
 * 其他角色只能用家族层、基础层或模板类条目（骨架复用，不改源条目）。
 */
export function canReuseSource(record: FmeaReuseSource, actor: FmeaActor): boolean {
  if (!canView(record, actor)) return false;
  if (!canCreate(actor)) return false;
  const role = resolveFmeaRole(actor);
  if (role === '库管理员' || role === '家族负责人') return true;
  return record.layer === '家族层' || record.layer === '基础层' || record.entryType === '模板';
}

/** 是否可套用该模板新建条目：模板对可创建者一律开放（可查看前提下） */
export function canCreateFromTemplate(template: FmeaReuseSource, actor: FmeaActor): boolean {
  if (!canCreate(actor)) return false;
  return canView(template, actor);
}

/** 是否是「骨架条目」：家族层或模板（详情页展示派生入口） */
export function isReuseSource(record: Pick<FmeaRecord, 'layer' | 'entryType'>): boolean {
  return record.layer === '家族层' || record.entryType === '模板';
}

/** 是否可当模板套用：模板类条目或基础层条目 */
export function isTemplateSource(record: Pick<FmeaRecord, 'layer' | 'entryType'>): boolean {
  return record.entryType === '模板' || record.layer === '基础层';
}

/** 从来源条目派生的选项（「从此条目派生」对话框 / 「从模板新建」） */
export interface FmeaReuseOptions {
  /** 目标层级：项目层 / 案例层 */
  layer: FmeaLayer;
  /** 目标条目类型：默认沿用来源类型 */
  entryType: FmeaEntryType;
  /** 复用关系类型 */
  relationType: string;
  /** 复用说明（可空） */
  note?: string;
  /** 关联项目 / 型号（缺省沿用来源） */
  linkedProject?: string;
  /** 目标密级（不得高于操作者密级，缺省「内部」） */
  confidentiality?: FmeaConfidentiality;
}

/**
 * 基于来源条目派生一条新草稿（《FMEA 库建立策略》6.4）：
 * - 复制失效链 / 评分 / 措施骨架 / 管理字段，便于新项目直接本地化；
 * - 重置编号、状态（草稿）、版本（V0.1）、修订号、状态历史、变更单、引用记录；
 * - 清空执行类字段（实际完成 / 关闭 / 措施状态 / 验证结果 / 实际措施 / 措施后评分）；
 * - reuseLinks 记一条来源关系，审计日志记「创建」+「引用」各一条。
 * 目标密级高于操作者密级时按操作者密级封顶（主进程另有同样的兜底校验）。
 */
export function buildReusedDraft(
  source: FmeaRecord,
  actor: FmeaActor,
  options: FmeaReuseOptions,
  newId: string,
  now = new Date().toISOString(),
): FmeaRecord {
  const id = String(newId || '').trim();
  const sourceId = String(source.id || '').trim();
  const sourceVersion = String(source.version || '').trim() || DEFAULT_FMEA_VERSION;
  const relationType = normalizeReuseRelationType(options.relationType);
  const by = String(actor.username || '').trim();
  const wanted = options.confidentiality || '内部';
  const confidentiality = canSetConfidentiality(wanted, actor) ? wanted : resolveClearance(actor);
  const linkedProject =
    options.linkedProject === undefined ? source.linkedProject : String(options.linkedProject || '').trim();
  const note = String(options.note || '').trim();

  const reuseLink: FmeaReuseLink = {
    id: `${sourceId}->${id}`,
    relationType,
    sourceId,
    sourceVersion,
    targetId: id,
    targetVersion: DEFAULT_FMEA_VERSION,
    createdAt: now,
    createdBy: by,
    note: note || undefined,
  };

  // 审计日志（《FMEA 库建立策略》9.5）：派生即写「创建」+「引用」，关系类型与来源版本一并留痕
  const auditLog: FmeaAuditEntry[] = [
    newAuditEntry({
      at: now,
      by,
      action: '创建',
      version: DEFAULT_FMEA_VERSION,
      note: `派生新建（${options.layer} · ${options.entryType}）`,
    }),
    newAuditEntry({
      at: now,
      by,
      action: '引用',
      version: DEFAULT_FMEA_VERSION,
      field: 'reuseLinks',
      fieldLabel: '复用关系',
      after: relationType,
      note: `${relationType}自 ${sourceId} ${sourceVersion}${note ? `：${note}` : ''}`,
    }),
  ];

  return {
    schema: FMEA_SCHEMA,
    id,
    system: source.system,
    machine: source.machine,
    part: source.part,
    title: source.title,
    productCategory: source.productCategory,
    productSubCategory: source.productSubCategory,
    material: source.material,
    failureMode: source.failureMode,
    failureCode: source.failureCode,
    // 图片是来源条目的证据，派生草稿重新上传
    failureModeImage: '',
    failureEffect: source.failureEffect,
    failureCause: source.failureCause,
    preventionControl: source.preventionControl,
    detectionControl: source.detectionControl,
    failureCategory: source.failureCategory,
    causeCategory: source.causeCategory,
    causeCode: source.causeCode,
    // AP / RPN 与复制的 S/O/D 保持一致
    apLevel: source.apLevel,
    rpn: source.rpn,
    failureModeMaster: source.failureModeMaster,
    failureCauseMaster: source.failureCauseMaster,
    failureEffectMaster: source.failureEffectMaster,
    riskLevel: source.riskLevel,
    severity: source.severity,
    occurrence: source.occurrence,
    detection: source.detection,
    rationale: source.rationale,
    // 措施后评分是来源条目的验证证据，派生草稿不继承
    severityBefore: '',
    occurrenceBefore: '',
    detectionBefore: '',
    action: source.action,
    // 实际措施 / 验证状态属于执行结果，清空后由本项目回填
    measureActual: '',
    measureType: source.measureType,
    verificationStatus: '',
    designGuide: source.designGuide,
    conclusion: source.conclusion,
    keywords: source.keywords,
    actionImage: '',
    remark: source.remark,
    owner: source.owner,
    recordDate: source.recordDate,
    layer: options.layer,
    entryType: options.entryType,
    methodVersion: source.methodVersion,
    confidentiality,
    scope: source.scope,
    family: source.family,
    linkedProject,
    stage: source.stage,
    // 新条目从草稿 V0.1 起步，不占正式版本
    version: DEFAULT_FMEA_VERSION,
    supersededBy: '',
    // 历史编码属于来源条目的追溯信息，派生条目不复用
    legacyCode: '',
    // 源编码（外部编码）随骨架继承，便于回溯到导入源表
    sourceCode: source.sourceCode,
    // 派生条目是一条独立条目，不带来源条目的失效链归组
    chainNo: '',
    groupId: '',    preparedBy: source.preparedBy,
    reviewedBy: '',
    approvedBy: '',
    approvedAt: '',
    reviewDueAt: '',
    reviewCycleDays: source.reviewCycleDays,
    lastReviewAt: '',
    sourceRef: '',
    attachment: '',
    // 措施骨架保留，执行类字段清空（计划完成日期保留，便于新项目排期）
    actionNo: source.actionNo,
    actionCategory: source.actionCategory,
    actionPlanDate: source.actionPlanDate,
    actionDoneDate: '',
    actionCloseDate: '',
    actionStatus: '',
    actionVerifyMethod: source.actionVerifyMethod,
    actionVerifyResult: '',
    status: 'draft',
    statusHistory: [],
    sourceSheet: '',
    citations: [],
    changes: [],
    auditLog,
    // 派生条目是草稿，尚未经过任何审核 / 批准签核
    signoffs: [],
    // 附件不随复用骨架继承（证据需按新条目重新收集）
    attachments: [],
    reuseLinks: [reuseLink],
    createdAt: now,
    updatedAt: now,
    createdBy: by,
    createdByDisplay: by,
    updatedBy: by,
    revision: 1,
    useCount: 0,
  };
}
