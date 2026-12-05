# research/quant/

This folder holds the scripts and outputs for [`docs/research/QUANT-ANOMALIES.md`](../../docs/research/QUANT-ANOMALIES.md). They are research prototypes only. Nothing here is imported by `src/` or `web/`.

Inputs are read-only copies in `data/src/` (gitignored, never committed):

- the collector rows, token rows and hourly OHLCV from the main checkout's `data/collector/`;
- the full snapshots from `data/history/`;
- the 15-min OHLCV written by `fetch-ohlcv.ts`.

The two full panel reads are read in place from `TAILDROP_STUDY_DIR` (default `C:/exit quorum/data/study`). Outputs in `out/` are aggregates. Pools appear by name and 4-character prefix only.

| Script | What it tests | Output |
|---|---|---|
| `lib.py` | Loaders (collector panel, OHLCV, snapshots), BH, JSON save | — |
| `fetch-ohlcv.ts` | 15-min OHLCV for every collector pool through the project's CoinGecko client (key loaded by dotenv, never printed) | `data/src/ohlcv15/` |
| `e1_gap_dynamics.py` | Reported vs executable liquidity, Q transitions and flicker | `out/e1.json` |
| `e2_predict.py` | Walk-forward incremental value of LP-structure features for moves, crunches, failures and Q drops (logit and GBM; block bootstrap and permutation) | `out/e2.json` |
| `e2b_robust.py` | Q-level baseline, 2 h / 6 h horizons, directional rank IC with BH | `out/e2b.json` |
| `e3_crosspool.py` | Same-token and shared-owner co-movement, spectral graph, discrete and continuous Hawkes | `out/e3.json` |
| `e4_snapshots.py` | OT (W1, unbalanced, owner-level, band) and persistent homology vs the exact Shapley split | `out/e4.json`, `out/e4_study_pairs.csv` |
| `e4b_invariance.py` | Swap invariance of bin-priced liquidity M_b = p_b x_b + y_b | `out/e4b.json` |
| `e5_tails.py` | Hill, MF-DFA vs LP structure; χ tail dependence; copula asymmetry | `out/e5.json` |
| `e6_regimes.py` | BOCPD lead–lag, MDL regimes, CUSUM vs simple rules, impulse responses | `out/e6.json` |
| `e7_e8_factors_anomaly.py` | CP tensor factors; isolation forest out-of-sample; kNN MI with within-pool permutation null | `out/e7_e8.json` |
| `e9_leads.py` | Fixed fee, thin pools, pegged pairs, KLED and BTC paths, robustness of Δdepth → return | `out/e9.json` |
| `e10_shipped_rankings.py` | Top-20 stability of two homepage orderings | `out/e10.json` |
| `check-lp-flow.ts` | The collector's `lpFlow` field (`scripts/lib/lp-flow.ts`) on the 2026-12-03 panel pair: no flow without share changes, W1 vs the exact LP part, bytes per row (`npx tsx`) | `out/check-lp-flow.json` |
| `rank_eval.py` | Ranking architectures W, A1–A4 and baselines, walk-forward with costed exit at t+1 (`SALE_USD` env) | `out/rank_eval_2000.json`, `out/rank_eval_500.json` |

Needs Python 3.12 with numpy, scipy, pandas and scikit-learn (no other dependencies). Run order and commands are in the doc's §12. The scripts take about 6 minutes in all on a laptop.
