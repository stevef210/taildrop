import { describe, expect, it } from "vitest";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import { sources } from "../checks/snapshots.js";
import { checkLedger, ledgerSummary, quorumGuardAgreement } from "./checks.js";
import { MemoryLedger } from "./ledger.js";
import { Store } from "../store/db.js";
import { Runner, coin, dependenceGroup, type RunnerConfig } from "./runner.js";
import { MemorySource } from "./source.js";
import { STRATEGIES } from "./strategies.js";
import { StoreLedger } from "./store-ledger.js";
import type { DecisionRow, RejectionRow } from "./types.js";

// Three committed snapshots, each repeated as a 30-minute series (same state, later read time): structural tests only.
const SNAPS = sources().filter((s) => ["examples/kled-sol", "examples/wnear-usdc", "examples/btc-sol"].includes(s.id)).map((s) => s.snap);
const T0 = Date.parse("2026-12-06T00:15:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const at = (step: number, plusSec = 0) => iso(T0 + step * 1_800_000 + plusSec * 1000);
const shifted = (s: PoolSnapshot, t: string): PoolSnapshot => ({ ...s, fetchedAt: t }) // shallow: the engine and the sim never mutate a snapshot;

function source(opts: { steps?: number; tier?: (pool: number, step: number) => string; skip?: (pool: number, step: number) => boolean } = {}) {
  const src = new MemorySource();
  let id = 1;
  SNAPS.forEach((s, p) => {
    for (let k = 0; k < (opts.steps ?? 8); k++) {
      if (opts.skip?.(p, k)) continue;
      const t = at(k, 60);
      src.add({ id: id++, pool: s.pool, observedAt: t, availableAt: t, qualityTier: opts.tier?.(p, k) ?? "research-valid" }, shifted(s, t));
    }
  });
  return src;
}
const cfg = (over: Partial<RunnerConfig> = {}): RunnerConfig => ({ runId: "test", experimentId: "exp-seller-1", seed: "seed-1", pools: SNAPS.map((s) => s.pool), strategies: STRATEGIES, ...over });
/** ticks 5 minutes after each read, marking as it goes */
function run(src: MemorySource, over: Partial<RunnerConfig> = {}, ticks = 5) {
  const L = new MemoryLedger();
  const r = new Runner(cfg(over), src, L);
  for (let k = 0; k < ticks; k++) { const t = at(k, 300); r.tick(t); r.mark(t); }
  r.mark(at(ticks + 4, 300));
  return { L, r };
}
const passAll = (L: MemoryLedger, src: MemorySource) => {
  const c = checkLedger(L, src);
  for (const x of c) expect(x, `${x.id} ${x.name}: ${x.examples.join("; ")}`).toMatchObject({ pass: true });
  return c;
};

describe("Undertow runner (Phase 4)", () => {
  it("writes one decision per (strategy, candidate) per tick and passes every ledger check", () => {
    const src = source();
    const { L } = run(src);
    const c = passAll(L, src);
    const s = ledgerSummary(L);
    expect(s.decisions).toBe(5 * SNAPS.length * 2 * STRATEGIES.length);
    expect(s.taken).toBeGreaterThan(0);
    expect(s.pending).toBe(0);
    expect(c.find((x) => x.id === "L6")!.checked).toBeGreaterThan(50);
    expect(c.find((x) => x.id === "L4")!.checked).toBe(s.outcomesFilled);
    // the dependence group is the UTC day of the decision (ESTIMANDS.md §2), not the decision observation
    const dec = new Map(L.decisions.map((d) => [d.id, d]));
    for (const o of L.outcomes.values()) if (o.opportunity) expect(o.opportunity.dependence_group).toBe(dependenceGroup(dec.get(o.decision_id)!.decided_at));
    expect(dependenceGroup("2026-12-06T23:50:00.000Z")).toBe("day:2026-12-06");
  }, 120_000);

  it("is deterministic: two runs give the same ledger hash; another seed does not", () => {
    const a = run(source(), {}, 3).L.hash(), b = run(source(), {}, 3).L.hash(), c = run(source(), { seed: "seed-2" }, 3).L.hash();
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  }, 120_000);

  it("kill switch rejects every decision at that tick, still one per pair", () => {
    const src = source();
    const { L } = run(src, { killSwitch: (t) => t === at(1, 300) }, 3);
    const k = L.decisions.filter((d) => d.decided_at === at(1, 300));
    expect(k.length).toBe(SNAPS.length * 2 * STRATEGIES.length);
    expect(k.every((d) => L.rejections.get(d.id)?.gate === "kill-switch")).toBe(true);
    passAll(L, src);
  }, 120_000);

  it("data-quality: stale or non-research-valid observations are rejected and not marked", () => {
    const src = source({ tier: (p, k) => (p === 0 && k === 1 ? "sensitivity-only" : "research-valid"), skip: (p, k) => p === 1 && k >= 1 && k <= 2 });
    const { L } = run(src, {}, 4);
    const dq = [...L.rejections.values()].filter((r) => r.gate === "data-quality");
    expect(dq.some((r) => r.detail.includes("sensitivity-only"))).toBe(true);
    expect(dq.some((r) => r.detail.includes("s old"))).toBe(true);
    expect(dq.every((r) => !r.marked)).toBe(true);
    passAll(L, src);
  }, 120_000);

  it("duplicate: a tick with no new observation does not decide the same observation twice", () => {
    const src = source();
    const L = new MemoryLedger();
    const r = new Runner(cfg(), src, L);
    r.tick(at(0, 300)); r.tick(at(0, 600));
    const second = L.decisions.filter((d) => d.decided_at === at(0, 600));
    expect(second.every((d) => L.rejections.get(d.id)?.failing.includes("duplicate"))).toBe(true);
  }, 120_000);

  it("holdout-seal: inside the window only the registered strategy takes decisions", () => {
    const src = source();
    const { L } = run(src, { holdout: { start: at(1), end: at(3), registered: "split-3@1" } }, 4);
    const inside = L.decisions.filter((d) => d.decided_at >= at(1) && d.decided_at < at(3));
    expect(inside.filter((d) => d.strategy !== "split-3@1").every((d) => L.rejections.get(d.id)?.failing.includes("holdout-seal"))).toBe(true);
    expect(inside.filter((d) => d.strategy === "split-3@1").every((d) => !L.rejections.get(d.id)?.failing.includes("holdout-seal"))).toBe(true);
    passAll(L, src);
  }, 120_000);

  it("randomization: propensity is the logging policy's probability of the logged rule", () => {
    const src = source();
    const { L } = run(src, { randomShare: 1 }, 2);
    const taken = L.decisions.filter((d) => d.action === "taken");
    expect(taken.length).toBeGreaterThan(0);
    for (const d of taken) { expect(d.randomized).toBe(true); expect(d.propensity).toBeCloseTo(1 / 3, 12); }
    const { L: L2 } = run(source(), { randomShare: 0.1 }, 2);
    for (const d of L2.decisions.filter((x) => x.action === "taken")) expect(d.propensity).toBeCloseTo(d.logged_rule === d.policy_rule ? 0.9 + 0.1 / 3 : 0.1 / 3, 12);
    const u = Array.from({ length: 2000 }, (_, i) => coin("s", String(i)));
    expect(Math.abs(u.filter((x) => x < 0.1).length / 2000 - 0.1)).toBeLessThan(0.03);
  }, 120_000);

  it("no lookahead: a decision ignores observations available after the tick, and the marker waits for them", () => {
    const src = source({ steps: 4 });
    const L = new MemoryLedger();
    const r = new Runner(cfg(), src, L);
    r.tick(at(0, 300));
    for (const d of L.decisions) if (d.inputs.availableAt) expect(d.inputs.availableAt <= d.decided_at).toBe(true);
    expect(r.mark(at(0, 300))).toBe(0); // nothing after the decision observation is available yet
    expect(r.mark(at(3, 300))).toBeGreaterThan(0);
    passAll(L, src);
  }, 120_000);

  it("depth-drain reads the previous research-valid observation; quorum-guard never decides apart from the liquidity gate", () => {
    const src = source();
    const { L } = run(src, {}, 3);
    const dd = L.decisions.filter((d) => d.strategy === "depth-drain@1" && d.action === "taken");
    expect(dd.length).toBeGreaterThan(0);
    for (const d of dd) {
      if (d.decided_at === at(0, 300)) { expect(d.inputs.prevObservationId).toBeNull(); expect(d.policy_rule).toBe("all-at-once"); }
      else { // the series repeats one state: R_1 did not fall, so the policy waits
        expect(d.inputs.prevObservationId).toBe(d.inputs.observationId! - 1);
        expect(d.inputs.R1Prev).toBe(d.inputs.R1);
        expect(d.policy_rule).toBe("wait-1");
      }
    }
    expect(L.decisions.filter((d) => d.strategy === "wait-one@1" && d.action === "taken").every((d) => d.policy_rule === "wait-1")).toBe(true);
    const g = quorumGuardAgreement(L);
    expect(g.inputs).toBeGreaterThan(0);
    expect(g.guardOnly).toBe(0);
    // quorum-guard takes and rejects exactly where sell-now does, with the same rule
    const by = (sid: string) => L.decisions.filter((d) => d.strategy === sid).map((d) => [d.decided_at, d.candidate_key, d.action, d.policy_rule].join("|"));
    expect(by("quorum-guard@1")).toEqual(by("sell-now@1"));
    passAll(L, src);
  }, 120_000);

  it("the checks catch planted violations", () => {
    const src = source();
    const { L } = run(src, {}, 2);
    const victim = L.decisions.find((d) => d.action === "rejected") ?? L.decisions[0];
    L.decisions.push({ ...L.decisions[0], id: "dup" });
    const rj = [...L.rejections.values()][0];
    if (rj) (rj as any).gate = "because";
    const o = [...L.outcomes.values()].find((x) => x.status === "filled")!;
    o.branches = o.branches.filter((b) => !b.is_control);
    const p = o.paperTrades[0];
    p.sim_json = p.sim_json.replace(/"fillHash":"[0-9a-f]{6}/, '"fillHash":"000000');
    L.rejections.set("planted-eq", { decision_id: "planted-eq", gate: "exit-quorum", detail: "Q 1 < floor 2", failing: ["exit-quorum"], marked: false });
    const c = Object.fromEntries(checkLedger(L, src).map((x) => [x.id, x.pass]));
    expect(c).toMatchObject({ L1: false, L4: false, L6: false, L7: false });
    if (rj) expect(c.L2).toBe(false);
    expect(victim).toBeTruthy();
  }, 120_000);
});

describe("Undertow runner: gates over a day, atomic writes, design", () => {
  it("risk-limit: the default cap does not bind at the 30-minute cadence; the old cap (24 per pool-day) rejected from the 13th tick", () => {
    const src = source({ steps: 14 });
    const ticks = (over: Partial<RunnerConfig>) => { const L = new MemoryLedger(); const r = new Runner(cfg(over), src, L); for (let k = 0; k < 14; k++) r.tick(at(k, 300)); return { L, r }; };
    const { L, r } = ticks({});
    expect(r.cfg.riskMaxTakenPerPoolDay).toBe(96);
    expect([...L.rejections.values()].filter((x) => x.failing.includes("risk-limit"))).toEqual([]);
    const old = ticks({ riskMaxTakenPerPoolDay: 24 }).L;
    const risk = old.decisions.filter((d) => old.rejections.get(d.id)?.gate === "risk-limit");
    expect(risk.length).toBeGreaterThan(0);
    expect(risk.every((d) => d.decided_at >= at(12, 300))).toBe(true);
    // taken decisions of the same tick count: with a cap of 1 the second size of a pool is rejected in the same tick
    const one = ticks({ riskMaxTakenPerPoolDay: 1 }).L;
    for (const sk of STRATEGIES.map((x) => `${x.id}@${x.version}`)) for (const pool of SNAPS.map((x) => x.pool))
      expect(one.decisions.filter((d) => d.strategy === sk && d.pool === pool && d.action === "taken").length).toBeLessThanOrEqual(1);
  }, 120_000);

  it("a tick is written whole, with its audit link, or not at all", () => {
    const store = new Store(":memory:", { commit: "test" });
    const runId = store.beginRun("runner", null, "run-atomic");
    store.registerExperiment({ id: "exp-seller-1", design: {} }, { source: "runner", run_id: runId });
    const empty = new MemorySource(); // no observation of any pool: every decision is a data-quality rejection
    class Dying extends StoreLedger { n = 0; addDecision(d: DecisionRow, r: RejectionRow | null) { if (++this.n === 10) throw new Error("process died"); super.addDecision(d, r); } }
    const prov = { source: "runner", run_id: runId };
    expect(() => new Runner(cfg({ runId }), empty, new Dying(store, prov)).tick(at(0, 300))).toThrow(/process died/);
    expect(store.ledgerChecks()).toMatchObject({ ticks: 0, decisions: 0 });
    new Runner(cfg({ runId }), empty, new StoreLedger(store, prov)).tick(at(0, 300));
    expect(store.ledgerChecks()).toMatchObject({ ticks: 1, decisions: SNAPS.length * 2 * STRATEGIES.length, tickGaps: 0, rejectionGaps: 0, foreignDecisions: 0 });
    const v = store.verifyAudit();
    expect(v.ok).toBe(true);
    expect(v.uncovered).toEqual({});
    expect((store.db.prepare("SELECT count(*) AS n FROM audit_log WHERE row_key = 'runner-tick'").get() as any).n).toBe(1);
  }, 120_000);

  it("the registered design holds every resolved setting; a strategy may only choose a registered exit rule", () => {
    const r = new Runner(cfg(), source({ steps: 1 }), new MemoryLedger());
    const d = r.design();
    expect(d.config).toMatchObject({ experimentId: "exp-seller-1", seed: "seed-1", randomShare: 0.1, markShare: 0.25, liquidityShareOfR1: 0.25, riskMaxTakenPerPoolDay: 96, budgetMaxTakenPerTick: 500, horizonObs: 3, maxMarkWaitSec: 14400, maxStalenessSec: 2100, eps: 0.05, latencySec: 2 });
    expect(d.strategies.map((x) => `${x.id}@${x.version}`)).toEqual(STRATEGIES.map((x) => `${x.id}@${x.version}`));
    const rogue = { ...STRATEGIES[0], id: "rogue", choose: () => "hold-forever" };
    expect(() => new Runner(cfg({ strategies: [rogue] }), source({ steps: 1 }), new MemoryLedger()).tick(at(0, 300))).toThrow(/not a registered exit rule/);
  }, 120_000);
});

describe("Undertow runner: run independence", () => {
  it("randomization and marking do not depend on the run id", () => {
    const pick = (L: MemoryLedger) => L.decisions.map((d) => [d.decided_at, d.strategy, d.candidate_key, d.action, d.logged_rule, d.randomized, d.propensity, L.rejections.get(d.id)?.marked ?? null].join("|"));
    const a = run(source(), { runId: "run-a", randomShare: 0.5 }, 2).L, b = run(source(), { runId: "run-b", randomShare: 0.5 }, 2).L;
    expect(pick(a)).toEqual(pick(b));
    expect(a.hash()).not.toBe(b.hash()); // ids differ (they carry the run), choices do not
  }, 120_000);
});
