# Method study: largest-LP stress test and greedy vs the exact worst case

Generated 2026-12-03T19:05:15.767Z. Source: the collector panel (3544 snapshots = one per pool and cycle, 191 pools, 19 cycles from 2026-12-03T00:00:00.000Z to 2026-12-03T19:00:00.000Z; 162 duplicate rows from a collector restart dropped). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.

Definitions: *false reassurance at k* = the method leaves at least the sale after k exits while the exact worst k leave less. *Quorum overstated* = the method's Exit Quorum is higher than the exact one (it needs more exits to break the sale, or finds none within k ≤ 10). Depth gap = method depth ÷ exact depth − 1 after Q exits (Q = the exact Exit Quorum), where the exact depth is above zero.

## Latest cycle with full curves (2026-12-03T18:30:00.000Z)

| ε | Sale | Pools Q in 1…10 | Largest-LP: Q overstated | Largest-LP depth gap at k = Q (median / p90 / max) | Greedy: same Q | Greedy depth gap at k = Q (median / max) |
|---|---|---|---|---|---|---|
| 2% | $500 | 114 | 46 (40.4%) | 0.0% / 240.4% / 3173.0% | 114 (100.0%) | 0.0% / 0.0% |
| 2% | $2,000 | 95 | 28 (29.5%) | 0.0% / 109.0% / 3173.0% | 95 (100.0%) | 0.0% / 0.0% |
| 2% | $10,000 | 43 | 12 (27.9%) | 0.0% / 78.2% / 507.1% | 43 (100.0%) | 0.0% / 0.0% |
| 2% | $50,000 | 8 | 1 (12.5%) | 0.0% / 60.9% / 99.9% | 8 (100.0%) | 0.0% / 0.0% |
| 5% | $500 | 121 | 50 (41.3%) | 0.0% / 178.6% / 1194.0% | 121 (100.0%) | 0.0% / 6.7% |
| 5% | $2,000 | 117 | 38 (32.5%) | 0.0% / 90.7% / 784.1% | 116 (99.2%) | 0.0% / 14.0% |
| 5% | $10,000 | 66 | 15 (22.7%) | 0.0% / 34.0% / 784.1% | 66 (100.0%) | 0.0% / 0.0% |
| 5% | $50,000 | 20 | 4 (20.0%) | 0.0% / 14.1% / 90.6% | 20 (100.0%) | 0.0% / 0.0% |
| 10% | $500 | 118 | 43 (36.4%) | 0.0% / 179.1% / 482.8% | 117 (99.2%) | 0.0% / 151.5% |
| 10% | $2,000 | 120 | 30 (25.0%) | 0.0% / 80.4% / 748.4% | 120 (100.0%) | 0.0% / 0.0% |
| 10% | $10,000 | 93 | 16 (17.2%) | 0.0% / 33.3% / 197.2% | 93 (100.0%) | 0.0% / 0.0% |
| 10% | $50,000 | 37 | 8 (21.6%) | 0.0% / 24.1% / 218.9% | 37 (100.0%) | 0.0% / 0.0% |

Largest disagreements, $2,000 within 5%:

| Pool | Exact Q | Largest-LP Q | Greedy Q | Largest-LP depth after Q exits | Exact depth after Q exits |
|---|---|---|---|---|---|
| ANT / SOL `9AbygmHo…` | 1 | 3 | 1 | $12,610 | $1,427 |
| CTM / SOL `JCLQiP7t…` | 1 | 2 | 1 | $5,268 | $994.9 |
| JLP / SOL `8e8Eiakq…` | 4 | 6 | 4 | $2,290 | $565.2 |
| JLP / SOL `8qs7oJiY…` | 2 | 3 | 2 | $3,125 | $862 |
| KLED / SOL `Diy8bJcV…` | 5 | 9 | 5 | $5,299 | $1,752 |

## All cycles with full curves (7 cycles, 1254 snapshots)

| ε | Sale | Snapshots | Largest-LP: Q overstated | Pools ever overstated | Greedy: same Q | Greedy Q overstated |
|---|---|---|---|---|---|---|
| 2% | $500 | 755 | 307 (40.7%) | 71 / 137 | 100.0% | 0 |
| 2% | $2,000 | 623 | 206 (33.1%) | 44 / 106 | 100.0% | 0 |
| 2% | $10,000 | 293 | 83 (28.3%) | 17 / 50 | 100.0% | 0 |
| 2% | $50,000 | 61 | 7 (11.5%) | 2 / 10 | 100.0% | 0 |
| 5% | $500 | 773 | 328 (42.4%) | 67 / 134 | 99.7% | 2 |
| 5% | $2,000 | 787 | 285 (36.2%) | 63 / 134 | 99.6% | 3 |
| 5% | $10,000 | 455 | 88 (19.3%) | 24 / 81 | 100.0% | 0 |
| 5% | $50,000 | 141 | 22 (15.6%) | 4 / 26 | 100.0% | 0 |
| 10% | $500 | 758 | 267 (35.2%) | 56 / 130 | 99.5% | 4 |
| 10% | $2,000 | 776 | 201 (25.9%) | 43 / 132 | 100.0% | 0 |
| 10% | $10,000 | 628 | 118 (18.8%) | 25 / 104 | 100.0% | 0 |
| 10% | $50,000 | 255 | 50 (19.6%) | 10 / 39 | 100.0% | 0 |

## What greedy shows (a negative finding for the exact method)

On this panel a greedy heuristic (remove the LP whose exit lowers depth most, repeat) gives the same Exit Quorum as the exact worst case almost everywhere (99.6% of snapshots at $2,000 within 5%). The exact solver's contribution here is the guarantee (no coalition of that size is missed), not a different answer on typical pools. What a dashboard gets wrong is the largest-LP ranking, which ignores where each LP's liquidity sits relative to the price band; a price-aware heuristic mostly fixes that.

## k = 1 and 2 over every cycle (3544 snapshots)

Conditional: of the snapshots where the exact worst k exits break the sale, the share where the largest-LP test says it survives. Unconditional: the same misses as a share of every snapshot. Snapshots of one pool are not independent (a pool appears once per cycle), so read the pool counts alongside the rates.

| ε | Sale | Snapshots | Breakable by 1 | Largest-LP says safe (conditional / unconditional) | Breakable by 2 | Largest-LP says safe (conditional / unconditional) | Pools ever affected |
|---|---|---|---|---|---|---|---|
| 2% | $500 | 3544 | 1497 | 109 (7.3% / 3.1%) | 1887 | 205 (10.9% / 5.8%) | 48 / 191 |
| 2% | $2,000 | 3544 | 2376 | 159 (6.7% / 4.5%) | 2589 | 152 (5.9% / 4.3%) | 41 / 191 |
| 2% | $10,000 | 3544 | 3098 | 58 (1.9% / 1.6%) | 3129 | 69 (2.2% / 1.9%) | 17 / 191 |
| 2% | $50,000 | 3544 | 3427 | 8 (0.2% / 0.2%) | 3317 | 1 (0.0% / 0.0%) | 3 / 191 |
| 5% | $500 | 3544 | 948 | 97 (10.2% / 2.7%) | 1198 | 175 (14.6% / 4.9%) | 35 / 191 |
| 5% | $2,000 | 3544 | 1691 | 108 (6.4% / 3.0%) | 2039 | 180 (8.8% / 5.1%) | 41 / 191 |
| 5% | $10,000 | 3544 | 2800 | 64 (2.3% / 1.8%) | 2909 | 62 (2.1% / 1.7%) | 21 / 191 |
| 5% | $50,000 | 3544 | 3317 | 9 (0.3% / 0.3%) | 3276 | 30 (0.9% / 0.8%) | 4 / 191 |
| 10% | $500 | 3544 | 678 | 32 (4.7% / 0.9%) | 874 | 78 (8.9% / 2.2%) | 19 / 191 |
| 10% | $2,000 | 3544 | 1268 | 97 (7.6% / 2.7%) | 1588 | 108 (6.8% / 3.0%) | 27 / 191 |
| 10% | $10,000 | 3544 | 2458 | 52 (2.1% / 1.5%) | 2604 | 70 (2.7% / 2.0%) | 15 / 191 |
| 10% | $50,000 | 3544 | 3174 | 3 (0.1% / 0.1%) | 3132 | 21 (0.7% / 0.6%) | 7 / 191 |

Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.
