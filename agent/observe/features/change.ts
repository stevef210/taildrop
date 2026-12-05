/**
 * What changed between two reads of a pool (src/attribution.ts attributeChange): the change in worst-case depth
 * R_k split exactly into market (price moved), fees and LP parts by Shapley value over the 8 mixed states.
 * Inputs: snapshot and prev-snapshot (and coingecko for the USD-sized variant). Static decomposition: it says
 * nothing about why anyone traded or moved liquidity.
 */
import { attributeChange, type ChangeAttribution } from "../../../src/attribution.js";
import { MAJOR_MINTS } from "../../../src/data/coingecko.js";
import { builtOf, curveOf, r8, soldUsdOf } from "./common.js";
import { define, longTailSide, type FeatureCtx } from "./types.js";

/** reads further apart than this are not compared */
export const MAX_GAP_MIN = 24 * 60;
const K = 5;

type P = { eps: number; usd: number } | { eps: number; rel: number };
const grid: P[] = [{ eps: 0.05, usd: 2_000 }, { eps: 0.05, rel: 0.25 }];

function attribution(c: FeatureCtx, p: P): ChangeAttribution | undefined {
  const A = c.prevSnapshot, B = c.snapshot;
  if (!A || !B || A.pool !== B.pool) return undefined;
  const minutes = (Date.parse(B.fetchedAt) - Date.parse(A.fetchedAt)) / 60_000;
  if (!(minutes > 0 && minutes <= MAX_GAP_MIN)) return undefined;
  return c.memo(`chg:${JSON.stringify(p)}`, () => {
    let size: number;
    if ("usd" in p) {
      const s = soldUsdOf(builtOf(c)!, c.coingecko);
      if (s === null) return undefined;
      size = p.usd / s;
    } else {
      // relative size: a fraction of the EARLIER state's R_0, so the size is fixed before the later read
      const prevR0 = c.memo(`prevR0:${p.eps}`, () => curveOfBuilt(c, p.eps));
      if (!(prevR0 > 0)) return undefined;
      size = p.rel * prevR0;
    }
    return attributeChange(A, B, { side: longTailSide(B, MAJOR_MINTS), eps: p.eps, size, reference: "pool", kMax: K, ownersMax: 10 });
  });
}

/** R_0 of the previous snapshot, through the same dual solver as eq.depth0 */
function curveOfBuilt(c: FeatureCtx, eps: number): number {
  // a context whose "snapshot" is the previous read (no spread: reading an undeclared input throws)
  const prevCtx: FeatureCtx = { pool: c.pool, snapshot: c.prevSnapshot, prevSnapshot: null, coingecko: null, cohort: null, memo: (k, f) => c.memo(`prev:${k}`, f) };
  return curveOf(prevCtx, eps)![0];
}

const base = { inputs: ["snapshot" as const, "prev-snapshot" as const, "coingecko" as const], params: grid, latencyMs: 20_000, cost: "medium" as const };
/** R_k changes do not depend on the sale size, so the parts use the size-free variant and need no CoinGecko input */
const parts = { inputs: ["snapshot" as const, "prev-snapshot" as const], params: [{ eps: 0.05, rel: 0.25 }], latencyMs: 20_000, cost: "medium" as const };
const part = (f: "market" | "fees" | "lps") => (c: FeatureCtx, p: P) => { const a = attribution(c, p); return a ? r8(a.shapley[f][1]) : undefined; };

export const FEATURES = [
  // v1 was written by code before 272b133 and da3c8ab (src/attribution.ts): owner kinds without "left-sale-side" (such
  // an owner was "reduced"), and limit orders compared as key-order-dependent JSON. The engine change left v1's compute
  // text, so its definition hash, unchanged; v2 names the owner rules it is computed with.
  define<any>({
    ...base, name: "chg.attribution", version: 2, unit: "structure",
    definition: "Change in R_0..R_5 since the previous read and its exact Shapley split into market, fee and LP parts; Q before and after; Q with one factor changed; minutes between reads; LP change counts by kind (src/attribution.ts OwnerChange: new, exited, left-sale-side, added, reduced, moved, rebalanced), owners compared on positions' shares and on limit orders in canonical form (limitOrderKey).",
    compute: (c: FeatureCtx, p: P) => {
      const a = attribution(c, p);
      if (!a) return undefined;
      const kinds: Record<string, number> = {};
      for (const o of a.owners) kinds[o.change] = (kinds[o.change] ?? 0) + 1;
      return {
        minutes: r8(a.observed.minutes), size: r8(a.params.size), delta: a.delta.map(r8),
        shapley: { market: a.shapley.market.map(r8), fees: a.shapley.fees.map(r8), lps: a.shapley.lps.map(r8) },
        quorumBefore: a.before.quorum, quorumAfter: a.after.quorum, quorumOnly: a.quorumOnly,
        ownersChanged: a.observed.ownersChanged, ownerChangeKinds: kinds, patterns: a.patterns.map((x) => x.key),
      };
    },
  }),
  define<any>({ ...parts, name: "chg.market_part_k1", version: 1, range: { nullable: false }, unit: "sold units", definition: "Market (price) part of the change in R_1 since the previous read (Shapley).", compute: part("market") }),
  define<any>({ ...parts, name: "chg.fees_part_k1", version: 1, range: { nullable: false }, unit: "sold units", definition: "Fee part of the change in R_1 since the previous read (Shapley).", compute: part("fees") }),
  define<any>({ ...parts, name: "chg.lps_part_k1", version: 1, range: { nullable: false }, unit: "sold units", definition: "LP part of the change in R_1 since the previous read (Shapley): deposits, withdrawals and moves.", compute: part("lps") }),
  define<any>({
    ...base, name: "chg.quorum_delta", version: 1, range: { integer: true }, unit: "wallets", definition: "Q after − Q before for the same sale; null when either side has no finite quorum.",
    compute: (c: FeatureCtx, p: P) => { const a = attribution(c, p); if (!a) return undefined; return a.before.quorum === null || a.after.quorum === null ? null : a.after.quorum - a.before.quorum; },
  }),
  define<{ eps: number; rel: number }>({
    ...parts, name: "chg.quorum_delta_rel", version: 1, range: { integer: true }, unit: "wallets",
    definition: "Chain-only chg.quorum_delta: Q after − Q before for a sale of rel·R_0 of the EARLIER read (sold units); null when either side has no finite quorum.",
    compute: (c: FeatureCtx, p: P) => { const a = attribution(c, p); if (!a) return undefined; return a.before.quorum === null || a.after.quorum === null ? null : a.after.quorum - a.before.quorum; },
  }),
  define<{ eps: number; rel: number }>({
    ...parts, name: "chg.r0_delta_rel", version: 1, range: { min: -1 }, unit: "fraction of earlier R_0",
    definition: "Change in R_0 since the previous read as a fraction of the earlier R_0 (chain-only; same solver and eps as chg.attribution).",
    compute: (c: FeatureCtx, p: P) => { const a = attribution(c, p); if (!a) return undefined; const r0 = c.memo(`prevR0:${p.eps}`, () => curveOfBuilt(c, p.eps)); return r0 > 0 ? r8(a.delta[0] / r0) : null; },
  }),
];
