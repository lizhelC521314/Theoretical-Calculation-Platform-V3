/**
 * 材料参数替换
 *
 * 在「材料数据处理」页，用材料库中已有记录替换当前入库参数：
 *   - 检索：牌号、系列号、供应商、温度四项完全一致；
 *   - 数值参数：候选值为空 → 保持当前值不变；有值 → 替换；
 *   - 曲线参数：候选曲线非空 → 整体覆盖（旧曲线点全部抹掉、写入新点），不做逐点合并；
 *     候选曲线为空 → 保持当前曲线不变。
 *
 * 本文件为纯函数，便于 vitest 直接回归。
 */
import type {
  MaterialCurveKey,
  MaterialDraft,
  MaterialRecord,
  MaterialTextFieldKey,
} from '../report/material';

/** 可替换的数值参数（标识字段：牌号/系列号/供应商/温度/状态不参与替换） */
export const REPLACE_VALUE_KEYS: Array<Exclude<MaterialTextFieldKey, 'state'>> = [
  'density',
  'arealDensity',
  'thickness',
  'poisson',
  'direction',
  'hardness',
  'elasticModulus',
  'tensileStrength',
  'yieldStrength',
  'damageOnsetStrain',
  'plasticFractureStrain',
  'failureStrain',
  'specificHeat',
  'thermalConductivity',
  'expansionCoefficient',
];

/** 可替换的曲线参数 */
export const REPLACE_CURVE_KEYS: MaterialCurveKey[] = [
  'engineeringStressStrainCurve',
  'stressStrainCurve',
  'plasticStressStrainCurve',
  'fatigueCurve',
];

export interface ReplaceQuery {
  grade: string;
  series: string;
  supplier: string;
  temperature: string;
}

/** 前四项（牌号/系列号/供应商/温度）完全一致才匹配；仅针对工程塑料记录 */
export function matchReplaceable(record: MaterialRecord, query: ReplaceQuery): boolean {
  const t = Number(query.temperature);
  if (!Number.isFinite(t)) return false;
  return (
    record.type === 'conventional' &&
    record.grade.trim() === query.grade.trim() &&
    record.series.trim() === query.series.trim() &&
    (record.supplier || '').trim() === query.supplier.trim() &&
    record.temperature !== null &&
    Math.abs(record.temperature - t) < 1e-9
  );
}

/** 勾选状态初始化：候选有值的项默认勾选，空项不勾选（保持当前值） */
export function defaultReplaceChecks(record: MaterialRecord): Record<string, boolean> {
  const checks: Record<string, boolean> = {};
  const raw = record as unknown as Record<string, unknown>;
  for (const key of REPLACE_VALUE_KEYS) {
    const v = raw[key];
    checks[key] = typeof v === 'number' && Number.isFinite(v);
  }
  for (const key of REPLACE_CURVE_KEYS) {
    const curve = record[key];
    checks[key] = !!curve && curve.points.length > 0;
  }
  return checks;
}

/**
 * 把候选记录中被勾选的参数应用到草稿。
 * 数值：空值跳过；曲线：整体替换（ points 全量克隆，旧点不保留）。
 */
export function applyReplacement(
  draft: MaterialDraft,
  source: MaterialRecord,
  checks: Record<string, boolean>,
): MaterialDraft {
  const next: MaterialDraft = { ...draft };
  const raw = source as unknown as Record<string, unknown>;

  for (const key of REPLACE_VALUE_KEYS) {
    if (!checks[key]) continue;
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    next[key] = String(value);
  }

  for (const key of REPLACE_CURVE_KEYS) {
    if (!checks[key]) continue;
    const curve = source[key];
    if (!curve || !curve.points.length) continue;
    next[key] = {
      sourceName: curve.sourceName || '',
      points: curve.points.map((p) => ({ x: p.x, y: p.y })),
    };
  }
  return next;
}
