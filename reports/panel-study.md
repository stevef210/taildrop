# Method study: largest-LP stress test and greedy vs the exact worst case

Generated 2026-12-03T16:20:35.392Z. Source: the collector panel (2643 snapshots, 13 cycles from 2026-12-03T00:00:00.000Z to 2026-12-03T16:00:00.000Z). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.

Definitions: *false reassurance at k* = the method leaves at least the sale after k exits while the exact worst k leave less. *Quorum overstated* = the method's Exit Quorum is higher than the exact one (it needs more exits to break the sale, or finds none within k ≤ 10). Depth gap = method depth ÷ exact depth − 1 after Q exits (Q = the exact Exit Quorum), where the exact depth is above zero.

## Latest cycle with full curves (2026-12-03T16:00:00.000Z)

| ε | Sale | Pools Q in 1…10 | Largest-LP: Q overstated | Largest-LP depth gap at k = Q (median / p90 / max) | Greedy: same Q | Greedy depth gap at k = Q (median / max) |
|---|---|---|---|---|---|---|
| 2% | $500 | 120 | 49 (40.8%) | 0.0% / 173.9% / 1085.0% | 120 (100.0%) | 0.0% / 0.0% |
| 2% | $2,000 | 93 | 30 (32.3%) | 0.0% / 120.0% / 552.7% | 93 (100.0%) | 0.0% / 0.0% |
| 2% | $10,000 | 41 | 9 (21.9%) | 0.0% / 60.7% / 552.7% | 41 (100.0%) | 0.0% / 0.0% |
| 2% | $50,000 | 10 | 2 (20.0%) | 0.0% / 70.3% / 95.8% | 10 (100.0%) | 0.0% / 0.0% |
| 5% | $500 | 120 | 45 (37.5%) | 0.0% / 176.4% / 1983.0% | 120 (100.0%) | 0.0% / 0.0% |
| 5% | $2,000 | 120 | 45 (37.5%) | 0.0% / 147.5% / 412.5% | 120 (100.0%) | 0.0% / 0.0% |
| 5% | $10,000 | 71 | 13 (18.3%) | 0.0% / 41.1% / 771.6% | 71 (100.0%) | 0.0% / 0.0% |
| 5% | $50,000 | 22 | 3 (13.6%) | 0.0% / 15.6% / 102.3% | 22 (100.0%) | 0.0% / 0.0% |
| 10% | $500 | 119 | 41 (34.4%) | 0.0% / 197.7% / 4863.0% | 119 (100.0%) | 0.0% / 71.9% |
| 10% | $2,000 | 123 | 31 (25.2%) | 0.0% / 97.8% / 715.8% | 123 (100.0%) | 0.0% / 0.0% |
| 10% | $10,000 | 95 | 19 (20.0%) | 0.0% / 33.5% / 241.5% | 95 (100.0%) | 0.0% / 0.0% |
| 10% | $50,000 | 38 | 7 (18.4%) | 0.0% / 19.4% / 189.9% | 38 (100.0%) | 0.0% / 0.0% |

Largest disagreements, $2,000 within 5%:

| Pool | Exact Q | Largest-LP Q | Greedy Q | Largest-LP depth after Q exits | Exact depth after Q exits |
|---|---|---|---|---|---|
| CTM / SOL `JCLQiP7t…` | 1 | 2 | 1 | $5,510 | $1,075 |
| ANT / SOL `9AbygmHo…` | 4 | 8 | 4 | $8,313 | $1,934 |
| JLP / SOL `8e8Eiakq…` | 4 | 6 | 4 | $2,459 | $611.4 |
| GOOGLx / SOL `CmcVVxuM…` | 3 | 6 | 3 | $3,380 | $859.6 |
| JLP / SOL `8qs7oJiY…` | 2 | 3 | 2 | $2,923 | $880.1 |

## k = 1 and 2 over every cycle (2643 snapshots)

Of the snapshots where the exact worst k exits break the sale, the share where the largest-LP test says it survives.

| ε | Sale | Breakable by 1 | Largest-LP says safe | Breakable by 2 | Largest-LP says safe | Pools ever affected |
|---|---|---|---|---|---|---|
| 2% | $500 | 1071 | 72 (6.7%) | 1385 | 154 (11.1%) | 44 / 191 |
| 2% | $2,000 | 1740 | 114 (6.6%) | 1906 | 105 (5.5%) | 39 / 191 |
| 2% | $10,000 | 2300 | 50 (2.2%) | 2332 | 56 (2.4%) | 14 / 191 |
| 2% | $50,000 | 2559 | 9 (0.4%) | 2488 | 1 (0.0%) | 3 / 191 |
| 5% | $500 | 661 | 67 (10.1%) | 867 | 125 (14.4%) | 30 / 191 |
| 5% | $2,000 | 1225 | 76 (6.2%) | 1508 | 141 (9.3%) | 35 / 191 |
| 5% | $10,000 | 2052 | 45 (2.2%) | 2153 | 45 (2.1%) | 15 / 191 |
| 5% | $50,000 | 2468 | 9 (0.4%) | 2443 | 29 (1.2%) | 4 / 191 |
| 10% | $500 | 480 | 17 (3.5%) | 633 | 49 (7.7%) | 16 / 191 |
| 10% | $2,000 | 919 | 81 (8.8%) | 1148 | 80 (7.0%) | 25 / 191 |
| 10% | $10,000 | 1806 | 42 (2.3%) | 1952 | 56 (2.9%) | 13 / 191 |
| 10% | $50,000 | 2363 | 1 (0.0%) | 2335 | 18 (0.8%) | 6 / 191 |

Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.
