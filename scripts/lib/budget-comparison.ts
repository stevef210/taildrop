/**
 * k = 1 and 2 comparison for scripts/panel-study.ts: the largest-LP stress test against the exact
 * worst case after one and after two LP withdrawals, on collector rows.
 *
 * Why this is its own module (Dec 4 R2 audit): the earlier table skipped an unavailable value
 * separately for each budget, so "breakable by 1" and "breakable by 2" were counted over different
 * observations and could show fewer breakable observations after 2 withdrawals than after 1, which
 * cannot happen on one population (the exact worst depth is non-increasing in k). It also divided
 * misses by every snapshot, which counts an unavailable comparison as "not missed".
 *
 * Here every count names its population:
 *  - perBudget.k1 / k2: the observations comparable at that budget (exact and largest-LP depth
 *    after k exits both recorded). Populations differ between k1 and k2; do not compare across k.
 *  - common: the observations comparable at both budgets. Cross-budget statements use this set;
 *    failures.k2 ≥ failures.k1 holds on it whenever the exact curve is non-increasing
 *    (exactNonMonotone counts the observations where it is not, and should be 0).
 * Rates are over modeled failures (conditional miss rate) or over comparable observations; none is
 * over all observations.
 *
 * Why a value is missing (missingReasons): the collector stores a depth curve only up to the pool's
 * number of LPs (src/engine/quorum.ts: length n + 1), so a pool with fewer than k LPs has no entry
 * at k (exactCurveEnds) and its naive value is null; exactNull = an entry that is null or not
 * finite; heuristicMissing = the exact value is usable but the largest-LP value is not.
 */

export type BudgetEps = { eps: number; Rk: Array<number | null>; naive1?: number | null; naive2?: number | null };
export type BudgetRow = { pool: string; chain?: { soldUsd?: number | null } | null; eps?: BudgetEps[] };

export const usable = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export type MissingReasons = { exactCurveEnds: number; exactNull: number; heuristicMissing: number };
export type BudgetCell = {
  /** comparable at this budget: exact and largest-LP depth after k exits both usable */
  comparable: number;
  /** observations − comparable */
  missing: number;
  missingReasons: MissingReasons;
  /** comparable observations where the exact worst k exits leave less than the sale */
  failures: number;
  /** failures where the largest-LP test leaves at least the sale (it calls the sale safe) */
  disagreements: number;
  /** disagreements / failures (null when there are no failures) */
  rateOfFailures: number | null;
  /** disagreements / comparable (null when nothing is comparable) */
  rateOfComparable: number | null;
  poolsWithDisagreement: number;
};
export type CommonCell = {
  /** observations comparable at both k = 1 and k = 2 */
  comparable: number;
  /** observations not comparable at both budgets */
  excluded: number;
  pools: number;
  failures: { k1: number; k2: number };
  disagreements: { k1: number; k2: number };
  rateOfFailures: { k1: number | null; k2: number | null };
  rateOfComparable: { k1: number | null; k2: number | null };
  /** breakable by 1 exit but not by 2 (impossible for a non-increasing exact curve; must be 0) */
  exactNonMonotone: number;
  poolsWithDisagreement: number;
};
export type BudgetComparison = {
  eps: number;
  usd: number;
  /** rows with a curve at this ε and a positive USD price of the sold token */
  observations: number;
  pools: number;
  perBudget: { k1: BudgetCell; k2: BudgetCell };
  common: CommonCell;
};

type Obs = { pool: string; ok: boolean; fail: boolean; dis: boolean; why: keyof MissingReasons | null };

function observe(e: BudgetEps, k: 1 | 2, q: number, tol: number, pool: string): Obs {
  const ex = e.Rk[k], nv = k === 1 ? e.naive1 : e.naive2;
  let why: keyof MissingReasons | null = null;
  if (e.Rk.length <= k) why = "exactCurveEnds";
  else if (!usable(ex)) why = "exactNull";
  else if (!usable(nv)) why = "heuristicMissing";
  if (why) return { pool, ok: false, fail: false, dis: false, why };
  const fail = (ex as number) < q - tol;
  return { pool, ok: true, fail, dis: fail && (nv as number) >= q - tol, why: null };
}

/**
 * One (ε, sale) cell. `round` is applied to the rates (the study rounds to 4 significant digits).
 * The sale in sold-token units is usd / soldUsd; a value below q·(1 − relTol) breaks it.
 */
export function budgetComparison(rows: BudgetRow[], eps: number, usd: number, opts: { relTol?: number; round?: (x: number) => number } = {}): BudgetComparison {
  const relTol = opts.relTol ?? 1e-9, round = opts.round ?? ((x: number) => x);
  const ratio = (a: number, b: number) => (b ? round(a / b) : null);
  const pools = new Set<string>();
  const per: Record<1 | 2, Obs[]> = { 1: [], 2: [] };
  let observations = 0;
  for (const r of rows) {
    const soldUsd = r.chain?.soldUsd;
    if (!usable(soldUsd) || !(soldUsd > 0)) continue;
    const e = r.eps?.find((x) => x.eps === eps);
    if (!e) continue;
    const q = usd / soldUsd, tol = q * relTol;
    observations++; pools.add(r.pool);
    per[1].push(observe(e, 1, q, tol, r.pool));
    per[2].push(observe(e, 2, q, tol, r.pool));
  }
  const cell = (xs: Obs[]): BudgetCell => {
    const ok = xs.filter((x) => x.ok), failures = ok.filter((x) => x.fail).length, dis = ok.filter((x) => x.dis);
    const missingReasons: MissingReasons = { exactCurveEnds: 0, exactNull: 0, heuristicMissing: 0 };
    for (const x of xs) if (x.why) missingReasons[x.why]++;
    return {
      comparable: ok.length, missing: xs.length - ok.length, missingReasons, failures, disagreements: dis.length,
      rateOfFailures: ratio(dis.length, failures), rateOfComparable: ratio(dis.length, ok.length), poolsWithDisagreement: new Set(dis.map((x) => x.pool)).size,
    };
  };
  // common population: comparable at both budgets
  const both = per[1].map((a, i) => [a, per[2][i]] as const).filter(([a, b]) => a.ok && b.ok);
  const f1 = both.filter(([a]) => a.fail).length, f2 = both.filter(([, b]) => b.fail).length;
  const d1 = both.filter(([a]) => a.dis).length, d2 = both.filter(([, b]) => b.dis).length;
  const common: CommonCell = {
    comparable: both.length, excluded: observations - both.length, pools: new Set(both.map(([a]) => a.pool)).size,
    failures: { k1: f1, k2: f2 }, disagreements: { k1: d1, k2: d2 },
    rateOfFailures: { k1: ratio(d1, f1), k2: ratio(d2, f2) }, rateOfComparable: { k1: ratio(d1, both.length), k2: ratio(d2, both.length) },
    exactNonMonotone: both.filter(([a, b]) => a.fail && !b.fail).length,
    poolsWithDisagreement: new Set(both.filter(([a, b]) => a.dis || b.dis).map(([a]) => a.pool)).size,
  };
  return { eps, usd, observations, pools: pools.size, perBudget: { k1: cell(per[1]), k2: cell(per[2]) }, common };
}
