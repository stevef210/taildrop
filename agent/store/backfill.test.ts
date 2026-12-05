import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Store } from "./db.js";
import { backfillAll, backfillCollector, reportTimes, stampIso } from "./backfill.js";

const mem = () => new Store(":memory:", { commit: "test-commit" });

describe("backfill of committed data", () => {
  test("baselines, examples and reports: provenance, conservative times, idempotent", async () => {
    const s = mem();
    const first = await backfillAll(s);
    expect(first.baselines.inserted).toBeGreaterThan(0);
    expect(first.baselines.features).toBeGreaterThan(0);
    expect(first.baselines.featureErrors).toBe(0);
    expect(first.examples.inserted).toBeGreaterThan(0);
    expect(first.reports.inserted).toBeGreaterThan(0);
    expect(first.collector).toBeNull(); // never read unless its directory is passed
    const second = await backfillAll(s);
    expect(second.baselines.inserted + second.examples.inserted + second.reports.inserted + second.baselines.features).toBe(0);

    const bad = s.db.prepare("SELECT count(*) AS n FROM observations WHERE available_at < observed_at OR source IS NULL OR code_commit IS NULL OR run_id IS NULL").get() as any;
    expect(bad.n).toBe(0);
    // committed snapshots are referenced, not copied, and the reference resolves
    const snap = s.db.prepare("SELECT id, payload_ref, slot, read_at FROM observations WHERE kind = 'pool-snapshot' LIMIT 1").get() as any;
    expect(snap.payload_ref).toMatch(/^baselines\//);
    expect(snap.slot).toBeGreaterThan(0);
    expect(s.observationPayload(snap.id).snapshot).toBeTruthy();
    // backfilled features are available only after their declared latency
    const f = s.db.prepare("SELECT f.inputs_at, f.available_at, r.latency_ms FROM features f JOIN feature_registry r USING (name, version) WHERE f.name = 'eq.depth0' LIMIT 1").get() as any;
    expect(Date.parse(f.available_at) - Date.parse(f.inputs_at)).toBe(f.latency_ms);
    // a report row is knowable when the report was generated, never earlier
    const rr = s.db.prepare("SELECT r.available_at AS row_at, p.available_at AS rep_at FROM observations r JOIN observations p ON p.kind = 'report' AND r.key LIKE p.key || ':%' WHERE r.kind = 'report-row' LIMIT 50").all() as any[];
    expect(rr.length).toBeGreaterThan(0);
    for (const x of rr) expect(x.row_at).toBe(x.rep_at);
  });
});

describe("report times", () => {
  test("data stamps are never used as the time a report was knowable", () => {
    expect(reportTimes({ generatedAt: "2026-12-03T19:55:53.935Z", cycle: "2026-12-03T19:30:00.000Z" }, "panel-latest.json", null))
      .toEqual({ observed: "2026-12-03T19:30:00.000Z", available: "2026-12-03T19:55:53.935Z", how: "generatedAt" });
    expect(reportTimes({ stamp: "2026-12-03T16-43-43-432Z" }, "route-study.json", "2026-12-03T17:52:51.000Z"))
      .toEqual({ observed: "2026-12-03T16:43:43.432Z", available: "2026-12-03T17:52:51.000Z", how: "last commit" });
    expect(reportTimes({}, "audit-2026-12-02T23-54-56-337Z-part2.json", null)!.available).toBe("2026-12-02T23:54:56.337Z");
    expect(reportTimes({}, "x.json", null)).toBeNull();
    expect(stampIso("2026-12-03-b")).toBeNull();
  });
});

describe("collector rows (synthetic file; real history is read only with the user's permission)", () => {
  afterEach(() => vi.useRealTimers());
  test("rows become observations and col.* features, available when the capture completed; partial lines skipped", async () => {
    // the rows carry CoinGecko figures, kept 24 h from their fetch: pin the clock inside that window
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-04T12:00:00.000Z"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-col-"));
    const pool = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
    const row = {
      schema: 4, cycle: "2026-12-04T10:00:00.000Z", ts: "2026-12-04T10:00:05.000Z", captureCompletedAt: "2026-12-04T10:00:25.000Z", pool,
      cg: { reserveUsd: 1000 }, chain: { slot: 123, soldUsd: 0.5, hhi: 2000, controllers: 7, top1: 0.4 },
      eps: [{ eps: 0.05, Rk: [10, 5, 1], q: [{ usd: 500, Q: 2 }, { usd: 2000, Q: null }] }], qualityFlags: [],
    };
    fs.writeFileSync(path.join(dir, "2026-12-04.jsonl"), JSON.stringify(row) + "\n" + JSON.stringify({ ...row, ts: "2026-12-04T10:30:05.000Z", captureCompletedAt: "2026-12-04T10:30:20.000Z", cycle: "2026-12-04T10:30:00.000Z" }) + "\n{\"schema\":4,\"po");
    const s = mem();
    const run = s.beginRun("backfill");
    const c = await backfillCollector(s, run, dir);
    expect(c.inserted).toBe(2);
    expect(c.skippedFiles).toHaveLength(1);
    const q = s.featuresAsOf(pool, "2026-12-04T10:00:24.000Z");
    expect(q).toHaveLength(0); // not yet written by the collector
    const after = Object.fromEntries(s.featuresAsOf(pool, "2026-12-04T10:00:25.000Z").map((r) => [`${r.name}|${r.params_key}`, r.value]));
    expect(after["col.quorum|eps=0.05;usd=500"]).toBe(2);
    expect(after["col.quorum|eps=0.05;usd=2000"]).toBeNull();
    expect(after["col.worst_depth|eps=0.05"]).toEqual([10, 5, 1]);
    expect((s.db.prepare("SELECT slot FROM observations WHERE kind = 'collector-row' LIMIT 1").get() as any).slot).toBe(123);
    const again = await backfillCollector(s, run, dir);
    expect(again.inserted).toBe(0);
  });
});
