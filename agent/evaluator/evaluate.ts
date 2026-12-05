/**
 * Undertow's independent evaluator (spec §8, Phase 6; audit P0). For one policy and one window:
 *
 *   1. Paired full-information value. Every task carries the simulated outcome of every registered exit rule on
 *      the same recorded path, so the policy's value is read directly, V_full = (1/N) Σ Y_t(π(X_t)), and paired
 *      with the sell-now control on the same task: A_t = Y_t(π(X_t)) − Y_t(control), in quote units and in bps of
 *      the control. No inverse-propensity weighting is needed (IPS is computed only for comparison).
 *   2. Aggregation per independence unit (default: the UTC day across the watchlist, ESTIMANDS.md §2). Tasks → decision
 *      observations (mean over size buckets) → units (mean over observations). Inference treats units, never
 *      tasks, branches or fills, as the independent replicates.
 *   3. Inference: an anytime-valid confidence sequence over units, looked at after each day (the go/no-go for
 *      development windows), Bonferroni-adjusted over the family's policies; fixed-n t and cluster bootstrap
 *      intervals (descriptive, except the t interval on a holdout, which is read once).
 *   4. Missing outcomes: coverage, reasons, Manski bounds at ±clip, and an imputation (missing → no advantage,
 *      failed fill → −clip) that a verdict must also survive.
 *   5. Negative controls: random sign relabelling of units must come out null at the nominal rate; the control
 *      against itself must be exactly zero.
 *
 * Paper only: the outcomes are simulated and are not evidence of real profitability.
 */
import { asymptoticCS, csExcludesZero, ebCS, type CsResult } from "./cs.js";
import { COMPARATOR, CONTROL_RULE } from "./control.js";
import { canonicalJson, hashOf } from "./hash.js";
import { Rng, clusterBootstrap, mean, sd, tTest, type BootstrapCI, type TTest } from "./stats.js";
import { PRIMARY_UNIT, controlVsControl, strategyPolicy, tokenGroups, unitKeyOf, type Policy, type Task, type UnitKind } from "./tasks.js";

export const ESTIMAND_ID = "F1.seller-execution.advantage-bps@1";
export const RECORD_SCHEMA = "undertow-evaluation@1";
export const DISCLAIMER = "Paper results; not evidence of real profitability; not investment advice.";

export interface Window { kind: "development" | "holdout"; id: string; start: string; end: string }
export interface SealedHoldout { id: string; experimentId: string; start: string; end: string }

export interface EvalConfig {
  experimentId: string;
  /** family-wise two-sided error rate */
  alpha: number;
  unitKind: UnitKind;
  /** day units: drop tasks decided this close to the day's end, so outcome windows do not cross units (default 90 min) */
  purgeSec: number;
  /** other units to report next to the primary one */
  sensitivityUnits: UnitKind[];
  /** units before the CS may give a verdict */
  minUnits: number;
  /** the CS is tightest near this many units */
  tStar: number;
  /** pre-registered bound on a unit's advantage, bps: the EB CS clip and the Manski bounds */
  clipBps: number;
  bootstrapReps: number;
  relabelReps: number;
  /** a "go" needs at least this share of mature eligible tasks with a complete outcome */
  minCoverage: number;
  /** the rule an abstaining policy is scored with (default: the control's rule, so A = 0) */
  abstainFallback: string;
  /** the marker's last chance: a task with no outcome this long after its decision is "not-marked" */
  maxMarkWaitSec: number;
  seed: string;
  /** as-of time: what the evaluator may know (default: the ledger's last tick). Never the wall clock. */
  asOf: string;
  /** windows sealed for later, single reading: excluded from development windows */
  holdouts: SealedHoldout[];
}

export const DEFAULT_CONFIG: Omit<EvalConfig, "experimentId" | "asOf"> = {
  alpha: 0.05, unitKind: PRIMARY_UNIT, purgeSec: 90 * 60, sensitivityUnits: ["token-group-day", "observation"], minUnits: 20, tStar: 60, clipBps: 1000, bootstrapReps: 2000, relabelReps: 200,
  minCoverage: 0.9, abstainFallback: CONTROL_RULE, maxMarkWaitSec: 4 * 3600, seed: "undertow-evaluator-v1", holdouts: [],
};

export type Verdict = "evidence-of-advantage" | "evidence-of-disadvantage" | "insufficient-evidence" | "invalid";

export interface EvaluationRecord {
  schema: string;
  id: string;
  experimentId: string;
  estimand: string;
  policy: string;
  placebo: boolean;
  comparator: string;
  window: Window;
  asOf: string;
  /** complete: units with at least one outcome (the sample size); withoutOutcome: complete units where every task is missing */
  units: { kind: UnitKind; complete: number; provisional: number; withoutOutcome: number; purgedTasks: number; observations: number; tasks: number; ledgerRows: number; afterAsOf: number };
  /** the complete units in CS order, with their values (bps): what the inference saw, for audit and re-computation */
  unitSeries: Array<{ key: string; day: string; value: number; observations: number }>;
  estimate: {
    /** primary: mean over complete units of the unit's mean advantage, bps of the control */
    unitWeightedBps: number | null;
    /** secondary: mean over decision observations */
    observationWeightedBps: number | null;
    /**
     * mean over every complete task, including those in provisional units. DESCRIPTIVE ONLY: tasks are not
     * independent, so no interval goes with it and no verdict uses it.
     */
    descriptiveTaskMeanBps: number | null;
    /** quote units, per quote mint (never summed across mints): mean advantage per task (descriptive) */
    quoteByMint: Record<string, { meanQuote: number; tasks: number }>;
  };
  intervals: {
    bootstrap: BootstrapCI | null;
    bootstrapObservationWeighted: BootstrapCI | null;
    /** fixed-n t interval on unit values: valid once, invalid under repeated looks */
    fixedN: TTest | null;
    cs: CsResult | null;
    csEB: (CsResult & { clipped: number }) | null;
    /** what the audit warned about: every task as an independent replicate. Reported only to show the gap. */
    naivePerTask: (TTest & { invalid: string }) | null;
  };
  /** the estimate and CS with other independence units (never used for the verdict) */
  sensitivity: Partial<Record<UnitKind, { units: number; estimateBps: number | null; csLo: number | null; csHi: number | null; excludesZero: boolean }>>;
  /**
   * lag1Autocorrelation: of the primary unit values in time order (day units: multi-day regimes);
   * tokenGroupWithinDayIcc: how much token groups move together within a day (the market-wide shock that makes
   * token-group-day units unsafe). Both descriptive.
   */
  diagnostics: { lag1Autocorrelation: number | null; tokenGroupWithinDayIcc: number | null };
  /** inverse-propensity estimate from the logged rules (comparison only; the full-information value is primary) */
  ips: { unitWeightedBps: number; se: number; fullInfoSe: number; noiseRatio: number; units: number; logs: string } | null;
  missing: {
    eligibleMature: number;
    complete: number;
    coverage: number | null;
    pending: number;
    byReason: Record<string, number>;
    ineligibleByGate: Record<string, number>;
    abstained: number;
    boundsBps: { pessimistic: number; optimistic: number } | null;
    /** cs: what a development verdict must also survive; fixedN: the same for a holdout (read once, judged by the t interval) */
    sensitivityImputation: { rule: string; cs: CsResult; fixedN: TTest | null } | null;
    networkFeesIncluded: boolean;
    inconsistentBranchSets: number;
  };
  negativeControls: {
    relabel: { reps: number; rejectRate: number; threshold: number; pass: boolean; permutationP: number } | null;
    /** statusMismatch: tasks where the control and its own-rule arm disagree on filling; vacuous: tasks with no own-rule
     *  branch, whose arm read-ledger copied from the control (checked trivially) */
    controlVsControl: { pass: boolean; maxAbsBps: number; tasks: number; statusMismatch?: number; vacuous?: number } | null;
  };
  alpha: { family: number; perPolicy: number; familySize: number };
  verdict: Verdict;
  verdictReasons: string[];
  rowSetHash: string;
  codeHash: string;
  seed: string;
  config: Record<string, unknown>;
  disclaimer: string;
}

// ---------- task values ----------

type TaskValue =
  | { state: "complete"; bps: number; quote: number; quoteMint: string | null; abstained: boolean }
  | { state: "missing"; reason: string }
  | { state: "pending" };

const sec = (iso: string) => Date.parse(iso) / 1000;

export function taskValue(policy: Policy, t: Task, cfg: Pick<EvalConfig, "asOf" | "maxMarkWaitSec" | "abstainFallback">): TaskValue {
  if (t.outcomeState === "pending") return sec(cfg.asOf) - sec(t.decidedAt) >= cfg.maxMarkWaitSec ? { state: "missing", reason: "not-marked" } : { state: "pending" };
  if (t.outcomeState !== "complete") return { state: "missing", reason: `outcome-${t.outcomeState}` };
  const choice = policy.choose(t);
  if (choice.kind === "missing") return { state: "missing", reason: choice.reason };
  const rule = choice.kind === "rule" ? choice.rule : cfg.abstainFallback;
  const c = t.control;
  if (!c || c.status !== "filled" || c.proceeds === null || !(c.proceeds > 0)) return { state: "missing", reason: "control-not-filled" };
  const y = t.rules[rule];
  if (!y || y.status === "unavailable") return { state: "missing", reason: "rule-unavailable" };
  if (y.status !== "filled" || y.proceeds === null) return { state: "missing", reason: "fill-failed" };
  const quote = y.proceeds - c.proceeds;
  return { state: "complete", bps: (1e4 * quote) / c.proceeds, quote, quoteMint: t.quoteMint, abstained: choice.kind === "abstain" };
}

/**
 * IPS value of a policy on a task as if only the logged rules were known: for each strategy's taken decision on the
 * task (its own logging policy, recorded propensity), 1[logged = π(X)] / p · A(logged); the mean over those logs.
 * Unbiased, and what an evaluator without full information would have to use. Comparison only.
 */
function ipsValue(policy: Policy, t: Task, cfg: EvalConfig): number | null {
  if (t.outcomeState !== "complete") return null;
  const choice = policy.choose(t);
  if (choice.kind === "abstain") { const v = taskValue(policy, t, cfg); return v.state === "complete" ? v.bps : null; }
  if (choice.kind !== "rule") return null;
  const c = t.control;
  if (!c || c.proceeds === null || !(c.proceeds > 0)) return null;
  const terms: number[] = [];
  for (const d of Object.values(t.decisions)) {
    if (d.action !== "taken" || !d.loggedRule || !d.propensity) continue;
    if (d.loggedRule !== choice.rule) { terms.push(0); continue; }
    const y = t.rules[d.loggedRule];
    if (!y || y.status !== "filled" || y.proceeds === null) return null;
    terms.push(((1e4 * (y.proceeds - c.proceeds)) / c.proceeds) / d.propensity);
  }
  return terms.length ? mean(terms) : null;
}

// ---------- units ----------

/** sample sizes at which a day's units are all in (the evaluator's possible looks) */
export function dayLooks(days: string[]): Set<number> {
  const looks = new Set<number>();
  for (let i = 0; i < days.length; i++) if (i === days.length - 1 || days[i + 1] !== days[i]) looks.add(i + 1);
  return looks;
}

const DAY_UNITS: ReadonlySet<UnitKind> = new Set(["day", "token-group-day", "pool-day"]);
const dayEndSec = (day: string) => Date.parse(`${day}T00:00:00.000Z`) / 1000 + 86400;

/** Times are compared as instants, never as strings: "…T00:30Z" and "…T00:30:00.000Z" are the same time. */
const ms = (iso: string) => Date.parse(iso);
function inWindow(t: Task, w: Window, holdouts: SealedHoldout[]) {
  const at = ms(t.decidedAt);
  if (!(at >= ms(w.start) && at < ms(w.end))) return false;
  if (w.kind === "development") for (const h of holdouts) if (h.experimentId === t.experimentId && at >= ms(h.start) && at < ms(h.end)) return false;
  return true;
}

/** One eligible task in the window, classified once (unit-agnostic). */
interface Cell {
  task: Task;
  state: "complete" | "missing" | "pending";
  bps: number | null;
  /** the value used by the missing-outcome sensitivity: 0 (no advantage) for exogenous gaps, −clip for failed fills */
  sensitivityBps: number;
  reason: string | null;
  ips: number | null;
}

interface UnitPoint { key: string; day: string; value: number; nObs: number; sumObs: number }
interface Aggregate { points: UnitPoint[]; provisional: number; purged: number; empty: number; looks: Set<number> }

/**
 * Tasks → decision observations (mean over the observation's task values) → units (mean over observations).
 * A unit is complete when none of its tasks is pending and, for day units, its day is over (no task can join it).
 * Day units purge tasks decided within `purgeSec` of the day's end, so outcome windows never cross into the next unit.
 */
function aggregate(cells: Cell[], kind: UnitKind, groups: Map<string, string>, cfg: EvalConfig, value: (c: Cell) => number | null): Aggregate {
  const units = new Map<string, { day: string; pending: boolean; obs: Map<number, number[]> }>();
  let purged = 0;
  const asOf = sec(cfg.asOf);
  for (const c of cells) {
    const day = c.task.decidedAt.slice(0, 10);
    if (DAY_UNITS.has(kind) && sec(c.task.decidedAt) >= dayEndSec(day) - cfg.purgeSec) { purged++; continue; }
    const key = unitKeyOf(kind, c.task, groups);
    let u = units.get(key);
    if (!u) { u = { day, pending: false, obs: new Map() }; units.set(key, u); }
    if (c.state === "pending") { u.pending = true; continue; }
    const v = value(c);
    const xs = u.obs.get(c.task.observationId) ?? [];
    if (v !== null) xs.push(v);
    u.obs.set(c.task.observationId, xs);
  }
  const ordered = [...units.entries()].sort(([ka, a], [kb, b]) => (a.day < b.day ? -1 : a.day > b.day ? 1 : ka < kb ? -1 : ka > kb ? 1 : 0));
  const points: UnitPoint[] = [];
  let provisional = 0, empty = 0;
  for (const [key, u] of ordered) {
    if (u.pending || (DAY_UNITS.has(kind) && asOf < dayEndSec(u.day))) { provisional++; continue; }
    const vals: number[] = [];
    for (const xs of u.obs.values()) if (xs.length) vals.push(mean(xs));
    if (!vals.length) { empty++; continue; }
    const sumObs = vals.reduce((a, b) => a + b, 0);
    points.push({ key, day: u.day, value: sumObs / vals.length, nObs: vals.length, sumObs });
  }
  return { points, provisional, purged, empty, looks: dayLooks(points.map((p) => p.day)) };
}

/** Within-day intraclass correlation of finer units (one-way ANOVA estimator), and lag-1 autocorrelation. */
function icc(points: UnitPoint[]): number | null {
  const byDay = new Map<string, number[]>();
  for (const p of points) { const a = byDay.get(p.day) ?? []; a.push(p.value); byDay.set(p.day, a); }
  const groups = [...byDay.values()].filter((g) => g.length >= 2);
  if (groups.length < 2) return null;
  const N = groups.reduce((a, g) => a + g.length, 0), k = groups.length, grand = groups.flat().reduce((a, b) => a + b, 0) / N;
  let ssb = 0, ssw = 0;
  for (const g of groups) { const m = mean(g); ssb += g.length * (m - grand) ** 2; for (const x of g) ssw += (x - m) ** 2; }
  const msb = ssb / (k - 1), msw = ssw / (N - k), n0 = (N - groups.reduce((a, g) => a + g.length ** 2, 0) / N) / (k - 1);
  const d = msb + (n0 - 1) * msw;
  return d > 0 ? (msb - msw) / d : null;
}
function lag1(x: number[]): number | null {
  if (x.length < 3) return null;
  const m = mean(x);
  let num = 0, den = 0;
  for (let i = 0; i < x.length; i++) { den += (x[i] - m) ** 2; if (i) num += (x[i] - m) * (x[i - 1] - m); }
  return den > 0 ? num / den : null;
}

export interface WindowContext {
  tasks: Task[];
  groups: Map<string, string>;
  familySize: number;
  codeHash: string;
  /** result of the control-vs-control placebo in this window (attached to every record) */
  controlVsControl?: EvaluationRecord["negativeControls"]["controlVsControl"];
}

// ---------- the evaluation ----------

export function evaluatePolicy(policy: Policy, w: Window, cfg: EvalConfig, ctx: WindowContext): EvaluationRecord {
  const alphaPer = cfg.alpha / Math.max(1, ctx.familySize);
  const csOpts = { alpha: alphaPer, tStar: cfg.tStar, minUnits: cfg.minUnits };
  const reasons: string[] = [];
  const ineligibleByGate: Record<string, number> = {};
  const byReason: Record<string, number> = {};
  const quoteByMint: Record<string, { sum: number; tasks: number }> = {};
  const rowIds = new Set<string>();
  let complete = 0, abstained = 0, inconsistent = 0, networkIncluded = true;
  const cells: Cell[] = [];
  const asOfMs = ms(cfg.asOf);
  let afterAsOf = 0;
  for (const t of ctx.tasks) {
    if (t.experimentId !== cfg.experimentId || !inWindow(t, w, cfg.holdouts)) continue;
    // the evaluator may not know a decision made after its as-of time (read-ledger also cuts there)
    if (ms(t.decidedAt) > asOfMs) { afterAsOf++; continue; }
    if (t.ineligibleGate) { ineligibleByGate[t.ineligibleGate] = (ineligibleByGate[t.ineligibleGate] ?? 0) + 1; continue; }
    const v = taskValue(policy, t, cfg);
    if (v.state === "pending") { cells.push({ task: t, state: "pending", bps: null, sensitivityBps: 0, reason: null, ips: null }); continue; }
    inconsistent += t.inconsistentSets;
    if (!t.networkFeesIncluded) networkIncluded = false;
    for (const id of t.rowIds) rowIds.add(id);
    if (v.state === "missing") {
      byReason[v.reason] = (byReason[v.reason] ?? 0) + 1;
      cells.push({ task: t, state: "missing", bps: null, sensitivityBps: v.reason === "fill-failed" ? -cfg.clipBps : 0, reason: v.reason, ips: null });
      continue;
    }
    complete++;
    if (v.abstained) abstained++;
    const m = v.quoteMint ?? "unknown";
    (quoteByMint[m] ??= { sum: 0, tasks: 0 }).sum += v.quote; quoteByMint[m].tasks++;
    cells.push({ task: t, state: "complete", bps: v.bps, sensitivityBps: v.bps, reason: null, ips: policy.placebo ? null : ipsValue(policy, t, cfg) });
  }
  const pending = cells.filter((c) => c.state === "pending").length;
  const eligibleMature = cells.length - pending;

  // the primary unit
  const agg = aggregate(cells, cfg.unitKind, ctx.groups, cfg, (c) => c.bps);
  const values = agg.points.map((p) => p.value);
  const n = values.length, nObs = agg.points.reduce((a, p) => a + p.nObs, 0);
  const rng = new Rng(`${cfg.seed}|${policy.id}|${w.id}|bootstrap`);
  const boot = n >= 2 ? clusterBootstrap(values, null, rng, cfg.bootstrapReps, alphaPer) : null;
  const bootObs = n >= 2 ? clusterBootstrap(agg.points.map((p) => p.sumObs), agg.points.map((p) => p.nObs), rng, cfg.bootstrapReps, alphaPer) : null;
  const fixedN = n >= 2 ? tTest(values, alphaPer) : null;
  const cs = n >= 1 ? asymptoticCS(values, { ...csOpts, looks: agg.looks }) : null;
  const csEB = n >= 1 ? ebCS(values, cfg.clipBps, { alpha: alphaPer }) : null;
  const completeBps = cells.filter((c) => c.state === "complete").map((c) => c.bps!);
  const naive = completeBps.length >= 2 ? { ...tTest(completeBps, alphaPer), invalid: "treats every task as independent; ignores shared observations, pools and days" } : null;

  // the same estimate and CS with other units (sensitivity; never used for the verdict)
  const sensitivity: EvaluationRecord["sensitivity"] = {};
  let finer: Aggregate | null = null;
  for (const k of cfg.sensitivityUnits) {
    if (k === cfg.unitKind) continue;
    const a = aggregate(cells, k, ctx.groups, cfg, (c) => c.bps);
    if (k === "token-group-day") finer = a;
    const xs = a.points.map((p) => p.value);
    const r = xs.length ? asymptoticCS(xs, { ...csOpts, looks: a.looks }) : null;
    sensitivity[k] = { units: xs.length, estimateBps: xs.length ? mean(xs) : null, csLo: r?.lo ?? null, csHi: r?.hi ?? null, excludesZero: r ? csExcludesZero(r) : false };
  }

  // IPS on the same units (comparison of noise)
  let ips: EvaluationRecord["ips"] = null;
  if (!policy.placebo && n >= 2) {
    const ia = aggregate(cells, cfg.unitKind, ctx.groups, cfg, (c) => c.ips);
    const iv = ia.points.map((p) => p.value);
    if (iv.length >= 2) {
      const se = sd(iv) / Math.sqrt(iv.length), fse = sd(values) / Math.sqrt(n);
      ips = { unitWeightedBps: mean(iv), se, fullInfoSe: fse, noiseRatio: fse > 0 ? se / fse : se > 0 ? Infinity : 1, units: iv.length, logs: "every strategy's taken decisions on the task, with their recorded propensities" };
    }
  }

  // missing outcomes: coverage, Manski bounds at ±clip, and the sensitivity imputation a "go" must also survive
  const coverage = eligibleMature ? complete / eligibleMature : null;
  const missingN = eligibleMature - complete;
  let bounds: EvaluationRecord["missing"]["boundsBps"] = null, sens: EvaluationRecord["missing"]["sensitivityImputation"] = null;
  if (n && missingN) {
    const lo = aggregate(cells, cfg.unitKind, ctx.groups, cfg, (c) => (c.state === "complete" ? c.bps : -cfg.clipBps)).points.map((p) => p.value);
    const hi = aggregate(cells, cfg.unitKind, ctx.groups, cfg, (c) => (c.state === "complete" ? c.bps : cfg.clipBps)).points.map((p) => p.value);
    bounds = { pessimistic: mean(lo), optimistic: mean(hi) };
    const sa = aggregate(cells, cfg.unitKind, ctx.groups, cfg, (c) => c.sensitivityBps);
    const sv = sa.points.map((p) => p.value);
    sens = { rule: "missing → 0 bps (no advantage); fill-failed → −clip", cs: asymptoticCS(sv, { ...csOpts, looks: sa.looks }), fixedN: sv.length >= 2 ? tTest(sv, alphaPer) : null };
  }

  // negative control: random sign relabelling of whole units (exactly mean-zero by construction)
  let relabel: EvaluationRecord["negativeControls"]["relabel"] = null;
  if (n >= cfg.minUnits && cfg.relabelReps > 0) {
    let rej = 0, extreme = 0;
    const obsMean = Math.abs(mean(values));
    const r2 = new Rng(`${cfg.seed}|${policy.id}|${w.id}|relabel`);
    for (let k = 0; k < cfg.relabelReps; k++) {
      const flipped = values.map((v) => (r2.next() < 0.5 ? -v : v));
      if (csExcludesZero(asymptoticCS(flipped, { ...csOpts, looks: agg.looks }))) rej++;
      if (Math.abs(mean(flipped)) >= obsMean) extreme++;
    }
    const rate = rej / cfg.relabelReps;
    const threshold = alphaPer + 3 * Math.sqrt((alphaPer * (1 - alphaPer)) / cfg.relabelReps);
    relabel = { reps: cfg.relabelReps, rejectRate: rate, threshold, pass: rate <= threshold, permutationP: (1 + extreme) / (1 + cfg.relabelReps) };
  }

  // verdict
  let verdict: Verdict = "insufficient-evidence";
  const ncFail = (relabel && !relabel.pass) || (ctx.controlVsControl && !ctx.controlVsControl.pass);
  if (ncFail) { verdict = "invalid"; reasons.push("a negative control failed: no verdict can be issued from this window"); }
  else if (inconsistent > 0) { verdict = "invalid"; reasons.push(`${inconsistent} branch set(s) disagree with another set on the same task`); }
  else if (n < cfg.minUnits) reasons.push(`${n} complete independence unit(s) (${cfg.unitKind}); a verdict needs at least ${cfg.minUnits}` + (agg.provisional ? `; ${agg.provisional} unit(s) still provisional` : ""));
  else {
    const holdout = w.kind === "holdout";
    // a sealed holdout is read once, so a fixed-n interval is valid; the t interval, because the percentile bootstrap
    // runs liberal at 20–30 units (calibration.ts). Development windows are looked at repeatedly: the CS.
    const lo = holdout ? fixedN!.lo : cs!.lo, hi = holdout ? fixedN!.hi : cs!.hi;
    const which = holdout ? "fixed-n t interval (holdout, read once)" : "confidence sequence";
    // the imputed series is judged by the same interval as the verdict (an earlier version used the CS for both)
    const sensIv = sens ? (holdout ? sens.fixedN : sens.cs) : null;
    if (lo > hi) {
      // the running intersection is empty: no constant mean fits every look (probability ≤ α if the model holds).
      // Reading it as a one-sided exclusion of 0 would turn a broken assumption into a verdict.
      reasons.push(`${which} is empty (lower ${lo.toFixed(3)} > upper ${hi.toFixed(3)} bps): the unit values contradict a constant mean, so no verdict`);
    } else if (lo > 0 || hi < 0) {
      const covOk = coverage !== null && coverage >= cfg.minCoverage;
      const sensOk = !sens || (!!sensIv && sensIv.lo <= sensIv.hi && (lo > 0 ? sensIv.lo > 0 : sensIv.hi < 0));
      if (covOk && sensOk) {
        verdict = lo > 0 ? "evidence-of-advantage" : "evidence-of-disadvantage";
        reasons.push(lo > 0 ? `${which} lower bound ${lo.toFixed(3)} bps > 0` : `${which} upper bound ${hi.toFixed(3)} bps < 0`);
      } else {
        if (!covOk) reasons.push(`${which} excludes 0 but coverage ${(100 * (coverage ?? 0)).toFixed(1)} % < ${100 * cfg.minCoverage} %`);
        if (!sensOk) reasons.push(`${which} excludes 0 but not when missing outcomes are imputed (${sens!.rule})`);
      }
    } else reasons.push(`${which} [${lo.toFixed(3)}, ${hi.toFixed(3)}] bps contains 0`);
  }
  if (policy.placebo && (verdict === "evidence-of-advantage" || verdict === "evidence-of-disadvantage")) reasons.push("PLACEBO NOT NULL");

  const config = { ...cfg, holdouts: cfg.holdouts.map((h) => ({ ...h })) };
  const body: Omit<EvaluationRecord, "id"> = {
    schema: RECORD_SCHEMA, experimentId: cfg.experimentId, estimand: ESTIMAND_ID, policy: policy.id, placebo: policy.placebo, comparator: COMPARATOR,
    window: w, asOf: cfg.asOf,
    units: { kind: cfg.unitKind, complete: n, provisional: agg.provisional, withoutOutcome: agg.empty, purgedTasks: agg.purged, observations: nObs, tasks: complete, ledgerRows: rowIds.size, afterAsOf },
    unitSeries: agg.points.map((p) => ({ key: p.key, day: p.day, value: p.value, observations: p.nObs })),
    estimate: {
      unitWeightedBps: n ? mean(values) : null,
      observationWeightedBps: nObs ? agg.points.reduce((a, p) => a + p.sumObs, 0) / nObs : null,
      descriptiveTaskMeanBps: completeBps.length ? mean(completeBps) : null,
      quoteByMint: Object.fromEntries(Object.entries(quoteByMint).sort().map(([k, v]) => [k, { meanQuote: v.sum / v.tasks, tasks: v.tasks }])),
    },
    intervals: { bootstrap: boot, bootstrapObservationWeighted: bootObs, fixedN, cs, csEB, naivePerTask: naive },
    sensitivity,
    diagnostics: {
      lag1Autocorrelation: lag1(values),
      tokenGroupWithinDayIcc: finer ? icc(finer.points) : null,
    },
    ips,
    missing: {
      eligibleMature, complete, coverage, pending, byReason, ineligibleByGate, abstained, boundsBps: bounds, sensitivityImputation: sens,
      networkFeesIncluded: networkIncluded, inconsistentBranchSets: inconsistent,
    },
    negativeControls: { relabel, controlVsControl: ctx.controlVsControl ?? null },
    alpha: { family: cfg.alpha, perPolicy: alphaPer, familySize: ctx.familySize },
    verdict, verdictReasons: reasons,
    rowSetHash: hashOf([...rowIds].sort()),
    codeHash: ctx.codeHash, seed: cfg.seed, config, disclaimer: DISCLAIMER,
  };
  return { id: "eval:" + hashOf(body).slice(0, 32), ...body };
}

/** The control against itself on every complete task: must be exactly 0 (two sim calls with identical inputs). */
export function controlVsControlCheck(w: Window, cfg: EvalConfig, tasks: Task[]): NonNullable<EvaluationRecord["negativeControls"]["controlVsControl"]> {
  let maxAbs = 0, nTasks = 0, statusMismatch = 0, copied = 0;
  const asOfMs = ms(cfg.asOf);
  for (const t of tasks) {
    if (t.experimentId !== cfg.experimentId || !inWindow(t, w, cfg.holdouts) || t.ineligibleGate || ms(t.decidedAt) > asOfMs) continue;
    // the same two simulator calls must also agree on whether the sale filled (a filled control beside a failed
    // own-rule arm, or the reverse, is a broken pipeline that a bps difference alone never sees)
    const c = t.control, y = t.rules[CONTROL_RULE];
    if (t.outcomeState === "complete" && c && y && y.status !== "unavailable" && c.status !== y.status) statusMismatch++;
    const v = taskValue(controlVsControl, t, cfg);
    if (v.state !== "complete") continue;
    nTasks++; maxAbs = Math.max(maxAbs, Math.abs(v.bps));
    if (t.controlRuleFromControl) copied++;
  }
  return { pass: maxAbs <= 1e-9 && statusMismatch === 0, maxAbsBps: maxAbs, tasks: nTasks, statusMismatch, vacuous: copied };
}

/** Every strategy of the experiment, plus the placebo, in one window. One record per (policy, window). */
export function evaluateWindow(tasks: Task[], strategies: string[], w: Window, cfg: EvalConfig, codeHash: string): EvaluationRecord[] {
  const groups = tokenGroups(tasks);
  const cvc = controlVsControlCheck(w, cfg, tasks);
  const ctx: WindowContext = { tasks, groups, familySize: strategies.length, codeHash, controlVsControl: cvc };
  const out = strategies.map((s) => evaluatePolicy(strategyPolicy(s), w, cfg, ctx));
  out.push(evaluatePolicy(controlVsControl, w, cfg, ctx));
  return out;
}

export const recordJson = (r: EvaluationRecord) => canonicalJson(r);
