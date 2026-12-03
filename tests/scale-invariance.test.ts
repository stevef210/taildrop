/**
 * TD-01: the engine and the independent verifier must not depend on the unit prices are quoted in.
 * Scaling every price (and τ) by s leaves every depth curve and Exit Quorum unchanged. Before the fix
 * a bin within an ABSOLUTE 1e-12 below τ counted as at τ, so a pool quoted around 1e-11 had its whole
 * ladder treated as "at τ": R_1 jumped from 55 to 100 and Q from 1 to 2 under a 1e-11 rescale.
 */
import { describe, expect, it } from "vitest";
import { Market, sparse, dualCurve, depth, totalCapacity, quorumFromCurve } from "../src/engine/quorum.js";
import { exactCurve, fillDepth, quorumOf, PlainMarket } from "../src/verify/independent.js";

const SCALES = [1e-18, 1e-12, 1e-11, 1e-6, 1, 1e6, 1e12];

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

function scaled(prices: number[], rows: number[][], fixed: number[], s: number): Market {
  return {
    prices: Float64Array.from(prices, (p) => p * s),
    fixed: Float64Array.from(fixed),
    controllers: rows.map((r, i) => ({ id: `o${i}`, alloc: sparse(r.map((c, j) => [j, c] as [number, number])) })),
  };
}
const plain = (m: Market): PlainMarket => ({
  prices: Array.from(m.prices), fixed: Array.from(m.fixed),
  controllers: m.controllers.map((c) => ({ id: c.id, bins: Array.from(c.alloc.bins), caps: Array.from(c.alloc.caps) })),
});
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

describe("price-scale invariance (TD-01)", () => {
  it("the audit's synthetic case: R_1 and Q do not move under a 1e-11 rescale", () => {
    // Prices 1.00 … 0.90, τ = 0.97. Owner 0 holds the deep bins at/above τ, owner 1 the tail below it.
    const prices = [1.0, 0.99, 0.98, 0.95, 0.92, 0.9];
    const rows = [[20, 20, 15, 0, 0, 0], [0, 0, 0, 15, 15, 15]];
    const fixed = [5, 5, 5, 0, 0, 0];
    const tau = 0.97, q = 60;
    const base = dualCurve(scaled(prices, rows, fixed, 1), tau);
    for (const s of SCALES) {
      const d = dualCurve(scaled(prices, rows, fixed, s), tau * s);
      d.worstDepth.forEach((r, k) => expect(close(r, base.worstDepth[k]), `R_${k} at scale ${s}: ${r} vs ${base.worstDepth[k]}`).toBe(true));
      expect(quorumFromCurve(d.worstDepth, q)).toBe(quorumFromCurve(base.worstDepth, q));
    }
  });

  it("random markets: engine depth, dual curve and Q, and the independent verifier, at every scale", () => {
    const r = rng(20261203);
    for (let trial = 0; trial < 60; trial++) {
      const nb = 3 + Math.floor(r() * 10), n = 1 + Math.floor(r() * 6);
      let p = 1 + r();
      const prices = Array.from({ length: nb }, () => (p *= 1 - 0.001 - r() * 0.03));
      const rows = Array.from({ length: n }, () => prices.map(() => (r() < 0.5 ? r() * 100 : 0)));
      const fixed = prices.map(() => (r() < 0.3 ? r() * 20 : 0));
      const tau = prices[0] * (1 - r() * 0.08);
      const base = scaled(prices, rows, fixed, 1);
      const R0 = dualCurve(base, tau).worstDepth;
      const D0 = depth(totalCapacity(base), base.prices, tau);
      const qs = [0.3, 0.7, 1.1].map((f) => f * Math.max(D0, 1e-9));
      for (const s of SCALES) {
        const m = scaled(prices, rows, fixed, s);
        const t = tau * s;
        expect(close(depth(totalCapacity(m), m.prices, t), D0), `depth at ${s}`).toBe(true);
        const R = dualCurve(m, t).worstDepth;
        const Ri = exactCurve(plain(m), t).R;
        expect(close(fillDepth(totalCapacity(m), Array.from(m.prices), t), D0), `verifier depth at ${s}`).toBe(true);
        R.forEach((x, k) => {
          expect(close(x, R0[k]), `trial ${trial} R_${k} at ${s}`).toBe(true);
          expect(close(Ri[k], R0[k]), `trial ${trial} verifier R_${k} at ${s}`).toBe(true);
        });
        for (const q of qs) {
          expect(quorumFromCurve(R, q)).toBe(quorumFromCurve(R0, q));
          expect(quorumOf(Ri, q)).toBe(quorumFromCurve(R0, q));
        }
      }
    }
  });
});
