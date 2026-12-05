/**
 * Pure text helpers for the Exit Anatomy view (web/src/Anatomy.tsx), kept apart so they can be tested.
 *
 * A count is a fraction of modeled coalitions, never a probability. "all of them" is said only when
 * every coalition of that size fails; a fraction of at least one in ten is a percentage, so that 594 of
 * 816 is not rounded up to "all of them" and 81 of 153 is not rounded to "1 in 2".
 */

const SCALE: Array<[number, string]> = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"]];

/**
 * "1 in 88.2 million", "73%", "over 99%" or "all of them" for `failing` of `total` coalitions (decimal
 * strings, as the API sends them); null when none fail or either is missing.
 */
export function fractionText(failing: string | null | undefined, total: string | null | undefined): string | null {
  if (failing == null || total == null) return null;
  const f = BigInt(failing), t = BigInt(total);
  if (f <= 0n || t <= 0n) return null;
  if (f >= t) return "all of them";
  const r = Number(t) / Number(f);
  if (r < 10) {
    const p = Math.round((100 * Number(f)) / Number(t));
    return p >= 100 ? "over 99%" : `${p}%`;
  }
  for (const [v, w] of SCALE) if (r >= v) return `1 in ${(r / v).toLocaleString("en-US", { maximumSignificantDigits: 3 })} ${w}`;
  return `1 in ${Math.round(r).toLocaleString("en-US")}`;
}

/**
 * The heading count of the wallet-links table: "" when every wallet the heading names is linked, else
 * " (5 of 9)". `named` is how many wallets the heading speaks of, `linked` how many rows the table has.
 */
export function linkedOf(linked: number, named: number | null): string {
  return named !== null && named > linked ? ` (${linked} of ${named.toLocaleString("en-US")})` : "";
}
