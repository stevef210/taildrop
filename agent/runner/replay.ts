/**
 * Replay the runner over a COPY of an Undertow store: ticks every 30 min, then the Phase 4 ledger checks.
 *
 *   npx tsx agent/runner/replay.ts --copy-from <live.sqlite> --store <copy.sqlite> [--from ISO] [--to ISO]
 *        [--offset-min 20] [--seed s] [--pools agent/watchlists/phase1-soak.json] [--twice] [--out result.json]
 *
 * --copy-from makes the copy with VACUUM INTO from a read-only connection (safe while the observer writes).
 * The runner never opens the live file for writing. The ledger is in memory: the store has no ledger tables yet.
 * Paper only; the outcomes are simulated and are not evidence of real profitability.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../store/db.js";
import { checkLedger, ledgerSummary } from "./checks.js";
import { MemoryLedger } from "./ledger.js";
import { Runner } from "./runner.js";
import { StoreSource } from "./source.js";
import { STRATEGIES } from "./strategies.js";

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

function once() {
  const L = new MemoryLedger();
  const r = new Runner({ runId: "replay", experimentId: "exp-seller-execution-1", seed: arg("--seed", "undertow-phase4")!, pools, strategies: STRATEGIES }, source, L);
  const t0 = performance.now();
  for (const t of ticks) { r.tick(t); r.mark(t); }
  return { L, ms: performance.now() - t0 };
}
const a = once();
const checks = checkLedger(a.L, source);
const result: any = {
  store: path.basename(storePath), from, to, ticks: ticks.length, pools: pools.length, strategies: STRATEGIES.map((s) => `${s.id}@${s.version}`),
  summary: ledgerSummary(a.L), ms: Math.round(a.ms), ledgerHash: a.L.hash(),
  checks: checks.map(({ examples, ...c }) => ({ ...c, examples })),
};
if (has("--twice")) { const b = once(); result.secondHash = b.L.hash(); result.deterministic = b.L.hash() === result.ledgerHash; }
const out = arg("--out");
if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 1)); }
console.log(JSON.stringify(result, null, 2));
process.exit(checks.every((c) => c.pass) && result.deterministic !== false ? 0 : 1);
