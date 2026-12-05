/** Experiment ledger (migrations 4 and 5): the invariants the store enforces, and the runner's Ledger queries. */
import { describe, expect, test } from "vitest";
import { Store } from "./db.js";
import { MIGRATIONS } from "./migrations.js";
import type { LedgerDecision, LedgerOutcome, LedgerRejection } from "./ledger.js";

const P = { source: "runner", run_id: "run-test" };
const EXP = "exp-seller-1";
const T0 = "2026-12-05T01:20:00.000Z", T1 = "2026-12-05T01:50:00.000Z";

function store() {
  const s = new Store(":memory:", { commit: "test" });
  s.beginRun("runner", null, "run-test");
  s.registerExperiment({ id: EXP, design: { metric: "pnl vs control", unit: "decision observation" } }, P);
  return s;
}
const tick = (s: Store, id: string, at: string, strategies = ["hold@1", "split@1"], candidates = ["A:small", "B:small"]) =>
  s.addTick({ id, run_id: "run-test", tick_at: at, candidates, strategies, kill_switch: false }, P);

const dec = (id: string, over: Partial<LedgerDecision> = {}): LedgerDecision => ({
  id, tick_id: "t0", experiment_id: EXP, strategy: "hold@1", candidate_key: "A:small", pool: "PoolA", decided_at: T0,
  action: "taken", policy_rule: "all-at-once", logged_rule: "all-at-once", randomized: false, propensity: 0.9, seed: "s1",
  inputs: { observationId: null, spot: 1.5, R0: 100, Q: 3 }, input_hash: "h-" + id, ...over,
});
const rej = (decision_id: string, over: Partial<LedgerRejection> = {}): LedgerRejection => ({ decision_id, gate: "liquidity", detail: "R0 below size", failing: ["liquidity", "exit-quorum"], marked: false, ...over });

function filled(decision_id: string, over: Partial<LedgerOutcome> = {}, pool = "PoolA"): LedgerOutcome {
  const opp = `${decision_id}/opp`;
  const b = (kind: string, variant = "", is_control = false, store: any = "immediate") => ({ id: `${opp}:${kind}${variant ? ":" + variant : ""}`, kind: store, is_control, params: { kind, variant, exitRule: "all-at-once" } });
  const branches = [b("taken"), b("sell-now-control", "", true), b("cf-size", "0.5x")];
  return {
    decision_id, would_have: false, marked_at: T1, status: "filled", reason: null, following_observation_ids: [],
    opportunity: { id: opp, experiment_id: EXP, pool, decided_at: T0, features: { decision: decision_id }, dependence_group: "obs:1" },
    branches,
    paperTrades: [{ id: `${branches[0].id}#0`, branch_id: branches[0].id, pool, side: "sell", sold_mint: "M", size_sold: 1, size_usd: null, decided_at: T0, entry_at: T0, entry_price: 1.4, exit_at: null, exit_price: null, fees_quote: 0.01, pnl_quote: -0.02, pnl_usd: null, status: "closed", sim_version: "sim@1", sim_json: "{}" }],
    quorum: { eps: 0.05, q: 1, Q: 3, controllers: 7 },
    ...over,
  };
}

/** a complete tick: 2 strategies × 2 candidates, two taken (one randomized), one marked rejection, one unmarked */
function fullTick(s: Store) {
  tick(s, "t0", T0);
  s.addDecision(dec("d1"), {}, P);
  s.addDecision(dec("d2", { candidate_key: "B:small", pool: "PoolB", randomized: true, propensity: 0.1, logged_rule: "split-3" }), {}, P);
  s.addDecision(dec("d3", { strategy: "split@1", action: "rejected", policy_rule: null, logged_rule: null, propensity: null }), { rejection: rej("d3", { marked: true }) }, P);
  s.addDecision(dec("d4", { strategy: "split@1", candidate_key: "B:small", pool: "PoolB", action: "rejected", policy_rule: null, logged_rule: null, propensity: null }), { rejection: rej("d4", { gate: "kill-switch", failing: ["kill-switch"] }) }, P);
}

describe("ledger schema and Store API", () => {
  test("a complete tick passes the acceptance views; the runner's queries answer", () => {
    const s = store();
    fullTick(s);
    expect(s.ledgerChecks()).toMatchObject({ ticks: 1, decisions: 4, tickGaps: 0, rejectionGaps: 0, propensityGaps: 0, controlGaps: 0 });
    expect(s.pendingOutcomes().map((d) => d.id)).toEqual(["d1", "d2", "d3"]);
    expect(s.takenOnDay("hold@1", "PoolA", "2026-12-05")).toBe(1);
    expect(s.takenOnDay("hold@1", "PoolA", "2026-12-06")).toBe(0);
    expect(s.takenOnDay("split@1", "PoolA", "2026-12-05")).toBe(0);
    expect(s.lastDecision("hold@1", "A:small")).toEqual(dec("d1"));
    expect(s.lastDecision("hold@1", "C:small")).toBeNull();
    const r = s.db.prepare("SELECT reason_code, gate, failing_json, marked, strategy_id, strategy_version FROM rejections WHERE decision_id = 'd3'").get() as any;
    expect({ ...r }).toEqual({ reason_code: "liquidity", gate: "liquidity", failing_json: '["liquidity","exit-quorum"]', marked: 1, strategy_id: "split", strategy_version: 1 });
  });

  test("one decision per (tick, strategy, candidate)", () => {
    const s = store();
    fullTick(s);
    expect(() => s.addDecision(dec("d1b"), {}, P)).toThrow(/UNIQUE/);
    tick(s, "t1", T1);
    s.addDecision(dec("d5", { tick_id: "t1", decided_at: T1 }), {}, P);
    expect(s.lastDecision("hold@1", "A:small")!.id).toBe("d5");
    // t1 has 1 of 4 decisions: the gap view says so
    expect(s.db.prepare("SELECT id, expected, written FROM ledger_tick_gaps").all().map((x: any) => ({ ...x }))).toEqual([{ id: "t1", expected: 4, written: 1 }]);
  });

  test("a decision must be one of its tick's (strategy, candidate) pairs; ledgerChecks counts any that are not", () => {
    const s = store();
    tick(s, "t0", T0);
    expect(() => s.addDecision(dec("x", { strategy: "rogue@1" }), {}, P)).toThrow(/not one of tick t0/);
    expect(() => s.addDecision(dec("y", { candidate_key: "Z:small" }), {}, P)).toThrow(/not one of tick t0/);
    // 3 own pairs plus a foreign one written past the API: the count is "complete" and only foreignDecisions says otherwise
    s.addDecision(dec("d1"), {}, P);
    s.addDecision(dec("d2", { candidate_key: "B:small", pool: "PoolB" }), {}, P);
    s.addDecision(dec("d3", { strategy: "split@1" }), {}, P);
    s.insert("decisions", { id: "rogue", tick_id: "t0", strategy: "rogue@1", candidate_key: "A:small", pool: "PoolA", decided_at: T0, action: "taken", logged_rule: "r", randomized: 0, propensity: 0.5, seed: "s", inputs_json: "{}", input_hash: "h" }, P);
    expect(s.ledgerChecks()).toMatchObject({ tickGaps: 0, foreignDecisions: 1 });
  });

  test("ledgerChecks counts a second control of another arm, which ledger_control_gaps does not see", () => {
    const s = store();
    fullTick(s);
    s.addOutcome(filled("d1"), P);
    expect(s.ledgerChecks()).toMatchObject({ controlGaps: 0, extraControls: 0 });
    s.insert("branches", { id: "d1/opp:cf-size:2x", opportunity_id: "d1/opp", dependence_group: "g", kind: "immediate", is_control: 1, params_json: "{}", arm: "cf-size", variant: "2x" }, P);
    expect(s.ledgerChecks()).toMatchObject({ controlGaps: 0, extraControls: 1 });
  });

  test("propensity and randomization constraints hold in the database itself", () => {
    const s = store();
    tick(s, "t0", T0);
    expect(() => s.addDecision(dec("x", { propensity: null }), {}, P)).toThrow(/propensity/);
    const raw = (over: Record<string, unknown>) => s.insert("decisions", { id: "raw", tick_id: "t0", strategy: "hold@1", candidate_key: "A:small", pool: "PoolA", decided_at: T0, action: "taken", logged_rule: "r", randomized: 0, propensity: 0.5, seed: "s", inputs_json: "{}", input_hash: "h", ...over }, P);
    expect(() => raw({ propensity: null })).toThrow(/CHECK/);
    expect(() => raw({ propensity: 0 })).toThrow(/CHECK/);
    expect(() => raw({ propensity: 1.5 })).toThrow(/CHECK/);
    expect(() => raw({ logged_rule: null })).toThrow(/CHECK/);
    expect(() => raw({ randomized: 1, propensity: 1 })).toThrow(/CHECK/);
    expect(() => raw({ action: "rejected", logged_rule: null, randomized: 1, propensity: null })).toThrow(/CHECK/);
    expect(() => raw({ action: "rejected", logged_rule: null, propensity: 2 })).toThrow(/CHECK/);
    expect(() => raw({ action: "maybe" })).toThrow(/CHECK/);
    expect(() => raw({ tick_id: "no-such-tick" })).toThrow(/FOREIGN KEY/);
    expect(() => raw({ experiment_id: "unregistered" })).toThrow(/FOREIGN KEY/);
    raw({ randomized: 1, propensity: 0.1 });
  });

  test("rejections: only with rejected decisions, gate = first failing gate, §7.3 gates only", () => {
    const s = store();
    tick(s, "t0", T0);
    const r0 = dec("r", { action: "rejected", policy_rule: null, logged_rule: null, propensity: null });
    expect(() => s.addDecision(r0, {}, P)).toThrow(/rejection row/);
    expect(() => s.addDecision(dec("t"), { rejection: rej("t") }, P)).toThrow(/rejection row/);
    expect(() => s.addDecision(r0, { rejection: rej("r", { gate: "exit-quorum" }) }, P)).toThrow(/first failing gate/);
    expect(() => s.addDecision(r0, { rejection: rej("r", { gate: "vibes" as any, failing: ["vibes" as any] }) }, P)).toThrow(/§7.3 gates/);
    expect(s.ledgerChecks().decisions).toBe(0); // nothing half-written
    expect(() => s.insert("rejections", { pool: "P", seen_at: T0, reason_code: "x", gate: "vibes" }, P)).toThrow(/CHECK/);
    s.addDecision(r0, { rejection: rej("r") }, P);
    expect(() => s.insert("rejections", { pool: "P", seen_at: T0, reason_code: "x", decision_id: "r", gate: "budget" }, P)).toThrow(/UNIQUE/);
  });

  test("outcomes: exactly one sell-now-control control, one outcome per decision, sampled rejections only", () => {
    const s = store();
    fullTick(s);
    const noControl = filled("d1"); noControl.branches = noControl.branches.filter((b) => b.params.kind !== "sell-now-control");
    expect(() => s.addOutcome(noControl, P)).toThrow(/exactly one sell-now-control/);
    const two = filled("d1"); two.branches.push({ ...two.branches[1], id: "extra-control" });
    expect(() => s.addOutcome(two, P)).toThrow(/exactly one sell-now-control/);
    const flagOff = filled("d1"); flagOff.branches[1] = { ...flagOff.branches[1], is_control: false, kind: "immediate" };
    expect(() => s.addOutcome(flagOff, P)).toThrow(/exactly one sell-now-control/);
    const otherControl = filled("d1"); otherControl.branches[2] = { ...otherControl.branches[2], is_control: true };
    expect(() => s.addOutcome(otherControl, P)).toThrow(/only control/);
    const stray = filled("d1"); stray.paperTrades[0] = { ...stray.paperTrades[0], branch_id: "elsewhere" };
    expect(() => s.addOutcome(stray, P)).toThrow(/not on one of its branches/);
    expect(() => s.addOutcome(filled("d1", { would_have: true }), P)).toThrow(/would_have/);
    expect(() => s.addOutcome(filled("d4", { would_have: true }), P)).toThrow(/did not sample/);
    expect(() => s.addOutcome(filled("d1", {}, "PoolB"), P)).toThrow(/opportunity pool/);
    expect(() => s.addOutcome({ ...filled("d2"), status: "unavailable" }, P)).toThrow(/carries no branch set/);

    s.addOutcome(filled("d1"), P);
    expect(() => s.addOutcome(filled("d1"), P)).toThrow(/already has one/);
    s.addOutcome({ decision_id: "d2", would_have: false, marked_at: T1, status: "unavailable", reason: "no following observations", following_observation_ids: [], opportunity: null, branches: [], paperTrades: [], quorum: null }, P);
    s.addOutcome(filled("d3", { would_have: true }), P);
    expect(s.pendingOutcomes()).toEqual([]);
    expect(s.ledgerChecks()).toMatchObject({ outcomes: 3, controlGaps: 0 });
    const br = s.db.prepare("SELECT arm, branch_kind, variant, kind, is_control FROM branches WHERE opportunity_id = 'd1/opp' ORDER BY id").all().map((x: any) => ({ ...x }));
    expect(br).toEqual([
      { arm: "cf-size", branch_kind: null, variant: "0.5x", kind: "immediate", is_control: 0 },
      { arm: "sell-now-control", branch_kind: null, variant: "", kind: "immediate", is_control: 1 },
      { arm: "taken", branch_kind: null, variant: "", kind: "immediate", is_control: 0 },
    ]);
    expect((s.db.prepare("SELECT would_have FROM opportunities WHERE decision_id = 'd3'").get() as any).would_have).toBe(1);
    // the database refuses a second opportunity for a decision, a non-control sell-now-control branch, and a new row in
    // the migration-4 column branch_kind
    expect(() => s.insert("opportunities", { id: "o2", pool: "PoolA", decided_at: T0, features_json: "{}", decision_id: "d1" }, P)).toThrow(/UNIQUE/);
    expect(() => s.insert("branches", { id: "bx", opportunity_id: "d1/opp", dependence_group: "g", kind: "immediate", is_control: 0, params_json: "{}", arm: "sell-now-control" }, P)).toThrow(/is_control = 1/);
    expect(() => s.insert("branches", { id: "by", opportunity_id: "d1/opp", dependence_group: "g", kind: "immediate", is_control: 1, params_json: "{}", branch_kind: "no-trade-control" }, P)).toThrow(/closed since migration 5/);
    expect(() => s.insert("branches", { id: "bz", opportunity_id: "d1/opp", dependence_group: "g", kind: "immediate", is_control: 1, params_json: "{}", arm: "no-trade-control" }, P)).toThrow(/CHECK/);
  });

  test("a decision and its outcome are written together or not at all", () => {
    const s = store();
    tick(s, "t0", T0);
    const bad = filled("d1"); bad.branches = bad.branches.filter((b) => b.params.kind !== "sell-now-control");
    expect(() => s.addDecision(dec("d1"), { outcome: bad }, P)).toThrow(/sell-now-control/);
    expect(s.ledgerChecks().decisions).toBe(0);
    s.addDecision(dec("d1"), { outcome: filled("d1") }, P);
    expect(s.ledgerChecks()).toMatchObject({ decisions: 1, outcomes: 1 });
  });

  test("ticks, decisions, outcomes, opportunities and branches are append-only; paper trades stay mutable and audited", () => {
    const s = store();
    fullTick(s);
    s.addOutcome(filled("d1"), P);
    for (const [t, where] of [["ticks", "id = 't0'"], ["decisions", "id = 'd1'"], ["decision_outcomes", "decision_id = 'd1'"], ["opportunities", "id = 'd1/opp'"], ["branches", "opportunity_id = 'd1/opp'"]]) {
      expect(() => s.db.exec(`UPDATE ${t} SET source = 'x' WHERE ${where}`), t).toThrow(/append-only/);
      expect(() => s.db.exec(`DELETE FROM ${t} WHERE ${where}`), t).toThrow(/append-only/);
    }
    s.update("paper_trades", { id: "d1/opp:taken#0" }, { status: "failed" }, "test correction", "run-test");
    expect((s.db.prepare("SELECT count(*) AS n FROM audit_log WHERE tbl = 'paper_trades' AND action = 'update'").get() as any).n).toBe(1);
  });

  test("the audit chain covers the ledger and detects an edit", () => {
    const s = store();
    fullTick(s);
    s.addOutcome(filled("d1"), P);
    s.auditBatch("runner-tick", { run_id: "run-test" });
    const v = s.verifyAudit();
    expect(v.ok).toBe(true);
    expect(v.uncovered).toEqual({});
    s.db.exec("DROP TRIGGER decisions_no_update");
    s.db.exec("UPDATE decisions SET propensity = 0.5 WHERE id = 'd1'");
    const w = s.verifyAudit();
    expect(w.ok).toBe(false);
    expect(w.problems.join(" ")).toMatch(/decisions rows/);
  });

  test("upgrade from migration 3: earlier opportunities and branches are adopted by the audit chain and become append-only", () => {
    const s = new Store(":memory:", { commit: "test", migrations: MIGRATIONS.filter((m) => m.version <= 3) });
    expect(s.schemaVersion()).toBe(3);
    s.addOpportunity({ id: "old-opp", pool: "P", decided_at: T0, features: {} }, [{ id: "old-b1", kind: "immediate", params: {} }, { id: "old-b2", kind: "no-trade", params: {}, is_control: true }], { source: "sim" });
    s.auditBatch("before-4");
    s.migrate(MIGRATIONS);
    expect(s.schemaVersion()).toBe(MIGRATIONS.at(-1)!.version);
    const v = s.verifyAudit();
    expect(v.ok).toBe(true);
    expect(v.uncovered).toEqual({});
    expect((s.db.prepare("SELECT count(*) AS n FROM audit_log WHERE row_key = 'migration-4-adopt'").get() as any).n).toBe(1);
    expect(() => s.db.exec("DELETE FROM branches WHERE id = 'old-b1'")).toThrow(/append-only/);
    // old rows have no decision: the acceptance views ignore them
    expect(s.ledgerChecks()).toMatchObject({ controlGaps: 0, tickGaps: 0 });
  });

  test("upgrade from migration 4: a stored no-trade-control branch set is kept as written and read as sell-now-control", () => {
    const s = new Store(":memory:", { commit: "test", migrations: MIGRATIONS.filter((m) => m.version <= 4) });
    s.beginRun("runner", null, "run-test");
    s.registerExperiment({ id: EXP, design: { metric: "pnl vs control", unit: "decision observation" } }, P);
    fullTick(s);
    // a migration-4 outcome, as the store wrote it then: the control under branch_kind 'no-trade-control', coarse kind 'no-trade'
    s.insert("opportunities", { id: "d1/opp", experiment_id: EXP, pool: "PoolA", decided_at: T0, features_json: "{}", decision_id: "d1", would_have: 0 }, P);
    for (const [id, kind, bk, ctl] of [["d1/opp:taken", "immediate", "taken", 0], ["d1/opp:no-trade-control", "no-trade", "no-trade-control", 1]] as const)
      s.insert("branches", { id, opportunity_id: "d1/opp", dependence_group: "obs:1", kind, is_control: ctl, params_json: "{}", branch_kind: bk, variant: "" }, P);
    s.insert("decision_outcomes", { decision_id: "d1", status: "filled", would_have: 0, marked_at: T1, following_obs_json: "[]", opportunity_id: "d1/opp" }, P);
    s.auditBatch("before-5", { run_id: "run-test" });
    const before = s.db.prepare("SELECT * FROM branches WHERE opportunity_id = 'd1/opp' ORDER BY id").all().map((x: any) => ({ ...x }));
    expect(s.ledgerChecks().controlGaps).toBe(0);

    s.migrate(MIGRATIONS);
    expect(s.schemaVersion()).toBe(MIGRATIONS.at(-1)!.version);
    const after = s.db.prepare("SELECT * FROM branches WHERE opportunity_id = 'd1/opp' ORDER BY id").all().map((x: any) => { const { arm, ...rest } = x; expect(arm).toBeNull(); return { ...rest }; });
    expect(after).toEqual(before); // no stored row rewritten
    expect(s.db.prepare("SELECT id, arm, stored_branch_kind FROM ledger_branches WHERE opportunity_id = 'd1/opp' ORDER BY id").all().map((x: any) => ({ ...x }))).toEqual([
      { id: "d1/opp:no-trade-control", arm: "sell-now-control", stored_branch_kind: "no-trade-control" },
      { id: "d1/opp:taken", arm: "taken", stored_branch_kind: "taken" },
    ]);
    expect(s.ledgerChecks().controlGaps).toBe(0);
    const v = s.verifyAudit();
    expect(v.ok).toBe(true);
    expect(v.uncovered).toEqual({});
    // new outcomes are written under the new name, next to the old ones
    s.addOutcome(filled("d3", { would_have: true }), P);
    expect(s.ledgerChecks()).toMatchObject({ controlGaps: 0 });
    expect((s.db.prepare("SELECT count(*) AS n FROM ledger_branches WHERE arm = 'sell-now-control' AND is_control = 1").get() as any).n).toBe(2);
  });

  test("a registered experiment's design cannot change under the same id", () => {
    const s = store();
    expect(s.registerExperiment({ id: EXP, design: { metric: "pnl vs control", unit: "decision observation" } }, P).inserted).toBe(false);
    expect(() => s.registerExperiment({ id: EXP, design: { metric: "something else" } }, P)).toThrow(/different design/);
  });
});
