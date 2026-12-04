/**
 * Adaptive vs precommitted routing (docs/research/FAILURE-ANATOMY.md §13): which order of "seller routes"
 * and "LPs withdraw" TailDrop's multi-venue numbers assume. max_r min_S V ≤ min_S max_r V, so a seller
 * who fixes the routing before the withdrawals (precommitted) can get less than one who routes after
 * them (adaptive). These tests pin down which one each number is, so the labels can say it.
 */
import { describe, it, expect } from "vitest";
import { combineRoute, type RouteInput } from "../src/route.js";
import { dualCurve, type Market } from "../src/engine/quorum.js";
import { mulberry32 } from "../src/engine/union-estimator.js";

const mk = (prices: number[], fixed: number[], ctl: Array<[string, number[], number[]]>): Market => ({
  prices: Float64Array.from(prices), fixed: Float64Array.from(fixed),
  controllers: ctl.map(([id, bins, caps]) => ({ id, alloc: { bins: Int32Array.from(bins), caps: Float64Array.from(caps) } })),
});

describe("token level (merged venues): adaptive routing", () => {
  it("two venues of 100 and one LP who may leave either: the merged depth after 1 exit is 100, not the 50 a fixed 50/50 split guarantees", () => {
    // venue A and venue B, one controller each, 100 units at the same price: the token-level market merges them
    const m = mk([1], [0], [["lpA", [0], [100]], ["lpB", [0], [100]]]);
    const d = dualCurve(m, 0.99).worstDepth;
    expect(d[0]).toBeCloseTo(200, 9);
    expect(d[1]).toBeCloseTo(100, 9); // the seller sells everything into whichever venue is left: routing chosen after the exit
    // a split fixed in advance (50 to each venue) is guaranteed only 50 after one exit
    const precommitted = 50;
    expect(d[1]).toBeGreaterThan(precommitted);
  });
});

describe("route to settlement: the seller's tolerance split knows how many exits hit each leg", () => {
  const precommitted = (r: RouteInput, k: number) => {
    // the seller fixes ε1 before anything: max over ε1 of the worst over every count split
    let best = -Infinity;
    for (let g = 0; g < r.grid.length; g++) {
      let worst = Infinity;
      for (let k1 = 0; k1 <= k; k1++) worst = Math.min(worst, Math.min(r.leg1[g][k1], r.leg2[g][k - k1] / r.ref1));
      best = Math.max(best, worst);
    }
    return best;
  };

  it("combineRoute is min over the count split of max over ε1: never below the precommitted value, sometimes above", () => {
    let above = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const rnd = mulberry32(seed);
      const G = 2 + Math.floor(rnd() * 4), K = 1 + Math.floor(rnd() * 3);
      // depths falling in k, leg 1 rising and leg 2 falling with ε1 (more tolerance on leg 1 leaves less for leg 2)
      const leg1 = Array.from({ length: G }, (_, g) => { let v = 50 + 40 * g + 30 * rnd(); return Array.from({ length: K + 1 }, () => (v = v * (0.3 + 0.6 * rnd()))); });
      const leg2 = Array.from({ length: G }, (_, g) => { let v = 200 - 40 * g + 30 * rnd(); return Array.from({ length: K + 1 }, () => (v = v * (0.3 + 0.6 * rnd()))); });
      const r: RouteInput = { eps: 0.05, grid: Array.from({ length: G }, (_, g) => (0.05 * g) / G), leg1, leg2, ref1: 1, kMax: K, shared: 0 };
      const { depth } = combineRoute(r);
      for (let k = 0; k <= K; k++) {
        const p = precommitted(r, k);
        expect(depth[k]).toBeGreaterThanOrEqual(p - 1e-12);
        if (depth[k] > p + 1e-9) above++;
      }
    }
    expect(above).toBeGreaterThan(0); // so the route's D_k is not a lower bound for a seller who must fix ε1 in advance
  });

  it("a two-grid example where knowing the count split matters", () => {
    // ε1 = grid[0] protects against an exit on leg 1, grid[1] against one on leg 2
    const r: RouteInput = { eps: 0.05, grid: [0.01, 0.04], ref1: 1, kMax: 1, shared: 0,
      leg1: [[100, 10], [100, 90]], leg2: [[100, 90], [100, 10]] };
    expect(combineRoute(r).depth[1]).toBe(90); // the seller picks ε1 after learning which leg was hit
    expect(precommitted(r, 1)).toBe(10); // fixed in advance, the adversary hits the other leg
  });
});
