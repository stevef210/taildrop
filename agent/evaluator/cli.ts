/**
 * Run the independent evaluator on a ledger (a COPY of the store; the evaluator opens it read-only anyway).
 *
 *   npx tsx agent/evaluator/cli.ts --ledger <copy.sqlite> --records <evaluations.sqlite>
 *        [--experiment exp-seller-execution-1] [--from ISO] [--to ISO] [--as-of ISO] [--unit day|token-group-day|...]
 *        [--seed s] [--json out.json] [--seal id,startISO,endISO] [--read-holdout id]
 *
 * Writes one evaluation record per (policy, window) into --records (append-only, separate from the ledger), checks
 * that the ledger file is byte-identical afterwards, and prints a summary. --seal registers a holdout window (it must
 * start after the as-of time); --read-holdout evaluates a sealed holdout once, after it has ended, and logs the read.
 * Paper only: simulated outcomes, not evidence of real profitability.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, DISCLAIMER, evaluateWindow, type EvalConfig, type EvaluationRecord, type Window } from "./evaluate.js";
import { evaluatorCodeHash } from "./hash.js";
import { isoTime, openLedgerReadOnly, readLedger } from "./read-ledger.js";
import { RecordStore } from "./record-store.js";
import type { UnitKind } from "./tasks.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const fileHash = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");

const ledgerPath = arg("--ledger");
const recordsPath = arg("--records");
if (!ledgerPath || !recordsPath) throw new Error("--ledger <copy.sqlite> and --records <evaluations.sqlite> are required");
if (path.resolve(ledgerPath) === path.resolve(recordsPath)) throw new Error("--records must be a separate file: the evaluator never writes the ledger");

const before = fileHash(ledgerPath);
const db = openLedgerReadOnly(ledgerPath);
const experimentId = arg("--experiment", "exp-seller-execution-1")!;
// the cutoff is applied while reading: nothing decided or marked after it reaches the evaluation
const read = readLedger(db, { experimentId, asOf: arg("--as-of") });
db.close();

const asOf = read.asOf;
if (!asOf) throw new Error("the ledger has no ticks; pass --as-of");
const codeHash = evaluatorCodeHash();
const store = new RecordStore(recordsPath);
const seal = arg("--seal");
if (seal) {
  const [id, start, end] = seal.split(",");
  store.seal({ id, experimentId, start: isoTime(start, "holdout start"), end: isoTime(end, "holdout end") }, asOf);
  console.log(`sealed holdout ${id} [${start}, ${end}) at ${asOf}`);
}
const cfg: EvalConfig = {
  ...DEFAULT_CONFIG, experimentId, asOf, holdouts: store.seals().filter((h) => h.experimentId === experimentId),
  ...(arg("--unit") ? { unitKind: arg("--unit") as UnitKind } : {}), ...(arg("--seed") ? { seed: arg("--seed")! } : {}),
};
const strategies = read.strategies;
const first = read.tasks[0]?.decidedAt ?? asOf;
let records: EvaluationRecord[];
const holdoutId = arg("--read-holdout");
if (holdoutId) {
  records = store.readHoldoutOnce(holdoutId, asOf, codeHash, (h) => evaluateWindow(read.tasks, strategies, { kind: "holdout", id: h.id, start: h.start, end: h.end }, cfg, codeHash));
} else {
  const dayAfter = new Date(Date.parse(`${asOf.slice(0, 10)}T00:00:00.000Z`) + 86400_000).toISOString();
  const w: Window = { kind: "development", id: "dev", start: isoTime(arg("--from", `${first.slice(0, 10)}T00:00:00.000Z`)!, "--from"), end: isoTime(arg("--to", dayAfter)!, "--to") };
  records = evaluateWindow(read.tasks, strategies, w, cfg, codeHash);
}
let written = 0;
for (const r of records) if (store.write(r)) written++;
store.close();
const after = fileHash(ledgerPath);
if (after !== before) throw new Error("the ledger file changed during evaluation");

const out = arg("--json");
if (out) fs.writeFileSync(out, JSON.stringify({ ledger: path.basename(ledgerPath), ledgerSha256: before, asOf, codeHash, read: { ...read, tasks: read.tasks.length }, records }, null, 2) + "\n");

const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? "–" : Number.isFinite(x) ? x.toFixed(d) : String(x));
console.log(`ledger ${path.basename(ledgerPath)} (sha256 ${before.slice(0, 12)}…, unchanged), as of ${asOf}, evaluator ${codeHash.slice(0, 12)}…`);
console.log(`${read.rows.decisions} decisions, ${read.rows.outcomes} marked, ${read.rows.branches} branches read → ${read.tasks.length} tasks; ${written} new record(s) in ${path.basename(recordsPath)}`);
if (read.afterAsOf.decisions || read.afterAsOf.outcomes) console.log(`after the as-of time (not read): ${read.afterAsOf.decisions} decision(s); ${read.afterAsOf.outcomes} outcome(s) marked later, read as pending`);
console.log("| policy | unit | complete units | provisional | complete tasks | pending | coverage | estimate bps | CS | descriptive task mean bps | verdict |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of records) console.log(`| ${r.policy} | ${r.units.kind} | ${r.units.complete} | ${r.units.provisional} | ${r.units.tasks} | ${r.missing.pending} | ${r.missing.coverage === null ? "–" : (100 * r.missing.coverage).toFixed(1) + " %"} | ${f(r.estimate.unitWeightedBps)} | [${f(r.intervals.cs?.lo)}, ${f(r.intervals.cs?.hi)}] | ${f(r.estimate.descriptiveTaskMeanBps)} | ${r.verdict} |`);
for (const r of records) console.log(`- ${r.policy}: ${r.verdictReasons.join("; ")}`);
console.log(DISCLAIMER);
