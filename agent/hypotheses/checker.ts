/**
 * The rule checker (spec §4.3: proposed → rejected when it fails). Deterministic, no LLM. A draft passes only if:
 *
 *   form        it is a draft of this schema, with a statement, a mechanism, a population and a rule
 *   falsifier   it says what result rejects it
 *   estimand    it names an estimand of docs/agent/ESTIMANDS.md, of its own family
 *   outcome     it has an outcome window strictly after the decision ((start, end], start > 0) and units
 *   features    every feature is a registered name@version with one of its registered parameter sets
 *   time        predictors and conditions are read at or before the decision observation (lag ≤ 0), outcomes after it
 *               (lag > 0); a predictor or condition is computable within the decision's latency budget; no input reads
 *               CoinGecko data (I3: those values are purged after 24 h and access ends, so no test could be recomputed
 *               from the store)
 *   duplicate   no draft with the same testable content was already proposed and passed
 *
 * Every failed rule is reported, not just the first, so a rejected draft's row says everything that was wrong.
 */
import { ESTIMANDS, FAMILIES } from "./estimands.js";
import { isChainSource, type FeatureCatalog } from "./catalog.js";
import { contentHash, DRAFT_SCHEMA, featureId, ORIGINS, type HypothesisDraft } from "./types.js";

export const CHECKER_VERSION = "rule-checker@1";


export type IssueCode =
  | "schema" | "no-statement" | "no-mechanism" | "no-population" | "no-rule" | "unknown-family" | "unknown-origin"
  | "no-falsifier"
  | "no-estimand" | "unknown-estimand" | "estimand-family"
  | "no-outcome-window" | "outcome-window-not-after-decision" | "no-units" | "no-direction"
  | "no-features" | "no-predictor" | "no-outcome-feature" | "unknown-feature" | "unknown-params"
  | "future-input" | "outcome-not-after-decision" | "no-decision-time" | "unavailable-at-decision" | "unavailable-during-test"
  | "duplicate";

export interface CheckIssue { code: IssueCode; message: string; feature?: string }
export interface CheckResult { verdict: "pass" | "fail"; issues: CheckIssue[]; contentHash: string | null; checker: string }

export interface CheckContext {
  catalog: FeatureCatalog;
  /** content hashes of drafts already proposed with a pass verdict (the registry's, from registry.ts passedContent) */
  existing?: ReadonlySet<string>;
}

const text = (x: unknown, min = 1) => typeof x === "string" && x.trim().length >= min;
const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);

export function checkDraft(input: unknown, ctx: CheckContext): CheckResult {
  const issues: CheckIssue[] = [];
  const add = (code: IssueCode, message: string, feature?: string) => { if (!issues.some((i) => i.code === code && i.message === message)) issues.push(feature ? { code, message, feature } : { code, message }); };
  const d = input as Partial<HypothesisDraft> | null;
  const done = (): CheckResult => {
    let ch: string | null = null;
    try { ch = contentHash(d as HypothesisDraft); } catch { ch = null; }
    if (ch && !issues.length && ctx.existing?.has(ch)) add("duplicate", "a draft with the same testable content (family, rule, features, estimand, outcome, falsifier) was already proposed and passed");
    return { verdict: issues.length ? "fail" : "pass", issues, contentHash: ch, checker: CHECKER_VERSION };
  };
  if (!d || typeof d !== "object" || d.schema !== DRAFT_SCHEMA) { add("schema", `not a ${DRAFT_SCHEMA} draft`); return done(); }

  // form
  if (!text(d.statement, 10)) add("no-statement", "no statement");
  if (!text(d.mechanism, 10)) add("no-mechanism", "no mechanism: why it might hold");
  if (!text(d.population, 5)) add("no-population", "no population: which units the claim is about");
  if (!text(d.rule, 5)) add("no-rule", "no predictor or event rule with its thresholds");
  if (!(typeof d.family === "string" && d.family in FAMILIES)) add("unknown-family", `family ${JSON.stringify(d.family)} is not one of ${Object.keys(FAMILIES).join(", ")}`);
  if (!(ORIGINS as readonly string[]).includes(d.origin as string)) add("unknown-origin", `origin ${JSON.stringify(d.origin)} is not one of ${ORIGINS.join(", ")}`);

  // falsifier
  if (!text(d.falsifier, 20)) add("no-falsifier", "no falsifier: the result that would reject it, fixed before any outcome");

  // estimand
  const est = typeof d.estimand === "string" ? ESTIMANDS[d.estimand] : undefined;
  if (!text(d.estimand)) add("no-estimand", "no estimand");
  else if (!est) add("unknown-estimand", `estimand ${d.estimand} is not defined in docs/agent/ESTIMANDS.md (known: ${Object.keys(ESTIMANDS).join(", ")})`);
  else if (est.family !== d.family) add("estimand-family", `estimand ${est.id} belongs to family ${est.family}, the draft to ${d.family}`);

  // outcome window and units
  const o = d.outcome as Partial<HypothesisDraft["outcome"]> | undefined;
  if (!o || !num(o.windowStartMs) || !num(o.windowEndMs)) add("no-outcome-window", "no outcome window (windowStartMs, windowEndMs after the decision)");
  else if (!(o.windowStartMs! > 0 && o.windowEndMs! > o.windowStartMs!)) add("outcome-window-not-after-decision", `outcome window (${o.windowStartMs}, ${o.windowEndMs}] ms must start after the decision and end after it starts`);
  if (!o || !text(o.units)) add("no-units", "the outcome has no units");
  if (!o || !["positive", "negative", "nonzero"].includes(o.direction as string)) add("no-direction", "the outcome has no predicted direction (positive, negative or nonzero)");

  // decision time
  const budget = d.decision?.latencyBudgetMs;
  if (!num(budget) || budget! < 0) add("no-decision-time", "no decision latency budget (ms after the decision read becomes available)");

  // features
  const feats = Array.isArray(d.features) ? d.features : [];
  if (!feats.length) add("no-features", "names no registered feature");
  for (const f of feats) {
    const id = featureId(f);
    const where = `${id}${f.params ? ` [${f.params}]` : ""}`;
    const c = ctx.catalog.get(id);
    if (!c) { add("unknown-feature", `${id} is not in the feature registry`, id); continue; }
    if (!c.params.includes(f.params ?? "")) add("unknown-params", `${id} has no parameter set "${f.params}" (registered: ${c.params.map((p) => JSON.stringify(p)).join(", ")})`, id);
    if (!isChainSource(c.sourceClass)) add("unavailable-during-test", `${where} reads CoinGecko data (${c.sourceClass}): such values are purged 24 h after the fetch (I3) and access ends Dec 31, so no test of it could be recomputed from the store`, id);
    if (!Number.isInteger(f.lag)) { add("future-input", `${where}: lag must be an integer number of reads`, id); continue; }
    if (f.history !== undefined && !(Number.isInteger(f.history) && f.history >= 1)) add("schema", `${where}: history must be a whole number of reads ≥ 1`, id);
    if (f.role === "outcome") {
      if (f.lag <= 0) add("outcome-not-after-decision", `${where} is an outcome read at lag ${f.lag}: outcomes come from reads after the decision`, id);
    } else if (f.role === "predictor" || f.role === "condition") {
      if (f.lag > 0) add("future-input", `${where} is a ${f.role} read at lag ${f.lag}, after the decision: it leaks the future`, id);
      if (f.lag === 0 && num(budget) && c.latencyMs > budget!) add("unavailable-at-decision", `${where} takes ${c.latencyMs} ms after its read to compute, more than the decision's ${budget} ms budget`, id);
    } else add("schema", `${where} has role ${JSON.stringify(f.role)} (predictor, condition or outcome)`, id);
  }
  if (feats.length && !feats.some((f) => f.role === "predictor" || f.role === "condition")) add("no-predictor", "no predictor or condition feature");
  if (est?.outcomeSource === "features" && feats.length && !feats.some((f) => f.role === "outcome")) add("no-outcome-feature", `estimand ${est.id} measures later feature values, and no outcome feature is named`);
  return done();
}
