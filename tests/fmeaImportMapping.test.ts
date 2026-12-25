/**
 * FMEA 导入映射回归测试
 *
 * 用真实测试数据（FMEA库测试数据（策略版）.csv）验证表头别名与复合列解析：
 * 版本 / 状态 / 族码 / 复审周期 / 措施明细 / 预防与探测控制 等列都能落到模型字段上。
 * 数据本身存在个别空值，因此比例类断言统一用「≥80%」而不是全量相等。
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import {
  ACTION_STATUSES,
  buildFmeaRecord,
  emptyFmeaDraft,
  FMEA_STATUS_ORDER,
  groupFmeaChains,
  isActionOverdue,
  parseActionDetail,
  parseFmeaCsv,
  parseFmeaRows,
  validateFmeaDraft,
  type FmeaDraft,
} from '../src/report/fmea';
import { computeFmeaKpi } from '../src/report/fmeaKpi';

const CSV_PATH = 'e:/TRAECode/CTR/FMEA/fmea-test-data/FMEA库测试数据（策略版）.csv';
/** 统计口径固定日：与测试数据里的计划完成日期对照 */
const TODAY = '2026-12-23';

/** 非空占比 */
function filledRatio(rows: FmeaDraft[], pick: (d: FmeaDraft) => string): number {
  if (!rows.length) return 0;
  return rows.filter((d) => String(pick(d) || '').trim()).length / rows.length;
}

describe('真实测试数据的表头映射', () => {
  const result = parseFmeaCsv(fs.readFileSync(CSV_PATH, 'utf8'));
  const drafts = result.rows.map((r) => r.draft);

  it('引号内含换行的单元格不拆行：22 条数据行全部导入（19 条目按多失效链拆行）', () => {
    // CSV 共 22 条数据行（19 条 JSON 条目按多失效链拆行），没有空行与小节标题
    expect(result.rows.length).toBe(22);
    expect(result.skipped).toBe(0);
    expect(result.warnings).toEqual([]);
  });

  it('基础层模板行（只有标题与适用范围、失效模式为空）仍按模板入库', () => {
    const tpl = drafts.find((d) => d.layer === '基础层');
    expect(tpl?.entryType).toBe('模板');
    expect(tpl?.title).toContain('DFMEA 七步法');
    expect(tpl?.failureMode).toBe('');
    expect(tpl?.reviewCycleDays).toBe('365');
    // 模板条目不按「失效模式 + 措施」卡入库校验，否则导入页会拒绝归档
    expect(validateFmeaDraft(tpl as FmeaDraft).errors).toEqual([]);
  });

  it('失效链归组：同一「编码」的多条失效链共用归组键，链号取表内「失效链号」', () => {
    // 22 条数据行来自 18 个条目（14 个单链、4 个双链），编码即归组键
    expect(drafts.every((d) => !!d.sourceCode)).toBe(true);
    expect(drafts.every((d) => d.groupId === d.sourceCode)).toBe(true);
    const groups = new Map<string, FmeaDraft[]>();
    for (const d of drafts) {
      const list = groups.get(d.groupId) || [];
      list.push(d);
      groups.set(d.groupId, list);
    }
    expect(groups.size).toBe(18);
    const multi = Array.from(groups.values()).filter((list) => list.length > 1);
    expect(multi).toHaveLength(4);
    // 表内有「失效链号」列时沿用表内值（本组为 1、2）
    const first = groups.get('FMEA-FAM-INTAKE-0001') || [];
    expect(first.map((d) => d.chainNo)).toEqual(['1', '2']);
    // 全部链号都是正整数
    expect(drafts.every((d) => /^[1-9]\d*$/.test(d.chainNo))).toBe(true);
    // 单链条目也归组（链号 1），便于追溯来源条目
    expect(drafts.find((d) => d.groupId === 'FMEA-PRJ-A01-0001')?.chainNo).toBe('1');
  });

  it('失效链分组视图：18 组 22 链，组内链号连续', () => {
    const records = drafts.map((d, i) => buildFmeaRecord(d, { id: `G-${String(i).padStart(3, '0')}`, username: 'u1' }));
    const { groups, index } = groupFmeaChains(records);
    expect(groups).toHaveLength(18);
    expect(Object.keys(index)).toHaveLength(22);
    for (const g of groups) {
      expect(g.members.map((m) => index[m.id].chainNo)).toEqual(
        g.members.map((_, i) => i + 1),
      );
      // 组内每条记录都能看到同组其它链（单链组为空）
      expect(index[g.members[0].id].size).toBe(g.members.length);
    }
    const twoChain = groups.find((g) => g.groupId === 'FMEA-FAM-INTAKE-0001');
    expect(twoChain?.members).toHaveLength(2);
    expect(index[twoChain!.members[1].id].otherIds).toEqual([twoChain!.members[0].id]);
  });

  it('KPI 失效链归组：18 组 / 22 链，total 仍为记录数', () => {
    const records = drafts.map((d, i) => buildFmeaRecord(d, { id: `K-${String(i).padStart(3, '0')}`, username: 'u1' }));
    const kpi = computeFmeaKpi(records, { now: new Date(`${TODAY}T00:00:00`) });
    expect(kpi.total).toBe(22);
    expect(kpi.chains.chains).toBe(22);
    expect(kpi.chains.groups).toBe(18);
    expect(kpi.chains.multiChainGroups).toBe(4);
    expect(kpi.chains.avgChainsPerGroup).toBeCloseTo(22 / 18, 1);
  });

  it('「关联关系」进 sourceRef：缺来源条目只剩基础层模板一条', () => {
    expect(filledRatio(drafts, (d) => d.sourceRef)).toBeGreaterThanOrEqual(0.9);
    expect(drafts[0].sourceRef).toBe('来源:FM-2026-002');
    const records = drafts.map((d, i) => buildFmeaRecord(d, { id: `S-${i}`, username: 'u1' }));
    const kpi = computeFmeaKpi(records, { now: new Date(`${TODAY}T00:00:00`) });
    expect(kpi.problems.missingSource).toBe(1);
  });

  it('「版本」落到 version，「方法版本」落到 methodVersion（不再全是 V0.1）', () => {
    const versions = new Set(drafts.map((d) => d.version));
    expect(versions.size).toBeGreaterThan(1);
    expect(versions.has('V0.1')).toBe(false);
    expect(drafts.every((d) => /^V\d+\.\d+$/.test(d.version))).toBe(true);
    expect(drafts[0].version).toBe('V1.0');
    // 方法版本列独立承接，不被「版本」抢走
    expect(drafts[0].methodVersion).toBe('AIAG&VDA 第五版');
    expect(drafts.find((d) => d.methodVersion === 'AIAG 第四版')).toBeTruthy();
  });

  it('「状态」映射到受控状态，覆盖已发布/应用中/待复审/已修订/已作废/已归档', () => {
    const statuses = new Set(drafts.map((d) => d.status));
    for (const s of ['published', 'applied', 'reviewDue', 'revised', 'voided', 'archived'] as const) {
      expect(statuses.has(s)).toBe(true);
    }
    expect(drafts.every((d) => FMEA_STATUS_ORDER.includes(d.status))).toBe(true);
    expect(drafts.filter((d) => d.status === 'published').length).toBeGreaterThanOrEqual(5);
  });

  it('版本 / 状态不再出现错位垃圾值（全部命中受控值）', () => {
    expect(drafts.every((d) => /^V\d+\.\d+$/.test(d.version))).toBe(true);
    expect(drafts.every((d) => FMEA_STATUS_ORDER.includes(d.status))).toBe(true);
    // 拆行错位时会把「第N行」之类的碎片写进版本 / 状态
    expect(drafts.some((d) => /^第\d+行$/.test(d.version) || /^第\d+行$/.test(d.status))).toBe(false);
  });

  it('「逾期」不再归入已完成：真实数据里逾期措施计入 overdue', () => {
    const overdue = drafts.filter((d) => isActionOverdue(d as never, TODAY));
    expect(overdue.length).toBeGreaterThanOrEqual(1);
    // A3 措施：计划 2026-12-10、实测状态「逾期」→ 进行中（未闭环）
    const row = drafts.find((d) => d.actionPlanDate === '2026-12-10');
    expect(row?.actionNo).toBe('A3');
    expect(row?.actionStatus).toBe('进行中');
    const records = drafts.map((d, i) => buildFmeaRecord(d, { id: `T-${i}`, username: 'u1' }));
    const kpi = computeFmeaKpi(records, { now: new Date(`${TODAY}T00:00:00`) });
    expect(kpi.actions.overdue).toBeGreaterThanOrEqual(1);
  });

  it('「族码」写入 family，非空比例 ≥80%', () => {
    expect(filledRatio(drafts, (d) => d.family)).toBeGreaterThanOrEqual(0.8);
    expect(drafts[0].family).toBe('INT-AF');
    expect(drafts.some((d) => d.family === 'PROC-BLOW')).toBe(true);
  });

  it('复审周期/上次复审/下次复审各归其位（下次复审是日期而不是数字）', () => {
    const cycles = drafts.map((d) => d.reviewCycleDays).filter(Boolean);
    expect(cycles).toContain('365');
    expect(cycles).toContain('90');
    expect(filledRatio(drafts, (d) => d.lastReviewAt)).toBeGreaterThanOrEqual(0.8);
    const dueDates = drafts.map((d) => d.reviewDueAt).filter(Boolean);
    expect(dueDates.length / drafts.length).toBeGreaterThanOrEqual(0.8);
    expect(dueDates.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))).toBe(true);
    expect(drafts[0].reviewCycleDays).toBe('365');
    expect(drafts[0].lastReviewAt).toBe('2026-12-01');
    expect(drafts[0].reviewDueAt).toBe('2027-12-01');
  });

  it('「编码/旧编码」：旧编码进 legacyCode，「编码」进 sourceCode，标题/评分依据有承接', () => {
    expect(drafts[0].legacyCode).toBe('FM-2026-002');
    expect(drafts[0].legacyCode).not.toBe('FMEA-FAM-INTAKE-0001');
    // 「编码」列不再丢弃，落到 sourceCode（源编码 / 外部编码）
    expect(drafts[0].sourceCode).toBe('FMEA-FAM-INTAKE-0001');
    expect(filledRatio(drafts, (d) => d.title)).toBeGreaterThanOrEqual(0.8);
    expect(drafts[0].title).toContain('空气滤清器总成');
    expect(filledRatio(drafts, (d) => d.rationale)).toBeGreaterThanOrEqual(0.8);
    // 「编码」整列都保留在 sourceCode 上（真实数据 22 条全部有值）
    expect(filledRatio(drafts, (d) => d.sourceCode)).toBe(1);
    // 旧编码只有少数历史条目才有
    expect(drafts.filter((d) => d.legacyCode).length).toBe(6);
  });

  it('预防控制 / 探测控制整列映射，非空比例 ≥80%', () => {
    expect(filledRatio(drafts, (d) => d.preventionControl)).toBeGreaterThanOrEqual(0.8);
    expect(filledRatio(drafts, (d) => d.detectionControl)).toBeGreaterThanOrEqual(0.8);
    expect(drafts[0].preventionControl).toContain('刚度 FEA 校核');
    expect(drafts[0].detectionControl).toContain('三坐标');
  });

  it('「措施明细」复合列拆出措施/责任人/计划日期/状态，非空比例 ≥80%', () => {
    // 基础层模板与两条「本条无措施」的拆分链没有措施明细，比例只在有措施的行上统计
    const withAction = drafts.filter((d) => d.action);
    expect(withAction.length).toBeGreaterThanOrEqual(18);
    expect(filledRatio(withAction, (d) => d.owner)).toBeGreaterThanOrEqual(0.8);
    expect(filledRatio(withAction, (d) => d.actionPlanDate)).toBeGreaterThanOrEqual(0.8);
    expect(filledRatio(withAction, (d) => d.actionStatus)).toBeGreaterThanOrEqual(0.8);
    expect(drafts.every((d) => !d.actionStatus || ACTION_STATUSES.includes(d.actionStatus as never))).toBe(true);
    // 首条：A1 / 内容 / 杨浩 / 2027-01-15~— / 进行中 / 验证结果 / 再评级AP
    expect(drafts[0].actionNo).toBe('A1');
    expect(drafts[0].owner).toBe('杨浩');
    expect(drafts[0].actionPlanDate).toBe('2027-01-15');
    expect(drafts[0].actionDoneDate).toBe('');
    expect(drafts[0].actionStatus).toBe('进行中');
    expect(drafts[0].actionVerifyResult).toContain('CAE 刚度复核');
  });
});

describe('parseActionDetail 复合列解析', () => {
  it('计划-实际三种写法：未完成 / 双日期 / 只有计划日期', () => {
    const pendingPlan = parseActionDetail('A1/增加螺钉柱/杨浩/2027-01-15~未完成/进行中/CAE 复核/—/M');
    expect(pendingPlan.actionNo).toBe('A1');
    expect(pendingPlan.action).toBe('增加螺钉柱');
    expect(pendingPlan.owner).toBe('杨浩');
    expect(pendingPlan.actionPlanDate).toBe('2027-01-15');
    expect(pendingPlan.actionDoneDate).toBe('');
    expect(pendingPlan.actionStatus).toBe('进行中');
    expect(pendingPlan.actionVerifyResult).toBe('CAE 复核');

    const bothDates = parseActionDetail('A2/发泡 SPC 管控/代园/2026-11-30~2026-11-20/已验证/首件 + 过程能力研究/M');
    expect(bothDates.actionPlanDate).toBe('2026-11-30');
    expect(bothDates.actionDoneDate).toBe('2026-11-20');
    // 「已验证」归入受控值「已完成」，验证结果独立保留
    expect(bothDates.actionStatus).toBe('已完成');
    expect(bothDates.actionVerifyResult).toBe('首件 + 过程能力研究');

    const planOnly = parseActionDetail('B1/增加卡扣/张文明/2027-01-15/未开始/刚度 CAE/—/M');
    expect(planOnly.actionPlanDate).toBe('2027-01-15');
    expect(planOnly.actionDoneDate).toBe('');
    expect(planOnly.actionStatus).toBe('未开始');
  });

  it('状态映射：逾期 → 进行中（保持未闭环），已验证 → 已完成，其余受控值原样', () => {
    expect(parseActionDetail('X/y/z/2026-12-10~—/逾期/a/—/H').actionStatus).toBe('进行中');
    expect(parseActionDetail('X/y/z/2026-12-10~—/已验证/a/—/H').actionStatus).toBe('已完成');
    expect(parseActionDetail('X/y/z/2026-12-10~2026-12-01/已关闭/a/—/H').actionStatus).toBe('已关闭');
    expect(parseActionDetail('X/y/z/2026-12-10~2026-12-01/已完成/a/—/H').actionStatus).toBe('已完成');
    expect(parseActionDetail('X/y/z/2026-12-10~—/未开始/a/—/H').actionStatus).toBe('未开始');
    expect(parseActionDetail('X/y/z/2026-12-10~—/待定/a/—/H').actionStatus).toBe('');
  });

  it('段数不足时容错：缺的字段留空，多余的段只进 note', () => {
    const short = parseActionDetail('A1/只有措施号与内容');
    expect(short.actionNo).toBe('A1');
    expect(short.action).toBe('只有措施号与内容');
    expect(short.owner).toBe('');
    expect(short.actionPlanDate).toBe('');
    expect(short.actionStatus).toBe('');

    const extra = parseActionDetail('A1/内容/杨浩/2027-01-15~—/进行中/验证/—/M/A2/第二条/李四/2027-02-01~—/未开始/—/—/L');
    expect(extra.action).toBe('内容');
    expect(extra.actionStatus).toBe('进行中');
    expect(extra.note).toContain('A2');
    expect(extra.actionVerifyResult).toBe('验证');

    expect(parseActionDetail('').action).toBe('');
    expect(parseActionDetail('—').actionStatus).toBe('');
  });
});

describe('编码列与旧编码列的取舍', () => {
  const HEADER = [
    '机种名称',
    '部件名称',
    '失效模式',
    '编码',
    '旧编码',
    '状态',
    '版本',
    '族码',
    '复审周期(天)',
    '上次复审',
    '下次复审',
  ];

  it('只有「编码」列时按历史编码承接，同时写入源编码', () => {
    const res = parseFmeaRows([
      ['机种名称', '部件名称', '失效模式', '编码'],
      ['A 车型', '空滤器壳体', '卡扣根部断裂', 'FM-2026-009'],
    ]);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].draft.legacyCode).toBe('FM-2026-009');
    expect(res.rows[0].draft.sourceCode).toBe('FM-2026-009');
  });

  it('「编码」与「旧编码」同时存在时只取旧编码，编码进 sourceCode', () => {
    const res = parseFmeaRows([
      HEADER,
      [
        'A 车型',
        '空滤器壳体',
        '卡扣根部断裂',
        'FMEA-CASE-0001',
        'FM-2026-009',
        '已发布',
        'V2.0',
        'SEAL-ORING',
        '90',
        '2026-01-05',
        '2026-04-05',
      ],
    ]);
    expect(res.rows).toHaveLength(1);
    const d = res.rows[0].draft;
    expect(d.legacyCode).toBe('FM-2026-009');
    expect(d.sourceCode).toBe('FMEA-CASE-0001');
    expect(d.status).toBe('published');
    expect(d.version).toBe('V2.0');
    expect(d.family).toBe('SEAL-ORING');
    expect(d.reviewCycleDays).toBe('90');
    expect(d.lastReviewAt).toBe('2026-01-05');
    expect(d.reviewDueAt).toBe('2026-04-05');
  });

  it('无法识别的状态退回草稿并给出警告', () => {
    const res = parseFmeaRows([
      ['机种名称', '部件名称', '失效模式', '状态'],
      ['A 车型', '空滤器壳体', '卡扣根部断裂', '待定状态'],
    ]);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].draft.status).toBe('draft');
    expect(res.warnings.join('；')).toContain('待定状态');
  });
});

describe('KPI 口径变化', () => {
  const NOW = new Date('2026-12-23T12:00:00');
  const base: Partial<FmeaDraft> = {
    title: '卡扣根部断裂',
    layer: '项目层',
    entryType: 'DFMEA',
    methodVersion: 'AIAG&VDA 第五版',
    confidentiality: '内部',
    scope: '进气系统全系',
    failureMode: '卡扣根部断裂',
    failureCause: '根部圆角不足',
    failureEffect: '壳体脱落',
    severity: '8',
    occurrence: '5',
    detection: '4',
    action: '根部加厚',
    owner: '张三',
    actionPlanDate: '2026-12-31',
  };
  const make = (id: string, overrides: Partial<FmeaDraft> = {}) =>
    buildFmeaRecord({ ...emptyFmeaDraft(), ...base, ...overrides }, { id, username: 'u1' });

  it('失效链完整率追加预防控制与探测控制', () => {
    const full = make('FM-001', { preventionControl: '根部圆角 ≥0.5mm', detectionControl: '首件剖切' });
    const noControl = make('FM-002');
    const onlyPrevent = make('FM-003', { preventionControl: '根部圆角 ≥0.5mm' });
    const kpi = computeFmeaKpi([full, noControl, onlyPrevent], { now: NOW });
    expect(kpi.chainCompleteCount).toBe(1);
    expect(kpi.chainCompleteRate).toBeCloseTo(1 / 3, 6);
  });

  it('必填完整率包含条目名称（title）', () => {
    const withTitle = make('FM-010', {
      preventionControl: '根部圆角',
      detectionControl: '首件剖切',
    });
    const noTitle = make('FM-011', {
      title: '',
      preventionControl: '根部圆角',
      detectionControl: '首件剖切',
    });
    const kpi = computeFmeaKpi([withTitle, noTitle], { now: NOW });
    expect(kpi.fieldCompleteCount).toBe(1);
    expect(kpi.fieldCompleteRate).toBeCloseTo(0.5, 6);
    expect(kpi.incompleteIds).toEqual(['FM-011']);
  });
});
