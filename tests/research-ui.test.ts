import { describe, expect, it } from "vitest";
import { routedExitByPool } from "../src/research-ui.js";

const report = {
  method: { eps: 0.05, sizeUsd: 2000 },
  demo: [{
    pool: "PoolA", eps: 0.05, sizeUsd: 2000, share: 0.44,
    poolOnly: { sameFloor: { depthUsd: 7300 } },
    routed: { all: { startedAt: "2026-12-05T18:20:44Z", depthUsd: 16600, depthLabels: ["Meteora DLMM", "Meteora"] }, dlmm: { depthUsd: 9400 }, noDlmm: { depthUsd: 10000 } },
    dlmmPoolsUsedOtherThanThis: ["x", "y"], needsThisPool: { verdict: "no", why: "other venues" },
    samples: [{ big: true }],
  }],
  cohort: {
    summary: { measured: 110, tokens: 115, exitCut80: { tokens: 20, qLe1Tokens: 18 }, shareDistribution: { p50: 0.24 } },
    rows: [
      { mint: "M1", eps: 0.05, measuredAt: "2026-12-05T18:59:19Z", share: 0.9, shareNote: null, all: { depthUsd: 5000, depthLabels: ["Meteora DLMM"] }, dlmm: { depthUsd: 4500 }, dlmmPoolsUsed: ["PoolB", "PoolZ"],
        pools: [{ pool: "PoolB", name: "B / SOL", q: 1 }, { pool: "PoolC", name: "B / USDC", q: 3 }] },
      { mint: "M2", pools: [{ pool: "PoolA", name: "A / SOL", q: 5 }], share: 0.1, all: {}, dlmm: {} },
      { mint: "M3", error: "boom", pools: [{ pool: "PoolE", name: "E", q: 2 }] },
    ],
  },
};

describe("routedExitByPool", () => {
  const m = routedExitByPool(report);
  it("keys demo pools and every cohort pool, demo first, skipping failed rows", () => {
    expect([...m.keys()].sort()).toEqual(["PoolA", "PoolB", "PoolC"]);
    expect(m.get("PoolA")!.kind).toBe("pool");
    expect(m.get("PoolE")).toBeUndefined();
  });
  it("maps a demo pool without samples", () => {
    const a = m.get("PoolA")!;
    expect(a).toMatchObject({ allUsd: 16600, dlmmUsd: 9400, noDlmmUsd: 10000, poolOnlyUsd: 7300, share: 0.44, otherDlmmPools: 2, needsThisPool: { verdict: "no" }, venues: ["Meteora DLMM", "Meteora"] });
    expect(JSON.stringify(a)).not.toContain("samples");
    expect(a.cohort).toEqual({ measured: 110, tokens: 115, cut80Tokens: 20, cut80QLe1Tokens: 18, medianShare: 0.24 });
  });
  it("maps a cohort token to each of its pools", () => {
    const b = m.get("PoolB")!, c = m.get("PoolC")!;
    expect(b).toMatchObject({ kind: "token", allUsd: 5000, dlmmUsd: 4500, share: 0.9, sizeUsd: 2000, otherDlmmPools: 1, tokenPools: [{ name: "B / USDC", q: 3 }] });
    expect(c.otherDlmmPools).toBe(2);
    expect(c.tokenPools).toEqual([{ name: "B / SOL", q: 1 }]);
  });
  it("tolerates a missing or partial report", () => {
    expect(routedExitByPool(null).size).toBe(0);
    expect(routedExitByPool({ demo: [{}], cohort: null }).size).toBe(0);
  });
});
