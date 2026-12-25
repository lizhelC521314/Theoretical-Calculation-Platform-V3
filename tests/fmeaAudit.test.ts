import { describe, expect, it } from 'vitest';
import {
  buildFmeaRecord,
  buildWorksheet,
  draftFromRecord,
  emptyFmeaDraft,
  fmeaRecordToCsv,
  parseFmeaRecord,
  serializeFmeaRecord,
  worksheetToCsv,
  type FmeaRecord,
} from '../src/report/fmea';
import {
  appendAudit,
  auditActionMeta,
  auditEntryFromStatus,
  diffAuditEntries,
  filterAudit,
  formatAuditTime,
  newAuditEntry,
  parseFmeaAudit,
  FMEA_AUDIT_ACTIONS,
  FMEA_AUDIT_ACTION_META,
  FMEA_AUDIT_CAP,
  MAX_FIELD_AUDIT,
  type FmeaAuditEntry,
} from '../src/report/fmeaAudit';

const NOW = '2026-12-23T01:00:00.000Z';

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
    },
    { id: 'FM-CAS-CASE-A-0001', username: 'u1' },
  );
  return { ...rec, status: 'published', ...overrides };
}

describe('审计动作元数据', () => {
  it('18 个动作，每个都有中文名与类别', () => {
    expect(FMEA_AUDIT_ACTIONS).toHaveLength(18);
    for (const action of FMEA_AUDIT_ACTIONS) {
      const meta = FMEA_AUDIT_ACTION_META[action];
      expect(meta.label).toBe(action);
      expect(['内容', '流程', '使用', '管理']).toContain(meta.category);
    }
  });

  it('类别映射到既有配色，未知动作按「内容」类展示', () => {
    expect(auditActionMeta('创建').tone).toBe('content');
    expect(auditActionMeta('发布').category).toBe('流程');
    expect(auditActionMeta('导出').tone).toBe('use');
    expect(auditActionMeta('权限变更').category).toBe('管理');
    expect(auditActionMeta('未知动作')).toEqual({ label: '未知动作', category: '内容', tone: 'content' });
  });
});

describe('diffAuditEntries 逐字段「修改」', () => {
  it('字段中文名 / 原值 → 新值 / 操作人与时间，空值显示「空」', () => {
    const rec = makeRecord();
    const entries = diffAuditEntries(
      rec,
      { ...draftFromRecord(rec), action: '根部加厚并增加加强筋', owner: '' },
      'u1',
      NOW,
    );
    const action = entries.find((e) => e.field === 'action');
    expect(action?.action).toBe('修改');
    expect(action?.fieldLabel).toBe('建议的措施');
    expect(action?.before).toBe('根部壁厚 1.5→2.0 mm');
    expect(action?.after).toBe('根部加厚并增加加强筋');
    expect(action?.at).toBe(NOW);
    expect(action?.by).toBe('u1');
    expect(entries.find((e) => e.field === 'owner')?.after).toBe('空');
    // 每条 id 唯一，便于界面渲染与后续定位
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it('忽略状态 / 状态历史 / 图片 / 引用 / 修订号等非内容字段', () => {
    const rec = makeRecord({ citations: [], changes: [] });
    const draft = {
      ...draftFromRecord(rec),
      status: 'draft' as const,
      statusHistory: [
        { from: 'draft' as const, to: 'published' as const, at: NOW, by: 'x' },
      ],
      failureModeImage: 'data:image/png;base64,AAA',
      actionImage: '含图片',
      failureMode: '卡扣根部开裂',
    };
    const keys = diffAuditEntries(rec, draft, 'u1', NOW).map((e) => e.field);
    expect(keys).toContain('failureMode');
    expect(keys).not.toContain('status');
    expect(keys).not.toContain('statusHistory');
    expect(keys).not.toContain('failureModeImage');
    expect(keys).not.toContain('actionImage');
    expect(keys).not.toContain('revision');
  });

  it('内容一致时没有条目；超过上限按 limit 截断（默认 200）', () => {
    const rec = makeRecord();
    expect(diffAuditEntries(rec, draftFromRecord(rec), 'u1', NOW)).toEqual([]);
    const draft = { ...draftFromRecord(rec), action: 'a', owner: 'b', remark: 'c' };
    expect(MAX_FIELD_AUDIT).toBe(200);
    expect(diffAuditEntries(rec, draft, 'u1', NOW, 1)).toHaveLength(1);
    expect(diffAuditEntries(rec, draft, 'u1', NOW, 0)).toHaveLength(0);
  });
});

describe('appendAudit 追加与裁剪', () => {
  const entryOf = (n: number, action = '修改') =>
    newAuditEntry({ by: 'u1', action, at: `2026-12-2${n}T00:00:00.000Z` });

  it('追加到末尾，超过上限丢弃最早记录', () => {
    const base = [entryOf(1), entryOf(2), entryOf(3)];
    const next = appendAudit({ auditLog: base }, entryOf(4, '导出'), 3);
    expect(next).toHaveLength(3);
    expect(next.map((e) => e.action)).toEqual(['修改', '修改', '导出']);
    // 不改原数组
    expect(base).toHaveLength(3);
  });

  it('支持单条 / 多条 / 空记录；默认上限 500', () => {
    expect(FMEA_AUDIT_CAP).toBe(500);
    expect(appendAudit(null, [])).toEqual([]);
    expect(appendAudit(undefined, entryOf(1))).toHaveLength(1);
    expect(appendAudit({ auditLog: [] }, [entryOf(1), entryOf(2)])).toHaveLength(2);
    const many = Array.from({ length: 520 }, (_, i) => entryOf(i % 9 + 1));
    const capped = appendAudit({ auditLog: [] }, many);
    expect(capped).toHaveLength(500);
    expect(capped[0].id).toBe(many[20].id);
  });
});

describe('auditEntryFromStatus 状态映射', () => {
  it('按流转对映射动作名', () => {
    const cases: Array<[string, string, string]> = [
      ['draft', 'review', '提交评审'],
      ['review', 'published', '发布'],
      ['review', 'draft', '打回'],
      ['published', 'applied', '应用'],
      ['published', 'reviewDue', '待复审'],
      ['applied', 'voided', '作废'],
      ['published', 'archived', '归档'],
      ['published', 'revised', '升版'],
      ['archived', 'review', '提交评审'],
    ];
    for (const [from, to, action] of cases) {
      const entry = auditEntryFromStatus(from, to, 'u1', NOW);
      expect(entry.action).toBe(action);
      expect(entry.at).toBe(NOW);
      expect(entry.by).toBe('u1');
      expect(entry.fieldLabel).toBe('状态');
    }
  });

  it('其余流转记为「修改」，保留备注与当时版本', () => {
    const entry = auditEntryFromStatus('reviewDue', 'revised', '李四', NOW, '复审后需要修订', 'V2.3');
    expect(entry.action).toBe('升版');
    expect(entry.note).toBe('复审后需要修订');
    expect(entry.version).toBe('V2.3');
    expect(entry.before).toBe('待复审');
    expect(entry.after).toBe('已修订');
    expect(entry.by).toBe('李四');
  });

  it('无法归类的流转用「修改」兜底', () => {
    const entry = auditEntryFromStatus('draft', 'draft', 'u1', NOW, '备注');
    expect(entry.action).toBe('修改');
    expect(entry.note).toBe('备注');
  });
});

describe('parseFmeaAudit 兼容解析', () => {
  const entry = () => newAuditEntry({ by: 'u1', action: '引用', note: '引用到项目「CT110」', at: NOW });

  it('数组 / JSON 字符串都能解析', () => {
    expect(parseFmeaAudit([entry()])).toHaveLength(1);
    const fromJson = parseFmeaAudit(JSON.stringify([entry()]));
    expect(fromJson).toHaveLength(1);
    expect(fromJson[0].note).toBe('引用到项目「CT110」');
    expect(fromJson[0].action).toBe('引用');
  });

  it('缺失 / 空串 / 损坏 / 非数组返回空数组，不抛错', () => {
    expect(parseFmeaAudit(undefined)).toEqual([]);
    expect(parseFmeaAudit('')).toEqual([]);
    expect(parseFmeaAudit('not-json')).toEqual([]);
    expect(parseFmeaAudit('{}')).toEqual([]);
    expect(parseFmeaAudit({})).toEqual([]);
    expect(parseFmeaAudit([null, 3, {}, { at: NOW, action: '修改' }])).toHaveLength(1);
  });

  it('旧记录没有 auditLog → 空数组；序列化往返不丢日志', () => {
    const legacy = parseFmeaRecord(
      JSON.stringify({ schema: 'ctr-fmea-v1', id: 'FM-2026-001', failureMode: '开裂', action: '加厚' }),
    );
    expect(legacy?.auditLog).toEqual([]);

    const rec = { ...makeRecord(), auditLog: [entry()] };
    const back = parseFmeaRecord(serializeFmeaRecord(rec));
    expect(back?.auditLog).toHaveLength(1);
    expect(back?.auditLog[0].note).toBe('引用到项目「CT110」');
  });
});

describe('filterAudit 展示筛选', () => {
  const entries: FmeaAuditEntry[] = [
    newAuditEntry({ by: '张三', action: '创建', note: '来源：手工录入', at: '2026-12-20T01:00:00.000Z' }),
    newAuditEntry({ by: '李四', action: '引用', version: 'V1.2', note: '引用到项目「CT110」' }),
    newAuditEntry({
      by: '王五',
      action: '修改',
      field: 'action',
      fieldLabel: '建议的措施',
      before: '空',
      after: '加厚',
    }),
  ];

  it('不传条件或 action=all 时返回全部', () => {
    expect(filterAudit(entries)).toHaveLength(3);
    expect(filterAudit(entries, { action: 'all' })).toHaveLength(3);
  });

  it('按动作筛选', () => {
    expect(filterAudit(entries, { action: '引用' })).toHaveLength(1);
    expect(filterAudit(entries, { action: '发布' })).toHaveLength(0);
  });

  it('关键字命中操作人 / 字段 / 备注 / 版本，不区分大小写', () => {
    expect(filterAudit(entries, { keyword: '王五' })).toHaveLength(1);
    expect(filterAudit(entries, { keyword: '建议的措施' })[0].action).toBe('修改');
    expect(filterAudit(entries, { keyword: 'ct110' })[0].action).toBe('引用');
    expect(filterAudit(entries, { keyword: 'v1.2' })[0].action).toBe('引用');
    expect(filterAudit(entries, { keyword: '查无此项' })).toHaveLength(0);
  });

  it('动作 + 关键字同时生效', () => {
    expect(filterAudit(entries, { action: '修改', keyword: '加厚' })).toHaveLength(1);
    expect(filterAudit(entries, { action: '引用', keyword: '加厚' })).toHaveLength(0);
  });
});

describe('formatAuditTime 展示时间', () => {
  it('ISO 时间截到分钟，缺值显示 —', () => {
    expect(formatAuditTime(NOW)).toBe('2026-12-23 01:00');
    expect(formatAuditTime()).toBe('—');
  });
});

describe('CSV 追加审计条数列', () => {
  it('单卡：表头「审计条数」在导入映射补齐列之前，旧数据计 0', () => {
    const rec = makeRecord();
    const lines = fmeaRecordToCsv(rec).replace(/^\uFEFF/, '').split('\r\n');
    const header = lines[0].split(',');
    expect(header[header.length - 14]).toBe('审计条数');
    expect(header[header.length - 15]).toBe('待批变更数');
    expect(header[header.length - 16]).toBe('变更次数');
    const cells = lines[1].split(',');
    expect(cells[cells.length - 14]).toBe('"0"');
  });

  it('有日志时输出条数', () => {
    const rec = makeRecord({
      auditLog: [
        newAuditEntry({ by: 'u1', action: '创建', at: NOW }),
        newAuditEntry({ by: 'u1', action: '导出', at: NOW }),
      ],
    });
    const cells = fmeaRecordToCsv(rec).replace(/^\uFEFF/, '').split('\r\n')[1].split(',');
    expect(cells[cells.length - 14]).toBe('"2"');
  });

  it('七步法双表头：追加「审计条数」/ auditCount', () => {
    const rec = makeRecord({ auditLog: [newAuditEntry({ by: 'u1', action: '创建', at: NOW })] });
    const lines = worksheetToCsv(buildWorksheet([rec])).split('\r\n');
    expect(lines[0].split(',')[lines[0].split(',').length - 11]).toBe('审计条数');
    expect(lines[1].split(',')[lines[1].split(',').length - 11]).toBe('auditCount');
    expect(lines[2].split(',')[lines[2].split(',').length - 11]).toBe('1');
  });
});
