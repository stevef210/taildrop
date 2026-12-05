/**
 * Row shapes of the experiment ledger (migrations 4 and 5), as Store.addTick / addDecision / addOutcome take them. They are
 * structurally the runner's TickRow, DecisionRow, RejectionRow and OutcomeRow (agent/runner/types.ts), so the runner's
 * Ledger can write them as they are.
 */

/** §7.3 gates, in check order. A rejection names the first that failed. */
export const GATES = ["kill-switch", "data-quality", "duplicate", "holdout-seal", "budget", "risk-limit", "liquidity", "exit-quorum"] as const;
export type Gate = (typeof GATES)[number];

/**
 * §7.2 branch kinds, written to `branches.arm` (migration 5). The control is `sell-now-control`, an immediate sale of
 * the whole size on the decision observation. Rows written under migration 4 keep `branch_kind = 'no-trade-control'`;
 * the `ledger_branches` view reads them under the new name.
 */
export const BRANCH_KINDS = ["taken", "sell-now-control", "cf-size", "cf-delay", "cf-exit-rule", "cf-worst-k"] as const;
export type BranchKind = (typeof BRANCH_KINDS)[number];
/** the control's §7.2 kind */
export const CONTROL_KIND: BranchKind = "sell-now-control";

export interface LedgerTick {
  id: string;
  run_id: string;
  tick_at: string;
  candidates: string[];
  strategies: string[];
  kill_switch: boolean;
}

export interface LedgerDecision {
  id: string;
  tick_id: string;
  experiment_id: string | null;
  strategy: string;
  candidate_key: string;
  pool: string;
  decided_at: string;
  action: "taken" | "rejected";
  policy_rule: string | null;
  logged_rule: string | null;
  randomized: boolean;
  propensity: number | null;
  seed: string;
  /** what the decision saw; `observationId` in it is stored as decisions.observation_id */
  inputs: { observationId?: number | null; [k: string]: unknown };
  input_hash: string;
}

export interface LedgerRejection {
  decision_id: string;
  gate: Gate;
  detail: string;
  failing: Gate[];
  marked: boolean;
}

export interface LedgerBranch {
  id: string;
  /** coarse store kind (immediate | delayed | no-trade | exit-variant); the sell-now control is "immediate" */
  kind: "immediate" | "delayed" | "no-trade" | "exit-variant";
  is_control: boolean;
  /** params.kind / params.variant carry the §7.2 kind and variant when the fields below are absent */
  params: any;
  /** the §7.2 kind (stored in branches.arm) */
  arm?: BranchKind;
  variant?: string;
}

export interface LedgerPaperTrade {
  id: string; branch_id: string; pool: string; side: "buy" | "sell"; sold_mint: string | null; size_sold: number | null; size_usd: number | null;
  decided_at: string; entry_at: string | null; entry_price: number | null; exit_at: string | null; exit_price: number | null;
  fees_quote: number | null; pnl_quote: number | null; pnl_usd: number | null; status: "open" | "closed" | "failed" | "cancelled";
  sim_version: string | null; sim_json: string | null;
}

export interface LedgerOutcome {
  decision_id: string;
  would_have: boolean;
  marked_at: string;
  status: "filled" | "unavailable";
  reason: string | null;
  following_observation_ids: number[];
  opportunity: { id: string; experiment_id: string | null; pool: string; decided_at: string; features: unknown; dependence_group: string } | null;
  branches: LedgerBranch[];
  paperTrades: LedgerPaperTrade[];
  quorum: unknown;
}
