/**
 * The pool page's structure and plain-language rules, without the DOM (App.tsx PoolView and
 * PoolSummary.tsx render them):
 *  - the tabs, and the old tab links that now open a section of another tab;
 *  - the verdict sentence a first-time reader gets above the tabs;
 *  - which discoveries belong to a pool, and where a discovery link lands;
 *  - where the pool sits among the latest collector cycle's pools (the homepage's rankings).
 */
import type { Discovery, PanelLatest } from "./api.js";
import { distribution, fromPanel, rankRows, segmentOf, type ScanRow, type Segment } from "./scan-model.js";

/* ---------------- tabs ---------------- */

export type PoolTab = "overview" | "strengthen" | "verification" | "holders" | "changes" | "market";
/** the answer first (Overview, the fix, the proof), then the deeper analysis behind a divider (POOL_TABS_SPLIT) */
export const POOL_TABS: Array<[PoolTab, string]> = [
  ["overview", "Overview"], ["strengthen", "Strengthen"], ["verification", "Verification"],
  ["holders", "Who controls the exit"], ["changes", "What changed"], ["market", "Market & venues"],
];
export const POOL_TABS_SPLIT = 3;
/** a section of a tab that an older tab link opens (and scrolls to) */
export type PoolFocus = "sensitivity" | "anatomy";
/**
 * The tab a link's `tab=` opens. The two retired tabs still work: Sensitivity is now the Overview's
 * "How firm is this answer" section, Exit anatomy part of "Who controls the exit".
 */
export function resolvePoolTab(t: string | null): { tab: PoolTab; focus: PoolFocus | null } {
  if (t === "sensitivity") return { tab: "overview", focus: "sensitivity" };
  if (t === "anatomy") return { tab: "holders", focus: "anatomy" };
  return { tab: POOL_TABS.some(([id]) => id === t) ? (t as PoolTab) : "overview", focus: null };
}

/* ---------------- the verdict ---------------- */

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const count = (n: number) => WORDS[n] ?? String(n);

/** The page's answer in one sentence, for someone who has never heard of an Exit Quorum. */
export function verdictSentence(q: number | null): string {
  if (q === 0) return "This pool can't take the sale, even with every liquidity provider present.";
  if (q === null) return "No liquidity provider leaving can stop this sale.";
  if (q === 1) return "One liquidity provider leaving would stop this sale.";
  if (q <= 3) return `${count(q)} liquidity providers leaving together would stop this sale.`;
  return `This sale survives any ${q - 1} liquidity providers leaving. ${count(q)} together would stop it.`;
}

/** The label under the wallet count: what the number means. */
export function quorumLabel(q: number | null): string {
  if (q === 0) return "the sale fails with every LP present";
  if (q === null) return "no set of LP wallets can stop it";
  return q === 1 ? "LP wallet could stop this sale" : "LP wallets together could stop this sale";
}

/* ---------------- discoveries ---------------- */

/** The discoveries about one pool, best first (the server's order). */
export const poolDiscoveries = (list: Discovery[], pool: string): Discovery[] => list.filter((d) => d.pool === pool);

/**
 * Where a discovery link lands: the recorded pool page the claim was computed from, on the Overview,
 * with the discovery open (`dx`, its permanent id). `latest`: the link followed the newest recording.
 */
export function discoveryLanding(d: Pick<Discovery, "id" | "links">, latest = false): string {
  const base = d.links.snapshot; // #/pool/<pool>?recorded=1
  return `${base}${base.includes("?") ? "&" : "?"}dx=${encodeURIComponent(d.id)}${latest ? "&dxv=latest" : ""}`;
}

/* ---------------- ranking among the collector cycle's pools ---------------- */

export interface PanelRank {
  cycle: string; sizeUsd: number; eps: number;
  /** pools in the cycle, and how many have an Exit Quorum */
  total: number; computed: number;
  /** this pool's row in the cycle (a different read from the page's), or null when it is not in the cycle */
  row: ScanRow | null;
  segment: Segment | undefined;
  /** pools in the same Exit Quorum group (0, 1, 2–3, 4–9, 10+), this one included */
  sameSegment: number;
  /** pools that need fewer withdrawals to stop the sale (Q = 0 left out: those can't take it at all) */
  fewer: number;
  /** pools that can't take the sale at all (Q = 0) */
  cannot: number;
  /** position in "Most withdrawal-dependent" (1 = fewest withdrawals, deepest) */
  exposed: { rank: number; of: number } | null;
  /** position in "Stress test is wrong" (only pools where the largest-LP test gives the opposite answer) */
  stress: { rank: number; of: number } | null;
  /** sellable now as a share of CoinGecko's reserve, and its position (1 = smallest share) */
  share: { value: number; rank: number; of: number } | null;
  /** the cycle's reserves are withheld (CoinGecko figures over 24 h old) */
  reserveWithheld: string | null;
}

const at = (xs: ScanRow[], pool: string) => { const i = xs.findIndex((r) => r.pool === pool); return i < 0 ? null : { rank: i + 1, of: xs.length }; };

/** Where `pool` sits in the collector cycle's three homepage rankings, with the counts that explain it. */
export function panelRank(panel: PanelLatest, pool: string): PanelRank {
  const rows = panel.pools.map(fromPanel);
  const row = rows.find((r) => r.pool === pool) ?? null;
  const dist = distribution(rows);
  const seg = row ? segmentOf(row.q) : undefined;
  const qKey = (q: number | null | undefined) => (q === null ? Infinity : q ?? NaN);
  const breakable = rows.filter((r) => typeof r.q === "number" || r.q === null);
  const gap = rankRows(rows, "gap");
  const share = row && row.depthUsd != null && (row.reserveUsd ?? 0) > 0 ? at(gap, pool) : null;
  return {
    cycle: panel.cycle, sizeUsd: panel.sizeUsd, eps: panel.eps,
    total: rows.length, computed: dist.computed,
    row, segment: seg,
    sameSegment: seg ? dist.counts[seg] : 0,
    fewer: row && (typeof row.q === "number" || row.q === null) && row.q !== 0 ? breakable.filter((r) => r.q !== 0 && qKey(r.q) < qKey(row.q)).length : 0,
    cannot: dist.counts["0"],
    exposed: row ? at(rankRows(rows, "exposed"), pool) : null,
    stress: row ? at(rankRows(rows, "stress"), pool) : null,
    share: share && row ? { value: row.depthUsd! / row.reserveUsd!, ...share } : null,
    reserveWithheld: panel.reserveWithheld ?? null,
  };
}
