/**
 * 个人待办与逾期升级（《FMEA 库建立策略》7.2「措施预警」+ 7.4「复审提醒」）
 *
 * 把库内到期 / 逾期 / 待签核的事项收敛成「与我有关」的待办清单：
 *   复审到期、30 天内复审临近、措施逾期、待我审核、待我批准。
 * 逾期超过 escalateDays（默认 30 天）标记为「已升级」，升级对象为家族负责人 / 库管理员，
 * 界面据此置顶并生成提醒文案（复制到群或发邮件），同时可触发桌面通知。
 * 本文件只做纯计算，不写盘、不发通知，便于单测。
 */
import { isActionOverdue, isReviewDue, isReviewSoon, type FmeaRecord } from './fmea';
import { canSignoff, resolveFmeaRole, type FmeaActor } from './fmeaPermissions';
import { signoffState } from './fmeaSignoff';

/** 待办类型 */
export type FmeaTodoKind = 'reviewDue' | 'reviewSoon' | 'actionOverdue' | 'approveReview' | 'approvePublish';

/** 一条个人待办 */
export interface FmeaTodo {
  kind: FmeaTodoKind;
  /** 展示类型名 */
  label: string;
  id: string;
  title: string;
  /** 触发日期（复审日期 / 措施计划完成日期），空串表示无 */
  dueAt: string;
  /** 距触发日期的天数：负数=逾期天数，正数=还有几天到期，null=不适用 */
  days: number | null;
  /** 逾期已升级（超过升级阈值） */
  escalated: boolean;
  /** 升级对象（家族负责人 / 库管理员） */
  escalateTo: string;
  owner: string;
  project: string;
}

export interface FmeaTodoOptions {
  /** 提前提醒窗口（天），默认 30 */
  warnDays?: number;
  /** 逾期升级阈值（天），默认 30 */
  escalateDays?: number;
}

/** 日期差（天）：to - from，识别不了返回 null */
function daysBetween(fromISO: string, toISO: string): number | null {
  const a = String(fromISO || '').slice(0, 10);
  const b = String(toISO || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}

/** 是否为本人相关条目（责任人 / 编制 / 创建人任一命中） */
function isMine(rec: FmeaRecord, actor: FmeaActor): boolean {
  const me = String(actor.username || '').trim().toLowerCase();
  if (!me) return false;
  return [rec.owner, rec.createdBy, rec.preparedBy, rec.updatedBy].some(
    (v) => String(v || '').trim().toLowerCase() === me,
  );
}

/** 是否全局视角角色（库管理员 / 家族负责人 / 系统管理员） */
function isGlobalRole(actor: FmeaActor): boolean {
  if (actor.role === 'admin') return true;
  const role = resolveFmeaRole(actor);
  return role === '库管理员' || role === '家族负责人';
}

/**
 * 汇总「与我有关」的待办：
 * 到期 / 逾期类只推给责任人本人与全局角色，签核类只推给真正有权签署的人；
 * 按「升级优先 → 逾期越久越靠前」排序。
 */
export function collectFmeaTodos(
  records: FmeaRecord[],
  actor: FmeaActor,
  todayISO: string,
  options: FmeaTodoOptions = {},
): FmeaTodo[] {
  const warnDays = Math.max(1, Math.trunc(options.warnDays ?? 30));
  const escalateDays = Math.max(1, Math.trunc(options.escalateDays ?? 30));
  const globalRole = isGlobalRole(actor);
  const escalateTo = '家族负责人 / 库管理员';
  const out: FmeaTodo[] = [];

  for (const rec of records || []) {
    if (!rec) continue;
    if (rec.status === 'voided' || rec.status === 'archived') continue;
    const related = globalRole || isMine(rec, actor);

    if (related && isReviewDue(rec, todayISO)) {
      const days = daysBetween(todayISO, rec.reviewDueAt);
      out.push({
        kind: 'reviewDue',
        label: '复审到期',
        id: rec.id,
        title: rec.title || rec.failureMode || rec.part || '',
        dueAt: String(rec.reviewDueAt || ''),
        days,
        escalated: days !== null && days <= -escalateDays,
        escalateTo,
        owner: rec.owner || rec.createdByDisplay || '',
        project: rec.linkedProject || '',
      });
    } else if (related && isReviewSoon(rec, todayISO, warnDays)) {
      const days = daysBetween(todayISO, rec.reviewDueAt);
      out.push({
        kind: 'reviewSoon',
        label: `${warnDays} 天内复审`,
        id: rec.id,
        title: rec.title || rec.failureMode || rec.part || '',
        dueAt: String(rec.reviewDueAt || ''),
        days,
        escalated: false,
        escalateTo,
        owner: rec.owner || rec.createdByDisplay || '',
        project: rec.linkedProject || '',
      });
    }

    if (related && isActionOverdue(rec, todayISO)) {
      const days = daysBetween(rec.actionPlanDate, todayISO);
      out.push({
        kind: 'actionOverdue',
        label: '措施逾期',
        id: rec.id,
        title: rec.title || rec.failureMode || rec.part || '',
        dueAt: String(rec.actionPlanDate || ''),
        days,
        escalated: days !== null && days >= escalateDays,
        escalateTo,
        owner: rec.owner || rec.createdByDisplay || '',
        project: rec.linkedProject || '',
      });
    }

    // 待我审核 / 待我批准：按签核权限判定，不依赖责任人
    const st = signoffState(rec);
    if (st.pending === '审核' && canSignoff(rec, actor, '审核').ok) {
      out.push({
        kind: 'approveReview',
        label: '待我审核',
        id: rec.id,
        title: rec.title || rec.failureMode || rec.part || '',
        dueAt: st.submittedAt ? String(st.submittedAt).slice(0, 10) : '',
        days: null,
        escalated: false,
        escalateTo,
        owner: rec.owner || rec.createdByDisplay || '',
        project: rec.linkedProject || '',
      });
    } else if (st.pending === '批准' && canSignoff(rec, actor, '批准', st.review?.by).ok) {
      out.push({
        kind: 'approvePublish',
        label: '待我批准',
        id: rec.id,
        title: rec.title || rec.failureMode || rec.part || '',
        dueAt: st.review?.at ? String(st.review.at).slice(0, 10) : '',
        days: null,
        escalated: false,
        escalateTo,
        owner: rec.owner || rec.createdByDisplay || '',
        project: rec.linkedProject || '',
      });
    }
  }

  const order: Record<FmeaTodoKind, number> = {
    reviewDue: 0,
    actionOverdue: 1,
    approveReview: 2,
    approvePublish: 3,
    reviewSoon: 4,
  };
  out.sort(
    (a, b) =>
      Number(b.escalated) - Number(a.escalated) ||
      order[a.kind] - order[b.kind] ||
      (a.days ?? 0) - (b.days ?? 0) ||
      a.id.localeCompare(b.id),
  );
  return out;
}

/** 待办汇总（界面徽标 / 通知文案用） */
export function fmeaTodoSummary(todos: FmeaTodo[]) {
  const count = (k: FmeaTodoKind) => todos.filter((t) => t.kind === k).length;
  return {
    total: todos.length,
    reviewDue: count('reviewDue'),
    reviewSoon: count('reviewSoon'),
    actionOverdue: count('actionOverdue'),
    approvals: count('approveReview') + count('approvePublish'),
    escalated: todos.filter((t) => t.escalated).length,
  };
}

/** 生成可复制的提醒文案（发群 / 邮件 / 通知正文） */
export function fmeaTodoText(todos: FmeaTodo[], todayISO: string): string {
  if (!todos.length) return '';
  const s = fmeaTodoSummary(todos);
  const lines = [
    `【FMEA 库待办】${todayISO}　共 ${s.total} 项` +
      (s.escalated ? `（其中 ${s.escalated} 项已逾期升级，需负责人跟进）` : ''),
  ];
  todos.slice(0, 30).forEach((t, i) => {
    const when =
      t.days === null
        ? t.dueAt
          ? `提交于 ${t.dueAt}`
          : ''
        : t.days < 0
          ? `已逾期 ${Math.abs(t.days)} 天`
          : `还有 ${t.days} 天`;
    lines.push(
      `${i + 1}. [${t.label}${t.escalated ? '·已升级' : ''}] ${t.id} ${t.title}` +
        `${when ? `（${when}）` : ''}${t.owner ? ` 负责人：${t.owner}` : ''}` +
        `${t.escalated ? ` 升级至：${t.escalateTo}` : ''}`,
    );
  });
  if (todos.length > 30) lines.push(`……另有 ${todos.length - 30} 项未列出，请到 FMEA 检索页「我的待办」查看`);
  return lines.join('\n');
}
