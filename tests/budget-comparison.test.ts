/**
 * The k = 1 vs k = 2 table of scripts/panel-study.ts (scripts/lib/budget-comparison.ts), on a small
 * synthetic panel where availability differs by budget: pools with one LP have a value after one
 * withdrawal but none after two (the collector stores a curve only up to the number of LPs).
 *
 * The Dec 4 R2 audit found rows of reports/panel-study.md with fewer observations breakable after 2
 * withdrawals than after 1 (e.g. $10,000 within 2 %: 7,035 then 7,017), impossible on one population.
 * The old code skipped unavailable values per budget, so its columns had different populations, and
 * divided misses by every snapshot. `oldEarlyCell` below is that code, verbatim in logic.
 */
import { describe, expect, it } from "vitest";
import { budgetComparison, type BudgetRow } from "../scripts/lib/budget-comparison.js";

const relTol = 1e-9;
/** the removed earlyStudy loop of scripts/panel-study.ts (before this fix), for one cell */
function oldEarlyCell(src: BudgetRow[], eps: number, usd: number) {
  let n = 0; const fr = [0, 0, 0], fails = [0, 0, 0];
  for (const r of src) {
    const e = r.eps!.find((x) => x.eps === eps); if (!e) continue;
    const q = usd / r.chain!.soldUsd!; const tol = q * relTol;
    n++;
    for (const k of [1, 2]) {
      const ex = e.Rk[k], nv = k === 1 ? e.naive1 : e.naive2;
      if (ex === undefined || ex === null || nv === null || nv === undefined) continue;
      if (ex < q - tol) { fails[k]++; if (nv >= q - tol) fr[k]++; }
    }
  }
  return { snapshots: n, breakable1: fails[1], breakable2: fails[2], unconditional1: fr[1] / n, unconditional2: fr[2] / n };
}

// sale: $5 of a token priced $1, so q = 5 tokens; a depth below 5 breaks it
const row = (pool: string, Rk: Array<number | null>, naive1: number | null, naive2: number | null, soldUsd: number | null = 1): BudgetRow =>
  ({ pool, chain: { soldUsd }, eps: [{ eps: 0.05, Rk, naive1, naive2 }] });
const panel: BudgetRow[] = [
  // two LPs: breakable by 1 and by 2; the largest-LP test calls it safe after 1 exit (6 ≥ 5)
  row("A", [10, 4, 1], 6, 1),
  // two LPs: breakable by 2 only; the largest-LP test calls it safe after 2 (5 ≥ 5)
  row("B", [10, 6, 3], 6, 5),
  // two LPs: never breakable within 2
  row("C", [10, 8, 7], 9, 8),
  // one LP each: breakable by 1; no value after 2 withdrawals (curve ends, naive2 null)
  row("S1", [10, 2], 2, null), row("S2", [10, 1], 1, null), row("S3", [10, 3], 3, null),
  // no LP at all: no value at k = 1 or 2
  row("Z", [3], null, null),
  // two LPs, largest-LP value missing at k = 1 only
  row("H", [10, 4, 1], null, 1),
  // no USD price: not an observation
  row("P", [10, 4, 1], 6, 1, null),
];

describe("k = 1 vs k = 2 comparison when availability differs by budget", () => {
  it("the old per-budget skipping reports fewer breakable observations after 2 withdrawals than after 1", () => {
    const old = oldEarlyCell(panel.filter((r) => r.chain?.soldUsd), 0.05, 5);
    expect(old.snapshots).toBe(8);
    // k = 1 counts A, S1, S2, S3; k = 2 counts A, B, H: an impossible drop on one population
    expect(old.breakable1).toBe(4);
    expect(old.breakable2).toBe(3);
    expect(old.breakable2).toBeLessThan(old.breakable1);
    // and the unconditional rate counts the unavailable comparisons (Z, H at k = 1, S* at k = 2) as not missed
    expect(old.unconditional1).toBe(1 / 8);
  });

  it("per budget: each count names its comparable population and why values are missing", () => {
    const c = budgetComparison(panel, 0.05, 5);
    expect(c.observations).toBe(8);
    expect(c.pools).toBe(8);
    expect(c.perBudget.k1).toMatchObject({ comparable: 6, missing: 2, missingReasons: { exactCurveEnds: 1, exactNull: 0, heuristicMissing: 1 }, failures: 4, disagreements: 1, rateOfFailures: 1 / 4, rateOfComparable: 1 / 6, poolsWithDisagreement: 1 });
    expect(c.perBudget.k2).toMatchObject({ comparable: 4, missing: 4, missingReasons: { exactCurveEnds: 4, exactNull: 0, heuristicMissing: 0 }, failures: 3, disagreements: 1, rateOfFailures: 1 / 3, rateOfComparable: 1 / 4 });
    // still different populations: the per-budget failures alone are not monotone
    expect(c.perBudget.k2.failures).toBeLessThan(c.perBudget.k1.failures);
    // no rate over every observation
    expect(JSON.stringify(c)).not.toMatch(/unconditional/i);
  });

  it("on the common population the table is monotone: breakable by 2 ≥ breakable by 1", () => {
    const c = budgetComparison(panel, 0.05, 5).common;
    // A, B and C are comparable at both budgets (H lacks k = 1, S1–S3 and Z lack k = 2)
    expect(c.comparable).toBe(3);
    expect(c.excluded).toBe(5);
    expect(c.pools).toBe(3);
    expect(c.failures).toEqual({ k1: 1, k2: 2 });
    expect(c.failures.k2).toBeGreaterThanOrEqual(c.failures.k1);
    expect(c.exactNonMonotone).toBe(0);
    expect(c.disagreements).toEqual({ k1: 1, k2: 1 });
    expect(c.rateOfFailures).toEqual({ k1: 1, k2: 0.5 });
    expect(c.rateOfComparable).toEqual({ k1: 1 / 3, k2: 1 / 3 });
    expect(c.poolsWithDisagreement).toBe(2);
  });

  it("monotone on the common population across random panels; counts a non-increasing violation if one is fed in", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const rows: BudgetRow[] = [];
    for (let i = 0; i < 400; i++) {
      const lps = Math.floor(rnd() * 4); // 0..3 LPs
      const Rk = [100]; for (let k = 1; k <= lps; k++) Rk.push(Rk[k - 1] * rnd());
      const nv = (k: number) => (k <= lps ? Rk[k] + rnd() * (100 - Rk[k]) : null); // largest-LP never below exact
      rows.push(row(`p${i % 37}`, Rk, nv(1), nv(2), 1 + rnd() * 3));
    }
    for (const usd of [5, 20, 50, 90]) {
      const c = budgetComparison(rows, 0.05, usd);
      expect(c.common.failures.k2).toBeGreaterThanOrEqual(c.common.failures.k1);
      expect(c.common.exactNonMonotone).toBe(0);
      expect(c.common.comparable + c.common.excluded).toBe(c.observations);
    }
    const bad = budgetComparison([row("X", [10, 4, 6], 6, 6)], 0.05, 5).common;
    expect(bad.exactNonMonotone).toBe(1);
  });

  it("rounds rates with the given function and returns null rates on empty sets", () => {
    const c = budgetComparison(panel, 0.05, 5, { round: (x) => Number(x.toPrecision(2)) });
    expect(c.perBudget.k1.rateOfComparable).toBe(0.17);
    const none = budgetComparison([row("Z", [3], null, null)], 0.05, 5);
    expect(none.perBudget.k1).toMatchObject({ comparable: 0, rateOfFailures: null, rateOfComparable: null });
    expect(none.common.rateOfFailures).toEqual({ k1: null, k2: null });
  });
});
