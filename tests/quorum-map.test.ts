/**
 * Exit Quorum map (src/quorum-map.ts): the selected scenario is its own row/column and agrees with the
 * headline; Q is non-increasing in sale size and non-decreasing in ε at a fixed reference and state,
 * on captured pools and on random markets (checked against brute-force enumeration); the runtime
 * check flags a violation when one is present.
 */
import { describe, expect, it } from "vitest";
import { analyzeSnapshot, thresholdFor } from "../src/analysis.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, dualDepth, enumerateWorst, quorumFromCurve, sparse, totalCapacity, type Market } from "../src/engine/quorum.js";
import { buildQuorumMap, MAP_EPS, monotoneViolations } from "../src/quorum-map.js";
import { fixtures } from "./load-fixtures.js";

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

const inf = (q: number | null) => (q === null ? Infinity : q);

/** The map as the page draws it: grid rows + selected row, grid sizes + selected column (ascending). */
function served(m: ReturnType<typeof buildQuorumMap>) {
  const rows = [...m.rows, ...(m.selected.row ? [m.selected.row] : [])].sort((x, y) => x.eps - y.eps);
  const size = m.selected.size;
  const insert = size !== null && !m.selected.sizeOnGrid;
  const sizes = insert ? [...m.sizes, size].sort((x, y) => x - y) : m.sizes;
  const at = size === null ? -1 : sizes.indexOf(size);
  const q = rows.map((r) => {
    const row = [...r.row];
    if (insert) row.splice(at, 0, m.selected.column!.find((c) => c.eps === r.eps)!.q);
    return row;
  });
  return { eps: rows.map((r) => r.eps), sizes, q };
}

function expectMonotone(eps: number[], sizes: number[], q: Array<Array<number | null>>, label: string) {
  for (let i = 0; i < eps.length; i++) for (let j = 0; j < sizes.length; j++) {
    if (j > 0) expect(inf(q[i][j]), `${label}: size ${j} at ε=${eps[i]}`).toBeLessThanOrEqual(inf(q[i][j - 1]));
    if (i > 0) expect(inf(q[i][j]), `${label}: ε ${eps[i]} at size ${j}`).toBeGreaterThanOrEqual(inf(q[i - 1][j]));
  }
}

describe("quorum map on captured pools", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) for (const eps of [0.045, 0.05]) {
    it(`${f.name} ${side} ε=${eps}`, () => {
      const probe = analyzeSnapshot(f.snap, { side, eps, nowSec: f.nowSec });
      const size = probe.baselineDepth * 0.3; // between grid sizes in general
      const a = analyzeSnapshot(f.snap, { side, eps, size, nowSec: f.nowSec });
      const m = a.quorumMap;
      expect(m.exhaustive).toBe(true);
      expect(m.rows.map((r) => r.eps)).toEqual(MAP_EPS);
      expect(m.selected.epsOnGrid).toBe(MAP_EPS.includes(eps));
      expect(m.selected.row === null).toBe(MAP_EPS.includes(eps));
      // the selected cell is the headline, exactly
      const cell = m.selected.column!.find((c) => c.eps === eps)!;
      expect(cell.q).toBe(a.quorum);
      // the selected row is Q on τ's own exact curve
      if (m.selected.row) {
        const R = dualCurve(buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec }).market, a.params.tau).worstDepth;
        expect(m.selected.row.row).toEqual(m.sizes.map((s) => quorumFromCurve(R, s)));
      }
      // depth brackets: R_{Q−1} still covers the sale, R_Q does not
      for (const r of m.rows) r.row.forEach((q, j) => {
        if (q !== null) expect(r.fails[j]!).toBeLessThan(m.sizes[j]);
        if (q !== 0) expect(r.fits[j]!).toBeGreaterThanOrEqual(m.sizes[j] * (1 - 1e-9));
      });
      const s = served(m);
      expectMonotone(s.eps, s.sizes, s.q, `${f.name} ${side}`);
      expect(m.monotone.ok).toBe(true);
      expect(m.monotone.checked).toBe(s.eps.length * s.sizes.length);
    });
  }

  it("a sale size on a grid point is not added twice", () => {
    const f = fixtures[0];
    const probe = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, nowSec: f.nowSec });
    const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size: probe.quorumMap.sizes[5], nowSec: f.nowSec });
    expect(a.quorumMap.selected.sizeOnGrid).toBe(true);
    expect(a.quorumMap.selected.column!.find((c) => c.eps === 0.05)!.q).toBe(a.quorumMap.rows[4].row[5]);
    expect(a.quorumMap.rows[4].row[5]).toBe(a.quorum);
  });

  it("the price-impact basis keeps the same guarantees", () => {
    const f = fixtures[0];
    const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.035, size: 1, nowSec: f.nowSec, epsBasis: "impact" });
    const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
    expect(a.params.tau).toBe(thresholdFor(b, { eps: 0.035, epsBasis: "impact" }));
    expect(a.quorumMap.selected.column!.find((c) => c.eps === 0.035)!.q).toBe(a.quorum);
    expect(a.quorumMap.monotone.ok).toBe(true);
  });
});

/** Random small market around a reference price of 1. */
function randomMarket(r: () => number): Market {
  const nb = 2 + Math.floor(r() * 12);
  const prices = Float64Array.from(Array.from({ length: nb }, () => 0.6 + 0.45 * r()).sort((x, y) => y - x));
  const fixed = Float64Array.from(prices, () => (r() < 0.3 ? r() * 40 : 0));
  const n = 1 + Math.floor(r() * 8);
  const controllers = Array.from({ length: n }, (_, i) => {
    const entries = new Map<number, number>();
    for (let t = 0, k = 1 + Math.floor(r() * Math.min(5, nb)); t < k; t++) entries.set(Math.floor(r() * nb), 1 + r() * 100);
    return { id: `o${i}`, alloc: sparse([...entries.entries()]) };
  });
  return { prices, fixed, controllers };
}

describe("quorum map on random markets", () => {
  it("is monotone in size and ε, and equals brute-force enumeration", () => {
    const r = rng(20261204);
    for (let t = 0; t < 250; t++) {
      const m = randomMarket(r);
      const tauFor = (e: number) => 1 * (1 - e);
      const exact = t % 2 === 0; // alternate the exact dual and the coalition-free one, as the server does
      const eps = MAP_EPS[Math.floor(r() * MAP_EPS.length)] + (r() < 0.5 ? 0.0025 : 0);
      const cap = totalCapacity(m).reduce((x, y) => x + y, 0);
      const map = buildQuorumMap({
        totalCap: cap, controllers: m.controllers.length, prices: m.prices, tauFor,
        depthAt: (tau) => (exact ? dualCurve(m, tau).worstDepth : dualDepth(m, tau)),
        selected: { eps, size: cap * (0.001 + 0.8 * r()) },
      });
      const s = served(map);
      expectMonotone(s.eps, s.sizes, s.q, `random ${t}`);
      expect(map.monotone.ok, `random ${t}`).toBe(true);
      // every served cell equals Q from exhaustive enumeration of coalitions
      s.eps.forEach((e, i) => {
        const R = enumerateWorst(m, tauFor(e));
        s.sizes.forEach((size, j) => expect(s.q[i][j], `random ${t} ε=${e} size ${j}`).toBe(quorumFromCurve(R, size)));
      });
    }
  });
});

describe("monotonicity check", () => {
  it("flags Q rising with size and falling with ε", () => {
    const v = monotoneViolations([0.01, 0.02], [1, 2, 3], [[3, 4, 1], [3, 2, 0]]);
    expect(v).toEqual([
      { along: "size", eps: 0.01, size: 2, q: 4, prevEps: 0.01, prevSize: 1, prevQ: 3 },
      { along: "eps", eps: 0.02, size: 2, q: 2, prevEps: 0.01, prevSize: 2, prevQ: 4 },
      { along: "eps", eps: 0.02, size: 3, q: 0, prevEps: 0.01, prevSize: 3, prevQ: 1 },
    ]);
  });
  it("treats null as ∞", () => {
    expect(monotoneViolations([0.01, 0.02], [1, 2], [[null, 2], [null, null]])).toEqual([]);
    expect(monotoneViolations([0.01], [1, 2], [[2, null]])).toHaveLength(1);
  });
  it("reaches the served map when the curves are not monotone", () => {
    // a depthAt that (wrongly) shrinks depth as ε widens
    const map = buildQuorumMap({
      totalCap: 100, controllers: 2, prices: Float64Array.from([1]), tauFor: (e) => 1 - e,
      depthAt: (tau) => Float64Array.from([100 * tau, 50 * tau, 0]),
      selected: { eps: 0.05, size: 40 },
    });
    expect(map.monotone.ok).toBe(false);
    expect(map.monotone.violations[0].along).toBe("eps");
  });
});
