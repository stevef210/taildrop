/**
 * TailDrop Architect for one pool: the least protected (locked) liquidity to add, and where,
 * so that a sale survives any k = 1…kMax controller withdrawals. See src/engine/architect.ts
 * for the linear program and docs/METHOD.md §4c for the derivation.
 */
import type { BuiltMarket } from "./model/build.js";
import { reinforce, type CandidateBin } from "./engine/architect.js";

/** Meteora DLMM positions span at most this many bins (wider ranges need several positions). */
export const POSITION_MAX_BINS = 70;

/**
 * Candidate bins for added liquidity: from the active bin outward while the net price stays at or
 * above `floor` × τ. The default, 1, keeps every added unit inside the tolerance band, so it is sold
 * at an acceptable price. Below τ, capacity is cheaper per unit and still counts toward the average
 * (surplus from better bins pays for it), so a lower floor lowers the cost, and with no floor the
 * program would prefer near-worthless bins far below spot; the floor makes that choice explicit.
 */
export function candidateBins(built: BuiltMarket, tau: number, floor = 1, maxBins = 2000): CandidateBin[] {
  const grid = built.grid(maxBins);
  const out: CandidateBin[] = [];
  for (const g of grid) {
    if (g.netPrice < tau * floor * (1 - 1e-12)) break;
    out.push({ binId: g.binId, netPrice: g.netPrice, quotePerCapacity: g.quotePerCapacity, marketIndex: g.marketIndex });
  }
  return out;
}

export function designReinforcement(built: BuiltMarket, tau: number, size: number, kMax = 5, floor = 1) {
  const cands = candidateBins(built, tau, floor);
  const binIds = built.bins.map((b) => b.binId);
  const n = built.market.controllers.length;
  const spot = built.spotPrice;
  const frontier = [];
  for (let k = 1; k <= Math.min(kMax, Math.max(1, n)); k++) {
    const t0 = performance.now();
    const r = reinforce(built.market, binIds, cands, tau, size, k);
    const ids = r.allocation.map((a) => a.binId);
    const span = ids.length ? Math.max(...ids) - Math.min(...ids) + 1 : 0;
    frontier.push({
      k,
      status: r.status,
      before: r.before,
      after: r.after,
      quorumBefore: r.quorumBefore,
      quorumAfter: r.quorumAfter,
      quote: r.status === "already-met" ? 0 : Number.isFinite(r.quote) ? r.quote : null,
      verified: r.verified,
      allocation: r.allocation.map((a) => ({ ...a, belowSpot: 1 - a.netPrice / spot })),
      binSpan: span,
      positionsNeeded: span ? Math.ceil(span / POSITION_MAX_BINS) : 0,
      singleBin: r.singleBin,
      uniformInBand: r.uniformInBand,
      perBin: r.perBin.slice(0, 60).map((x) => ({ ...x, belowSpot: 1 - x.netPrice / spot })),
      constraints: r.constraints,
      pivots: r.pivots,
      ms: Math.round(performance.now() - t0),
    });
  }
  return {
    candidates: cands.length,
    floor,
    bandBelowSpot: cands.length ? 1 - cands[cands.length - 1].netPrice / spot : null,
    controllers: n,
    frontier,
    assumptions: [
      "Added liquidity is protected: it cannot be withdrawn in the scenario (for example a Meteora position with a lock release point after the sale).",
      "Static snapshot: prices, fees and existing positions are held at their current values; no re-entry or arbitrage during the sale.",
      "Added liquidity is placed only in bins whose net price is within the tolerance, so every added unit is sold at an acceptable price.",
      "Quote inventory per bin is what one unit of sale capacity needs at that bin's price and fee mode; a deposit into the active bin may also need the sold token in the bin's current ratio.",
      "Withdrawals are by the existing controllers; the new liquidity's owner is not counted as a controller.",
    ],
  };
}
