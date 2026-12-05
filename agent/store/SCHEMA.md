# Undertow experiment store

Undertow is TailDrop's paper-trading research agent. This store holds everything it observes, computes and decides,
in one SQLite file (`agent/data/undertow.sqlite`, or `UNDERTOW_DB`). It is never committed. Paper trading and research
only: no table holds keys, signatures or transactions, and the promotion ladder has no live stage.

## Why `node:sqlite` and not DuckDB

`node:sqlite` is built into Node (this repo requires Node 24; it ships SQLite 3.53), so the store needs **no new
dependency**. It supports transactions, triggers, expression indexes, CHECK constraints and JSON functions, which is all
the guarantees below need. The workload is many small, keyed, idempotent writes from one process: that is what SQLite is
good at.

DuckDB would be worth a dependency only for heavy columnar scans, such as a backtest over millions of feature rows. If
that day comes, DuckDB can read this file directly (`ATTACH 'undertow.sqlite' (TYPE sqlite)`) without changing the
writer.

## Guarantees

| Guarantee | How |
|---|---|
| Provenance on every data row | Columns `source`, `source_ref`, `read_at`, `slot`, `code_commit`, `run_id`, `ingested_at`. `Store.insert` fills `code_commit` (git HEAD, plus `-dirty` when `agent/` or `src/` has local changes) and `ingested_at`. It refuses a row without `source`. |
| Versioned schema | `schema_migrations` records each migration with a sha256 of its SQL. Opening a store whose applied migration was later edited fails. To change the schema, add a migration. |
| Idempotent ingest | Unique identities: observations `(kind, pool, slot, observed_at, key)` and features `(name, version, params_key, pool, inputs_at)`. Writes use `ON CONFLICT DO NOTHING`, which covers uniqueness only, so other constraint failures still throw. Storing the same identity with different content throws. It never overwrites silently. |
| Auditable | `observations`, `features`, `feature_registry`, `rejections`, `evaluations`, `promotions`, `audit_log`, `blobs`, `purges` and `purged_payloads` are append-only: triggers abort any UPDATE or DELETE, and `INSERT OR REPLACE` too (the store opens every connection with `PRAGMA recursive_triggers = ON`, without which SQLite skips delete triggers on the rows a REPLACE removes). A raw connection without that pragma, or one that drops the triggers, is caught after the fact by `verify-audit`. The one exception is a feature value with an `expires_at` (CoinGecko-derived), which the purge may delete. The mutable tables (`runs`, `hypotheses`, `strategies`, `experiments`, `paper_trades`) change only through `Store.update`, which writes the before and after rows to `audit_log` in the same transaction. |
| Tamper-evident | `audit_log` is a hash chain (below). Each write batch adds one link whose digest covers every append-only row the batch wrote. `verify-audit` recomputes the chain and every digest. A link without a hash after the first hashed one is a problem (only rows from before migration 2 may lack one), so the head cannot be hidden by blanking it. The chain has no outside anchor: truncating its tail is visible only against an earlier record, such as the head that `agent/observe/verify-audit-record.ts` saves. |
| CoinGecko retention | CoinGecko payloads and every value computed from them are deleted 24 h after the fetch (CoinGecko API Terms 6.1.1, 6.2). `purge --all-coingecko` deletes all of them at once, for the end of API access (6.1.4). See below. |
| Daily budget | `budget_ledger` counts getProgramAccounts, other RPC requests and CoinGecko calls per UTC day, across runs and processes. The observer refuses to start or continue past a day's cap. |
| No lookahead | Every observation has `observed_at`, when the state existed, and `available_at`, when the agent could have known it. Every feature value has `inputs_at` and `available_at`. CHECK constraints enforce `available_at ≥ observed_at / inputs_at`. `Store.featuresAsOf(pool, t)` filters on `available_at ≤ t`. |
| Dependent branches | Every branch has a `dependence_group`, which is the opportunity id by default. The `branch_groups` view counts groups. `Store.addEvaluation` takes `n_groups` and `n_branches` from the store, not from the caller. A CHECK enforces `n_groups ≤ n_branches`. |

## Tables

### Bookkeeping

- **`schema_migrations`**: `version`, `name`, `checksum`, `applied_at`, `code_commit`.
- **`runs`**: one row per observer, backfill or other run.
  - Columns: `id`, `kind`, `started_at`, `ended_at`, `status` (running | ok | stopped | killed | failed), `code_commit`, `config_json`, `summary_json`.
  - The summary says why a run stopped, for example `RPC request cap 120` or `kill switch`.
- **`blobs`**: content-addressed gzip JSON (`sha256`, `encoding`, `bytes`, `size`). Large payloads, such as full pool snapshots, are stored once.
- **`audit_log`**: a hash chain of links.
  - Columns: `tbl`, `row_key`, `action`, `before_json`, `after_json`, `reason`, `run_id`, `code_commit`, `digest_json`, `prev_hash`, `hash`.
  - Actions: `insert` and `update` of a mutable row (before and after rows), `batch` (one per write batch), `purge`.
  - `hash = sha256(prev_hash + "\n" + canonical JSON of the link's fields)`. The first link's `prev_hash` is the text `undertow-audit-genesis`. Rows written before migration 2 have no hash and are reported as legacy.
  - A `batch` link's `digest_json` lists, for each append-only data table, the rowid ranges written since the last batch and a sha256 over those rows (null columns left out, so later nullable columns do not change old digests). Feature values with an expiry are counted, not hashed, since the purge deletes them.
  - The observer closes a batch at run start and after every cycle; backfill after every section; `endRun` before its update.
- **`budget_ledger`** `(day, counter)`: `n`, `updated_at`. Counters: `gpa`, `rpc-other`, `coingecko`. Days are UTC.
- **`purges`**: one row per purge: `at`, `scope` (`expired` | `all-coingecko`), `cutoff`, `payloads_deleted`, `features_deleted`, `run_id`, `code_commit`.
- **`purged_payloads`**: the tombstone of each deleted CoinGecko payload: `observation_id`, `purge_id`, `purged_at`.
- **`ephemeral_payloads`**: CoinGecko payloads, kept apart so they can be deleted: `observation_id`, `retention`, `payload_json`, `fetched_at`, `expires_at`.

### Observations and features

- **`observations`**: one row per thing read.
  - Kinds:
    - `pool-snapshot` (chain read)
    - `pool-read-error`
    - `cg-pool` (CoinGecko pool record)
    - `cg-discovery`
    - `collector-row`
    - `report` / `report-row`
    - `example:<file>`
  - The payload is stored one of four ways:
    - inline (`payload_json`, up to 16 KB) or as a blob (`blob_sha256`);
    - as a reference to a committed file (`payload_ref`, repo-relative, optionally with a `#/json/pointer` into it; baselines and report rows are referenced, not copied);
    - in `ephemeral_payloads` when `retention = 'coingecko'` (deleted at `expires_at`; the observation row, its hash and a tombstone stay);
    - as a delta on an earlier snapshot when `payload_codec = 'snapshot-delta/1'` (below).
  - `content_hash` is the sha256 of the canonical **full** payload, also for deltas. `Store.observationPayload` checks a rebuilt snapshot against it.
  - `quality_tier`: for `pool-snapshot` and `pool-read-error`, one of `research-valid`, `sensitivity-only`, `rejected`, `capture-error` (G1–G7 of `docs/RESEARCH-GATES.md`, adapted; the flags and reasons are in `summary_json.quality`). The view `snapshot_quality` lists them.
  - `summary_json` holds a few scalar fields for quick queries. It never holds CoinGecko figures.
- **`feature_registry`**: one row per `(name, version)`.
  - Columns: `definition` (in words), `unit`, `inputs_json`, `params_json` (the parameter grid), `availability` (the rule, in words), `latency_ms`, `definition_hash`, `module`.
  - Registering the same name and version with a different hash is refused, so a feature cannot change meaning without a version bump.
  - The hash covers the definition, unit, inputs, params, latency and the compute function's source text. Helper functions shared between features are not hashed; `code_commit` on every value row pins them.
- **`features`**: one value per feature, parameter set, pool and input time.
  - Value: `value_num` (a number), or `value_json` (a vector, a structure, or a non-finite number). Both null means a real "none", for example no finite quorum.
  - Times: `inputs_at`, `available_at`, `computed_at`.
  - Links: `observation_id` and `input_obs_json` point to the observations the value was computed from.
  - `expires_at`: set when the computation read CoinGecko data, directly or through a shared derivation (the engine tracks which inputs each value actually read). The value is deleted at that time. Values whose data is already past retention are not stored at all.
  - `quality_flags` (migration 3): the contract invariants the value breaks, as a JSON array (`below-min: …`, `above-max: …`, `not-integer`, `not-finite`, `increases-at[k]`, `null-not-allowed`). The value is stored as computed, never corrected. Null when it breaks none.
- **`feature_contracts`** (migration 3): one contract per `(name, version)`, append-only.
  - `contract_json` holds sourceClass (`chain`, `chain-derived`, `coingecko`, `mixed`, inferred from the inputs), unit, range and invariants, null policy, `maxStalenessSec`, the availability rule, `tierRequired`, the CoinGecko expiry rule, and `codeHash` (sha256 of the compute source). `contract_hash` is its sha256.
  - Registering a version whose contract differs from the stored one is refused, like a changed definition. Versions registered before migration 3 get their contract the first time they are registered after it.
- **`feature_tiers`** (view): each value with its observation's quality tier, the contract's `tierRequired` and sourceClass, and `research_valid`: 0 when the value has quality flags, 1 when the tier meets `tierRequired` (or it is `any`), null when either is unknown.

### Research

- **`hypotheses`** `(id, version)`: `statement`, `rationale`, `falsification` (fixed before any test), `status`, `author`, `parent_id`.
- **`strategies`** `(id, version)`: `hypothesis_id/version`, `description`, `spec_json` (rules, with features by `name@version`), `spec_hash`, `status`.
- **`experiments`**: `hypothesis_*`, `strategy_*`, `design_json` (the pre-registration: metric, unit of analysis, sample size, stopping rule), `design_hash`, `status`, `registered_at`, `started_at`, `ended_at`.
- **`opportunities`**: one decision point.
  - Columns: `experiment_id`, `pool`, `decided_at`, `features_json` (the feature ids and values the decision saw).
  - Every feature it uses must have `available_at ≤ decided_at`.
- **`branches`**: the counterfactual arms of one opportunity.
  - Columns: `kind` (immediate | delayed | no-trade | exit-variant), `is_control`, `params_json` (delay, exit rule, size), `dependence_group`.
  - A `no-trade` branch must be a control (CHECK).
  - `Store.addOpportunity` writes an opportunity and all its branches in one transaction.
- **`paper_trades`**: simulated trades, one per branch that trades.
  - Columns: `side`, `size_sold`, `size_usd`, `decided_at`, `entry_at/price`, `exit_at/price`, `fees_quote`, `pnl_quote`, `pnl_usd`, `status`, `sim_version`, `sim_json`.
  - The execution simulator (`agent/sim/`, another session) fills the prices. A paper result is not evidence of real profitability.
- **`rejections`**: opportunities seen but not taken.
  - Columns: `pool`, `seen_at`, `reason_code` (for example below-threshold, stale-input, data-quality, risk-cap, kill-switch), `reason_detail`, `features_json`.

### Experiment ledger (migration 4)

The runner (`agent/runner/`, spec §7) writes, at each tick, one decision per (strategy, candidate). Later the marker
writes one outcome per decision. Paper only. Every table below is append-only (triggers) and in the audit digest;
`paper_trades` stays mutable through `Store.update`, with each change audited.

- **`ticks`**: `id`, `tick_at`, `candidates_json` and `strategies_json` (ordered; strategies as `id@version`), `kill_switch`; `run_id` required.
- **`decisions`**: `tick_id`, `experiment_id` (a registered experiment), `strategy`, `candidate_key`, `pool`, `decided_at`, `observation_id` (where the inputs came from), `action` (taken | rejected), `policy_rule`, `logged_rule`, `randomized`, `propensity`, `seed`, `inputs_json`, `input_hash`.
  - UNIQUE `(tick_id, strategy, candidate_key)`: a candidate is decided once per tick and strategy.
  - CHECKs: a taken decision has a propensity in (0, 1] and a logged rule; a randomized one has a propensity below 1; any propensity is in (0, 1].
- **`rejections`** gain `decision_id` (unique when set), `gate` (one of the 8 §7.3 gates, CHECK), `failing_json` (every failing gate, in check order) and `marked` (sampled for a would-have branch set). `reason_code` repeats the gate. Rows from before migration 4 keep these null.
- **`opportunities`** gain `decision_id` (unique when set) and `would_have` (1 for a sampled rejection).
- **`branches`** gain `branch_kind` (taken | no-trade-control | cf-size | cf-delay | cf-exit-rule | cf-worst-k, CHECK) and `variant`. A `no-trade-control` branch must have `is_control = 1` (trigger). Migration 5 closes `branch_kind` to new rows and renames the control (below).
- **`decision_outcomes`**: one per decision (primary key). `status` is `filled` (with `opportunity_id`) or `unavailable` (without); also `would_have`, `marked_at`, `reason`, `following_obs_json`, `quorum_json`.
- Acceptance views, each empty when the ledger is sound: `ledger_tick_gaps` (ticks without |strategies| × |candidates| decisions), `ledger_control_gaps` (ledger branch sets without exactly one control; `sell-now-control` since migration 5), `ledger_rejection_gaps` (rejected decisions without a gated rejection), `ledger_propensity_gaps` (taken decisions without a propensity). `Store.ledgerChecks()` counts them, plus two checks that are queries, not views (a view would need a migration): `foreignDecisions` (decisions outside their tick's strategies × candidates, which a count in `ledger_tick_gaps` cannot see) and `extraControls` (a second control of another arm in a ledger branch set, which `ledger_control_gaps` does not count).
- Store API, each call one transaction:
  - `registerExperiment` (idempotent; a different design under the same id is refused);
  - `addTick`;
  - `addDecision(d, { rejection?, outcome? })`: a rejection goes with a rejected decision and only then, and its gate must equal `failing[0]`; the (strategy, candidate) must be one of its tick's pairs;
  - `addOutcome`: "filled" needs an opportunity on the decision's pool, branches with exactly one `sell-now-control` branch which is the only control, and paper trades on those branches; "unavailable" carries nothing. Refused: a second outcome, an outcome for an unsampled rejection, and `would_have` that does not match the decision;
  - the runner's queries `lastDecision`, `takenOnDay`, `pendingOutcomes`.
- Migration 4 adopts the earlier `opportunities` and `branches` rows into the audit chain with one batch (`migration-4-adopt`).
- The runner writes each tick (the tick row and all its decisions) and each mark (all its outcomes) in one transaction together with the `Store.auditBatch` link that covers them (`StoreLedger.commit`). A runner that dies mid-tick leaves no partial tick, and `verify-audit` reports nothing uncovered.
- Branch sets written by the runner have `dependence_group = 'day:YYYY-MM-DD'`, the UTC day of the decision: the independence unit of docs/agent/ESTIMANDS.md §2. Replays before experiment `exp-seller-execution-3` wrote `obs:<decision observation>`, which is not an independent unit (consecutive observations share outcome windows).

### Sell-now control (migration 5)

The seller-execution control sells the whole size on the decision observation. It is a sale, not a no-trade arm, so its §7.2 kind is `sell-now-control` from migration 5 on (audit P1).
- SQLite cannot widen the CHECK on `branches.branch_kind`, and the store neither rebuilds append-only tables nor rewrites their rows. So **`branches`** gain **`arm`** (taken | sell-now-control | cf-size | cf-delay | cf-exit-rule | cf-worst-k, CHECK), and new rows carry the §7.2 kind there.
- `branch_kind` is closed to new rows (trigger). Rows written under migration 4 keep it as written, `no-trade-control` included.
- A `sell-now-control` branch must have `is_control = 1` (trigger). Its coarse `kind` is `immediate`, and its `params_json.baseline` states what it is.
- **`ledger_branches`** (view): every ledger branch with `arm` under its current name (`no-trade-control` read as `sell-now-control`), plus `stored_branch_kind`.
- `ledger_control_gaps` is rebuilt on `ledger_branches`, so it counts old and new branch sets alike.
- Adding a nullable column leaves old rows' audit digests unchanged.

### Hypothesis registry and anomalies (migration 6)

Phase 5 (spec §4.3, §13). All four tables are append-only (triggers) and digested by the audit chain. The code that writes them is `agent/hypotheses/` (its README).
- **`anomalies`**: one detector hit per (detector, pool, read). `detector` (name@version), `detector_hash` (constants, reads and rule source), `pool`, `observation_id`, `as_of` (detection time), `inputs_at` (latest `available_at` of the values used; CHECK `inputs_at ≤ as_of`), `score`, `tier` (only `unusual` for now; `significant` is allowed by the CHECK for later), `direction`, `summary`, `inputs_json` (every feature value read: id, name, version, params, value, times), `details_json`.
- **`hypothesis_drafts`**: every draft, passed or failed. `family`, `origin` (detector | template | research-note | llm | human), `template`, `anomalies_json` (cited anomaly ids), `statement`, `draft_json` (the whole draft), `draft_hash` (unique), `content_hash` (the testable content only: family, rule, features, estimand, outcome, falsifier, decision time), `proposed_at`, `checker` (version), `verdict` (pass | fail; CHECK pass ⇔ `errors_json = '[]'`), `errors_json`, `llm_json` (model and tokens; required when origin is `llm`).
- **`hypothesis_registry`**: one row per registered draft. `id` (`H-F1-001` …), `draft_id` (unique), `family`, `trial_no` (unique per family), `content_hash`, `prereg_json` (the pre-registration document), `prereg_hash` (sha256 of it, 64 hex), `registered_at`, `outcome_from` (first outcome window), `holdout_from`. Trigger `hypothesis_registry_rules` refuses a draft that failed the checker or is no longer `proposed`, a family or content that differs from the draft, a `trial_no` other than the family's count + 1, and a row whose `ingested_at` is not before `outcome_from` (the prereg must exist before the first outcome window, by the store's own clock).
- **`hypothesis_events`**: the lifecycle, one event per transition. The status is the latest event, never a column. Allowed: (none) → proposed → rejected | registered; registered → testing → rejected | supported; supported → retired (`HYPOTHESIS_TRANSITIONS`). Triggers check that `from_status` is the current status, that statuses after registration name the registered hypothesis, that a failed draft is never registered, and that `testing` does not start before `outcome_from`.
- Views: **`hypothesis_status`** (each draft with its latest status), **`hypothesis_prereg_gaps`** (empty when sound: a prereg hash missing or not sha256 hex, a registration written at or after `outcome_from`, testing begun before `outcome_from`, an outcome status without a registration), **`family_trials`** (trials per family and by status, the count the §8.2 DSR reads).

- **`model_versions`**: `name`, `version`, `kind`, `params_json`, `features_json`, `train_start`, `train_end` (the `available_at` upper bound of the training data), `artifact_sha256`, `parent_id`.
- **`evaluations`**: `metric`, `value`, `ci_low`, `ci_high`, `method`, `n_groups`, `n_branches`, `window_start`, `window_end`.
  - Intervals must resample dependence groups, not branches.
- **`promotions`**: `model_version_id`, `from_stage`, `to_stage`, `decided_by`, `reason`, `evidence_json` (evaluation ids).
  - Stages: research → shadow → paper → retired. There is **no live stage** (CHECK).

## Times, precisely

| Source | `observed_at` | `available_at` |
|---|---|---|
| Live pool snapshot | `fetchedAt`, set after every account was read | same |
| CoinGecko record | when the response arrived (a cache hit keeps its first fetch time, via `CoinGecko.observe`) | same |
| Live feature value | n/a (`inputs_at` = latest declared input present) | when the computation finished |
| Backfilled feature value | n/a | `inputs_at` + the feature's declared `latency_ms` |
| Baseline file | its `fetchedAt` | same, as a live read |
| Example file | the example's read time | the file's own `generatedAt`; without one, the later of `recordedAt` and the commit that last changed the file (some files were rewritten after recording) |
| Report | its data stamp (`stamp`, `cycle`, `latestCycle`) when it has one | its generation time (`generatedAt`, `at`, or a stamp in the file name); without one, the commit that last changed the file |
| Report row | the row's own time (`captureCompletedAt`, `fetchedAt`, `ts`, `at`) when present | the report's `available_at` |
| Collector row | `ts` (capture start) | `captureCompletedAt` (older rows: `ts + ms`) |

When a time is uncertain, the later one is used. A backtest may see something late, but never early.

## CoinGecko retention

CoinGecko's API Terms allow cached data to be kept for 24 hours (6.1.1), forbid storing or deriving data beyond what
they permit (6.2), and require deletion when API access ends (6.1.4). The store keeps the record of what was read
without keeping the data:

| What | Kept | Deleted |
|---|---|---|
| `cg-pool`, `cg-discovery` observations | the row: identity, times, `content_hash`, provenance | the payload, 24 h after the fetch |
| feature values that read CoinGecko (`cg.*`, every USD figure, `eq.quorum`, the USD sale sizes) | nothing past 24 h | the value row |
| collector rows (backfill, only with the user's permission) | the row and the chain-only `col.*` values | the payload and `col.quorum`, `col.sold_usd`, `col.reserve_usd`, 24 h after `cgFetchedAt` |
| quality tiers | always (they never depend on CoinGecko) | never |

The observer purges at the start of every cycle. `npx tsx agent/store/cli.ts purge` does the same by hand;
`purge --all-coingecko` deletes everything CoinGecko-derived now. Each purge writes a `purges` row, a tombstone per
payload and an audit link.

## Snapshot storage: keyframe + delta

A full pool snapshot is several hundred KB. The observer stores a **keyframe** (the full encoded snapshot) at least
every 6 hours per pool, and in between a **delta** on the previous stored read (`agent/store/snapshot-codec.ts`):

- positions and limit orders keyed by account address (removed, upserted, and the new order when it changed);
- bins keyed by bin id;
- any other top-level field, and the LbPair parameters, whole when they changed.

The delta payload is `{ base: <observation id>, delta }`. `diffSnapshots` checks its own output before it is used:
applying it must give the next snapshot's canonical JSON byte for byte, else the observer stores a keyframe.
Each snapshot's `summary_json` records `storage` (keyframe | delta), `fullBytesGz`, `deltaBytesGz`, `changedPositions`,
`changedLimitOrders` and `changedBins`, and the run summary records the medians.

## Querying

```ts
import { openStore } from "./agent/store/db.js";
const s = openStore();
s.featuresAsOf(pool, "2026-12-04T12:00:00Z");      // latest values knowable at that time
s.db.prepare("SELECT * FROM features WHERE name = ? AND available_at <= ?").all("eq.quorum", t);
```

CLI: `npx tsx agent/store/cli.ts migrate | stats | backfill [--collector <dir>] | asof <pool> <time> | purge [--all-coingecko] | verify-audit | budget [<day>]`.

Tests: `npx vitest run --config agent/vitest.config.ts`.
