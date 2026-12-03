/**
 * Quote asset dependency (src/route.ts): the two-leg route bound never exceeds the true worst case
 * (brute force over every coalition, shared LPs hitting both legs), is exact with no withdrawals,
 * and reduces to the direct pool when the second leg is unlimited.
 */
import { describe, it, expect } from "vitest";
import { combineRoute, eps2Of } from "../src/route.js";
import { dualCurve, capacityWithout, depth, type Market } from "../src/engine/quorum.js";

// small deterministic random numbers
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }

function market(rand: () => number, ref: number, ids: string[], bins = 8): Market {
  const prices = Float64Array.from({ length: bins }, (_, j) => ref * (1 - 0.002 - j * 0.009));
  const fixed = Float64Array.from({ length: bins }, () => (rand() < 0.3 ? rand() * 2 : 0));
  const controllers = ids.map((id) => {
    const nb = 1 + Math.floor(rand() * 3), start = Math.floor(rand() * (bins - nb));
    return { id, alloc: { bins: Int32Array.from({ length: nb }, (_, t) => start + t), caps: Float64Array.from({ length: nb }, () => 0.5 + rand() * 4) } };
  });
  return { prices, fixed, controllers };
}

const pad = (w: Float64Array, kMax: number) => Array.from({ length: kMax + 1 }, (_, k) => w[Math.min(k, w.length - 1)]);

function subsets<T>(xs: T[], maxSize: number): T[][] {
  const out: T[][] = [[]];
  for (const x of xs) for (const s of out.slice()) if (s.length < maxSize) out.push([...s, x]);
  return out;
}

describe("route bound", () => {
  it("eps2Of keeps the whole route within eps", () => {
    for (const eps of [0.02, 0.05, 0.1]) for (const e1 of [0, eps / 3, eps]) expect((1 - e1) * (1 - eps2Of(eps, e1))).toBeCloseTo(1 - eps, 12);
  });

  for (let seed = 1; seed <= 40; seed++) {
    it(`never exceeds the brute-force worst case (seed ${seed})`, () => {
      const rand = rng(seed);
      const eps = 0.05, ref1 = 2, ref2 = 1, kMax = 3, N = 10;
      const sharedIds = seed % 3 === 0 ? [] : ["S1", "S2"].slice(0, 1 + (seed % 2));
      const ids1 = [...sharedIds, "A1", "A2", "A3"], ids2 = [...sharedIds, "B1", "B2"];
      const m1 = market(rand, ref1, ids1), m2 = market(rand, ref2, ids2);
      const grid = Array.from({ length: N + 1 }, (_, i) => (eps * i) / N);
      const t1 = grid.map((e1) => ref1 * (1 - e1)), t2 = grid.map((e1) => ref2 * (1 - eps2Of(eps, e1)));
      const leg1 = t1.map((t) => pad(dualCurve(m1, t).worstDepth, kMax));
      const leg2 = t2.map((t) => pad(dualCurve(m2, t).worstDepth, kMax));
      const r = combineRoute({ eps, grid, leg1, leg2, ref1, kMax, shared: sharedIds.length });

      const all = [...new Set([...ids1, ...ids2])];
      for (let k = 0; k <= kMax; k++) {
        let truth = Infinity;
        for (const C of subsets(all, k)) {
          const rm1 = C.map((id) => ids1.indexOf(id)).filter((i) => i >= 0), rm2 = C.map((id) => ids2.indexOf(id)).filter((i) => i >= 0);
          const c1 = capacityWithout(m1, rm1), c2 = capacityWithout(m2, rm2);
          let best = -Infinity;
          grid.forEach((_, g) => { best = Math.max(best, Math.min(depth(c1, m1.prices, t1[g]), depth(c2, m2.prices, t2[g]) / ref1)); });
          truth = Math.min(truth, best);
        }
        expect(r.depth[k]).toBeLessThanOrEqual(truth + 1e-9);
        if (k === 0) expect(r.depth[0]).toBeCloseTo(truth, 9);
        // every reported split respects the budget, counting shared LPs twice at most
        const s = r.steps[k];
        expect(s.k1).toBeLessThanOrEqual(k);
        expect(s.k2).toBeLessThanOrEqual(k);
        expect(s.k1 + s.k2).toBeLessThanOrEqual(k + Math.min(k, sharedIds.length));
      }
      // monotone: more withdrawals never leave more depth
      for (let k = 1; k <= kMax; k++) expect(r.depth[k]).toBeLessThanOrEqual(r.depth[k - 1] + 1e-12);
    });
  }

  it("with an unlimited second leg it is the pool alone at the whole tolerance", () => {
    const rand = rng(7);
    const eps = 0.05, ref1 = 3, kMax = 4, N = 8;
    const m1 = market(rand, ref1, ["A", "B", "C", "D"]);
    const grid = Array.from({ length: N + 1 }, (_, i) => (eps * i) / N);
    const leg1 = grid.map((e1) => pad(dualCurve(m1, ref1 * (1 - e1)).worstDepth, kMax));
    const leg2 = grid.map(() => new Array(kMax + 1).fill(1e12));
    const r = combineRoute({ eps, grid, leg1, leg2, ref1, kMax, shared: 0 });
    const direct = pad(dualCurve(m1, ref1 * (1 - eps)).worstDepth, kMax);
    for (let k = 0; k <= kMax; k++) expect(r.depth[k]).toBeCloseTo(direct[k], 12);
  });

  it("with an empty second leg nothing can be sold", () => {
    const r = combineRoute({ eps: 0.05, grid: [0, 0.05], leg1: [[5, 4], [9, 7]], leg2: [[0, 0], [0, 0]], ref1: 1, kMax: 1, shared: 0 });
    expect(r.depth).toEqual([0, 0]);
    expect(r.steps[0].binding).toBe("leg2");
  });
});

// TD-06/07: no modeled settlement venue is "no supported route", not an Exit Quorum of 0
describe("quoteRoute without a settlement venue", async () => {
  const { quoteRoute, SETTLEMENT } = await import("../src/route.js");
  const { fixtures } = await import("./load-fixtures.js");
  const { buildMarket } = await import("../src/model/build.js");
  const f = fixtures.find((x) => ["sellX", "sellY"].some((side) => !(buildMarket(x.snap, { side: side as any, partition: "address", unknown: "fixed", nowSec: x.nowSec }).quoteToken.mint in SETTLEMENT)));
  it.skipIf(!f)("reports noSettlementRoute with a null quorum", async () => {
    const side = (["sellX", "sellY"] as const).find((s) => !(buildMarket(f!.snap, { side: s, partition: "address", unknown: "fixed", nowSec: f!.nowSec }).quoteToken.mint in SETTLEMENT))!;
    const cg = { tokenPools: async () => [], poolsMulti: async () => [] } as any;
    const r: any = await quoteRoute({ cg, conn: {} as any, loadSnapshot: async () => { throw new Error("unused"); }, curves: async () => ({ curves: [], controllers: [] }) },
      { pool: f!.snap.pool, snap: f!.snap, side, eps: 0.05, size: 1, nowSec: f!.nowSec, soldUsd: 1, quoteUsd: 1 } as any);
    expect(r.settled).toBe(false);
    expect(r.noSettlementRoute).toBe(true);
    expect(r.scenarios.allVenues.quorum).toBe(null);
    expect(r.scenarios.dlmm.quorum).toBe(null);
    expect(r.scenarios.allVenues.quorumResult.kind).toBe("not-evaluated");
    expect(r.scenarios.dlmm.quorumResult.kind).toBe("not-evaluated");
    expect(r.scenarios.dlmm.basis).toBe("lower-bound");
    expect(r.scenarios.allVenues.basis).toBe("approximate");
    expect(r.note).toContain("not a quorum of 0");
  });

  it.skipIf(!f)("the pool alone uses the full curve: finite or infinite, never cut at kMax", async () => {
    const side = (["sellX", "sellY"] as const).find((s) => !(buildMarket(f!.snap, { side: s, partition: "address", unknown: "fixed", nowSec: f!.nowSec }).quoteToken.mint in SETTLEMENT))!;
    const b = buildMarket(f!.snap, { side, partition: "address", unknown: "fixed", nowSec: f!.nowSec });
    const { dualCurve, quorumFromCurve } = await import("../src/engine/quorum.js");
    const full = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
    const cg = { tokenPools: async () => [], poolsMulti: async () => [] } as any;
    // a sale between R_kMax and R_n, when the pool has more than kMax controllers, has Q > kMax
    const kMax = 1;
    const size = full.length > 2 && full[full.length - 1] < full[kMax] ? (full[kMax] + full[full.length - 1]) / 2 : full[0] / 2;
    const r: any = await quoteRoute({ cg, conn: {} as any, loadSnapshot: async () => { throw new Error("unused"); }, curves: async () => ({ curves: [], controllers: [] }) },
      { pool: f!.snap.pool, snap: f!.snap, side, eps: 0.05, size, kMax, nowSec: f!.nowSec, soldUsd: 1, quoteUsd: 1 } as any);
    const Q = quorumFromCurve(full, size);
    expect(r.direct.quorum).toBe(Q);
    expect(r.direct.quorumResult.kind).toBe(Q === null ? "infinite" : "finite");
    expect(r.direct.worstDepth).toHaveLength(kMax + 1);
  });
});
