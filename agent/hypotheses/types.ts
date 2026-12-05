/**
 * Hypothesis drafts (spec §4.3, §13 Phase 5). A draft is plain data: what it predicts, from which registered
 * features, read at which observation relative to the decision, measured by which estimand over which outcome window.
 * The rule checker (checker.ts) decides whether it may be proposed for registration; the registry (registry.ts)
 * freezes it with a prereg hash before its first outcome window.
 */
import { canonicalJson, sha256 } from "../store/provenance.js";

export const DRAFT_SCHEMA = "undertow-hypothesis-draft/1";

export const ORIGINS = ["detector", "template", "research-note", "llm", "human"] as const;
export type Origin = (typeof ORIGINS)[number];

/**
 * predictor  the quantity whose value is claimed to predict the outcome
 * condition  defines the population or event (e.g. "no LP exited")
 * outcome    measured after the decision; never available when the decision is taken
 */
export type Role = "predictor" | "condition" | "outcome";

export interface FeatureRef {
  name: string;
  version: number;
  /** the store's params_key ("eps=0.05;usd=2000"; "" for a feature without parameters) */
  params: string;
  role: Role;
  /**
   * Which read of the pool, relative to the decision observation: 0 = the decision read, −1 = the read before it.
   * Predictors and conditions must be ≤ 0; outcomes must be > 0.
   */
  lag: number;
  /** a look-back: this read and the history − 1 reads before it (default 1); never reaches past lag */
  history?: number;
}

export interface OutcomeSpec {
  /** what is measured, in words, in terms of the outcome features */
  variable: string;
  /** the outcome window, in ms after the decision time: (startMs, endMs] */
  windowStartMs: number;
  windowEndMs: number;
  /** units of the per-unit outcome the estimand aggregates */
  units: string;
  /** the sign the hypothesis predicts for the estimand */
  direction: "positive" | "negative" | "nonzero";
  /** smallest effect worth acting on, in the estimand's units (null: any non-zero effect) */
  minEffect: number | null;
}

export interface HypothesisDraft {
  schema: typeof DRAFT_SCHEMA;
  /** experiment family whose trial counter it adds to (estimands.ts FAMILIES) */
  family: string;
  origin: Origin;
  /** template id@version, when drawn from one */
  template: string | null;
  statement: string;
  mechanism: string;
  /** which units the claim is about (the watchlist's research-valid observations, …) */
  population: string;
  /** the predictor or event rule in words, with its registered thresholds */
  rule: string;
  features: FeatureRef[];
  /** an estimand id from docs/agent/ESTIMANDS.md (estimands.ts) */
  estimand: string;
  outcome: OutcomeSpec;
  /** what result rejects it, fixed before any outcome is seen */
  falsifier: string;
  /** the decision is taken at the decision read's available_at + latencyBudgetMs; a feature slower than that is not available */
  decision: { latencyBudgetMs: number };
  evidence: { anomalies: string[]; source: string };
}

export const featureId = (f: { name: string; version: number }) => `${f.name}@${f.version}`;
export const refKey = (f: FeatureRef) => `${featureId(f)}[${f.params}]@${f.lag}/${f.role}`;

/** hash of the whole draft (its identity in hypothesis_drafts) */
export const draftHash = (d: HypothesisDraft) => sha256(canonicalJson(d));

/**
 * Hash of the testable content only: what is predicted from which inputs, measured how, and what falsifies it. Prose
 * (statement, mechanism), origin and evidence are left out, so the same test proposed twice (by a template, then by a
 * detector, or reworded) is a duplicate.
 */
export function contentHash(d: HypothesisDraft): string {
  const features = [...d.features].sort((a, b) => refKey(a).localeCompare(refKey(b)));
  return sha256(canonicalJson({
    family: d.family, population: d.population, rule: d.rule, features, estimand: d.estimand, outcome: d.outcome, falsifier: d.falsifier, decision: d.decision,
  }));
}

export const draftId = (d: HypothesisDraft) => `D-${draftHash(d).slice(0, 16)}`;
