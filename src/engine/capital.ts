/**
 * Minimum withdrawn capital: the least total value of controllers whose withdrawal makes a sale
 * of q infeasible within ε. Exit Quorum counts controllers; this weighs them.
 *
 *   C(q, ε) = min { Σ_{i∈S} W_i : E(S) < q }
 *
 * Same duality as the quorum: E(S) = min over λ in the breakpoint set Λ of
 * T(λ) − Σ_{i∈S} w_i(λ), so E(S) < q iff for some λ ∈ Λ the coalition's weight exceeds
 * T(λ) − q. Hence C = min over λ of a min-cost covering knapsack:
 *
 *   C = min_λ min { Σ_S W_i : Σ_S w_i(λ) > T(λ) − q }
 *
 * Each knapsack is solved exactly by a Pareto-front dynamic program over (cost, weight) pairs,
 * pruned by dominance and by the fractional LP relaxation of the remaining items, and λ values are visited in order of their LP bound,
 * stopping once no remaining λ can beat the incumbent. A work budget guards against
 * pathological cases: if it runs out, the result is a bracket [lower, capital] with exact = false.
 *
 * Model note: a controller withdraws everything it can (all-or-nothing), as for the quorum.
 * W_i is whatever value the caller supplies (TailDrop uses the quote value of the controller's
 * liquidity on the side the sale consumes).
 */
import { breakpoints, dualWeight, type Market } from "./quorum.js";

export interface CapitalResult {
  /** least capital found (exact when `exact`), Infinity if no coalition can stop the sale */
  capital: number;
  /** proven lower bound (equals capital when exact) */
  lower: number;
  exact: boolean;
  /** indices into market.controllers */
  coalition: number[];
  nodes: number;
}

export function minWithdrawnCapital(m: Market, tau: number, q: number, values: ArrayLike<number>, opts: { nodeLimit?: number; frontLimit?: number; relTol?: number } = {}): CapitalResult {
  const n = m.controllers.length, nb = m.prices.length;
  const tol = q * (opts.relTol ?? 1e-9);
  // selling nothing can never fail (Q = ∞), whatever is withdrawn
  if (!(q > 0)) return { capital: Infinity, lower: Infinity, exact: true, coalition: [], nodes: 0 };
  const nodeLimit = opts.nodeLimit ?? 40_000_000, frontLimit = opts.frontLimit ?? 2_000_000;
  const lambdas = breakpoints(m.prices, tau);
  const g = new Float64Array(nb);

  type Lam = { need: number; idx: Int32Array; w: Float64Array; W: Float64Array; suffixW: Float64Array; root: number };
  const lams: Lam[] = [];
  // as in dualCurve: weights are zero past the last live bin, so an allocation listed in ascending
  // bin order can stop there (the skipped terms add exactly +0; results are bit-identical)
  const ascending = m.controllers.map((c) => { const b = c.alloc.bins; for (let t = 1; t < b.length; t++) if (b[t] <= b[t - 1]) return false; return true; });
  for (const lam of lambdas) {
    let T = 0, live = 0;
    for (let j = 0; j < nb; j++) { g[j] = dualWeight(m.prices[j], tau, lam); T += m.fixed[j] * g[j]; if (g[j] !== 0) live = j + 1; }
    const wAll = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = m.controllers[i].alloc, bins = a.bins, caps = a.caps;
      let s = 0;
      if (ascending[i]) { for (let t = 0; t < bins.length && bins[t] < live; t++) s += caps[t] * g[bins[t]]; }
      else { for (let t = 0; t < bins.length; t++) s += caps[t] * g[bins[t]]; }
      wAll[i] = s; T += s;
    }
    // coalition must satisfy Σ w > need, with a little slack so float noise cannot flip it
    const need = T - (q - tol) + 1e-12 * T;
    const items = Array.from({ length: n }, (_, i) => i).filter((i) => wAll[i] > 0);
    items.sort((a, b) => values[a] / wAll[a] - values[b] / wAll[b]);
    const idx = Int32Array.from(items), w = Float64Array.from(items, (i) => wAll[i]), W = Float64Array.from(items, (i) => values[i]);
    const suffixW = new Float64Array(items.length + 1);
    for (let t = items.length - 1; t >= 0; t--) suffixW[t] = suffixW[t + 1] + w[t];
    const L: Lam = { need, idx, w, W, suffixW, root: 0 };
    L.root = need <= 0 ? 0 : lpBound(L, 0, need);
    lams.push(L);
  }
  lams.sort((a, b) => a.root - b.root);

  let best = Infinity, bestSet: number[] = [], nodes = 0, lower = Infinity, aborted = false;
  type St = { c: number; w: number; item: number; prev: St | null };
  const setOf = (s: St | null, L: Lam) => { const out: number[] = []; for (; s && s.item >= 0; s = s.prev) out.push(L.idx[s.item]); return out; };
  for (const L of lams) {
    if (L.root >= best) break; // every later λ has a root bound at least this large
    if (L.need <= 0) { best = 0; bestSet = []; break; }
    // incumbent: take items in cost/weight order until covered
    { let c = 0, r = L.need; const pick: number[] = []; for (let t = 0; t < L.w.length && r > 0; t++) { c += L.W[t]; r -= L.w[t]; pick.push(L.idx[t]); } if (r <= 0 && c < best) { best = c; bestSet = pick; } }
    // exact: Pareto front of (cost, weight) over the items seen so far, pruned by dominance and the LP bound
    let front: St[] = [{ c: 0, w: 0, item: -1, prev: null }];
    let abort = false;
    for (let t = 0; t < L.w.length && front.length; t++) {
      const merged: St[] = [];
      let i = 0, j = 0, lastW = -Infinity;
      const keep = (s: St) => {
        if (s.w <= lastW) return; // dominated: costs no less, weighs no more
        lastW = s.w;
        if (s.c + lpBound(L, t + 1, L.need - s.w) < best * (1 - 1e-12)) merged.push(s);
      };
      while (i < front.length || j < front.length) {
        const x = i < front.length ? front[i] : null;
        const y = j < front.length ? front[j] : null;
        const yc = y ? y.c + L.W[t] : Infinity, yw = y ? y.w + L.w[t] : 0;
        if (y && yw >= L.need) { // completes the cover
          if (yc < best) { best = yc; bestSet = setOf({ c: yc, w: yw, item: t, prev: y }, L); }
          j++; continue;
        }
        if (x && (!y || x.c < yc || (x.c === yc && x.w >= yw))) { keep(x); i++; }
        else { keep({ c: yc, w: yw, item: t, prev: y }); j++; }
      }
      nodes += merged.length;
      if (merged.length > frontLimit || nodes > nodeLimit) { abort = true; break; }
      front = merged;
    }
    if (abort) { aborted = true; lower = Math.min(lower, L.root); }
  }
  lower = aborted ? Math.min(lower, best) : best;
  return { capital: best, lower, exact: !aborted, coalition: bestSet.sort((a, b) => a - b), nodes };
}

/** Fractional covering bound: cheapest cost/weight first, from item `pos` on. Infinity if the rest cannot cover. */
function lpBound(L: { w: Float64Array; W: Float64Array; suffixW: Float64Array }, pos: number, residual: number): number {
  if (L.suffixW[pos] <= residual) return Infinity;
  let cost = 0, r = residual;
  for (let t = pos; t < L.w.length; t++) {
    if (L.w[t] >= r) return cost + (L.W[t] * r) / L.w[t];
    cost += L.W[t]; r -= L.w[t];
  }
  return Infinity;
}
