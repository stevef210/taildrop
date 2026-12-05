/**
 * Property tests for the simulator's math (audit, 2026-12-05). Run: npx vitest run --config agent/sim/vitest.config.ts
 *
 * Seeded and offline: every committed snapshot (10 baselines, 4 fixtures, 4 certificates), plus synthetic variants of
 * some of them whose fee terms are randomized (collect-fee mode, base and variable fee, volatility state, protocol share,
 * Token-2022 transfer fees with and without a per-transfer cap). The variants are not SDK-validated states; the
 * invariants below must hold on any state:
 *
 *  - accounting: input = transfer fee + pool input + unfilled; output = Σ bins; received = pool output − transfer fee
 *  - rounding in the pool's favor: no bin pays more than its Q64.64 price allows for the input it keeps
 *  - bin traversal: only bins on the sale's side of the active bin, crossed in price order
 *  - conservation of applySwap: reserves change by exactly the pool input (net of the fee when on input) and the
 *    pool output (plus the fee when on output); no negative reserve
 *  - monotonicity in size: received and pool input never fall as the input grows (while the swap fills), and the average
 *    price never improves beyond integer rounding
 *  - path additivity: a sale in two swaps chained with applySwap gets the one-swap amount, to rounding
 *  - the variable fee per bin, restated from the DLMM formula
 *  - transfer fees and their inverse; network fees
 *  - the impact envelope: ρ = 0 is the reset; proceeds never rise with ρ (to rounding); the adverse case is below ρ = 1;
 *    every ρ off the grid lies inside the slack-widened bounds [V⁻ − slack, V⁺ + slack]
 *  - the ledger: what the evaluator reads (branch outcome, sim_json fill) agrees with the per-slice fills and hashes
 */
import { describe, it, expect } from "vitest";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { getQPriceFromId } from "@meteora-ag/dlmm";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { fromSnapshot, snapshotSec, type SimPool, type TokenInfo } from "./pool.js";
import { swapExactIn, applySwap, transferFee, inverseTransferFee, type SwapResult } from "./swap.js";
import { networkCost, WSOL_MINT } from "./costs.js";
import { exitUnderWithdrawals, simulateEntry, type Position } from "./index.js";
import { poolStateIssues, poolTotals, simulateSchedule, splitSlices, executionEnvelope, envelopeBounds, scaleRaw, persistence, OFF_GRID_SLACK } from "./impact.js";
import { branches, toStoreRows, fillHash, canonicalJson } from "./branches.js";
import { longTailBase, sizeAt } from "./pins.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STATES: Array<[string, PoolSnapshot]> = (() => {
  const out: Array<[string, PoolSnapshot]> = [];
  const bdir = path.join(ROOT, "baselines");
  for (const d of fs.readdirSync(bdir).sort()) for (const f of fs.readdirSync(path.join(bdir, d)).filter((f) => f.endsWith(".json.gz")).sort())
    out.push([`baseline ${d.slice(0, 6)} ${f.slice(0, 10)}`, decodeSnapshot(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(bdir, d, f))).toString("utf8")))]);
  for (const f of fs.readdirSync(path.join(ROOT, "tests/fixtures")).sort()) out.push([`fixture ${f}`, decodeSnapshot(JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures", f), "utf8")))]);
  for (const d of fs.readdirSync(path.join(ROOT, "examples")).sort()) {
    const f = path.join(ROOT, "examples", d, "certificate.json");
    if (fs.existsSync(f)) out.push([`certificate ${d}`, decodeSnapshot(JSON.parse(fs.readFileSync(f, "utf8")).snapshot)]);
  }
  return out;
})();

/** mulberry32: a small seeded PRNG, so a failure reproduces. */
function prng(seed: number) {
  let s = seed | 0;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(a: readonly T[]) => a[Math.floor(next() * a.length)] };
}
type Rng = ReturnType<typeof prng>;

const TWO64 = 1n << 64n;
const qPrice = (binId: number, binStep: number) => BigInt(getQPriceFromId(new BN(binId), new BN(binStep)).toString());

/** A synthetic variant of a real state: same bins, randomized fee terms and token terms. */
function variant(p: SimPool, r: Rng): SimPool {
  const now = Math.floor(snapshotSec(p));
  const tf = (t: TokenInfo): TokenInfo => {
    const roll = r.next();
    if (roll < 0.4) return { ...t, hasTransferFee: false, transferFeeBps: 0, maxTransferFee: 0n };
    const cap = roll < 0.7 ? 18_446_744_073_709_551_615n : BigInt(Math.floor(10 ** (r.next() * 9)));
    return { ...t, hasTransferFee: true, transferFeeBps: r.pick([1, 5, 20, 100, 250, 1000, 5000]), maxTransferFee: cap };
  };
  const filterPeriod = r.int(0, 60);
  return {
    ...p,
    tokenX: tf(p.tokenX), tokenY: tf(p.tokenY),
    feeOnInputSellX: r.next() < 0.5, feeOnInputSellY: r.next() < 0.5,
    sParams: {
      ...p.sParams,
      baseFactor: r.int(1, 20_000), baseFeePowerFactor: r.int(0, 1),
      variableFeeControl: r.pick([0, 7_500, 50_000, 500_000, 5_000_000]), maxVolatilityAccumulator: r.int(10_000, 400_000),
      filterPeriod, decayPeriod: filterPeriod + r.int(1, 1_200), reductionFactor: r.int(0, 10_000), protocolShare: r.int(0, 5_000),
    },
    vParams: {
      ...p.vParams,
      volatilityAccumulator: r.int(0, 200_000), volatilityReference: r.int(0, 100_000), indexReference: p.activeId + r.int(-30, 30),
      lastUpdateTimestamp: new BN(now - r.int(0, 1_500)),
    },
  };
}

/** Raw input the pool can take on this side (the pool-side capacity of an unfilled swap, grossed up past the transfer fee). */
function capacityIn(p: SimPool, sfy: boolean, now: number): bigint {
  const r = swapExactIn(p, sfy, 1n << 100n, now);
  const t = sfy ? p.tokenX : p.tokenY;
  return r.poolIn + inverseTransferFee(t, r.poolIn);
}

function sizesUpTo(cap: bigint, r: Rng, n: number): bigint[] {
  const out = new Set<bigint>([1n, 2n, 3n, 17n, cap > 1n ? cap - 1n : 1n, cap, cap + 1n, cap * 3n]);
  for (let i = 0; i < n; i++) out.add(BigInt(Math.max(1, Math.floor(Number(cap) * Math.exp(-14 * r.next())))));
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Every per-swap invariant. Returns the violations. */
function swapIssues(p: SimPool, sfy: boolean, q: bigint, r: SwapResult): string[] {
  const out: string[] = [];
  const sIn = r.steps.reduce((a, s) => a + s.amountIn, 0n), sOut = r.steps.reduce((a, s) => a + s.amountOut, 0n);
  if (sIn !== r.poolIn) out.push(`bins took ${sIn}, poolIn ${r.poolIn}`);
  if (sOut !== r.poolOut) out.push(`bins paid ${sOut}, poolOut ${r.poolOut}`);
  if (r.transferFeeIn + r.poolIn + r.unfilledIn !== q) out.push("input not accounted");
  if (r.received !== r.poolOut - r.transferFeeOut || r.received < 0n || r.transferFeeOut > r.poolOut) out.push("received != poolOut − transfer fee");
  if (r.consumedIn > q || r.consumedIn < r.poolIn) out.push(`consumedIn ${r.consumedIn} outside [poolIn, amountIn]`);
  // a full fill consumes the input, to one raw unit (the inverse of a rounded-up transfer fee can land one unit lower)
  if (r.filled && r.poolIn > 0n && q - r.consumedIn > 1n) out.push(`full fill consumed ${r.consumedIn} of ${q}`);
  if (r.filled !== (r.unfilledIn === 0n && q > 0n)) out.push("filled flag");
  for (const [i, st] of r.steps.entries()) {
    if (sfy ? st.binId > p.activeId : st.binId < p.activeId) out.push(`bin ${st.binId} on the wrong side of ${p.activeId}`);
    if (i && (sfy ? st.binId >= r.steps[i - 1].binId : st.binId <= r.steps[i - 1].binId)) out.push("bins out of price order");
    if (st.amountIn <= 0n || st.amountOut < 0n || st.lpFee < 0n || st.protocolFee < 0n) out.push(`bin ${st.binId}: negative or empty step`);
    const fee = st.lpFee + st.protocolFee;
    if (fee > (r.feeOn === "in" ? st.amountIn : st.amountOut + fee)) out.push(`bin ${st.binId}: fee larger than the amount it is charged on`);
    const inNet = r.feeOn === "in" ? st.amountIn - fee : st.amountIn;
    const outGross = r.feeOn === "in" ? st.amountOut : st.amountOut + fee;
    const P = qPrice(st.binId, p.binStep);
    // Y = X·P/2^64: selling X, the bin pays at most floor(inNet·P/2^64); selling Y, at most floor(inNet·2^64/P)
    if (sfy ? outGross * TWO64 > inNet * P : outGross * P > inNet * TWO64) out.push(`bin ${st.binId}: pays more than its price`);
    const b = p.bins.get(st.binId)!;
    const avail = sfy ? b.amountY + (p.supportLimitOrder && !b.limitOrderAskSide ? b.orderAmountY : 0n) : b.amountX + (p.supportLimitOrder && b.limitOrderAskSide ? b.orderAmountX : 0n);
    if (outGross > avail) out.push(`bin ${st.binId}: pays ${outGross}, holds ${avail}`);
    // the variable fee, restated: base + ceil(vfc·(va·binStep)²/1e11), capped at 10 %
    const s = p.sParams;
    const base = BigInt(s.baseFactor) * BigInt(p.binStep) * 10n * 10n ** BigInt(s.baseFeePowerFactor);
    const vfee = s.variableFeeControl > 0 ? (BigInt(s.variableFeeControl) * (BigInt(st.volatilityAccumulator) * BigInt(p.binStep)) ** 2n + 99_999_999_999n) / 100_000_000_000n : 0n;
    const total = base + vfee > 100_000_000n ? 100_000_000n : base + vfee;
    if (Math.abs(st.feeRate - Number(total) / 1e9) > 1e-15) out.push(`bin ${st.binId}: fee rate ${st.feeRate} != ${Number(total) / 1e9}`);
    if (st.volatilityAccumulator > s.maxVolatilityAccumulator) out.push("volatility accumulator above its cap");
  }
  // applySwap: exact conservation, no clamping, no negative reserve
  if (r.steps.length) {
    const after = applySwap(p, r);
    const t0 = poolTotals(p), t1 = poolTotals(after);
    const fee = r.lpFee + r.protocolFee;
    const into = r.feeOn === "in" ? r.poolIn - fee : r.poolIn, gone = r.feeOn === "in" ? r.poolOut : r.poolOut + fee;
    const [dIn, dOut] = sfy ? [t1.x - t0.x, t0.y - t1.y] : [t1.y - t0.y, t0.x - t1.x];
    if (dIn !== into || dOut !== gone) out.push(`applySwap moved ${dIn}/${dOut}, expected ${into}/${gone}`);
    if (poolStateIssues(after).some((x) => x.includes("negative"))) out.push("applySwap left a negative reserve");
    if (after.activeId !== r.endBin) out.push("applySwap active bin");
    if ((sfy && after.activeId > p.activeId) || (!sfy && after.activeId < p.activeId)) out.push("active bin moved against the sale");
  }
  return out;
}

const POOLS = STATES.map(([name, s]) => [name, fromSnapshot(s)] as const);

describe("swap invariants on every committed state (seeded sizes)", () => {
  for (const [name, pool] of POOLS) {
    it(name, () => {
      const r = prng(name.length * 7919 + pool.activeId);
      const now = snapshotSec(pool);
      const bad: string[] = [];
      let checked = 0;
      for (const sfy of [true, false]) {
        const cap = capacityIn(pool, sfy, now);
        if (cap === 0n) continue;
        let prev: SwapResult | null = null;
        for (const q of sizesUpTo(cap, r, 14)) {
          const s = swapExactIn(pool, sfy, q, now);
          checked++;
          for (const x of swapIssues(pool, sfy, q, s)) bad.push(`sfy=${sfy} q=${q}: ${x}`);
          if (prev) {
            // monotone in size while it fills (at the exact capacity edge the SDK's per-bin fee rounding can keep one unit more)
            if (s.filled && !prev.filled) bad.push(`sfy=${sfy} q=${q} fills but ${prev.amountIn} did not`);
            if (s.received < prev.received) bad.push(`sfy=${sfy} received fell from ${prev.received} (q=${prev.amountIn}) to ${s.received} (q=${q})`);
            if (s.filled && s.poolIn < prev.poolIn) bad.push(`sfy=${sfy} poolIn fell at q=${q}`);
            // average price never improves with size, beyond rounding: received(q)/q ≤ (received(q' + s) + s)/q'
            const sl = BigInt(prev.steps.length + 2);
            if (prev.filled && s.filled && s.received * prev.amountIn > (swapExactIn(pool, sfy, prev.amountIn + sl, now).received + sl) * q)
              bad.push(`sfy=${sfy} average price improved from q=${prev.amountIn} to q=${q}`);
          }
          prev = s;
        }
      }
      expect(checked).toBeGreaterThan(10);
      expect(bad).toEqual([]);
    });
  }
});

describe("swap invariants on synthetic fee terms (randomized variants of real states)", () => {
  const bases = POOLS.filter(([n]) => /Diy8bJ.*12-03|5D6Yvj|FJs4LN|ant-usdc|zec-usdc|kled-sol/.test(n));
  it(`hold on ${bases.length} states × 6 variants, both sides`, () => {
    const r = prng(20261205);
    const bad: string[] = [];
    let checked = 0;
    for (const [name, real] of bases) for (let v = 0; v < 6; v++) {
      const pool = variant(real, r);
      const now = snapshotSec(pool);
      for (const sfy of [true, false]) {
        const cap = capacityIn(pool, sfy, now);
        if (cap === 0n) continue;
        let prev: SwapResult | null = null;
        for (const q of sizesUpTo(cap, r, 5)) {
          const s = swapExactIn(pool, sfy, q, now);
          checked++;
          for (const x of swapIssues(pool, sfy, q, s)) bad.push(`${name} v${v} sfy=${sfy} q=${q}: ${x}`);
          if (prev && s.received < prev.received) bad.push(`${name} v${v} sfy=${sfy}: received fell at q=${q}`);
          prev = s;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
    expect(bad).toEqual([]);
  });
});

describe("path additivity: two chained swaps equal one, to rounding", () => {
  // no transfer fee: each transfer pays its own rounded fee, so two transfers are not one
  const noTf = POOLS.filter(([, p]) => !p.tokenX.hasTransferFee && !p.tokenY.hasTransferFee);
  it(`on ${noTf.length} states, both sides, split at a random point`, () => {
    const r = prng(7);
    const bad: string[] = [];
    for (const [name, pool] of noTf) {
      const now = snapshotSec(pool);
      for (const sfy of [true, false]) {
        const cap = capacityIn(pool, sfy, now);
        if (cap < 100n) continue;
        for (let i = 0; i < 4; i++) {
          const q = BigInt(Math.max(100, Math.floor(Number(cap) * Math.exp(-10 * r.next()))));
          const one = swapExactIn(pool, sfy, q, now);
          if (!one.filled) continue;
          const a = BigInt(Math.max(1, Math.floor(Number(q) * r.next()))), b = q - a;
          const ra = swapExactIn(pool, sfy, a, now);
          const rb = swapExactIn(applySwap(pool, ra), sfy, b, now);
          const split = ra.poolOut + rb.poolOut, nb = BigInt(one.steps.length + 2);
          // the split pays at most a few extra raw units of fee (one rounded-up fee per swap and bin) and one raw unit of
          // output rounding per bin; it never gets more than the one swap beyond output rounding
          const lower = swapExactIn(pool, sfy, q - 4n, now).poolOut - nb;
          if (split > one.poolOut + nb || split < lower) bad.push(`${name} sfy=${sfy} q=${q} split at ${a}: ${split} vs one ${one.poolOut}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("Token-2022 transfer fees and network fees", () => {
  it("transferFee is ceil(amount·bps/1e4) capped; its inverse grosses a net amount up exactly", () => {
    const r = prng(99);
    const bad: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const bps = r.pick([1, 3, 20, 100, 250, 999, 5000, 9999]);
      const cap = r.next() < 0.5 ? 18_446_744_073_709_551_615n : BigInt(r.int(0, 1_000_000));
      const t = { mint: "M", decimals: 6, hasTransferFee: true, transferFeeBps: bps, maxTransferFee: cap } as TokenInfo;
      const a = BigInt(Math.floor(10 ** (r.next() * 14)));
      const f = transferFee(t, a);
      const plain = (a * BigInt(bps) + 9_999n) / 10_000n;
      if (f !== (plain > cap ? cap : plain)) bad.push(`fee(${a}) bps ${bps} cap ${cap} = ${f}`);
      const inv = inverseTransferFee(t, a);
      if (transferFee(t, a + inv) !== inv) bad.push(`inverse at ${a}, bps ${bps}, cap ${cap}`);
      if (a + inv - transferFee(t, a + inv) < a) bad.push(`grossed-up ${a} nets less, bps ${bps}`);
    }
    expect(bad).toEqual([]);
    const none = { mint: "M", decimals: 6, hasTransferFee: false, transferFeeBps: 0, maxTransferFee: 0n } as TokenInfo;
    expect(transferFee(none, 10n ** 12n)).toBe(0n);
    expect(inverseTransferFee(none, 10n ** 12n)).toBe(0n);
  });

  it("network fee: lamports per signature plus ceil(CU limit × µlamports / 1e6); quote value only when convertible", () => {
    const r = prng(5);
    for (let i = 0; i < 500; i++) {
      const sigs = r.int(1, 4), cu = r.int(1, 1_400_000), micro = r.int(0, 5_000_000);
      const c = networkCost({ signatures: sigs, computeUnitLimit: cu, priorityMicroLamportsPerCu: micro }, WSOL_MINT);
      expect(c.baseFeeLamports).toBe(BigInt(sigs * 5000));
      expect(c.priorityFeeLamports).toBe((BigInt(cu) * BigInt(micro) + 999_999n) / 1_000_000n);
      expect(c.totalLamports).toBe(c.baseFeeLamports + c.priorityFeeLamports);
      expect(c.quoteUi).toBe(Number(c.totalLamports) / 1e9);
    }
    expect(networkCost({}, "USDC").quoteUi).toBeNull();
    expect(networkCost({ solPriceInQuote: 200 }, "USDC").quoteUi).toBeCloseTo(5000 / 1e9 * 200, 15);
  });
});

describe("exit under withdrawals: a partial sale reports the fees it paid", () => {
  it("pool and transfer fees of the part that sold are in the record, consistent with its proceeds", () => {
    const [, snap] = STATES.find(([n]) => n.includes("kled-sol"))!;
    const base = longTailBase(snap);
    const bt = base === "X" ? snap.tokenX : snap.tokenY, qt = base === "X" ? snap.tokenY : snap.tokenX;
    const pos: Position = {
      pool: snap.pool, baseToken: base, base: { mint: bt.mint, decimals: bt.decimals }, quote: { mint: qt.mint, decimals: qt.decimals },
      baseRaw: sizeAt(snap, base, 3), costQuoteRaw: 1n, entryNetwork: networkCost({}, qt.mint), openedAt: snap.fetchedAt,
    };
    const rec = exitUnderWithdrawals(pos, snap, 1);
    expect(rec.status).toBe("failed");
    expect(rec.amounts.outRaw).toBeGreaterThan(0n);
    expect(rec.fees.poolFeeRaw).toBeGreaterThan(0n);
    expect(rec.fees.poolFeeRaw).toBe(rec.fees.lpFeeRaw + rec.fees.protocolFeeRaw);
    expect(rec.fees.poolFeeQuoteUi).toBeGreaterThan(0);
    expect(rec.fees.transferFeeInRaw).toBe(0n); // no Token-2022 fee on this pool
    expect(rec.fees.transferFeeOutRaw).toBe(0n);
    // the same swap on the same withdrawn state, filled as far as it goes
    const w = rec.withdrawal!;
    expect(w.unsoldBaseRaw).toBe(pos.baseRaw - rec.amounts.inRaw);
  });
});

describe("market-impact envelope", () => {
  // following observations with nothing else traded: the same state read again 30 min apart (longer than any decay period)
  const later = (s: PoolSnapshot, k: number): PoolSnapshot => ({ ...s, fetchedAt: new Date(Date.parse(s.fetchedAt) + k * 1_800_000).toISOString() });
  const pick = STATES.filter(([n]) => /Diy8bJ|5D6Yvj|FhdW3Y|zec-usdc|btc-sol|wnear-usdc/.test(n));
  const RHOS = [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1];

  it("persistence and scaleRaw: ρ^steps in [0, 1], floor(x·f) ≤ x, monotone in f", () => {
    const r = prng(3);
    for (let i = 0; i < 2000; i++) {
      const rho = r.next(), steps = r.int(0, 6);
      const f = persistence(rho, steps);
      expect(f >= 0 && f <= 1).toBe(true);
      const x = BigInt(Math.floor(10 ** (r.next() * 15)));
      const g = r.next();
      const lo = Math.min(f, g), hi = Math.max(f, g);
      expect(scaleRaw(x, lo)).toBeLessThanOrEqual(scaleRaw(x, hi));
      expect(scaleRaw(x, hi)).toBeLessThanOrEqual(x);
    }
  });

  it("envelopeBounds widens the grid envelope by max(minimum slack, largest rise between adjacent ρ); the verdict uses the widened bounds", () => {
    const pts = (adv: number[], adverse?: number) => [...adv.map((a, i) => ({ rho: i / (adv.length - 1), lpFlight: false, advantage: a })), ...(adverse === undefined ? [] : [{ rho: 1, lpFlight: true, advantage: adverse }])];
    // monotone grid: the minimum slack
    const m = envelopeBounds(pts([0.03, 0.02, 0.01]));
    expect([m.vMinus, m.vPlus, m.slack]).toEqual([0.01, 0.03, OFF_GRID_SLACK]);
    expect(m.bounds).toEqual([0.01 - OFF_GRID_SLACK, 0.03 + OFF_GRID_SLACK]);
    expect(m.verdict).toBe("advantage");
    // a grid that rises with ρ: the rise is the slack; points listed out of ρ order are sorted; the adverse point is not part of the rise
    const r = envelopeBounds([{ rho: 1, lpFlight: false, advantage: 0.0105 }, { rho: 0.5, lpFlight: false, advantage: 0.01 }, { rho: 0, lpFlight: false, advantage: 0.02 }, { rho: 1, lpFlight: true, advantage: 0.5 }]);
    expect(r.slack).toBeCloseTo(0.0005, 15);
    // an envelope within the slack of zero is not robust, on either side
    expect(envelopeBounds(pts([0.00005, 0.00002])).verdict).toBe("not robust");
    expect(envelopeBounds(pts([-0.00002, -0.00005])).verdict).toBe("not robust");
    expect(envelopeBounds(pts([-0.01, -0.02], -0.03)).verdict).toBe("disadvantage");
    expect(envelopeBounds(pts([0.01, 0.005]), 0).bounds).toEqual([0.005, 0.01]);
    // the control did not fill: NaN advantages are never a verdict
    const n = envelopeBounds(pts([NaN, NaN]));
    expect(Number.isNaN(n.bounds[0]) && Number.isNaN(n.bounds[1])).toBe(true);
    expect(n.verdict).toBe("not robust");
    expect(() => envelopeBounds(pts([0, 0]), -1)).toThrow();
  });

  for (const [name, a] of pick) {
    it(`${name}: proceeds fall with ρ (to rounding), adverse ≤ ρ = 1, off-grid ρ inside [V⁻, V⁺]`, () => {
      const base = longTailBase(a);
      const snaps = [a, later(a, 1), later(a, 2), later(a, 3)];
      const bad: string[] = [];
      for (const frac of [0.05, 0.3]) {
        const q = sizeAt(a, base, frac);
        for (const [id, slices] of [["split-3", splitSlices(q, 3)], ["wait-one", splitSlices(q, 2)], ["cf-delay split-3", splitSlices(q, 3, 0, 1)]] as const) {
          // valuation: no slippage limit, so a slice fails only for liquidity
          const input = { snapshots: snaps, baseToken: base, slices, slippageBps: 10_000, cfg: { sdkQuote: false } };
          const rs = RHOS.map((rho) => simulateSchedule({ ...input, rho }));
          for (let i = 1; i < rs.length; i++) {
            // the variable fee can make a carried slice a little cheaper (it starts at the moved bin): allow 1e-4 relative
            const tol = rs[i - 1].receivedRaw / 10_000n + 10n;
            if (rs[i].receivedRaw > rs[i - 1].receivedRaw + tol) bad.push(`${id} ${frac}: ρ ${RHOS[i - 1]} → ${RHOS[i]} received ${rs[i - 1].receivedRaw} → ${rs[i].receivedRaw}`);
          }
          // ρ = 0 is the recorded state: nothing carried
          for (const t of rs[0].trace) for (const c of t.carried) if (c.steps > 0 && c.carriedIn !== 0n) bad.push(`${id}: ρ = 0 carried ${c.carriedIn}`);
          const env = executionEnvelope(input, { adverse: true });
          const p1 = env.points.find((p) => p.case === "rho=1")!, adv = env.points.find((p) => p.case === "adverse")!;
          if (adv.receivedRaw > p1.receivedRaw) bad.push(`${id} ${frac}: adverse ${adv.receivedRaw} > ρ = 1 ${p1.receivedRaw}`);
          // the widened bounds cover every ρ, off the grid too, with no further allowance
          expect(env.slack).toBeGreaterThanOrEqual(OFF_GRID_SLACK);
          if (env.control.receivedRaw > 0n) for (const [i, r] of rs.entries()) {
            const adv_ = (Number(r.receivedRaw) - Number(env.control.receivedRaw)) / Number(env.control.receivedRaw);
            if (adv_ < env.bounds[0] || adv_ > env.bounds[1]) bad.push(`${id} ${frac}: ρ = ${RHOS[i]} advantage ${adv_} outside [${env.bounds[0]}, ${env.bounds[1]}]`);
          }
        }
      }
      expect(bad).toEqual([]);
    });
  }
});

describe("ledger fields the evaluator reads", () => {
  const pair = STATES.filter(([n]) => n.includes("Diy8bJ")).map(([, s]) => s);
  it("branch outcome = the sum of its stored slice fills; sim_json fill hashes to fillHash; quote mint at $.fill.quote.mint", () => {
    const base = longTailBase(pair[0]);
    for (const [frac, rule] of [[0.05, "all-at-once"], [0.4, "split-3"], [2, "all-at-once"]] as const) {
      const snaps = [pair[0], pair[1], pair[1], pair[1]];
      const set = branches(snaps[0], snaps.slice(1), { baseToken: base, amountIn: sizeAt(pair[0], base, frac), exitRule: rule }, { network: { priorityMicroLamportsPerCu: 10_000 }, sdkQuote: false });
      const rows = toStoreRows(set, { source: "sim", run_id: "r" });
      for (const b of set.branches) {
        const trades = rows.paperTrades.filter((t) => t.branch_id === b.id);
        expect(trades.length).toBe(b.fills.length);
        let out = 0n, sold = 0n, net: number | null = 0;
        for (const [i, t] of trades.entries()) {
          const sim = JSON.parse(t.sim_json);
          expect(fillHash(sim.fill)).toBe(sim.fillHash);
          expect(sim.fillHash).toBe(b.fillHashes[i]);
          expect(canonicalJson(sim.call)).toBe(canonicalJson(b.calls[i]));
          expect(sim.fill.quote.mint).toBe(base === "X" ? pair[0].tokenY.mint : pair[0].tokenX.mint);
          const f = sim.fill;
          const counts = f.status === "filled" || (f.kind === "exit-under-withdrawals" && BigInt(f.amounts.outRaw) > 0n);
          if (counts) { out += BigInt(f.amounts.outRaw); sold += BigInt(f.amounts.inRaw); }
          net = net === null || f.fees.network.quoteUi === null ? null : net + f.fees.network.quoteUi;
          // a row's status, price and PnL follow its fill
          expect(t.status).toBe(f.status === "filled" ? "closed" : "failed");
          if (f.status === "filled") expect(t.entry_price).toBe(f.prices.fill);
        }
        const params = rows.branches.find((x) => x.id === b.id)!.params as any;
        expect(params.outcome.receivedRaw).toBe(out.toString());
        expect(params.outcome.soldRaw).toBe(sold.toString());
        expect(params.outcome.networkQuoteUi).toBe(net);
        expect(params.outcome.receivedUi).toBe(Number(out) / 10 ** (base === "X" ? pair[0].tokenY.decimals : pair[0].tokenX.decimals));
        // the evaluator credits proceeds only when every slice filled
        if (params.outcome.status === "filled") expect(trades.every((t) => t.status === "closed")).toBe(true);
      }
    }
  });

  it("pnl_quote prices every slice against the control at its planned size: a partial worst-k sale's unsold rest counts zero", () => {
    const base = longTailBase(pair[0]);
    const set = branches(pair[0], pair.slice(1), { baseToken: base, amountIn: sizeAt(pair[0], base, 0.9) }, { network: { priorityMicroLamportsPerCu: 10_000 }, sdkQuote: false });
    expect(set.controlNetPrice).not.toBeNull();
    const rows = toStoreRows(set, { source: "sim" }).paperTrades;
    let partial = 0;
    for (const t of rows) {
      const f = JSON.parse(t.sim_json).fill;
      if (t.pnl_quote === null) continue;
      expect(t.pnl_quote).toBeCloseTo(f.ui.out - f.fees.network.quoteUi - set.controlNetPrice! * t.size_sold, 12);
      if (f.status === "filled") expect(f.ui.in).toBe(t.size_sold);
      else {
        partial++;
        expect(t.status).toBe("failed");
        expect(f.ui.in).toBeLessThan(t.size_sold); // only part sold
        expect(BigInt(f.withdrawal.unsoldBaseRaw)).toBeGreaterThan(0n);
        // the stuck rest is a loss against selling it now
        expect(t.pnl_quote).toBeLessThan(f.ui.out - f.fees.network.quoteUi - set.controlNetPrice! * f.ui.in);
      }
    }
    expect(partial).toBeGreaterThan(0);
    const ctl = rows.find((t) => t.branch_id.endsWith(":sell-now-control"))!;
    expect(Math.abs(ctl.pnl_quote!)).toBeLessThan(1e-12);
  });

  it("an entry's quoted minimum is never above what the decision state itself pays (no self-inflicted slippage)", () => {
    const r = prng(11);
    for (const [, s] of STATES) {
      const base = longTailBase(s);
      for (let i = 0; i < 3; i++) {
        const q = sizeAt(s, base, Math.exp(-8 * r.next()));
        const rec = simulateEntry(s, { side: "sell", baseToken: base, amountIn: q }, { sdkQuote: false });
        if (rec.status === "failed") expect(rec.failure).not.toBe("slippage");
      }
    }
  });
});
