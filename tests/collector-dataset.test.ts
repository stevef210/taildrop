/**
 * Collector loader (scripts/lib/collector-dataset.ts): schema validation, one row per pool × cycle
 * (newest schema, then latest timestamp — the rule scripts/panel-study.ts used inline before),
 * time order, backward compatibility with schema 1–3 rows, coverage and token rows.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadCollectorRows, loadTokenRows, coverage, validateRow, isOkRow, preferRow } from "../scripts/lib/collector-dataset.js";
import { rng, synthPanel } from "./collector-synth.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "tdcoll-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (file: string, lines: Array<object | string>) => fs.writeFileSync(path.join(dir, file), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
const eps = [{ eps: 0.05, Rk: [10, 5], RkUsd: [100, 50], q: [{ usd: 2000, Q: 1 }] }];
const row = (pool: string, cycle: string, ts: string, schema = 3, extra: object = {}) => ({ schema, cycle, ts, pool, eps, chain: { soldUsd: 1 }, ...extra });

describe("collector loader", () => {
  it("keeps one row per pool and cycle: newest schema, then latest timestamp, first on a tie", () => {
    write("2026-12-01.jsonl", [
      row("A", "2026-12-01T00:00:00.000Z", "2026-12-01T00:20:00.000Z", 2, { name: "old schema, later ts" }),
      row("A", "2026-12-01T00:00:00.000Z", "2026-12-01T00:05:00.000Z", 3, { name: "newest schema" }),
      row("B", "2026-12-01T00:00:00.000Z", "2026-12-01T00:01:00.000Z", 3, { name: "B early" }),
      row("B", "2026-12-01T00:00:00.000Z", "2026-12-01T00:09:00.000Z", 3, { name: "B late" }),
      row("C", "2026-12-01T00:00:00.000Z", "2026-12-01T00:02:00.000Z", 3, { name: "C first" }),
      row("C", "2026-12-01T00:00:00.000Z", "2026-12-01T00:02:00.000Z", 3, { name: "C second" }),
    ]);
    const l = loadCollectorRows(dir);
    expect(l.rawRows).toBe(6);
    expect(l.duplicatesDropped).toBe(3);
    expect(Object.fromEntries(l.rows.map((r) => [r.pool, r.name]))).toEqual({ A: "newest schema", B: "B late", C: "C first" });
  });

  it("applies the keep filter before deduplication, so a failed retry never displaces a good row", () => {
    write("2026-12-01.jsonl", [
      row("A", "2026-12-01T00:00:00.000Z", "2026-12-01T00:01:00.000Z"),
      { schema: 3, cycle: "2026-12-01T00:00:00.000Z", ts: "2026-12-01T00:09:00.000Z", pool: "A", error: "rpc timeout" },
    ]);
    expect(loadCollectorRows(dir).rows[0].error).toBe("rpc timeout");
    const ok = loadCollectorRows(dir, { keep: isOkRow });
    expect(ok.rows).toHaveLength(1);
    expect(ok.rows[0].error).toBeUndefined();
    expect(ok.duplicatesDropped).toBe(0);
  });

  it("matches the inline rule panel-study.ts used before the shared loader (randomized)", () => {
    const r = rng(42);
    const lines: any[] = [];
    for (let i = 0; i < 400; i++) {
      const cycle = `2026-12-01T0${Math.floor(r() * 4)}:00:00.000Z`;
      lines.push(row(`P${Math.floor(r() * 10)}`, cycle, `2026-12-01T0${Math.floor(r() * 4)}:${String(Math.floor(r() * 60)).padStart(2, "0")}:00.000Z`, 1 + Math.floor(r() * 3), { i }));
    }
    write("2026-12-01.jsonl", lines);
    // the pre-loader implementation, verbatim in substance
    const byKey = new Map<string, any>();
    for (const x of lines) {
      const k = `${x.pool}|${x.cycle}`, prev = byKey.get(k);
      if (!prev || x.schema > prev.schema || (x.schema === prev.schema && (x.ts ?? "") > (prev.ts ?? ""))) byKey.set(k, x);
    }
    const l = loadCollectorRows(dir);
    expect(new Set(l.rows.map((x: any) => x.i))).toEqual(new Set([...byKey.values()].map((x) => x.i)));
    expect(l.duplicatesDropped).toBe(lines.length - byKey.size);
  });

  it("sorts by time across files", () => {
    write("2026-12-02.jsonl", [row("A", "2026-12-02T00:00:00.000Z", "2026-12-02T00:00:01.000Z")]);
    write("2026-12-01.jsonl", [row("B", "2026-12-01T00:30:00.000Z", "2026-12-01T00:30:05.000Z"), row("A", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:09.000Z")]);
    const l = loadCollectorRows(dir);
    expect(l.rows.map((r) => r.ts)).toEqual(["2026-12-01T00:00:09.000Z", "2026-12-01T00:30:05.000Z", "2026-12-02T00:00:01.000Z"]);
    expect(l.rows.every((r) => r.t === Date.parse(r.ts) && r.cycleT === Date.parse(r.cycle))).toBe(true);
  });

  it("counts unparsable and invalid lines instead of throwing, and ignores non-panel files", () => {
    write("2026-12-01.jsonl", [
      row("A", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:01.000Z"),
      '{"schema":3,"cycle":"2026-12-01T00:30:00.000Z","ts":"2026-12-0', // a line still being written
      { ...row("A", "2026-12-01T01:00:00.000Z", "2026-12-01T01:00:01.000Z"), schema: 9 },
      { schema: 3, cycle: "2026-12-01T01:00:00.000Z", ts: "not a time", pool: "A", eps },
      { schema: 3, cycle: "2026-12-01T01:00:00.000Z", ts: "2026-12-01T01:00:01.000Z", pool: "B" },
    ]);
    write("tokens-2026-12-01.jsonl", [{ schema: 3, kind: "token", ts: "2026-12-01T00:00:00.000Z", mint: "T" }]);
    write("notes.jsonl", [row("Z", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:01.000Z")]);
    const l = loadCollectorRows(dir);
    expect(l.rows.map((r) => r.pool)).toEqual(["A"]);
    expect(l.parseErrors).toBe(1);
    expect(l.invalid).toBe(3);
    expect(l.invalidReasons).toEqual({ "unknown schema 9": 1, "bad ts": 1, "no eps and no error": 1 });
  });

  it("reads old rows (schema 1–3) and new rows (schema 4) side by side", () => {
    const v1 = { schema: 1, cycle: "2026-12-01T00:00:00.000Z", ts: "2026-12-01T00:00:01.000Z", pool: "A", cg: { baseUsd: 1 }, chain: { soldUsd: 1 }, eps: [{ eps: 0.05, Rk: [1], naive1: 1, naive2: 1, q: [{ usd: 2000, Q: null, margin: null }] }] };
    const v4 = { ...row("A", "2026-12-01T00:30:00.000Z", "2026-12-01T00:30:01.000Z", 4), solverCommit: "abc", solverDirty: false, modelVersion: "m", collectorRunId: "r", panelId: "p", captureStartedAt: "2026-12-01T00:30:01.000Z", captureCompletedAt: "2026-12-01T00:30:02.000Z", qualityFlags: ["share-mismatch"] };
    expect(validateRow(v1)).toBeNull();
    expect(validateRow(v4)).toBeNull();
    expect(validateRow({ ...v4, qualityFlags: "share-mismatch" })).toBe("bad qualityFlags");
    write("2026-12-01.jsonl", [v1, v4]);
    const l = loadCollectorRows(dir);
    expect(l.schemaCounts).toEqual({ 1: 1, 4: 1 });
    expect(l.rows[0].qualityFlags).toBeUndefined();
    expect(l.rows[1].qualityFlags).toEqual(["share-mismatch"]);
  });

  it("prefers rows exactly like panel-study did", () => {
    expect(preferRow({ schema: 3, ts: "a" }, undefined)).toBe(true);
    expect(preferRow({ schema: 2, ts: "z" }, { schema: 3, ts: "a" })).toBe(false);
    expect(preferRow({ schema: 3, ts: "b" }, { schema: 3, ts: "a" })).toBe(true);
    expect(preferRow({ schema: 3, ts: "a" }, { schema: 3, ts: "a" })).toBe(false);
  });
});

describe("collector coverage", () => {
  it("reports expected vs captured cycles, the largest gap per pool and panel-wide gaps", () => {
    const { rows } = synthPanel({ pools: 3, hours: 10, gaps: [[2, 4]] });
    // pool 2 also misses one extra cycle at hour 6
    const kept = rows.filter((r) => !(r.pool === "POOL002" && r.cycle === "2026-12-01T06:00:00.000Z"));
    write("2026-12-01.jsonl", kept);
    const l = loadCollectorRows(dir);
    const c = coverage(l.rows);
    expect(c.expectedCycles).toBe(20);
    expect(c.cyclesSeen).toBe(16);
    expect(c.panelGaps).toEqual([{ from: "2026-12-01T02:00:00.000Z", to: "2026-12-01T03:30:00.000Z", missingCycles: 4 }]);
    const p0 = c.perPool.find((p) => p.pool === "POOL000")!, p2 = c.perPool.find((p) => p.pool === "POOL002")!;
    expect(p0).toMatchObject({ expected: 20, captured: 16, largestGapMin: 150, largestGapFrom: "2026-12-01T01:30:00.000Z" });
    expect(p2).toMatchObject({ captured: 15, largestGapMin: 150 });
    expect(c.perPool[0].pool).toBe("POOL002"); // least covered first
    expect(c.summary).toMatchObject({ pools: 3, capturedMin: 15, capturedMax: 16, expectedPerPool: 20, largestGapMinMax: 150 });
  });

  it("loads token rows per mint, oldest first", () => {
    write("tokens-2026-12-02.jsonl", [{ schema: 3, ts: "2026-12-02T00:00:00.000Z", mint: "T" }]);
    write("tokens-2026-12-01.jsonl", [{ schema: 3, ts: "2026-12-01T06:00:00.000Z", mint: "T" }, { schema: 3, ts: "2026-12-01T00:00:00.000Z", mint: "T" }, "{broken", { ts: "2026-12-01T00:00:00.000Z" }]);
    const t = loadTokenRows(dir);
    expect(t.byMint.get("T")!.map((x) => x.ts)).toEqual(["2026-12-01T00:00:00.000Z", "2026-12-01T06:00:00.000Z", "2026-12-02T00:00:00.000Z"]);
    expect(t.parseErrors).toBe(1);
    expect(t.invalid).toBe(1);
  });
});
