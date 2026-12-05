/** The GUI's read-only API against a small fixture store built with agent/store. */
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, cgExpiry } from "../store/db.js";
import { MIGRATIONS } from "../store/migrations.js";
import { loadFeatures, registerAll } from "../observe/registry.js";
import { catalogFromStore } from "../hypotheses/catalog.js";
import { checkDraft } from "../hypotheses/checker.js";
import { draftFromCandidates, scan } from "../hypotheses/pipeline.js";
import { proposeDraft, registerHypothesis, startTesting, concludeHypothesis } from "../hypotheses/registry.js";
import { templateById } from "../hypotheses/templates.js";
import { getAnomalies, getHypotheses, getHealth, getLogs, getPools, getRuns, getState, handleApi, nextSlot, openReadOnly, tableCounts, withStore, defaultKillFile, defaultVerifyFile, researchMood, slotsBetween, MOODS, VERIFY_FORMAT, RESEARCH_TABLES, PREVIEW_CHARS } from "./api.mjs";
import type { Health } from "./api.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-ui-"));
const file = path.join(dir, "fixture.sqlite");
// fixture clock: "now" is 10 minutes after the 12:15 slot; pool C was last read 3 hours earlier (stale)
const NOW = Date.parse("2026-12-05T12:25:00Z");
const at = (iso: string) => new Date(Date.parse(iso)).toISOString();
const DAY = "2026-12-05";
const [A, B, C] = ["PoolAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "PoolBbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "PoolCcccccccccccccccccccccccccccccccccccccccc"];
let runId = "";
let oldObsA = 0;
const sha = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");

function reg(s: Store, name: string, unit: string, inputs: string[], params: unknown[]) {
  s.registerFeature({ name, version: 1, definition: `${name} (fixture)`, unit, inputs, params, availability: "at read", latencyMs: 0, computeSource: `() => ${name}`, module: "fixture" }, { source: "test" });
}

beforeAll(() => {
  // the store stamps audit links, runs and purges with the wall clock: pin it to the fixture clock, so tests that
  // compare a cycle time with --until (2026-12-12) or the ledger day do not change with the date they run on
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  try {
  const s = new Store(file, { commit: "fixturecommit0001" });
  // an older run that the kill switch stopped
  const old = s.beginRun("observe", { cadenceSec: 1800, align: true, pools: [A] }, "observe-OLD");
  s.endRun(old, "killed", { reason: "kill switch", cycles: 1 });
  runId = s.beginRun("observe", {
    align: true, cadenceSec: 1800, offsetSec: 900, until: "2026-12-12T00:30:00.000Z", pools: [A, B, C],
    dailyCaps: { gpa: 100, rpcOther: 1000, cg: 50 }, sources: { rpcHost: "rpc.example", rpcProfile: "public", readOnlyGuard: true },
  }, "observe-NOW");
  s.auditBatch("observe-start", { run_id: runId });
  const prov = { source: "observer", run_id: runId };
  const snap = (pool: string, t: string, tier: string, positions: number) => s.insertObservation({
    ...prov, kind: "pool-snapshot", pool, slot: 1000, observed_at: t, available_at: t, payload: { pool, t },
    summary: { positions, bins: 9, activeId: 5, quality: { tier, flags: [], reasons: [] } }, quality_tier: tier,
  }).id;
  reg(s, "eq.quorum", "wallets", ["snapshot", "coingecko"], [{ eps: 0.05, usd: 2000 }]);
  reg(s, "eq.depth0", "sold units", ["snapshot"], [{ eps: 0.05 }]);
  reg(s, "lp.owners", "wallets", ["snapshot"], [{}]);
  reg(s, "anat.summary", "structure", ["snapshot"], [{}]);
  const feat = (pool: string, obs: number, t: string, name: string, params: string, value: unknown, extra: Record<string, unknown> = {}) =>
    s.insertFeature({ ...prov, name, version: 1, params_key: params, pool, observation_id: obs, value, inputs_at: t, available_at: t, ...extra }, NOW);

  // pool A: an older read (11:45) and the latest (12:15); only the latest read's values may show
  const t0 = at("2026-12-05T11:45:10Z"), t1 = at("2026-12-05T12:15:10Z");
  oldObsA = snap(A, t0, "research-valid", 10);
  feat(A, oldObsA, t0, "lp.owners", "", 7);
  const a1 = snap(A, t1, "research-valid", 12);
  feat(A, a1, t1, "lp.owners", "", 9);
  feat(A, a1, t1, "eq.depth0", "eps=0.05", 1234.5678);
  feat(A, a1, t1, "eq.quorum", "eps=0.05;usd=2000", 3, { expires_at: cgExpiry(t1) });
  feat(A, a1, t1, "anat.summary", "", { levels: Array.from({ length: 80 }, (_, k) => ({ k, failing: String(k * 1000) })) });
  // pool B: a sensitivity-only read with no finite quorum (null)
  const b1 = snap(B, at("2026-12-05T12:15:20Z"), "sensitivity-only", 4);
  feat(B, b1, at("2026-12-05T12:15:20Z"), "eq.quorum", "eps=0.05;usd=2000", null, { expires_at: cgExpiry(t1) });
  // pool C: read at 09:15 only, then a read error at 12:15 → stale
  snap(C, at("2026-12-05T09:15:30Z"), "research-valid", 2);
  s.insertObservation({ ...prov, kind: "pool-read-error", pool: C, observed_at: at("2026-12-05T12:15:30Z"), available_at: at("2026-12-05T12:15:30Z"), payload: { error: "429" }, summary: { error: "HTTP 429 after 4 retries" } });
  // CoinGecko record for A (pair name), inside its 24 h retention
  const cgAt = at("2026-12-05T12:15:00Z");
  s.insertObservation({ ...prov, kind: "cg-pool", pool: A, observed_at: cgAt, available_at: cgAt, payload: { baseSymbol: "KLED", quoteSymbol: "SOL" }, retention: { kind: "coingecko", fetchedAt: cgAt, expiresAt: cgExpiry(cgAt) } }, NOW);
  s.purge({ now: Date.parse("2026-12-05T12:15:00Z"), run_id: runId });
  s.auditBatch("observe-cycle", { run_id: runId, summary: { cycle: 2, slot: "2026-12-05T12:15:00.000Z", pools: 3, read: 2, missedSlots: 0, rpc429: { count: 5, longestStreak: 2 } } });
  for (const [c, n] of [["gpa", 12], ["rpc-other", 40], ["coingecko", 3], ["scheduled-pool-slots", 6], ["pool-reads", 5], ["rpc-429", 5], ["delta-checks-ok", 3]] as const) s.ledgerAdd(DAY, c, n);
  s.ledgerMax(DAY, "rpc-429-longest-streak", 2);
  s.close();
  } finally { vi.useRealTimers(); }
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const opts = () => ({ dbFile: file, killFile: path.join(dir, "KILL"), verifyFile: path.join(dir, "verify.json"), now: NOW });
const ro = <T>(fn: (db: ReturnType<typeof openReadOnly>) => T) => withStore(file, fn);

describe("state", () => {
  test("research tables are empty and each names the roadmap phase that fills it", () => {
    const s = ro((db) => getState(db, opts()));
    expect(s.mode).toBe("PAPER ONLY");
    for (const t of RESEARCH_TABLES) expect(s.counts[t]).toBe(0);
    expect(Object.keys(s.empty).sort()).toEqual([...RESEARCH_TABLES].sort());
    expect(s.empty.hypotheses.phase).toBe(5);
    expect(s.empty.paper_trades.phase).toBe(4);
    expect(s.empty.rejections.phase).toBe(4);
    expect(s.empty.model_versions.phase).toBe(6);
    expect(s.empty.promotions.phase).toBe(7);
    expect(s.champion).toBeNull();
  });
  test("current run, cycle from the audit batch, next aligned slot, last read", () => {
    const s = ro((db) => getState(db, opts()));
    expect(s.run?.id).toBe("observe-NOW");
    expect(s.run?.status).toBe("running");
    expect(s.runs.map((r) => r.id).sort()).toEqual(["observe-NOW", "observe-OLD"]);
    expect(s.cycle).toMatchObject({ n: 2, read: 2, pools: 3, slot: "2026-12-05T12:15:00.000Z" });
    expect(s.cyclesTotal).toBe(1);
    expect(s.next).toBe("2026-12-05T12:45:00.000Z"); // 30 min cadence, offset 15 min
    expect(s.lastRead).toBe("2026-12-05T12:15:20.000Z");
    expect(s.store.schemaVersion).toBeGreaterThanOrEqual(3);
  });
  test("the old run keeps why it stopped", () => {
    const runs = ro(getRuns);
    const old = runs.find((r) => r.id === "observe-OLD")!;
    expect(old.status).toBe("killed");
    expect(old.summary?.reason).toBe("kill switch");
  });
  test("nextSlot: none after the run's end time or when not running", () => {
    const run = { status: "running", cadenceSec: 1800, offsetSec: 900, align: true, until: "2026-12-05T12:30:00Z" };
    expect(nextSlot(run, NOW)).toBeNull();
    expect(nextSlot({ ...run, status: "killed", until: null }, NOW)).toBeNull();
    expect(nextSlot({ ...run, until: null }, Date.parse("2026-12-05T12:44:59Z"))).toBe("2026-12-05T12:45:00.000Z");
  });
});

describe("a run whose process died (reboot): never closed, so the row still says running", () => {
  test("stalled after two cadences and 5 min without a cycle; missed slots count against capture; no next slot", () => {
    const lastAt = ro((db) => getState(db, opts())).cycle!.at;
    const later = Date.parse(lastAt) + 11 * 3_600_000;
    const s = ro((db) => getState(db, { ...opts(), now: later }));
    const missed = slotsBetween({ align: true, cadenceSec: 1800, offsetSec: 900, until: "2026-12-12T00:30:00.000Z" }, Date.parse(lastAt), later)!;
    expect(missed).toBeGreaterThanOrEqual(21);
    expect(s.run?.status).toBe("stalled");
    expect(s.run?.stalled).toMatchObject({ lastActivity: lastAt, missedSlots: missed });
    expect(s.next).toBeNull();
    expect(s.health.thisRun).toMatchObject({ scheduled: 3 + 3 * missed, captured: 2 });
    expect(s.health.thisRun!.captureRate).toBeLessThan(0.95);
    expect(s.ebb.mood).toBe("warn");
    expect(s.ebb.reason).toMatch(/stalled/);
    // the runs list agrees with the health view
    expect(s.runs.find((r) => r.id === "observe-NOW")?.status).toBe("stalled");
    expect(s.runs.find((r) => r.id === "observe-OLD")?.status).toBe("killed");
    // inside two cadences and 5 min it is still running
    expect(ro((db) => getState(db, { ...opts(), now: Date.parse(lastAt) + 60 * 60_000 })).run?.status).toBe("running");
  });
  test("slotsBetween counts aligned slots in (from, to], never past --until", () => {
    const run = { align: true, cadenceSec: 1800, offsetSec: 900, until: "2026-12-05T14:00:00Z" };
    expect(slotsBetween(run, Date.parse("2026-12-05T12:15:20Z"), Date.parse("2026-12-05T12:45:00Z"))).toBe(1);
    expect(slotsBetween(run, Date.parse("2026-12-05T12:15:20Z"), Date.parse("2026-12-05T23:00:00Z"))).toBe(3); // 12:45, 13:15, 13:45
    expect(slotsBetween({ ...run, align: false }, 0, 1)).toBeNull();
  });
});

describe("health", () => {
  test("budget against the run's daily caps, capture rate, 429s", () => {
    const h = ro((db) => getHealth(db, opts()));
    expect(h.budget).toEqual([
      { counter: "gpa", label: "getProgramAccounts", n: 12, cap: 100 },
      { counter: "rpc-other", label: "other RPC requests", n: 40, cap: 1000 },
      { counter: "coingecko", label: "CoinGecko calls", n: 3, cap: 50 },
    ]);
    expect(h.rpc).toMatchObject({ day: DAY, poolReads: 5, scheduledSlots: 6, rpc429: 5, longest429Streak: 2, deltaChecksOk: 3, readErrors24h: 1 });
    expect(h.rpc.captureRate).toBeCloseTo(5 / 6);
  });
  test("stale pools, quality tiers, audit linkage, retention", () => {
    const h = ro((db) => getHealth(db, opts()));
    expect(h.stalePools).toEqual([C]);
    expect(h.pools.find((p) => p.pool === B)).toMatchObject({ tier: "sensitivity-only", stale: false });
    expect(h.tiers).toMatchObject({ "research-valid": 3, "sensitivity-only": 1 });
    expect(h.audit.ok).toBe(true);
    expect(h.audit.links).toBeGreaterThan(4);
    expect(h.audit.head).toMatch(/^[0-9a-f]{64}$/);
    expect(h.retention.overduePayloads).toBe(0);
    expect(h.retention.lastPurge?.scope).toBe("expired");
    // 24 h 10 min later the payload (12:15:00) and the two values (12:15:10) have expired, but the observer purges at
    // the start of each cycle, so up to one cadence past expiry they are awaiting the next purge, not overdue
    const soon = ro((db) => getHealth(db, { ...opts(), now: NOW + 86_400_000 }));
    expect(soon.retention).toMatchObject({ overduePayloads: 0, overdueFeatures: 0, awaitingPurge: { payloads: 1, features: 2 }, purgeGraceSec: 2100 });
    // once a cycle should have purged them (one cadence and 5 min past expiry) they are overdue
    const late = ro((db) => getHealth(db, { ...opts(), now: NOW + 86_400_000 + 30 * 60_000 }));
    expect(late.retention).toMatchObject({ overduePayloads: 1, overdueFeatures: 2, awaitingPurge: { payloads: 0, features: 0 } });
  });
  test("kill switch: only the presence of the file", () => {
    expect(ro((db) => getHealth(db, opts())).kill.present).toBe(false);
    fs.writeFileSync(path.join(dir, "KILL"), "");
    try { expect(ro((db) => getHealth(db, opts())).kill.present).toBe(true); } finally { fs.rmSync(path.join(dir, "KILL")); }
    expect(defaultKillFile(file)).toBe(path.join(dir, "KILL"));
  });
});

describe("integrity labels: what was checked, by what, when", () => {
  const vf = path.join(dir, "verify.json");
  const head = () => ro((db) => db.prepare("SELECT id, hash FROM audit_log ORDER BY id DESC LIMIT 1").get() as any);
  const write = (rec: unknown) => fs.writeFileSync(vf, JSON.stringify(rec));
  const record = (over: Record<string, unknown> = {}) => ({ format: VERIFY_FORMAT, verifiedAt: "2026-12-05T12:20:00.000Z", sourceHead: { id: Number(head().id), hash: head().hash }, result: { ok: true, problemCount: 0, uncovered: {} }, ...over });
  afterAll(() => fs.rmSync(vf, { force: true }));

  test("without a verify-audit record the GUI says linkage checked, content not verified", () => {
    fs.rmSync(vf, { force: true });
    const a = ro((db) => getHealth(db, opts())).audit;
    expect(a.level).toBe("linkage");
    expect(a.labels!.linkage).toBe(`linkage checked (${a.linked} links)`);
    expect(a.labels!.contentState).toBe("none");
    expect(a.labels!.content).toBe("content not verified: no verify-audit record");
    expect(JSON.stringify(a.labels)).not.toMatch(/✓|verified at/);
  });
  test("a passing record for this chain's head: content verified at <time>, by verify-audit", () => {
    write(record());
    const a = ro((db) => getHealth(db, opts())).audit;
    expect(a.content).toMatchObject({ recorded: true, matches: true, ok: true, linksSince: 0 });
    expect(a.labels!.content).toBe("content verified at 2026-12-05 12:20 UTC, by verify-audit");
    expect(a.labels!.contentState).toBe("verified");
  });
  test("links after the recorded one are linkage-checked only; a record for another chain or a failed one is not 'verified'", () => {
    write(record({ sourceHead: { id: Number(head().id) - 2, hash: (ro((db) => db.prepare("SELECT hash FROM audit_log WHERE id = ?").get(Number(head().id) - 2)) as any).hash } }));
    const a = ro((db) => getHealth(db, opts())).audit;
    expect(a.content!.linksSince).toBe(2);
    expect(a.labels!.since).toMatch(/2 newer links linkage-checked only/);
    write(record({ sourceHead: { id: Number(head().id), hash: "f".repeat(64) } }));
    expect(ro((db) => getHealth(db, opts())).audit.labels).toMatchObject({ contentState: "mismatch" });
    write(record({ result: { ok: false, problemCount: 3 } }));
    const f = ro((db) => getHealth(db, opts())).audit.labels!;
    expect(f).toMatchObject({ contentState: "failed" });
    expect(f.content).toMatch(/verify-audit FAILED at 2026-12-05 12:20 UTC: 3 problems/);
    fs.rmSync(vf);
  });
  test("the default record lives in this checkout's agent/data/verify-audit, never next to the store", () => {
    const d = defaultVerifyFile("C:/elsewhere/agent/data/undertow-soak.sqlite");
    expect(d).toBe(path.resolve(__dirname, "..", "data", "verify-audit", "undertow-soak.sqlite.json"));
  });
});

describe("this run, apart from the day", () => {
  test("capture and 429s of the current run come from its own cycles, not the day ledger", () => {
    const h = ro((db) => getHealth(db, opts()));
    expect(h.thisRun).toMatchObject({ runId: "observe-NOW", cycles: 1, scheduled: 3, captured: 2, skipped: 0, rpc429: { count: 5, longestStreak: 2 } });
    expect(h.thisRun!.captureRate).toBeCloseTo(2 / 3);
    expect(h.rpc.longest429Streak).toBe(2); // the day, all runs
  });
});

describe("whose run, whose gap, whose pools", () => {
  // a store where an older observer run watched pool X, the current one restarted after a gap and watches A and B,
  // and a runner replay ran afterwards
  const f = path.join(dir, "runs.sqlite");
  const T = Date.parse("2026-12-05T12:25:00Z");
  const X = "PoolXxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);
    try {
    const s = new Store(f, { commit: "fixturecommit0001" });
    const started = (id: string, t: string) => s.db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(t, id);
    const old = s.beginRun("observe", { align: true, cadenceSec: 1800, offsetSec: 900, pools: [X] }, "observe-OLD");
    started(old, "2026-12-05T08:00:00.000Z");
    s.insertObservation({ source: "observer", run_id: old, kind: "pool-snapshot", pool: X, observed_at: at("2026-12-05T08:15:05Z"), available_at: at("2026-12-05T08:15:05Z"), payload: { x: 1 }, quality_tier: "research-valid", summary: { quality: { tier: "research-valid" } } });
    s.endRun(old, "ok", { reason: "end time reached", cycles: 1 });
    const cur = s.beginRun("observe", { align: true, cadenceSec: 1800, offsetSec: 900, until: "2026-12-12T00:30:00.000Z", pools: [A, B] }, "observe-CUR");
    started(cur, "2026-12-05T11:40:00.000Z");
    for (const [slot, missed] of [["2026-12-05T11:45:00.000Z", 6], ["2026-12-05T12:15:00.000Z", 0]] as const) {
      for (const p of [A, B]) s.insertObservation({ source: "observer", run_id: cur, kind: "pool-snapshot", pool: p, observed_at: at(slot.replace(":00.000Z", ":05.000Z")), available_at: at(slot.replace(":00.000Z", ":05.000Z")), payload: { p, slot }, quality_tier: "research-valid", summary: { quality: { tier: "research-valid" } } });
      s.auditBatch("observe-cycle", { run_id: cur, summary: { cycle: missed ? 1 : 2, slot, pools: 2, read: 2, missedSlots: missed, rpc429: { count: 0, longestStreak: 0 } } });
    }
    // the day ledger: 4 reads due by the cycles plus the 12 of the 6 slots the restart found missed; 4 read
    for (const [c, n] of [["scheduled-pool-slots", 4], ["missed-pool-slots", 12], ["pool-reads", 4]] as const) s.ledgerAdd(DAY, c, n);
    const runner = s.beginRun("runner", { experiment: "exp-1" }, "runner-REPLAY");
    started(runner, "2026-12-05T12:20:00.000Z"); // still running: a replay in progress
    s.close();
    } finally { vi.useRealTimers(); }
  });
  const st = () => withStore(f, (db) => getState(db, { dbFile: f, killFile: path.join(dir, "KILL"), verifyFile: path.join(dir, "verify.json"), now: T }));

  test("a runner replay in the same store is not the observer run", () => {
    const s = st();
    expect(s.run?.id).toBe("observe-CUR");
    expect(s.run?.status).toBe("running");
    expect(s.health.thisRun?.runId).toBe("observe-CUR");
    expect(s.next).toBe("2026-12-05T12:45:00.000Z");
  });
  test("this run is not charged the slots missed before it started; the day and the campaign are", () => {
    const T2 = st().health;
    expect(T2.thisRun).toMatchObject({ cycles: 2, scheduled: 4, captured: 4, gapBeforeRun: 6, since: "2026-12-05T11:45:00.000Z" });
    expect(T2.thisRun!.captureRate).toBe(1);
    // the day: (reads + skipped-by-budget) / (scheduled + missed), as agent/observe/acceptance.ts judges capture
    expect(T2.rpc).toMatchObject({ scheduledSlots: 4, missedReads: 12, skippedReads: 0, dueReads: 16, poolReads: 4 });
    expect(T2.rpc.captureRate).toBeCloseTo(4 / 16);
  });
  test("the watchlist is the current run's: a pool only an earlier run watched is not stale forever", () => {
    const s = st();
    expect(s.health.pools.map((p) => p.pool)).toEqual([A, B]);
    expect(s.health.stalePools).toEqual([]);
    expect(withStore(f, (db) => getPools(db, { now: T })).pools.map((p) => p.pool)).toEqual([A, B]);
  });
  test("an empty table under a built phase says what is built and what would fill it", () => {
    const s = st();
    expect(s.built.paper_trades).toMatch(/Phase 4 is built \(agent\/runner\)/);
    expect(s.built.evaluations).toMatch(/own file/);
  });
});

describe("Ebb's mood is a research state", () => {
  const healthy = (): Health => ({ ...ro((db) => getHealth(db, opts())), stalePools: [], run: { status: "running" } as any, thisRun: { rpc429: { count: 0, longestStreak: 0 }, captureRate: 1 } as any });
  test("the fixture store warns about its data (a stale pool), and says which", () => {
    const s = ro((db) => getState(db, opts()));
    expect(s.ebb.mood).toBe("warn");
    expect(s.ebb.meaning).toBe(MOODS.warn);
    expect(s.ebb.evidence.join(" ")).toMatch(/no fresh read/);
  });
  test("idle → think → party → fail from hypotheses and experiments; simulated profit never moves it", () => {
    const f = path.join(dir, "mood.sqlite");
    const s = new Store(f, { commit: "fixturecommit0001" });
    const mood = () => withStore(f, (db) => researchMood(db, healthy(), Date.now()).mood);
    try {
      expect(mood()).toBe("idle");
      const prov = { source: "test" };
      s.insert("hypotheses", { id: "H-1", version: 1, statement: "s", falsification: "f", status: "draft", author: "human", created_at: new Date().toISOString() }, prov);
      expect(mood()).toBe("idle");
      s.update("hypotheses", { id: "H-1", version: 1 }, { status: "active" }, "test");
      expect(mood()).toBe("think");
      // simulated profit: a paper trade with a large P&L, written with foreign keys off (no branches needed)
      s.db.exec("PRAGMA foreign_keys = OFF");
      const cols = s.db.prepare("PRAGMA table_info(paper_trades)").all() as any[];
      const row: Record<string, unknown> = {};
      for (const c of cols) if (c.notnull && c.dflt_value == null && !c.pk) row[c.name] = /_at$/.test(c.name) ? new Date().toISOString() : c.type === "TEXT" ? (c.name === "side" ? "sell" : c.name === "status" ? "closed" : "x") : 1;
      row.pnl_quote = 1e9; row.pnl_usd = 1e9;
      const keys = Object.keys(row).filter((k) => cols.some((c) => c.name === k));
      s.db.prepare(`INSERT INTO paper_trades (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...(keys.map((k) => row[k]) as any[]));
      expect(mood()).toBe("think");
      s.update("hypotheses", { id: "H-1", version: 1 }, { status: "refuted" }, "test: falsifier met");
      expect(mood()).toBe("party");
      s.insert("experiments", { id: "E-1", design_json: "{}", design_hash: "h", status: "registered", registered_at: new Date().toISOString() }, prov);
      expect(mood()).toBe("party");
      s.update("experiments", { id: "E-1" }, { status: "abandoned" }, "test: rejected");
      expect(mood()).toBe("fail");
    } finally { s.close(); }
    expect(researchMood.toString()).not.toMatch(/paper_trades|pnl|evaluations/);
  });
});

describe("pools and features", () => {
  test("latest read per watchlist pool, its tier, and only the values computed on that read", () => {
    const p = ro((db) => getPools(db, { now: NOW }));
    expect(p.pools.map((x) => x.pool)).toEqual([A, B, C]);
    const a = p.pools[0];
    expect(a.pair).toBe("KLED/SOL");
    expect(a.snapshot).toMatchObject({ tier: "research-valid", positions: 12 });
    expect(a.snapshot!.id).not.toBe(oldObsA);
    expect(a.key).toMatchObject({ q: 3, r0: 1234.5678, owners: 9 });
    expect(a.features.find((f) => f.name === "lp.owners")?.value).toBe(9); // not the older read's 7
    const q = a.features.find((f) => f.name === "eq.quorum")!;
    expect(q).toMatchObject({ coingecko: true, unit: "wallets", flags: null, researchValid: null });
    expect(a.features.find((f) => f.name === "eq.depth0")?.coingecko).toBe(false);
  });
  test("large structures are cut to a preview; null quorum stays null; never-fresh pools are stale", () => {
    const p = ro((db) => getPools(db, { now: NOW }));
    const s = p.pools[0].features.find((f) => f.name === "anat.summary")!;
    expect(s.truncated).toBe(true);
    expect(String(s.value).length).toBe(PREVIEW_CHARS + 1);
    const b = p.pools[1];
    expect(b.key.q).toBeNull();
    expect(b.snapshot?.tier).toBe("sensitivity-only");
    expect(b.pair).toBeNull();
    expect(p.pools[2]).toMatchObject({ stale: true, features: [] });
    expect(p.notBuilt.anomalies.phase).toBe(5);
  });
});

describe("logs", () => {
  test("audit links and read errors, newest first, with what each batch wrote", () => {
    const { lines } = ro((db) => getLogs(db, { limit: 50 }));
    const tags = lines.map((l) => l.tag);
    expect(tags).toContain("RUN");
    expect(tags).toContain("PURGE");
    expect(tags).toContain("ERROR");
    const cyc = lines.find((l) => l.tag === "CYCLE")!;
    expect(cyc.text).toMatch(/^cycle 2 slot 12:15: 2\/3 pools read/);
    expect(cyc.text).toMatch(/observations \+\d+/);
    expect(lines.find((l) => l.tag === "RUN" && l.text.startsWith("killed"))?.text).toMatch(/kill switch/);
    for (let i = 1; i < lines.length; i++) expect(lines[i - 1].at >= lines[i].at).toBe(true);
    expect(ro((db) => getLogs(db, { limit: 2 })).lines).toHaveLength(2);
  });
});

describe("read-only", () => {
  test("the API never changes the store file and refuses writes", () => {
    const before = sha(file);
    for (const p of ["/api/state", "/api/health", "/api/runs", "/api/logs?limit=5", "/api/pools", "/api/registry", "/api/hypotheses", "/api/anomalies?limit=5"]) expect(handleApi("GET", p, opts()).status).toBe(200);
    expect(sha(file)).toBe(before);
    const db = openReadOnly(file);
    try { expect(() => db.exec("DELETE FROM budget_ledger")).toThrow(); } finally { db.close(); }
    expect(ro(tableCounts).budget_ledger).toBe(8);
  });
  test("reads while a writer holds an open write transaction (WAL: readers never wait)", () => {
    const w = new Store(file, { commit: "fixturecommit0001" });
    try {
      w.db.exec("BEGIN IMMEDIATE");
      w.ledgerAdd(DAY, "gpa", 1);
      const t = Date.now();
      expect(handleApi("GET", "/api/state", opts()).body.health.budget[0].n).toBe(12); // uncommitted write is not seen
      expect(Date.now() - t).toBeLessThan(1500);
      w.db.exec("ROLLBACK");
    } finally { w.close(); }
  });
  test("GET only, unknown paths 404, a missing store is 503", () => {
    expect(handleApi("POST", "/api/state", opts()).status).toBe(405);
    expect(handleApi("GET", "/api/nope", opts()).status).toBe(404);
    const r = handleApi("GET", "/api/state", { dbFile: path.join(dir, "missing.sqlite") });
    expect(r.status).toBe(503);
    expect(fs.existsSync(path.join(dir, "missing.sqlite"))).toBe(false);
  });
});

describe("hypotheses and anomalies (Phase 5)", () => {
  const MIN = 60_000;
  const T0 = Date.parse("2026-12-05T00:15:00Z");
  const iso = (ms: number) => new Date(ms).toISOString();

  test("a store at migration 6 with nothing in it: available, empty, prereg check vacuous", () => {
    const h = ro(getHypotheses);
    expect(h).toMatchObject({ available: true, drafts: [], families: [], prereg: { registered: 0, ok: true, gaps: [] } });
    expect(h.lifecycle).toMatchObject({ proposed: 0, registered: 0, testing: 0, rejectedByChecker: 0 });
    expect(h.notBuilt.llm).toMatch(/off/);
    expect(ro((db) => getAnomalies(db))).toMatchObject({ available: true, total: 0, rows: [] });
  });

  test("a store before migration 6 says so instead of guessing", () => {
    const f = path.join(dir, "v5.sqlite");
    new Store(f, { commit: "fixturecommit0001", migrations: MIGRATIONS.filter((m) => m.version <= 5) }).close();
    const h = withStore(f, getHypotheses), a = withStore(f, (db) => getAnomalies(db));
    expect(h).toMatchObject({ available: false, schemaVersion: 5, drafts: [], lifecycle: null, prereg: null });
    expect(a).toMatchObject({ available: false, schemaVersion: 5, rows: [] });
    expect(withStore(f, (db) => getState(db, { ...opts(), dbFile: f })).counts.anomalies).toBeNull();
  });

  test("real rows: detector hits with the drafts that cite them, drafts with verdicts and statuses, registrations with their prereg hash, trial counts", async () => {
    const f = path.join(dir, "research.sqlite");
    const s = new Store(f, { commit: "fixturecommit0001" });
    const defs = await loadFeatures();
    registerAll(s, defs, { source: "test" });
    const prov = { source: "test" };
    for (let i = 0; i < 8; i++) {
      const t = T0 + i * 30 * MIN;
      const obs = s.insertObservation({ ...prov, kind: "pool-snapshot", pool: A, slot: 2000 + i, observed_at: iso(t), available_at: iso(t), payload: { i }, quality_tier: "research-valid" }).id;
      for (const [name, params, v] of [["eq.worst1", "eps=0.05", i < 6 ? 100 : 50], ["lp.exited_owners", "", 0], ["eq.depth0", "eps=0.05", 1000]] as const)
        s.insertFeature({ ...prov, name, version: 1, params_key: params, pool: A, observation_id: obs, value: v, inputs_at: iso(t), available_at: iso(t + 5_000) });
    }
    const cat = catalogFromStore(s.db);
    const d = draftFromCandidates(s, scan(s, { catalog: cat }).candidates, cat, prov);
    expect(d.map((x) => x.template)).toEqual(["depth-damage-persists@1"]);
    const bad = { ...templateById("depth-momentum@1")!.make("human"), falsifier: "" };
    proposeDraft(s, bad, checkDraft(bad, { catalog: cat }), prov);
    const good = templateById("crunch-clustering@1")!.make("research-note");
    const gid = proposeDraft(s, good, checkDraft(good, { catalog: cat }), prov).id;
    const reg = registerHypothesis(s, gid, cat, {}, prov);
    s.auditBatch("test");
    s.close();

    const before = sha(f);
    const a = withStore(f, (db) => getAnomalies(db));
    expect(a.total).toBe(1);
    expect(a.rows[0]).toMatchObject({ detector: "depth-crunch@1", pool: A, tier: "unusual", direction: "down", template: "depth-damage-persists@1", drafts: [d[0].proposal!.id] });
    expect(a.rows[0].score).toBeCloseTo(0.5, 12);
    expect(a.byDetector).toEqual([{ detector: "depth-crunch@1", n: 1, pools: 1, last: a.rows[0].asOf }]);
    const h = withStore(f, getHypotheses);
    expect(h.drafts).toHaveLength(3);
    expect(h.lifecycle).toMatchObject({ proposed: 1, rejected: 1, registered: 1, rejectedByChecker: 1, rejectedByTest: 0 });
    const r = h.drafts.find((x) => x.hypothesis === reg.id)!;
    expect(r).toMatchObject({ status: "registered", verdict: "pass", trialNo: 1, preregHash: reg.preregHash, preregHashOk: true, family: "F2.signals" });
    expect(h.drafts.find((x) => x.verdict === "fail")!.issues.map((i) => i.code)).toEqual(["no-falsifier"]);
    expect(h.families).toEqual([expect.objectContaining({ family: "F2.signals", trials: 1, registered: 1 })]);
    expect(h.prereg).toMatchObject({ registered: 1, ok: true, gaps: [], hashMismatch: [] });
    expect(sha(f)).toBe(before);

    // Ebb: a registered hypothesis is under evaluation (think); a supported one met a pre-registered criterion (party)
    const healthyNow = () => withStore(f, (db) => researchMood(db, { ...withStore(file, (db2) => getHealth(db2, opts())), stalePools: [], run: { status: "running" } as any, thisRun: null, audit: { ok: true } as any, retention: { overduePayloads: 0, overdueFeatures: 0 } as any, kill: { present: false } as any, rpc: { deltaChecksFailed: 0 } as any }, Date.now()).mood);
    expect(healthyNow()).toBe("think");
    const w = new Store(f, { commit: "fixturecommit0001" });
    startTesting(w, prov, reg.outcomeFrom);
    concludeHypothesis(w, reg.id, "supported", "test", { evaluations: ["e-1"] }, prov);
    w.close();
    expect(healthyNow()).toBe("party");
  });
});
