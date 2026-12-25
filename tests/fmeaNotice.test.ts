/**
 * 变更生效通知回归测试（7.3「变更生效后通知使用人」）
 *
 * 覆盖：无引用不通知、接收人去重与项目合并、排除操作人本人、
 * 提醒文案包含版本变化与项目、未读计数。
 */
import { describe, expect, it } from 'vitest';
import { buildFmeaRecord, emptyFmeaDraft, type FmeaRecord } from '../src/report/fmea';
import { buildChangeNotice, countUnreadNotices, type FmeaNoticeItem } from '../src/report/fmeaNotice';

function makeRecord(citations: FmeaRecord['citations']): FmeaRecord {
  const rec = buildFmeaRecord(
    { ...emptyFmeaDraft(), failureMode: '卡扣根部断裂', action: '根部加厚', version: 'V1.1' },
    { id: 'FM-CAS-CASE-A-0001', username: 'u1', displayName: '张三' },
  );
  return { ...rec, version: 'V1.1', citations };
}

const citation = (username: string, projectName: string, displayName = username): FmeaRecord['citations'][number] => ({
  projectId: `P-${projectName}`,
  projectName,
  username,
  displayName,
  at: '2026-12-01T09:00:00.000Z',
});

describe('变更通知生成 buildChangeNotice', () => {
  it('没有引用记录 → 不通知', () => {
    expect(buildChangeNotice(makeRecord([]), { action: '修订', prevVersion: 'V1.0', actor: 'u1' })).toBeNull();
  });

  it('同一账号多条引用合并项目，操作人自己不通知', () => {
    const rec = makeRecord([citation('u2', 'A项目'), citation('u2', 'B项目'), citation('u3', 'A项目'), citation('u1', 'C项目')]);
    const draft = buildChangeNotice(rec, { action: '修订', prevVersion: 'V1.0', actor: 'u1' });
    expect(draft).not.toBeNull();
    expect(draft!.recipients).toHaveLength(2);
    const u2 = draft!.recipients.find((r) => r.username === 'u2');
    expect(u2?.projects).toEqual(['A项目', 'B项目']);
    expect(draft!.recipients.some((r) => r.username === 'u1')).toBe(false);
    expect(draft!.message).toContain('V1.0 → V1.1');
    expect(draft!.message).toContain('A项目、B项目');
  });

  it('只有操作人自己引用 → 不通知', () => {
    const rec = makeRecord([citation('u1', 'A项目')]);
    expect(buildChangeNotice(rec, { action: '发布', actor: 'u1' })).toBeNull();
  });

  it('版本未变时不出现版本箭头', () => {
    const rec = makeRecord([citation('u2', 'A项目')]);
    const draft = buildChangeNotice(rec, { action: '变更生效', prevVersion: 'V1.1', actor: 'u1' });
    expect(draft!.message).not.toContain('→');
  });
});

describe('未读计数 countUnreadNotices', () => {
  it('只统计未读', () => {
    const base: Omit<FmeaNoticeItem, 'id' | 'read'> = {
      at: '2026-12-25T09:00:00.000Z',
      itemId: 'FM-001',
      title: '卡扣断裂',
      action: '修订',
      version: 'V1.1',
      prevVersion: 'V1.0',
      message: '',
      projects: [],
    };
    expect(countUnreadNotices([])).toBe(0);
    expect(countUnreadNotices([{ ...base, id: 'N1', read: false }, { ...base, id: 'N2', read: true }])).toBe(1);
  });
});
