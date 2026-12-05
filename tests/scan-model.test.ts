/**
 * The scan page's derived numbers (web/src/scan-model.ts): the two kinds of disagreement with the
 * largest-LP stress test, and the findings strip, on hand-made rows and on the committed panel.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { bandOf, bandSections, chartBar, chartOrder, countDisagreements, disagreement, readSpan, SALE_CAP, stressOutcome, distribution, findings, fromPanel, rankRows, RANK_VIEWS, retained, scanScenario, segmentRows, stressGap, type ScanRow } from "../web/src/scan-model.js";

const row = (o: Partial<ScanRow>): ScanRow => ({ pool: o.pool ?? "P", base: o.base ?? "A", quote: "USDC", reserveUsd: 100_000, depthUsd: 10_000, worst1Usd: 5_000, q: 3, ...o });

describe("stress-test disagreement", () => {
  it("is a decision disagreement when the stress test needs more withdrawals than the exact worst case", () => {
    expect(disagreement(row({ q: 1, lpQ: 3 }))).toBe("decision");
    expect(disagreement(row({ q: 2, lpQ: null, lpKMax: 25 }))).toBe("decision");
    expect(disagreement(row({ q: 10, lpQ: null, lpKMax: 10 }))).toBe("decision");
  });
  it("is unresolved, not an agreement, when the exact Q lies beyond the stress test's horizon", () => {
    // "no break within 10 removals" and "the 30th withdrawal breaks it" both hold
    expect(disagreement(row({ q: 30, lpQ: null, lpKMax: 10 }))).toBe("unresolved");
    expect(disagreement(row({ q: 11, lpQ: null, lpKMax: 10 }))).toBe("unresolved");
    // without the horizon there is nothing to compare
    expect(disagreement(row({ q: 3, lpQ: null }))).toBe("unresolved");
    expect(stressOutcome(row({ q: 11, lpQ: null, lpKMax: 10 }))).toBe("unresolved");
    expect(stressOutcome(row({ q: 2 }))).toBe("missing");
    expect(stressOutcome(row({ q: null, lpQ: null, lpKMax: 10 }))).toBe("agree");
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
    expect(c).toEqual({ breakable: 3, decision: 1, agree: 2, unresolved: 0, missing: 0, numerical: 1, numericalOf: 3 });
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
    // the Dec 4 audit's recount: 40 confirmed, 76 agree, 26 unresolved beyond kMax, of 142 breakable
    expect(c).toMatchObject({ breakable: 142, decision: 40, agree: 76, unresolved: 26, missing: 0 });
    expect(rankRows(rs, "stress")).toHaveLength(40);
    // a wrong answer is never claimed beyond the stress test's horizon
    for (const r of rs) if (disagreement(r) === "decision" && r.lpQ === null) expect(r.q as number).toBeLessThanOrEqual(r.lpKMax!);
  });
});

describe("ranking", () => {
  const rows = [
    row({ pool: "a", q: 1, depthUsd: 9_000, reserveUsd: 800_000 }),
    row({ pool: "b", q: 1, depthUsd: 60_000, reserveUsd: 500_000 }),
    row({ pool: "c", q: 0, depthUsd: 900, reserveUsd: 300_000 }),
    row({ pool: "d", q: 3, depthUsd: 5_000, lpQ: null, lpKMax: 10 }),
    row({ pool: "e", q: null, depthUsd: 700_000, reserveUsd: 1_800_000 }),
    row({ pool: "f", q: 12, depthUsd: 30_000, lpQ: null, lpKMax: 10 }),
    row({ pool: "g", q: 2, depthUsd: 6_000, lpQ: 5 }),
    row({ pool: "x", error: "rpc", q: undefined }),
  ];
  it("bands Q, with infinity in 10+", () => {
    expect([0, 1, 2, 3, 4, 9, 10, 199, null, undefined].map(bandOf)).toEqual(["0", "1", "2", "3", "4-9", "4-9", "10+", "10+", "10+", undefined]);
    expect(distribution(rows)).toEqual({ counts: { "0": 1, "1": 2, "2-3": 2, "4-9": 0, "10+": 2 }, computed: 7, notComputed: 1 });
  });
  it("most exposed: fewest withdrawals first, deepest first within a Q, Q = 0 and errors left out", () => {
    expect(rankRows(rows, "exposed").map((r) => r.pool)).toEqual(["b", "a", "g", "d", "f", "e"]);
    expect(bandSections(rankRows(rows, "exposed")).map((s) => [s.band, s.rows.map((x) => x.rank)])).toEqual([["1", [1, 2]], ["2", [3]], ["3", [4]], ["10+", [5, 6]]]);
  });
  it("stress view: strict wrong answers only, the largest gap first", () => {
    expect(rankRows(rows, "stress").map((r) => [r.pool, stressGap(r)])).toEqual([["d", 8], ["g", 3]]);
  });
  it("stress view lists exactly the rows its count counts: breakable pools only", () => {
    // a Q = 0 row whose stress test found no break within 0 removals, and an unbreakable row with a
    // finite stress-test quorum: neither is breakable, so neither is a counted decision, so neither is listed
    const odd = [...rows, row({ pool: "z0", q: 0, depthUsd: 500, lpQ: null, lpKMax: 0 }), row({ pool: "zi", q: null, lpQ: 4 })];
    expect(rankRows(odd, "stress").map((r) => r.pool)).toEqual(["d", "g"]);
    expect(rankRows(odd, "stress").length).toBe(countDisagreements(odd).decision);
    const panel = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8")).pools.map(fromPanel);
    expect(rankRows(panel, "stress").length).toBe(countDisagreements(panel).decision);
  });
  it("gap view: smallest share of the reserve sellable first", () => {
    // a 1.1%, g 6%, d 5%... shares: a 9k/800k, b 60k/500k, d 5k/100k, e 700k/1.8M, f 30k/100k, g 6k/100k
    expect(rankRows(rows, "gap").map((r) => r.pool)).toEqual(["a", "d", "g", "b", "f", "e"]);
  });
  it("gap view's description says Q = 0 pools are left out, since they would otherwise rank first", () => {
    // c (Q 0) keeps 0.3% of its reserve sellable: the smallest share, yet not listed
    expect(rankRows(rows, "gap").some((r) => r.pool === "c")).toBe(false);
    const gap = RANK_VIEWS.find((v) => v.key === "gap")!;
    expect(gap.title).toMatch(/Exit Quorum 0\) are left out/);
    expect(RANK_VIEWS.map((v) => v.key)).toEqual(["exposed", "stress", "gap"]);
  });
  it("a live scan's sale is the one its rows were computed at, not the edited inputs", () => {
    const inputs = { sizeUsd: 10_000, eps: 0.02 };
    expect(scanScenario({ params: { sizeUsd: 2_000, eps: 0.05 } }, inputs)).toEqual({ sizeUsd: 2_000, eps: 0.05 });
    expect(scanScenario(null, inputs)).toEqual(inputs);
  });
  it("segments: Q = 0 by reserve, 10+ safest first, input order never matters", () => {
    expect(segmentRows(rows, "0").map((r) => r.pool)).toEqual(["c"]);
    expect(segmentRows(rows, "10+").map((r) => r.pool)).toEqual(["e", "f"]);
    expect(rankRows([...rows].reverse(), "exposed")).toEqual(rankRows(rows, "exposed"));
    expect(rankRows([...rows].reverse(), "stress")).toEqual(rankRows(rows, "stress"));
  });
});

describe("live scan chart and reads", () => {
  const a = row({ pool: "a", depthUsd: 100_000, worst1Usd: 90_000, readAt: "2026-12-04T10:00:05.000Z" });
  const b = row({ pool: "b", depthUsd: 4_000, worst1Usd: 1_000, readAt: "2026-12-04T10:00:41.000Z" });
  it("scales a bar by its own depth, one dollar scale, or the sale", () => {
    expect(chartBar(b, "pct", 2_000, 100_000)).toEqual({ now: 1, after: 0.25, sale: 0.5, clipped: false });
    expect(chartBar(b, "abs", 2_000, 100_000)).toEqual({ now: 0.04, after: 0.01, sale: 0.02, clipped: false });
    const s = chartBar(a, "sale", 2_000, 100_000)!;
    expect(s).toEqual({ now: 1, after: 1, sale: 1 / SALE_CAP, clipped: true });
    expect(chartBar(row({ depthUsd: null }), "abs", 2_000, 1)).toBeNull();
  });
  it("orders each scale by what it shows", () => {
    expect(chartOrder([a, b], "pct").map((r) => r.pool)).toEqual(["b", "a"]);
    expect(chartOrder([b, a], "abs").map((r) => r.pool)).toEqual(["a", "b"]);
    expect(chartOrder([a, b], "sale").map((r) => r.pool)).toEqual(["b", "a"]);
  });
  it("spans the first and last read of a scan", () => {
    expect(readSpan([b, a, row({ pool: "x", error: "rpc", q: undefined, readAt: "2026-12-04T11:00:00.000Z" })])).toEqual({ first: a.readAt, last: b.readAt, n: 2 });
    expect(readSpan([row({})])).toBeNull();
  });
});
