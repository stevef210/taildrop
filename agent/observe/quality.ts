/**
 * Quality tier of one observer snapshot, with the collector's flag vocabulary and the G1–G7 gates of
 * docs/RESEARCH-GATES.md, adapted to the observer:
 *
 *   G1 captured            the read succeeded and depth curves exist                     else capture-error
 *   G2 schema              n/a: every observer row has full provenance (schema 2 store)
 *   G3 provenance/timing   code_commit known; read time present                          else rejected
 *   G4 frozen panel        n/a here: an observer run's cohort is fixed in runs.config_json
 *   G5 blocking flags      share-mismatch                                                 → rejected
 *                          (missing-usd-price is a property of the USD join, not of the read: USD features are
 *                           simply absent without a CoinGecko price, and the tier never depends on CoinGecko
 *                           data, so it survives the 24 h purge)
 *   G6 depth curves        every R_k finite, ≥ 0, non-increasing in k (rel. tol. 1e-5)    else rejected
 *   G7 approximations      attribution-below-99pct, traversal-violation, transfer-fee-cap-binds,
 *                          slot-spread-over-150, uncommitted code (-dirty)               → sensitivity-only
 *   all pass                                                                               research-valid
 *
 * transfer-fee-cap-binds is checked at the largest sale the curves consider (R_0 at eps 0.10), in sold units,
 * since the observer's tier must not depend on CoinGecko's USD price.
 */
import { buildMarket } from "../../src/model/build.js";
import { dualCurve } from "../../src/engine/quorum.js";
import { transferFeeCapBinds } from "../../src/analysis.js";
import { MAJOR_MINTS } from "../../src/data/coingecko.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { longTailSide } from "./features/types.js";
import { EPS_GRID } from "./features/common.js";

export type QualityTier = "research-valid" | "sensitivity-only" | "rejected" | "capture-error";
export const GATES_VERSION = "RESEARCH-GATES G1-G7, observer adaptation v1";
const SLOT_SPREAD_MAX = 150;
const ATTRIBUTION_MIN = 0.99;
const REL_TOL = 1e-5;

export interface SnapshotQuality { tier: QualityTier; flags: string[]; reasons: string[]; gates: string }

export function snapshotQuality(snap: PoolSnapshot | null, codeCommit: string, error?: string): SnapshotQuality {
  const q = (tier: QualityTier, flags: string[], reasons: string[]): SnapshotQuality => ({ tier, flags, reasons, gates: GATES_VERSION });
  if (!snap) return q("capture-error", ["capture-error"], [error ? `capture error: ${error.slice(0, 120)}` : "no snapshot"]);
  const b = buildMarket(snap, { side: longTailSide(snap, MAJOR_MINTS), partition: "address", unknown: "fixed", nowSec: Date.parse(snap.fetchedAt) / 1000 });
  if (!b.market.prices.length) return q("capture-error", ["capture-error"], ["no sale-side bins: no depth curve"]);
  const cov = b.coverage;
  const flags: string[] = [];
  if (cov.shareReconciliation.mismatchedBins > 0) flags.push("share-mismatch");
  if (cov.attributedFraction < ATTRIBUTION_MIN) flags.push("attribution-below-99pct");
  if (cov.traversalViolations > 0) flags.push("traversal-violation");
  if (cov.slotSpread > SLOT_SPREAD_MAX) flags.push("slot-spread-over-150");
  const curves = EPS_GRID.map((eps) => dualCurve(b.market, b.spotPrice * (1 - eps)).worstDepth);
  const largest = curves.at(-1)![0];
  if (largest > 0 && transferFeeCapBinds(snap, b, largest)) flags.push("transfer-fee-cap-binds");

  const rejected: string[] = [];
  if (!codeCommit || codeCommit.startsWith("unknown")) rejected.push("G3: code commit unknown");
  if (!Number.isFinite(Date.parse(snap.fetchedAt))) rejected.push("G3: no read time");
  if (flags.includes("share-mismatch")) rejected.push("G5: share-mismatch");
  curves.forEach((R, i) => {
    for (let k = 0; k < R.length; k++) {
      if (!Number.isFinite(R[k]) || R[k] < 0) { rejected.push(`G6: R_${k} not finite or negative at eps ${EPS_GRID[i]}`); break; }
      if (k > 0 && R[k] > R[k - 1] * (1 + REL_TOL) + 1e-12) { rejected.push(`G6: R_${k} > R_${k - 1} at eps ${EPS_GRID[i]}`); break; }
    }
  });
  if (rejected.length) return q("rejected", flags, rejected);
  const approx = flags.filter((f) => f !== "share-mismatch").map((f) => `G7: ${f}`);
  if (codeCommit.endsWith("-dirty")) approx.push("G7: uncommitted code changes");
  return approx.length ? q("sensitivity-only", flags, approx) : q("research-valid", flags, []);
}
