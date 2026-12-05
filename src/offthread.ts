/**
 * The CPU-heavy steps of the Architect, What changed and certificate routes, as plain functions of a
 * snapshot. The server runs them on its worker thread (src/token-worker.ts) so its event loop keeps
 * answering health checks: on the 0.1-CPU host one Architect run took 18 s, long enough for the
 * host to fail its 5 s health check and restart the instance. With ANALYZE_IN_WORKER=0, or if the
 * worker is unavailable, the server calls them on its own thread.
 */
import type { PoolSnapshot } from "./data/meteora.js";
import { buildMarket, type Side } from "./model/build.js";
import { thresholdFor, type Analysis } from "./analysis.js";
import { designReinforcement, type DesignOptions } from "./architect.js";
import { attributeChange, type AttributionParams } from "./attribution.js";
import { exitCertificate, type CertContext } from "./certificate.js";
import { exitAnatomy, type AnatomyOptions } from "./anatomy.js";

export interface ArchitectParams {
  side: Side;
  nowSec: number;
  eps: number;
  refPrice?: number;
  epsBasis?: "all-in" | "impact";
  size: number;
  kMax: number;
  opts: DesignOptions;
}

/** Build the market, its threshold and the Architect's design for one sale. */
export function architectFor(snap: PoolSnapshot, p: ArchitectParams) {
  const built = buildMarket(snap, { side: p.side, partition: "address", unknown: "fixed", nowSec: p.nowSec });
  const tau = thresholdFor(built, { eps: p.eps, refPrice: p.refPrice, epsBasis: p.epsBasis });
  const t0 = Date.now();
  const res = designReinforcement(built, tau, p.size, p.kMax, 1, p.opts);
  return { tau, spotPrice: built.spotPrice, sideQuoteTotal: built.coverage.quoteTotal, ms: Date.now() - t0, res };
}

export function changeFor(a: PoolSnapshot, b: PoolSnapshot, p: AttributionParams) {
  const t0 = Date.now();
  const attribution = attributeChange(a, b, p);
  return { attribution, ms: Date.now() - t0 };
}

export function certificateFor(snap: PoolSnapshot, a: Analysis, ctx: CertContext) {
  return exitCertificate(snap, a, ctx);
}

export interface AnatomyParams {
  side: Side;
  nowSec: number;
  eps: number;
  refPrice?: number;
  epsBasis?: "all-in" | "impact";
  size: number;
  sizeUsd: number | null;
  soldUsd: number | null;
  quoteUsd: number | null;
  soldSymbol: string;
  quoteSymbol: string;
  opts: AnatomyOptions;
}

/** Exit Anatomy (src/anatomy.ts) on the same market and threshold as the certificate and the Architect. */
export function anatomyFor(snap: PoolSnapshot, p: AnatomyParams) {
  const built = buildMarket(snap, { side: p.side, partition: "address", unknown: "fixed", nowSec: p.nowSec });
  const tau = thresholdFor(built, { eps: p.eps, refPrice: p.refPrice, epsBasis: p.epsBasis });
  const m = built.market;
  // when each wallet last touched one of its positions (unix seconds), for the wallets that carry it
  const lastTouched: Record<string, number> = {};
  for (const c of built.controllers) if (c.lastUpdatedAt !== null) lastTouched[c.id] = c.lastUpdatedAt;
  const a = exitAnatomy({
    market: { prices: m.prices, fixed: m.fixed, controllers: m.controllers.map((c) => ({ id: c.id, bins: c.alloc.bins, caps: c.alloc.caps })) },
    q: p.size, tau, refPrice: p.refPrice ?? built.spotPrice, soldUsd: p.soldUsd, quoteUsd: p.quoteUsd,
    soldSymbol: p.soldSymbol, quoteSymbol: p.quoteSymbol, sizeUsd: p.sizeUsd, eps: p.eps,
  }, p.opts);
  return { ...a, lastTouched };
}
