/**
 * Quote asset dependency: the exit route when a pool is quoted in a token that is not cash.
 *
 * Selling token A in an A/B pool yields B. If B is not a settlement asset (SOL, USDC, USDT), the
 * seller still has to sell B, so the exit runs through two legs:
 *   leg 1  A → B in this pool              worst-case depth R1_k(ε1), in A
 *   leg 2  B → SOL/USDC/USDT in B's markets  worst-case depth R2_k(ε2), in B
 * The whole exit stays within ε when (1 − ε1)(1 − ε2) = 1 − ε; the seller picks the split.
 * An adversary with k withdrawals splits them between the legs (k1 + k2 = k). The route's
 * worst-case depth, in A, is bounded below by
 *   D_k = min over splits of  max over ε1 on a grid of  min( R1_k1(ε1), R2_k2(ε2) / ref1 )
 * where ref1 is the pool price (B per A). The bound is conservative three ways: the seller's best
 * ε1 is chosen after the worst coalition at each ε1 (max-min ≤ min-max), only a grid of ε1 is
 * tried, and leg 2 must absorb the full proceeds at the reference price. Leg 2's reference is
 * CoinGecko's price for B; constant-product approximations far from it are left out (src/token.ts). An address that is an LP
 * in both legs can hit both with one withdrawal; with s such addresses the adversary is allowed
 * k1 + k2 ≤ k + min(k, s) (each leg still ≤ k), which can only make D_k smaller.
 */
import type { Connection } from "@solana/web3.js";
import type { CoinGecko } from "./data/coingecko.js";
import type { PoolSnapshot } from "./data/meteora.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualCurve, quorumFromCurve } from "./engine/quorum.js";
import { collectVenues, type CurvesArgs } from "./token.js";

export const SETTLEMENT: Record<string, string> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCzqbBkm1PN: "USDT",
};

/** Leg-2 tolerance that keeps the whole route within eps when leg 1 uses eps1. */
export const eps2Of = (eps: number, eps1: number) => 1 - (1 - eps) / (1 - eps1);

export interface RouteInput {
  eps: number;
  /** leg-1 tolerances tried, each in [0, eps] */
  grid: number[];
  /** [grid][k] leg-1 worst depth in sold units, threshold ref1·(1 − grid[g]) */
  leg1: number[][];
  /** [grid][k] leg-2 worst depth in quote-token units, threshold ref2·(1 − eps2Of(eps, grid[g])) */
  leg2: number[][];
  /** pool reference price, quote per sold */
  ref1: number;
  kMax: number;
  /** addresses that are LPs in both legs */
  shared: number;
}

export interface RouteStep { k: number; k1: number; k2: number; eps1: number; eps2: number; binding: "leg1" | "leg2"; depth: number }

/** The route's conservative worst-case depth D_0..D_kMax (sold units), with the adversary's split and the seller's best ε1 at each. */
export function combineRoute(r: RouteInput): { depth: number[]; steps: RouteStep[] } {
  const depth: number[] = [], steps: RouteStep[] = [];
  for (let k = 0; k <= r.kMax; k++) {
    const extra = Math.min(k, r.shared);
    let worst: RouteStep | null = null;
    for (let k1 = 0; k1 <= k; k1++) {
      const k2 = Math.min(k, k + extra - k1);
      let best: RouteStep | null = null;
      for (let g = 0; g < r.grid.length; g++) {
        const v1 = r.leg1[g][k1], v2 = r.leg2[g][k2] / r.ref1;
        const v = Math.min(v1, v2);
        if (!best || v > best.depth) best = { k, k1, k2, eps1: r.grid[g], eps2: eps2Of(r.eps, r.grid[g]), binding: v1 <= v2 ? "leg1" : "leg2", depth: v };
      }
      if (best && (!worst || best.depth < worst.depth)) worst = best;
    }
    steps.push(worst!);
    depth.push(worst!.depth);
  }
  return { depth, steps };
}

export interface RouteDeps {
  cg: CoinGecko; conn: Connection;
  loadSnapshot: (pool: string) => Promise<PoolSnapshot>;
  curves: (a: CurvesArgs) => Promise<{ curves: number[][]; controllers: string[] }>;
}

export interface RouteArgs {
  pool: string; snap: PoolSnapshot; side: Side; eps: number;
  /** sale in sold-token units */
  size: number; soldUsd: number | null; quoteUsd: number | null; nowSec?: number;
  kMax?: number; gridSteps?: number; maxDlmm?: number;
}

export async function quoteRoute(d: RouteDeps, a: RouteArgs) {
  const kMax = a.kMax ?? 5, N = a.gridSteps ?? 20;
  const b = buildMarket(a.snap, { side: a.side, partition: "address", unknown: "fixed", nowSec: a.nowSec });
  const quoteMint = b.quoteToken.mint, soldMint = b.soldToken.mint;
  const ref1 = b.spotPrice;
  const pad = (w: Float64Array) => Array.from({ length: kMax + 1 }, (_, k) => w[Math.min(k, w.length - 1)]);
  const direct = pad(dualCurve(b.market, ref1 * (1 - a.eps)).worstDepth);
  const base = {
    pool: a.pool, side: a.side, eps: a.eps, size: a.size, kMax, soldMint, quoteMint,
    quoteSymbol: SETTLEMENT[quoteMint] ?? null, ref1, soldUsd: a.soldUsd, quoteUsd: a.quoteUsd,
    direct: { worstDepth: direct, quorum: quorumFromCurve(Float64Array.from(direct), a.size) },
  };
  if (SETTLEMENT[quoteMint]) return { ...base, settled: true as const };

  const grid = Array.from({ length: N + 1 }, (_, i) => (a.eps * i) / N);
  const leg1 = grid.map((e1) => pad(dualCurve(b.market, ref1 * (1 - e1)).worstDepth));
  const v = await collectVenues(d.cg, d.conn, d.loadSnapshot, quoteMint, { maxDlmm: a.maxDlmm ?? 4, exclude: [a.pool], counterpart: (m) => m in SETTLEMENT });
  // leg-2 reference: CoinGecko's price of the quote token (approximated venues far from it are excluded)
  const ref2 = v.refUsd ?? a.quoteUsd;
  const leg1Owners = new Set(b.market.controllers.map((c) => c.id).filter((id) => id !== "UNATTRIBUTED"));
  const leg2Owners = new Set(v.dlmmLevels.map((l) => l.owner).filter((o): o is string => !!o && !o.startsWith("unattributed:")));
  const shared = [...leg1Owners].filter((o) => leg2Owners.has(o));
  const venues = v.venues.map((x) => ({ pool: x.pool, name: x.name, dex: x.dex, reserveUsd: x.reserveUsd ?? null, model: x.model, note: x.note || undefined }));
  if (!ref2 || !v.venues.some((x) => x.model !== "excluded")) {
    const zero = grid.map(() => new Array(kMax + 1).fill(0));
    const r = combineRoute({ eps: a.eps, grid, leg1, leg2: zero, ref1, kMax, shared: shared.length });
    // TD-06/07: not "Q = 0". No supported venue was found, which says nothing about whether one exists
    // (an unlisted pool, an off-chain redemption); there is no route quorum to report.
    return { ...base, settled: false as const, noSettlementRoute: true as const, ref2: ref2 ?? null, grid, venues, shared, scenarios: { dlmm: { ...r, quorum: null }, allVenues: { ...r, quorum: null } }, leg2: null, note: "No supported settlement route: no modeled venue turns the quote token into SOL, USDC or USDT. This is not a quorum of 0; the route could not be evaluated." };
  }
  const taus2 = grid.map((e1) => ref2 * (1 - eps2Of(a.eps, e1)));
  const [c2dlmm, c2all] = await Promise.all([
    d.curves({ kind: "curves", levels: v.dlmmLevels, mode: "fixed", taus: taus2, kMax }),
    d.curves({ kind: "curves", levels: [...v.dlmmLevels, ...v.otherLevels], mode: "withdrawable", taus: taus2, kMax }),
  ]);
  const solve = (leg2: number[][]) => {
    const r = combineRoute({ eps: a.eps, grid, leg1, leg2, ref1, kMax, shared: shared.length });
    return { ...r, quorum: quorumFromCurve(Float64Array.from(r.depth), a.size) };
  };
  const reserve = (m: string) => v.venues.filter((x) => x.model === m).reduce((s, x) => s + (x.reserveUsd ?? 0), 0);
  return {
    ...base, settled: false as const, noSettlementRoute: false as const, ref2, grid, venues, shared,
    /** the route depths are lower bounds, so the route quorum is at most the true one (conservative) */
    bound: "conservative" as const,
    scenarios: {
      /** leg 2 on Meteora DLMM pools only: exact from chain state, other venues left out (understates depth) */
      dlmm: solve(c2dlmm.curves),
      /** leg 2 on every modeled venue; other AMMs approximated as constant product, each one withdrawable controller */
      allVenues: solve(c2all.curves),
    },
    /** leg-2 depth alone at the whole tolerance (ε2 = ε), in quote-token units, both scenarios */
    leg2: { dlmm: c2dlmm.curves[0], allVenues: c2all.curves[0], controllers: c2all.controllers.length, reserveUsd: { dlmmExact: reserve("dlmm-exact"), cpmmApprox: reserve("cpmm-approx"), excluded: reserve("excluded") } },
    note: "Conservative bound: the seller's best split of the tolerance is chosen after the worst withdrawals at each split, on a grid of splits, and leg 2 must absorb the full proceeds at the pool price.",
  };
}

export type QuoteRoute = Awaited<ReturnType<typeof quoteRoute>>;
