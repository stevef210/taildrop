/**
 * Typed quorum results (src/engine/quorum.ts classifyQuorum, src/route.ts routeQuorum): a curve cut
 * at kMax never reports "infinite" for "no failure within kMax" (audit, docs/JUDGE_PREP.md §2.11).
 */
import { describe, it, expect } from "vitest";
import { classifyQuorum, quorumFromCurve, dualCurve, type Market } from "../src/engine/quorum.js";
import { combineRoute, routeQuorum } from "../src/route.js";

/** one bin at `price`, `n` controllers of `each` units, plus `fixed` units nobody can withdraw */
function equalMarket(n: number, each: number, price = 1, fixed = 0): Market {
  return {
    prices: Float64Array.of(price),
    fixed: Float64Array.of(fixed),
    controllers: Array.from({ length: n }, (_, i) => ({ id: `C${i}`, alloc: { bins: Int32Array.of(0), caps: Float64Array.of(each) } })),
  };
}

const pad = (w: Float64Array, kMax: number) => Array.from({ length: kMax + 1 }, (_, k) => w[Math.min(k, w.length - 1)]);

/** the two-leg route curve D_0..D_kMax for legs m1, m2 at 1:1 reference prices, no shared LPs */
function routeCurve(m1: Market, m2: Market, kMax: number, eps = 0.05, N = 4) {
  const grid = Array.from({ length: N + 1 }, (_, i) => (eps * i) / N);
  const leg1 = grid.map((e1) => pad(dualCurve(m1, 1 - e1).worstDepth, kMax));
  const leg2 = grid.map((e1) => pad(dualCurve(m2, 1 - (1 - (1 - eps) / (1 - e1))).worstDepth, kMax));
  return combineRoute({ eps, grid, leg1, leg2, ref1: 1, kMax, shared: 0 });
}

describe("classifyQuorum", () => {
  it("finite when the curve fails", () => {
    expect(classifyQuorum([10, 8, 3], 5, 2)).toEqual({ kind: "finite", value: 2 });
    expect(classifyQuorum([4], 5, 0)).toEqual({ kind: "finite", value: 0 });
  });
  it("infinite only when the curve reaches every controller", () => {
    expect(classifyQuorum([10, 9, 8], 5, 2)).toEqual({ kind: "infinite", controllers: 2 });
    expect(classifyQuorum([10, 9, 8], 5, 1)).toEqual({ kind: "infinite", controllers: 1 });
  });
  it("beyond-budget when the curve stops before every controller is removed", () => {
    expect(classifyQuorum([10, 9, 8], 5, 3)).toEqual({ kind: "beyond-budget", evaluatedThrough: 2 });
    expect(classifyQuorum([10, 9, 8], 5, null)).toEqual({ kind: "beyond-budget", evaluatedThrough: 2 });
  });
});

describe("audit counterexample: 10 equal controllers per leg, 1:1, sale 40", () => {
  const m1 = equalMarket(10, 10), m2 = equalMarket(10, 10), size = 40, union = 20;

  it("kMax = 5: no failure in budgets 0..5, so beyond budget, evaluated through 5 — never infinite", () => {
    const r = routeCurve(m1, m2, 5);
    expect(r.depth.every((d) => d >= size)).toBe(true);
    // the legacy number is null here; read alone it looked like ∞
    expect(quorumFromCurve(Float64Array.from(r.depth), size)).toBe(null);
    const q = routeQuorum(r.depth, size, union);
    expect(q.quorum).toBe(null);
    expect(q.quorumResult).toEqual({ kind: "beyond-budget", evaluatedThrough: 5 });
  });

  it("the full curve fails at 7", () => {
    const r = routeCurve(m1, m2, union);
    expect(r.depth[6]).toBeCloseTo(40, 9);
    expect(r.depth[7]).toBeCloseTo(30, 9);
    const q = routeQuorum(r.depth, size, union);
    expect(q.quorum).toBe(7);
    expect(q.quorumResult).toEqual({ kind: "finite", value: 7 });
  });

  it("is infinite only when the full curve never fails (locked liquidity on both legs)", () => {
    const l1 = equalMarket(10, 10, 1, 50), l2 = equalMarket(10, 10, 1, 50);
    expect(routeQuorum(routeCurve(l1, l2, union).depth, size, union).quorumResult).toEqual({ kind: "infinite", controllers: 20 });
    // the same market cut at 5 is still only beyond budget
    expect(routeQuorum(routeCurve(l1, l2, 5).depth, size, union).quorumResult).toEqual({ kind: "beyond-budget", evaluatedThrough: 5 });
  });
});
