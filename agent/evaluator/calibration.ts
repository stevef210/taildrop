/**
 * Calibration and power of the evaluator by simulation (the numbers in agent/evaluator/README.md and the tests).
 *
 *   auditCalibration     the audit's pseudoreplication design: N observations × m correlated outcomes, zero edge.
 *                        Naive per-outcome test vs the evaluator's per-observation aggregation, fixed-n and under
 *                        continuous peeking, and the confidence sequence.
 *   pipelineCalibration  the whole evaluator (evaluatePolicy) on ledger-shaped synthetic Tasks with a known edge:
 *                        false-positive rate at zero edge, power at a planted edge.
 *
 *   npx tsx agent/evaluator/calibration.ts [--quick] [--out agent/evaluator/results/calibration.json]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asymptoticCS, csExcludesZero, peekingFirstRejection } from "./cs.js";
import { DEFAULT_CONFIG, dayLooks, evaluatePolicy, type EvalConfig } from "./evaluate.js";
import { Rng, clusterBootstrap, tQuantile, tTest } from "./stats.js";
import { DEFAULT_SYN, auditDataset, ledgerTasks, synAsOf, type LedgerSynOptions } from "./synthetic.js";
import { strategyPolicy, tokenGroups, type UnitKind } from "./tasks.js";

export interface Rate { rejections: number; runs: number; rate: number; mcSe: number }
const rate = (k: number, n: number): Rate => ({ rejections: k, runs: n, rate: k / n, mcSe: Math.sqrt(((k / n) * (1 - k / n)) / n) });

const critCache = new Map<string, number>();
const crit = (alpha: number) => (df: number) => {
  const k = `${alpha}|${df}`;
  if (!critCache.has(k)) critCache.set(k, tQuantile(1 - alpha / 2, df));
  return critCache.get(k)!;
};

export interface AuditCalibration {
  design: { datasets: number; nObs: number; m: number; icc: number; effect: number; alpha: number; looksFrom: number };
  naivePerOutcome: Rate;
  perObservationT: Rate;
  perObservationBootstrap: Rate;
  perObservationPeekingT: Rate;
  perObservationCS: Rate;
}

/** The audit's design. `effect` in sd units of one outcome (0: null). Bootstrap on the first `bootDatasets`. */
export function auditCalibration(o: { datasets: number; nObs?: number; m?: number; icc?: number; effect?: number; alpha?: number; seed?: string; bootDatasets?: number; bootReps?: number }): AuditCalibration {
  const nObs = o.nObs ?? 100, m = o.m ?? 24, icc = o.icc ?? 0.95, effect = o.effect ?? 0, alpha = o.alpha ?? 0.05;
  const rng = new Rng(o.seed ?? "audit-calibration");
  const bootN = Math.min(o.datasets, o.bootDatasets ?? 500);
  let naive = 0, perObs = 0, boot = 0, peek = 0, cs = 0;
  const c = crit(alpha);
  const looksFrom = 20;
  for (let r = 0; r < o.datasets; r++) {
    const ds = auditDataset(rng, { nObs, m, icc, effect });
    const flat = new Float64Array(nObs * m);
    const means = new Float64Array(nObs);
    ds.forEach((row, i) => { let s = 0; row.forEach((v, j) => { flat[i * m + j] = v; s += v; }); means[i] = s / m; });
    if (tTest(flat, alpha).p < alpha) naive++;
    if (tTest(means, alpha).p < alpha) perObs++;
    if (r < bootN) { const b = clusterBootstrap(means, null, rng, o.bootReps ?? 1000, alpha); if (b.lo > 0 || b.hi < 0) boot++; }
    if (peekingFirstRejection(means, c, looksFrom) !== null) peek++;
    if (csExcludesZero(asymptoticCS(means, { alpha, tStar: nObs, minUnits: looksFrom }))) cs++;
  }
  return {
    design: { datasets: o.datasets, nObs, m, icc, effect, alpha, looksFrom },
    naivePerOutcome: rate(naive, o.datasets), perObservationT: rate(perObs, o.datasets), perObservationBootstrap: rate(boot, bootN),
    perObservationPeekingT: rate(peek, o.datasets), perObservationCS: rate(cs, o.datasets),
  };
}

export interface PipelineCalibration {
  scenario: string;
  synthetic: Partial<LedgerSynOptions>;
  policy: string;
  units: { kind: UnitKind; perDataset: number };
  /** every task as an independent replicate (what the audit warned about) */
  naivePerTask: Rate;
  /** the CS with decision observations as units (anticonservative: overlapping horizons, shared state) */
  observationUnitCS: Rate;
  /** the CS with token-group × day units (anticonservative when all pools share a daily shock) */
  tokenGroupDayCS: Rate;
  /** fixed-n t on the primary unit values, looked at once at the end */
  unitFixedN: Rate;
  /** cluster bootstrap over primary units, once at the end */
  unitBootstrap: Rate;
  /** fixed-n t on primary unit values, looked at after every day (a daily dashboard) */
  unitPeekingDaily: Rate;
  /** the go/no-go verdict: the confidence sequence on primary units, looked at after every day */
  verdict: Rate;
  meanEstimateBps: number;
  meanIpsNoiseRatio: number | null;
}

/**
 * Run the evaluator on `datasets` synthetic ledgers. A "rejection" is any non-null result (either sign).
 * alpha = 0.05 per policy (familySize 1), so the rates read against the nominal 5 %.
 */
export function pipelineCalibration(o: { scenario: string; datasets: number; synthetic: Partial<LedgerSynOptions>; policy?: string; seed?: string; bootstrapReps?: number }): PipelineCalibration {
  const policy = strategyPolicy(o.policy ?? "split-3@1");
  const rng = new Rng(`${o.seed ?? "pipeline-calibration"}|${o.scenario}`);
  const cfg: EvalConfig = { ...DEFAULT_CONFIG, experimentId: DEFAULT_SYN.experimentId, asOf: synAsOf(o.synthetic), bootstrapReps: o.bootstrapReps ?? 400, relabelReps: 0 };
  const w = { kind: "development" as const, id: "calibration", start: "2000-01-01", end: "2100-01-01" };
  let naive = 0, obsCs = 0, tgdCs = 0, fixed = 0, boot = 0, peek = 0, verdict = 0, sumEst = 0, sumIps = 0, nIps = 0, perDataset = 0;
  const c = crit(cfg.alpha);
  const excl = (r: { lo: number; hi: number } | null | undefined) => !!r && (r.lo > 0 || r.hi < 0);
  for (let r = 0; r < o.datasets; r++) {
    const tasks = ledgerTasks(rng, o.synthetic);
    const rec = evaluatePolicy(policy, w, cfg, { tasks, groups: tokenGroups(tasks), familySize: 1, codeHash: "calibration" });
    perDataset = rec.units.complete;
    if (excl(rec.intervals.naivePerTask)) naive++;
    if (rec.sensitivity.observation?.excludesZero) obsCs++;
    if (rec.sensitivity["token-group-day"]?.excludesZero) tgdCs++;
    if (excl(rec.intervals.fixedN)) fixed++;
    if (excl(rec.intervals.bootstrap)) boot++;
    // a daily dashboard of the fixed-n test: look after each day's units
    const looks = dayLooks(rec.unitSeries.map((u) => u.day));
    let s = 0, s2 = 0, hit = false;
    rec.unitSeries.forEach((u, i) => {
      s += u.value; s2 += u.value * u.value; const t = i + 1;
      if (hit || !looks.has(t) || t < cfg.minUnits) return;
      const mm = s / t, vv = Math.max(0, (s2 - t * mm * mm) / (t - 1));
      if (vv > 0 && Math.abs(mm) / Math.sqrt(vv / t) > c(t - 1)) hit = true;
    });
    if (hit) peek++;
    if (rec.verdict === "evidence-of-advantage" || rec.verdict === "evidence-of-disadvantage") verdict++;
    sumEst += rec.estimate.unitWeightedBps ?? 0;
    if (rec.ips) { sumIps += rec.ips.noiseRatio; nIps++; }
  }
  return {
    scenario: o.scenario, synthetic: o.synthetic, policy: policy.id, units: { kind: cfg.unitKind, perDataset },
    naivePerTask: rate(naive, o.datasets), observationUnitCS: rate(obsCs, o.datasets), tokenGroupDayCS: rate(tgdCs, o.datasets),
    unitFixedN: rate(fixed, o.datasets), unitBootstrap: rate(boot, o.datasets), unitPeekingDaily: rate(peek, o.datasets), verdict: rate(verdict, o.datasets),
    meanEstimateBps: sumEst / o.datasets, meanIpsNoiseRatio: nIps ? sumIps / nIps : null,
  };
}

/** The scenarios of the calibration table. `quick` shrinks the panel for the unit tests. */
export function scenarios(quick: boolean): Array<{ scenario: string; synthetic: Partial<LedgerSynOptions> }> {
  const base: Partial<LedgerSynOptions> = quick ? { pools: 10, sharedTokens: [[0, 1]], obsPerDay: 12, sizes: 1, days: 30 } : { obsPerDay: 12, sizes: 1, days: 30 };
  return [
    { scenario: "null", synthetic: { ...base } },
    { scenario: "null, no persistent pool effects", synthetic: { ...base, poolSd: 0 } },
    { scenario: "null, fat tails (t3 noise)", synthetic: { ...base, tailDf: 3, noiseSd: 40 } },
    { scenario: "null, market-wide daily shock (sd 10 bps)", synthetic: { ...base, marketDaySd: 10 } },
    { scenario: "null, 60 days (more daily looks)", synthetic: { ...base, days: 60 } },
    { scenario: "planted edge 3 bps", synthetic: { ...base, edgeBps: { "split-3": 3 } } },
    { scenario: "planted edge 6 bps", synthetic: { ...base, edgeBps: { "split-3": 6 } } },
    { scenario: "planted edge 10 bps", synthetic: { ...base, edgeBps: { "split-3": 10 } } },
    { scenario: "planted edge 6 bps, 60 days", synthetic: { ...base, days: 60, edgeBps: { "split-3": 6 } } },
  ];
}

const pct = (r: Rate) => `${(100 * r.rate).toFixed(2)} % (± ${(100 * r.mcSe).toFixed(2)})`;

export function markdownTables(audit: AuditCalibration, pipe: PipelineCalibration[]): string {
  const a = audit;
  const lines = [
    `Audit design: ${a.design.datasets} zero-edge datasets, ${a.design.nObs} observations × ${a.design.m} outcomes, intra-observation correlation ${a.design.icc}, nominal α = ${a.design.alpha}. Rates ± one Monte Carlo standard error.`,
    "",
    "| Test | Observed false-positive rate |",
    "|---|---|",
    `| Naive: every outcome independent (t-test on ${a.design.nObs * a.design.m}) | ${pct(a.naivePerOutcome)} |`,
    `| Evaluator: per-observation means, fixed-n t-test | ${pct(a.perObservationT)} |`,
    `| Evaluator: per-observation cluster bootstrap (${a.perObservationBootstrap.runs} datasets) | ${pct(a.perObservationBootstrap)} |`,
    `| Per-observation fixed-n t-test, looked at after every observation from ${a.design.looksFrom} | ${pct(a.perObservationPeekingT)} |`,
    `| Evaluator go/no-go: confidence sequence, looked at after every observation from ${a.design.looksFrom} | ${pct(a.perObservationCS)} |`,
    "",
    `Whole evaluator on ledger-shaped synthetic data (policy split-3@1, α = 0.05 per policy, ${pipe[0]?.naivePerTask.runs ?? 0} datasets per row; a rejection is a non-null result of either sign).`,
    "",
    "Day = the primary unit (all pools on one UTC day). Rows with a planted edge report power; the others, false positives.",
    "",
    "| Scenario | Day units | Naive per task | CS, observation units | CS, token-group-day units | Day fixed-n t (one look) | Day cluster bootstrap (one look) | Day fixed-n t, daily looks | **Go/no-go: day CS, daily looks** |",
    "|---|---|---|---|---|---|---|---|---|",
    ...pipe.map((p) => `| ${p.scenario} | ${p.units.perDataset} | ${pct(p.naivePerTask)} | ${pct(p.observationUnitCS)} | ${pct(p.tokenGroupDayCS)} | ${pct(p.unitFixedN)} | ${pct(p.unitBootstrap)} | ${pct(p.unitPeekingDaily)} | **${pct(p.verdict)}** |`),
  ];
  return lines.join("\n");
}

// ---------- script ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const quick = process.argv.includes("--quick");
  const outArg = process.argv.indexOf("--out");
  const out = outArg >= 0 ? process.argv[outArg + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "results", "calibration.json");
  const t0 = performance.now();
  const audit = auditCalibration({ datasets: 5000, seed: "audit-calibration" });
  const pipe = scenarios(quick).map((s) => pipelineCalibration({ ...s, datasets: quick ? 100 : 400, seed: "pipeline-calibration" }));
  const md = markdownTables(audit, pipe);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ quick, audit, pipeline: pipe, seconds: (performance.now() - t0) / 1000 }, null, 2) + "\n");
  fs.writeFileSync(out.replace(/\.json$/, ".md"), md + "\n");
  console.log(md);
  console.log(`\n${((performance.now() - t0) / 1000).toFixed(1)} s → ${out}`);
}
