/**
 * The pool page's view of reports/routed-exit.json (scripts/routed-exit.ts): one compact entry per pool
 * address, without the quote samples. A demo pool (measured against a live read of the pool itself) wins
 * over the cohort row of its token (Meteora DLMM as a whole against every venue Jupiter routes).
 *
 * Jupiter quotes and TailDrop's own engine outputs only: no CoinGecko figures.
 */

export interface RoutedExitUi {
  kind: "pool" | "token";
  /** when the Jupiter quotes were taken */
  measuredAt: string;
  sizeUsd: number;
  eps: number;
  /** all venues Jupiter routes, within ε of its small-size price */
  allUsd: number | null;
  /** Meteora DLMM pools only */
  dlmmUsd: number | null;
  /** every venue except Meteora DLMM (kind "pool" only) */
  noDlmmUsd: number | null;
  /** this pool alone, TailDrop's engine at the same price floor as the routed run (kind "pool" only) */
  poolOnlyUsd: number | null;
  /** kind "pool": this pool / all venues; kind "token": all DLMM pools / all venues */
  share: number | null;
  shareNote: string | null;
  /** venues Jupiter used at the all-venue depth */
  venues: string[];
  /** other DLMM pools of the token Jupiter used */
  otherDlmmPools: number;
  /** kind "pool": does the sale need this pool? */
  needsThisPool: { verdict: string; why: string } | null;
  /** kind "token": the token's other panel pools */
  tokenPools: Array<{ name: string; q: number | null }>;
  /** the study across the scanned pools, when it has finished */
  cohort: { measured: number; tokens: number; cut80Tokens: number; cut80QLe1Tokens: number; medianShare: number | null } | null;
}

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);

/** pool address → entry, from the parsed report (an unknown or partial report gives an empty map) */
export function routedExitByPool(report: unknown): Map<string, RoutedExitUi> {
  const out = new Map<string, RoutedExitUi>();
  const j = (report ?? {}) as any;
  const method = j.method ?? {};
  const s = j.cohort?.summary;
  const cohort: RoutedExitUi["cohort"] = s && typeof s.measured === "number"
    ? { measured: s.measured, tokens: num(s.tokens) ?? s.measured, cut80Tokens: num(s.exitCut80?.tokens) ?? 0, cut80QLe1Tokens: num(s.exitCut80?.qLe1Tokens) ?? 0, medianShare: num(s.shareDistribution?.p50) }
    : null;

  for (const r of Array.isArray(j.cohort?.rows) ? j.cohort.rows : []) {
    if (!r || r.error || !Array.isArray(r.pools)) continue;
    for (const p of r.pools) {
      if (typeof p?.pool !== "string") continue;
      out.set(p.pool, {
        kind: "token", measuredAt: String(r.measuredAt ?? ""), sizeUsd: num(method.sizeUsd) ?? 0, eps: num(r.eps) ?? num(method.eps) ?? 0,
        allUsd: num(r.all?.depthUsd), dlmmUsd: num(r.dlmm?.depthUsd), noDlmmUsd: null, poolOnlyUsd: null,
        share: num(r.share), shareNote: typeof r.shareNote === "string" ? r.shareNote : null,
        venues: strs(r.all?.depthLabels), otherDlmmPools: strs(r.dlmmPoolsUsed).filter((k) => k !== p.pool).length,
        needsThisPool: null,
        tokenPools: r.pools.filter((o: any) => o?.pool !== p.pool).map((o: any) => ({ name: String(o.name ?? ""), q: num(o.q) })),
        cohort,
      });
    }
  }
  for (const d of Array.isArray(j.demo) ? j.demo : []) {
    if (typeof d?.pool !== "string") continue;
    const n = d.needsThisPool;
    out.set(d.pool, {
      kind: "pool", measuredAt: String(d.routed?.all?.startedAt ?? d.poolRead?.fetchedAt ?? ""), sizeUsd: num(d.sizeUsd) ?? num(method.sizeUsd) ?? 0, eps: num(d.eps) ?? num(method.eps) ?? 0,
      allUsd: num(d.routed?.all?.depthUsd), dlmmUsd: num(d.routed?.dlmm?.depthUsd), noDlmmUsd: num(d.routed?.noDlmm?.depthUsd),
      poolOnlyUsd: num(d.poolOnly?.sameFloor?.depthUsd), share: num(d.share), shareNote: null,
      venues: strs(d.routed?.all?.depthLabels), otherDlmmPools: strs(d.dlmmPoolsUsedOtherThanThis).length,
      needsThisPool: n && typeof n.verdict === "string" ? { verdict: n.verdict, why: String(n.why ?? "") } : null,
      tokenPools: [], cohort,
    });
  }
  return out;
}
