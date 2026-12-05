/**
 * Anytime-valid confidence sequences for the mean of a sequence of independent units (spec §8.3, audit P0).
 *
 * A confidence sequence (CS) holds at every sample size at once: P(∃t: μ ∉ C_t) ≤ α. The evaluator can therefore
 * be rerun after every new unit, forever, without peeking manufacturing significance. Two are implemented:
 *
 *   asymptoticCS  Robbins' two-sided normal mixture with the plug-in standard deviation (Waudby-Smith, Arnold, Wu,
 *                 Wang and Ramdas, "Time-uniform central limit theory and asymptotic confidence sequences", Ann.
 *                 Statist. 2024, Thm 2.2). Needs only finite moments, so heavy tails are fine; validity is
 *                 asymptotic, so the evaluator issues no verdict before `minUnits` units and the tests measure its
 *                 error rate by simulation. This is the go/no-go CS.
 *   ebCS          Predictable plug-in empirical-Bernstein CS for observations in [0, 1] (Waudby-Smith and Ramdas,
 *                 "Estimating means of bounded random variables by betting", JRSS-B 2024, Thm 2). Non-asymptotic,
 *                 exact; the price is a pre-registered clip bound. Reported as the conservative companion.
 *
 * Both return the running intersection (still a valid CS, and monotone). `looks` restricts the intersection to the
 * sample sizes at which someone can actually look (the evaluator: the end of each day, when that day's units are
 * complete); a CS valid at every t is valid on any subset of them.
 */
import { mean } from "./stats.js";

export interface CsPoint { t: number; lo: number; hi: number }
export interface CsResult {
  method: string;
  alpha: number;
  n: number;
  /** interval at the last unit (running intersection from minUnits on) */
  lo: number;
  hi: number;
  /** first unit count at which the CS excluded 0 (null: never) */
  firstExcludesZero: number | null;
  /** the whole path, for plots and for peeking tests (only when `path` is asked for) */
  path?: CsPoint[];
}

/**
 * Robbins normal-mixture boundary with the plug-in sd, tuned to be tightest at `tStar` units.
 * C_t = μ̂_t ± σ̂_t · sqrt( 2(tρ² + 1)/(t²ρ²) · log( sqrt(tρ² + 1)/α ) ),  ρ² = (−2 log α + log(−2 log α + 1)) / t*.
 */
export function asymptoticCS(x: ArrayLike<number>, opts: { alpha?: number; tStar?: number; minUnits?: number; path?: boolean; looks?: ReadonlySet<number> } = {}): CsResult {
  const alpha = opts.alpha ?? 0.05, tStar = opts.tStar ?? 100, minUnits = Math.max(2, opts.minUnits ?? 20);
  const la = Math.log(alpha);
  const rho2 = (-2 * la + Math.log(-2 * la + 1)) / tStar;
  let s = 0, s2 = 0, lo = -Infinity, hi = Infinity, first: number | null = null;
  const path: CsPoint[] = [];
  for (let i = 0; i < x.length; i++) {
    s += x[i]; s2 += x[i] * x[i];
    const t = i + 1;
    if (t < minUnits || (opts.looks && !opts.looks.has(t))) continue;
    const m = s / t;
    const v = Math.max(0, (s2 - t * m * m) / (t - 1));
    const w = Math.sqrt(v) * Math.sqrt(((2 * (t * rho2 + 1)) / (t * t * rho2)) * Math.log(Math.sqrt(t * rho2 + 1) / alpha));
    lo = Math.max(lo, m - w); hi = Math.min(hi, m + w);
    if (first === null && (lo > 0 || hi < 0)) first = t;
    if (opts.path) path.push({ t, lo, hi });
  }
  return { method: `asymptotic-normal-mixture(t*=${tStar},min=${minUnits})`, alpha, n: x.length, lo, hi, firstExcludesZero: first, ...(opts.path ? { path } : {}) };
}

/**
 * Predictable plug-in empirical-Bernstein CS for units clipped to [−B, B] (mapped to [0, 1]). Reported in the
 * original scale. The clip is part of the pre-registration (ESTIMANDS.md), never chosen from the data.
 */
export function ebCS(xRaw: ArrayLike<number>, bound: number, opts: { alpha?: number; c?: number; path?: boolean } = {}): CsResult & { clipped: number } {
  const alpha = opts.alpha ?? 0.05, c = opts.c ?? 0.5;
  const l2a = Math.log(2 / alpha);
  let clipped = 0;
  let sumX = 0, sumSq = 0, muPrev = 0.5, sig2Prev = 0.25;
  let sl = 0, slx = 0, spsi = 0, lo = 0, hi = 1, first: number | null = null;
  const path: CsPoint[] = [];
  const back = (y: number) => y * 2 * bound - bound;
  for (let i = 0; i < xRaw.length; i++) {
    let r = xRaw[i];
    if (r > bound) { r = bound; clipped++; } else if (r < -bound) { r = -bound; clipped++; }
    const xi = (r + bound) / (2 * bound);
    const t = i + 1;
    const lam = Math.min(Math.sqrt((2 * l2a) / (sig2Prev * t * Math.log(1 + t))), c);
    const v = 4 * (xi - muPrev) ** 2;
    const psi = (-Math.log(1 - lam) - lam) / 4;
    sl += lam; slx += lam * xi; spsi += v * psi;
    const center = slx / sl, w = (l2a + spsi) / sl;
    lo = Math.max(lo, center - w); hi = Math.min(hi, center + w);
    if (first === null && (back(lo) > 0 || back(hi) < 0)) first = t;
    if (opts.path) path.push({ t, lo: back(lo), hi: back(hi) });
    // predictable estimates for the next step
    sumX += xi;
    const mu = (0.5 + sumX) / (t + 1);
    sumSq += (xi - mu) ** 2;
    sig2Prev = (0.25 + sumSq) / (t + 1);
    muPrev = mu;
  }
  return { method: `eb-predictable-plugin(B=${bound})`, alpha, n: xRaw.length, lo: back(lo), hi: back(hi), firstExcludesZero: first, clipped, ...(opts.path ? { path } : {}) };
}

/** A fixed-n t interval recomputed after every unit (what a naive daily dashboard does): first n at which p < alpha. */
export function peekingFirstRejection(x: ArrayLike<number>, critical: (df: number) => number, minUnits = 20): number | null {
  let s = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) {
    s += x[i]; s2 += x[i] * x[i];
    const t = i + 1;
    if (t < minUnits) continue;
    const m = s / t, v = Math.max(0, (s2 - t * m * m) / (t - 1));
    if (v > 0 && Math.abs(m) / Math.sqrt(v / t) > critical(t - 1)) return t;
  }
  return null;
}

export const csExcludesZero = (r: { lo: number; hi: number }) => r.lo > 0 || r.hi < 0;
export { mean };
