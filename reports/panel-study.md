# Method study: largest-LP stress test and greedy vs the exact worst case

Generated 2026-12-03T16:05:07.205Z. Source: the collector panel (2365 snapshots, 12 cycles from 2026-12-03T00:00:00.000Z to 2026-12-03T15:30:00.000Z). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.

Definitions: *false reassurance at k* = the method leaves at least the sale after k exits while the exact worst k leave less. *Quorum overstated* = the method's Exit Quorum is higher than the exact one (it needs more exits to break the sale, or finds none within k ≤ 10). Depth gap = method depth ÷ exact depth − 1, over k = 1…10.

## k = 1 and 2 over every cycle (2365 snapshots)

Of the snapshots where the exact worst k exits break the sale, the share where the largest-LP test says it survives.

| ε | Sale | Breakable by 1 | Largest-LP says safe | Breakable by 2 | Largest-LP says safe | Pools ever affected |
|---|---|---|---|---|---|---|
| 2% | $500 | 936 | 63 (6.7%) | 1213 | 134 (11.1%) | 41 / 191 |
| 2% | $2,000 | 1531 | 105 (6.9%) | 1682 | 95 (5.6%) | 36 / 191 |
| 2% | $10,000 | 2045 | 48 (2.3%) | 2082 | 55 (2.6%) | 14 / 191 |
| 2% | $50,000 | 2291 | 9 (0.4%) | 2229 | 1 (0.0%) | 3 / 191 |
| 5% | $500 | 573 | 57 (9.9%) | 752 | 106 (14.1%) | 30 / 191 |
| 5% | $2,000 | 1068 | 66 (6.2%) | 1328 | 133 (10.0%) | 34 / 191 |
| 5% | $10,000 | 1816 | 38 (2.1%) | 1914 | 39 (2.0%) | 14 / 191 |
| 5% | $50,000 | 2204 | 9 (0.4%) | 2185 | 28 (1.3%) | 4 / 191 |
| 10% | $500 | 418 | 11 (2.6%) | 553 | 42 (7.6%) | 13 / 191 |
| 10% | $2,000 | 805 | 76 (9.4%) | 999 | 75 (7.5%) | 23 / 191 |
| 10% | $10,000 | 1594 | 36 (2.3%) | 1739 | 52 (3.0%) | 12 / 191 |
| 10% | $50,000 | 2108 | 1 (0.0%) | 2087 | 18 (0.9%) | 6 / 191 |

Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.
