# Exit Quorum persistence across collector reads

Generated 2026-12-05T18:16:27.913Z by `npx tsx scripts/persistence-study.ts --until-cycle 2026-12-05T18:00:00.000Z`. Descriptive only: this measures whether Q stays put, not whether it predicts anything (that is T1, `reports/t1-status.md`).

Scenario: ε = 5 %, sale $2,000. Bands: 0 | 1 | 2–3 | 4–9 | 10+ (∞ = no coalition stops the sale, in 10+). Definitions were fixed in the script header before any figure was computed. CIs: 2,000-draw pool-clustered bootstrap (pools resampled with all their pairs), percentile 95 %.

## Coverage (primary set: every captured row, schemas 1–4)

Cycles 2026-12-03T00:00:00.000Z … 2026-12-05T18:00:00.000Z (last complete cycle: rows from ≥ 95 % of pools): 133 half-hour slots, 70 with rows (the rest are collection gaps, mostly while the host slept). 191 pools, 13,249 pool × cycle rows, 13,249 with a Q read, 0 with Q missing (no USD price for the sold token). Q reads cover 52.2 % of pool × slot combinations.

## Results, primary set

### Lag 24 h (headline)

5,491 pairs from 191 pools over 30 start cycles (2026-12-03T00:00:00.000Z … 2026-12-04T18:00:00.000Z). Start reads without an end read: 1527 in panel-wide collection gaps, 119 pool-specific; 6112 start reads end after the last cycle (not missing).

- **Same band at both reads: 72.1 %** (95 % pool-clustered CI 68.3 % … 75.9 %); expected if the later band were independent of the earlier one: 21.4 %.
- **Of pool-reads at Q ≤ 1, 94.8 % are still Q ≤ 1 24 h later** (95 % pool-clustered CI 92.3 % … 97.0 %; 2768 pairs from 119 pools).
- Of pool-reads at Q ≥ 2 (∞ included), 16.4 % are Q ≤ 1 24 h later (CI 12.3 % … 20.9 %; 2723 pairs). Share of reads at Q ≤ 1 among these pairs: 50.4 % at t, 55.9 % at t + 24 h.
- Rank stability: Spearman of Q across pools, median 0.87 (IQR 0.83 … 0.88, range 0.77 … 0.95) over 30 start cycles with ≥ 30 pools (median 191 pools per start cycle; 0 start cycles with fewer pools left out).

Transition matrix, row shares (rows: band at t; columns: band at t + 24 h; n = pairs in the row):

| Q at t \ t + 24 h | 0 | 1 | 2–3 | 4–9 | 10+ | n |
|---|---|---|---|---|---|---|
| **0** | 86.8 % | 9.3 % | 1.7 % | 1.1 % | 1.0 % | 1267 |
| **1** | 19.7 % | 74.1 % | 5.9 % | 0.4 % | 0.0 % | 1501 |
| **2–3** | 12.5 % | 19.9 % | 58.8 % | 8.5 % | 0.3 % | 993 |
| **4–9** | 6.0 % | 6.6 % | 21.8 % | 55.8 % | 9.7 % | 831 |
| **10+** | 1.0 % | 1.1 % | 2.8 % | 17.6 % | 77.5 % | 899 |

Counts:

| Q at t \ t + 24 h | 0 | 1 | 2–3 | 4–9 | 10+ |
|---|---|---|---|---|---|
| 0 | 1100 | 118 | 22 | 14 | 13 |
| 1 | 295 | 1112 | 88 | 6 | 0 |
| 2–3 | 124 | 198 | 584 | 84 | 3 |
| 4–9 | 50 | 55 | 181 | 464 | 81 |
| 10+ | 9 | 10 | 25 | 158 | 697 |

### Lag 48 h

2,864 pairs from 191 pools over 15 start cycles (2026-12-03T00:30:00.000Z … 2026-12-03T18:00:00.000Z). Start reads without an end read: 381 in panel-wide collection gaps, 0 pool-specific; 10004 start reads end after the last cycle (not missing).

- **Same band at both reads: 61.4 %** (95 % pool-clustered CI 56.3 % … 66.5 %); expected if the later band were independent of the earlier one: 21.5 %.
- **Of pool-reads at Q ≤ 1, 95.4 % are still Q ≤ 1 48 h later** (95 % pool-clustered CI 92.6 % … 97.9 %; 1409 pairs from 113 pools).
- Of pool-reads at Q ≥ 2 (∞ included), 28.2 % are Q ≤ 1 48 h later (CI 21.7 % … 35.7 %; 1455 pairs). Share of reads at Q ≤ 1 among these pairs: 49.2 % at t, 61.3 % at t + 48 h.
- Rank stability: Spearman of Q across pools, median 0.78 (IQR 0.77 … 0.79, range 0.73 … 0.81) over 15 start cycles with ≥ 30 pools (median 191 pools per start cycle; 0 start cycles with fewer pools left out).

Transition matrix, row shares (rows: band at t; columns: band at t + 48 h; n = pairs in the row):

| Q at t \ t + 48 h | 0 | 1 | 2–3 | 4–9 | 10+ | n |
|---|---|---|---|---|---|---|
| **0** | 84.7 % | 10.7 % | 2.0 % | 2.0 % | 0.7 % | 606 |
| **1** | 32.9 % | 62.5 % | 3.9 % | 0.6 % | 0.1 % | 803 |
| **2–3** | 21.5 % | 33.3 % | 40.8 % | 4.0 % | 0.4 % | 571 |
| **4–9** | 12.1 % | 7.6 % | 28.3 % | 46.9 % | 5.2 % | 446 |
| **10+** | 0.5 % | 1.8 % | 6.6 % | 22.1 % | 68.9 % | 438 |

Counts:

| Q at t \ t + 48 h | 0 | 1 | 2–3 | 4–9 | 10+ |
|---|---|---|---|---|---|
| 0 | 513 | 65 | 12 | 12 | 4 |
| 1 | 264 | 502 | 31 | 5 | 1 |
| 2–3 | 123 | 190 | 233 | 23 | 2 |
| 4–9 | 54 | 34 | 126 | 209 | 23 |
| 10+ | 2 | 8 | 29 | 97 | 302 |

### Lag 30 min (reference: consecutive reads)

11,911 pairs from 191 pools over 63 start cycles (2026-12-03T00:00:00.000Z … 2026-12-05T17:30:00.000Z). Start reads without an end read: 1026 in panel-wide collection gaps, 121 pool-specific; 191 start reads end after the last cycle (not missing).

- **Same band at both reads: 90.9 %** (95 % pool-clustered CI 89.3 % … 92.5 %); expected if the later band were independent of the earlier one: 21.8 %.
- **Of pool-reads at Q ≤ 1, 97.4 % are still Q ≤ 1 30 min later** (95 % pool-clustered CI 96.6 % … 98.2 %; 6463 pairs from 140 pools).
- Of pool-reads at Q ≥ 2 (∞ included), 3.1 % are Q ≤ 1 30 min later (CI 2.3 % … 4.0 %; 5448 pairs). Share of reads at Q ≤ 1 among these pairs: 54.3 % at t, 54.3 % at t + 30 min.
- Rank stability: Spearman of Q across pools, median 0.97 (IQR 0.96 … 0.98, range 0.90 … 0.99) over 63 start cycles with ≥ 30 pools (median 191 pools per start cycle; 0 start cycles with fewer pools left out).

Transition matrix, row shares (rows: band at t; columns: band at t + 30 min; n = pairs in the row):

| Q at t \ t + 30 min | 0 | 1 | 2–3 | 4–9 | 10+ | n |
|---|---|---|---|---|---|---|
| **0** | 93.9 % | 4.9 % | 0.7 % | 0.4 % | 0.1 % | 3170 |
| **1** | 4.6 % | 91.6 % | 3.4 % | 0.5 % | 0.0 % | 3293 |
| **2–3** | 1.4 % | 5.6 % | 88.1 % | 5.0 % | 0.0 % | 2074 |
| **4–9** | 0.7 % | 0.6 % | 6.8 % | 85.1 % | 6.7 % | 1668 |
| **10+** | 0.1 % | 0.0 % | 0.1 % | 6.4 % | 93.4 % | 1706 |

Counts:

| Q at t \ t + 30 min | 0 | 1 | 2–3 | 4–9 | 10+ |
|---|---|---|---|---|---|
| 0 | 2977 | 155 | 22 | 14 | 2 |
| 1 | 151 | 3015 | 111 | 16 | 0 |
| 2–3 | 28 | 116 | 1827 | 103 | 0 |
| 4–9 | 12 | 10 | 114 | 1420 | 112 |
| 10+ | 2 | 0 | 1 | 110 | 1593 |

## Secondary set: research-valid rows only (schema 4, docs/RESEARCH-GATES.md)

Cycles 2026-12-04T00:00:00.000Z … 2026-12-05T18:00:00.000Z; 42 cycles with rows, 191 pools, 7,893 Q reads (0 missing).

### Lag 24 h (headline)

1,595 pairs from 191 pools over 9 start cycles (2026-12-04T00:30:00.000Z … 2026-12-04T18:00:00.000Z). Start reads without an end read: 191 in panel-wide collection gaps, 5 pool-specific; 6102 start reads end after the last cycle (not missing).

- **Same band at both reads: 68.4 %** (95 % pool-clustered CI 63.5 % … 73.4 %); expected if the later band were independent of the earlier one: 22.0 %.
- **Of pool-reads at Q ≤ 1, 95.9 % are still Q ≤ 1 24 h later** (95 % pool-clustered CI 93.6 % … 98.0 %; 823 pairs from 112 pools).
- Of pool-reads at Q ≥ 2 (∞ included), 22.5 % are Q ≤ 1 24 h later (CI 16.5 % … 29.0 %; 772 pairs). Share of reads at Q ≤ 1 among these pairs: 51.6 % at t, 60.4 % at t + 24 h.
- Rank stability: Spearman of Q across pools, median 0.84 (IQR 0.83 … 0.85, range 0.79 … 0.87) over 9 start cycles with ≥ 30 pools (median 190 pools per start cycle; 0 start cycles with fewer pools left out).

Transition matrix, row shares (rows: band at t; columns: band at t + 24 h; n = pairs in the row):

| Q at t \ t + 24 h | 0 | 1 | 2–3 | 4–9 | 10+ | n |
|---|---|---|---|---|---|---|
| **0** | 87.5 % | 9.5 % | 0.7 % | 1.7 % | 0.5 % | 409 |
| **1** | 25.8 % | 68.8 % | 4.8 % | 0.5 % | 0.0 % | 414 |
| **2–3** | 16.1 % | 29.9 % | 49.3 % | 4.7 % | 0.0 % | 274 |
| **4–9** | 5.5 % | 11.9 % | 26.9 % | 54.8 % | 0.9 % | 219 |
| **10+** | 1.1 % | 2.5 % | 7.5 % | 19.7 % | 69.2 % | 279 |

Counts:

| Q at t \ t + 24 h | 0 | 1 | 2–3 | 4–9 | 10+ |
|---|---|---|---|---|---|
| 0 | 358 | 39 | 3 | 7 | 2 |
| 1 | 107 | 285 | 20 | 2 | 0 |
| 2–3 | 44 | 82 | 135 | 13 | 0 |
| 4–9 | 12 | 26 | 59 | 120 | 2 |
| 10+ | 3 | 7 | 21 | 55 | 193 |

### Lag 48 h

No pairs at this lag in the cycle range.

### Lag 30 min (reference: consecutive reads)

6,747 pairs from 191 pools over 36 start cycles (2026-12-04T00:00:00.000Z … 2026-12-05T17:30:00.000Z). Start reads without an end read: 836 in panel-wide collection gaps, 120 pool-specific; 190 start reads end after the last cycle (not missing).

- **Same band at both reads: 90.6 %** (95 % pool-clustered CI 88.8 % … 92.3 %); expected if the later band were independent of the earlier one: 22.7 %.
- **Of pool-reads at Q ≤ 1, 97.5 % are still Q ≤ 1 30 min later** (95 % pool-clustered CI 96.7 % … 98.3 %; 3877 pairs from 138 pools).
- Of pool-reads at Q ≥ 2 (∞ included), 3.5 % are Q ≤ 1 30 min later (CI 2.5 % … 4.7 %; 2870 pairs). Share of reads at Q ≤ 1 among these pairs: 57.5 % at t, 57.5 % at t + 30 min.
- Rank stability: Spearman of Q across pools, median 0.96 (IQR 0.96 … 0.98, range 0.90 … 0.99) over 36 start cycles with ≥ 30 pools (median 191 pools per start cycle; 0 start cycles with fewer pools left out).

## Reading this

- Pairs are pooled over start times, and one pool contributes many overlapping pairs; the bootstrap resamples pools to account for that, but the number of independent pools behind the Q ≤ 1 figures is the "from N pools" count, not the pair count.
- The data span is about 66 hours with large nightly gaps, one market regime. 48 h pairs come from few start cycles.
- Pairs need a read at exactly t and t + lag (same cycle id); gaps remove start times, they are not imputed.
- The panel is frozen (pools chosen before collection began) and the share of reads at Q ≤ 1 is higher at t + lag than at t (see each lag above): over this span Q drifts down more often than up. That drift adds to the "still Q ≤ 1" rate and to moves into lower bands; a stay rate on a stationary panel could be lower.
- Persistence says nothing about outcomes: a pool can keep Q = 1 for days and never see an exit.
