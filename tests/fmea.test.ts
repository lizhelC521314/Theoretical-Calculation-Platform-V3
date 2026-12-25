import { describe, expect, it } from 'vitest';
import {
  analyzeImportedRecords,
  allowedNextStatuses,
  applyMasterVocabulary,
  buildFmeaRecord,
  buildWorksheet,
  bumpFmeaVersion,
  bumpVersion,
  classifyProduct,
  deriveCauseCode,
  deriveConclusion,
  deriveDesignGuide,
  deriveFailureCategory,
  deriveFailureCode,
  deriveFmeaVersionFromRevision,
  deriveRiskLevel,
  emptyFmeaDraft,
  expandFmeaTerms,
  familyCodeOfDraft,
  familyOfId,
  fillMissingStructured,
  fmeaDedupeKey,
  fmeaRecordToCsv,
  fmeaReviewAlerts,
  fmeaTemplateCsv,
  FMEA_LAYER_BY_CODE,
  FMEA_LAYER_CODES,
  FMEA_SCHEMA,
  FMEA_TYPE_BY_CODE,
  FMEA_TYPE_CODES,
  formatFmeaIdV1,
  formatFmeaIdV2,
  formatFmeaIdV3,
  formatFmeaVersion,
  groupFmeaChains,
  isActionOverdue,
  isPlaceholderDraft,
  isReviewDue,
  isReviewSoon,
  isValidFmeaVersion,
  nextFmeaIdV1,
  nextFmeaIdV2,
  nextFmeaIdV3,
  normalizeFmeaVersion,
  normalizeRecordDate,
  parseFmeaCsv,
  parseFmeaFileName,
  parseFmeaId,
  parseFmeaRecord,
  parseFmeaRows,
  parseFmeaVersion,
  partOfId,
  productCodes,
  productMajorOf,
  productMinorOf,
  promoteFmeaVersion,
  recordYearForId,
  scoreFmeaRecord,
  seqOfId,
  serializeFmeaRecord,
  similarFmeaRecords,
  suggestReviewDueAt,
  tryTransitStatus,
  validateBeforePublish,
  validateFmeaDraft,
  worksheetToCsv,
  yearFromDate,
} from '../src/report/fmea';
import type { FmeaRecord } from '../src/report/fmea';

const HEADER = [
  '序号',
  '机种名称',
  '部件名称',
  '本体使用材料',
  '潜在的失效模式',
  '潜在的失效模式图片',
  '潜在的失效后果',
  '潜在的失效起因/机理',
  '建议的措施',
  '措施对策图片（或示例）',
  '备注',
  '责任人',
  '记录时间',
];

function row(overrides: Partial<Record<string, string>> = {}): string[] {
  const base: Record<string, string> = {
    机种名称: '车型A',
    部件名称: '空气滤清器壳体',
    本体使用材料: 'PP-T20',
    潜在的失效模式: '卡扣根部断裂',
    潜在的失效模式图片: '=DISPIMG("ID_1234",1)',
    潜在的失效后果: '密封失效',
    '潜在的失效起因/机理': '根部壁厚不足',
    建议的措施: '壁厚 1.5→2.0 mm',
    '措施对策图片（或示例）': '',
    备注: '',
    责任人: '张三',
    记录时间: '2026.3.5',
  };
  return [
    '1',
    overrides['机种名称'] ?? base['机种名称'],
    overrides['部件名称'] ?? base['部件名称'],
    overrides['本体使用材料'] ?? base['本体使用材料'],
    overrides['潜在的失效模式'] ?? base['潜在的失效模式'],
    overrides['潜在的失效模式图片'] ?? base['潜在的失效模式图片'],
    overrides['潜在的失效后果'] ?? base['潜在的失效后果'],
    overrides['潜在的失效起因/机理'] ?? base['潜在的失效起因/机理'],
    overrides['建议的措施'] ?? base['建议的措施'],
    overrides['措施对策图片（或示例）'] ?? base['措施对策图片（或示例）'],
    overrides['备注'] ?? base['备注'],
    overrides['责任人'] ?? base['责任人'],
    overrides['记录时间'] ?? base['记录时间'],
  ];
}

describe('parseFmeaRows', () => {
  it('自动跳过标题行，识别表头并按别名取列', () => {
    const res = parseFmeaRows([['2026年 技术中心FMEA案例收集'], HEADER, row()], '2026年');
    expect(res.rows).toHaveLength(1);
    const { draft, sourceSheet, rowNumber } = res.rows[0];
    expect(sourceSheet).toBe('2026年');
    expect(rowNumber).toBe(3);
    expect(draft.machine).toBe('车型A');
    expect(draft.part).toBe('空气滤清器壳体');
    expect(draft.material).toBe('PP-T20');
    expect(draft.failureMode).toBe('卡扣根部断裂');
    expect(draft.recordDate).toBe('2026-03-05');
  });

  it('区分两张图片列，DISPIMG 公式只保留「含图片」标记', () => {
    const res = parseFmeaRows([
      HEADER,
      row({ 潜在的失效模式图片: '=DISPIMG("ID_A",1)', '措施对策图片（或示例）': '=DISPIMG("ID_B",1)' }),
    ]);
    expect(res.rows[0].draft.failureModeImage).toBe('含图片');
    expect(res.rows[0].draft.actionImage).toBe('含图片');
  });

  it('跳过小节标题、填写示例与缺失效模式的行', () => {
    const res = parseFmeaRows([
      HEADER,
      ['2022年四季度新增待入库项目'],
      row(),
      ['填写示例', '', '', '', '示例失效模式', '', '', '', '示例措施'],
      ['2', '', '', '', '', '', '', '', ''],
    ], '2022年~2024年');
    expect(res.rows).toHaveLength(1);
    expect(res.skipped).toBe(3);
  });

  it('表头缺失效模式时给出明确提示', () => {
    const res = parseFmeaRows([['机种名称', '部件名称', '备注'], ['A', 'B', 'C']]);
    expect(res.rows).toHaveLength(0);
    expect(res.warnings[0]).toContain('失效模式');
  });

  it('识别产品大类/小类与编码列，不会把「失效模式编码」当成失效模式', () => {
    const res = parseFmeaRows([
      ['机种名称', '部件名称', '产品大类', '产品小类', '潜在的失效模式', '失效模式编码', '建议的措施', '原因编码'],
      ['车型A', '空滤器上壳体', 'A 空气滤清器总成', 'A01 上壳体', '卡扣根部断裂', 'F01 开裂/断裂', '根部加厚', 'D03 卡扣/锁止设计不当'],
    ]);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].draft.failureMode).toBe('卡扣根部断裂');
    expect(res.rows[0].draft.failureCode).toBe('F01 开裂/断裂');
    expect(res.rows[0].draft.productCategory).toBe('A 空气滤清器总成');
    expect(res.rows[0].draft.productSubCategory).toBe('A01 上壳体');
    expect(res.rows[0].draft.causeCode).toBe('D03 卡扣/锁止设计不当');
  });
});

describe('parseFmeaCsv', () => {
  it('支持带逗号与引号转义的字段', () => {
    const csv = [
      '机种名称,部件名称,潜在的失效模式,建议的措施',
      '车型A,油气分离器,"膜片破裂, 窜气","更换膜片材料，增加厚度 0.1 mm"',
    ].join('\r\n');
    const res = parseFmeaCsv(csv);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].draft.failureMode).toBe('膜片破裂, 窜气');
    expect(res.rows[0].draft.action).toBe('更换膜片材料，增加厚度 0.1 mm');
  });

  it('模板中的示例行不会被导入', () => {
    const res = parseFmeaCsv(fmeaTemplateCsv());
    expect(res.rows).toHaveLength(0);
  });

  it('引号内的换行 / 逗号与 "" 转义不会被拆行（CRLF 与 LF 混用）', () => {
    const csv =
      '机种名称,部件名称,潜在的失效模式,失效后果,建议的措施\r\n' +
      '"车型A","油气分离器","膜片破裂, 窜气","第一行\n第二行","更换""膜片""材料"\r\n' +
      '"车型B","空滤器壳体","卡扣断裂","耐久后\r\n松脱","根部加厚"\n' +
      '车型C,滤芯,滤纸破损,进气阻力上升,增加折数';
    const res = parseFmeaCsv(csv);
    expect(res.rows).toHaveLength(3);
    expect(res.skipped).toBe(0);
    const [a, b, c] = res.rows.map((r) => r.draft);
    // 引号内逗号被视为单元格内容，不是分隔符
    expect(a.failureMode).toBe('膜片破裂, 窜气');
    // 引号内换行保留在同一个单元格里（\r\n 归一为 \n），不产生错位的新行
    expect(a.failureEffect).toBe('第一行\n第二行');
    // "" 转义还原为单个双引号
    expect(a.action).toBe('更换"膜片"材料');
    expect(b.failureMode).toBe('卡扣断裂');
    expect(b.failureEffect).toBe('耐久后\n松脱');
    expect(c.failureMode).toBe('滤纸破损');
    expect(c.action).toBe('增加折数');
  });

  it('引号内换行不会把后续段落当成新记录（表头字段不串行）', () => {
    const csv =
      '机种名称,部件名称,潜在的失效模式,状态,备注\r\n' +
      '"车型A","空滤器壳体","卡扣根部断裂","已发布","来源:FM-2026-001\n关联:CT110 项目"\r\n' +
      '车型B,滤芯,滤纸破损,草稿,无';
    const res = parseFmeaCsv(csv);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].draft.status).toBe('published');
    expect(res.rows[0].draft.remark).toBe('来源:FM-2026-001\n关联:CT110 项目');
    expect(res.rows[1].draft.status).toBe('draft');
    expect(res.rows[1].draft.machine).toBe('车型B');
  });
});

describe('normalizeRecordDate / yearFromDate', () => {
  it('识别多种日期写法', () => {
    expect(normalizeRecordDate('2026.3.5')).toBe('2026-03-05');
    expect(normalizeRecordDate('2026/03/05')).toBe('2026-03-05');
    expect(normalizeRecordDate('2026年3月')).toBe('2026-03');
    expect(normalizeRecordDate('')).toBe('');
  });

  it('年份取记录时间，取不到用当前年', () => {
    expect(yearFromDate('2025-11-01')).toBe(2025);
    expect(yearFromDate('', new Date('2026-05-01T00:00:00Z'))).toBe(2026);
  });

  it('旧表无记录时间时按工作表名取编号年份', () => {
    expect(recordYearForId('2024-03-01', '2025年')).toBe(2024);
    expect(recordYearForId('', '2022年~2024年')).toBe(2022);
    expect(recordYearForId('', 'CSV', new Date('2026-05-01T00:00:00Z'))).toBe(2026);
  });
});

describe('编号', () => {
  it('旧版：同年顺延，跨年重新从 001 开始', () => {
    expect(nextFmeaIdV1([], 2026)).toBe('FM-2026-001');
    expect(nextFmeaIdV1(['FM-2026-001.parquet', 'FM-2026-007.parquet', 'FM-2025-030.parquet'], 2026)).toBe(
      'FM-2026-008',
    );
    expect(nextFmeaIdV1(['FM-2026-007.parquet'], 2027)).toBe('FM-2027-001');
  });

  it('新版：同一产品族+部件桶内递增', () => {
    const used = [
      'FM-A-A03-001-v01.parquet',
      'FM-A-A03-002-v01.parquet',
      'FM-A-A01-001-v01.parquet',
      'FM-B-B01-005-v01.parquet',
    ];
    expect(nextFmeaIdV2(used, 'A', 'A03')).toBe('FM-A-A03-003-v01');
    expect(nextFmeaIdV2(used, 'A', 'A01')).toBe('FM-A-A01-002-v01');
    expect(nextFmeaIdV2(used, 'B', 'B01')).toBe('FM-B-B01-006-v01');
    expect(nextFmeaIdV2([], 'A', 'A03')).toBe('FM-A-A03-001-v01');
  });

  it('新版：未分类产品族归入 U/U 桶', () => {
    const used = ['FM-U-U-007-v01.parquet', 'FM-U-U-002-v01.parquet'];
    expect(nextFmeaIdV2(used, 'U', 'U')).toBe('FM-U-U-008-v01');
  });

  it('新版：升版保持序号不变只加版本', () => {
    expect(bumpVersion('FM-A-A03-001-v01')).toBe('FM-A-A03-001-v02');
    expect(bumpVersion('FM-A-A03-001-v03')).toBe('FM-A-A03-001-v04');
    // 旧格式升版保旧格式
    expect(bumpVersion('FM-2026-015')).toBe('FM-2026-015');
  });

  it('formatFmeaIdV2 / formatFmeaIdV1 按规则生成', () => {
    expect(formatFmeaIdV2('A', 'A03', 1)).toBe('FM-A-A03-001-v01');
    expect(formatFmeaIdV2('U', 'U', 7, 3)).toBe('FM-U-U-007-v03');
    expect(formatFmeaIdV1(2026, 15)).toBe('FM-2026-015');
  });

  it('parseFmeaId 区分新旧格式', () => {
    const v2 = parseFmeaId('FM-A-A03-001-v01');
    expect(v2.isV2).toBe(true);
    expect(v2.family).toBe('A');
    expect(v2.part).toBe('A03');
    expect(v2.seq).toBe(1);
    expect(v2.version).toBe(1);

    const v1 = parseFmeaId('FM-2026-015');
    expect(v1.isV2).toBe(false);
    expect(v1.year).toBe(2026);
    expect(v1.seq).toBe(15);
    expect(v1.legacy).toBe('FM-2026-015');
  });

  it('productCodes 从产品大类/小类文本取代码', () => {
    expect(productCodes('A 空气滤清器总成', 'A03 滤芯总成')).toEqual({ family: 'A', part: 'A03' });
    expect(productCodes('U 未分类', '')).toEqual({ family: 'U', part: 'U' });
    // 只有大类没有小类 → 用大类+XX 兜底
    expect(productCodes('B 进气管道系统', '')).toEqual({ family: 'B', part: 'BXX' });
  });
});

describe('校验与序列化', () => {
  it('失效模式、建议措施必填，其余缺项只提示', () => {
    const v = validateFmeaDraft(emptyFmeaDraft());
    expect(v.errors.map((i) => i.field).sort()).toEqual(['action', 'failureMode']);
    expect(v.warnings.length).toBeGreaterThan(0);
  });

  it('草稿与记录可往返，编号与版本保持不变', () => {
    const draft = {
      ...emptyFmeaDraft(),
      machine: '车型A',
      part: '壳体',
      failureMode: '断裂',
      action: '加厚',
      recordDate: '2026-03-05',
    };
    const rec = buildFmeaRecord(draft, { id: 'FM-2026-001', sourceSheet: '2026年', username: 'u1', displayName: '张三' });
    const back = parseFmeaRecord(serializeFmeaRecord(rec));
    expect(back).not.toBeNull();
    expect(back?.id).toBe('FM-2026-001');
    expect(back?.revision).toBe(1);
    expect(back?.part).toBe('壳体');
  });

  it('升版时保留创建信息并累加版本', () => {
    const draft = { ...emptyFmeaDraft(), failureMode: '断裂', action: '加厚' };
    const first = buildFmeaRecord(draft, { id: 'FM-2026-002', username: 'u1' });
    const next = buildFmeaRecord({ ...draft, action: '加厚并增加加强筋' }, {
      id: first.id,
      username: 'u2',
      previous: first,
    });
    expect(next.revision).toBe(2);
    expect(next.createdBy).toBe('u1');
    expect(next.updatedBy).toBe('u2');
    expect(next.useCount).toBe(0);
  });

  it('入库自动补齐分类、风险等级、结论与设计规避', () => {
    const rec = buildFmeaRecord(
      {
        ...emptyFmeaDraft(),
        machine: '车型A',
        part: '空滤器壳体',
        failureMode: '卡扣根部开裂',
        failureEffect: '密封失效，客户抱怨',
        failureCause: '注塑工艺导致熔接痕位于受力根部',
        action: '壁厚 1.5→2.0 mm；浇口移至非受力侧；增加圆角',
        severity: '8',
        occurrence: '5',
        detection: '3',
      },
      { id: 'FM-2026-003', username: 'u1' },
    );
    expect(rec.failureCategory).toBe('开裂');
    expect(rec.causeCategory).toBe('工艺');
    expect(rec.riskLevel).toBe('高'); // 8×5×3=120
    expect(rec.conclusion.length).toBeLessThanOrEqual(40);
    expect(rec.designGuide.split('\n')).toHaveLength(3);
  });
});

describe('风险分级与失效分类', () => {
  it('有 S/O/D 时按 RPN 分级', () => {
    const base = emptyFmeaDraft();
    expect(deriveRiskLevel({ ...base, severity: '8', occurrence: '5', detection: '3' })).toBe('高');
    expect(deriveRiskLevel({ ...base, severity: '5', occurrence: '3', detection: '3' })).toBe('中');
    expect(deriveRiskLevel({ ...base, severity: '2', occurrence: '2', detection: '2' })).toBe('低');
  });

  it('没有评分时按后果定性判定', () => {
    const base = emptyFmeaDraft();
    expect(deriveRiskLevel({ ...base, failureEffect: '存在安全隐患，可能召回' })).toBe('高');
    expect(deriveRiskLevel({ ...base, failureEffect: '客户抱怨异响' })).toBe('中');
    expect(deriveRiskLevel({ ...base, failureEffect: '外观喷霜' })).toBe('低');
  });

  it('按失效模式文字归类', () => {
    const base = emptyFmeaDraft();
    expect(deriveFailureCategory({ ...base, failureMode: '卡扣根部开裂' })).toBe('开裂');
    expect(deriveFailureCategory({ ...base, failureMode: '总成脱落' })).toBe('脱落');
    expect(deriveFailureCategory({ ...base, failureMode: '壳体漏气' })).toBe('泄漏');
    expect(deriveFailureCategory({ ...base, failureMode: '怠速异响' })).toBe('异响');
  });

  it('结论不超过 40 字，设计规避最多 3 条', () => {
    const draft = {
      ...emptyFmeaDraft(),
      failureMode: '卡扣根部断裂并伴随密封面变形导致整车密封失效',
      failureEffect: '客户抱怨漏水',
      action: '加厚；增加圆角；调整浇口；增加检测',
    };
    expect(deriveConclusion(draft).length).toBeLessThanOrEqual(40);
    expect(deriveDesignGuide(draft).split('\n')).toHaveLength(3);
  });
});

describe('同义词检索', () => {
  it('标准词与同义词互查', () => {
    expect(expandFmeaTerms('漏油')).toContain('泄漏');
    expect(expandFmeaTerms('裂纹')).toContain('开裂');
  });

  it('相关度评分：标准词命中的案例得分更高', () => {
    const rec = buildFmeaRecord(
      { ...emptyFmeaDraft(), failureMode: '壳体渗漏', action: '更换密封圈' },
      { id: 'FM-2026-010', username: 'u1' },
    );
    expect(scoreFmeaRecord(rec, '漏油').score).toBeGreaterThan(0);
    expect(scoreFmeaRecord(rec, '完全无关').score).toBe(0);
  });
});

describe('导入清洗', () => {
  it('占位行不入库', () => {
    const draft = { ...emptyFmeaDraft(), machine: '车型A', failureMode: '插入图片', action: '文字描述' };
    expect(isPlaceholderDraft(draft)).toBe(true);
  });

  it('同一批数据中相同案例只保留一条', () => {
    const res = parseFmeaRows([HEADER, row(), row()], '2026年');
    expect(res.rows).toHaveLength(1);
    expect(res.warnings.some((w) => w.includes('重复'))).toBe(true);
    expect(fmeaDedupeKey(res.rows[0].draft)).toContain('车型a');
  });

  it('占位行被跳过并计入 skipped', () => {
    const res = parseFmeaRows(
      [HEADER, row(), row({ 潜在的失效模式: '责任人填写', 建议的措施: '插入图片' })],
      '2026年',
    );
    expect(res.rows).toHaveLength(1);
    expect(res.skipped).toBe(1);
  });
});

describe('引用记录与相似案例', () => {
  it('引用记录可随记录序列化往返', () => {
    const rec = buildFmeaRecord(
      { ...emptyFmeaDraft(), part: '壳体', failureMode: '开裂', action: '加厚' },
      { id: 'FM-2026-020', username: 'u1' },
    );
    const cited = {
      ...rec,
      citations: [
        { projectId: 'p1', projectName: '客户A 空滤器', username: 'u1', displayName: '张三', at: '2026-05-01T02:00:00.000Z' },
      ],
    };
    const back = parseFmeaRecord(serializeFmeaRecord(cited));
    expect(back?.citations).toHaveLength(1);
    expect(back?.citations[0].projectName).toBe('客户A 空滤器');
  });

  it('相似案例：同产品族 > 同失效编码 > 同 AP，同分时 AP 更紧急的排前', () => {
    const base = { ...emptyFmeaDraft(), failureMode: '开裂', severity: '8', occurrence: '6', detection: '9' };
    // A-A03 空滤器/滤芯 同产品族同部件
    const target = buildFmeaRecord({ ...base, part: '滤芯总成', productCategory: 'A 空气滤清器总成', productSubCategory: 'A03 滤芯总成', failureCode: 'F03 结构失效', apLevel: 'H' }, { id: 'FM-A-A03-001-v01', username: 'u1' });
    const sameFamilySamePart = buildFmeaRecord({ ...base, part: '滤芯总成', productCategory: 'A 空气滤清器总成', productSubCategory: 'A03 滤芯总成', failureCode: 'F03 结构失效', apLevel: 'M' }, { id: 'FM-A-A03-002-v01', username: 'u1' });
    const sameFamilyDiffPart = buildFmeaRecord({ ...base, part: '上壳体', productCategory: 'A 空气滤清器总成', productSubCategory: 'A01 上壳体', failureCode: 'F02 外观失效', apLevel: 'L' }, { id: 'FM-A-A01-001-v01', username: 'u1' });
    const diffFamily = buildFmeaRecord({ ...base, part: '谐振腔', productCategory: 'D 消声与谐振', productSubCategory: 'D01 Helmholtz 谐振腔', failureCode: 'F03 结构失效', apLevel: 'H' }, { id: 'FM-D-D01-001-v01', username: 'u1' });
    const list = similarFmeaRecords(target, [target, sameFamilySamePart, sameFamilyDiffPart, diffFamily], 3);
    // 同产品族+同部件+同失效编码 应该排在最前
    expect(list[0].record.id).toBe('FM-A-A03-002-v01');
    // 验证 hits 列表内容
    expect(list[0].hits).toEqual(expect.arrayContaining(['同产品族', '同失效模式编码', '同产品小类', '同部件名称', '同失效模式主词']));
    // diffFamily 虽然失效编码相同，但产品族不同，分数应该低于同产品族的
    const sameFamilyScore = list.find((r) => r.record.id === 'FM-A-A01-001-v01')?.score ?? 0;
    const diffFamilyScore = list.find((r) => r.record.id === 'FM-D-D01-001-v01')?.score ?? 0;
    expect(sameFamilyScore).toBeGreaterThan(diffFamilyScore);
  });
});

describe('三维分类（产品 / 失效模式 / 原因）', () => {
  it('按部件名称归类到大类与小类', () => {
    expect(classifyProduct('空滤器上壳体')).toEqual({ major: 'A 空气滤清器总成', minor: 'A01 上壳体' });
    expect(classifyProduct('进气波纹管')).toEqual({ major: 'B 进气管道系统', minor: 'B05 波纹管' });
    expect(classifyProduct('谐振腔')).toEqual({ major: 'D 消声与谐振', minor: 'D01 Helmholtz 谐振腔' });
    expect(classifyProduct('滤芯')).toEqual({ major: 'E 滤芯与过滤介质', minor: 'E06 滤芯总成' });
    expect(classifyProduct('O 形圈')).toEqual({ major: 'F 密封、连接与固定', minor: 'F01 O 形圈' });
  });

  it('识别不到小类时退回大类，完全无法识别归入未分类', () => {
    expect(classifyProduct('空滤器总成')).toEqual({ major: 'A 空气滤清器总成', minor: '' });
    expect(classifyProduct('') ).toEqual({ major: 'U 未分类', minor: '' });
  });

  it('旧记录没有编码时按部件即时推导产品分类', () => {
    const rec = buildFmeaRecord(
      { ...emptyFmeaDraft(), part: '进气波纹管', failureMode: '开裂', action: '加厚' },
      { id: 'FM-2026-030', username: 'u1' },
    );
    expect(productMajorOf(rec)).toBe('B 进气管道系统');
    expect(productMinorOf(rec)).toBe('B05 波纹管');
  });

  it('失效模式编码优先匹配更具体的现象', () => {
    const base = emptyFmeaDraft();
    expect(deriveFailureCode({ ...base, failureMode: '卡扣根部开裂' })).toBe('F01 开裂/断裂');
    expect(deriveFailureCode({ ...base, failureMode: '振动疲劳开裂' })).toBe('F12 振动疲劳');
    expect(deriveFailureCode({ ...base, failureMode: '管路结冰堵塞' })).toBe('F15 结冰/冷凝/吸水');
    expect(deriveFailureCode({ ...base, failureCause: 'MAF 传感器信号漂移' })).toBe('F17 电气/传感器失效');
  });

  it('原因编码按设计/材料/工艺/制造细分', () => {
    const base = emptyFmeaDraft();
    expect(deriveCauseCode({ ...base, failureCause: '卡扣根部圆角不足' })).toBe('D03 卡扣/锁止设计不当');
    expect(deriveCauseCode({ ...base, failureCause: '材料牌号耐温等级不足' })).toBe('M03 耐温/耐油/耐水解不足');
    expect(deriveCauseCode({ ...base, failureCause: '注塑工艺导致熔接痕位于受力根部' })).toBe('P01 注塑温度/压力/保压/冷却');
    expect(deriveCauseCode({ ...base, failureCause: '模具磨损导致尺寸波动' })).toBe('Mf02 模具磨损/维修');
    expect(deriveCauseCode({ ...base, failureCause: '进气口布置不合理，易吸入雨水' })).toBe('D12 进气口布置不合理');
  });

  it('入库自动补齐产品分类、失效模式编码与原因编码', () => {
    const rec = buildFmeaRecord(
      {
        ...emptyFmeaDraft(),
        part: '空滤器上壳体',
        failureMode: '卡扣根部断裂',
        failureCause: '卡扣根部壁厚不足',
        action: '壁厚 1.5→2.0 mm',
      },
      { id: 'FM-2026-031', username: 'u1' },
    );
    expect(rec.productCategory).toBe('A 空气滤清器总成');
    expect(rec.productSubCategory).toBe('A01 上壳体');
    expect(rec.failureCode).toBe('F01 开裂/断裂');
    expect(rec.causeCode.startsWith('D')).toBe(true);
  });
});

describe('导入质量清单 analyzeImportedRecords', () => {
  type FmeaDraftLocal = ReturnType<typeof emptyFmeaDraft>;
  const row = (overrides: { draft: Record<string, unknown>; sourceSheet?: string; rowNumber?: number }) => {
    const base = emptyFmeaDraft();
    const merged = { ...base, ...overrides.draft } as FmeaDraftLocal;
    return {
      draft: merged,
      sourceSheet: overrides.sourceSheet || 'Sheet1',
      rowNumber: overrides.rowNumber ?? 1,
    };
  };

  it('完整数据 → 零问题 + 产品族分布', () => {
    const rows = [
      row({
        rowNumber: 2,
        sourceSheet: '空滤器',
        draft: {
          part: '滤芯总成',
          machine: 'CT110',
          failureMode: '高压下开裂',
          failureCause: '壁厚不足',
          failureEffect: '过滤效率下降',
          severity: '8',
          occurrence: '5',
          detection: '6',
          riskLevel: '高',
          action: '加厚 0.5mm',
          owner: '张三',
          recordDate: '2026-05-01',
          failureModeMaster: '开裂',
          failureCauseMaster: '壁厚不足',
          failureEffectMaster: '过滤性能下降',
        },
      }),
      row({
        rowNumber: 5,
        sourceSheet: '消声器',
        draft: {
          part: '消声器',
          machine: 'CT120',
          failureMode: '内部异响',
          failureCause: '焊接缺陷',
          failureEffect: 'NVH 抱怨',
          severity: '7',
          occurrence: '4',
          detection: '5',
          riskLevel: '中',
          action: '补焊',
          owner: '李四',
          recordDate: '2026-05-02',
          failureModeMaster: '异响',
          failureCauseMaster: '焊接缺陷',
          failureEffectMaster: '抱怨',
        },
      }),
    ];
    const a = analyzeImportedRecords(rows);
    expect(a.totalRows).toBe(2);
    expect(a.missingRatings).toBe(0);
    expect(a.unclassifiedFamily).toBe(0);
    expect(a.unclassifiedMinor).toBe(0);
    expect(a.missingAction).toBe(0);
    expect(a.issues).toEqual([]);
    // 产品族分布：滤芯总成归入 A，消声器归入 D
    const famMajors = a.familyBreakdown.map((fb) => fb.major);
    expect(famMajors).toContain('A 空气滤清器总成');
    expect(famMajors).toContain('D 消声与谐振');
  });

  it('缺 S/O/D + 产品族未匹配 + 缺措施 → 正确计数 + 明细', () => {
    const rows = [
      row({
        rowNumber: 12,
        sourceSheet: '杂项',
        draft: {
          part: '奇怪部件', // 无法匹配 → 归入 U
          failureMode: '有问题',
          failureCause: '不知道为什么',
          failureEffect: '会坏',
          action: '', // 缺建议措施
        },
      }),
    ];
    const a = analyzeImportedRecords(rows);
    expect(a.totalRows).toBe(1);
    expect(a.missingRatings).toBe(1);
    expect(a.unclassifiedFamily).toBe(1);
    expect(a.missingAction).toBe(1);
    expect(a.familyBreakdown.find((fb) => fb.major.startsWith('U'))?.count).toBe(1);
    // 明细
    expect(a.issues.length).toBe(1);
    expect(a.issues[0].rowNumber).toBe(12);
    expect(a.issues[0].sourceSheet).toBe('杂项');
    expect(a.issues[0].issues).toEqual(
      expect.arrayContaining([
        '产品族未匹配',
        '缺 S/O/D 评分',
        '缺建议措施',
      ]),
    );
  });

  it('超过 20 条问题行 → issues 截断到前 20', () => {
    const many: ReturnType<typeof row>[] = [];
    for (let i = 0; i < 30; i++) {
      many.push(row({
        rowNumber: i + 1,
        sourceSheet: '杂项',
        draft: { part: '奇怪', failureMode: `模式${i}` },
      }));
    }
    const a = analyzeImportedRecords(many);
    expect(a.totalRows).toBe(30);
    expect(a.issues.length).toBe(20); // 截断
  });
});

describe('一键补全 fillMissingStructured', () => {
  type LD = ReturnType<typeof emptyFmeaDraft>;
  const make = (overrides: Partial<LD>) => ({ ...emptyFmeaDraft(), ...overrides });

  it('有 AP H → 风险等级自动变"高"（AP 优先于 RPN）', () => {
    const draft = make({
      failureMode: '开裂',
      failureEffect: '影响功能',
      severity: '4', occurrence: '4', detection: '4',
      apLevel: 'H' as LD['apLevel'],
    });
    const patched = fillMissingStructured(draft);
    expect(patched.riskLevel).toBe('高');
    expect(patched.conclusion).toBeTruthy();
  });

  it('有 S/O/D 但没 AP → 自动算 AP 再推风险等级', () => {
    const draft = make({
      failureMode: '断裂',
      failureEffect: '安全风险',
      severity: '10', occurrence: '9', detection: '8',
    });
    const patched = fillMissingStructured(draft);
    expect(patched.apLevel).toBe('H');
    expect(patched.riskLevel).toBe('高');
  });

  it('无 S/O/D 但有 RPN → 降级用 RPN 推（RPN>=100 高）', () => {
    const draft = make({
      failureMode: '开裂',
      failureEffect: '影响外观',
      severity: '8', occurrence: '8', detection: '2',
    });
    const patched = fillMissingStructured(draft);
    expect(patched.riskLevel).toBe('高');
  });

  it('无 S/O/D 无 AP 但后果有"返修/抱怨" → 关键词推"中"', () => {
    const draft = make({
      failureMode: '异响',
      failureEffect: '用户抱怨返修',
    });
    const patched = fillMissingStructured(draft);
    expect(patched.riskLevel).toBe('中');
  });

  it('不覆写用户已填字段', () => {
    const draft = make({
      failureMode: '开裂',
      severity: '10', occurrence: '10', detection: '10',
      riskLevel: '低' as LD['riskLevel'],
      conclusion: '用户自己填的结论',
    });
    const patched = fillMissingStructured(draft);
    expect(patched.riskLevel).toBe('低');
    expect(patched.conclusion).toBe('用户自己填的结论');
  });

  it('全空条目 → 风险等级兜底"中"，其他字段填空', () => {
    const draft = make({});
    const patched = fillMissingStructured(draft);
    expect(patched.riskLevel).toBe('中');
    expect(patched.apLevel).toBe('');
    expect(patched.conclusion).toBe('');
    expect(patched.designGuide).toBe('');
  });
});

describe('标准词表归并 applyMasterVocabulary', () => {
  const draft = () => ({
    ...emptyFmeaDraft(),
    failureMode: '开裂',
    failureCause: '壁厚不足',
    failureEffect: '功能失效',
  });
  const makeRec = () => buildFmeaRecord(draft(), { id: 'FM-A-A03-001-v01', username: 'u1' });
  /** 模拟历史数据：原文有值但主词为空 */
  const legacyRec = () => {
    const base = makeRec();
    return {
      ...base,
      failureModeMaster: '' as typeof base.failureModeMaster,
      failureCauseMaster: '' as typeof base.failureCauseMaster,
      failureEffectMaster: '' as typeof base.failureEffectMaster,
    };
  };

  it('从原文归并出主词，且原文保持不变', () => {
    const rec = legacyRec();
    const { record, changedFields } = applyMasterVocabulary(rec);
    expect(changedFields).toContain('failureModeMaster');
    expect(record.failureModeMaster).toBe('破裂'); // 开裂 → 破裂
    expect(record.failureMode).toBe('开裂'); // 原文不被覆写
  });

  it('匹配不到标准词时保留原主词，不产生变更', () => {
    const baseRec = makeRec();
    const rec = {
      ...baseRec,
      failureMode: '一种完全无法识别的奇怪描述XYZ',
      failureModeMaster: '破裂' as typeof baseRec.failureModeMaster,
    };
    const { record, changedFields } = applyMasterVocabulary(rec);
    expect(changedFields).not.toContain('failureModeMaster');
    expect(record.failureModeMaster).toBe('破裂');
  });

  it('重复执行幂等：第二次不再产生变更', () => {
    const first = applyMasterVocabulary(legacyRec()).record;
    const second = applyMasterVocabulary(first);
    expect(second.changedFields).toHaveLength(0);
    expect(second.record.failureModeMaster).toBe(first.failureModeMaster);
  });
});

describe('状态机 FmeaStatus（8 态）', () => {
  it('draft 可以去 review 或 voided', () => {
    expect(allowedNextStatuses('draft').sort()).toEqual(['review', 'voided'].sort());
  });
  it('review 可以去 published / draft / voided', () => {
    expect(allowedNextStatuses('review').sort()).toEqual(['draft', 'published', 'voided'].sort());
  });
  it('published 可以去 applied / reviewDue / revised / voided / archived', () => {
    expect(allowedNextStatuses('published').sort()).toEqual(
      ['applied', 'archived', 'reviewDue', 'revised', 'voided'].sort(),
    );
  });
  it('applied 可以去 reviewDue / revised / voided / archived', () => {
    expect(allowedNextStatuses('applied').sort()).toEqual(
      ['archived', 'reviewDue', 'revised', 'voided'].sort(),
    );
  });
  it('reviewDue 可以去 review / revised / voided / archived', () => {
    expect(allowedNextStatuses('reviewDue').sort()).toEqual(
      ['archived', 'review', 'revised', 'voided'].sort(),
    );
  });
  it('revised 只能去 review / archived', () => {
    expect(allowedNextStatuses('revised').sort()).toEqual(['archived', 'review'].sort());
  });
  it('voided 是终态，不可再流转', () => {
    expect(allowedNextStatuses('voided')).toEqual([]);
  });
  it('archived 只能去 review（重新发起评审）', () => {
    expect(allowedNextStatuses('archived')).toEqual(['review']);
  });

  it('tryTransitStatus 成功返回 ok:true + entry', () => {
    const r = tryTransitStatus('draft', 'review', '张三', '准备评审');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.newStatus).toBe('review');
      expect(r.entry.from).toBe('draft');
      expect(r.entry.to).toBe('review');
      expect(r.entry.by).toBe('张三');
      expect(r.entry.note).toBe('准备评审');
      expect(r.entry.at).toMatch(/\d{4}-\d{2}-\d{2}T/); // ISO 时间格式
    }
  });

  it('tryTransitStatus 不允许的跳转返回 ok:false + reason', () => {
    const r = tryTransitStatus('draft', 'published', '张三');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('不允许');
  });

  it('tryTransitStatus 同状态返回失败', () => {
    const r = tryTransitStatus('draft', 'draft', '张三');
    expect(r.ok).toBe(false);
  });

  it('buildFmeaRecord 默认 status = draft，statusHistory 为空', () => {
    const rec = buildFmeaRecord({ ...emptyFmeaDraft(), failureMode: 'X', action: 'Y' }, {
      id: 'FM-TEST-001',
      username: 'u1',
    });
    expect(rec.status).toBe('draft');
    expect(rec.statusHistory).toEqual([]);
  });

  it('状态转换后追加历史记录，时间倒序查看最新操作', () => {
    const rec = buildFmeaRecord({ ...emptyFmeaDraft(), failureMode: 'X', action: 'Y' }, {
      id: 'FM-TEST-002',
      username: 'u1',
    });
    const step1 = tryTransitStatus('draft', 'review', '张三', '提交评审');
    expect(step1.ok).toBe(true);
    let updated: typeof rec = {
      ...rec,
      status: (step1.ok ? step1.newStatus : rec.status),
      statusHistory: [...rec.statusHistory, ...(step1.ok ? [step1.entry] : [])],
    };
    const step2 = tryTransitStatus('review', 'published', '李质量', '评审通过');
    expect(step2.ok).toBe(true);
    updated = {
      ...updated,
      status: (step2.ok ? step2.newStatus : updated.status),
      statusHistory: [...updated.statusHistory, ...(step2.ok ? [step2.entry] : [])],
    };
    expect(updated.status).toBe('published');
    expect(updated.statusHistory).toHaveLength(2);
    expect(updated.statusHistory[0].to).toBe('review');
    expect(updated.statusHistory[1].to).toBe('published');
    expect(updated.statusHistory[1].note).toBe('评审通过');
  });
});

describe('v1 旧记录兼容（ctr-fmea-v1 → v2）', () => {
  const v1 = {
    schema: 'ctr-fmea-v1',
    id: 'FM-2026-001',
    machine: '车型A',
    part: '壳体',
    failureMode: '开裂',
    action: '加厚',
    severity: '8',
    occurrence: '5',
    detection: '3',
    status: 'archived',
  };

  it('读取 v1 记录：新字段按默认值补齐，不报错', () => {
    const rec = parseFmeaRecord(JSON.stringify(v1));
    expect(rec).not.toBeNull();
    expect(rec?.schema).toBe(FMEA_SCHEMA);
    expect(rec?.layer).toBe('案例层');
    expect(rec?.entryType).toBe('案例');
    expect(rec?.methodVersion).toBe('企业旧版');
    expect(rec?.confidentiality).toBe('内部');
    expect(rec?.scope).toBe('');
    expect(rec?.reviewDueAt).toBe('');
    expect(rec?.actionStatus).toBe('');
    expect(rec?.failureMode).toBe('开裂');
  });

  it('旧 archived 状态保留为 archived', () => {
    expect(parseFmeaRecord(JSON.stringify(v1))?.status).toBe('archived');
  });

  it('未知 schema 仍然返回 null', () => {
    expect(parseFmeaRecord(JSON.stringify({ schema: 'other-v9', id: 'FM-2026-002' }))).toBeNull();
  });
});

describe('发布前校验 validateBeforePublish', () => {
  const complete = () => ({
    ...emptyFmeaDraft(),
    failureMode: '卡扣根部断裂',
    action: '根部壁厚 1.5→2.0 mm',
    owner: '张三',
    scope: '乘用车进气系统全系',
    severity: '8',
    occurrence: '5',
    detection: '3',
    actionPlanDate: '2026-06-30',
    title: '卡扣根部断裂 DFMEA',
    preventionControl: '根部圆角 ≥0.5 mm',
    detectionControl: '首件剖切检查',
    rationale: 'S=8 主要功能丧失',
  });

  it('要素齐全 → 无错误；审核/批准缺失只给警告', () => {
    const r = validateBeforePublish(complete());
    expect(r.errors).toEqual([]);
    expect(r.warnings.join('；')).toContain('审核人');
    expect(r.warnings.join('；')).toContain('批准人');
  });

  it('审核/批准已填 → 无警告', () => {
    const r = validateBeforePublish({ ...complete(), reviewedBy: '李四', approvedBy: '王五' });
    expect(r.warnings).toEqual([]);
  });

  it('缺适用范围 / 措施 / 责任人 / 计划完成日期 → 逐项报错', () => {
    const r = validateBeforePublish({
      ...complete(),
      scope: '',
      action: '',
      owner: '',
      actionPlanDate: '',
    });
    const msg = r.errors.join('；');
    expect(msg).toContain('适用范围');
    expect(msg).toContain('措施内容');
    expect(msg).toContain('措施责任人');
    expect(msg).toContain('计划完成日期');
  });

  it('S/O/D 缺失或超出 1–10 → 报错；非整数同样报错', () => {
    expect(validateBeforePublish({ ...complete(), severity: '' }).errors.join('；')).toContain('严重度 S');
    expect(validateBeforePublish({ ...complete(), occurrence: '11' }).errors.join('；')).toContain('发生度 O');
    expect(validateBeforePublish({ ...complete(), detection: '5.5' }).errors.join('；')).toContain('探测度 D');
  });

  it('计划完成日期格式不对 → 报错', () => {
    expect(validateBeforePublish({ ...complete(), actionPlanDate: '2026/06/30' }).errors.join('；')).toContain(
      '计划完成日期',
    );
  });

  it('标题 / 预防与探测控制 / 评分依据缺失 → 只提示，不阻断', () => {
    const r = validateBeforePublish({
      ...complete(),
      title: '',
      preventionControl: '',
      detectionControl: '',
      rationale: '',
      reviewedBy: '李四',
      approvedBy: '王五',
    });
    expect(r.errors).toEqual([]);
    const msg = r.warnings.join('；');
    expect(msg).toContain('条目名称');
    expect(msg).toContain('预防控制');
    expect(msg).toContain('评分依据');
    // 已填其中一项控制时不再提示控制缺失
    const partial = validateBeforePublish({
      ...complete(),
      preventionControl: '根部圆角 ≥0.5 mm',
      detectionControl: '',
    });
    expect(partial.warnings.join('；')).not.toContain('预防控制');
    // 未填 S/O/D 时不提示评分依据
    const noSod = validateBeforePublish({
      ...complete(),
      severity: '',
      occurrence: '',
      detection: '',
      rationale: '',
    });
    expect(noSod.warnings.join('；')).not.toContain('评分依据');
  });
});

describe('复审到期 isReviewDue / 措施逾期 isActionOverdue', () => {
  const base = { ...emptyFmeaDraft(), status: 'published' as const };

  it('复审日期已过或当天 → 到期；未来或空 → 未到期', () => {
    expect(isReviewDue({ ...base, reviewDueAt: '2026-12-22' }, '2026-12-23')).toBe(true);
    expect(isReviewDue({ ...base, reviewDueAt: '2026-12-23' }, '2026-12-23')).toBe(true);
    expect(isReviewDue({ ...base, reviewDueAt: '2026-12-24' }, '2026-12-23')).toBe(false);
    expect(isReviewDue({ ...base, reviewDueAt: '' }, '2026-12-23')).toBe(false);
    expect(isReviewDue({ ...base, reviewDueAt: '2026-12-01' }, '')).toBe(false);
  });

  it('作废 / 归档不计复审到期', () => {
    expect(isReviewDue({ ...base, reviewDueAt: '2026-01-01', status: 'voided' }, '2026-12-23')).toBe(false);
    expect(isReviewDue({ ...base, reviewDueAt: '2026-01-01', status: 'archived' }, '2026-12-23')).toBe(false);
  });

  it('措施计划日期已过且未完成/未关闭 → 逾期', () => {
    expect(isActionOverdue({ actionPlanDate: '2026-12-22', actionStatus: '进行中' }, '2026-12-23')).toBe(true);
    expect(isActionOverdue({ actionPlanDate: '2026-12-22', actionStatus: '' }, '2026-12-23')).toBe(true);
    expect(isActionOverdue({ actionPlanDate: '2026-12-23', actionStatus: '进行中' }, '2026-12-23')).toBe(false);
    expect(isActionOverdue({ actionPlanDate: '2026-12-01', actionStatus: '已完成' }, '2026-12-23')).toBe(false);
    expect(isActionOverdue({ actionPlanDate: '2026-12-01', actionStatus: '已关闭' }, '2026-12-23')).toBe(false);
    expect(isActionOverdue({ actionPlanDate: '', actionStatus: '' }, '2026-12-23')).toBe(false);
  });
});

describe('复审日期推算 suggestReviewDueAt（复审矩阵）', () => {
  it('AP 覆盖周期：H 每季度 / M 年度 / L 两年，与层级基础周期取较小值', () => {
    // 未指定层级 → 兜底 12 个月，再与 AP 覆盖周期取较小值
    expect(suggestReviewDueAt('H', '2026-01-15')).toBe('2026-04-15');
    expect(suggestReviewDueAt('M', '2026-01-15')).toBe('2027-01-15');
    expect(suggestReviewDueAt('L', '2026-01-15')).toBe('2027-01-15');
  });

  it('层级基础周期：项目层 6 个月，其余 12 个月', () => {
    expect(suggestReviewDueAt('L', '项目层', '2026-01-15')).toBe('2026-07-15');
    expect(suggestReviewDueAt('L', '案例层', '2026-01-15')).toBe('2027-01-15');
    expect(suggestReviewDueAt('M', '家族层', '2026-01-15')).toBe('2027-01-15');
    // 基础层每年至少 1 次，H 级仍按季度
    expect(suggestReviewDueAt('H', '基础层', '2026-01-15')).toBe('2026-04-15');
  });

  it('按自然月加，月末对齐', () => {
    expect(suggestReviewDueAt('H', '2026-01-31')).toBe('2026-04-30');
    expect(suggestReviewDueAt('M', '2024-02-29')).toBe('2025-02-28');
  });

  it('AP 为空按层级基础周期；日期识别不了返回空串', () => {
    expect(suggestReviewDueAt('', '2026-01-15')).toBe('2027-01-15');
    expect(suggestReviewDueAt('', '项目层', '2026-01-15')).toBe('2026-07-15');
    expect(suggestReviewDueAt('H', '')).toBe('');
    expect(suggestReviewDueAt('H', '2026年1月')).toBe('');
  });
});

describe('复审到期提醒 fmeaReviewAlerts / isReviewSoon', () => {
  const TODAY = '2026-12-23';
  const make = (id: string, reviewDueAt: string, overrides: Partial<FmeaRecord> = {}) =>
    ({
      ...buildFmeaRecord(
        { ...emptyFmeaDraft(), failureMode: '卡扣根部断裂', action: '根部加厚', reviewDueAt },
        { id, username: 'u1' },
      ),
      ...overrides,
    }) as FmeaRecord;
  const records = [
    make('FM-001', '2026-11-01'),
    make('FM-002', '2026-12-23'),
    make('FM-003', '2027-01-10'),
    make('FM-004', '2027-03-01'),
    make('FM-005', '2026-10-01', { status: 'voided' }),
    make('FM-006', ''),
  ];

  it('已到期与 30 天内到期分开计数，作废 / 空日期不计', () => {
    const alerts = fmeaReviewAlerts(records, TODAY, 30);
    expect(alerts.due.map((x) => x.id)).toEqual(['FM-001', 'FM-002']);
    expect(alerts.soon.map((x) => x.id)).toEqual(['FM-003']);
    expect(alerts.total).toBe(3);
    // 逾期天数：2026-11-01 距 2026-12-23 已过 52 天
    expect(alerts.due[0].daysLeft).toBe(-52);
    expect(alerts.due[0].overdue).toBe(true);
  });

  it('isReviewSoon 只覆盖窗口内未到期条目', () => {
    expect(isReviewSoon(records[2], TODAY, 30)).toBe(true);
    expect(isReviewSoon(records[0], TODAY, 30)).toBe(false); // 已到期
    expect(isReviewSoon(records[3], TODAY, 30)).toBe(false); // 超出窗口
    expect(isReviewSoon({ ...records[2], status: 'archived' }, TODAY, 30)).toBe(false);
  });
});

describe('失效链归组 groupFmeaChains', () => {
  const make = (id: string, groupId: string, chainNo: string) =>
    buildFmeaRecord(
      { ...emptyFmeaDraft(), failureMode: `失效 ${id}`, action: '措施', groupId, chainNo },
      { id, username: 'u1' },
    ) as FmeaRecord;

  it('同组键按链号排序，输出链号 / 组内链数 / 同组其它编号', () => {
    const list = [make('FM-002', 'FMEA-FAM-0001', '2'), make('FM-001', 'FMEA-FAM-0001', '1'), make('FM-003', '', '')];
    const { groups, index } = groupFmeaChains(list);
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((r) => r.id)).toEqual(['FM-001', 'FM-002']);
    expect(index['FM-002']).toEqual({
      groupId: 'FMEA-FAM-0001',
      chainNo: 2,
      size: 2,
      otherIds: ['FM-001'],
    });
    // 未归组的条目不进索引，界面不显示「链 x/y」
    expect(index['FM-003']).toBeUndefined();
  });

  it('链号缺失时按组内顺序补 1..n', () => {
    const list = [make('FM-010', 'GRP', ''), make('FM-011', 'GRP', '')];
    const { index } = groupFmeaChains(list);
    expect(index['FM-010'].chainNo).toBe(1);
    expect(index['FM-011'].chainNo).toBe(2);
    expect(index['FM-010'].size).toBe(2);
  });
});

describe('CSV 导出新增列（追加在原有列之后）', () => {
  const rec = buildFmeaRecord(
    {
      ...emptyFmeaDraft(),
      failureMode: '卡扣根部断裂',
      action: '根部加厚',
      owner: '张三',
      layer: '项目层',
      entryType: 'DFMEA',
      methodVersion: 'AIAG&VDA 第五版',
      confidentiality: '秘密',
      scope: '进气系统全系',
      family: '空滤器族',
      linkedProject: 'CT110',
      stage: '设计',
      preparedBy: '张三',
      reviewedBy: '李四',
      approvedBy: '王五',
      approvedAt: '2026-03-01',
      reviewDueAt: '2027-03-01',
      sourceRef: '项目 CT110',
      actionNo: 'A-01',
      actionCategory: '预防',
      actionPlanDate: '2026-06-30',
      actionStatus: '进行中',
      actionVerifyMethod: 'CAE 分析',
      actionVerifyResult: 'AP 降至 L',
      version: 'V1.2',
      supersededBy: 'FM-CAS-CASE-A-0002',
      title: '卡扣根部断裂 DFMEA',
      legacyCode: 'FM-2026-001',
      sourceCode: 'FMEA-CASE-2026-0001',
      preventionControl: '根部圆角 ≥0.5 mm',
      detectionControl: '首件剖切检查',
      rationale: 'S=8 主要功能丧失',
      reviewCycleDays: '365',
      lastReviewAt: '2026-03-01',
      chainNo: '2',
      groupId: 'FMEA-FAM-INTAKE-0001',
    },
    { id: 'FM-A-A03-001-v01', username: 'u1' },
  );

  it('单卡 CSV：原有列序不变，新列追加在尾部', () => {
    const lines = fmeaRecordToCsv(rec).replace(/^\uFEFF/, '').split('\r\n');
    const header = lines[0].split(',');
    expect(header.slice(0, 3)).toEqual(['编号', '系统/子系统', '机种名称']);
    // 失效链归组两列追加在最后，其前依次为源编码 / 导入映射补齐列 / 复用 / 审计 / 变更 / 版本号等既有列
    expect(header[header.length - 1]).toBe('附件清单');
    expect(header[header.length - 2]).toBe('失效链归组键');
    expect(header[header.length - 3]).toBe('失效链号');
    expect(header[header.length - 4]).toBe('源编码');
    expect(header[header.length - 5]).toBe('上次复审日期');
    expect(header[header.length - 6]).toBe('复审周期（天）');
    expect(header[header.length - 7]).toBe('评分依据');
    expect(header[header.length - 8]).toBe('探测控制');
    expect(header[header.length - 9]).toBe('预防控制');
    expect(header[header.length - 10]).toBe('历史编码');
    expect(header[header.length - 11]).toBe('条目名称/标题');
    expect(header[header.length - 12]).toBe('被复用次数');
    expect(header[header.length - 13]).toBe('复用来源数');
    expect(header[header.length - 14]).toBe('审计条数');
    expect(header[header.length - 15]).toBe('待批变更数');
    expect(header[header.length - 16]).toBe('变更次数');
    expect(header[header.length - 17]).toBe('替代条目');
    expect(header[header.length - 18]).toBe('版本号');
    expect(header).toContain('层级');
    expect(header).toContain('密级');
    expect(header).toContain('措施类别（预防/探测）');
    expect(lines[1]).toContain('"项目层"');
    expect(lines[1]).toContain('"DFMEA"');
    expect(lines[1]).toContain('"秘密"');
    expect(lines[1]).toContain('"2026-06-30"');
    expect(lines[1]).toContain('"AP 降至 L"');
    expect(lines[1]).toContain('"V1.2"');
    expect(lines[1]).toContain('"FM-CAS-CASE-A-0002"');
    // 导入映射补齐列的取值落在末尾 7 列
    expect(lines[1]).toContain('"卡扣根部断裂 DFMEA"');
    expect(lines[1]).toContain('"FM-2026-001"');
    expect(lines[1]).toContain('"根部圆角 ≥0.5 mm"');
    expect(lines[1]).toContain('"首件剖切检查"');
    expect(lines[1]).toContain('"S=8 主要功能丧失"');
    expect(lines[1]).toContain('"365"');
    expect(lines[1]).toContain('"2026-03-01"');
    expect(lines[1]).toContain('"FMEA-CASE-2026-0001"');
    // 失效链归组与附件清单落在末尾三列
    const cells = lines[1].split(',');
    expect(cells[cells.length - 3]).toBe('"2"');
    expect(cells[cells.length - 2]).toBe('"FMEA-FAM-INTAKE-0001"');
    expect(cells[cells.length - 1]).toBe('""');
  });

  it('七步法双表头 CSV：中文表头含新列，数据行含新字段值', () => {
    const lines = worksheetToCsv(buildWorksheet([rec])).split('\r\n');
    expect(lines[0].split(',')).toContain('层级');
    expect(lines[0].split(',')).toContain('密级');
    expect(lines[0].split(',')).toContain('版本号');
    expect(lines[0].split(',')).toContain('替代条目');
    expect(lines[0].split(',')).toContain('预防控制');
    expect(lines[0].split(',')).toContain('探测控制');
    expect(lines[0].split(',')).toContain('评分依据');
    expect(lines[0].split(',')[lines[0].split(',').length - 1]).toBe('源编码');
    expect(lines[1].split(',')).toContain('entryType');
    expect(lines[1].split(',')).toContain('actionVerifyResult');
    expect(lines[1].split(',')).toContain('supersededBy');
    expect(lines[1].split(',')).toContain('preventionControl');
    expect(lines[1].split(',')).toContain('reviewCycleDays');
    expect(lines[1].split(',')[lines[1].split(',').length - 1]).toBe('sourceCode');
    expect(lines[2]).toContain('项目层');
    expect(lines[2]).toContain('AIAG&VDA 第五版');
    expect(lines[2]).toContain('V1.2');
  });
});

describe('新字段表头别名识别', () => {
  const NEW_HEADER = [
    '机种名称',
    '部件名称',
    '潜在的失效模式',
    '建议的措施',
    '层级',
    '条目类型',
    '方法版本',
    '密级',
    '适用范围',
    '产品族',
    '关联项目',
    '阶段',
    '编制',
    '审核',
    '批准',
    '批准日期',
    '复审日期',
    '来源',
    '附件',
    '措施编号',
    '措施类型（预防、探测）',
    '计划完成',
    '实际完成',
    '关闭日期',
    '措施状态',
    '验证方法',
    '验证结果',
  ];
  const NEW_ROW = [
    '车型A',
    '空滤器壳体',
    '卡扣根部断裂',
    '根部加厚',
    '项目层',
    'DFMEA',
    'AIAG&VDA 第五版',
    '秘密',
    '进气系统全系',
    '空滤器族',
    'CT110',
    '设计',
    '张三',
    '李四',
    '王五',
    '2026-03-01',
    '2027-03-01',
    '项目 CT110',
    '\\\\share\\a.pdf',
    'A-01',
    '预防',
    '2026-06-30',
    '2026-06-20',
    '2026-06-25',
    '已完成',
    'CAE + 台架',
    'AP 降至 L',
  ];

  it('识别层级/条目类型/方法版本/密级/七步法要素/措施闭环列', () => {
    const res = parseFmeaRows([NEW_HEADER, NEW_ROW]);
    expect(res.rows).toHaveLength(1);
    const d = res.rows[0].draft;
    expect(d.layer).toBe('项目层');
    expect(d.entryType).toBe('DFMEA');
    expect(d.methodVersion).toBe('AIAG&VDA 第五版');
    expect(d.confidentiality).toBe('秘密');
    expect(d.scope).toBe('进气系统全系');
    expect(d.family).toBe('空滤器族');
    expect(d.linkedProject).toBe('CT110');
    expect(d.stage).toBe('设计');
    expect(d.preparedBy).toBe('张三');
    expect(d.reviewedBy).toBe('李四');
    expect(d.approvedBy).toBe('王五');
    expect(d.approvedAt).toBe('2026-03-01');
    expect(d.reviewDueAt).toBe('2027-03-01');
    expect(d.sourceRef).toBe('项目 CT110');
    expect(d.actionNo).toBe('A-01');
    expect(d.actionCategory).toBe('预防');
    expect(d.actionPlanDate).toBe('2026-06-30');
    expect(d.actionDoneDate).toBe('2026-06-20');
    expect(d.actionCloseDate).toBe('2026-06-25');
    expect(d.actionStatus).toBe('已完成');
    expect(d.actionVerifyMethod).toBe('CAE + 台架');
    expect(d.actionVerifyResult).toBe('AP 降至 L');
  });

  it('原表没有新列时按默认值补齐，重复判定不报错', () => {
    const res = parseFmeaRows([HEADER, row(), row()], '2026年');
    expect(res.rows).toHaveLength(1);
    expect(res.warnings.some((w) => w.includes('重复'))).toBe(true);
    const d = res.rows[0].draft;
    expect(d.layer).toBe('案例层');
    expect(d.entryType).toBe('案例');
    expect(d.methodVersion).toBe('企业旧版');
    expect(d.confidentiality).toBe('内部');
    expect(d.actionStatus).toBe('');
  });

  it('非法受控值退回默认值', () => {
    const res = parseFmeaRows([
      ['潜在的失效模式', '建议的措施', '层级', '条目类型', '密级', '措施状态'],
      ['开裂', '加厚', '第9层', 'XYZ', '绝密', '待定'],
    ]);
    const d = res.rows[0].draft;
    expect(d.layer).toBe('案例层');
    expect(d.entryType).toBe('案例');
    expect(d.confidentiality).toBe('内部');
    expect(d.actionStatus).toBe('');
  });
});

describe('编号 V3（层 + 类型 + 族 + 四位序号）', () => {
  it('formatFmeaIdV3 按规则生成，parseFmeaId 可解析', () => {
    expect(formatFmeaIdV3('案例层', '案例', 'A', 1)).toBe('FM-CAS-CASE-A-0001');
    expect(formatFmeaIdV3('基础层', '模板', 'GEN', 12)).toBe('FM-BAS-TPL-GEN-0012');
    expect(formatFmeaIdV3('项目层', 'FMEA-MSR', 'C', 7)).toBe('FM-PRJ-MSR-C-0007');

    const p = parseFmeaId('FM-CAS-CASE-A-0001');
    expect(p.isV3).toBe(true);
    expect(p.isV2).toBe(false);
    expect(p.layerCode).toBe('CAS');
    expect(p.typeCode).toBe('CASE');
    expect(p.family).toBe('A');
    expect(p.seq).toBe(1);
    expect(familyOfId('FM-CAS-CASE-A-0001')).toBe('A');
    expect(partOfId('FM-CAS-CASE-A-0001')).toBe('U'); // V3 不含部件代码
    expect(seqOfId('FM-CAS-CASE-A-0001')).toBe(1);
  });

  it('序号按「层 + 类型 + 族」分组递增，作废文件占位不复用', () => {
    const used = [
      'FM-CAS-CASE-A-0001.parquet',
      'FM-CAS-CASE-A-0002.parquet', // 已作废但文件仍在库里 → 序号不复用
      'FM-CAS-CASE-B-0001.parquet',
      'FM-BAS-TPL-A-0009.parquet',
      'FM-A-A03-001-v01.parquet', // 旧编号不参与 V3 计数
    ];
    expect(nextFmeaIdV3(used, '案例层', '案例', 'A')).toBe('FM-CAS-CASE-A-0003');
    expect(nextFmeaIdV3(used, '案例层', '案例', 'B')).toBe('FM-CAS-CASE-B-0002');
    expect(nextFmeaIdV3(used, '基础层', '模板', 'A')).toBe('FM-BAS-TPL-A-0010');
    expect(nextFmeaIdV3(used, '项目层', 'DFMEA', 'C')).toBe('FM-PRJ-DFMEA-C-0001');
    expect(nextFmeaIdV3([], '案例层', '案例', 'A')).toBe('FM-CAS-CASE-A-0001');
  });

  it('V1 / V2 解析回归：结果不变且不标记为 V3', () => {
    const v2 = parseFmeaId('FM-A-A03-001-v01');
    expect(v2.isV2).toBe(true);
    expect(v2.isV3).toBeUndefined();
    expect(v2.part).toBe('A03');
    expect(v2.version).toBe(1);
    expect(familyOfId('FM-A-A03-001-v01')).toBe('A');
    expect(partOfId('FM-A-A03-001-v01')).toBe('A03');

    const v1 = parseFmeaId('FM-2026-015');
    expect(v1.isV2).toBe(false);
    expect(v1.isV3).toBeUndefined();
    expect(v1.year).toBe(2026);
    expect(familyOfId('FM-2026-015')).toBe('U');
    expect(partOfId('FM-2026-015')).toBe('U');
  });

  it('parseFmeaFileName 支持 V3，同时兼容 V1 / V2', () => {
    expect(parseFmeaFileName('FM-CAS-CASE-A-0001.parquet')).toBe('FM-CAS-CASE-A-0001');
    expect(parseFmeaFileName('fm-bas-tpl-gen-0012.parquet')).toBe('FM-BAS-TPL-GEN-0012');
    expect(parseFmeaFileName('FM-A-A03-001-v01.parquet')).toBe('FM-A-A03-001-V01');
    expect(parseFmeaFileName('FM-2026-015.parquet')).toBe('FM-2026-015');
  });

  it('族码取产品大类首字母 A~J，取不到用 GEN', () => {
    expect(familyCodeOfDraft({ productCategory: 'A 空气滤清器总成' })).toBe('A');
    expect(familyCodeOfDraft({ productCategory: 'j 热管理与油滤（扩展）' })).toBe('J');
    expect(familyCodeOfDraft({ productCategory: '' })).toBe('GEN');
    expect(familyCodeOfDraft({ productCategory: 'U 未分类' })).toBe('GEN');
  });

  it('层码 / 类型码双向映射', () => {
    expect(FMEA_LAYER_CODES['基础层']).toBe('BAS');
    expect(FMEA_LAYER_CODES['案例层']).toBe('CAS');
    expect(FMEA_LAYER_BY_CODE.CAS).toBe('案例层');
    expect(FMEA_LAYER_BY_CODE.PRJ).toBe('项目层');
    expect(FMEA_TYPE_CODES['FMEA-MSR']).toBe('MSR');
    expect(FMEA_TYPE_CODES['案例']).toBe('CASE');
    expect(FMEA_TYPE_BY_CODE.MSR).toBe('FMEA-MSR');
    expect(FMEA_TYPE_BY_CODE.STD).toBe('标准');
  });
});

describe('独立版本号 Vx.y（P1）', () => {
  const publishable = () => ({
    ...emptyFmeaDraft(),
    scope: '乘用车进气系统全系',
    failureMode: '卡扣根部断裂',
    action: '根部壁厚 1.5→2.0 mm',
    owner: '张三',
    severity: '8',
    occurrence: '5',
    detection: '3',
    actionPlanDate: '2026-06-30',
  });

  it('解析 / 格式化 / 合法性', () => {
    expect(parseFmeaVersion('V1.0')).toEqual({ major: 1, minor: 0 });
    expect(parseFmeaVersion('v0.1')).toEqual({ major: 0, minor: 1 });
    expect(parseFmeaVersion('1.0')).toBeNull();
    expect(parseFmeaVersion('V1')).toBeNull();
    expect(formatFmeaVersion(2, 3)).toBe('V2.3');
    expect(isValidFmeaVersion('V0.1')).toBe(true);
    expect(isValidFmeaVersion('1.0')).toBe(false);
    expect(normalizeFmeaVersion('v1.2')).toBe('V1.2');
    expect(normalizeFmeaVersion('1.2')).toBe('V1.2');
    expect(normalizeFmeaVersion('abc')).toBe('');
  });

  it('升版：次版本 +1，major 进位到 x.0', () => {
    expect(bumpFmeaVersion('V1.0')).toBe('V1.1');
    expect(bumpFmeaVersion('V0.1')).toBe('V0.2');
    expect(bumpFmeaVersion('V1.4', 'major')).toBe('V2.0');
  });

  it('发布：空或 V0.x 自动升 V1.0，V1.0 及以上保持不变', () => {
    expect(promoteFmeaVersion('')).toBe('V1.0');
    expect(promoteFmeaVersion('V0.1')).toBe('V1.0');
    expect(promoteFmeaVersion('V1.0')).toBe('V1.0');
    expect(promoteFmeaVersion('V2.3')).toBe('V2.3');
  });

  it('发布前校验：V0.x / 空不阻断，格式非法才报错', () => {
    expect(validateBeforePublish({ ...publishable(), version: 'V0.1' }).errors).toEqual([]);
    expect(validateBeforePublish({ ...publishable(), version: '' }).errors).toEqual([]);
    expect(validateBeforePublish({ ...publishable(), version: 'V1' }).errors.join('；')).toContain('版本号');
  });

  it('保存校验：非法版本号拦截并提示', () => {
    const v = validateFmeaDraft({ ...publishable(), version: 'V1' });
    expect(v.errors.map((i) => i.field)).toContain('version');
    expect(v.errors.find((i) => i.field === 'version')?.message).toContain('V1');
    // 默认草稿版本合法
    expect(validateFmeaDraft(publishable()).errors.map((i) => i.field)).not.toContain('version');
  });

  it('旧记录（无 version）按 revision 推导：revision=1 → V1.0、revision=3 → V1.2', () => {
    expect(deriveFmeaVersionFromRevision(1)).toBe('V1.0');
    expect(deriveFmeaVersionFromRevision(3)).toBe('V1.2');
    const legacy = parseFmeaRecord(
      JSON.stringify({
        schema: 'ctr-fmea-v1',
        id: 'FM-2026-001',
        failureMode: '开裂',
        action: '加厚',
        revision: 3,
      }),
    );
    expect(legacy?.version).toBe('V1.2');
    expect(legacy?.supersededBy).toBe('');
    expect(legacy?.id).toBe('FM-2026-001'); // 旧编号不改名
  });

  it('新建记录默认版本 V0.1，引用留痕可带版本', () => {
    const rec = buildFmeaRecord({ ...publishable(), version: '' }, { id: 'FM-CAS-CASE-A-0001', username: 'u1' });
    expect(rec.version).toBe('V0.1');
    const cited = {
      ...rec,
      citations: [
        {
          projectId: 'p1',
          projectName: '客户A 空滤器',
          username: 'u1',
          displayName: '张三',
          at: '2026-05-01T02:00:00.000Z',
          version: 'V1.0',
        },
      ],
    };
    expect(parseFmeaRecord(serializeFmeaRecord(cited))?.citations[0].version).toBe('V1.0');
  });
});
