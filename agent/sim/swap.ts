/**
 * Exact-in swap on a SimPool, in raw integer token units.
 *
 * What is reused and what is ours:
 *  - per-bin arithmetic is the Meteora SDK's own exported `swapExactInQuoteAtBin` (fee on input or
 *    output, limit-order fill, protocol split), with the bin's Q64.64 price from `getQPriceFromId`;
 *  - the variable fee is the SDK's `DLMM.updateReference` once at the start (decay by elapsed time
 *    since the pair's last update) and `DLMM.updateVolatilityAccumulator` at every bin with
 *    liquidity the swap reaches, then `getTotalFee` (base + variable, capped);
 *  - Token-2022 transfer fees use spl-token's `calculateFee` on the snapshot's epoch terms
 *    (basis points and per-transfer maximum), on the input and on the output transfer;
 *  - the bin traversal is ours: it walks the snapshot's bins directly (no bin-array accounts or
 *    bitmap), so it works on decoded snapshots and on states with LPs withdrawn.
 *
 * The SDK's swapQuote does the same walk over BinArray accounts; agent/sim/validate.ts compares the
 * two on the committed snapshots and live pools.
 */
import BN from "bn.js";
import { swapExactInQuoteAtBin, getQPriceFromId, getTotalFee, getBinMaxAmountOut } from "@meteora-ag/dlmm";
import { calculateFee, type TransferFee } from "@solana/spl-token";
import { DLMM } from "../../src/data/dlmm.js";
import type { SimPool, RawBin, TokenInfo } from "./pool.js";

const bn = (x: bigint) => new BN(x.toString());
const big = (x: { toString(): string }) => BigInt(x.toString());

/** The transfer fee the token program withholds on one transfer of `amount` (raw units). */
export function transferFee(t: TokenInfo, amount: bigint): bigint {
  if (!t.hasTransferFee || t.transferFeeBps <= 0 || amount <= 0n) return 0n;
  const fee: TransferFee = { epoch: 0n, maximumFee: t.maxTransferFee, transferFeeBasisPoints: t.transferFeeBps };
  return calculateFee(fee, amount);
}

export interface BinFill {
  binId: number;
  /** input the bin took, pool fee included (input token, raw) */
  amountIn: bigint;
  /** output the bin paid, pool fee excluded (output token, raw) */
  amountOut: bigint;
  /** LP part of the pool fee and the protocol part (raw, in the fee token) */
  lpFee: bigint;
  protocolFee: bigint;
  /** total fee rate applied in this bin, as a fraction (base + variable) */
  feeRate: number;
  volatilityAccumulator: number;
}

export interface SwapResult {
  swapForY: boolean;
  /** what the user sends (input token, raw) */
  amountIn: bigint;
  /** withheld by Token-2022 from the input transfer */
  transferFeeIn: bigint;
  /** input the pool consumed (after the input transfer fee, pool fee included) */
  poolIn: bigint;
  /** input the pool could not take (liquidity ran out); 0 on a full fill */
  unfilledIn: bigint;
  /**
   * user-side input that maps to poolIn, transfer fee included, capped at amountIn — the SDK's
   * `consumedInAmount`. On a full fill it equals amountIn, except with a Token-2022 input fee, where the inverse of
   * the rounded-up fee can land one raw unit lower (agent/sim/properties.test.ts).
   */
  consumedIn: bigint;
  /** what the pool pays out (output token, raw), before the output transfer fee */
  poolOut: bigint;
  /** withheld by Token-2022 from the output transfer */
  transferFeeOut: bigint;
  /** what reaches the user's account — the SDK's `outAmount` (it also nets the output transfer fee) */
  received: bigint;
  lpFee: bigint;
  protocolFee: bigint;
  /** the pool fee is charged on the input token ("in") or the output token ("out") */
  feeOn: "in" | "out";
  filled: boolean;
  steps: BinFill[];
  /** first and last bin that filled anything; null when nothing filled */
  startBin: number | null;
  endBin: number | null;
  /** variable fee state after the swap (for chaining our own fills) */
  vParamsAfter: any;
  nowSec: number;
}

const toSdkBin = (b: RawBin, price: BN) => ({
  amountX: bn(b.amountX),
  amountY: bn(b.amountY),
  price,
  liquiditySupply: bn(b.liquiditySupply),
  // the snapshot keeps open + processed-remaining as one total; the SDK fills processed first,
  // then open, at the same price, so the split only moves integer rounding
  openOrderAmount: bn(b.limitOrderAskSide ? b.orderAmountX : b.orderAmountY),
  processedOrderRemainingAmount: new BN(0),
  limitOrderAskSide: b.limitOrderAskSide ? 1 : 0,
});

/** Bins the swap can reach, in the order it crosses them. */
function reachableBins(pool: SimPool, swapForY: boolean): RawBin[] {
  const out: RawBin[] = [];
  for (const b of pool.bins.values()) {
    if (swapForY ? b.binId > pool.activeId : b.binId < pool.activeId) continue;
    const avail = swapForY ? b.amountY + (pool.supportLimitOrder && !b.limitOrderAskSide ? b.orderAmountY : 0n) : b.amountX + (pool.supportLimitOrder && b.limitOrderAskSide ? b.orderAmountX : 0n);
    if (avail > 0n) out.push(b);
  }
  return out.sort((a, b) => (swapForY ? b.binId - a.binId : a.binId - b.binId));
}

/**
 * Swap exactly `amountIn` (raw input token) through the pool. `swapForY` sells token X for Y.
 * `nowSec` is the block time the swap executes at: it sets how far the variable fee has decayed.
 * Never throws for lack of liquidity: `filled` is false and `unfilledIn` says how much was left.
 */
export function swapExactIn(pool: SimPool, swapForY: boolean, amountIn: bigint, nowSec: number): SwapResult {
  if (amountIn < 0n) throw new Error("amountIn must be non-negative");
  const inTok = swapForY ? pool.tokenX : pool.tokenY;
  const outTok = swapForY ? pool.tokenY : pool.tokenX;
  const feeOnInput = swapForY ? pool.feeOnInputSellX : pool.feeOnInputSellY;
  const s = pool.sParams;
  const v = { ...pool.vParams };
  DLMM.updateReference(pool.activeId, v, s, nowSec);

  const transferFeeIn = transferFee(inTok, amountIn);
  const afterTransfer = amountIn - transferFeeIn;
  let left = afterTransfer;
  let poolOut = 0n, lpFee = 0n, protocolFee = 0n;
  const steps: BinFill[] = [];
  const binStepBn = new BN(pool.binStep);
  for (const b of reachableBins(pool, swapForY)) {
    if (left === 0n) break;
    const price = getQPriceFromId(new BN(b.binId), binStepBn);
    const sdkBin: any = toSdkBin(b, price);
    if (getBinMaxAmountOut(sdkBin, swapForY, pool.supportLimitOrder).isZero()) continue;
    DLMM.updateVolatilityAccumulator(v, s, b.binId);
    const r = swapExactInQuoteAtBin(sdkBin, pool.binStep, s, v, bn(left), swapForY, pool.supportLimitOrder, feeOnInput);
    const ain = big(r.amountIn);
    if (ain === 0n) continue;
    const aout = big(r.amountOut), f = big(r.fee), pf = big(r.protocolFee);
    left -= ain;
    poolOut += aout;
    lpFee += f;
    protocolFee += pf;
    steps.push({
      binId: b.binId, amountIn: ain, amountOut: aout, lpFee: f, protocolFee: pf,
      feeRate: Number(getTotalFee(pool.binStep, s, v).toString()) / 1e9,
      volatilityAccumulator: v.volatilityAccumulator,
    });
  }
  const poolIn = afterTransfer - left;
  let consumedIn = poolIn === 0n ? 0n : poolIn + inverseTransferFee(inTok, poolIn);
  if (consumedIn > amountIn) consumedIn = amountIn;
  const transferFeeOut = transferFee(outTok, poolOut);
  return {
    swapForY, amountIn, transferFeeIn, poolIn, unfilledIn: left, consumedIn,
    poolOut, transferFeeOut, received: poolOut - transferFeeOut,
    lpFee, protocolFee, feeOn: feeOnInput ? "in" : "out",
    filled: left === 0n && amountIn > 0n,
    steps,
    startBin: steps.length ? steps[0].binId : null,
    endBin: steps.length ? steps[steps.length - 1].binId : null,
    vParamsAfter: v,
    nowSec,
  };
}

/**
 * The transfer fee on the gross amount whose net is `net` (spl-token's inverse fee, as the SDK's
 * calculateTransferFeeIncludedAmount computes it).
 */
export function inverseTransferFee(t: TokenInfo, net: bigint): bigint {
  if (!t.hasTransferFee || t.transferFeeBps <= 0 || net <= 0n) return 0n;
  const bps = BigInt(t.transferFeeBps), ONE = 10_000n;
  if (bps === ONE) return t.maxTransferFee;
  const raw = (net * ONE + (ONE - bps) - 1n) / (ONE - bps);
  const pre = raw - net >= t.maxTransferFee ? net + t.maxTransferFee : raw;
  return transferFee(t, pre);
}

/**
 * The pool after our own fill (for chaining fills inside one snapshot, e.g. a round trip). The input
 * net of the whole pool fee goes into each bin's market-making reserve and the gross output leaves
 * it (market-making reserve first, then limit orders); the active bin moves to the last bin filled
 * and the variable fee state carries over with the swap time as its last update. Approximate where
 * limit orders fill (the program credits the order, not the bin's reserve) — see README.
 */
export function applySwap(pool: SimPool, r: SwapResult): SimPool {
  if (r.steps.length === 0) return pool;
  const bins = new Map(pool.bins);
  for (const st of r.steps) {
    const b = { ...bins.get(st.binId)! };
    const fee = st.lpFee + st.protocolFee;
    const into = r.feeOn === "in" ? st.amountIn - fee : st.amountIn;
    let gone = r.feeOn === "in" ? st.amountOut : st.amountOut + fee;
    if (r.swapForY) {
      b.amountX += into;
      const mm = gone < b.amountY ? gone : b.amountY;
      b.amountY -= mm; gone -= mm;
      b.orderAmountY -= gone < b.orderAmountY ? gone : b.orderAmountY;
    } else {
      b.amountY += into;
      const mm = gone < b.amountX ? gone : b.amountX;
      b.amountX -= mm; gone -= mm;
      b.orderAmountX -= gone < b.orderAmountX ? gone : b.orderAmountX;
    }
    bins.set(st.binId, b);
  }
  const v = { ...r.vParamsAfter, lastUpdateTimestamp: new BN(Math.floor(r.nowSec)) };
  return { ...pool, bins, activeId: r.endBin!, vParams: v };
}
