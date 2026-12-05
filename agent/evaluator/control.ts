/**
 * The control, named in one place. The seller-execution control is "sell everything on the decision observation".
 * The runner calls its branch `no-trade-control` today; another session may rename it `sell-now-control`. Every
 * evaluator read goes through these helpers, so either name (or both, in a mixed ledger) works.
 */

/** Branch kinds that mean "the control" (current name first). */
export const CONTROL_BRANCH_KINDS: readonly string[] = ["no-trade-control", "sell-now-control"];
/** The control's exit rule: immediate full sale on the decision observation. */
export const CONTROL_RULE = "all-at-once";
/** The comparator's name in evaluation records, independent of what the ledger calls the branch. */
export const COMPARATOR = "sell-now-control";

export const isControlKind = (kind: string | null | undefined) => kind != null && CONTROL_BRANCH_KINDS.includes(kind);
/** A control branch: a control kind and flagged as the control. */
export const isControlBranch = (b: { branch_kind?: string | null; kind?: string | null; is_control?: number | boolean | null }) =>
  Boolean(b.is_control) && (isControlKind(b.branch_kind) || isControlKind(b.kind));
