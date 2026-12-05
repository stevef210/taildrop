/**
 * Phase 1 acceptance, judged per campaign: a fixture store written by the real observer loop (fake sources, the
 * committed DIY8 baselines) with two schedules. The first (:00/:30) hits a run of 4 consecutive 429s and must fail;
 * the second (:15/:45, restarted once after the kill switch) must be judged on its own runs only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { loadSnapshotFile } from "../../src/history.js";
import { decodeSnapshot, encodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { acceptance, campaigns, observerRuns, recheckDeltas, scheduleKey, testsFromVitest, toMarkdown, type ExclusionFile } from "./acceptance.js";
import { runObserver, type Sources } from "./loop.js";

const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const C = 1800, CMS = C * 1000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-accept-"));
const file = path.join(dir, "fixture.sqlite");
const killFile = path.join(dir, "KILL");
let A: PoolSnapshot;
let slot0 = 0, asOf = "", until = 0;
const ids: string[] = [];

const later = (s: PoolSnapshot, min: number): PoolSnapshot => {
  const c = decodeSnapshot(encodeSnapshot(s));
  (c as any).fetchedAt = new Date(Date.parse(s.fetchedAt) + min * 60_000).toISOString();
  return c;
};
const cgFor = (s: PoolSnapshot): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5, volume24hUsd: 1e4,
  baseTokenPriceUsd: 0.02, quoteTokenPriceUsd: 150, priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
});
/** fake sources whose RPC answered `streak` consecutive 429s at the first read (one process = one RPC health record) */
function sources(series: PoolSnapshot[], now: () => number, streak: number): Sources {
  let i = -1, gpa = 0, other = 0, cg = 0, rateLimited = 0, longest = 0, window = 0;
  return {
    async snapshot() {
      gpa += 4; other += 2;
      if (i < 0) { rateLimited += streak; longest = Math.max(longest, streak); window = Math.max(window, streak); }
      i++;
      const s = later(series[Math.min(i, series.length - 1)], 0);
      (s as any).fetchedAt = new Date(now()).toISOString();
      return s;
    },
    async coingecko(pools) { cg++; return { at: new Date(now()).toISOString(), pools: pools.map(() => cgFor(series[0])) }; },
    usage: () => ({ gpa, rpcOther: other, cg }),
    rpcHealth: () => ({ rateLimited, longestStreak: longest, currentStreak: 0, windowLongest: window }),
    takeRpcWindow: () => { const n = window; window = 0; return n; },
    describe: () => ({ fake: true, rpcHost: "rpc.example", rpcProfile: "public", readOnlyGuard: true }),
  };
}

beforeAll(async () => {
  const bdir = path.resolve(__dirname, "../../baselines", DIY8);
  [A] = fs.readdirSync(bdir).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(bdir, f)));
  const series = Array.from({ length: 6 }, (_, k) => later(A, k));
  const s = new Store(file, { commit: "fixturecommit0001" });
  slot0 = Math.floor(Date.parse(A.fetchedAt) / CMS) * CMS;
  let t = slot0 + 60_000;
  let killAt = Infinity;
  const clock = { now: () => t, sleep: async (ms: number) => { t += ms; if (t >= killAt) fs.writeFileSync(killFile, ""); } };
  const common = { store: s, pools: [DIY8], cadenceSec: C, align: true, features: [], killFile, log: () => {}, dailyCaps: { gpa: 1000 }, onDailyCap: "skip" as const, ...clock };
  until = slot0 + 7 * 86_400_000;
  // campaign 1, slots :00/:30: two cycles, a run of 4 consecutive 429s, then the kill switch
  // runs take started_at / ended_at from the wall clock; the fixture pins them to the fake clock afterwards
  const times: Array<[number, number]> = [];
  const run = async (o: Partial<Parameters<typeof runObserver>[0]>, streak: number) => {
    const t0 = t;
    const r = await runObserver({ ...common, until, caps: { maxCycles: 50, maxRunMs: 9 * 86_400_000 }, ...o, sources: sources(series, clock.now, streak) } as any);
    ids.push(r.runId); times.push([t0, t]);
    if (fs.existsSync(killFile)) fs.rmSync(killFile);
  };
  killAt = slot0 + CMS + 5 * 60_000;
  await run({}, 4);
  // campaign 2, slots :15/:45 (offset 900): two cycles, the kill switch, a restart on the same schedule, two more cycles
  killAt = slot0 + 2 * CMS + 25 * 60_000;
  await run({ offsetSec: 900 }, 1);
  killAt = Infinity;
  await run({ offsetSec: 900, caps: { maxCycles: 2, maxRunMs: 9 * 86_400_000 } }, 1);
  ids.forEach((id, k) => s.update("runs", { id }, { started_at: new Date(times[k][0]).toISOString(), ended_at: new Date(times[k][1]).toISOString() }, "fixture: fake clock"));
  // the restarted run is still going (the loop always closes its run; reopen it as the soak would see it mid-run)
  s.update("runs", { id: ids[2] }, { status: "running", ended_at: null, summary_json: null }, "fixture: still running");
  // a minute after the last read slot's window closed (fake reads take no time, so t is that slot's start)
  asOf = new Date(t + CMS + 60_000).toISOString();
  s.close();
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const ro = <T>(fn: (db: DatabaseSync) => T, f = file) => { const db = new DatabaseSync(f, { readOnly: true }); try { return fn(db); } finally { db.close(); } };
const corrections = (): ExclusionFile[] => [{
  file: "fixture-exclusions.json", generatedAt: "2026-12-05T00:00:00Z",
  exclusions: [{ featureId: 1, name: "chg.attribution", runId: ids[0] }, { featureId: 2, name: "chg.attribution", runId: ids[1] }, { featureId: 3, name: "chg.attribution", runId: ids[2] }],
  siblings: [{ runId: ids[1] }],
}];

describe("campaigns", () => {
  test("a different schedule starts a new campaign; a restart on the same schedule continues it", () => {
    const runs = ro(observerRuns);
    expect(runs).toHaveLength(3);
    expect(scheduleKey(runs[0].config)).not.toBe(scheduleKey(runs[1].config));
    expect(scheduleKey(runs[1].config)).toBe(scheduleKey(runs[2].config));
    const cs = campaigns(runs);
    expect(cs.map((c) => c.runs.map((r) => r.id))).toEqual([[ids[0]], [ids[1], ids[2]]]);
    expect(runs[0].rpc429).toMatchObject({ longestStreak: 4, count: 4 });
    expect(runs[1].rpc429.longestStreak).toBe(1);
  });
});

describe("per-campaign verdicts", () => {
  test("the :00/:30 campaign fails the 429 criterion; the :15/:45 campaign is judged on its own runs and is not failed by it", () => {
    const r = ro((db) => acceptance(db, { asOf, corrections: corrections(), storeName: "fixture" }));
    expect(r.campaigns).toHaveLength(2);
    const [c1, c2] = r.campaigns;
    const crit = (c: typeof c1, id: string) => c.criteria.find((x) => x.id === id)!;

    expect(c1.verdict).toBe("FAIL");
    expect(crit(c1, "rpc429").status).toBe("fail");
    expect(crit(c1, "rpc429").value).toMatch(/longest 4/);
    expect(crit(c1, "capture").status).toBe("pass"); // what it ran, it captured: an ended campaign's results are final
    expect(crit(c1, "duration").status).toBe("fail");
    expect(c1.schedule).toMatch(/:00\/:30/);

    expect(c2.verdict).toBe("IN PROGRESS");
    expect(c2.schedule).toMatch(/:15\/:45/);
    expect(c2.runs).toEqual([ids[1], ids[2]]);
    expect(crit(c2, "rpc429").status).toBe("pending");
    expect(crit(c2, "rpc429").value).not.toMatch(new RegExp(ids[0].slice(-8)));
    expect(c2.criteria.some((x) => x.status === "fail")).toBe(false);
    expect(c2.precededBy).toMatchObject({ run: ids[0], status: "killed" });
    // never merged: no criterion of either campaign is an unconditional pass over both
    expect(r.summary).toMatch(/No campaign meets Phase 1/);
    expect(r.summary).toMatch(new RegExp(`${ids[0].slice(-8)} FAIL \\(.*rpc429`));
  });

  test("restarts, capture per day, deltas rebuilt, median delta size, gPA, exclusions per run", () => {
    const [c1, c2] = ro((db) => acceptance(db, { asOf, corrections: corrections() })).campaigns;
    expect(c2.restarts).toEqual([expect.objectContaining({ run: ids[2], after: ids[1], cause: "killed: kill switch" })]);
    expect(c1.restarts).toEqual([]);
    expect(c1.dueSlots).toBe(2);
    expect(c2.dueSlots).toBe(4);
    const tot = c2.perDay.reduce((a, d) => a + d.due, 0);
    expect(tot).toBe(4);
    expect(c2.perDay.reduce((a, d) => a + d.captured, 0)).toBe(4);
    expect(c2.gaps.missing).toEqual([]);
    const delta = c2.criteria.find((x) => x.id === "delta")!;
    expect(delta.value).toMatch(/^4 of 4 deltas rebuilt identically/);
    expect(c2.compression.deltas).toBe(4);
    expect(c2.criteria.find((x) => x.id === "deltaSize")!.status).toBe("pass");
    expect(c2.compression.medianDeltaBytesGz!).toBeLessThan(c2.compression.medianFullBytesGz!);
    expect(c2.criteria.find((x) => x.id === "gpa")!.value).toMatch(/of cap 1000/);
    expect(c1.exclusions).toMatchObject({ values: 1, siblings: 0, byFeature: { "chg.attribution": 1 } });
    expect(c2.exclusions).toMatchObject({ values: 2, siblings: 1 });
  });

  test("a process that dies shows as missing slots: capture fails on the day, gaps are listed", () => {
    const late = new Date(Date.parse(asOf) + 3 * CMS).toISOString();
    const c2 = ro((db) => acceptance(db, { asOf: late })).campaigns[1];
    expect(c2.gaps.missing).toHaveLength(1);
    expect(c2.gaps.missing[0]).toMatchObject({ slots: 3, missingReads: 3 });
    expect(c2.criteria.find((x) => x.id === "capture")!.status).toBe("fail");
    expect(c2.verdict).toBe("FAIL");
    // the run has no end recorded and wrote nothing for 4 cadences: stalled, not "running"
    expect(c2.status).toBe("stalled");
    expect(c2.perRun.at(-1)).toMatchObject({ id: ids[2], status: "stalled", reason: expect.stringMatching(/no end recorded/) });
    expect(c2.atRisk.join("\n")).toMatch(/stalled: run .* has written nothing since/);
    // one cadence after the last read it is still running: nothing written since is normal between slots
    expect(ro((db) => acceptance(db, { asOf })).campaigns[1]).toMatchObject({ status: "running", verdict: "IN PROGRESS" });
  });

  test("a run with no end recorded that a later campaign followed ends where that campaign started", () => {
    const f = path.join(dir, "superseded.sqlite");
    ro((db) => db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`));
    const w = new DatabaseSync(f);
    w.prepare("UPDATE runs SET status = 'running', ended_at = NULL, summary_json = NULL WHERE id = ?").run(ids[0]);
    w.close();
    const late = new Date(Date.parse(asOf) + 20 * CMS).toISOString();
    const c1 = ro((db) => acceptance(db, { asOf: late }), f).campaigns[0];
    expect(c1.status).toBe("ended");
    expect(c1.dueSlots).toBe(2); // not every slot up to as-of: the next campaign took over
    expect(c1.perRun[0]).toMatchObject({ status: "stalled" });
    expect(c1.criteria.find((x) => x.id === "capture")!.status).toBe("pass");
  });

  test("payloads a run purged long after their expiry (the PC slept) fail the purge criterion", async () => {
    const f = path.join(dir, "slept.sqlite");
    const s = new Store(f, { commit: "fixturecommit0001" });
    let t = slot0 + 60_000, slept = false;
    // two cycles, then the machine sleeps 30 h while the observer waits for its third slot
    const clock = { now: () => t, sleep: async (ms: number) => { t += ms; if (!slept && t >= slot0 + CMS + 5 * 60_000) { slept = true; t += 30 * 3_600_000; } } };
    const series = Array.from({ length: 4 }, (_, k) => later(A, k));
    await runObserver({ store: s, pools: [DIY8], cadenceSec: C, align: true, features: [], killFile, log: () => {}, dailyCaps: { gpa: 1000 }, onDailyCap: "skip", until: slot0 + 7 * 86_400_000,
      caps: { maxCycles: 3, maxRunMs: 9 * 86_400_000 }, sources: sources(series, clock.now, 0), ...clock } as any);
    s.close();
    const r = ro((db) => acceptance(db, { asOf: new Date(t + 60_000).toISOString() }), f);
    const purge = r.campaigns[0].criteria.find((x) => x.id === "purge")!;
    expect(purge.status).toBe("fail");
    expect(purge.value).toMatch(/2 payloads purged late by this campaign's runs \(up to 6\.\d h after their expiry\)/);
    expect(r.storeWide.cgOverdue.payloads).toBe(0); // nothing is overdue now: only the history shows it
  });

  test("a planned span short of 7 days is flagged at risk, not projected as a result", () => {
    const c2 = ro((db) => acceptance(db, { asOf })).campaigns[1];
    expect(c2.criteria.find((x) => x.id === "duration")!.status).toBe("pending");
    // first slot :15 after slot0, --until slot0 + 7 d: 6 d 23.5 h of slots
    expect(c2.atRisk).toHaveLength(1);
    expect(c2.atRisk[0]).toMatch(/6 d 23\.5 h, 30 min short of 7 d/);
  });

  test("tests evidence: no test results leaves those criteria not checked; passing results count", () => {
    const none = ro((db) => acceptance(db, { asOf })).campaigns[1];
    for (const id of ["signing", "proxy", "purge"]) expect(none.criteria.find((x) => x.id === id)!.status).toBe("not-checked");
    const vit = { testResults: [{ assertionResults: [
      { ancestorTitles: ["read-only RPC guard"], title: "everything else throws", status: "passed" },
      { ancestorTitles: ["static scan: no signing code in agent/"], title: "scan", status: "passed" },
      { ancestorTitles: ["CoinGecko retention"], title: "purge", status: "passed" },
      { ancestorTitles: ["observation loop: budget, retention, storage, audit"], title: "CoinGecko payloads and derived values are purged by a later cycle; chain values and tiers stay", status: "failed" },
    ] }] };
    const ev = testsFromVitest(vit, "fixturecommit0001", "2026-12-05T00:00:00Z");
    expect(ev).toMatchObject({ signing: "pass", proxy: "pass", purge: "fail" });
    const c = ro((db) => acceptance(db, { asOf, tests: [ev] })).campaigns[1];
    expect(c.criteria.find((x) => x.id === "purge")!.status).toBe("fail");
    expect(c.criteria.find((x) => x.id === "proxy")!.status).toBe("pass");
    // evidence from another commit than the one the runs used does not count
    const other = ro((db) => acceptance(db, { asOf, tests: [{ ...ev, commit: "someothercommit" }] })).campaigns[1];
    expect(other.criteria.find((x) => x.id === "proxy")!.status).toBe("not-checked");
    // a test file that did not load at that commit has no assertions: its criteria fail, they are not "not checked"
    const broken = testsFromVitest({ testResults: [
      { name: "/x/agent/observe/safety.test.ts", status: "failed", message: "Cannot find module", assertionResults: [] },
      { name: "/x/agent/store/retention.test.ts", status: "passed", assertionResults: [{ ancestorTitles: ["CoinGecko retention"], title: "purge", status: "passed" }] },
    ] }, "fixturecommit0001", null);
    expect(broken).toMatchObject({ signing: "fail", proxy: "fail", purge: "pass" });
  });

  test("a delta that no longer rebuilds to its content hash fails the delta criterion", () => {
    const bad = path.join(dir, "tampered.sqlite");
    ro((db) => db.exec(`VACUUM INTO '${bad.replace(/'/g, "''")}'`));
    const w = new DatabaseSync(bad);
    for (const tr of w.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as any[]) w.exec(`DROP TRIGGER "${tr.name}"`);
    const d = w.prepare("SELECT id FROM observations WHERE payload_codec = 'snapshot-delta/1' AND run_id = ? ORDER BY id LIMIT 1").get(ids[2]) as any;
    w.prepare("UPDATE observations SET content_hash = ? WHERE id = ?").run("0".repeat(64), d.id);
    w.close();
    const c2 = ro((db) => acceptance(db, { asOf }), bad).campaigns[1];
    expect(c2.criteria.find((x) => x.id === "delta")!.status).toBe("fail");
    expect(ro((db) => recheckDeltas(db, [d.id]).get(d.id), bad)).toMatchObject({ ok: false });
  });

  test("markdown names each campaign and its verdict", () => {
    const md = toMarkdown(ro((db) => acceptance(db, { asOf })));
    expect(md).toMatch(new RegExp(`## Campaign ${ids[0]}: FAIL`));
    expect(md).toMatch(new RegExp(`## Campaign ${ids[1]}: IN PROGRESS`));
    expect(md).toMatch(/a separate campaign judged separately/);
  });
});
