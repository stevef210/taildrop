# research/

Prototypes and checks that support `docs/research/`. Nothing in this folder is imported by the product (`src/`), and the product's results do not depend on it.

## continuous-envelope/

This folder extends the robust execution envelope (`src/engine/envelope.ts`) from fixed-price bins to continuous concentrated liquidity, the Uniswap v3 model used by Orca Whirlpools and Raydium CLMM. The maths, results and a feasibility discussion are in [`docs/research/CONTINUOUS-ENVELOPE.md`](../docs/research/CONTINUOUS-ENVELOPE.md).

| File | What it is |
|---|---|
| `clmm.ts` | The model: positions with liquidity L on [lo, hi]. It contains the brute-force ground truth (every coalition, run through the exact swap maths, with bisection for depth), the region algorithm (piecewise quadratic in s = √z with closed-form minimisers), the endpoints-only variant the review warns about, witness recovery, and a sub-bin discretisation for the existing engine. |
| `check.ts` | Runs the checks and writes `results.json`. The checks are: the review's counterexample, 1,000 random markets checked against brute force for every k (proceeds and depth), witnesses, the endpoints-only error, the discretisation sandwich through `src/engine/envelope.ts`, and scaling. |
| `results.json` | Output of the last run. |

Run from the repo root (needs `node_modules`):

```
npx tsx research/continuous-envelope/check.ts
```

Results of the run on 2026-12-04 (seed 20261204):

- **Counterexample.** V = 1/3, against 0.375 from endpoints only, which is 12.5 % too high.
- **Proceeds.** The region algorithm matches brute force on 4,538 of 4,538 comparisons (max relative error 4·10⁻¹⁴).
- **Depth.** It also matches on 4,538 of 4,538 (max error 2·10⁻¹¹ of capacity).
- **Witnesses.** 1,923 of 1,923 attain V_k.
- **Endpoints only.** Overstates V_k in every feasible case, by up to 32 %.
- **Discretisation sandwich.** Through the product engine it brackets the exact value in every case: 1,923 of 1,923 for proceeds and 4,538 of 4,538 for depth.
- **Speed.** 200 controllers and 398 positions take about 0.9 s.

## The Nakamoto reduction (test lives in `tests/`)

`tests/nakamoto.test.ts` checks four statements against the product's engine (`dualCurve`). They are proved in `docs/research/NOVELTY.md` §3:

1. **Every bin at or above τ.** This includes the case where every LP sits at one price p ≥ τ. Here the Exit Quorum is exactly the Nakamoto coefficient of the controllers' capacities, with threshold F + ΣA − q.
2. **One price below τ.** Q = 0.
3. **General case, bracketed.** Q always lies between the Nakamoto coefficient of in-band capacity (capacity priced at or above τ) and the Nakamoto coefficient of total capacity. On random markets each bound is tight in about 56 % of cases.
4. **General case, exactly.** Q is the minimum over z of Nakamoto coefficients with price-weighted weights T_i(z) = Σ_j a_ij (p_j − z)₊ and threshold T_f(z) + ΣT(z) − q(τ − z).

```
npx vitest run tests/nakamoto.test.ts
```
