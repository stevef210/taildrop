/**
 * Failure Compiler: the exact failure structure of one sale, not just its Exit Quorum.
 *
 * Q (quorum.ts) is the size of the smallest withdrawal coalition that stops a sale. This module keeps
 * the whole set of failing coalitions, as a monotone union of weighted threshold conditions, and answers
 * questions Q and the robust envelope cannot: how many k-coalitions fail, which wallets every failing
 * coalition shares, and how far a given coalition is from failing.
 *
 * ── The reduction ────────────────────────────────────────────────────────────────────────────
 * Bins j have net price p_j, fixed (non-withdrawable) capacity f_j, controller capacity a_ij. Selling q
 * best-price-first after the coalition S withdraws yields, by LP duality (envelope.ts, Result B),
 *   V_S(q) = min_z [ q z + T_f(z) + Σ_{i∉S} T_i(z) ],   T_i(z) = Σ_j a_ij (p_j − z)_+,
 * over the bin prices z, whenever S leaves at least q of capacity. The sale fails when S leaves less
 * than q, or when V_S(q) < q τ (average net price below τ). Rearranged, S fails iff some condition holds:
 *   price condition at z:  Σ_{i∈S} T_i(z) > T_f(z) + Σ_i T_i(z) + q (z − τ)         (one per bin price z < τ)
 *   capacity condition:    Σ_{i∈S} A_i    > Σ_j f_j + Σ_i A_i − q                    (A_i = Σ_j a_ij)
 * Bin prices z ≥ τ never fire (the right side is at least Σ_i T_i(z)), so they are dropped. Each
 * condition is "w_ℓ · x > b_ℓ" with w ≥ 0; failure is the OR over ℓ: a monotone union of thresholds.
 * "Fails" uses the strict inequalities above: an average of exactly τ, or exactly q of capacity, survives.
 *
 * ── Exact arithmetic ─────────────────────────────────────────────────────────────────────────
 * Every decision is made on integers. Each number is read from its shortest round-trip decimal (what
 * JSON.stringify writes into a certificate, so the certificate's serialized decimals are taken at face
 * value) and scaled to a common power of ten: prices and τ by 10^PS, capacities and q by 10^CS. Price
 * conditions are then integers at scale 10^(PS+CS), the capacity condition at 10^CS. No tolerance is used.
 *
 * The engine (quorum.ts) decides in floating point, with a relative 1e-9 tolerance on depth and 1e-12
 * on "price at τ". The two agree except at an exact tie within those tolerances; exactQuorum is checked
 * against the engine on the recorded certificates and on random markets (tests/failure-anatomy.test.ts).
 *
 * Prior art: the counting problem is the signature of a monotone system (Samaniego 1985; Marichal,
 * arXiv:1010.0162). A single price condition is a 0/1 knapsack constraint, so counting embeds #Knapsack
 * and is #P-hard in general; the census below is exact branch-and-bound with a budget.
 */
import type { Market } from "./quorum.js";

/** A plain bin market, as a certificate serializes it. */
export interface PlainBinMarket {
  prices: ArrayLike<number>;
  fixed: ArrayLike<number>;
  controllers: Array<{ id: string; bins: ArrayLike<number>; caps: ArrayLike<number> }>;
}

export interface FailureCondition {
  /** "price": average net price below τ, via the bin price z; "capacity": less than q left */
  kind: "price" | "capacity";
  /** the bin price z (display only; the exact value is zScaled / 10^PS); null for capacity */
  z: number | null;
  zScaled: bigint | null;
  /** w_ℓi ≥ 0 per controller (index into the market's controllers) */
  w: bigint[];
  /** the coalition fails this condition iff Σ_{i∈S} w_ℓi > b */
  b: bigint;
}

export interface FailureSystem {
  /** number of controllers */
  n: number;
  ids: string[];
  conditions: FailureCondition[];
  /** decimal scales: prices and τ × 10^price, capacities and q × 10^cap */
  scale: { price: number; cap: number };
  q: number;
  tau: number;
}

/* ---------------- exact decimals ---------------- */

/** Digits and power of ten of a finite number's shortest round-trip decimal: x = digits × 10^exp. */
export function decimalParts(x: number): { digits: bigint; exp: number } {
  if (!Number.isFinite(x)) throw new Error(`failure-compiler: non-finite number ${x}`);
  const s = String(x);
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(s);
  if (!m) throw new Error(`failure-compiler: cannot parse ${s}`);
  const frac = m[3] ?? "";
  const e = Number(m[4] ?? 0) - frac.length;
  let digits = BigInt(m[2] + frac);
  if (m[1] === "-") digits = -digits;
  return { digits, exp: e };
}

/** Decimal places needed to write x exactly (0 for integers). */
export function decimalPlaces(x: number): number {
  const { exp } = decimalParts(x);
  return exp < 0 ? -exp : 0;
}

const POW10: bigint[] = [];
export function pow10(k: number): bigint {
  if (k < 0) throw new Error("pow10: negative");
  while (POW10.length <= k) POW10.push(POW10.length === 0 ? 1n : POW10[POW10.length - 1] * 10n);
  return POW10[k];
}

/** x × 10^scale as an exact integer; throws when the scale is too small to hold x exactly. */
export function scaled(x: number, scale: number): bigint {
  const { digits, exp } = decimalParts(x);
  const shift = exp + scale;
  if (shift >= 0) return digits * pow10(shift);
  const d = pow10(-shift);
  if (digits % d !== 0n) throw new Error(`failure-compiler: ${x} needs more than ${scale} decimal places`);
  return digits / d;
}

/* ---------------- compiling ---------------- */

export function plainFromMarket(m: Market): PlainBinMarket {
  return { prices: m.prices, fixed: m.fixed, controllers: m.controllers.map((c) => ({ id: c.id, bins: c.alloc.bins, caps: c.alloc.caps })) };
}

/**
 * Compile a market and a sale (sell q, average net price ≥ τ) into its failure conditions.
 * Conditions that can never fire (b ≥ Σ_i w_i, i.e. not even every controller leaving trips them) are
 * dropped, as are price conditions identical to an earlier one.
 */
export interface CompileOptions {
  /**
   * keep every condition, also those that can never fire and repeated ones (default false). Streaming
   * certificates need this so two states of the same pool have the same condition list.
   */
  keepAll?: boolean;
  /** use these decimal scales instead of the smallest exact ones (throws if a number needs more places) */
  scale?: { price: number; cap: number };
  /** stop with a BudgetExceeded error past this time (ms since epoch) */
  deadline?: number;
  /** refuse (BudgetExceeded "memory") when the conditions would hold more than this many weights */
  maxCells?: number;
}

/* ---------------- one shared budget ---------------- */

/**
 * The work budget every stage of an anatomy shares: one wall-clock deadline, one pool of search nodes
 * and one cap on the BigInt cells any single table may allocate. A stage that cannot finish within it
 * stops (or refuses before allocating) and reports what it has proven so far.
 */
export interface Budget {
  nodesLeft: number;
  deadline: number;
  /** largest table (BigInt cells) one stage may allocate; default DEFAULT_MAX_CELLS */
  maxCells?: number;
}

/** ~2M BigInt cells is on the order of 64 MB; the four recordings need at most 76k. */
export const DEFAULT_MAX_CELLS = 2_000_000;

export class BudgetExceeded extends Error {
  constructor(readonly reason: "time" | "nodes" | "memory", readonly stage: string, detail = "") {
    super(`${stage}: ${reason === "memory" ? "refused before allocating" : reason === "time" ? "out of time" : "out of search nodes"}${detail ? ` (${detail})` : ""}`);
  }
}

/** BigInt cells the census suffix bounds of one level need: two tables of (n+1)(k+1) per live condition. */
export const suffixCells = (live: number, n: number, k: number) => 2 * live * (n + 1) * (k + 1);

export function compileFailure(market: PlainBinMarket, q: number, tau: number, opts: CompileOptions = {}): FailureSystem {
  if (!(q >= 0) || !Number.isFinite(q)) throw new Error("compileFailure: q must be finite and non-negative");
  if (!Number.isFinite(tau)) throw new Error("compileFailure: tau must be finite");
  const nb = market.prices.length;
  const n = market.controllers.length;
  let PS = decimalPlaces(tau), CS = decimalPlaces(q);
  for (let j = 0; j < nb; j++) { PS = Math.max(PS, decimalPlaces(market.prices[j])); CS = Math.max(CS, decimalPlaces(market.fixed[j])); }
  for (const c of market.controllers) for (let t = 0; t < c.caps.length; t++) CS = Math.max(CS, decimalPlaces(c.caps[t]));
  if (opts.scale) {
    if (opts.scale.price < PS || opts.scale.cap < CS) throw new Error(`compileFailure: scale ${opts.scale.price}/${opts.scale.cap} too small, needs ${PS}/${CS}`);
    PS = opts.scale.price; CS = opts.scale.cap;
  }
  const P = Array.from({ length: nb }, (_, j) => scaled(market.prices[j], PS));
  const F = Array.from({ length: nb }, (_, j) => scaled(market.fixed[j], CS));
  const tauS = scaled(tau, PS), qS = scaled(q, CS);
  const caps = market.controllers.map((c) => Array.from({ length: c.caps.length }, (_, t) => scaled(c.caps[t], CS)));
  for (const c of caps) for (const x of c) if (x < 0n) throw new Error("compileFailure: negative capacity");

  const conditions: FailureCondition[] = [];
  const zCount = new Set(P.filter((p) => p < tauS).map((p) => p.toString())).size;
  if (opts.maxCells !== undefined && (zCount + 1) * n > opts.maxCells) throw new BudgetExceeded("memory", "compile", `${zCount + 1} conditions × ${n} wallets > ${opts.maxCells.toLocaleString("en-US")} cells`);
  // capacity condition
  {
    const w = caps.map((c) => c.reduce((a, x) => a + x, 0n));
    const total = w.reduce((a, x) => a + x, 0n);
    const b = F.reduce((a, x) => a + x, 0n) + total - qS;
    if (opts.keepAll || b < total) conditions.push({ kind: "capacity", z: null, zScaled: null, w, b });
  }
  // price conditions, one per distinct bin price strictly below τ
  const zs = [...new Set(P.filter((p) => p < tauS).map((p) => p.toString()))].map((s) => BigInt(s)).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const seen = new Set<string>();
  for (const z of zs) {
    if (opts.deadline !== undefined && Date.now() > opts.deadline) throw new BudgetExceeded("time", "compile", `${conditions.length} of ${zs.length + 1} conditions compiled`);
    const w = market.controllers.map((c, i) => {
      let s = 0n;
      const cp = caps[i];
      for (let t = 0; t < cp.length; t++) { const p = P[c.bins[t]]; if (p > z) s += cp[t] * (p - z); }
      return s;
    });
    let Tf = 0n;
    for (let j = 0; j < nb; j++) if (P[j] > z) Tf += F[j] * (P[j] - z);
    const total = w.reduce((a, x) => a + x, 0n);
    const b = Tf + total + qS * (z - tauS);
    if (!opts.keepAll) {
      if (b >= total) continue; // never fires
      const key = `${b}|${w.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const zNum = Number(z) / Number(pow10(PS));
    conditions.push({ kind: "price", z: Number.isFinite(zNum) ? zNum : Number(z.toString() + `e-${PS}`), zScaled: z, w, b });
  }
  return { n, ids: market.controllers.map((c) => c.id), conditions, scale: { price: PS, cap: CS }, q, tau };
}

/* ---------------- evaluating, Q ---------------- */

const cmpDesc = (a: bigint, b: bigint) => (a < b ? 1 : a > b ? -1 : 0);
const cmpAsc = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** Does the coalition S (controller indices) stop the sale? Exact. */
export function fails(sys: FailureSystem, S: Iterable<number>): boolean {
  const idx = [...S];
  for (const c of sys.conditions) {
    let s = 0n;
    for (const i of idx) s += c.w[i];
    if (s > c.b) return true;
  }
  return false;
}

/** The conditions S trips (indices into sys.conditions). */
export function trippedConditions(sys: FailureSystem, S: Iterable<number>): number[] {
  const idx = [...S];
  const out: number[] = [];
  sys.conditions.forEach((c, l) => { let s = 0n; for (const i of idx) s += c.w[i]; if (s > c.b) out.push(l); });
  return out;
}

/** Sum of the r largest (or smallest) entries of a non-negative vector restricted to `allowed`. */
function sortedValues(w: bigint[], allowed: (i: number) => boolean, desc: boolean): bigint[] {
  const v: bigint[] = [];
  for (let i = 0; i < w.length; i++) if (allowed(i)) v.push(w[i]);
  return v.sort(desc ? cmpDesc : cmpAsc);
}

export interface ExactQuorum {
  /** fewest withdrawals that stop the sale; null = no coalition of the allowed controllers does */
  Q: number | null;
  /** a coalition of that size that fails (the Q largest weights of the deciding condition) */
  witness: number[];
  /** the deciding condition (index into sys.conditions), −1 when Q is null */
  condition: number;
}

/**
 * Exact Exit Quorum: the smallest k with TopSum_k(w_ℓ) > b_ℓ for some ℓ. For a fixed condition the
 * heaviest k controllers are the best coalition, so this is exact. `protectedSet` controllers cannot
 * withdraw (their liquidity counts as fixed; b is unchanged because b already includes it).
 */
export function exactQuorum(sys: FailureSystem, protectedSet: ReadonlySet<number> = new Set()): ExactQuorum {
  let best: number | null = null, bestL = -1;
  sys.conditions.forEach((c, l) => {
    if (c.b < 0n) { if (best === null || best > 0) { best = 0; bestL = l; } return; }
    const order = Array.from({ length: sys.n }, (_, i) => i).filter((i) => !protectedSet.has(i) && c.w[i] > 0n).sort((x, y) => cmpDesc(c.w[x], c.w[y]) || x - y);
    let s = 0n;
    for (let r = 0; r < order.length && (best === null || r + 1 < best); r++) {
      s += c.w[order[r]];
      if (s > c.b) { best = r + 1; bestL = l; break; }
    }
  });
  if (best === null) return { Q: null, witness: [], condition: -1 };
  const c = sys.conditions[bestL];
  const witness = Array.from({ length: sys.n }, (_, i) => i).filter((i) => !protectedSet.has(i)).sort((x, y) => cmpDesc(c.w[x], c.w[y]) || x - y).slice(0, best);
  return { Q: best, witness, condition: bestL };
}

/* ---------------- binomials ---------------- */

const binomCache: bigint[][] = [[1n]];
/** C(n, r) exactly (0 when r < 0 or r > n). */
export function binom(n: number, r: number): bigint {
  if (r < 0 || n < 0 || r > n) return 0n;
  while (binomCache.length <= n) {
    const prev = binomCache[binomCache.length - 1];
    const row = new Array<bigint>(prev.length + 1);
    row[0] = 1n; row[prev.length] = 1n;
    for (let i = 1; i < prev.length; i++) row[i] = prev[i - 1] + prev[i];
    binomCache.push(row);
  }
  return binomCache[n][r];
}

/* ---------------- census: exact count of failing k-coalitions ---------------- */

export interface CensusOptions {
  /** branch-and-bound nodes allowed across all levels (default 2,000,000) */
  maxNodes?: number;
  /** wall-clock budget in ms across all levels (default 4000) */
  maxMs?: number;
  /** list the failing coalitions themselves when there are at most this many (default 0: do not list) */
  listLimit?: number;
}

export interface CensusLevel {
  k: number;
  /** C(n, k) */
  total: bigint;
  status: "exact" | "unresolved";
  /** N_k, the number of failing k-coalitions (exact status only) */
  failing: bigint | null;
  /** N_k is certainly within [lower, upper]; equal when exact */
  lower: bigint;
  upper: bigint;
  /** for each controller, how many failing k-coalitions contain it (exact status only) */
  participation: bigint[] | null;
  /** controllers in every failing k-coalition (exact status and N_k > 0 only), by participation order */
  common: number[] | null;
  /** the failing coalitions, when exact and N_k ≤ listLimit */
  coalitions: number[][] | null;
  /** nodes this level visited */
  nodes: number;
  ms: number;
  /** why an unresolved level stopped: out of search nodes, out of time, or refused before allocating its tables */
  reason: null | "nodes" | "time" | "memory";
}

/**
 * Count the failing k-coalitions exactly by branch-and-bound. At a node (prefix chosen, the remaining
 * controllers U in a fixed order, r more to choose) each live condition ℓ has
 *   lower bound s_ℓ + BottomSum_r(w_ℓ, U)   and   upper bound s_ℓ + TopSum_r(w_ℓ, U).
 * If some lower bound exceeds b_ℓ, every one of the C(|U|, r) completions fails; if no upper bound does,
 * none fails, and that condition is dropped from the subtree. Otherwise branch on the next controller.
 * Over budget, the unexplored subtrees are counted as undecided: the level is "unresolved" with
 * lower = proven failing, upper = proven failing + undecided. No count is ever guessed.
 */
export function censusLevel(sys: FailureSystem, k: number, budget: Budget, listLimit = 0): CensusLevel {
  const t0 = Date.now();
  const n = sys.n;
  const total = binom(n, k);
  const empty = (status: CensusLevel["status"], count: bigint): CensusLevel => ({
    k, total, status, failing: status === "exact" ? count : null, lower: count, upper: status === "exact" ? count : total,
    participation: status === "exact" ? new Array(n).fill(0n) : null, common: status === "exact" ? [] : null, coalitions: status === "exact" && listLimit > 0 ? [] : null, nodes: 0, ms: Date.now() - t0, reason: null,
  });
  if (k < 0 || k > n) return { ...empty("exact", 0n), total: 0n };
  const refuse = (reason: "nodes" | "time" | "memory"): CensusLevel => ({ ...empty("unresolved", 0n), reason });
  if (Date.now() > budget.deadline) return refuse("time");
  if (budget.nodesLeft <= 0) return refuse("nodes");

  // conditions that can fire at budget k
  const liveIdx: number[] = [];
  for (let l = 0; l < sys.conditions.length; l++) {
    const c = sys.conditions[l];
    const top = c.w.slice().sort(cmpDesc).slice(0, k).reduce((a, x) => a + x, 0n);
    if (top > c.b) liveIdx.push(l);
  }
  if (!liveIdx.length) return empty("exact", 0n);
  const L = liveIdx.length;
  // allocation guard: the suffix tables below hold 2L(n+1)(k+1) BigInts before the first node is visited
  if (suffixCells(L, n, k) > (budget.maxCells ?? DEFAULT_MAX_CELLS)) return refuse("memory");
  const W = liveIdx.map((l) => sys.conditions[l].w);
  const B = liveIdx.map((l) => sys.conditions[l].b);

  // branching order: controllers that matter most to some live condition first (floats only order, never decide)
  const tops = W.map((w) => Number(w.slice().sort(cmpDesc).slice(0, k).reduce((a, x) => a + x, 0n)) || 1);
  const score = Array.from({ length: n }, (_, i) => Math.max(...W.map((w, a) => Number(w[i]) / tops[a])));
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => score[y] - score[x] || x - y);

  // suffix bounds: TOP[a][t*(k+1)+r], BOT[a][...] over controllers order[t..n-1]
  const K1 = k + 1;
  const TOP: bigint[][] = [], BOT: bigint[][] = [];
  for (let a = 0; a < L; a++) {
    if (Date.now() > budget.deadline) return refuse("time");
    const w = W[a];
    const top = new Array<bigint>((n + 1) * K1).fill(0n), bot = new Array<bigint>((n + 1) * K1).fill(0n);
    const suf: bigint[] = []; // descending
    for (let t = n - 1; t >= 0; t--) {
      const x = w[order[t]];
      let lo = 0, hi = suf.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (suf[mid] >= x) lo = mid + 1; else hi = mid; }
      suf.splice(lo, 0, x);
      let s = 0n, sb = 0n;
      const len = suf.length;
      for (let r = 1; r <= k; r++) {
        if (r <= len) { s += suf[r - 1]; sb += suf[len - r]; }
        top[t * K1 + r] = r <= len ? s : top[t * K1 + r - 1];
        bot[t * K1 + r] = r <= len ? sb : bot[t * K1 + r - 1];
      }
    }
    TOP.push(top); BOT.push(bot);
  }

  const sums = new Array<bigint>(L).fill(0n);
  const chosen: number[] = [];
  let count = 0n, undecided = 0n, nodes = 0, over: false | "nodes" | "time" = false;
  const partPrefix = new Array<bigint>(n).fill(0n); // by original index
  const partSuffix = new Array<bigint>(n + 1).fill(0n); // by order position, difference array
  const listing: number[][] | null = listLimit > 0 ? [] : null;
  let listOverflow = false;

  const addBlock = (t: number, r: number) => {
    const U = n - t;
    const c = binom(U, r);
    count += c;
    for (const i of chosen) partPrefix[i] += c;
    if (r > 0) partSuffix[t] += binom(U - 1, r - 1);
    if (listing && !listOverflow) {
      if (BigInt(listing.length) + c > BigInt(listLimit)) { listOverflow = true; return; }
      // enumerate the r-subsets of order[t..n-1]
      const pick: number[] = [];
      const rec = (s: number, need: number) => {
        if (need === 0) { listing.push([...chosen, ...pick].sort((x, y) => x - y)); return; }
        for (let u = s; u <= n - need; u++) { pick.push(order[u]); rec(u + 1, need - 1); pick.pop(); }
      };
      rec(t, r);
    }
  };

  const visit = (t: number, r: number, active: number[]) => {
    nodes++;
    if (!over && (nodes & 1023) === 0 && Date.now() > budget.deadline) over = "time";
    if (!over && nodes > budget.nodesLeft) over = "nodes";
    const off = t * K1 + r;
    const next: number[] = [];
    for (const a of active) {
      if (sums[a] + BOT[a][off] > B[a]) { addBlock(t, r); return; }
      if (sums[a] + TOP[a][off] > B[a]) next.push(a);
    }
    if (!next.length) return;
    // here 0 < r < n − t (r = 0 or r = |U| makes the two bounds equal)
    if (over) { undecided += binom(n - t, r); return; }
    const i = order[t];
    chosen.push(i);
    for (const a of next) sums[a] += W[a][i];
    visit(t + 1, r - 1, next);
    for (const a of next) sums[a] -= W[a][i];
    chosen.pop();
    visit(t + 1, r, next);
  };
  visit(0, k, Array.from({ length: L }, (_, a) => a));
  budget.nodesLeft -= nodes;

  const ms = Date.now() - t0;
  if (undecided > 0n) {
    return { k, total, status: "unresolved", failing: null, lower: count, upper: count + undecided, participation: null, common: null, coalitions: null, nodes, ms, reason: over || "nodes" };
  }
  const participation = partPrefix.slice();
  let acc = 0n;
  for (let p = 0; p < n; p++) { acc += partSuffix[p]; participation[order[p]] += acc; }
  const common = count > 0n ? order.filter((i) => participation[i] === count) : [];
  return {
    k, total, status: "exact", failing: count, lower: count, upper: count, participation, common,
    coalitions: listing && !listOverflow ? listing.sort((x, y) => { for (let u = 0; u < x.length; u++) if (x[u] !== y[u]) return x[u] - y[u]; return 0; }) : null,
    nodes, ms, reason: null,
  };
}

export interface Census {
  /** exact Q (null: no coalition fails) */
  Q: number | null;
  levels: CensusLevel[];
  nodes: number;
  ms: number;
  budget: { maxNodes: number; maxMs: number };
}

/**
 * The census for k = Q .. Q + extra (capped at n), under one shared budget, smallest k first.
 * Below Q nothing fails (N_k = 0) by definition of Q.
 */
export function census(sys: FailureSystem, opts: CensusOptions & { extra?: number; ks?: number[]; budget?: Budget } = {}): Census {
  const t0 = Date.now();
  const maxNodes = opts.maxNodes ?? 2_000_000, maxMs = opts.maxMs ?? 4000;
  // a caller's shared budget (one deadline for every stage), or one of the census's own
  const budget: Budget = opts.budget ?? { nodesLeft: maxNodes, deadline: t0 + maxMs };
  const { Q } = exactQuorum(sys);
  const ks = opts.ks ?? (Q === null ? [] : Array.from({ length: (opts.extra ?? 3) + 1 }, (_, d) => Q + d).filter((k) => k <= sys.n));
  const levels = ks.map((k) => censusLevel(sys, k, budget, opts.listLimit ?? 0));
  return { Q, levels, nodes: levels.reduce((a, l) => a + l.nodes, 0), ms: Date.now() - t0, budget: { maxNodes, maxMs } };
}

/* ---------------- minimum coalition substitution D(H) ---------------- */

export interface Substitution {
  /** |H| */
  k: number;
  /** min over failing S with |S| = |H| of |H \ S|; 0 when H itself fails; null when no |H|-coalition fails */
  D: number | null;
  /** a failing coalition at that distance (sorted indices), null with D */
  witness: number[] | null;
  /** members of H the witness drops, and the controllers it adds instead */
  dropped: number[];
  added: number[];
  /** the condition the witness trips (index into sys.conditions) */
  condition: number;
}

/**
 * D(H): the fewest members of a non-failing coalition H that must be swapped for outsiders to reach a
 * failing coalition of the same size. Exact: for a fixed condition ℓ and swap count r, the heaviest
 * reachable coalition drops H's r lightest members and adds the r heaviest outsiders,
 *   M_ℓ(r) = Σ_{i∈H} w_ℓi − BottomSum_r(w_ℓ, H) + TopSum_r(w_ℓ, H^c),
 * so some coalition at distance r fails iff max_ℓ (M_ℓ(r) − b_ℓ) > 0, and D = the least such r.
 * O(m n log n). The witness is that swap for the first condition that reaches D.
 */
export function substitutionDistance(sys: FailureSystem, H: number[]): Substitution {
  const k = H.length;
  const inH = new Set(H);
  if (inH.size !== k) throw new Error("substitutionDistance: H has duplicates");
  const out = Array.from({ length: sys.n }, (_, i) => i).filter((i) => !inH.has(i));
  const rMax = Math.min(k, out.length);
  let D: number | null = null, best: { l: number; drop: number[]; add: number[] } | null = null;
  sys.conditions.forEach((c, l) => {
    const hs = H.slice().sort((x, y) => cmpAsc(c.w[x], c.w[y]) || y - x); // lightest first
    const os = out.slice().sort((x, y) => cmpDesc(c.w[x], c.w[y]) || x - y); // heaviest first
    let M = H.reduce((a, i) => a + c.w[i], 0n);
    const limit = D === null ? rMax : D - 1;
    for (let r = 0; r <= limit; r++) {
      if (r > 0) M += c.w[os[r - 1]] - c.w[hs[r - 1]];
      if (M > c.b) { D = r; best = { l, drop: hs.slice(0, r), add: os.slice(0, r) }; break; }
    }
  });
  if (D === null || best === null) return { k, D: null, witness: null, dropped: [], added: [], condition: -1 };
  const b: { l: number; drop: number[]; add: number[] } = best;
  const drop = new Set(b.drop);
  const witness = [...H.filter((i) => !drop.has(i)), ...b.add].sort((x, y) => x - y);
  return { k, D, witness, dropped: b.drop.slice().sort((x, y) => x - y), added: b.add.slice().sort((x, y) => x - y), condition: b.l };
}

/** The largest-LP stress test's k-coalition: controllers by sell-side value Σ cap × price, ties by index. */
export function largestInventoryCoalition(market: PlainBinMarket, k: number): number[] {
  const value = market.controllers.map((c) => { let s = 0; for (let t = 0; t < c.caps.length; t++) s += c.caps[t] * market.prices[c.bins[t]]; return s; });
  return value.map((v, i) => [i, v] as const).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, k).map(([i]) => i);
}

/* ---------------- protecting existing liquidity ---------------- */

export interface ProtectionSweepRow {
  index: number;
  id: string;
  /** exact Q when this one controller cannot withdraw (null: no coalition of the others stops the sale) */
  Q: number | null;
}

/**
 * Q after fully protecting each single controller in turn. Per condition the controllers are sorted once;
 * protecting the one at sorted position p shifts the prefix sums past p, and the least r with a prefix
 * above b is found by binary search (prefix sums of non-negative weights only grow). O(m n log n).
 */
export function protectionSweep(sys: FailureSystem, deadline = Infinity): ProtectionSweepRow[] {
  const n = sys.n;
  const best: Array<number | null> = new Array(n).fill(null);
  const better = (i: number, r: number) => { if (best[i] === null || r < (best[i] as number)) best[i] = r; };
  for (const c of sys.conditions) {
    if (Date.now() > deadline) throw new BudgetExceeded("time", "protection sweep");
    if (c.b < 0n) { for (let i = 0; i < n; i++) better(i, 0); continue; }
    const o = Array.from({ length: n }, (_, i) => i).sort((x, y) => cmpDesc(c.w[x], c.w[y]) || x - y);
    const pre = new Array<bigint>(n + 1).fill(0n);
    for (let r = 0; r < n; r++) pre[r + 1] = pre[r] + c.w[o[r]];
    for (let p = 0; p < n; p++) {
      const wi = c.w[o[p]];
      // prefix of the others with r members: r ≤ p → pre[r]; r > p → pre[r + 1] − w_i
      const sumR = (r: number) => (r <= p ? pre[r] : pre[r + 1] - wi);
      if (sumR(n - 1) <= c.b) continue;
      let lo = 1, hi = n - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sumR(mid) > c.b) hi = mid; else lo = mid + 1; }
      better(o[p], lo);
    }
  }
  return sys.ids.map((id, i) => ({ index: i, id, Q: best[i] }));
}

export interface MinProtection {
  k: number;
  status: "optimal" | "infeasible" | "budget";
  /** smallest set of controllers whose protection makes the sale survive any k withdrawals */
  protect: number[];
  /** failing coalitions the oracle returned (at most one per condition and round, each the shortest heaviest-first prefix that fails; each became a "protect at least one of these" cut) */
  cuts: number[][];
  iterations: number;
  /** exact Q with `protect` protected */
  quorumAfter: number | null;
}

/**
 * Fewest elements hitting every set (exact: iterative deepening, pruned by a greedy packing of pairwise
 * disjoint open sets, each of which needs its own element); ties broken by `rank` order.
 */
function minHittingSet(sets: number[][], rank: (i: number) => number, maxNodes = 2_000_000, deadline = Infinity): number[] | null {
  let nodes = 0;
  const chosen = new Set<number>();
  const search = (depth: number): boolean => {
    if (++nodes > maxNodes) throw new BudgetExceeded("nodes", "hitting set");
    if ((nodes & 15) === 0 && Date.now() > deadline) throw new BudgetExceeded("time", "hitting set");
    const open = sets.filter((s) => !s.some((i) => chosen.has(i)));
    if (!open.length) return true;
    if (depth === 0) return false;
    // lower bound: disjoint open sets (smallest first)
    const used = new Set<number>();
    let packed = 0;
    for (const s of open.slice().sort((a, b) => a.length - b.length)) {
      if (s.some((i) => used.has(i))) continue;
      packed++;
      for (const i of s) used.add(i);
      if (packed > depth) return false;
    }
    const pick = open.reduce((a, b) => (b.length < a.length ? b : a));
    for (const i of pick.slice().sort((x, y) => rank(x) - rank(y))) {
      chosen.add(i);
      if (search(depth - 1)) return true;
      chosen.delete(i);
    }
    return false;
  };
  for (let d = 0; d <= sets.length; d++) {
    chosen.clear();
    if (search(d)) return [...chosen].sort((x, y) => x - y);
  }
  return null;
}

/**
 * The fewest controllers to protect (they keep their liquidity in place) so that the sale survives any
 * k withdrawals by the others, by constraint generation: solve the hitting set over the failing
 * coalitions found so far, ask the exact worst-coalition oracle for a failing k-coalition of the
 * unprotected, add it as a cut, repeat. Optimal when the oracle finds none.
 */
export function minProtection(sys: FailureSystem, k: number, opts: { maxIterations?: number; rank?: (i: number) => number; maxNodes?: number; deadline?: number } = {}): MinProtection {
  const cuts: number[][] = [];
  const rank = opts.rank ?? ((i: number) => i);
  const maxIt = opts.maxIterations ?? 200;
  // each condition's controllers by weight, heaviest first (sorted once)
  const sorted = sys.conditions.map((c) => Array.from({ length: sys.n }, (_, i) => i).filter((i) => c.w[i] > 0n).sort((x, y) => cmpDesc(c.w[x], c.w[y]) || x - y));
  const deadline = opts.deadline ?? Infinity;
  for (let it = 1; it <= maxIt; it++) {
    if (Date.now() > deadline) return { k, status: "budget", protect: [], cuts, iterations: it, quorumAfter: null };
    let P: number[] | null;
    try { P = minHittingSet(cuts, rank, opts.maxNodes, deadline); } catch (e) { if (e instanceof BudgetExceeded) return { k, status: "budget", protect: [], cuts, iterations: it, quorumAfter: null }; throw e; }
    if (P === null) return { k, status: "infeasible", protect: [], cuts, iterations: it, quorumAfter: null };
    const prot = new Set(P);
    // oracle: every condition whose k heaviest unprotected controllers exceed b gives a failing coalition
    const found = new Map<string, number[]>();
    for (let l = 0; l < sys.conditions.length; l++) {
      const c = sys.conditions[l];
      if (c.b < 0n) return { k, status: "infeasible", protect: [], cuts, iterations: it, quorumAfter: null }; // fails with nobody leaving
      // the heaviest unprotected controllers, stopping at the first prefix that trips the condition: a
      // minimal failing coalition of at most k members (a smaller cut is a stronger one)
      const order: number[] = [];
      let s = 0n;
      for (const i of sorted[l]) {
        if (order.length === k || s > c.b) break;
        if (!prot.has(i)) { order.push(i); s += c.w[i]; }
      }
      if (s > c.b) { const cut = order.sort((x, y) => x - y); found.set(cut.join(","), cut); }
    }
    if (!found.size) return { k, status: "optimal", protect: P, cuts, iterations: it, quorumAfter: exactQuorum(sys, prot).Q };
    cuts.push(...found.values());
  }
  return { k, status: "budget", protect: [], cuts, iterations: maxIt, quorumAfter: null };
}

/* ---------------- dependencies and relevance, certified from the sweep ---------------- */

/**
 * The wallets in every failing k-coalition, from the protection sweep alone (no census).
 *
 * Let Q_i⁺ be Q with controller i protected (protectionSweep; null when no coalition of the others
 * stops the sale). Failure is monotone, so for Q ≤ k ≤ n − 1:
 *   i is in every failing k-coalition ⟺ no failing k-coalition avoids i ⟺ no coalition of the others
 *   of size ≤ k fails (a failing smaller one extends to size k inside the n − 1 others) ⟺ Q_i⁺ > k,
 * with Q_i⁺ = null counting as ∞. At k = n the only k-coalition is everyone, so every wallet is in it.
 * For k < Q no k-coalition fails and "in every failing one" is vacuous: null. Also null when Q is null.
 */
export function commonDependenciesAt(sweep: ProtectionSweepRow[], Q: number | null, k: number): number[] | null {
  const n = sweep.length;
  if (Q === null || k < Q || k > n || k < 0) return null;
  if (k === n) return sweep.map((r) => r.index);
  return sweep.filter((r) => r.Q === null || r.Q > k).map((r) => r.index);
}

/**
 * The largest coalition size at which controller i is still in every failing coalition: Q_i⁺ − 1, or
 * null when it stays essential at every size (Q_i⁺ = null). Only meaningful when Q_i⁺ > Q (i is
 * essential at Q at all); otherwise returns a value below Q.
 */
export const essentialThrough = (protectedQ: number | null): number | null => (protectedQ === null ? null : protectedQ - 1);

/**
 * Controllers that can matter at budget k: positive weight in some condition that k withdrawals can
 * trip (TopSum_k(w_ℓ) > b_ℓ). Whether any k-coalition fails depends only on those conditions, so a
 * controller outside this set never changes a k-coalition's verdict. At k = Q every failing
 * Q-coalition lies inside the set (a failing one with an irrelevant member would fail without it, with
 * Q − 1 members), so N_Q is also the count among C(|R|, Q) coalitions of relevant controllers.
 */
export function relevantAt(sys: FailureSystem, k: number, deadline = Infinity): { relevant: number[]; liveConditions: number } {
  const rel = new Array<boolean>(sys.n).fill(false);
  let live = 0;
  for (const c of sys.conditions) {
    if (Date.now() > deadline) throw new BudgetExceeded("time", "relevance");
    const top = c.w.slice().sort(cmpDesc).slice(0, Math.max(0, k)).reduce((a, x) => a + x, 0n);
    if (top <= c.b) continue;
    live++;
    for (let i = 0; i < sys.n; i++) if (c.w[i] > 0n) rel[i] = true;
  }
  return { relevant: rel.flatMap((x, i) => (x ? [i] : [])), liveConditions: live };
}
