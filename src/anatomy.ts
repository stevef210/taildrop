/**
 * Exit Anatomy: the structure of failure for one sale, beyond the single number Q.
 *
 *   - census: how many k-coalitions stop the sale, for k = Q … Q+3 (exact counts, or proven bounds when
 *     the budget runs out), and which wallets are in every failing Q-coalition;
 *   - substitution: how many wallets of the largest-LP stress test's pick must be replaced before the
 *     coalition stops the sale (D(H), exact), with a witness;
 *   - protection (hypothetical): Q if one existing provider could not withdraw, and the fewest providers
 *     whose liquidity would have to stay for the sale to survive any k withdrawals;
 *   - dependencies: the wallets in every failing Q-coalition and, for each, the largest coalition size at
 *     which it stays in every failing one, certified from the protection sweep (no census needed);
 *   - relevance: how many controllers can matter at Q at all (the honest denominator beside the fraction);
 *   - estimate (opt-in): a Karp–Luby estimate with its standard error, only for levels the census could not settle.
 *
 * Every stage runs under ONE budget: a shared deadline, the census node pool and a cap on any table's
 * BigInt cells (checked before allocating). Over budget, the result says which stage stopped and keeps
 * the strongest evidence proven so far: exact values, certified intervals, or "not resolved" with bounds.
 *
 * Every count is exact arithmetic on the exported bin model (src/engine/failure-compiler.ts). A count is
 * a fraction of modeled coalitions: it says nothing about how likely any withdrawal is, and it is not
 * comparable across pools.
 * JSON-safe: big integers are decimal strings.
 */
import {
  binom, BudgetExceeded, census, commonDependenciesAt, compileFailure, DEFAULT_MAX_CELLS, essentialThrough, exactQuorum, largestInventoryCoalition, minProtection,
  protectionSweep, relevantAt, substitutionDistance, type Budget, type CensusLevel, type FailureSystem, type PlainBinMarket, type ProtectionSweepRow,
} from "./engine/failure-compiler.js";
import { karpLuby } from "./engine/union-estimator.js";
import { dualCurve, depth, proceeds, quorumFromCurve, type Market } from "./engine/quorum.js";

export const ANATOMY_FORMAT = "taildrop-exit-anatomy/2";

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
  /** census search nodes across all levels (default 2,000,000) */
  maxNodes?: number;
  /**
   * ONE wall clock for every stage (default 6000 ms): compiling, Q, the protection sweep, relevance, the
   * census, the float cross-check, D(H), the minimum protection sets and any estimate. A stage that
   * cannot finish stops and reports what it proved; later stages are skipped once it is spent.
   */
  maxMs?: number;
  /** largest table (BigInt cells) any stage may allocate (default DEFAULT_MAX_CELLS); checked before allocating */
  maxCells?: number;
  /** levels after Q (default 3) */
  extra?: number;
  /**
   * Karp–Luby estimate for unresolved levels: off by default. On the 53-pool cohort it was unavailable on
   * all 24 unresolved levels, so it is opt-in, runs under the same deadline, and is skipped once that is spent.
   */
  estimate?: { samples?: number; seed?: number; maxNodes?: number };
}

export interface AnatomyWallet { index: number; id: string }

export interface AnatomyLevel {
  k: number;
  total: string;
  status: "exact" | "unresolved";
  /** why an unresolved level stopped */
  reason: null | "nodes" | "time" | "memory";
  failing: string | null;
  /** N_k is certainly within [lower, upper] (proven; equal when exact) */
  lower: string;
  upper: string;
  /** failing ÷ total as a float (display only) */
  fraction: number | null;
  /**
   * wallets in every failing k-coalition: from the census when it resolved the level, else certified from
   * the protection sweep (commonDependenciesAt); null when neither is available
   */
  common: AnatomyWallet[] | null;
  commonSource: "census" | "protection sweep" | null;
  /** exact levels: does the census's common set equal the sweep's? (a cross-check; null without the sweep) */
  commonCheck: "agrees" | "differs" | null;
  /** wallets in the most failing k-coalitions: count and share of the failing ones */
  participants: Array<AnatomyWallet & { count: string; share: number }> | null;
  nodes: number;
  ms: number;
  /** only when requested (options.estimate) and only for an unresolved level: a labelled estimate, not a count */
  estimate: null | { method: "Karp–Luby–Madras union estimator"; value: number; se: number; samples: number; seed: number; conditions: number; sumCounts: string; maxCount: string } | { method: "Karp–Luby–Madras union estimator"; unavailable: string };
}

/** One stage of the anatomy under the shared budget. */
export interface AnatomyStage { stage: string; status: "done" | "partial" | "skipped"; ms: number; note?: string }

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
  const maxNodes = opts.maxNodes ?? 2_000_000, maxMs = opts.maxMs ?? 6000, maxCells = opts.maxCells ?? DEFAULT_MAX_CELLS;
  const deadline = t0 + maxMs;
  const budget: Budget = { nodesLeft: maxNodes, deadline, maxCells };
  const stages: AnatomyStage[] = [];
  const spent = () => Date.now() > deadline;
  /** run one stage under the shared budget: skipped once it is spent, "partial" when it stops on BudgetExceeded */
  function stage<T>(name: string, f: () => T): T | null {
    const t = Date.now();
    if (spent()) { stages.push({ stage: name, status: "skipped", ms: 0, note: "the shared budget was already spent" }); return null; }
    try { const v = f(); stages.push({ stage: name, status: "done", ms: Date.now() - t }); return v; }
    catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
      stages.push({ stage: name, status: "partial", ms: Date.now() - t, note: e.message });
      return null;
    }
  }
  const n = market.controllers.length;
  const w = (i: number): AnatomyWallet => ({ index: i, id: market.controllers[i].id });

  const sys: FailureSystem | null = stage("compile", () => compileFailure(market, q, tau, { deadline, maxCells }));
  const Q = sys ? exactQuorum(sys).Q : null;
  const exactKnown = sys !== null;

  // the per-provider protected Q (cheap, O(m n log n)): certifies the wallets every failure needs
  const sweep: ProtectionSweepRow[] | null = sys && Q !== null && Q >= 1 ? stage("protection sweep", () => protectionSweep(sys, deadline)) : null;
  const rel = sys && Q !== null && Q >= 1 ? stage("relevance", () => relevantAt(sys, Q, deadline)) : null;

  // the census gets the shared clock minus a reserve for the stages after it
  const reserve = Math.min(1500, maxMs / 4);
  const cen = sys && Q !== null && Q > 0
    ? stage("census", () => census(sys, { extra: opts.extra ?? 3, budget: { ...budget, deadline: Math.max(Date.now(), deadline - reserve) } }))
    : null;
  if (cen) { budget.nodesLeft = maxNodes - cen.nodes; const st = stages[stages.length - 1]; if (cen.levels.some((l) => l.status === "unresolved")) { st.status = "partial"; st.note = "some levels unresolved: proven bounds only"; } }

  // the floating-point engine's Q on the same market, as a cross-check
  const engineQ = stage("float cross-check", () => quorumFromCurve(dualCurve(toMarket(market), tau).worstDepth, q));

  const level = (l: CensusLevel): AnatomyLevel => {
    const exactLevel = l.status === "exact" && l.failing !== null;
    const fromSweep = sweep ? commonDependenciesAt(sweep, Q, l.k) : null;
    let participants: AnatomyLevel["participants"] = null;
    if (exactLevel && l.participation && l.failing! > 0n) {
      const N = l.failing!;
      participants = l.participation.map((c, i) => ({ ...w(i), count: s(c), share: Number(c) / Number(N), c }))
        .filter((x) => x.c > 0n).sort((a, b) => (a.c < b.c ? 1 : a.c > b.c ? -1 : a.index - b.index)).slice(0, 12)
        .map(({ c: _c, ...rest }) => rest);
    }
    let lower = l.lower, upper = l.upper;
    let common: AnatomyWallet[] | null = null, commonSource: AnatomyLevel["commonSource"] = null, commonCheck: AnatomyLevel["commonCheck"] = null;
    if (exactLevel) {
      common = (l.common ?? []).map(w); commonSource = "census";
      if (fromSweep && l.failing! > 0n) {
        const a = [...(l.common ?? [])].sort((x, y) => x - y).join(","), b = [...fromSweep].sort((x, y) => x - y).join(",");
        commonCheck = a === b ? "agrees" : "differs";
      }
    } else {
      // proven bounds the census did not need: every k-superset of a failing Q-coalition fails, and
      // every failing k-coalition contains the wallets the sweep certifies as essential at k
      if (Q !== null && l.k >= Q) { const lo = binom(n - Q, l.k - Q); if (lo > lower) lower = lo; }
      if (fromSweep) {
        common = fromSweep.map(w); commonSource = "protection sweep";
        const up = binom(n - fromSweep.length, l.k - fromSweep.length);
        if (up < upper) upper = up;
      }
    }
    let estimate: AnatomyLevel["estimate"] = null;
    if (!exactLevel && opts.estimate && sys) {
      const e = karpLuby(sys, l.k, { samples: opts.estimate.samples ?? 10_000, seed: opts.estimate.seed ?? 1, maxNodes: opts.estimate.maxNodes ?? 1_000_000, deadline });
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
      k: l.k, total: s(l.total), status: l.status, reason: l.reason, failing: l.failing === null ? null : s(l.failing), lower: s(lower), upper: s(upper),
      fraction: l.failing === null || l.total === 0n ? null : Number(l.failing) / Number(l.total),
      common, commonSource, commonCheck, participants, nodes: l.nodes, ms: l.ms, estimate,
    };
  };
  const levels = cen ? cen.levels.map(level) : [];

  // the wallets every minimum failure needs, and how long each stays essential (certified without the census)
  const dependencies = sweep && Q !== null && Q >= 1 ? {
    method: "Q with one wallet protected (the protection sweep): failure is monotone, so for Q ≤ k < n a wallet is in every failing k-coalition exactly when Q with it protected exceeds k",
    k: Q,
    wallets: sweep.filter((r) => r.Q === null || r.Q > Q).map((r) => ({ ...w(r.index), protectedQ: r.Q, essentialThrough: essentialThrough(r.Q) }))
      .sort((a, b) => (b.essentialThrough ?? Infinity) - (a.essentialThrough ?? Infinity) || a.index - b.index),
  } : null;

  // the honest denominator at Q: how many controllers can matter at all, and the count among them
  const lq = levels.find((l) => l.k === Q) ?? null;
  const relevance = rel && Q !== null && Q >= 1 ? (() => {
    const total = binom(n, Q), reduced = binom(rel.relevant.length, Q);
    return {
      k: Q, relevant: rel.relevant.length, of: n, liveConditions: rel.liveConditions,
      total: s(total), reducedTotal: s(reduced),
      reducedFraction: lq?.failing != null && reduced > 0n ? Number(BigInt(lq.failing)) / Number(reduced) : null,
      note: "Controllers that can matter at Q have positive weight in a failure condition that Q withdrawals can trip; every failing Q-coalition lies among them. Fractions change when irrelevant wallets are added or an address is split, so they are not comparable across pools, and they are not probabilities.",
    };
  })() : null;

  // D(H) for the largest-LP stress test's Q-coalition
  const substitution = sys && Q !== null && Q >= 1 ? stage("substitution", () => {
    const H = largestInventoryCoalition(market, Q);
    const d = substitutionDistance(sys, H);
    return {
      heuristic: "the Q wallets with the most sell-side liquidity at bin prices (the largest-LP stress test)",
      k: Q, H: H.map(w), D: d.D, heuristicFails: d.D === 0,
      witness: d.witness ? d.witness.map(w) : null, dropped: d.dropped.map(w), added: d.added.map(w),
    };
  }) : null;

  // protection (hypothetical): one provider at a time, and the fewest providers for k = Q … Q+2
  const value = market.controllers.map((c) => { let v = 0; for (let t = 0; t < c.caps.length; t++) v += c.caps[t] * market.prices[c.bins[t]]; return v; });
  let protection = null;
  if (sys && sweep && Q !== null && Q >= 1) {
    const fixed = Float64Array.from(market.fixed as ArrayLike<number>), prices = Float64Array.from(market.prices as ArrayLike<number>);
    const rankQ = (x: number | null) => (x === null ? Infinity : x);
    const changed = sweep.filter((r) => r.Q !== Q).sort((a, b) => rankQ(b.Q) - rankQ(a.Q) || a.index - b.index);
    const only = (i: number) => {
      const cap = Float64Array.from(fixed);
      const c = market.controllers[i];
      for (let t = 0; t < c.caps.length; t++) cap[c.bins[t]] += c.caps[t];
      const pr = proceeds(cap, prices, q);
      const dep = depth(cap, prices, tau);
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
    const tMin = Date.now();
    const minimal = [Q, Q + 1, Q + 2].filter((k) => k <= n).map((k) => {
      const m = spent() ? null : minProtection(sys, k, { rank, maxIterations: 80, maxNodes: 300_000, deadline });
      if (!m) return { k, status: "budget" as const, protect: [], rounds: 0, cuts: 0, quorumAfter: null, inventoryUsd: null };
      return { k, status: m.status, protect: m.protect.map(w), rounds: m.iterations, cuts: m.cuts.length, quorumAfter: m.quorumAfter,
        inventoryUsd: input.quoteUsd ? m.protect.reduce((a, i) => a + value[i], 0) * input.quoteUsd : null };
    });
    const out = minimal.filter((m) => m.status === "budget").length;
    stages.push({ stage: "minimum protection", status: out ? (out === minimal.length && minimal.every((m) => m.rounds === 0) ? "skipped" : "partial") : "done", ms: Date.now() - tMin, ...(out ? { note: `${out} of ${minimal.length} sizes not resolved within the budget` } : {}) });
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
  if (opts.estimate) stages.push({ stage: "estimate", status: spent() ? "partial" : "done", ms: 0, note: "Karp–Luby, opt-in, under the same deadline" });

  const complete = stages.every((x) => x.status === "done");
  return {
    format: ANATOMY_FORMAT,
    status: complete ? "complete" as const : "partial" as const,
    sale: { q, tau, refPrice: input.refPrice, sizeUsd: input.sizeUsd, eps: input.eps, sold: input.soldSymbol, quote: input.quoteSymbol, soldUsd: input.soldUsd, quoteUsd: input.quoteUsd },
    wallets: n,
    conditions: sys ? { total: sys.conditions.length, price: sys.conditions.filter((c) => c.kind === "price").length, capacity: sys.conditions.filter((c) => c.kind === "capacity").length } : null,
    arithmetic: { exact: true, decimalScale: sys?.scale ?? null, note: "integers scaled from the certificate's decimals; no tolerance" },
    quorum: { Q, exact: exactKnown, engineQ, agrees: exactKnown && engineQ !== null ? Q === engineQ : null, alreadyFails: exactKnown && Q === 0, neverFails: exactKnown && Q === null },
    dependencies,
    relevance,
    census: cen ? { maxNodes, maxMs, nodes: cen.nodes, ms: cen.ms, levels } : null,
    substitution,
    protection,
    budget: { maxMs, maxNodes, maxCells, ms: Date.now() - t0, stages },
    wording: "Counts are fractions of modeled coalitions: every set of k wallets counts once. They are not probabilities, they are not comparable across pools (adding irrelevant wallets or splitting an address changes them), and nothing here predicts a withdrawal.",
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
