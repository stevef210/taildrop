/**
 * Independent re-derivation of the Exit Quorum curve for certificate checks.
 *
 * This file imports nothing from the engine. It works on a plain bin market (prices, fixed
 * capacity, per-controller capacity) and computes, from first principles:
 *
 *   depth(c)   = max Σ x_j  s.t. 0 ≤ x_j ≤ c_j,  Σ (p_j − τ) x_j ≥ 0      (average net price ≥ τ)
 *
 * By LP duality, depth(c) = min_{λ≥0} Σ_j c_j · max(0, 1 + λ(p_j − τ)). For a fixed λ the worst
 * k-coalition removes the k controllers with the largest weight w_i(λ) = Σ_j c_ij · g_j(λ), and
 * each coalition's dual is convex piecewise linear in λ with kinks only at λ_j = 1/(τ − p_j)
 * for bins below τ. So the exact worst depth after k withdrawals is
 *
 *   R_k = min over λ ∈ {0} ∪ {λ_j}  of  [ Σ_j T_j g_j(λ) − (sum of the k largest w_i(λ)) ].
 *
 * The primal side (best-price-first fill) and brute force over small coalitions are here too,
 * so a certificate's curve, Q and witness can be checked two different ways.
 */

export interface PlainMarket {
  prices: number[];
  fixed: number[];
  controllers: Array<{ id: string; bins: number[]; caps: number[] }>;
}

/** Same convention as the model: a bin within a RELATIVE 1e-12 below τ counts as at τ (scale-free). */
const AT_TAU_REL = 1e-12;
const atTau = (p: number, tau: number) => p >= tau - AT_TAU_REL * Math.abs(tau);
/** Bin weight 1 + λ(p − τ), with dimensionless float noise below 1e-12 read as 0. */
const weightAt = (p: number, tau: number, lam: number) => {
  if (atTau(p, tau)) return 1 + lam * Math.max(0, p - tau);
  const x = 1 + lam * (p - tau);
  return x > 1e-12 ? x : 0;
};

export function totalCapacity(m: PlainMarket): Float64Array {
  const t = Float64Array.from(m.fixed);
  for (const c of m.controllers) c.bins.forEach((j, i) => { t[j] += c.caps[i]; });
  return t;
}

export function capacityWithout(m: PlainMarket, removed: Iterable<number>): Float64Array {
  const t = totalCapacity(m);
  for (const i of removed) { const c = m.controllers[i]; c.bins.forEach((j, s) => { t[j] = Math.max(0, t[j] - c.caps[s]); }); }
  return t;
}

/** Bin indices in descending net price (does not trust the market to be sorted). */
export function priceOrder(prices: number[]): number[] {
  return prices.map((_, j) => j).sort((a, b) => prices[b] - prices[a]);
}

/** Primal: the most that can be sold best-price-first with average net price ≥ τ. */
export function fillDepth(cap: ArrayLike<number>, prices: number[], tau: number, order = priceOrder(prices)): number {
  let sold = 0, slack = 0;
  for (const j of order) {
    const c = cap[j];
    if (!(c > 0)) continue;
    const p = prices[j];
    if (atTau(p, tau)) { sold += c; slack += c * Math.max(0, p - tau); continue; }
    const take = Math.min(c, slack / (tau - p));
    sold += take; slack -= take * (tau - p);
    if (take < c) break; // every later bin is no better
  }
  return sold;
}

/** Proceeds (quote units) of selling `amount` best-price-first; null when capacity runs out. */
export function fillProceeds(cap: ArrayLike<number>, prices: number[], amount: number, order = priceOrder(prices)): number | null {
  let rem = amount, out = 0;
  for (const j of order) {
    const c = cap[j];
    if (!(c > 0)) continue;
    const take = Math.min(c, rem);
    out += take * prices[j]; rem -= take;
    if (rem <= amount * 1e-12) return out;
  }
  return null;
}

/**
 * Integer-rounding allowance (quote units) for an SDK quote of `amount`, re-derived here: the
 * program moves whole raw units, so each bin the fill crosses can differ from the continuous
 * model by about 2 raw quote units plus 2 raw sold units at that bin's price, and the input is
 * floored to a raw unit. Matters only for dust-sized quotes.
 */
export function quoteRoundingAllowance(cap: ArrayLike<number>, prices: number[], amount: number, soldDecimals: number, quoteDecimals: number, order = priceOrder(prices)): number {
  const rawQ = 10 ** -quoteDecimals, rawS = 10 ** -soldDecimals;
  let rem = amount, total = 0, last = 0;
  for (const j of order) {
    if (rem <= 0) break;
    const c = cap[j];
    if (!(c > 0)) continue;
    rem -= Math.min(c, rem);
    last = prices[j];
    total += 2 * rawQ + 2 * rawS * prices[j];
  }
  return total + rawS * last;
}

/** Exact worst-case depth R_0..R_n by enumerating the dual's breakpoints (see header). */
export function exactCurve(m: PlainMarket, tau: number): { R: Float64Array; argLambda: Float64Array; candidates: number } {
  const n = m.controllers.length;
  const T = totalCapacity(m);
  const lambdas = new Set<number>([0]);
  m.prices.forEach((p, j) => { if (T[j] > 0 && !atTau(p, tau)) lambdas.add(1 / (tau - p)); });
  const R = new Float64Array(n + 1).fill(Infinity), arg = new Float64Array(n + 1);
  const g = new Float64Array(m.prices.length), w = new Float64Array(n);
  for (const lam of lambdas) {
    let total = 0;
    for (let j = 0; j < g.length; j++) {
      const p = m.prices[j];
      g[j] = weightAt(p, tau, lam);
      total += T[j] * g[j];
    }
    for (let i = 0; i < n; i++) { const c = m.controllers[i]; let s = 0; for (let t = 0; t < c.bins.length; t++) s += c.caps[t] * g[c.bins[t]]; w[i] = s; }
    const sorted = Float64Array.from(w).sort().reverse();
    let removed = 0;
    for (let k = 0; k <= n; k++) {
      if (k > 0) removed += sorted[k - 1];
      const v = Math.max(0, total - removed);
      if (v < R[k]) { R[k] = v; arg[k] = lam; }
    }
  }
  return { R, argLambda: arg, candidates: lambdas.size };
}

/** Brute force: least primal depth over every coalition of exactly k controllers (k ≤ 2). */
export function bruteForce(m: PlainMarket, tau: number, k: 1 | 2): number {
  const n = m.controllers.length, order = priceOrder(m.prices), T = totalCapacity(m);
  const sub = (cap: Float64Array, i: number) => { const c = m.controllers[i]; c.bins.forEach((j, s) => { cap[j] = Math.max(0, cap[j] - c.caps[s]); }); };
  const capA = new Float64Array(T.length), cap = new Float64Array(T.length);
  let best = Infinity;
  for (let a = 0; a < n; a++) {
    capA.set(T); sub(capA, a);
    if (k === 1) { best = Math.min(best, fillDepth(capA, m.prices, tau, order)); continue; }
    for (let b = a + 1; b < n; b++) {
      cap.set(capA); sub(cap, b);
      best = Math.min(best, fillDepth(cap, m.prices, tau, order));
    }
  }
  return best;
}

/** Q = min{k : R_k < q − tol}, null when none; tol = 1e-9·q (relative, so scale-free). */
export function quorumOf(R: ArrayLike<number>, q: number): number | null {
  const tol = q * 1e-9;
  for (let k = 0; k < R.length; k++) if (R[k] < q - tol) return k;
  return null;
}

/**
 * The bracket of the dual at one λ after the k largest owner contributions are removed:
 * D_k(λ) = Σ_j T_j g_j(λ) − (sum of the k largest w_i(λ)). R_k is the minimum of this over λ, so
 * D_k(λ) is an upper bound on R_k for every λ ≥ 0 (used to check a reinforcement's dual certificate).
 */
export function bracketAfterTopK(m: PlainMarket, tau: number, k: number, lam: number): number {
  const T = totalCapacity(m);
  const g = m.prices.map((p) => weightAt(p, tau, lam));
  const total = T.reduce((s, t, j) => s + t * g[j], 0);
  const w = m.controllers.map((c) => c.bins.reduce((s, j, t) => s + c.caps[t] * g[j], 0)).sort((a, b) => b - a);
  return Math.max(0, total - w.slice(0, k).reduce((s, x) => s + x, 0));
}
