/**
 * Architect: the least protected (non-withdrawable) liquidity to add so that a sale of q within
 * the tolerance survives ANY k controller withdrawals, i.e. R_k ≥ q, so Exit Quorum ≥ k + 1.
 *
 * With b_j ≥ 0 new fixed capacity in candidate bin j (price p_j, weight w_j(λ) = max(0, 1 + λ(p_j − τ))),
 * the duality of docs/METHOD.md §2 gives, for every k,
 *
 *   R_k(b) = min_{λ ∈ Λ'} [ D_k(λ) + Σ_j b_j w_j(λ) ],   D_k(λ) = Σ_j f_j w_j(λ) + Σ_{i>k} v_(i)(λ)
 *
 * where Λ' = {0} ∪ breakpoints of the existing bins and of every candidate bin (the minimum is
 * attained at a breakpoint of the augmented market, all of which are in Λ'; any other λ only
 * gives an upper bound, so requiring it too is harmless). Added capacity is fixed, so the
 * controllers' weighted shares v_i(λ), and therefore the worst coalition at each λ, are unchanged.
 * R_k(b) ≥ q is then linear in b:
 *
 *   minimize Σ_j g_j b_j   s.t.  Σ_j w_j(λ) b_j ≥ q − D_k(λ)  for all λ ∈ Λ',  b ≥ 0
 *
 * with g_j the quote inventory one unit of capacity in bin j needs. Solved by src/engine/lp.ts
 * and then checked by rebuilding the augmented market and recomputing R_k with the dual engine.
 */
import { dualCurve, dualDepth, dualWeight, quorumFromCurve, type Market } from "./quorum.js";
import { solveCover } from "./lp.js";

export interface CandidateBin {
  binId: number;
  netPrice: number;
  /** quote units needed per unit of sold-asset capacity */
  quotePerCapacity: number;
  /** index into market.prices if the bin already has liquidity, else -1 */
  marketIndex: number;
}

export interface Reinforcement {
  status: "already-met" | "optimal" | "infeasible" | "iteration-limit";
  k: number;
  saleSize: number;
  tau: number;
  /** R_k before */
  before: number;
  /** R_k after adding the allocation (recomputed by the dual engine on the augmented market) */
  after: number | null;
  quorumBefore: number | null;
  quorumAfter: number | null;
  /** total quote inventory to add */
  quote: number;
  allocation: Array<{ binId: number; netPrice: number; capacity: number; quote: number }>;
  /** cheapest way using a single bin, and what a uniform spread over the in-band bins costs */
  singleBin: { binId: number; quote: number } | null;
  uniformInBand: { quote: number; bins: number } | null;
  /** cost of reaching the target using each candidate bin alone (null = cannot reach it alone) */
  perBin: Array<{ binId: number; netPrice: number; quote: number | null }>;
  constraints: number;
  pivots: number;
  verified: boolean;
  /** R_k the program aims for: the sale size plus a small margin */
  target: number;
  /** optimality certificate: dual weights y ≥ 0 on the λ constraints, with Σ y·(target − D_k(λ)) = cost */
  dual: Array<{ lambda: number; y: number }>;
  /**
   * The certificate checked here, by weak duality, without trusting the LP's primal: `lowerBound` =
   * Σ y·(target − D_k(λ)) is a lower bound on the cost of ANY placement in the candidate bins that
   * reaches the target, provided y is dual feasible (Σ_λ y·w_j(λ) ≤ g_j for every candidate j, checked
   * with relative slack `maxViolation`). `gap` = (cost − lowerBound) / cost. null when nothing was solved.
   */
  optimality: { lowerBound: number; gap: number; maxViolation: number; proven: boolean } | null;
}

/**
 * Everything about (market, candidates, τ) that does not depend on k or q, computed once and shared
 * by every k: the worst-depth curve, the breakpoints Λ', and at each λ the fixed weighted capacity and
 * the controllers' weighted contributions sorted in descending order (so D_k(λ) is a suffix sum).
 */
export interface ReinforcePrep {
  curve: Float64Array;
  lams: number[];
  fixedW: Float64Array;
  /** per λ: controllers' v_i(λ), descending */
  sortedV: Float64Array[];
}

export function prepareReinforce(m: Market, cands: CandidateBin[], tau: number, curve?: Float64Array): ReinforcePrep {
  const lamSet = new Set<number>([0]);
  for (const p of m.prices) if (p < tau) lamSet.add(1 / (tau - p));
  for (const c of cands) if (c.netPrice < tau) lamSet.add(1 / (tau - c.netPrice));
  const lams = [...lamSet].sort((a, b) => a - b);
  const n = m.controllers.length;
  const fixedW = new Float64Array(lams.length);
  const sortedV = lams.map((lam, l) => {
    let fixed = 0;
    for (let j = 0; j < m.prices.length; j++) if (m.fixed[j] > 0) fixed += m.fixed[j] * weight(m.prices[j], tau, lam);
    fixedW[l] = fixed;
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = m.controllers[i].alloc;
      let s = 0;
      for (let t = 0; t < a.bins.length; t++) s += a.caps[t] * weight(m.prices[a.bins[t]], tau, lam);
      v[i] = s;
    }
    return Float64Array.from(Array.from(v).sort((x, y) => y - x));
  });
  return { curve: curve ?? dualCurve(m, tau).worstDepth, lams, fixedW, sortedV };
}

/** D_k(λ) for every λ of a prep: the same sums, in the same order, as worstWeighted. */
function worstFromPrep(prep: ReinforcePrep, k: number): number[] {
  return prep.lams.map((_, l) => {
    const v = prep.sortedV[l];
    let rest = 0;
    for (let i = Math.min(k, v.length); i < v.length; i++) rest += v[i];
    return prep.fixedW[l] + rest;
  });
}

const weight = dualWeight;

/** D_k(λ) for every λ in `lams`: fixed capacity plus all but the k largest controller contributions. */
export function worstWeighted(m: Market, tau: number, k: number, lams: number[]): number[] {
  const n = m.controllers.length;
  const v = new Float64Array(n);
  return lams.map((lam) => {
    let fixed = 0;
    for (let j = 0; j < m.prices.length; j++) if (m.fixed[j] > 0) fixed += m.fixed[j] * weight(m.prices[j], tau, lam);
    for (let i = 0; i < n; i++) {
      const a = m.controllers[i].alloc;
      let s = 0;
      for (let t = 0; t < a.bins.length; t++) s += a.caps[t] * weight(m.prices[a.bins[t]], tau, lam);
      v[i] = s;
    }
    const sorted = Array.from(v).sort((x, y) => y - x);
    let rest = 0;
    for (let i = Math.min(k, n); i < n; i++) rest += sorted[i];
    return fixed + rest;
  });
}

/** The market with `add[c]` units of fixed capacity in candidate c (merged by bin id, re-sorted by price). */
export function augment(m: Market, binIds: ArrayLike<number>, cands: CandidateBin[], add: ArrayLike<number>): Market {
  type Row = { binId: number; price: number; fixed: number; old: number };
  const rows: Row[] = Array.from(m.prices, (p, j) => ({ binId: binIds[j], price: p, fixed: m.fixed[j], old: j }));
  const byId = new Map(rows.map((r) => [r.binId, r]));
  cands.forEach((c, t) => {
    if (!(add[t] > 0)) return;
    const r = byId.get(c.binId);
    if (r) r.fixed += add[t];
    else { const nr = { binId: c.binId, price: c.netPrice, fixed: add[t], old: -1 }; rows.push(nr); byId.set(c.binId, nr); }
  });
  rows.sort((a, b) => b.price - a.price || a.binId - b.binId);
  const newIdx = new Int32Array(m.prices.length);
  rows.forEach((r, i) => { if (r.old >= 0) newIdx[r.old] = i; });
  return {
    prices: Float64Array.from(rows, (r) => r.price),
    fixed: Float64Array.from(rows, (r) => r.fixed),
    controllers: m.controllers.map((c) => ({ ...c, alloc: { bins: Int32Array.from(c.alloc.bins, (j) => newIdx[j]), caps: c.alloc.caps } })),
  };
}

export function reinforce(
  m: Market, binIds: ArrayLike<number>, cands: CandidateBin[], tau: number, q: number, k: number,
  opts: {
    margin?: number; maxPivots?: number;
    /** shared precompute for this (market, candidates, τ); built here when absent */
    prep?: ReinforcePrep;
    /** recompute the reinforced pool's curve with dualCurve (default) or the coalition-free dualDepth */
    verifyWith?: "dualCurve" | "dualDepth";
  } = {},
): Reinforcement {
  const curve = opts.prep?.curve ?? dualCurve(m, tau).worstDepth;
  const kk = Math.min(k, m.controllers.length);
  const before = curve[kk];
  const target = q * (1 + (opts.margin ?? 1e-7));
  const base = { k, saleSize: q, tau, before, quorumBefore: quorumFromCurve(curve, q), constraints: 0, pivots: 0, target, dual: [] as Array<{ lambda: number; y: number }>, optimality: null };
  if (before >= target) {
    return { ...base, status: "already-met", after: before, quorumAfter: base.quorumBefore, quote: 0, allocation: [], singleBin: null, uniformInBand: null, perBin: [], verified: true };
  }
  // Λ': 0 and every breakpoint of existing and candidate bins
  const prep = opts.prep ?? prepareReinforce(m, cands, tau, curve);
  const lams = prep.lams;
  const D = worstFromPrep(prep, kk);
  const rowsIdx = lams.map((_, l) => l).filter((l) => target - D[l] > 0);
  const W = rowsIdx.map((l) => cands.map((c) => weight(c.netPrice, tau, lams[l])));
  const d = rowsIdx.map((l) => target - D[l]);
  const g = cands.map((c) => c.quotePerCapacity);

  // each bin alone: t_j = max_l d_l / W_lj
  const perBin = cands.map((c, j) => {
    let t = 0;
    for (let r = 0; r < W.length; r++) { if (W[r][j] <= 0) { t = Infinity; break; } t = Math.max(t, d[r] / W[r][j]); }
    return { binId: c.binId, netPrice: c.netPrice, quote: Number.isFinite(t) ? t * g[j] : null };
  });
  const feasibleSingles = perBin.filter((x) => x.quote !== null) as Array<{ binId: number; netPrice: number; quote: number }>;
  const singleBin = feasibleSingles.length ? feasibleSingles.reduce((a, b) => (b.quote < a.quote ? b : a)) : null;
  // uniform spread: equal quote in every candidate bin whose net price is within the tolerance (p ≥ τ)
  const band = cands.map((c, j) => (c.netPrice >= tau ? j : -1)).filter((j) => j >= 0);
  let uniformInBand: Reinforcement["uniformInBand"] = null;
  if (band.length) {
    let t = 0;
    for (let r = 0; r < W.length; r++) { let s = 0; for (const j of band) s += W[r][j] / g[j]; t = Math.max(t, s > 0 ? d[r] / s : Infinity); }
    if (Number.isFinite(t)) uniformInBand = { quote: t * band.length, bins: band.length };
  }

  const lp = solveCover(W, d, g, { maxPivots: opts.maxPivots });
  if (lp.status !== "optimal") {
    return { ...base, status: lp.status, after: null, quorumAfter: null, quote: NaN, allocation: [], singleBin, uniformInBand, perBin, constraints: W.length, pivots: lp.pivots, verified: false };
  }
  const aug = augment(m, binIds, cands, lp.b);
  const afterCurve = opts.verifyWith === "dualDepth" ? dualDepth(aug, tau) : dualCurve(aug, tau).worstDepth;
  const after = afterCurve[kk];
  const allocation = cands.map((c, j) => ({ binId: c.binId, netPrice: c.netPrice, capacity: lp.b[j], quote: lp.b[j] * g[j] }))
    .filter((x) => x.capacity > 1e-12 * q);
  // weak duality, checked here from W, d and g rather than read off the solver: if Σ_r y_r W_rj ≤ g_j
  // for every candidate, no placement in the candidates reaching the target costs less than Σ_r y_r d_r
  let lowerBound = 0, maxViolation = 0;
  for (let r = 0; r < W.length; r++) lowerBound += lp.y[r] * d[r];
  for (let j = 0; j < g.length; j++) {
    let s = 0;
    for (let r = 0; r < W.length; r++) s += lp.y[r] * W[r][j];
    maxViolation = Math.max(maxViolation, s / g[j] - 1);
  }
  const gap = lp.cost > 0 ? Math.max(0, (lp.cost - lowerBound) / lp.cost) : 0;
  return {
    ...base, status: "optimal", after, quorumAfter: quorumFromCurve(afterCurve, q), quote: lp.cost, allocation, singleBin, uniformInBand, perBin,
    constraints: W.length, pivots: lp.pivots, verified: after >= q * (1 - 1e-9),
    dual: rowsIdx.map((l, r) => ({ lambda: lams[l], y: lp.y[r] })).filter((x) => x.y > 0),
    optimality: { lowerBound, gap, maxViolation, proven: maxViolation <= 1e-9 && gap <= 1e-6 },
  };
}
