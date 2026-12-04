/**
 * Exit Quorum and the Nakamoto coefficient (docs/research/NOVELTY.md, "The Nakamoto reduction").
 *
 * Nakamoto coefficient of non-negative weights w with threshold θ: N(w, θ) = the fewest entities
 * whose combined weight exceeds θ (take the largest first); ∞ if even all of them do not.
 *
 *  (a) Every bin at or above τ (in particular: every LP at one price p ≥ τ): R_k = F + (n−k smallest
 *      A_i), so Q = N(A, F + ΣA − q) with A_i the controllers' total capacities.
 *  (b) One price below τ: nothing is sellable, Q = 0 for any q > 0.
 *  (c) In general, with B_i the capacity priced at or above τ (in-band): N(B, F_in + ΣB − q) ≤ Q ≤ N(A, F + ΣA − q).
 *  (d) Exactly: Q = min over z ∈ {−∞} ∪ {p_j < τ} of N(T(z), T_f(z) + ΣT(z) − q (τ − z)),
 *      T_i(z) = Σ_j a_ij (p_j − z)_+ (at z = −∞ the weights are A_i and the threshold F + ΣA − q).
 *      Exit Quorum is the minimum of a one-parameter family of price-weighted Nakamoto coefficients.
 */
import { describe, expect, it } from "vitest";
import { Market, sparse, dualCurve, quorumFromCurve, atOrAboveTau } from "../src/engine/quorum.js";
import { buildMarket } from "../src/model/build.js";
import { fixtures } from "./load-fixtures.js";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fromDense(prices: number[], rows: number[][], fixed: number[]): Market {
  return {
    prices: Float64Array.from(prices),
    fixed: Float64Array.from(fixed),
    controllers: rows.map((r, i) => ({ id: `o${i}`, alloc: sparse(r.map((c, j) => [j, c] as [number, number])) })),
  };
}

/** Fewest weights (largest first) whose sum exceeds θ; null for ∞. relTol mirrors quorumFromCurve. */
function nakamoto(w: number[], theta: number, scale: number, relTol = 1e-9): number | null {
  if (theta < -scale * relTol) return 0;
  const s = [...w].sort((a, b) => b - a);
  let acc = 0;
  for (let k = 1; k <= s.length; k++) {
    acc += s[k - 1];
    if (acc > theta + scale * relTol) return k;
  }
  return null;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function randomMarket(r: () => number, opts: { onePrice?: number; allAbove?: number }) {
  const n = 1 + Math.floor(r() * 12);
  const m = opts.onePrice !== undefined ? 1 : 1 + Math.floor(r() * 10);
  const prices = opts.onePrice !== undefined
    ? [opts.onePrice]
    : Array.from({ length: m }, () => (opts.allAbove ?? 0.85) + r() * 0.3).sort((a, b) => b - a);
  const rows = Array.from({ length: n }, () => prices.map(() => (r() < 0.5 ? r() * 100 : 0)));
  const fixed = prices.map(() => (r() < 0.3 ? r() * 50 : 0));
  return { prices, rows, fixed };
}

describe("Nakamoto reduction", () => {
  it("(a) single price at or above τ: Q equals the Nakamoto coefficient of total capacities", () => {
    const r = rng(11);
    for (let t = 0; t < 500; t++) {
      const { prices, rows, fixed } = randomMarket(r, { onePrice: 1 });
      const mk = fromDense(prices, rows, fixed);
      const tau = 1 - r() * 0.1;
      const A = rows.map((row) => sum(row)), F = sum(fixed);
      const q = (F + sum(A)) * (0.05 + r());
      const Q = quorumFromCurve(dualCurve(mk, tau).worstDepth, q);
      expect(Q).toBe(nakamoto(A, F + sum(A) - q, q));
    }
  });

  it("(a') several prices, all at or above τ: same reduction", () => {
    const r = rng(12);
    for (let t = 0; t < 500; t++) {
      const { prices, rows, fixed } = randomMarket(r, { allAbove: 1 });
      const mk = fromDense(prices, rows, fixed);
      const tau = prices[prices.length - 1] * (1 - r() * 0.05);
      const A = rows.map((row) => sum(row)), F = sum(fixed);
      const q = (F + sum(A)) * (0.05 + r());
      expect(quorumFromCurve(dualCurve(mk, tau).worstDepth, q)).toBe(nakamoto(A, F + sum(A) - q, q));
    }
  });

  it("(b) single price below τ: Q = 0", () => {
    const r = rng(13);
    for (let t = 0; t < 100; t++) {
      const { prices, rows, fixed } = randomMarket(r, { onePrice: 0.9 });
      expect(quorumFromCurve(dualCurve(fromDense(prices, rows, fixed), 0.95).worstDepth, 1 + r() * 10)).toBe(0);
    }
  });

  it("(c) in-band and total-capacity Nakamoto coefficients bracket Q; (d) the price-weighted family gives Q exactly", () => {
    const r = rng(14);
    let lowerTight = 0, upperTight = 0, cases = 0;
    for (let t = 0; t < 2000; t++) {
      const { prices, rows, fixed } = randomMarket(r, { allAbove: 0.85 });
      const mk = fromDense(prices, rows, fixed);
      const tau = 0.9 + r() * 0.2;
      const A = rows.map((row) => sum(row)), F = sum(fixed);
      const inBand = (j: number) => atOrAboveTau(prices[j], tau);
      const B = rows.map((row) => sum(row.filter((_, j) => inBand(j))));
      const Fin = sum(fixed.filter((_, j) => inBand(j)));
      const q = (F + sum(A)) * (0.02 + r() * 0.9);
      const Q = quorumFromCurve(dualCurve(mk, tau).worstDepth, q);
      const lower = nakamoto(B, Fin + sum(B) - q, q);
      const upper = nakamoto(A, F + sum(A) - q, q);
      const asNum = (x: number | null) => (x === null ? Infinity : x);
      expect(asNum(lower)).toBeLessThanOrEqual(asNum(Q));
      expect(asNum(Q)).toBeLessThanOrEqual(asNum(upper));
      cases++;
      if (lower === Q) lowerTight++;
      if (upper === Q) upperTight++;

      // (d) min over z of price-weighted Nakamoto coefficients
      let best = asNum(upper); // z = −∞
      for (const z of prices.filter((p) => !inBand(prices.indexOf(p)))) {
        const T = rows.map((row) => sum(row.map((c, j) => c * Math.max(0, prices[j] - z))));
        const Tf = sum(fixed.map((c, j) => c * Math.max(0, prices[j] - z)));
        // scale the tolerance like the dual value: q (τ − z) is the threshold's unit
        best = Math.min(best, asNum(nakamoto(T, Tf + sum(T) - q * (tau - z), q * (tau - z))));
      }
      expect(best).toBe(asNum(Q));
    }
    // informational: how often each bound is already tight on these random markets
    expect(cases).toBe(2000);
    console.log(`Nakamoto bounds tight: in-band ${lowerTight}/${cases}, total ${upperTight}/${cases}`);
  });

  it("(c) on the captured pools: the bracket holds, and how often each bound is already exact", () => {
    let cases = 0, lowerTight = 0, upperTight = 0, finite = 0, either = 0, closed = 0;
    for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const mk = b.market;
      const rowsA = mk.controllers.map((c) => sum(Array.from(c.alloc.caps)));
      const F = sum(Array.from(mk.fixed));
      for (const eps of [0.01, 0.02, 0.05, 0.1]) {
        const tau = b.spotPrice * (1 - eps);
        const curve = dualCurve(mk, tau).worstDepth;
        const B = mk.controllers.map((c) => {
          let s = 0;
          for (let t = 0; t < c.alloc.bins.length; t++) if (atOrAboveTau(mk.prices[c.alloc.bins[t]], tau)) s += c.alloc.caps[t];
          return s;
        });
        let Fin = 0;
        for (let j = 0; j < mk.prices.length; j++) if (atOrAboveTau(mk.prices[j], tau)) Fin += mk.fixed[j];
        for (const frac of [0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 0.9]) {
          const q = curve[0] * frac;
          if (!(q > 0)) continue;
          const Q = quorumFromCurve(curve, q);
          const asNum = (x: number | null) => (x === null ? Infinity : x);
          const lower = nakamoto(B, Fin + sum(B) - q, q);
          const upper = nakamoto(rowsA, F + sum(rowsA) - q, q);
          expect(asNum(lower)).toBeLessThanOrEqual(asNum(Q));
          expect(asNum(Q)).toBeLessThanOrEqual(asNum(upper));
          cases++;
          if (Q !== null) finite++;
          if (lower === Q) lowerTight++;
          if (upper === Q) upperTight++;
          if (lower === Q || upper === Q) either++;
          if (lower === upper) closed++;
        }
      }
    }
    expect(cases).toBeGreaterThan(0);
    console.log(`captured pools: ${cases} cases (${finite} finite Q); in-band Nakamoto = Q in ${lowerTight}, total-capacity Nakamoto = Q in ${upperTight}; either ${either}; bracket closed (bounds equal) ${closed}`);
  });
});
