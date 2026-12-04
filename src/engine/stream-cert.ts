/**
 * Streaming certificates: decide "does the sale still survive any k withdrawals?" after a state change
 * from signed bounds, without re-ranking controllers, and fall back to a full recompute when the bounds
 * cannot decide.
 *
 * With the failure conditions of failure-compiler.ts, the sale survives every k-coalition iff
 *   M_ℓ = b_ℓ − TopSum_k(w_ℓ) ≥ 0   for every condition ℓ
 * (TopSum_k = sum of the k largest entries). After a change w' = w + Δw, b' = b + Δb on the SAME
 * controller universe and the SAME price grid, TopSum_k is subadditive and, evaluated on the old top-k
 * set, at least TopSum_k(w) + BottomSum_k(Δw), so
 *   M_ℓ + Δb_ℓ − TopSum_k(Δw_ℓ)  ≤  M'_ℓ  ≤  M_ℓ + Δb_ℓ − BottomSum_k(Δw_ℓ).
 * Every lower bound ≥ 0 certifies "survives"; any upper bound < 0 certifies "fails"; otherwise recompute.
 * TopSum/BottomSum run over the whole n-vector (unchanged controllers contribute 0), so a sparse change
 * of s entries costs O(s log s) per condition. Exact integers throughout: no tolerance.
 *
 * Scope: a certificate covers the two observed states only. A new bin price (the grid changed), a
 * changed sale (q, τ) or different decimal scales always mean recompute. A monitor should keep the
 * states apart: last observed (recomputed), certified update, pending recompute, stale.
 */
import { compileFailure, type CompileOptions, type FailureSystem, type PlainBinMarket } from "./failure-compiler.js";

export interface StreamBase {
  k: number;
  /** controller ids, the universe the bounds are valid on */
  ids: string[];
  /** condition keys ("cap" or the scaled bin price) in condition order */
  keys: string[];
  w: bigint[][];
  b: bigint[];
  /** M_ℓ = b_ℓ − TopSum_k(w_ℓ) */
  M: bigint[];
  scale: { price: number; cap: number };
  q: number;
  tau: number;
}

export type StreamStatus = "survives" | "fails" | "recompute";

export interface StreamVerdict {
  status: StreamStatus;
  /** why the bounds could not decide, or what they certified */
  reason: string;
  /** conditions whose bounds were evaluated */
  conditions: number;
  /** changed (condition, controller) entries */
  changed: number;
}

const desc = (a: bigint, b: bigint) => (a < b ? 1 : a > b ? -1 : 0);
const conditionKey = (c: FailureSystem["conditions"][number]) => (c.kind === "capacity" ? "cap" : (c.zScaled as bigint).toString());

/** Sum of the k largest (top) or k smallest (bottom) entries of an n-vector given by its non-zero entries. */
export function sparseExtremeSum(nonzero: bigint[], n: number, k: number, which: "top" | "bottom"): bigint {
  const v = nonzero.slice().sort(desc);
  const pos = v.filter((x) => x > 0n), neg = v.filter((x) => x < 0n);
  const zeros = n - pos.length - neg.length;
  if (zeros < 0) throw new Error("sparseExtremeSum: more entries than n");
  let s = 0n, left = k;
  if (which === "top") {
    for (const x of pos) { if (!left) break; s += x; left--; }
    left = Math.max(0, left - zeros);
    for (const x of neg) { if (!left) break; s += x; left--; } // neg is descending: the largest negatives first
  } else {
    for (let i = neg.length - 1; i >= 0 && left; i--) { s += neg[i]; left--; }
    left = Math.max(0, left - zeros);
    for (let i = pos.length - 1; i >= 0 && left; i--) { s += pos[i]; left--; }
  }
  return s;
}

/** The base state for budget k: every condition (compile it with keepAll) and its margin M_ℓ. */
export function streamBase(sys: FailureSystem, k: number): StreamBase {
  const M = sys.conditions.map((c) => c.b - c.w.slice().sort(desc).slice(0, k).reduce((a, x) => a + x, 0n));
  return { k, ids: sys.ids.slice(), keys: sys.conditions.map(conditionKey), w: sys.conditions.map((c) => c.w.slice()), b: sys.conditions.map((c) => c.b), M, scale: { ...sys.scale }, q: sys.q, tau: sys.tau };
}

/** Does the base survive any k withdrawals? (all M_ℓ ≥ 0) */
export function baseSurvives(base: StreamBase): boolean {
  return base.M.every((m) => m >= 0n);
}

/**
 * Certify from an explicit sparse delta: db[ℓ] and, per condition, the changed controller entries
 * (index into base.ids → Δw). `n` is the size of the controller universe (≥ base.ids.length when
 * controllers were added with w = 0 in the base).
 */
export function certifyDelta(base: StreamBase, db: bigint[], dw: Array<Map<number, bigint>>, n = base.ids.length): StreamVerdict {
  let anyUnknown = false, changed = 0;
  for (let l = 0; l < base.M.length; l++) {
    const d = [...dw[l].values()].filter((x) => x !== 0n);
    changed += d.length;
    const lower = base.M[l] + db[l] - sparseExtremeSum(d, n, base.k, "top");
    const upper = base.M[l] + db[l] - sparseExtremeSum(d, n, base.k, "bottom");
    if (upper < 0n) return { status: "fails", reason: `certified: condition ${l} has margin at most ${upper} < 0`, conditions: l + 1, changed };
    if (lower < 0n) anyUnknown = true;
  }
  return anyUnknown
    ? { status: "recompute", reason: "the bounds straddle 0 for at least one condition", conditions: base.M.length, changed }
    : { status: "survives", reason: "certified: every condition keeps a margin ≥ 0", conditions: base.M.length, changed };
}

/**
 * Certify the transition from `base` to a new market state for the same sale. Compiles the new state
 * at the base's scales (keepAll), aligns conditions by price and controllers by id, and applies
 * certifyDelta. Returns "recompute" when the grid, the sale or the scales differ.
 */
export function certifyTransition(base: StreamBase, next: PlainBinMarket, q: number, tau: number): StreamVerdict & { nextSystem: FailureSystem | null } {
  const none = (reason: string) => ({ status: "recompute" as const, reason, conditions: 0, changed: 0, nextSystem: null });
  if (q !== base.q || tau !== base.tau) return none("the sale changed");
  let sys: FailureSystem;
  try { sys = compileFailure(next, q, tau, { keepAll: true, scale: base.scale } satisfies CompileOptions); } catch { return none("the new state needs finer decimal scales"); }
  const keys = sys.conditions.map(conditionKey);
  if (keys.length !== base.keys.length || keys.some((x, l) => x !== base.keys[l])) return none("the price grid changed");
  // controller universe: base ids, then ids new in the next state
  const index = new Map(base.ids.map((id, i) => [id, i]));
  const extra = sys.ids.filter((id) => !index.has(id));
  extra.forEach((id, j) => index.set(id, base.ids.length + j));
  const n = base.ids.length + extra.length;
  const nextIdx = sys.ids.map((id) => index.get(id)!);
  const db = sys.conditions.map((c, l) => c.b - base.b[l]);
  const dw = sys.conditions.map((c, l) => {
    const m = new Map<number, bigint>();
    const seen = new Set<number>();
    c.w.forEach((x, i) => { const u = nextIdx[i]; seen.add(u); const old = u < base.ids.length ? base.w[l][u] : 0n; if (x !== old) m.set(u, x - old); });
    base.w[l].forEach((x, u) => { if (!seen.has(u) && x !== 0n) m.set(u, -x); }); // controllers that left
    return m;
  });
  return { ...certifyDelta(base, db, dw, n), nextSystem: sys };
}

/** A naive absolute bound, for comparison: |Δb| + TopSum_k(|Δw|) either way. Same certify/recompute semantics. */
export function certifyDeltaNaive(base: StreamBase, db: bigint[], dw: Array<Map<number, bigint>>, n = base.ids.length): StreamStatus {
  let unknown = false;
  for (let l = 0; l < base.M.length; l++) {
    const abs = [...dw[l].values()].map((x) => (x < 0n ? -x : x));
    const slack = (db[l] < 0n ? -db[l] : db[l]) + sparseExtremeSum(abs, n, base.k, "top");
    if (base.M[l] + slack < 0n) return "fails";
    if (base.M[l] - slack < 0n) unknown = true;
  }
  return unknown ? "recompute" : "survives";
}
