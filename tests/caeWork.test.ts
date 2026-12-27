import { describe, expect, it } from 'vitest';
import {
  CaeWorkflowError,
  SUBMIT_CHECKLIST,
  acceptAssignment,
  acceptResult,
  assertAnalysisUnique,
  assignTask,
  bindLegacyAssignee,
  canAcceptAssignment,
  canAcceptResult,
  canAssign,
  canReview,
  canSubmitReport,
  cancelTask,
  checklistTemplates,
  confirmInput,
  createTask,
  markReportDownloaded,
  nextReviewNode,
  refineDemand,
  rejectAssignment,
  reviewProgress,
  reviewTask,
  submitReport,
  type Actor,
  type ReviewFormInput,
} from '../src/caeWork/workflow';
import type {
  CaeCheckItem,
  CaeCondition,
  CaeErrorClass,
  CaeReviewNode,
  CaeTask,
} from '../src/caeWork/types';

const leader: Actor = { id: 'u-leader', username: 'leader', displayName: '室主任', role: 'admin' };
const engineer: Actor = { id: 'u-eng', username: 'eng', displayName: '工程师甲', role: 'engineer' };
const requester: Actor = { id: 'u-req', username: 'req', displayName: '需求方', role: 'engineer' };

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

const T0 = '2026-01-05T09:00:00.000Z';
const T1 = '2026-01-06T09:00:00.000Z';
const T2 = '2026-01-07T09:00:00.000Z';
const T3 = '2026-01-08T09:00:00.000Z';

function condition(name = '额定工况'): CaeCondition {
  return {
    id: `c-${name}`,
    name,
    type: '静强度',
    material: 'DC01',
    standard: 'Q/CAE 001',
    boundary: '进气口 2kPa',
    target: '应力 < 120MPa',
  };
}

/** 需求方提交一张未派工的任务单 */
function newTask(): CaeTask {
  return createTask(
    {
      id: 'task-1',
      code: 'CAE-2026-0001',
      projectId: 'p-1',
      projectName: '长安 CS75-2025',
      customer: '长安',
      projectCode: 'CS75-2025',
      productName: '空滤壳体',
      taskNode: '2026-01-10',
      title: '空滤壳体静强度校核',
      analysisType: '强度/刚度',
      priority: 'P1',
      dueDate: '2026-01-20',
      acceptanceCriteria: '最大应力 ≤ 屈服 80%',
      conditions: [condition()],
    },
    requester,
    T0,
  );
}

/** 走到「审核中」：派工 → 接单 → 确认输入 → 提交报告 */
function toReview(): CaeTask {
  let t = newTask();
  t = assignTask(t, { id: engineer.id, name: '工程师甲' }, leader, T0);
  t = acceptAssignment(t, engineer, T1);
  t = confirmInput(t, engineer, '', T1);
  t = submitReport(
    t,
    { number: 'CAE-RPT-001', version: 'V1.0', conclusion: '满足要求', attachmentPath: '' },
    engineer,
    T1,
    selfCheck(),
  );
  return t;
}

describe('CAE 任务管理状态机', () => {
  it('创建任务单默认待派工，并记录审计', () => {
    const t = newTask();
    expect(t.status).toBe('pending_assign');
    expect(t.createdById).toBe(requester.id);
    expect(t.auditLog[0].action).toBe('创建任务单');
    expect(t.conditions).toHaveLength(1);
    expect(t.customer).toBe('长安');
    expect(t.projectCode).toBe('CS75-2025');
    expect(t.productName).toBe('空滤壳体');
    expect(t.taskNode).toBe('2026-01-10');
  });

  it('创建时直接指定负责人则进入待接单', () => {
    const t = createTask(
      {
        id: 'task-2',
        code: 'CAE-2026-0002',
        projectId: null,
        projectName: '',
        title: '模态复核',
        analysisType: '模态/NVH',
        priority: 'P2',
        dueDate: '',
        acceptanceCriteria: '',
        conditions: [],
        assignee: { id: engineer.id, name: '工程师甲' },
      },
      leader,
      T0,
    );
    expect(t.status).toBe('assigned');
    expect(t.assigneeId).toBe(engineer.id);
  });

  it('只有室主任能派工，只有被指派人能接单', () => {
    const t = newTask();
    expect(canAssign(t, leader)).toBe(true);
    expect(canAssign(t, requester)).toBe(false);
    expect(() => assignTask(t, { id: engineer.id, name: '工程师甲' }, requester, T0)).toThrow(
      CaeWorkflowError,
    );
    const assigned = assignTask(t, { id: engineer.id, name: '工程师甲' }, leader, T0);
    expect(assigned.status).toBe('assigned');
    expect(() => acceptAssignment(assigned, requester, T1)).toThrow(CaeWorkflowError);
    expect(acceptAssignment(assigned, engineer, T1).status).toBe('in_progress');
  });

  it('负责人可确认接受，也可填写理由拒绝并退回待派工', () => {
    const assigned = assignTask(newTask(), { id: engineer.id, name: '工程师甲' }, leader, T0);
    const accepted = acceptAssignment(assigned, engineer, T1);
    expect(accepted.status).toBe('in_progress');
    expect(accepted.auditLog.at(-1)?.action).toBe('确认接受任务');

    expect(() => rejectAssignment(assigned, requester, '无法承担', T1)).toThrow('仅被指派');
    expect(() => rejectAssignment(assigned, engineer, '  ', T1)).toThrow('拒绝理由');
    const rejected = rejectAssignment(assigned, engineer, '缺少材料牌号和试验边界', T1);
    expect(rejected.status).toBe('pending_assign');
    expect(rejected.inputConfirmed).toBe(false);
    expect(rejected.auditLog.at(-1)).toMatchObject({
      action: '拒绝接受任务',
      note: '缺少材料牌号和试验边界',
      byId: engineer.id,
    });
    expect(canAssign(rejected, leader)).toBe(true);
    const reassigned = assignTask(rejected, { id: 'u-eng-2', name: '工程师乙' }, leader, T2);
    expect(reassigned.assigneeId).toBe('u-eng-2');
    expect(reassigned.status).toBe('assigned');
  });

  it('报告编号在三节点审核通过后由系统自动分配', () => {
    let t = toReview();
    t = { ...t, report: { ...t.report!, number: '' } };
    t = reviewTask(t, 'technical', 'pass', '', leader, T1, form('technical'));
    t = reviewTask(t, 'standard', 'pass', '', leader, T2, form('standard'));
    expect(t.report?.number).toBe('');
    t = reviewTask(t, 'approval', 'pass', '', leader, T3, form('approval'));
    expect(t.report?.number).toBe('CAE-RPT-2026-0001');
  });

  it('审核完成后产品设计师可下载报告并留下记录', () => {
    let t = toReview();
    t = { ...t, report: { ...t.report!, attachmentPath: 'D:/reports/RPT-001.pdf' } };
    t = reviewTask(t, 'technical', 'pass', '', leader, T1, form('technical'));
    t = reviewTask(t, 'standard', 'pass', '', leader, T2, form('standard'));
    t = reviewTask(t, 'approval', 'pass', '', leader, T3, form('approval'));
    expect(t.status).toBe('pending_acceptance');
    expect(() => markReportDownloaded(t, engineer, T3)).toThrow('仅产品设计师');
    const downloaded = markReportDownloaded(t, requester, T3);
    expect(downloaded.auditLog.at(-1)).toMatchObject({
      action: '下载报告', byId: requester.id, note: 'CAE-RPT-001',
    });
  });

  it('未确认输入条件不允许提交报告', () => {
    let t = newTask();
    t = assignTask(t, { id: engineer.id, name: '工程师甲' }, leader, T0);
    t = acceptAssignment(t, engineer, T1);
    expect(canSubmitReport(t, engineer)).toBe(false);
    expect(() =>
      submitReport(t, { number: 'R-1', version: 'V1.0', conclusion: '', attachmentPath: '' }, engineer, T1),
    ).toThrow('请先确认输入条件');
  });

  it('三节点审核必须按 技术 → 标准化 → 批准 顺序签署', () => {
    let t = toReview();
    expect(t.status).toBe('in_review');
    expect(nextReviewNode(t)).toBe('technical');
    expect(() => reviewTask(t, 'approval', 'pass', '', leader, T2)).toThrow('顺序');
    t = reviewTask(t, 'technical', 'pass', '结构合理', leader, T2, form('technical'));
    expect(t.status).toBe('in_review');
    expect(reviewProgress(t)).toEqual({ done: 1, total: 3 });
    t = reviewTask(t, 'standard', 'pass', '命名规范', leader, T2, form('standard'));
    expect(t.status).toBe('in_review');
    t = reviewTask(t, 'approval', 'pass', '同意归档', leader, T2);
    expect(t.status).toBe('pending_acceptance');
    expect(reviewProgress(t)).toEqual({ done: 3, total: 3 });
  });

  it('任一节点退回则转返工并清空已签节点', () => {
    let t = toReview();
    t = reviewTask(t, 'technical', 'pass', '', leader, T2, form('technical'));
    t = reviewTask(t, 'standard', 'reject', '网格无关性不足', leader, T2, form('standard', 'severe'));
    expect(t.status).toBe('rework');
    expect(t.reviews).toHaveLength(0);
    // 返工清空已签节点，但签署历史只增不删
    expect(t.reviewHistory).toHaveLength(2);
    expect(t.reviewHistory?.[1].errorClass).toBe('severe');
    expect(nextReviewNode(t)).toBe('technical');
  });

  it('返工后重新提交报告重新走三节点', () => {
    let t = toReview();
    t = reviewTask(t, 'technical', 'reject', '边界条件错误', leader, T2, form('technical', 'general'));
    t = confirmInput(t, engineer, '已修正边界', T2);
    t = submitReport(
      t,
      { number: 'CAE-RPT-002', version: 'V1.1', conclusion: '已修正', attachmentPath: '' },
      engineer,
      T3,
      selfCheck(),
    );
    expect(t.status).toBe('in_review');
    expect(t.reviews).toHaveLength(0);
  });

  it('需求方验收通过后归档，且仅需求方或室主任可验收', () => {
    let t = toReview();
    t = reviewTask(t, 'technical', 'pass', '', leader, T2, form('technical'));
    t = reviewTask(t, 'standard', 'pass', '', leader, T2, form('standard'));
    t = reviewTask(t, 'approval', 'pass', '', leader, T2);
    expect(canAcceptResult(t, requester)).toBe(true);
    expect(canAcceptResult(t, engineer)).toBe(false);
    expect(() =>
      acceptResult(t, { decision: 'pass', score: 5, opinion: '' }, engineer, T3),
    ).toThrow(CaeWorkflowError);
    t = acceptResult(t, { decision: 'pass', score: 5, opinion: '满足要求' }, requester, T3);
    expect(t.status).toBe('archived');
    expect(t.acceptance?.score).toBe(5);
  });

  it('验收不通过必须填写意见并转返工', () => {
    let t = toReview();
    t = reviewTask(t, 'technical', 'pass', '', leader, T2, form('technical'));
    t = reviewTask(t, 'standard', 'pass', '', leader, T2, form('standard'));
    t = reviewTask(t, 'approval', 'pass', '', leader, T2);
    expect(() =>
      acceptResult(t, { decision: 'reject', score: 2, opinion: ' ' }, requester, T3),
    ).toThrow('验收不通过');
    t = acceptResult(t, { decision: 'reject', score: 2, opinion: '工况缺少高温工况' }, requester, T3);
    expect(t.status).toBe('rework');
  });

  it('非室主任不能审核；已取消任务不能再取消', () => {
    const t = toReview();
    expect(canReview(t, engineer)).toBe(false);
    expect(() => reviewTask(t, 'technical', 'pass', '', engineer, T2)).toThrow(CaeWorkflowError);
    const cancelled = cancelTask(t, requester, '需求变更', T3);
    expect(cancelled.status).toBe('cancelled');
    expect(() => cancelTask(cancelled, requester, '', T3)).toThrow(CaeWorkflowError);
  });

  it('几何模型路径与正式负责人：同名不同用户ID不能接单', () => {
    const yun: Actor = { id: 'u-yun', username: 'yun', displayName: '叶云将', role: 'engineer' };
    const created = createTask(
      {
        id: 'task-3',
        code: 'CAE-2026-0003',
        projectId: 'p-1',
        projectName: '长安 CS75-2025',
        title: '进气口噪声分析',
        analysisType: '进气口噪声',
        priority: 'P2',
        dueDate: '2026-02-10',
        acceptanceCriteria: '',
        conditions: [condition()],
        modelPath: 'D:/models/空滤壳体.stp',
        assignee: { id: yun.id, name: '叶云将' },
      },
      leader,
      T0,
    );
    expect(created.modelPath).toBe('D:/models/空滤壳体.stp');
    expect(created.status).toBe('assigned');
    expect(created.assigneeId).toBe('u-yun');
    expect(canAcceptAssignment(created, yun)).toBe(true);
    expect(canAcceptAssignment(created, { ...engineer, displayName: '叶云将' })).toBe(false);
    const accepted = acceptAssignment(created, yun, T1);
    expect(accepted.assigneeId).toBe('u-yun');
    expect(accepted.status).toBe('in_progress');
  });

  it('派工禁止姓名伪ID，历史预设负责人由室主任绑定正式用户ID', () => {
    expect(() =>
      assignTask(newTask(), { id: 'preset:工程师甲', name: '工程师甲' }, leader, T0),
    ).toThrow('正式账号');

    const legacy: CaeTask = {
      ...newTask(),
      assigneeId: 'preset:工程师甲',
      assigneeName: '工程师甲',
      status: 'assigned',
    };
    expect(canAcceptAssignment(legacy, engineer)).toBe(false);
    expect(() => bindLegacyAssignee(legacy, engineer, requester, T1)).toThrow('仅室主任');
    const bound = bindLegacyAssignee(legacy, engineer, leader, T1);
    expect(bound.assigneeId).toBe(engineer.id);
    expect(canAcceptAssignment(bound, engineer)).toBe(true);
    expect(canAcceptAssignment(bound, { ...engineer, id: 'u-other', username: 'eng-other' })).toBe(false);
    expect(legacy.assigneeId).toBe('preset:工程师甲');
  });

  it('调用状态机不修改入参（纯函数）', () => {
    const t = newTask();
    const snapshot = JSON.stringify(t);
    assignTask(t, { id: engineer.id, name: '工程师甲' }, leader, T0);
    expect(JSON.stringify(t)).toBe(snapshot);
  });
});

describe('分析需求重复校验与室主任细化', () => {
  it('同一模型同一分析类型下，材料与工况同时相同才判重', () => {
    const existing: CaeTask = {
      ...newTask(),
      modelPath: 'D:/models/A.stp',
      conditions: [{ ...condition(), type: '强度' }],
    };
    const candidate: CaeTask = {
      ...newTask(),
      id: 'task-duplicate',
      code: 'CAE-2026-0099',
      modelPath: 'd:/models/A.stp',
      conditions: [{ ...condition(), type: '强度', standard: '另一标准仍判重' }],
    };
    expect(() => assertAnalysisUnique([existing], candidate)).toThrow('重复');
    expect(() =>
      assertAnalysisUnique(
        [existing],
        { ...candidate, conditions: [{ ...candidate.conditions[0], material: 'AL6061' }] },
      ),
    ).not.toThrow();
    expect(() =>
      assertAnalysisUnique(
        [existing],
        { ...candidate, conditions: [{ ...candidate.conditions[0], name: '极限工况' }] },
      ),
    ).not.toThrow();
    expect(() =>
      assertAnalysisUnique(
        [existing],
        { ...candidate, conditions: [{ ...candidate.conditions[0], type: '爆破' }] },
      ),
    ).not.toThrow();
    expect(() =>
      assertAnalysisUnique([], {
        ...candidate,
        conditions: [candidate.conditions[0], { ...candidate.conditions[0], id: 'c-second' }],
      }),
    ).toThrow('重复分析项');
  });

  it('仅室主任可在待派工阶段细化，负责人及其他阶段不能修改', () => {
    const original = newTask();
    const input = {
      customer: '长安',
      projectCode: 'CS75-2025',
      productName: '空滤壳体',
      taskNode: '2026-02-20',
      modelPath: 'D:/models/B.stp',
      conditions: [
        {
          ...condition('极限压力工况'),
          type: '爆破',
          material: 'DC02',
          standard: 'Q/CAE 002',
          boundary: '5kPa',
          target: '',
        },
      ],
      dueDate: '2026-03-01',
      acceptanceCriteria: '满足爆破压力要求',
      priority: 'P1' as const,
      nature: 'production' as const,
      grade: 'A' as const,
    };
    expect(() =>
      refineDemand(original, { ...input, taskNode: '2026/02/20' }, leader, T1, [original]),
    ).toThrow('YYYY-MM-DD');
    expect(() => refineDemand(original, input, engineer, T1, [original])).toThrow('仅室主任');
    expect(() =>
      refineDemand({ ...original, status: 'assigned' }, input, leader, T1, [original]),
    ).toThrow('待派工');

    const refined = refineDemand(original, input, leader, T1, [original]);
    expect(refined.title).toBe('空滤壳体 / 爆破 / 2026-02-20');
    expect(refined.conditions[0]).toMatchObject({
      type: '爆破',
      material: 'DC02',
      name: '极限压力工况',
      target: 'Q/CAE 002',
      standard: undefined,
      boundary: '5kPa',
    });
    expect(refined.auditLog.at(-1)?.action).toBe('细化任务需求');

    const multi = refineDemand(
      original,
      {
        ...input,
        conditions: [
          ...input.conditions,
          { ...condition('额定工况'), type: '强度', material: 'DC01', standard: 'Q/CAE 001' },
        ],
      },
      leader,
      T1,
      [original],
    );
    expect(multi.conditions).toHaveLength(2);
    expect(multi.analysisType).toBe('爆破、强度');
    expect(multi.title).toBe('空滤壳体 / 爆破、强度 / 2026-02-20');

    const duplicate: CaeTask = {
      ...newTask(),
      id: 'task-other',
      code: 'CAE-2026-0100',
      modelPath: input.modelPath,
      conditions: [
        {
          ...condition('极限压力工况'),
          type: '爆破',
          material: 'DC02',
          standard: 'Q/CAE 002',
        },
      ],
    };
    expect(() => refineDemand(original, input, leader, T1, [original, duplicate])).toThrow('重复');
  });
});

describe('审核质量闭环（附表 5、9、10、11）', () => {
  it('未完成检查清单不能签署技术审核', () => {
    const t = toReview();
    expect(() => reviewTask(t, 'technical', 'pass', '', leader, T2)).toThrow('检查清单');
  });

  it('检查清单存在不符合项不能通过', () => {
    const t = toReview();
    const f = form('technical');
    f.checklist![2] = { ...f.checklist![2], result: 'fail' };
    expect(() => reviewTask(t, 'technical', 'pass', '', leader, T2, f)).toThrow('不符合');
  });

  it('退回必须选择错误分类与严重度', () => {
    const t = toReview();
    expect(() =>
      reviewTask(t, 'technical', 'reject', '网格无关性不足', leader, T2, form('technical')),
    ).toThrow('错误分类');
  });

  it('报告提交前自检全部确认方可提交', () => {
    let t = newTask();
    t = assignTask(t, { id: engineer.id, name: '工程师甲' }, leader, T0);
    t = acceptAssignment(t, engineer, T1);
    t = confirmInput(t, engineer, '', T1);
    const report = { number: 'R-9', version: 'V1.0', conclusion: '', attachmentPath: '' };
    expect(() => submitReport(t, report, engineer, T2)).toThrow('自检');
    const partial = selfCheck();
    partial[0] = { ...partial[0], result: 'fail' };
    expect(() => submitReport(t, report, engineer, T2, partial)).toThrow('自检');
    const ok = submitReport(t, report, engineer, T2, selfCheck());
    expect(ok.report?.selfCheck).toHaveLength(7);
  });

  it('审核签署写入检查清单与只增不删的签署历史', () => {
    let t = toReview();
    t = reviewTask(t, 'technical', 'pass', '', leader, T2, form('technical'));
    expect(t.reviews[0].checklist).toHaveLength(8);
    expect(t.reviewHistory).toHaveLength(1);
    expect(t.reviewHistory?.[0].node).toBe('technical');
  });
});

