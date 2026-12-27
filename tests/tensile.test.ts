import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  interpolate,
  linspace,
  readPairsFromRows,
  runTensile,
} from '../src/material/tensile';

/** 原始数据与 V5 输出（金标准）；目录不存在时跳过对照用例，不影响其它环境 */
const INPUT = 'D:/CTR-code/材料数据处理/初始数据.xlsx';
const GOLDEN = 'D:/CTR-code/材料数据处理/已处理数据.xlsx';
const hasFixture = existsSync(INPUT) && existsSync(GOLDEN);

function sheetRows(path: string, name: string): unknown[][] {
  const wb = XLSX.readFile(path);
  return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
    header: 1,
    raw: true,
    defval: null,
  });
}

function expectClose(actual: number, expected: number, rel = 1e-9): void {
  expect(Number.isFinite(actual)).toBe(true);
  const tol = Math.max(1e-9, Math.abs(expected) * rel);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

describe('拉伸数据处理工具函数', () => {
  it('linspace 首末必取且等距', () => {
    const xs = linspace(0, 1, 11);
    expect(xs).toHaveLength(11);
    expect(xs[0]).toBe(0);
    expect(xs[10]).toBe(1);
    expect(xs[1]).toBeCloseTo(0.1, 12);
    expect(linspace(2, 1, 3)).toEqual([1, 1.5, 2]);
  });

  it('interpolate 端点外取端点值，区间内线性插值', () => {
    const xs = [0, 1, 2];
    const ys = [0, 10, 20];
    expect(interpolate(xs, ys, -1)).toBe(0);
    expect(interpolate(xs, ys, 3)).toBe(20);
    expect(interpolate(xs, ys, 0.5)).toBeCloseTo(5, 12);
    expect(interpolate(xs, ys, 1.25)).toBeCloseTo(12.5, 12);
  });

  it('读表：自动跳过表头、空行与非数值行', () => {
    const rows: unknown[][] = [
      ['工程应变/%', '工程应力/MPa'],
      [0.1, 5],
      [null, null],
      ['备注', ''],
      [0.2, 10],
    ];
    const parsed = readPairsFromRows(rows);
    expect(parsed.hasHeader).toBe(true);
    expect(parsed.pairs).toEqual([
      { pct: 0.1, stress: 5 },
      { pct: 0.2, stress: 10 },
    ]);
    expect(parsed.skippedNonNumeric).toBe(1);
  });

  it('无表头时第一行直接参与计算', () => {
    const parsed = readPairsFromRows([[0.1, 5], [0.2, 10]]);
    expect(parsed.hasHeader).toBe(false);
    expect(parsed.pairs).toHaveLength(2);
  });
});

describe.skipIf(!hasFixture)('与 V5 输出逐项对照（E=2750）', () => {
  const parsed = hasFixture ? readPairsFromRows(sheetRows(INPUT, '初始数据')) : null;
  const result = parsed
    ? runTensile(parsed.pairs, {
        EInput: 2750,
        skippedNonNumeric: parsed.skippedNonNumeric,
      })
    : null;
  const info = hasFixture ? sheetRows(GOLDEN, '拟合与屈服') : [];
  const damage = hasFixture ? sheetRows(GOLDEN, '损伤与断裂') : [];

  const infoValue = (label: string): number => {
    const row = info.find((r) => r[0] === label);
    if (!row) throw new Error(`金标准缺少项目：${label}`);
    return Number(row[1]);
  };

  it('有效点数与警告一致', () => {
    expect(result).not.toBeNull();
    expect(result!.rows.length).toBe(sheetRows(GOLDEN, '已处理数据').length - 1);
    expect(result!.warnings.length).toBe(1);
    expect(result!.skippedNegative).toBe(3);
    expect(result!.removedTail).toBe(0);
  });

  it('弹性模量、UTS、条件屈服与损伤/断裂关键值一致', () => {
    expect(result!.E).toBe(2750);
    expectClose(result!.fit!.E, infoValue('弹性模量 E（拟合）'), 1e-5);
    expectClose(result!.rows[result!.engPeakIndex].s, infoValue('工程抗拉强度'), 1e-5);

    const damageRow = damage.find((r) => r[0] === '损伤起始（工程应力峰值/颈缩点）')!;
    const fractureRow = damage.find((r) => r[0] === '断裂点')!;
    const rows = result!.rows;
    const peak = rows[result!.peakIndex!];
    const frac = rows[result!.fractureIndex];

    expectClose(peak.pct, Number(damageRow[1]), 1e-9);
    expectClose(peak.s, Number(damageRow[2]), 1e-9);
    expectClose(peak.et * 100, Number(damageRow[3]), 1e-9);
    expectClose(peak.st, Number(damageRow[4]), 1e-9);

    expectClose(frac.pct, Number(fractureRow[1]), 1e-9);
    expectClose(frac.s, Number(fractureRow[2]), 1e-9);
    expectClose(frac.et * 100, Number(fractureRow[3]), 1e-9);

    expectClose(result!.yieldEngStress, infoValue('工程屈服强度（0.2%偏移）'), 1e-5);
  });

  it('工程应力应变 100+1 点逐点一致', () => {
    const golden = sheetRows(GOLDEN, '工程应力应变_100+1点').filter(
      (r) => typeof r[1] === 'number',
    );
    expect(result!.eng100).toHaveLength(golden.length);
    result!.eng100.forEach((p, i) => {
      expectClose(p.x, Number(golden[i][1]), 1e-9);
      expectClose(p.y, Number(golden[i][2]), 1e-9);
    });
  });

  it('真实应力应变 100+1 点逐点一致', () => {
    const golden = sheetRows(GOLDEN, '真实应力应变_100+1点').filter(
      (r) => typeof r[1] === 'number',
    );
    expect(result!.true100).toHaveLength(golden.length);
    result!.true100.forEach((p, i) => {
      expectClose(p.x, Number(golden[i][1]), 1e-9);
      expectClose(p.y, Number(golden[i][2]), 1e-9);
    });
  });

  it('颈缩前 Abaqus Plastic 50 点逐点一致', () => {
    const golden = sheetRows(GOLDEN, 'Abaqus_Plastic_颈缩前').filter(
      (r) => typeof r[0] === 'number',
    );
    expect(result!.preneck).not.toBeNull();
    expect(result!.preneck!).toHaveLength(golden.length);
    result!.preneck!.forEach((p, i) => {
      expectClose(p.ep * 100, Number(golden[i][0]), 1e-9);
      expectClose(p.st, Number(golden[i][1]), 1e-9);
    });
  });

  it('含峰后的塑性 50+1 点在真实应力峰值处被精确插入', () => {
    const golden = sheetRows(GOLDEN, '真实塑性应力应变_50+1点').filter(
      (r) => typeof r[0] === 'number',
    );
    expect(result!.plastic).toHaveLength(golden.length);
    result!.plastic.forEach((p, i) => {
      expectClose(p.ep * 100, Number(golden[i][0]), 1e-9);
      expectClose(p.st, Number(golden[i][1]), 1e-9);
    });
    expect(result!.plastic.some((p) => p.mark === '真实应力峰值')).toBe(true);
  });

  it('损伤演化位移 u_f 与金标准一致', () => {
    expectClose(infoValue('损伤演化位移 u_f/mm'), result!.Lc * 0.222942088785223, 1e-6);
  });
});
