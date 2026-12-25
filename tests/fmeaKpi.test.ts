import { describe, expect, it } from 'vitest';
// 权限模块内直接定义密级常量，不再依赖 fmea.ts 的运行时导出（原有循环依赖已消除）
import { FMEA_CLEARANCES } from '../src/report/fmeaPermissions';
import {
  buildFmeaRecord,
  emptyFmeaDraft,
  FMEA_LAYERS,
  type FmeaRecord,
  type FmeaStatusChange,
} from '../src/report/fmea';
import {
  computeFmeaKpi,
  formatRate,
  kpiToCsv,
  FMEA_KPI_REQUIRED_FIELDS,
} from '../src/report/fmeaKpi';

/** 统计基准时间：本地 2026-12-23 中午（避开时区与零点边界） */
const NOW = new Date('2026-12-23T12:00:00');

/** 构造记录：先按草稿入库（让 S/O/D → AP 等派生字段生效），再覆盖记录级字段 */
function makeRecord(id: string, overrides: Partial<FmeaRecord> = {}): FmeaRecord {
  const rec = buildFmeaRecord({ ...emptyFmeaDraft(), ...overrides }, { id, username: 'alice' });
  return { ...rec, createdAt: '2026-12-01T00:00:00.000Z', ...overrides };
}

/** 必填字段全非空 + 失效链完整的草稿（S=8 O=5 D=4 → AP=H） */
function completeDraft(overrides: Partial<FmeaRecord> = {}): Partial<FmeaRecord> {
  return {
    title: '卡扣根部断裂 DFMEA',
    layer: '项目层',
    entryType: 'DFMEA',
    methodVersion: 'AIAG&VDA 第五版',
    confidentiality: '内部',
    scope: 'A 族全部上壳体',
    failureMode: '卡扣根部断裂',
    failureCause: '根部圆角不足',
    failureEffect: '壳体脱落',
    preventionControl: '根部圆角 ≥0.5 mm',
    detectionControl: '首件剖切检查',
    severity: '8',
    occurrence: '5',
    detection: '4',
    rationale: 'S=8 主要功能丧失',
    action: '根部壁厚 1.5→2.0 mm',
    owner: '张三',
    actionPlanDate: '2026-12-31',
    status: 'published',
    ...overrides,
  };
}

/** 构造状态历史（只关心 from/to 序列） */
function history(...pairs: Array<[string, string]>): FmeaStatusChange[] {
  return pairs.map(([from, to], i) => ({
    from: from as FmeaStatusChange['from'],
    to: to as FmeaStatusChange['to'],
    at: `2026-06-0${i + 1}T00:00:00.000Z`,
    by: 'alice',
  }));
}

describe('KPI 基础口径', () => {
  it('空集合：总数为 0，比率返回 null，CSV 只有表头与区段标题', () => {
    const kpi = computeFmeaKpi([], { now: NOW });
    expect(kpi.total).toBe(0);
    expect(kpi.fieldCompleteRate).toBeNull();
    expect(kpi.chainCompleteRate).toBeNull();
    expect(kpi.firstPassReviewRate).toBeNull();
    expect(kpi.reuse.reuseRate).toBeNull();
    expect(kpi.actions.closeRate).toBeNull();
    expect(kpi.actions.avgOverdueDays).toBeNull();
    expect(kpi.apH.hClosureRate).toBeNull();
    expect(kpi.review.reviewOnTimeRate).toBeNull();
    expect(kpi.problemsTotal).toBe(0);
    expect(kpi.incompleteIds).toEqual([]);
    expect(formatRate(kpi.fieldCompleteRate)).toBe('—');
    // 42 个指标行 + 4 个区段标题
    expect(kpiToCsv(kpi).split('\r\n')).toHaveLength(1 + 42 + 4);
  });

  it('必填字段口径为 15 项，均为草稿已有字段', () => {
    expect(FMEA_KPI_REQUIRED_FIELDS).toHaveLength(15);
    const draft = emptyFmeaDraft();
    for (const field of FMEA_KPI_REQUIRED_FIELDS) {
      expect(Object.keys(draft)).toContain(field.key);
    }
    expect(FMEA_CLEARANCES).toContain('内部');
  });

  it('formatRate：一位小数百分比，null / 非数显示「—」', () => {
    expect(formatRate(null)).toBe('—');
    expect(formatRate(undefined)).toBe('—');
    expect(formatRate(Number.NaN)).toBe('—');
    expect(formatRate(0)).toBe('0.0%');
    expect(formatRate(1)).toBe('100.0%');
    expect(formatRate(1 / 3)).toBe('33.3%');
    expect(formatRate(0.825)).toBe('82.5%');
  });
});

describe('字段完整率与失效链完整率', () => {
  it('必填字段全非空才算完整，缺失的条目计入 incompleteIds', () => {
    const full = makeRecord('FM-001', completeDraft());
    const noOwner = makeRecord('FM-002', completeDraft({ owner: '', scope: '  ' }));
    const noSod = makeRecord('FM-003', completeDraft({ detection: '' }));
    const kpi = computeFmeaKpi([full, noOwner, noSod], { now: NOW });

    expect(kpi.total).toBe(3);
    expect(kpi.fieldCompleteCount).toBe(1);
    expect(kpi.incompleteCount).toBe(2);
    expect(kpi.incompleteIds).toEqual(['FM-002', 'FM-003']);
    expect(kpi.fieldCompleteRate).toBeCloseTo(1 / 3, 6);
    // 失效链完整：后果 / 模式 / 起因非空且 AP 非空（缺 D 则 AP 为空）
    expect(kpi.chainCompleteCount).toBe(2);
    expect(kpi.chainCompleteRate).toBeCloseTo(2 / 3, 6);
  });

  it('缺失效模式或未评分时失效链不完整', () => {
    const noMode = makeRecord('FM-010', completeDraft({ failureMode: '' }));
    const noAp = makeRecord('FM-011', completeDraft({ severity: '', occurrence: '' }));
    const kpi = computeFmeaKpi([noMode, noAp], { now: NOW });
    expect(kpi.chainCompleteCount).toBe(0);
    expect(kpi.chainCompleteRate).toBe(0);
  });
});

describe('评审一次通过率', () => {
  it('首次评审即通过计入，被打回后再次通过不计入', () => {
    const pass = makeRecord('FM-001', {
      ...completeDraft(),
      status: 'published',
      statusHistory: history(['draft', 'review'], ['review', 'published']),
    });
    const rejected = makeRecord('FM-002', {
      ...completeDraft(),
      status: 'published',
      statusHistory: history(
        ['draft', 'review'],
        ['review', 'draft'],
        ['draft', 'review'],
        ['review', 'published'],
      ),
    });
    const neverSubmitted = makeRecord('FM-003', {
      ...completeDraft(),
      status: 'draft',
      statusHistory: [],
    });
    const kpi = computeFmeaKpi([pass, rejected, neverSubmitted], { now: NOW });
    expect(kpi.reviewedCount).toBe(2);
    expect(kpi.firstPassCount).toBe(1);
    expect(kpi.firstPassReviewRate).toBe(0.5);
  });

  it('评审中但未通过的条目不算一次通过；无提交记录时为 null', () => {
    const inReview = makeRecord('FM-001', {
      ...completeDraft(),
      status: 'review',
      statusHistory: history(['draft', 'review']),
    });
    expect(computeFmeaKpi([inReview], { now: NOW }).firstPassReviewRate).toBe(0);

    const none = makeRecord('FM-002', { ...completeDraft(), statusHistory: [] });
    expect(computeFmeaKpi([none], { now: NOW }).firstPassReviewRate).toBeNull();
  });
});

describe('复用与引用统计', () => {
  it('复用按来源编号去重，自引用与口径外来源不计入', () => {
    const source = makeRecord('FM-SRC', {
      ...completeDraft(),
      citations: [
        { projectId: 'P1', projectName: 'CT110', username: 'bob', displayName: '李四', at: NOW.toISOString() },
        { projectId: 'P2', projectName: 'CT120', username: 'bob', displayName: '李四', at: NOW.toISOString() },
      ],
      // 自引用：不计入复用
      reuseLinks: [
        { id: 'self', relationType: '引用', sourceId: 'FM-SRC', sourceVersion: 'V1.0', targetId: 'FM-SRC', createdAt: '', createdBy: 'bob' },
      ],
    });
    const target1 = makeRecord('FM-T1', {
      ...completeDraft(),
      citations: [
        { projectId: 'P3', projectName: 'CT130', username: 'bob', displayName: '李四', at: NOW.toISOString() },
      ],
      reuseLinks: [
        { id: 'l1', relationType: '改编', sourceId: 'FM-SRC', sourceVersion: 'V1.0', targetId: 'FM-T1', createdAt: '', createdBy: 'bob' },
      ],
    });
    const target2 = makeRecord('FM-T2', {
      ...completeDraft(),
      reuseLinks: [
        { id: 'l2', relationType: '引用', sourceId: 'FM-SRC', sourceVersion: 'V1.0', targetId: 'FM-T2', createdAt: '', createdBy: 'bob' },
        // 来源不在本次统计口径内：次数与去重都不计
        { id: 'l3', relationType: '引用', sourceId: 'FM-OUT', sourceVersion: 'V1.0', targetId: 'FM-T2', createdAt: '', createdBy: 'bob' },
      ],
    });
    const kpi = computeFmeaKpi([source, target1, target2], { now: NOW });

    expect(kpi.reuse.reusedEntries).toBe(1);
    expect(kpi.reuse.reuseTimes).toBe(2);
    expect(kpi.reuse.citedCount).toBe(3);
    expect(kpi.reuse.reuseRate).toBeCloseTo(1 / 3, 6);
  });
});

describe('措施闭环与逾期天数', () => {
  it('按期关闭按关闭/完成日期判定；计划日 = 今天不算逾期', () => {
    const onTime = makeRecord('FM-001', {
      ...completeDraft({ actionPlanDate: '2026-12-31', actionCloseDate: '2026-12-30', actionStatus: '已关闭' }),
    });
    const overdue = makeRecord('FM-002', {
      ...completeDraft({ actionPlanDate: '2026-12-01', actionStatus: '进行中' }),
    });
    const dueToday = makeRecord('FM-003', {
      ...completeDraft({ actionPlanDate: '2026-12-23', actionStatus: '进行中' }),
    });
    const lateClose = makeRecord('FM-004', {
      ...completeDraft({
        actionPlanDate: '2026-12-01',
        actionDoneDate: '2026-12-05',
        actionStatus: '已完成',
      }),
    });
    const noPlan = makeRecord('FM-005', { ...completeDraft({ actionPlanDate: '' }) });

    const kpi = computeFmeaKpi([onTime, overdue, dueToday, lateClose, noPlan], { now: NOW });
    expect(kpi.actions.planned).toBe(4);
    expect(kpi.actions.closedOnTime).toBe(1);
    expect(kpi.actions.closeRate).toBe(0.25);
    expect(kpi.actions.overdue).toBe(1);
    // 2026-12-01 → 2026-12-23 共 22 天
    expect(kpi.actions.avgOverdueDays).toBe(22);
    expect(kpi.problemIds.overdueActions).toEqual(['FM-002']);
    expect(kpi.problems.overdueActions).toBe(1);
  });
});

describe('高 AP 闭环率', () => {
  it('措施已完成/已关闭或验证有效即视为闭环，非 H 不计', () => {
    const closedByStatus = makeRecord('FM-001', { ...completeDraft({ actionStatus: '已完成' }) });
    const closedByVerify = makeRecord('FM-002', {
      ...completeDraft({ actionStatus: '未开始', verificationStatus: '已验证有效' }),
    });
    const open = makeRecord('FM-003', { ...completeDraft({ actionStatus: '进行中' }) });
    const medium = makeRecord('FM-004', {
      ...completeDraft({ severity: '6', occurrence: '5', detection: '4', actionStatus: '已完成' }),
    });

    const kpi = computeFmeaKpi([closedByStatus, closedByVerify, open, medium], { now: NOW });
    expect(kpi.apH.hCount).toBe(3);
    expect(kpi.apH.hClosed).toBe(2);
    expect(kpi.apH.hClosureRate).toBeCloseTo(2 / 3, 6);
    expect(kpi.byAp).toEqual({ 高优先级: 3, 中优先级: 1 });
  });
});

describe('复审及时率', () => {
  it('到期未处理计入逾期；已处理计及时；作废 / 归档与未到期不计', () => {
    const overdue = makeRecord('FM-001', {
      ...completeDraft({ reviewDueAt: '2026-12-01', status: 'published' }),
    });
    const handled = makeRecord('FM-002', {
      ...completeDraft({ reviewDueAt: '2026-12-10', status: 'revised' }),
    });
    const voided = makeRecord('FM-003', {
      ...completeDraft({ reviewDueAt: '2026-12-01', status: 'voided' }),
    });
    const archived = makeRecord('FM-004', {
      ...completeDraft({ reviewDueAt: '2026-12-01', status: 'archived' }),
    });
    const future = makeRecord('FM-005', {
      ...completeDraft({ reviewDueAt: '2027-01-01', status: 'published' }),
    });

    const kpi = computeFmeaKpi([overdue, handled, voided, archived, future], { now: NOW });
    expect(kpi.review.dueCount).toBe(2);
    expect(kpi.review.dueHandled).toBe(1);
    expect(kpi.review.dueOverdue).toBe(1);
    expect(kpi.review.reviewOnTimeRate).toBe(0.5);
    expect(kpi.problems.overdueReview).toBe(1);
    expect(kpi.problemIds.overdueReview).toEqual(['FM-001']);
  });
});

describe('案例回流窗口', () => {
  it('窗口按月回退，只统计案例类条目；被复用的案例计为已吸收', () => {
    const recent = makeRecord('FM-C1', {
      ...completeDraft({ entryType: '案例', createdAt: '2026-11-01T00:00:00.000Z' }),
    });
    const old = makeRecord('FM-C2', {
      ...completeDraft({ entryType: '案例', createdAt: '2024-01-01T00:00:00.000Z' }),
    });
    const absorbed = makeRecord('FM-C3', {
      ...completeDraft({ entryType: '案例', createdAt: '2025-06-01T00:00:00.000Z' }),
    });
    const derived = makeRecord('FM-D1', {
      ...completeDraft({ layer: '项目层' }),
      reuseLinks: [
        { id: 'l1', relationType: '案例来源', sourceId: 'FM-C3', sourceVersion: 'V1.0', targetId: 'FM-D1', createdAt: '', createdBy: 'bob' },
      ],
    });
    const dfmea = makeRecord('FM-D2', {
      ...completeDraft({ createdAt: '2026-12-10T00:00:00.000Z' }),
    });

    const records = [recent, old, absorbed, derived, dfmea];
    const k12 = computeFmeaKpi(records, { now: NOW, months: 12 });
    expect(k12.cases.caseCount).toBe(3);
    expect(k12.cases.windowMonths).toBe(12);
    expect(k12.cases.newCasesInWindow).toBe(1);
    expect(k12.cases.caseAbsorbed).toBe(1);

    const k36 = computeFmeaKpi(records, { now: NOW, months: 36 });
    expect(k36.cases.windowMonths).toBe(36);
    expect(k36.cases.newCasesInWindow).toBe(3);

    // 默认窗口为 12 个月
    expect(computeFmeaKpi(records, { now: NOW }).cases.windowMonths).toBe(12);
  });
});

describe('数据质量问题', () => {
  it('重复条目按机种+部件+失效模式+原因去重，缺来源按两字段皆空判定', () => {
    const first = makeRecord('FM-001', {
      ...completeDraft({ machine: '通用', part: '上壳体', failureMode: '卡扣断裂', failureCause: '圆角不足' }),
      sourceRef: 'CT110 项目报告',
    });
    const duplicate = makeRecord('FM-002', {
      ...completeDraft({ machine: '通用', part: '上壳体', failureMode: '卡扣断裂', failureCause: '圆角不足' }),
      sourceRef: 'CT110 项目报告',
    });
    const noSource = makeRecord('FM-003', {
      ...completeDraft({ machine: '通用', part: '下壳体', failureMode: '变形', failureCause: '壁厚不足' }),
      sourceRef: '',
      sourceSheet: '',
    });
    const withSheet = makeRecord('FM-004', {
      ...completeDraft({ machine: '通用', part: '滤芯', failureMode: '堵塞', failureCause: '面积不足' }),
      sourceRef: '',
      sourceSheet: '2026 案例表',
    });

    const kpi = computeFmeaKpi([first, duplicate, noSource, withSheet], { now: NOW });
    expect(kpi.problems.duplicates).toBe(1);
    expect(kpi.problemIds.duplicates).toEqual(['FM-002']);
    expect(kpi.problems.missingSource).toBe(1);
    expect(kpi.problemIds.missingSource).toEqual(['FM-003']);
    expect(kpi.problems.overdueActions).toBe(0);
    expect(kpi.problems.overdueReview).toBe(0);
    expect(kpi.problemsTotal).toBe(2);
  });

  it('重复清单最多列 20 个编号，字段不完整最多 50 个', () => {
    const records = Array.from({ length: 25 }, (_, i) =>
      makeRecord(`FM-D${String(i).padStart(3, '0')}`, {
        ...completeDraft({ machine: '通用', part: '上壳体', failureMode: '同模式', failureCause: '同原因' }),
      }),
    );
    const kpi = computeFmeaKpi(records, { now: NOW });
    expect(kpi.problems.duplicates).toBe(24);
    expect(kpi.problemIds.duplicates).toHaveLength(20);

    const dirty = Array.from({ length: 55 }, (_, i) =>
      makeRecord(`FM-I${String(i).padStart(3, '0')}`, completeDraft({ owner: '' })),
    );
    const kpi2 = computeFmeaKpi(dirty, { now: NOW });
    expect(kpi2.incompleteCount).toBe(55);
    expect(kpi2.incompleteIds).toHaveLength(50);
  });
});

describe('分布统计', () => {
  it('状态与 AP 用中文标签，未评分单列；层级按固定口径排序', () => {
    const published = makeRecord('FM-001', completeDraft({ layer: '项目层', status: 'published' }));
    const draftCase = makeRecord('FM-002', {
      layer: '案例层',
      entryType: '案例',
      status: 'draft',
      failureMode: '开裂',
    });
    const revised = makeRecord('FM-003', {
      ...completeDraft({ layer: '家族层', status: 'revised', severity: '6', occurrence: '3', detection: '3' }),
    });
    const kpi = computeFmeaKpi([published, draftCase, revised], { now: NOW });

    expect(Object.keys(kpi.byLayer)).toEqual(['家族层', '项目层', '案例层']);
    expect(kpi.byLayer).toEqual({ 家族层: 1, 项目层: 1, 案例层: 1 });
    expect(kpi.byStatus).toEqual({ 草稿: 1, 已发布: 1, 已修订: 1 });
    expect(kpi.byAp).toEqual({ 高优先级: 1, 低优先级: 1, 未评分: 1 });
    expect(kpi.byEntryType).toEqual({ DFMEA: 2, 案例: 1 });
    expect(kpi.published).toBe(2);
    expect(kpi.draftCount).toBe(1);
    // 层级顺序与库分层定义一致（仅保留出现过的层级）
    expect(FMEA_LAYERS.filter((l) => l in kpi.byLayer)).toEqual(Object.keys(kpi.byLayer));
  });
});

describe('KPI 导出', () => {
  it('两列 CSV：指标行 + 四个分布区段，行数与关键字段可核对', () => {
    const published = makeRecord('FM-001', completeDraft());
    const draftCase = makeRecord('FM-002', {
      layer: '案例层',
      entryType: '案例',
      status: 'draft',
      failureMode: '开裂',
    });
    const kpi = computeFmeaKpi([published, draftCase], { now: NOW });
    const csv = kpiToCsv(kpi);
    const lines = csv.split('\r\n');

    expect(lines[0]).toBe('指标,数值');
    // 表头 1 + 指标 42 + 区段标题 4 + 分布行 8（每段 2 行）
    expect(lines).toHaveLength(1 + 42 + 4 + 8);
    expect(lines[1]).toBe('条目总数,2');
    expect(lines[2]).toBe('已发布（已发布及以上）,1');
    expect(lines[3]).toBe('草稿条目数,1');
    expect(csv).toContain('字段完整率,50.0%');
    expect(csv).toContain('失效链完整率,50.0%');
    expect(csv).toContain('评审一次通过率,—');
    expect(csv).toContain('措施按期关闭率,0.0%');
    expect(csv).toContain('逾期平均超期天数,—');
    expect(csv).toContain('高 AP 闭环率,0.0%');
    expect(csv).toContain('近 12 个月新增案例,1');
    expect(csv).toContain('数据质量问题数,2');
    // 分布区段：标题行 + 名称/数量
    expect(lines).toContain('按层级,数量');
    expect(lines).toContain('项目层,1');
    expect(lines).toContain('案例层,1');
    expect(lines).toContain('按状态,数量');
    expect(lines).toContain('已发布,1');
    expect(lines).toContain('草稿,1');
    expect(lines).toContain('按 AP,数量');
    expect(lines).toContain('高优先级,1');
    expect(lines).toContain('未评分,1');
    expect(lines).toContain('按条目类型,数量');
    expect(lines).toContain('DFMEA,1');
    expect(lines).toContain('案例,1');
  });
});
