/**
 * Architect (src/engine/architect.ts) and its LP solver (src/engine/lp.ts):
 *  - the LP returns a primal–dual pair that certifies optimality on random covering programs
 *  - the worked example from the research note: reinforcing Market A to survive any single exit
 *  - on random markets the added liquidity makes R_k ≥ q, checked by exhaustive coalition search,
 *    and no single-bin or uniform placement is cheaper
 *  - on captured live pools the grid matches the bin model and the reinforced pool reaches the target
 */
import { describe, it, expect } from "vitest";
import { solveCover } from "../src/engine/lp.js";
import { reinforce, augment, worstWeighted, type CandidateBin } from "../src/engine/architect.js";
import { dualCurve, enumerateWorst, sparse, type Market } from "../src/engine/quorum.js";
import { buildMarket } from "../src/model/build.js";
import { fixtures } from "./load-fixtures.js";
import { candidateBins, designReinforcement } from "../src/architect.js";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function certify(W: number[][], d: number[], g: number[], r: ReturnType<typeof solveCover>) {
  const L = W.length, m = g.length;
  const scale = Math.max(1, ...d.map(Math.abs));
  for (let l = 0; l < L; l++) {
    let s = 0;
    for (let j = 0; j < m; j++) s += W[l][j] * r.b[j];
    expect(s).toBeGreaterThanOrEqual(d[l] - 1e-7 * scale); // primal feasible
  }
  for (let j = 0; j < m; j++) {
    let s = 0;
    for (let l = 0; l < L; l++) s += W[l][j] * r.y[l];
    expect(s).toBeLessThanOrEqual(g[j] * (1 + 1e-7) + 1e-12); // dual feasible
  }
  for (const v of r.y) expect(v).toBeGreaterThanOrEqual(0);
  for (const v of r.b) expect(v).toBeGreaterThanOrEqual(0);
  expect(Math.abs(r.cost - r.dualObjective)).toBeLessThanOrEqual(1e-7 * Math.max(1, r.cost)); // equal objectives ⇒ both optimal
}

describe("LP solver: optimality certificates", () => {
  it("random dense covering programs", () => {
    const R = rng(7);
    for (let trial = 0; trial < 300; trial++) {
      const L = 1 + Math.floor(R() * 12), m = 1 + Math.floor(R() * 15);
      const W: number[][] = Array.from({ length: L }, () => Array.from({ length: m }, (): number => (R() < 0.3 ? 0 : R() * 10)));
      for (const row of W) if (!row.some((x) => x > 0)) row[Math.floor(R() * m)] = 1 + R();
      const d = Array.from({ length: L }, () => R() * 20 - 4);
      const g = Array.from({ length: m }, () => 0.1 + R() * 5);
      const r = solveCover(W, d, g);
      expect(r.status).toBe("optimal");
      certify(W, d, g, r);
    }
  });

  it("detects infeasibility (a needed row no column can cover)", () => {
    const r = solveCover([[0, 0], [1, 2]], [1, 1], [1, 1]);
    expect(r.status).toBe("infeasible");
  });

  it("degenerate programs (duplicate rows and columns)", () => {
    const W = [[1, 1, 2], [1, 1, 2], [2, 2, 1], [0, 0, 1]];
    const d = [4, 4, 3, 0.5], g = [1, 1, 1.5];
    const r = solveCover(W, d, g);
    expect(r.status).toBe("optimal");
    certify(W, d, g, r);
  });
});

describe("Architect: worked example (Market A, ε = 2 %, fee-free)", () => {
  // prices $1.00, $0.99, $0.96, $0.90; LP1 and LP2
  const m: Market = {
    prices: Float64Array.from([1.0, 0.99, 0.96, 0.9]),
    fixed: new Float64Array(4),
    controllers: [
      { id: "LP1", alloc: sparse([[0, 20], [1, 50], [3, 30]]) },
      { id: "LP2", alloc: sparse([[0, 20], [1, 10], [2, 60], [3, 10]]) },
    ],
  };
  const ids = [0, 1, 2, 3];
  const cands: CandidateBin[] = Array.from(m.prices, (p, j) => ({ binId: j, netPrice: p, quotePerCapacity: p, marketIndex: j }));
  const tau = 0.98;

  it("R_1 = 55 before; least added quote is $10, all at $1.00; Q becomes 2", () => {
    const r = reinforce(m, ids, cands, tau, 75, 1, { margin: 0 });
    expect(r.before).toBeCloseTo(55, 9);
    expect(r.quorumBefore).toBe(1);
    expect(r.status).toBe("optimal");
    expect(r.quote).toBeCloseTo(10, 6);
    expect(r.allocation.length).toBe(1);
    expect(r.allocation[0].binId).toBe(0);
    expect(r.after!).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(r.quorumAfter).toBe(2);
    expect(r.verified).toBe(true);
  });

  it("per-bin costs: $1.00 → $10, $0.99 → $13.20, $0.96 and $0.90 cannot reach the target alone", () => {
    const r = reinforce(m, ids, cands, tau, 75, 1, { margin: 0 });
    expect(r.perBin[0].quote!).toBeCloseTo(10, 6);
    expect(r.perBin[1].quote!).toBeCloseTo(13.2, 6);
    expect(r.perBin[2].quote).toBeNull();
    expect(r.perBin[3].quote).toBeNull();
    expect(r.singleBin!.binId).toBe(0);
  });

  it("already met: nothing to add", () => {
    const r = reinforce(m, ids, cands, tau, 50, 1);
    expect(r.status).toBe("already-met");
    expect(r.quote).toBe(0);
  });

  it("D_k(λ) at λ = 0 is total capacity minus the k largest controllers", () => {
    const [d0] = worstWeighted(m, tau, 1, [0]);
    expect(d0).toBeCloseTo(100, 9); // 200 total, each LP holds 100
  });
});

function randomMarket(R: () => number, nb: number, n: number): { m: Market; ids: number[]; cands: CandidateBin[] } {
  // candidate grid of nb + 3 bins with descending prices; the market uses a random subset
  const grid = Array.from({ length: nb + 3 }, (_, j) => 1 - j * (0.004 + R() * 0.01));
  const used = grid.map((_, j) => j).filter(() => R() < 0.7);
  if (!used.length) used.push(0);
  const prices = Float64Array.from(used, (j) => grid[j]);
  const fixed = Float64Array.from(used, () => (R() < 0.2 ? R() * 5 : 0));
  const controllers = Array.from({ length: n }, (_, i) => ({
    id: `c${i}`,
    alloc: sparse(used.map((_, t) => [t, R() < 0.5 ? R() * 20 : 0] as [number, number])),
  }));
  const cands = grid.map((p, j) => ({ binId: j, netPrice: p, quotePerCapacity: p * (1 + R() * 0.02), marketIndex: used.indexOf(j) }));
  return { m: { prices, fixed, controllers }, ids: used, cands };
}

describe("Architect: random markets", () => {
  it("after the allocation, the exhaustive worst case is ≥ the sale; LP beats single-bin and uniform placements", () => {
    const R = rng(11);
    let solved = 0;
    for (let trial = 0; trial < 400; trial++) {
      const { m, ids, cands } = randomMarket(R, 2 + Math.floor(R() * 8), 1 + Math.floor(R() * 6));
      const tau = cands[0].netPrice * (1 - [0.005, 0.01, 0.02, 0.05][Math.floor(R() * 4)]);
      const R0 = dualCurve(m, tau).worstDepth[0];
      const q = Math.max(1e-3, R0 * (0.3 + R() * 1.5));
      const k = Math.floor(R() * (m.controllers.length + 1));
      const r = reinforce(m, ids, cands, tau, q, k);
      expect(["already-met", "optimal", "infeasible"]).toContain(r.status);
      if (r.status !== "optimal") continue;
      solved++;
      const add = cands.map((c) => r.allocation.find((a) => a.binId === c.binId)?.capacity ?? 0);
      const aug = augment(m, ids, cands, add);
      const exhaustive = enumerateWorst(aug, tau); // independent of the dual: every coalition
      expect(exhaustive[Math.min(k, m.controllers.length)]).toBeGreaterThanOrEqual(q * (1 - 1e-7));
      if (r.singleBin) expect(r.quote).toBeLessThanOrEqual(r.singleBin.quote * (1 + 1e-7));
      if (r.uniformInBand) expect(r.quote).toBeLessThanOrEqual(r.uniformInBand.quote * (1 + 1e-7));
      // spending 0.1 % less than the optimum cannot reach the target in the best single direction
      if (r.allocation.length === 1) {
        const short = cands.map((c) => (c.binId === r.allocation[0].binId ? r.allocation[0].capacity * 0.999 : 0));
        expect(enumerateWorst(augment(m, ids, cands, short), tau)[Math.min(k, m.controllers.length)]).toBeLessThan(q);
      }
    }
    expect(solved).toBeGreaterThan(100);
  });

  it("zero allocation leaves the curve unchanged", () => {
    const R = rng(3);
    const { m, ids, cands } = randomMarket(R, 6, 4);
    const tau = cands[0].netPrice * 0.98;
    const a = dualCurve(m, tau).worstDepth, b = dualCurve(augment(m, ids, cands, new Float64Array(cands.length)), tau).worstDepth;
    for (let k = 0; k < a.length; k++) expect(b[k]).toBeCloseTo(a[k], 12);
  });
});

describe("Architect on captured live pools", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) {
    it(`${f.name} ${side}`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      if (!b.market.prices.length) return;
      const grid = b.grid(120);
      for (const c of grid) if (c.marketIndex >= 0) expect(Math.abs(c.netPrice / b.market.prices[c.marketIndex] - 1)).toBeLessThan(1e-12);
      // net price never rises along the grid
      for (let t = 1; t < grid.length; t++) expect(grid[t].netPrice).toBeLessThanOrEqual(grid[t - 1].netPrice * (1 + 1e-12));
      const tau = b.spotPrice * 0.95;
      const curve = dualCurve(b.market, tau).worstDepth;
      const q = curve[0] * 0.5;
      for (const k of [1, 2, 3]) {
        const r = reinforce(b.market, b.bins.map((x) => x.binId), grid, tau, q, k);
        expect(["already-met", "optimal"]).toContain(r.status);
        expect(r.verified).toBe(true);
        if (r.status === "optimal") {
          expect(r.after!).toBeGreaterThanOrEqual(q * (1 - 1e-9));
          expect(r.quorumAfter === null || r.quorumAfter > k).toBe(true);
          if (r.singleBin) expect(r.quote).toBeLessThanOrEqual(r.singleBin.quote * (1 + 1e-7));
        }
      }
    });
  }
});

describe("Architect frontier on captured live pools (tolerance-band candidates)", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) for (const eps of [0.02, 0.05, 0.1]) {
    it(`${f.name} ${side} ε=${eps}`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      if (!b.market.prices.length) return;
      const tau = b.spotPrice * (1 - eps);
      const cands = candidateBins(b, tau);
      for (const c of cands) expect(c.netPrice).toBeGreaterThanOrEqual(tau * (1 - 1e-12));
      const R = dualCurve(b.market, tau).worstDepth;
      for (const frac of [0.05, 0.3, 0.8]) {
        const q = Math.max(R[0] * frac, 1e-9);
        const res = designReinforcement(b, tau, q, 5);
        let prev = 0;
        for (const s of res.frontier) {
          expect(["already-met", "optimal", "infeasible"]).toContain(s.status);
          if (s.status === "infeasible") { expect(cands.length).toBe(0); continue; }
          expect(s.verified).toBe(true);
          // surviving more exits never costs less
          expect(s.quote!).toBeGreaterThanOrEqual(prev * (1 - 1e-7) - 1e-12);
          prev = s.quote!;
          if (s.status === "optimal") {
            expect(s.quorumAfter === null || s.quorumAfter > s.k).toBe(true);
            for (const a of s.allocation) expect(a.netPrice).toBeGreaterThanOrEqual(tau * (1 - 1e-12));
          } else expect(R[Math.min(s.k, R.length - 1)]).toBeGreaterThanOrEqual(q * (1 + 1e-7) - 1e-12);
        }
      }
    });
  }
});
