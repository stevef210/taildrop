# Undertow observation engine

The observer reads a small cohort of Meteora DLMM pools on a cadence. It stores each read and a point-in-time feature
snapshot in the experiment store (`agent/store/`, see `SCHEMA.md`). It reads only: no wallet, no signing, no
transaction. The data is for paper research and is not investment advice.

## Run it

```sh
npx tsx agent/observe/cli.ts --pools <a,b,c> --cycles 2 --cadence 120
npx tsx agent/observe/cli.ts --discover 3 --cycles 2 --cadence 120     # CoinGecko discovery, DLMM pools only
```

- Endpoints: `RPC_URL` and `COINGECKO_API_KEY` come from `.env`. Neither is printed or stored; runs record the RPC host and limiter profile only.
- Rate limits: the observer uses TailDrop's limiter (`src/data/rpc.ts`) at background priority, with the profile for the endpoint (public, Helius Free, or generic). The public endpoint's budget is per IP and shared with the collector, so keep runs short and small.
- `--no-anatomy` skips the expensive tier.
- `--no-keep` does not store snapshots. They are needed for What changed across runs.

### Read-only RPC

The Connection is wrapped by `rpc-guard.ts`. Only `getProgramAccounts`, `getMultipleAccounts`, `getAccountInfo` and
`getSlot` reach the network; any other method, in a single or batch request, is rejected before it is sent, and
websocket calls are blocked. `getSignaturesForAddress` and `getTransaction` are planned reads, allowed only when a
caller passes them explicitly. A test scans `agent/**/*.ts` for key pairs, secret keys, key pair files, signing and
sending transactions, and fails on any match.

### Kill switch

Any of these stops the loop before the next pool, and during sleeps:

- create `agent/data/KILL` (or the file given with `--kill-file`);
- set `UNDERTOW_KILL=1`;
- press Ctrl-C.

The run ends with status `killed`.

### Resource caps

When a cap is reached, the run ends with status `stopped` and the reason in `runs.summary_json`.

| Cap | Default | Hard ceiling |
|---|---|---|
| pools | 8 | 25 |
| cycles | 1 | 500 |
| cadence | 300 s | at least 60 s when cycles > 1 |
| wall time | 30 min | |
| RPC requests (retries included) | 400 | |
| CoinGecko calls | 60 | |
| heap | 1.5 GB | |
| feature time per pool | 20 s | |
| largest pool | `MAX_POOL_ACCOUNTS` (5,000 accounts, from `src/errors.ts`) | |

Options above a ceiling are refused, not clamped.

### Daily caps

Per UTC day, across every run and process using the same store (`budget_ledger`):

| Counter | Default | Flag |
|---|---|---|
| getProgramAccounts | 10,000 | `--day-gpa` |
| other RPC requests | 50,000 | `--day-rpc` |
| CoinGecko calls | 5,000 | `--day-cg` |

Before each cycle and each pool the observer checks the ledger, counting a pool read as its worst case (6
getProgramAccounts). A run that would pass a cap does not start the read; it ends `stopped` with the reason.
`npx tsx agent/store/cli.ts budget` shows today's counts. For scale: the public endpoint allows about 69k
getProgramAccounts per IP per day, and the TailDrop collector already uses about 18k of them.

### Long runs (the Phase 1 soak)

```sh
npx tsx agent/observe/cli.ts --discover-to agent/watchlists/<name>.json --n 25    # choose once, freeze, commit
powershell -NoProfile -ExecutionPolicy Bypass -File agent\observe\soak.ps1 -PoolsFile agent\watchlists\<name>.json -Until <iso>
```

- `--discover-to` writes pool addresses only, with the time, code commit and selection rule, and never overwrites a file. Every later run reads the same file (`--pools-file`), so later data cannot change the selection.
- `--align` starts cycles on multiples of the cadence (UTC: :00 and :30 for 30 min); `--offset <sec>` shifts the slots (900: :15 and :45, clear of the TailDrop collector, which reads at :00 and :30 from the same IP). A cycle that finds earlier slots unfilled (host asleep, process down) records them as one `schedule-gap` observation. A restarted run waits for the next slot instead of reading the same slot twice.
- `--until` ends the run at a fixed time, so restarts keep the same end.
- `--on-day-cap skip` records each read a per-day cap prevents as `pool-skipped` (key `budget`) and keeps running; the next UTC day reads again.
- Every stored delta is rebuilt from the store, through its chain back to the keyframe, and compared with the full snapshot byte for byte.
- `soak.ps1` restarts the observer if it exits before the end time, forces the public RPC endpoint, and logs to `agent/data/soak/`.
- The per-day ledger (`npx tsx agent/store/cli.ts budget <day>`) holds what the Phase 1 acceptance checks need:

  | Counter | Meaning |
  |---|---|
  | `scheduled-pool-slots`, `missed-pool-slots` | pool reads due by the schedule; pool reads lost to missed slots |
  | `pool-reads`, `pool-read-errors`, `pool-skipped-by-budget` | what happened to each due read |
  | `gpa`, `rpc-other`, `coingecko` | calls that reached the network |
  | `rpc-429`, `rpc-429-longest-streak` | HTTP 429 answers from the RPC endpoint; the day's longest run of consecutive 429s (retries included) |
  | `delta-checks-ok`, `delta-checks-failed` | delta reconstructions checked |

### Phase 1 acceptance

```sh
npx tsx agent/observe/acceptance.ts --db <store> --run-tests --md <report.md> --json <report.json>
npx tsx agent/observe/verify-audit-record.ts --db <store>          # full audit verification, recorded for the GUI
```

`acceptance.ts` judges the §13 Phase 1 criteria **per campaign**, never over the whole store. A campaign is the
observer runs that share a schedule (pools, cadence, offset, alignment); a run that restarts the same schedule (the
soak watchdog, a later `--until`) continues it and is listed as a restart with the cause the run before it recorded,
and a run with another schedule starts a new campaign with its own verdict. So the first soak run
(`…95b52c90`, :00/:30, a run of 4 consecutive 429s) fails on its own and cannot be averaged into the :15/:45 run.

| Criterion | How it is measured |
|---|---|
| 7 consecutive days | the due slots span ≥ 168 h; a running campaign whose `--until` leaves it short is flagged *at risk* |
| ≥ 95 % captured or skipped-by-budget | every due (pool, slot) from the campaign's first slot to the last fully elapsed one, on every UTC day; a dead process shows as missing slots even before a restart records the gap |
| no run of more than 3 consecutive 429s | per observer run (each process's longest streak, from its cycle audit batches and summary); the day ledger mixes runs and is shown as context only |
| delta reconstruction 100 % | the script rebuilds every stored delta of the campaign from the store through its chain to the keyframe and compares the sha256 with the stored content hash; the observer's own per-day counters are shown beside it |
| median delta size | from the campaign's snapshot summaries (and the full-snapshot median, for scale) |
| gPA within the cap every day | the per-day ledger against the run's `dailyCaps.gpa` |
| no-signing scan, proxy test, purge test | `--run-tests` runs `safety.test.ts` and `retention.test.ts` as they were at each run's own commit (`git archive` into a temporary folder under `agent/data`, deleted afterwards), so the evidence is about the code that ran; a run with uncommitted code stays pending. The store must also hold nothing CoinGecko-derived past 24 h + one cycle, and the campaign's runs must never have purged a payload later than that (a PC that slept past an expiry fails here); a test file that did not load at that commit fails its criteria |

Statuses are pass, fail, pending (a running campaign, not yet decided) or not checked. A run with no end recorded
is treated as alive only while it writes: with nothing written for two cadences + 15 min its campaign is **stalled**
(verdict STALLED unless something already failed), and its slots keep coming due, as missed ones, until `--until`;
followed by another campaign, it ends where that one started. Also reported: compression
(blob raw / stored bytes), gaps, restarts and causes, and the values `agent/corrections/` excludes for the campaign's
runs. The store is read through a `VACUUM INTO` copy, so the command is safe on the live soak store.

**The soak restart.** The first soak ran on store `undertow-soak.sqlite`, as run `observe-20261205T010407Z-ab2a6474`. It stopped when the PC rebooted at 2026-12-05 03:59Z, after its 03:45 cycle. Its watchdog was a plain process, so nothing restarted it, and that campaign has an 11-hour gap.

Restarting on the same store would have continued the same campaign, because the schedule is the same. So the soak restarted on 2026-12-05 14:56Z on a fresh store, `undertow-soak-r2.sqlite`:

- same pinned code (`ca40530`), pools and :15/:45 schedule;
- `--until 2026-12-12T16:00:00Z`: 7 days of slots plus margin.

The Windows task "Undertow soak" now runs `soak.ps1` at logon and every 30 minutes. It allows one instance at a time, has no time limit, and its triggers end 2026-12-12 16:30Z. A reboot therefore costs only the slots while the PC is down. A sleeping PC still observes nothing.

The final Phase 1 report, after the soak ends (2026-12-12 16:00Z), from this checkout:

```sh
npx tsx agent/observe/acceptance.ts --db "C:\exit quorum\.claude\worktrees\undertow-soak\agent\data\undertow-soak-r2.sqlite" --run-tests --md agent/data/acceptance/phase1-final.md --json agent/data/acceptance/phase1-final.json
```

`verify-audit-record.ts` runs the full `verifyAudit` (every link hash and batch digest) on a `VACUUM INTO` copy and
writes `agent/data/verify-audit/<store file name>.json` in this checkout. The GUI shows "content verified at <time>, by
verify-audit" only from such a record, and only when the link it names is in the store with the same hash; links after
it are labelled linkage-checked only. Without a record the GUI says "linkage checked (N links)" and "content not
verified".

## One cycle

0. **Purge**: CoinGecko payloads and CoinGecko-derived values past 24 h are deleted (see `agent/store/SCHEMA.md`).
1. **CoinGecko**: one batched `poolsMulti` read for the cohort, stored as `cg-pool` observations whose payload is kept 24 h. Its time is when the response arrived.
2. **Each pool**:
   - `loadPoolSnapshot` reads the chain. The read is stored as a `pool-snapshot` observation with its slot, its quality tier, and either a keyframe (the full snapshot, at least every 6 h per pool) or a delta on the previous stored read.
   - Every registered feature is computed and stored, cheapest cost tier first, so the per-pool time budget (20 s) cuts the expensive tail (`anat.*`, capital, envelopes), never the state features. Values that read CoinGecko carry a 24 h expiry.
   - Features see the read as it is stored (the decoded keyframe/delta form, canonical key order), not the live SDK object. A value therefore recomputes bit for bit from the store, and a fresh read compares with a stored previous read like with like. (Before Phase 2 the first cycle after a restart compared a live read with a stored one, and `chg.attribution` counted owners with unchanged limit orders as changed, because `src/attribution.ts` compares limit-order bins as JSON. Replay finds those values.)
   - The value's `input_obs_json` lists every observation it read: the snapshot, the previous read used by `chg.*` / `lp.*`, and the `cg-pool` row.
   - A failed read is stored as `pool-read-error` with tier `capture-error`, and the cycle goes on.
3. **Cohort features** are computed once the whole cycle is read. Their inputs time is the cycle's latest read.
4. **Audit**: one hash-chain link with a digest of every row the cycle wrote.

### Quality tier

Each read gets a tier from `quality.ts`, using the collector's flag names and the gates G1–G7 of
`docs/RESEARCH-GATES.md`:

| Tier | When |
|---|---|
| `capture-error` | the read failed, or there is no sale-side depth curve (G1) |
| `rejected` | unknown code commit (G3), `share-mismatch` (G5), or a depth curve that is not finite, negative or increasing in k (G6) |
| `sensitivity-only` | `attribution-below-99pct`, `traversal-violation`, `slot-spread-over-150`, `transfer-fee-cap-binds`, or uncommitted code (G7) |
| `research-valid` | all gates pass |

The tier never depends on CoinGecko data, so it survives the purge. `transfer-fee-cap-binds` is checked at the largest
sale the depth curves consider, in sold units.

What changed compares a pool with its previous read: from this run, or the latest stored snapshot up to 24 h old, committed baselines included.

## Features: the no-lookahead contract

A feature is an entry in a `FEATURES` array in any module under `features/`. `registry.ts` finds it, and `registerAll`
records it in `feature_registry`. Nothing else is wired by hand.

```ts
define({
  name: "eq.quorum", version: 1, unit: "wallets", cost: "medium", latencyMs: 5_000,
  inputs: ["snapshot", "coingecko"],                  // the only inputs compute() can read
  params: [{ eps: 0.05, usd: 2000 }, …],
  definition: "Exit Quorum Q for a sale of `usd` dollars …",
  compute: (ctx, p) => …,                             // number | null | structure | undefined (not computable)
})
```

The engine (`engine.ts`) enforces:

- `compute` sees only the declared inputs. Reading another throws, and the value is recorded as an error, not stored.
- Memoized derivations remember which inputs they read. A feature cannot get an undeclared input through a memo that another feature filled.
- `inputs_at` is the latest knowable time among the declared inputs that are present. It is computed, never written by hand:

  | Input | Knowable time |
  |---|---|
  | `snapshot` | `fetchedAt` |
  | `prev-snapshot` | its `fetchedAt` |
  | `coingecko` | response time |
  | `cohort` | the cycle's latest `fetchedAt` |

- `available_at`:
  - live: when the computation finished;
  - backfill: `inputs_at` + `latencyMs`.
- The fee reference time for every model is the read time, not the wall clock. A backfill therefore computes what the live run would have.

Changing a feature's definition, inputs, params, latency or compute body without bumping `version` is refused at
registration.

### Contracts (Phase 2)

Every feature version has a contract (`contract.ts`), stored in `feature_contracts` when it is registered:

| Field | Meaning |
|---|---|
| `sourceClass` | `chain` (this pool's read only), `chain-derived` (also the previous read or the cohort), `coingecko`, `mixed` (chain + CoinGecko). Inferred from `inputs`; a declared one that disagrees is refused. |
| `range` | invariants checked when the value is written: `min`, `max`, `integer`, `nonIncreasing` (vectors), `nullable`, `allowInfinite`. A violation is stored with the value in `quality_flags`. |
| `nullPolicy` | when null is written and what it means; `undefined` from compute means "not computable", and no row is written. |
| `maxStalenessSec` | an input older than this, measured against the chain read, counts as absent (default 3600 s for CoinGecko inputs). |
| `availability` | the `t_avail` rule above. |
| `tierRequired` | the least observation tier for the value to count as research-valid (`research-valid` for anything reading the chain, `any` for CoinGecko-only). |
| `expires` | for values that read CoinGecko: purged 24 h after the fetch. |
| `codeHash` | sha256 of the compute source, whitespace-normalized. |

A changed contract for the same version is refused. Changes go into a new version or a new name. While the Phase 1
soak runs, existing features keep their names and versions; Phase 2 adds new names (`*_rel`, `*_quote`, `pool.depth_h`, …).

## Features

| Family | Inputs | Features |
|---|---|---|
| `pool.*`, `quality.*` (src/model/build.ts) | snapshot | active bin, spot, active fee, positions, limit orders, sale-side quote, controllers, HHI, top-1/top-3 share, attributed fraction, locked quote, program-owned share, −2 % depth; share mismatches, slot spread, traversal violations |
| `eq.*` (src/engine/quorum.ts) | snapshot | worst-case depth curve R_0..R_10, R_0, R_1, floor, at eps 0.02 / 0.05 / 0.10 |
| `eq.*` (USD) | snapshot, coingecko | sold-token USD price; Exit Quorum and its margin for $500 / $2k / $10k; R_0 and R_1 in USD |
| `cg.*` (src/data/coingecko.ts) | coingecko | reserve, 24 h volume, price change, transactions, base / quote USD, sell share, locked-liquidity % |
| `chg.*` (src/attribution.ts) | snapshot, prev-snapshot (+ coingecko for the $2k variant) | change in R_0..R_5 since the previous read and its exact Shapley split into market, fee and LP parts; Q before / after; ΔQ |
| `anat.*` (src/anatomy.ts) | snapshot, coingecko | only when 1 ≤ Q ≤ 4 and ≤ 300 controllers, 200k census nodes (work budgets only, no wall-clock deadline, so a value does not depend on how fast or busy the host is): fraction of Q-coalitions that fail (a fraction of modeled coalitions, not a probability), wallets in every failing coalition, census summary (`anat.summary@2`: no wall-clock fields; v1 held `ms` and never replayed) |
| `lp.*` (from positions; `src/wallet-links.ts` is not on main) | snapshot, prev-snapshot | owners, most positions per owner, multi-position owners, delegated positions, new / exited owners, position churn |
| `cohort.*` | snapshot, cohort | owners of this pool who also hold positions in another cohort pool |
| `pool.*` (Phase 2, `features/chain.ts`) | snapshot | bin step; base fee and variable fee (the program's rule via `getBaseFee`; variable = active fee − base, volatility decayed to the read time); `volatilityAccumulator` as stored; reserves X / Y in the bins (LP + limit orders); D(H) for H = 5, 20: sale-side quote within H bins of the active bin |
| `eq.*` chain-only (Phase 2) | snapshot | largest-LP gap (R after removing the largest LP by value ÷ R_1 − 1) and greedy gap; Q for a sale of f·R_0, f = 0.25 / 0.5 / 0.9 (`eq.quorum_rel`) and its margin; least capital a coalition must withdraw to stop a 0.5·R_0 sale (`src/engine/capital.ts`, exact or null); V_k(q) at q = 0.5·R_0, k = 0..10 (`src/engine/envelope.ts`); R_0 and R_1 at spot in quote tokens; Q for $500 / $2k / $10k in USDC- or USDT-quoted pools at $1 a coin |
| `chg.*`, `anat.*` chain-only (Phase 2) | snapshot (+ prev-snapshot) | ΔQ and ΔR_0 / R_0 for a sale of 0.25·R_0 of the earlier read; failing fraction and common wallets for a sale of 0.5·R_0 |

Chain-only features size sales from the pool's own depth, so they need no USD price. USD sizes for SOL-quoted pools
need a SOL/USD price read on chain in the same cycle; that is not done yet (CoinGecko-sized versions are `mixed`).

Not yet: fee accumulators per bin (BinArray accounts are read live but not stored, so they could not be replayed) and
position `lastUpdatedAt` (`RawPosition` does not carry it, and positions are stored decoded, not as raw bytes). Both
need the snapshot format to keep more of the account data first.

Wallet addresses are public. The features count behaviour and do not identify anyone.

## Backfill

`npx tsx agent/store/cli.ts backfill` ingests the committed `baselines/`, `examples/` and `reports/` with provenance. It
also computes every snapshot-only feature for each baseline, in backfill mode. Report rows are stored as pointers into
the committed report, not copies. If a baseline's metadata carries CoinGecko figures
(`meta.reported`; none of the committed ones do today), values derived from them are older than 24 h, so they are
computed, found expired and not stored.

The collector's history (`data/collector/*.jsonl`) is read only when its directory is passed with `--collector <dir>`.
Ask the user first. It is read-only, and derived copies stay in the uncommitted store.

## Replay, leakage and determinism

`replay.ts` recomputes stored values from the observations each one names, and compares them bit for bit with what
is stored. Roles are read back from observation kinds (the value's `observation_id` is the snapshot, another read of
the pool is the previous read, `cg-pool` is CoinGecko, every read in a cohort value's list is the cohort). An input
knowable after the value is reported as a leak. A value that read CoinGecko data that has since been purged is
counted as `retention`, never as a match.

```sh
npx tsx agent/observe/replay-cli.ts replay  --db <store>          # every value recomputed; mismatches and leaks
npx tsx agent/observe/replay-cli.ts leakage --db <store> [--every-hours 12] [--max-cutoffs 6]
npx tsx agent/observe/replay-cli.ts hash    --db <store>          # value hash: compare two runs
npx tsx agent/observe/replay-cli.ts exclusions --db <store> --out <file.json> [--legacy-lineage]
```

`leakage` deletes, in a copy, every observation and value knowable after each cutoff, recomputes what is left and
checks it equals the full store as of the cutoff. The CLI never writes the store it is given: it opens it read-only and
works on `VACUUM INTO` copies, so it is safe on a store a running observer is writing. `--legacy-lineage` is for stores
written before Phase 2 (only the snapshot in `input_obs_json`): the previous read is inferred by the loop's own rule.

### Exclusions (values analysis must skip)

The store is append-only, so a stored value found wrong is not changed or deleted. It is listed instead:

```sh
npx tsx agent/observe/replay-cli.ts exclusions --legacy-lineage --db <store> --out agent/corrections/<name>.json
```

The file lists every value that does not recompute bit for bit (`exclusions`), the same feature at the same read
pair with other parameters (`siblings`, e.g. the CoinGecko-sized variant, which cannot be replayed once its input is
purged), the observer runs and restarts, and any leaks. Analysis of a store must drop the listed `featureId`s.

`agent/corrections/phase1-soak-exclusions.json` is the list for the Phase 1 soak store so far (regenerate it when the
soak ends). The soak runs the Phase 1 code, which computed features on the live read. All listed values are
`chg.attribution`, and only their owner classification differs (`ownersChanged`, `ownerChangeKinds`); the depth change,
its Shapley split and the quorums replay identically. Two causes (the audit of 12-05 recomputed every stored value of
both soak stores; `agent/corrections/soak-feature-audit-2026-12-05.json` lists the rest of them):
- after each observer restart (the watchdog restarts it after any exit), the first cycle compares a live read with a
  stored one, and the soak's `src/attribution.ts` compared limit-order bins as JSON, which depends on key order
  (canonical since da3c8ab, and features now see the stored form);
- within a run, an owner left with no sale-side capacity is `reduced` in the soak's code and `left-sale-side` in HEAD's:
  the kind was added to `src/attribution.ts` in 272b133, after the soak's commit. That is a change of definition, not of
  the read: HEAD writes `chg.attribution@2`, and `@1` owner counts are read per `code_commit`, never pooled with `@2`.
A feature version's definition hash covers its compute closure only, not the helpers and engine code it calls. The
value pins (`agent/checks/golden/feature-values.json`, checked in `contracts.test.ts`) fail when an engine edit changes
any feature's values on the committed snapshots: bump that feature's version.

The golden test (`golden.test.ts`) compares stored values with `agent/checks/golden/features-golden.json`, a copy of
the file `agent/checks/golden-features.ts` writes on `claude/undertow-architecture-1e033d` (2a83669). That script checks
the engine against an independent solver, brute force and the 4 example certificates. Stored values keep 8
significant digits, so the match is to 5e-8 relative.

## Tests

```sh
npx vitest run --config agent/vitest.config.ts
```

The tests run offline on the committed baselines with fake sources. They cover:

- input fencing and memo fencing;
- times;
- Shapley efficiency of the change split;
- the kill switch (before the run and mid-cycle);
- caps and ceilings;
- failed reads;
- idempotent backfill;
- report and collector timing;
- the RPC guard (allowlisted reads pass; everything else is rejected before the network) and the static signing-code scan;
- quality tiers;
- the daily cap across runs and UTC days;
- CoinGecko retention: nothing CoinGecko-derived older than 24 h survives a purge, and `--all-coingecko` removes all of it;
- the audit chain verifies, and detects edited or deleted data rows and audit links;
- keyframe + delta storage rebuilds every snapshot byte for byte, with a matching sha256;
- one test per feature: a complete contract, and values on every committed snapshot with no error and no broken invariant;
- contract rules: a changed contract needs a new version, stale CoinGecko inputs count as absent, flags are stored;
- golden match of the stored chain values at 5e-8, and the certified quorums of the 4 examples;
- replay on a 3-day fake run with a restart halfway: every value recomputes bit for bit, no leaks; deleting everything after each 12 h cutoff leaves values that recompute identically; two runs give the same value hash; a planted leak is reported.
