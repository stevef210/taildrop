/**
 * Undertow hypotheses and detectors CLI (Phase 5). Paper only, local only; no network.
 *
 *   npx tsx agent/hypotheses/cli.ts templates                    each template's checker verdict against the store's registry
 *   npx tsx agent/hypotheses/cli.ts detect [--as-of <iso>]       run the detectors at one time (default now); dry run
 *   npx tsx agent/hypotheses/cli.ts scan [--from <iso>] [--to <iso>]   detect at every stored read (backfill); dry run
 *        add --write to detect or scan: store the anomalies and propose the drafts they lead to
 *   npx tsx agent/hypotheses/cli.ts propose-templates --write    propose every template not proposed yet (origin research-note)
 *   npx tsx agent/hypotheses/cli.ts register <draft-id> [--outcome-from <iso>] [--development-days 14] [--holdout-days 7]
 *   npx tsx agent/hypotheses/cli.ts advance                      'testing' for hypotheses whose first outcome window opened
 *   npx tsx agent/hypotheses/cli.ts status                       drafts, statuses, trial counts per family
 *   npx tsx agent/hypotheses/cli.ts check                        Phase 5 acceptance: prereg hash before the first outcome window; exit 1 on a gap
 *   npx tsx agent/hypotheses/cli.ts leakage [--sample <n>]       I2 leakage test of the detectors on a VACUUM INTO copy of the store
 *
 * --db <file> picks the store (default agent/data/undertow.sqlite or UNDERTOW_DB). Writing to a soak store
 * (undertow-soak*.sqlite) is refused: test on a copy (`leakage` makes its own).
 */
import path from "node:path";
import { defaultDbPath, openStore, type Prov } from "../store/db.js";
import { catalogFromStore } from "./catalog.js";
import { checkDraft } from "./checker.js";
import { detect, draftFromCandidates, proposeTemplates, scan } from "./pipeline.js";
import { familyTrials, passedContent, preregChecks, registerHypothesis, startTesting } from "./registry.js";
import { leakageCheck } from "./leakage.js";
import { TEMPLATES } from "./templates.js";
import { LLM_DRAFTING } from "./llm.js";

const args = process.argv.slice(2);
const val = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && !["--write"].includes(args[i - 1])));
const cmd = pos[0];
const file = val("db") ?? defaultDbPath();
const write = args.includes("--write") || ["register", "advance"].includes(cmd);
const out = (x: unknown) => console.log(JSON.stringify(x, null, 2));

if (cmd === "leakage") {
  const r = leakageCheck(file, { sample: Number(val("sample") ?? 1) });
  out(r);
  if (!r.ok) process.exitCode = 1;
  process.exit();
}
if (write && /^undertow-soak/.test(path.basename(file))) {
  console.error(`refusing to write to the soak store ${file}: run on a VACUUM INTO copy`);
  process.exit(2);
}

const store = openStore(file);
const catalog = catalogFromStore(store.db);
let runId: string | null = null;
const prov = (): Prov => { if (!runId) runId = store.beginRun("hypotheses", { cmd, args }); return { source: "agent", run_id: runId }; };
const finish = () => { if (runId) { store.auditBatch(`hypotheses-${cmd}`, { run_id: runId }); store.endRun(runId, "ok"); } };
const brief = (r: ReturnType<typeof detect>) => ({
  asOf: r.asOf, pools: r.pools, candidates: r.candidates.length, skipped: r.skipped,
  byDetector: Object.fromEntries([...new Set(r.candidates.map((c) => c.detector))].map((d) => [d, r.candidates.filter((c) => c.detector === d).length])),
  hits: r.candidates.slice(-20).map((c) => ({ detector: c.detector, pool: c.pool, asOf: c.asOf, score: Number(c.score.toFixed(4)), summary: c.summary })),
});

try {
  if (cmd === "templates") {
    const existing = passedContent(store);
    out(TEMPLATES.map((t) => { const r = checkDraft(t.make("research-note"), { catalog, existing }); return { template: `${t.id}@${t.version}`, verdict: r.verdict, issues: r.issues }; }));
  } else if (cmd === "detect" || cmd === "scan") {
    const r = cmd === "detect"
      ? detect(store, { asOf: new Date(val("as-of") ?? Date.now()).toISOString(), catalog })
      : scan(store, { catalog, from: val("from"), to: val("to") });
    const res: any = brief(r);
    if (cmd === "scan") res.reads = (r as any).reads;
    if (write) res.drafts = draftFromCandidates(store, r.candidates, catalog, prov()).map((d) => ({ template: d.template, hits: d.anomalies, skipped: d.skipped, draft: d.proposal?.id, verdict: d.proposal?.verdict, issues: d.proposal?.issues }));
    out(res);
  } else if (cmd === "propose-templates") {
    if (!write) { console.error("propose-templates writes drafts: add --write"); process.exitCode = 2; }
    else out(proposeTemplates(store, catalog, prov()).map((d) => ({ template: d.template, skipped: d.skipped, draft: d.proposal?.id, verdict: d.proposal?.verdict, issues: d.proposal?.issues })));
  } else if (cmd === "register") {
    const draft = pos[1];
    if (!draft) { console.error("register <draft-id>"); process.exitCode = 2; }
    else out(registerHypothesis(store, draft, catalog, {
      outcomeFrom: val("outcome-from") && new Date(val("outcome-from")!).toISOString(),
      developmentDays: val("development-days") ? Number(val("development-days")) : undefined, holdoutDays: val("holdout-days") ? Number(val("holdout-days")) : undefined,
    }, prov()));
  } else if (cmd === "advance") {
    out({ testing: startTesting(store, prov()) });
  } else if (cmd === "status") {
    out({
      store: file, schema: store.schemaVersion(), llmDrafting: LLM_DRAFTING,
      drafts: store.db.prepare("SELECT draft_id, hypothesis_id, family, origin, template, verdict, status, status_at, outcome_from FROM hypothesis_status ORDER BY proposed_at").all(),
      families: familyTrials(store), anomalies: store.db.prepare("SELECT detector, count(*) AS n, max(as_of) AS last FROM anomalies GROUP BY detector").all(),
    });
  } else if (cmd === "check") {
    const r = preregChecks(store);
    out(r);
    if (!r.ok) process.exitCode = 1;
  } else {
    console.error("commands: templates | detect [--as-of <iso>] [--write] | scan [--from] [--to] [--write] | propose-templates --write | register <draft-id> | advance | status | check | leakage [--sample n]");
    process.exitCode = 2;
  }
  finish();
} catch (e) {
  if (runId) store.endRun(runId, "failed", { error: String((e as Error).message) });
  throw e;
} finally {
  store.close();
}
