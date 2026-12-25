import type { CurvePoint, FormulaSpec, OutputSpec, ParamSpec } from '../../formula/types';
import { MULTI_CAVITY_DIAGRAM } from './diagrams';

/**
 * 多腔穿孔消音器（Multi-Cavity Perforated Silencer），V1.5 实现。
 *
 * 统一全周/局部/混合包覆的一维 TMM：
 *   θ=2π：P_c=πd_i，S_c=π(d_o²−d_i²)/4，σ=n_h d_h²/(4d_iL_c)
 *   θ<2π：ε=θ/(2π)，P_c=θd_i/2，S_c=θ(d_o²−d_i²)/8，
 *          σ_c=n_h,c d_h²/(4εd_iL_c)，n_h,c 仅统计覆盖区内的孔
 * 每个腔使用自身 P_c、S_c、σ_c 构造 4×4 状态矩阵，逐腔消元后按轴向级联。
 *
 * 孔口阻抗采用 V1.5 的 Sullivan–Crocker 基准 R0=6e-3、α=0.75；
 * 旧 α0(σ) 多项式已废止。状态始终为 [p,ρ0c0u]，TL=20lg(|T11+T12+T21+T22|/2)。
 *
 * 每腔支持空腔、Delany–Bazley 或 JCA 全填吸音棉。填棉腔用复 kc/Zc
 * 修改腔体支路；空腔 kc=k0、Zc=ρ0c0，矩阵严格退化。
 *
 * 边界：局部包覆/填棉为等效一维近似；错位、腔体连通、高频模态
 * 仍需三维 FEM/BEM、SEA 或试验校核。
 */

/** 复数（[实部, 虚部]） */
type Cx = [number, number];

function cx(re: number, im = 0): Cx {
  return [re, im];
}

function cdivNum(a: Cx, d: number): Cx {
  return [a[0] / d, a[1] / d];
}

function cmulNum(a: Cx, d: number): Cx {
  return [a[0] * d, a[1] * d];
}

/** 复数除法：分母模过小时返回 null，避免伪数值 */
function cdiv(a: Cx, b: Cx): Cx | null {
  const d = b[0] * b[0] + b[1] * b[1];
  if (!(d > 1e-300)) return null;
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
}

type Mat = Cx[][];

/** 复数矩阵乘法（通用 n×n） */
function matMul(a: Mat, b: Mat): Mat {
  const n = a.length;
  const p = b.length;
  const m = b[0].length;
  const out: Mat = [];
  for (let i = 0; i < n; i++) {
    const row: Cx[] = [];
    for (let j = 0; j < m; j++) {
      let re = 0;
      let im = 0;
      for (let t = 0; t < p; t++) {
        const a0 = a[i][t][0];
        const a1 = a[i][t][1];
        const b0 = b[t][j][0];
        const b1 = b[t][j][1];
        re += a0 * b0 - a1 * b1;
        im += a0 * b1 + a1 * b0;
      }
      row.push([re, im]);
    }
    out.push(row);
  }
  return out;
}

function ident(n: number): Mat {
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? cx(1, 0) : cx(0, 0))),
  );
}

function matAdd(a: Mat, b: Mat): Mat {
  return a.map((row, i) => row.map((v, j) => [v[0] + b[i][j][0], v[1] + b[i][j][1]] as Cx));
}

/** 1-范数（最大列和）用于缩放-平方 */
function norm1(m: Mat): number {
  let max = 0;
  for (let j = 0; j < m[0].length; j++) {
    let s = 0;
    for (let i = 0; i < m.length; i++) s += Math.hypot(m[i][j][0], m[i][j][1]);
    if (s > max) max = s;
  }
  return max;
}

/**
 * 复矩阵指数 exp(M)：缩放-平方 + 泰勒展开
 * （M 的 1-范数先缩到 ≤0.5，24 阶泰勒后连续平方还原，收敛稳定）
 */
function expm(m: Mat): Mat {
  let scale = 1;
  let s = 0;
  const nrm = norm1(m);
  if (nrm > 0.5) {
    s = Math.ceil(Math.log2(nrm));
    scale = Math.pow(2, s);
  }
  const A: Mat = m.map((row) => row.map((v) => cdivNum(v, scale)));

  let result = ident(m.length);
  let term = ident(m.length);
  for (let k = 1; k <= 24; k++) {
    term = matMul(term, A);
    term = term.map((row) => row.map((v) => cdivNum(v, k)));
    result = matAdd(result, term);
  }
  for (let i = 0; i < s; i++) result = matMul(result, result);
  return result;
}

/** 单频点的腔体中间量（SI 输入） */
interface CavityAt {
  sigma: number;
  alpha0: number;
  xi: Cx;
  kc: Cx;
  zc: Cx;
  fillMode: number;
  cavity: Mat;
}

/** 0=空腔，1=全填 Delany–Bazley，2=全填 JCA */
type FillMode = 0 | 1 | 2;

interface PorousMedium {
  kc: Cx;
  zc: Cx;
}

/** 单腔几何参数（逐腔输入，已换算为 SI） */
interface CavityGeom {
  Lc: number;
  dout: number;
  dh: number;
  nh: number;
  /** 包覆角（弧度）；缺省 2π 保持旧算例为全周结构 */
  theta: number;
  fillMode: FillMode;
  flowRes: number;
  porosity: number;
  tortuosity: number;
  lambdaV: number;
  lambdaT: number;
}

/** 单腔等效几何量（V1.5 式21~26） */
interface CavityCoverage {
  epsilon: number;
  Pc: number;
  Sc: number;
  sigma: number;
}

/** 各腔共用参数 */
interface CommonParams {
  din: number;
  tw: number;
  rho0: number;
  c0v: number;
  M1: number;
  R0: number;
}

/** 从入参中取出第 1~n 腔的几何参数 */
function geomsOf(v: Record<string, number>, n: number): CavityGeom[] {
  const out: CavityGeom[] = [];
  for (let i = 1; i <= n; i++) {
    out.push({
      Lc: v[`Lc${i}`],
      dout: v[`dout${i}`],
      dh: v[`dh${i}`],
      nh: v[`nh${i}`],
      theta: ((v[`theta${i}`] ?? 360) * Math.PI) / 180,
      fillMode: (v[`fillMode${i}`] ?? 0) as FillMode,
      flowRes: v[`flowRes${i}`] ?? 10000,
      porosity: v[`porosity${i}`] ?? 0.98,
      tortuosity: v[`tortuosity${i}`] ?? 1.05,
      lambdaV: v[`lambdaV${i}`] ?? 0.0001,
      lambdaT: v[`lambdaT${i}`] ?? 0.00015,
    });
  }
  return out;
}

/**
 * V1.5 式(6)(61)：Sullivan–Crocker 基准端部修正。
 * 文档明确指出 V1.2 的 α0 多项式无可核验出处，不再采用。
 */
const END_CORRECTION = 0.75;

/** V1.5 式(21)~(26)：全周/局部包覆统一几何；θ=2π 时严格退化为经典全周公式 */
function coverageOf(g: CavityGeom, din: number): CavityCoverage | null {
  const { Lc, dout, dh, nh, theta } = g;
  if (!(theta > 0) || theta > 2 * Math.PI + 1e-12 || !(Lc > 0) || !(dout > din)) return null;
  const epsilon = theta / (2 * Math.PI);
  const Pc = (theta * din) / 2;
  const Sc = (theta * (dout * dout - din * din)) / 8;
  const sigma = (nh * dh * dh) / (4 * epsilon * din * Lc);
  if (!(epsilon > 0) || !(Pc > 0) || !(Sc > 0) || !(sigma > 0)) return null;
  return { epsilon, Pc, Sc, sigma };
}

/** 复数平方根主值 */
function csqrt(z: Cx): Cx {
  const r = Math.hypot(z[0], z[1]);
  return [Math.sqrt(Math.max(0, (r + z[0]) / 2)), (z[1] < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (r - z[0]) / 2))];
}

function cmul(a: Cx, b: Cx): Cx {
  return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
}

function validComplex(z: Cx): boolean {
  return Number.isFinite(z[0]) && Number.isFinite(z[1]);
}

/**
 * V1.5 式(82)~(88)：空腔 / Delany–Bazley / JCA 的复波数与复特性阻抗。
 * 采用 exp(jωt) 约定，因此行进波 exp(-jk_cx) 的 kc 虚部应为负。
 */
function porousMediumAt(f: number, g: CavityGeom, rho0: number, c0: number): PorousMedium | null {
  if (!(f > 0) || !(rho0 > 0) || !(c0 > 0)) return null;
  const omega = 2 * Math.PI * f;
  const k0 = omega / c0;
  const z0 = rho0 * c0;
  if (g.fillMode === 0) return { kc: cx(k0, 0), zc: cx(z0, 0) };
  if (!(g.flowRes > 0)) return null;

  if (g.fillMode === 1) {
    // Delany–Bazley：X=ρ0 f/σf；标准经验系数，适用于经验范围内的纤维材料
    const X = (rho0 * f) / g.flowRes;
    const kc = cx(k0 * (1 + 0.0978 * Math.pow(X, -0.7)), -k0 * 0.189 * Math.pow(X, -0.595));
    const zc = cx(z0 * (1 + 0.0571 * Math.pow(X, -0.754)), -z0 * 0.087 * Math.pow(X, -0.732));
    return validComplex(kc) && validComplex(zc) ? { kc, zc } : null;
  }

  if (g.fillMode === 2) {
    const phi = g.porosity;
    const alphaInf = g.tortuosity;
    const lv = g.lambdaV;
    const lt = g.lambdaT;
    if (!(phi > 0 && phi <= 1) || !(alphaInf >= 1) || !(lv > 0) || !(lt > 0)) return null;
    const eta = 1.81e-5;
    const Pr = 0.71;
    const gamma = 1.4;
    const P0 = 101325;

    const visSqrt = csqrt(cx(1, (4 * alphaInf * alphaInf * eta * rho0 * omega) / (g.flowRes * g.flowRes * lv * lv * phi * phi)));
    const visTerm = cmul(cx(0, -(g.flowRes * phi) / (omega * rho0 * alphaInf)), visSqrt);
    const rhoEq = cmulNum([1 + visTerm[0], visTerm[1]], rho0 * alphaInf);

    const heatSqrt = csqrt(cx(1, (rho0 * omega * Pr * lt * lt) / (16 * eta)));
    const heatTerm = cmul(cx(0, -(8 * eta) / (lt * lt * Pr * omega * rho0)), heatSqrt);
    const heatDen = cx(1 + heatTerm[0], heatTerm[1]);
    const Keq = cdiv(cx(gamma * P0, 0), heatDen);
    if (!Keq) return null;
    const ratio = cdiv(rhoEq, Keq);
    const product = cmul(rhoEq, Keq);
    if (!ratio) return null;
    const kc = cmulNum(csqrt(ratio), omega);
    const zc = csqrt(product);
    if (![kc, zc, rhoEq, Keq].every(validComplex)) return null;
    return { kc, zc };
  }
  return null;
}

/** 按 V1.5 式(2)~(17)、式(21)~(27)、式(82)~(88) 计算单腔 2×2 传递矩阵 */
function cavityAt(f: number, p: CommonParams, g: CavityGeom): CavityAt | null {
  const { din, tw, rho0, c0v, M1, R0 } = p;
  const { Lc, dout, dh, nh } = g;
  if (!(f > 0) || !(din > 0) || !(dout > din) || !(tw > 0) || !(dh > 0) || !(nh > 0) || !(Lc > 0) || !(rho0 > 0) || !(c0v > 0) || !(M1 >= 0))
    return null;
  const medium = porousMediumAt(f, g, rho0, c0v);
  if (!medium) return null;
  const { kc, zc } = medium;

  const k0 = (2 * Math.PI * f) / c0v;
  const rh = dh / 2;
  const coverage = coverageOf(g, din);
  if (!coverage) return null;
  const { sigma, Pc, Sc } = coverage;

  // Sullivan–Crocker 基准：α=0.75，不再使用旧 α0(σ) 多项式
  const alpha0 = END_CORRECTION;

  // 式(3)(4)：穿孔比声阻抗
  let xi: Cx;
  if (M1 <= 0) {
    xi = cx(R0, k0 * (tw + alpha0 * dh));
  } else {
    // 式(6)：CG；k0rh/M1 → 1 时公式奇异，按 ±1e-3 截断分母
    let CG = 1;
    const q = (k0 * rh) / M1;
    if (q <= 1) {
      let den = q - 1;
      if (Math.abs(den) < 1e-3) den = den < 0 ? -1e-3 : 1e-3;
      CG = 12 / den;
    }
    xi = cx(R0 + 0.48 * Math.abs(k0 * rh - M1), k0 * (tw + CG * alpha0 * dh));
  }
  if (!Number.isFinite(xi[0]) || !Number.isFinite(xi[1])) return null;

  // 式(9)(26)：全周 P1=P2=πd_i；局部 P1=P2=P_c，S2=S_c，三者与 σ_c 同步修正
  const P1 = Pc;
  const S1 = (Math.PI * din * din) / 4;
  const P2 = Pc;
  const S2 = Sc;
  if (!(S1 > 0) || !(S2 > 0)) return null;

  // 式(8)(10)(12)：耦合项 σ_i·P/(S·ξ)，σ_i 为本腔穿孔率，ξ 为单孔声阻抗
  const c1c = cdiv(cx((sigma * P1) / S1, 0), xi);
  const c2c = cdiv(cx((sigma * P2) / S2, 0), xi);
  if (!c1c || !c2c) return null;

  // 主管保持空气状态 w1=ρ0c0u1；填棉腔体保持同一状态记号 w2=ρ0c0u2：
  // dp2/dx = -j·kc·zc/(ρ0c0)·w2，dw2/dx = -j·kc·ρ0c0/zc·p2。
  // 空腔时 kc=k0、zc=ρ0c0，两行严格退化为原式(12)。
  const jk0: Cx = cx(0, k0);
  const z0 = rho0 * c0v;
  const beta = cdiv(cmul(kc, zc), cx(z0, 0));
  const gamma = cdiv(cmulNum(kc, z0), zc);
  if (!beta || !gamma) return null;
  const jBeta = cmul(cx(0, 1), beta);
  const jGamma = cmul(cx(0, 1), gamma);
  const zero = cx(0, 0);
  const m: Mat = [
    [zero, cmulNum(jk0, -1), zero, zero],
    [cx(-jk0[0] - c1c[0], -jk0[1] - c1c[1]), zero, cx(c1c[0], c1c[1]), zero],
    [zero, zero, zero, cmulNum(jBeta, -1)],
    [cx(c2c[0], c2c[1]), zero, cx(-jGamma[0] - c2c[0], -jGamma[1] - c2c[1]), zero],
  ];
  const A = m.map((row) => row.map((c) => cx(c[0] * Lc, c[1] * Lc)));

  // 式(13)：Φ = exp(A·Lc)
  const Phi = expm(A);
  const phi11: Mat = [
    [Phi[0][0], Phi[0][1]],
    [Phi[1][0], Phi[1][1]],
  ];
  const phi12: Mat = [
    [Phi[0][2], Phi[0][3]],
    [Phi[1][2], Phi[1][3]],
  ];
  const phi21: Mat = [
    [Phi[2][0], Phi[2][1]],
    [Phi[3][0], Phi[3][1]],
  ];
  const phi22: Mat = [
    [Phi[2][2], Phi[2][3]],
    [Phi[3][2], Phi[3][3]],
  ];

  // 式(14)：T_cav = Φ11 − Φ12[:,1]·Φ21[2,:]/Φ22[2,1]
  // 腔体两端刚性（w2 = 0），由「w2(L) = 0」这一行解出 p2(0)：
  //   p2(0) = −Φ21[2,:]·[p1(0), w1(0)] / Φ22[2,1]
  // 式中下标按文档的 1 基记法：Φ12[:,1] 为第 1 列（p2 列），Φ21[2,:] 为第 2 行，
  // Φ22[2,1] 为第 2 行第 1 列，换算到 0 基分别为 [i][0]、[1][j]、[1][0]。
  const den = phi22[1][0];
  const inv = cdiv(cx(1, 0), den);
  if (!inv) return null;
  const cavity: Mat = [
    [cx(0, 0), cx(0, 0)],
    [cx(0, 0), cx(0, 0)],
  ];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      // Φ12[i][0] · Φ21[1][j] / Φ22[1][0]
      const num: Cx = [
        phi12[i][0][0] * phi21[1][j][0] - phi12[i][0][1] * phi21[1][j][1],
        phi12[i][0][0] * phi21[1][j][1] + phi12[i][0][1] * phi21[1][j][0],
      ];
      const corr: Cx = [num[0] * inv[0] - num[1] * inv[1], num[0] * inv[1] + num[1] * inv[0]];
      cavity[i][j] = [phi11[i][j][0] - corr[0], phi11[i][j][1] - corr[1]];
    }
  }
  return { sigma, alpha0, xi, kc, zc, fillMode: g.fillMode, cavity };
}

/** 式(16)：直管段（长度 L 的隔板段）传递矩阵 */
function ductMatrix(L: number, k0: number): Mat {
  const c = Math.cos(k0 * L);
  const s = Math.sin(k0 * L);
  return [
    [cx(c, 0), cx(0, s)],
    [cx(0, s), cx(c, 0)],
  ];
}

/** 全模型：多腔串联 → 2×2 总传递矩阵与第 1 腔中间量 */
function cascade(f: number, v: Record<string, number>): { T: Mat; ct: CavityAt } | null {
  const n = Math.round(v.n ?? 0);
  if (!(n >= 1)) return null;
  const p: CommonParams = { din: v.din, tw: v.tw, rho0: v.rho0, c0v: v.c0v, M1: v.M1, R0: v.R0 };
  const geoms = geomsOf(v, n);
  const mats: Mat[] = [];
  let first: CavityAt | null = null;
  for (const g of geoms) {
    const at = cavityAt(f, p, g);
    if (!at) return null;
    if (!first) first = at;
    mats.push(at.cavity);
  }

  const k0 = (2 * Math.PI * f) / v.c0v;
  // 式(15)：T = T_n·T_duct(c_t)·T_n−1·…·T_duct(c_t)·T_1
  // （Φ = exp(A·Lc) 为「入口 → 出口」的映射，故总矩阵按腔序倒序左乘）
  let T: Mat = mats[mats.length - 1];
  for (let i = mats.length - 2; i >= 0; i--) {
    if (v.ct > 0) T = matMul(T, ductMatrix(v.ct, k0));
    T = matMul(T, mats[i]);
  }
  return { T, ct: first! };
}

/** 式(18)：TL = 20lg(|T11 + T12 + T21 + T22|/2) */
function tlOf(T: Mat): number {
  const sum: Cx = [
    T[0][0][0] + T[0][1][0] + T[1][0][0] + T[1][1][0],
    T[0][0][1] + T[0][1][1] + T[1][0][1] + T[1][1][1],
  ];
  const mag = Math.hypot(sum[0], sum[1]) / 2;
  if (!(mag > 1e-300)) return NaN;
  return 20 * Math.log10(mag);
}

/** 按 Δf 等步长扫描 [f_min, f_max] 的 TL 曲线（点数超过 2000 时自动放大步长，保证覆盖全频段） */
function sampleCurve(v: Record<string, number>): CurvePoint[] {
  const { fmin, fmax } = v;
  if (!(fmax > fmin) || !(fmin >= 0)) return [];
  const span = fmax - fmin;
  let step = v.df > 0 ? v.df : 10;
  if (span / step > 2000) step = span / 2000;
  const count = Math.max(1, Math.round(span / step));
  const points: CurvePoint[] = [];
  for (let i = 0; i <= count; i++) {
    const f = fmin + i * step;
    if (f > fmax + 1e-9) break;
    const r = cascade(f, v);
    if (!r) continue;
    const y = tlOf(r.T);
    if (Number.isFinite(y)) points.push({ x: f, y });
  }
  return points;
}

/** 逐腔输入字段的最大腔数（沿用界面既有 3~6 腔范围） */
const CAVITY_MAX = 6;

/**
 * 逐腔单独输入：长度、腔外径、开孔直径、开孔数量。
 * 腔数 n 增大后依次展开（showIf），n 之外的腔输入不参与计算。
 * 默认值建议取值（典型 5 腔算例）：L_c = 8/10/13/17/23.8 mm，
 * d_out = 69 mm，d_h = 3.1 mm，n_h = 36。
 */
const CAVITY_LC_DEFAULT = [8, 10, 13, 17, 23.8, 20];
const cavityInputs: ParamSpec[] = [];
for (let i = 1; i <= CAVITY_MAX; i++) {
  cavityInputs.push(
    {
      key: `Lc${i}`, label: `腔${i} 长度`, symbol: `L_c${i}`, unit: 'mm', unitGroup: 'length',
      default: CAVITY_LC_DEFAULT[i - 1], min: 6, max: 50, required: true, showIf: { key: 'n', min: i },
      description: `第 ${i} 腔沿轴向的宽度，建议范围 0.006~0.050 m，属设计变量；建议取值 ${CAVITY_LC_DEFAULT[i - 1]} mm`,
    },
    {
      key: `dout${i}`, label: `腔${i} 外径`, symbol: `d_out${i}`, unit: 'mm', unitGroup: 'length',
      default: 69, min: 52, max: 160, required: true, showIf: { key: 'n', min: i },
      description: `第 ${i} 腔的腔体外径，建议范围 1.3~2.0 倍主管内径；建议取值 69 mm`,
    },
    {
      key: `dh${i}`, label: `腔${i} 开孔直径`, symbol: `d_h${i}`, unit: 'mm', unitGroup: 'length',
      default: 3.1, min: 2, max: 4, required: true, showIf: { key: 'n', min: i },
      description: `第 ${i} 腔的单孔直径，建议范围 0.002~0.004 m，属设计变量；建议取值 3.1 mm`,
    },
    {
      key: `nh${i}`, label: `腔${i} 覆盖区开孔数量`, symbol: `n_h,c${i}`, unit: '个',
      default: 36, min: 1, max: 1000, required: true, showIf: { key: 'n', min: i },
      description: `第 ${i} 腔实际包覆区域内的穿孔数；局部包覆时只统计覆盖区内的孔，不得直接沿用全周孔数`,
    },
    {
      key: `theta${i}`, label: `腔${i} 包覆角`, symbol: `θ${i}`, unit: '°',
      default: 360, min: 1, max: 360, required: true, showIf: { key: 'n', min: i },
      description: `360° 为全周腔，小于 360° 为局部腔；局部腔按 θ 同步修正耦合弧长、环形扇区面积和穿孔率。θ<90° 时一维结果仅供趋势判断`,
    },
    {
      key: `fillMode${i}`, label: `腔${i} 填充与模型`, symbol: `fill${i}`, unit: '-', kind: 'select',
      options: [
        { label: '空腔（不填充）', value: 0 },
        { label: '全填吸音棉 — Delany–Bazley 简化模型', value: 1 },
        { label: '全填吸音棉 — JCA 五参数模型', value: 2 },
      ],
      default: 0, required: true, showIf: { key: 'n', min: i },
      description: '各腔独立选择；仅支持全填等效流体模型，局部填棉或护面板组合结构需另行校核',
    },
    {
      key: `flowRes${i}`, label: `腔${i} 吸音棉流阻率`, symbol: `σ_f${i}`, unit: 'Pa·s/m²',
      default: 10000, min: 100, max: 1000000, required: true, showIf: [{ key: 'n', min: i }, { key: `fillMode${i}`, min: 1 }],
      description: 'DB 与 JCA 共用参数，应由供应商数据或实测获得；默认 10000 仅为界面示例，不代表实际吸音棉',
    },
    {
      key: `porosity${i}`, label: `腔${i} 吸音棉孔隙率`, symbol: `φ${i}`, unit: '-',
      default: 0.98, min: 0.05, max: 1, required: true, showIf: [{ key: 'n', min: i }, { key: `fillMode${i}`, min: 2 }],
      description: 'JCA 参数：开孔体积分数，0<φ≤1',
    },
    {
      key: `tortuosity${i}`, label: `腔${i} 吸音棉曲折度`, symbol: `α∞${i}`, unit: '-',
      default: 1.05, min: 1, max: 10, required: true, showIf: [{ key: 'n', min: i }, { key: `fillMode${i}`, min: 2 }],
      description: 'JCA 参数：高频曲折度 α∞≥1',
    },
    {
      key: `lambdaV${i}`, label: `腔${i} 黏性特征长度`, symbol: `Λ${i}`, unit: 'mm', unitGroup: 'length',
      default: 0.1, min: 0.001, max: 10, required: true, showIf: [{ key: 'n', min: i }, { key: `fillMode${i}`, min: 2 }],
      description: 'JCA 参数：黏性特征长度 Λ；默认 0.1 mm 仅为示例',
    },
    {
      key: `lambdaT${i}`, label: `腔${i} 热特征长度`, symbol: `Λ′${i}`, unit: 'mm', unitGroup: 'length',
      default: 0.15, min: 0.001, max: 10, required: true, showIf: [{ key: 'n', min: i }, { key: `fillMode${i}`, min: 2 }],
      description: 'JCA 参数：热特征长度 Λ′；默认 0.15 mm 仅为示例',
    },
  );
}

/**
 * 逐腔穿孔率输出：σ_i = n_h,i·d_h,i²/(4·d_in·L_c,i)（式1），
 * 每个腔的 σ_i 直接乘入该腔的耦合项 σ_i·P/(S·ξ)（式8/10/12）。
 * 腔数之外的腔不参与计算，结果区与符号说明表按 showIf 隐藏对应行。
 */
const cavitySigmaOutputs: OutputSpec[] = Array.from({ length: CAVITY_MAX }, (_, k) => ({
  key: `sigma${k + 1}`,
  label: `穿孔率（腔${k + 1}）`,
  symbol: `σ${k + 1}`,
  unit: '-',
  group: '各腔穿孔率',
  showIf: { key: 'n', min: k + 1 },
  description: `第 ${k + 1} 腔的穿孔率 σ = n_h·d_h²/(4·d_in·L_c)（式1），用于该腔的穿孔阻抗修正与耦合项（式8/10/12）`,
}));

/**
 * 逐腔端部修正系数输出：α0,i 只由该腔自身穿孔率 σ_i 决定（式5，与频率无关），
 * 直接进入该腔穿孔阻抗 ξ_i 的虚部 j·k0(t_w + α0,i·d_h)（式3/4）。
 * 腔数之外的腔不参与计算，结果区与符号说明表按 showIf 隐藏对应行。
 */
const cavityAlphaOutputs: OutputSpec[] = Array.from({ length: CAVITY_MAX }, (_, k) => ({
  key: `alpha${k + 1}`,
  label: `端部修正系数（腔${k + 1}）`,
  symbol: `α0${k + 1}`,
  unit: '-',
  group: '各腔端部修正',
  showIf: { key: 'n', min: k + 1 },
  description: `第 ${k + 1} 腔采用 Sullivan–Crocker 基准 α=0.75；V1.5 已废止旧 α0(σ) 多项式`,
}));

/** 各腔等效几何输出：用于核对局部包覆的 Pc、Sc、σc 是否一致 */
const cavityCoverageOutputs: OutputSpec[] = Array.from({ length: CAVITY_MAX }, (_, k) => ([
  {
    key: `epsilon${k + 1}`, label: `周向覆盖率（腔${k + 1}）`, symbol: `ε${k + 1}`, unit: '-',
    group: '各腔等效几何', showIf: { key: 'n', min: k + 1 }, description: 'ε=θ/(2π)，全周为 1',
  },
  {
    key: `pc${k + 1}`, label: `耦合弧长（腔${k + 1}）`, symbol: `P_c${k + 1}`, unit: 'm', unitGroup: 'lengthMeter',
    group: '各腔等效几何', showIf: { key: 'n', min: k + 1 }, description: 'P_c=θd_i/2；全周时等于 πd_i',
  },
  {
    key: `sc${k + 1}`, label: `腔体有效面积（腔${k + 1}）`, symbol: `S_c${k + 1}`, unit: 'm²', unitGroup: 'area',
    group: '各腔等效几何', showIf: { key: 'n', min: k + 1 }, description: '环形扇区 S_c=θ(d_o²−d_i²)/8；全周时等于 π(d_o²−d_i²)/4',
  },
])).flat();

/** 各腔复波数与特性阻抗，在示例频率 √(fmin·fmax) 处输出 */
const cavityMediumOutputs: OutputSpec[] = Array.from({ length: CAVITY_MAX }, (_, k) => ([
  {
    key: `fillModeOut${k + 1}`, label: `填充模型（腔${k + 1}）`, symbol: `fill${k + 1}`, unit: '-',
    group: '各腔吸音棉模型', showIf: { key: 'n', min: k + 1 }, description: '0=空腔，1=全填 Delany–Bazley，2=全填 JCA',
  },
  {
    key: `kcRe${k + 1}`, label: `复波数实部（腔${k + 1}）`, symbol: `Re(k_c${k + 1})`, unit: 'rad/m',
    group: '各腔吸音棉模型', showIf: { key: 'n', min: k + 1 }, description: '示例频率处的相位常数',
  },
  {
    key: `kcIm${k + 1}`, label: `复波数虚部（腔${k + 1}）`, symbol: `Im(k_c${k + 1})`, unit: 'rad/m',
    group: '各腔吸音棉模型', showIf: { key: 'n', min: k + 1 }, description: '采用 exp(jωt) 约定，衰减传播时通常为负值',
  },
  {
    key: `zcRe${k + 1}`, label: `特性阻抗实部（腔${k + 1}）`, symbol: `Re(Z_c${k + 1})`, unit: 'Pa·s/m',
    group: '各腔吸音棉模型', showIf: { key: 'n', min: k + 1 }, description: '腔体等效流体特性阻抗实部',
  },
  {
    key: `zcIm${k + 1}`, label: `特性阻抗虚部（腔${k + 1}）`, symbol: `Im(Z_c${k + 1})`, unit: 'Pa·s/m',
    group: '各腔吸音棉模型', showIf: { key: 'n', min: k + 1 }, description: '腔体等效流体特性阻抗虚部',
  },
])).flat();

export const multiCavitySilencer: FormulaSpec = {
  id: 'acoustics.muffler.multiCavity',
  version: '1.2.0',
  status: 'published',
  domain: 'acoustics',
  subsystem: '消声器',
  title: '★多腔穿孔消音器',
  summary:
    '依据《多腔穿孔消音器理论计算 V1.5》的一维传递矩阵模型，支持全周/局部/混合包覆及逐腔空腔、全填吸音棉设置。吸音棉可选 Delany–Bazley 简化模型或 JCA 五参数模型，填棉腔使用复波数与复特性阻抗重建矩阵。局部、错位及高频结果需三维模型或试验校核。',
  tags: ['多腔', '穿孔', '消声器', '消音器', '传递损失', 'TL', 'TMM', '吸音棉', 'Delany-Bazley', 'JCA', '局部包覆', 'NVH'],
  description:
    '多腔穿孔消音器采用状态 [p,ρ0c0u] 的一维传递矩阵。全周/局部/混合包覆逐腔使用自身 P_c、S_c、σ_c 构造 4×4 状态矩阵。每腔可独立选择空腔、全填 Delany–Bazley 或全填 JCA：DB 输入流阻率，JCA 输入流阻率、孔隙率、曲折度、黏性与热特征长度。填棉腔通过 k_c、Z_c 修改腔体支路传播项，主管支路仍使用空气参数，再与各腔按轴向级联。空腔时 k_c=k0、Z_c=ρ0c0，严格退化为原模型。结果包含 TL 曲线、频带能量平均、高阶模态截止频率及各腔复波数/复特性阻抗。',
  inputs: [
    { key: 'din', label: '主管内径', symbol: 'd_in', unit: 'mm', unitGroup: 'length', default: 41.6, min: 40, max: 80, required: true, description: '主管（穿孔段）内径，建议范围 0.040~0.080 m；建议取值 41.6 mm' },
    { key: 'tw', label: '穿孔壁厚（孔深）', symbol: 't_w', unit: 'mm', unitGroup: 'length', default: 2.8, min: 1.5, max: 3, required: true, description: '穿孔板厚度，即孔的有效深度，建议范围 0.0015~0.003 m；建议取值 2.8 mm' },
    { key: 'n', label: '腔数', symbol: 'n', unit: '个', default: 5, min: 3, max: 6, required: true, description: '串联腔体数量，建议范围 3~6；建议取值 5 腔，改动后下方逐腔输入按腔数依次展开' },
    ...cavityInputs,
    { key: 'ct', label: '隔板厚度', symbol: 'c_t', unit: 'mm', unitGroup: 'length', default: 2, min: 1, max: 3, required: true, description: '相邻腔之间的隔板（环形叶片）厚度，按式(16)作为直管段插入，建议范围 0.001~0.003 m；建议取值 2 mm' },
    { key: 'rho0', label: '空气密度', symbol: 'ρ0', unit: 'kg/m³', unitGroup: 'density', default: 1.205, min: 0, required: true, description: '常温常压空气密度，建议取值 1.205 kg/m³（20℃）' },
    { key: 'c0v', label: '空气声速', symbol: 'c0', unit: 'm/s', default: 343, min: 0, required: true, description: '常温常压声速，建议取值 343 m/s（20℃）' },
    { key: 'M1', label: '主管马赫数', symbol: 'M1', unit: '-', default: 0, min: 0, max: 0.15, required: true, description: '主管流速马赫数，建议范围 0~0.15；建议取值 0（无气流，按式3），有气流时按式(4)~式(6)计算' },
    { key: 'R0', label: '孔口线性声阻', symbol: 'R0', unit: '-', default: 0.006, min: 0, required: true, description: 'Sullivan–Crocker 基准取 6×10⁻³；有流或高精度场景应通过试验重新标定' },
    { key: 'fmin', label: '频率最小值', symbol: 'f_min', unit: 'Hz', default: 100, min: 0, required: true, description: 'TL 曲线扫描下限，建议取值 100 Hz' },
    { key: 'fmax', label: '频率最大值', symbol: 'f_max', unit: 'Hz', default: 5000, min: 0, required: true, description: 'TL 曲线扫描上限，建议取值 5000 Hz' },
    { key: 'df', label: '频率步长', symbol: 'Δf', unit: 'Hz', default: 10, min: 1, required: true, description: '频率扫描步长，建议范围 5~10 Hz' },
  ],
  outputs: [
    { key: 'tl_avg', label: '频带能量平均传递损失', symbol: 'TL_band', unit: 'dB', primary: true, group: '声学特性', description: '10lg[平均(10^(TL_i/10))]；V1.5 要求频带评价使用能量平均，不再使用算术平均' },
    { key: 'tl_max', label: '最大传递损失', symbol: 'TL_max', unit: 'dB', primary: true, group: '声学特性', description: '扫描频段内 TL 的最大值（峰值），不应单独作为高频验收指标' },
    { key: 'f_peak', label: '峰值频率', symbol: 'f_p', unit: 'Hz', group: '声学特性', description: 'TL 峰值对应的频率' },
    { key: 'fc1', label: '一阶高阶模态截止频率', symbol: 'f_c1', unit: 'Hz', group: '适用范围', description: 'f_c1≈1.84c_eff/(πD_o)；空腔 c_eff=c0，填棉腔按示例频率的 ω/Re(k_c) 估算，取各腔最小值；接近或超过时应改用三维 FEM/BEM' },
    { key: 'fmax_fc1', label: '扫描上限 / 截止频率', symbol: 'f_max/f_c1', unit: '-', group: '适用范围', description: '超过 0.8 时平面波假设开始不可靠；超过 1 时当前 TL 曲线仅作趋势参考' },
    ...cavitySigmaOutputs,
    ...cavityAlphaOutputs,
    ...cavityCoverageOutputs,
    ...cavityMediumOutputs,
    { key: 'xi_re', label: '穿孔阻抗实部（腔1/示例频率）', symbol: 'Re ξ', unit: '-', group: '中间量', description: '示例频率 √(f_min·f_max) 处第 1 腔穿孔比声阻抗的实部（式3/式4）' },
    { key: 'xi_im', label: '穿孔阻抗虚部（腔1/示例频率）', symbol: 'Im ξ', unit: '-', group: '中间量', description: '示例频率 √(f_min·f_max) 处第 1 腔穿孔比声阻抗的虚部（式3/式4）' },
    { key: 'k0', label: '波数（示例频率）', symbol: 'k0', unit: '1/m', group: '中间量', description: 'k0 = 2πf/c0（式2），随频率线性变化；此处为示例频率 √(f_min·f_max) 处的值。求解时每个频率采样点都重新计算 k0，并用于该点的 ξ_i、A 与 Φ' },
  ],
  latex: [
    { label: '全周与局部穿孔率', tex: '\\sigma_i=\\frac{n_{h,i}d_{h,i}^2}{4d_iL_{c,i}};\\qquad \\varepsilon_i=\\frac{\\theta_i}{2\\pi},\\quad \\sigma_{c,i}=\\frac{n_{h,c,i}d_{h,i}^2}{4\\varepsilon_i d_iL_{c,i}}' },
    { label: '局部包覆等效几何', tex: 'P_{c,i}=\\frac{\\theta_i d_i}{2},\\qquad S_{c,i}=\\frac{\\theta_i(d_{o,i}^2-d_i^2)}{8}' },
    { label: '波数与穿孔半径', tex: 'r_h = \\frac{d_h}{2},\\qquad k_0 = \\frac{2\\pi f}{c_0}' },
    {
      label: '穿孔比声阻抗（M1 = 0 / M1 > 0）',
      tex: '\\xi_i = R_0 + j k_0\\left(t_w + \\alpha_{0,i}\\,d_h\\right);\\qquad \\xi_i = R_0 + 0.48\\left|k_0 r_h - M_1\\right| + j k_0\\left(t_w + C_G\\,\\alpha_{0,i}\\,d_h\\right)',
    },
    {
      label: 'Sullivan–Crocker 基准与 CG',
      tex: 'R_0=6\\times10^{-3},\\qquad \\alpha=0.75,\\qquad C_G = \\frac{12}{k_0 r_h/M_1 - 1}\\;(k_0 r_h \\le M_1),\\; C_G = 1\\;(k_0 r_h > M_1)',
    },
    {
      label: 'Delany–Bazley 全填模型',
      tex: 'X=\\frac{\\rho_0 f}{\\sigma_f},\\quad Z_c=\\rho_0c_0[1+0.0571X^{-0.754}-j0.087X^{-0.732}],\\quad k_c=k_0[1+0.0978X^{-0.700}-j0.189X^{-0.595}]',
    },
    {
      label: 'JCA 全填模型',
      tex: '\\rho_{eq}=\\rho_0\\alpha_\\infty[1+\\frac{\\sigma_f\\phi}{j\\omega\\rho_0\\alpha_\\infty}\\sqrt{1+\\frac{j4\\alpha_\\infty^2\\eta\\rho_0\\omega}{\\sigma_f^2\\Lambda^2\\phi^2}}],\\quad K_{eq}=\\frac{\\gamma P_0}{\\gamma-\\frac{\\gamma-1}{1+\\frac{8\\eta}{j\\Lambda^{\\prime 2}Pr\\omega\\rho_0}\\sqrt{1+\\frac{j\\rho_0\\omega Pr\\Lambda^{\\prime 2}}{16\\eta}}}},\\quad k_c=\\omega\\sqrt{\\rho_{eq}/K_{eq}},\\quad Z_c=\\sqrt{\\rho_{eq}K_{eq}}',
    },
    {
      label: '空腔/填棉统一腔体支路',
      tex: '\\beta_c=\\frac{k_cZ_c}{\\rho_0c_0},\\quad \\gamma_c=\\frac{k_c\\rho_0c_0}{Z_c},\\quad \\frac{dp_2}{dx}=-j\\beta_cw_2,\\quad \\frac{dw_2}{dx}=-j\\gamma_cp_2+\\sigma_i\\frac{P_2}{S_2\\xi_i}(p_1-p_2)',
    },
    {
      label: '主管支路与穿孔耦合',
      tex: '\\frac{dp_1}{dx} = -jk_0 w_1,\\quad \\frac{dw_1}{dx} = -jk_0 p_1 - \\sigma_i\\frac{P_1}{S_1\\xi_i}(p_1 - p_2)',
    },
    {
      label: '耦合周界与面积',
      tex: 'P_1=P_2=P_{c,i},\\qquad S_1=\\frac{\\pi d_i^2}{4},\\qquad S_2=S_{c,i}',
    },
    {
      label: '系统矩阵与传播矩阵',
      tex: 'A = \\begin{bmatrix} 0 & -jk_0 & 0 & 0 \\\\ -jk_0 - \\sigma_i\\frac{P_1}{S_1\\xi_i} & 0 & \\sigma_i\\frac{P_1}{S_1\\xi_i} & 0 \\\\ 0 & 0 & 0 & -j\\beta_c \\\\ \\sigma_i\\frac{P_2}{S_2\\xi_i} & 0 & -j\\gamma_c - \\sigma_i\\frac{P_2}{S_2\\xi_i} & 0 \\end{bmatrix},\\qquad \\Phi = e^{A L_c} = \\begin{bmatrix} \\Phi_{11} & \\Phi_{12} \\\\ \\Phi_{21} & \\Phi_{22} \\end{bmatrix}',
    },
    {
      label: '单腔传递矩阵',
      tex: 'T_{cav} = \\Phi_{11} - \\frac{\\Phi_{12}[:,1]\\,\\Phi_{21}[2,:]}{\\Phi_{22}[2,1]}',
    },
    {
      label: '多腔串联与直管段',
      tex: 'T = T_n T_{n-1} \\cdots T_1,\\qquad T_{duct} = \\begin{bmatrix} \\cos k_0L & j\\sin k_0L \\\\ j\\sin k_0L & \\cos k_0L \\end{bmatrix},\\qquad T_{area} = \\begin{bmatrix} 1 & 0 \\\\ 0 & S_a/S_b \\end{bmatrix}',
    },
    {
      label: '传递损失与频带能量平均',
      tex: 'TL(f) = 20\\lg\\frac{\\left|T_{11} + T_{12} + T_{21} + T_{22}\\right|}{2},\\qquad TL_{band}=10\\lg\\left[\\frac1N\\sum_i10^{TL_i/10}\\right]',
    },
    {
      label: '高阶模态截止频率',
      tex: 'f_{c1}\\approx\\min_i\\frac{1.84c_{eff,i}}{\\pi d_{o,i}},\\qquad c_{eff,i}=\\frac{\\omega}{\\operatorname{Re}(k_{c,i})}',
    },
  ],
  diagram: MULTI_CAVITY_DIAGRAM,
  sensitivity: false,
  assumptions: [
    '模型来源为《多腔穿孔消音器理论计算 V1.5》（2026-11-30）。全周规整结构采用 Sullivan–Crocker / Munjal 一维 TMM，作为低频设计基准',
    'V1.5 明确废止 V1.2 的 α0(σ) 多项式：该式缺乏可核验出处。本实现采用 Sullivan–Crocker 基准 R0=6×10⁻³、α=0.75；需要更高精度时应换用 Melling/Mechel 模型并以试验标定',
    '局部包覆采用等效一维工程近似，不是精确闭式解。耦合弧长 P_c、有效腔体面积 S_c 与局部穿孔率 σ_c 必须按同一包覆角同步修正；当前 S_c 公式适用于环形扇区，矩形侧盒或异形腔不能直接套用',
    '开孔数量 n_h,c 是腔体实际覆盖区域内的孔数。若全周均匀穿孔而腔体仅覆盖 θ，应先取 n_h,c=ε·n_h,total；局部开孔密度不同则按实际数量输入',
    '混合包覆逐腔建矩阵、逐段级联，不对全周与局部腔的 P、S、σ 取平均；各腔之间假定由完整刚性隔板分开',
    '周向错位、径向偏置和轴向连通未在本一维模型中直接求解。θ<90°、e/r_o>0.1、隔板开孔或腔体连通时，结果仅供低频趋势判断，最终需三维 FEM/BEM 或两负载试验',
    'f_c1≈1.84c_eff/(πD_o)，逐腔计算并取最小值；填棉腔的 c_eff 按示例频率等效声速 ω/Re(k_c) 估算。f_max>0.8f_c1 时平面波假设逐渐失效；超过 f_c1 后不应将单频峰谷直接用于定稿',
    '频带平均传递损失使用能量平均 10lg[平均(10^(TL_i/10))]，不是算术平均；高频工程评价建议进一步使用 1/3 倍频程、三维模态或 SEA',
    '每腔可独立选择空腔、全填 Delany–Bazley 或全填 JCA。填棉按刚性骨架等效流体处理，仅修改腔体支路 k_c、Z_c；主管仍使用空气 k0、ρ0c0，界面按压力连续与体积流量连续耦合',
    'Delany–Bazley 是经验模型，适用于其适用范围内的纤维材料，X=ρ0f/σf 通常在约 0.01~1 区间；超出范围、热压棉/泡沫/膜复合材料或高精度设计应改用 JCA 或实测标定',
    'JCA 使用五参数 σf、φ、α∞、Λ、Λ′；默认参数仅用于界面演示，不能代替供应商物性或实测值。空气辅助常数按 20℃ 标准大气压取 η=1.81×10⁻⁵ Pa·s、Pr=0.71、γ=1.4、P0=101325 Pa',
    '全填仅指该腔环形体积被均匀材料完全填充。局部填棉、多层不同孔隙率、带护面板或固体骨架显著振动时，需使用相应耦合模型或三维试验校核',
    '本版仍不包含 V1.5 第 7 章的三维环形/扇区模态、模态耦合与 SEA；高频或强非对称填棉结构不能仅凭一维结果定稿',
    '有流项 0.48|k0r_h−M1| 与 C_G 是经验修正，不是普适理论式；有流工况建议采用 Rao–Munjal、Ji 等试验标定模型或台架数据重新标定',
    '相邻腔以隔板厚度 c_t 对应的直管段连接；状态统一为 [p,ρ0c0u]，TL 使用归一化四端公式，不能与 [p,U] 状态下的公式混用',
    'R0 很小时共振阻尼弱，单频峰值对频率步长敏感；工程判断应结合频带能量平均、最小 TL 与实测数据，而不是只看峰值',
  ],
  solve(v) {
    const empty = { tl_avg: NaN, tl_max: NaN, f_peak: NaN, fc1: NaN, fmax_fc1: NaN, xi_re: NaN, xi_im: NaN };
    const n = Math.round(v.n ?? 0);
    if (!(n >= 1) || !(v.din > 0) || !(v.tw > 0)) return empty;
    const geoms = geomsOf(v, n);
    if (geoms.some((g) => !(g.Lc > 0) || !(g.dout > v.din) || !(g.dh > 0) || !(g.nh > 0) || !(g.theta > 0) || g.theta > 2 * Math.PI + 1e-12)) return empty;

    const pts = sampleCurve(v);
    let tl_avg = NaN;
    let tl_max = NaN;
    let f_peak = NaN;
    if (pts.length > 0) {
      let best = pts[0];
      let energySum = 0;
      for (const p of pts) {
        energySum += Math.pow(10, p.y / 10);
        if (p.y > best.y) best = p;
      }
      tl_max = best.y;
      f_peak = best.x;
      // V1.5：频带 TL 用能量平均，不能用单频 dB 的算术平均
      tl_avg = 10 * Math.log10(energySum / pts.length);
    }
    // 示例频率处中间量；填棉腔按该频率的等效声速 c_eff=ω/Re(kc) 估算截止频率
    const fSample = Math.sqrt(Math.max(v.fmin, 1) * Math.max(v.fmax, 1));
    const fc1 = Math.min(...geoms.map((g) => {
      const medium = porousMediumAt(fSample, g, v.rho0, v.c0v);
      const cEff = medium && medium.kc[0] > 0 ? (2 * Math.PI * fSample) / medium.kc[0] : NaN;
      return (1.84 * cEff) / (Math.PI * g.dout);
    }));
    const p: CommonParams = { din: v.din, tw: v.tw, rho0: v.rho0, c0v: v.c0v, M1: v.M1, R0: v.R0 };
    const at = cavityAt(fSample, p, geoms[0]);

    const out: Record<string, number> = {
      tl_avg,
      tl_max,
      f_peak,
      fc1,
      fmax_fc1: fc1 > 0 ? v.fmax / fc1 : NaN,
      xi_re: at ? at.xi[0] : NaN,
      xi_im: at ? at.xi[1] : NaN,
      // 波数 k0 = 2πf/c0（式2），示例频率处的取值；每个频率采样点都会重新计算
      k0: (2 * Math.PI * fSample) / Math.max(v.c0v, 1e-12),
    };
    // 逐腔输出 V1.5 的 σ_c、α、ε、P_c、S_c，便于核对局部几何一致性
    geoms.forEach((g, i) => {
      const coverage = coverageOf(g, v.din);
      out[`sigma${i + 1}`] = coverage?.sigma ?? NaN;
      out[`alpha${i + 1}`] = END_CORRECTION;
      out[`epsilon${i + 1}`] = coverage?.epsilon ?? NaN;
      out[`pc${i + 1}`] = coverage?.Pc ?? NaN;
      out[`sc${i + 1}`] = coverage?.Sc ?? NaN;
      const medium = porousMediumAt(fSample, g, v.rho0, v.c0v);
      out[`fillModeOut${i + 1}`] = g.fillMode;
      out[`kcRe${i + 1}`] = medium?.kc[0] ?? NaN;
      out[`kcIm${i + 1}`] = medium?.kc[1] ?? NaN;
      out[`zcRe${i + 1}`] = medium?.zc[0] ?? NaN;
      out[`zcIm${i + 1}`] = medium?.zc[1] ?? NaN;
    });
    return out;
  },
  curve: {
    label: '传递损失 TL 曲线',
    xLabel: 'Frequency (Hz)',
    yLabel: 'TL (dB)',
    compute(v) {
      return sampleCurve(v);
    },
  },
  // 基准值由本实现按 V1.5 公式逐项核算；局部/高频工程应用仍需三维与试验校核
  benchmarks: [
    {
      name: 'V1.5 全周基准（郭荣论文参数：d_in=41.6mm, d_out=69mm, d_h=3.1mm, n_h=36, t_w=2.8mm, n=5, L_c=8/10/13/17/23.8mm, c_t=2mm, M1=0）',
      input: {
        din: 0.0416, tw: 0.0028, n: 5,
        Lc1: 0.008, Lc2: 0.01, Lc3: 0.013, Lc4: 0.017, Lc5: 0.0238,
        dout1: 0.069, dout2: 0.069, dout3: 0.069, dout4: 0.069, dout5: 0.069,
        dh1: 0.0031, dh2: 0.0031, dh3: 0.0031, dh4: 0.0031, dh5: 0.0031,
        nh1: 36, nh2: 36, nh3: 36, nh4: 36, nh5: 36,
        ct: 0.002, rho0: 1.205, c0v: 343, M1: 0, R0: 0.006,
        fmin: 100, fmax: 5000, df: 10,
      },
      expect: {
        sigma1: 0.2598858173,
        sigma2: 0.2079086538,
        sigma3: 0.1599297337,
        sigma4: 0.1222992081,
        sigma5: 0.0873565772,
        alpha1: 0.75,
        alpha2: 0.75,
        alpha3: 0.75,
        alpha4: 0.75,
        alpha5: 0.75,
        epsilon1: 1,
        pc1: 0.1306902544,
        sc1: 0.0023801020,
        xi_re: 0.006,
        xi_im: 0.0663841838,
        k0: 12.9530114815,
        tl_avg: 31.67265414,
        tl_max: 47.37576372,
        f_peak: 2950,
        fc1: 2911.4744256,
      },
      tolerance: 5e-3,
      source: 'V1.5 式(2)~(20) 全周基准回归：R0=0.006、α=0.75，θ_i=360°。TL_band 为 491 点能量平均；f_c1=1.84×343/(π×0.069)=2911.47 Hz，扫描上限已超过截止频率，高频结果仅供趋势参考',
    },
    {
      name: '默认工况（无气流：4 腔各 L_c=20mm, d_out=60mm, d_h=3mm, n_h=40；d_in=40mm, t_w=2mm, c_t=2mm, M1=0, f∈[100,5000]Hz, Δf=10Hz）',
      input: {
        din: 0.04, tw: 0.002, n: 4,
        Lc1: 0.02, Lc2: 0.02, Lc3: 0.02, Lc4: 0.02,
        dout1: 0.06, dout2: 0.06, dout3: 0.06, dout4: 0.06,
        dh1: 0.003, dh2: 0.003, dh3: 0.003, dh4: 0.003,
        nh1: 40, nh2: 40, nh3: 40, nh4: 40,
        ct: 0.002, rho0: 1.205, c0v: 343, M1: 0, R0: 0.006,
        fmin: 100, fmax: 5000, df: 10,
      },
      expect: {
        sigma1: 0.1125,
        sigma2: 0.1125,
        sigma3: 0.1125,
        sigma4: 0.1125,
        xi_re: 0.006,
        xi_im: 0.0550502988,
        tl_avg: 88.54499233,
        tl_max: 109.0467985,
        f_peak: 2730,
        fc1: 3348.1955895,
      },
      tolerance: 5e-3,
      source: 'V1.5 全周回归算例：各腔 σ=0.1125，α=0.75；491 点 TL 能量平均 88.5450 dB、峰值 109.0468 dB @2730 Hz。能量平均会受高 TL 峰段主导，故同时保留峰值与频带曲线供判断',
    },
    {
      name: '有气流变工况（M1=0.08：3 腔各 L_c=30mm, d_out=80mm, d_h=4mm, n_h=30；d_in=50mm, t_w=2.5mm, c_t=1.5mm, f∈[100,4000]Hz）',
      input: {
        din: 0.05, tw: 0.0025, n: 3,
        Lc1: 0.03, Lc2: 0.03, Lc3: 0.03,
        dout1: 0.08, dout2: 0.08, dout3: 0.08,
        dh1: 0.004, dh2: 0.004, dh3: 0.004,
        nh1: 30, nh2: 30, nh3: 30,
        ct: 0.0015, rho0: 1.205, c0v: 343, M1: 0.08, R0: 0.006,
        fmin: 100, fmax: 4000, df: 10,
      },
      expect: {
        sigma1: 0.08,
        sigma2: 0.08,
        sigma3: 0.08,
        xi_re: 0.0332778954,
        xi_im: -0.5581720511,
        tl_avg: 2.1086884013,
        tl_max: 14.4050147373,
        f_peak: 2190,
        fc1: 2511.1466921,
      },
      tolerance: 5e-3,
      source: 'V1.5 式(5)(7) 有流经验修正回归：σ=0.08，R0=0.006、α=0.75；示例频率 √(100×4000)=632.46 Hz 处 ξ=0.033278−j0.558172。该经验模型需台架数据标定',
    },
    {
      name: '逐腔差异化（第 3 腔 L_c=35mm, d_h=4mm, n_h=50，其余腔按默认；验证 σ_i 与腔体一一对应）',
      input: {
        din: 0.04, tw: 0.002, n: 4,
        Lc1: 0.02, Lc2: 0.02, Lc3: 0.035, Lc4: 0.02,
        dout1: 0.06, dout2: 0.06, dout3: 0.06, dout4: 0.06,
        dh1: 0.003, dh2: 0.003, dh3: 0.004, dh4: 0.003,
        nh1: 40, nh2: 40, nh3: 50, nh4: 40,
        ct: 0.002, rho0: 1.205, c0v: 343, M1: 0, R0: 0.006,
        fmin: 100, fmax: 5000, df: 10,
      },
      expect: {
        sigma1: 0.1125,
        sigma2: 0.1125,
        sigma3: 0.1428571429,
        sigma4: 0.1125,
        tl_avg: 73.99915468,
        tl_max: 93.64635118,
        f_peak: 2730,
        fc1: 3348.1955895,
      },
      tolerance: 5e-3,
      source: 'V1.5 逐腔差异化回归：第 3 腔 σ=50×0.004²/(4×0.04×0.035)=0.142857，其余腔 0.1125；各腔均 θ=360°、α=0.75，用于验证几何参数不会跨腔混用',
    },
  ],
};
