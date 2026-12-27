/**
 * 拉伸曲线数据处理内核
 *
 * 移植自 D:\CTR-code\材料数据处理\材料数据处理.py（V5），用于把
 * 「工程应力-工程应变(%)」换算为真实应力-应变、真实塑性应变，
 * 并给出 0.2% 条件屈服、颈缩/损伤起始、断裂等关键值。
 *
 * 约定：
 *   - 输入第 1 列工程应变单位 %，第 2 列工程应力单位 MPa；
 *   - 所有曲线点的 x 一律以 % 输出（材料库曲线 x 也是 %）；
 *   - 本文件为纯函数，不读写文件、不依赖界面，便于 vitest 直接回归。
 */

export const N_TRUE_POINTS = 100;
export const N_PLASTIC_POINTS = 50;
export const DEFAULT_OFFSET = 0.002;
export const DEFAULT_FIT_START = 0.0005;
export const DEFAULT_FIT_END = 0.0025;
export const DEFAULT_E_WARN_PERCENT = 10.0;
export const DEFAULT_LC = 0.896892;

/** 输入点：工程应变 % + 工程应力 MPa */
export interface TensilePair {
  pct: number;
  stress: number;
}

/** 归一化后的逐点数据（应变为小数，便于 ln 换算） */
export interface TensileRow {
  pct: number; // 工程应变 %
  e: number; // 工程应变（小数）
  s: number; // 工程应力 MPa
  et: number; // 真实应变 ln(1+e)
  st: number; // 真实应力 s·(1+e)
}

export interface TensileFit {
  E: number;
  E_ls: number;
  b: number;
  R2: number;
  n: number;
  start: number;
  end: number;
  chord: number;
}

/** 曲线点：x 为应变 %（工程/真实/塑性由调用方区分），y 为应力 MPa */
export interface TensileCurvePoint {
  x: number;
  y: number;
  mark: string;
}

/** 塑性曲线点（应变均为小数，输出到表格/曲线时再 ×100） */
export interface TensilePlasticPoint {
  ep: number; // 模型真实塑性应变（已按 zeroFirst 平移）
  st: number; // 真实应力 MPa
  et: number; // 真实应变（模型）
  epRaw: number; // 原始真实塑性应变（未平移）
  mark: string;
}

export interface TensileOptions {
  EInput?: number | null;
  offset?: number;
  eWarnPercent?: number;
  fitStart?: number;
  fitEnd?: number;
  zeroFirst?: boolean;
  Lc?: number;
  skippedNonNumeric?: number;
}

export interface TensileResult {
  rows: TensileRow[];
  E: number;
  EInput: number | null;
  fit: TensileFit | null;
  fitError: string;
  ESource: string;
  eAlarm: boolean;
  eDiff: number | null;
  eRel: number | null;
  eWarnPercent: number;
  yieldEngStrain: number;
  yieldEngStress: number;
  yieldTrueStrain: number;
  yieldTrueStress: number;
  peakIndex: number | null;
  engPeakIndex: number;
  truePeakIndex: number;
  fractureIndex: number;
  shift: number;
  zeroFirst: boolean;
  plastic: TensilePlasticPoint[];
  preneck: TensilePlasticPoint[] | null;
  true100: TensileCurvePoint[];
  eng100: TensileCurvePoint[];
  Lc: number;
  warnings: string[];
  removedTail: number;
  skippedNegative: number;
  rawStrainMax: number;
  skippedNonNumeric: number;
}

function isNumberCell(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * 从二维表读取前两列数值。
 * 首行两列都不是数值时视为表头并跳过；两列都为空的行直接跳过，不计入非数值行。
 * 与 Python 版一致：只有真正的数值单元格才参与计算。
 */
export function readPairsFromRows(rows: unknown[][]): {
  pairs: TensilePair[];
  hasHeader: boolean;
  skippedNonNumeric: number;
} {
  if (!rows.length) throw new Error('工作表为空。');

  const hasHeader = !(isNumberCell(rows[0]?.[0]) && isNumberCell(rows[0]?.[1]));
  const start = hasHeader ? 1 : 0;

  const pairs: TensilePair[] = [];
  let skippedNonNumeric = 0;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] || [];
    const a = row[0];
    const b = row[1];
    const blankA = a === null || a === undefined || a === '';
    const blankB = b === null || b === undefined || b === '';
    if (blankA && blankB) continue;
    if (isNumberCell(a) && isNumberCell(b)) {
      pairs.push({ pct: a, stress: b });
    } else {
      skippedNonNumeric += 1;
    }
  }
  return { pairs, hasHeader, skippedNonNumeric };
}

/** 线性插值：超出范围取端点值；xs 必须升序 */
export function interpolate(xs: number[], ys: number[], x: number): number {
  if (!xs.length) throw new Error('插值数据为空。');
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  const x0 = xs[lo - 1];
  const x1 = xs[lo];
  const y0 = ys[lo - 1];
  const y1 = ys[lo];
  if (x1 === x0) return y1;
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** 等距采样：n<=1 时只返回起点；end<start 自动交换 */
export function linspace(start: number, end: number, n: number): number[] {
  if (n <= 1) return [start];
  if (end < start) {
    const t = start;
    start = end;
    end = t;
  }
  const step = (end - start) / (n - 1);
  return Array.from({ length: n }, (_, i) => start + step * i);
}

/**
 * 应变单位换算与真实量转换；剔除负应力点及末尾零应力段。
 * 断裂点取最后一个正应力点。
 */
export function normalizePairs(pairs: TensilePair[]): {
  rows: TensileRow[];
  rawStrainMax: number;
  removedTail: number;
  skippedNegative: number;
} {
  if (!pairs.length) throw new Error('没有可用的数值数据。');

  const rawStrainMax = Math.max(...pairs.map((p) => p.pct));
  const rows: TensileRow[] = [];
  let skippedNegative = 0;
  for (const p of pairs) {
    if (p.pct <= -100.0) continue;
    if (p.stress < 0.0) {
      skippedNegative += 1;
      continue;
    }
    const e = p.pct / 100.0;
    if (e <= -1.0) continue;
    const et = Math.log1p(e);
    const st = p.stress * (1.0 + e);
    rows.push({ pct: p.pct, e, s: p.stress, et, st });
  }

  if (!rows.length) throw new Error('有效数据为 0：请检查应变、应力及单位。');

  rows.sort((a, b) => a.e - b.e);

  const merged: TensileRow[] = [];
  for (const r of rows) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(r.e - last.e) < 1e-12) {
      const s = 0.5 * (last.s + r.s);
      merged[merged.length - 1] = {
        pct: last.pct,
        e: r.e,
        s,
        et: Math.log1p(r.e),
        st: s * (1.0 + r.e),
      };
    } else {
      merged.push({ ...r });
    }
  }

  let lastPositive = -1;
  merged.forEach((r, i) => {
    if (r.s > 0.0) lastPositive = i;
  });
  if (lastPositive < 0) throw new Error('没有正应力数据。');

  const removedTail = merged.length - 1 - lastPositive;
  return {
    rows: merged.slice(0, lastPositive + 1),
    rawStrainMax,
    removedTail,
    skippedNegative,
  };
}

/**
 * 弹性模量拟合：优先采用拟合区间端点连线的弦线模量（ISO 527 塑料模量区间），
 * 同区间线性最小二乘斜率仅作参考。
 */
export function fitModulus(rows: TensileRow[], fitStart: number, fitEnd: number): TensileFit {
  const pts = rows.filter((r) => r.e >= fitStart && r.e <= fitEnd).map((r) => [r.e, r.s] as const);
  if (pts.length < 2) {
    throw new Error(
      `拟合区间 ${fitStart.toFixed(6)}~${fitEnd.toFixed(6)} 内有效点不足 2 个。` +
        '请检查输入曲线或输入 E。',
    );
  }

  const n = pts.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
  }
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-18) throw new Error('拟合区间内应变变化过小，无法拟合 E。');

  const k = (n * sxy - sx * sy) / den;
  const b = (sy - k * sx) / n;
  if (k <= 0) throw new Error('拟合得到的 E 非正，请检查输入数据单位。');

  const ssTot = syy - (sy * sy) / n;
  const ssRes = pts.reduce((acc, [x, y]) => acc + (y - (k * x + b)) ** 2, 0);
  const r2 = ssTot > 0 ? 1.0 - ssRes / ssTot : 1.0;

  const xs = rows.map((r) => r.e);
  const ys = rows.map((r) => r.s);
  const sStart = interpolate(xs, ys, fitStart);
  const sEnd = interpolate(xs, ys, fitEnd);
  const chord = (sEnd - sStart) / (fitEnd - fitStart);
  const E = chord > 0 ? chord : k;

  return { E, E_ls: k, b, R2: r2, n, start: fitStart, end: fitEnd, chord };
}

/** 0.2% 偏移线与工程曲线的交点（条件屈服点） */
export function findEngineeringYield(
  rows: TensileRow[],
  E: number,
  offset: number,
): { strain: number; stress: number } {
  const xs = rows.map((r) => r.e);
  const ys = rows.map((r) => r.s);
  const x0 = xs[0];
  const x1 = xs[xs.length - 1];
  if (x1 <= x0) throw new Error('工程应变范围为零，无法求条件屈服点。');

  const f = (x: number) => interpolate(xs, ys, x) - E * (x - offset);

  if (f(x0) <= 0.0) return { strain: x0, stress: ys[0] };
  if (f(x1) > 0.0) {
    throw new Error(
      '曲线在最大应变处仍未与 0.2% 偏移线相交：现有数据未达到条件屈服，' +
        '或 E 偏小、偏移量偏大，或数据未进入塑性段。',
    );
  }

  let lo = x0;
  let hi = x1;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (f(mid) > 0.0) lo = mid;
    else hi = mid;
  }
  const x = 0.5 * (lo + hi);
  return { strain: x, stress: interpolate(xs, ys, x) };
}

/** 工程应力峰值（颈缩/损伤起始）；峰值在最后一点或峰后无下降时返回 null */
export function findPeakIndex(rows: TensileRow[], startIndex: number): number | null {
  const n = rows.length;
  if (startIndex >= n - 1) return null;
  let peakIndex = startIndex;
  for (let i = startIndex + 1; i < n; i++) {
    if (rows[i].s > rows[peakIndex].s) peakIndex = i;
  }
  if (peakIndex >= n - 1) return null;
  if (rows[peakIndex].s <= rows[rows.length - 1].s + 1e-12) return null;
  return peakIndex;
}

/**
 * 构建真实应力-真实塑性应变曲线（屈服→endIndex 等距 50 点）。
 * extraPointIndex 指定的真实应力峰值点若不在等距采样点上，会额外插入（50+1 点）。
 */
export function buildPlasticCurve(
  rows: TensileRow[],
  E: number,
  yieldEngStrain: number,
  yieldEngStress: number,
  endIndex: number,
  zeroFirst = true,
  extraPointIndex: number | null = null,
  endMark = '',
): { points: TensilePlasticPoint[]; shift: number } {
  if (endIndex === null || endIndex < 0 || endIndex >= rows.length) {
    throw new Error('塑性曲线终止索引无效。');
  }

  const yieldTrueStrain = Math.log1p(yieldEngStrain);
  const yieldTrueStress = yieldEngStress * (1.0 + yieldEngStrain);
  const yieldEpRaw = yieldTrueStrain - yieldTrueStress / E;

  const raw: Array<{ ep: number; st: number; et: number }> = [
    { ep: yieldEpRaw, st: yieldTrueStress, et: yieldTrueStrain },
  ];
  for (let i = 0; i <= endIndex; i++) {
    const r = rows[i];
    if (r.e <= yieldEngStrain + 1e-12) continue;
    const ep = r.et - r.st / E;
    if (ep < yieldEpRaw - 1e-12) continue;
    raw.push({ ep, st: r.st, et: r.et });
  }

  if (raw.length < 2) throw new Error('屈服之后没有足够的塑性数据。');

  raw.sort((a, b) => a.ep - b.ep);
  const merged: Array<{ ep: number; st: number; et: number }> = [];
  for (const p of raw) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(p.ep - last.ep) < 1e-12) {
      merged[merged.length - 1] = {
        ep: p.ep,
        st: 0.5 * (last.st + p.st),
        et: 0.5 * (last.et + p.et),
      };
    } else {
      merged.push(p);
    }
  }

  if (merged[merged.length - 1].ep <= merged[0].ep + 1e-15) {
    throw new Error('塑性段长度为零，无法取 50 点。');
  }

  const shift = zeroFirst ? merged[0].ep : 0.0;
  const shifted = merged.map((p) => ({
    ep: p.ep - shift,
    st: p.st,
    et: p.et - shift,
    epRaw: p.ep,
  }));
  const eps = shifted.map((p) => p.ep);
  const sig = shifted.map((p) => p.st);
  const ep0 = eps[0];
  const ep1 = eps[eps.length - 1];
  const grid = linspace(ep0, ep1, N_PLASTIC_POINTS);

  const out: TensilePlasticPoint[] = grid.map((ep) => {
    const st = interpolate(eps, sig, ep);
    return {
      ep,
      st,
      et: ep + st / E,
      epRaw: ep + shift,
      mark: '',
    };
  });

  // 真实应力峰值点：已落在等距点上只做标记，否则追加一点
  if (extraPointIndex !== null && extraPointIndex >= 0 && extraPointIndex <= endIndex) {
    const r = rows[extraPointIndex];
    const peakEpRaw = r.et - r.st / E;
    const peakEp = peakEpRaw - shift;
    if (peakEp >= ep0 - 1e-12) {
      const hit = out.findIndex((p) => Math.abs(p.ep - peakEp) < 1e-12);
      if (hit >= 0) {
        out[hit] = { ...out[hit], mark: '真实应力峰值' };
      } else {
        out.push({
          ep: peakEp,
          st: r.st,
          et: peakEp + r.st / E,
          epRaw: peakEpRaw,
          mark: '真实应力峰值',
        });
        out.sort((a, b) => a.ep - b.ep);
      }
    }
  }

  if (endMark && out.length && out[out.length - 1].mark === '') {
    const last = out[out.length - 1];
    out[out.length - 1] = { ...last, mark: endMark };
  }
  return { points: out, shift };
}

/** 真实应力-应变曲线：首末之间等距 100 点 + 精确真实应力峰值点（x 为 %） */
export function buildTrueCurve(rows: TensileRow[], peakIndex: number | null): TensileCurvePoint[] {
  const xs = rows.map((r) => r.et * 100.0);
  const ys = rows.map((r) => r.st);
  const grid = linspace(xs[0], xs[xs.length - 1], N_TRUE_POINTS);
  const out: TensileCurvePoint[] = grid.map((x) => ({
    x,
    y: interpolate(xs, ys, x),
    mark: '',
  }));

  if (peakIndex !== null) {
    const px = rows[peakIndex].et * 100.0;
    const py = rows[peakIndex].st;
    const hit = out.findIndex((p) => Math.abs(p.x - px) < 1e-12);
    if (hit >= 0) {
      out[hit] = { ...out[hit], mark: '真实应力峰值' };
    } else {
      out.push({ x: px, y: py, mark: '真实应力峰值' });
      out.sort((a, b) => a.x - b.x);
    }
  }
  return out;
}

/** 工程应力-应变曲线：首末之间等距 100 点 + 精确工程应力峰值点 */
export function buildEngineeringCurve(
  rows: TensileRow[],
  peakIndex: number | null,
): TensileCurvePoint[] {
  const xs = rows.map((r) => r.pct);
  const ys = rows.map((r) => r.s);
  const grid = linspace(xs[0], xs[xs.length - 1], N_TRUE_POINTS);
  const out: TensileCurvePoint[] = grid.map((x) => ({
    x,
    y: interpolate(xs, ys, x),
    mark: '',
  }));

  if (peakIndex !== null) {
    const px = rows[peakIndex].pct;
    const py = rows[peakIndex].s;
    const hit = out.findIndex((p) => Math.abs(p.x - px) < 1e-12);
    if (hit >= 0) {
      out[hit] = { ...out[hit], mark: '工程应力峰值' };
    } else {
      out.push({ x: px, y: py, mark: '工程应力峰值' });
      out.sort((a, b) => a.x - b.x);
    }
  }
  return out;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 主流程：输入窗口取前两列的数值对，输出全部换算结果与警告 */
export function runTensile(pairs: TensilePair[], options: TensileOptions = {}): TensileResult {
  const EInput = options.EInput ?? null;
  const offset = options.offset ?? DEFAULT_OFFSET;
  const eWarnPercent = options.eWarnPercent ?? DEFAULT_E_WARN_PERCENT;
  const fitStart = options.fitStart ?? DEFAULT_FIT_START;
  const fitEnd = options.fitEnd ?? DEFAULT_FIT_END;
  const zeroFirst = options.zeroFirst ?? true;
  const Lc = options.Lc ?? DEFAULT_LC;
  const skippedNonNumeric = options.skippedNonNumeric ?? 0;

  if (EInput !== null && EInput <= 0) throw new Error('输入的弹性模量 E 必须大于 0。');
  if (eWarnPercent < 0) throw new Error('E 报警阈值不能为负。');
  if (!(Lc > 0)) throw new Error('特征长度 Lc 必须大于 0。');

  const normalized = normalizePairs(pairs);
  const rows = normalized.rows;
  const warnings: string[] = [];

  if (normalized.rawStrainMax < 1.0) {
    warnings.push(
      `输入最大工程应变为 ${Number(normalized.rawStrainMax.toPrecision(6))}%，小于1%。` +
        '本工具按“百分数”处理并除以100；若你的原始数据其实已经是小数应变，' +
        '请先转换为百分数，否则结果会错误。',
    );
  }
  if (normalized.removedTail > 0) {
    warnings.push(
      `数据末尾有 ${normalized.removedTail} 个零/负应力点，已剔除；断裂点取最后一个正应力点。`,
    );
  }
  if (normalized.skippedNegative > 0) {
    warnings.push(
      `输入中有 ${normalized.skippedNegative} 个应力<0的点（预载/噪声）已剔除；` +
        '完整曲线从第一个非负应力点开始，塑性段不受影响。',
    );
  }
  if (skippedNonNumeric > 0) {
    warnings.push(`输入表中有 ${skippedNonNumeric} 行非数值或空行，已跳过。`);
  }

  let fit: TensileFit | null = null;
  let fitError = '';
  try {
    fit = fitModulus(rows, fitStart, fitEnd);
  } catch (err) {
    fitError = errorText(err);
    if (EInput === null) throw new Error('未输入 E，且无法根据曲线拟合 E：' + fitError);
    warnings.push('无法根据曲线拟合 E：' + fitError + '；已采用输入 E。');
  }

  let E: number;
  let ESource: string;
  let eAlarm = false;
  let eDiff: number | null = null;
  let eRel: number | null = null;
  if (EInput === null) {
    if (!fit) throw new Error('未输入 E，且曲线拟合失败。');
    E = fit.E;
    ESource = '未输入 E，采用曲线拟合 E';
  } else {
    E = EInput;
    ESource = '操作者输入 E';
    if (fit) {
      eDiff = E - fit.E;
      eRel = fit.E ? (Math.abs(eDiff) / fit.E) * 100.0 : Number.NaN;
      if (fit.E > 0 && Math.abs(eDiff) / fit.E > eWarnPercent / 100.0) {
        eAlarm = true;
        warnings.push(
          `输入 E=${E.toFixed(2)} MPa 与拟合 E=${fit.E.toFixed(2)} MPa 差异 ${eRel.toFixed(2)}%，` +
            `超过阈值 ${eWarnPercent.toFixed(2)}%；已采用输入 E，请复核弹性模量来源。`,
        );
      }
    } else {
      warnings.push('输入 E 已采用；但因拟合失败，无法比较输入 E 与拟合 E。');
    }
  }

  const yieldPoint = findEngineeringYield(rows, E, offset);
  const yieldEngStrain = yieldPoint.strain;
  const yieldEngStress = yieldPoint.stress;
  const yieldTrueStrain = Math.log1p(yieldEngStrain);
  const yieldTrueStress = yieldEngStress * (1 + yieldEngStrain);

  let startIndex = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].e >= yieldEngStrain - 1e-12) {
      startIndex = i;
      break;
    }
  }

  const peakIndex = findPeakIndex(rows, startIndex);
  if (peakIndex === null) {
    warnings.push(
      '未检测到工程应力峰值后的下降段：无法确定颈缩/损伤起始点。' +
        '可能输入数据只到屈服前/峰值前，或测试未完成；损伤起始真实应变将留空。' +
        '断裂点仍按最后正应力点给出，请确认曲线是否已经到断裂。',
    );
  }
  const fractureIndex = rows.length - 1;

  let engPeakIndex = 0;
  for (let i = 1; i <= fractureIndex; i++) {
    if (rows[i].s > rows[engPeakIndex].s) engPeakIndex = i;
  }
  let truePeakIndex = 0;
  for (let i = 1; i <= fractureIndex; i++) {
    if (rows[i].st > rows[truePeakIndex].st) truePeakIndex = i;
  }

  const plasticBuilt = buildPlasticCurve(
    rows,
    E,
    yieldEngStrain,
    yieldEngStress,
    fractureIndex,
    zeroFirst,
    truePeakIndex,
  );
  const preneck =
    peakIndex !== null
      ? buildPlasticCurve(
          rows,
          E,
          yieldEngStrain,
          yieldEngStress,
          peakIndex,
          zeroFirst,
          null,
          '颈缩峰值',
        ).points
      : null;

  const true100 = buildTrueCurve(rows, truePeakIndex);
  const eng100 = buildEngineeringCurve(rows, engPeakIndex);

  return {
    rows,
    E,
    EInput,
    fit,
    fitError,
    ESource,
    eAlarm,
    eDiff,
    eRel,
    eWarnPercent,
    yieldEngStrain,
    yieldEngStress,
    yieldTrueStrain,
    yieldTrueStress,
    peakIndex,
    engPeakIndex,
    truePeakIndex,
    fractureIndex,
    shift: plasticBuilt.shift,
    zeroFirst,
    plastic: plasticBuilt.points,
    preneck,
    true100,
    eng100,
    Lc,
    warnings,
    removedTail: normalized.removedTail,
    skippedNegative: normalized.skippedNegative,
    rawStrainMax: normalized.rawStrainMax,
    skippedNonNumeric,
  };
}
