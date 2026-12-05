/**
 * Replay the runner over a COPY of an Undertow store: ticks every 30 min, then the Phase 4 ledger checks.
 *
 *   npx tsx agent/runner/replay.ts --copy-from <live.sqlite> --store <copy.sqlite> [--from ISO] [--to ISO]
 *        [--offset-min 20] [--seed s] [--pools agent/watchlists/phase1-soak.json] [--twice] [--ledger memory|store] [--out result.json]
 *
 * --copy-from makes the copy with VACUUM INTO from a read-only connection (safe while the observer writes).
 * The runner never opens the live file. Opening the copy migrates it to the current schema.
 * --ledger store writes the ledger into the copy (migration 4 and 5 tables) under a "runner" run, with an audit batch after
 * every tick and mark, then reports Store.ledgerChecks(), verify-audit, and whether the decisions equal a
 * memory-only run's (same ledger hash). Default: memory.
 * Paper only; the outcomes are simulated and are not evidence of real profitability.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../store/db.js";
import { checkLedger, ledgerSummary, quorumGuardAgreement } from "./checks.js";
import { MemoryLedger } from "./ledger.js";
import { Runner, type RunnerConfig } from "./runner.js";
import { StoreSource } from "./source.js";
import { STRATEGIES } from "./strategies.js";
import { MirroredStoreLedger } from "./store-ledger.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const has = (k: string) => process.argv.includes(k);

const storePath = arg("--store");
if (!storePath) throw new Error("--store <copy.sqlite> is required");
const live = arg("--copy-from");
if (live) {
  if (path.resolve(live) === path.resolve(storePath)) throw new Error("--store must be a copy, not the live file");
  if (fs.existsSync(storePath)) fs.rmSync(storePath);
  const src = new DatabaseSync(live, { readOnly: true });
  src.exec(`VACUUM INTO '${path.resolve(storePath).replace(/'/g, "''")}'`);
  src.close();
}
const store = openStore(storePath, { commit: "replay" });
const source = new StoreSource(store);
const wl = JSON.parse(fs.readFileSync(arg("--pools", "agent/watchlists/phase1-soak.json")!, "utf8"));
const pools: string[] = (wl.pools ?? wl).map((p: any) => (typeof p === "string" ? p : p.address ?? p.pool));
const span = store.db.prepare("SELECT min(available_at) AS a, max(available_at) AS b FROM observations WHERE kind = 'pool-snapshot'").get() as any;
const from = arg("--from", span.a)!, to = arg("--to", span.b)!;
const offsetMin = Number(arg("--offset-min", "20"));

/** tick times at :offset and :offset+30 between from and to */
const ticks: string[] = [];
for (let t = Math.floor(Date.parse(from) / 1_800_000) * 1_800_000 + (offsetMin % 30) * 60_000; t <= Date.parse(to); t += 1_800_000) if (t >= Date.parse(from)) ticks.push(new Date(t).toISOString());

// -2: the design changed (sell-now-control, wait-one@1, depth-drain@1, margin-split@1); a design never changes under an id
const runCfg: RunnerConfig = { runId: "replay", experimentId: "exp-seller-execution-2", seed: arg("--seed", "undertow-phase4")!, pools, strategies: STRATEGIES };
function once() {
  const L = new MemoryLedger();
  const r = new Runner(runCfg, source, L);
  const t0 = performance.now();
  for (const t of ticks) { r.tick(t); r.mark(t); }
  return { L, ms: performance.now() - t0 };
}
const a = once();
const checks = checkLedger(a.L, source);
const result: any = {
  store: path.basename(storePath), from, to, ticks: ticks.length, pools: pools.length, strategies: STRATEGIES.map((s) => `${s.id}@${s.version}`),
  summary: ledgerSummary(a.L), quorumGuard: quorumGuardAgreement(a.L), ms: Math.round(a.ms), ledgerHash: a.L.hash(),
  checks: checks.map(({ examples, ...c }) => ({ ...c, examples })),
};
if (has("--twice")) { const b = once(); result.secondHash = b.L.hash(); result.deterministic = b.L.hash() === result.ledgerHash; }
let storeOk = true;
if (arg("--ledger", "memory") === "store") {
  const runId = store.beginRun("runner", { replay: true, from, to, ticks: ticks.length });
  const prov = { source: "runner", run_id: runId };
  const design = {
    family: "seller-execution", seed: runCfg.seed, pools, defaults: "agent/runner/runner.ts RunnerConfig defaults",
    strategies: STRATEGIES.map((s) => ({ id: s.id, version: s.version, role: s.role, description: s.description, hypothesis: s.hypothesis ?? null, falsifier: s.falsifier ?? null, exitQuorumFloor: s.exitQuorumFloor })),
    control: "sell-now-control: an immediate sale of the whole size on the decision observation",
    estimand: "execution advantage against the sell-now control, in quote units per decision observation (spec §7.1)",
  };
  store.registerExperiment({ id: runCfg.experimentId, design }, prov);
  const SL = new MirroredStoreLedger(store, prov);
  const r = new Runner({ ...runCfg, runId }, source, SL);
  const t0 = performance.now();
  for (const t of ticks) { r.tick(t); SL.closeBatch("runner-tick", { t }); r.mark(t); SL.closeBatch("runner-mark", { t }); }
  store.endRun(runId, "ok", ledgerSummary(SL.mirror));
  const audit = store.verifyAudit();
  const lc = store.ledgerChecks();
  const mirrorChecks = checkLedger(SL.mirror, source, { replay: false });
  // the store run has its own run id in tick ids: compare decisions by (tick time, strategy, candidate, action, rule, propensity)
  const sig = (L: MemoryLedger) => L.decisions.map((d) => [d.decided_at, d.strategy, d.candidate_key, d.action, d.logged_rule, d.propensity, L.rejections.get(d.id)?.gate ?? null, L.outcomes.get(d.id)?.paperTrades.length ?? null].join("|")).join("\n");
  result.storeLedger = {
    runId, ms: Math.round(performance.now() - t0), ledgerChecks: lc, verifyAudit: { ok: audit.ok, links: audit.links, problems: audit.problems.slice(0, 5), uncovered: audit.uncovered },
    mirrorChecks: mirrorChecks.map((c) => `${c.id} ${c.pass ? "pass" : "FAIL"} ${c.checked}`), sameDecisionsAsMemoryRun: sig(SL.mirror) === sig(a.L),
  };
  storeOk = audit.ok && !Object.keys(audit.uncovered).length && lc.tickGaps + lc.controlGaps + lc.rejectionGaps + lc.propensityGaps === 0 && mirrorChecks.every((c) => c.pass) && result.storeLedger.sameDecisionsAsMemoryRun;
}
const out = arg("--out");
if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 1)); }
console.log(JSON.stringify(result, null, 2));
process.exit(checks.every((c) => c.pass) && result.deterministic !== false && storeOk ? 0 : 1);
