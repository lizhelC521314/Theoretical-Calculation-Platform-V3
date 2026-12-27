import { describe, expect, it } from 'vitest';
import {
  acceptResult,
  acceptAssignment,
  confirmInput,
  createTask,
  reviewTask,
  submitReport,
  SUBMIT_CHECKLIST,
  checklistTemplates,
  type Actor,
  type ReviewFormInput,
} from '../src/caeWork/workflow';
import {
  buildMonthlyMarkdown,
  computeMonthMetrics,
  everReturned,
  firstRoundResult,
  firstSubmitAt,
  reviewLimitWorkdays,
  selfReviewed,
  workdayDiff,
} from '../src/caeWork/metrics';
import type { CaeCheckItem, CaeCondition, CaeErrorClass, CaeReviewNode, CaeTask } from '../src/caeWork/types';

const leader: Actor = { id: 'u-lead', username: 'lead', displayName: '室主任', role: 'admin' };
const eng: Actor = { id: 'u-eng', username: 'eng', displayName: '工程师甲', role: 'engineer' };
const req: Actor = { id: 'u-req', username: 'req', displayName: '需求方', role: 'engineer' };
const system: Actor = { id: 'u-sys', username: 'sys', displayName: '系统', role: 'admin' };

const NOW = '2026-01-20T09:00:00.000Z';

/** 附表 11 自检：全部确认 */
function selfCheck(): CaeCheckItem[] {
  return SUBMIT_CHECKLIST.map((t) => ({ id: t.id, label: t.label, result: 'pass' as const }));
}

/** 附表 9/10 检查清单：全部符合；退回时附错误分级 */
function form(node: CaeReviewNode, errorClass?: CaeErrorClass): ReviewFormInput {
  return {
    checklist: checklistTemplates(node).map((t) => ({
      id: t.id,
      label: t.label,
      result: 'pass' as const,
    })),
    errorClass,
  };
}

function cond(): CaeCondition {
  return {
    id: `c-${Math.random().toString(36).slice(2, 8)}`,
    name: '额定工况',
    type: '强度/刚度',
    boundary: '',
    target: '',
    novelty: 'variant',
    share: 100,
  };
}

/** 建单 → 接单 → 确认输入，得到可提交报告的任务 */
function baseTask(id: string, dueDate = ''): CaeTask {
  const created = createTask(
    {
      id,
      code: `CAE-2026-${id}`,
      projectId: 'p1',
      projectName: '项目甲',
      title: '静强度校核',
      analysisType: '强度/刚度',
      priority: 'P2',
      nature: 'production',
      grade: 'B',
      dueDate,
      acceptanceCriteria: '',
      conditions: [cond()],
      assignee: { id: eng.id, name: eng.displayName || eng.username },
    },
    req,
    '2026-01-02T09:00:00.000Z',
  );
  const accepted = acceptAssignment(created, eng, '2026-01-02T10:00:00.000Z');
  return confirmInput(accepted, eng, '', '2026-01-02T11:00:00.000Z');
}

function submit(task: CaeTask, at: string): CaeTask {
  return submitReport(
    task,
    { number: 'CAE-R-1', version: 'V1.0', conclusion: '满足', attachmentPath: '' },
    eng,
    at,
    selfCheck(),
  );
}

describe('工作日与审核时限（第三十三条）', () => {
  it('工作日差忽略周末', () => {
    expect(workdayDiff('2026-01-05T09:00:00.000Z', '2026-01-05T18:00:00.000Z')).toBe(0);
    expect(workdayDiff('2026-01-05T09:00:00.000Z', '2026-01-06T09:00:00.000Z')).toBe(1);
    // 2026-01-09 周五 → 01-12 周一，只计 1 个工作日
    expect(workdayDiff('2026-01-09T09:00:00.000Z', '2026-01-12T09:00:00.000Z')).toBe(1);
    expect(workdayDiff('2026-01-14T09:00:00.000Z', '2026-01-20T09:00:00.000Z')).toBe(4);
  });

  it('简单报告 1 个工作日，复杂与关键件 2 个工作日', () => {
    expect(reviewLimitWorkdays(baseTask('t-limit'))).toBe(1);
    expect(reviewLimitWorkdays({ ...baseTask('t-limit2'), analysisType: '碰撞/安全' })).toBe(2);
    expect(reviewLimitWorkdays({ ...baseTask('t-limit3'), grade: 'A' })).toBe(2);
  });
});

describe('首轮结论与自审判定（回看审计留痕）', () => {
  it('首轮三节点全通过 → pass', () => {
    let t = submit(baseTask('t-pass', '2026-01-06'), '2026-01-05T09:00:00.000Z');
    t = reviewTask(t, 'technical', 'pass', '', leader, '2026-01-05T15:00:00.000Z', form('technical'));
    t = reviewTask(t, 'standard', 'pass', '', leader, '2026-01-06T10:00:00.000Z', form('standard'));
    t = reviewTask(t, 'approval', 'pass', '', leader, '2026-01-07T10:00:00.000Z');
    expect(firstRoundResult(t)).toBe('pass');
    expect(everReturned(t)).toBe(false);
    expect(selfReviewed(t)).toBe(false);
  });

  it('首轮退回后重提 → 首轮结论仍为 return', () => {
    let t = submit(baseTask('t-ret'), '2026-01-08T09:00:00.000Z');
    t = reviewTask(t, 'technical', 'reject', '网格无关性不足', leader, '2026-01-08T17:00:00.000Z', form('technical', 'general'));
    expect(firstRoundResult(t)).toBe('return');
    expect(everReturned(t)).toBe(true);
    t = confirmInput(t, eng, '', '2026-01-09T09:00:00.000Z');
    t = submit(t, '2026-01-12T09:00:00.000Z');
    // 重提后首轮结论保持 return，不会被第二轮覆盖
    expect(firstRoundResult(t)).toBe('return');
    expect(firstSubmitAt(t)).toBe('2026-01-08T09:00:00.000Z');
  });

  it('提交人本人签署审核节点即为自审（第三十一条）', () => {
    const created = createTask(
      {
        id: 't-self',
        code: 'CAE-2026-0099',
        projectId: null,
        projectName: '',
        title: '自审报告',
        analysisType: '强度/刚度',
        priority: 'P2',
        grade: 'B',
        dueDate: '',
        acceptanceCriteria: '',
        conditions: [cond()],
        assignee: { id: leader.id, name: leader.displayName! },
      },
      req,
      '2026-01-02T09:00:00.000Z',
    );
    let t = acceptAssignment(created, leader, '2026-01-02T10:00:00.000Z');
    t = confirmInput(t, leader, '', '2026-01-02T11:00:00.000Z');
    t = submitReport(
      t,
      { number: 'CAE-R-9', version: 'V1.0', conclusion: '满足', attachmentPath: '' },
      leader,
      '2026-01-05T09:00:00.000Z',
      selfCheck(),
    );
    t = reviewTask(t, 'technical', 'pass', '', leader, '2026-01-05T10:00:00.000Z', form('technical'));
    expect(selfReviewed(t)).toBe(true);
  });
});

describe('月度指标（第 44 条与附表 7）', () => {
  // T1：按期首投、首轮全通过、按期验收
  let t1 = submit(baseTask('t1', '2026-01-06'), '2026-01-05T09:00:00.000Z');
  t1 = reviewTask(t1, 'technical', 'pass', '', leader, '2026-01-05T15:00:00.000Z', form('technical'));
  t1 = reviewTask(t1, 'standard', 'pass', '', leader, '2026-01-06T10:00:00.000Z', form('standard'));
  t1 = reviewTask(t1, 'approval', 'pass', '', leader, '2026-01-07T10:00:00.000Z');
  t1 = acceptResult(t1, { decision: 'pass', score: 5, opinion: '满足要求' }, req, '2026-01-08T10:00:00.000Z');

  // T2：首轮退回、重提后通过、逾期验收（默认验收、满意度未评价）
  let t2 = submit(baseTask('t2', '2026-01-09'), '2026-01-08T09:00:00.000Z');
  t2 = reviewTask(t2, 'technical', 'reject', '模型简化不当', leader, '2026-01-08T17:00:00.000Z', form('technical', 'severe'));
  t2 = confirmInput(t2, eng, '', '2026-01-09T09:00:00.000Z');
  t2 = submit(t2, '2026-01-12T09:00:00.000Z');
  t2 = reviewTask(t2, 'technical', 'pass', '', leader, '2026-01-12T10:00:00.000Z', form('technical'));
  t2 = reviewTask(t2, 'standard', 'pass', '', leader, '2026-01-13T10:00:00.000Z', form('standard'));
  t2 = reviewTask(t2, 'approval', 'pass', '', leader, '2026-01-14T10:00:00.000Z');
  t2 = acceptResult(t2, { decision: 'pass', score: 4, opinion: '逾期默认验收' }, system, '2026-01-20T08:00:00.000Z');

  // T3：本月到期但未提交
  const t3 = baseTask('t3', '2026-01-20');
  // T4：审核中且节点逾期（1 月 3 日提交，至今未签）
  const t4 = submit(baseTask('t4', ''), '2026-01-03T09:00:00.000Z');

  const tasks = [t1, t2, t3, t4];
  const m = computeMonthMetrics(tasks, '2026-01', { [eng.id]: '仿真工程师' }, NOW);

  it('总体数量与工作量', () => {
    expect(m.newTasks).toBe(4);
    expect(m.firstSubmissions).toBe(3);
    // T1、T2 均验收通过并归档
    expect(m.archived).toBe(2);
    expect(m.conditionCount).toBe(4);
    // 三个任务各 1 个工况：1.0 × 1.0 × 1.1 × 1.0 = 1.1，共 3.3；T4 更新月份为 1 月也计入
    expect(m.workloadTotal).toBeGreaterThan(3.3);
  });

  it('一次通过率与返工率按首次提交报告计', () => {
    expect(m.oncePass.num).toBe(1);
    expect(m.oncePass.den).toBe(3);
    expect(m.oncePass.pending).toBe(1);
    expect(m.oncePass.value).toBeCloseTo(1 / 3, 5);
    expect(m.rework.num).toBe(1);
    expect(m.rework.den).toBe(3);
  });

  it('审核及时率与逾期节点', () => {
    // T1、T2 各 3 个节点按时签署；T4 首签节点逾期计入分母
    expect(m.reviewTimely.num).toBe(6);
    expect(m.reviewTimely.den).toBe(7);
    expect(m.overdueNodes).toBe(1);
  });

  it('按期提交率与验收及时率', () => {
    // 到期任务 T1、T2、T3；前两项按期提交，T3 未提交
    expect(m.submitOnTime.num).toBe(2);
    expect(m.submitOnTime.den).toBe(3);
    // T1 批准 1 月 7 日、1 月 8 日验收（1 个工作日）；T2 批准 1 月 14 日、1 月 20 日验收（4 个工作日）
    expect(m.acceptanceOnTime.num).toBe(1);
    expect(m.acceptanceOnTime.den).toBe(2);
  });

  it('默认验收比例与满意度（默认验收不进均值）', () => {
    expect(m.defaultAcceptance.num).toBe(1);
    expect(m.defaultAcceptance.den).toBe(2);
    expect(m.satisfaction.count).toBe(1);
    expect(m.satisfaction.avg).toBe(5);
  });

  it('问题密度与严重/重大错误（附表 5）', () => {
    // T2 首轮退回选择了“严重”（权重 3），本月首次提交报告覆盖 3 个工况
    expect(m.problemDensity.weight).toBe(3);
    expect(m.problemDensity.conditionCount).toBe(3);
    expect(m.problemDensity.value).toBe(1);
    expect(m.severeErrors).toBe(1);
    expect(m.majorErrors).toBe(0);
  });

  it('按工程师、按项目、按需求方', () => {
    const row = m.engineers.find((e) => e.personId === eng.id)!;
    expect(row.taskCount).toBe(4);
    expect(row.firstSubmissions).toBe(3);
    expect(row.oncePass.num).toBe(1);
    expect(row.submitOnTime.num).toBe(2);

    const project = m.projects.find((p) => p.projectName === '项目甲')!;
    expect(project.taskCount).toBe(4);
    expect(project.firstSubmissions).toBe(3);

    const requester = m.requesters.find((r) => r.personId === req.id)!;
    expect(requester.dueCount).toBe(2);
    expect(requester.onTimeCount).toBe(1);
    expect(requester.defaultCount).toBe(1);
    expect(requester.satisfaction).toBe(5);
  });

  it('平均审核时长按节点统计', () => {
    const technical = m.nodeDurations.find((d) => d.node === 'technical')!;
    // T1：1 月 5 日提交 → 同日签署；T2 第二轮：1 月 12 日提交 → 同日签署
    expect(technical.count).toBe(2);
    expect(technical.avgDays).not.toBeNull();
    expect(technical.avgDays!).toBeLessThan(1);
  });

  it('数据不足的指标返回暂不统计', () => {
    const empty = computeMonthMetrics([], '2026-01', {}, NOW);
    expect(empty.oncePass.value).toBeNull();
    expect(empty.satisfaction.avg).toBeNull();
    expect(empty.engineers).toHaveLength(0);
    expect(empty.notAvailable.length).toBeGreaterThan(0);
  });
});

describe('月报导出（Markdown）', () => {
  it('包含指标、明细与暂不统计说明', () => {
    const t = submit(baseTask('m1', '2026-01-06'), '2026-01-05T09:00:00.000Z');
    const m = computeMonthMetrics([t], '2026-01', { [eng.id]: '仿真工程师' }, NOW);
    const md = buildMonthlyMarkdown(m);
    expect(md).toContain('# CAE 科室月报（2026-01）');
    expect(md).toContain('一次通过率');
    expect(md).toContain('按工程师');
    expect(md).toContain('按项目');
    expect(md).toContain('按需求方');
    expect(md).toContain('暂不统计指标');
    expect(md).toContain('问题密度');
    expect(md).toContain('工程师甲');
  });
});
