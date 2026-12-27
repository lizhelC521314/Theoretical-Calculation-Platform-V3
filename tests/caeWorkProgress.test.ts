import { describe, expect, it } from 'vitest';
import { buildTaskProgress } from '../src/caeWork/progress';
import type { CaeTask } from '../src/caeWork/types';

const NOW = '2026-12-27T02:00:00.000Z';

function baseTask(): CaeTask {
  return {
    id: 'task-1',
    code: 'CAE-2026-0001',
    projectId: null,
    projectName: '长安 CS75',
    title: '进气系统 / CFD / 2026-12-31',
    analysisType: 'CFD',
    priority: 'P2',
    assigneeId: '',
    assigneeName: '',
    createdById: 'designer-1',
    createdByName: '王工',
    dueDate: '2026-12-31',
    conditions: [],
    inputConfirmed: false,
    acceptanceCriteria: '',
    report: null,
    reviews: [],
    acceptance: null,
    status: 'pending_assign',
    auditLog: [
      { at: '2026-12-20T01:00:00.000Z', byId: 'designer-1', byName: '王工', action: '创建任务单', note: '' },
    ],
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-20T01:00:00.000Z',
  };
}

function assignedTask(): CaeTask {
  return {
    ...baseTask(),
    assigneeId: 'eng-1',
    assigneeName: '叶云将',
    status: 'assigned',
    auditLog: [
      ...baseTask().auditLog,
      { at: '2026-12-21T01:00:00.000Z', byId: 'leader-1', byName: '室主任', action: '派工', note: '指派给叶云将' },
    ],
  };
}

function reportTask(): CaeTask {
  return {
    ...assignedTask(),
    status: 'in_review',
    inputConfirmed: true,
    report: {
      number: 'RPT-001', version: 'V1.0', conclusion: '满足要求', attachmentPath: 'D:/report.pdf',
      submittedAt: '2026-12-23T01:00:00.000Z',
    },
  };
}

describe('任务需求七环节进度', () => {
  it('新需求从任务确认开始，未完成环节为黑色', () => {
    const steps = buildTaskProgress(baseTask(), NOW);
    expect(steps.map((s) => s.label)).toEqual([
      '任务确认', '任务分配', '正在分析', '分析报告', '报告审核', '下载报告', '任务验收',
    ]);
    expect(steps[0]).toMatchObject({ current: true, tone: 'pending', owner: 'CAE室主任' });
    expect(steps.every((s) => s.tone === 'pending')).toBe(true);
  });

  it('派工后确认与分配变绿，任务责任人进入正在分析', () => {
    const steps = buildTaskProgress(assignedTask(), NOW);
    expect(steps[0].tone).toBe('done');
    expect(steps[1].tone).toBe('done');
    expect(steps[2]).toMatchObject({ current: true, tone: 'pending' });
    expect(steps[2].owner).toContain('叶云将');
  });

  it('提交报告后前四环完成，报告审核责任人为室主任', () => {
    const steps = buildTaskProgress(reportTask(), NOW);
    expect(steps.slice(0, 4).every((s) => s.tone === 'done')).toBe(true);
    expect(steps[4]).toMatchObject({ current: true, owner: 'CAE室主任' });
  });

  it('审核完成后由产品设计师下载报告和验收', () => {
    const reviewed: CaeTask = {
      ...reportTask(),
      status: 'pending_acceptance',
      reviews: [
        { node: 'technical', decision: 'pass', opinion: '', reviewerId: 'leader-1', reviewerName: '室主任', at: '2026-12-24T01:00:00.000Z' },
        { node: 'standard', decision: 'pass', opinion: '', reviewerId: 'leader-1', reviewerName: '室主任', at: '2026-12-24T02:00:00.000Z' },
        { node: 'approval', decision: 'pass', opinion: '', reviewerId: 'leader-1', reviewerName: '室主任', at: '2026-12-24T03:00:00.000Z' },
      ],
    };
    const steps = buildTaskProgress(reviewed, NOW);
    expect(steps[4].tone).toBe('done');
    expect(steps[5]).toMatchObject({ current: true, owner: '王工（产品设计师）' });
    expect(steps[6].owner).toBe('王工（产品设计师）');

    const downloaded = buildTaskProgress({
      ...reviewed,
      auditLog: [...reviewed.auditLog, { at: '2026-12-25T01:00:00.000Z', byId: 'designer-1', byName: '王工', action: '下载报告', note: 'RPT-001' }],
    }, NOW);
    expect(downloaded[5].tone).toBe('done');
    expect(downloaded[6].current).toBe(true);
  });

  it('拒绝接受后任务确认保持完成，任务分配退回未完成', () => {
    const rejected: CaeTask = {
      ...assignedTask(),
      status: 'pending_assign',
      auditLog: [...assignedTask().auditLog, { at: '2026-12-22T01:00:00.000Z', byId: 'eng-1', byName: '叶云将', action: '拒绝接受任务', note: '输入缺失' }],
    };
    const steps = buildTaskProgress(rejected, NOW);
    expect(steps[0].tone).toBe('done');
    expect(steps[1]).toMatchObject({ tone: 'pending', current: true });
  });

  it('要求完成日期后未完成环节为红色，按期完成为绿色，超期完成也为红色', () => {
    const onTime = buildTaskProgress({
      ...reportTask(),
      dueDate: '2026-12-24',
    }, NOW);
    expect(onTime.slice(0, 4).every((s) => s.tone === 'done')).toBe(true);
    expect(onTime.slice(4).every((s) => s.tone === 'overdue')).toBe(true);

    const late = buildTaskProgress({
      ...reportTask(),
      dueDate: '2026-12-22',
      report: { ...reportTask().report!, submittedAt: '2026-12-23T01:00:00.000Z' },
    }, NOW);
    expect(late[2]).toMatchObject({ tone: 'overdue', statusText: '超期完成' });
    expect(late[3].tone).toBe('overdue');
  });
});
