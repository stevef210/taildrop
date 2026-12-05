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
 * where ref1 is the page's reference price (B per A: pool spot or CoinGecko's market price).
 * Order of moves (tests/routing-order.test.ts): the adversary fixes how many withdrawals hit each leg,
 * the seller then picks ε1 knowing that count split but not which LPs leave, and the adversary picks
 * the LPs. Against a seller who also sees which LPs left this is conservative three ways (max-min ≤
 * min-max at each ε1, only a grid of ε1 is tried, leg 2 must absorb the full proceeds at the reference
 * price). Against a seller who must fix ε1 before any withdrawal it is NOT a lower bound: min over the
 * count split of max over ε1 can exceed max over ε1 of min over the count split. Leg 2's reference is
 * CoinGecko's price for B; constant-product approximations far from it are left out (src/token.ts). An address that is an LP
 * in both legs can hit both with one withdrawal; with s such addresses the adversary is allowed
 * k1 + k2 ≤ k + min(k, s) (each leg still ≤ k), which can only make D_k smaller.
 */
import type { Connection } from "@solana/web3.js";
import type { CoinGecko } from "./data/coingecko.js";
import type { PoolSnapshot } from "./data/meteora.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualDepth, quorumFromCurve, classifyQuorum, type QuorumResult } from "./engine/quorum.js";
import { collectVenues, type CurvesArgs } from "./token.js";
import { thresholdFor } from "./analysis.js";

export const SETTLEMENT: Record<string, string> = {
  So11111111111111111111111111111111111111112: "SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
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

/**
 * What a route curve D_0..D_kMax says about the route quorum. The curve is exhaustive only when
 * kMax reaches every controller of both legs (`controllers`: the union, an address in both counted
 * once); otherwise "no failure" means "> kMax evaluated", never infinite (audit, JUDGE_PREP §2.11).
 */
export function routeQuorum(depth: number[], size: number, controllers: number): { quorum: number | null; quorumResult: QuorumResult } {
  return { quorum: quorumFromCurve(Float64Array.from(depth), size), quorumResult: classifyQuorum(depth, size, controllers) };
}

export interface RouteDeps {
  cg: CoinGecko; conn: Connection;
  loadSnapshot: (pool: string) => Promise<PoolSnapshot>;
  curves: (a: CurvesArgs) => Promise<{ curves: number[][]; controllers: string[] }>;
}

export interface RouteArgs {
  pool: string; snap: PoolSnapshot; side: Side; eps: number;
  /** sale in sold-token units */
  size: number; soldUsd: number | null; quoteUsd: number | null;
  /** the page's evaluation time (fee decay), required so the route never silently runs on "now" */
  nowSec: number;
  /** the page's reference price for leg 1, quote per sold (e.g. CoinGecko's market price); default pool spot */
  refPrice?: number;
  /** what the tolerance measures on leg 1, as on the page; default all-in */
  epsBasis?: "all-in" | "impact";
  kMax?: number; gridSteps?: number; maxDlmm?: number;
}

/**
 * The scenario the route was computed on, shown with it. Leg 1 (this pool) follows the page: its
 * reference, fee basis and evaluation time. Leg 2 cannot: its venues are read live (not the pinned
 * read), measured all-in against CoinGecko's price of the quote token, and its fees evaluated at the
 * time of that read. `matchesPage` is false whenever leg 2 runs, so the route is labelled as its own scenario.
 */
export interface RouteScenarioInfo {
  reference: "pool" | "market"; refPrice: number; epsBasis: "all-in" | "impact"; evaluatedAtSec: number;
  leg2: null | { reference: "coingecko"; epsBasis: "all-in"; readAt: string };
  matchesPage: boolean; differences: string[];
}

export async function quoteRoute(d: RouteDeps, a: RouteArgs) {
  const kMax = a.kMax ?? 5, N = a.gridSteps ?? 20;
  const b = buildMarket(a.snap, { side: a.side, partition: "address", unknown: "fixed", nowSec: a.nowSec });
  const quoteMint = b.quoteToken.mint, soldMint = b.soldToken.mint;
  const epsBasis = a.epsBasis ?? "all-in";
  // leg 1 on the page's own threshold: its reference and fee basis (analysis.ts thresholdFor)
  const ref1 = a.refPrice ?? b.spotPrice;
  const tau1 = (e: number) => thresholdFor(b, { eps: e, refPrice: ref1, epsBasis });
  const scenario = (leg2: RouteScenarioInfo["leg2"]): RouteScenarioInfo => ({
    reference: a.refPrice === undefined ? "pool" : "market", refPrice: ref1, epsBasis, evaluatedAtSec: a.nowSec, leg2,
    matchesPage: leg2 === null,
    differences: leg2 === null ? [] : [
      `the second leg's venues are read live at ${leg2.readAt.replace("T", " ").slice(0, 19)} UTC, not the pinned read`,
      "the second leg is measured all-in against CoinGecko's price of the quote token" + (epsBasis === "impact" ? " (the page measures price impact only)" : ""),
    ],
  });
  const pad = (w: Float64Array) => Array.from({ length: kMax + 1 }, (_, k) => w[Math.min(k, w.length - 1)]);
  // the pool alone: the full dual curve (k = 0..n) gives the exact quorum, finite or infinite; only the
  // displayed curve is cut at kMax (a quorum read off the cut curve said null, shown as ∞, for Q > kMax)
  const fullDirect = dualDepth(b.market, tau1(a.eps));
  const direct = pad(fullDirect);
  const directResult = classifyQuorum(fullDirect, a.size, b.market.controllers.length);
  const base = {
    pool: a.pool, side: a.side, eps: a.eps, size: a.size, kMax, soldMint, quoteMint,
    quoteSymbol: SETTLEMENT[quoteMint] ?? null, ref1, soldUsd: a.soldUsd, quoteUsd: a.quoteUsd,
    direct: { worstDepth: direct, quorum: directResult.kind === "finite" ? directResult.value : null, quorumResult: directResult },
  };
  if (SETTLEMENT[quoteMint]) return { ...base, scenario: scenario(null), settled: true as const };

  const grid = Array.from({ length: N + 1 }, (_, i) => (a.eps * i) / N);
  const leg1 = grid.map((e1) => pad(dualDepth(b.market, tau1(e1))));
  const leg2ReadAt = new Date().toISOString();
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
    const notEvaluated: QuorumResult = { kind: "not-evaluated", reason: "no supported settlement venue for the quote token" };
    return { ...base, scenario: scenario({ reference: "coingecko", epsBasis: "all-in", readAt: leg2ReadAt }), settled: false as const, noSettlementRoute: true as const, ref2: ref2 ?? null, grid, venues, shared,
      scenarios: { dlmm: { ...r, quorum: null, quorumResult: notEvaluated, basis: "lower-bound" as const }, allVenues: { ...r, quorum: null, quorumResult: notEvaluated, basis: "approximate" as const } },
      leg2: null, note: "No supported settlement route: no modeled venue turns the quote token into SOL, USDC or USDT. This is not a quorum of 0; the route could not be evaluated." };
  }
  const taus2 = grid.map((e1) => ref2 * (1 - eps2Of(a.eps, e1)));
  const [c2dlmm, c2all] = await Promise.all([
    d.curves({ kind: "curves", levels: v.dlmmLevels, mode: "fixed", taus: taus2, kMax }),
    d.curves({ kind: "curves", levels: [...v.dlmmLevels, ...v.otherLevels], mode: "withdrawable", taus: taus2, kMax }),
  ]);
  // leg-1 ids as token.ts names them, so an address in both legs is counted once
  const leg1Ids = b.market.controllers.map((c) => (c.id === "UNATTRIBUTED" ? `unattributed:${a.pool}` : c.id));
  const solve = <B extends "lower-bound" | "approximate">(leg2: { curves: number[][]; controllers: string[] }, basis: B) => {
    const r = combineRoute({ eps: a.eps, grid, leg1, leg2: leg2.curves, ref1, kMax, shared: shared.length });
    return { ...r, ...routeQuorum(r.depth, a.size, new Set([...leg1Ids, ...leg2.controllers]).size), basis };
  };
  const reserve = (m: string) => v.venues.filter((x) => x.model === m).reduce((s, x) => s + (x.reserveUsd ?? 0), 0);
  return {
    ...base, scenario: scenario({ reference: "coingecko", epsBasis: "all-in", readAt: leg2ReadAt }), settled: false as const, noSettlementRoute: false as const, ref2, grid, venues, shared,
    /**
     * the two legs are combined conservatively (see the header). With leg 2 exact (DLMM only) the route
     * depths are lower bounds, so that quorum is at most the true one; with every venue, other AMMs are
     * constant-product approximations that can overstate depth, so that scenario is approximate
     */
    bound: "conservative" as const,
    scenarios: {
      /** leg 2 on Meteora DLMM pools only: exact from chain state, other venues left out (understates depth): a lower bound */
      dlmm: solve(c2dlmm, "lower-bound"),
      /** leg 2 on every modeled venue; other AMMs approximated as constant product, each one withdrawable controller: approximate */
      allVenues: solve(c2all, "approximate"),
    },
    /** leg-2 depth alone at the whole tolerance (ε2 = ε), in quote-token units, both scenarios */
    leg2: { dlmm: c2dlmm.curves[0], allVenues: c2all.curves[0], controllers: c2all.controllers.length, reserveUsd: { dlmmExact: reserve("dlmm-exact"), cpmmApprox: reserve("cpmm-approx"), excluded: reserve("excluded") } },
    note: "The seller picks the split of the tolerance knowing how many withdrawals hit each leg, but not which LPs, on a grid of splits, and leg 2 must absorb the full proceeds at the selected reference price. A seller who must fix the split before any withdrawal can get less. The DLMM-only scenario (leg 2 exact from chain) is a lower bound on route depth; the all-venue scenario approximates other AMMs as constant product and is approximate.",
  };
}

export type QuoteRoute = Awaited<ReturnType<typeof quoteRoute>>;
