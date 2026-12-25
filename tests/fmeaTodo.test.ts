/**
 * 个人待办与逾期升级回归测试（7.2 措施预警 / 7.4 复审提醒）
 *
 * 覆盖：复审到期与临近、措施逾期、待我审核 / 批准、只推给相关人、
 * 逾期超阈值标为「已升级」、汇总与提醒文案。
 */
import { describe, expect, it } from 'vitest';
import { buildFmeaRecord, emptyFmeaDraft, type FmeaRecord } from '../src/report/fmea';
import { collectFmeaTodos, fmeaTodoSummary, fmeaTodoText } from '../src/report/fmeaTodo';
import type { FmeaActor } from '../src/report/fmeaPermissions';
import { newFmeaSignoff } from '../src/report/fmeaSignoff';

const TODAY = '2026-12-25';
const reviewer: FmeaActor = { username: 'u2', role: 'engineer', fmeaRole: '评审人' };
const approver: FmeaActor = { username: 'u3', role: 'engineer', fmeaRole: '批准人' };
const outsider: FmeaActor = { username: 'u9', role: 'engineer', fmeaRole: '分析师' };

function make(
  id: string,
  patch: Partial<ReturnType<typeof emptyFmeaDraft>> & { status?: string },
): FmeaRecord {
  const rec = buildFmeaRecord(
    { ...emptyFmeaDraft(), failureMode: '卡扣断裂', action: '根部加厚', ...patch },
    { id, username: 'u1', displayName: '张三' },
  );
  return { ...rec, ...patch } as FmeaRecord;
}

describe('到期与逾期待办', () => {
  it('复审到期 / 临近、措施逾期分别收集，逾期 30 天以上标为已升级', () => {
    const records = [
      make('FM-001', { status: 'published' as never, reviewDueAt: '2026-11-10', owner: 'u2' }), // 逾期 45 天
      make('FM-002', { status: 'applied' as never, reviewDueAt: '2027-01-05', owner: 'u2' }), // 11 天后
      make('FM-003', {
        status: 'published' as never,
        actionPlanDate: '2026-11-01',
        actionStatus: '进行中' as never,
        owner: 'u2',
      }), // 措施逾期 54 天
    ];
    const todos = collectFmeaTodos(records, reviewer, TODAY, { warnDays: 30, escalateDays: 30 });
    const kinds = todos.map((t) => `${t.kind}:${t.id}`);
    expect(kinds).toContain('reviewDue:FM-001');
    expect(kinds).toContain('reviewSoon:FM-002');
    expect(kinds).toContain('actionOverdue:FM-003');
    expect(todos.find((t) => t.id === 'FM-001')?.escalated).toBe(true);
    expect(todos.find((t) => t.id === 'FM-001')?.days).toBe(-45);
    expect(todos.find((t) => t.id === 'FM-003')?.escalated).toBe(true);
    expect(todos.find((t) => t.id === 'FM-002')?.escalated).toBe(false);
    // 升级项排在最前
    expect(todos[0].escalated).toBe(true);
  });

  it('与本人无关的条目（非责任人、非全局角色）不推送', () => {
    const records = [make('FM-010', { status: 'published' as never, reviewDueAt: '2026-10-01', owner: 'u2' })];
    expect(collectFmeaTodos(records, outsider, TODAY)).toEqual([]);
    // 责任人是本人时可见
    expect(collectFmeaTodos(records, { ...outsider, username: 'u2' }, TODAY)).toHaveLength(1);
    // 库管理员视角全库可见
    expect(
      collectFmeaTodos(records, { username: 'adm', role: 'engineer', fmeaRole: '库管理员' }, TODAY),
    ).toHaveLength(1);
  });

  it('作废 / 归档条目不产生待办', () => {
    const records = [
      make('FM-020', { status: 'voided' as never, reviewDueAt: '2026-01-01', owner: 'u2' }),
      make('FM-021', { status: 'archived' as never, reviewDueAt: '2026-01-01', owner: 'u2' }),
    ];
    expect(collectFmeaTodos(records, reviewer, TODAY)).toEqual([]);
  });
});

describe('待我签核', () => {
  const submitted = '2026-12-20T09:00:00.000Z';
  const reviewRecord = (signoffs: FmeaRecord['signoffs'] = []): FmeaRecord => ({
    ...make('FM-030', { status: 'review' as never }),
    statusHistory: [{ from: 'draft', to: 'review', at: submitted, by: '张三' }],
    signoffs,
  });

  it('评审中未审核 → 评审人收到「待我审核」，其他人收不到', () => {
    const recs = [reviewRecord()];
    expect(collectFmeaTodos(recs, reviewer, TODAY).map((t) => t.kind)).toEqual(['approveReview']);
    expect(collectFmeaTodos(recs, approver, TODAY)).toEqual([]);
  });

  it('已审核未批准 → 批准人收到「待我批准」', () => {
    const recs = [
      reviewRecord([
        newFmeaSignoff({
          id: 'FM-030',
          version: 'V0.1',
          level: '审核',
          username: 'u2',
          displayName: '李四',
          at: '2026-12-21T09:00:00.000Z',
        }),
      ]),
    ];
    expect(collectFmeaTodos(recs, approver, TODAY).map((t) => t.kind)).toEqual(['approvePublish']);
    // 同一人不能自审自批（非管理员）
    expect(collectFmeaTodos(recs, reviewer, TODAY)).toEqual([]);
  });
});

describe('汇总与提醒文案', () => {
  it('汇总计数与文案包含升级标记', () => {
    const records = [
      make('FM-040', { status: 'published' as never, reviewDueAt: '2026-11-01', owner: 'u2' }),
      make('FM-041', { status: 'applied' as never, reviewDueAt: '2027-01-10', owner: 'u2' }),
    ];
    const todos = collectFmeaTodos(records, reviewer, TODAY);
    const s = fmeaTodoSummary(todos);
    expect(s.total).toBe(2);
    expect(s.reviewDue).toBe(1);
    expect(s.reviewSoon).toBe(1);
    expect(s.escalated).toBe(1);
    const text = fmeaTodoText(todos, TODAY);
    expect(text).toContain('【FMEA 库待办】2026-12-25');
    expect(text).toContain('已升级');
    expect(text).toContain('FM-040');
    expect(fmeaTodoText([], TODAY)).toBe('');
  });
});
