/** 任务需求只读进度：七个环节、责任人与完成/超期状态（纯函数） */
import type { CaeTask } from './types';

export type CaeProgressTone = 'pending' | 'done' | 'overdue';

export interface CaeProgressStep {
  key: 'confirm' | 'assign' | 'analysis' | 'report' | 'review' | 'download' | 'accept';
  label: string;
  owner: string;
  done: boolean;
  current: boolean;
  tone: CaeProgressTone;
  statusText: string;
  completedAt?: string;
}

function isOverdue(done: boolean, completedAt: string | undefined, dueDate: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return false;
  if (done) return !!completedAt && completedAt.slice(0, 10) > dueDate;
  return today > dueDate;
}

/**
 * 进度按当前任务状态推导；超期统一依据“要求完成日期”。
 * 拒绝派工后保留“任务确认”的完成状态，但“任务分配”退回未完成。
 */
export function buildTaskProgress(task: CaeTask, now = new Date().toISOString()): CaeProgressStep[] {
  const confirmEntry = task.auditLog.find((a) => a.action === '细化任务需求' || a.action === '派工');
  const confirmed = !!confirmEntry || (!!task.assigneeId && !['pending_assign', 'cancelled'].includes(task.status));
  const assignEntry = task.auditLog.slice().reverse().find((a) => a.action === '派工');
  const assigned = !!task.assigneeId && !['pending_assign', 'cancelled'].includes(task.status);

  // 返工代表当前分析周期尚未完成，不能沿用上一次提交把前两环标绿
  const reportAt = task.status === 'rework' ? undefined : task.report?.submittedAt;
  const reviewDone = task.status === 'pending_acceptance' || task.status === 'archived';
  const reviewAt = reviewDone ? task.reviews[task.reviews.length - 1]?.at : undefined;
  const downloadEntry = task.auditLog.slice().reverse().find((a) => a.action === '下载报告');
  const downloadAt = downloadEntry && (!task.report?.submittedAt || downloadEntry.at >= task.report.submittedAt)
    ? downloadEntry.at
    : undefined;
  const accepted = task.status === 'archived' && task.acceptance?.decision === 'pass';

  const director = 'CAE室主任';
  const assignee = task.assigneeName ? `${task.assigneeName}（任务责任人）` : '任务责任人（待分配）';
  const designer = `${task.createdByName}（产品设计师）`;
  const raw = [
    { key: 'confirm' as const, label: '任务确认', owner: director, done: confirmed, completedAt: confirmEntry?.at ?? (confirmed ? task.createdAt : undefined) },
    { key: 'assign' as const, label: '任务分配', owner: director, done: assigned, completedAt: assignEntry?.at ?? (assigned ? task.updatedAt : undefined) },
    { key: 'analysis' as const, label: '正在分析', owner: assignee, done: !!reportAt, completedAt: reportAt },
    { key: 'report' as const, label: '分析报告', owner: assignee, done: !!reportAt, completedAt: reportAt },
    { key: 'review' as const, label: '报告审核', owner: director, done: reviewDone, completedAt: reviewAt },
    { key: 'download' as const, label: '下载报告', owner: designer, done: !!downloadAt, completedAt: downloadAt },
    { key: 'accept' as const, label: '任务验收', owner: designer, done: accepted, completedAt: accepted ? task.acceptance?.at : undefined },
  ];
  const currentIndex = raw.findIndex((s) => !s.done);
  const today = now.slice(0, 10);

  return raw.map((step, index) => {
    const overdue = isOverdue(step.done, step.completedAt, task.dueDate, today);
    const tone: CaeProgressTone = overdue ? 'overdue' : step.done ? 'done' : 'pending';
    return {
      ...step,
      current: index === currentIndex,
      tone,
      statusText: overdue
        ? step.done ? '超期完成' : '已超期'
        : step.done ? '已完成' : index === currentIndex ? '进行中' : '未完成',
    };
  });
}
