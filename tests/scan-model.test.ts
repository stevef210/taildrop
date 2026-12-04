/**
 * The scan page's derived numbers (web/src/scan-model.ts): the two kinds of disagreement with the
 * largest-LP stress test, and the findings strip, on hand-made rows and on the committed panel.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { countDisagreements, disagreement, findings, fromPanel, retained, type ScanRow } from "../web/src/scan-model.js";

const row = (o: Partial<ScanRow>): ScanRow => ({ pool: o.pool ?? "P", base: o.base ?? "A", quote: "USDC", reserveUsd: 100_000, depthUsd: 10_000, worst1Usd: 5_000, q: 3, ...o });

describe("stress-test disagreement", () => {
  it("is a decision disagreement when the stress test needs more withdrawals than the exact worst case", () => {
    expect(disagreement(row({ q: 1, lpQ: 3 }))).toBe("decision");
    expect(disagreement(row({ q: 2, lpQ: null, lpKMax: 25 }))).toBe("decision");
  });
  it("is numerical when the answer matches but the depth after one exit is overstated", () => {
    expect(disagreement(row({ q: 2, lpQ: 2, naive1Usd: 6_000, worst1Usd: 5_000 }))).toBe("numerical");
  });
  it("agrees when neither holds, and is unknown without the data", () => {
    expect(disagreement(row({ q: 2, lpQ: 2, naive1Usd: 5_000 }))).toBe("agree");
    expect(disagreement(row({ q: 0, lpQ: 0 }))).toBe("agree");
    expect(disagreement(row({ q: null, lpQ: null }))).toBe("agree");
    expect(disagreement(row({ q: 2 }))).toBeUndefined();
    expect(disagreement(row({ error: "rpc", q: undefined }))).toBeUndefined();
  });
  it("counts each row once, under its stronger kind", () => {
    const c = countDisagreements([
      row({ q: 1, lpQ: 2, naive1Usd: 9_000 }), // decision (also overstated)
      row({ q: 2, lpQ: 2, naive1Usd: 6_000 }), // numerical
      row({ q: 2, lpQ: 2, naive1Usd: 5_000 }), // agree
      row({ error: "x", q: undefined }),
    ]);
    expect(c).toEqual({ decision: 1, numerical: 1, decisionOf: 3, numericalOf: 3 });
  });
});

describe("findings", () => {
  const rows = [
    row({ pool: "hype", base: "HYPE", reserveUsd: 600_000, depthUsd: 553_400, worst1Usd: 412_300, q: 77, hhi: 300 }),
    row({ pool: "ant", base: "ANT", reserveUsd: 400_000, depthUsd: 295_600, worst1Usd: 69_000, q: 9, hhi: 6_000 }),
    row({ pool: "stonk", base: "STONK", reserveUsd: 50_000, depthUsd: 34_500, worst1Usd: 29_100, q: 65, hhi: 500 }),
    row({ pool: "spcx", base: "SPCX", reserveUsd: 440_700, depthUsd: 4_179, worst1Usd: 0, q: 1, hhi: 9_000, lpQ: 4 }),
    row({ pool: "dust", base: "DUST", q: 2, hhi: 400 }),
  ];
  const f = Object.fromEntries(findings(rows).map((x) => [x.key, x]));

  it("names the pools the review's example points at", () => {
    expect(f.reserveGap.pools[0].pool).toBe("spcx");
    expect(f.sensitive.pools[0].pool).toBe("spcx");
    expect(f.absLoss.pools[0].pool).toBe("ant");
    expect(f.heuristic.kind).toBe("decision");
    expect(f.heuristic.pools[0].pool).toBe("spcx");
    // STONK needs 65 withdrawals, ANT 9, yet ANT keeps 2.37x STONK's depth after one
    expect(f.quorumInversion.pools.map((p) => p.pool)).toEqual(["stonk", "ant"]);
    expect(f.quorumInversion.values.ratio!).toBeCloseTo(69_000 / 29_100, 6);
  });

  it("finds a concentration inversion only when the less concentrated pool breaks sooner", () => {
    expect(f.concentrationInversion.pools.map((p) => p.pool)).toEqual(["dust", "ant"]);
    const [a, b] = f.concentrationInversion.pools;
    expect(a.hhi!).toBeLessThanOrEqual(0.5 * b.hhi!);
    expect(a.q as number).toBeLessThan(b.q as number);
  });

  it("skips errors and pools without depth", () => {
    expect(findings([row({ error: "x", q: undefined }), row({ depthUsd: 0, worst1Usd: 0 })])).toEqual([]);
    expect(retained(row({ depthUsd: null }))).toBeNull();
  });

  it("runs on the committed collector panel", () => {
    const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8"));
    const rs = panel.pools.map(fromPanel);
    const out = findings(rs);
    expect(out.length).toBeGreaterThanOrEqual(4);
    for (const x of out) for (const p of x.pools) expect(p.error).toBeUndefined();
    const c = countDisagreements(rs);
    expect(c.numericalOf).toBe(0); // the panel has no stress-test depth
    expect(c.decision).toBeLessThanOrEqual(c.decisionOf);
  });
});
