/**
 * The cohort scan's row (summarize in src/service.ts) on the committed recorded example: the
 * largest-LP stress test's Exit Quorum is read off the same curve and tolerance as the exact one,
 * so the scan page can tell a wrong answer (decision) apart from an overstated depth (numerical).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { summarize } from "../src/service.js";

const pool = JSON.parse(fs.readFileSync("examples/btc-sol/pool.json", "utf8"));

describe("compare row", () => {
  const row = summarize(pool);

  it("keeps the existing fields", () => {
    expect(row.quorum).toBe(pool.quorum);
    expect(row.baselineDepthUsd).toBeCloseTo(pool.baselineDepth * pool.market.soldUsd, 6);
    expect(row.worst1DepthUsd).toBeCloseTo(pool.worstDepth[1] * pool.market.soldUsd, 6);
    expect(row.naive1DepthUsd).toBeCloseTo(pool.naiveDepth[1] * pool.market.soldUsd, 6);
  });

  it("adds the largest-LP stress test's quorum, first k where its depth falls below the sale", () => {
    const size = pool.params.size as number;
    const k = pool.naiveDepth.findIndex((x: number) => x < size * (1 - 1e-9));
    expect(row.largestLpQuorum).toBe(k < 0 ? null : k);
    expect(row.largestLpKMax).toBe(pool.naiveDepth.length - 1);
    // the stress test never breaks the sale with fewer removals than the exact worst case
    if (row.quorum !== null && row.largestLpQuorum !== null) expect(row.largestLpQuorum).toBeGreaterThanOrEqual(row.quorum);
  });

  it("is null without a sale size", () => {
    const r = summarize({ ...pool, params: { ...pool.params, size: null } });
    expect(r.largestLpQuorum).toBeNull();
  });
});
