/**
 * How well each TailFact type travels on crypto X, and the per-post ranking built on it.
 *
 * The engine's own score (src/tailfacts.ts) ranks facts by how unusual they are among pools. A post also
 * has to be understood in one glance by someone scrolling past: a named coin, one big number, and a claim
 * that contradicts what they would assume. `X_APPEAL` encodes that per type, by hand, and never changes a
 * fact's numbers or wording: posts are built from the fact's own values (src/xpost/compose.ts).
 * Reasons for each value: docs/X_AUTOPOST.md, "Clickbait review".
 */
import { fmtPct, type FactType, type TailFact } from "../tailfacts.js";

export interface XAppeal {
  /** 0–1: how likely a post of this type is to be clicked and shared */
  appeal: number;
  /** too subtle for a feed post: kept for the pool page, never auto-posted */
  subtle?: boolean;
  /** where the fact can come from for a feed; "pool" types need a live per-pool analysis */
  feed: "panel" | "scan" | "pool" | "off";
  why: string;
}

export const X_APPEAL: Record<FactType, XAppeal> = {
  "single-withdrawal": { appeal: 0.95, feed: "panel", why: "One wallet against a whole pool: a named coin, a small number (1) that decides the sale, and usually a big depth figure next to it." },
  "reserve-gap": { appeal: 0.92, feed: "panel", why: "Big reported number vs small executable number for a named coin; the contrast is the hook and needs no jargon." },
  "benchmark-decision": { appeal: 0.85, feed: "panel", why: "Contrarian: the usual stress test gives one answer, the exact solve another. Works best when the gap is large." },
  "value-depth-divergence": { appeal: 0.8, feed: "pool", why: "\"Reserve up, depth down\" is a strong hook, but the fact needs two snapshots of one pool; not in the panel feed." },
  "shared-lifeline": { appeal: 0.78, feed: "scan", why: "One address tied to several pools is intriguing; needs the hedge \"not a claim about who controls it\" and live-scan data." },
  "expiry-cliff": { appeal: 0.75, feed: "pool", why: "A date and a drop are concrete, but it needs \"not a forecast\" and a live per-pool analysis." },
  "hidden-dependency": { appeal: 0.72, feed: "scan", why: "\"The biggest LP is not the worst exit\" surprises LPs; needs the largest-LP curve, which live scans have and the panel does not." },
  "peer-outlier": { appeal: 0.62, feed: "panel", why: "A ratio against similar pools is clear, but the comparison set is abstract to a casual reader." },
  "concentration-paradox": { appeal: 0.5, feed: "panel", why: "Two pools and two percentages: true and interesting, but takes a second read." },
  "withdrawal-tolerance": { appeal: 0.42, feed: "panel", why: "A positive story (it takes N withdrawals), useful for balance; less clickable, and must never say \"safe\"." },
  "expensive-fix": { appeal: 0.3, subtle: true, feed: "pool", why: "Protected quote inventory and permitted bins need explaining." },
  "cheap-fix": { appeal: 0.28, subtle: true, feed: "pool", why: "Same vocabulary problem as the costly reinforcement; LP-facing, not trader-facing." },
  "fragile-threshold": { appeal: 0.25, subtle: true, feed: "pool", why: "A margin to a threshold is a sensitivity statement; it reads as noise out of context." },
  "silent-collapse": { appeal: 0.85, feed: "off", why: "Historical: off until T1 is done." },
  "invisible-improvement": { appeal: 0.5, feed: "off", why: "Historical: off until T1 is done." },
  "fleeting-depth": { appeal: 0.55, feed: "off", why: "Historical: off until T1 is done." },
  "persistent-quorum": { appeal: 0.35, feed: "off", why: "Historical: off until T1 is done." },
};

/** Types that may be auto-posted: not subtle, not historical. */
export const postable = (t: FactType) => !X_APPEAL[t].subtle && X_APPEAL[t].feed !== "off";

/**
 * Ranking for a post: appeal × punch, where punch is the engine's own surprise and magnitude (so a fact
 * stays ranked by how unusual and how large it is) plus a small bonus for a pool large enough that people
 * may know the coin. Confidence must be at least "model": reduced facts are never posted.
 */
export function xScore(f: TailFact, reserveUsd?: number | null): number {
  if (f.confidence === "reduced" || !postable(f.type)) return 0;
  const punch = 0.5 * f.score.surprise + 0.5 * f.score.magnitude;
  const known = reserveUsd && reserveUsd > 0 ? Math.min(1, Math.max(0, Math.log10(reserveUsd / 10_000) / 2)) : 0;
  return Math.round(1000 * X_APPEAL[f.type].appeal * (0.4 + 0.5 * punch + 0.1 * known)) / 10;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** floor(log2(x)), so a value has to double before it counts as new */
const log2b = (x: number | null) => (x === null || !(x > 0) ? "0" : String(Math.floor(Math.log2(x))));

/**
 * The value bucket of a fact: a post is a repeat when the same pool, type and bucket were posted before.
 * Buckets move when the story changes (Q changes, a ratio doubles), not when a number drifts by a few %.
 */
export function valueBucket(f: TailFact): string {
  const v = f.values;
  switch (f.type) {
    case "single-withdrawal": return "q1";
    case "reserve-gap": {
      const R = num(v.reserveUsd), D = num(v.depthUsd);
      return `x${log2b(R !== null && D !== null && D > 0 ? R / D : null)}`;
    }
    case "benchmark-decision": return `q${v.quorum}|lp${v.largestLpQ ?? `>${v.largestLpKMax}`}`;
    case "withdrawal-tolerance": {
      const q = num(v.quorum);
      if (v.quorum === null) return "floor";
      if (q !== null && q >= 11) return `wide${log2b(q)}`;
      return `kept${Math.floor(100 * (num(v.keptShare) ?? 0) / 10)}`;
    }
    case "peer-outlier": {
      const w = num(v.worst1Usd), m = num(v.peerMedianUsd);
      if (w === null || m === null || !(m > 0)) return "?";
      return w < m ? `low${log2b(m / Math.max(w, 1e-6))}` : `high${log2b(w / m)}`;
    }
    case "concentration-paradox": return `${v.peer}|${log2b((num(v.worst1Usd) ?? 0) / Math.max(num(v.peerWorst1Usd) ?? 1, 1e-6))}`;
    case "hidden-dependency": return `x${log2b((num(v.naive1Usd) ?? 0) / Math.max(num(v.worst1Usd) ?? 1, 1e-6))}`;
    case "shared-lifeline": return `${v.member}|${v.otherPools}`;
    case "expiry-cliff": return `t${Math.floor((num(v.atSec) ?? 0) / 86_400)}|q${v.quorumAfter}`;
    case "value-depth-divergence": return `${(num(v.dDepth) ?? 0) >= 0 ? "+" : "-"}${(num(v.dValue) ?? 0) >= 0 ? "+" : "-"}${fmtPct(Math.round(Math.abs((num(v.dDepth) ?? 0) - (num(v.dValue) ?? 0)) * 4) / 4)}`;
    default: return `m${log2b(f.magnitudeUsd === null ? null : Math.abs(f.magnitudeUsd) + 1)}`;
  }
}

/** pool + type + value bucket: the unit of deduplication */
export const dedupeKey = (f: TailFact) => `${f.pool}:${f.type}:${valueBucket(f)}`;
