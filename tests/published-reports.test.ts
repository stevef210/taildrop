/**
 * Reproducibility of the published collector tables (cross-tab data audit, Dec 5):
 *  - scripts/lib/panel-latest.ts (reports/panel-latest.json): a pinned cycle and a retrieval cut-off rebuild an
 *    earlier table, the pick is one row per pool (newest schema, then latest timestamp), and an incomplete or
 *    missing pinned cycle is refused rather than replaced by another one;
 *  - scripts/lib/matched-markets.ts (reports/matched-markets.json): rows are deduplicated with the same rule
 *    (before, the last row read won, so an older-schema duplicate could replace the newer row), and --cycle /
 *    --retrieved-until pin the input;
 *  - src/release-manifest.ts lockfileSha256: a CRLF checkout hashes like the committed (LF) lockfile.
 * Synthetic rows only: no collector data is read.
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { panelFiles, completeCycles, pickCycle, panelLatest, type PanelRow } from "../scripts/lib/panel-latest.js";
import { matchedMarkets, type MatchedRow } from "../scripts/lib/matched-markets.js";
import { lockfileSha256 } from "../src/release-manifest.js";

const C0 = "2026-12-03T19:00:00.000Z", C1 = "2026-12-03T19:30:00.000Z", C2 = "2026-12-03T20:00:00.000Z";
const at = (cycle: string, min: number) => new Date(Date.parse(cycle) + min * 60_000).toISOString();

/** a collector row at $2,000 within 5 %: depth in USD = Rk (unit price 1), quorum q */
const prow = (pool: string, cycle: string, tsMin: number, q: number | null, extra: Partial<PanelRow> = {}): PanelRow => ({
  schema: 3, cycle, ts: at(cycle, tsMin), pool, name: pool, ms: 60_000,
  cg: { reserveUsd: 100_000 }, chain: { hhi: 5000, controllers: 4 },
  eps: [{ eps: 0.05, Rk: [9000, 4000, 1000], RkUsd: [9000, 4000, 1000], naiveK: [9000, 6000, 1500], q: [{ usd: 2000, Q: q }] }],
  ...extra,
});

describe("panel-latest: which files and which cycle", () => {
  const files = ["2026-12-01.jsonl", "2026-12-02.jsonl", "2026-12-03.jsonl", "2026-12-04.jsonl", "status.json", "tokens-2026-12-04.jsonl"];
  it("reads the newest days by default, and a pinned cycle's day and the next", () => {
    expect(panelFiles(files, 2)).toEqual(["2026-12-03.jsonl", "2026-12-04.jsonl"]);
    expect(panelFiles(files, 2, "2026-12-02T23:30:00.000Z")).toEqual(["2026-12-02.jsonl", "2026-12-03.jsonl"]);
    expect(panelFiles(files, 2, "2026-12-04T10:00:00.000Z")).toEqual(["2026-12-04.jsonl"]);
    expect(() => panelFiles(files, 2, "not a time")).toThrow(/not a time/);
  });
  it("a cycle is complete once a later one started, or the collector went idle after it", () => {
    expect(completeCycles([C1, C0, C2, C1], {})).toEqual([C0, C1]);
    expect(completeCycles([C0, C1], { state: "idle", lastCycle: C1 })).toEqual([C0, C1]);
    expect(pickCycle([C0, C1, C2], {})).toBe(C1);
  });
  it("a pinned cycle must be complete and present: it is never replaced by another", () => {
    expect(pickCycle([C0, C1, C2], {}, C0)).toBe(C0);
    expect(pickCycle([C0, C1, C2], {}, "2026-12-03T19:00:00Z")).toBe(C0); // same instant, other spelling
    expect(() => pickCycle([C0, C1, C2], {}, C2)).toThrow(/not complete/);
    expect(() => pickCycle([C0, C1, C2], {}, "2026-12-03T18:30:00.000Z")).toThrow(/no rows/);
    expect(() => pickCycle([C0], {})).toThrow(/no complete/);
  });
});

describe("panel-latest: the table", () => {
  const rows: PanelRow[] = [
    prow("A", C0, 2, 3), prow("B", C0, 3, 1), prow("E", C0, 4, 2, { error: "rpc timeout" }),
    prow("A", C1, 2, 5), prow("B", C1, 3, 2),
    prow("A", C2, 1, 7), // started: makes C1 complete
  ];
  it("defaults to the newest complete cycle and ranks by Q, failures last", () => {
    const t = panelLatest(rows, {}, { sizeUsd: 2000, eps: 0.05 });
    expect(t.cycle).toBe(C1);
    expect(t.pools.map((p) => [p.pool, "q" in p ? p.q : null])).toEqual([["B", 2], ["A", 5]]);
  });
  it("a pinned cycle rebuilds the earlier table, and the file says it was pinned", () => {
    const t = panelLatest(rows, {}, { sizeUsd: 2000, eps: 0.05, cycle: C0 }, ["2026-12-03.jsonl"]);
    expect(t.cycle).toBe(C0);
    expect(t.pools.map((p) => p.pool)).toEqual(["B", "A", "E"]);
    expect(t.pools[2]).toMatchObject({ pool: "E", error: "rpc timeout" });
    expect(t.pools[1]).toMatchObject({ depthUsd: 9000, worst1Usd: 4000, q: 3, kMax: 2, largestLpQ: 2, hhi: 5000, controllers: 4 });
    expect(t.source).toEqual({ files: ["2026-12-03.jsonl"], pinnedCycle: true, retrievedUntil: null, rowsInCycle: 3, duplicatesDropped: 0 });
  });
  it("one row per pool: newest schema, then the latest timestamp", () => {
    const dup = [...rows, prow("B", C1, 9, 9, { schema: 2 }), prow("A", C1, 8, 6)];
    const t = panelLatest(dup, {}, { sizeUsd: 2000, eps: 0.05 });
    expect(Object.fromEntries(t.pools.map((p) => [p.pool, "q" in p ? p.q : null]))).toEqual({ A: 6, B: 2 });
    expect(t.source.duplicatesDropped).toBe(2);
  });
  it("--retrieved-until leaves out a later recollection of the cycle", () => {
    const recollected = [...rows, prow("A", C1, 45, 11)]; // collected again 45 min into the cycle
    const cut = at(C1, 10);
    expect(panelLatest(recollected, {}, { sizeUsd: 2000, eps: 0.05 }).pools.find((p) => p.pool === "A")).toMatchObject({ q: 11 });
    const t = panelLatest(recollected, {}, { sizeUsd: 2000, eps: 0.05, cycle: C1, retrievedUntil: cut });
    expect(t.pools.find((p) => p.pool === "A")).toMatchObject({ q: 5 });
    expect(t.source.retrievedUntil).toBe(cut);
  });
});

/** a matched-markets row: reserve and depth in USD, quorum q at $2,000 within 5 % */
const mrow = (pool: string, cycle: string, tsMin: number, reserve: number, depth: number, q: number | null, extra: Partial<MatchedRow> = {}): MatchedRow => ({
  schema: 3, cycle, ts: at(cycle, tsMin), pool, name: pool, ms: 60_000,
  cg: { reserveUsd: reserve }, chain: { hhi: q === 1 ? 10_000 : 500, top1: q === 1 ? 1 : 0.1, controllers: q === 1 ? 1 : 20 },
  eps: [{ eps: 0.05, Rk: [depth, depth / 2], RkUsd: [depth, depth / 2], naive1: depth / 2, q: [{ usd: 2000, Q: q, margin: 0.5 }] }],
  ...extra,
});

describe("matched-markets: dedupe and pins", () => {
  const base = [
    mrow("F", C0, 1, 100_000, 9000, 1), mrow("R", C0, 2, 101_000, 9100, 12),
    mrow("F", C1, 1, 100_000, 9000, 1), mrow("R", C1, 2, 101_000, 9100, 12),
  ];
  const opts = { sizeUsd: 2000, eps: 0.05, tol: 0.15 };
  it("finds a pair that holds in every shared cycle", () => {
    const r = matchedMarkets(base, opts);
    expect(r.latest).toBe(C1);
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0]).toMatchObject({ fragile: { pool: "F", q: 1 }, resilient: { pool: "R", q: 12 }, cycles: 2, ratio: 12 });
  });
  it("an older-schema duplicate read later no longer replaces the newer row", () => {
    // the cycle was collected twice; the second (older schema) row says R's Q was 2, which would break the pair
    const rows = [...base, mrow("R", C0, 40, 101_000, 9100, 2, { schema: 2 })];
    const r = matchedMarkets(rows, opts);
    expect(r.pairs).toHaveLength(1);
    expect(r.duplicatesDropped).toBe(1);
  });
  it("--cycle and --retrieved-until rebuild an earlier result", () => {
    const later = [...base, mrow("F", C2, 1, 100_000, 9000, 1), mrow("R", C2, 2, 101_000, 9100, 2)];
    expect(matchedMarkets(later, opts).pairs).toHaveLength(0); // the pair broke at C2
    expect(matchedMarkets(later, { ...opts, asOf: C1 })).toMatchObject({ latest: C1, pairs: [{ cycles: 2 }] });
    expect(matchedMarkets(later, { ...opts, asOf: "2026-12-03T19:30:00Z" }).latest).toBe(C1);
    const recollected = [...base, mrow("R", C1, 50, 101_000, 9100, 2)];
    expect(matchedMarkets(recollected, opts).pairs).toHaveLength(0);
    expect(matchedMarkets(recollected, { ...opts, retrievedUntil: at(C1, 10) }).pairs).toHaveLength(1);
    expect(() => matchedMarkets(base, { ...opts, asOf: "x" })).toThrow(/not a time/);
  });
});

describe("release manifest: lockfile digest", () => {
  it("hashes a CRLF checkout like the committed LF lockfile", () => {
    const lf = '{\n  "name": "x",\n  "lockfileVersion": 3\n}\n';
    const want = createHash("sha256").update(lf).digest("hex");
    expect(lockfileSha256(Buffer.from(lf))).toBe(want);
    expect(lockfileSha256(Buffer.from(lf.replace(/\n/g, "\r\n")))).toBe(want);
    expect(lockfileSha256(lf.replace(/\n/g, "\r\n"))).toBe(want);
  });
});
