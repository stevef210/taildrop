/**
 * First strategy family (spec §7.1): seller execution. A strategy picks an exit rule for "sell q of the long-tail
 * token in this pool"; the outcome is simulated proceeds against the sell-now control. No price prediction.
 * Strategies are deterministic and read only DecisionInputs, so a decision is reproducible from its inputs.
 */
import { allAtOnce, splitOver, type ExitRule } from "../sim/branches.js";
import type { DecisionInputs } from "./types.js";

/** Sell everything on the next observation instead of this one. */
export const waitOne: ExitRule = { id: "wait-1", description: "sell everything on the next observation", plan: (q) => [{ obs: 1, amountIn: q }] };

/** The registered exit rules. Randomization draws among these; cf-exit-rule fills every one the decision did not use. */
export const EXIT_RULES: ExitRule[] = [allAtOnce, splitOver(3), waitOne];
export const RULE_IDS = EXIT_RULES.map((r) => r.id);

export interface Strategy {
  id: string;
  version: number;
  description: string;
  /** gates this strategy uses beyond the common ones */
  exitQuorumFloor: number | null;
  /** the exit rule, from the registry */
  choose(x: DecisionInputs): string;
}
export const key = (s: Strategy) => `${s.id}@${s.version}`;

export const STRATEGIES: Strategy[] = [
  { id: "sell-now", version: 1, description: "Sell everything at once (the control's rule; its P&L against the control is a sanity check, ≈ 0).",
    exitQuorumFloor: null, choose: () => "all-at-once" },
  { id: "split-3", version: 1, description: "Sell in three equal slices over three observations.",
    exitQuorumFloor: null, choose: () => "split-3" },
  { id: "fee-wait", version: 1, description: "Wait one observation when the variable fee lifts the active-bin fee 5 % or more above the base fee; otherwise sell at once.",
    exitQuorumFloor: null, choose: (x) => (x.activeFee !== null && x.baseFee !== null && x.baseFee > 0 && x.activeFee / x.baseFee >= 1.05 ? "wait-1" : "all-at-once") },
  { id: "quorum-guard", version: 1, description: "Sell at once, but only while the Exit Quorum at this size is at least 2 (exit-quorum gate).",
    exitQuorumFloor: 2, choose: () => "all-at-once" },
];
