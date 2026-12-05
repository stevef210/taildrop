/**
 * Attributes for the sale-scenario number inputs (sale size in USD, tolerance ε in %), shared by the Strengthen
 * objective and the Monitor form, and the browser's own validation rule for them. No React, no DOM.
 *
 * step "any": with a numeric step the browser accepts only min + n·step (with min 0.1 and step 0.5: 4.6 and 5.1,
 * never 5). Inside a <form> it then refuses to submit without a word (Strengthen's "Recompute all tabs"); elsewhere
 * the field is flagged invalid and the arrow keys snap to that grid (Monitor).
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
