import { describe, expect, it } from "vitest";
import { exitChartRange } from "../web/src/holders-model.js";

// 100 buckets over 0 … 50% below the reference: 0.5% each
const totals = (upTo: number, tail: Array<[number, number]> = []) => {
  const t: number[] = Array.from({ length: 100 }, (_, i) => (i < upTo ? 10 : 0));
  for (const [i, v] of tail) t[i] = v;
  return t;
};

describe("exitChartRange (holders chart x-axis)", () => {
  it("ends at the last bucket with liquidity, rounded up to 5%", () => {
    const r = exitChartRange(totals(24), 0.5, [0.03]); // liquidity to −12%
    expect(r.dMax).toBeCloseTo(0.15);
    expect(r.n).toBe(30);
    expect(r.ticks).toEqual([0, 0.05, 0.1, 0.15]);
  });
  it("keeps every marker in view", () => {
    expect(exitChartRange(totals(10), 0.5, [0.21, null]).dMax).toBeCloseTo(0.25);
  });
  it("ignores sub-pixel dust far out, but not a real bar", () => {
    expect(exitChartRange(totals(10, [[90, 0.01]]), 0.5, []).dMax).toBeCloseTo(0.05);
    expect(exitChartRange(totals(10, [[90, 5]]), 0.5, []).dMax).toBeCloseTo(0.5);
  });
  it("never goes past the buckets, and keeps at least 5%", () => {
    expect(exitChartRange(totals(100), 0.5, [0.7]).n).toBe(100);
    const tiny = exitChartRange(totals(1), 0.5, []);
    expect(tiny.dMax).toBeCloseTo(0.05);
    expect(tiny.ticks).toEqual([0, 0.02, 0.04]);
  });
});
