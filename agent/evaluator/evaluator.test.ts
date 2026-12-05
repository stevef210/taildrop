/**
 * Undertow independent evaluator (Phase 6). Calibration against the audit's pseudoreplication result, power on
 * planted edges, placebo nulls, determinism, read-only ledger access, independence from the generator, and the
 * once-only holdout. Run: npx vitest run --config agent/vitest.config.ts agent/evaluator
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { auditCalibration, pipelineCalibration, scenarios } from "./calibration.js";
import { CONTROL_BRANCH_KINDS, isControlBranch } from "./control.js";
import { asymptoticCS, ebCS } from "./cs.js";
import { DEFAULT_CONFIG, evaluatePolicy, evaluateWindow, recordJson, type EvalConfig, type Window } from "./evaluate.js";
import { canonicalJson } from "./hash.js";
import { openLedgerReadOnly, readLedger } from "./read-ledger.js";
import { HoldoutAlreadyRead, RecordStore } from "./record-store.js";
import { Rng } from "./stats.js";
import { DEFAULT_SYN, ledgerTasks, synAsOf, SYN_STRATEGIES, type LedgerSynOptions } from "./synthetic.js";
import { controlVsControl, strategyPolicy, tokenGroups, type Task } from "./tasks.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "undertow-eval-"));
const ALL: Window = { kind: "development", id: "all", start: "2000-01-01", end: "2100-01-01" };
const SMALL: Partial<LedgerSynOptions> = { pools: 10, sharedTokens: [[0, 1]], obsPerDay: 12, sizes: 1, days: 30 };
const cfgFor = (o: Partial<LedgerSynOptions>, extra: Partial<EvalConfig> = {}): EvalConfig =>
  ({ ...DEFAULT_CONFIG, experimentId: DEFAULT_SYN.experimentId, asOf: synAsOf(o), bootstrapReps: 300, relabelReps: 100, ...extra });
const ctxFor = (tasks: Task[], familySize = 1) => ({ tasks, groups: tokenGroups(tasks), familySize, codeHash: "test" });

describe("pseudoreplication (audit P0): the audit's design, 5,000 zero-edge datasets of 100 observations × 24 outcomes", () => {
  const r = auditCalibration({ datasets: 5000, seed: "audit-calibration", bootDatasets: 400, bootReps: 500 });
  const mc3 = 3 * Math.sqrt((0.05 * 0.95) / 5000);
  it("the naive per-outcome test rejects far more than 5 %", () => {
    expect(r.naivePerOutcome.rate).toBeGreaterThan(0.5);
  });
  it("aggregating per observation stays at 5 % within Monte Carlo error", () => {
    expect(Math.abs(r.perObservationT.rate - 0.05)).toBeLessThanOrEqual(mc3);
    expect(Math.abs(r.perObservationBootstrap.rate - 0.05)).toBeLessThanOrEqual(3 * Math.sqrt((0.05 * 0.95) / r.perObservationBootstrap.runs));
  });
  it("continuous peeking inflates a fixed-n test, not the confidence sequence", () => {
    expect(r.perObservationPeekingT.rate).toBeGreaterThan(0.1);
    expect(r.perObservationCS.rate).toBeLessThanOrEqual(0.05 + mc3);
  });
  it("prints the calibration table", () => {
    const pct = (x: { rate: number; mcSe: number }) => `${(100 * x.rate).toFixed(2)} % ± ${(100 * x.mcSe).toFixed(2)}`;
    console.log(`[audit design] naive ${pct(r.naivePerOutcome)} | per-observation t ${pct(r.perObservationT)} | bootstrap ${pct(r.perObservationBootstrap)} | t with peeking ${pct(r.perObservationPeekingT)} | CS with peeking ${pct(r.perObservationCS)}`);
  });
});

describe("the whole evaluator on ledger-shaped synthetic data", () => {
  it("zero edge: the go/no-go stays at or below 5 %; the naive per-task test and observation units do not", () => {
    const s = scenarios(true).find((x) => x.scenario === "null")!;
    const r = pipelineCalibration({ ...s, datasets: 60, seed: "test-null" });
    console.log(`[pipeline null, 60 datasets] naive ${r.naivePerTask.rate} | observation-unit CS ${r.observationUnitCS.rate} | token-group-day CS ${r.tokenGroupDayCS.rate} | day fixed-n ${r.unitFixedN.rate} | go/no-go ${r.verdict.rate}`);
    expect(r.naivePerTask.rate).toBeGreaterThan(0.2);
    expect(r.observationUnitCS.rate).toBeGreaterThan(0.2);
    expect(r.verdict.rate).toBeLessThanOrEqual(0.05 + 3 * Math.sqrt((0.05 * 0.95) / 60));
  });
  it("a market-wide daily shock breaks token-group-day units, not day units", () => {
    const s = scenarios(true).find((x) => x.scenario.startsWith("null, market-wide"))!;
    const r = pipelineCalibration({ ...s, datasets: 60, seed: "test-market" });
    console.log(`[pipeline market shock, 60 datasets] token-group-day CS ${r.tokenGroupDayCS.rate} | go/no-go (day CS) ${r.verdict.rate}`);
    expect(r.tokenGroupDayCS.rate).toBeGreaterThan(r.verdict.rate);
    expect(r.verdict.rate).toBeLessThanOrEqual(0.05 + 3 * Math.sqrt((0.05 * 0.95) / 60));
  });
  it("planted edge: reports the power", () => {
    const rows = [3, 6, 10].map((e) => {
      const r = pipelineCalibration({ scenario: `edge ${e}`, synthetic: { ...SMALL, edgeBps: { "split-3": e } }, datasets: 40, seed: "test-power" });
      return { edgeBps: e, power: r.verdict.rate, fixedN: r.unitFixedN.rate, mean: r.meanEstimateBps };
    });
    console.log("[power, 30 days, 10 pools, 40 datasets each]", JSON.stringify(rows));
    expect(rows[0].mean).toBeGreaterThan(2); expect(rows[0].mean).toBeLessThan(4);
    expect(rows[2].power).toBeGreaterThanOrEqual(0.9);
    // the price of anytime validity: never more power than the one-look test
    for (const x of rows) expect(x.power).toBeLessThanOrEqual(x.fixedN + 1e-12);
  });
});

describe("negative controls", () => {
  const o = { ...SMALL, edgeBps: { "split-3": 10 } };
  const tasks = ledgerTasks(new Rng("nc"), o);
  const cfg = cfgFor(o);
  it("the control against itself is exactly zero and null", () => {
    const r = evaluatePolicy(controlVsControl, ALL, cfg, ctxFor(tasks));
    expect(r.units.complete).toBe(30);
    expect(r.estimate.unitWeightedBps).toBe(0);
    expect(r.verdict).toBe("insufficient-evidence");
    // the sell-now strategy is the control's own rule: also exactly zero
    const s = evaluatePolicy(strategyPolicy("sell-now@1"), ALL, cfg, ctxFor(tasks));
    expect(s.estimate.unitWeightedBps).toBe(0);
    expect(s.verdict).toBe("insufficient-evidence");
  });
  it("random relabelling is null even when the real policy has an edge", () => {
    const recs = evaluateWindow(tasks, [...SYN_STRATEGIES], ALL, cfg, "test");
    const split = recs.find((r) => r.policy === "split-3@1")!;
    expect(split.verdict).toBe("evidence-of-advantage");
    expect(split.negativeControls.relabel!.pass).toBe(true);
    expect(split.negativeControls.relabel!.rejectRate).toBeLessThanOrEqual(split.negativeControls.relabel!.threshold);
    expect(split.negativeControls.relabel!.permutationP).toBeLessThan(0.05);
    expect(split.negativeControls.controlVsControl!.pass).toBe(true);
    for (const r of recs.filter((r) => r.policy !== "split-3@1" && r.policy !== "fee-wait@1")) expect(r.verdict).toBe("insufficient-evidence");
  });
  it("a broken pipeline (control ≠ its own rule) makes every record invalid", () => {
    const broken = tasks.map((t) => (t.rules["all-at-once"] ? { ...t, rules: { ...t.rules, "all-at-once": { ...t.rules["all-at-once"], proceeds: t.rules["all-at-once"].proceeds! * 1.0001 } } } : t));
    const recs = evaluateWindow(broken, [...SYN_STRATEGIES], ALL, cfg, "test");
    expect(recs.every((r) => r.verdict === "invalid")).toBe(true);
  });
});

describe("determinism", () => {
  const o = { ...SMALL, days: 25, edgeBps: { "split-3": 4 } };
  it("a fixed seed gives byte-identical records; another seed changes only the resampling", () => {
    const a = evaluateWindow(ledgerTasks(new Rng("det"), o), [...SYN_STRATEGIES], ALL, cfgFor(o), "test");
    const b = evaluateWindow(ledgerTasks(new Rng("det"), o), [...SYN_STRATEGIES], ALL, cfgFor(o), "test");
    expect(a.map(recordJson)).toEqual(b.map(recordJson));
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
    const c = evaluateWindow(ledgerTasks(new Rng("det"), o), [...SYN_STRATEGIES], ALL, cfgFor(o, { seed: "other" }), "test");
    const i = a.findIndex((r) => r.policy === "split-3@1");
    expect(c[i].estimate).toEqual(a[i].estimate);
    expect(c[i].intervals.cs).toEqual(a[i].intervals.cs);
    expect(c[i].intervals.bootstrap!.lo).not.toBe(a[i].intervals.bootstrap!.lo);
  });
  it("the confidence sequences are deterministic functions of the unit series", () => {
    const x = Array.from({ length: 50 }, (_, i) => Math.sin(i) * 3 + 0.5);
    expect(canonicalJson(asymptoticCS(x))).toBe(canonicalJson(asymptoticCS(x)));
    expect(canonicalJson(ebCS(x, 10))).toBe(canonicalJson(ebCS(x, 10)));
  });
});

describe("missing outcomes", () => {
  it("coverage below the floor blocks a verdict, and the counts are reported by reason", () => {
    const o = { ...SMALL, edgeBps: { "split-3": 10 }, missingRule: 0.2 };
    const r = evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfgFor(o), ctxFor(ledgerTasks(new Rng("miss"), o)));
    expect(r.missing.coverage!).toBeLessThan(0.9);
    expect(r.missing.byReason["rule-unavailable"]).toBeGreaterThan(0);
    expect(r.verdict).toBe("insufficient-evidence");
    expect(r.verdictReasons.join(" ")).toMatch(/coverage/);
    expect(r.missing.boundsBps!.pessimistic).toBeLessThan(r.estimate.unitWeightedBps!);
    expect(r.missing.boundsBps!.optimistic).toBeGreaterThan(r.estimate.unitWeightedBps!);
  });
  it("pending tasks keep their unit provisional, and a day not yet over is never a complete unit", () => {
    const o = { ...SMALL, days: 3 };
    const tasks = ledgerTasks(new Rng("pend"), o);
    const late = tasks.map((t) => (t.decidedAt.startsWith("2027-01-05") ? { ...t, outcomeState: "pending" as const, control: null, rules: {} } : t));
    // one hour into day 3: day 2's last tasks are still inside the marker's 4 h wait (pending); its earlier ones
    // are past it (not-marked, missing); day 3 is not over
    const asOf = "2027-01-06T01:00:00.000Z";
    const r = evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfgFor(o, { asOf }), ctxFor(late));
    expect(r.units.complete).toBe(1);
    expect(r.units.provisional).toBe(2);
    expect(r.missing.pending).toBeGreaterThan(0);
    expect(r.missing.byReason["not-marked"]).toBeGreaterThan(0);
  });
});

describe("holdout windows (§8.4): sealed, excluded from development, read exactly once", () => {
  it("enforces all three in the record store", () => {
    const dir = tmp();
    const store = new RecordStore(path.join(dir, "evals.sqlite"), () => "2027-01-01T00:00:00.000Z");
    const o = { ...SMALL, days: 30 };
    const tasks = ledgerTasks(new Rng("hold"), o);
    const h = { id: "h1", experimentId: DEFAULT_SYN.experimentId, start: "2027-01-27T00:00:00.000Z", end: "2027-02-03T00:00:00.000Z" };
    expect(() => store.seal({ ...h, id: "late" }, "2027-01-28T00:00:00.000Z")).toThrow();
    store.seal(h, "2027-01-04T00:00:00.000Z");
    const cfg = cfgFor(o, { holdouts: store.seals() });
    const dev = evaluatePolicy(strategyPolicy("split-3@1"), ALL, cfg, ctxFor(tasks));
    expect(dev.unitSeries.every((u) => u.day < "2027-01-27")).toBe(true);
    expect(dev.units.complete).toBe(23);
    expect(() => store.readHoldoutOnce("h1", "2027-01-30T00:00:00.000Z", "test", () => 1)).toThrow(/cannot be read/);
    const asOf = synAsOf(o);
    const recs = store.readHoldoutOnce("h1", asOf, "test", (s) => evaluateWindow(tasks, [...SYN_STRATEGIES], { kind: "holdout", id: s.id, start: s.start, end: s.end }, { ...cfg, asOf }, "test"));
    expect(recs[0].units.complete).toBe(7);
    expect(() => store.readHoldoutOnce("h1", asOf, "test", () => 1)).toThrow(HoldoutAlreadyRead);
    expect(store.reads()).toEqual([{ holdout_id: "h1", read_at: asOf, code_hash: "test", status: "read" }]);
    // the database itself refuses a second read row and any edit
    expect(() => store.db.prepare("INSERT INTO holdout_reads (holdout_id, read_at, code_hash, status, written_at) VALUES ('h1','x','x','read','x')").run()).toThrow();
    for (const r of recs) store.write(r);
    expect(store.write(recs[0])).toBe(false);
    expect(() => store.db.prepare("UPDATE evaluations SET verdict = 'evidence-of-advantage'").run()).toThrow(/append-only/);
    expect(() => store.db.prepare("DELETE FROM holdout_reads").run()).toThrow(/append-only/);
    store.close();
  });
});

describe("independence from the generator (§8.4)", () => {
  it("imports nothing from the runner, the simulator, the store, the observer or the app", () => {
    // every source file except this one (it holds the patterns as text; its own imports are ./ and node: only)
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".ts") && f !== "evaluator.test.ts");
    expect(files.length).toBeGreaterThan(5);
    let seen = 0;
    for (const f of files) {
      const src = fs.readFileSync(path.join(DIR, f), "utf8");
      const specs = [
        ...src.matchAll(/\bfrom\s+["']([^"']+)["'];?\s*$/gm), // import … from "x" / export … from "x"
        ...src.matchAll(/^\s*import\s+["']([^"']+)["']/gm), // import "x"
        ...src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g), // import("x")
        ...src.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g),
      ].map((m) => m[1]);
      seen += specs.length;
      for (const s of specs) {
        if (s.startsWith("node:") || s === "vitest") continue;
        expect(s.startsWith("./"), `${f} imports ${s}`).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(20); // the scan found the imports it checks
  });
  it("names the control in one place; both control names are accepted", () => {
    expect(CONTROL_BRANCH_KINDS).toEqual(["no-trade-control", "sell-now-control"]);
    expect(isControlBranch({ branch_kind: "sell-now-control", is_control: 1 })).toBe(true);
    expect(isControlBranch({ branch_kind: "no-trade-control", is_control: 1 })).toBe(true);
    expect(isControlBranch({ branch_kind: "no-trade-control", is_control: 0 })).toBe(false);
    for (const f of fs.readdirSync(DIR).filter((f) => f.endsWith(".ts") && f !== "control.ts" && !f.endsWith(".test.ts")))
      expect(fs.readFileSync(path.join(DIR, f), "utf8"), f).not.toMatch(/["'](no-trade-control|sell-now-control)["']/);
  });
});

describe("reading the ledger: read-only, full information, either control name", () => {
  /** A minimal ledger with the store's column names: one observation, two strategies, one marked branch set. */
  function fixture(file: string, controlKind: string) {
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE ticks (id TEXT PRIMARY KEY, tick_at TEXT);
      CREATE TABLE decisions (id TEXT PRIMARY KEY, tick_id TEXT, experiment_id TEXT, strategy TEXT, candidate_key TEXT, pool TEXT, decided_at TEXT,
        observation_id INTEGER, action TEXT, policy_rule TEXT, logged_rule TEXT, randomized INTEGER, propensity REAL, inputs_json TEXT, input_hash TEXT);
      CREATE TABLE rejections (id INTEGER PRIMARY KEY, decision_id TEXT, gate TEXT, failing_json TEXT, marked INTEGER);
      CREATE TABLE decision_outcomes (decision_id TEXT PRIMARY KEY, status TEXT, would_have INTEGER, marked_at TEXT, reason TEXT, following_obs_json TEXT, opportunity_id TEXT);
      CREATE TABLE branches (id TEXT PRIMARY KEY, opportunity_id TEXT, dependence_group TEXT, kind TEXT, is_control INTEGER, params_json TEXT, branch_kind TEXT, variant TEXT);
      CREATE TABLE paper_trades (id TEXT PRIMARY KEY, branch_id TEXT, pool TEXT, sold_mint TEXT, sim_json TEXT);
    `);
    const t = "2026-12-05T00:50:00.000Z";
    db.prepare("INSERT INTO ticks VALUES ('tk', ?)").run(t);
    const dec = db.prepare("INSERT INTO decisions VALUES (?, 'tk', 'exp', ?, 'P|r1pct', 'P', ?, 7, ?, ?, ?, 0, ?, '{}', 'h')");
    dec.run("d1", "split-3@1", t, "taken", "split-3", "split-3", 0.9333);
    dec.run("d2", "quorum-guard@1", t, "rejected", "all-at-once", null, null);
    db.prepare("INSERT INTO rejections (decision_id, gate, failing_json, marked) VALUES ('d2', 'exit-quorum', '[\"exit-quorum\"]', 0)").run();
    db.prepare("INSERT INTO decision_outcomes VALUES ('d1', 'filled', 0, ?, NULL, '[8,9,10]', 'opp1')").run(t);
    const br = db.prepare("INSERT INTO branches VALUES (?, 'opp1', 'obs:7', 'immediate', ?, ?, ?, ?)");
    const out = (received: number) => JSON.stringify({ outcome: { status: "filled", receivedUi: received, networkQuoteUi: null, soldUi: 10 } });
    br.run("b-taken", 0, JSON.stringify({ ...JSON.parse(out(1010)), kind: "taken", exitRule: "split-3" }), "taken", "");
    br.run("b-ctl", 1, JSON.stringify({ ...JSON.parse(out(1000)), kind: controlKind, exitRule: "all-at-once" }), controlKind, "");
    br.run("b-aao", 0, JSON.stringify({ ...JSON.parse(out(1000)), kind: "cf-exit-rule", exitRule: "all-at-once" }), "cf-exit-rule", "all-at-once");
    br.run("b-w1", 0, JSON.stringify({ ...JSON.parse(out(990)), kind: "cf-exit-rule", exitRule: "wait-1" }), "cf-exit-rule", "wait-1");
    br.run("b-size", 0, JSON.stringify({ ...JSON.parse(out(500)), kind: "cf-size", exitRule: "split-3" }), "cf-size", "0.5x");
    db.prepare("INSERT INTO paper_trades VALUES ('pt', 'b-ctl', 'P', 'MINT', ?)").run(JSON.stringify({ fill: { quote: { mint: "So11111111111111111111111111111111111111112" } } }));
    db.close();
  }
  for (const kind of CONTROL_BRANCH_KINDS) it(`control named ${kind}`, () => {
    const file = path.join(tmp(), "ledger.sqlite");
    fixture(file, kind);
    const before = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const db = openLedgerReadOnly(file);
    expect(() => db.prepare("INSERT INTO ticks VALUES ('x', 'y')").run()).toThrow();
    const read = readLedger(db, { experimentId: "exp" });
    db.close();
    expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(before);
    expect(read.tasks).toHaveLength(1);
    const t = read.tasks[0];
    expect(t.control?.proceeds).toBe(1000);
    expect(Object.keys(t.rules).sort()).toEqual(["all-at-once", "split-3", "wait-1"]);
    expect(t.rules["split-3"].proceeds).toBe(1010);
    expect(t.soldMint).toBe("MINT");
    expect(t.followingObs).toBe(3);
    expect(t.networkFeesIncluded).toBe(false);
    const cfg = { ...DEFAULT_CONFIG, experimentId: "exp", asOf: "2026-12-05T02:50:00.000Z" };
    // split-3: +100 bps; quorum-guard abstains (exit-quorum) and is scored with the control's rule (0 bps)
    const recs = evaluateWindow(read.tasks, read.strategies, { kind: "development", id: "d", start: "2026-12-05", end: "2026-12-06" }, cfg, "t");
    expect(recs.find((r) => r.policy === "split-3@1")!.estimate.descriptiveTaskMeanBps).toBeCloseTo(100, 9);
    const q = recs.find((r) => r.policy === "quorum-guard@1")!;
    expect(q.estimate.descriptiveTaskMeanBps).toBe(0);
    expect(q.missing.abstained).toBe(1);
    expect(recs.every((r) => r.verdict === "insufficient-evidence" && r.units.provisional === 1)).toBe(true);
  });
});
