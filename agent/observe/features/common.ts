/** Shared derivations for feature modules (memoized per pool and cycle through ctx.memo). */
import { buildMarket, type BuiltMarket } from "../../../src/model/build.js";
import { MAJOR_MINTS, type PoolSummary } from "../../../src/data/coingecko.js";
import { dualCurve } from "../../../src/engine/quorum.js";
import type { PoolSnapshot } from "../../../src/data/meteora.js";
import { longTailSide, type FeatureCtx } from "./types.js";

export const KMAX = 10;
export const EPS_GRID = [0.02, 0.05, 0.1];
export const USD_GRID = [500, 2_000, 10_000];

/** The fee reference time is the read time, never the wall clock, so a backfill computes what the live run would have. */
export const snapSec = (s: PoolSnapshot) => Date.parse(s.fetchedAt) / 1000;

export function builtOf(ctx: FeatureCtx, which: "snapshot" | "prevSnapshot" = "snapshot"): BuiltMarket | undefined {
  const snap = ctx[which];
  if (!snap) return undefined;
  return ctx.memo(`built:${which}`, () => buildMarket(snap, { side: longTailSide(snap, MAJOR_MINTS), partition: "address", unknown: "fixed", nowSec: snapSec(snap) }));
}

/** Worst-case depth curve R_0…R_n (sold units) at τ = spot·(1−ε), the collector's rule. */
export function curveOf(ctx: FeatureCtx, eps: number): Float64Array | undefined {
  const b = builtOf(ctx);
  if (!b) return undefined;
  return ctx.memo(`curve:${eps}`, () => (b.market.prices.length ? dualCurve(b.market, b.spotPrice * (1 - eps)).worstDepth : new Float64Array([0])));
}

/** USD per sold unit: pool spot × CoinGecko's USD price of the quote token (collector rule). */
export function soldUsdOf(b: BuiltMarket, g: PoolSummary | null): number | null {
  if (!g) return null;
  const quoteUsd = b.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : b.quoteToken.mint === g.baseToken ? g.baseTokenPriceUsd : null;
  const v = quoteUsd === null ? null : b.spotPrice * quoteUsd;
  return v !== null && Number.isFinite(v) && v > 0 ? v : null;
}

/** Round for storage; keeps 8 significant digits. */
export const r8 = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(8)) : x);
