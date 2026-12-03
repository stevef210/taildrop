/**
 * Model-layer regression tests on captured live pools (tests/fixtures, made by
 * scripts/capture-fixture.ts). They rebuild each market offline and check it against
 * the Meteora SDK's own quotes recorded at capture time, so a change to fees,
 * transfer fees, attribution or limit-order handling that moves the model away from
 * the protocol fails here without network access.
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { unpackMint, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { buildMarket } from "../src/model/build.js";
import { tokenInfoFrom, reconcileShares } from "../src/data/meteora.js";
import { proceeds, totalCapacity, dualCurve } from "../src/engine/quorum.js";

import { fixtures } from "./load-fixtures.js";

describe("Token-2022 detection (regression: wrong program id ignored transfer fees)", () => {
  it("uses the real Token-2022 program id", () => {
    expect(TOKEN_2022_PROGRAM_ID.toBase58()).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  });

  for (const f of fixtures) {
    it(`${f.name}: token info re-derived from raw mint accounts matches the snapshot`, () => {
      for (const t of [f.snap.tokenX, f.snap.tokenY]) {
        const raw = f.mints[t.mint];
        const owner = new PublicKey(raw.owner);
        const pk = new PublicKey(t.mint);
        const mint = unpackMint(pk, { data: Buffer.from(raw.data, "base64"), owner, lamports: 0, executable: false }, owner);
        const info = tokenInfoFrom({ publicKey: pk, owner, mint }, BigInt(f.epoch));
        expect(info.isToken2022).toBe(t.isToken2022);
        expect(info.transferFeeBps).toBe(t.transferFeeBps);
        expect(info.hasTransferFee).toBe(t.hasTransferFee);
      }
    });
  }

  it("the Token-2022 fixture really carries a transfer fee", () => {
    const si = fixtures.find((f) => f.name === "si-sol")!;
    const t = [si.snap.tokenX, si.snap.tokenY].find((x) => x.isToken2022)!;
    expect(t.hasTransferFee).toBe(true);
    expect(t.transferFeeBps).toBeGreaterThan(0);
  });
});

describe.each(fixtures.map((f) => [f.name, f] as const))("%s", (_name, f) => {
  it("position shares reconcile exactly with every bin's liquidity supply", () => {
    expect(reconcileShares(f.snap.bins, f.snap.positions).mismatchedBins).toBe(0);
  });

  for (const side of ["sellX", "sellY"] as const) {
    describe(side, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const rec = f.sides[side];

      it("engine proceeds match the Meteora SDK quotes recorded at capture (≤ 1e-5 relative)", () => {
        const cap = totalCapacity(b.market);
        expect(rec.quotes.length).toBeGreaterThan(0);
        for (const q of rec.quotes) {
          const out = proceeds(cap, b.market.prices, q.amountIn);
          expect(out).not.toBeNull();
          expect(Math.abs(out! - q.sdkOut) / q.sdkOut).toBeLessThan(1e-5);
        }
      });

      it("worst-case depth curve is unchanged since capture", () => {
        const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
        rec.worstDepth5.forEach((v: number, k: number) => expect(R[k]).toBeCloseTo(v, Math.max(0, 9 - Math.ceil(Math.log10(Math.max(1, v))))));
      });

      it("net price = gross × (1 − pool fee) × (1 − transfer fee in) × (1 − transfer fee out)", () => {
        const sold = side === "sellX" ? f.snap.tokenX : f.snap.tokenY;
        const quote = side === "sellX" ? f.snap.tokenY : f.snap.tokenX;
        const k = (1 - sold.transferFeeBps / 10_000) * (1 - quote.transferFeeBps / 10_000);
        for (const r of b.bins.slice(0, 50)) expect(r.netPrice).toBeCloseTo(r.grossPrice * (1 - r.fee) * k, 12);
      });

      it("net price never rises along the swap's traversal order (best-first fill = sequential fill)", () => {
        expect(b.coverage.traversalViolations).toBe(0);
        for (let j = 1; j < b.market.prices.length; j++) expect(b.market.prices[j]).toBeLessThanOrEqual(b.market.prices[j - 1] * (1 + 1e-12));
      });

      it("variable fee never decreases moving away from the active bin", () => {
        for (let j = 1; j < b.bins.length; j++) expect(b.bins[j].fee).toBeGreaterThanOrEqual(b.bins[j - 1].fee - 1e-15);
      });

      it("capacity accounting: controllers + fixed liquidity = bin capacity", () => {
        const binTotal = b.bins.reduce((s, r) => s + r.capacity, 0);
        const ctrl = b.market.controllers.reduce((s, c) => s + c.alloc.caps.reduce((a, x) => a + x, 0), 0);
        const fixed = b.market.fixed.reduce((s, x) => s + x, 0);
        expect(Math.abs(ctrl + fixed - binTotal) / Math.max(1e-18, binTotal)).toBeLessThan(1e-9);
      });

      it("linked partition never has more controllers than address partition; withdrawable unknown never raises depth", () => {
        const linked = buildMarket(f.snap, { side, partition: "linked", unknown: "fixed", nowSec: f.nowSec });
        const wd = buildMarket(f.snap, { side, partition: "address", unknown: "withdrawable", nowSec: f.nowSec });
        expect(linked.market.controllers.length).toBeLessThanOrEqual(b.market.controllers.length);
        const tau = b.spotPrice * 0.95;
        const R = dualCurve(b.market, tau).worstDepth, Rw = dualCurve(wd.market, tau).worstDepth;
        for (let k = 1; k < Math.min(6, R.length, Rw.length); k++) expect(Rw[k]).toBeLessThanOrEqual(R[k] * (1 + 1e-9));
      });
    });
  }
});

it("limit-order fixture contains attributed limit orders", () => {
  const z = fixtures.find((f) => f.name === "zec-usdc")!;
  expect(z.snap.limitOrders.length).toBeGreaterThan(0);
  const b = buildMarket(z.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: z.nowSec });
  const b2 = buildMarket(z.snap, { side: "sellY", partition: "address", unknown: "fixed", nowSec: z.nowSec });
  expect(b.coverage.attributedLimitOrders + b2.coverage.attributedLimitOrders).toBeGreaterThan(0);
});

describe("analysis robustness, greedy cross-check and ε basis (on fixtures)", async () => {
  const { analyzeSnapshot } = await import("../src/analysis.js");
  for (const f of fixtures) {
    it(`${f.name}: Q holds inside its reported size interval; greedy never beats exact; impact basis never lowers depth`, () => {
      const base = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05 });
      const R0 = base.baselineDepth;
      for (const rel of [0.05, 0.3, 0.8]) {
        const size = R0 * rel;
        if (!(size > 0)) continue;
        const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size });
        const r = a.robustness!;
        if (r.holdsFrom !== null) expect(size).toBeGreaterThan(r.holdsFrom);
        if (r.holdsTo !== null) expect(size).toBeLessThanOrEqual(r.holdsTo * (1 + 1e-9));
        // exact worst depth is a lower bound on greedy at every k
        a.greedyDepth.forEach((g, k) => { if (k < a.worstDepth.length) expect(g).toBeGreaterThanOrEqual(a.worstDepth[k] * (1 - 1e-9)); });
        if (a.greedyCheck!.quorum !== null && a.quorum !== null) expect(a.greedyCheck!.quorum).toBeGreaterThanOrEqual(a.quorum);
        // measuring ε on price impact only (fees excluded) lowers τ, so depth can only grow
        const imp = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size, epsBasis: "impact" });
        expect(imp.baselineDepth).toBeGreaterThanOrEqual(a.baselineDepth * (1 - 1e-9));
      }
    });
  }
});
