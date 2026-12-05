# Method study: largest-LP stress test and greedy vs the exact worst case

Generated 2026-12-05T02:55:48.534Z. Source: the collector panel (8092 snapshots = one per pool and cycle, 191 pools, 43 cycles from 2026-12-03T00:00:00.000Z to 2026-12-04T20:30:00.000Z; 265 duplicate rows from a collector restart dropped; input pinned to cycles up to 2026-12-04T20:30:00.000Z and rows whose capture completed by 2026-12-04T21:00:10.000Z, 8357 rows before deduplication). Every comparison is on the same pool, snapshot, sale and tolerance; only the method that picks the withdrawing LPs differs.

Definitions: *false reassurance at k* = the method leaves at least the sale after k exits while the exact worst k leave less. *Quorum overstated* = the method's Exit Quorum is higher than the exact one (it needs more exits to break the sale, or finds none within k ≤ 10). Depth gap = method depth ÷ exact depth − 1 after Q exits (Q = the exact Exit Quorum), where the exact depth is above zero.

## Latest cycle with full curves (2026-12-04T20:30:00.000Z)

| ε | Sale | Pools Q in 1…10 | Largest-LP: Q overstated | Largest-LP depth gap at k = Q (median / p90 / max) | Greedy: same Q | Greedy depth gap at k = Q (median / max) |
|---|---|---|---|---|---|---|
| 2% | $500 | 112 | 48 (42.9%) | 0.0% / 353.2% / 62470.0% | 112 (100.0%) | 0.0% / 0.0% |
| 2% | $2,000 | 88 | 32 (36.4%) | 0.0% / 158.7% / 10640.0% | 88 (100.0%) | 0.0% / 0.0% |
| 2% | $10,000 | 40 | 12 (30.0%) | 0.0% / 69.7% / 10640.0% | 40 (100.0%) | 0.0% / 0.0% |
| 2% | $50,000 | 10 | 2 (20.0%) | 0.0% / 40.6% / 78.8% | 10 (100.0%) | 0.0% / 0.0% |
| 5% | $500 | 116 | 51 (44.0%) | 18.9% / 331.0% / 22810.0% | 116 (100.0%) | 0.0% / 0.0% |
| 5% | $2,000 | 116 | 38 (32.8%) | 0.0% / 122.6% / 1001.0% | 116 (100.0%) | 0.0% / 1.8% |
| 5% | $10,000 | 59 | 15 (25.4%) | 0.0% / 70.3% / 656.3% | 59 (100.0%) | 0.0% / 0.0% |
| 5% | $50,000 | 22 | 4 (18.2%) | 0.0% / 72.3% / 207.4% | 22 (100.0%) | 0.0% / 0.0% |
| 10% | $500 | 106 | 31 (29.3%) | 0.0% / 186.9% / 8630.0% | 106 (100.0%) | 0.0% / 0.0% |
| 10% | $2,000 | 119 | 36 (30.3%) | 0.0% / 93.3% / 505.7% | 119 (100.0%) | 0.0% / 0.0% |
| 10% | $10,000 | 84 | 16 (19.1%) | 0.0% / 50.8% / 524.9% | 84 (100.0%) | 0.0% / 0.0% |
| 10% | $50,000 | 37 | 9 (24.3%) | 0.0% / 26.0% / 524.9% | 37 (100.0%) | 0.0% / 0.0% |

Largest disagreements, $2,000 within 5%:

| Pool | Exact Q | Largest-LP Q | Greedy Q | Largest-LP depth after Q exits | Exact depth after Q exits |
|---|---|---|---|---|---|
| ANT / SOL `XcATqTyx…` | 7 | > 10 | 7 | $15,550 | $1,805 |
| ZEC / SOL `BrxKsMhe…` | 2 | 5 | 2 | $6,594 | $1,209 |
| TTWO / SOL `7qZPiJ2L…` | 9 | > 10 | 9 | $5,865 | $1,360 |
| JLP / SOL `8qs7oJiY…` | 2 | 3 | 2 | $3,225 | $792.2 |
| HYPE / SOL `AWzk69Me…` | 2 | 3 | 2 | $6,634 | $1,632 |

## All cycles with full curves (31 cycles, 5802 snapshots)

| ε | Sale | Snapshots | Largest-LP: Q overstated | Pools ever overstated | Greedy: same Q | Greedy Q overstated |
|---|---|---|---|---|---|---|
| 2% | $500 | 3483 | 1338 (38.4%) | 91 / 145 | 99.9% | 2 |
| 2% | $2,000 | 2830 | 897 (31.7%) | 63 / 124 | 100.0% | 0 |
| 2% | $10,000 | 1349 | 383 (28.4%) | 23 / 61 | 100.0% | 0 |
| 2% | $50,000 | 281 | 35 (12.5%) | 5 / 15 | 100.0% | 0 |
| 5% | $500 | 3574 | 1481 (41.4%) | 84 / 144 | 99.8% | 6 |
| 5% | $2,000 | 3585 | 1160 (32.4%) | 77 / 145 | 99.8% | 8 |
| 5% | $10,000 | 2085 | 375 (18.0%) | 32 / 94 | 100.0% | 1 |
| 5% | $50,000 | 655 | 104 (15.9%) | 6 / 35 | 100.0% | 0 |
| 10% | $500 | 3377 | 1075 (31.8%) | 65 / 136 | 99.5% | 18 |
| 10% | $2,000 | 3636 | 932 (25.6%) | 63 / 145 | 99.9% | 2 |
| 10% | $10,000 | 2759 | 507 (18.4%) | 36 / 113 | 100.0% | 1 |
| 10% | $50,000 | 1173 | 220 (18.8%) | 10 / 47 | 100.0% | 0 |

## k = 1 and 2 over every cycle (8092 snapshots)

An observation is *comparable* at k when both the exact depth and the largest-LP depth after k exits are recorded. The collector stores a curve only up to the pool's number of LPs, so an observation of a pool with fewer than k LPs has no value at k: per cell, 88 observations have no value at k = 1 (no LP) and 486 have none at k = 2 (at most one LP); 0 values are missing for any other reason across all cells. *Modeled failure* at k: the exact worst k exits leave less than the sale. *Disagreement*: a modeled failure where the largest-LP test leaves at least the sale (it calls the sale safe). Rates are of modeled failures (conditional miss rate) and of comparable observations; an unavailable comparison is counted as missing, never as "not missed", and no rate is taken over all snapshots.

**After 1 vs after 2 withdrawals, on one population.** Only observations comparable at both k = 1 and k = 2 (pools with at least two LPs). On this set breakable-by-2 ≥ breakable-by-1 by construction (the exact worst depth is non-increasing in k); observations breakable by 1 but not by 2: 0 (must be 0). The disagreement counts equal those of the per-budget table in every cell: with one LP the largest-LP test removes the same LP as the exact worst case, so the excluded observations hold no disagreement; excluding them changes the breakable counts and the rates, not the misses. Snapshots of one pool are not independent (a pool appears once per cycle), so read the pool counts alongside the rates.

| ε | Sale | Observations | Comparable at both | Excluded | Breakable by 1 | Largest-LP says safe (of failures / of comparable) | Breakable by 2 | Largest-LP says safe (of failures / of comparable) | Pools ever affected |
|---|---|---|---|---|---|---|---|---|---|
| 2% | $500 | 8092 | 7606 | 486 | 3189 | 240 (7.5% / 3.2%) | 4338 | 480 (11.1% / 6.3%) | 57 / 185 |
| 2% | $2,000 | 8092 | 7606 | 486 | 5097 | 348 (6.8% / 4.6%) | 5831 | 344 (5.9% / 4.5%) | 55 / 185 |
| 2% | $10,000 | 8092 | 7606 | 486 | 6637 | 98 (1.5% / 1.3%) | 7017 | 147 (2.1% / 1.9%) | 21 / 185 |
| 2% | $50,000 | 8092 | 7606 | 486 | 7409 | 13 (0.2% / 0.2%) | 7472 | 5 (0.1% / 0.1%) | 5 / 185 |
| 5% | $500 | 8092 | 7606 | 486 | 1928 | 210 (10.9% / 2.8%) | 2771 | 409 (14.8% / 5.4%) | 40 / 185 |
| 5% | $2,000 | 8092 | 7606 | 486 | 3610 | 242 (6.7% / 3.2%) | 4653 | 368 (7.9% / 4.8%) | 53 / 185 |
| 5% | $10,000 | 8092 | 7606 | 486 | 5998 | 132 (2.2% / 1.7%) | 6528 | 128 (2.0% / 1.7%) | 27 / 185 |
| 5% | $50,000 | 8092 | 7606 | 486 | 7162 | 20 (0.3% / 0.3%) | 7373 | 58 (0.8% / 0.8%) | 4 / 185 |
| 10% | $500 | 8092 | 7606 | 486 | 1337 | 85 (6.4% / 1.1%) | 2056 | 210 (10.2% / 2.8%) | 23 / 185 |
| 10% | $2,000 | 8092 | 7606 | 486 | 2605 | 197 (7.6% / 2.6%) | 3706 | 294 (7.9% / 3.9%) | 37 / 185 |
| 10% | $10,000 | 8092 | 7606 | 486 | 5195 | 109 (2.1% / 1.4%) | 5760 | 150 (2.6% / 2.0%) | 21 / 185 |
| 10% | $50,000 | 8092 | 7606 | 486 | 6842 | 8 (0.1% / 0.1%) | 7054 | 32 (0.5% / 0.4%) | 7 / 185 |

**Each budget on its own comparable set.** Every observation that has both values at that k, so the k = 2 rows can hold fewer observations than the k = 1 rows. These counts are over different populations at k = 1 and k = 2: do not compare them across k (use the table above).

| ε | Sale | k | Observations | Comparable | Missing (fewer than k LPs / other) | Modeled failures | Disagreements | Disagreement rate (of failures / of comparable) | Pools ever affected |
|---|---|---|---|---|---|---|---|---|---|
| 2% | $500 | 1 | 8092 | 8004 | 88 (88 / 0) | 3587 | 240 | 6.7% / 3.0% | 36 / 191 |
| 2% | $500 | 2 | 8092 | 7606 | 486 (486 / 0) | 4338 | 480 | 11.1% / 6.3% | 54 / 191 |
| 2% | $2,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 5495 | 348 | 6.3% / 4.3% | 41 / 191 |
| 2% | $2,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 5831 | 344 | 5.9% / 4.5% | 37 / 191 |
| 2% | $10,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 7035 | 98 | 1.4% / 1.2% | 15 / 191 |
| 2% | $10,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 7017 | 147 | 2.1% / 1.9% | 18 / 191 |
| 2% | $50,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 7807 | 13 | 0.2% / 0.2% | 4 / 191 |
| 2% | $50,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 7472 | 5 | 0.1% / 0.1% | 2 / 191 |
| 5% | $500 | 1 | 8092 | 8004 | 88 (88 / 0) | 2326 | 210 | 9.0% / 2.6% | 27 / 191 |
| 5% | $500 | 2 | 8092 | 7606 | 486 (486 / 0) | 2771 | 409 | 14.8% / 5.4% | 38 / 191 |
| 5% | $2,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 4008 | 242 | 6.0% / 3.0% | 33 / 191 |
| 5% | $2,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 4653 | 368 | 7.9% / 4.8% | 44 / 191 |
| 5% | $10,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 6396 | 132 | 2.1% / 1.6% | 17 / 191 |
| 5% | $10,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 6528 | 128 | 2.0% / 1.7% | 17 / 191 |
| 5% | $50,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 7560 | 20 | 0.3% / 0.2% | 4 / 191 |
| 5% | $50,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 7373 | 58 | 0.8% / 0.8% | 4 / 191 |
| 10% | $500 | 1 | 8092 | 8004 | 88 (88 / 0) | 1735 | 85 | 4.9% / 1.1% | 15 / 191 |
| 10% | $500 | 2 | 8092 | 7606 | 486 (486 / 0) | 2056 | 210 | 10.2% / 2.8% | 22 / 191 |
| 10% | $2,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 3003 | 197 | 6.6% / 2.5% | 24 / 191 |
| 10% | $2,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 3706 | 294 | 7.9% / 3.9% | 31 / 191 |
| 10% | $10,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 5593 | 109 | 1.9% / 1.4% | 16 / 191 |
| 10% | $10,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 5760 | 150 | 2.6% / 2.0% | 17 / 191 |
| 10% | $50,000 | 1 | 8092 | 8004 | 88 (88 / 0) | 7240 | 8 | 0.1% / 0.1% | 2 / 191 |
| 10% | $50,000 | 2 | 8092 | 7606 | 486 (486 / 0) | 7054 | 32 | 0.5% / 0.4% | 6 / 191 |

## What greedy shows (a negative finding for the exact method)

On this panel a greedy heuristic (remove the LP whose exit lowers depth most, repeat) gives the same Exit Quorum as the exact worst case almost everywhere (99.8% of snapshots at $2,000 within 5%). The exact solver's contribution here is the guarantee (no coalition of that size is missed), not a different answer on typical pools. What a dashboard gets wrong is the largest-LP ranking, which ignores where each LP's liquidity sits relative to the price band; a price-aware heuristic mostly fixes that.

## Stronger price-aware baselines: (b) in-band capacity and (c) solo impact

Both rank the LPs once and remove them in that order. (b) ranks by the token capacity each LP holds in bins priced at or above the band edge τ; (c) by the depth each LP's exit alone removes. Neither is guaranteed; the exact curve is a lower bound on both at every k.

Recordings (each at its own ε and sale): btc-sol exact Q 1, largest-LP 1, greedy 1, (b) 1, (c) 1; kled-sol exact Q 8, largest-LP 19, greedy 8, (b) 8, (c) 8; openai-usdc exact Q 1, largest-LP 1, greedy 1, (b) 1, (c) 1; wnear-usdc exact Q 4, largest-LP 4, greedy 4, (b) 4, (c) 4. (b) recovers the exact Q on 4 of 4, (c) on 4 of 4.

Cached panel snapshot set `2026-12-03-panel` (189 pools, one snapshot each; 2 skipped for no snapshot or no CoinGecko price). Share of pools with an exact Q in 1…10 where each method finds the same Q. Method curves below the exact curve at any k: 0 (must be 0).

| ε | Sale | Pools Q in 1…10 | Largest-LP same Q | Greedy same Q | (b) in-band capacity same Q | (c) solo impact same Q |
|---|---|---|---|---|---|---|
| 2% | $500 | 114 | 74 (64.9%) | 114 (100.0%) | 113 (99.1%) | 112 (98.3%) |
| 2% | $2,000 | 93 | 60 (64.5%) | 93 (100.0%) | 92 (98.9%) | 92 (98.9%) |
| 2% | $10,000 | 40 | 30 (75.0%) | 40 (100.0%) | 39 (97.5%) | 40 (100.0%) |
| 2% | $50,000 | 9 | 8 (88.9%) | 9 (100.0%) | 9 (100.0%) | 9 (100.0%) |
| 5% | $500 | 120 | 72 (60.0%) | 120 (100.0%) | 117 (97.5%) | 118 (98.3%) |
| 5% | $2,000 | 120 | 76 (63.3%) | 120 (100.0%) | 119 (99.2%) | 116 (96.7%) |
| 5% | $10,000 | 70 | 57 (81.4%) | 70 (100.0%) | 69 (98.6%) | 70 (100.0%) |
| 5% | $50,000 | 22 | 19 (86.4%) | 22 (100.0%) | 22 (100.0%) | 22 (100.0%) |
| 10% | $500 | 119 | 75 (63.0%) | 119 (100.0%) | 115 (96.6%) | 115 (96.6%) |
| 10% | $2,000 | 119 | 88 (74.0%) | 119 (100.0%) | 116 (97.5%) | 118 (99.2%) |
| 10% | $10,000 | 95 | 76 (80.0%) | 95 (100.0%) | 92 (96.8%) | 95 (100.0%) |
| 10% | $50,000 | 38 | 30 (79.0%) | 38 (100.0%) | 36 (94.7%) | 37 (97.4%) |

Collector rows do not carry (b) and (c) yet (added to the collector 2026-12-04; they appear after its next restart).

Scope: the panel is 191 Meteora DLMM pools discovered on CoinGecko by 24 h volume (reserve $10K–$2M, majors excluded), frozen at first start; results describe that panel, not every Solana market. Exact = the static bin model's worst case (model exact, SDK-verified per analysis elsewhere). Greedy and largest-LP use the same model, so the gaps are differences between methods, not model error.
