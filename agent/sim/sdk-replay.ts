/**
 * The Meteora SDK's own `swapQuote`, run offline on a SimPool.
 *
 * A decoded snapshot has no live SDK instance and no BinArray accounts, so this rebuilds what
 * `DLMM.prototype.swapQuote` reads: the LbPair (fee parameters, active bin, bin-array bitmap),
 * the two mints (Token-2022 transfer-fee extension included), the clock epoch, and one BinArray
 * account per 70-bin window holding the snapshot's bins. Bin prices come from the SDK's
 * getQPriceFromId (on chain they are stored in each bin; the live comparison checks they agree).
 *
 * Used for the "quoted" price level and for validation. When the snapshot is live (it carries the
 * SDK instance and its real BinArray accounts), `liveSdkQuote` quotes those instead.
 */
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { getQPriceFromId } from "@meteora-ag/dlmm";
import { ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, TransferFeeConfigLayout, TRANSFER_FEE_CONFIG_SIZE } from "@solana/spl-token";
import { DLMM } from "../../src/data/dlmm.js";
import type { SimPool, TokenInfo } from "./pool.js";

const BINS_PER_ARRAY = 70;
const BITMAP_HALF = 512; // internal bitmap covers bin-array indices [-512, 511]

export interface SdkQuote {
  /** SDK `consumedInAmount` (input token raw, transfer fee included) */
  consumedIn: bigint;
  /** SDK `outAmount` (output token raw, net of the output transfer fee) */
  outAmount: bigint;
  fee: bigint;
  protocolFee: bigint;
  /** SDK threw "insufficient liquidity" (nothing could fill); outAmount 0 */
  noFill: boolean;
}

/** A Mint-like object for spl-token's getTransferFeeConfig, carrying only the transfer-fee extension. */
function fakeMint(t: TokenInfo): any {
  let tlvData = Buffer.alloc(0);
  if (t.hasTransferFee) {
    const fee = { epoch: 0n, maximumFee: t.maxTransferFee, transferFeeBasisPoints: t.transferFeeBps };
    const body = Buffer.alloc(TRANSFER_FEE_CONFIG_SIZE);
    TransferFeeConfigLayout.encode({
      transferFeeConfigAuthority: PublicKey.default, withdrawWithheldAuthority: PublicKey.default,
      withheldAmount: 0n, olderTransferFee: fee, newerTransferFee: fee,
    }, body);
    const head = Buffer.alloc(4);
    head.writeUInt16LE(ExtensionType.TransferFeeConfig, 0);
    head.writeUInt16LE(TRANSFER_FEE_CONFIG_SIZE, 2);
    tlvData = Buffer.concat([head, body]);
  }
  return { address: new PublicKey(t.mint), decimals: t.decimals, tlvData, isInitialized: true, supply: 0n, mintAuthority: null, freezeAuthority: null };
}

const floorDiv = (a: number, b: number) => Math.floor(a / b);

/** Rebuild the SDK instance and BinArray accounts for a SimPool. Throws if a bin lies outside the internal bitmap. */
export function replayInstance(pool: SimPool): { inst: any; binArrays: any[] } {
  const byIndex = new Map<number, any[]>();
  const binStepBn = new BN(pool.binStep);
  for (const b of pool.bins.values()) {
    const idx = floorDiv(b.binId, BINS_PER_ARRAY);
    if (idx < -BITMAP_HALF || idx >= BITMAP_HALF) throw new Error(`bin ${b.binId} needs the bitmap extension, not replayed`);
    if (!byIndex.has(idx)) {
      const lower = idx * BINS_PER_ARRAY;
      byIndex.set(idx, Array.from({ length: BINS_PER_ARRAY }, (_, i) => ({
        amountX: new BN(0), amountY: new BN(0), price: getQPriceFromId(new BN(lower + i), binStepBn), liquiditySupply: new BN(0),
        openOrderAmount: new BN(0), processedOrderRemainingAmount: new BN(0), limitOrderAskSide: 0,
      })));
    }
    const slot = byIndex.get(idx)![b.binId - idx * BINS_PER_ARRAY];
    slot.amountX = new BN(b.amountX.toString());
    slot.amountY = new BN(b.amountY.toString());
    slot.liquiditySupply = new BN(b.liquiditySupply.toString());
    slot.limitOrderAskSide = b.limitOrderAskSide ? 1 : 0;
    slot.openOrderAmount = new BN((b.limitOrderAskSide ? b.orderAmountX : b.orderAmountY).toString());
  }
  const words = Array.from({ length: 16 }, () => 0n);
  const binArrays = [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([idx, bins]) => {
    const bit = idx + BITMAP_HALF;
    words[bit >> 6] |= 1n << BigInt(bit & 63);
    // a deterministic placeholder key per bin array (swapQuote only uses it as a map key)
    const key = new PublicKey(Buffer.from(new BN(idx + 1_000_000).toArrayLike(Buffer, "le", 32)));
    return { publicKey: key, account: { index: new BN(idx), version: 1, lbPair: new PublicKey(pool.pool), bins } };
  });
  const lbPair = {
    parameters: pool.sParams,
    vParameters: pool.vParams,
    activeId: pool.activeId,
    binStep: pool.binStep,
    binArrayBitmap: words.map((w) => new BN(w.toString())),
    // isSupportLimitOrder reads rewardInfos only for functionType 0: reproduce the snapshot's answer
    rewardInfos: pool.supportLimitOrder ? [] : [{ mint: new PublicKey(pool.pool) }],
  };
  const tok = (t: TokenInfo) => ({ publicKey: new PublicKey(t.mint), owner: t.isToken2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID, mint: fakeMint(t) });
  const inst = Object.create((DLMM as any).prototype);
  Object.assign(inst, { pubkey: new PublicKey(pool.pool), lbPair, tokenX: tok(pool.tokenX), tokenY: tok(pool.tokenY), clock: { epoch: new BN(0) }, binArrayBitmapExtension: null });
  return { inst, binArrays };
}

/** The SDK reads Date.now() inside swapQuote for the fee decay: pin it for that synchronous call. */
function atTime<T>(nowSec: number, fn: () => T): T {
  const real = Date.now;
  Date.now = () => nowSec * 1000;
  try { return fn(); } finally { Date.now = real; }
}

function quoteWith(inst: any, binArrays: any[], swapForY: boolean, amountIn: bigint, nowSec: number): SdkQuote {
  try {
    const q = atTime(nowSec, () => inst.swapQuote(new BN(amountIn.toString()), swapForY, new BN(10_000), binArrays, true));
    return { consumedIn: BigInt(q.consumedInAmount.toString()), outAmount: BigInt(q.outAmount.toString()), fee: BigInt(q.fee.toString()), protocolFee: BigInt(q.protocolFee.toString()), noFill: false };
  } catch (e) {
    if ((e as any)?.name === "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY" || /insufficient liquidity/i.test((e as Error).message ?? "")) {
      return { consumedIn: 0n, outAmount: 0n, fee: 0n, protocolFee: 0n, noFill: true };
    }
    throw e;
  }
}

/** SDK swapQuote (partial fill allowed) on a SimPool rebuilt offline. */
export function replaySdkQuote(pool: SimPool, swapForY: boolean, amountIn: bigint, nowSec: number): SdkQuote {
  const { inst, binArrays } = replayInstance(pool);
  return quoteWith(inst, binArrays, swapForY, amountIn, nowSec);
}

/** SDK swapQuote on a live snapshot's own SDK instance and BinArray accounts. */
export function liveSdkQuote(dlmm: any, binArrays: any[], swapForY: boolean, amountIn: bigint, nowSec: number): SdkQuote {
  return quoteWith(dlmm, binArrays, swapForY, amountIn, nowSec);
}
