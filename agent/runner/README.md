# Undertow experiment runner (Phase 4)

The runner turns observations into decisions and decisions into simulated outcomes, and records every step. Spec: [docs/agent/UNDERTOW-ARCHITECTURE.md](../../docs/agent/UNDERTOW-ARCHITECTURE.md) §7 and §13.

Paper only: nothing here holds a key, signs or sends anything. Paper outcomes are simulated and are not evidence of real profitability.

## How it works

- **Candidates.** A candidate is a seller task: "sell a fraction of this pool's sellable depth to −5 % on its long-tail side". By default that's every watchlist pool at 1 % and 5 % of R_0. Sizes come from chain data only, with no CoinGecko.
- **Strategies** (`strategies.ts`, seller-execution family v1). Each strategy picks an exit rule from the registry: `all-at-once`, `split-3` or `wait-1`. Each has a role. Policies carry a written hypothesis and falsifier, registered with the experiment design. Thresholds are constants that are never tuned on outcomes; a new threshold is a new version.

  | Strategy | Role | Rule |
  |---|---|---|
  | `sell-now@1` | sanity check | `all-at-once`, the control's own rule. Its result against the control is about 0. |
  | `split-3@1` | baseline | three equal slices over three observations, always. |
  | `wait-one@1` | baseline | `wait-1` always: plain delay at fee-wait's horizon. |
  | `fee-wait@1` | policy | waits one observation while the active-bin fee is at least 5 % above the base fee. |
  | `depth-drain@1` | policy | waits one observation unless R_1 fell ≥ 10 % since the previous research-valid read (≤ 90 min older), or there is no such read: then sells at once. |
  | `margin-split@1` | policy | splits over three observations while R_1 ≥ 10·q; otherwise sells at once. |
  | `quorum-guard@1` | sanity check | sells at once while Q ≥ 2. The liquidity gate already implies Q ≥ 2 (q ≤ 0.25·R_1 gives R_1 ≥ 4q > q), so it decides exactly as `sell-now`. L7 checks that. |

  The hypotheses, falsifiers and the family's estimand are in spec §7.1. Every comparison is against the sell-now control on the same decision observation.

- **`tick(t)`.** For every (strategy, candidate) it writes **exactly one** decision. All of a tick's decisions are computed first and then written in one transaction with their audit link, so a crash never leaves a partial tick. Its inputs come from the latest observation with `available_at ≤ t`. It is `taken`, or `rejected` with the first failing gate in §7.3 order: `kill-switch`, `data-quality`, `duplicate`, `holdout-seal`, `budget`, `risk-limit`, `liquidity`, `exit-quorum`. Every failing gate is also listed.
- **Inputs.** The decision observation's depth curve (R_0, R_1, Q at the size), fees, and R_1 on the previous research-valid read of the pool, which depth-drain uses. Every input is available by the decision time (L5).
- **Randomization** (§7.4). A seeded coin sends 10 % of taken decisions to a uniform draw over the exit rules. Every taken decision records the logging policy's probability of its logged rule: 0.9·[logged = policy] + 0.1/3.
- **`mark(t)`, the marker.** It handles every taken decision, plus a seeded 25 % of rejected decisions that had usable data ("would-have"). It waits until 3 research-valid observations of the pool are available after the decision observation, or until 4 h have passed. Then it runs `agent/sim`'s `branches()`: `taken`, `sell-now-control`, `cf-size` ½× and 2×, `cf-delay`, `cf-exit-rule` (the other two rules) and `cf-worst-k` at k = 1 and Q − 1.
  - The control sells all of q on the decision observation. It is an immediate-sale baseline, not a no-trade arm: the task says the sale happens.
  - Ids are prefixed with the decision id, because two strategies can log the same action on the same observation.
  - The dependence group is the UTC day of the decision (`day:YYYY-MM-DD`), the independence unit of [ESTIMANDS.md](../../docs/agent/ESTIMANDS.md) §2. A decision observation is not one: consecutive observations of a pool share outcome windows (wait-1 and split-3 fill on the next decision observations), and pools share a market-wide daily shock.
- **Gate defaults.**
  - liquidity: q ≤ 0.25·R_1.
  - risk-limit: 48 taken decisions per strategy, pool and UTC day per size bucket (96 with the two default sizes). That is one per 30-minute slot, so it binds only when ticks come faster than the cadence. Until experiment `-3` the cap was 24 per pool and day. With two sizes it was reached at the 13th tick of each day and rejected every later decision that day, so the admitted decisions came only from about 00:00–06:00 UTC.
  - budget: 500 taken decisions per tick.
  - data-quality: the latest observation must be research-valid and at most 35 min old.
- **Experiment id.** `EXPERIMENT_ID` in `runner.ts`, now `exp-seller-execution-3`. `Runner.design()` is what gets registered: the strategies, the exit rules and every resolved config value (seed, shares, gate limits, horizon, latency). A change to any of them needs a new id: the store refuses a different design under an existing one.
- **Deterministic.** No wall clock and no `Math.random`.

## Acceptance checks (`checks.ts`)

| Check | Phase 4 item |
|---|---|
| L1: one decision per (tick, strategy, candidate), and nothing else | "every tick writes exactly one decision per (strategy, candidate)" |
| L2: every rejected decision has one rejection naming a §7.3 gate; no taken decision has one | "every rejection names a gate" |
| L3: every taken decision has a propensity in (0, 1]; randomized ones below 1 | "propensities present on 100 % of randomized decisions", applied to every taken decision |
| L4: every branch set has exactly one sell-now-control branch, and it is the control | "100 % of decisions have a control branch" (the spec's no-trade-control, renamed); see the scope note below |
| L5: no lookahead in decision inputs or marker observations | (§5 invariant) |
| L6: every paper fill replays to the same hash | (Phase 3 replay, kept as a check) |
| L7: no decision fails the exit-quorum gate while passing the liquidity gate | (quorum-guard sanity check, audit P0) |

**Scope of L4.** A branch set exists for every taken decision and for every marked rejection. A rejection that isn't marked has no branches: nothing was traded, and simulating every rejection would cost 4× the fills for no new information. L4 checks every branch set that exists.

**Still open.** The audit chain over 14 days needs the store's ledger tables (below). Until then the ledger is in memory (`MemoryLedger`).

## Results (2026-12-05)

`runner.test.ts` has 14 tests on synthetic 30-minute series built from the committed snapshots. They cover:
- the checks (planted violations are caught), determinism, kill switch, data quality, duplicates, holdout seal, randomization, no lookahead and run independence;
- depth-drain's previous read, and quorum-guard deciding exactly as sell-now;
- the risk-limit cap over a 14-tick day (the old cap of 24 rejected from the 13th tick), a tick that dies mid-write leaving nothing behind, the day dependence group, and the registered design.

`strategies.test.ts` covers each rule as written, the roles, hypotheses and falsifiers. It also checks that the liquidity gate implies Q ≥ 2 on 5,000 seeded random depth curves. `live.test.ts` covers the live runner's slot choice.

Replay on a `VACUUM INTO` copy of the stopped first soak store (25 pools, 7 strategies, 2 sizes, 6 ticks 00:50–03:20Z, experiment `exp-seller-execution-3`, audit of 2026-12-05):
- 2,100 decisions: 1,757 taken, 343 rejected by `liquidity`; 187 randomized (10.6 %), with the randomized draws 53 / 67 / 67 over the three rules. 96 of the 343 rejections are marked (28 %, against 25 %).
- 910 branch sets with 11,449 paper fills. 943 decisions are waiting for their 3 following observations.
- L1–L7 all pass, and two runs give the same ledger hash.
- Independent SQL on the store copy:
  - every taken propensity equals 0.9·[logged = policy] + 0.1/3;
  - every decision observation was available by the decision time;
  - all 2,730 following-observation links are research-valid, of the same pool, after the decision observation and available by the mark time.
- With `--ledger store`:
  - `Store.ledgerChecks()` gaps are all 0, including `foreignDecisions` and `extraControls`;
  - `verify-audit` is ok over 11,519 links, with nothing uncovered (6 tick batches, 38 mark batches);
  - the decisions equal the memory-only run's.
- Against the replay before the audit fixes, the decisions, gates, marks and outcome windows are identical (2,100 rows). Only the dependence group and the experiment id changed.
- What the conditional rules chose on their 251 taken decisions each (rules, not outcomes):
  - fee-wait: 46 wait, 205 sell now;
  - depth-drain: 168 wait, 83 sell now;
  - margin-split: 220 split, 31 sell now.
- **Quorum Guard against the liquidity gate**, on the 300 (observation, size) inputs:
  - **0 decisions where the guard rejects and the gate admits.** That is the redundancy: Q ≥ 2 is implied.
  - 15 where the gate rejects and Q ≥ 2 (the gate is the stricter rule);
  - 34 where both reject, and 251 where both admit.
  - No Q was infinite at these sizes. L7 checks the 34 exit-quorum failures, and each one also fails liquidity.
- About 18 s per tick for 350 decisions plus marking.

Randomization and marking coins are keyed by (tick time, strategy, candidate) and the seed, not by the run. A replay under another run id draws the same.

```powershell
npx vitest run --config agent/vitest.config.ts agent/runner
```

```powershell
npx tsx agent/runner/replay.ts --copy-from "<soak checkout>\agent\data\undertow-soak.sqlite" --store "$env:TEMP\soak-copy.sqlite" --twice --ledger store --out "$env:TEMP\replay.json"
```

`--copy-from` copies the live store with `VACUUM INTO` from a read-only connection. The runner only ever opens the copy, and opening the copy migrates it to the current schema.

## Store integration

Observe's migration 4 (`agent/store/ledger.ts`, `Store.addTick` / `addDecision` / `addOutcome`) holds the ledger. Migration 5 adds `branches.arm`, which holds the §7.2 kind under the current names, and the `ledger_branches` view. `StoreLedger` (`store-ledger.ts`) maps the runner onto it.
- The prov `run_id` must be a `runs` row (`store.beginRun("runner")`).
- The runner writes each tick and each mark through `StoreLedger.commit`: one transaction with the rows and the audit link that covers them. Nothing is left uncovered, even after a crash.
- `MirroredStoreLedger` also keeps the rows in memory for `checks.ts`.

## Live runner (the 14-day audit-chain run)

`live.ts` ticks and marks on the observer's store at :20 and :50 UTC, five minutes after the observer's :15/:45 cycles. It runs as its own process, next to the observer. `live.ps1` is its watchdog, the counterpart of `agent/observe/soak.ps1`.
- Each slot is decided at the slot time, from the observations available by then. The live ledger therefore equals a replay of the same store.
- After a restart it skips every slot the store already has a tick for. It catches up the current slot only within 20 min.
- `agent/data/KILL` stops it: the slot that sees the file becomes a kill-switch tick, then it exits. The watchdog stops on the same file.
- It uses no RPC, holds no key and sends nothing.

The plan (decided 2026-12-05): start after the soak ends on 2026-12-12 16:00Z, on a fresh store, with the current observer and this runner, for 14 days. The soak store stays as it is.

Two Windows tasks keep both processes running across reboots, like "Undertow soak". Each starts its watchdog at logon and every 30 minutes, one instance at a time, with no time limit. A sleeping PC still decides nothing. The tasks are not registered yet:

```powershell
$repo = "C:\exit quorum"; $store = "$repo\agent\data\undertow-live.sqlite"; $pools = "$repo\agent\watchlists\phase1-soak.json"; $until = "2026-12-27T00:00:00Z"
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
function New-UndertowTask($name, $script, $argLine) {
  $a = New-ScheduledTaskAction -Execute "powershell.exe" -WorkingDirectory $repo -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" $argLine"
  $logon = New-ScheduledTaskTrigger -AtLogOn; $logon.EndBoundary = ([DateTime]$until).ToString("s")
  $every = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (([DateTime]$until) - (Get-Date))
  Register-ScheduledTask -TaskName $name -Action $a -Trigger $logon, $every -Settings $settings
}
New-UndertowTask "Undertow live observer" "$repo\agent\observe\soak.ps1" "-PoolsFile `"$pools`" -Until $until -Store `"$store`" -Offset 900 -EnvFile `"$repo\.env`""
New-UndertowTask "Undertow live runner" "$repo\agent\runner\live.ps1" "-Store `"$store`" -PoolsFile `"$pools`" -Until $until"
```

Register them from the checkout the live run uses, after the soak's task has ended. Then run `npx tsx agent/observe/verify-audit-record.ts --db <store>` every day: the Phase 4 criterion is that the audit chain verifies every day for 14 days.

A one-slot smoke test on a store copy:

```powershell
npx tsx agent/runner/live.ts --store "$env:TEMP\soak-copy.sqlite" --pools-file agent/watchlists/phase1-soak.json --until 2026-12-27T00:00:00Z --at 2026-12-05T01:20:00Z
```

**Timing risk.** A :15 cycle took 1–4 min on the soak store, so a tick at :20 has 1–4 min of margin. A pool whose new read lands after :20 is decided on its previous read. The duplicate gate then rejects it: no observation is decided twice, but that pool's decision for the slot is lost. Watch the `duplicate` count in the first days.
