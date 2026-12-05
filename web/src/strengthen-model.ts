/**
 * Pure helpers for the Strengthen tab. No React and no DOM, so tests run them directly.
 */

export interface StepLike { k: number; status: string; quote: number | null }

export type BufferCase =
  /** the budget holds for the larger sale too: nothing to add */
  | { kind: "holds" }
  /** holds today, but the larger sale needs reinforcement at this budget */
  | { kind: "needs"; quote: number }
  /** both need reinforcement; `ratio` = buffered ÷ unbuffered cost */
  | { kind: "more"; quote: number; ratio: number }
  /** no placement in the permitted bins carries the larger sale */
  | { kind: "unreachable" }
  | { kind: "unknown" };

/**
 * What a capacity buffer does at one budget: compare the unbuffered design with the one re-optimised
 * for the larger sale. The ratio is reported because it is not (1 + buffer): the program picks other
 * bins when the target moves.
 */
export function bufferCase(plain: StepLike | null | undefined, buffered: StepLike | null | undefined): BufferCase {
  if (!buffered) return { kind: "unknown" };
  if (buffered.status === "already-met") return { kind: "holds" };
  if (buffered.status !== "optimal" || buffered.quote === null) return { kind: buffered.status === "infeasible" ? "unreachable" : "unknown" };
  if (!plain || plain.status === "already-met" || plain.quote === null || plain.quote <= 0) return { kind: "needs", quote: buffered.quote };
  return { kind: "more", quote: buffered.quote, ratio: buffered.quote / plain.quote };
}

/**
 * The architect result the tab may build on (fetch the cost curve, extra budgets or the buffer for), and the key those
 * follow-up answers are filed under. While the page re-solves after a scenario change, the parent keeps showing the
 * previous result under the NEW key (busy); anything fetched for it then would be filed as the new result's and never
 * fetched again (a stale curve, or a spinner that never ends once the request is cancelled). So: none while busy, and
 * none for another pool.
 */
export function architectBase<R extends { pool: string }>(arch: { key: string; r: R | null; busy: boolean } | null, address: string): { key: string; r: R } | null {
  if (!arch || arch.busy || !arch.r || arch.r.pool !== address) return null;
  return { key: arch.key, r: arch.r };
}


// the shared number-input attributes (also used by the Monitor form), re-exported for the tab and its tests
export { EPS_INPUT, SIZE_INPUT, numberInputAccepts } from "./inputs.js";
