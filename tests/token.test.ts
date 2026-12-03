/** Token-level (multi-venue) market assembly: src/token.ts helpers on captured pools. */
import { describe, it, expect } from "vitest";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, quorumFromCurve, depth, totalCapacity } from "../src/engine/quorum.js";
import { marketLevels, marketFrom, cpmmLevels } from "../src/token.js";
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
});
