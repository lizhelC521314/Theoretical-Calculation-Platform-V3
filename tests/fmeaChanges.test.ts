import { describe, expect, it } from 'vitest';
import {
  buildFmeaRecord,
  draftFromRecord,
  emptyFmeaDraft,
  fmeaRecordToCsv,
  parseFmeaRecord,
  serializeFmeaRecord,
  type FmeaRecord,
} from '../src/report/fmea';
import {
  approveChange,
  canDecideChange,
  canRejectChange,
  canRequestChange,
  canSubmitChange,
  createChange,
  diffFmeaDraft,
  effectChange,
  FMEA_CHANGE_TYPES,
  hasPendingChange,
  nextChangeNo,
  parseFmeaChanges,
  pendingChangeCount,
  rejectChange,
  requiresChangeOrder,
  submitChange,
  type FmeaChange,
} from '../src/report/fmeaChanges';
import type { FmeaActor } from '../src/report/fmeaPermissions';

const analyst: FmeaActor = { username: 'u1', role: 'engineer', fmeaRole: '分析师' };
const otherAnalyst: FmeaActor = { username: 'u2', role: 'engineer', fmeaRole: '分析师' };
const reviewer: FmeaActor = { username: 'u3', role: 'engineer', fmeaRole: '评审人' };
const approver: FmeaActor = { username: 'u4', role: 'engineer', fmeaRole: '批准人' };
const librarian: FmeaActor = { username: 'u5', role: 'admin' };

function makeRecord(overrides: Partial<FmeaRecord> = {}): FmeaRecord {
  const rec = buildFmeaRecord(
    {
      ...emptyFmeaDraft(),
      machine: '车型A',
      part: '空滤器上壳体',
      failureMode: '卡扣根部断裂',
      action: '根部壁厚 1.5→2.0 mm',
      owner: '张三',
      version: 'V1.2',
      status: 'published',
    },
    { id: 'FM-CAS-CASE-A-0001', username: 'u1' },
  );
  return { ...rec, status: 'published', ...overrides };
}

function makeChange(record: FmeaRecord, actor: FmeaActor = analyst, type = '升版'): FmeaChange {
  return createChange(record, actor, { type, summary: '回写现场失效数据', impact: 'A 族全部上壳体' }, 'V1.3');
}

describe('变更单编号 nextChangeNo', () => {
  it('首条为 -01，去掉 FM- 前缀', () => {
    expect(nextChangeNo('FM-CAS-CASE-A-0001', [])).toBe('CHG-CAS-CASE-A-0001-01');
    expect(nextChangeNo('FM-2026-015', [])).toBe('CHG-2026-015-01');
  });

  it('按已有最大序号 +1，不受顺序影响', () => {
    const changes = [
      { changeNo: 'CHG-CAS-CASE-A-0001-01' },
      { changeNo: 'CHG-CAS-CASE-A-0001-07' },
      { changeNo: 'CHG-CAS-CASE-A-0001-03' },
    ] as FmeaChange[];
    expect(nextChangeNo('FM-CAS-CASE-A-0001', changes)).toBe('CHG-CAS-CASE-A-0001-08');
  });

  it('其他记录的编号不参与计数', () => {
    const changes = [{ changeNo: 'CHG-CAS-CASE-A-0002-05' }] as FmeaChange[];
    expect(nextChangeNo('FM-CAS-CASE-A-0001', changes)).toBe('CHG-CAS-CASE-A-0001-01');
  });
});

describe('字段差异 diffFmeaDraft', () => {
  it('按中文标签输出内容差异，空值显示「空」', () => {
    const rec = makeRecord();
    const draft = { ...draftFromRecord(rec), action: '根部加厚并增加加强筋', owner: '' };
    const diffs = diffFmeaDraft(rec, draft);
    const action = diffs.find((d) => d.key === 'action');
    expect(action?.label).toBe('建议的措施');
    expect(action?.before).toBe('根部壁厚 1.5→2.0 mm');
    expect(action?.after).toBe('根部加厚并增加加强筋');
    expect(diffs.find((d) => d.key === 'owner')?.after).toBe('空');
  });

  it('忽略状态 / 状态历史 / 图片等非内容字段', () => {
    const rec = makeRecord();
    const draft = {
      ...draftFromRecord(rec),
      status: 'draft' as const,
      statusHistory: [{ from: 'draft' as const, to: 'published' as const, at: '2026-01-01T00:00:00.000Z', by: 'x' }],
      failureModeImage: 'data:image/png;base64,AAA',
      actionImage: '含图片',
      failureMode: '卡扣根部开裂',
    };
    const diffs = diffFmeaDraft(rec, draft);
    const keys = diffs.map((d) => d.key);
    expect(keys).toContain('failureMode');
    expect(keys).not.toContain('status');
    expect(keys).not.toContain('statusHistory');
    expect(keys).not.toContain('failureModeImage');
    expect(keys).not.toContain('actionImage');
  });

  it('内容完全一致时没有差异', () => {
    const rec = makeRecord();
    expect(diffFmeaDraft(rec, draftFromRecord(rec))).toEqual([]);
  });
});

describe('createChange 生成草稿变更单', () => {
  it('写入申请人 / 版本 from→to / 差异，状态为草稿', () => {
    const rec = makeRecord();
    const draft = { ...draftFromRecord(rec), action: '根部加厚' };
    const change = createChange(
      rec,
      analyst,
      { type: '回写', summary: '回写失效反馈', impact: 'CT110 项目', fieldDiffs: diffFmeaDraft(rec, draft) },
      'V1.3',
      '2026-12-23T01:00:00.000Z',
    );
    expect(change.changeNo).toBe('CHG-CAS-CASE-A-0001-01');
    expect(change.recordId).toBe('FM-CAS-CASE-A-0001');
    expect(change.status).toBe('草稿');
    expect(change.type).toBe('回写');
    expect(change.versionFrom).toBe('V1.2');
    expect(change.versionTo).toBe('V1.3');
    expect(change.requestedBy).toBe('u1');
    expect(change.requestedAt).toBe('2026-12-23T01:00:00.000Z');
    expect(change.fieldDiffs).toHaveLength(1);
    expect(change.fieldDiffs[0].key).toBe('action');
  });

  it('非法类型退回「升版」，缺省新版本沿用原版本', () => {
    const rec = makeRecord();
    const change = createChange(rec, analyst, { type: '不存在的类型', summary: 'x', impact: 'y' }, '');
    expect(FMEA_CHANGE_TYPES).toContain(change.type);
    expect(change.type).toBe('升版');
    expect(change.versionTo).toBe('V1.2');
  });
});

describe('变更单状态流转', () => {
  it('草稿 → 审批中 → 已批准 → 已生效，逐级记录人员与时间', () => {
    const rec = makeRecord();
    const draft = makeChange(rec);

    const submitted = submitChange(draft, analyst, '2026-12-23T02:00:00.000Z');
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) return;
    expect(submitted.change.status).toBe('审批中');

    const approved = approveChange(submitted.change, approver, '2026-12-23T03:00:00.000Z');
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.change.status).toBe('已批准');
    expect(approved.change.approvedBy).toBe('u4');
    expect(approved.change.approvedAt).toBe('2026-12-23T03:00:00.000Z');

    const effected = effectChange(approved.change, approver, '2026-12-23T04:00:00.000Z');
    expect(effected.ok).toBe(true);
    if (!effected.ok) return;
    expect(effected.change.status).toBe('已生效');
    expect(effected.change.effectiveAt).toBe('2026-12-23T04:00:00.000Z');
    // 原对象不被修改（纯函数）
    expect(draft.status).toBe('草稿');
  });

  it('已驳回可重新提交', () => {
    const rec = makeRecord();
    const submitted = submitChange(makeChange(rec), analyst);
    if (!submitted.ok) throw new Error('提交失败');
    const rejected = rejectChange(submitted.change, reviewer, '证据不足', '2026-12-23T05:00:00.000Z');
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(rejected.change.status).toBe('已驳回');
    expect(rejected.change.reviewedBy).toBe('u3');
    expect(rejected.change.note).toBe('证据不足');
    expect(submitChange(rejected.change, analyst).ok).toBe(true);
  });

  it('非法流转返回错误说明', () => {
    const rec = makeRecord();
    const draft = makeChange(rec);
    expect(approveChange(draft, approver).ok).toBe(false);
    expect(effectChange(draft, approver).ok).toBe(false);
    const submitted = submitChange(draft, analyst);
    if (!submitted.ok) throw new Error('提交失败');
    expect(submitChange(submitted.change, analyst).ok).toBe(false);
    expect(effectChange(submitted.change, approver).ok).toBe(false);
    const rejected = rejectChange(submitted.change, reviewer, '');
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.reason).toContain('驳回原因');
  });
});

describe('变更单权限', () => {
  it('发起：能编辑该记录即可（分析师仅本人草稿 / 已修订）', () => {
    const rec = makeRecord();
    const draftRec = makeRecord({ status: 'draft' });
    expect(canRequestChange(draftRec, analyst)).toBe(true);
    expect(canRequestChange(rec, analyst)).toBe(false); // 已发布条目分析师不能直接改内容
    expect(canRequestChange({ ...draftRec, createdBy: 'u9' }, analyst)).toBe(false);
    expect(canRequestChange(rec, librarian)).toBe(true);
    expect(canRequestChange(rec, reviewer)).toBe(false);
  });

  it('提交审批：申请人本人或库管理员', () => {
    const change = makeChange(makeRecord());
    expect(canSubmitChange(change, analyst)).toBe(true);
    expect(canSubmitChange(change, otherAnalyst)).toBe(false);
    expect(canSubmitChange(change, librarian)).toBe(true);
  });

  it('批准：批准人 / 库管理员；评审人只能驳回', () => {
    const change = makeChange(makeRecord());
    expect(canDecideChange(change, approver)).toBe(true);
    expect(canDecideChange(change, librarian)).toBe(true);
    expect(canDecideChange(change, reviewer)).toBe(false);
    expect(canRejectChange(change, reviewer)).toBe(true);
    expect(canRejectChange(change, approver)).toBe(true);
    expect(canRejectChange(change, analyst)).toBe(false);
  });
});

describe('requiresChangeOrder 强制变更单', () => {
  it('已发布 / 应用中 / 待复审 / 已修订 需要变更单', () => {
    expect(requiresChangeOrder('published')).toBe(true);
    expect(requiresChangeOrder('applied')).toBe(true);
    expect(requiresChangeOrder('reviewDue')).toBe(true);
    expect(requiresChangeOrder('revised')).toBe(true);
  });

  it('草稿 / 评审中 / 作废 / 归档 不需要', () => {
    expect(requiresChangeOrder('draft')).toBe(false);
    expect(requiresChangeOrder('review')).toBe(false);
    expect(requiresChangeOrder('voided')).toBe(false);
    expect(requiresChangeOrder('archived')).toBe(false);
  });
});

describe('变更单解析与旧记录兼容', () => {
  it('JSON 字符串 / 数组两种形态都能解析', () => {
    const rec = makeRecord();
    const change = makeChange(rec);
    expect(parseFmeaChanges([change])).toHaveLength(1);
    expect(parseFmeaChanges(JSON.stringify([change]))[0].changeNo).toBe(change.changeNo);
  });

  it('缺字段 / 损坏内容返回空数组，不抛错', () => {
    expect(parseFmeaChanges(undefined)).toEqual([]);
    expect(parseFmeaChanges('')).toEqual([]);
    expect(parseFmeaChanges('not-json')).toEqual([]);
    expect(parseFmeaChanges({})).toEqual([]);
  });

  it('旧记录没有 changes 字段 → 空数组，序列化往返不丢变更单', () => {
    const rec = makeRecord();
    const legacy = parseFmeaRecord(
      JSON.stringify({ schema: 'ctr-fmea-v1', id: 'FM-2026-001', failureMode: '开裂', action: '加厚' }),
    );
    expect(legacy?.changes).toEqual([]);

    const withChange = { ...rec, changes: [makeChange(rec)] };
    const back = parseFmeaRecord(serializeFmeaRecord(withChange));
    expect(back?.changes).toHaveLength(1);
    expect(back?.changes[0].changeNo).toBe(withChange.changes[0].changeNo);
    expect(hasPendingChange(back?.changes)).toBe(false);
  });

  it('待批计数只统计审批中', () => {
    const rec = makeRecord();
    const draft = makeChange(rec);
    const submitted = submitChange(draft, analyst);
    if (!submitted.ok) throw new Error('提交失败');
    const list = [draft, submitted.change];
    expect(pendingChangeCount(list)).toBe(1);
    expect(hasPendingChange(list)).toBe(true);
    expect(pendingChangeCount([])).toBe(0);
    expect(hasPendingChange(undefined)).toBe(false);
  });
});

describe('CSV 追加变更单列', () => {
  it('表头依次为「变更次数」「待批变更数」「审计条数」「复用来源数」「被复用次数」，导入映射补齐列在最后；旧数据计 0', () => {
    const rec = makeRecord();
    const lines = fmeaRecordToCsv(rec).replace(/^\uFEFF/, '').split('\r\n');
    const header = lines[0].split(',');
    expect(header[header.length - 16]).toBe('变更次数');
    expect(header[header.length - 15]).toBe('待批变更数');
    expect(header[header.length - 14]).toBe('审计条数');
    expect(header[header.length - 13]).toBe('复用来源数');
    expect(header[header.length - 12]).toBe('被复用次数');
    const cells = lines[1].split(',');
    expect(cells[cells.length - 16]).toBe('"0"');
    expect(cells[cells.length - 15]).toBe('"0"');
    expect(cells[cells.length - 14]).toBe('"0"');
  });

  it('有变更单时输出总数与待批数', () => {
    const rec = makeRecord();
    const draft = makeChange(rec);
    const submitted = submitChange(draft, analyst);
    if (!submitted.ok) throw new Error('提交失败');
    const withChanges = { ...rec, changes: [draft, submitted.change] };
    const cells = fmeaRecordToCsv(withChanges).replace(/^\uFEFF/, '').split('\r\n')[1].split(',');
    expect(cells[cells.length - 16]).toBe('"2"');
    expect(cells[cells.length - 15]).toBe('"1"');
  });
});
