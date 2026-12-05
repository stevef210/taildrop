# Undertow estimands

Written 2026-12-05 with the independent evaluator ([`agent/evaluator/`](../../agent/evaluator/), spec §8 of [UNDERTOW-ARCHITECTURE.md](UNDERTOW-ARCHITECTURE.md)). This file says exactly what each experiment family measures, which unit is treated as independent, and how the evaluator turns ledger rows into a verdict. Anything the evaluator computes that is not defined here is descriptive only.

Undertow's identity is **evidence, not profitability**. Every number below is a simulated, paper quantity about a modeled market. None of it is trading profit, and none of it is evidence of real profitability. Nothing here is investment advice.

---

## 1. Family F1: seller execution (`exp-seller-execution-1`)

### 1.1 The task and the control

- **Seller task** `c = (pool p, size bucket b)` at a **decision observation** `o`: the latest research-valid observation of `p` available at the runner's tick. Size `q = fraction_b × R_0(o)`, where `R_0` is the sellable depth to −5 % on the long-tail side. Buckets today: 1 % and 5 %.
- **Exit rules** `r ∈ R`: `all-at-once`, `split-3` and `wait-1`, the runner's registry.
- **Control** `C`: the **sell-now control**, an immediate full sale on the decision observation (`all-at-once` on `o`). In the ledger it is the branch with a control kind and `is_control = 1`. The kind is `no-trade-control` today and may become `sell-now-control`. The evaluator accepts either through one constant (`agent/evaluator/control.ts`).

### 1.2 Outcome

`Y_{o,c}(r)` is the **simulated net proceeds** of rule `r` on the recorded path, in quote units (UI): `receivedUi − networkQuoteUi`, read from the branch's stored outcome. It is defined only when the branch status is `filled`.

**Full information.** The marker simulates every registered rule on the same recorded path. That gives the `taken` branch plus `cf-exit-rule` branches for the rules not taken. So `Y_{o,c}(r)` is known for every `r`, whichever rule was logged.

### 1.3 Policy and per-task advantage

A policy `π` maps what the decision saw, `X_{o,c}`, to a rule or to "abstain". The evaluator does not run strategy code (§8.4). It reads the strategy's recorded `policy_rule`, which the runner writes even when an operational gate rejected the decision.

| Gate class | Gates | Effect on the estimand |
|---|---|---|
| Design | `kill-switch`, `data-quality`, `liquidity` | The task is **not in the population** for any policy. Counted under `ineligibleByGate`. |
| Policy | `exit-quorum` | Part of the policy's definition: the policy **abstains**. It is scored with the pre-registered fallback rule, by default the control's own rule, so its advantage is exactly 0. Counted under `abstained`. |
| Operational | `duplicate`, `holdout-seal`, `budget`, `risk-limit` | Not policy. The recorded `policy_rule` is still the policy's choice, and full information scores it. |

Per task:

- `A_{o,c}(π) = Y_{o,c}(π(X)) − Y_{o,c}(C)`, in quote units.
- `A^bps_{o,c}(π) = 10⁴ · A_{o,c}(π) / Y_{o,c}(C)`, in basis points of the control.

### 1.4 Per decision observation, and the estimand

- **Per decision observation:** `D_o(π)` = the mean of `A^bps_{o,c}(π)` over the observation's size buckets that have an outcome.
- **Estimand** (`F1.seller-execution.advantage-bps@1`):

  `θ(π) = mean over UTC days d in the window of [ mean over decision observations o on day d of D_o(π) ]`

  This is the execution advantage of `π` over selling now, in bps of the control. It averages over the watchlist's decision observations, with each day of the window weighted equally.
- **Secondary:** the observation-weighted mean, which weights each decision observation equally.
- **Quote units:** reported per quote mint as the mean `A` per task. It is never summed or averaged across quote mints. It is descriptive, with no interval.

What θ is **not**:

- **Not trading profit.** No position is opened or closed.
- **Not a strategy's P&L.**
- **Not a claim about other pools.** The population is the watchlist: a finite, fixed set of pools. A claim about pools outside the watchlist would need the pool, or token group, as the unit (§2.3), and no such claim is made.
- **Not free of price drift.** A rule that sells later is exposed to the price path. θ includes the realized drift, so a positive θ in one window is not a timing skill until it repeats.

### 1.5 Population and window

The population is the eligible tasks (§1.3) of the experiment whose decision time falls in the window `[start, end)`, excluding any sealed holdout window (§5). The evaluator reads only what the runner had written by the **as-of time** (default: the ledger's last tick): a decision made after it is not read, and an outcome marked after it (`decision_outcomes.marked_at`) counts as not yet marked. A task enters only after it **matures**: it has an outcome, or the marker's wait (4 h) has passed without one, which makes it missing (§4).

---

## 2. The unit of independence

### 2.1 Choice: the UTC day across the watchlist

**One unit = every eligible decision observation of every watchlist pool on one UTC day.** Tasks decided within **90 minutes of the day's end** are purged. That is the marker's 3-observation horizon at a 30-minute cadence, so no task's outcome window reaches into the next unit. A day is a complete unit only once it is over and none of its tasks is pending.

### 2.2 Why the day, and not something finer

The audit's warning is pseudoreplication. The Phase 4 replay's 2,116 fills are far fewer independent experiments than that. Every dependence below sits **inside** one day unit:

| Source of dependence | Inside one task | Inside a decision observation | Inside a pool-day | Inside a token-group-day | Inside a day |
|---|---|---|---|---|---|
| Branches of one decision (taken, control, counterfactuals) share the state | yes | yes | yes | yes | yes |
| Strategies and sizes on one observation share the state | – | yes | yes | yes | yes |
| Consecutive observations of a pool have overlapping outcome windows: `split-3` at `o` uses `o+1` and `o+2`, `wait-1` uses `o+1` | – | **no** | yes | yes | yes |
| Pools that sell the same long-tail token share its price shocks | – | – | **no** | yes | yes |
| All long-tail tokens move together within a day (memecoin and SOL beta), so the drift that a waiting rule is exposed to is common across pools | – | – | – | **no** | yes |

The last row decides the choice. In the evaluator's own simulation (§7), a market-wide daily shock of 10 bps sd makes the token-group-day CS reject a true null in 52 % of 400 datasets (25 pools), while the day unit's CS stays at 1 %.

### 2.3 What the day unit still assumes, and how it is checked

- **Days are independent given the watchlist.**
  - Persistent pool characteristics (fee level, depth shape) are fixed features of the finite population. In θ they cancel within each day, so they cost no validity.
  - Multi-day regimes (a week of falling memecoins) would correlate days. The record reports the lag-1 autocorrelation of the day values (`diagnostics.lag1Autocorrelation`).
- **Outcome windows do not cross days.** This holds after the purge, except for a task the marker closed late (≤ 4 h) with missing observations; those are rare and counted.
- **The cost is time.** One unit per day means no verdict before 20 days (§3). That is the intended behaviour: the architecture already expects promotions to take weeks.

**Reported for comparison, never used for the verdict** (`sensitivity` in every record):

- **Token-group-day** (more power): valid only if token groups are independent within a day. `diagnostics.tokenGroupWithinDayIcc` estimates how far they are not.
- **Decision observation:** what the per-observation aggregation would give. It is anticonservative here because outcome windows overlap and state persists: the CS rejects a true null in 60–70 % of datasets.
- **Pool-day** and **token-group:** available as `--unit`.

A finer primary unit can be adopted later only by a pre-registered amendment to this file, backed by a measured within-day ICC near 0 over at least 20 days.

---

## 3. Inference

| Item | Rule |
|---|---|
| Estimator | The paired full-information value. For each task, the policy's own rule outcome minus the control on the same path; then aggregated task → observation → day. No inverse-propensity weighting. |
| IPS | Computed for comparison only: each strategy's logged rule with its recorded propensity, averaged over the strategies' logs. The logged propensities stay in the ledger for future families with incomplete feedback. |
| Go/no-go (development windows) | An **anytime-valid confidence sequence** on the day values: Robbins' normal mixture with plug-in sd (Waudby-Smith et al. 2024), tuned for t* = 60 days, intersected over the looks. Looks happen at day ends, the only times a new unit can complete. Rerunning the evaluator every day cannot manufacture significance. |
| Conservative companion | The predictable plug-in empirical-Bernstein CS (Waudby-Smith & Ramdas 2024) on day values clipped to ±1,000 bps. Non-asymptotic. Reported only. |
| Fixed-n intervals | The cluster bootstrap over days (2,000 resamples, percentile) and the t interval. Valid for **one** look only, so they are descriptive in development windows. With 30 day units the percentile bootstrap runs slightly liberal (7–8.5 % at a nominal 5 %, §7); the t interval holds (5.5–6 %). |
| Holdout windows | Read once (§5), so a fixed-n interval is valid there. The **t interval** on the day values gives the holdout verdict; the bootstrap is reported. |
| Multiplicity | Bonferroni over the experiment's strategies, counted from the ledger (`α_policy = 0.05 / k`). k counts every strategy with a decision in the experiment, the sanity checks included: k = 7 in `exp-seller-execution-2` (α_policy ≈ 0.0071), which is conservative. Placebos are not counted. Power at that level is lower than the α = 0.05 table in §7 (see the evaluator README). Promotion gates (DSR, PBO, §8.2) count every variant ever tried; that is a separate, later step. |
| Empty CS | The running intersection can come out empty (lower bound above upper bound). That happens with probability ≤ α when the mean is constant, so it says the day values contradict the model. It gives no verdict (`insufficient-evidence`, with the reason), never a one-sided exclusion of 0. |
| Minimum units | 20 complete days before any verdict. The CS's validity is asymptotic, and the simulation (§7) measures its error at these sizes. |
| Naive per-task interval | Every task treated as independent. Computed and stored with an `invalid` label so the gap stays visible. Never used. |

---

## 4. Missing outcomes

Every eligible, mature task is either **complete** or **missing**, with a reason:

| Reason | Meaning | Sensitivity imputation |
|---|---|---|
| `not-marked` | No outcome, and the marker's 4 h wait has passed | 0 bps |
| `outcome-unavailable` | The marker wrote "unavailable" (simulator error, no usable observation) | 0 bps |
| `rule-unavailable` | The branch set exists, but this policy's rule needed more following observations than the marker had | 0 bps |
| `control-not-filled` | The control did not fill, so there is no baseline | 0 bps |
| `fill-failed` | The policy's own fill failed or was partial: a consequence of the policy | −1,000 bps (the clip) |
| `no-decision` / `no-policy-rule` | The strategy recorded no decision or rule for the task | 0 bps |

Pending tasks, still inside the marker's wait, are not missing. They keep their day provisional.

Every record reports:

- **coverage** = complete / mature eligible tasks, and the counts by reason;
- **Manski bounds**: θ with every missing task set to −1,000 bps and to +1,000 bps;
- the **sensitivity CS**, with missing tasks imputed as in the table.

A verdict needs **coverage ≥ 90 %** and **the same sign from the sensitivity CS** (on a holdout, from the sensitivity t interval: the imputed series is judged by the interval that gives the verdict).

---

## 5. Holdouts

A holdout window is sealed in the evaluator's record store **before it starts**; the database refuses a seal dated after the window's start. Development windows exclude its tasks. After the window ends it is read **once**. The read is logged in `holdout_reads` (primary key = holdout id) and committed before the evaluation runs, so a failed, killed or second attempt is refused by the database itself. Seal, window and read times are compared as instants, never as strings, and the seal time is the later of the as-of time and the record store's clock, so an as-of time in the past cannot backdate a seal.

**Holdout length.** A holdout verdict also needs `minUnits` (20) complete day units. The 7-day holdout of spec §8.1 therefore always ends `insufficient-evidence` under evaluator v1. Before the first holdout is sealed, pre-register one of the two: a holdout of at least 20 days, or a holdout-specific minimum for the t interval (with its own calibration at that size).

---

## 6. Negative controls

These run in every window. If any of them fails, the window's records get the verdict `invalid`:

1. **Control against itself.** The control's own rule, read from the full-information branches, minus the control branch must be exactly 0 on every task (|A| ≤ 1e-9 bps). These are two simulator calls with identical inputs, so any difference means the pipeline is broken. The two must also agree on whether the sale filled: a status disagreement fails the control even when no bps difference can be computed. The record counts tasks with no own-rule branch (`vacuous`), where the check is trivial. Each window also gets its own placebo record, `placebo:control-vs-control`. The `sell-now@1` strategy is the same comparison and must also come out exactly 0.
2. **Random relabelling.** In each of 200 seeded relabellings, flip the sign of each day unit's value at random, then run the CS. The rejection rate must be ≤ α + 3 Monte Carlo standard errors. The same draws give a sign-flip permutation p-value, which is reported.
3. **Consistency.** Two branch sets of the same task that saw the same following observations must agree on every rule's outcome: the same status and the same proceeds.

---

## 7. Calibration (what the tests and `calibration.ts` measure)

All figures are reproducible with fixed seeds.

**The audit's design.** 5,000 zero-edge datasets of 100 observations × 24 outcomes, with an intra-observation correlation of 0.95:

| Test (nominal 5 %) | Observed false-positive rate (`calibration.ts`, ± 1 MC se) |
|---|---|
| Naive: every outcome independent | 69.1 % ± 0.7 (audit: 68.22 %) |
| Per observation, fixed-n t | 5.5 % ± 0.3 (audit: 5.12 %) |
| Per observation, cluster bootstrap (500 datasets) | 5.2 % ± 1.0 |
| Per observation, fixed-n t, looked at after every observation from 20 | 23.9 % ± 0.6 |
| Per observation, confidence sequence, looked at after every observation from 20 | 2.8 % ± 0.2 |

The unit test reruns this design with its own draws: 68.6 % naive against 4.96 % per observation.

**The whole evaluator on ledger-shaped synthetic data.** This covers token groups, persistent pool effects, group-day shocks, AR(1) overlap within a pool-day, fat tails, market-wide shocks, missing outcomes and the runner's logging policy. The full table is in [`agent/evaluator/README.md`](../../agent/evaluator/README.md). In short, with 400 datasets per row and 30 days of 25 pools:

- At zero edge, the go/no-go CS rejects 1–3 % of the time. That holds with persistent pool effects, fat tails, a market-wide daily shock and 60 days of daily looks.
- At zero edge, the naive per-task test rejects 39–72 %, and the CS on observation units 58–100 %.
- Power: 73 % at a planted 3 bps edge, 100 % at 6 bps. A single-look t-test has 91 % power at 3 bps.

---

## 8. Pre-registered constants (F1, evaluator v1)

| Constant | Value |
|---|---|
| Primary unit | UTC day, all watchlist pools |
| Purge at the day's end | 90 min |
| α (family) | 0.05, Bonferroni over the experiment's strategies |
| CS | Robbins normal mixture, t* = 60, verdict from 20 units, looks at day ends |
| Clip bound (EB CS, Manski bounds, failed-fill imputation) | ±1,000 bps |
| Coverage floor | 90 % |
| Abstention fallback | `all-at-once` (A = 0) |
| Marker wait, after which a missing outcome is `not-marked` | 4 h |
| Bootstrap | 2,000 resamples, percentile |
| Relabelling placebo | 200 relabellings, threshold α + 3 MC se |
| Seed | `undertow-evaluator-v1` |

A change to any of these is a new estimand or evaluator version, written here before it is used.

---

## 9. Later families (not built)

- **F2: signals** (§8.1). The estimand is a rank correlation between a feature at `o` and a later outcome. The unit is the same day unit; the pool × day two-way bootstrap of §8.1 becomes a sensitivity. The purge and embargo equal one outcome horizon. Its two estimand ids are defined in §9.1 and §9.2 below, so that Phase 5 hypotheses can name them at registration. The evaluator does not compute them yet.
- **F3: directional paper strategies** (§8.2). The estimand is P&L against the sell-now (or no-position) control per decision observation, aggregated per day. This family has incomplete feedback: a strategy that trades rarely has no full-information counterfactual for the trades it did not make. It is where the logged propensities, IPS and doubly robust estimators become primary.

### 9.1 `F2.signal.rank-ic@1` (registered 2026-12-05, evaluator not built)

- **Decision observation** `o`: a research-valid read of a watchlist pool. The hypothesis's predictor `X_o` is computed only from feature values available at the decision time (the read's `available_at` plus the registered latency budget).
- **Outcome** `Y_o`: the registered outcome variable, read from the first research-valid read of the same pool inside the outcome window `(start, end]` after the decision. No such read makes the outcome missing (`outcome-unavailable`), never zero.
- **Per read cycle** `c`: the Spearman rank correlation `ρ_c` of `X_o` with `Y_o` across the pools of the cycle that have both, when at least 10 pools do.
- **Estimand:** `θ = mean over UTC days d of [ mean over cycles c on day d of ρ_c ]`, in units of rank correlation.
- **Unit and inference:** the day unit of §2, with a purge of one outcome horizon at the day's end, the CS of §3 for development windows and the t interval for the sealed holdout. The pool × day two-way bootstrap is a sensitivity only.

### 9.2 `F2.signal.event-contrast@1` (registered 2026-12-05, evaluator not built)

- **Event** `E_o ∈ {0, 1}`: the hypothesis's registered event rule, from feature values available at the decision time.
- **Outcome** `Y_o`: as in §9.1, in the outcome's own units (a log ratio, an indicator, …).
- **Per day** `d`: `Δ_d = mean of Y_o over event observations − mean over non-event observations`, both on day `d`. When the hypothesis registers strata (for example Q levels), `Δ_d` is the stratum-size-weighted mean of the within-stratum differences. A day with no event or no non-event observation has no `Δ_d` and does not count as a unit.
- **Estimand:** `θ = mean over UTC days d of Δ_d`, in the outcome's units.
- **Unit and inference:** as in §9.1.

Both definitions are fixed here before any hypothesis using them is registered (agent/hypotheses). A change is a new version.

## 10. Known limitations

- **Network fees are not converted into quote units in today's ledger.** The marker passes no indicative price. Every record therefore says `networkFeesIncluded: false`. `split-3` sends three transactions to the control's one, so for SOL-quoted pools the evaluator overstates its advantage by about 2 × 5,000 lamports per task. On the soak copy (62 SOL-quoted tasks) that is a median of 0.007 bps and a maximum of 0.17 bps: negligible at these sizes, but not zero for very small tasks. The fix belongs in the runner/sim (`indicativePrice`), not in the evaluator.
- **Only the modeled market is measured.** MEV, priority-fee competition and LP reactions are not modeled.
- **The CS is asymptotically valid.** Its error at 20–60 units is measured by simulation, not guaranteed.
