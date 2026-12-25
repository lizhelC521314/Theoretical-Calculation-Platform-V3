/**
 * FMEA 库 KPI 看板（《FMEA 库建立策略》7.5 表 7-4「KPI 口径」）
 *
 * 只做统计、不写数据：入参是当前可见（已按密级过滤，可再按筛选收敛）的条目集合，
 * 输出看板卡片与 CSV 所需的全部指标。所有比率在分母为 0 时返回 null，
 * 界面与 CSV 统一显示「—」，避免 0/0 被误读成 0%。
 *
 * 判定口径尽量复用既有规则（isReviewDue / isActionOverdue / fmeaDedupeKey），
 * 保证看板数字与筛选条、列表徽标上的数字一致。本文件只放纯函数，便于单测。
 */
import {
  AP_META,
  fmeaDedupeKey,
  FMEA_ENTRY_TYPES,
  FMEA_LAYERS,
  FMEA_STATUS_META,
  FMEA_STATUS_ORDER,
  isActionOverdue,
  isReviewDue,
  type FmeaDraft,
  type FmeaRecord,
  type FmeaStatus,
} from './fmea';

/** 统计选项 */
export interface FmeaKpiOptions {
  /** 统计基准时间（复审到期 / 措施逾期 / 案例回流窗口都按它算），默认当前时刻 */
  now?: Date;
  /** 案例回流统计窗口（月），默认 12 */
  months?: number;
}

/** 分布：中文标签 → 条目数（只含出现过的标签，按固定口径顺序排列） */
export type FmeaKpiDistribution = Record<string, number>;

/** 复用口径 */
export interface FmeaKpiReuse {
  /** 被复用条目数（reuseLinks 的来源编号去重） */
  reusedEntries: number;
  /** 复用次数（复用关系条数） */
  reuseTimes: number;
  /** 引用次数（citations 总数） */
  citedCount: number;
  /** 复用率 = 被复用条目数 ÷ 条目总数 */
  reuseRate: number | null;
}

/** 措施闭环口径 */
export interface FmeaKpiActions {
  /** 填了计划完成日期的条目数 */
  planned: number;
  /** 按期关闭（关闭/完成日期不晚于计划日期） */
  closedOnTime: number;
  /** 逾期措施（计划日期已过且措施未完成/未关闭） */
  overdue: number;
  /** 按期关闭率 = 按期关闭 ÷ 有计划日期 */
  closeRate: number | null;
  /** 逾期平均超期天数（按 now 计算，无逾期为 null） */
  avgOverdueDays: number | null;
}

/** 高 AP 闭环口径 */
export interface FmeaKpiApH {
  hCount: number;
  hClosed: number;
  hClosureRate: number | null;
}

/** 失效链归组口径 */
export interface FmeaKpiChains {
  /** 归组后的条目组数（有归组键的按组计，未归组的每条一组） */
  groups: number;
  /** 失效链总数（= 条目记录数，一条记录一条失效链） */
  chains: number;
  /** 含多条失效链的组数 */
  multiChainGroups: number;
  /** 平均每组链数（无条目时为 null） */
  avgChainsPerGroup: number | null;
}

/** 复审口径 */
export interface FmeaKpiReview {
  /** 复审到期条目数（作废 / 归档不计） */
  dueCount: number;
  /** 其中已处理（已修订 / 评审中 / 草稿 / 作废 / 归档） */
  dueHandled: number;
  /** 其中仍未处理（已发布 / 应用中 / 待复审） */
  dueOverdue: number;
  /** 复审及时率 = 已处理 ÷ 到期 */
  reviewOnTimeRate: number | null;
}

/** 案例回流口径 */
export interface FmeaKpiCases {
  /** 案例类条目数 */
  caseCount: number;
  /** 统计窗口（月） */
  windowMonths: number;
  /** 近 months 个月内新增的案例 */
  newCasesInWindow: number;
  /** 已被复用的案例数（案例被吸收进项目） */
  caseAbsorbed: number;
}

/** 变更单口径 */
export interface FmeaKpiChanges {
  /** 存在「审批中 / 已批准」变更单的条目数 */
  pendingChanges: number;
  /** 变更单总数 */
  totalChanges: number;
}

/** 数据质量问题口径 */
export interface FmeaKpiProblems {
  /** 重复条目（同机种 + 部件 + 失效模式 + 原因，保留首条，其余计重复） */
  duplicates: number;
  /** 缺来源（sourceRef 与 sourceSheet 均空） */
  missingSource: number;
  /** 复审逾期未处理 */
  overdueReview: number;
  /** 措施逾期 */
  overdueActions: number;
}

/** 看板全量指标 */
export interface FmeaKpi {
  total: number;
  byLayer: FmeaKpiDistribution;
  byEntryType: FmeaKpiDistribution;
  byStatus: FmeaKpiDistribution;
  byAp: FmeaKpiDistribution;
  /** 已发布及以上：已发布 / 应用中 / 待复审 / 已修订 */
  published: number;
  /** 草稿条目数 */
  draftCount: number;
  /** 必填字段全非空的条目数 ÷ 总条目数 */
  fieldCompleteRate: number | null;
  fieldCompleteCount: number;
  /** 字段不完整条目数 */
  incompleteCount: number;
  /** 字段不完整条目编号（最多 50 条） */
  incompleteIds: string[];
  /** 失效链完整（后果 + 模式 + 起因 + 预防控制 + 探测控制均非空且 apLevel 非空）÷ 总条目数 */
  chainCompleteRate: number | null;
  chainCompleteCount: number;
  /** 提交过评审的条目中，首次评审即通过的比例；无提交记录时为 null */
  firstPassReviewRate: number | null;
  /** 提交过评审的条目数 */
  reviewedCount: number;
  /** 首次评审即通过的条目数 */
  firstPassCount: number;
  reuse: FmeaKpiReuse;
  /** 失效链归组：组数 / 链数 / 多链组数（total 仍为记录数，不改变既有口径） */
  chains: FmeaKpiChains;
  actions: FmeaKpiActions;
  apH: FmeaKpiApH;
  review: FmeaKpiReview;
  cases: FmeaKpiCases;
  changes: FmeaKpiChanges;
  problems: FmeaKpiProblems;
  /** 数据质量问题合计 */
  problemsTotal: number;
  /** 问题清单编号（看板「查看清单」用，最多 20 条 / 类） */
  problemIds: {
    overdueActions: string[];
    overdueReview: string[];
    missingSource: string[];
    duplicates: string[];
  };
}

/** 必填字段（字段完整率口径，与发布前校验的强制项保持一致） */
export const FMEA_KPI_REQUIRED_FIELDS: Array<{ key: keyof FmeaDraft; label: string }> = [
  { key: 'title', label: '条目名称/标题' },
  { key: 'layer', label: '层级' },
  { key: 'entryType', label: '条目类型' },
  { key: 'methodVersion', label: '方法版本' },
  { key: 'confidentiality', label: '密级' },
  { key: 'scope', label: '适用范围' },
  { key: 'failureMode', label: '失效模式' },
  { key: 'failureCause', label: '失效起因' },
  { key: 'failureEffect', label: '失效后果' },
  { key: 'severity', label: '严重度 S' },
  { key: 'occurrence', label: '频度 O' },
  { key: 'detection', label: '探测度 D' },
  { key: 'action', label: '建议的措施' },
  { key: 'owner', label: '责任人' },
  { key: 'actionPlanDate', label: '计划完成日期' },
];

/** 看板「查看清单」最多列出的编号数 */
const PROBLEM_ID_LIMIT = 20;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 取 YYYY-MM-DD（识别不了返回空串） */
function dateOnly(value: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/** 本地日期 YYYY-MM-DD（与界面 todayIso 同口径，避免 UTC 偏移） */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 两个 YYYY-MM-DD 相隔天数（to - from），任一无法识别返回 null */
function dayDiff(fromISO: string, toISO: string): number | null {
  const from = dateOnly(fromISO);
  const to = dateOnly(toISO);
  if (!from || !to) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

/** 保留一位小数 */
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 比率：分母为 0 返回 null（显示「—」） */
function rateOf(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/** 计数累加 */
function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) || 0) + 1);
}

/** Map → 分布对象：先按固定口径顺序输出，再补其他标签 */
function toDistribution(counts: Map<string, number>, order: string[]): FmeaKpiDistribution {
  const out: FmeaKpiDistribution = {};
  for (const key of order) {
    const n = counts.get(key);
    if (n) out[key] = n;
  }
  for (const [key, n] of counts) {
    if (!(key in out)) out[key] = n;
  }
  return out;
}

/**
 * 首次评审是否一次通过：状态历史里必须出现过 review→published，
 * 且在此之前没有 review→draft（被打回）；没有提交过评审时 submitted=false。
 */
function firstReviewResult(rec: FmeaRecord): { submitted: boolean; firstPass: boolean } {
  const history = Array.isArray(rec.statusHistory) ? rec.statusHistory : [];
  const submitted = history.some((h) => !!h && h.to === 'review');
  if (!submitted) return { submitted: false, firstPass: false };
  let publishedAt = -1;
  let rejectedAt = -1;
  history.forEach((h, i) => {
    if (!h) return;
    if (publishedAt < 0 && h.from === 'review' && h.to === 'published') publishedAt = i;
    if (rejectedAt < 0 && h.from === 'review' && h.to === 'draft') rejectedAt = i;
  });
  return { submitted: true, firstPass: publishedAt >= 0 && (rejectedAt < 0 || rejectedAt > publishedAt) };
}

/** 状态中文标签（未知状态原样返回） */
function statusLabel(status: string): string {
  const meta = (FMEA_STATUS_META as Record<string, { label: string } | undefined>)[status];
  return meta?.label || status;
}

/** AP 中文标签（未评分单列） */
function apLabel(ap: string): string {
  if (!ap) return '未评分';
  const meta = (AP_META as Record<string, { fullLabel: string } | undefined>)[ap];
  return meta?.fullLabel || ap;
}

/**
 * 计算 KPI：records 为当前可见条目（已按密级过滤），不做任何权限判断与写盘。
 */
export function computeFmeaKpi(records: FmeaRecord[], options: FmeaKpiOptions = {}): FmeaKpi {
  const list = (records || []).filter((r): r is FmeaRecord => !!r);
  const now =
    options.now instanceof Date && !Number.isNaN(options.now.getTime()) ? options.now : new Date();
  const monthsOpt = Number(options.months);
  const months = Number.isFinite(monthsOpt) && monthsOpt > 0 ? Math.round(monthsOpt) : 12;
  const today = localDate(now);
  /** 案例回流窗口起点：按自然月回退 */
  const windowStart = new Date(
    now.getFullYear(),
    now.getMonth() - months,
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
    now.getMilliseconds(),
  );

  const total = list.length;
  const ids = new Set(list.map((r) => String(r.id || '').trim()).filter(Boolean));
  const layerCounts = new Map<string, number>();
  const entryTypeCounts = new Map<string, number>();
  const statusCounts = new Map<string, number>();
  const apCounts = new Map<string, number>();
  /** 复用次数：来源编号 → 次数（只统计本口径内存在的来源条目） */
  const reusedMap: Record<string, number> = {};
  /** 去重键 → 首次出现的编号 */
  const dedupeSeen = new Map<string, string>();
  const duplicateIds: string[] = [];
  const incompleteIds: string[] = [];
  const missingSourceIds: string[] = [];
  const overdueActionIds: string[] = [];
  const overdueReviewIds: string[] = [];
  /** 失效链归组：组键 → 链数（未填归组键的按记录单独成组） */
  const chainGroups = new Map<string, number>();

  let published = 0;
  let draftCount = 0;
  let fieldCompleteCount = 0;
  let chainCompleteCount = 0;
  let reviewedCount = 0;
  let firstPassCount = 0;
  let reuseTimes = 0;
  let citedCount = 0;
  let planned = 0;
  let closedOnTime = 0;
  let overdueActions = 0;
  let overdueDaysTotal = 0;
  let hCount = 0;
  let hClosed = 0;
  let dueCount = 0;
  let dueHandled = 0;
  let dueOverdue = 0;
  let caseCount = 0;
  let newCasesInWindow = 0;
  let pendingChanges = 0;
  let totalChanges = 0;
  let missingSource = 0;
  let duplicates = 0;

  for (const rec of list) {
    const id = String(rec.id || '').trim();
    const status = (rec.status || 'draft') as FmeaStatus;

    bump(layerCounts, String(rec.layer || '').trim() || '未填写');
    bump(entryTypeCounts, String(rec.entryType || '').trim() || '未填写');
    bump(statusCounts, statusLabel(status));
    bump(apCounts, apLabel(String(rec.apLevel || '')));

    if (status === 'published' || status === 'applied' || status === 'reviewDue' || status === 'revised') {
      published++;
    }
    if (status === 'draft') draftCount++;

    // 字段完整率：必填字段全非空
    if (FMEA_KPI_REQUIRED_FIELDS.every((f) => String(rec[f.key] ?? '').trim())) {
      fieldCompleteCount++;
    } else if (id) {
      incompleteIds.push(id);
    }

    // 失效链完整率：后果 + 模式 + 起因 + 预防控制 + 探测控制 均非空且已算出 AP
    if (
      String(rec.failureEffect || '').trim() &&
      String(rec.failureMode || '').trim() &&
      String(rec.failureCause || '').trim() &&
      String(rec.preventionControl || '').trim() &&
      String(rec.detectionControl || '').trim() &&
      rec.apLevel
    ) {
      chainCompleteCount++;
    }

    // 评审一次通过率
    const review = firstReviewResult(rec);
    if (review.submitted) {
      reviewedCount++;
      if (review.firstPass) firstPassCount++;
    }

    // 复用与引用
    citedCount += Array.isArray(rec.citations) ? rec.citations.length : 0;
    for (const link of Array.isArray(rec.reuseLinks) ? rec.reuseLinks : []) {
      const src = String(link?.sourceId || '').trim();
      const tgt = String(link?.targetId || '').trim();
      if (!src || src === tgt || !ids.has(src)) continue;
      reusedMap[src] = (reusedMap[src] || 0) + 1;
      reuseTimes++;
    }

    // 措施闭环（计划日 = 今天不算逾期，沿用 isActionOverdue）
    const plan = dateOnly(rec.actionPlanDate);
    if (plan) {
      planned++;
      const done = dateOnly(rec.actionCloseDate) || dateOnly(rec.actionDoneDate);
      if (done && done <= plan) closedOnTime++;
    }
    if (isActionOverdue(rec, today)) {
      overdueActions++;
      if (id) overdueActionIds.push(id);
      const days = dayDiff(plan, today);
      if (days !== null && days > 0) overdueDaysTotal += days;
    }

    // AP-H 闭环：措施已完成/已关闭，或验证状态为已验证有效
    if (rec.apLevel === 'H') {
      hCount++;
      if (
        rec.actionStatus === '已完成' ||
        rec.actionStatus === '已关闭' ||
        rec.verificationStatus === '已验证有效'
      ) {
        hClosed++;
      }
    }

    // 复审：到期未处理 = 仍处于已发布 / 应用中 / 待复审
    if (isReviewDue(rec, today)) {
      dueCount++;
      if (status === 'revised' || status === 'review' || status === 'draft') {
        dueHandled++;
      } else if (status === 'published' || status === 'applied' || status === 'reviewDue') {
        dueOverdue++;
        if (id) overdueReviewIds.push(id);
      }
    }

    // 案例回流
    if (rec.entryType === '案例') {
      caseCount++;
      const created = new Date(String(rec.createdAt || ''));
      if (!Number.isNaN(created.getTime()) && created.getTime() >= windowStart.getTime()) {
        newCasesInWindow++;
      }
    }

    // 变更单
    const changes = Array.isArray(rec.changes) ? rec.changes : [];
    if (changes.length) {
      totalChanges += changes.length;
      if (changes.some((c) => !!c && (c.status === '审批中' || c.status === '已批准'))) pendingChanges++;
    }

    // 缺来源
    if (!String(rec.sourceRef || '').trim() && !String(rec.sourceSheet || '').trim()) {
      missingSource++;
      if (id) missingSourceIds.push(id);
    }

    // 失效链归组：同归组键的多条记录属于同一 FMEA 条目
    const groupKey = String(rec.groupId || '').trim() || `#${id || `row-${chainGroups.size}`}`;
    chainGroups.set(groupKey, (chainGroups.get(groupKey) || 0) + 1);

    // 重复条目：同机种 + 部件 + 失效模式 + 原因，保留首条
    const key = fmeaDedupeKey(rec);
    if (dedupeSeen.has(key)) {
      duplicates++;
      if (id) duplicateIds.push(id);
    } else {
      dedupeSeen.set(key, id);
    }
  }

  const reusedEntries = Object.keys(reusedMap).length;
  const caseAbsorbed = list.filter(
    (r) => r.entryType === '案例' && (reusedMap[String(r.id || '').trim()] || 0) > 0,
  ).length;

  return {
    total,
    byLayer: toDistribution(layerCounts, FMEA_LAYERS),
    byEntryType: toDistribution(entryTypeCounts, FMEA_ENTRY_TYPES),
    byStatus: toDistribution(
      statusCounts,
      FMEA_STATUS_ORDER.map((s) => FMEA_STATUS_META[s].label),
    ),
    byAp: toDistribution(apCounts, ['高优先级', '中优先级', '低优先级', '未评分']),
    published,
    draftCount,
    fieldCompleteRate: rateOf(fieldCompleteCount, total),
    fieldCompleteCount,
    incompleteCount: total - fieldCompleteCount,
    incompleteIds: incompleteIds.slice(0, 50),
    chainCompleteRate: rateOf(chainCompleteCount, total),
    chainCompleteCount,
    firstPassReviewRate: rateOf(firstPassCount, reviewedCount),
    reviewedCount,
    firstPassCount,
    reuse: {
      reusedEntries,
      reuseTimes,
      citedCount,
      reuseRate: rateOf(reusedEntries, total),
    },
    chains: {
      groups: chainGroups.size,
      chains: total,
      multiChainGroups: Array.from(chainGroups.values()).filter((n) => n > 1).length,
      avgChainsPerGroup: chainGroups.size > 0 ? round1(total / chainGroups.size) : null,
    },
    actions: {
      planned,
      closedOnTime,
      overdue: overdueActions,
      closeRate: rateOf(closedOnTime, planned),
      avgOverdueDays: overdueActions > 0 ? round1(overdueDaysTotal / overdueActions) : null,
    },
    apH: {
      hCount,
      hClosed,
      hClosureRate: rateOf(hClosed, hCount),
    },
    review: {
      dueCount,
      dueHandled,
      dueOverdue,
      reviewOnTimeRate: rateOf(dueHandled, dueCount),
    },
    cases: {
      caseCount,
      windowMonths: months,
      newCasesInWindow,
      caseAbsorbed,
    },
    changes: {
      pendingChanges,
      totalChanges,
    },
    problems: {
      duplicates,
      missingSource,
      overdueReview: dueOverdue,
      overdueActions,
    },
    problemsTotal: duplicates + missingSource + dueOverdue + overdueActions,
    problemIds: {
      overdueActions: overdueActionIds.slice(0, PROBLEM_ID_LIMIT),
      overdueReview: overdueReviewIds.slice(0, PROBLEM_ID_LIMIT),
      missingSource: missingSourceIds.slice(0, PROBLEM_ID_LIMIT),
      duplicates: duplicateIds.slice(0, PROBLEM_ID_LIMIT),
    },
  };
}

/** 比率显示：一位小数的百分比，null（分母为 0）显示「—」 */
export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * KPI 导出为两列 CSV（指标 / 数值），分布按「按层级 / 按状态 / 按 AP / 按条目类型」分段。
 * 不给行首 BOM，由调用方统一加（与页面其它 CSV 导出保持一致）。
 */
export function kpiToCsv(kpi: FmeaKpi): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: Array<[string, string]> = [];
  const push = (label: string, value: string | number) => rows.push([label, String(value)]);
  const section = (title: string, dist: FmeaKpiDistribution) => {
    rows.push([title, '数量']);
    for (const [label, n] of Object.entries(dist)) rows.push([label, String(n)]);
  };
  const avgDays = kpi.actions.avgOverdueDays;

  push('条目总数', kpi.total);
  push('已发布（已发布及以上）', kpi.published);
  push('草稿条目数', kpi.draftCount);
  push('字段完整率', formatRate(kpi.fieldCompleteRate));
  push('字段完整条目数', kpi.fieldCompleteCount);
  push('字段不完整条目数', kpi.incompleteCount);
  push('失效链完整率', formatRate(kpi.chainCompleteRate));
  push('失效链完整条目数', kpi.chainCompleteCount);
  push('评审一次通过率', formatRate(kpi.firstPassReviewRate));
  push('提交过评审的条目数', kpi.reviewedCount);
  push('首次评审即通过条目数', kpi.firstPassCount);
  push('复用率', formatRate(kpi.reuse.reuseRate));
  push('被复用条目数', kpi.reuse.reusedEntries);
  push('复用次数', kpi.reuse.reuseTimes);
  push('引用次数', kpi.reuse.citedCount);
  push('失效链组数', kpi.chains.groups);
  push('失效链数', kpi.chains.chains);
  push('多链组数', kpi.chains.multiChainGroups);
  push('平均每组链数', kpi.chains.avgChainsPerGroup === null ? '—' : kpi.chains.avgChainsPerGroup);
  push('措施有计划日期条目数', kpi.actions.planned);
  push('措施按期关闭数', kpi.actions.closedOnTime);
  push('措施按期关闭率', formatRate(kpi.actions.closeRate));
  push('措施逾期数', kpi.actions.overdue);
  push('逾期平均超期天数', avgDays === null ? '—' : avgDays);
  push('高 AP 条目数', kpi.apH.hCount);
  push('高 AP 闭环数', kpi.apH.hClosed);
  push('高 AP 闭环率', formatRate(kpi.apH.hClosureRate));
  push('复审到期条目数', kpi.review.dueCount);
  push('复审到期已处理数', kpi.review.dueHandled);
  push('复审到期未处理数', kpi.review.dueOverdue);
  push('复审及时率', formatRate(kpi.review.reviewOnTimeRate));
  push('案例条目数', kpi.cases.caseCount);
  push(`近 ${kpi.cases.windowMonths} 个月新增案例`, kpi.cases.newCasesInWindow);
  push('已被复用案例数', kpi.cases.caseAbsorbed);
  push('变更单总数', kpi.changes.totalChanges);
  push('待批变更条目数', kpi.changes.pendingChanges);
  push('数据质量问题数', kpi.problemsTotal);
  push('逾期措施', kpi.problems.overdueActions);
  push('逾期复审', kpi.problems.overdueReview);
  push('字段不完整', kpi.incompleteCount);
  push('缺来源', kpi.problems.missingSource);
  push('重复条目', kpi.problems.duplicates);

  section('按层级', kpi.byLayer);
  section('按状态', kpi.byStatus);
  section('按 AP', kpi.byAp);
  section('按条目类型', kpi.byEntryType);

  return [['指标', '数值'] as [string, string], ...rows]
    .map((r) => r.map(esc).join(','))
    .join('\r\n');
}
