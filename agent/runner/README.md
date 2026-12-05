# Undertow experiment runner (Phase 4)

The runner turns observations into decisions and decisions into simulated outcomes, and records every step. Spec: [docs/agent/UNDERTOW-ARCHITECTURE.md](../../docs/agent/UNDERTOW-ARCHITECTURE.md) §7 and §13.

Paper only: nothing here holds a key, signs or sends anything. Paper outcomes are simulated and are not evidence of real profitability.

## How it works

- **Candidates.** A candidate is a seller task: "sell a fraction of this pool's sellable depth to −5 % on its long-tail side". By default that's every watchlist pool at 1 % and 5 % of R_0. Sizes come from chain data only, with no CoinGecko.
- **Strategies** (`strategies.ts`, seller-execution family v1). Each strategy picks an exit rule from the registry: `all-at-once`, `split-3` or `wait-1`.

  | Strategy | Rule |
  |---|---|
  | `sell-now@1` | `all-at-once`, the control's own rule; its result against the control is a sanity check, about 0. |
  | `split-3@1` | three equal slices over three observations. |
  | `fee-wait@1` | waits one observation while the active-bin fee is at least 5 % above the base fee. |
  | `quorum-guard@1` | sells at once, but only while the Exit Quorum at this size is ≥ 2. |

- **`tick(t)`.** For every (strategy, candidate) it writes **exactly one** decision. Its inputs come from the latest observation with `available_at ≤ t`. It is `taken`, or `rejected` with the first failing gate in §7.3 order: `kill-switch`, `data-quality`, `duplicate`, `holdout-seal`, `budget`, `risk-limit`, `liquidity`, `exit-quorum`. Every failing gate is also listed.
- **Randomization** (§7.4). A seeded coin sends 10 % of taken decisions to a uniform draw over the exit rules. Every taken decision records the logging policy's probability of its logged rule: 0.9·[logged = policy] + 0.1/3.
- **`mark(t)`, the marker.** It handles every taken decision, plus a seeded 25 % of rejected decisions that had usable data ("would-have"). It waits until 3 research-valid observations of the pool are available after the decision observation, or until 4 h have passed. Then it runs `agent/sim`'s `branches()`: `taken`, `no-trade-control` (sell now), `cf-size` ½× and 2×, `cf-delay`, `cf-exit-rule` and `cf-worst-k` at k = 1 and Q − 1.
  - Ids are prefixed with the decision id, because two strategies can log the same action on the same observation.
  - The dependence group is the decision observation, shared by every decision made on it. That's conservative: those decisions share the state.
- **Deterministic.** No wall clock and no `Math.random`.

## Acceptance checks (`checks.ts`)

| Check | Phase 4 item |
|---|---|
| L1: one decision per (tick, strategy, candidate), and nothing else | "every tick writes exactly one decision per (strategy, candidate)" |
| L2: every rejected decision has one rejection naming a §7.3 gate; no taken decision has one | "every rejection names a gate" |
| L3: every taken decision has a propensity in (0, 1]; randomized ones below 1 | "propensities present on 100 % of randomized decisions", applied to every taken decision |
| L4: every branch set has exactly one no-trade-control branch, and it is the control | "100 % of decisions have a no-trade-control branch"; see the scope note below |
| L5: no lookahead in decision inputs or marker observations | (§5 invariant) |
| L6: every paper fill replays to the same hash | (Phase 3 replay, kept as a check) |

**Scope of L4.** A branch set exists for every taken decision and for every marked rejection. A rejection that isn't marked has no branches: nothing was traded, and simulating every rejection would cost 4× the fills for no new information. L4 checks every branch set that exists.

**Still open.** The audit chain over 14 days needs the store's ledger tables (below). Until then the ledger is in memory (`MemoryLedger`).

## Results (2026-12-05)

`runner.test.ts`: 9 tests on synthetic 30-minute series from the committed snapshots. They cover the checks, determinism, kill switch, data quality, duplicates, holdout seal, randomization, no lookahead, and planted violations (which the checks catch). Running time is about 40 s.

Replay on a copy of the Phase 1 soak store (25 pools, 4 strategies, 2 sizes, first 3 ticks 00:50–01:50Z):
- 600 decisions: 496 taken, 104 rejected by `liquidity`; 43 randomized.
- 173 branch sets with 2,172 paper fills. 346 are waiting for their 3 following observations.
- L1–L6 all pass; two runs give the same ledger hash.
- About 7 s per tick for 200 decisions plus marking.

```powershell
npx vitest run --config agent/vitest.config.ts agent/runner
```

```powershell
npx tsx agent/runner/replay.ts --copy-from "<soak checkout>\agent\data\undertow-soak.sqlite" --store "$env:TEMP\soak-copy.sqlite" --twice --out "$env:TEMP\replay.json"
```

`--copy-from` copies the live store with `VACUUM INTO` from a read-only connection. The runner only ever opens the copy.

## Store integration (migration 4, owned by agent/store)

The store needs these before the ledger can live there (see `undertow-phase4-ledger.md` in the shared notes):
- `ticks` and `decisions` tables (unique per tick, strategy and candidate);
- a gate column with a CHECK on `rejections`, linked to its decision;
- randomization columns;
- the §7.2 branch kind next to the store kind;
- append-only triggers and audit-batch digests for `opportunities`, `branches`, `ticks` and `decisions`;
- a `Store.addDecision` that writes a decision with its rejection or its branch set in one transaction.

A `StoreLedger` adapter then replaces `MemoryLedger`, and a live runner tick goes after each observer cycle.
