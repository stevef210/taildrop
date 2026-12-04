import { describe, expect, it } from "vitest";
import {
  Market, sparse, dualCurve, dualDepth, enumerateWorst, depth, totalCapacity, quorumFromCurve, hhi, largestByValueCurve, proceeds, greedyCurve, capacityWithout,
} from "../src/engine/quorum.js";

function fromDense(prices: number[], rows: number[][], fixed?: number[]): Market {
  return {
    prices: Float64Array.from(prices),
    fixed: Float64Array.from(fixed ?? prices.map(() => 0)),
    controllers: rows.map((r, i) => ({ id: `o${i}`, alloc: sparse(r.map((c, j) => [j, c] as [number, number])) })),
  };
}

// Seeded PRNG (mulberry32) so failures are reproducible.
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

describe("E1 matched-marginals counterexample (research bundle)", () => {
  const P = [1, 0.99, 0.96, 0.9];
  const A = fromDense(P, [[20, 50, 0, 30], [20, 10, 60, 10]]);
  const B = fromDense(P, [[20, 30, 30, 20], [20, 30, 30, 20]]);
  const tau = 1 * (1 - 0.02);

  it("has identical baseline depth and HHI", () => {
    expect(depth(totalCapacity(A), A.prices, tau)).toBeCloseTo(162.5, 9);
    expect(depth(totalCapacity(B), B.prices, tau)).toBeCloseTo(162.5, 9);
    expect(hhi(A)).toBeCloseTo(hhi(B), 9);
  });

  it("separates worst single withdrawal and quorum", () => {
    const a = dualCurve(A, tau);
    const b = dualCurve(B, tau);
    expect(a.worstDepth[1]).toBeCloseTo(55, 9);
    expect(b.worstDepth[1]).toBeCloseTo(81.25, 9);
    expect(quorumFromCurve(a.worstDepth, 75)).toBe(1);
    expect(quorumFromCurve(b.worstDepth, 75)).toBe(2);
    expect(a.coalitions[1]).toEqual([0]);
  });
});

describe("dual breakpoint algorithm vs exhaustive enumeration", () => {
  it("matches on 1,000 randomized markets for every budget k", () => {
    const r = rng(20261202);
    let maxErr = 0;
    for (let c = 0; c < 1000; c++) {
      const n = 1 + Math.floor(r() * 8);
      const b = 1 + Math.floor(r() * 10);
      const prices = Array.from({ length: b }, () => 0.65 + r() * 0.45).sort((x, y) => y - x);
      const eps = [0.01, 0.02, 0.05, 0.1, 0.2][Math.floor(r() * 5)];
      const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => (r() > 0.3 ? r() * 100 : 0)));
      const fixed = Array.from({ length: b }, () => (r() > 0.5 ? r() * 20 : 0));
      const m = fromDense(prices, rows, fixed);
      const tau = 1 - eps;
      const dual = dualCurve(m, tau).worstDepth;
      const exact = enumerateWorst(m, tau);
      for (let k = 0; k <= n; k++) {
        const err = Math.abs(dual[k] - exact[k]);
        maxErr = Math.max(maxErr, err);
        expect(err).toBeLessThan(1e-7 + 1e-9 * Math.abs(exact[k]));
      }
    }
    expect(maxErr).toBeLessThan(1e-7);
  });

  it("reports a coalition that actually achieves the worst depth", () => {
    const r = rng(7);
    for (let c = 0; c < 200; c++) {
      const n = 2 + Math.floor(r() * 6);
      const b = 2 + Math.floor(r() * 8);
      const prices = Array.from({ length: b }, () => 0.7 + r() * 0.4).sort((x, y) => y - x);
      const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => (r() > 0.4 ? r() * 50 : 0)));
      const m = fromDense(prices, rows);
      const tau = 0.97;
      const res = dualCurve(m, tau);
      for (let k = 0; k <= n; k++) {
        const removed = new Set(res.coalitions[k]);
        expect(removed.size).toBe(k);
        const cap = totalCapacity(m);
        for (const i of removed) {
          const a = m.controllers[i].alloc;
          for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] -= a.caps[t];
        }
        const d = depth(cap.map((x) => Math.max(0, x)), m.prices, tau);
        expect(Math.abs(d - res.worstDepth[k])).toBeLessThan(1e-7 * Math.max(1, d));
      }
    }
  });

  it("is monotone, homogeneous and fast on a 2,000 × 100 market", () => {
    const r = rng(1);
    const n = 2000, b = 100;
    const prices = Array.from({ length: b }, (_, j) => 1 - (0.3 * j) / (b - 1));
    const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => r() * 100));
    const m = fromDense(prices, rows);
    const t0 = performance.now();
    const res = dualCurve(m, 0.98);
    const ms = performance.now() - t0;
    for (let k = 1; k <= n; k++) expect(res.worstDepth[k]).toBeLessThanOrEqual(res.worstDepth[k - 1] + 1e-9);
    expect(res.worstDepth[n]).toBeCloseTo(0, 6);
    expect(ms).toBeLessThan(5000);
    // homogeneity: scaling all capacity by 3 scales every R_k by 3
    const m3: Market = { ...m, controllers: m.controllers.map((c) => ({ ...c, alloc: { bins: c.alloc.bins, caps: c.alloc.caps.map((x) => 3 * x) } })) };
    const res3 = dualCurve(m3, 0.98);
    for (const k of [0, 1, 10, 500]) expect(res3.worstDepth[k]).toBeCloseTo(3 * res.worstDepth[k], 4);
  });
});

describe("conventional baselines", () => {
  it("largest-by-value stress never reports less depth than the exact worst case", () => {
    const r = rng(99);
    for (let c = 0; c < 300; c++) {
      const n = 2 + Math.floor(r() * 7);
      const b = 2 + Math.floor(r() * 8);
      const prices = Array.from({ length: b }, () => 0.7 + r() * 0.4).sort((x, y) => y - x);
      const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => (r() > 0.4 ? r() * 50 : 0)));
      const m = fromDense(prices, rows);
      const exact = dualCurve(m, 0.97).worstDepth;
      const naive = largestByValueCurve(m, 0.97);
      for (let k = 0; k < naive.length; k++) expect(naive[k]).toBeGreaterThanOrEqual(exact[k] - 1e-9);
    }
  });

  it("capped service loss is not submodular (two redundant venues)", () => {
    const served = (removed: Set<number>) => Math.min(1, 2 - removed.size);
    expect(served(new Set()) - served(new Set([0]))).toBe(0);
    expect(served(new Set([1])) - served(new Set([0, 1]))).toBe(1);
  });

  it("proceeds() returns null when capacity is insufficient", () => {
    expect(proceeds([1, 1], [1, 0.9], 3)).toBeNull();
    expect(proceeds([1, 1], [1, 0.9], 1.5)).toBeCloseTo(1.45, 12);
  });
});

// Greedy removal (each step drops the controller whose exit lowers depth most) has no guarantee.
// Three bins at 1.00 / 0.95 / 0.90, τ = 0.95. The first greedy step is unambiguous: dropping A
// leaves 12, B or C leave 13. Then B or C alone leaves 6, but dropping B and C together leaves
// only A, whose depth is 5. A sale of 5.5 has exact Q = 2 and greedy Q = 3.
describe("greedy has no guarantee", () => {
  const m = fromDense([1.0, 0.95, 0.9], [[1, 3, 3], [4, 0, 2], [2, 4, 0]]);
  const tau = 0.95;
  it("its first step is the unique best single removal, yet it misses the worst pair", () => {
    const single = [0, 1, 2].map((i) => depth(capacityWithout(m, [i]), m.prices, tau));
    expect(single.map((x) => +x.toFixed(9))).toEqual([12, 13, 13]);
    const exact = enumerateWorst(m, tau), greedy = greedyCurve(m, tau), dual = dualCurve(m, tau).worstDepth;
    expect(exact[2]).toBeCloseTo(5, 9);
    expect(dual[2]).toBeCloseTo(5, 9);
    expect(greedy[2]).toBeCloseTo(6, 9);
    expect(quorumFromCurve(dual, 5.5)).toBe(2);
    expect(quorumFromCurve(greedy, 5.5)).toBe(3);
  });
});

describe("dualDepth (coalition-free dual curve)", () => {
  const randomCase = (r: () => number, nMax: number, bMax: number) => {
    const n = 1 + Math.floor(r() * nMax);
    const b = 1 + Math.floor(r() * bMax);
    const prices = Array.from({ length: b }, () => 0.65 + r() * 0.45).sort((x, y) => y - x);
    const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => (r() > 0.3 ? r() * 100 : 0)));
    const fixed = Array.from({ length: b }, () => (r() > 0.5 ? r() * 20 : 0));
    return { m: fromDense(prices, rows, fixed), tau: 1 - [0.01, 0.02, 0.05, 0.1, 0.2][Math.floor(r() * 5)] };
  };

  it("matches exhaustive enumeration on 1,000 randomized markets", () => {
    const r = rng(20261204);
    for (let c = 0; c < 1000; c++) {
      const { m, tau } = randomCase(r, 8, 10);
      const fast = dualDepth(m, tau), exact = enumerateWorst(m, tau);
      for (let k = 0; k < exact.length; k++) expect(Math.abs(fast[k] - exact[k])).toBeLessThan(1e-7 + 1e-9 * Math.abs(exact[k]));
    }
  });

  it("agrees with dualCurve to float rounding, and gives the same quorum, on larger markets", () => {
    const r = rng(4242);
    for (let c = 0; c < 200; c++) {
      const { m, tau } = randomCase(r, 60, 120);
      const fast = dualDepth(m, tau), ref = dualCurve(m, tau).worstDepth;
      const scale = Math.max(ref[0], 1e-300);
      for (let k = 0; k < ref.length; k++) expect(Math.abs(fast[k] - ref[k]) / scale).toBeLessThan(1e-12);
      for (const f of [0.05, 0.2, 0.5, 0.9]) expect(quorumFromCurve(fast, ref[0] * f)).toBe(quorumFromCurve(ref, ref[0] * f));
    }
  });

  it("handles a market with nothing below τ, and controllers with no capacity", () => {
    const m = fromDense([1.0, 0.99], [[5, 5], [0, 0]]);
    expect(Array.from(dualDepth(m, 0.9))).toEqual(Array.from(dualCurve(m, 0.9).worstDepth));
  });
});

describe("dualCurve with allocations listed out of bin order", () => {
  it("gives the same curve as the same market listed in bin order", () => {
    const r = rng(99);
    for (let c = 0; c < 200; c++) {
      const b = 2 + Math.floor(r() * 12), n = 1 + Math.floor(r() * 6);
      const prices = Array.from({ length: b }, () => 0.65 + r() * 0.45).sort((x, y) => y - x);
      const rows = Array.from({ length: n }, () => Array.from({ length: b }, () => (r() > 0.3 ? r() * 100 : 0)));
      const sorted = fromDense(prices, rows);
      const shuffled: Market = { ...sorted, controllers: sorted.controllers.map((ctl) => {
        const order = Array.from(ctl.alloc.bins.keys()).reverse();
        return { ...ctl, alloc: { bins: Int32Array.from(order, (t) => ctl.alloc.bins[t]), caps: Float64Array.from(order, (t) => ctl.alloc.caps[t]) } };
      }) };
      const tau = 0.9;
      const a = dualCurve(sorted, tau).worstDepth, z = dualCurve(shuffled, tau).worstDepth;
      for (let k = 0; k < a.length; k++) expect(Math.abs(a[k] - z[k])).toBeLessThan(1e-9 * Math.max(1, a[0]));
    }
  });
});
