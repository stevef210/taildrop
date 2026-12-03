/**
 * Snapshot history (src/history.ts): a recorded snapshot loads back identically, recordings closer
 * than the minimum gap are skipped, only the newest KEEP are kept, baselines are listed beside
 * history, and a bad pool address never reaches the file system.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { SnapshotHistory, writeRecord } from "../src/history.js";
import { encodeSnapshot, toWire, fromWire } from "../src/fixture.js";
import { fixtures } from "./load-fixtures.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

const at = (s: PoolSnapshot, minutes: number): PoolSnapshot => ({ ...s, fetchedAt: new Date(Date.parse("2026-12-01T00:00:00Z") + minutes * 60_000).toISOString() });

let root: string;
let h: SnapshotHistory;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tdhist-"));
  h = new SnapshotHistory(path.join(root, "history"), path.join(root, "baselines"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("snapshot history", () => {
  const A = fixtures[0].snap as PoolSnapshot;

  it("records, lists and loads a snapshot unchanged", () => {
    expect(h.record(at(A, 0))).toBe(true);
    const list = h.list(A.pool);
    expect(list).toHaveLength(1);
    expect(list[0].source).toBe("history");
    const back = h.load(list[0]);
    expect(JSON.stringify(encodeSnapshot(back))).toBe(JSON.stringify(encodeSnapshot(at(A, 0))));
  });

  it("skips a recording less than ten minutes after the last one", () => {
    expect(h.record(at(A, 0))).toBe(true);
    expect(h.record(at(A, 9))).toBe(false);
    expect(h.record(at(A, 10))).toBe(true);
    expect(h.list(A.pool)).toHaveLength(2);
  });

  it("keeps only the newest 48, oldest first in the list", () => {
    for (let i = 0; i < 52; i++) h.record(at(A, i * 11));
    const list = h.list(A.pool);
    expect(list).toHaveLength(48);
    expect(list[0].at).toBe(at(A, 4 * 11).fetchedAt);
    expect(list.at(-1)!.at).toBe(at(A, 51 * 11).fetchedAt);
  });

  it("lists baselines beside history, sorted by time, and never prunes them", () => {
    h.writeBaseline(at(A, -60));
    for (let i = 0; i < 50; i++) h.record(at(A, i * 11));
    const list = h.list(A.pool);
    expect(list[0]).toMatchObject({ source: "baseline", at: at(A, -60).fetchedAt });
    expect(list.filter((e) => e.source === "history")).toHaveLength(48);
  });

  it("a record written from the worker's copy (wire form) is byte-identical to one written directly", () => {
    const direct = new SnapshotHistory(path.join(root, "direct"), path.join(root, "baselines"));
    expect(direct.record(at(A, 0))).toBe(true);
    const plan = h.planRecord(at(A, 0))!;
    writeRecord(plan, fromWire(structuredClone(toWire(at(A, 0)))));
    const [a] = direct.list(A.pool), [b] = h.list(A.pool);
    expect(zlib.gunzipSync(fs.readFileSync(b.file)).toString()).toBe(zlib.gunzipSync(fs.readFileSync(a.file)).toString());
    expect(h.planRecord(at(A, 5))).toBeNull(); // within the minimum gap
    expect(h.planRecord({ ...A, pool: "../x" })).toBeNull();
  });

  it("refuses an address that is not a pool, without throwing on record", () => {
    expect(() => h.list("../../etc")).toThrow();
    expect(h.record({ ...A, pool: "../x" })).toBe(false);
    expect(fs.existsSync(path.join(root, "x"))).toBe(false);
  });
});
