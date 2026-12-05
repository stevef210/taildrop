/**
 * "Where else the token trades" (Market & venues, /api/venues): which of the pools CoinGecko indexes for a
 * token are Meteora DLMM pools, the only ones this engine reads exactly.
 *
 * CoinGecko's dex id "meteora" is not only DLMM: in the KLED/SOL recording the token's largest "meteora"
 * pool (4SBYWY…, $394K of the $1.07M CoinGecko indexes for the token) is not owned by the DLMM program. Marking every "meteora" pool as modeled
 * overstated the share of the token's reserve in pools modeled exactly, and offered "Analyze" on pools
 * the pool page cannot read. The program that owns the pool account decides; the dex label is only the
 * fallback when that is not known.
 */
import type { PoolSummary } from "./data/coingecko.js";

export interface VenuePool extends PoolSummary {
  /** a Meteora DLMM pool, which this engine models exactly */
  supported: boolean;
  /** how `supported` was decided: the pool account's owner program, or only CoinGecko's dex label */
  supportedBy: "program" | "dex-label";
  reserveShare: number | null;
}

/** isDlmm: true / false when the owner program is known, undefined when it is not (then the dex label decides). */
export function markVenues(pools: PoolSummary[], isDlmm: (address: string) => boolean | undefined): { totalReserveUsd: number; pools: VenuePool[] } {
  const total = pools.reduce((a, p) => a + (p.reserveUsd ?? 0), 0);
  return {
    totalReserveUsd: total,
    pools: pools.map((p) => {
      const known = isDlmm(p.address);
      return { ...p, supported: known ?? p.dex === "meteora", supportedBy: known === undefined ? "dex-label" : "program", reserveShare: total > 0 ? (p.reserveUsd ?? 0) / total : null };
    }),
  };
}

/**
 * What a token view's venue record (src/token.ts collectVenues) says about whether its pool is a DLMM
 * pool, or undefined when it does not say. Records written before the `dlmm` field carry it only in
 * their model and note: a DLMM pool is read exactly, skipped as beyond the largest few, or failed to
 * load; a constant-product approximation or a composition check is only reached for a pool that is not.
 */
export function dlmmFromTokenVenue(v: { model?: string; note?: string; dlmm?: boolean }): boolean | undefined {
  if (typeof v.dlmm === "boolean") return v.dlmm;
  if (v.model === "dlmm-exact") return true;
  const note = v.note ?? "";
  if (/^DLMM pool beyond|^snapshot failed/.test(note)) return true;
  if (v.model === "cpmm-approx" || /^balance ratio implies|^no CoinGecko composition/.test(note)) return false;
  return undefined;
}

/**
 * A recorded /api/venues answer with `supported` re-decided from the same recording's token view, which
 * read every pool's owner program. The recorded file is left as it was; this runs when it is served.
 */
export function correctRecordedVenues(venues: { mint: string; pools: PoolSummary[] }, token: { venues?: Array<{ pool: string; model?: string; note?: string; dlmm?: boolean }> } | null) {
  const byPool = new Map((token?.venues ?? []).map((v) => [v.pool, dlmmFromTokenVenue(v)] as const));
  return { ...venues, ...markVenues(venues.pools, (a) => byPool.get(a)) };
}
