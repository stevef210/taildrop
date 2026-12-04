/**
 * Protocol-fidelity checks: compare the engine's static bin model with the
 * official Meteora SDK swap quote, on the live state and on counterfactual
 * states where a coalition's withdrawable liquidity is removed bin-by-bin.
 */
import BN from "bn.js";
import { proceeds, capacityWithout, totalCapacity } from "../engine/quorum.js";
import type { PoolSnapshot } from "../data/meteora.js";
import type { BuiltMarket } from "../model/build.js";

export interface QuoteCheck {
  amountIn: number;
  sdkOut: number | null;
  sdkConsumedIn: number | null;
  engineOut: number | null;
  relError: number | null;
  /** integer-rounding allowance for this quote, in quote units (see roundingAllowance) */
  allowance?: number;
  /** the quote is large enough to be checked to QUOTE_REL_TOL: its allowance is below that */
  resolvable?: boolean;
  /** |engine − SDK| ≤ max(QUOTE_REL_TOL × SDK, allowance); null when no comparison was made */
  withinTolerance?: boolean | null;
  /**
   * Explicit outcome, so a disagreement can never drop out of the count because it carries a note (TD-02):
   *  - agree: both fill and agree within tolerance, or both report insufficient liquidity
   *  - boundary: one fills and the other does not, but the sale is within integer rounding of the
   *    capacity edge (the two differ by a few raw units of the sold token)
   *  - disagree: different quotes, or one fills and the other does not, beyond rounding
   *  - error: the SDK threw; nothing was verified
   */
  verdict?: "agree" | "boundary" | "disagree" | "error";
  note?: string;
}

/** A verdict that counts as verified. */
export const quotePasses = (c: Pick<QuoteCheck, "verdict" | "withinTolerance" | "relError">) =>
  c.verdict ? c.verdict === "agree" || c.verdict === "boundary" : c.relError !== null && (c.withinTolerance ?? c.relError < QUOTE_REL_TOL);

/** Relative tolerance for an engine quote against the SDK's. */
export const QUOTE_REL_TOL = 1e-4;

/**
 * Integer-resolution allowance for one quote, in quote units. The program moves whole raw units in
 * every bin it crosses: it rounds the output down and the input needed to empty a bin and its fee
 * up, and a withdrawal leaves floor-rounded amounts behind. The engine's bins hold continuous
 * amounts. So each bin crossed, plus the partial last one, can differ by about 2 raw quote units
 * plus 2 raw sold units at that bin's price. Only matters for dust: once the worst LPs are removed a
 * pool can be left with bins of 1–2 raw units, where the two differ by tens of percent.
 * `cap` and `prices` are in fill order (best price first), as the engine's market keeps them.
 */
export function roundingAllowance(cap: ArrayLike<number>, prices: ArrayLike<number>, amountIn: number, soldDecimals: number, quoteDecimals: number): number {
  const rawQ = 10 ** -quoteDecimals, rawS = 10 ** -soldDecimals;
  let rem = amountIn, total = 0, last = 0;
  for (let j = 0; j < prices.length && rem > 0; j++) {
    if (!(cap[j] > 0)) continue;
    rem -= Math.min(cap[j], rem);
    last = prices[j];
    total += 2 * rawQ + 2 * rawS * prices[j];
  }
  // the input is floored to whole raw units before the swap
  return total + rawS * last;
}

/**
 * The sold-side counterpart of roundingAllowance: how far, in sold units, the SDK's fillable amount
 * can sit from the engine's continuous capacity — 2 raw units per bin crossed plus the input floor.
 */
export function soldRoundingAllowance(cap: ArrayLike<number>, amountIn: number, soldDecimals: number): number {
  const rawS = 10 ** -soldDecimals;
  let rem = amountIn, bins = 0;
  for (let j = 0; j < cap.length && rem > 0; j++) {
    if (!(cap[j] > 0)) continue;
    rem -= Math.min(cap[j], rem);
    bins++;
  }
  return (2 * bins + 1) * rawS;
}

function toRaw(x: number, decimals: number): BN {
  return new BN(BigInt(Math.floor(x * 10 ** decimals)).toString());
}
function fromRaw(x: BN, decimals: number): number {
  return Number(BigInt(x.toString())) / 10 ** decimals;
}

function cloneBinArray(ba: any): any {
  return {
    publicKey: ba.publicKey,
    account: {
      ...ba.account,
      bins: ba.account.bins.map((b: any) => ({
        ...b,
        amountX: b.amountX.clone(),
        amountY: b.amountY.clone(),
        liquiditySupply: b.liquiditySupply.clone(),
        openOrderAmount: b.openOrderAmount?.clone?.() ?? b.openOrderAmount,
        processedOrderRemainingAmount: b.processedOrderRemainingAmount?.clone?.() ?? b.processedOrderRemainingAmount,
      })),
    },
  };
}

/**
 * Remove withdrawable (unlocked) position liquidity and resting limit orders
 * belonging to `owners` from a copy of the bin arrays.
 */
export const withdrawFromBinArrays = (snap: PoolSnapshot, owners: Set<string>): any[] => drain(withdrawFromBinArraysSteps(snap, owners));

/** withdrawFromBinArrays in steps: copying every bin array of a large pool is tens of ms on a desktop. */
export function* withdrawFromBinArraysSteps(snap: PoolSnapshot, owners: Set<string>): Steps<any[]> {
  const arrays: any[] = [];
  const binRef = new Map<number, any>();
  for (const src of snap.binArrayAccounts) {
    yield;
    const ba = cloneBinArray(src);
    arrays.push(ba);
    const lower = Number(ba.account.index.toString()) * 70;
    ba.account.bins.forEach((b: any, i: number) => binRef.set(lower + i, b));
  }
  let n = 0;
  for (const p of snap.positions) {
    if ((++n & 63) === 0) yield;
    if (!owners.has(p.owner)) continue;
    if (p.lockReleasePoint > snap.currentPoint) continue;
    p.shares.forEach((s, i) => {
      if (s === 0n) return;
      const b = binRef.get(p.lowerBinId + i);
      if (!b) return;
      const supply = BigInt(b.liquiditySupply.toString());
      if (supply === 0n) return;
      const ax = BigInt(b.amountX.toString()), ay = BigInt(b.amountY.toString());
      const dx = (s * ax) / supply, dy = (s * ay) / supply;
      b.amountX = new BN((ax - dx).toString());
      b.amountY = new BN((ay - dy).toString());
      b.liquiditySupply = new BN((supply - s).toString());
    });
  }
  for (const lo of snap.limitOrders) {
    if (!owners.has(lo.owner)) continue;
    for (const lb of lo.bins) {
      const b = binRef.get(lb.binId);
      if (!b || !b.openOrderAmount) continue;
      const open = BigInt(b.openOrderAmount.toString());
      const cut = lb.amount < open ? lb.amount : open;
      b.openOrderAmount = new BN((open - cut).toString());
    }
  }
  return arrays;
}

/**
 * The SDK decays the variable fee to Date.now() at each quote; the engine decays it to the analysis
 * time (built.nowSec). On a slow host the quotes run long after that time and the two fees drift
 * apart (seen live: 36 of 37 quotes off by up to 1.6e-3 on a 0.1-CPU instance, none locally). The
 * quote is synchronous, so the clock is pinned for exactly that call and restored.
 */
function atTime<T>(nowSec: number, fn: () => T): T {
  const real = Date.now;
  Date.now = () => nowSec * 1000;
  try { return fn(); } finally { Date.now = real; }
}

/**
 * In partial-fill mode the SDK throws SWAP_QUOTE_INSUFFICIENT_LIQUIDITY only when no bin filled any of
 * the input: that is a quote of zero, and is recorded as one (out 0, consumed 0), so the fill/no-fill
 * rules judge it like any partial fill. Seen on MET/JUP with the worst three coalitions removed: the
 * coalition owns every share of the remaining bins, so the SDK's sequential withdrawal empties them,
 * while the engine (each position's floor against the snapshot) keeps a few raw units of rounding
 * residue per bin as fixed liquidity.
 */
export function isSdkNoFill(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY";
}

function sdkQuote(snap: PoolSnapshot, built: BuiltMarket, amountIn: number, binArrays: any[]) {
  const swapForY = built.side === "sellX";
  let q: any;
  try {
    q = atTime(built.nowSec, () => snap.dlmm.swapQuote(toRaw(amountIn, built.soldToken.decimals), swapForY, new BN(10_000), binArrays as any, true));
  } catch (e) {
    if (isSdkNoFill(e)) return { out: 0, consumed: 0, noFill: true };
    throw e;
  }
  return { out: fromRaw(q.outAmount, built.quoteToken.decimals), consumed: fromRaw(q.consumedInAmount, built.soldToken.decimals), noFill: false };
}

function check(snap: PoolSnapshot, built: BuiltMarket, cap: Float64Array, amountIn: number, binArrays: any[]): QuoteCheck {
  const engineOut = proceeds(cap, built.market.prices, amountIn);
  try {
    const { out, consumed, noFill } = sdkQuote(snap, built, amountIn, binArrays);
    const fullFill = consumed >= amountIn * (1 - 1e-9) - 10 ** -built.soldToken.decimals;
    // one side fills and the other does not: only a capacity-edge rounding difference is excused
    const engineCapacity = Array.from(cap).reduce((s, c) => s + (c > 0 ? c : 0), 0);
    const soldAllow = soldRoundingAllowance(cap, amountIn, built.soldToken.decimals);
    if (!fullFill) {
      const sdkFill = noFill ? "SDK fills nothing" : "SDK partial fill";
      if (engineOut === null) return { amountIn, sdkOut: out, sdkConsumedIn: consumed, engineOut, relError: 0, verdict: "agree", note: noFill ? "both report insufficient liquidity (SDK fills nothing)" : "both report insufficient liquidity" };
      const edge = amountIn - consumed <= soldAllow;
      return { amountIn, sdkOut: out, sdkConsumedIn: consumed, engineOut, relError: null, verdict: edge ? "boundary" : "disagree", note: edge ? `${sdkFill}, engine full fill, within rounding of the capacity edge` : `${sdkFill}, engine full fill` };
    }
    if (engineOut === null) {
      const edge = amountIn - engineCapacity <= soldAllow;
      return { amountIn, sdkOut: out, sdkConsumedIn: consumed, engineOut, relError: null, verdict: edge ? "boundary" : "disagree", note: edge ? "engine insufficient, SDK full fill, within rounding of the capacity edge" : "engine insufficient, SDK full fill" };
    }
    const relError = Math.abs(engineOut - out) / Math.max(out, 1e-18);
    const allowance = roundingAllowance(cap, built.market.prices, amountIn, built.soldToken.decimals, built.quoteToken.decimals);
    const withinTolerance = Math.abs(engineOut - out) <= Math.max(QUOTE_REL_TOL * out, allowance);
    return {
      amountIn, sdkOut: out, sdkConsumedIn: consumed, engineOut, relError, allowance,
      resolvable: allowance <= QUOTE_REL_TOL * out,
      withinTolerance, verdict: withinTolerance ? "agree" : "disagree",
    };
  } catch (e) {
    return { amountIn, sdkOut: null, sdkConsumedIn: null, engineOut, relError: null, verdict: "error", note: `SDK: ${(e as Error).message.slice(0, 120)}` };
  }
}

/** Ten log-spaced sale sizes from 0.1% to 90% of total side capacity. */
export function testSizes(built: BuiltMarket, count = 10): number[] {
  const total = totalCapacity(built.market).reduce((a, b) => a + b, 0);
  if (total <= 0) return [];
  const lo = Math.log(total * 0.001), hi = Math.log(total * 0.9);
  return Array.from({ length: count }, (_, i) => Math.exp(lo + ((hi - lo) * i) / (count - 1)));
}

/**
 * Verification steps are generators that pause (yield) before every SDK quote, so a caller on the
 * server's event loop can hand control back between quotes (`drive`); `drain` runs one straight
 * through. On a 0.1-CPU host a verified analysis blocked the loop long enough for the platform's
 * 5-second health check to fail and the instance to be restarted.
 */
export type Steps<T> = Generator<void, T, void>;
export function drain<T>(g: Steps<T>): T {
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}
/** Run steps, yielding to the event loop whenever `sliceMs` of work has passed. */
export async function drive<T>(g: Steps<T>, sliceMs = 15): Promise<T> {
  let last = performance.now();
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
    if (performance.now() - last >= sliceMs) { await new Promise((res) => setImmediate(res)); last = performance.now(); }
  }
}

export function* baselineChecksSteps(snap: PoolSnapshot, built: BuiltMarket, sizes = testSizes(built)): Steps<QuoteCheck[]> {
  const cap = totalCapacity(built.market);
  const out: QuoteCheck[] = [];
  for (const s of sizes) { yield; out.push(check(snap, built, cap, s, snap.binArrayAccounts)); }
  return out;
}
export const baselineChecks = (snap: PoolSnapshot, built: BuiltMarket, sizes?: number[]) => drain(baselineChecksSteps(snap, built, sizes));

/**
 * Counterfactual check: remove coalition `ctrlIdx` (indices into built.market.controllers)
 * from both the engine and the SDK state and compare quotes.
 */
export function* counterfactualChecksSteps(snap: PoolSnapshot, built: BuiltMarket, ctrlIdx: number[], addressesOf: (id: string) => string[], sizes?: number[]): Steps<QuoteCheck[]> {
  const owners = new Set<string>();
  for (const i of ctrlIdx) for (const a of addressesOf(built.market.controllers[i].id)) owners.add(a);
  const cap = capacityWithout(built.market, ctrlIdx);
  const arrays = yield* withdrawFromBinArraysSteps(snap, owners);
  const total = cap.reduce((a, b) => a + b, 0);
  const s = sizes ?? Array.from({ length: 5 }, (_, i) => total * [0.01, 0.05, 0.2, 0.5, 0.85][i]);
  const out: QuoteCheck[] = [];
  for (const x of s.filter((v) => v > 0)) { yield; out.push(check(snap, built, cap, x, arrays)); }
  return out;
}
export const counterfactualChecks = (snap: PoolSnapshot, built: BuiltMarket, ctrlIdx: number[], addressesOf: (id: string) => string[], sizes?: number[]) =>
  drain(counterfactualChecksSteps(snap, built, ctrlIdx, addressesOf, sizes));

export interface DecisiveCheck {
  /** coalition size: Q−1 (the sale must still fit) or Q (it must fail); 0 = nobody withdraws */
  k: number;
  /** controller ids removed (the exact worst coalition of size k) */
  removed: string[];
  /** model worst-case depth R_k */
  modelDepth: number;
  /** largest sale the SDK fills in full at an average net price ≥ τ in that state (bisection) */
  sdkDepth: number | null;
  relDiff: number | null;
  /** SDK quote of the requested sale itself in that state */
  sale: QuoteCheck;
  /** SDK: the requested sale fills in full at average net price ≥ τ */
  sdkFeasible: boolean | null;
  modelFeasible: boolean;
  agree: boolean | null;
}

/**
 * Quote the decisive states with the SDK: the worst coalitions of size Q−1 and Q removed.
 * For each, the SDK quotes the requested sale itself and its own executable depth is found by
 * bisection, so the boundary where the answer changes is checked, not only fixed fractions.
 */
export const decisiveChecks = (
  snap: PoolSnapshot, built: BuiltMarket, tau: number, size: number,
  states: Array<{ k: number; idx: number[]; modelDepth: number }>, addressesOf: (id: string) => string[],
) => drain(decisiveChecksSteps(snap, built, tau, size, states, addressesOf));

export function* decisiveChecksSteps(
  snap: PoolSnapshot, built: BuiltMarket, tau: number, size: number,
  states: Array<{ k: number; idx: number[]; modelDepth: number }>, addressesOf: (id: string) => string[],
): Steps<DecisiveCheck[]> {
  const tol = size * 1e-9;
  const results: DecisiveCheck[] = [];
  for (const { k, idx, modelDepth } of states) {
    yield;
    const owners = new Set<string>();
    for (const i of idx) for (const a of addressesOf(built.market.controllers[i].id)) owners.add(a);
    const cap = idx.length ? capacityWithout(built.market, idx) : totalCapacity(built.market);
    const arrays = idx.length ? yield* withdrawFromBinArraysSteps(snap, owners) : snap.binArrayAccounts;
    const okAt = (x: number): boolean | null => {
      try {
        const { out, consumed } = sdkQuote(snap, built, x, arrays);
        const full = consumed >= x * (1 - 1e-9) - 10 ** -built.soldToken.decimals;
        return full && out / x >= tau;
      } catch (e) {
        // the SDK's own "cannot fill" answer (no bin with liquidity reachable for this amount) is a
        // definite no, not a missing quote; any other error leaves the state unconfirmed
        const code = (e as { code?: string }).code ?? "", msg = (e as Error).message ?? "";
        return code === "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY" || /insufficient liquidity/i.test(msg) ? false : null;
      }
    };
    yield;
    const sale = check(snap, built, cap, size, arrays);
    yield;
    const sdkFeasible = okAt(size);
    // bisection for the SDK's own executable depth; average net price falls as the sale grows
    let lo = 0, hi = Math.max(cap.reduce((a, b) => a + b, 0), size) * 1.0001, sdkDepth: number | null = null;
    for (let it = 0; it < 34; it++) {
      yield;
      const mid = (lo + hi) / 2;
      const r = okAt(mid);
      if (r === null) { lo = NaN; break; }
      if (r) lo = mid; else hi = mid;
    }
    if (Number.isFinite(lo)) sdkDepth = lo;
    const modelFeasible = modelDepth >= size - tol;
    results.push({
      k, removed: idx.map((i) => built.market.controllers[i].id), modelDepth, sdkDepth,
      relDiff: sdkDepth === null ? null : Math.abs(sdkDepth - modelDepth) / Math.max(modelDepth, 1e-18),
      sale, sdkFeasible, modelFeasible, agree: sdkFeasible === null ? null : sdkFeasible === modelFeasible,
    });
  }
  return results;
}
