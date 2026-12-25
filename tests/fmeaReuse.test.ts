import { describe, expect, it } from 'vitest';
// 先加载权限模块：fmeaPermissions 在模块初始化时读取 fmea 的密级枚举，
// 与 fmea 存在循环依赖，这里按既有测试的做法固定求值顺序（fmeaPermissions → fmea）。
import type { FmeaActor, FmeaRole, FmeaClearance } from '../src/report/fmeaPermissions';
import { FMEA_CLEARANCES } from '../src/report/fmeaPermissions';
import {
  buildFmeaRecord,
  buildWorksheet,
  emptyFmeaDraft,
  fmeaRecordToCsv,
  parseFmeaRecord,
  serializeFmeaRecord,
  worksheetToCsv,
  type FmeaRecord,
} from '../src/report/fmea';
import {
  buildReusedDraft,
  canCreateFromTemplate,
  canReuseSource,
  countReusedBy,
  countReusedMap,
  isReuseSource,
  isTemplateSource,
  parseFmeaReuse,
  reusedByOf,
  FMEA_REUSE_RELATION_META,
  FMEA_REUSE_RELATION_TYPES,
  FMEA_REUSE_TARGET_LAYERS,
  type FmeaReuseLink,
} from '../src/report/fmeaReuse';

const NOW = '2026-12-23T01:00:00.000Z';

/** 构造操作者：默认工程师账号 */
function actor(fmeaRole: FmeaRole, clearance: FmeaClearance, username = 'alice'): FmeaActor {
  return { username, role: fmeaRole === '库管理员' ? 'admin' : 'engineer', fmeaRole, clearance };
}

const admin = actor('库管理员', '机密', 'root');
const owner = actor('家族负责人', '秘密', 'alice');
const analyst = actor('分析师', '内部', 'bob');

/** 家族层骨架条目（复用来源） */
function makeSource(overrides: Partial<FmeaRecord> = {}): FmeaRecord {
  const rec = buildFmeaRecord(
    {
      ...emptyFmeaDraft(),
      system: '进气系统',
      machine: '通用',
      part: '空滤器上壳体',
      productCategory: 'A 空气滤清器总成',
      productSubCategory: 'A01 上壳体',
      material: 'PP-T20',
      failureMode: '卡扣根部断裂',
      failureCode: 'F01',
      failureCategory: '断裂',
      failureCause: '根部圆角不足',
      causeCategory: '设计',
      causeCode: 'D01',
      failureEffect: '壳体脱落',
      conclusion: '根部加圆角并加厚',
      severity: '8',
      occurrence: '5',
      detection: '4',
      action: '根部壁厚 1.5→2.0 mm',
      measureActual: '已改模并验证',
      measureType: '设计',
      verificationStatus: '已验证有效',
      designGuide: '根部圆角 ≥ R0.5',
      keywords: '卡扣, 断裂',
      owner: '张三',
      recordDate: '2026-05-01',
      layer: '家族层',
      entryType: 'DFMEA',
      methodVersion: 'AIAG&VDA 第五版',
      confidentiality: '秘密',
      scope: 'A 族全部上壳体',
      family: '空滤器总成族',
      linkedProject: 'CT100',
      stage: '设计',
      preparedBy: '李四',
      reviewedBy: '王五',
      approvedBy: '赵六',
      actionPlanDate: '2026-06-30',
      actionDoneDate: '2026-06-20',
      actionCloseDate: '2026-06-25',
      actionStatus: '已关闭',
      actionVerifyResult: '台架 20 万次无开裂',
      severityBefore: '8',
      occurrenceBefore: '3',
      detectionBefore: '3',
      version: 'V1.3',
      sourceCode: 'FMEA-FAM-INTAKE-0009',
    },
    { id: 'FM-FAM-DFMEA-A-0001', username: 'alice' },
  );
  return { ...rec, status: 'published', ...overrides };
}

/** 已登记复用关系的目标条目 */
function makeDerived(link: FmeaReuseLink, overrides: Partial<FmeaRecord> = {}): FmeaRecord {
  const rec = buildFmeaRecord(
    {
      ...emptyFmeaDraft(),
      part: '空滤器上壳体',
      productCategory: 'A 空气滤清器总成',
      failureMode: '卡扣根部断裂',
      layer: '项目层',
      entryType: 'DFMEA',
    },
    { id: link.targetId, username: 'bob' },
  );
  return { ...rec, reuseLinks: [link], ...overrides };
}

function makeLink(overrides: Partial<FmeaReuseLink> = {}): FmeaReuseLink {
  return {
    id: 'FM-FAM-DFMEA-A-0001->FM-PRJ-DFMEA-A-0001',
    relationType: '改编',
    sourceId: 'FM-FAM-DFMEA-A-0001',
    sourceVersion: 'V1.3',
    targetId: 'FM-PRJ-DFMEA-A-0001',
    targetVersion: 'V0.1',
    createdAt: NOW,
    createdBy: 'bob',
    ...overrides,
  };
}

describe('复用关系类型与解析', () => {
  it('5 类关系齐全，每类都有中文名与使用说明', () => {
    expect(FMEA_REUSE_RELATION_TYPES).toEqual(['引用', '改编', '替代', '案例来源', '措施对应']);
    for (const t of FMEA_REUSE_RELATION_TYPES) {
      expect(FMEA_REUSE_RELATION_META[t].label).toBe(t);
      expect(FMEA_REUSE_RELATION_META[t].hint.length).toBeGreaterThan(0);
    }
    expect(FMEA_REUSE_TARGET_LAYERS).toEqual(['项目层', '案例层']);
  });

  it('数组与 JSON 字符串都能解析，缺失 / 损坏返回空数组', () => {
    const link = makeLink();
    expect(parseFmeaReuse([link])).toHaveLength(1);
    expect(parseFmeaReuse(JSON.stringify([link]))[0].sourceId).toBe('FM-FAM-DFMEA-A-0001');
    expect(parseFmeaReuse(undefined)).toEqual([]);
    expect(parseFmeaReuse('')).toEqual([]);
    expect(parseFmeaReuse('{坏掉的 JSON')).toEqual([]);
    expect(parseFmeaReuse({ notArray: true })).toEqual([]);
    expect(parseFmeaReuse([null, 42, 'x'])).toEqual([]);
  });

  it('字段缺失按默认值补齐，未知关系类型退回「引用」', () => {
    const [link] = parseFmeaReuse([{ sourceId: 'FM-FAM-DFMEA-A-0001', targetId: 'FM-PRJ-DFMEA-A-0001' }]);
    expect(link.relationType).toBe('引用');
    expect(link.sourceVersion).toBe('');
    expect(link.createdAt).toBe('');
    expect(link.id).toBe('FM-FAM-DFMEA-A-0001->FM-PRJ-DFMEA-A-0001#0');
    const [odd] = parseFmeaReuse([{ ...makeLink(), relationType: '未知关系' }]);
    expect(odd.relationType).toBe('引用');
  });

  it('记录解析 / 序列化往返保留复用关系，旧文件缺字段按空数组', () => {
    const source = makeSource();
    const derived = makeDerived(makeLink());
    const parsed = parseFmeaRecord(serializeFmeaRecord(derived));
    expect(parsed?.reuseLinks).toHaveLength(1);
    expect(parsed?.reuseLinks[0].relationType).toBe('改编');
    const legacy = parseFmeaRecord(JSON.stringify({ ...source, reuseLinks: undefined }));
    expect(legacy?.reuseLinks).toEqual([]);
  });
});

describe('复用次数统计', () => {
  const source = makeSource();
  const derivedA = makeDerived(makeLink());
  const derivedB = makeDerived(
    makeLink({
      id: 'FM-FAM-DFMEA-A-0001->FM-PRJ-DFMEA-A-0002',
      targetId: 'FM-PRJ-DFMEA-A-0002',
      relationType: '引用',
    }),
  );

  it('countReusedBy 按 sourceId 统计，忽略自引用', () => {
    expect(countReusedBy([source, derivedA, derivedB], source.id)).toBe(2);
    expect(countReusedBy([derivedA], source.id)).toBe(1);
    expect(countReusedBy([source], source.id)).toBe(0);
    expect(countReusedBy([], source.id)).toBe(0);
    expect(countReusedBy([derivedA], '')).toBe(0);
    const selfLink = makeDerived(makeLink({ sourceId: source.id, targetId: source.id }));
    expect(countReusedBy([selfLink], source.id)).toBe(0);
  });

  it('countReusedMap 输出编号 → 次数，供列表徽标与顶部统计使用', () => {
    const map = countReusedMap([source, derivedA, derivedB]);
    expect(map[source.id]).toBe(2);
    expect(map[derivedA.id]).toBeUndefined();
    expect(countReusedMap([])).toEqual({});
  });

  it('reusedByOf 列出派生条目与关系（按登记时间倒序）', () => {
    const older = makeDerived(makeLink({ createdAt: '2026-01-01T00:00:00.000Z' }));
    const newer = makeDerived(
      makeLink({
        id: 'FM-FAM-DFMEA-A-0001->FM-PRJ-DFMEA-A-0003',
        targetId: 'FM-PRJ-DFMEA-A-0003',
        createdAt: NOW,
      }),
    );
    const hits = reusedByOf([source, older, newer], source.id);
    expect(hits.map((h) => h.record.id)).toEqual(['FM-PRJ-DFMEA-A-0003', 'FM-PRJ-DFMEA-A-0001']);
    expect(hits[0].link.relationType).toBe('改编');
    expect(reusedByOf([source], source.id)).toEqual([]);
    expect(reusedByOf([source, older], '')).toEqual([]);
  });
});

describe('buildReusedDraft 派生规则', () => {
  const source = makeSource();
  const derived = buildReusedDraft(
    source,
    owner,
    { layer: '项目层', entryType: 'DFMEA', relationType: '改编', note: '按 CT110 工况调整', linkedProject: 'CT110' },
    'FM-PRJ-DFMEA-A-0001',
    NOW,
  );

  it('复制失效链 / 评分 / 措施骨架等字段', () => {
    expect(derived.id).toBe('FM-PRJ-DFMEA-A-0001');
    expect(derived.system).toBe('进气系统');
    expect(derived.part).toBe('空滤器上壳体');
    expect(derived.productCategory).toBe('A 空气滤清器总成');
    expect(derived.productSubCategory).toBe('A01 上壳体');
    expect(derived.material).toBe('PP-T20');
    expect(derived.failureMode).toBe('卡扣根部断裂');
    expect(derived.failureCause).toBe('根部圆角不足');
    expect(derived.failureEffect).toBe('壳体脱落');
    expect(derived.conclusion).toBe('根部加圆角并加厚');
    expect(derived.severity).toBe('8');
    expect(derived.occurrence).toBe('5');
    expect(derived.detection).toBe('4');
    expect(derived.action).toBe('根部壁厚 1.5→2.0 mm');
    expect(derived.designGuide).toBe('根部圆角 ≥ R0.5');
    expect(derived.methodVersion).toBe('AIAG&VDA 第五版');
    expect(derived.scope).toBe('A 族全部上壳体');
    expect(derived.family).toBe('空滤器总成族');
    expect(derived.preparedBy).toBe('李四');
    // 措施骨架保留：编号 / 类别 / 计划日期 / 验证方法
    expect(derived.actionPlanDate).toBe('2026-06-30');
  });

  it('目标层级 / 类型 / 关联项目 / 密级按选项落地', () => {
    expect(derived.layer).toBe('项目层');
    expect(derived.entryType).toBe('DFMEA');
    expect(derived.linkedProject).toBe('CT110');
    expect(derived.confidentiality).toBe('内部');
    const fromTemplate = buildReusedDraft(
      source,
      analyst,
      { layer: '案例层', entryType: '案例', relationType: '引用' },
      'FM-CAS-CASE-A-0009',
      NOW,
    );
    // 关联项目缺省沿用来源
    expect(fromTemplate.linkedProject).toBe('CT100');
    expect(fromTemplate.layer).toBe('案例层');
    expect(fromTemplate.entryType).toBe('案例');
  });

  it('重置编号 / 状态 / 版本 / 修订号 / 历史与引用记录', () => {
    expect(derived.status).toBe('draft');
    expect(derived.version).toBe('V0.1');
    expect(derived.revision).toBe(1);
    expect(derived.statusHistory).toEqual([]);
    expect(derived.changes).toEqual([]);
    expect(derived.citations).toEqual([]);
    expect(derived.supersededBy).toBe('');
    expect(derived.approvedAt).toBe('');
    expect(derived.reviewDueAt).toBe('');
    expect(derived.reviewedBy).toBe('');
    expect(derived.approvedBy).toBe('');
    expect(derived.createdAt).toBe(NOW);
    expect(derived.updatedAt).toBe(NOW);
    expect(derived.createdBy).toBe('alice');
    expect(derived.updatedBy).toBe('alice');
    expect(derived.useCount).toBe(0);
    // 历史编码属于来源条目，不继承；源编码（外部编码）随骨架继承
    expect(derived.legacyCode).toBe('');
    expect(derived.sourceCode).toBe('FMEA-FAM-INTAKE-0009');
  });

  it('清空执行类字段，措施后评分不继承', () => {
    expect(derived.actionDoneDate).toBe('');
    expect(derived.actionCloseDate).toBe('');
    expect(derived.actionStatus).toBe('');
    expect(derived.actionVerifyResult).toBe('');
    expect(derived.measureActual).toBe('');
    expect(derived.verificationStatus).toBe('');
    expect(derived.severityBefore).toBe('');
    expect(derived.occurrenceBefore).toBe('');
    expect(derived.detectionBefore).toBe('');
  });

  it('reuseLinks 记一条来源关系，审计日志记「创建」+「引用」', () => {
    expect(derived.reuseLinks).toHaveLength(1);
    const link = derived.reuseLinks[0];
    expect(link.relationType).toBe('改编');
    expect(link.sourceId).toBe(source.id);
    expect(link.sourceVersion).toBe('V1.3');
    expect(link.targetId).toBe('FM-PRJ-DFMEA-A-0001');
    expect(link.createdAt).toBe(NOW);
    expect(link.createdBy).toBe('alice');
    expect(link.note).toBe('按 CT110 工况调整');

    expect(derived.auditLog.map((e) => e.action)).toEqual(['创建', '引用']);
    expect(derived.auditLog[1].note).toBe(`改编自 ${source.id} V1.3：按 CT110 工况调整`);
    expect(derived.auditLog[1].fieldLabel).toBe('复用关系');
    expect(derived.auditLog[1].after).toBe('改编');
    expect(derived.auditLog[0].by).toBe('alice');
  });

  it('目标密级不得高于操作者密级：超出时按操作者密级封顶', () => {
    expect(FMEA_CLEARANCES).toContain('内部');
    const secret = buildReusedDraft(
      source,
      analyst,
      { layer: '项目层', entryType: 'DFMEA', relationType: '引用', confidentiality: '机密' },
      'FM-PRJ-DFMEA-A-0002',
      NOW,
    );
    expect(secret.confidentiality).toBe('内部'); // 分析师密级为「内部」
    const allowed = buildReusedDraft(
      source,
      owner,
      { layer: '项目层', entryType: 'DFMEA', relationType: '引用', confidentiality: '秘密' },
      'FM-PRJ-DFMEA-A-0003',
      NOW,
    );
    expect(allowed.confidentiality).toBe('秘密');
  });
});

describe('复用权限判定', () => {
  const source = makeSource();
  /** 家族层骨架（内部密级）：分析师也能看到并复用 */
  const familyInternal = makeSource({ confidentiality: '内部' });
  const caseLayer = makeSource({ layer: '案例层', entryType: '案例', confidentiality: '内部' });
  const template = makeSource({ layer: '基础层', entryType: '模板', confidentiality: '内部' });
  /** 评审人不能新建条目 */
  const reviewer = actor('评审人', '机密', 'rita');

  it('canReuseSource：源需可见且可新建；家族层 / 基础层 / 模板对分析师开放', () => {
    expect(canReuseSource(source, owner)).toBe(true);
    expect(canReuseSource(caseLayer, owner)).toBe(true);
    expect(canReuseSource(source, analyst)).toBe(false); // 秘密级，分析师看不到
    expect(canReuseSource(familyInternal, analyst)).toBe(true);
    expect(canReuseSource(template, analyst)).toBe(true);
    // 案例层条目不是骨架，分析师不能复用
    expect(canReuseSource(caseLayer, analyst)).toBe(false);
    // 密级不够看不到源条目
    const topSecret = makeSource({ confidentiality: '机密' });
    expect(canReuseSource(topSecret, analyst)).toBe(false);
    // 评审人不能新建条目
    expect(canReuseSource(source, reviewer)).toBe(false);
    expect(canReuseSource(source, admin)).toBe(true);
  });

  it('canCreateFromTemplate：模板对可创建者开放（可查看前提下）', () => {
    expect(canCreateFromTemplate(template, analyst)).toBe(true);
    expect(canCreateFromTemplate(template, reviewer)).toBe(false);
    const topSecret = makeSource({ layer: '基础层', entryType: '模板', confidentiality: '机密' });
    expect(canCreateFromTemplate(topSecret, analyst)).toBe(false);
    expect(canCreateFromTemplate(topSecret, admin)).toBe(true);
  });

  it('骨架 / 模板判定用于详情页与模板列表入口', () => {
    expect(isReuseSource(source)).toBe(true);
    expect(isReuseSource(template)).toBe(true);
    expect(isReuseSource(caseLayer)).toBe(false);
    expect(isTemplateSource(template)).toBe(true);
    expect(isTemplateSource(makeSource({ layer: '基础层', entryType: '标准' }))).toBe(true);
    expect(isTemplateSource(source)).toBe(false);
  });
});

describe('CSV 追加复用关系两列', () => {
  const source = makeSource();
  const derived = makeDerived(makeLink());
  const reusedCounts = countReusedMap([source, derived]);

  it('单卡：追加「复用来源数」「被复用次数」，被复用次数由调用方传入', () => {
    const lines = fmeaRecordToCsv(derived, reusedCounts[derived.id] || 0).replace(/^\uFEFF/, '').split('\r\n');
    const header = lines[0].split(',');
    expect(header[header.length - 13]).toBe('复用来源数');
    expect(header[header.length - 12]).toBe('被复用次数');
    const cells = lines[1].split(',');
    expect(cells[cells.length - 13]).toBe('"1"');
    expect(cells[cells.length - 12]).toBe('"0"');
  });

  it('被复用次数按统计表输出，旧记录没有复用关系时计 0', () => {
    const legacy = buildFmeaRecord({ ...emptyFmeaDraft(), failureMode: 'X', action: 'Y' }, {
      id: 'FM-CAS-CASE-A-0009',
      username: 'u1',
    });
    const cells = fmeaRecordToCsv(legacy).replace(/^\uFEFF/, '').split('\r\n')[1].split(',');
    expect(cells[cells.length - 13]).toBe('"0"');
    expect(cells[cells.length - 12]).toBe('"0"');
    const sourceCells = fmeaRecordToCsv(source, countReusedBy([source, derived], source.id))
      .replace(/^\uFEFF/, '')
      .split('\r\n')[1]
      .split(',');
    expect(sourceCells[sourceCells.length - 13]).toBe('"0"');
    expect(sourceCells[sourceCells.length - 12]).toBe('"1"');
  });

  it('七步法双表头：追加「复用来源数」「被复用次数」/ 英文列', () => {
    const lines = worksheetToCsv(buildWorksheet([derived, source]), reusedCounts).split('\r\n');
    expect(lines[0].split(',')[lines[0].split(',').length - 10]).toBe('复用来源数');
    expect(lines[0].split(',')[lines[0].split(',').length - 9]).toBe('被复用次数');
    expect(lines[1].split(',')[lines[1].split(',').length - 9]).toBe('reusedCount');
    // 数据行：来源条目被复用 1 次
    const sourceRow = lines.slice(2).find((l) => l.includes(source.id));
    expect(sourceRow?.split(',').slice(-10, -8)).toEqual(['0', '1']);
  });
});
