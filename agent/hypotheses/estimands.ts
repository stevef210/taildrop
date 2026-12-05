/**
 * The estimands a hypothesis may name, and the families they belong to. Each id is defined in
 * docs/agent/ESTIMANDS.md (the test in hypotheses.test.ts checks that the file states every id here, and that F1's id is
 * the evaluator's own constant). A draft naming anything else is rejected by the rule checker.
 */

export interface EstimandDef {
  id: string;
  family: string;
  /** where the per-unit outcome comes from: later feature values ("features") or the experiment ledger's branches ("ledger") */
  outcomeSource: "features" | "ledger";
  units: string;
  /** the independence unit (ESTIMANDS.md §2) */
  unit: string;
  /** section of ESTIMANDS.md that defines it */
  doc: string;
  /** whether agent/evaluator computes it today */
  evaluator: "built" | "not built";
}

export const FAMILIES = {
  "F1.seller-execution": "Seller execution: rules for selling q of a token, against the sell-now control (ESTIMANDS.md §1).",
  "F2.signals": "Signals: a feature at the decision observation against a later outcome (ESTIMANDS.md §9).",
} as const;
export type Family = keyof typeof FAMILIES;

export const ESTIMANDS: Record<string, EstimandDef> = {
  "F1.seller-execution.advantage-bps@1": {
    id: "F1.seller-execution.advantage-bps@1", family: "F1.seller-execution", outcomeSource: "ledger",
    units: "bps of the sell-now control", unit: "UTC day across the watchlist (90 min purge)", doc: "ESTIMANDS.md §1.4", evaluator: "built",
  },
  "F2.signal.rank-ic@1": {
    id: "F2.signal.rank-ic@1", family: "F2.signals", outcomeSource: "features",
    units: "Spearman rank correlation", unit: "UTC day across the watchlist (purge = one outcome horizon)", doc: "ESTIMANDS.md §9.1", evaluator: "not built",
  },
  "F2.signal.event-contrast@1": {
    id: "F2.signal.event-contrast@1", family: "F2.signals", outcomeSource: "features",
    units: "the outcome's own units (difference of means)", unit: "UTC day across the watchlist (purge = one outcome horizon)", doc: "ESTIMANDS.md §9.2", evaluator: "not built",
  },
};

/** prefix of hypothesis ids in a family: F2.signals → "F2" */
export const familyPrefix = (family: string) => family.split(".")[0];
