/**
 * Fractional joint liquidity repair (prototype; nothing in src/ imports it).
 *
 * Make a sale survive ANY k controller withdrawals by
 *   - protecting a fraction y_i ∈ [0, 1] of existing provider i's liquidity (it stays in the pool), and/or
 *   - adding new protected capacity d_j ≥ 0 in candidate bins (the Architect's lever),
 * at least cost. The failure conditions are those of src/engine/failure-compiler.ts, in floating point:
 *   price condition at bin price z < τ:  Σ_{i∈S} T_i(z) > T_f(z) + Σ_i T_i(z) − q(τ − z),
 *   capacity condition:                  Σ_{i∈S} A_i   > F + Σ_i A_i − q,
 * with T_i(z) = Σ_j a_ij (p_j − z)₊. Protection scales provider i's withdrawable part to (1 − y_i);
 * a deposit d_j at price p_j raises the right-hand side by (p_j − z)₊ d_j (price) or d_j (capacity).
 * Surviving every k-coalition is TopSum_k((1 − y) ∘ w_ℓ) ≤ b_ℓ + g_ℓ·d for every condition ℓ, i.e.
 *
 *   Σ_{i∈S} w_ℓi y_i + g_ℓ·d ≥ Σ_{i∈S} w_ℓi − b_ℓ     for every ℓ and every |S| = k,
 *
 * a linear program with exponentially many rows. It is solved by cutting planes: solve on the cuts so
 * far, add the most violated cut of every condition (S = the k largest (1 − y_i) w_ℓi), repeat. The LP
 * on a subset of the rows is a relaxation, so when the oracle finds no violated cut the solution is
 * optimal for the full program; the dual of the last relaxation is returned as the certificate.
 *
 * Costs are in the quote token: protecting y_i of provider i costs y_i × (its sell-side value
 * Σ_j a_ij p_j), a deposit d_j costs d_j × quotePerCapacity_j. The two are NOT comparable prices: one
 * needs the provider's consent and has an opportunity cost for it, the other needs new capital.
 */
import type { PlainBinMarket } from "../../src/engine/failure-compiler.js";

export interface Condition { kind: "price" | "capacity"; z: number | null; w: Float64Array; b: number }

/** The failure conditions in floating point, every one (none dropped). */
export function conditions(m: PlainBinMarket, q: number, tau: number): Condition[] {
  const n = m.controllers.length, P = m.prices.length;
  const out: Condition[] = [];
  const cap = new Float64Array(n);
  let F = 0;
  for (let j = 0; j < P; j++) F += m.fixed[j];
  m.controllers.forEach((c, i) => { for (let t = 0; t < c.caps.length; t++) cap[i] += c.caps[t]; });
  out.push({ kind: "capacity", z: null, w: cap, b: F + cap.reduce((a, x) => a + x, 0) - q });
  const zs = [...new Set(Array.from(m.prices as ArrayLike<number>))].filter((z) => z < tau).sort((a, b) => b - a);
  for (const z of zs) {
    const w = new Float64Array(n);
    m.controllers.forEach((c, i) => { for (let t = 0; t < c.caps.length; t++) w[i] += c.caps[t] * Math.max(0, m.prices[c.bins[t]] - z); });
    let Tf = 0;
    for (let j = 0; j < P; j++) Tf += m.fixed[j] * Math.max(0, m.prices[j] - z);
    out.push({ kind: "price", z, w, b: Tf + w.reduce((a, x) => a + x, 0) - q * (tau - z) });
  }
  return out;
}

const topK = (v: ArrayLike<number>, k: number) => Array.from({ length: v.length }, (_, i) => i).sort((a, b) => v[b] - v[a] || a - b).slice(0, k);

/** Exit Quorum from the float conditions: least k with TopSum_k(w_ℓ) > b_ℓ for some ℓ (null = ∞). */
export function quorumOf(conds: Condition[], n: number): number | null {
  for (let k = 0; k <= n; k++) for (const c of conds) { const S = topK(c.w, k); if (S.reduce((a, i) => a + c.w[i], 0) > c.b) return k; }
  return null;
}

/* ---------------- a small dense LP: min c·x s.t. A x ≥ β, x ≥ 0, c ≥ 0 ---------------- */

export interface LPResult { status: "optimal" | "infeasible" | "iteration-limit"; x: Float64Array; cost: number; pi: Float64Array; dualObjective: number; pivots: number }

/**
 * Solved through the dual  max β·π  s.t. Aᵀπ ≤ c, π ≥ 0, which starts feasible at π = 0 because c ≥ 0.
 * Primal x = the shadow prices of the dual rows. Rows of A may have any sign (unlike src/engine/lp.ts,
 * which is a covering-only solver). Dantzig pricing, Bland's rule after a run of degenerate pivots.
 */
export function solveLP(A: number[][], beta: number[], c: number[], maxPivots = 50_000): LPResult {
  const R = A.length, N = c.length; // R dual columns (primal rows), N dual rows (primal variables)
  if (c.some((x) => x < 0)) throw new Error("costs must be ≥ 0");
  const W = R + N;
  const T = Array.from({ length: N }, (_, i) => { const row = new Float64Array(W); for (let r = 0; r < R; r++) row[r] = A[r][i]; row[R + i] = 1; return row; });
  const rhs = Float64Array.from(c);
  const red = new Float64Array(W);
  for (let r = 0; r < R; r++) red[r] = beta[r];
  const basis = Array.from({ length: N }, (_, i) => R + i);
  let obj = 0, pivots = 0, degenerate = 0;
  const eps = 1e-11;
  for (;;) {
    if (pivots >= maxPivots) return finish("iteration-limit");
    let enter = -1;
    if (degenerate > 50) { for (let j = 0; j < W; j++) if (red[j] > eps) { enter = j; break; } }
    else { let best = eps; for (let j = 0; j < W; j++) if (red[j] > best) { best = red[j]; enter = j; } }
    if (enter < 0) return finish("optimal");
    let leave = -1, ratio = Infinity;
    for (let i = 0; i < N; i++) {
      const a = T[i][enter];
      if (a > eps) { const r = rhs[i] / a; if (r < ratio - 1e-15 || (Math.abs(r - ratio) <= 1e-15 && leave >= 0 && basis[i] < basis[leave])) { ratio = r; leave = i; } }
    }
    if (leave < 0) return finish("infeasible"); // dual unbounded ⇒ primal infeasible
    degenerate = ratio <= 1e-15 ? degenerate + 1 : 0;
    const piv = T[leave][enter];
    const L = T[leave];
    for (let j = 0; j < W; j++) L[j] /= piv;
    rhs[leave] /= piv;
    for (let i = 0; i < N; i++) {
      if (i === leave) continue;
      const f = T[i][enter];
      if (f !== 0) { const Ti = T[i]; for (let j = 0; j < W; j++) Ti[j] -= f * L[j]; rhs[i] -= f * rhs[leave]; }
    }
    const f = red[enter];
    for (let j = 0; j < W; j++) red[j] -= f * L[j];
    obj += f * rhs[leave];
    basis[leave] = enter;
    pivots++;
  }
  function finish(status: LPResult["status"]): LPResult {
    const x = new Float64Array(N), pi = new Float64Array(R);
    for (let i = 0; i < N; i++) x[i] = Math.max(0, -red[R + i]);
    for (let i = 0; i < N; i++) if (basis[i] < R) pi[basis[i]] = rhs[i];
    return { status, x, cost: x.reduce((a, v, i) => a + v * c[i], 0), pi, dualObjective: obj, pivots };
  }
}

/* ---------------- the repair program ---------------- */

export interface Candidate { netPrice: number; quotePerCapacity: number }

export interface RepairOptions {
  /** allow protecting existing providers (default true) */
  protect?: boolean;
  /** candidate bins for new protected capacity (default none) */
  candidates?: Candidate[];
  maxRounds?: number;
}

export interface Repair {
  k: number;
  status: "already-met" | "optimal" | "infeasible" | "iteration-limit" | "round-limit";
  /** quote cost: protection + deposits */
  cost: number;
  protectionCost: number;
  depositCost: number;
  /** y_i > 0 */
  protect: Array<{ index: number; id: string; fraction: number; value: number; cost: number }>;
  deposits: Array<{ netPrice: number; capacity: number; cost: number }>;
  rounds: number;
  cuts: number;
  pivots: number;
  /** largest violation TopSum_k − (b + g·d) over all conditions at the returned solution (≤ 0 up to rounding) */
  maxViolation: number;
  /** relative gap between the LP's primal cost and its dual objective on the final cut set */
  dualGap: number;
  /**
   * the final relaxation's optimality checked without trusting the solver: x meets every cut and bound,
   * π ≥ 0, Aᵀπ ≤ c and β·π = c·x (relative tolerance 1e-7). With maxViolation ≤ 0 this proves the cost optimal.
   */
  certified: boolean;
}

export function repair(m: PlainBinMarket, q: number, tau: number, k: number, opts: RepairOptions = {}): Repair {
  const conds = conditions(m, q, tau);
  const n = m.controllers.length;
  const value = m.controllers.map((c) => { let v = 0; for (let t = 0; t < c.caps.length; t++) v += c.caps[t] * m.prices[c.bins[t]]; return v; });
  const protect = opts.protect !== false;
  const cands = opts.candidates ?? [];
  // variables: y_0..y_{n-1} (only when protect), then d_0..d_{m-1}
  const ny = protect ? n : 0, N = ny + cands.length;
  const cost = [...(protect ? value : []), ...cands.map((c) => c.quotePerCapacity)];
  // a variable with zero cost (a provider with no sell-side value) still needs c > 0 for a bounded primal: it is harmless at 0
  const g = (c: Condition, j: number) => (c.kind === "capacity" ? 1 : Math.max(0, cands[j].netPrice - (c.z as number)));
  // conditions scaled to O(1) for the simplex
  const scale = conds.map((c) => Math.max(Math.abs(c.b), ...Array.from(c.w)) || 1);
  const rows: number[][] = [], beta: number[] = [];
  // y_i ≤ 1 as −y_i ≥ −1
  for (let i = 0; i < ny; i++) { const r = new Array(N).fill(0); r[i] = -1; rows.push(r); beta.push(-1); }
  const nBound = rows.length;
  let x: Float64Array = new Float64Array(N), lp: LPResult | null = null, rounds = 0, pivots = 0;
  const y = (i: number) => (protect ? x[i] : 0);
  const d = (j: number) => x[ny + j];
  const violation = (c: Condition) => {
    const v = Array.from(c.w, (w, i) => (1 - y(i)) * w);
    const S = topK(v, k);
    let rhs = c.b;
    for (let j = 0; j < cands.length; j++) rhs += g(c, j) * d(j);
    return { S, excess: S.reduce((a, i) => a + v[i], 0) - rhs };
  };
  const initial = Math.max(...conds.map((c) => violation(c).excess / scale[conds.indexOf(c)]));
  const base = { k, cost: 0, protectionCost: 0, depositCost: 0, protect: [], deposits: [], rounds: 0, cuts: 0, pivots: 0 };
  if (initial <= 0) return { ...base, status: "already-met", maxViolation: initial, dualGap: 0, certified: true };
  const seen = new Set<string>();
  const maxRounds = opts.maxRounds ?? 500;
  for (;;) {
    let added = 0;
    conds.forEach((c, l) => {
      const { S, excess } = violation(c);
      if (excess / scale[l] <= 1e-9) return;
      const key = `${l}|${S.slice().sort((a, b) => a - b).join(",")}`;
      if (seen.has(key)) return;
      seen.add(key);
      const r = new Array(N).fill(0);
      if (protect) for (const i of S) r[i] = c.w[i] / scale[l];
      for (let j = 0; j < cands.length; j++) r[ny + j] = g(c, j) / scale[l];
      rows.push(r); beta.push((S.reduce((a, i) => a + c.w[i], 0) - c.b) / scale[l]);
      added++;
    });
    if (!added) break;
    if (++rounds > maxRounds) return { ...summary("round-limit") };
    lp = solveLP(rows, beta, cost);
    pivots += lp.pivots;
    if (lp.status !== "optimal") return { ...summary(lp.status) };
    x = lp.x;
  }
  return summary("optimal");

  function certify(r: LPResult): boolean {
    const tol = 1e-7, cmax = Math.max(1e-12, ...cost);
    if (r.pi.some((p) => p < -tol)) return false;
    for (let i = 0; i < N; i++) { let s = 0; for (let h = 0; h < rows.length; h++) s += r.pi[h] * rows[h][i]; if (s > cost[i] + tol * cmax) return false; }
    for (let h = 0; h < rows.length; h++) { let s = 0; for (let i = 0; i < N; i++) s += rows[h][i] * r.x[i]; if (s < beta[h] - tol) return false; }
    const bp = r.pi.reduce((a, p, h) => a + p * beta[h], 0), cx = r.x.reduce((a, v, i) => a + v * cost[i], 0);
    return Math.abs(bp - cx) <= tol * Math.max(1, Math.abs(cx));
  }

  function summary(status: Repair["status"]): Repair {
    const maxViolation = Math.max(...conds.map((c, l) => violation(c).excess / scale[l]));
    const pc = protect ? value.reduce((a, v, i) => a + v * x[i], 0) : 0;
    const dc = cands.reduce((a, c, j) => a + c.quotePerCapacity * d(j), 0);
    return {
      k, status, cost: pc + dc, protectionCost: pc, depositCost: dc,
      protect: protect ? Array.from({ length: n }, (_, i) => i).filter((i) => x[i] > 1e-12).map((i) => ({ index: i, id: m.controllers[i].id, fraction: x[i], value: value[i], cost: value[i] * x[i] })) : [],
      deposits: cands.map((c, j) => ({ netPrice: c.netPrice, capacity: d(j), cost: c.quotePerCapacity * d(j) })).filter((x) => x.capacity > 1e-15),
      rounds, cuts: rows.length - nBound, pivots, maxViolation,
      dualGap: lp ? Math.abs(lp.cost - lp.dualObjective) / Math.max(1e-12, Math.abs(lp.cost)) : 0,
      certified: lp !== null && status === "optimal" && certify(lp),
    };
  }
}

/**
 * The market after the repair, for an independent check with the product engine: the protected part of
 * each provider becomes fixed liquidity (it cannot be withdrawn), deposits become fixed liquidity at
 * their price (appended as new price points).
 */
export function repairedMarket(m: PlainBinMarket, r: Repair): PlainBinMarket {
  const prices = Array.from(m.prices as ArrayLike<number>), fixed = Array.from(m.fixed as ArrayLike<number>);
  const y = new Map(r.protect.map((p) => [p.index, p.fraction]));
  const controllers = m.controllers.map((c, i) => {
    const f = Math.min(1, y.get(i) ?? 0);
    const caps = Array.from(c.caps as ArrayLike<number>);
    caps.forEach((x, t) => { fixed[c.bins[t]] += f * x; });
    return { id: c.id, bins: Array.from(c.bins as ArrayLike<number>), caps: caps.map((x) => (1 - f) * x) };
  });
  for (const dep of r.deposits) { prices.push(dep.netPrice); fixed.push(dep.capacity); }
  return { prices, fixed, controllers };
}
