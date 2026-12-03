/** Minimum withdrawn capital vs exhaustive enumeration, and on captured live pools. */
import { describe, it, expect } from "vitest";
import { capacityWithout, depth, dualCurve, quorumFromCurve, sparse, type Market } from "../src/engine/quorum.js";
import { minWithdrawnCapital } from "../src/engine/capital.js";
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

function bruteCapital(m: Market, tau: number, q: number, W: number[]): number {
  const n = m.controllers.length, tol = Math.max(1e-12, q * 1e-9);
  let best = Infinity;
  for (let mask = 0; mask < 1 << n; mask++) {
    const S: number[] = [];
    let cost = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) { S.push(i); cost += W[i]; }
    if (cost >= best) continue;
    if (depth(capacityWithout(m, S), m.prices, tau) < q - tol) best = cost;
  }
  return best;
}

describe("minimum withdrawn capital", () => {
  it("matches exhaustive enumeration on 1,000 random markets", () => {
    const r = rng(20261203);
    for (let c = 0; c < 1000; c++) {
      const n = 1 + Math.floor(r() * 9), b = 1 + Math.floor(r() * 10);
      const prices = Float64Array.from(Array.from({ length: b }, () => 0.65 + r() * 0.45).sort((x, y) => y - x));
      const fixed = Float64Array.from({ length: b }, () => (r() > 0.5 ? r() * 20 : 0));
      const controllers = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, alloc: sparse(Array.from({ length: b }, (_, j) => [j, r() > 0.3 ? r() * 100 : 0] as [number, number])) }));
      const m: Market = { prices, fixed, controllers };
      const tau = 1 - [0.01, 0.02, 0.05, 0.1, 0.2][Math.floor(r() * 5)];
      const R = dualCurve(m, tau).worstDepth;
      const q = R[0] * (0.05 + r() * 1.1); // sometimes above R_0 (capital 0)
      const W = Array.from({ length: n }, () => (r() < 0.1 ? 0 : 1 + r() * 1000));
      const got = minWithdrawnCapital(m, tau, q, W);
      const want = bruteCapital(m, tau, q, W);
      expect(got.exact).toBe(true);
      if (want === Infinity) expect(got.capital).toBe(Infinity);
      else {
        expect(Math.abs(got.capital - want)).toBeLessThan(1e-9 * Math.max(1, want));
        const tol = Math.max(1e-12, q * 1e-9);
        expect(depth(capacityWithout(m, got.coalition), m.prices, tau)).toBeLessThan(q - tol);
        expect(Math.abs(got.coalition.reduce((s, i) => s + W[i], 0) - got.capital)).toBeLessThan(1e-9 * Math.max(1, want));
      }
      // capital is consistent with the quorum: zero iff Q = 0, infinite iff Q = ∞
      const Q = quorumFromCurve(R, q);
      if (Q === 0) expect(got.capital).toBe(0);
      if (Q === null) expect(got.capital).toBe(Infinity);
    }
  });

  for (const f of fixtures) it(`${f.name}: solves exactly on the live pool and its coalition stops the sale`, () => {
    const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
    const tau = b.spotPrice * 0.95;
    const R = dualCurve(b.market, tau).worstDepth;
    const q = (R[1] + R[2]) / 2 || R[0] / 2;
    const W = b.market.controllers.map((c) => b.controllers.find((x) => x.id === c.id)!.quoteValue);
    const res = minWithdrawnCapital(b.market, tau, q, W);
    expect(res.exact).toBe(true);
    expect(Number.isFinite(res.capital)).toBe(true);
    expect(depth(capacityWithout(b.market, res.coalition), b.market.prices, tau)).toBeLessThan(q);
    // never more than the cheapest coalition of size Q found by the quorum solver
    const Q = quorumFromCurve(R, q)!;
    const coal = dualCurve(b.market, tau).coalitions[Q];
    expect(res.capital).toBeLessThanOrEqual(coal.reduce((s, i) => s + W[i], 0) * (1 + 1e-12));
  });
});
