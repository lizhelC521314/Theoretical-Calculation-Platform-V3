/**
 * 变更生效通知（《FMEA 库建立策略》7.3「变更生效后通知使用人」）
 *
 * 被引用条目升版 / 发布 / 变更生效时，按引用记录（citations）生成接收人清单：
 * 同一账号只通知一次、操作人自己不通知、无引用的条目不产生通知。
 * 只做纯计算（生成通知草稿 / 统计未读），落盘与推送由主进程完成。
 */
import type { FmeaRecord } from './fmea';

/** 通知接收人（同一账号合并其引用项目） */
export interface FmeaNoticeRecipient {
  username: string;
  displayName: string;
  /** 引用该条目的项目名称（去重） */
  projects: string[];
}

/** 通知草稿（渲染层生成，主进程落盘） */
export interface FmeaNoticeDraft {
  itemId: string;
  title: string;
  /** 生效动作：发布 / 修订 / 变更生效 */
  action: string;
  /** 生效后的版本 */
  version: string;
  /** 生效前的版本（可为空） */
  prevVersion: string;
  at: string;
  message: string;
  recipients: FmeaNoticeRecipient[];
}

/** 已落盘的通知（含已读标记，供界面展示） */
export interface FmeaNoticeItem {
  id: string;
  at: string;
  itemId: string;
  title: string;
  action: string;
  version: string;
  prevVersion: string;
  message: string;
  projects: string[];
  read: boolean;
}

/**
 * 生成变更通知草稿：没有引用记录、或所有引用人都是操作人自己时返回 null。
 */
export function buildChangeNotice(
  record: Pick<FmeaRecord, 'id' | 'title' | 'failureMode' | 'part' | 'version' | 'citations'>,
  meta: { action: string; prevVersion?: string; at?: string; actor?: string },
): FmeaNoticeDraft | null {
  const citations = Array.isArray(record.citations) ? record.citations : [];
  if (!citations.length) return null;
  const actor = String(meta.actor || '').trim().toLowerCase();
  const map = new Map<string, FmeaNoticeRecipient>();
  for (const c of citations) {
    const username = String(c?.username || '').trim();
    if (!username) continue;
    if (actor && username.toLowerCase() === actor) continue;
    const key = username.toLowerCase();
    const cur = map.get(key) ?? { username, displayName: c.displayName || username, projects: [] };
    const project = String(c.projectName || c.projectId || '').trim();
    if (project && !cur.projects.includes(project)) cur.projects.push(project);
    map.set(key, cur);
  }
  if (!map.size) return null;
  const recipients = Array.from(map.values());
  const version = String(record.version || '');
  const prevVersion = String(meta.prevVersion || '');
  const name = record.title || record.failureMode || record.part || '未命名条目';
  const change = prevVersion && version && prevVersion !== version ? `（${prevVersion} → ${version}）` : '';
  const projects = Array.from(new Set(recipients.flatMap((r) => r.projects)));
  return {
    itemId: String(record.id || ''),
    title: name,
    action: String(meta.action || '变更生效'),
    version,
    prevVersion,
    at: meta.at || new Date().toISOString(),
    message:
      `【FMEA 变更通知】${record.id} ${name} 已${meta.action || '变更生效'}${change}，` +
      `请确认引用到${projects.length ? ` ${projects.join('、')} ` : '相关项目'}的结论是否需同步调整。`,
    recipients,
  };
}

/** 未读通知数（当前用户） */
export function countUnreadNotices(notices: FmeaNoticeItem[]): number {
  return (notices || []).filter((n) => !n.read).length;
}
