import { describe, expect, it } from "vitest";
import { sparse, dualCurve, enumerateWorst, depth, capacityWithout, type Market } from "../src/engine/quorum.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { fixtures } from "./load-fixtures.js";

/**
 * Worst coalitions are optimized per budget and need not be nested: the worst pair can leave out
 * the worst single wallet. Example from the external judge review (four providers, three bins).
 */
describe("worst coalitions are not nested across budgets", () => {
  const prices = [1.0, 0.9, 0.7];
  const rows: Record<string, number[]> = { A: [17, 20, 28], B: [26, 24, 2], C: [25, 28, 11], D: [1, 24, 21] };
  const ids = Object.keys(rows);
  const m: Market = {
    prices: Float64Array.from(prices),
    fixed: new Float64Array(prices.length),
    controllers: ids.map((id) => ({ id, alloc: sparse(rows[id].map((c, j) => [j, c] as [number, number])) })),
  };
  const tau = 0.85;
  const names = (idx: number[]) => idx.map((i) => ids[i]).sort().join("");

  it("worst single exit is A, worst pair is B+C, which does not contain A", () => {
    const d = dualCurve(m, tau);
    const e = enumerateWorst(m, tau);
    expect(d.worstDepth[1]).toBeCloseTo(162, 9);
    expect(d.worstDepth[2]).toBeCloseTo(94 + 2 / 3, 9);
    expect(e[1]).toBeCloseTo(162, 9);
    expect(e[2]).toBeCloseTo(94 + 2 / 3, 9);
    expect(names(d.coalitions[1])).toBe("A");
    expect(names(d.coalitions[2])).toBe("BC");
    expect(depth(capacityWithout(m, d.coalitions[2]), m.prices, tau)).toBeCloseTo(94 + 2 / 3, 9);
    // every pair containing A leaves more than B+C
    for (const other of [1, 2, 3]) expect(depth(capacityWithout(m, [0, other]), m.prices, tau)).toBeGreaterThan(94.67 + 1);
  });
});

describe("holders: per-budget coalitions and single-wallet exits (on fixtures)", () => {
  for (const f of fixtures) {
    it(`${f.name}: coalitions match the dual curve; the largest single-wallet loss is R0 − R1`, () => {
      const base = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05 });
      const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size: base.baselineDepth * 0.3 });
      const h = a.holders;
      expect(h.coalitions[0].k).toBe(0);
      expect(h.coalitions.length).toBe(h.kMax + 1);
      for (const c of h.coalitions) {
        expect(c.members.length).toBe(c.k);
        expect(c.worstDepth).toBeCloseTo(a.worstDepth[c.k] ?? c.worstDepth, 9);
      }
      // the existing k = 1..5 coalitions are the same sets
      for (const c of a.coalitions) if (c.k <= h.kMax) expect([...h.coalitions[c.k].members].sort()).toEqual(c.members.map((x) => x.id).sort());
      // every coalition member is listed with its details
      const listed = new Set(h.owners.map((o) => o.id));
      for (const c of h.coalitions) for (const id of c.members) expect(listed.has(id)).toBe(true);
      if (h.controllers > 0) {
        const maxLoss = Math.max(...h.owners.map((o) => o.depthLost));
        expect(maxLoss).toBeCloseTo(a.baselineDepth - a.worstDepth[1], 6);
      }
      // per-owner bucket capacity never exceeds the bucket totals
      const bk = a.liquidityMap.buckets;
      for (const o of h.owners) o.buckets.forEach((b, t) => expect(o.bucketCaps[t]).toBeLessThanOrEqual(bk[b].total * (1 + 1e-9) + 1e-12));
      // where the sale ends moves deeper (or stops filling) as k grows
      const s0 = h.coalitions[0].saleEndPrice;
      if (s0 !== null && h.coalitions[1]) {
        const s1 = h.coalitions[1].saleEndPrice;
        if (s1 !== null) expect(s1).toBeLessThanOrEqual(s0 * (1 + 1e-12));
      }
    });
  }
});
