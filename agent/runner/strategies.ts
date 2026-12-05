/**
 * First strategy family (spec §7.1): seller execution. A strategy picks an exit rule for "sell q of the long-tail
 * token in this pool"; the outcome is simulated proceeds against the sell-now control (an immediate sale of q on the
 * decision observation, not a no-trade arm). No price prediction.
 * Strategies are deterministic and read only DecisionInputs, so a decision is reproducible from its inputs.
 *
 * Roles:
 *   baseline      an unconditional rule the conditional policies are compared with (wait-one, split-3)
 *   policy        a conditional rule with a written hypothesis and falsifier, fixed before any outcome is seen
 *   sanity-check  a rule whose result is known in advance (sell-now ≈ 0 against its own control; quorum-guard ≡ sell-now)
 * Thresholds are registered constants. They are never tuned on outcomes: a new threshold is a new version.
 */
import { allAtOnce, splitOver, type ExitRule } from "../sim/branches.js";
import type { DecisionInputs } from "./types.js";

/** Sell everything on the next observation instead of this one. */
export const waitOne: ExitRule = { id: "wait-1", description: "sell everything on the next observation", plan: (q) => [{ obs: 1, amountIn: q }] };

/** The registered exit rules. Randomization draws among these; cf-exit-rule fills every one the decision did not use. */
export const EXIT_RULES: ExitRule[] = [allAtOnce, splitOver(3), waitOne];
export const RULE_IDS = EXIT_RULES.map((r) => r.id);

export type StrategyRole = "baseline" | "policy" | "sanity-check";

export interface Strategy {
  id: string;
  version: number;
  role: StrategyRole;
  description: string;
  /** policies only: what the rule bets on, and the result that rejects it (registered with the experiment design) */
  hypothesis?: string;
  falsifier?: string;
  /** gates this strategy uses beyond the common ones */
  exitQuorumFloor: number | null;
  /** the exit rule, from the registry */
  choose(x: DecisionInputs): string;
}
export const key = (s: Strategy) => `${s.id}@${s.version}`;

/** depth-drain@1: R_1 fell by at least this share since the previous read */
export const DRAIN_FALL = 0.10;
/** depth-drain@1: the previous read must be at most this old, relative to the decision observation */
export const DRAIN_MAX_GAP_SEC = 90 * 60;
/** margin-split@1: split only while one withdrawal still leaves at least this many times the sale (R_1 ≥ m·q) */
export const MARGIN_SPLIT_MIN = 10;

/** R_1 now against R_1 on the previous read: the relative change, or null when there is no comparable previous read */
export function depthChange1(x: DecisionInputs): number | null {
  if (x.R1 === null || x.R1Prev === null || !(x.R1Prev > 0)) return null;
  return x.R1 / x.R1Prev - 1;
}
/** distance to the k = 1 failure boundary, in sales: R_1 / q */
export function margin1(x: DecisionInputs): number | null {
  return x.R1 === null || x.qUi === null || !(x.qUi > 0) ? null : x.R1 / x.qUi;
}

export const STRATEGIES: Strategy[] = [
  { id: "sell-now", version: 1, role: "sanity-check", description: "Sell everything at once: the control's own rule, so its advantage against the control is ≈ 0 by construction.",
    exitQuorumFloor: null, choose: () => "all-at-once" },
  { id: "split-3", version: 1, role: "baseline", description: "Sell in three equal slices over three observations, unconditionally.",
    exitQuorumFloor: null, choose: () => "split-3" },
  { id: "wait-one", version: 1, role: "baseline", description: "Sell everything on the next observation, unconditionally: plain delay at fee-wait's horizon, so fee-conditioned timing can be told apart from waiting.",
    exitQuorumFloor: null, choose: () => "wait-1" },
  { id: "fee-wait", version: 1, role: "policy", description: "Wait one observation when the variable fee lifts the active-bin fee 5 % or more above the base fee; otherwise sell at once.",
    hypothesis: "An elevated variable fee decays within one observation, so waiting while it is elevated beats selling now by more than waiting unconditionally does.",
    falsifier: "On decisions where the fee is elevated, the wait-1 branch's advantage over sell-now is not larger than on decisions where it is not (equivalently fee-wait@1 does not beat wait-one@1 and sell-now on the same decision observations).",
    exitQuorumFloor: null, choose: (x) => (x.activeFee !== null && x.baseFee !== null && x.baseFee > 0 && x.activeFee / x.baseFee >= 1.05 ? "wait-1" : "all-at-once") },
  { id: "depth-drain", version: 1, role: "policy",
    description: `Wait one observation, except sell at once when R_1 fell ${DRAIN_FALL * 100} % or more since the previous research-valid read (at most ${DRAIN_MAX_GAP_SEC / 60} min older), or when there is no such read.`,
    hypothesis: "Falling worst-case depth persists for at least one more observation (withdrawals and adverse moves come in runs), so waiting costs more after a drop than otherwise.",
    falsifier: `On decisions where R_1 fell ≥ ${DRAIN_FALL * 100} % since the previous read, the wait-1 branch's advantage over sell-now is not below its advantage on decisions where R_1 did not fall that much (equivalently depth-drain@1 does not beat wait-one@1 on the same decision observations).`,
    exitQuorumFloor: null,
    // R_1 ≤ (1 − fall)·R_1,prev, compared as products so a fall of exactly the threshold counts
    choose: (x) => (depthChange1(x) === null || x.R1! <= (1 - DRAIN_FALL) * x.R1Prev! ? "all-at-once" : "wait-1") },
  { id: "margin-split", version: 1, role: "policy",
    description: `Split over three observations while one withdrawal still leaves ${MARGIN_SPLIT_MIN}× the sale (R_1 ≥ ${MARGIN_SPLIT_MIN}·q); otherwise sell at once.`,
    hypothesis: "Splitting lowers price impact but leaves the later slices exposed to withdrawals; that exposure costs more when one withdrawal would leave little depth, so split-3 does better relative to sell-now when the margin R_1/q is wide than when it is thin.",
    falsifier: `The split-3 branch's advantage over sell-now on decisions with R_1 ≥ ${MARGIN_SPLIT_MIN}·q is not larger than on decisions with R_1 < ${MARGIN_SPLIT_MIN}·q (equivalently margin-split@1 does not beat split-3@1 on the same decision observations).`,
    exitQuorumFloor: null, choose: (x) => { const m = margin1(x); return m !== null && m >= MARGIN_SPLIT_MIN ? "split-3" : "all-at-once"; } },
  { id: "quorum-guard", version: 1, role: "sanity-check",
    description: "Sell at once while the Exit Quorum at this size is at least 2. Redundant by construction: the common liquidity gate (q ≤ 0.25·R_1) already implies R_1 ≥ 4q > q, so Q ≥ 2 on every decision that passes it, and quorum-guard decides exactly as sell-now. Kept as a check that the two gates agree (ledger check L7).",
    exitQuorumFloor: 2, choose: () => "all-at-once" },
];
