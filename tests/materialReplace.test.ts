import { describe, expect, it } from 'vitest';
import {
  applyReplacement,
  defaultReplaceChecks,
  matchReplaceable,
} from '../src/material/replace';
import { emptyDraft, MATERIAL_SCHEMA, type MaterialRecord } from '../src/report/material';

function makeRecord(patch: Partial<MaterialRecord> = {}): MaterialRecord {
  return {
    schema: MATERIAL_SCHEMA,
    type: 'conventional',
    name: '',
    grade: 'PA66-GF30',
    series: '工程塑料',
    supplier: '巴斯夫',
    state: 'wet',
    temperature: 23,
    density: 1360,
    arealDensity: null,
    thickness: null,
    poisson: 0.35,
    elasticModulus: 9800,
    direction: null,
    hardness: null,
    tensileStrength: 180,
    yieldStrength: null,
    damageOnsetStrain: null,
    plasticFractureStrain: null,
    failureStrain: null,
    specificHeat: null,
    thermalConductivity: null,
    expansionCoefficient: null,
    engineeringStressStrainCurve: {
      sourceName: 'candidate.xlsx',
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 50 },
        { x: 2, y: 100 },
      ],
    },
    stressStrainCurve: null,
    plasticStressStrainCurve: null,
    fatigueCurve: null,
    absorptionCurve: null,
    fluidPoints: null,
    porousProps: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'tester',
    createdByDisplay: 'tester',
    updatedBy: 'tester',
    revision: 1,
    ...patch,
  };
}

describe('材料参数替换：检索匹配', () => {
  const query = { grade: 'PA66-GF30', series: '工程塑料', supplier: '巴斯夫', temperature: '23' };

  it('前四项完全一致才匹配', () => {
    expect(matchReplaceable(makeRecord(), query)).toBe(true);
    expect(matchReplaceable(makeRecord({ grade: 'PA66' }), query)).toBe(false);
    expect(matchReplaceable(makeRecord({ series: '其它' }), query)).toBe(false);
    expect(matchReplaceable(makeRecord({ supplier: '杜邦' }), query)).toBe(false);
    expect(matchReplaceable(makeRecord({ temperature: 80 }), query)).toBe(false);
    expect(matchReplaceable(makeRecord({ temperature: null }), query)).toBe(false);
  });

  it('供应商为空时按空串精确匹配', () => {
    const record = makeRecord({ supplier: '' });
    expect(matchReplaceable(record, { ...query, supplier: '' })).toBe(true);
    expect(matchReplaceable(record, query)).toBe(false);
  });

  it('温度非法或非工程塑料不匹配', () => {
    expect(matchReplaceable(makeRecord(), { ...query, temperature: 'abc' })).toBe(false);
    expect(matchReplaceable(makeRecord({ type: 'hyperelastic' }), query)).toBe(false);
  });
});

describe('材料参数替换：数值与曲线', () => {
  it('候选有值则替换，为空则维持不变，未勾选不替换', () => {
    const draft = emptyDraft('conventional');
    draft.elasticModulus = '2750';
    draft.yieldStrength = '20.5';
    draft.density = '1200';

    const source = makeRecord({ elasticModulus: 9800, yieldStrength: null, density: 1360 });
    const checks = { elasticModulus: true, yieldStrength: true, density: false };
    const next = applyReplacement(draft, source, checks);

    expect(next.elasticModulus).toBe('9800'); // 有值 → 替换
    expect(next.yieldStrength).toBe('20.5'); // 候选为空 → 不变
    expect(next.density).toBe('1200'); // 未勾选 → 不变
  });

  it('曲线整体覆盖：旧点全部抹掉，写入候选全部点', () => {
    const draft = emptyDraft('conventional');
    draft.engineeringStressStrainCurve = {
      sourceName: 'old.xlsx',
      points: Array.from({ length: 101 }, (_, i) => ({ x: i, y: i * 2 })),
    };
    const source = makeRecord();
    const next = applyReplacement(draft, source, { engineeringStressStrainCurve: true });

    const curve = next.engineeringStressStrainCurve!;
    expect(curve.points).toHaveLength(3); // 不再是原来的 101 点
    expect(curve.points).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 50 },
      { x: 2, y: 100 },
    ]);
    expect(curve.sourceName).toBe('candidate.xlsx');
    // 原草稿不被修改
    expect(draft.engineeringStressStrainCurve!.points).toHaveLength(101);
  });

  it('候选曲线为空时保持当前曲线', () => {
    const draft = emptyDraft('conventional');
    draft.stressStrainCurve = { points: [{ x: 0, y: 1 }] };
    const source = makeRecord({ stressStrainCurve: null });
    const next = applyReplacement(draft, source, { stressStrainCurve: true });
    expect(next.stressStrainCurve!.points).toEqual([{ x: 0, y: 1 }]);
  });

  it('默认勾选：候选有值的项勾选，空项不勾选', () => {
    const checks = defaultReplaceChecks(makeRecord());
    expect(checks.elasticModulus).toBe(true);
    expect(checks.density).toBe(true);
    expect(checks.yieldStrength).toBe(false);
    expect(checks.engineeringStressStrainCurve).toBe(true);
    expect(checks.stressStrainCurve).toBe(false);
  });
});
