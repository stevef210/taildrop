/**
 * Cost realism: a fixed per-trade cost assumption, as backtesters commonly use (for example 50 bps of
 * slippage plus a 25 bps fee per side, whatever the trade size), against TailDrop's modelled average
 * discount for the same sale on the pool's real bins: with every LP present, and after the worst k
 * withdrawals. Pure; shown on the Exit Monitor (tests/cost-realism.test.ts).
 */
export const FIXED_SLIPPAGE_BPS = 50;
export const FIXED_FEE_BPS = 25;

export interface CostRealism {
  /** the fixed assumption on the same basis as the modelled discount (all-in: slippage + fee; impact: slippage only), a fraction */
  fixed: number;
  basis: "all-in" | "impact";
  now: Leg; afterK: Leg;
  k: number;
  sizeUsd: number;
}
export interface Leg {
  /** modelled average discount (fraction); null = not computed */
  discount: number | null;
  /** the sale does not fill at all (only after withdrawals) */
  noFill: boolean;
  /** modelled discount / fixed assumption; null when not comparable */
  ratio: number | null;
  /** USD the fixed assumption misses: (modelled − fixed) × size; negative = the fixed assumption is too pessimistic */
  gapUsd: number | null;
  verdict: "understates" | "overstates" | "close" | "no-fill" | "unknown";
}

function leg(discount: number | null, noFill: boolean, fixed: number, sizeUsd: number): Leg {
  if (noFill) return { discount: null, noFill: true, ratio: null, gapUsd: null, verdict: "no-fill" };
  if (discount === null || !Number.isFinite(discount)) return { discount: null, noFill: false, ratio: null, gapUsd: null, verdict: "unknown" };
  const ratio = fixed > 0 ? discount / fixed : null;
  const gapUsd = (discount - fixed) * sizeUsd;
  // within ±25 % of the assumption (or 5 bps) counts as close
  const close = Math.abs(discount - fixed) <= Math.max(0.0005, 0.25 * fixed);
  return { discount, noFill: false, ratio, gapUsd, verdict: close ? "close" : discount > fixed ? "understates" : "overstates" };
}

export function costRealism(x: { discountNow: number | null; discountK: number | null; fillsK: boolean | null; basis: "all-in" | "impact" }, k: number, sizeUsd: number, fixedBps = { slippage: FIXED_SLIPPAGE_BPS, fee: FIXED_FEE_BPS }): CostRealism {
  const fixed = (fixedBps.slippage + (x.basis === "all-in" ? fixedBps.fee : 0)) / 10_000;
  return {
    fixed, basis: x.basis, k, sizeUsd,
    now: leg(x.discountNow, false, fixed, sizeUsd),
    afterK: k === 0 ? leg(x.discountNow, false, fixed, sizeUsd) : leg(x.discountK, x.fillsK === false, fixed, sizeUsd),
  };
}

/** One sentence for a leg, e.g. "3.1× the fixed 0.75 % (about $47 more on $2,000)". */
export function legText(l: Leg, fixed: number, sizeUsd: number): string {
  const f = `${+(fixed * 100).toFixed(2)} %`;
  if (l.verdict === "no-fill") return "the sale does not fill at all: no fixed percentage describes that";
  if (l.verdict === "unknown" || l.discount === null) return "not computed for this read";
  const d = `${+(l.discount * 100).toFixed(2)} %`;
  const gap = Math.abs(l.gapUsd ?? 0);
  const g = gap >= 1 ? `$${Math.round(gap).toLocaleString("en-US")}` : "under $1";
  if (l.verdict === "close") return `${d}, close to the fixed ${f}`;
  if (l.verdict === "understates") return `${d}: ${l.ratio !== null ? `${l.ratio.toFixed(l.ratio < 10 ? 1 : 0)}×` : "above"} the fixed ${f} (${g} more on $${sizeUsd.toLocaleString("en-US")})`;
  return `${d}: below the fixed ${f} (it would overcharge by ${g})`;
}
