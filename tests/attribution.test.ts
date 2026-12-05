/**
 * Change attribution (src/attribution.ts): mixed states reproduce the originals, each synthetic
 * change is attributed to the factor that made it, and the three Shapley parts always add up to
 * the observed change.
 */
import { describe, it, expect } from "vitest";
import { attributeChange, composeSnapshot, FACTORS } from "../src/attribution.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve } from "../src/engine/quorum.js";
import { encodeSnapshot, decodeSnapshot } from "../src/fixture.js";
import { fixtures } from "./load-fixtures.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

const clone = (s: PoolSnapshot): PoolSnapshot => decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(s))));
const at = (s: PoolSnapshot, minutes: number): PoolSnapshot => ({ ...s, fetchedAt: new Date(Date.parse(s.fetchedAt) + minutes * 60_000).toISOString() });
const curve = (s: PoolSnapshot, side: "sellX" | "sellY", eps: number, nowSec: number) => {
  const b = buildMarket(s, { side, partition: "address", unknown: "fixed", nowSec });
  return { b, R: dualCurve(b.market, b.spotPrice * (1 - eps)).worstDepth };
};
const sideOf = (f: any): "sellX" | "sellY" => (buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec }).market.prices.length ? "sellX" : "sellY");
const sizeFor = (R: Float64Array) => (R[1] + R[2]) / 2 || R[0] / 2;
const sumParts = (a: ReturnType<typeof attributeChange>, k: number) => FACTORS.reduce((s, f) => s + a.shapley[f][k], 0);

describe("mixed states", () => {
  for (const f of fixtures) {
    it(`${f.name}: every mix of a snapshot with its own copy reproduces it`, () => {
      const A = f.snap as PoolSnapshot, B = clone(A);
      const side = sideOf(f);
      const ref = curve(A, side, 0.05, Date.parse(A.fetchedAt) / 1000).R;
      for (const m of ["a", "b"] as const) for (const fe of ["a", "b"] as const) for (const l of ["a", "b"] as const) {
        const { snap, nowSec } = composeSnapshot(A, B, { market: m, fees: fe, lps: l });
        const R = curve(snap, side, 0.05, nowSec).R;
        const scale = Math.max(1e-30, ref[0]);
        expect(R.length).toBe(ref.length);
        for (let k = 0; k < R.length; k++) expect(Math.abs(R[k] - ref[k]) / scale).toBeLessThan(1e-9);
      }
    });
  }
});

describe("synthetic changes go to the right factor", () => {
  for (const f of fixtures) {
    const A = f.snap as PoolSnapshot;
    const side = sideOf(f);
    const base = curve(A, side, 0.05, Date.parse(A.fetchedAt) / 1000);
    const size = sizeFor(base.R);
    const p = { side, eps: 0.05, size, kMax: 5 };

    // the controller that matters most for this sale: the worst single withdrawal at 5 %
    const worst1 = () => base.b.market.controllers[dualCurve(base.b.market, base.b.spotPrice * 0.95).coalitions[1][0]];

    it(`${f.name}: the worst single LP withdraws → all of it is LP change, and it is that LP`, () => {
      const top = worst1();
      const B = clone(A);
      B.positions = B.positions.filter((x) => x.owner !== top.id);
      B.limitOrders = B.limitOrders.filter((x) => x.owner !== top.id);
      // bin supply and reserves shrink with the withdrawal (pro rata, as the program pays out)
      for (const pos of A.positions.filter((x) => x.owner === top.id)) pos.shares.forEach((s, i) => {
        const bin = B.bins.get(pos.lowerBinId + i);
        if (!bin || s === 0n || bin.liquiditySupply === 0n) return;
        bin.amountX -= (s * bin.amountX) / bin.liquiditySupply;
        bin.amountY -= (s * bin.amountY) / bin.liquiditySupply;
        bin.liquiditySupply -= s;
      });
      const a = attributeChange(A, B, p);
      for (let k = 0; k <= 5; k++) {
        const scale = Math.max(1e-30, a.before.worstDepth[0]);
        expect(Math.abs(sumParts(a, k) - a.delta[k]) / scale).toBeLessThan(1e-9);
        // bins the LP held most of are rebuilt from conserved share value; floor rounding of about one
        // raw unit per bin leaves a residue of a few 1e-6 on low-decimal tokens (spcx-ant)
        expect(Math.abs(a.shapley.market[k]) / scale).toBeLessThan(1e-5);
        expect(Math.abs(a.shapley.fees[k]) / scale).toBeLessThan(1e-9);
      }
      expect(a.delta[0]).toBeLessThan(0);
      const o = a.owners.find((x) => x.owner === top.id)!;
      expect(o.change).toBe("exited");
      expect(Math.abs(o.effect[0] - a.delta[0]) / Math.max(1e-30, a.before.worstDepth[0])).toBeLessThan(1e-5); // same rounding as above
    });

    it(`${f.name}: the worst single LP empties its sale-side bins but keeps its positions → "left-sale-side"`, () => {
      const top = worst1();
      const B = clone(A);
      const saleSide = (binId: number) => (side === "sellX" ? binId <= B.activeId : binId >= B.activeId);
      for (const pos of B.positions.filter((x) => x.owner === top.id)) pos.shares = pos.shares.map((s, i) => {
        const bin = B.bins.get(pos.lowerBinId + i);
        if (!saleSide(pos.lowerBinId + i) || !bin || s === 0n || bin.liquiditySupply === 0n) return s;
        bin.amountX -= (s * bin.amountX) / bin.liquiditySupply;
        bin.amountY -= (s * bin.amountY) / bin.liquiditySupply;
        bin.liquiditySupply -= s;
        return 0n;
      });
      B.limitOrders = B.limitOrders.filter((x) => x.owner !== top.id);
      const a = attributeChange(A, B, p);
      const o = a.owners.find((x) => x.owner === top.id)!;
      expect(B.positions.some((x) => x.owner === top.id)).toBe(true);
      expect(o.capacityBefore).toBeGreaterThan(0);
      expect(o.capacityAfter).toBe(0);
      expect(o.change).toBe("left-sale-side");
      expect(o.effect[0]).toBeLessThan(0);
    });

    it(`${f.name}: a higher variable fee → all of it is fees`, () => {
      const B = at(clone(A), 0);
      const lb = (B.dlmm as any).lbPair;
      lb.parameters = { ...lb.parameters, variableFeeControl: lb.parameters.variableFeeControl * 8 + 100_000 };
      const a = attributeChange(A, B, p);
      const scale = Math.max(1e-30, a.before.worstDepth[0]);
      for (let k = 0; k <= 5; k++) {
        expect(Math.abs(sumParts(a, k) - a.delta[k]) / scale).toBeLessThan(1e-9);
        expect(Math.abs(a.shapley.market[k]) / scale).toBeLessThan(1e-9);
        expect(Math.abs(a.shapley.lps[k]) / scale).toBeLessThan(1e-9);
      }
      // (a higher fee can raise depth in sold units on fee-on-input pools, so no sign is asserted)
      expect(a.owners).toEqual([]);
    });

    it(`${f.name}: a trade drains part of the nearest sale-side bin → all of it is market`, () => {
      const B = clone(A);
      const bins = [...B.bins.values()].filter((b) => (side === "sellX" ? b.binId <= B.activeId && b.amountY > 0n : b.binId >= B.activeId && b.amountX > 0n)).sort((x, y) => (side === "sellX" ? y.binId - x.binId : x.binId - y.binId));
      const bin = bins[0];
      if (side === "sellX") { const take = bin.amountY / 2n; bin.amountY -= take; } else { const take = bin.amountX / 2n; bin.amountX -= take; }
      const a = attributeChange(A, B, p);
      const scale = Math.max(1e-30, a.before.worstDepth[0]);
      for (let k = 0; k <= 5; k++) {
        expect(Math.abs(sumParts(a, k) - a.delta[k]) / scale).toBeLessThan(1e-9);
        expect(Math.abs(a.shapley.lps[k]) / scale).toBeLessThan(1e-9);
        expect(Math.abs(a.shapley.fees[k]) / scale).toBeLessThan(1e-9);
      }
      expect(a.delta[0]).toBeLessThan(0);
      expect(a.owners).toEqual([]);
    });

    it(`${f.name}: two changes at once still add up exactly, and both show`, () => {
      const top = worst1();
      const B = clone(A);
      B.positions = B.positions.filter((x) => x.owner !== top.id);
      const lb = (B.dlmm as any).lbPair;
      lb.parameters = { ...lb.parameters, variableFeeControl: lb.parameters.variableFeeControl * 8 + 100_000 };
      const a = attributeChange(A, B, p);
      const scale = Math.max(1e-30, a.before.worstDepth[0]);
      for (let k = 0; k <= 5; k++) expect(Math.abs(sumParts(a, k) - a.delta[k]) / scale).toBeLessThan(1e-9);
      expect(a.shapley.lps[0]).toBeLessThan(0);
    });
  }

  it("refuses snapshots of different pools", () => {
    expect(() => attributeChange(fixtures[0].snap, fixtures[1].snap, { side: "sellX", eps: 0.05, size: 1 })).toThrow();
  });
});

// TD-08: with ε measured as price impact only, the attribution's τ and Q must match the pool page's
describe("impact basis", async () => {
  const { analyzeSnapshot, thresholdFor } = await import("../src/analysis.js");
  const f = fixtures[0];
  it("the after-state τ and quorum equal analyzeSnapshot's with epsBasis = impact", () => {
    const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
    const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
    const size = (R[1] + R[2]) / 2 || R[0] / 2;
    const p = { side: "sellX" as const, eps: 0.05, size, epsBasis: "impact" as const };
    const a = attributeChange(f.snap, f.snap, p);
    const page = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size, nowSec: f.nowSec, epsBasis: "impact" });
    expect(a.after.tau).toBeCloseTo(thresholdFor(b, { eps: 0.05, epsBasis: "impact" }), 12);
    expect(a.after.tau).toBeLessThan(b.spotPrice * 0.95); // the fee factor lowers τ
    expect(a.after.quorum).toBe(page.quorum);
  });
});

// The same limit orders read from two sources (a live read vs a stored file whose store sorted object keys) must not
// count as an LP change; a real change in an order's amount must.
describe("unchanged limit orders are not an LP change", () => {
  for (const f of fixtures.filter((x) => (x.snap as PoolSnapshot).limitOrders.length)) {
    const A = f.snap as PoolSnapshot;
    const side = sideOf(f);
    const p = { side, eps: 0.05, size: sizeFor(curve(A, side, 0.05, Date.parse(A.fetchedAt) / 1000).R), kMax: 5 };

    it(`${f.name}: limit-order bins with other key and bin order → no owner changed`, () => {
      const B = clone(A);
      B.limitOrders = B.limitOrders.map((o) => ({ ...o, bins: [...o.bins].reverse().map((b) => ({ isAsk: b.isAsk, age: b.age, amount: b.amount, binId: b.binId })) }));
      expect(JSON.stringify(Object.keys(B.limitOrders[0].bins[0]))).not.toBe(JSON.stringify(Object.keys(A.limitOrders[0].bins[0])));
      const a = attributeChange(A, at(B, 10), p);
      expect(a.observed.ownersChanged).toBe(0);
      expect(a.owners).toEqual([]);
    });

    it(`${f.name}: one limit order's amount changes → that owner, and only it, changed`, () => {
      const B = clone(A);
      const o = B.limitOrders[0];
      o.bins = o.bins.map((b, i) => (i === 0 ? { ...b, amount: b.amount + 1n } : b));
      const a = attributeChange(A, at(B, 10), p);
      expect(a.observed.ownersChanged).toBe(1);
      expect(a.owners.map((x) => x.owner)).toEqual([o.owner]);
    });
  }
});

// A wallet that only locks (or whose lock ends) holds the same shares, but its liquidity moves between what it can
// withdraw and what stays: the LP-allocation component moves R_k, so the wallet must be listed with that change.
describe("a lock-only change is an LP change of that wallet", () => {
  for (const f of fixtures) {
    const A = f.snap as PoolSnapshot;
    const side = sideOf(f);
    const base = curve(A, side, 0.05, Date.parse(A.fetchedAt) / 1000);
    const p = { side, eps: 0.05, size: sizeFor(base.R), kMax: 5 };
    const top = () => base.b.market.controllers[dualCurve(base.b.market, base.b.spotPrice * 0.95).coalitions[1][0]];

    it(`${f.name}: the worst single LP locks its positions → listed as "locked", R_1 rises`, () => {
      const id = top().id;
      const B = clone(A);
      for (const pos of B.positions.filter((x) => x.owner === id)) pos.lockReleasePoint = B.currentPoint + 10n ** 12n;
      const a = attributeChange(A, at(B, 10), p);
      const o = a.owners.find((x) => x.owner === id);
      expect(o?.change).toBe("locked");
      expect(a.observed.ownersChanged).toBe(1);
      expect(a.shapley.lps[1]).toBeGreaterThan(0);
      expect(o!.effect[1]).toBeGreaterThan(0);
    });

    it(`${f.name}: and back (the lock ended) → "unlocked"`, () => {
      const id = top().id;
      const L = clone(A);
      for (const pos of L.positions.filter((x) => x.owner === id)) pos.lockReleasePoint = L.currentPoint + 10n ** 12n;
      const a = attributeChange(L, at(clone(A), 10), p);
      expect(a.owners.find((x) => x.owner === id)?.change).toBe("unlocked");
      expect(a.observed.ownersChanged).toBe(1);
    });
  }
});
