/** Token-level (multi-venue) market assembly: src/token.ts helpers on captured pools. */
import { describe, it, expect } from "vitest";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, quorumFromCurve, depth, totalCapacity } from "../src/engine/quorum.js";
import { marketLevels, marketFrom, cpmmLevels, coarsenPrice, type Level } from "../src/token.js";
import { fixtures } from "./load-fixtures.js";

describe.each(fixtures.map((f: any) => [f.name, f] as const))("%s", (_n, f: any) => {
  const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
  const quoteUsd = 1.7;
  const tau = b.spotPrice * 0.95;

  it("a single pool rebuilt from USD levels has the same worst-case depth curve", () => {
    const { market } = marketFrom(marketLevels(b.market, quoteUsd, "p"), "fixed");
    const R = dualCurve(b.market, tau).worstDepth;
    const U = dualCurve(market, tau * quoteUsd).worstDepth;
    expect(market.controllers.length).toBe(b.market.controllers.length);
    for (let k = 0; k < Math.min(8, R.length); k++) expect(U[k]).toBeCloseTo(R[k], Math.max(0, 8 - Math.ceil(Math.log10(Math.max(1, R[k])))));
  });

  it("coarsening far-below levels is conservative and close to exact", () => {
    const L = marketLevels(b.market, quoteUsd, "p");
    for (const e of [0.02, 0.05, 0.1]) {
      const t = b.spotPrice * quoteUsd * (1 - e);
      const exact = marketFrom(L, "fixed").market;
      const coarse = marketFrom(L, "fixed", { tau: t }).market;
      expect(coarse.prices.length).toBeLessThanOrEqual(exact.prices.length);
      const R = dualCurve(exact, t).worstDepth, C = dualCurve(coarse, t).worstDepth;
      for (let k = 0; k < Math.min(8, R.length); k++) {
        expect(C[k]).toBeLessThanOrEqual(R[k] * (1 + 1e-9));
        if (R[k] > 0) expect((R[k] - C[k]) / R[k]).toBeLessThan(0.001);
      }
    }
  });

  it("two pools with the same LPs merge controllers by address; distinct venues do not", () => {
    const L = marketLevels(b.market, quoteUsd, "p");
    const shared = marketFrom([...L, ...L.map((l) => ({ ...l, venue: "q" }))], "fixed").market;
    expect(shared.controllers.length).toBe(b.market.controllers.length);
    const R1 = dualCurve(marketFrom(L, "fixed").market, tau * quoteUsd).worstDepth;
    const R2 = dualCurve(shared, tau * quoteUsd).worstDepth;
    // twice the liquidity, same owners: depth doubles at every k, so the quorum is unchanged
    for (let k = 0; k < Math.min(6, R1.length); k++) expect(R2[k]).toBeCloseTo(2 * R1[k], 3);
    for (const size of [R1[0] * 0.1, R1[0] * 0.5]) expect(quorumFromCurve(R2, 2 * size)).toBe(quorumFromCurve(R1, size));
  });
});

describe("price coarsening", () => {
  it("never raises a price, leaves near-threshold prices exact, and lands on a shared grid", () => {
    const c = { tau: 100 };
    for (const p of [150, 100, 95, 90.01]) expect(coarsenPrice(p, c)).toBe(p);
    for (let p = 89.9; p > 1; p *= 0.987) {
      const q = coarsenPrice(p, c);
      expect(q).toBeLessThanOrEqual(p);
      expect(q).toBeGreaterThan(p * (1 - 0.001) - 1e-9);
    }
    expect(coarsenPrice(80.00001, c)).toBe(coarsenPrice(80.00002, c));
  });
});

describe("constant-product venue slices", () => {
  const x = 1_000_000, y = 50_000, fee = 0.003, q = 2;
  const L = cpmmLevels("v", x, y, fee, q);
  const out = (d: number) => (y * d * (1 - fee)) / (x + d * (1 - fee));

  it("levels are descending and their proceeds sum to the curve's output", () => {
    for (let i = 1; i < L.length; i++) expect(L[i].usdPrice).toBeLessThan(L[i - 1].usdPrice);
    const sold = L.reduce((s, l) => s + l.cap, 0);
    const usd = L.reduce((s, l) => s + l.cap * l.usdPrice, 0);
    expect(usd / q).toBeCloseTo(out(sold), 6);
  });

  it("depth to a 5% discount matches the closed form (average-price discount) within one slice", () => {
    const spot = (y / x) * (1 - fee) * q;
    const { market } = marketFrom(L, "fixed");
    const got = depth(totalCapacity(market), market.prices, spot * 0.95);
    // all-in ε: average price proceeds(d)/d = spot·x/(x+d(1−f)) ≥ 0.95·spot
    const exact = (x * (1 / 0.95 - 1)) / (1 - fee);
    expect(Math.abs(got - exact) / exact).toBeLessThan(0.01);
  });

  it("withdrawable mode turns each venue into one controller", () => {
    const m = marketFrom([...L, ...cpmmLevels("w", x, y, fee, q)], "withdrawable").market;
    expect(m.controllers.map((c) => c.id).sort()).toEqual(["venue:v", "venue:w"]);
    expect(m.fixed.reduce((s, v) => s + v, 0)).toBe(0);
  });

  // TD-03: locked DLMM liquidity used to become a withdrawable "venue:" controller in this mode
  it("withdrawable mode leaves locked DLMM liquidity in place", () => {
    const dlmm: Level[] = [
      { usdPrice: 1.0, cap: 50, owner: null, venue: "dlmm", kind: "locked" },
      { usdPrice: 0.99, cap: 30, owner: "lp1", venue: "dlmm", kind: "position" },
    ];
    for (const mode of ["fixed", "withdrawable"] as const) {
      const m = marketFrom([...dlmm, ...cpmmLevels("w", x, y, fee, q)], mode).market;
      expect(m.fixed.reduce((s, v) => s + v, 0), mode).toBeGreaterThanOrEqual(50);
      expect(m.controllers.some((c) => c.id === "venue:dlmm"), mode).toBe(false);
      // the worst coalition of every size still leaves the locked 50 units at the top price
      const R = dualCurve(m, 0.995).worstDepth;
      expect(R[R.length - 1], mode).toBeGreaterThanOrEqual(50 - 1e-9);
    }
  });
});
