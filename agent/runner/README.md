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

- **`tick(t)`.** For every (strategy, candidate) it writes **exactly one** decision. Its inputs come from the latest observation with `available_at ≤ t`. It is `taken`, or `rejected` with the first failing gate in §7.3 order: `kill-switch`, `data-quality`, `duplicate`, `holdout-seal`, `budget`, `risk-limit`, `liquidity`, `exit-quorum`. Every failing gate is also listed.
- **Inputs.** The decision observation's depth curve (R_0, R_1, Q at the size), fees, and R_1 on the previous research-valid read of the pool, which depth-drain uses. Every input is available by the decision time (L5).
- **Randomization** (§7.4). A seeded coin sends 10 % of taken decisions to a uniform draw over the exit rules. Every taken decision records the logging policy's probability of its logged rule: 0.9·[logged = policy] + 0.1/3.
- **`mark(t)`, the marker.** It handles every taken decision, plus a seeded 25 % of rejected decisions that had usable data ("would-have"). It waits until 3 research-valid observations of the pool are available after the decision observation, or until 4 h have passed. Then it runs `agent/sim`'s `branches()`: `taken`, `sell-now-control`, `cf-size` ½× and 2×, `cf-delay`, `cf-exit-rule` (the other two rules) and `cf-worst-k` at k = 1 and Q − 1.
  - The control sells all of q on the decision observation. It is an immediate-sale baseline, not a no-trade arm: the task says the sale happens.
  - Ids are prefixed with the decision id, because two strategies can log the same action on the same observation.
  - The dependence group is the decision observation, shared by every decision made on it. That's conservative: those decisions share the state.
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

`runner.test.ts` has 11 tests on synthetic 30-minute series built from the committed snapshots. They cover:
- the checks (planted violations are caught), determinism, kill switch, data quality, duplicates, holdout seal, randomization, no lookahead and run independence;
- depth-drain's previous read, and quorum-guard deciding exactly as sell-now.

`strategies.test.ts` covers each rule as written, the roles, hypotheses and falsifiers. It also checks that the liquidity gate implies Q ≥ 2 on 5,000 seeded random depth curves.

Replay on a `VACUUM INTO` copy of the Phase 1 soak store (25 pools, 7 strategies, 2 sizes, 5 ticks 00:50–02:50Z, experiment `exp-seller-execution-2`):
- 1,750 decisions: 1,456 taken, 294 rejected by `liquidity`; 155 randomized.
- 600 branch sets with 7,564 paper fills. 936 decisions are waiting for their 3 following observations.
- L1–L7 all pass, and two runs give the same ledger hash.
- With `--ledger store` (migrations 4 and 5):
  - `Store.ledgerChecks()` gaps are all 0;
  - `verify-audit` is ok over 7,598 links, with nothing uncovered;
  - the decisions equal the memory-only run's.
- What the conditional rules chose on their 208 taken decisions each (rules, not outcomes):
  - fee-wait: 38 wait, 170 sell now;
  - depth-drain: 131 wait, 77 sell now;
  - margin-split: 182 split, 26 sell now.
- **Quorum Guard against the liquidity gate**, on the 250 (observation, size) inputs:
  - **0 decisions where the guard rejects and the gate admits.** That is the redundancy: Q ≥ 2 is implied.
  - 13 where the gate rejects and Q ≥ 2 (the gate is the stricter rule);
  - 29 where both reject, and 208 where both admit.
  - No Q was infinite at these sizes. L7 checks the 29 exit-quorum failures, and each one also fails liquidity.
- About 19 s per tick for 350 decisions plus marking.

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
- Call `closeBatch` after every tick and every mark, so each audit link covers the rows just written.
- `MirroredStoreLedger` also keeps the rows in memory for `checks.ts`.

**Live runner: not started.** The 7-day soak's store is still at schema 2 and is written by the pinned Phase 1 observer. Migrating it during the soak would change the store under that run. The watchdog also restarts the old observer code on the migrated file after any crash, and that path has not been tested.

The 14-day live run (the audit-chain criterion) starts after the soak ends on 12-12. It will use a fresh store with the current observer and the runner ticking at :20/:50. The roadmap puts Undertow's live work after Dec 15 anyway.
