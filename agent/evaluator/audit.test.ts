/**
 * Regression tests from the evaluator statistics audit (2026-12-05): t quantiles past ±1,000, branch-set consistency
 * on status, the as-of cutoff on ledger reads, the migration-5 `arm` column, crash-safe holdout reads, time formats
 * in seals and windows, empty confidence sequences, the holdout's sensitivity interval, and control-vs-control on
 * fill status. Run: npx vitest run -c agent/vitest.config.ts agent/evaluator
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CONTROL_RULE } from "./control.js";
import { DEFAULT_CONFIG, evaluatePolicy, evaluateWindow, type EvalConfig, type Window } from "./evaluate.js";
import { openLedgerReadOnly, readLedger } from "./read-ledger.js";
import { HoldoutAlreadyRead, RecordStore } from "./record-store.js";
import { Rng, tCdf, tQuantile } from "./stats.js";
import { DEFAULT_SYN, ledgerTasks, synAsOf, SYN_STRATEGIES, type LedgerSynOptions } from "./synthetic.js";
import { strategyPolicy, tokenGroups, type Task } from "./tasks.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "undertow-eval-audit-"));
const ALL: Window = { kind: "development", id: "all", start: "2000-01-01", end: "2100-01-01" };
const SMALL: Partial<LedgerSynOptions> = { pools: 10, sharedTokens: [[0, 1]], obsPerDay: 12, sizes: 1, days: 30 };
const cfgFor = (o: Partial<LedgerSynOptions>, extra: Partial<EvalConfig> = {}): EvalConfig =>
  ({ ...DEFAULT_CONFIG, experimentId: DEFAULT_SYN.experimentId, asOf: synAsOf(o), bootstrapReps: 200, relabelReps: 100, ...extra });
const ctxFor = (tasks: Task[], familySize = 1) => ({ tasks, groups: tokenGroups(tasks), familySize, codeHash: "test" });
const dayIndex = (t: Task) => Math.round((Date.parse(t.decidedAt.slice(0, 10)) - Date.parse(DEFAULT_SYN.start.slice(0, 10))) / 86400_000);
/** set split-3's advantage on every task of day d to v(d) bps (the control's proceeds are 1,000) */
const withDayValues = (tasks: Task[], v: (d: number) => number): Task[] =>
  tasks.map((t) => (t.rules["split-3"]?.status === "filled" ? { ...t, rules: { ...t.rules, "split-3": { ...t.rules["split-3"], proceeds: 1000 * (1 + v(dayIndex(t)) / 1e4) } } } : t));

describe("Student t quantiles", () => {
  it("are not clipped at ±1,000 (small df, small alpha)", () => {
    // t_1(0.9999) = 1/tan(π · 0.0001) ≈ 3,183.0988
    expect(tQuantile(0.9999, 1)).toBeCloseTo(1 / Math.tan(Math.PI * 0.0001), 6);
    expect(tQuantile(0.0001, 1)).toBeCloseTo(-1 / Math.tan(Math.PI * 0.0001), 6);
    for (const [p, df] of [[0.99999, 1], [0.999999, 2], [0.975, 19], [0.99375, 6]] as const) expect(tCdf(tQuantile(p, df), df)).toBeCloseTo(p, 12);
  });
});

/** A ledger with the store's column names. `arm`: migration-5 shape (arm column; branch_kind NULL on new rows). */
function ledger(file: string, o: { arm: boolean; markedAt?: string; laterDecision?: string; secondSet?: { split3Status: string } ; mixed?: boolean }) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE ticks (id TEXT PRIMARY KEY, tick_at TEXT);
    CREATE TABLE decisions (id TEXT PRIMARY KEY, tick_id TEXT, experiment_id TEXT, strategy TEXT, candidate_key TEXT, pool TEXT, decided_at TEXT,
      observation_id INTEGER, action TEXT, policy_rule TEXT, logged_rule TEXT, randomized INTEGER, propensity REAL, inputs_json TEXT, input_hash TEXT);
    CREATE TABLE rejections (id INTEGER PRIMARY KEY, decision_id TEXT, gate TEXT, failing_json TEXT, marked INTEGER);
    CREATE TABLE decision_outcomes (decision_id TEXT PRIMARY KEY, status TEXT, would_have INTEGER, marked_at TEXT, reason TEXT, following_obs_json TEXT, opportunity_id TEXT);
    CREATE TABLE branches (id TEXT PRIMARY KEY, opportunity_id TEXT, dependence_group TEXT, kind TEXT, is_control INTEGER, params_json TEXT, branch_kind TEXT, variant TEXT
      ${o.arm ? ", arm TEXT" : ""});
    CREATE TABLE paper_trades (id TEXT PRIMARY KEY, branch_id TEXT, pool TEXT, sold_mint TEXT, sim_json TEXT);
  `);
  const t = "2026-12-05T00:50:00.000Z";
  db.prepare("INSERT INTO ticks VALUES ('tk', ?)").run(t);
  db.prepare("INSERT INTO ticks VALUES ('tk2', ?)").run("2026-12-05T03:20:00.000Z");
  const dec = db.prepare("INSERT INTO decisions VALUES (?, ?, 'exp', ?, ?, 'P', ?, ?, 'taken', ?, ?, 0, 0.9, '{}', 'h')");
  dec.run("d1", "tk", "split-3@1", "P|r1pct", t, 7, "split-3", "split-3");
  dec.run("d1b", "tk", "wait-1@1", "P|r1pct", t, 7, "split-3", "split-3");
  if (o.laterDecision) dec.run("d9", "tk2", "split-3@1", "P|r1pct", o.laterDecision, 9, "split-3", "split-3");
  const outc = db.prepare("INSERT INTO decision_outcomes VALUES (?, 'filled', 0, ?, NULL, '[8,9,10]', ?)");
  outc.run("d1", o.markedAt ?? t, "opp1");
  if (o.secondSet) outc.run("d1b", o.markedAt ?? t, "opp2");
  const kindCols = (kind: string, legacy: boolean) => (o.arm && !legacy ? [null, kind] : o.arm ? [kind === "sell-now-control" ? "no-trade-control" : kind, null] : [kind === "sell-now-control" ? "no-trade-control" : kind]);
  const br = db.prepare(`INSERT INTO branches VALUES (?, ?, 'obs:7', 'immediate', ?, ?, ?, ?${o.arm ? ", ?" : ""})`);
  const out = (status: string, received: number | null) => ({ outcome: { status, receivedUi: received, networkQuoteUi: null } });
  const set = (opp: string, split3Status: string, legacy: boolean) => {
    const [bk, arm] = kindCols("taken", legacy); br.run(...([`${opp}-taken`, opp, 0, JSON.stringify({ ...out(split3Status, split3Status === "filled" ? 1010 : null), exitRule: "split-3" }), bk, "", ...(o.arm ? [arm] : [])] as any[]));
    const [ck, carm] = kindCols("sell-now-control", legacy); br.run(...([`${opp}-ctl`, opp, 1, JSON.stringify({ ...out("filled", 1000), exitRule: CONTROL_RULE }), ck, "", ...(o.arm ? [carm] : [])] as any[]));
    const [ek, earm] = kindCols("cf-exit-rule", legacy); br.run(...([`${opp}-aao`, opp, 0, JSON.stringify({ ...out("filled", 1000), exitRule: CONTROL_RULE }), ek, CONTROL_RULE, ...(o.arm ? [earm] : [])] as any[]));
  };
  set("opp1", "filled", false);
  if (o.secondSet) set("opp2", o.secondSet.split3Status, !!o.mixed);
  db.close();
}

describe("reading the ledger", () => {
  it("migration-5 ledgers: the kind is read from `arm` (branch_kind NULL), and a mixed migration-4/5 task reads as one", () => {
    const file = path.join(tmp(), "m5.sqlite");
    ledger(file, { arm: true, secondSet: { split3Status: "filled" }, mixed: true });
    const db = openLedgerReadOnly(file);
    const read = readLedger(db, { experimentId: "exp" });
    db.close();
    expect(read.tasks).toHaveLength(1);
    const t = read.tasks[0];
    expect(t.control?.proceeds).toBe(1000);
    expect(t.rules["split-3"].proceeds).toBe(1010);
    expect(t.rules[CONTROL_RULE].proceeds).toBe(1000);
    expect(t.controlRuleFromControl).toBeUndefined();
    // the legacy set (branch_kind no-trade-control) agrees with the arm set: consistent
    expect(t.inconsistentSets).toBe(0);
  });
  it("two branch sets of one task that disagree on a fill status are inconsistent (and the window invalid)", () => {
    const file = path.join(tmp(), "incons.sqlite");
    ledger(file, { arm: true, secondSet: { split3Status: "failed" } });
    const db = openLedgerReadOnly(file);
    const read = readLedger(db, { experimentId: "exp" });
    db.close();
    expect(read.tasks[0].inconsistentSets).toBe(1);
    const recs = evaluateWindow(read.tasks, read.strategies, { kind: "development", id: "d", start: "2026-12-05", end: "2026-12-06" },
      { ...DEFAULT_CONFIG, experimentId: "exp", asOf: "2026-12-07T00:00:00.000Z", minUnits: 1 }, "t");
    expect(recs.every((r) => r.verdict === "invalid")).toBe(true);
  });
  it("as-of cutoff: an outcome marked after it reads as pending, a decision after it is not read", () => {
    const file = path.join(tmp(), "asof.sqlite");
    ledger(file, { arm: false, markedAt: "2026-12-05T03:00:00.000Z", laterDecision: "2026-12-05T03:20:00.000Z" });
    const db = openLedgerReadOnly(file);
    const early = readLedger(db, { experimentId: "exp", asOf: "2026-12-05T02:00Z" });
    const late = readLedger(db, { experimentId: "exp" });
    db.close();
    expect(early.asOf).toBe("2026-12-05T02:00:00.000Z");
    expect(early.afterAsOf).toEqual({ decisions: 1, outcomes: 1 });
    expect(early.tasks).toHaveLength(1);
    expect(early.tasks[0].outcomeState).toBe("pending");
    expect(early.tasks[0].control).toBeNull();
    // default cutoff: the last tick; everything was written by then
    expect(late.asOf).toBe("2026-12-05T03:20:00.000Z");
    expect(late.afterAsOf).toEqual({ decisions: 0, outcomes: 0 });
    expect(late.tasks.find((t) => t.observationId === 7)!.outcomeState).toBe("complete");
  });
  it("the evaluation itself drops tasks decided after its as-of time", () => {
    const o = { ...SMALL, days: 25 };
    const tasks = ledgerTasks(new Rng("asof"), o);
    const cfg = cfgFor(o, { asOf: "2027-01-20T12:00:00.000Z" });
    const r = evaluatePolicy(strategyPolicy("split-3@1"), ALL, { ...cfg, unitKind: "observation" }, ctxFor(tasks));
    expect(r.units.afterAsOf).toBeGreaterThan(0);
    expect(r.unitSeries.every((u) => u.day <= "2027-01-20")).toBe(true);
  });
});

describe("holdouts", () => {
  it("the read is committed before the evaluation runs: visible to another connection, and kept when it throws", () => {
    const file = path.join(tmp(), "evals.sqlite");
    const store = new RecordStore(file, () => "2027-01-01T00:00:00.000Z");
    store.seal({ id: "h", experimentId: "e", start: "2027-02-01T00:00:00.000Z", end: "2027-02-08T00:00:00.000Z" }, "2027-01-02T00:00:00.000Z");
    let seenByOther: unknown = null;
    expect(() => store.readHoldoutOnce("h", "2027-02-09T00:00:00.000Z", "c", () => {
      const other = new DatabaseSync(file, { readOnly: true });
      seenByOther = other.prepare("SELECT holdout_id, status FROM holdout_reads").all();
      other.close();
      throw new Error("killed mid-evaluation");
    })).toThrow(/killed/);
    expect(seenByOther).toEqual([{ holdout_id: "h", status: "read" }]);
    expect(() => store.readHoldoutOnce("h", "2027-02-09T00:00:00.000Z", "c", () => 1)).toThrow(HoldoutAlreadyRead);
    store.close();
  });
  it("seal times are compared as instants and cannot be backdated by an as-of time", () => {
    const store = new RecordStore(path.join(tmp(), "evals.sqlite"), () => "2027-01-01T00:00:00.000Z");
    // 30 s after a start written without seconds: a string comparison let this through
    expect(() => store.seal({ id: "a", experimentId: "e", start: "2027-01-10T00:30Z", end: "2027-01-17T00:30Z" }, "2027-01-10T00:30:30.000Z")).toThrow(/cannot be sealed/);
    store.seal({ id: "b", experimentId: "e", start: "2027-01-10T00:30Z", end: "2027-01-17T00:30Z" }, "2027-01-02T00:00Z");
    expect(store.seals()[0]).toEqual({ id: "b", experimentId: "e", start: "2027-01-10T00:30:00.000Z", end: "2027-01-17T00:30:00.000Z" });
    store.close();
    // the store's clock is past the start: an as-of time in the past does not make the seal early
    const late = new RecordStore(path.join(tmp(), "evals.sqlite"), () => "2027-01-12T00:00:00.000Z");
    expect(() => late.seal({ id: "c", experimentId: "e", start: "2027-01-10T00:00:00.000Z", end: "2027-01-17T00:00:00.000Z" }, "2027-01-02T00:00:00.000Z")).toThrow(/cannot be sealed/);
    late.close();
  });
  it("windows compare instants: a holdout given without seconds excludes exactly its own days", () => {
    const o = { ...SMALL, days: 30 };
    const tasks = ledgerTasks(new Rng("hold-fmt"), o);
    const holdouts = [{ id: "h", experimentId: DEFAULT_SYN.experimentId, start: "2027-01-27T00:00Z", end: "2027-02-03T00:00Z" }];
    const dev = evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfgFor(o, { holdouts }), ctxFor(tasks));
    // a string comparison kept 2027-01-27T00:00:00.000Z ("…:00.000Z" < "…Z") in the development window
    expect(dev.unitSeries.map((u) => u.day)).not.toContain("2027-01-27");
    expect(dev.units.complete).toBe(23);
  });
  it("a holdout's missing-outcome sensitivity is judged by the t interval, like its verdict", () => {
    const o = { ...SMALL, days: 26, noiseSd: 1, poolSd: 0, groupDaySd: 0, missingRule: 0.01 };
    // day values 10 ± 20 bps (alternating): the t interval excludes 0, the CS (≈ 1.5× wider) does not
    const tasks = withDayValues(ledgerTasks(new Rng("hold-sens"), o), (d) => 10 + (d % 2 ? 20 : -20));
    const w: Window = { kind: "holdout", id: "h", start: "2000-01-01", end: "2100-01-01" };
    const r = evaluatePolicy(strategyPolicy("split-3@1"), w, cfgFor(o), ctxFor(tasks));
    expect(r.intervals.fixedN!.lo).toBeGreaterThan(0);
    expect(r.intervals.cs!.lo).toBeLessThan(0);
    expect(r.missing.sensitivityImputation!.fixedN!.lo).toBeGreaterThan(0);
    expect(r.missing.sensitivityImputation!.cs.lo).toBeLessThan(0);
    expect(r.verdict).toBe("evidence-of-advantage");
    // the development window over the same days: the CS, no verdict
    expect(evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfgFor(o), ctxFor(tasks)).verdict).toBe("insufficient-evidence");
  });
});

describe("verdict logic", () => {
  it("an empty confidence sequence (the mean moved) gives no verdict", () => {
    const o = { ...SMALL, days: 32, noiseSd: 2, poolSd: 0, groupDaySd: 0, missingRule: 0, missingOutcome: 0 };
    // +30 bps for 20 days, then −100 bps: the CS at 20 days sits near +30, at 32 days near −20
    const tasks = withDayValues(ledgerTasks(new Rng("empty-cs"), o), (d) => (d < 20 ? 30 : -100));
    const r = evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfgFor(o), ctxFor(tasks));
    expect(r.intervals.cs!.lo).toBeGreaterThan(r.intervals.cs!.hi);
    expect(r.verdict).toBe("insufficient-evidence");
    expect(r.verdictReasons.join(" ")).toMatch(/is empty/);
  });
  it("control-vs-control also fails on a fill-status disagreement, which a bps difference never sees", () => {
    const o = { ...SMALL };
    const tasks = ledgerTasks(new Rng("cvc"), o);
    const k = tasks.findIndex((t) => t.outcomeState === "complete");
    const broken = tasks.map((t, i) => (i === k ? { ...t, rules: { ...t.rules, [CONTROL_RULE]: { ...t.rules[CONTROL_RULE], status: "failed" as const, proceeds: null } } } : t));
    const recs = evaluateWindow(broken, [...SYN_STRATEGIES], ALL, cfgFor(o), "test");
    const cvc = recs[0].negativeControls.controlVsControl!;
    expect(cvc.maxAbsBps).toBe(0);
    expect(cvc.statusMismatch).toBe(1);
    expect(cvc.pass).toBe(false);
    expect(recs.every((r) => r.verdict === "invalid")).toBe(true);
  });
});
