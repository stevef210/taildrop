/**
 * TailDrop Architect for one pool: the least protected (locked) liquidity to add, and where,
 * so that a sale survives any k controller withdrawals: k = 1…kMax (the frontier), the budgets
 * around Exit Quorum (targets), and on request every k up to n (the cost curve A(k)). See src/engine/architect.ts
 * for the linear program and docs/METHOD.md §4c for the derivation.
 */
import type { BuiltMarket } from "./model/build.js";
import { reinforce, prepareReinforce, type CandidateBin } from "./engine/architect.js";
import { quorumFromCurve } from "./engine/quorum.js";

/** Meteora DLMM positions span at most this many bins (wider ranges need several positions). */
export const POSITION_MAX_BINS = 70;

/**
 * Candidate bins for added liquidity: from the active bin outward while the net price stays at or
 * above `floor` × τ. The default, 1, keeps every added unit inside the tolerance band, so it is sold
 * at an acceptable price. Below τ, capacity is cheaper per unit and still counts toward the average
 * (surplus from better bins pays for it), so a lower floor lowers the cost, and with no floor the
 * program would prefer near-worthless bins far below spot; the floor makes that choice explicit.
 */
export function candidateBins(built: BuiltMarket, tau: number, floor = 1, maxBins = 2000): CandidateBin[] {
  const grid = built.grid(maxBins);
  const out: CandidateBin[] = [];
  for (const g of grid) {
    if (g.netPrice < tau * floor * (1 - 1e-12)) break;
    // quote added to a bin that holds shares but no quote would be partly the existing LPs' (shares are
    // minted by value), so it would not all stay locked: not a place the program can put protected quote
    if (g.quoteDepositShared) continue;
    out.push({ binId: g.binId, netPrice: g.netPrice, quotePerCapacity: g.quotePerCapacity, marketIndex: g.marketIndex });
  }
  return out;
}

/**
 * The budgets worth showing when Exit Quorum Q is finite: Q − 1 (the most the sale survives today),
 * Q (the first budget that needs reinforcement), Q + 1, Q + 3, and n (every modeled controller
 * withdraws), capped at n. Empty when no withdrawals can stop the sale.
 */
export function targetBudgets(quorum: number | null, controllers: number): number[] {
  if (quorum === null) return [];
  const ks = [quorum - 1, quorum, quorum + 1, quorum + 3, controllers].filter((k) => k >= 0 && k <= controllers);
  return [...new Set(ks)].sort((a, b) => a - b);
}

export interface DesignOptions {
  /** extra budgets to solve (on demand), besides kMax's frontier and the default targets */
  ks?: number[];
  /** also solve every k from max(0, Q − 1) to n: the resilience cost curve A(k) */
  curve?: boolean;
  /**
   * Capacity buffer: also solve the target budgets for a sale this much larger (0.05 = +5%), each
   * re-optimised for the larger sale rather than the unbuffered cost scaled up. A planning margin on
   * the sale, unrelated to the solver's own numerical margin (engine target = sale × (1 + 1e-7)).
   */
  buffer?: number;
}

/** The largest capacity buffer the Architect accepts: +50% on the sale. */
export const MAX_BUFFER = 0.5;

export function designReinforcement(built: BuiltMarket, tau: number, size: number, kMax = 5, floor = 1, opts: DesignOptions = {}) {
  const cands = candidateBins(built, tau, floor);
  const binIds = built.bins.map((b) => b.binId);
  const n = built.market.controllers.length;
  const spot = built.spotPrice;
  // one curve and one λ table for every k (the LP rows differ only in which controllers are dropped)
  const t00 = performance.now();
  const prep = prepareReinforce(built.market, cands, tau);
  const prepMs = Math.round(performance.now() - t00);
  const quorum = quorumFromCurve(prep.curve, size);
  const solved = new Map<number, ReturnType<typeof stepFor>>();
  const stepFor = (k: number, light: boolean, sz = size) => {
    const t0 = performance.now();
    const r = reinforce(built.market, binIds, cands, tau, sz, k, { prep, verifyWith: light ? "dualDepth" : "dualCurve" });
    const ids = r.allocation.map((a) => a.binId);
    const span = ids.length ? Math.max(...ids) - Math.min(...ids) + 1 : 0;
    return {
      k,
      status: r.status,
      before: r.before,
      after: r.after,
      quorumBefore: r.quorumBefore,
      quorumAfter: r.quorumAfter,
      quote: r.status === "already-met" ? 0 : Number.isFinite(r.quote) ? r.quote : null,
      verified: r.verified,
      /** "dualCurve": the reinforced pool's worst case recomputed with coalitions; "dualDepth": the coalition-free curve */
      verifiedWith: r.status === "optimal" ? (light ? "dualDepth" : "dualCurve") : null,
      optimality: r.optimality,
      allocation: r.allocation.map((a) => ({ ...a, belowSpot: 1 - a.netPrice / spot })),
      binSpan: span,
      positionsNeeded: span ? Math.ceil(span / POSITION_MAX_BINS) : 0,
      singleBin: r.singleBin,
      uniformInBand: r.uniformInBand,
      perBin: light ? [] : r.perBin.slice(0, 60).map((x) => ({ ...x, belowSpot: 1 - x.netPrice / spot })),
      constraints: r.constraints,
      pivots: r.pivots,
      ms: Math.round(performance.now() - t0),
    };
  };
  const solve = (k: number, light = false) => {
    const hit = solved.get(k);
    if (hit && (light || hit.verifiedWith !== "dualDepth")) return hit;
    const s = stepFor(k, light);
    solved.set(k, s);
    return s;
  };
  const frontier = [];
  for (let k = 1; k <= Math.min(kMax, Math.max(1, n)); k++) frontier.push(solve(k));
  const targetKs = [...new Set([...targetBudgets(quorum, n), ...(opts.ks ?? []).filter((k) => Number.isInteger(k) && k >= 0 && k <= n)])].sort((a, b) => a - b);
  const targets = targetKs.map((k) => solve(k));
  let curve: Array<{ k: number; status: string; quote: number | null; verified: boolean; quorumAfter: number | null; bins: number; gap: number | null; ms: number }> | null = null;
  if (opts.curve && quorum !== null) {
    curve = [];
    for (let k = Math.max(0, quorum - 1); k <= n; k++) {
      const s = solve(k, true);
      curve.push({ k, status: s.status, quote: s.quote, verified: s.verified, quorumAfter: s.quorumAfter, bins: s.allocation.length, gap: s.optimality?.gap ?? null, ms: s.ms });
    }
  }
  // the same budgets for a larger sale: prep (the dual curve and λ table) does not depend on the sale size
  const rate = opts.buffer !== undefined && Number.isFinite(opts.buffer) && opts.buffer > 0 ? Math.min(MAX_BUFFER, opts.buffer) : null;
  const buffered = rate === null ? null : (() => {
    const bufSize = size * (1 + rate);
    return { rate, size: bufSize, quorum: quorumFromCurve(prep.curve, bufSize), targets: targetKs.map((k) => stepFor(k, false, bufSize)) };
  })();
  return {
    candidates: cands.length,
    floor,
    bandBelowSpot: cands.length ? 1 - cands[cands.length - 1].netPrice / spot : null,
    controllers: n,
    /** Exit Quorum of the sale on this model (null: no withdrawals can stop it) */
    quorum,
    prepMs,
    frontier,
    /** the default budgets (targetBudgets) plus any asked for with `ks` */
    targets,
    /** A(k) for k = max(0, Q − 1)…n when asked for (`curve`), verified with the coalition-free curve */
    curve,
    /** with `buffer`: the target budgets re-solved for a sale (1 + rate) × size, and Q at that size */
    buffered,
    /** what the number is, and what it is not */
    scope: {
      objective: `Minimum protected quote inventory across the ${cands.length} permitted bins`,
      candidates: "Permitted bins run from the active bin outward on the sale's side while the bin's net price after fees is at or above the threshold τ, so every added unit sells within the tolerance. A bin that holds LP shares but none of the quote token (an active bin holding only the sold token) is left out: a deposit there mints shares by value, so part of the added quote would belong to the bin's existing LPs, who could withdraw it.",
      outsideBand: "The constraint is on the sale's average price, so liquidity in bins below τ also counts (better bins' surplus pays for it) and is cheaper per unit: with those bins allowed the minimum can be lower. It is a minimum over the permitted bins, not over every placement.",
      excluded: [
        "sold-token (base) inventory a deposit into the active bin may need",
        "position accounts, bin-array rent and other account rent",
        "transaction and priority fees",
        "how long the liquidity must stay locked, and what locking it costs its owner",
        "whether anyone can or will deploy it (deployability)",
      ],
      frozen: "Holds against withdrawals in this frozen snapshot. Locking stops withdrawal, not trading: other sellers can trade into the added liquidity first, turning its quote into the sold token, so it is not a guarantee after later trading.",
      optimality: "Feasibility: the reinforced pool's worst case is recomputed and must be at least the sale. Optimality: the solver's dual weights give a lower bound on the cost of any placement in the permitted bins (weak duality, checked here against the constraint matrix); gap = (cost − bound) / cost.",
    },
    assumptions: [
      "Added liquidity is protected: it cannot be withdrawn in the scenario (for example a Meteora position with a lock release point after the sale).",
      "Static snapshot: prices, fees and existing positions are held at their current values; no re-entry or arbitrage during the sale.",
      "Added liquidity is placed only in bins whose net price is within the tolerance, so every added unit is sold at an acceptable price.",
      "Quote inventory per bin is what one unit of sale capacity needs at that bin's price and fee mode; a deposit into the active bin may also need the sold token in the bin's current ratio.",
      "Withdrawals are by the existing controllers; the new liquidity's owner is not counted as a controller.",
    ],
  };
}
