/**
 * Feasibility experiment E3: do the promotion gates reject luck, and how much paper data do they need?
 *
 * Implements, in plain TypeScript with no dependency:
 *   - Probabilistic and Deflated Sharpe Ratio (Bailey & López de Prado, J. Portfolio Mgmt 40(5), 2014,
 *     doi:10.3905/jpm.2014.40.5.094), with the expected maximum of N trial Sharpe ratios;
 *   - Probability of Backtest Overfitting by combinatorially symmetric cross-validation (CSCV)
 *     (Bailey, Borwein, López de Prado & Zhu, J. Computational Finance 20(4), 2016, doi:10.21314/JCF.2016.322).
 * and checks them on synthetic strategy returns:
 *   A  N strategies with zero edge and fat tails (Student t, 3 d.o.f.): how often does the best one look
 *      significant by a naive single test, by the DSR, and what PBO does CSCV report?
 *   B  the same plus one strategy with a real per-period Sharpe ratio: how often do the gates pick it up?
 *   C  the number of independent paper outcomes needed before the DSR gate can pass, by true Sharpe and N.
 *
 * Synthetic data only. Deterministic (seeded).
 *   npx tsx agent/experiments/overfit-null.ts [--json out.json]
 */
import fs from "node:fs";
import path from "node:path";

// ── numerics ──────────────────────────────────────────────────────────────────────────────────
let seed = 20261204;
const uni = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) + 0.5) / 2 ** 32;
const gauss = () => Math.sqrt(-2 * Math.log(uni())) * Math.cos(2 * Math.PI * uni());
const chi2 = (k: number) => { let s = 0; for (let i = 0; i < k; i++) { const z = gauss(); s += z * z; } return s; };
const studentT = (df: number) => gauss() / Math.sqrt(chi2(df) / df) / Math.sqrt(df / (df - 2)); // unit variance

/** standard normal CDF (Abramowitz–Stegun 7.1.26 via erf) */
function Phi(x: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
/** inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9) */
function PhiInv(p: number) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
const EULER = 0.5772156649015329;

function moments(x: number[]) {
  const n = x.length, m = x.reduce((s, v) => s + v, 0) / n;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const v of x) { const d = v - m; m2 += d * d; m3 += d ** 3; m4 += d ** 4; }
  m2 /= n; m3 /= n; m4 /= n;
  return { mean: m, sd: Math.sqrt(m2), skew: m3 / m2 ** 1.5, kurt: m4 / (m2 * m2) };
}
const sharpe = (x: number[]) => { const { mean, sd } = moments(x); return sd > 0 ? mean / sd : 0; };

/** PSR: probability the true Sharpe exceeds sr0, given T observations with this skew and (non-excess) kurtosis. */
export function psr(x: number[], sr0: number) {
  const { mean, sd, skew, kurt } = moments(x);
  const sr = mean / sd, T = x.length;
  return Phi(((sr - sr0) * Math.sqrt(T - 1)) / Math.sqrt(1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
}
/** Expected maximum Sharpe of N independent zero-edge trials whose Sharpe estimates have variance v. */
export const expectedMaxSharpe = (N: number, v: number) => N <= 1 ? 0 : Math.sqrt(v) * ((1 - EULER) * PhiInv(1 - 1 / N) + EULER * PhiInv(1 - 1 / (N * Math.E)));
/** DSR: PSR against the expected maximum Sharpe of all N trials (the variance taken across the trials). */
export function dsr(best: number[], trialSharpes: number[]) {
  const m = trialSharpes.reduce((s, v) => s + v, 0) / trialSharpes.length;
  const v = trialSharpes.reduce((s, x) => s + (x - m) ** 2, 0) / (trialSharpes.length - 1);
  return psr(best, expectedMaxSharpe(trialSharpes.length, v));
}

function combinations(n: number, k: number): number[][] {
  const out: number[][] = [], cur: number[] = [];
  const rec = (start: number) => { if (cur.length === k) { out.push([...cur]); return; } for (let i = start; i < n; i++) { cur.push(i); rec(i + 1); cur.pop(); } };
  rec(0);
  return out;
}
/** PBO by CSCV: M[t][n] returns, S even blocks. Fraction of splits whose in-sample winner ranks at or below the OOS median. */
export function pbo(M: number[][], S = 10) {
  const T = M.length, N = M[0].length, size = Math.floor(T / S);
  const blocks = Array.from({ length: S }, (_, s) => M.slice(s * size, (s + 1) * size));
  let below = 0, total = 0;
  for (const is of combinations(S, S / 2)) {
    const inIS = new Set(is);
    const IS = blocks.filter((_, i) => inIS.has(i)).flat(), OOS = blocks.filter((_, i) => !inIS.has(i)).flat();
    const srIS = Array.from({ length: N }, (_, n) => sharpe(IS.map((r) => r[n])));
    const srOOS = Array.from({ length: N }, (_, n) => sharpe(OOS.map((r) => r[n])));
    const star = srIS.indexOf(Math.max(...srIS));
    const rank = srOOS.filter((v) => v < srOOS[star]).length + 1; // 1..N
    const w = rank / (N + 1);
    if (Math.log(w / (1 - w)) <= 0) below++;
    total++;
  }
  return below / total;
}

// ── scenarios ─────────────────────────────────────────────────────────────────────────────────
function scenario(N: number, T: number, trials: number, edge: number | null) {
  let naive = 0, dsrPass = 0, dsrPassTrue = 0, pboSum = 0;
  for (let k = 0; k < trials; k++) {
    const M = Array.from({ length: T }, () => Array.from({ length: N }, (_, n) => studentT(3) + (edge !== null && n === 0 ? edge : 0)));
    const cols = Array.from({ length: N }, (_, n) => M.map((r) => r[n]));
    const srs = cols.map(sharpe);
    const best = srs.indexOf(Math.max(...srs));
    if (psr(cols[best], 0) > 0.95) naive++;
    const d = dsr(cols[best], srs);
    if (d > 0.95) { dsrPass++; if (best === 0 && edge !== null) dsrPassTrue++; }
    pboSum += pbo(M, 10);
  }
  return { N, T, trials, truePerPeriodSharpe: edge, bestLooksSignificantNaive: naive / trials, dsrPasses: dsrPass / trials, dsrPassesOnTrueStrategy: edge === null ? null : dsrPassTrue / trials, meanPBO: Number((pboSum / trials).toFixed(3)) };
}

const A = [scenario(20, 250, 100, null), scenario(100, 500, 60, null)];
const B = [scenario(20, 250, 100, 0.2), scenario(100, 500, 60, 0.15)];
// C: outcomes needed so that (SR - SR0) * sqrt(T - 1) clears z_0.95 with 80 % power, SR0 = E[max of N] / sqrt(T - 1).
const C = [0.05, 0.1, 0.2, 0.3].map((sr) => ({
  truePerOutcomeSharpe: sr,
  ...Object.fromEntries([1, 10, 100, 1000].map((N) => [`N=${N}`, Math.ceil(((expectedMaxSharpe(N, 1) + PhiInv(0.95) + PhiInv(0.8)) / sr) ** 2 + 1)])),
}));

const result = { generatedAt: new Date().toISOString(), A_zeroEdge: A, B_oneRealStrategy: B, C_outcomesNeeded: C };
console.log(JSON.stringify(result, null, 2));
const j = process.argv.indexOf("--json");
if (j > 0) { fs.mkdirSync(path.dirname(process.argv[j + 1]), { recursive: true }); fs.writeFileSync(process.argv[j + 1], JSON.stringify(result, null, 2)); }
