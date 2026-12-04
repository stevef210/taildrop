/**
 * Price-aware one-shot baselines for the method studies: rank the controllers ONCE by a score and
 * remove them in that order (never re-ranking), recording the depth after each removal.
 *
 *   (b) in-band capacity: executable token capacity a controller holds in bins priced at or above τ
 *   (c) solo impact:      the depth a controller's withdrawal alone removes
 *
 * LOCAL COPY, pending dedupe: the same functions (same names, same semantics) are on branch
 * claude/audit-claims-b52418 in src/engine/quorum.ts (commit 091ea96, "price-aware one-shot
 * baselines"). Once that is on main, delete this file and import from ../../src/engine/quorum.js;
 * tests/ranked-baselines.test.ts pins the behaviour both must share.
 */
import { atOrAboveTau, depth, totalCapacity, type Market } from "../../src/engine/quorum.js";

/** Remove controllers in one fixed order (highest score first, ties by index) and record the depth after each removal. */
export function rankedRemovalCurve(m: Market, tau: number, score: ArrayLike<number>, maxK = m.controllers.length): Float64Array {
  const order = m.controllers.map((_, i) => i).sort((a, b) => score[b] - score[a] || a - b);
  const out = new Float64Array(Math.min(maxK, m.controllers.length) + 1);
  const cap = totalCapacity(m);
  out[0] = depth(cap, m.prices, tau);
  for (let k = 1; k < out.length; k++) {
    const a = m.controllers[order[k - 1]].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out[k] = depth(cap, m.prices, tau);
  }
  return out;
}

/** (b) executable token capacity in bins priced at or above τ */
export function inBandCapacityScores(m: Market, tau: number): Float64Array {
  return Float64Array.from(m.controllers, (c) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) if (atOrAboveTau(m.prices[c.alloc.bins[t]], tau)) s += c.alloc.caps[t];
    return s;
  });
}

/** (c) the depth each controller's solo withdrawal removes */
export function soloImpactScores(m: Market, tau: number): Float64Array {
  const T = totalCapacity(m), R0 = depth(T, m.prices, tau), tmp = new Float64Array(T.length);
  return Float64Array.from(m.controllers, (c) => {
    tmp.set(T);
    for (let t = 0; t < c.alloc.bins.length; t++) tmp[c.alloc.bins[t]] = Math.max(0, tmp[c.alloc.bins[t]] - c.alloc.caps[t]);
    return R0 - depth(tmp, m.prices, tau);
  });
}

export const inBandCapacityCurve = (m: Market, tau: number, maxK?: number) => rankedRemovalCurve(m, tau, inBandCapacityScores(m, tau), maxK);
export const soloImpactCurve = (m: Market, tau: number, maxK?: number) => rankedRemovalCurve(m, tau, soloImpactScores(m, tau), maxK);
