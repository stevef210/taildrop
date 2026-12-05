# Undertow independent evaluator (Phase 6)

The evaluator is the scientific core the audit found missing (P0). It reads the experiment ledger **read-only**, measures each policy's execution advantage over the sell-now control with the right unit of independence, and writes one evaluation record per (policy, window) to its own append-only store. It never writes decisions or fills.

- Definitions: [docs/agent/ESTIMANDS.md](../../docs/agent/ESTIMANDS.md).
- Rules: spec §8 of [UNDERTOW-ARCHITECTURE.md](../../docs/agent/UNDERTOW-ARCHITECTURE.md).

Paper only. Every outcome is simulated, and no verdict here is evidence of real profitability.

## Files

| File | What it does |
|---|---|
| `control.ts` | The control, named once: `no-trade-control` or `sell-now-control`; rule `all-at-once` |
| `read-ledger.ts` | Plain SQL over the store's tables, opened `readOnly`. Groups decisions into tasks of the form (decision observation, candidate), with every rule's outcome (full information) and every strategy's recorded choice |
| `tasks.ts` | The task model, the gate classes (design, policy, operational), token groups, unit keys |
| `evaluate.ts` | Paired advantage, aggregation task → observation → unit, bootstrap, confidence sequences, IPS for comparison, missing-outcome bounds, negative controls, verdict |
| `cs.ts` | Anytime-valid confidence sequences: the asymptotic normal mixture (go/no-go) and the empirical-Bernstein CS (conservative check) |
| `stats.ts` | The evaluator's own seeded generator, t distribution, cluster bootstrap |
| `record-store.ts` | The evaluator's SQLite file: `evaluations`, `holdout_seals`, `holdout_reads`, all append-only. A holdout can be read once |
| `synthetic.ts`, `calibration.ts` | Data with a known answer, and the calibration and power study |
| `cli.ts` | Runs the evaluator on a ledger copy |
| `evaluator.test.ts` | 19 tests (below) |
| `audit.test.ts` | 11 regression tests from the statistics audit of 2026-12-05: t quantiles, branch-set consistency, the as-of cutoff, the migration-5 `arm` column, crash-safe holdout reads, time formats, empty CSs, the holdout's sensitivity interval, control-vs-control on fill status |

**Independence (§8.4).** The evaluator imports nothing outside `agent/evaluator/` except `node:` modules (a test scans every import). It has its own canonical JSON and its own seeded generator. It sees a strategy only through the `policy_rule` its decisions recorded.

## Run

```powershell
npx vitest run --config agent/vitest.config.ts agent/evaluator
```

```powershell
npx tsx agent/evaluator/cli.ts --ledger "$env:TEMP\soak-copy.sqlite" --records "$env:TEMP\evaluations.sqlite" --json "$env:TEMP\eval.json"
```

```powershell
npx tsx agent/evaluator/calibration.ts
```

- `--ledger` is a copy made by the runner's replay: `agent/runner/README.md`, `--copy-from … --ledger store`. It is a `VACUUM INTO` copy of the live store.
- `--seal id,start,end` registers a holdout window; it must start after the as-of time.
- `--read-holdout id` reads a sealed holdout once, after it has ended.
- `--unit` changes the unit, for sensitivity runs only.
- The as-of time defaults to the ledger's last tick. The evaluator never reads the wall clock into a record. It is also a cutoff: decisions after it are not read, and outcomes marked after it (`decision_outcomes.marked_at`) read as pending.
- `--from`, `--to`, `--as-of` and seal times may be written in any ISO form (`…T00:30Z`); they are compared as instants.

## Calibration (`calibration.ts`, seeded; ± is one Monte Carlo standard error)

Audit design: 5000 zero-edge datasets, 100 observations × 24 outcomes, intra-observation correlation 0.95, nominal α = 0.05. Rates ± one Monte Carlo standard error.

| Test | Observed false-positive rate |
|---|---|
| Naive: every outcome independent (t-test on 2400) | 69.08 % (± 0.65) |
| Evaluator: per-observation means, fixed-n t-test | 5.54 % (± 0.32) |
| Evaluator: per-observation cluster bootstrap (500 datasets) | 5.20 % (± 0.99) |
| Per-observation fixed-n t-test, looked at after every observation from 20 | 23.92 % (± 0.60) |
| Evaluator go/no-go: confidence sequence, looked at after every observation from 20 | 2.84 % (± 0.23) |

Whole evaluator on ledger-shaped synthetic data (policy split-3@1, α = 0.05 per policy, 400 datasets per row; a rejection is a non-null result of either sign).

Day = the primary unit (all pools on one UTC day). Rows with a planted edge report power; the others, false positives.

| Scenario | Day units | Naive per task | CS, observation units | CS, token-group-day units | Day fixed-n t (one look) | Day cluster bootstrap (one look) | Day fixed-n t, daily looks | **Go/no-go: day CS, daily looks** |
|---|---|---|---|---|---|---|---|---|
| null | 30 | 39.00 % (± 2.44) | 62.50 % (± 2.42) | 0.75 % (± 0.43) | 6.00 % (± 1.19) | 7.75 % (± 1.34) | 10.50 % (± 1.53) | **1.75 % (± 0.66)** |
| null, no persistent pool effects | 30 | 45.25 % (± 2.49) | 70.50 % (± 2.28) | 2.25 % (± 0.74) | 6.00 % (± 1.19) | 8.50 % (± 1.39) | 10.50 % (± 1.53) | **2.25 % (± 0.74)** |
| null, fat tails (t3 noise) | 30 | 39.75 % (± 2.45) | 58.50 % (± 2.46) | 0.50 % (± 0.35) | 5.50 % (± 1.14) | 7.00 % (± 1.28) | 11.75 % (± 1.61) | **1.25 % (± 0.56)** |
| null, market-wide daily shock (sd 10 bps) | 30 | 72.00 % (± 2.24) | 99.75 % (± 0.25) | 52.00 % (± 2.50) | 4.00 % (± 0.98) | 7.00 % (± 1.28) | 9.50 % (± 1.47) | **1.00 % (± 0.50)** |
| null, 60 days (more daily looks) | 60 | 42.75 % (± 2.47) | 65.50 % (± 2.38) | 2.00 % (± 0.70) | 5.50 % (± 1.14) | 7.75 % (± 1.34) | 20.50 % (± 2.02) | **3.25 % (± 0.89)** |
| planted edge 3 bps | 30 | 99.75 % (± 0.25) | 99.75 % (± 0.25) | 46.25 % (± 2.49) | 91.25 % (± 1.41) | 93.25 % (± 1.25) | 95.00 % (± 1.09) | **73.25 % (± 2.21)** |
| planted edge 6 bps | 30 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 99.75 % (± 0.25) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |
| planted edge 10 bps | 30 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |
| planted edge 6 bps, 60 days | 60 | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | 100.00 % (± 0.00) | **100.00 % (± 0.00)** |

**How to read it:**

- "Naive per task" is the audit's warning. "CS, observation units" shows that aggregating per decision observation is not enough here: outcome windows overlap and state persists.
- "CS, token-group-day units" is safe without a market-wide shock and fails with one. That is why the primary unit is the day (ESTIMANDS.md §2).
- The day fixed-n t is calibrated for one look (5.5–6 %). Looked at daily, it drifts up: 10–12 % over 30 days, 20.5 % over 60. The go/no-go confidence sequence stays at 1–3.25 %.
- The percentile cluster bootstrap with 30 units runs slightly liberal (7–8.5 %). That is why a holdout's single-read verdict uses the t interval.
- The price of anytime validity is power: 73 % against the single-look t's 91 % at a 3 bps edge, the same (100 %) from 6 bps.

**Stress study (statistics audit, 2026-12-05).** 400 datasets per row, 25 pools, 30 days unless noted, policy split-3@1, go/no-go verdict (day CS, daily looks). The calibration above was rerun on the audited code and is unchanged. The script is in the session notes (`evaluator-stats-audit/cal2.mts`); it is not part of the suite.

| Scenario | α per policy | Verdict rate | CS covers the true θ |
|---|---|---|---|
| Planted edge 3 bps | 5 % | 71.5 % ± 2.3 (power) | 99.75 % ± 0.25 |
| Planted edge 6 bps | 5 % | 100 % (power) | 99.0 % ± 0.5 |
| Edge 3 bps at the real Bonferroni level (k = 7) | 0.71 % | 50.3 % ± 2.5 (power) | 99.75 % ± 0.25 |
| Edge 3 bps, k = 7, 60 days | 0.71 % | 92.5 % ± 1.3 (power) | 99.5 % ± 0.35 |
| Edge 6 bps, k = 7, 20 days | 0.71 % | 96.8 % ± 0.9 (power) | 100 % |
| Null, verdict at exactly 20 days | 5 % | 0.75 % ± 0.43 | 99.25 % |
| Null, skewed (lognormal) day shock, sd 10 bps | 5 % | 3.75 % ± 0.95 | 96.25 % |
| Null, t3 day shock, sd 10 bps, 20 days | 5 % | 0 % | 100 % |
| **Null, AR(1) day shock φ = 0.3** (sd 10 bps) | 5 % | **6.0 % ± 1.2** | 94.0 % |
| **Null, AR(1) day shock φ = 0.6** | 5 % | **20.3 % ± 2.0** | 79.8 % |
| **Null, AR(1) day shock φ = 0.6, 60 days** | 5 % | **29.0 % ± 2.3** | 70.8 % |
| **Null, rare −200 bps day jumps** (p = 5 %, mean-centred) | 5 % | **33.0 % ± 2.4** | 67.0 % |
| **Null, uneven days** (half the pools absent on odd days) | 5 % | **8.5 % ± 1.4** | 91.5 % |

What the bold rows mean:

- **Day units assume independent days.** Multi-day regimes (φ ≥ 0.3) break that. The record's `diagnostics.lag1Autocorrelation` is only descriptive today. Gating a verdict on it, or using a batch-means (weekly) variance in the CS, needs a pre-registered amendment to ESTIMANDS.md.
- **Rare large losses.** In a 30-day window, a rare large loss often never happens. The asymptotic CS then sees only the shifted mean, which is the peso problem. This is the realistic failure mode for waiting and splitting rules (a rug pull during the wait). The empirical-Bernstein CS is non-asymptotic for values bounded by the clip and does not have this failure, but it is reported only.
- **Uneven days** (observer outages, watchlist changes) run slightly liberal at 30 units.

**IPS against full information.** At the day level, the IPS standard error is about 1.45 × the full-information one in every scenario (mean over datasets). The gap is smaller than the audit's per-observation 5.6× because each day averages hundreds of tasks. Full information is still never worse, and it needs no propensities.

## The soak replay (2026-12-05)

The run used a `VACUUM INTO` copy of the 7-day soak store, taken at 21:24 local time (5 ticks, 00:50–02:50Z), replayed with the Phase 4 runner (`--ledger store`):

- 1,000 decisions, 339 marked branch sets, 4,249 paper fills.
- The ledger checks passed.

The evaluator read it into 250 tasks:

- 42 were ineligible (`liquidity`);
- 82 were complete;
- 126 were pending, inside the marker's 3-observation wait.

| Policy | Complete day units | Provisional | Complete tasks | Coverage of mature tasks | Descriptive task mean (no inference) | Verdict |
|---|---|---|---|---|---|---|
| `split-3@1` | 0 | 1 | 82 | 100 % | −16.50 bps | insufficient evidence |
| `fee-wait@1` | 0 | 1 | 82 | 100 % | +12.82 bps | insufficient evidence |
| `quorum-guard@1` | 0 | 1 | 82 | 100 % | 0.00 bps (no abstention: Q ≥ 2 on every task) | insufficient evidence |
| `sell-now@1` | 0 | 1 | 82 | 100 % | 0.00 bps (control's own rule) | insufficient evidence |
| `placebo:control-vs-control` | 0 | 1 | 82 | 100 % | 0.00 bps (max \|A\| = 0 on 82 tasks: pass) | insufficient evidence |

**"Insufficient evidence" is the correct answer.**

- The 82 tasks come from about 2 hours of one UTC day. That day is not over, so it is not yet a single complete unit.
- A verdict needs 20 complete days.
- The descriptive means are shown only to make that concrete: they are 82 dependent tasks, the equivalent of a fraction of one independent unit.

The records are in `results/soak-replay-2026-12-05.json`. The ledger copy's sha256 was identical before and after the run.

**Network fees.** The ledger's fills carry no network fee in quote units: the marker passes no indicative price. For the 62 SOL-quoted tasks, the two extra transactions of `split-3` would cost a median of 0.007 bps and a maximum of 0.17 bps. That is negligible, and it is recorded as `networkFeesIncluded: false`.

## Not built yet

- DSR and PBO over the family's trial count (§8.2).
- The optional Python cross-check. Every record carries its `unitSeries`, so the cross-check can recompute everything from the records alone.
- Families F2 (signals) and F3 (directional), sketched in ESTIMANDS.md §9.
