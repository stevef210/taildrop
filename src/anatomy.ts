/**
 * Exit Anatomy: the structure of failure for one sale, beyond the single number Q.
 *
 *   - census: how many k-coalitions stop the sale, for k = Q … Q+3 (exact counts, or proven bounds when
 *     the budget runs out), and which wallets are in every failing Q-coalition;
 *   - substitution: how many wallets of the largest-LP stress test's pick must be replaced before the
 *     coalition stops the sale (D(H), exact), with a witness;
 *   - protection (hypothetical): Q if one existing provider could not withdraw, and the fewest providers
 *     whose liquidity would have to stay for the sale to survive any k withdrawals;
 *   - estimate: a Karp–Luby estimate with its standard error, only for levels the census could not settle.
 *
 * Every count is exact arithmetic on the exported bin model (src/engine/failure-compiler.ts). A count is
 * a fraction of modeled coalitions: it says nothing about how likely any withdrawal is.
 * JSON-safe: big integers are decimal strings.
 */
import { census, compileFailure, exactQuorum, largestInventoryCoalition, minProtection, protectionSweep, substitutionDistance, type CensusLevel, type PlainBinMarket } from "./engine/failure-compiler.js";
import { karpLuby } from "./engine/union-estimator.js";
import { dualCurve, depth, proceeds, quorumFromCurve, type Market } from "./engine/quorum.js";

export const ANATOMY_FORMAT = "taildrop-exit-anatomy/1";

export interface AnatomyInput {
  market: PlainBinMarket;
  /** sale size, sold units */
  q: number;
  /** least average net price, quote per sold unit */
  tau: number;
  refPrice: number | null;
  soldUsd: number | null;
  quoteUsd: number | null;
  soldSymbol: string;
  quoteSymbol: string;
  sizeUsd: number | null;
  eps: number;
}

export interface AnatomyOptions {
  /** census nodes across all levels (default 2,000,000) */
  maxNodes?: number;
  /** census wall clock (default 6000 ms) */
  maxMs?: number;
  /** levels after Q (default 3) */
  extra?: number;
  /** Karp–Luby samples for unresolved levels (default 10,000) */
  samples?: number;
  seed?: number;
}

export interface AnatomyWallet { index: number; id: string }

export interface AnatomyLevel {
  k: number;
  total: string;
  status: "exact" | "unresolved";
  failing: string | null;
  lower: string;
  upper: string;
  /** failing ÷ total as a float (display only) */
  fraction: number | null;
  /** wallets in every failing k-coalition */
  common: AnatomyWallet[] | null;
  /** wallets in the most failing k-coalitions: count and share of the failing ones */
  participants: Array<AnatomyWallet & { count: string; share: number }> | null;
  nodes: number;
  ms: number;
  /**
   * only for an unresolved level: a labelled estimate (not a count). lower/upper above then also use the
   * exact per-condition counts the estimator needs (max ≤ union ≤ sum).
   */
  estimate: null | { method: "Karp–Luby–Madras union estimator"; value: number; se: number; samples: number; seed: number; conditions: number; sumCounts: string; maxCount: string } | { method: "Karp–Luby–Madras union estimator"; unavailable: string };
}

const s = (x: bigint) => x.toString();

function toMarket(m: PlainBinMarket): Market {
  return {
    prices: Float64Array.from(m.prices as ArrayLike<number>),
    fixed: Float64Array.from(m.fixed as ArrayLike<number>),
    controllers: m.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins as ArrayLike<number>), caps: Float64Array.from(c.caps as ArrayLike<number>) } })),
  };
}

export function exitAnatomy(input: AnatomyInput, opts: AnatomyOptions = {}) {
  const t0 = Date.now();
  const { market, q, tau } = input;
  const sys = compileFailure(market, q, tau);
  const n = sys.n;
  const w = (i: number): AnatomyWallet => ({ index: i, id: sys.ids[i] });
  const exact = exactQuorum(sys);
  const Q = exact.Q;

  // the floating-point engine's Q on the same market, as a cross-check
  const fm = toMarket(market);
  const engineQ = quorumFromCurve(dualCurve(fm, tau).worstDepth, q);

  const maxNodes = opts.maxNodes ?? 2_000_000, maxMs = opts.maxMs ?? 6000;
  const cen = Q === null || Q === 0 ? null : census(sys, { maxNodes, maxMs, extra: opts.extra ?? 3 });
  const level = (l: CensusLevel): AnatomyLevel => {
    const exactLevel = l.status === "exact" && l.failing !== null;
    let participants: AnatomyLevel["participants"] = null;
    if (exactLevel && l.participation && l.failing! > 0n) {
      const N = l.failing!;
      participants = l.participation.map((c, i) => ({ ...w(i), count: s(c), share: Number(c) / Number(N), c }))
        .filter((x) => x.c > 0n).sort((a, b) => (a.c < b.c ? 1 : a.c > b.c ? -1 : a.index - b.index)).slice(0, 12)
        .map(({ c: _c, ...rest }) => rest);
    }
    let estimate: AnatomyLevel["estimate"] = null;
    let lower = l.lower, upper = l.upper;
    if (!exactLevel) {
      const e = karpLuby(sys, l.k, { samples: opts.samples ?? 10_000, seed: opts.seed ?? 1, maxNodes: 1_000_000 });
      if (e.status === "estimate") {
        // exact per-condition counts are proven bounds too: the union is at least the largest and at most the sum
        if (e.maxCount > lower) lower = e.maxCount;
        if (e.sumCounts < upper) upper = e.sumCounts;
      }
      estimate = e.status === "estimate"
        ? { method: "Karp–Luby–Madras union estimator", value: e.estimate, se: e.se, samples: e.samples, seed: e.seed, conditions: e.conditions, sumCounts: s(e.sumCounts), maxCount: s(e.maxCount) }
        : { method: "Karp–Luby–Madras union estimator", unavailable: e.reason };
    }
    return {
      k: l.k, total: s(l.total), status: l.status, failing: l.failing === null ? null : s(l.failing), lower: s(lower), upper: s(upper),
      fraction: l.failing === null || l.total === 0n ? null : Number(l.failing) / Number(l.total),
      common: exactLevel ? (l.common ?? []).map(w) : null, participants, nodes: l.nodes, ms: l.ms, estimate,
    };
  };

  // D(H) for the largest-LP stress test's Q-coalition
  let substitution = null;
  if (Q !== null && Q >= 1) {
    const H = largestInventoryCoalition(market, Q);
    const d = substitutionDistance(sys, H);
    substitution = {
      heuristic: "the Q wallets with the most sell-side liquidity at bin prices (the largest-LP stress test)",
      k: Q, H: H.map(w), D: d.D, heuristicFails: d.D === 0,
      witness: d.witness ? d.witness.map(w) : null, dropped: d.dropped.map(w), added: d.added.map(w),
    };
  }

  // protection (hypothetical): one provider at a time, and the fewest providers for k = Q … Q+2
  const value = market.controllers.map((c) => { let v = 0; for (let t = 0; t < c.caps.length; t++) v += c.caps[t] * market.prices[c.bins[t]]; return v; });
  let protection = null;
  if (Q !== null && Q >= 1) {
    const sweep = protectionSweep(sys);
    const rankQ = (x: number | null) => (x === null ? Infinity : x);
    const changed = sweep.filter((r) => r.Q !== Q).sort((a, b) => rankQ(b.Q) - rankQ(a.Q) || a.index - b.index);
    const only = (i: number) => {
      const cap = Float64Array.from(fm.fixed);
      const c = market.controllers[i];
      for (let t = 0; t < c.caps.length; t++) cap[c.bins[t]] += c.caps[t];
      const pr = proceeds(cap, fm.prices, q);
      const dep = depth(cap, fm.prices, tau);
      return {
        proceeds: pr, proceedsUsd: pr !== null && input.quoteUsd ? pr * input.quoteUsd : null,
        discount: pr !== null && input.refPrice ? 1 - pr / q / input.refPrice : null,
        depth: dep, depthUsd: input.soldUsd ? dep * input.soldUsd : null,
      };
    };
    const rows = changed.map((r) => ({
      ...w(r.index), quorumAfter: r.Q,
      inventoryQuote: value[r.index], inventoryUsd: input.quoteUsd ? value[r.index] * input.quoteUsd : null,
      // with only this provider (and fixed liquidity) left: what the sale gets
      aloneAfterOthersLeave: r.Q === null ? only(r.index) : null,
    }));
    const rank = (i: number) => -rankQ(sweep[i].Q) * 1e6 + i; // most protective first, then by index
    const minimal = [Q, Q + 1, Q + 2].filter((k) => k <= n).map((k) => {
      const m = minProtection(sys, k, { rank, maxIterations: 80, maxNodes: 300_000 });
      return { k, status: m.status, protect: m.protect.map(w), rounds: m.iterations, cuts: m.cuts.length, quorumAfter: m.quorumAfter,
        inventoryUsd: input.quoteUsd ? m.protect.reduce((a, i) => a + value[i], 0) * input.quoteUsd : null };
    });
    protection = {
      hypothetical: true as const,
      unchanged: sweep.length - changed.length,
      rows, minimal,
      caveats: [
        "Hypothetical: protecting a provider means its liquidity could not be withdrawn. That needs the provider's consent.",
        "It has an opportunity cost for the provider, and whether a given Meteora position can be locked this way is not verified here.",
        "Not a cheaper alternative to adding new liquidity: one uses existing liquidity with consent, the other needs new capital.",
      ],
    };
  }

  const levels = cen ? cen.levels.map(level) : [];
  return {
    format: ANATOMY_FORMAT,
    sale: { q, tau, refPrice: input.refPrice, sizeUsd: input.sizeUsd, eps: input.eps, sold: input.soldSymbol, quote: input.quoteSymbol, soldUsd: input.soldUsd, quoteUsd: input.quoteUsd },
    wallets: n,
    conditions: { total: sys.conditions.length, price: sys.conditions.filter((c) => c.kind === "price").length, capacity: sys.conditions.filter((c) => c.kind === "capacity").length },
    arithmetic: { exact: true, decimalScale: sys.scale, note: "integers scaled from the certificate's decimals; no tolerance" },
    quorum: { Q, engineQ, agrees: Q === engineQ, alreadyFails: Q === 0, neverFails: Q === null },
    census: cen ? { maxNodes: cen.budget.maxNodes, maxMs: cen.budget.maxMs, nodes: cen.nodes, ms: cen.ms, levels } : null,
    substitution,
    protection,
    wording: "Counts are fractions of modeled coalitions: every set of k wallets counts once. They are not probabilities, and nothing here predicts a withdrawal.",
    ms: Date.now() - t0,
  };
}

export type ExitAnatomy = ReturnType<typeof exitAnatomy>;

/** The anatomy input of a recorded certificate (examples/<dir>/certificate.json): its market and sale. */
export function anatomyInputFromCertificate(cert: {
  market: PlainBinMarket; claim: { saleSize: number; tau: number; refPrice: number; saleSizeUsd: number | null; eps: number };
  tokens: { sold: { usd: number | null; symbol: string | null }; quote: { usd: number | null; symbol: string | null } };
}): AnatomyInput {
  return {
    market: cert.market, q: cert.claim.saleSize, tau: cert.claim.tau, refPrice: cert.claim.refPrice,
    soldUsd: cert.tokens.sold.usd, quoteUsd: cert.tokens.quote.usd, soldSymbol: cert.tokens.sold.symbol ?? "token", quoteSymbol: cert.tokens.quote.symbol ?? "quote",
    sizeUsd: cert.claim.saleSizeUsd, eps: cert.claim.eps,
  };
}

export const anatomyFromCertificate = (cert: Parameters<typeof anatomyInputFromCertificate>[0], opts: AnatomyOptions = {}) => exitAnatomy(anatomyInputFromCertificate(cert), opts);
