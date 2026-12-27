import { describe, expect, it } from 'vitest';
import { canAcceptAssignment, isAssignee, isRequester } from '../src/caeWork/workflow';
import type { CaeTask } from '../src/caeWork/types';

function baseTask(over: Partial<CaeTask> = {}): CaeTask {
  return {
    id: 'task-1',
    code: 'CAE-2026-0001',
    projectId: null,
    projectName: '长安 CS75',
    title: '进气系统 / CFD / 2026-12-31',
    analysisType: 'CFD',
    priority: 'P2',
    assigneeId: 'old-id',
    assigneeUsername: 'li-test',
    assigneeName: '李-test',
    createdById: 'designer-old-id',
    createdByUsername: 'li-gong-02',
    createdByName: '李工02',
    dueDate: '2026-12-31',
    conditions: [],
    inputConfirmed: false,
    acceptanceCriteria: '',
    report: null,
    reviews: [],
    acceptance: null,
    status: 'assigned',
    auditLog: [],
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-20T01:00:00.000Z',
    ...over,
  } as CaeTask;
}

/** 账号重装 / 重新注册后用户ID变化，按任务中保存的用户名快照维持关联 */
describe('任务负责人识别（用户名快照兜底）', () => {
  it('ID 一致时直接判定为负责人', () => {
    const t = baseTask({ assigneeId: 'u1', assigneeUsername: 'zhangsan', assigneeName: '张三' });
    expect(isAssignee(t, { id: 'u1', username: 'zhangsan', displayName: '张三', role: 'engineer' })).toBe(true);
  });

  it('ID 不一致但用户名快照一致时仍判定为负责人', () => {
    const t = baseTask({ assigneeId: 'old-id', assigneeUsername: 'li-test', assigneeName: '李-test' });
    expect(isAssignee(t, { id: 'new-id', username: 'li-test', displayName: '李-test', role: 'engineer' })).toBe(
      true,
    );
  });

  it('ID 不一致且没有用户名快照时不认领（历史预设负责人须先绑定）', () => {
    const t = baseTask({ assigneeId: 'old-id', assigneeUsername: undefined, assigneeName: '李-test' });
    expect(isAssignee(t, { id: 'new-id', username: 'li-test', displayName: '李-test', role: 'engineer' })).toBe(
      false,
    );
  });

  it('历史预设负责人不能凭用户名直接认领', () => {
    const t = baseTask({ assigneeId: 'preset:李-test', assigneeUsername: 'li-test', assigneeName: '李-test' });
    expect(isAssignee(t, { id: 'u1', username: 'li-test', displayName: '李-test', role: 'engineer' })).toBe(false);
  });

  it('需求方按用户名快照识别', () => {
    const t = baseTask({ createdById: 'designer-old', createdByUsername: 'li-gong-02', createdByName: '李工02' });
    expect(
      isRequester(t, { id: 'designer-new', username: 'li-gong-02', displayName: '李工02', role: 'engineer' }),
    ).toBe(true);
  });

  it('待接单状态下负责人可接单（用户名快照兜底）', () => {
    const t = baseTask({ status: 'assigned', assigneeId: 'old-id', assigneeUsername: 'li-test' });
    expect(
      canAcceptAssignment(t, { id: 'new-id', username: 'li-test', displayName: '李-test', role: 'engineer' }),
    ).toBe(true);
  });
});
