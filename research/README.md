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

## joint-repair/

A prototype of fractional joint liquidity repair (`docs/research/FAILURE-ANATOMY.md` §8). It asks what protecting a fraction y_i ∈ [0, 1] of existing provider i, and/or adding new protected capacity in candidate bins, costs at the least so that a sale survives any k withdrawals. The program is a linear program with one row per (failure condition, k-coalition). It is solved by cutting planes over a small dense simplex in `repair.ts`; the product's `src/engine/lp.ts` solves covering programs only, and the y ≤ 1 bounds are not covering rows. There are no new dependencies.

| File | What it is |
|---|---|
| `repair.ts` | Float failure conditions, the simplex (solved through its dual), the cutting-plane loop, and an internal duality-certificate check. It also builds the repaired market for an independent engine check. |
| `check.ts` | Random markets against brute force and the engine, plus the four recordings. Writes `results.json`. |

```
npx tsx research/joint-repair/check.ts
```

Results of the run on 2026-12-04:

- **Random markets.** 400 seeds give 3,846 repairs (protect, add and joint for every k from Q to n).
  - Every one is feasible against brute force over every k-coalition.
  - Every one survives k withdrawals in the product engine (`dualCurve`, evaluated at τ(1 − 10⁻⁹) because the LP meets conditions with equality).
  - Every one has a valid duality certificate.
  - No fractional optimum costs more than the cheapest whole-provider protection.
- **KLED/SOL.**
  - Protect-only: $131.76 at k = 8 (13.61% of one provider, 8ryc…), $300.87 at k = 9, $472.94 at k = 10, and $1,902.00 when every provider may leave (k = 60).
  - Add-new: $100.34 at k = 8, in the certificate's own candidate bins. This equals the certificate's Strengthen answer (1.55793 SOL).
- **The two kinds of cost are not comparable.** Protection needs the provider's consent and costs it the option to withdraw. Adding liquidity needs new capital. Whether a given Meteora position can be locked this way is not verified.

## lp-wallets/

Who the exits depend on: positions, strategies, program-owned owners, wallets across pools, and a prototype join of Exit Anatomy × Nexus × What changed for the four recordings. Findings are in [`docs/research/LP-WALLETS.md`](../docs/research/LP-WALLETS.md). Inputs are committed data only (`baselines/`, `examples/`, `reports/nexus-owners.json` or else `reports/nexus.json`, `reports/change-study.json`, `reports/panel-latest.json`).

| File | What it is |
|---|---|
| `wallets.ts` | Every position and owner in `baselines/`: width, side, shape, fields, M, witness, program-owned. Writes `out/wallets.json` (not committed, ~0.6 MB). |
| `crosspool.ts` | Owners across the baseline pools, Nexus × change-study, one-wallet pools, and a check that the baselines reproduce Nexus. |
| `strategies.ts` | Width, side and shape counts, M = 0 owners, ladders, program-owned owners, limit orders, KLED churn between its two baseline reads. |
| `dossier.ts` | Per recording: Exit Anatomy common wallets and participants, joined to their M over time, What changed, Nexus and other pools. |
| `out/summary.txt` | The printed output of the run used for the note. |
| `profit-fetch.ts` | Each LP wallet's closed and open DLMM positions (deposits, withdrawals, claimed fees, PnL) from Meteora's public data API. Writes `out/profit-raw/` (not committed, ~211 MB; resumable). |
| `profit.ts` | Edge over holding per (wallet, pool), whether it persists from a wallet's earlier pools to its later ones, a shrunken ranking, and the link to Nexus and the change study. Writes `out/profit.json`; findings in [`docs/research/LP-PROFIT.md`](../docs/research/LP-PROFIT.md). |
| `out/profit-summary.txt` | The printed output of the `profit.ts` run used for that note. |
| `profit-verify.ts` | Checks `profit.ts`'s pool-level edge estimate position by position (each position's deposits valued at its own close, from Meteora's position events and pool OHLCV) for the top 25 ranked wallets and 25 random control wallets. Writes `out/profit-verify.json` and `out/profit-verify-summary.txt`; raw responses in `out/profit-verify-raw/` (not committed). |

```
npx tsx research/lp-wallets/wallets.ts && npx tsx research/lp-wallets/crosspool.ts && npx tsx research/lp-wallets/strategies.ts && npx tsx research/lp-wallets/dossier.ts
```

The profit study (`profit-fetch.ts`, then `profit.ts`) also reads Meteora's data API, so unlike the rest of this folder it does not use committed data only.

## quant/

This folder holds anomaly detectors, walk-forward predictive tests and ranking-architecture prototypes for a possible opportunity ranking. They run on the collector history and on full panel reads. Results and verdicts are in [`docs/research/QUANT-ANOMALIES.md`](../docs/research/QUANT-ANOMALIES.md), and the scripts are listed in [`quant/README.md`](quant/README.md). The Python code uses numpy, scipy, pandas and scikit-learn. Raw inputs stay in the gitignored `data/`.

## withdrawal-validation/

This folder checks the withdrawal model against real LP withdrawals seen between two full reads of the same pool. The write-up is [`docs/research/WITHDRAWAL-VALIDATION.md`](../docs/research/WITHDRAWAL-VALIDATION.md), and the folder has its own [`README.md`](withdrawal-validation/README.md).

```
npx tsx research/withdrawal-validation/replay.ts --committed-only --out research/withdrawal-validation/out/committed
```

Results of the run on 2026-12-04, with the server's kept history (135 pairs, 547 withdrawing owners):

- **The program's arithmetic.** In 7,317 of 7,317 single-owner withdrawal bins, supply fell by exactly the owner's shares. The reserves left match ⌊s·x/S⌋ exactly in 73 % and within 3 raw units in 93 %. The bin never kept less than the formula.
- **Engine against protocol.** The engine's removal agrees with a protocol-level rebuild to 6·10⁻⁹ of depth, and Q is equal in 599 of 599 cases.
- **Against the next read.** The read that followed differed from the prediction by a median of 20 % at 5 % depth, and Q matched in 91 of 547. The gap comes from other owners and swaps in the same interval, not from the withdrawal arithmetic.
