/**
 * Karp–Luby–Madras union estimator for the number of failing k-coalitions: a FALLBACK, used only when
 * the exact census (failure-compiler.ts) runs out of budget. Its output is an estimate with a standard
 * error and is always labelled as such; the census's proven [lower, upper] bounds stay alongside it.
 *
 * The failing k-coalitions are the union of A_ℓ = {S : |S| = k, w_ℓ(S) > b_ℓ}. Each A_ℓ alone is one
 * knapsack-type constraint; with the controllers sorted by w_ℓ the single-condition branch-and-bound
 * resolves it into disjoint blocks "this prefix plus any r of the controllers after position t", which
 * give both C_ℓ = |A_ℓ| and uniform sampling inside A_ℓ. With W = Σ_ℓ C_ℓ:
 *   pick ℓ with probability C_ℓ / W, pick S uniformly in A_ℓ, return Z = W / d(S),
 * d(S) = number of conditions S trips. E[Z] = Σ_ℓ Σ_{S∈A_ℓ} 1/d(S) = |∪ A_ℓ| (unbiased), and
 * Var(Z)/E[Z]² ≤ m − 1 for m non-empty conditions (Karp, Luby & Madras, J. Algorithms 10, 1989).
 *
 * If a single condition cannot be resolved within the budget the estimator is unavailable (it does not
 * fall back to anything weaker).
 */
import { binom, type FailureSystem } from "./failure-compiler.js";

export interface Block { prefix: number[]; order: number[]; t: number; r: number; count: bigint }

export interface ConditionCount { status: "exact" | "budget"; count: bigint; blocks: Block[]; nodes: number }

const desc = (a: bigint, b: bigint) => (a < b ? 1 : a > b ? -1 : 0);

/** Exact |{S : |S| = k, Σ_{i∈S} w_i > b}| as disjoint blocks. */
export function conditionBlocks(w: bigint[], b: bigint, k: number, maxNodes = 1_000_000, deadline = Infinity): ConditionCount {
  const n = w.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => desc(w[x], w[y]) || x - y);
  const pre = new Array<bigint>(n + 1).fill(0n);
  for (let t = 0; t < n; t++) pre[t + 1] = pre[t] + w[order[t]];
  const blocks: Block[] = [];
  const prefix: number[] = [];
  let count = 0n, nodes = 0, over = false;
  const visit = (t: number, r: number, s: bigint) => {
    if (over) return;
    if (++nodes > maxNodes || ((nodes & 1023) === 0 && Date.now() > deadline)) { over = true; return; }
    if (r > n - t) return;
    const top = s + pre[t + r] - pre[t];
    if (top <= b) return;
    const bot = s + pre[n] - pre[n - r];
    if (bot > b) { const c = binom(n - t, r); count += c; blocks.push({ prefix: prefix.slice(), order, t, r, count: c }); return; }
    prefix.push(order[t]);
    visit(t + 1, r - 1, s + w[order[t]]);
    prefix.pop();
    visit(t + 1, r, s);
  };
  visit(0, k, 0n);
  return { status: over ? "budget" : "exact", count, blocks: over ? [] : blocks, nodes };
}

/** Seeded PRNG (mulberry32). */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in [0, n) for a BigInt n ≥ 1 (rejection sampling on 32-bit chunks). */
export function randBelow(n: bigint, rnd: () => number): bigint {
  if (n <= 0n) throw new Error("randBelow: n must be positive");
  const bits = n.toString(2).length;
  const chunks = Math.ceil(bits / 32);
  const mask = (1n << BigInt(bits)) - 1n;
  for (;;) {
    let x = 0n;
    for (let c = 0; c < chunks; c++) x = (x << 32n) | BigInt(Math.floor(rnd() * 4294967296));
    x &= mask;
    if (x < n) return x;
  }
}

/** Uniform r-subset of order[t..] (Floyd's algorithm). */
function sampleSubset(order: number[], t: number, r: number, rnd: () => number): number[] {
  const N = order.length - t;
  const pick = new Set<number>();
  for (let j = N - r; j < N; j++) {
    const x = Math.floor(rnd() * (j + 1));
    pick.add(pick.has(x) ? j : x);
  }
  return [...pick].map((u) => order[t + u]);
}

/** Draw S uniformly from the blocks of one condition. */
export function sampleFromBlocks(cc: ConditionCount, rnd: () => number): number[] {
  let x = randBelow(cc.count, rnd);
  for (const bl of cc.blocks) {
    if (x < bl.count) return [...bl.prefix, ...sampleSubset(bl.order, bl.t, bl.r, rnd)];
    x -= bl.count;
  }
  throw new Error("sampleFromBlocks: ran off the end");
}

export type UnionEstimate =
  | {
      status: "estimate";
      k: number;
      /** estimated number of failing k-coalitions (an estimate: not a count) */
      estimate: number;
      /** standard error of the estimate */
      se: number;
      samples: number;
      /** conditions with at least one failing k-coalition */
      conditions: number;
      /** Σ_ℓ C_ℓ, an upper bound on the union (exact) */
      sumCounts: bigint;
      /** the largest single C_ℓ, a lower bound on the union (exact) */
      maxCount: bigint;
      seed: number;
    }
  | { status: "unavailable"; k: number; reason: string };

/** Per-condition exact counts for budget k (only conditions that can fire). */
export function conditionCounts(sys: FailureSystem, k: number, maxNodes = 1_000_000, deadline = Infinity): { status: "exact" | "budget"; counts: Array<{ l: number; cc: ConditionCount }>; nodes: number } {
  const counts: Array<{ l: number; cc: ConditionCount }> = [];
  let left = maxNodes;
  for (let l = 0; l < sys.conditions.length; l++) {
    const c = sys.conditions[l];
    if (Date.now() > deadline) return { status: "budget", counts, nodes: maxNodes - left };
    const cc = conditionBlocks(c.w, c.b, k, left, deadline);
    left -= cc.nodes;
    if (cc.status === "budget") return { status: "budget", counts, nodes: maxNodes - left };
    if (cc.count > 0n) counts.push({ l, cc });
  }
  return { status: "exact", counts, nodes: maxNodes - left };
}

export function karpLuby(sys: FailureSystem, k: number, opts: { samples?: number; seed?: number; maxNodes?: number; deadline?: number } = {}): UnionEstimate {
  const samples = opts.samples ?? 10_000, seed = opts.seed ?? 1;
  const deadline = opts.deadline ?? Infinity;
  if (Date.now() > deadline) return { status: "unavailable", k, reason: "the shared budget was already spent" };
  const cc = conditionCounts(sys, k, opts.maxNodes ?? 1_000_000, deadline);
  if (cc.status === "budget") return { status: "unavailable", k, reason: "a single condition could not be counted within the budget" };
  const list = cc.counts;
  const W = list.reduce((a, x) => a + x.cc.count, 0n);
  const maxCount = list.reduce((a, x) => (x.cc.count > a ? x.cc.count : a), 0n);
  if (W === 0n) return { status: "estimate", k, estimate: 0, se: 0, samples: 0, conditions: 0, sumCounts: 0n, maxCount: 0n, seed };
  const rnd = mulberry32(seed);
  const Wn = Number(W);
  let sum = 0, sumSq = 0;
  for (let s = 0; s < samples; s++) {
    if ((s & 255) === 255 && Date.now() > deadline) return { status: "unavailable", k, reason: "out of time while sampling" };
    let x = randBelow(W, rnd);
    let pick = list[list.length - 1];
    for (const e of list) { if (x < e.cc.count) { pick = e; break; } x -= e.cc.count; }
    const S = sampleFromBlocks(pick.cc, rnd);
    let d = 0;
    for (const e of list) { const c = sys.conditions[e.l]; let t = 0n; for (const i of S) t += c.w[i]; if (t > c.b) d++; }
    const z = Wn / d;
    sum += z; sumSq += z * z;
  }
  const mean = sum / samples;
  const variance = samples > 1 ? Math.max(0, (sumSq - samples * mean * mean) / (samples - 1)) : 0;
  return { status: "estimate", k, estimate: mean, se: Math.sqrt(variance / samples), samples, conditions: list.length, sumCounts: W, maxCount, seed };
}
