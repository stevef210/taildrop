/**
 * Continuous robust execution envelope for a concentrated-liquidity (Uniswap-v3-style) pool.
 *
 * Research code, not used by the product. See docs/research/CONTINUOUS-ENVELOPE.md for the maths.
 *
 * Model. A seller sells the base token from the current price P0 downward. A position with
 * liquidity L on [lo, hi] (prices, quote per base, already net of the pool fee: see the doc) absorbs
 * base at marginal price p with density dμ = L / (2 p^{3/2}) dp on [lo, min(hi, P0)]: selling from
 * √b down to √a absorbs L(1/√a − 1/√b) base and pays L(√b − √a) quote. A controller owns positions;
 * owner −1 marks liquidity that cannot be withdrawn ("fixed").
 *
 * With s = √z, a controller's value above z, T_i(z) = ∫ (p − z)_+ dμ_i(p), is on every interval
 * between consecutive position endpoints a quadratic c0 + c1 s + c2 s²:
 *   position entirely above z (s ≤ √a): L(√b − √a) − s² L(1/√a − 1/√b)
 *   z inside the position (√a ≤ s ≤ √b): L(√b − s)² / √b  =  L√b − 2L s + (L/√b) s²
 *   position entirely below z:          0
 * Pairwise crossings of these quadratics split each interval into regions where the controller
 * ranking (hence the worst k-coalition) is fixed; there H_k(s) = T_f + (n − k smallest T_i) is one
 * quadratic and both
 *   V_k(q) = min_z [ q z + H_k(z) ]              (worst-case proceeds of selling q)
 *   R_k(τ) = min( C_k , inf_{z<τ} H_k(z)/(τ − z) )  (worst-case depth at average price ≥ τ)
 * have closed-form minimisers per region.
 */

export interface Pos {
  /** controller index 0..n−1, or −1 for non-withdrawable liquidity */
  owner: number;
  L: number;
  lo: number;
  hi: number;
}

export interface ClmmMarket {
  /** current (net) price; the sale moves the price down from here */
  P0: number;
  /** number of controllers */
  n: number;
  positions: Pos[];
}

/** Descending distinct sqrt-price breakpoints: √P0 and every position endpoint below it. */
export function sqrtGrid(m: ClmmMarket): number[] {
  const s0 = Math.sqrt(m.P0);
  const set = new Set<number>([s0]);
  for (const p of m.positions) {
    if (p.L <= 0 || p.lo >= m.P0) continue;
    set.add(Math.sqrt(p.lo));
    if (p.hi < m.P0) set.add(Math.sqrt(p.hi));
  }
  return [...set].sort((a, b) => b - a);
}

// ───────────────────────────── brute force (ground truth) ─────────────────────────────

/** Liquidity on each grid interval [g[t+1], g[t]] with the controllers in `removed` withdrawn. */
function intervalLiquidity(m: ClmmMarket, grid: number[], removed: Set<number>): Float64Array {
  const Ls = new Float64Array(grid.length - 1);
  for (const p of m.positions) {
    if (p.owner >= 0 && removed.has(p.owner)) continue;
    const sa = Math.sqrt(p.lo), sb = Math.sqrt(Math.min(p.hi, m.P0));
    if (!(sb > sa)) continue;
    for (let t = 0; t < grid.length - 1; t++) if (grid[t] <= sb && grid[t + 1] >= sa) Ls[t] += p.L;
  }
  return Ls;
}

/** Proceeds of selling q by walking the curve (exact swap maths, no fee); null if it cannot fill. */
export function proceedsBySwap(m: ClmmMarket, removed: Set<number>, q: number, grid = sqrtGrid(m)): number | null {
  const Ls = intervalLiquidity(m, grid, removed);
  let rem = q, out = 0;
  for (let t = 0; t < Ls.length && rem > 0; t++) {
    const L = Ls[t];
    if (!(L > 0)) continue;
    const sb = grid[t], sa = grid[t + 1];
    const cap = L * (1 / sa - 1 / sb);
    if (rem <= cap) {
      const sEnd = 1 / (1 / sb + rem / L);
      out += L * (sb - sEnd);
      rem = 0;
    } else {
      out += L * (sb - sa);
      rem -= cap;
    }
  }
  return rem > q * 1e-12 ? null : out;
}

export function capacityBySwap(m: ClmmMarket, removed: Set<number>, grid = sqrtGrid(m)): number {
  const Ls = intervalLiquidity(m, grid, removed);
  let c = 0;
  for (let t = 0; t < Ls.length; t++) if (Ls[t] > 0) c += Ls[t] * (1 / grid[t + 1] - 1 / grid[t]);
  return c;
}

/**
 * Largest q sellable at average price ≥ τ, by bisection on the concave g(q) = proceeds(q) − τ q
 * (independent of the closed forms used by the envelope).
 */
export function depthBySwap(m: ClmmMarket, removed: Set<number>, tau: number, grid = sqrtGrid(m)): number {
  const cap = capacityBySwap(m, removed, grid);
  const g = (q: number) => (proceedsBySwap(m, removed, q, grid) ?? -Infinity) - tau * q;
  if (cap <= 0) return 0;
  if (g(cap) >= 0) return cap;
  // g is concave with g(0) = 0: {g ≥ 0} = [0, q*]
  let lo = 0, hi = cap;
  for (let it = 0; it < 200; it++) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) break;
    if (g(mid) >= 0) lo = mid; else hi = mid;
  }
  return lo;
}

export function* subsets(n: number, k: number): Generator<Set<number>> {
  const idx = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  while (true) {
    yield new Set(idx);
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i]++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
}

/** min over |S| = k of proceeds (null if some k-coalition leaves the sale unfillable). */
export function bruteProceeds(m: ClmmMarket, q: number, k: number): number | null {
  const grid = sqrtGrid(m);
  let best = Infinity;
  for (const S of subsets(m.n, k)) {
    const v = proceedsBySwap(m, S, q, grid);
    if (v === null) return null;
    best = Math.min(best, v);
  }
  return best;
}

export function bruteDepth(m: ClmmMarket, tau: number, k: number): number {
  const grid = sqrtGrid(m);
  let best = Infinity;
  for (const S of subsets(m.n, k)) best = Math.min(best, depthBySwap(m, S, tau, grid));
  return best;
}

// ───────────────────────────── the envelope ─────────────────────────────

type Quad = [number, number, number];

/** Coefficients of T_i on grid interval t (s between grid[t+1] and grid[t]), controllers 0..n−1 and fixed at index n. */
function intervalCoeffs(m: ClmmMarket, grid: number[], t: number): Quad[] {
  const co: Quad[] = Array.from({ length: m.n + 1 }, () => [0, 0, 0] as Quad);
  const sHi = grid[t], sLo = grid[t + 1];
  for (const p of m.positions) {
    const sa = Math.sqrt(p.lo), sb = Math.sqrt(Math.min(p.hi, m.P0));
    if (!(sb > sa) || !(p.L > 0)) continue;
    const c = co[p.owner < 0 ? m.n : p.owner];
    if (sLo >= sb) continue; // s ≥ √b on the interval: z ≥ b, the position is entirely below z (adds 0)
    if (sHi <= sa) {
      // the whole interval is at or below √a: the position lies entirely above z
      c[0] += p.L * (sb - sa);
      c[2] -= p.L * (1 / sa - 1 / sb);
    } else {
      // interval inside [√a, √b]
      c[0] += p.L * sb;
      c[1] -= 2 * p.L;
      c[2] += p.L / sb;
    }
  }
  return co;
}

const evalQ = (c: Quad, s: number) => c[0] + s * (c[1] + s * c[2]);

/** Real roots of a + b s + c s² strictly inside (lo, hi). */
function rootsIn(a: number, b: number, c: number, lo: number, hi: number): number[] {
  const out: number[] = [];
  const scale = Math.max(Math.abs(a), Math.abs(b) * hi, Math.abs(c) * hi * hi, 1e-300);
  if (Math.abs(c) * hi * hi <= 1e-14 * scale) {
    if (Math.abs(b) * hi > 1e-14 * scale) out.push(-a / b);
  } else {
    const d = b * b - 4 * a * c;
    if (d >= 0) {
      const sq = Math.sqrt(d);
      const qq = -0.5 * (b + (b >= 0 ? sq : -sq));
      out.push(qq / c);
      if (qq !== 0) out.push(a / qq);
    }
  }
  return out.filter((r) => r > lo && r < hi);
}

export interface EnvelopeResult {
  /** V_k(q) per k (null: some k-coalition cannot fill q) */
  proceeds: Array<number | null>;
  /** R_k(τ) per k */
  depth: number[];
  /** a minimising s for proceeds per k (NaN when infeasible) */
  argS: number[];
  /** number of ranking regions examined */
  regions: number;
  /** number of pairwise crossings found */
  crossings: number;
}

/**
 * Exact V_k(q) and R_k(τ) for every k by the region decomposition. Cost O(m · (n² + X·n log n))
 * as written (X crossings per interval); see the doc for the kinetic version.
 */
export function continuousEnvelope(m: ClmmMarket, q: number, tau: number): EnvelopeResult {
  const n = m.n;
  const grid = sqrtGrid(m);
  // capacities A_i and fixed, C_k
  const A = new Float64Array(n);
  let fixedCap = 0;
  for (const p of m.positions) {
    const sa = Math.sqrt(p.lo), sb = Math.sqrt(Math.min(p.hi, m.P0));
    if (!(sb > sa) || !(p.L > 0)) continue;
    const c = p.L * (1 / sa - 1 / sb);
    if (p.owner < 0) fixedCap += c; else A[p.owner] += c;
  }
  const As = Array.from(A).sort((a, b) => a - b);
  const C: number[] = [];
  for (let k = 0; k <= n; k++) { let s = fixedCap; for (let r = 0; r < n - k; r++) s += As[r]; C.push(s); }

  const bestP = new Array<number>(n + 1).fill(Infinity);
  const argS = new Array<number>(n + 1).fill(NaN);
  const bestD = C.slice();
  const st = Math.sqrt(tau);
  let regions = 0, crossings = 0;

  for (let t = 0; t + 1 < grid.length; t++) {
    const sHi = grid[t], sLo = grid[t + 1];
    const co = intervalCoeffs(m, grid, t);
    const cuts = [sLo, sHi];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const r = rootsIn(co[i][0] - co[j][0], co[i][1] - co[j][1], co[i][2] - co[j][2], sLo, sHi);
      crossings += r.length;
      cuts.push(...r);
    }
    cuts.sort((a, b) => a - b);
    for (let r = 0; r + 1 < cuts.length; r++) {
      const u = cuts[r], v = cuts[r + 1];
      if (!(v > u)) continue;
      regions++;
      const mid = (u + v) / 2;
      const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => evalQ(co[x], mid) - evalQ(co[y], mid));
      // prefix sums of coefficients from the smallest
      const pre: Quad[] = [[co[n][0], co[n][1], co[n][2]]];
      for (let r2 = 0; r2 < n; r2++) {
        const c = co[order[r2]], p = pre[r2];
        pre.push([p[0] + c[0], p[1] + c[1], p[2] + c[2]]);
      }
      for (let k = 0; k <= n; k++) {
        const H = pre[n - k];
        // proceeds: minimise q s² + H(s) on [u, v]
        const cand = [u, v];
        const a2 = q + H[2];
        if (a2 > 0) { const sv = -H[1] / (2 * a2); if (sv > u && sv < v) cand.push(sv); }
        for (const s of cand) {
          const val = q * s * s + evalQ(H, s);
          if (val < bestP[k]) { bestP[k] = val; argS[k] = s; }
        }
        // depth: minimise H(s) / (τ − s²) on [u, v] ∩ (−, √τ)
        if (u < st) {
          const vv = Math.min(v, st);
          const dc = [u];
          if (vv < st) dc.push(vv);
          else {
            // limit at z → τ: finite only when nothing of the survivors lies above τ (H(τ) = 0), and then 0
            const scale = Math.abs(H[0]) + Math.abs(H[1]) * st + Math.abs(H[2]) * tau;
            if (evalQ(H, st) <= 1e-12 * scale) bestD[k] = Math.min(bestD[k], 0);
          }
          // stationary points: β s² + (2γτ + 2α) s + βτ = 0
          for (const s of rootsIn(H[1] * tau, 2 * H[2] * tau + 2 * H[0], H[1], u, vv)) dc.push(s);
          for (const s of dc) {
            const den = tau - s * s;
            if (den > 0) bestD[k] = Math.min(bestD[k], evalQ(H, s) / den);
          }
        }
      }
    }
  }
  const proceeds = bestP.map((v, k) => (q - C[k] > q * 1e-12 ? null : v));
  const depth = bestD.map((v) => Math.max(0, v));
  for (let k = 1; k <= n; k++) if (depth[k] > depth[k - 1]) depth[k] = depth[k - 1];
  return { proceeds, depth, argS, regions, crossings };
}

/** The naive variant the review warns about: q z + H_k(z) evaluated only at grid prices. */
export function endpointsOnlyProceeds(m: ClmmMarket, q: number): number[] {
  const n = m.n, grid = sqrtGrid(m);
  const best = new Array<number>(n + 1).fill(Infinity);
  for (let t = 0; t + 1 < grid.length; t++) {
    const co = intervalCoeffs(m, grid, t);
    for (const s of [grid[t], grid[t + 1]]) {
      const vals = co.slice(0, n).map((c) => evalQ(c, s)).sort((a, b) => a - b);
      let acc = evalQ(co[n], s);
      const pre = [acc];
      for (const v of vals) pre.push((acc += v));
      for (let k = 0; k <= n; k++) best[k] = Math.min(best[k], q * s * s + pre[n - k]);
    }
  }
  return best;
}

/** The worst k-coalition at a given s (top-k by T_i): a witness for V_k. */
export function coalitionAt(m: ClmmMarket, s: number, k: number): number[] {
  const z = s * s;
  const T = new Float64Array(m.n);
  for (const p of m.positions) {
    if (p.owner < 0) continue;
    const a = p.lo, b = Math.min(p.hi, m.P0);
    if (!(b > a)) continue;
    const sa = Math.sqrt(a), sb = Math.sqrt(b);
    if (z >= b) continue;
    T[p.owner] += z <= a ? p.L * (sb - sa) - z * p.L * (1 / sa - 1 / sb) : (p.L * (sb - s) ** 2) / sb;
  }
  return Array.from({ length: m.n }, (_, i) => i).sort((x, y) => T[y] - T[x]).slice(0, k);
}

/**
 * Conservative discretisation for the existing bin engine: split every grid interval into M
 * sub-bins and price each at its LOWEST (resp. highest) price. Returns the sandwich bins.
 */
export function discretise(m: ClmmMarket, M: number, side: "low" | "high") {
  const grid = sqrtGrid(m);
  const prices: number[] = [];
  const caps: number[][] = Array.from({ length: m.n + 1 }, () => []);
  for (let t = 0; t + 1 < grid.length; t++) {
    for (let r = 0; r < M; r++) {
      const sb = grid[t] - ((grid[t] - grid[t + 1]) * r) / M;
      const sa = grid[t] - ((grid[t] - grid[t + 1]) * (r + 1)) / M;
      prices.push(side === "low" ? sa * sa : sb * sb);
      const capOf = new Float64Array(m.n + 1);
      for (const p of m.positions) {
        const pa = Math.sqrt(p.lo), pb = Math.sqrt(Math.min(p.hi, m.P0));
        if (pb >= sb && pa <= sa && p.L > 0) capOf[p.owner < 0 ? m.n : p.owner] += p.L * (1 / sa - 1 / sb);
      }
      for (let i = 0; i <= m.n; i++) caps[i].push(capOf[i]);
    }
  }
  return { prices, caps };
}
