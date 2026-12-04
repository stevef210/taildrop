/**
 * The market scan's rows in one shape, whether they come from a live scan (/api/compare) or the
 * collector panel (/api/panel-latest), and what the page derives from them: the largest-LP stress
 * test's two kinds of disagreement, and the findings strip. Pure functions, no DOM.
 */
import type { CompareRow, PanelPool } from "./api.js";

export interface ScanRow {
  pool: string;
  base: string;
  quote: string;
  /** CoinGecko reserve: both tokens, at every price */
  reserveUsd: number | null;
  /** executable depth now (sold token, at the CoinGecko price) */
  depthUsd: number | null;
  /** exact minimum depth over every single LP wallet's withdrawal */
  worst1Usd: number | null;
  /** Exit Quorum; null = no set of withdrawals breaks the sale; undefined = not computed */
  q: number | null | undefined;
  bounds?: { low: number | null; high: number | null } | null;
  /** largest-LP stress test's quorum; null = no break within lpKMax; undefined = not recorded */
  lpQ?: number | null;
  lpKMax?: number;
  /** depth after removing the LP with the most sell-side liquidity (live scan only) */
  naive1Usd?: number | null;
  controllers?: number;
  topShare?: number | null;
  hhi?: number;
  volume24hUsd?: number | null;
  attributedFraction?: number;
  reconciled?: boolean;
  /** how long the live scan's request for this pool took, in the browser */
  ms?: number;
  error?: string;
}

const splitName = (name: string | null | undefined) => {
  const [b, q] = (name ?? "").split("/").map((s) => s.trim());
  return { base: b || "?", quote: q || "?" };
};

export function fromCompare(r: CompareRow, fallbackName?: string): ScanRow {
  const n = splitName(fallbackName);
  return {
    pool: r.pool, base: r.sold ?? n.base, quote: r.quote ?? n.quote,
    reserveUsd: r.reserveUsd ?? null, depthUsd: r.baselineDepthUsd ?? null, worst1Usd: r.worst1DepthUsd ?? null,
    q: r.error ? undefined : r.quorum, bounds: r.bounds,
    lpQ: r.largestLpQuorum, lpKMax: r.largestLpKMax, naive1Usd: r.naive1DepthUsd,
    controllers: r.controllers, topShare: r.topShare, hhi: r.hhi, volume24hUsd: r.volume24hUsd,
    attributedFraction: r.attributedFraction, reconciled: r.reconciled, error: r.error,
  };
}

export function fromPanel(p: PanelPool): ScanRow {
  const n = splitName(p.name);
  return {
    pool: p.pool, base: n.base, quote: n.quote,
    reserveUsd: p.reserveUsd, depthUsd: p.depthUsd ?? null, worst1Usd: p.worst1Usd ?? null,
    q: p.error ? undefined : p.q, lpQ: p.largestLpQ, lpKMax: p.kMax,
    controllers: p.controllers, hhi: p.hhi, error: p.error,
  };
}

/** retained fraction of executable depth after the worst single withdrawal, in [0, 1] */
export function retained(r: ScanRow): number | null {
  if (r.error || r.depthUsd == null || r.worst1Usd == null || !(r.depthUsd > 0)) return null;
  return Math.max(0, Math.min(1, r.worst1Usd / r.depthUsd));
}

/**
 * How the largest-LP stress test disagrees with the exact worst case for this sale:
 * - "decision": it says the sale survives Q withdrawals, while the exact model finds Q that break it;
 * - "numerical": same answer about the sale, but it overstates the depth left after one exit;
 * - "agree": neither; undefined: not enough data (the collector panel has no stress-test depth).
 */
export type Disagreement = "decision" | "numerical" | "agree";

/**
 * The stress test says the sale survives withdrawals that, in the exact worst case, break it: its
 * quorum is larger than Q. "No break within lpKMax" (lpQ = null) only says so when Q ≤ lpKMax;
 * when Q is beyond the stress test's horizon both answers hold as far as it looked.
 */
function stressOverstates(r: ScanRow): boolean {
  if (typeof r.q !== "number" || r.q < 1 || r.lpQ === undefined) return false;
  if (r.lpQ === null) return r.lpKMax !== undefined && r.q <= r.lpKMax;
  return r.lpQ > r.q;
}

export function disagreement(r: ScanRow): Disagreement | undefined {
  if (r.error || r.q === undefined) return undefined;
  const decisionKnown = r.lpQ !== undefined;
  if (decisionKnown && stressOverstates(r)) return "decision";
  const numericalKnown = r.naive1Usd != null && r.worst1Usd != null;
  if (numericalKnown && (r.naive1Usd as number) > (r.worst1Usd as number) * 1.0001) return "numerical";
  return decisionKnown || numericalKnown ? "agree" : undefined;
}

/** How many withdrawals the stress test claims the sale survives, as text ("2", "more than 24"). */
export function lpSurvives(r: ScanRow): string {
  if (r.lpQ === undefined) return "—";
  if (r.lpQ === null) return `more than ${Math.max(0, (r.lpKMax ?? 0))}`;
  return String(Math.max(0, r.lpQ - 1));
}

export interface DisagreementCounts { decision: number; numerical: number; decisionOf: number; numericalOf: number }
export function countDisagreements(rows: ScanRow[]): DisagreementCounts {
  let decision = 0, numerical = 0, decisionOf = 0, numericalOf = 0;
  for (const r of rows) {
    if (r.error || r.q === undefined) continue;
    const d = disagreement(r);
    // a wrong answer needs a sale that some withdrawals break (finite Q >= 1)
    if (r.lpQ !== undefined && typeof r.q === "number" && r.q >= 1) decisionOf++;
    if (r.naive1Usd != null && r.worst1Usd != null) numericalOf++;
    if (d === "decision") decision++;
    // a decision disagreement also overstates depth; count each row once, under its stronger kind
    else if (d === "numerical") numerical++;
  }
  return { decision, numerical, decisionOf, numericalOf };
}

/* ---------------- ranking ---------------- */

/** Exit Quorum bands. The distribution bar uses 0 · 1 · 2–3 · 4–9 · 10+; the grouped table splits 2 and 3. */
export type Band = "0" | "1" | "2" | "3" | "4-9" | "10+";
export type Segment = "0" | "1" | "2-3" | "4-9" | "10+";
export const SEGMENTS: Segment[] = ["0", "1", "2-3", "4-9", "10+"];
export const TABLE_BANDS: Band[] = ["1", "2", "3", "4-9", "10+"];

/** undefined: not computed; Q = ∞ (no set of withdrawals breaks the sale) is in 10+ */
export function bandOf(q: number | null | undefined): Band | undefined {
  if (q === undefined) return undefined;
  if (q === null || q >= 10) return "10+";
  if (q >= 4) return "4-9";
  return String(q) as Band;
}
export const segmentOf = (q: number | null | undefined): Segment | undefined => {
  const b = bandOf(q);
  return b === "2" || b === "3" ? "2-3" : b;
};

const computed = (r: ScanRow) => !r.error && r.q !== undefined;
const qKey = (q: number | null | undefined) => (q === null ? Infinity : (q as number));
/** the last tie-break everywhere, so an order never depends on the input order */
const byPool = (a: ScanRow, b: ScanRow) => (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0);

export function distribution(rows: ScanRow[]): { counts: Record<Segment, number>; computed: number; notComputed: number } {
  const counts = { "0": 0, "1": 0, "2-3": 0, "4-9": 0, "10+": 0 } as Record<Segment, number>;
  let n = 0;
  for (const r of rows) {
    if (!computed(r)) continue;
    counts[segmentOf(r.q)!]++;
    n++;
  }
  return { counts, computed: n, notComputed: rows.length - n };
}

/** how many more withdrawals the stress test claims the sale survives than the exact worst case allows */
export function stressGap(r: ScanRow): number {
  if (typeof r.q !== "number") return 0;
  return (r.lpQ === null ? (r.lpKMax ?? 0) + 1 : (r.lpQ ?? r.q)) - r.q;
}

export type RankView = "exposed" | "stress" | "gap";
/**
 * - exposed: pools that can take the sale now (Q ≥ 1 or ∞), fewest withdrawals first; within the
 *   same Q the deepest pool first, so the top rows are the most sellable depth that the fewest
 *   wallets control;
 * - stress: the stress test's wrong answers, the largest gap in withdrawals first;
 * - gap: sellable now as a share of the CoinGecko reserve, smallest first (Q ≥ 1 or ∞).
 * Ties: depth now descending, then pool address.
 */
export function rankRows(rows: ScanRow[], view: RankView): ScanRow[] {
  const depth = (a: ScanRow, b: ScanRow) => (b.depthUsd ?? 0) - (a.depthUsd ?? 0);
  const can = rows.filter((r) => computed(r) && r.q !== 0);
  if (view === "stress") return rows.filter((r) => computed(r) && disagreement(r) === "decision").sort((a, b) => stressGap(b) - stressGap(a) || depth(a, b) || byPool(a, b));
  if (view === "gap") {
    const share = (r: ScanRow) => r.depthUsd! / r.reserveUsd!;
    return can.filter((r) => (r.reserveUsd ?? 0) > 0 && r.depthUsd != null).sort((a, b) => share(a) - share(b) || depth(a, b) || byPool(a, b));
  }
  return can.sort((a, b) => qKey(a.q) - qKey(b.q) || depth(a, b) || byPool(a, b));
}

/**
 * One distribution segment: Q = 0 by reserve (the largest pools that can't take the sale first),
 * 10+ by the most withdrawals first (the safest exits), the others by Q, then depth now.
 */
export function segmentRows(rows: ScanRow[], seg: Segment): ScanRow[] {
  const xs = rows.filter((r) => computed(r) && segmentOf(r.q) === seg);
  if (seg === "0") return xs.sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0) || byPool(a, b));
  const dir = seg === "10+" ? -1 : 1;
  return xs.sort((a, b) => dir * (qKey(a.q) - qKey(b.q)) || (b.depthUsd ?? 0) - (a.depthUsd ?? 0) || byPool(a, b));
}

/** the "exposed" order split into table bands (empty bands left out), each row with its rank in the whole order */
export function bandSections(ranked: ScanRow[]): Array<{ band: Band; rows: Array<{ r: ScanRow; rank: number }> }> {
  const out = new Map<Band, Array<{ r: ScanRow; rank: number }>>();
  ranked.forEach((r, i) => {
    const b = bandOf(r.q);
    if (!b || b === "0") return;
    if (!out.has(b)) out.set(b, []);
    out.get(b)!.push({ r, rank: i + 1 });
  });
  return TABLE_BANDS.filter((b) => out.has(b)).map((band) => ({ band, rows: out.get(band)! }));
}

/* ---------------- findings ---------------- */

export type FindingKey = "reserveGap" | "sensitive" | "absLoss" | "heuristic" | "quorumInversion" | "concentrationInversion";
export interface Finding {
  key: FindingKey;
  title: string;
  /** the pools the finding names, in the order the text names them */
  pools: ScanRow[];
  /** the numbers the text uses, so the page and the tests read the same values */
  values: Record<string, number | null>;
  kind?: Disagreement;
}

const finiteQ = (r: ScanRow) => typeof r.q === "number" && r.q >= 1;
const best = <T>(xs: T[], score: (x: T) => number): T | undefined => {
  let out: T | undefined, s = -Infinity;
  for (const x of xs) { const v = score(x); if (Number.isFinite(v) && v > s) { s = v; out = x; } }
  return out;
};

/**
 * Structural facts about one snapshot of these pools, computed from the rows only. Each finding
 * is absent when no pool qualifies. Ties go to the earlier row, so the result is deterministic.
 */
export function findings(rows: ScanRow[]): Finding[] {
  const ok = rows.filter((r) => !r.error && r.depthUsd != null && r.depthUsd > 0 && r.worst1Usd != null);
  const out: Finding[] = [];

  // among pools that can take the sale now (Q != 0): a pool priced out of its own liquidity is the Q = 0 count's story
  const gap = best(ok.filter((r) => (r.reserveUsd ?? 0) > 0 && r.q !== 0), (r) => r.reserveUsd! / r.depthUsd!);
  if (gap) out.push({ key: "reserveGap", title: "Largest reserve-to-depth gap", pools: [gap], values: { reserve: gap.reserveUsd, depth: gap.depthUsd, ratio: gap.depthUsd! / gap.reserveUsd! } });

  const sens = best(ok, (r) => -(retained(r) ?? 1) + 1e-12 * (r.depthUsd ?? 0));
  // ties: pools whose retained share rounds to the same whole percent (the deepest one is named)
  const ties = sens ? ok.filter((r) => Math.round(100 * retained(r)!) === Math.round(100 * retained(sens)!)).length : 0;
  if (sens) out.push({ key: "sensitive", title: "Most withdrawal-sensitive", pools: [sens], values: { depth: sens.depthUsd, after: sens.worst1Usd, retained: retained(sens), ties } });

  const loss = best(ok, (r) => r.depthUsd! - r.worst1Usd!);
  if (loss && loss.depthUsd! - loss.worst1Usd! > 0) out.push({ key: "absLoss", title: "Largest depth loss to one withdrawal", pools: [loss], values: { depth: loss.depthUsd, after: loss.worst1Usd, lost: loss.depthUsd! - loss.worst1Usd! } });

  // strongest disagreement with the largest-LP stress test: a wrong answer outranks an overstated depth
  const decisions = ok.filter((r) => disagreement(r) === "decision");
  const dec = best(decisions, (r) => (r.lpQ === null ? (r.lpKMax ?? 0) + 1 : r.lpQ!) - (r.q as number));
  if (dec) out.push({ key: "heuristic", kind: "decision", title: "Strongest disagreement with the largest-LP stress test", pools: [dec], values: { q: dec.q as number, lpQ: dec.lpQ ?? null, lpKMax: dec.lpKMax ?? null } });
  else {
    const num = best(ok.filter((r) => disagreement(r) === "numerical"), (r) => r.naive1Usd! - r.worst1Usd!);
    if (num) out.push({ key: "heuristic", kind: "numerical", title: "Strongest disagreement with the largest-LP stress test", pools: [num], values: { naive1: num.naive1Usd!, worst1: num.worst1Usd } });
  }

  // quorum inversion: A needs more withdrawals to break the sale than B, yet keeps less depth after one
  const fq = ok.filter(finiteQ);
  let inv: [ScanRow, ScanRow] | undefined, invScore = 1;
  for (const a of fq) for (const b of fq) {
    if ((a.q as number) > (b.q as number) && a.worst1Usd! > 0 && b.worst1Usd! > a.worst1Usd!) {
      const s = b.worst1Usd! / a.worst1Usd!;
      if (s > invScore) { invScore = s; inv = [a, b]; }
    }
  }
  if (inv) out.push({ key: "quorumInversion", title: "Higher Exit Quorum, less depth after one withdrawal", pools: inv, values: { ratio: invScore } });

  // concentration inversion: A is at most half as concentrated (HHI) as B, yet breaks with fewer withdrawals
  const fh = fq.filter((r) => r.hhi != null && r.hhi > 0);
  let ci: [ScanRow, ScanRow] | undefined, ciScore = 1;
  for (const a of fh) for (const b of fh) {
    if (a.hhi! <= 0.5 * b.hhi! && (a.q as number) < (b.q as number)) {
      const s = (b.q as number) / (a.q as number);
      if (s > ciScore) { ciScore = s; ci = [a, b]; }
    }
  }
  if (ci) out.push({ key: "concentrationInversion", title: "Less concentrated, yet breaks with fewer withdrawals", pools: ci, values: { ratio: ciScore } });

  return out;
}
