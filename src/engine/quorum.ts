/**
 * Exit Quorum engine — static independent-bin execution model.
 *
 * A market is a set of price bins (sorted by descending net execution price
 * p_j for the asset being sold) and a set of liquidity controllers. Controller
 * i can withdraw capacity a_ij (base units of the sold asset) from bin j.
 * Fixed capacity f_j cannot be withdrawn under the modeled scenario (locked
 * positions, or unattributed liquidity under the optimistic policy).
 *
 * Executable depth E_eps(S): the largest quantity q that can be sold, filling
 * bins best-price-first, with average net price >= tau = P_ref * (1 - eps),
 * after the controllers in S withdraw.
 *
 * R_k(eps) = min_{|S| <= k} E_eps(S)  (worst-case depth under budget k)
 * Q(q, eps) = min{ k : R_k(eps) < q } (Exit Quorum)
 *
 * R_k is computed exactly for every k at once with the LP-dual breakpoint
 * reduction (see docs/METHOD.md):
 *   E(S) = min_{lambda >= 0} sum_j c_j(S) * max(0, 1 + lambda (p_j - tau))
 * and for fixed lambda the worst k-coalition removes the k largest weighted
 * owner contributions v_i(lambda) = sum_j a_ij w_j(lambda).
 */

export interface SparseAlloc {
  /** bin indices (into Market.prices) */
  bins: Int32Array;
  /** capacity (base units of the sold asset) per listed bin */
  caps: Float64Array;
}

export interface Controller {
  id: string;
  label?: string;
  alloc: SparseAlloc;
}

export interface Market {
  /** net execution price per bin, quote units per base unit, sorted descending */
  prices: Float64Array;
  /** non-withdrawable capacity per bin */
  fixed: Float64Array;
  controllers: Controller[];
}

export interface DualResult {
  /** threshold price tau = refPrice * (1 - eps) */
  tau: number;
  /** worst-case depth for k = 0..n withdrawals */
  worstDepth: Float64Array;
  /** for each k, the indices (into market.controllers) of a worst coalition */
  coalitions: number[][];
  /** number of dual breakpoints evaluated */
  breakpoints: number;
}

/**
 * A bin within this RELATIVE distance below τ counts as at τ. Relative, not absolute, so the result
 * does not depend on the unit prices are quoted in (TD-01: an absolute 1e-12 swallowed whole price
 * ladders when prices were ~1e-11).
 */
export const PRICE_REL_TOL = 1e-12;
/** p counts as at or above τ. */
export const atOrAboveTau = (p: number, tau: number) => p >= tau - PRICE_REL_TOL * Math.abs(tau);
/**
 * Dual bin weight max(0, 1 + λ(p − τ)). The weight is dimensionless, so values below 1e-12 are float
 * noise: at its own breakpoint λ = 1/(τ − p_j) bin j's weight is exactly 0 but evaluates to ~1e-16,
 * which left a phantom depth of ~1e-14 units on pools with nothing executable.
 */
export const DUAL_W_EPS = 1e-12;
export const dualWeight = (p: number, tau: number, lam: number) => { const x = 1 + lam * (p - tau); return x > DUAL_W_EPS ? x : 0; };

export function sparse(entries: Array<[number, number]>): SparseAlloc {
  const filtered = entries.filter(([, c]) => c > 0);
  return {
    bins: Int32Array.from(filtered.map(([b]) => b)),
    caps: Float64Array.from(filtered.map(([, c]) => c)),
  };
}

export function totalCapacity(m: Market): Float64Array {
  const cap = Float64Array.from(m.fixed);
  for (const c of m.controllers) {
    for (let t = 0; t < c.alloc.bins.length; t++) cap[c.alloc.bins[t]] += c.alloc.caps[t];
  }
  return cap;
}

export function capacityWithout(m: Market, removed: Iterable<number>): Float64Array {
  const cap = totalCapacity(m);
  for (const i of removed) {
    const a = m.controllers[i].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] -= a.caps[t];
  }
  for (let j = 0; j < cap.length; j++) if (cap[j] < 0) cap[j] = 0;
  return cap;
}

/**
 * Primal executable depth: max base units sellable with average net price >= tau.
 * Greedy best-price-first fill is optimal because prices are sorted descending,
 * and it coincides with sequential bin-by-bin execution.
 */
export function depth(cap: ArrayLike<number>, prices: ArrayLike<number>, tau: number): number {
  let q = 0;
  let slack = 0;
  for (let j = 0; j < prices.length; j++) {
    const c = cap[j];
    if (!(c > 0)) continue;
    const p = prices[j];
    let take: number;
    if (atOrAboveTau(p, tau)) take = c;
    else take = Math.min(c, Math.max(0, slack / (tau - p)));
    q += take;
    slack += take * (p - tau);
    if (take < c * (1 - 1e-12)) break;
  }
  return q;
}

/** Proceeds (quote units) from selling q, best-price-first; null if capacity is insufficient. */
export function proceeds(cap: ArrayLike<number>, prices: ArrayLike<number>, q: number): number | null {
  let out = 0;
  let rem = q;
  for (let j = 0; j < prices.length && rem > 0; j++) {
    const take = Math.min(cap[j], rem);
    if (take > 0) {
      out += take * prices[j];
      rem -= take;
    }
  }
  return rem > q * 1e-12 ? null : out;
}

/** Execution curve: cumulative (quantity, proceeds, average price) at each bin boundary. */
export function executionCurve(cap: ArrayLike<number>, prices: ArrayLike<number>) {
  const pts: Array<{ q: number; proceeds: number; avgPrice: number; marginalPrice: number }> = [];
  let q = 0;
  let out = 0;
  for (let j = 0; j < prices.length; j++) {
    if (!(cap[j] > 0)) continue;
    q += cap[j];
    out += cap[j] * prices[j];
    pts.push({ q, proceeds: out, avgPrice: out / q, marginalPrice: prices[j] });
  }
  return pts;
}

/** Dual breakpoints Λ = {0} ∪ {1/(tau - p_j) : p_j < tau}. */
export function breakpoints(prices: Float64Array, tau: number): number[] {
  const out = [0];
  for (let j = 0; j < prices.length; j++) {
    const p = prices[j];
    if (!atOrAboveTau(p, tau)) out.push(1 / (tau - p));
  }
  return out;
}

/**
 * Exact worst-case depth for every withdrawal budget k = 0..n via LP duality.
 * Complexity O(L (nnz + n log n)), L <= m + 1.
 */
export function dualCurve(m: Market, tau: number): DualResult {
  const n = m.controllers.length;
  const nb = m.prices.length;
  const lambdas = breakpoints(m.prices, tau);
  const best = new Float64Array(n + 1).fill(Infinity);
  const bestLambda = new Float64Array(n + 1).fill(0);
  const w = new Float64Array(nb);
  const v = new Float64Array(n);
  const suffix = new Float64Array(n + 1);
  // Speed, with bit-identical results: w_j is zero past the last bin with p_j > τ − 1/λ, so a
  // controller whose bins are listed in ascending order can stop there (the skipped terms add
  // exactly +0). Allocations in any other order are summed in full, as before.
  const ascending = m.controllers.map((c) => {
    const b = c.alloc.bins;
    for (let t = 1; t < b.length; t++) if (b[t] <= b[t - 1]) return false;
    return true;
  });

  for (const lam of lambdas) {
    let live = 0; // bins >= live have weight exactly 0
    for (let j = 0; j < nb; j++) {
      w[j] = dualWeight(m.prices[j], tau, lam);
      if (w[j] !== 0) live = j + 1;
    }
    let fixedW = 0;
    for (let j = 0; j < nb; j++) fixedW += m.fixed[j] * w[j];
    for (let i = 0; i < n; i++) {
      const a = m.controllers[i].alloc;
      const bins = a.bins, caps = a.caps;
      let s = 0;
      if (ascending[i]) {
        for (let t = 0; t < bins.length && bins[t] < live; t++) s += caps[t] * w[bins[t]];
      } else {
        for (let t = 0; t < bins.length; t++) s += caps[t] * w[bins[t]];
      }
      v[i] = s;
    }
    // suffix[k] = sum of the n−k smallest v (summed from the small end for accuracy). Only the
    // sorted values matter here, not which controller holds them, so a native numeric sort of the
    // values gives the same sums as sorting controller indices by value.
    v.sort();
    suffix[n] = 0;
    for (let k = n - 1; k >= 0; k--) suffix[k] = suffix[k + 1] + v[n - 1 - k];
    for (let k = 0; k <= n; k++) {
      const val = fixedW + suffix[k];
      if (val < best[k]) {
        best[k] = val;
        bestLambda[k] = lam;
      }
    }
  }

  // Recover a worst coalition for each k: top-k owners at the minimizing lambda.
  // Group ks by lambda to avoid re-sorting per k.
  const coalitions: number[][] = new Array(n + 1);
  const byLambda = new Map<number, number[]>();
  for (let k = 0; k <= n; k++) {
    const key = bestLambda[k];
    if (!byLambda.has(key)) byLambda.set(key, []);
    byLambda.get(key)!.push(k);
  }
  for (const [lam, ks] of byLambda) {
    for (let j = 0; j < nb; j++) {
      w[j] = dualWeight(m.prices[j], tau, lam);
    }
    const vals = m.controllers.map((c, i) => {
      let s = 0;
      for (let t = 0; t < c.alloc.bins.length; t++) s += c.alloc.caps[t] * w[c.alloc.bins[t]];
      return [i, s] as const;
    });
    vals.sort((a, b) => b[1] - a[1]);
    for (const k of ks) coalitions[k] = vals.slice(0, k).map(([i]) => i);
  }

  // Numerical hygiene: depth cannot be negative and must be non-increasing in k.
  for (let k = 0; k <= n; k++) {
    if (best[k] < 0) best[k] = 0;
    if (k > 0 && best[k] > best[k - 1]) best[k] = best[k - 1];
  }
  return { tau, worstDepth: best, coalitions, breakpoints: lambdas.length };
}

/** Bin-major copy of a market's allocations (owner and capacity per bin), built once per market. */
const binMajorCache = new WeakMap<Market, { start: Int32Array; owner: Int32Array; cap: Float64Array }>();
function binMajor(m: Market) {
  let bm = binMajorCache.get(m);
  if (bm) return bm;
  const nb = m.prices.length;
  const start = new Int32Array(nb + 1);
  for (const c of m.controllers) for (let t = 0; t < c.alloc.bins.length; t++) start[c.alloc.bins[t] + 1]++;
  for (let j = 0; j < nb; j++) start[j + 1] += start[j];
  const fill = start.slice(0, nb);
  const owner = new Int32Array(start[nb]);
  const cap = new Float64Array(start[nb]);
  m.controllers.forEach((c, i) => {
    for (let t = 0; t < c.alloc.bins.length; t++) { const e = fill[c.alloc.bins[t]]++; owner[e] = i; cap[e] = c.alloc.caps[t]; }
  });
  bm = { start, owner, cap };
  binMajorCache.set(m, bm);
  return bm;
}

/**
 * The worst-case depth curve of dualCurve, R_k for k = 0..n, without the coalitions, in
 * O(nnz + L·n log n) instead of O(L·nnz). Prices descend, so at each breakpoint λ the bins with
 * non-zero weight are a prefix 0..live−1, and an owner's weighted capacity is
 * v_i(λ) = A_i + λ·B_i with A_i = Σ a_ij and B_i = Σ a_ij (p_j − τ) over that prefix. Visiting the
 * breakpoints by growing prefix adds each allocation entry once.
 *
 * Same minimization as dualCurve, but summed in a different order, so values agree to float
 * rounding (relative ~1e-15), not bit for bit. Use dualCurve where the coalitions or the exact
 * published curve are needed (the headline Q, certificates); this one where only R_k and Q matter
 * across many thresholds (ε grids, reference sensitivity, scenario curves).
 */
export function dualDepth(m: Market, tau: number): Float64Array {
  const n = m.controllers.length;
  const nb = m.prices.length;
  const P = m.prices;
  const lambdas = breakpoints(P, tau);
  const liveOf = (lam: number) => {
    let lo = 0, hi = nb; // first bin with weight 0 (weights do not increase along descending prices)
    while (lo < hi) { const mid = (lo + hi) >> 1; if (dualWeight(P[mid], tau, lam) !== 0) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const live = lambdas.map(liveOf);
  const visit = lambdas.map((_, i) => i).sort((x, y) => live[x] - live[y]);
  const { start, owner, cap } = binMajor(m);
  const A = new Float64Array(n), B = new Float64Array(n);
  let fA = 0, fB = 0, at = 0;
  const best = new Float64Array(n + 1).fill(Infinity);
  const v = new Float64Array(n);
  const suffix = new Float64Array(n + 1);
  for (const li of visit) {
    const lam = lambdas[li];
    for (; at < live[li]; at++) {
      const d = P[at] - tau;
      fA += m.fixed[at]; fB += m.fixed[at] * d;
      for (let e = start[at]; e < start[at + 1]; e++) { A[owner[e]] += cap[e]; B[owner[e]] += cap[e] * d; }
    }
    const fx = fA + lam * fB;
    const fixedW = fx > 0 ? fx : 0;
    for (let i = 0; i < n; i++) { const x = A[i] + lam * B[i]; v[i] = x > 0 ? x : 0; }
    v.sort();
    suffix[n] = 0;
    for (let k = n - 1; k >= 0; k--) suffix[k] = suffix[k + 1] + v[n - 1 - k];
    for (let k = 0; k <= n; k++) { const val = fixedW + suffix[k]; if (val < best[k]) best[k] = val; }
  }
  for (let k = 0; k <= n; k++) {
    if (best[k] < 0) best[k] = 0;
    if (k > 0 && best[k] > best[k - 1]) best[k] = best[k - 1];
  }
  return best;
}

/** Exit Quorum from a worst-depth curve. Returns null for "no admissible withdrawal set causes failure". */
export function quorumFromCurve(worstDepth: Float64Array, q: number, relTol = 1e-9): number | null {
  const tol = q * relTol;
  for (let k = 0; k < worstDepth.length; k++) if (worstDepth[k] < q - tol) return k;
  return null;
}

/**
 * What a quorum computation established, without overloading `null`:
 *  - finite: the fewest withdrawals that make the sale fail is `value`
 *  - infinite: the curve covers every controller (`controllers` of them) and no coalition makes the sale fail
 *  - beyond-budget: no failure within the budgets evaluated (k = 0..evaluatedThrough), and the curve
 *    stops before every controller is removed, so Q > evaluatedThrough; it may still be finite
 *  - not-evaluated: no curve was computed (`reason`)
 */
export type QuorumResult =
  | { kind: "finite"; value: number }
  | { kind: "infinite"; controllers: number }
  | { kind: "beyond-budget"; evaluatedThrough: number }
  | { kind: "not-evaluated"; reason: string };

/**
 * Classify a worst-depth curve R_0..R_K for a sale of q. `controllers` is how many controllers an
 * adversary could withdraw in total; the curve is exhaustive when K ≥ controllers (every one of them
 * removable at the last budget), and only then can "no failure" mean infinite. Pass null when the
 * count is unknown: "no failure" is then always beyond-budget.
 */
export function classifyQuorum(worstDepth: ArrayLike<number>, q: number, controllers: number | null, relTol = 1e-9): QuorumResult {
  const Q = quorumFromCurve(Float64Array.from(worstDepth), q, relTol);
  if (Q !== null) return { kind: "finite", value: Q };
  const K = worstDepth.length - 1;
  if (controllers !== null && K >= controllers) return { kind: "infinite", controllers };
  return { kind: "beyond-budget", evaluatedThrough: K };
}

/** Exhaustive enumeration for small markets — reference implementation for tests. */
export function enumerateWorst(m: Market, tau: number): Float64Array {
  const n = m.controllers.length;
  if (n > 20) throw new Error("enumeration limited to n <= 20");
  const out = new Float64Array(n + 1).fill(Infinity);
  for (let mask = 0; mask < 1 << n; mask++) {
    const removed: number[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) removed.push(i);
    const d = depth(capacityWithout(m, removed), m.prices, tau);
    if (d < out[removed.length]) out[removed.length] = d;
  }
  return out;
}

/**
 * Greedy marginal removal: each step removes the controller whose exit lowers
 * executable depth the most. A strong heuristic (it matched the exact quorum in
 * 97 % of audited cases) but with no worst-case guarantee — the exact dual curve
 * is a lower bound on it at every k.
 */
export function greedyCurve(m: Market, tau: number, maxK = m.controllers.length): Float64Array {
  const cap = totalCapacity(m);
  const removed = new Set<number>();
  const out = [depth(cap, m.prices, tau)];
  const tmp = new Float64Array(cap.length);
  for (let k = 1; k <= Math.min(maxK, m.controllers.length); k++) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < m.controllers.length; i++) {
      if (removed.has(i)) continue;
      const a = m.controllers[i].alloc;
      if (!a.bins.length) continue;
      tmp.set(cap);
      for (let t = 0; t < a.bins.length; t++) tmp[a.bins[t]] = Math.max(0, tmp[a.bins[t]] - a.caps[t]);
      const d = depth(tmp, m.prices, tau);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) break;
    removed.add(best);
    const a = m.controllers[best].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out.push(bestD);
  }
  return Float64Array.from(out);
}

/**
 * Conventional stress baseline: remove the k controllers with the largest
 * total quote value (the "largest LPs" heuristic used by typical dashboards).
 */
export function largestByValueCurve(m: Market, tau: number, maxK = m.controllers.length): Float64Array {
  const value = m.controllers.map((c, i) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) s += c.alloc.caps[t] * m.prices[c.alloc.bins[t]];
    return [i, s] as const;
  });
  value.sort((a, b) => b[1] - a[1]);
  const out = new Float64Array(Math.min(maxK, m.controllers.length) + 1);
  const cap = totalCapacity(m);
  out[0] = depth(cap, m.prices, tau);
  for (let k = 1; k < out.length; k++) {
    const a = m.controllers[value[k - 1][0]].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out[k] = depth(cap, m.prices, tau);
  }
  return out;
}

/**
 * Remove controllers in one fixed order (highest score first) and record the depth after each removal.
 * The shared core of the one-shot ranking baselines below: each ranks once and never re-ranks.
 */
export function rankedRemovalCurve(m: Market, tau: number, score: ArrayLike<number>, maxK = m.controllers.length): Float64Array {
  const order = m.controllers.map((_, i) => i).sort((a, b) => score[b] - score[a] || a - b);
  const out = new Float64Array(Math.min(maxK, m.controllers.length) + 1);
  const cap = totalCapacity(m);
  out[0] = depth(cap, m.prices, tau);
  for (let k = 1; k < out.length; k++) {
    const a = m.controllers[order[k - 1]].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out[k] = depth(cap, m.prices, tau);
  }
  return out;
}

/** Baseline (a): rank by quote value held in bins priced at or above τ (the acceptable band). */
export function inBandValueScores(m: Market, tau: number): Float64Array {
  return Float64Array.from(m.controllers, (c) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) { const p = m.prices[c.alloc.bins[t]]; if (atOrAboveTau(p, tau)) s += c.alloc.caps[t] * p; }
    return s;
  });
}

/** Baseline (b): rank by executable token capacity in bins priced at or above τ. */
export function inBandCapacityScores(m: Market, tau: number): Float64Array {
  return Float64Array.from(m.controllers, (c) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) if (atOrAboveTau(m.prices[c.alloc.bins[t]], tau)) s += c.alloc.caps[t];
    return s;
  });
}

/** Baseline (c): rank once by the depth each controller's solo withdrawal removes. */
export function soloImpactScores(m: Market, tau: number): Float64Array {
  const T = totalCapacity(m), R0 = depth(T, m.prices, tau), tmp = new Float64Array(T.length);
  return Float64Array.from(m.controllers, (c) => {
    tmp.set(T);
    for (let t = 0; t < c.alloc.bins.length; t++) tmp[c.alloc.bins[t]] = Math.max(0, tmp[c.alloc.bins[t]] - c.alloc.caps[t]);
    return R0 - depth(tmp, m.prices, tau);
  });
}

/** Price-aware one-shot baselines. Heuristics: the exact dual curve is a lower bound on each at every k. */
export const inBandValueCurve = (m: Market, tau: number, maxK?: number) => rankedRemovalCurve(m, tau, inBandValueScores(m, tau), maxK);
export const inBandCapacityCurve = (m: Market, tau: number, maxK?: number) => rankedRemovalCurve(m, tau, inBandCapacityScores(m, tau), maxK);
export const soloImpactCurve = (m: Market, tau: number, maxK?: number) => rankedRemovalCurve(m, tau, soloImpactScores(m, tau), maxK);

/** Herfindahl–Hirschman index of controller quote value (0..10000). Fixed capacity excluded. */
export function hhi(m: Market): number {
  const vals = m.controllers.map((c) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) s += c.alloc.caps[t] * m.prices[c.alloc.bins[t]];
    return s;
  });
  const tot = vals.reduce((a, b) => a + b, 0);
  if (tot <= 0) return 0;
  return vals.reduce((a, v) => a + (100 * v / tot) ** 2, 0);
}

/** Convenience: full analysis at one (eps, reference) setting. */
export function analyze(m: Market, refPrice: number, eps: number) {
  const tau = refPrice * (1 - eps);
  const dual = dualCurve(m, tau);
  const naive = largestByValueCurve(m, tau, Math.min(m.controllers.length, 50));
  return { tau, dual, naive };
}
