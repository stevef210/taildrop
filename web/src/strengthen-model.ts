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

/**
 * The objective form's number inputs. step "any": with a numeric step the browser's constraint validation accepts only
 * min + n·step (with min 0.1 and step 0.5: 4.6 and 5.1, never 5), and silently refuses to submit the form otherwise.
 */
export const SIZE_INPUT = { min: 1, step: "any" } as const;
export const EPS_INPUT = { min: 0.1, max: 99, step: "any" } as const;

/** HTML constraint validation for a number input's value (range and step), as the browser applies it on submit. */
export function numberInputAccepts(value: number, a: { min?: number; max?: number; step?: number | "any" }): boolean {
  if (!Number.isFinite(value)) return false;
  if (a.min !== undefined && value < a.min) return false;
  if (a.max !== undefined && value > a.max) return false;
  const step = a.step ?? 1;
  if (step === "any") return true;
  const n = (value - (a.min ?? 0)) / step;
  return Math.abs(n - Math.round(n)) < 1e-9;
}
