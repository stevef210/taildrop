/**
 * Undertow experiment store: schema migrations, applied in order and recorded in `schema_migrations`
 * with a checksum of their SQL. A migration that was already applied must never be edited: the store
 * refuses to open when an applied migration's text no longer matches its checksum. Add a new one instead.
 *
 * Provenance columns on every data row (PROV below):
 *   source       where the row came from: "observer", "baseline", "example", "report", "collector", "agent", "human", …
 *   source_ref   the file, URL or id inside that source (repo-relative path for committed files)
 *   read_at      when the underlying state was read (ISO-8601 UTC); null when not applicable
 *   slot         Solana slot of the underlying read; null when not applicable
 *   code_commit  git commit of the code that wrote the row (+ "-dirty" when agent/ or src/ had local changes)
 *   run_id       the run (runs.id) that wrote the row
 *   ingested_at  when the row was written to this store
 */
export interface Migration { version: number; name: string; sql: string }

const PROV = `
  source       TEXT NOT NULL,
  source_ref   TEXT,
  read_at      TEXT,
  slot         INTEGER,
  code_commit  TEXT NOT NULL,
  run_id       TEXT REFERENCES runs(id),
  ingested_at  TEXT NOT NULL`;

/** Tables whose rows are facts: never updated or deleted once written. */
export const APPEND_ONLY = ["observations", "features", "feature_registry", "rejections", "evaluations", "promotions", "audit_log", "blobs"] as const;

const guards = (t: string) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "core",
    sql: `
CREATE TABLE runs (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,              -- observe | backfill | migrate | sim | eval | manual
  started_at   TEXT NOT NULL,
  ended_at     TEXT,
  status       TEXT NOT NULL DEFAULT 'running', -- running | ok | stopped | killed | failed
  code_commit  TEXT NOT NULL,
  config_json  TEXT,
  summary_json TEXT
);

-- content-addressed payloads (gzip JSON), shared by observations; dedupes identical reads
CREATE TABLE blobs (
  sha256      TEXT PRIMARY KEY,
  encoding    TEXT NOT NULL,               -- gzip+json
  bytes       BLOB NOT NULL,
  size        INTEGER NOT NULL,            -- uncompressed bytes
  created_at  TEXT NOT NULL
);

-- one row per thing read: a pool snapshot, a CoinGecko pool record, a collector row, a report row
CREATE TABLE observations (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL,             -- pool-snapshot | cg-pool | collector-row | report | report-row | example
  pool          TEXT,                      -- null for cohort-level or whole-report rows
  observed_at   TEXT NOT NULL,             -- when the state existed (snapshot fetchedAt, CoinGecko response time)
  available_at  TEXT NOT NULL,             -- earliest time this row could have been known to the agent
  key           TEXT NOT NULL DEFAULT '',  -- disambiguates several rows of one kind/pool/slot/time (e.g. report row index)
  content_hash  TEXT NOT NULL,             -- sha256 of the canonical payload
  payload_json  TEXT,                      -- small payloads inline
  blob_sha256   TEXT REFERENCES blobs(sha256),
  payload_ref   TEXT,                      -- or a committed file (repo-relative) holding the payload
  summary_json  TEXT,                      -- a few scalar fields for quick queries
  ${PROV},
  CHECK (available_at >= observed_at)
);
-- idempotent ingest: the same read stored twice is one row ("" stands in for a missing slot or pool)
CREATE UNIQUE INDEX observations_identity ON observations(kind, ifnull(pool, ''), ifnull(slot, -1), observed_at, key);
CREATE INDEX observations_pool_time ON observations(pool, observed_at);
CREATE INDEX observations_available ON observations(available_at);

CREATE TABLE feature_registry (
  name           TEXT NOT NULL,
  version        INTEGER NOT NULL,
  definition     TEXT NOT NULL,            -- what it measures, in words
  unit           TEXT NOT NULL,
  inputs_json    TEXT NOT NULL,            -- declared inputs, e.g. ["snapshot","coingecko"]
  params_json    TEXT NOT NULL,            -- the parameter grid it is computed on
  availability   TEXT NOT NULL,            -- rule for available_at, in words
  latency_ms     INTEGER NOT NULL,         -- added to inputs_at when the compute time is unknown (backfill)
  definition_hash TEXT NOT NULL,           -- sha256 of definition+unit+inputs+params+compute source
  module         TEXT NOT NULL,            -- file that defines it
  registered_at  TEXT NOT NULL,
  ${PROV},
  PRIMARY KEY (name, version)
);

CREATE TABLE features (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  version        INTEGER NOT NULL,
  params_key     TEXT NOT NULL DEFAULT '', -- e.g. "eps=0.05;usd=2000"
  pool           TEXT,                     -- null for cohort-level features
  observation_id INTEGER REFERENCES observations(id),  -- the primary observation it was computed from
  value_num      REAL,
  value_json     TEXT,                     -- for vectors / structures; null when value_num holds it
  inputs_at      TEXT NOT NULL,            -- latest knowable time among the inputs actually used
  available_at   TEXT NOT NULL,            -- when the value could be used: inputs_at + compute (live) or + latency_ms (backfill)
  computed_at    TEXT NOT NULL,            -- wall clock when this row was computed (backfill: long after)
  input_obs_json TEXT,                     -- observation ids used as inputs
  ${PROV},
  FOREIGN KEY (name, version) REFERENCES feature_registry(name, version),
  CHECK (available_at >= inputs_at)
);
CREATE UNIQUE INDEX features_identity ON features(name, version, params_key, ifnull(pool, ''), inputs_at);
CREATE INDEX features_pool_available ON features(pool, available_at);
CREATE INDEX features_name_available ON features(name, available_at);

CREATE TABLE hypotheses (
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL,
  statement     TEXT NOT NULL,
  rationale     TEXT,
  falsification TEXT NOT NULL,             -- what result would refute it, fixed before any test
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','supported','refuted','inconclusive','retired')),
  author        TEXT NOT NULL,             -- agent | human
  parent_id     TEXT,
  created_at    TEXT NOT NULL,
  ${PROV},
  PRIMARY KEY (id, version)
);

CREATE TABLE strategies (
  id              TEXT NOT NULL,
  version         INTEGER NOT NULL,
  hypothesis_id   TEXT,
  hypothesis_version INTEGER,
  description     TEXT NOT NULL,
  spec_json       TEXT NOT NULL,           -- entry, sizing and exit rules; features by name@version
  spec_hash       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  created_at      TEXT NOT NULL,
  ${PROV},
  PRIMARY KEY (id, version),
  FOREIGN KEY (hypothesis_id, hypothesis_version) REFERENCES hypotheses(id, version)
);

CREATE TABLE experiments (
  id              TEXT PRIMARY KEY,
  hypothesis_id   TEXT,
  hypothesis_version INTEGER,
  strategy_id     TEXT,
  strategy_version INTEGER,
  design_json     TEXT NOT NULL,           -- pre-registration: metric, unit of analysis, sample size, stopping rule
  design_hash     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','running','stopped','completed','abandoned')),
  registered_at   TEXT NOT NULL,
  started_at      TEXT,
  ended_at        TEXT,
  ${PROV},
  FOREIGN KEY (hypothesis_id, hypothesis_version) REFERENCES hypotheses(id, version),
  FOREIGN KEY (strategy_id, strategy_version) REFERENCES strategies(id, version)
);

-- one decision point: a moment where a strategy saw a possible trade
CREATE TABLE opportunities (
  id              TEXT PRIMARY KEY,
  experiment_id   TEXT REFERENCES experiments(id),
  pool            TEXT NOT NULL,
  decided_at      TEXT NOT NULL,           -- the decision time; every feature used has available_at <= decided_at
  features_json   TEXT NOT NULL,           -- feature ids and values the decision saw
  ${PROV}
);
CREATE INDEX opportunities_experiment ON opportunities(experiment_id, decided_at);

-- counterfactual arms of one opportunity: dependent observations, never independent samples
CREATE TABLE branches (
  id              TEXT PRIMARY KEY,
  opportunity_id  TEXT NOT NULL REFERENCES opportunities(id),
  dependence_group TEXT NOT NULL,          -- = opportunity_id unless several opportunities share state (then a wider group)
  kind            TEXT NOT NULL CHECK (kind IN ('immediate','delayed','no-trade','exit-variant')),
  is_control      INTEGER NOT NULL DEFAULT 0 CHECK (is_control IN (0,1)),
  params_json     TEXT NOT NULL,           -- delay_s, exit rule, size, …
  ${PROV},
  CHECK (kind <> 'no-trade' OR is_control = 1)
);
CREATE INDEX branches_group ON branches(dependence_group);

CREATE TABLE paper_trades (
  id              TEXT PRIMARY KEY,
  branch_id       TEXT NOT NULL REFERENCES branches(id),
  pool            TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('buy','sell')),
  sold_mint       TEXT,
  size_sold       REAL,                    -- sold-token units
  size_usd        REAL,
  decided_at      TEXT NOT NULL,
  entry_at        TEXT,
  entry_price     REAL,                    -- simulated average net price, quote per sold unit
  exit_at         TEXT,
  exit_price      REAL,
  fees_quote      REAL,
  pnl_quote       REAL,
  pnl_usd         REAL,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','failed','cancelled')),
  sim_version     TEXT,                    -- execution simulator id@version that priced it
  sim_json        TEXT,                    -- simulator inputs and outputs
  ${PROV}
);
CREATE INDEX paper_trades_branch ON paper_trades(branch_id);

-- opportunities seen but not taken, and why
CREATE TABLE rejections (
  id              INTEGER PRIMARY KEY,
  experiment_id   TEXT REFERENCES experiments(id),
  strategy_id     TEXT,
  strategy_version INTEGER,
  pool            TEXT NOT NULL,
  seen_at         TEXT NOT NULL,
  reason_code     TEXT NOT NULL,           -- e.g. below-threshold, stale-input, risk-cap, data-quality, kill-switch
  reason_detail   TEXT,
  features_json   TEXT,
  ${PROV}
);
CREATE INDEX rejections_seen ON rejections(pool, seen_at);

CREATE TABLE model_versions (
  id              TEXT PRIMARY KEY,        -- name@version
  name            TEXT NOT NULL,
  version         INTEGER NOT NULL,
  kind            TEXT NOT NULL,           -- rule | regression | classifier | …
  params_json     TEXT NOT NULL,
  features_json   TEXT NOT NULL,           -- name@version list
  train_start     TEXT,
  train_end       TEXT,                    -- training data available_at upper bound
  artifact_sha256 TEXT,
  parent_id       TEXT REFERENCES model_versions(id),
  created_at      TEXT NOT NULL,
  ${PROV},
  UNIQUE (name, version)
);

CREATE TABLE evaluations (
  id              INTEGER PRIMARY KEY,
  experiment_id   TEXT REFERENCES experiments(id),
  model_version_id TEXT REFERENCES model_versions(id),
  metric          TEXT NOT NULL,
  value           REAL,
  ci_low          REAL,
  ci_high         REAL,
  method          TEXT NOT NULL,           -- how the interval was computed; must resample dependence groups, not branches
  n_groups        INTEGER NOT NULL,        -- independent units (distinct dependence groups)
  n_branches      INTEGER NOT NULL,        -- rows behind it (dependent)
  window_start    TEXT NOT NULL,
  window_end      TEXT NOT NULL,
  notes           TEXT,
  ${PROV},
  CHECK (n_groups <= n_branches)
);

CREATE TABLE promotions (
  id              INTEGER PRIMARY KEY,
  model_version_id TEXT NOT NULL REFERENCES model_versions(id),
  from_stage      TEXT NOT NULL CHECK (from_stage IN ('research','shadow','paper','retired')),
  to_stage        TEXT NOT NULL CHECK (to_stage IN ('research','shadow','paper','retired')), -- there is no live stage
  decided_at      TEXT NOT NULL,
  decided_by      TEXT NOT NULL,           -- agent | human
  reason          TEXT NOT NULL,
  evidence_json   TEXT NOT NULL,           -- evaluation ids
  ${PROV}
);

-- every update to a mutable row (experiments, hypotheses, strategies, paper_trades, runs), with the old values
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  tbl         TEXT NOT NULL,
  row_key     TEXT NOT NULL,
  action      TEXT NOT NULL,
  before_json TEXT,
  after_json  TEXT,
  reason      TEXT,
  run_id      TEXT,
  code_commit TEXT NOT NULL
);

-- independent units behind each experiment's branches (use n_groups, not count(*), as the sample size)
CREATE VIEW branch_groups AS
  SELECT o.experiment_id, b.dependence_group, count(*) AS branches,
         sum(b.is_control) AS controls, group_concat(b.kind) AS kinds
  FROM branches b JOIN opportunities o ON o.id = b.opportunity_id
  GROUP BY o.experiment_id, b.dependence_group;
${APPEND_ONLY.map(guards).join("\n")}
`,
  },
];
