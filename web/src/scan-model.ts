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
  /** when this pool was read from Solana (live scan): a scan is a sequence of reads, not one snapshot */
  readAt?: string;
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
    attributedFraction: r.attributedFraction, reconciled: r.reconciled, error: r.error, readAt: r.fetchedAt,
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
 * What the largest-LP stress test's answer about the sale is worth against the exact Exit Quorum.
 * The stress test removes the LPs with the most sell-side liquidity one by one and stops after
 * lpKMax removals (its search limit), so "no break" from it only means "no break within lpKMax".
 * - "disagree": a confirmed wrong answer. It says the sale survives withdrawals that, in the exact
 *   worst case, break it: its quorum is larger than Q, or it finds no break within lpKMax ≥ Q;
 * - "agree": the same answer, resolved: the same quorum, or neither finds any break (Q = ∞);
 * - "unresolved": it finds no break within lpKMax, and the exact Q lies beyond lpKMax (or lpKMax is
 *   not recorded). Both statements hold as far as it looked; whether it would have found Q is unknown;
 * - "missing": no stress test recorded for this row, or no exact Q (an error, not computed).
 */
export type StressOutcome = "disagree" | "agree" | "unresolved" | "missing";
export const STRESS_OUTCOMES: StressOutcome[] = ["disagree", "agree", "unresolved", "missing"];

export function stressOutcome(r: ScanRow): StressOutcome {
  if (r.error || r.q === undefined || r.lpQ === undefined) return "missing";
  if (r.lpQ === null) {
    if (r.q === null) return "agree";
    if (r.lpKMax === undefined || r.q > r.lpKMax) return "unresolved";
    return "disagree";
  }
  // a finite stress-test quorum means some set of withdrawals breaks the sale, so the exact Q is finite too
  return r.q === null || r.lpQ > r.q ? "disagree" : "agree";
}

/** the stress test overstates the depth left after one exit (live scan only: the panel has no stress-test depth) */
export function overstatesDepth(r: ScanRow): boolean | undefined {
  if (r.error || r.naive1Usd == null || r.worst1Usd == null) return undefined;
  return r.naive1Usd > r.worst1Usd * 1.0001;
}

/**
 * How the largest-LP stress test compares with the exact worst case for this sale, one word per row:
 * - "decision": a confirmed wrong answer about the sale (stressOutcome "disagree");
 * - "numerical": no wrong answer, but it overstates the depth left after one exit;
 * - "unresolved": its answer stops at its search limit, before the exact Q, and no overstated depth;
 * - "agree": neither; undefined: not enough data.
 */
export type Disagreement = "decision" | "numerical" | "unresolved" | "agree";

export function disagreement(r: ScanRow): Disagreement | undefined {
  if (r.error || r.q === undefined) return undefined;
  const o = stressOutcome(r);
  if (o === "disagree") return "decision";
  const over = overstatesDepth(r);
  if (over) return "numerical";
  if (o === "unresolved") return "unresolved";
  return o === "agree" || over === false ? "agree" : undefined;
}

/** How many withdrawals the stress test claims the sale survives, as text ("2", "more than 24"). */
export function lpSurvives(r: ScanRow): string {
  if (r.lpQ === undefined) return "—";
  if (r.lpQ === null) return `more than ${Math.max(0, (r.lpKMax ?? 0))}`;
  return String(Math.max(0, r.lpQ - 1));
}

/**
 * The stress test against the exact answer, over the breakable pools (finite Q ≥ 1: a wrong answer
 * about the sale needs some withdrawals that break it). decision + agree + unresolved + missing =
 * breakable. numerical counts rows with no wrong answer whose depth after one exit is overstated,
 * among the numericalOf rows that have both depths (live scan only).
 */
export interface DisagreementCounts {
  breakable: number;
  /** confirmed disagreements: the stress test's answer about the sale is wrong */
  decision: number;
  agree: number;
  /** no break within the stress test's search limit, the exact Q beyond it */
  unresolved: number;
  /** no stress test recorded */
  missing: number;
  numerical: number;
  numericalOf: number;
}
export function countDisagreements(rows: ScanRow[]): DisagreementCounts {
  const c: DisagreementCounts = { breakable: 0, decision: 0, agree: 0, unresolved: 0, missing: 0, numerical: 0, numericalOf: 0 };
  for (const r of rows) {
    if (r.error || r.q === undefined) continue;
    if (overstatesDepth(r) !== undefined) c.numericalOf++;
    // a decision disagreement also overstates depth; count each row once, under its stronger kind
    if (disagreement(r) === "numerical") c.numerical++;
    if (typeof r.q !== "number" || r.q < 1) continue;
    c.breakable++;
    const o = stressOutcome(r);
    if (o === "disagree") c.decision++;
    else c[o]++;
  }
  return c;
}

/** first and last read of a live scan's rows (ISO strings sort by time); null when no row carries one */
export function readSpan(rows: ScanRow[]): { first: string; last: string; n: number } | null {
  const xs = rows.filter((r) => !r.error && r.readAt).map((r) => r.readAt!).sort();
  return xs.length ? { first: xs[0], last: xs[xs.length - 1], n: xs.length } : null;
}

/**
 * The retained-depth chart's three scales:
 * - "pct": each bar is its own pool's depth now (100%), the fill the share left after the worst exit;
 * - "abs": every bar on one dollar scale (the deepest pool's depth now is the full width);
 * - "sale": depth in multiples of the sale, capped at SALE_CAP times; the tick at 1x is the sale.
 */
export type ChartScale = "pct" | "abs" | "sale";
export const SALE_CAP = 10;
export interface ChartBar { now: number; after: number; sale: number | null; clipped: boolean }
/** widths in [0, 1] for one row on a scale; null when the row has no depth */
export function chartBar(r: ScanRow, scale: ChartScale, sizeUsd: number, maxDepth: number): ChartBar | null {
  const f = retained(r);
  if (f === null) return null;
  const d = r.depthUsd!, w = Math.max(0, r.worst1Usd!);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  if (scale === "pct") return { now: 1, after: f, sale: sizeUsd > 0 && sizeUsd <= d ? sizeUsd / d : null, clipped: false };
  if (scale === "abs") return { now: clamp(d / maxDepth), after: clamp(w / maxDepth), sale: sizeUsd <= maxDepth ? sizeUsd / maxDepth : null, clipped: false };
  const cap = SALE_CAP * sizeUsd;
  return { now: clamp(d / cap), after: clamp(w / cap), sale: 1 / SALE_CAP, clipped: d > cap };
}
/** the chart's order for a scale: least share kept first, deepest first, or least left against the sale first */
export function chartOrder(rows: ScanRow[], scale: ChartScale): ScanRow[] {
  const xs = rows.filter((r) => retained(r) !== null);
  const key = (r: ScanRow) => scale === "pct" ? retained(r)! : scale === "abs" ? -r.depthUsd! : r.worst1Usd!;
  return xs.sort((a, b) => key(a) - key(b) || (b.depthUsd ?? 0) - (a.depthUsd ?? 0) || (a.pool < b.pool ? -1 : a.pool > b.pool ? 1 : 0));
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
/** The ranking views' labels and full descriptions (the tab tooltip and the table's footnote). */
export const RANK_VIEWS: Array<{ key: RankView; label: string; title: string }> = [
  { key: "exposed", label: "Most withdrawal-dependent", title: "Pools that can take the sale now, fewest withdrawals to break it first; within the same Exit Quorum, the deepest pool first. Pools with insufficient depth now (Exit Quorum 0) fail before any withdrawal: they are a separate group at the end, not ranked first" },
  { key: "stress", label: "Stress test is wrong", title: "Confirmed disagreements only: removing the largest LPs one by one says the sale survives withdrawals that, in the exact worst case, break it. Pools where the stress test stops at its search limit before the exact Exit Quorum are unresolved and not listed" },
  { key: "gap", label: "Reserve vs sellable", title: "Pools that can take the sale now: what can be sold within the discount, as a share of the CoinGecko reserve; smallest share first. Pools with insufficient depth now (Exit Quorum 0) are left out: they can't take the sale at all" },
];

/**
 * The sale a live scan's rows were computed at: the scan's own parameters once it has run, not the
 * toolbar's inputs, which may have been edited since (the rows are only recomputed by Scan).
 */
export function scanScenario(scanned: { params: { sizeUsd: number; eps: number } } | null | undefined, inputs: { sizeUsd: number; eps: number }): { sizeUsd: number; eps: number } {
  return scanned?.params ?? inputs;
}
/**
 * - exposed: pools that can take the sale now (Q ≥ 1 or ∞), fewest withdrawals first; within the
 *   same Q the deepest pool first, so the top rows are the most sellable depth that the fewest
 *   wallets control;
 * - stress: the stress test's wrong answers, the largest gap in withdrawals first; only breakable pools
 *   (finite Q ≥ 1), the same rows countDisagreements counts as decisions, so the list matches its count;
 * - gap: sellable now as a share of the CoinGecko reserve, smallest first (Q ≥ 1 or ∞).
 * Ties: depth now descending, then pool address.
 */
export function rankRows(rows: ScanRow[], view: RankView): ScanRow[] {
  const depth = (a: ScanRow, b: ScanRow) => (b.depthUsd ?? 0) - (a.depthUsd ?? 0);
  const can = rows.filter((r) => computed(r) && r.q !== 0);
  if (view === "stress") return rows.filter((r) => computed(r) && finiteQ(r) && disagreement(r) === "decision").sort((a, b) => stressGap(b) - stressGap(a) || depth(a, b) || byPool(a, b));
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
