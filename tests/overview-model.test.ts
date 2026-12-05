/**
 * The Overview tab's curve invariants and method benchmark (web/src/overview-model.ts), on real
 * analysis output of the captured pools and on curves built to break each rule.
 */
import { describe, expect, it } from "vitest";
import { analyzeSnapshot } from "../src/analysis.js";
import { articleFor, curveInvariants, depthTakeaway, methodBenchmark, methodQ, parseSaleSize, quorumOf, stressGapNote, stressTestDisagrees, thresholdWindow, type CurveInput } from "../web/src/overview-model.js";
import { fixtures } from "./load-fixtures.js";

describe("depth-curve invariants hold on every captured pool", () => {
  for (const f of fixtures) {
    for (const side of ["sellX", "sellY"] as const) {
      it(`${f.name} ${side}: R_{k+1} ≤ R_k, exact ≤ largest-LP and ≤ greedy, Q read off the curve`, () => {
        const base = analyzeSnapshot(f.snap, { side, eps: 0.05, nowSec: f.nowSec });
        for (const rel of [0.01, 0.2, 0.7, 1.2]) {
          const size = base.baselineDepth * rel;
          if (!(size > 0)) continue;
          const a = analyzeSnapshot(f.snap, { side, eps: 0.05, size, nowSec: f.nowSec });
          expect(curveInvariants(a as unknown as CurveInput)).toEqual([]);
          // the hover's coalitions: one id list per k, of size k
          expect(a.coalitionIds.length).toBe(a.worstDepth.length);
          a.coalitionIds.forEach((ids, k) => expect(ids.length).toBe(k));
          const b = methodBenchmark(a as unknown as CurveInput)!;
          expect(b.exact.q).toBe(a.quorum !== null && a.quorum < a.worstDepth.length ? a.quorum : null);
          // a simpler method can only find a later (or equal) failure, never an earlier one
          if (b.largestLp.q !== null && b.exact.q !== null) expect(b.largestLp.q).toBeGreaterThanOrEqual(b.exact.q);
          if (b.greedy?.q != null && b.exact.q !== null) expect(b.greedy.q).toBeGreaterThanOrEqual(b.exact.q);
          if (b.maxGap) expect(b.maxGap.other).toBeGreaterThan(b.maxGap.exact);
        }
      });
    }
  }
});

const ok: CurveInput = {
  worstDepth: [100, 60, 30, 10], naiveDepth: [100, 80, 50, 20], greedyDepth: [100, 60, 35, 10],
  baselineDepth: 100, quorum: 2, params: { size: 40 }, controllers: { count: 3 },
};

describe("curveInvariants flags each broken rule", () => {
  it("passes a valid set of curves", () => expect(curveInvariants(ok)).toEqual([]));
  it("a rising curve", () => {
    const v = curveInvariants({ ...ok, worstDepth: [100, 60, 70, 10], quorum: 3, params: { size: 9 } });
    expect(v.map((x) => [x.rule, x.curve, x.k])).toContainEqual(["non-increasing", "exact", 2]);
  });
  it("exact above largest-LP or greedy", () => {
    const v = curveInvariants({ ...ok, naiveDepth: [100, 50, 50, 20], greedyDepth: [100, 60, 25, 10] });
    expect(v.map((x) => [x.rule, x.curve, x.k])).toEqual([["exact-is-worst", "largest-LP", 1], ["exact-is-worst", "greedy", 2]]);
  });
  it("a Q that does not match the curve", () => {
    expect(curveInvariants({ ...ok, quorum: 3 }).map((x) => x.rule)).toEqual(["quorum"]);
  });
  it("a non-finite value or a baseline mismatch", () => {
    expect(curveInvariants({ ...ok, naiveDepth: [100, NaN, 50, 20] }).some((x) => x.rule === "finite")).toBe(true);
    expect(curveInvariants({ ...ok, baselineDepth: 90 }).map((x) => x.rule)).toEqual(["baseline"]);
  });
  it("ignores float rounding", () => {
    expect(curveInvariants({ ...ok, worstDepth: [100, 60, 30, 10 * (1 + 1e-12)], naiveDepth: [100, 80, 50, 10] })).toEqual([]);
  });
});

describe("methodBenchmark", () => {
  it("reports each method's Q, the widest gap, and whether the decision changes", () => {
    const b = methodBenchmark(ok)!;
    expect(b.exact).toEqual({ q: 2, beyond: null });
    expect(b.largestLp).toEqual({ q: 3, beyond: null });
    expect(b.greedy).toEqual({ q: 2, beyond: null });
    expect(b.decisionChanged).toEqual({ largestLp: true, greedy: false });
    expect(b.maxGap).toMatchObject({ method: "largest-LP", k: 1, exact: 60, other: 80 }); // by amount (ties: first k), not ratio (k = 3 doubles)
    expect(b.identical).toEqual({ largestLp: false, greedy: false });
  });
  it("identical curves agree", () => {
    const b = methodBenchmark({ ...ok, naiveDepth: ok.worstDepth, greedyDepth: ok.worstDepth })!;
    expect(b.decisionChanged).toEqual({ largestLp: false, greedy: false });
    expect(b.identical).toEqual({ largestLp: true, greedy: true });
    expect(b.maxGap).toBeNull();
  });
  it("a curve that stops early only bounds Q", () => {
    expect(methodQ([100, 90], 50, 10)).toEqual({ q: null, beyond: 1 });
    expect(methodQ([100, 90, 80], 50, 2)).toEqual({ q: null, beyond: null });
    expect(quorumOf([100, 50, 49.99999], 50)).toBe(2);
  });
  it("threshold window around Q", () => {
    expect(thresholdWindow(12, 25)).toEqual([10, 14]);
    expect(thresholdWindow(1, 25)).toEqual([0, 3]);
    expect(thresholdWindow(0, 25)).toBeNull();
    expect(thresholdWindow(null, 25)).toBeNull();
  });
});

describe("depthTakeaway (the Overview chart heading)", () => {
  it("states where the sale stops fitting", () => {
    expect(depthTakeaway(10, "$2,000")).toBe("Your $2,000 sale fits after the worst 9 withdrawals, not after 10");
    expect(depthTakeaway(2, "$2,000")).toBe("Your $2,000 sale fits after the worst 1 withdrawal, not after 2");
    expect(depthTakeaway(1, "$2,000")).toBe("Your $2,000 sale fits now, but not after the worst single withdrawal");
  });
  it("covers Q = 0, Q = ∞ and no sale", () => {
    expect(depthTakeaway(0, "$1.0M")).toBe("Your $1.0M sale does not fit even with every wallet present");
    expect(depthTakeaway(null, "$50")).toBe("Your $50 sale fits even after every withdrawable wallet leaves");
    expect(depthTakeaway(3, null)).toBe("Executable depth as wallets withdraw");
  });
});

describe("stressTestDisagrees (orders the Overview: wrong answer, boundary, fix)", () => {
  const mk = (quorum: number | null, size: number | null, naive: number[], worst: number[]) => ({ quorum, params: { size }, naiveDepth: naive, worstDepth: worst });
  it("is true only when the largest-LP removal of Q still leaves the sale", () => {
    expect(stressTestDisagrees(mk(2, 100, [300, 200, 150], [300, 120, 80]))).toBe(true);
    expect(stressTestDisagrees(mk(2, 100, [300, 200, 90], [300, 120, 80]))).toBe(false);
  });
  it("is false for Q = 0, Q = ∞, no sale, or Q past the curve", () => {
    expect(stressTestDisagrees(mk(0, 100, [50], [50]))).toBe(false);
    expect(stressTestDisagrees(mk(null, 100, [300, 200], [300, 200]))).toBe(false);
    expect(stressTestDisagrees(mk(1, null, [300, 200], [300, 50]))).toBe(false);
    expect(stressTestDisagrees(mk(5, 100, [300, 200], [300, 150]))).toBe(false);
  });
});

// review Dec 5 (Overview / Sensitivity / Verification)
describe("side column and scenario form helpers", () => {
  it("never says the usual test matches when the worst single withdrawal leaves nothing", () => {
    // before: exact1 = 0 with naive1 > 0 fell through to "matches exact"
    expect(stressGapNote(500, 0)).toBe("overstates: the worst single withdrawal leaves no depth");
    expect(stressGapNote(0, 0)).toBe("matches exact");
    expect(stressGapNote(755052.14, 560838.95)).toBe("overstates by 34.6%"); // recorded KLED
    expect(stressGapNote(100, 100.000001)).toBe("matches exact");
    expect(stressGapNote(undefined, 10)).toBe("");
  });
  it("keeps a cleared or partial sale size as text instead of snapping it to $1", () => {
    expect(parseSaleSize("")).toBeNull();
    expect(parseSaleSize("  ")).toBeNull();
    expect(parseSaleSize("0")).toBeNull();
    expect(parseSaleSize("0.5")).toBeNull();
    expect(parseSaleSize("-3")).toBeNull();
    expect(parseSaleSize("abc")).toBeNull();
    expect(parseSaleSize("5000")).toBe(5000);
    expect(parseSaleSize("1")).toBe(1);
    expect(parseSaleSize("2500.75")).toBe(2500.75);
  });
  it("reads percentages with the right article", () => {
    for (const t of ["8.0%", "82.4%", "11.5%", "18.0%", "800.0%", "11%"]) expect(articleFor(t), t).toBe("an");
    for (const t of ["5.1%", "1.1%", "110.0%", "180.0%", "0.8%", "28.0%"]) expect(articleFor(t), t).toBe("a");
  });
});
