/**
 * The evaluator's own view of the ledger: one Task per (decision observation, seller-task candidate), with the
 * simulated outcome of EVERY registered exit rule on the same recorded path (full information) and what each
 * strategy decided on it. Built by read-ledger.ts from the store, or by synthetic.ts in tests.
 *
 * Definitions are in docs/agent/ESTIMANDS.md (family F1, seller execution). Paper only: outcomes are simulated.
 */
import { CONTROL_RULE } from "./control.js";

export type FillStatus = "filled" | "partial" | "failed" | "unavailable";
export interface RuleOutcome { status: FillStatus; proceeds: number | null; branchId: string | null }

export interface PolicyDecision {
  decisionId: string;
  strategy: string;
  action: "taken" | "rejected";
  /** the policy's own rule (recorded even when an operational gate rejected the decision) */
  policyRule: string | null;
  /** what the logging policy actually logged (policy or randomized draw) */
  loggedRule: string | null;
  propensity: number | null;
  randomized: boolean;
  /** every failing gate, in check order (empty when taken) */
  failing: string[];
}

export type OutcomeState = "complete" | "pending" | "unavailable" | "not-marked";

export interface Task {
  experimentId: string;
  /** `${observationId}|${candidateKey}` */
  taskId: string;
  pool: string;
  candidateKey: string;
  sizeBucket: string;
  observationId: number;
  /** the first tick that decided on this observation for this candidate */
  decidedAt: string;
  /** long-tail (sold) mint and quote mint, when known; they define token groups */
  soldMint: string | null;
  quoteMint: string | null;
  /** a design gate (data-quality, liquidity, kill-switch) makes the task ineligible: not in the estimand's population */
  ineligibleGate: string | null;
  outcomeState: OutcomeState;
  outcomeReason: string | null;
  /** the sell-now control branch */
  control: RuleOutcome | null;
  /** full information: exit rule → outcome on the same path (taken branch and cf-exit-rule branches) */
  rules: Record<string, RuleOutcome>;
  /** strategy id@version → its decision on this task at decidedAt */
  decisions: Record<string, PolicyDecision>;
  /** following observations the chosen branch set saw */
  followingObs: number;
  /** branch sets on this task that disagreed with the chosen one on a rule outcome (should be 0) */
  inconsistentSets: number;
  /** no branch carried the control's own rule, so read-ledger copied the control into it (control-vs-control is trivial here) */
  controlRuleFromControl?: boolean;
  /** network fees are converted into quote units in `proceeds` */
  networkFeesIncluded: boolean;
  /** ledger row ids behind this task (decisions and branches), for the row-set hash */
  rowIds: string[];
}

/** Gates that make a task ineligible for every policy (the population is defined without them). */
export const DESIGN_GATES = ["kill-switch", "data-quality", "liquidity"] as const;
/** Gates that are part of a policy's own definition: the policy abstains (does not sell now). */
export const POLICY_GATES = ["exit-quorum"] as const;
/** Gates that are operations, not policy: the policy's recorded rule is still its choice (full information). */
export const OPERATIONAL_GATES = ["duplicate", "holdout-seal", "budget", "risk-limit"] as const;

/** What a policy does on a task. */
export type Choice = { kind: "rule"; rule: string } | { kind: "abstain"; gate: string } | { kind: "missing"; reason: string };

export interface Policy {
  id: string;
  /** a placebo (negative control): its estimand is 0 by construction */
  placebo: boolean;
  choose(t: Task): Choice;
}

/** A strategy in the ledger, read only through what it recorded (no import of its code: §8.4). */
export function strategyPolicy(strategy: string): Policy {
  return {
    id: strategy, placebo: false,
    choose(t) {
      const d = t.decisions[strategy];
      if (!d) return { kind: "missing", reason: "no-decision" };
      const pg = d.failing.find((g) => (POLICY_GATES as readonly string[]).includes(g));
      if (pg) return { kind: "abstain", gate: pg };
      if (!d.policyRule) return { kind: "missing", reason: "no-policy-rule" };
      return { kind: "rule", rule: d.policyRule };
    },
  };
}

/** Placebo: the control's own rule, read from the full-information branches (not the control branch itself). */
export const controlVsControl: Policy = { id: "placebo:control-vs-control", placebo: true, choose: () => ({ kind: "rule", rule: CONTROL_RULE }) };

/** Reference mints that do not link pools into token groups (nearly every pool quotes one of them). */
export const REFERENCE_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

/**
 * Token groups: connected components of pools linked by a shared non-reference mint. Uses only mints (state known
 * before any outcome), never outcomes. Deterministic: a group is named by its smallest pool address.
 */
export function tokenGroups(tasks: Task[]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; let y = x; while (parent.get(y) !== r) { const n = parent.get(y)!; parent.set(y, r); y = n; } return r; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) { if (ra < rb) parent.set(rb, ra); else parent.set(ra, rb); } };
  for (const t of tasks) { if (!parent.has(`pool:${t.pool}`)) parent.set(`pool:${t.pool}`, `pool:${t.pool}`); }
  for (const t of tasks) for (const m of [t.soldMint, t.quoteMint]) {
    if (!m || REFERENCE_MINTS.has(m)) continue;
    const k = `mint:${m}`;
    if (!parent.has(k)) parent.set(k, k);
    union(`pool:${t.pool}`, k);
  }
  // name each component by its smallest pool
  const members = new Map<string, string[]>();
  for (const k of parent.keys()) if (k.startsWith("pool:")) { const r = find(k); const a = members.get(r) ?? []; a.push(k.slice(5)); members.set(r, a); }
  const out = new Map<string, string>();
  for (const ps of members.values()) { const name = [...ps].sort()[0]; for (const p of ps) out.set(p, name); }
  return out;
}

/**
 * day              primary (ESTIMANDS.md §2): all watchlist pools on one UTC day; absorbs market-wide shocks
 * token-group-day  finer: assumes token groups are independent within a day (sensitivity)
 * pool-day         finer: ignores tokens shared between pools
 * observation      the decision observation: ignores serial overlap and persistent state (anticonservative)
 * token-group      coarsest in space: needed for a claim about other pools (superpopulation), not made here
 */
export type UnitKind = "token-group-day" | "pool-day" | "observation" | "day" | "token-group";
export const PRIMARY_UNIT: UnitKind = "day";

export function unitKeyOf(kind: UnitKind, t: Task, groups: Map<string, string>): string {
  const day = t.decidedAt.slice(0, 10);
  switch (kind) {
    case "token-group-day": return `g:${groups.get(t.pool) ?? t.pool}|${day}`;
    case "pool-day": return `p:${t.pool}|${day}`;
    case "observation": return `o:${t.observationId}`;
    case "day": return `d:${day}`;
    case "token-group": return `g:${groups.get(t.pool) ?? t.pool}`;
  }
}
