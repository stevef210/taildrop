/**
 * Small dense simplex for covering programs
 *
 *   minimize  g·b   subject to  W b ≥ d,  b ≥ 0        (W: L × m, all entries ≥ 0, g > 0)
 *
 * solved through its dual, which starts feasible at y = 0:
 *
 *   maximize  d·y   subject to  Wᵀ y ≤ g,  y ≥ 0
 *
 * The primal solution b is read off the optimal dual tableau as the shadow prices of the
 * m dual rows. Dantzig pricing, Bland's rule after a run of degenerate pivots. Sizes in this
 * project are a few hundred rows and columns.
 */

export interface CoverResult {
  status: "optimal" | "infeasible" | "iteration-limit";
  /** primal solution (length m) */
  b: Float64Array;
  /** g·b */
  cost: number;
  /** d·y at the dual optimum (equals cost at optimality) */
  dualObjective: number;
  /** dual solution (length L), an optimality certificate: Wᵀy ≤ g, y ≥ 0, d·y = g·b */
  y: Float64Array;
  pivots: number;
}

export function solveCover(W: number[][], d: number[], g: number[], opts: { maxPivots?: number } = {}): CoverResult {
  const L = W.length, m = g.length;
  const empty = (status: CoverResult["status"]): CoverResult => ({ status, b: new Float64Array(m), cost: status === "optimal" ? 0 : NaN, dualObjective: 0, y: new Float64Array(L), pivots: 0 });
  const cols = Array.from({ length: L }, (_, l) => l).filter((l) => d[l] > 0); // a row with d ≤ 0 is met by any b ≥ 0
  if (!cols.length) return empty("optimal");
  if (g.some((x) => !(x > 0))) throw new Error("costs must be positive");

  // scaling: costs by their maximum (b unchanged), each column by its largest coefficient
  const G = Math.max(...g);
  const n = cols.length, width = n + m;
  const T = Array.from({ length: m }, () => new Float64Array(width));
  const rhs = Float64Array.from(g, (x) => x / G);
  const r = new Float64Array(width); // reduced costs of the maximization (enter while > 0)
  for (let c = 0; c < n; c++) {
    const l = cols[c];
    let s = 0;
    for (let j = 0; j < m; j++) s = Math.max(s, W[l][j]);
    if (!(s > 0)) return empty("infeasible"); // no bin can help this constraint
    for (let j = 0; j < m; j++) T[j][c] = W[l][j] / s;
    r[c] = d[l] / s;
  }
  for (let j = 0; j < m; j++) T[j][n + j] = 1;
  const basis = Int32Array.from({ length: m }, (_, j) => n + j);
  const rmax = Math.max(...Array.from(r.subarray(0, n)));
  const tol = 1e-11 * Math.max(1, rmax);
  const maxPivots = opts.maxPivots ?? 20_000;
  let pivots = 0, degenerate = 0;

  for (;;) {
    // entering column
    let enter = -1;
    if (degenerate < 50) {
      let best = tol;
      for (let c = 0; c < width; c++) if (r[c] > best) { best = r[c]; enter = c; }
    } else {
      for (let c = 0; c < width; c++) if (r[c] > tol) { enter = c; break; }
    }
    if (enter < 0) break;
    // ratio test (Bland on ties: smallest basic index)
    let row = -1, bestRatio = Infinity;
    for (let j = 0; j < m; j++) {
      const a = T[j][enter];
      if (a > 1e-12) {
        const ratio = rhs[j] / a;
        if (ratio < bestRatio - 1e-15 || (Math.abs(ratio - bestRatio) <= 1e-15 && row >= 0 && basis[j] < basis[row])) { bestRatio = ratio; row = j; }
      }
    }
    if (row < 0) return empty("infeasible"); // dual unbounded ⇔ primal infeasible
    degenerate = bestRatio <= 1e-15 ? degenerate + 1 : 0;
    // pivot
    const pr = T[row], pv = pr[enter];
    for (let c = 0; c < width; c++) pr[c] /= pv;
    rhs[row] /= pv;
    for (let j = 0; j < m; j++) {
      if (j === row) continue;
      const f = T[j][enter];
      if (f === 0) continue;
      const tj = T[j];
      for (let c = 0; c < width; c++) tj[c] -= f * pr[c];
      rhs[j] -= f * rhs[row];
      if (rhs[j] < 0 && rhs[j] > -1e-13) rhs[j] = 0;
    }
    const fr = r[enter];
    for (let c = 0; c < width; c++) r[c] -= fr * pr[c];
    basis[row] = enter;
    if (++pivots >= maxPivots) return { ...empty("iteration-limit"), pivots };
  }

  // shadow prices of the dual rows = primal b (unscaled: costs were divided by G, so multiply back… b is invariant)
  const b = new Float64Array(m);
  for (let j = 0; j < m; j++) b[j] = Math.max(0, -r[n + j]);
  // dual objective in original units: Σ d_l y_l with y_l = (basic value) / s_l · G
  let dualObjective = 0;
  const y = new Float64Array(L);
  for (let j = 0; j < m; j++) {
    const c = basis[j];
    if (c < n) {
      const l = cols[c];
      let s = 0;
      for (let jj = 0; jj < m; jj++) s = Math.max(s, W[l][jj]);
      y[l] = Math.max(0, (rhs[j] / s) * G);
      dualObjective += d[l] * y[l];
    }
  }
  let cost = 0;
  for (let j = 0; j < m; j++) cost += g[j] * b[j];
  return { status: "optimal", b, cost, dualObjective, y, pivots };
}
