# T1 evaluator — Amendment 1 (2026-12-03)

**Status:** committed together with the amended `scripts/collector-eval.ts` *before* any T1 result (AUC, ΔAUC, event rate, events by Q) was computed or viewed on collector data. While making this change the evaluator was run only on synthetic panels (`tests/collector-synth.ts`), plus `--no-t1` (data coverage and T2, which compute no outcome) on the real panel. The commit that adds this file is the amendment's timestamp; `git log -- docs/T1-AMENDMENT.md` shows it.

The original pre-registration text is kept word for word at the top of `scripts/collector-eval.ts`. The amendment block follows it (A1–A9). Where the two differ, the amendment governs.

## Why

An external audit of revision 1 (`docs/JUDGE_PREP.md`, Revision 2 note and §4.0) found that the evaluator could use information from after the prediction time t, and could call an unobserved window a non-event. Each point was checked against the pre-amendment file, `scripts/collector-eval.ts` at commit `916e5cc` (line numbers below refer to that version):

| # | Problem | Where (916e5cc) | Effect |
|---|---|---|---|
| L1 | **Unpurged split.** Training = samples with t before the 60 % cut; a training sample's outcome window (t, t + H] can reach into the test period. | lines 237–239 | Training labels see test-period crashes; adjacent pools/tokens share them. Inflates test AUC, more so at 72 h. |
| L2 | **Late token join.** `tokenAt` accepts the first token row up to 1 h *after* t. | line 54 | GT score, holders and top holders from the future. |
| L3 | **Open candle.** Volatility keeps candles with start ≤ t. CoinGecko pool OHLCV timestamps are interval starts, so the candle that started in the hour before t closes after t. | line 129 | Its close is a price from up to 1 h after t, the same price the outcome uses. |
| L4 | **Unobserved = non-event.** A sample is labelled 0 when no event is seen, checking only that the pool's *last* row is after t + H. A window that falls in a collection gap (e.g. 04:30–14:00 UTC Dec 3, host asleep) is counted as "no crash". | lines 216, 221–226 | Biased labels; gap periods become clean negatives. |
| L5 | **No deduplication.** Rows are read without the one-row-per-pool-and-cycle rule `scripts/panel-study.ts` applies (162 duplicate successful rows from a collector restart). | lines 40–42, 61–67 | Duplicated samples and duplicated observations. |
| L6 | **Missing = zero / default.** Missing GT score → 50, holders → 0, volatility → 0, top-holder value → 0, sell/buy → 0, R1 → 0. Missing Q (`undefined`) is encoded like Q = ∞ (capped 50). | lines 148–152 | A model can learn "missing" as a level; missing Q is indistinguishable from "no coalition can stop the sale". |
| L7 | Observations without a CoinGecko block were silently skipped while scanning the window. | lines 221–223 | Part of L4. |

## What changed

| # | Amendment | Code |
|---|---|---|
| A1 | Shared loader `scripts/lib/collector-dataset.ts`: schema validation (schemas 1–4), one row per pool × cycle (newest schema, then latest timestamp, first on a tie: the rule `panel-study.ts` used), sorted by time; reports unparsable / invalid lines, duplicates removed and coverage (expected vs captured cycles per pool, largest gap, panel-wide missing cycles). `panel-study.ts` uses it too; its report is unchanged (rerun on a frozen copy of the data, old vs new code: identical apart from the timestamp line, JSON identical). | loader, `loadCollectorRows` |
| A2 | Purged split: test = t ≥ cut (cut at the 60 % quantile of sample time, as before); a training sample counts only if t + H < cut. Purged count reported. | `purgedSplit` |
| A3 | Token rows joined only at or before t; a token row more than 12 h old counts as missing. | `tokenAt` |
| A4 | Volatility from hourly candles closed by t: `start × 1000 + 1 h ≤ t`, the candles that closed in (t − 24 h, t]; at least 6 closes, else missing. | `realizedVol` |
| A5 | Labels positive / negative / censored. Outcomes are read only at rows where they are observed (depth and price for the main outcome). A window counts only if fully observed: no stretch > 90 min without an observation (from t), last observation ≤ 45 min before t + H. Otherwise censored and left out, **event or not** (symmetric, so censoring cannot favour a class). Windows that end after the last collected row are pending. Both counts reported. | `labelWindow` |
| A6 | Missing ≠ zero: each feature gets a 0/1 missing flag beside it (value 0 when missing); samples are **not** dropped for a missing feature. Still required, as in the original: a CoinGecko block, R0 > 0 and, for outcomes with a price leg, the price at t. Q missing (no quorum entry, or no USD price for the sold token) has its own flag; Q = ∞ keeps the pre-registered value log(1 + 50). | `features`, `design` |
| A7 | 24 h is the primary test; the acceptance rule (ΔAUC ≥ 0.02, pool-clustered 95 % CI excluding 0) applies to it. 72 h stays pre-registered and is reported "not evaluable yet" whenever the purge leaves < 100 training samples or < 10 of either class. | `evaluate`, `t1Report` |
| A8 | Secondary analyses, labelled as such, no acceptance rule: price-only; depth-only (USD); depth in sold-token units (R0 tokens ≤ 50 %, so a price fall alone cannot trigger it); exact vs greedy quorum on schema ≥ 3 rows (both read from the stored curves k ≤ 10, > 10 encoded as 11, so the truncation is the same for both); a token-clustered CI next to the pool-clustered one. | `t1Report` |
| A9 | Event counts reported by unique base token as well as by pool (several pools share a token, so pool counts overstate independent events). | `labelLine` |

Unchanged: features and their transforms, the model (ridge logistic, λ = 0.01), the 60/40 cut, the one-sample-per-pool-per-hour grid, the 1,000-draw pool-clustered bootstrap and its seed, the original sufficiency rule (≥ 200 labelled samples, ≥ 20 of each class), and T2's method (T2 now runs on deduplicated rows, so its counts can differ slightly from earlier reports).

New: `--no-t1` prints coverage and T2 only, computing no outcome.

## Why 72 h is not part of the Dec 15 submission

With a 60/40 split of labelled samples and a purge of H, a training sample survives only when the labelled span D − H exceeds H / 0.6, i.e. the collected span **D must exceed 8/3 × H**. For 72 h that is **192 h** of collection; for 24 h it is 64 h.

Usable data starts after the host-sleep gap (no rows 04:30–14:00 UTC Dec 3): every 72 h window that starts before it crosses it and is censored. So, if collection continues without another gap:

- the **first** 72 h training sample exists at about **Dec 11, 14:30 UTC**;
- at the planned T1 run (Dec 9–10, `docs/JUDGE_PREP.md` §5.1 item 11) **no 72 h training sample survives**, while the 24 h training set covers about two days of start times;
- even run as late as Dec 15, the 72 h training set would come from roughly two days of start times, one market regime, with heavily overlapping 72 h windows, and any further gap (the host sleeping again) pushes all of this back.

So 72 h is reported as not evaluable for the hackathon and stays longer-term research; the evaluator decides this from the data each time it runs, not from a date.

## Data coverage when the amendment was written

From `npx tsx scripts/collector-eval.ts --no-t1` at 20:05 UTC Dec 3 (the 20:00 cycle still being collected):

- 4,104 pool rows; 0 unparsable, 0 failing validation; 4,090 successful.
- Duplicates removed: **162** successful rows (165 counting capture errors), from the collector restart (TD-05); 3,928 successful pool × cycle rows kept (schemas: v1 191, v2 2,099, v3 1,638).
- 191 pools, cycles 00:00 … 20:00 UTC: 41 expected, 21 with rows. Per pool 20–21 of 41 captured (50.2 %); the largest gap per pool is 630 min (median) to 660 min (max), the 04:30–14:00 host-sleep gap (20 cycles with no row from any pool).
- Backup of `data/collector/`, taken at about 19:50 UTC (last row 19:39): `data/collector-backup-2026-12-03/` (gitignored, this machine only).

## Collector provenance (schema 4)

`scripts/collector.ts` now writes schema 4. Every new row carries `solverCommit` (+ `solverDirty`: uncommitted changes under `src/`), `modelVersion`, `collectorRunId`, `panelId` (hash of the frozen panel's sorted pool addresses), `captureStartedAt` / `captureCompletedAt`, and `qualityFlags` (`share-mismatch`, `attribution-below-99pct`, `traversal-violation`, `transfer-fee-cap-binds`, `slot-spread-over-150`, `missing-usd-price`, `capture-error`). No row is dropped for a flag. Token rows carry the run id, commit and panel id. The loader reads schemas 1–4.

The collector process running when this was written started on the schema-3 code and keeps writing schema-3 rows until it is restarted; whether and when to restart (and mark the cut-over cycle) is the owner's decision (`docs/JUDGE_PREP.md` §4.0).

## Tests

- `tests/collector-dataset.test.ts`: deduplication rule (and equality with the inline rule panel-study used), keep-filter before dedup, time order, unparsable / invalid lines, schema 1–4 side by side, coverage, token rows.
- `tests/collector-eval.test.ts` (synthetic only): no token row after t, no open candle, features at t unaffected by later rows, missing vs zero, missing Q vs ∞, positive / negative / censored / pending labels, the purge, 72 h not evaluable on a 4-day panel, and a planted Q effect that the amended pipeline still detects.
