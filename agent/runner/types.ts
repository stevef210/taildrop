/**
 * Ledger rows of the Undertow experiment runner (spec §7, Phase 4).
 *
 * A tick decides, for every (strategy, candidate), exactly once: "taken" or "rejected" with the gate that stopped it.
 * The decision is written at the tick with what was knowable then. The marker later fills the branches
 * (agent/sim/branches.ts) once enough following observations exist, for every taken decision and a seeded sample of
 * rejected ones ("would-have"). Paper only: nothing here signs or sends anything.
 */
import type { PaperTradeRow, StoreBranchKind } from "../sim/branches.js";

/** §7.3 gates, in the order they are checked. The first that fails names the rejection. */
export const GATES = ["kill-switch", "data-quality", "duplicate", "holdout-seal", "budget", "risk-limit", "liquidity", "exit-quorum"] as const;
export type Gate = (typeof GATES)[number];

/** A seller task: sell `sizeFraction` of the pool's sellable depth to −eps on its long-tail side. */
export interface Candidate { key: string; pool: string; sizeBucket: string; sizeFraction: number }

export interface TickRow {
  id: string;
  run_id: string;
  tick_at: string;
  /** candidate keys, in order */
  candidates: string[];
  /** strategy ids as id@version, in order */
  strategies: string[];
  kill_switch: boolean;
}

/** What a decision saw. Every value comes from the decision observation (available_at ≤ decided_at). */
export interface DecisionInputs {
  observationId: number | null;
  observedAt: string | null;
  availableAt: string | null;
  qualityTier: string | null;
  side: "sellX" | "sellY" | null;
  spot: number | null;
  activeFee: number | null;
  baseFee: number | null;
  /** worst-case depth to −eps with 0 and 1 LP controllers withdrawn, sold-token UI */
  R0: number | null;
  R1: number | null;
  /** sale size, sold-token UI and raw */
  qUi: number | null;
  amountInRaw: string | null;
  /** Exit Quorum at this size (null: no finite quorum) */
  Q: number | null;
  controllers: number | null;
  /** the previous research-valid read of the pool (available before the decision observation, at most
   *  DRAIN_MAX_GAP_SEC older) and R_1 on it, same side and eps; null when there is none */
  prevObservationId: number | null;
  prevAvailableAt: string | null;
  R1Prev: number | null;
}

export interface DecisionRow {
  id: string;
  tick_id: string;
  experiment_id: string;
  strategy: string;
  candidate_key: string;
  pool: string;
  decided_at: string;
  action: "taken" | "rejected";
  /** exit rule the policy chose (null when rejected before the policy ran) */
  policy_rule: string | null;
  /** exit rule actually logged: the policy's, or the randomized draw's */
  logged_rule: string | null;
  /** the seeded coin chose this decision for randomization */
  randomized: boolean;
  /** probability that the logging policy picks logged_rule; set on every taken decision */
  propensity: number | null;
  seed: string;
  inputs: DecisionInputs;
  input_hash: string;
}

export interface RejectionRow {
  decision_id: string;
  gate: Gate;
  detail: string;
  /** every gate that would have failed, in check order */
  failing: Gate[];
  /** the seeded marker sample: this rejection gets a would-have branch set */
  marked: boolean;
}

/** The marker's result for one decision: sim branch set mapped to store rows. */
export interface OutcomeRow {
  decision_id: string;
  would_have: boolean;
  marked_at: string;
  status: "filled" | "unavailable";
  reason: string | null;
  following_observation_ids: number[];
  opportunity: { id: string; experiment_id: string | null; pool: string; decided_at: string; features: unknown; dependence_group: string } | null;
  branches: Array<{ id: string; kind: StoreBranchKind; is_control: boolean; params: any }>;
  paperTrades: PaperTradeRow[];
  quorum: { eps: number; q: number; Q: number | null; controllers: number } | null;
}

/** Where the runner writes. MemoryLedger (ledger.ts) for tests and replays; the store adapter after migration 4. */
export interface Ledger {
  addTick(t: TickRow): void;
  addDecision(d: DecisionRow, r: RejectionRow | null): void;
  addOutcome(o: OutcomeRow): void;
  /** decisions not yet marked (taken, or rejected and marked), oldest first */
  pendingOutcomes(): DecisionRow[];
  /** the last decision of this strategy for this candidate before this tick, or null */
  lastDecision(strategy: string, candidateKey: string): DecisionRow | null;
  /** taken decisions of this strategy on this pool on this UTC day */
  takenOnDay(strategy: string, pool: string, day: string): number;
  /** optional: run `write` as one transaction, closing the audit batch `what` for the rows it wrote inside it. The
   *  runner writes each tick, and each mark, through it. Without it the rows are written one by one. */
  commit?(what: string, t: string, write: () => void): void;
}
