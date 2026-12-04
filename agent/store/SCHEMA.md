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
| Auditable | `observations`, `features`, `feature_registry`, `rejections`, `evaluations`, `promotions`, `audit_log` and `blobs` are append-only: triggers abort any UPDATE or DELETE. The mutable tables (`runs`, `hypotheses`, `strategies`, `experiments`, `paper_trades`) change only through `Store.update`, which writes the before and after rows to `audit_log` in the same transaction. |
| No lookahead | Every observation has `observed_at`, when the state existed, and `available_at`, when the agent could have known it. Every feature value has `inputs_at` and `available_at`. CHECK constraints enforce `available_at ≥ observed_at / inputs_at`. `Store.featuresAsOf(pool, t)` filters on `available_at ≤ t`. |
| Dependent branches | Every branch has a `dependence_group`, which is the opportunity id by default. The `branch_groups` view counts groups. `Store.addEvaluation` takes `n_groups` and `n_branches` from the store, not from the caller. A CHECK enforces `n_groups ≤ n_branches`. |

## Tables

### Bookkeeping

- **`schema_migrations`**: `version`, `name`, `checksum`, `applied_at`, `code_commit`.
- **`runs`**: one row per observer, backfill or other run.
  - Columns: `id`, `kind`, `started_at`, `ended_at`, `status` (running | ok | stopped | killed | failed), `code_commit`, `config_json`, `summary_json`.
  - The summary says why a run stopped, for example `RPC request cap 120` or `kill switch`.
- **`blobs`**: content-addressed gzip JSON (`sha256`, `encoding`, `bytes`, `size`). Large payloads, such as full pool snapshots, are stored once.
- **`audit_log`**: every update to a mutable row.
  - Columns: `tbl`, `row_key`, `before_json`, `after_json`, `reason`, `run_id`, `code_commit`.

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
  - The payload is stored one of three ways: inline (`payload_json`, up to 16 KB), as a blob (`blob_sha256`), or as a reference to a committed file (`payload_ref`, repo-relative; baselines are referenced, not copied).
  - `content_hash` is the sha256 of the canonical payload.
  - `summary_json` holds a few scalar fields for quick queries.
- **`feature_registry`**: one row per `(name, version)`.
  - Columns: `definition` (in words), `unit`, `inputs_json`, `params_json` (the parameter grid), `availability` (the rule, in words), `latency_ms`, `definition_hash`, `module`.
  - Registering the same name and version with a different hash is refused, so a feature cannot change meaning without a version bump.
  - The hash covers the definition, unit, inputs, params, latency and the compute function's source text. Helper functions shared between features are not hashed; `code_commit` on every value row pins them.
- **`features`**: one value per feature, parameter set, pool and input time.
  - Value: `value_num` (a number), or `value_json` (a vector, a structure, or a non-finite number). Both null means a real "none", for example no finite quorum.
  - Times: `inputs_at`, `available_at`, `computed_at`.
  - Links: `observation_id` and `input_obs_json` point to the observations the value was computed from.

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

## Querying

```ts
import { openStore } from "./agent/store/db.js";
const s = openStore();
s.featuresAsOf(pool, "2026-12-04T12:00:00Z");      // latest values knowable at that time
s.db.prepare("SELECT * FROM features WHERE name = ? AND available_at <= ?").all("eq.quorum", t);
```

CLI: `npx tsx agent/store/cli.ts migrate | stats | backfill [--collector <dir>] | asof <pool> <time>`.

Tests: `npx vitest run --config agent/vitest.config.ts`.
