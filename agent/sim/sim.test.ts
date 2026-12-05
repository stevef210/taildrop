/**
 * Undertow execution simulator. Run: npx vitest run --config agent/sim/vitest.config.ts
 * Offline and deterministic: committed snapshots only (tests/fixtures, examples, baselines).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { decodeSnapshot } from "../../src/fixture.js";
import { buildMarket } from "../../src/model/build.js";
import { totalCapacity, proceeds } from "../../src/engine/quorum.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import {
  simulateEntry, simulateExit, exitUnderWithdrawals, realizableCurve, positionFromEntry, poolSpot, toJSONSafe,
  fromSnapshot, swapExactIn, applySwap, withdrawOwners, networkCost, replaySdkQuote, WSOL_MINT, type Position,
} from "./index.js";
import { binPriceYperX, snapshotSec } from "./pool.js";
import { transferFee, inverseTransferFee } from "./swap.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = (name: string) => {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures", name + ".json"), "utf8"));
  return { j, snap: decodeSnapshot(j) as PoolSnapshot };
};
const baselines = (pool: string): PoolSnapshot[] =>
  fs.readdirSync(path.join(ROOT, "baselines", pool)).filter((f) => f.endsWith(".json.gz")).sort()
    .map((f) => decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "baselines", pool, f))).toString("utf8"))));
const cert = (name: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "examples", name, "certificate.json"), "utf8"));

const KLED = baselines("Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv"); // KLED/SOL, Dec 3 16:46 and Dec 4 00:52
const toRaw = (x: number, d: number) => BigInt(Math.floor(x * 10 ** d));
const capacity = (snap: PoolSnapshot, side: "sellX" | "sellY") => {
  const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: snapshotSec(snap) });
  return { total: totalCapacity(b.market).reduce((a, x) => a + x, 0), b };
};
const position = (snap: PoolSnapshot, baseRaw: bigint, costQuoteRaw = 1n, baseToken: "X" | "Y" = "X"): Position => {
  const bt = baseToken === "X" ? snap.tokenX : snap.tokenY, qt = baseToken === "X" ? snap.tokenY : snap.tokenX;
  return {
    pool: snap.pool, baseToken, base: { mint: bt.mint, decimals: bt.decimals }, quote: { mint: qt.mint, decimals: qt.decimals },
    baseRaw, costQuoteRaw, entryNetwork: networkCost({}, qt.mint), openedAt: snap.fetchedAt,
  };
};

afterEach(() => { vi.useRealTimers(); });

describe("fills match the Meteora SDK", () => {
  it("equal, to the raw unit, the SDK quotes TailDrop recorded live (fixtures, both directions)", () => {
    let n = 0;
    for (const name of ["ant-usdc", "si-sol", "spcx-ant", "zec-usdc"]) {
      const { j, snap } = fixture(name);
      const pool = fromSnapshot(snap);
      for (const side of ["sellX", "sellY"] as const) {
        const sfy = side === "sellX";
        const dIn = sfy ? pool.tokenX.decimals : pool.tokenY.decimals, dOut = sfy ? pool.tokenY.decimals : pool.tokenX.decimals;
        for (const q of j.sides[side].quotes) {
          if (q.sdkOut === null) continue;
          const r = swapExactIn(pool, sfy, toRaw(q.amountIn, dIn), j.nowSec);
          expect(r.received, `${name} ${side} ${q.amountIn}`).toBe(BigInt(Math.round(q.sdkOut * 10 ** dOut)));
          n++;
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(70);
  });

  it("equal the recorded SDK quotes after the worst coalitions withdraw (certificates)", () => {
    let n = 0;
    for (const name of ["btc-sol", "kled-sol", "openai-usdc", "wnear-usdc"]) {
      const c = cert(name);
      const snap = decodeSnapshot(c.snapshot) as PoolSnapshot;
      const pool = fromSnapshot(snap);
      const sfy = c.claim.side === "sellX";
      const dIn = sfy ? pool.tokenX.decimals : pool.tokenY.decimals, dOut = sfy ? pool.tokenY.decimals : pool.tokenX.decimals;
      const states = [{ removed: [] as string[], checks: c.evidence.sdkQuotes.baseline }, ...c.evidence.sdkQuotes.counterfactual];
      for (const s of states) {
        const st = withdrawOwners(pool, snap.positions, snap.limitOrders, s.removed);
        for (const q of s.checks) {
          if (q.sdkOut === null) continue;
          const r = swapExactIn(st, sfy, toRaw(q.amountIn, dIn), c.snapshotRead.nowSec);
          expect(r.received, `${name} k=${s.removed.length} ${q.amountIn}`).toBe(BigInt(Math.round(q.sdkOut * 10 ** dOut)));
          n++;
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(50);
  });

  it("equal swapQuote replayed on the same state, past capacity (partial) and after withdrawals", () => {
    for (const snap of [KLED[0], baselines("2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY")[0]]) {
      const pool = fromSnapshot(snap), now = snapshotSec(snap);
      for (const side of ["sellX", "sellY"] as const) {
        const { total, b } = capacity(snap, side);
        const st = withdrawOwners(pool, snap.positions, snap.limitOrders, b.controllers.slice(0, 2).flatMap((c) => c.addresses));
        for (const state of [pool, st]) for (const f of [0.001, 0.2, 0.9, 1.5]) {
          const x = toRaw(total * f, b.soldToken.decimals);
          const sim = swapExactIn(state, side === "sellX", x, now);
          const sdk = replaySdkQuote(state, side === "sellX", x, now);
          expect(sim.received).toBe(sdk.outAmount);
          expect(sim.consumedIn).toBe(sdk.consumedIn);
          expect(sim.filled).toBe(!sdk.noFill && sdk.consumedIn >= x);
        }
      }
    }
  });

  it("agree with TailDrop's continuous bin model (src/model/build.ts) to 1e-6 on normal sizes", () => {
    for (const name of ["si-sol", "zec-usdc"]) {
      const { j, snap } = fixture(name);
      const pool = fromSnapshot(snap);
      for (const side of ["sellX", "sellY"] as const) {
        const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: j.nowSec });
        const cap = totalCapacity(b.market), total = cap.reduce((a, x) => a + x, 0);
        for (const f of [0.01, 0.1, 0.5]) {
          const model = proceeds(cap, b.market.prices, total * f)!;
          const r = swapExactIn(pool, side === "sellX", toRaw(total * f, b.soldToken.decimals), j.nowSec);
          expect(Math.abs(Number(r.received) / 10 ** b.quoteToken.decimals - model) / model).toBeLessThan(1e-6);
        }
      }
    }
  });
});

describe("dynamic fee", () => {
  // independent restatement of the program's fee: base = baseFactor·binStep·10·10^power,
  // variable = ceil(vfc·(va·binStep)² / 1e11), total capped at 10 %, all over 1e9
  const feeOf = (s: any, binStep: number, va: number) => {
    const base = BigInt(s.baseFactor) * BigInt(binStep) * 10n * 10n ** BigInt(s.baseFeePowerFactor ?? 0);
    const v = s.variableFeeControl > 0 ? (BigInt(s.variableFeeControl) * (BigInt(va) * BigInt(binStep)) ** 2n + 99_999_999_999n) / 100_000_000_000n : 0n;
    const t = base + v;
    return Number(t > 100_000_000n ? 100_000_000n : t) / 1e9;
  };

  it("rises bin by bin with the volatility accumulator as the swap crosses bins", () => {
    const snap = KLED[0], pool = fromSnapshot(snap);
    const s = pool.sParams;
    // a swap one filter period after the pair's last update: the index reference moves to the active
    // bin and the volatility reference decays by the reduction factor
    const now = pool.vParams.lastUpdateTimestamp.toNumber() + s.filterPeriod;
    expect(s.filterPeriod).toBeLessThan(s.decayPeriod);
    const { total, b } = capacity(snap, "sellX");
    const r = swapExactIn(pool, true, toRaw(total * 0.6, b.soldToken.decimals), now);
    expect(r.steps.length).toBeGreaterThan(20);
    const vr = Math.floor((pool.vParams.volatilityAccumulator * s.reductionFactor) / 10_000);
    for (const st of r.steps) {
      const va = Math.min(vr + Math.abs(pool.activeId - st.binId) * 10_000, s.maxVolatilityAccumulator);
      expect(st.volatilityAccumulator).toBe(va);
      expect(st.feeRate).toBeCloseTo(feeOf(s, pool.binStep, va), 12);
    }
    for (let i = 1; i < r.steps.length; i++) expect(r.steps[i].feeRate).toBeGreaterThanOrEqual(r.steps[i - 1].feeRate);
    expect(r.steps.at(-1)!.feeRate).toBeGreaterThan(r.steps[0].feeRate);
  });

  it("decays with time since the pair's last update: a later fill pays less after a volatile swap", () => {
    const base = fromSnapshot(KLED[0]);
    const T = 1_800_000_000;
    const hot = { ...base, vParams: { ...base.vParams, volatilityAccumulator: 60_000, volatilityReference: 0, indexReference: base.activeId, lastUpdateTimestamp: new BN(T) } };
    const s = base.sParams;
    const x = toRaw(capacity(KLED[0], "sellX").total * 0.05, 9);
    const soon = swapExactIn(hot, true, x, T + 1);              // inside the filter period: reference kept
    const mid = swapExactIn(hot, true, x, T + s.filterPeriod);   // decayed by the reduction factor
    const late = swapExactIn(hot, true, x, T + s.decayPeriod);   // reference reset to 0
    const d0 = Math.abs(base.activeId - soon.steps[0].binId) * 10_000;
    expect(soon.steps[0].volatilityAccumulator).toBe(d0); // reference kept: 0
    expect(mid.steps[0].volatilityAccumulator).toBe(Math.floor((60_000 * s.reductionFactor) / 10_000) + d0);
    expect(late.steps[0].volatilityAccumulator).toBe(d0);
    expect(mid.received).toBeLessThan(late.received);
  });
});

describe("Token-2022 transfer fees", () => {
  it("are withheld on the input transfer (selling a 1 % fee token) and on the output transfer (buying it)", () => {
    const { j, snap } = fixture("si-sol"); // X = SI, 1 % transfer fee; Y = SOL
    const pool = fromSnapshot(snap);
    expect(pool.tokenX.transferFeeBps).toBe(100);
    const sell = swapExactIn(pool, true, 10_000_000_000n, j.nowSec);
    expect(sell.transferFeeIn).toBe(100_000_000n);
    expect(sell.poolIn).toBe(9_900_000_000n);
    expect(sell.transferFeeOut).toBe(0n);
    const buy = swapExactIn(pool, false, 1_000_000_000n, j.nowSec);
    expect(buy.transferFeeIn).toBe(0n);
    expect(buy.transferFeeOut).toBe((buy.poolOut * 100n + 9_999n) / 10_000n);
    expect(buy.received).toBe(buy.poolOut - buy.transferFeeOut);
  });

  describe("per-transfer maximum fee", () => {
    // SI (X) charges 1 %; cap it at 5 000 raw units (0.005 SI): any transfer above 500 000 raw hits the cap
    const { j, snap } = fixture("si-sol");
    const pool = fromSnapshot(snap);
    const CAP = 5_000n;
    const capped = { ...pool, tokenX: { ...pool.tokenX, maxTransferFee: CAP } };
    const now = j.nowSec;

    it("caps the fee on one transfer, and leaves transfers under the cap at the plain rate", () => {
      expect(transferFee(capped.tokenX, 10_000_000_000n)).toBe(CAP);          // 1 % would be 100 000 000
      expect(transferFee(capped.tokenX, 500_000n)).toBe(CAP);                 // exactly at the cap
      expect(transferFee(capped.tokenX, 100_000n)).toBe(1_000n);              // under it: 1 %
      expect(transferFee(capped.tokenX, 100_001n)).toBe(1_001n);              // rounded up
      expect(transferFee(capped.tokenY, 10_000_000_000n)).toBe(0n);           // SOL has no transfer fee
    });

    it("caps the input transfer when selling the fee token", () => {
      const r = swapExactIn(capped, true, 10_000_000_000n, now);
      expect(r.transferFeeIn).toBe(CAP);
      expect(r.poolIn).toBe(10_000_000_000n - CAP);
      expect(r.received).toBeGreaterThan(swapExactIn(pool, true, 10_000_000_000n, now).received); // uncapped pays 1 %
    });

    it("caps the output transfer when buying the fee token", () => {
      const r = swapExactIn(capped, false, 1_000_000_000n, now);
      expect(r.poolOut * 100n / 10_000n).toBeGreaterThan(CAP); // 1 % of the output is above the cap
      expect(r.transferFeeOut).toBe(CAP);
      expect(r.received).toBe(r.poolOut - CAP);
    });

    it("grosses a partial fill's consumed input back up with the capped inverse fee", () => {
      expect(inverseTransferFee(capped.tokenX, 10_000_000_000n)).toBe(CAP);
      expect(inverseTransferFee(capped.tokenX, 99_000n)).toBe(1_000n); // 100 000 gross − 1 % = 99 000 net
      const { total, b } = capacity(snap, "sellX");
      const r = swapExactIn(capped, true, toRaw(total * 2, b.soldToken.decimals), now);
      expect(r.filled).toBe(false);
      expect(r.consumedIn).toBe(r.poolIn + CAP);
    });

    it("matches the SDK replayed with the capped mint, both directions, full and partial fills", () => {
      for (const side of ["sellX", "sellY"] as const) {
        const { total, b } = capacity(snap, side);
        for (const f of [1e-4, 0.01, 0.3, 0.9, 2]) {
          const x = toRaw(total * f, b.soldToken.decimals);
          const sim = swapExactIn(capped, side === "sellX", x, now);
          const sdk = replaySdkQuote(capped, side === "sellX", x, now);
          expect(sim.received, `${side} ${f}`).toBe(sdk.outAmount);
          expect(sim.consumedIn, `${side} ${f}`).toBe(sdk.consumedIn);
        }
      }
    });
  });
});

describe("orders: costs, delay, failures", () => {
  it("network fee: base per signature plus priority on the compute-unit limit, rounded up; quote value only when convertible", () => {
    const c = networkCost({ computeUnitLimit: 300_000, priorityMicroLamportsPerCu: 12_345, signatures: 2 }, WSOL_MINT);
    expect(c.baseFeeLamports).toBe(10_000n);
    expect(c.priorityFeeLamports).toBe(3_704n);
    expect(c.quoteUi).toBeCloseTo(13_704e-9, 15);
    expect(networkCost({}, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").quoteUi).toBeNull();
    expect(networkCost({ solPriceInQuote: 200 }, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").quoteUi).toBeCloseTo(5_000e-9 * 200, 12);
  });

  it("a buy decided on one snapshot and filled on a later one that moved against it fails its slippage limit", () => {
    const [d, f] = KLED;
    expect(f.activeId).toBeGreaterThan(d.activeId); // KLED got dearer in SOL
    const order = { side: "buy" as const, amountIn: 2_000_000_000n, slippageBps: 50 };
    const r = simulateEntry(d, order, { fillSnapshot: f, network: { priorityMicroLamportsPerCu: 10_000 } });
    expect(r.status).toBe("failed");
    expect(r.failure).toBe("slippage");
    expect(r.amounts.inRaw).toBe(0n);
    expect(r.amounts.outRaw).toBe(0n);
    expect(r.amounts.attemptedOutRaw).toBeLessThan(r.amounts.minOutRaw);
    expect(r.fees.network.totalLamports).toBe(5_000n + 2_000n); // a failed transaction still pays
    expect(r.timing.delaySec).toBeCloseTo(snapshotSec(f) - snapshotSec(d), 6);
    expect(r.timing.activeBinMove).toBe(f.activeId - d.activeId);
    const loose = simulateEntry(d, { ...order, slippageBps: 5_000 }, { fillSnapshot: f });
    expect(loose.status).toBe("filled");
    expect(loose.slippageVsQuote!).toBeGreaterThan(0.05);
    const same = simulateEntry(d, order);
    expect(same.status).toBe("filled");
    expect(same.amounts.outRaw).toBe(same.amounts.quotedOutRaw);
    expect(same.slippageVsQuote).toBeCloseTo(0, 12);
  });

  it("a sell filled after the price rose gets more than quoted", () => {
    const [d, f] = KLED;
    const r = simulateEntry(d, { side: "sell", amountIn: 1_000_000_000_000n }, { fillSnapshot: f });
    expect(r.status).toBe("filled");
    expect(r.amounts.outRaw).toBeGreaterThan(r.amounts.quotedOutRaw!);
    expect(r.slippageVsQuote!).toBeLessThan(0);
  });

  it("fails when the pool cannot take the whole input, and on an explicit minimum, zero output or no input", () => {
    const snap = KLED[0];
    const { total, b } = capacity(snap, "sellX");
    const big = simulateEntry(snap, { side: "sell", amountIn: toRaw(total * 3, b.soldToken.decimals) });
    expect(big.failure).toBe("insufficient-liquidity");
    expect(big.amounts.unfilledInRaw).toBeGreaterThan(0n);
    expect(big.amounts.attemptedOutRaw).toBeGreaterThan(0n);
    expect(big.amounts.outRaw).toBe(0n);
    const fine = simulateEntry(snap, { side: "sell", amountIn: 1_000_000_000n });
    const tight = simulateEntry(snap, { side: "sell", amountIn: 1_000_000_000n, minOut: fine.amounts.outRaw + 1n });
    expect(tight.failure).toBe("slippage");
    expect(simulateEntry(snap, { side: "sell", amountIn: 1n }).failure).toBe("zero-output");
    expect(simulateEntry(snap, { side: "sell", amountIn: 0n }).failure).toBe("invalid-order");
  });

  it("extra landing delay only moves the variable fee", () => {
    const snap = KLED[0];
    const a = simulateEntry(snap, { side: "sell", amountIn: 50_000_000_000_000n });
    const b = simulateEntry(snap, { side: "sell", amountIn: 50_000_000_000_000n }, { delaySec: 3600 });
    expect(b.timing.delaySec).toBe(3600);
    expect(b.prices.poolSpotAtFill).toBe(a.prices.poolSpotAtFill);
    expect(b.bins.crossed).toBe(a.bins.crossed);
  });
});

describe("price levels are kept apart", () => {
  it("indicative, pool spot, SDK quote, simulated fill; realizable only under withdrawals", () => {
    const snap = KLED[0];
    const r = simulateEntry(snap, { side: "buy", amountIn: 5_000_000_000n }, { indicativePrice: 0.000123 });
    const pool = fromSnapshot(snap);
    expect(r.prices.indicative).toBe(0.000123);
    expect(r.prices.poolSpot).toBe(binPriceYperX(pool, pool.activeId));
    expect(r.prices.quoted).toBeCloseTo(5 / (Number(r.amounts.quotedOutRaw) / 1e9), 15);
    expect(r.prices.fill).toBeCloseTo(5 / (Number(r.amounts.outRaw) / 1e9), 15);
    expect(r.prices.fill!).toBeGreaterThan(r.prices.poolSpot); // a buy pays above spot (fee + impact)
    expect(r.priceImpact!).toBeGreaterThan(0);
    expect(r.prices.realizable).toBeNull();
    // base = Y: prices invert
    const ry = simulateEntry(snap, { side: "sell", baseToken: "Y", amountIn: 1_000_000_000n });
    expect(ry.prices.poolSpot).toBeCloseTo(1 / binPriceYperX(pool, pool.activeId), 6);
    expect(ry.base.mint).toBe(snap.tokenY.mint);
  });
});

describe("exits and PnL", () => {
  it("a position opened on one snapshot and closed on a later one: PnL is the realized exit, the mark is separate", () => {
    const [d, f] = KLED;
    const entry = simulateEntry(d, { side: "buy", amountIn: 2_000_000_000n }, { network: { priorityMicroLamportsPerCu: 50_000 } });
    const pos = positionFromEntry(entry);
    expect(pos.baseRaw).toBe(entry.amounts.outRaw);
    const exit = simulateExit(pos, f, { network: { priorityMicroLamportsPerCu: 50_000 } });
    expect(exit.status).toBe("filled");
    const p = exit.pnl!;
    expect(p.costQuoteUi).toBe(2);
    expect(p.proceedsQuoteUi).toBe(Number(exit.amounts.outRaw) / 1e9);
    expect(p.realizedQuoteUi!).toBeCloseTo(p.proceedsQuoteUi - p.costQuoteUi - p.networkQuoteUi!, 12);
    expect(p.realizedQuoteUi!).toBeLessThan(p.markQuoteUi); // the mark ignores the exit's fee and impact
  });

  it("a round trip inside one snapshot, with our own impact applied, loses about two pool fees", () => {
    const snap = KLED[0], now = snapshotSec(snap);
    const pool = fromSnapshot(snap);
    const x = toRaw(capacity(snap, "sellY").total * 0.2, 9);
    const buy = swapExactIn(pool, false, x, now);
    expect(buy.steps.length).toBeGreaterThan(3);
    const after = applySwap(pool, buy);
    expect(after.activeId).toBe(buy.endBin);
    const sell = swapExactIn(after, true, buy.received, now);
    const loss = 1 - Number(sell.received) / Number(x);
    const fees = [...buy.steps, ...sell.steps].map((st) => st.feeRate);
    expect(loss).toBeGreaterThan(2 * Math.min(...fees) * 0.99);
    expect(loss).toBeLessThan(2 * Math.max(...fees) + 1e-6);
    // our buy left quote in the bins above spot; selling into the untouched snapshot ignores that and gets less
    expect(swapExactIn(pool, true, buy.received, now).received).toBeLessThan(sell.received);
  });

  it("a failed exit leaves the position open and reports no realized PnL", () => {
    const snap = KLED[0];
    const { total } = capacity(snap, "sellX");
    const r = simulateExit(position(snap, toRaw(total * 4, 9), 1_000_000_000n), snap);
    expect(r.failure).toBe("insufficient-liquidity");
    expect(r.pnl!.realizedQuoteUi).toBeNull();
  });
});

describe("exit under the worst k withdrawals", () => {
  const snap = KLED[0];
  const { total, b } = capacity(snap, "sellX");
  const pos = position(snap, toRaw(total * 0.3, 9), 1_000_000_000n);
  const curve = realizableCurve(pos, snap, 5);

  it("k = 0 is the plain exit; proceeds never rise with k; each k matches TailDrop's model bound", () => {
    expect(curve[0].amounts.outRaw).toBe(swapExactIn(fromSnapshot(snap), true, pos.baseRaw, snapshotSec(snap)).received);
    expect(curve[0].withdrawal!.controllers).toEqual([]);
    for (let k = 1; k < curve.length; k++) {
      expect(curve[k].withdrawal!.controllers.length).toBe(k);
      expect(curve[k].amounts.outRaw).toBeLessThanOrEqual(curve[k - 1].amounts.outRaw);
    }
    for (const r of curve) {
      if (r.status !== "filled" || r.withdrawal!.modelProceedsUi === null) continue;
      const exact = Number(r.amounts.outRaw) / 1e9;
      expect(Math.abs(exact - r.withdrawal!.modelProceedsUi) / exact).toBeLessThan(1e-6);
      expect(r.prices.realizable).toBeCloseTo(exact / (Number(pos.baseRaw) / 1e9), 12);
    }
    expect(curve[5].amounts.outRaw).toBeLessThan(curve[0].amounts.outRaw);
  });

  it("is the worst single withdrawal: no other controller's exit leaves less (brute force, k = 1)", () => {
    const pool = fromSnapshot(snap), now = snapshotSec(snap);
    const chosen = curve[1].amounts.outRaw;
    for (const c of b.controllers) {
      const st = withdrawOwners(pool, snap.positions, snap.limitOrders, c.addresses);
      const r = swapExactIn(st, true, pos.baseRaw, now);
      expect(r.received + 2n, c.id).toBeGreaterThanOrEqual(chosen); // ≤ 2 raw units of integer rounding
    }
  });

  it("is the worst pair (brute force, k = 2) on a pool with few controllers", () => {
    const s = baselines("2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY")[0];
    const { total: t2, b: b2 } = capacity(s, "sellX");
    const p2 = position(s, toRaw(t2 * 0.4, s.tokenX.decimals));
    const w = exitUnderWithdrawals(p2, s, 2);
    const pool = fromSnapshot(s), now = snapshotSec(s);
    const n = b2.controllers.length;
    expect(n).toBeLessThan(40);
    for (let i = 0; i < n; i++) for (let jx = i + 1; jx < n; jx++) {
      const st = withdrawOwners(pool, s.positions, s.limitOrders, [...b2.controllers[i].addresses, ...b2.controllers[jx].addresses]);
      expect(swapExactIn(st, true, p2.baseRaw, now).received + 4n).toBeGreaterThanOrEqual(w.amounts.outRaw);
    }
  });

  it("matches the SDK replayed on the withdrawn state", () => {
    const pool = fromSnapshot(snap), now = snapshotSec(snap);
    const r = curve[3];
    const owners = r.withdrawal!.controllers;
    const sdk = replaySdkQuote(withdrawOwners(pool, snap.positions, snap.limitOrders, owners), true, pos.baseRaw, now);
    expect(r.amounts.outRaw).toBe(sdk.outAmount);
  });

  it("a position larger than what is left: failed, partial realizable, unsold base reported", () => {
    const big = position(snap, toRaw(total * 0.97, 9));
    const r = exitUnderWithdrawals(big, snap, 3);
    expect(r.status).toBe("failed");
    expect(r.failure).toBe("insufficient-liquidity");
    expect(r.withdrawal!.unsoldBaseRaw).toBeGreaterThan(0n);
    expect(r.amounts.outRaw).toBeGreaterThan(0n);
    expect(r.amounts.inRaw + r.withdrawal!.unsoldBaseRaw).toBe(big.baseRaw);
    expect(r.prices.realizable).not.toBeNull();
  });

  it("leaves locked positions in place", () => {
    const pool = fromSnapshot(snap);
    const p0 = snap.positions.find((p) => p.shares.some((x) => x > 0n))!;
    const locked = [{ ...p0, lockReleasePoint: snap.currentPoint + 1_000_000n }];
    const st = withdrawOwners(pool, locked, [], [p0.owner]);
    for (const [id, bin] of pool.bins) expect(st.bins.get(id)).toEqual(bin);
    const open = withdrawOwners(pool, [p0], [], [p0.owner]);
    expect([...pool.bins.keys()].some((id) => open.bins.get(id)!.liquiditySupply !== pool.bins.get(id)!.liquiditySupply)).toBe(true);
  });

  it("k beyond the pool's controllers is capped and says so", () => {
    const s = baselines("CcXK5ixHDZ4uxCYqrgKx6VBUR4wACu6fw7KfKUvaZdMY")[0];
    const { total: t3, b: b3 } = capacity(s, "sellX");
    const r = exitUnderWithdrawals(position(s, toRaw(t3 * 0.1, s.tokenX.decimals)), s, 50);
    expect(r.withdrawal!.k).toBe(b3.controllers.length);
    expect(r.reasons.some((x) => x.includes("k = 50 requested"))).toBe(true);
  });
});

describe("determinism", () => {
  it("the same snapshot, order and config give the same record, whatever the wall clock", () => {
    const [d, f] = KLED;
    const run = () => toJSONSafe(simulateEntry(d, { side: "buy", amountIn: 1_234_567_890n }, { fillSnapshot: f, slippageBps: 9_000, network: { priorityMicroLamportsPerCu: 1_000 }, keepSteps: true }));
    const a = run();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-01-01T00:00:00Z"));
    const b = run();
    expect(b).toEqual(a);
    const pos = position(d, 10_000_000_000_000n);
    const w1 = toJSONSafe(exitUnderWithdrawals(pos, d, 3));
    vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
    expect(toJSONSafe(exitUnderWithdrawals(pos, d, 3))).toEqual(w1);
  });

  it("does not mutate the snapshot", () => {
    const d = KLED[0];
    const before = JSON.stringify(toJSONSafe({ bins: [...d.bins.values()], v: (d.dlmm as any).lbPair.vParameters, active: d.activeId }));
    simulateEntry(d, { side: "sell", amountIn: 10_000_000_000_000n });
    exitUnderWithdrawals(position(d, 10_000_000_000_000n), d, 2);
    applySwap(fromSnapshot(d), swapExactIn(fromSnapshot(d), true, 10_000_000_000_000n, snapshotSec(d)));
    expect(JSON.stringify(toJSONSafe({ bins: [...d.bins.values()], v: (d.dlmm as any).lbPair.vParameters, active: d.activeId }))).toBe(before);
  });

  it("poolSpot is the active-bin price, no fee", () => {
    const pool = fromSnapshot(KLED[0]);
    expect(poolSpot(pool, "X")).toBe(binPriceYperX(pool, pool.activeId));
  });
});
