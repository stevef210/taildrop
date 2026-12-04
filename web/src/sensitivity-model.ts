/**
 * Pure helpers for the pool page's Sensitivity tab. No React and no DOM, so tests run them directly.
 */

export interface RefRow { label: string; relToRef: number; quorum: number | null }

/** Q ordered for "fewest withdrawals": a finite count is below ∞ (null). */
const qKey = (q: number | null) => (q === null ? Infinity : q);

/**
 * How far Q moves when only the reference price moves (same token quantity, tolerance, liquidity and
 * ownership). `changes` is true when some reference gives a different Q from the one used; `low` and
 * `high` are the rows with the fewest and the most withdrawals (the first such row by price shift).
 * Null when there are fewer than two rows or no "used" row.
 */
export function referenceSwing(rows: RefRow[] | null | undefined): { changes: boolean; used: RefRow; low: RefRow; high: RefRow } | null {
  if (!rows || rows.length < 2) return null;
  const used = rows.find((r) => r.label === "used");
  if (!used) return null;
  const sorted = [...rows].sort((x, y) => x.relToRef - y.relToRef);
  let low = sorted[0], high = sorted[0];
  for (const r of sorted) {
    if (qKey(r.quorum) < qKey(low.quorum)) low = r;
    if (qKey(r.quorum) > qKey(high.quorum)) high = r;
  }
  return { changes: rows.some((r) => r.quorum !== used.quorum), used, low, high };
}

/** "−2%" / "+2%" / "the reference used" for a row of referenceSensitivity. */
export function refShiftText(r: RefRow): string {
  if (r.label === "used") return "the reference used";
  const p = +(Math.abs(r.relToRef) * 100).toFixed(2);
  return `${r.relToRef >= 0 ? "+" : "−"}${p}% from the reference`;
}
