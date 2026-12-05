/**
 * Small statistics kit for the evaluator: a seeded generator, moments, Student t, the cluster bootstrap.
 *
 * Independent of the generator on purpose: nothing here comes from agent/runner or agent/sim (spec §8.4). The
 * random generator is the evaluator's own (sfc32 seeded from sha256), so a fixed seed gives the same numbers
 * on every machine.
 */
import { createHash } from "node:crypto";

// ---------- seeded random numbers ----------

/** sfc32, seeded from sha256(seed). Uniform in [0, 1). */
export class Rng {
  private a: number; private b: number; private c: number; private d: number;
  private spare: number | null = null;
  constructor(seed: string) {
    const h = createHash("sha256").update(`undertow-evaluator|${seed}`).digest();
    this.a = h.readUInt32LE(0); this.b = h.readUInt32LE(4); this.c = h.readUInt32LE(8); this.d = h.readUInt32LE(12);
    for (let i = 0; i < 15; i++) this.next();
  }
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }
  int(n: number): number { return Math.floor(this.next() * n); }
  /** standard normal (Marsaglia polar) */
  normal(): number {
    if (this.spare !== null) { const s = this.spare; this.spare = null; return s; }
    let u = 0, v = 0, s = 0;
    do { u = 2 * this.next() - 1; v = 2 * this.next() - 1; s = u * u + v * v; } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * m;
    return u * m;
  }
  /** Student t with `df` degrees of freedom, scaled to unit variance when df > 2 */
  studentT(df: number, unitVariance = true): number {
    let chi = 0;
    for (let i = 0; i < df; i++) { const z = this.normal(); chi += z * z; }
    const t = this.normal() / Math.sqrt(chi / df);
    return unitVariance && df > 2 ? t / Math.sqrt(df / (df - 2)) : t;
  }
}

/** A seeded coin in [0, 1) keyed by what it decides (stable across runs and orderings). */
export const keyedUniform = (seed: string, what: string) =>
  parseInt(createHash("sha256").update(`undertow-evaluator|${seed}|${what}`).digest("hex").slice(0, 13), 16) / 2 ** 52;

// ---------- moments ----------

export const sum = (x: ArrayLike<number>) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; return s; };
export const mean = (x: ArrayLike<number>) => (x.length ? sum(x) / x.length : NaN);
/** sample variance (n − 1) */
export function variance(x: ArrayLike<number>): number {
  const n = x.length;
  if (n < 2) return NaN;
  const m = mean(x);
  let s = 0;
  for (let i = 0; i < n; i++) s += (x[i] - m) ** 2;
  return s / (n - 1);
}
export const sd = (x: ArrayLike<number>) => Math.sqrt(variance(x));
export function quantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const h = (n - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

// ---------- distributions ----------

function logGamma(x: number): number {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** regularized incomplete beta I_x(a, b), continued fraction (modified Lentz) */
function betaInc(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbt = logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const cf = (x: number, a: number, b: number) => {
    const tiny = 1e-300;
    let c = 1, d = 1 - ((a + b) * x) / (a + 1);
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d; h *= d * c;
      aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
      d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny; c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny; d = 1 / d;
      const del = d * c; h *= del;
      if (Math.abs(del - 1) < 1e-14) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (Math.exp(lbt) * cf(x, a, b)) / a : 1 - (Math.exp(lbt) * cf(1 - x, b, a)) / b;
}

/** P(T ≤ t) for Student t with df degrees of freedom */
export function tCdf(t: number, df: number): number {
  const x = df / (df + t * t);
  const tail = 0.5 * betaInc(x, df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}
/** two-sided p-value of a t statistic */
export const tTwoSidedP = (t: number, df: number) => 2 * (1 - tCdf(Math.abs(t), df));
/** quantile of Student t (bisection on tCdf), cached */
const tqCache = new Map<string, number>();
export function tQuantile(p: number, df: number): number {
  const k = `${p}|${df}`;
  const c = tqCache.get(k);
  if (c !== undefined) return c;
  const q = tQuantileRaw(p, df);
  if (tqCache.size < 10_000) tqCache.set(k, q);
  return q;
}
function tQuantileRaw(p: number, df: number): number {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  // widen the bracket until it holds the quantile (a fixed ±1,000 clipped small-df, small-alpha quantiles: t_1(0.9999) ≈ 3,183)
  let lo = -1, hi = 1;
  while (tCdf(lo, df) > p && lo > -1e300) lo *= 2;
  while (tCdf(hi, df) < p && hi < 1e300) hi *= 2;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (tCdf(m, df) < p) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
/** standard normal quantile (Acklam), |error| < 1.2e-9 */
export function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ---------- fixed-n tests ----------

export interface TTest { n: number; mean: number; se: number; t: number; df: number; p: number; lo: number; hi: number }
/** one-sample t-test of mean = 0 and its (1 − alpha) CI. Treats the x as independent: valid only for independent units. */
export function tTest(x: ArrayLike<number>, alpha = 0.05): TTest {
  const n = x.length, m = mean(x), s = sd(x), se = s / Math.sqrt(n), df = n - 1;
  const t = se > 0 ? m / se : m === 0 ? 0 : Math.sign(m) * Infinity;
  const q = df > 0 ? tQuantile(1 - alpha / 2, df) : NaN;
  return { n, mean: m, se, t, df, p: se > 0 ? tTwoSidedP(t, df) : m === 0 ? 1 : 0, lo: m - q * se, hi: m + q * se };
}

export interface BootstrapCI { mean: number; lo: number; hi: number; se: number; reps: number }
/**
 * Cluster bootstrap: resample whole independence units with replacement and recompute the statistic.
 * `num`/`den` give a ratio estimator Σnum/Σden (den = 1 per unit gives the unit-weighted mean). Percentile interval.
 */
export function clusterBootstrap(num: ArrayLike<number>, den: ArrayLike<number> | null, rng: Rng, reps = 2000, alpha = 0.05): BootstrapCI {
  const n = num.length;
  const d = (i: number) => (den ? den[i] : 1);
  let sn = 0, sd0 = 0;
  for (let i = 0; i < n; i++) { sn += num[i]; sd0 += d(i); }
  const point = sn / sd0;
  if (n < 2) return { mean: point, lo: NaN, hi: NaN, se: NaN, reps: 0 };
  const stats = new Float64Array(reps);
  for (let r = 0; r < reps; r++) {
    let a = 0, b = 0;
    for (let i = 0; i < n; i++) { const j = rng.int(n); a += num[j]; b += d(j); }
    stats[r] = a / b;
  }
  stats.sort();
  return { mean: point, lo: quantile(stats, alpha / 2), hi: quantile(stats, 1 - alpha / 2), se: sd(stats), reps };
}
