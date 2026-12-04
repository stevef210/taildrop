/**
 * Robust Execution Envelope (src/engine/envelope.ts): one precomputation answers the worst-case
 * depth curve at any τ and the worst-case proceeds at any sale size. Checked against dualCurve on
 * captured pools, and against exhaustive coalition enumeration on random small markets.
 */
import { describe, it, expect } from "vitest";
import { buildMarket } from "../src/model/build.js";
import {
  type Market, sparse, dualCurve, enumerateWorst, depth, proceeds, capacityWithout, quorumFromCurve, totalCapacity,
} from "../src/engine/quorum.js";
import {
  buildEnvelope, envelopeDepth, envelopeDepthArg, envelopeDepthScan, worstProceeds,
  worstCoalitionForDepth, worstCoalitionForProceeds,
} from "../src/engine/envelope.js";
import { fixtures } from "./load-fixtures.js";

// Seeded PRNG (mulberry32) so failures are reproducible.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** |a − b| within 1e-9 relative to b, plus 1e-12 of the market's scale. */
function close(a: number, b: number, scale: number, rel = 1e-9) {
  return Math.abs(a - b) <= rel * Math.abs(b) + 1e-12 * scale;
}
function expectCurve(got: ArrayLike<number>, want: ArrayLike<number>, scale: number, label: string) {
  expect(got.length).toBe(want.length);
  for (let k = 0; k < want.length; k++) {
    if (!close(got[k], want[k], scale)) throw new Error(`${label} k=${k}: envelope ${got[k]} vs reference ${want[k]}`);
  }
}

/** Every coalition of exactly k controllers out of n. */
function* combos(n: number, k: number): Generator<number[]> {
  const c = Array.from({ length: k }, (_, i) => i);
  if (k > n) return;
  while (true) {
    yield c.slice();
    let i = k - 1;
    while (i >= 0 && c[i] === n - k + i) i--;
    if (i < 0) return;
    c[i]++;
    for (let j = i + 1; j < k; j++) c[j] = c[j - 1] + 1;
  }
}

/** Exhaustive worst proceeds of selling q after exactly k withdrawals (null if any coalition can't fill). */
function bruteWorstProceeds(m: Market, q: number, k: number): number | null {
  let best = Infinity;
  for (const S of combos(m.controllers.length, k)) {
    const p = proceeds(capacityWithout(m, S), m.prices, q);
    if (p === null) return null;
    if (p < best) best = p;
  }
  return best;
}

/** Random small market: prices around τ = 1 (some at τ, some duplicated, some empty bins), sparse owners, fixed capacity. */
function randomMarket(r: () => number): Market {
  const nb = 2 + Math.floor(r() * 11);
  const raw: number[] = [];
  for (let j = 0; j < nb; j++) {
    const u = r();
    if (u < 0.1) raw.push(1); // exactly at τ
    else if (u < 0.15 && raw.length) raw.push(raw[raw.length - 1]); // duplicate price
    else raw.push(0.75 + 0.45 * r());
  }
  const prices = Float64Array.from(raw.sort((a, b) => b - a));
  const fixed = Float64Array.from(prices, () => (r() < 0.35 ? r() * 50 : 0));
  const n = 1 + Math.floor(r() * 7);
  const controllers = Array.from({ length: n }, (_, i) => {
    const nbins = 1 + Math.floor(r() * Math.min(4, nb));
    const entries = new Map<number, number>();
    for (let t = 0; t < nbins; t++) entries.set(Math.floor(r() * nb), r() < 0.1 ? 0 : 1 + r() * 100);
    return { id: `o${i}`, alloc: sparse([...entries.entries()]) };
  });
  return { prices, fixed, controllers };
}

const EPS = [0.01, 0.02, 0.05, 0.1, 0.2];

describe("(a) envelope depth equals dualCurve on captured pools", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) {
    it(`${f.name} ${side}`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const env = buildEnvelope(b.market);
      for (const eps of [...EPS, 0, 0.001, 0.5, 0.9]) {
        const tau = b.spotPrice * (1 - eps);
        const dual = dualCurve(b.market, tau);
        const scale = Math.max(1e-300, dual.worstDepth[0]);
        const got = envelopeDepthArg(env, tau);
        expect(got.scanned).toBe(false);
        expectCurve(got.worstDepth, dual.worstDepth, scale, `${f.name} ${side} ε=${eps}`);
        expectCurve(envelopeDepthScan(env, tau).worstDepth, dual.worstDepth, scale, `scan ${f.name} ${side} ε=${eps}`);
        // the recovered coalition attains R_k in the primal
        for (let k = 0; k <= env.n; k += Math.max(1, Math.floor(env.n / 6))) {
          const S = worstCoalitionForDepth(env, tau, k);
          expect(S.length).toBe(k);
          const d = depth(capacityWithout(b.market, S), b.market.prices, tau);
          expect(close(d, dual.worstDepth[k], scale, 1e-8)).toBe(true);
        }
      }
    });
  }
});

describe("(b) random small markets vs exhaustive coalitions", () => {
  it("depth: envelope = enumerateWorst = dualCurve for many τ", () => {
    const r = rng(20261203);
    for (let trial = 0; trial < 300; trial++) {
      const m = randomMarket(r);
      const env = buildEnvelope(m);
      const taus = [1, 0.97, 0.9, 0.8, ...Array.from(m.prices).slice(0, 3), 0.7 + 0.5 * r()];
      for (const tau of taus) {
        const brute = enumerateWorst(m, tau);
        const scale = Math.max(1e-300, totalCapacity(m).reduce((s, x) => s + x, 0));
        const got = envelopeDepth(env, tau);
        expectCurve(got, brute, scale, `trial ${trial} τ=${tau} vs enumerateWorst`);
        expectCurve(got, dualCurve(m, tau).worstDepth, scale, `trial ${trial} τ=${tau} vs dualCurve`);
      }
    }
  });

  it("proceeds: V_k(q) = exhaustive min over k-coalitions of proceeds()", () => {
    const r = rng(77);
    let filled = 0, unfillable = 0;
    for (let trial = 0; trial < 300; trial++) {
      const m = randomMarket(r);
      const env = buildEnvelope(m);
      const total = env.C[0];
      const qs = [0, total * 0.01, total * r(), total * 0.5, total * 0.999, total * 1.2, ...Array.from(env.C).map((c) => c * 0.999)];
      for (const q of qs) {
        const got = worstProceeds(env, q);
        for (let k = 0; k <= env.n; k++) {
          const want = bruteWorstProceeds(m, q, k);
          if (want === null) { expect(got[k]).toBeNull(); unfillable++; continue; }
          filled++;
          expect(got[k]).not.toBeNull();
          if (!close(got[k]!, want, Math.max(1e-300, total))) throw new Error(`trial ${trial} q=${q} k=${k}: ${got[k]} vs ${want}`);
          // its coalition attains it
          const S = worstCoalitionForProceeds(env, q, k);
          expect(S.length).toBe(k);
          expect(close(proceeds(capacityWithout(m, S), m.prices, q)!, want, total, 1e-8)).toBe(true);
        }
      }
    }
    expect(filled).toBeGreaterThan(1000);
    expect(unfillable).toBeGreaterThan(100);
  });

  it("a bin within PRICE_REL_TOL below τ is treated as at τ (the scan fallback)", () => {
    const tau = 1;
    const m: Market = {
      prices: Float64Array.from([1.02, tau * (1 - 1e-13), 0.99, 0.9]),
      fixed: Float64Array.from([0, 0, 5, 0]),
      controllers: [
        { id: "a", alloc: sparse([[1, 100], [3, 10]]) },
        { id: "b", alloc: sparse([[0, 3], [2, 20]]) },
        { id: "c", alloc: sparse([[1, 7]]) },
      ],
    };
    const env = buildEnvelope(m);
    const got = envelopeDepthArg(env, tau);
    expect(got.scanned).toBe(true);
    expectCurve(got.worstDepth, dualCurve(m, tau).worstDepth, 200, "sliver vs dualCurve");
    expectCurve(got.worstDepth, enumerateWorst(m, tau), 200, "sliver vs enumerateWorst");
  });
});

describe("(c) R_k(τ) ≥ q ⇔ V_k(q) ≥ qτ (and q ≤ C_k)", () => {
  const cases: Array<{ name: string; m: Market; tau: number }> = [];
  const r = rng(4242);
  for (let i = 0; i < 60; i++) cases.push({ name: `random ${i}`, m: randomMarket(r), tau: 0.8 + 0.25 * r() });
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) for (const eps of [0.02, 0.1]) {
    const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
    cases.push({ name: `${f.name} ${side} ε=${eps}`, m: b.market, tau: b.spotPrice * (1 - eps) });
  }
  it("holds on both sides of every R_k", () => {
    let checks = 0;
    for (const { name, m, tau } of cases) {
      const env = buildEnvelope(m);
      const R = envelopeDepth(env, tau);
      for (let k = 0; k <= env.n; k++) {
        const qs = R[k] > 0 ? [R[k] * (1 - 1e-3), R[k] * (1 + 1e-3)] : [env.C[0] * 1e-3];
        for (const q of qs) {
          if (!(q > 0)) continue;
          const V = worstProceeds(env, q)[k];
          const depthOk = R[k] >= q;
          const procOk = V !== null && V >= q * tau * (1 - 1e-12);
          if (depthOk !== procOk) throw new Error(`${name} k=${k} q=${q}: R=${R[k]} V=${V} qτ=${q * tau}`);
          if (!depthOk) expect(V === null || V <= q * tau * (1 + 1e-12)).toBe(true);
          checks++;
        }
      }
    }
    expect(checks).toBeGreaterThan(300);
  });
});

describe("(d) unfillable sales", () => {
  it("q > C_k gives null exactly where the k largest owners leave too little", () => {
    const m: Market = {
      prices: Float64Array.from([1.1, 1.0, 0.9]),
      fixed: Float64Array.from([1, 0, 1]),
      controllers: [
        { id: "a", alloc: sparse([[0, 10], [2, 5]]) },
        { id: "b", alloc: sparse([[1, 4]]) },
        { id: "c", alloc: sparse([[2, 1]]) },
      ],
    };
    const env = buildEnvelope(m);
    expect(Array.from(env.C)).toEqual([22, 7, 3, 2]);
    const V = worstProceeds(env, 5);
    expect(V[0]).not.toBeNull();
    expect(V[1]).not.toBeNull();
    expect(V[2]).toBeNull();
    expect(V[3]).toBeNull();
    // k = 1: removing a leaves 1@1.1 + 4@1.0 = 5 units -> 5.1; removing b leaves plenty at better prices
    expect(V[1]).toBeCloseTo(5.1, 12);
    expect(worstCoalitionForProceeds(env, 5, 1)).toEqual([0]);
    // k = 2: the two largest totals (a, b) leave 3 < 5
    expect(worstCoalitionForProceeds(env, 5, 2).sort()).toEqual([0, 1]);
    expect(proceeds(capacityWithout(m, [0, 1]), m.prices, 5)).toBeNull();
    expect(worstProceeds(env, 23).every((v) => v === null)).toBe(true);
    expect(worstProceeds(env, 22)[0]).toBeCloseTo(1 * 1.1 + 10 * 1.1 + 4 * 1.0 + 1 * 0.9 + 5 * 0.9 + 1 * 0.9, 9);
  });
});

describe("(e) quorum from the envelope equals quorumFromCurve(dualCurve)", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) {
    it(`${f.name} ${side}`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const env = buildEnvelope(b.market);
      const r = rng(9);
      for (const eps of EPS) {
        const tau = b.spotPrice * (1 - eps);
        const dual = dualCurve(b.market, tau).worstDepth;
        const env_ = envelopeDepth(env, tau);
        const qs = [...Array.from({ length: dual.length - 1 }, (_, k) => (dual[k] + dual[k + 1]) / 2), ...Array.from({ length: 8 }, () => dual[0] * r() * 1.1)];
        for (const q of qs) {
          if (!(q > 0)) continue;
          expect(quorumFromCurve(env_, q)).toBe(quorumFromCurve(dual, q));
        }
      }
    });
  }
});

// The analysis reports worst-case execution of the sale itself; its discount passes ε exactly at Q.
import { analyzeSnapshot } from "../src/analysis.js";
describe("analysis: worst-case execution of the sale", () => {
  for (const f of fixtures) {
    it(`${f.name}: the discount stays within ε before Q and passes it from Q on`, () => {
      const probe = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, nowSec: f.nowSec });
      const R = probe.worstDepth;
      const size = R.length > 3 ? (R[2] + R[3]) / 2 : R[0] / 2; // Q = 3 where the curve allows it
      const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size, nowSec: f.nowSec });
      const rows = a.worstExecution!;
      expect(rows.length).toBeGreaterThanOrEqual(Math.min(6, a.controllers.count + 1));
      for (const r of rows) {
        const fitsByPrice = r.discount !== null && r.discount <= 0.05 + 1e-9;
        expect(fitsByPrice).toBe(r.fits);
        if (r.k > 0 && r.proceeds !== null && rows[r.k - 1].proceeds !== null) expect(r.proceeds).toBeLessThanOrEqual(rows[r.k - 1].proceeds! * (1 + 1e-12));
      }
      expect(rows[0].fits).toBe(a.quorum === null || a.quorum > 0);
    });
  }
});
