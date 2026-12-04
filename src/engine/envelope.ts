/**
 * Robust Execution Envelope: one tolerance-independent precomputation from which the worst-case
 * depth curve R_k(τ) for ANY threshold τ, and the worst-case proceeds V_k(q) of ANY sale size q,
 * are answered for every withdrawal budget k without re-ranking controllers per query.
 *
 * Nothing here is new mathematics. It is the LP dual already used by dualCurve (quorum.ts)
 * combined with the order-statistics trick of budgeted robust optimisation (Bertsimas & Sim,
 * "The Price of Robustness", 2004: for a fixed dual point the worst budget-k adversary removes the
 * k largest contributions), followed by a change of variable that takes τ out of the ranking.
 *
 * ── Notation ──────────────────────────────────────────────────────────────────────────────────
 * Bins j have net prices p_j (sorted descending), fixed capacity f_j, controller capacity a_ij.
 * For a price level z define, independently of τ,
 *
 *   T_i(z) = Σ_j a_ij (p_j − z)_+          (controller i's "value above z")
 *   T_f(z) = Σ_j f_j  (p_j − z)_+
 *   H_k(z) = T_f(z) + (sum of the n−k SMALLEST T_i(z))    = T_f + Σ_i T_i − (k largest T_i)
 *   A_i    = Σ_j a_ij,   C_k = Σ_j f_j + (sum of the n−k smallest A_i)
 *
 * ── Result A (depth) ─────────────────────────────────────────────────────────────────────────
 * dualCurve evaluates R_k(τ) = min_{λ∈Λ} [Σ_j f_j w_j(λ) + (n−k smallest v_i(λ))] with
 * w_j(λ) = max(0, 1 + λ(p_j − τ)), v_i(λ) = Σ_j a_ij w_j(λ), Λ = {0} ∪ {1/(τ − p_j) : p_j < τ}.
 * For λ > 0 put z = τ − 1/λ (< τ). Then 1 + λ(p − τ) = (p − z)/(τ − z), so
 *   w_j = (p_j − z)_+ / (τ − z),   v_i = T_i(z)/(τ − z),
 * and dividing every contribution by the same positive (τ − z) does not change their ranking.
 * The breakpoint λ = 1/(τ − p_j) is exactly z = p_j, and λ = 0 is z → −∞ where every w_j = 1. So
 *
 *   R_k(τ) = min( C_k ,  min_{z ∈ {p_j : p_j < τ}}  H_k(z) / (τ − z) ).
 *
 * The ranking of controllers now happens once per grid price z, not once per (τ, λ) pair.
 * Restricting to grid prices is exact: for each fixed coalition the dual is convex piecewise
 * linear in λ with kinks only at Λ, so min_S min_λ = min_S min_{λ∈Λ} = min_{λ∈Λ} min_S.
 *
 * Query in O(n log m): for fixed k minimise r(z) = H_k(z)/(τ − z) over grid points z < τ. Let L
 * be the line through (τ, 0) and the optimal point; every allowed point lies on or above L
 * (optimality), every point with z ≥ τ lies above it (L ≤ 0 there, H ≥ 0). So L supports the whole
 * point set and the optimum is attained at a vertex of the LOWER CONVEX HULL of {(z, H_k(z))}.
 * Along a convex chain left of τ, r is quasiconvex (a ratio of a convex non-negative function and
 * a positive affine one), and a flat stretch of r can only occur at its minimum (a flat stretch is
 * a hull segment on a line through (τ, 0), which then supports the hull). So "r decreases to the
 * next vertex" holds on a prefix of the allowed vertices and fails after it: a binary search.
 *
 * Matching dualCurve's conventions: a bin with atOrAboveTau(p_j, τ) gets no breakpoint, so only
 * grid prices with !atOrAboveTau count. Grid prices in the sliver [τ(1 − PRICE_REL_TOL), τ) are
 * excluded but could lie below L, which breaks the hull argument; if any exist for a query the
 * answer falls back to a direct scan over the allowed grid (rows recomputed from the sparse
 * allocations, O(m (nnz + n log n)) — the cost of one dualCurve call). DUAL_W_EPS zeroes a weight
 * (p_j − z)/(τ − z) ≤ 1e-12; here (p_j − z)_+ is used as is, so the two differ by at most
 * 1e-12 × capacity for prices within 1e-12 of each other (below the 1e-9 test tolerance). The
 * same final hygiene is applied: clamp at 0 and make the curve non-increasing in k.
 *
 * ── Result B (proceeds) ──────────────────────────────────────────────────────────────────────
 * The best-price-first proceeds of selling exactly q from capacity c is the LP
 *   P(c, q) = max Σ p_j x_j  s.t. Σ x_j = q, 0 ≤ x_j ≤ c_j,
 * whose dual (z free, the multiplier of Σ x_j = q) is
 *   P(c, q) = min_z g(z),   g(z) = q z + Σ_j c_j (p_j − z)_+ ,   feasible iff q ≤ Σ_j c_j.
 * The worst k-coalition gives (exchanging two minimisations, always valid)
 *   V_k(q) = min_{|S|=k} min_z g_S(z) = min_z [ q z + H_k(z) ].
 * Why the z grid {p_j} suffices (no point below the lowest price or above the highest is needed):
 * g_S is convex piecewise linear with kinks only at bin prices. Above the highest price its slope
 * is q ≥ 0, so nothing beats z = p_max. Below the lowest price its slope is q − Σ_j c_j(S), which
 * is ≤ 0 exactly when the coalition leaves enough capacity; then nothing below beats z = p_min.
 * Hence when q ≤ C_k (= the least capacity any k-coalition leaves) every coalition's minimum is on
 * the grid and the formula is exact. When q > C_k some k-coalition (the k largest A_i) leaves
 * less than q, its dual is unbounded below (z → −∞), the sale cannot be filled, and V_k(q) is
 * reported as null (same 1e-12 relative tolerance as proceeds()). As a check, R_k(τ) ≥ q exactly
 * when q ≤ C_k and V_k(q) ≥ q τ (every k-coalition can sell q at an average ≥ τ).
 * V_k minimises a linear function over the same points, so it is also a hull query: the vertex
 * where the hull's edge slopes cross −q, found by binary search.
 *
 * ── Worst coalitions ─────────────────────────────────────────────────────────────────────────
 * At the minimising z, the k controllers with the largest T_i(z) attain H_k(z) and therefore the
 * bound (dual value = primal value for that coalition); at λ = 0 (z = −∞) rank by A_i instead.
 * Only that one z is re-ranked, from the sparse allocations.
 *
 * ── Cost and storage ─────────────────────────────────────────────────────────────────────────
 * Build: one sweep down the distinct prices. T_i(z) is advanced by T_i += S_i · (z_prev − z), S_i
 * being i's capacity strictly above z (a prefix sum over prices; each step adds non-negative
 * terms, so there is no cancellation), then the n values are sorted once per grid price and
 * prefix-summed from the small end. O(m n log n + nnz) time, about one dualCurve call.
 * Stored: for each k the lower hull vertices (grid index + H value) in CSR typed arrays; at most
 * (n+1)·m vertices (12 bytes each), usually fewer. buildEnvelope refuses markets with
 * (maxK+1)·m above maxCells (default 2e7, ≈ 240 MB worst case); pass a smaller maxK (curve only
 * for k = 0..maxK, as classifyQuorum's beyond-budget case expects) or fall back to dualCurve per τ.
 */
import { atOrAboveTau, type Market } from "./quorum.js";

export interface Envelope {
  /** controllers in the market */
  n: number;
  /** curve computed for k = 0..maxK */
  maxK: number;
  /** distinct bin prices, descending (the z grid) */
  grid: Float64Array;
  /** C_k = Σ fixed + (n−k smallest A_i), k = 0..maxK: the λ = 0 term and the capacity floor */
  C: Float64Array;
  /** CSR over k: hull vertices of k are hullG/hullH[hullStart[k] .. hullStart[k+1]), z descending */
  hullStart: Int32Array;
  /** grid index of each hull vertex */
  hullG: Int32Array;
  /** H_k(z) at each hull vertex */
  hullH: Float64Array;
  /** the market the envelope was built from (for coalition recovery and the fallback scan) */
  market: Market;
}

export interface EnvelopeOptions {
  /** largest budget to precompute (default n) */
  maxK?: number;
  /** refuse to build when (maxK+1)·m exceeds this (default 2e7) */
  maxCells?: number;
}

/** Bytes held by the envelope's own typed arrays (not the market). */
export function envelopeBytes(env: Envelope): number {
  return env.grid.byteLength + env.C.byteLength + env.hullStart.byteLength + env.hullG.byteLength + env.hullH.byteLength;
}

export function buildEnvelope(m: Market, opts: EnvelopeOptions = {}): Envelope {
  const n = m.controllers.length;
  const nb = m.prices.length;
  const maxK = Math.max(0, Math.min(n, opts.maxK ?? n));
  for (let j = 1; j < nb; j++) {
    if (!(m.prices[j] <= m.prices[j - 1])) throw new Error("buildEnvelope: prices must be sorted descending and finite");
  }
  // distinct-price grid
  const binGrid = new Int32Array(nb);
  const gridArr: number[] = [];
  for (let j = 0; j < nb; j++) {
    if (j === 0 || m.prices[j] !== m.prices[j - 1]) gridArr.push(m.prices[j]);
    binGrid[j] = gridArr.length - 1;
  }
  const G = gridArr.length;
  const grid = Float64Array.from(gridArr);
  if ((maxK + 1) * G > (opts.maxCells ?? 2e7)) {
    throw new Error(`buildEnvelope: (maxK+1)·m = ${(maxK + 1) * G} exceeds maxCells; pass a smaller maxK or use dualCurve per τ`);
  }

  // capacity entering at each grid price (CSR by grid index), fixed per grid price, totals A_i
  const fixedG = new Float64Array(G);
  let fixedTotal = 0;
  for (let j = 0; j < nb; j++) { fixedG[binGrid[j]] += m.fixed[j]; fixedTotal += m.fixed[j]; }
  const cnt = new Int32Array(G + 1);
  const A = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = m.controllers[i].alloc;
    for (let t = 0; t < a.bins.length; t++) { cnt[binGrid[a.bins[t]] + 1]++; A[i] += a.caps[t]; }
  }
  for (let g = 0; g < G; g++) cnt[g + 1] += cnt[g];
  const entCtrl = new Int32Array(cnt[G]);
  const entCap = new Float64Array(cnt[G]);
  const fill = cnt.slice(0, G);
  for (let i = 0; i < n; i++) {
    const a = m.controllers[i].alloc;
    for (let t = 0; t < a.bins.length; t++) {
      const p = fill[binGrid[a.bins[t]]]++;
      entCtrl[p] = i;
      entCap[p] = a.caps[t];
    }
  }

  // C_k from A sorted ascending (summed from the small end)
  const As = Float64Array.from(A).sort();
  const prefA = new Float64Array(n + 1);
  for (let r = 0; r < n; r++) prefA[r + 1] = prefA[r] + As[r];
  const C = new Float64Array(maxK + 1);
  for (let k = 0; k <= maxK; k++) C[k] = fixedTotal + prefA[n - k];

  // sweep z down the grid, pushing (z, H_k(z)) onto a lower-hull stack per k
  const T = new Float64Array(n), S = new Float64Array(n);
  let Tf = 0, Sf = 0;
  const sorted = new Float64Array(n), pref = new Float64Array(n + 1);
  const stG: number[][] = Array.from({ length: maxK + 1 }, () => []);
  const stH: number[][] = Array.from({ length: maxK + 1 }, () => []);
  for (let g = 0; g < G; g++) {
    const z = grid[g];
    if (g > 0) {
      const d = grid[g - 1] - z;
      for (let i = 0; i < n; i++) if (S[i] > 0) T[i] += S[i] * d;
      Tf += Sf * d;
    }
    sorted.set(T);
    sorted.sort();
    for (let r = 0; r < n; r++) pref[r + 1] = pref[r] + sorted[r];
    for (let k = 0; k <= maxK; k++) {
      const h = Tf + pref[n - k];
      const sg = stG[k], sh = stH[k];
      // points arrive with z descending: the lower hull turns clockwise, pop on a non-right turn
      let len = sg.length;
      while (len >= 2) {
        const ox = grid[sg[len - 2]], oy = sh[len - 2], ax = grid[sg[len - 1]], ay = sh[len - 1];
        if ((ax - ox) * (h - oy) - (ay - oy) * (z - ox) >= 0) { sg.pop(); sh.pop(); len--; } else break;
      }
      sg.push(g);
      sh.push(h);
    }
    for (let e = cnt[g]; e < cnt[g + 1]; e++) S[entCtrl[e]] += entCap[e];
    Sf += fixedG[g];
  }

  const hullStart = new Int32Array(maxK + 2);
  for (let k = 0; k <= maxK; k++) hullStart[k + 1] = hullStart[k] + stG[k].length;
  const hullG = new Int32Array(hullStart[maxK + 1]);
  const hullH = new Float64Array(hullStart[maxK + 1]);
  for (let k = 0; k <= maxK; k++) { hullG.set(stG[k], hullStart[k]); hullH.set(stH[k], hullStart[k]); }
  return { n, maxK, grid, C, hullStart, hullG, hullH, market: m };
}

/** First grid index whose price is strictly below τ in dualCurve's sense (!atOrAboveTau). */
function allowedFrom(env: Envelope, tau: number): number {
  let lo = 0, hi = env.grid.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (atOrAboveTau(env.grid[mid], tau)) lo = mid + 1; else hi = mid; }
  return lo;
}

/** First grid index with price < τ. */
function belowFrom(env: Envelope, tau: number): number {
  let lo = 0, hi = env.grid.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (env.grid[mid] >= tau) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Minimum over the allowed hull vertices of k of H/(τ − z): value and grid index (−1 if none). */
function hullDepthK(env: Envelope, tau: number, k: number, gCut: number): { val: number; g: number } {
  const { hullStart, hullG, hullH, grid } = env;
  const e = hullStart[k + 1];
  // vertices are stored z-descending, so grid index ascends: allowed ones are a suffix
  let lo = hullStart[k], hi = e;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (hullG[mid] < gCut) lo = mid + 1; else hi = mid; }
  if (lo >= e) return { val: Infinity, g: -1 };
  const r = (v: number) => hullH[v] / (tau - grid[hullG[v]]);
  // first v in [lo, e-1] with v == e-1 or r(v+1) >= r(v)
  let a = lo, b = e - 1;
  while (a < b) { const mid = (a + b) >> 1; if (r(mid + 1) < r(mid)) a = mid + 1; else b = mid; }
  return { val: r(a), g: hullG[a] };
}

/**
 * H_k(z_g) for k = 0..maxK at one grid price, recomputed from the sparse allocations
 * (O(nnz + n log n)); also used to re-rank controllers for coalition recovery.
 */
export function controllerValuesAt(env: Envelope, g: number): { T: Float64Array; Tf: number } {
  const m = env.market, z = env.grid[g];
  const T = new Float64Array(env.n);
  for (let i = 0; i < env.n; i++) {
    const a = m.controllers[i].alloc;
    let s = 0;
    for (let t = 0; t < a.bins.length; t++) { const p = m.prices[a.bins[t]]; if (p > z) s += a.caps[t] * (p - z); }
    T[i] = s;
  }
  let Tf = 0;
  for (let j = 0; j < m.prices.length; j++) { const p = m.prices[j]; if (p > z) Tf += m.fixed[j] * (p - z); }
  return { T, Tf };
}

function rowH(env: Envelope, g: number, out: Float64Array) {
  const { T, Tf } = controllerValuesAt(env, g);
  T.sort();
  const n = env.n;
  let acc = 0;
  const pref = new Float64Array(n + 1);
  for (let r = 0; r < n; r++) { acc += T[r]; pref[r + 1] = acc; }
  for (let k = 0; k <= env.maxK; k++) out[k] = Tf + pref[n - k];
}

function hygiene(best: Float64Array) {
  for (let k = 0; k < best.length; k++) {
    if (best[k] < 0) best[k] = 0;
    if (k > 0 && best[k] > best[k - 1]) best[k] = best[k - 1];
  }
}

export interface EnvelopeDepth {
  tau: number;
  /** R_k(τ), k = 0..maxK, with dualCurve's hygiene (≥ 0, non-increasing) */
  worstDepth: Float64Array;
  /** grid index of the minimising z per k; −1 means λ = 0 (rank by total capacity) */
  argGrid: Int32Array;
  /** true when the query took the direct-scan fallback (grid prices within PRICE_REL_TOL below τ) */
  scanned: boolean;
}

/** Direct scan over every allowed grid price (no hull): reference path and sliver fallback. */
export function envelopeDepthScan(env: Envelope, tau: number): EnvelopeDepth {
  if (!Number.isFinite(tau)) throw new Error("envelopeDepth: tau must be finite");
  const K = env.maxK;
  const best = Float64Array.from(env.C);
  const arg = new Int32Array(K + 1).fill(-1);
  const row = new Float64Array(K + 1);
  for (let g = allowedFrom(env, tau); g < env.grid.length; g++) {
    rowH(env, g, row);
    const d = tau - env.grid[g];
    for (let k = 0; k <= K; k++) { const v = row[k] / d; if (v < best[k]) { best[k] = v; arg[k] = g; } }
  }
  hygiene(best);
  return { tau, worstDepth: best, argGrid: arg, scanned: true };
}

/** R_k(τ) for k = 0..maxK with the minimising z per k. O(n log m) unless the sliver fallback applies. */
export function envelopeDepthArg(env: Envelope, tau: number): EnvelopeDepth {
  if (!Number.isFinite(tau)) throw new Error("envelopeDepth: tau must be finite");
  const gCut = allowedFrom(env, tau);
  if (belowFrom(env, tau) < gCut) return envelopeDepthScan(env, tau);
  const K = env.maxK;
  const best = Float64Array.from(env.C);
  const arg = new Int32Array(K + 1).fill(-1);
  for (let k = 0; k <= K; k++) {
    const { val, g } = hullDepthK(env, tau, k, gCut);
    if (val < best[k]) { best[k] = val; arg[k] = g; }
  }
  hygiene(best);
  return { tau, worstDepth: best, argGrid: arg, scanned: false };
}

/** Worst-case executable depth R_k(τ), k = 0..maxK — equal to dualCurve(m, τ).worstDepth. */
export function envelopeDepth(env: Envelope, tau: number): Float64Array {
  return envelopeDepthArg(env, tau).worstDepth;
}

/** V_k(q) for one k: minimum over hull vertices of q z + H_k(z), with its grid index. */
function hullProceedsK(env: Envelope, q: number, k: number): { val: number; g: number } {
  const { hullStart, hullG, hullH, grid } = env;
  const f = (v: number) => q * grid[hullG[v]] + hullH[v];
  // along a convex chain a linear objective is unimodal: find the first v where it stops decreasing
  let a = hullStart[k], b = hullStart[k + 1] - 1;
  while (a < b) { const mid = (a + b) >> 1; if (f(mid + 1) < f(mid)) a = mid + 1; else b = mid; }
  return { val: f(a), g: hullG[a] };
}

function proceedsFeasible(env: Envelope, q: number, k: number) {
  return !(q - env.C[k] > q * 1e-12);
}

/**
 * Worst-case proceeds (quote units) of selling exactly q after the worst k-coalition withdraws,
 * k = 0..maxK. Returns a plain array: null where some k-coalition leaves less than q (q > C_k,
 * the sale cannot be filled), matching proceeds()'s null. O(n log m).
 */
export function worstProceeds(env: Envelope, q: number): Array<number | null> {
  if (!(q >= 0) || !Number.isFinite(q)) throw new Error("worstProceeds: q must be a finite non-negative number");
  const out: Array<number | null> = new Array(env.maxK + 1);
  for (let k = 0; k <= env.maxK; k++) out[k] = proceedsFeasible(env, q, k) ? hullProceedsK(env, q, k).val : null;
  return out;
}

/** The k controllers ranked largest at grid price g (g = −1: by total capacity, the λ = 0 point). */
export function worstCoalitionAt(env: Envelope, k: number, g: number): number[] {
  let score: Float64Array;
  if (g < 0) {
    score = new Float64Array(env.n);
    env.market.controllers.forEach((c, i) => { let s = 0; for (let t = 0; t < c.alloc.caps.length; t++) s += c.alloc.caps[t]; score[i] = s; });
  } else score = controllerValuesAt(env, g).T;
  const idx = Array.from({ length: env.n }, (_, i) => i).sort((x, y) => score[y] - score[x]);
  return idx.slice(0, k);
}

/** A worst k-coalition for depth at τ (attains R_k(τ)). */
export function worstCoalitionForDepth(env: Envelope, tau: number, k: number): number[] {
  if (k < 0 || k > env.maxK) throw new Error("k out of range");
  const gCut = allowedFrom(env, tau);
  let g: number;
  if (belowFrom(env, tau) < gCut) g = envelopeDepthScan(env, tau).argGrid[k];
  else { const h = hullDepthK(env, tau, k, gCut); g = h.val < env.C[k] ? h.g : -1; }
  return worstCoalitionAt(env, k, g);
}

/**
 * A worst k-coalition for selling q: it attains V_k(q); when q > C_k it is the k largest total
 * capacities, which leave too little to fill the sale.
 */
export function worstCoalitionForProceeds(env: Envelope, q: number, k: number): number[] {
  if (k < 0 || k > env.maxK) throw new Error("k out of range");
  return worstCoalitionAt(env, k, proceedsFeasible(env, q, k) ? hullProceedsK(env, q, k).g : -1);
}
