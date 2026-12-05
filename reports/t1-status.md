# T1 status — 2026-12-05

**Result: T1 is not evaluable yet. Nothing has been tested: there are 0 labelled samples at the primary 24 h horizon. This is neither a pass nor a fail, and it is no evidence that Exit Quorum predicts anything.**

Evaluator output: [`reports/collector-eval-2026-12-05T18-13-14-489Z.md`](collector-eval-2026-12-05T18-13-14-489Z.md) (run at 18:13 UTC on 2026-12-05; data to the 18:00 UTC cycle).

## What T1 tests (as registered)

Pre-registration: header of `scripts/collector-eval.ts`, as amended by Amendment 1 (`docs/T1-AMENDMENT.md`) and the research gates (`docs/RESEARCH-GATES.md`). None of these was changed.

- **Question.** Does a pool's Exit Quorum add predictive information about a liquidity or price collapse beyond what CoinGecko and simple concentration measures already give?
- **Samples.** One per pool per hour, from research-valid collector rows (schema 4, quality-gated). The prediction time is when the row became available.
- **Outcome (24 h, primary).** Within (t, t + 24 h], executable depth R0 (USD, 5 % tolerance) falls to ≤ 50 % of its value at t, or the base-token price falls to ≤ 70 % of its value at t. A window counts only if it is fully observed: no stretch longer than 90 min without an observation, and an observation within 45 min of the window end. Otherwise the sample is censored, whether or not an event happened.
- **Models.** Ridge logistic regression. Base model: depth, volume, reserve, HHI, top-1 LP share, absolute 24 h price change, GT score, holder count, top-10 holder %, holder value / depth, realized volatility, and sell/buy ratio. Full model: the base model plus log(1 + Q at $2,000, capped at 50) and R1/R0. The GT score alone is reported as a reference.
- **Split.** Chronological 60/40 split. Training samples whose outcome window reaches past the test cut are purged.
- **Sufficiency (checked before any model is fit).** At least 200 labelled samples with at least 20 of each class. After the purge, at least 100 training samples with at least 10 of each class, and at least 10 of each class in the test set.
- **Acceptance rule (24 h).** ΔAUC (full − base) ≥ 0.02 on the test set, **and** the 95 % pool-clustered bootstrap CI (1,000 draws) excludes 0. Otherwise the result is reported as negative.
- **72 h** stays pre-registered, but it is reported as "not evaluable yet" until the purge leaves enough training data. That needs more than 192 h of collected data.

## The numbers

| analysis | candidates | labelled | pending (window not over yet) | censored (gap > 90 min / no obs. near end) | events | AUC / ΔAUC |
|---|---|---|---|---|---|---|
| **Primary, 24 h** (research-valid rows) | 3,386 | **0** | 2,549 | 837 (837 / 0) | — | not computed |
| Primary, 72 h | 3,386 | 0 | 3,386 | 0 | — | not computed |
| Sensitivity, 24 h (+ sensitivity-only rows) | 3,390 | 0 | 2,553 | 837 | — | not computed |
| Legacy-inclusive, 24 h (+ schema < 4 rows) | 5,437 | 0 | 2,553 | 2,884 (2,695 / 189) | — | not computed |

The evaluator stops at its first sufficiency rule: "need ≥ 200 labelled samples and ≥ 20 of each class". It fits no model and computes no AUC, ΔAUC, CI or event rate. The secondary outcomes (price only, depth only, depth in token units) and the exact-vs-greedy comparison have 0 labelled samples as well.

Data behind the run: 13,260 pool × cycle rows after deduplication (11 capture errors), 191 pools, cycles 2026-12-03 00:00 … 2026-12-05 18:00 UTC (70 of 133 half-hour slots have rows). There are 7,893 research-valid rows, all from 2026-12-04 00:00 onward.

## Why nothing is labelled

Every 24 h window that has already ended crosses a panel-wide collection gap longer than 90 min, so the registered rule censors it. These gaps happened while the host machine was asleep:

- 2026-12-03 04:30 … 14:00 UTC (20 cycles)
- 2026-12-04 02:30 … 15:00 UTC (26 cycles)
- 2026-12-05 07:30 … 14:00 UTC (14 cycles)

(Single missing cycles, such as Dec 4 16:00, Dec 5 00:00 and Dec 5 04:00, leave a 60-minute stretch, so they do not censor.) The longest gap-free stretch so far is about 15.5 h, from Dec 4 15:30 to Dec 5 07:00, which is shorter than one 24 h window. Every window that has not crossed a gap has not ended yet (pending).

**When it can become evaluable.** This assumes collection runs without another gap from 14:30 UTC on Dec 5.

- The first fully observed 24 h windows close around 14:30 UTC on Dec 6.
- The purged split needs a gap-free span of about 8/3 × 24 h = 64 h before any training sample survives. That is about 06:30 UTC on Dec 8 at the earliest. It also needs ≥ 10 events in both the training set and the test set, which cannot be known in advance.
- Any further host-sleep gap pushes this back.
- 72 h needs more than 192 h of collected data, so it is not evaluable before the submission.

## One deviation in how it was run, and why it does not change this result

The command was `npx tsx scripts/collector-eval.ts --no-ohlcv` instead of the bare command.

- **Why.** Without the flag, the evaluator refreshes CoinGecko hourly OHLCV over the network for all 191 pools, because the cached files date from Dec 3 00:31 UTC and its cache lifetime is 1 h. It also writes those files into `data/collector/ohlcv/`. This run had to be offline and could not write into the live collector directory.
- **Effect.** The only feature that uses OHLCV, 24 h realized volatility, is missing for all 3,386 candidates. A missing feature does not drop a sample (A6), and it plays no part in candidate selection, labelling, censoring or the sufficiency rules. So the counts above are exactly what the bare command would produce.
- **Before the evaluable run.** Once T1 becomes evaluable, it must be run with the bare, registered command, so that OHLCV is refreshed and volatility is in the base model. A `--no-ohlcv` AUC would not be the registered test.

This run computed no event count, no AUC and no other outcome statistic, so the pre-registration has not been used up. The first evaluable run is still the first look at T1 outcomes.

## What this does and does not mean

- It does **not** mean Q fails to predict collapses, and it does **not** mean Q predicts them. T1 has not been tested.
- Even when T1 becomes evaluable, power will be limited:
  - the labelled data will come from a few days of start times in a single market regime, with heavily overlapping 24 h windows;
  - there are 191 pools, and several share a token (A9), so the number of independent events will be much smaller than the number of samples;
  - a ΔAUC of 0.02 with a pool-clustered CI that excludes 0 is a demanding bar on that sample;
  - a "NOT SHOWN" result on a few days of data would be weak evidence of no effect, and a "PASS" would still be a single-regime result.
- The descriptive persistence study (`reports/persistence.md`) is separate. It shows that Q is stable from one read to the next, not that it predicts anything.
- The binding constraint right now is collection continuity. Keeping the collector host awake is what makes T1 testable.
