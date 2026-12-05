/**
 * Pure helpers for the pool page's Overview tab: the invariants every depth curve must satisfy,
 * and the benchmark of the exact worst case against the two simpler stress tests.
 * No React and no DOM, so tests/overview-model.test.ts runs them on real analysis output.
 */

/**
 * One row of the worst-case execution table, valued honestly (audit Dec 4, P0): the proceeds are the
 * quote token actually received, so they are shown in quote units and marked to USD at the recorded
 * quote-token price, never converted back into sold-token units at the pool price and revalued at the
 * sold token's price (that reference-normalised notional is not the value of what the seller gets).
 * `discount` is the average execution discount against the selected reference (net of the active
 * bin's fees under the price-impact basis), as the analysis reports it.
 */
export interface ProceedsRow { k: number; quote: number | null; markedUsd: number | null; discount: number | null; fits: boolean }

export function proceedsRows(a: { worstExecution?: Array<{ k: number; proceeds: number | null; discount: number | null; fits: boolean }> | null; market: { quoteUsd: number | null } }): ProceedsRow[] {
  const px = a.market.quoteUsd;
  return (a.worstExecution ?? []).map((r) => ({
    k: r.k,
    quote: r.proceeds,
    markedUsd: r.proceeds === null || px === null || !Number.isFinite(px) ? null : r.proceeds * px,
    discount: r.discount,
    fits: r.fits,
  }));
}

/** The subset of the /api/pool analysis these helpers read. */
export interface CurveInput {
  worstDepth: number[];
  naiveDepth: number[];
  greedyDepth?: number[];
  baselineDepth: number;
  quorum: number | null;
  params: { size: number | null };
  controllers: { count: number };
}

/** Relative tolerance for float rounding: the same 1e-9 the engine's quorumFromCurve uses. */
const REL = 1e-9;
const leq = (a: number, b: number, scale: number) => a <= b + REL * Math.max(1, Math.abs(scale));

export type CurveName = "exact" | "largest-LP" | "greedy";
export interface Violation { rule: "non-increasing" | "exact-is-worst" | "baseline" | "quorum" | "finite"; curve: CurveName; k: number; detail: string }

/**
 * Checks, for every k on the curves:
 *  - each curve is finite and non-negative, and non-increasing: R_{k+1} ≤ R_k (removing one more wallet never adds depth);
 *  - the exact worst case is the worst: R_k(exact) ≤ R_k(largest-LP) and ≤ R_k(greedy) (both remove some k wallets);
 *  - R_0 equals the baseline depth, and Q is the first k with R_k below the sale.
 * Any violation means the plotted curves are not a valid worst case: show it, do not plot it quietly.
 */
export function curveInvariants(a: CurveInput): Violation[] {
  const out: Violation[] = [];
  const scale = Math.max(a.baselineDepth, a.worstDepth[0] ?? 0);
  const curves: Array<[CurveName, number[] | undefined]> = [["exact", a.worstDepth], ["largest-LP", a.naiveDepth], ["greedy", a.greedyDepth]];
  for (const [name, c] of curves) {
    if (!c) continue;
    c.forEach((v, k) => {
      if (!Number.isFinite(v) || v < -REL * scale) out.push({ rule: "finite", curve: name, k, detail: `${name} depth at k = ${k} is ${v}` });
      if (k > 0 && !leq(v, c[k - 1], scale)) out.push({ rule: "non-increasing", curve: name, k, detail: `${name} depth rises from k = ${k - 1} to k = ${k}` });
    });
  }
  for (const [name, c] of curves.slice(1)) {
    if (!c) continue;
    const n = Math.min(c.length, a.worstDepth.length);
    for (let k = 0; k < n; k++) {
      if (!leq(a.worstDepth[k], c[k], scale)) out.push({ rule: "exact-is-worst", curve: name, k, detail: `exact depth exceeds ${name} at k = ${k}` });
    }
  }
  if (a.worstDepth.length && Math.abs(a.worstDepth[0] - a.baselineDepth) > 1e-6 * Math.max(1, scale)) {
    out.push({ rule: "baseline", curve: "exact", k: 0, detail: "exact depth at k = 0 differs from the baseline depth" });
  }
  const size = a.params.size;
  if (size !== null && size > 0) {
    const q = quorumOf(a.worstDepth, size);
    // null from the curve can also mean "beyond the curve's budget"; only a finite disagreement is a contradiction
    if (q !== null && a.quorum !== q) out.push({ rule: "quorum", curve: "exact", k: q, detail: `Q is ${a.quorum ?? "∞"} but the curve first drops below the sale at k = ${q}` });
    if (q === null && a.quorum !== null && a.quorum < a.worstDepth.length) out.push({ rule: "quorum", curve: "exact", k: a.quorum, detail: `Q is ${a.quorum} but the curve never drops below the sale` });
  }
  return out;
}

/** The first k whose depth is below the sale (same tolerance as the engine), or null if none on this curve. */
export function quorumOf(curve: number[] | undefined, size: number): number | null {
  if (!curve) return null;
  const tol = size * REL;
  for (let k = 0; k < curve.length; k++) if (curve[k] < size - tol) return k;
  return null;
}

/** A quorum read off a curve that may stop before every wallet is removed. */
export interface MethodQ { q: number | null; beyond: number | null }
/** q: the first failing k; beyond: when the curve ends before every wallet is removed with no failure, Q is only known to exceed this k. */
export function methodQ(curve: number[] | undefined, size: number, controllers: number): MethodQ {
  if (!curve || !curve.length) return { q: null, beyond: null };
  const q = quorumOf(curve, size);
  if (q !== null) return { q, beyond: null };
  return { q: null, beyond: curve.length - 1 < controllers ? curve.length - 1 : null };
}

export interface Benchmark {
  exact: MethodQ; largestLp: MethodQ; greedy: MethodQ | null;
  /** largest overstatement of depth, over every k, by either simpler method, by amount (other − exact),
   *  with its relative size (other / exact − 1; Infinity where exact is 0). By amount, not ratio: deep
   *  in the tail both curves are near 0 and a ratio there is meaningless. */
  maxGap: { method: CurveName; k: number; rel: number; exact: number; other: number } | null;
  /** whether a simpler method gives a different Q for this sale */
  decisionChanged: { largestLp: boolean; greedy: boolean | null };
  /** the curves agree to rounding at every k */
  identical: { largestLp: boolean; greedy: boolean | null };
}

const sameQ = (a: MethodQ, b: MethodQ) => a.q === b.q && a.beyond === b.beyond;

export function methodBenchmark(a: CurveInput): Benchmark | null {
  const size = a.params.size;
  if (size === null || !(size > 0)) return null;
  const n = a.controllers.count;
  const exact = methodQ(a.worstDepth, size, n);
  const largestLp = methodQ(a.naiveDepth, size, n);
  const greedy = a.greedyDepth?.length ? methodQ(a.greedyDepth, size, n) : null;
  let maxGap: Benchmark["maxGap"] = null;
  const identical = { largestLp: true, greedy: a.greedyDepth?.length ? true : null } as Benchmark["identical"];
  const scan = (method: CurveName, c: number[] | undefined) => {
    if (!c) return;
    const m = Math.min(c.length, a.worstDepth.length);
    for (let k = 0; k < m; k++) {
      const e = a.worstDepth[k], o = c[k];
      const same = Math.abs(o - e) <= REL * Math.max(1, Math.abs(a.baselineDepth)) * 10;
      if (!same) { if (method === "largest-LP") identical.largestLp = false; else identical.greedy = false; }
      const rel = e > 0 ? o / e - 1 : o > 0 ? Infinity : 0;
      if (!same && o > e && (!maxGap || o - e > maxGap.other - maxGap.exact)) maxGap = { method, k, rel, exact: e, other: o };
    }
  };
  scan("largest-LP", a.naiveDepth);
  scan("greedy", a.greedyDepth);
  return {
    exact, largestLp, greedy, maxGap,
    decisionChanged: { largestLp: !sameQ(exact, largestLp), greedy: greedy ? !sameQ(exact, greedy) : null },
    identical,
  };
}

/** The budgets around the decision: k = Q−2 … Q+2, clipped to the curve. */
export function thresholdWindow(q: number | null, kMax: number): [number, number] | null {
  if (q === null || q < 1 || q > kMax) return null;
  return [Math.max(0, q - 2), Math.min(kMax, q + 2)];
}

/**
 * The Overview chart's heading: what the depth curve decides, in words. `sale` is the formatted sale
 * size, or null when no sale is set; Q = null means no number of withdrawable wallets breaks the sale.
 */
export function depthTakeaway(q: number | null, sale: string | null): string {
  if (sale === null) return "Executable depth as wallets withdraw";
  if (q === 0) return `Your ${sale} sale does not fit even with every wallet present`;
  if (q === null) return `Your ${sale} sale fits even after every withdrawable wallet leaves`;
  if (q === 1) return `Your ${sale} sale fits now, but not after the worst single withdrawal`;
  return `Your ${sale} sale fits after the worst ${q - 1} withdrawal${q - 1 === 1 ? "" : "s"}, not after ${q}`;
}

/**
 * The side column's note under "Largest sell-side liquidity removed" (k = 1): how much the usual stress
 * test overstates the exact worst single withdrawal. When the worst withdrawal leaves nothing and the
 * usual test leaves depth, that is the largest overstatement there is, not a match.
 */
export function stressGapNote(naive1: number | undefined, exact1: number | undefined): string {
  if (naive1 === undefined || exact1 === undefined) return "";
  const tol = 1e-4 * Math.max(Math.abs(naive1), Math.abs(exact1), 1e-12);
  if (naive1 <= exact1 + tol) return "matches exact";
  if (!(exact1 > 0)) return "overstates: the worst single withdrawal leaves no depth";
  const r = naive1 / exact1 - 1;
  return `overstates by ${(r * 100).toFixed(1)}%`;
}

/**
 * Whether a sale size typed into the scenario form is usable: a finite number of at least $1 (the form's
 * minimum). An empty or partial entry is null, so the form keeps the text and does not recompute yet.
 */
export function parseSaleSize(text: string): number | null {
  if (!text.trim()) return null;
  const v = Number(text);
  return Number.isFinite(v) && v >= 1 ? v : null;
}

/** "a" or "an" before a percentage read aloud: an 8%, an 11.5%, an 82.4%; a 1.1%, a 110%. */
export function articleFor(pctText: string): "a" | "an" {
  return /^(8|1[18](?![\d,]))/.test(pctText) ? "an" : "a";
}

/**
 * True when the usual stress test (remove the wallets with the largest sell-side liquidity) leaves the
 * sale fitting at k = Q, where the exact worst case does not: the Overview's "opposite answer" box.
 */
export function stressTestDisagrees(a: { quorum: number | null; params: { size: number | null }; naiveDepth: number[]; worstDepth: number[] }): boolean {
  const q = a.quorum, size = a.params.size;
  return q !== null && q >= 1 && size !== null && q < a.naiveDepth.length && q < a.worstDepth.length && a.naiveDepth[q] >= size;
}
