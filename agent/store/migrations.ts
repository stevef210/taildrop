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
/** made append-only by migration 4 (experiment ledger) */
export const APPEND_ONLY_LEDGER = ["ticks", "decisions", "decision_outcomes", "opportunities", "branches"] as const;
/** made append-only by migration 6 (hypothesis registry, anomalies) */
export const APPEND_ONLY_RESEARCH = ["anomalies", "hypothesis_drafts", "hypothesis_registry", "hypothesis_events"] as const;
/** §4.3 hypothesis lifecycle: allowed (from → to) transitions; null = the first event of a draft */
export const HYPOTHESIS_TRANSITIONS: Array<[string | null, string]> = [
  [null, "proposed"], ["proposed", "rejected"], ["proposed", "registered"], ["registered", "testing"],
  ["testing", "rejected"], ["testing", "supported"], ["supported", "retired"],
];
const transitionSql = HYPOTHESIS_TRANSITIONS.map(([f, t]) => `(NEW.from_status ${f === null ? "IS NULL" : `= '${f}'`} AND NEW.to_status = '${t}')`).join("\n    OR ");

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
  {
    version: 2,
    name: "retention, budget ledger, audit chain, snapshot codec, quality tier",
    sql: `
-- CoinGecko API Terms 6.1.1 / 6.2 / 6.1.4: CoinGecko data and values derived from it are kept at most 24 h and
-- deleted when access ends. Their payloads live in a deletable table; the observation keeps its hash and identity.
ALTER TABLE observations ADD COLUMN retention TEXT;       -- null = permanent; 'coingecko' = payload deletable
ALTER TABLE observations ADD COLUMN expires_at TEXT;      -- when the payload must be gone
ALTER TABLE observations ADD COLUMN payload_codec TEXT;   -- null = full payload; 'snapshot-delta/1' = delta on another observation
ALTER TABLE observations ADD COLUMN quality_tier TEXT;    -- pool-snapshot: research-valid | sensitivity-only | rejected | capture-error

CREATE TABLE ephemeral_payloads (
  observation_id INTEGER PRIMARY KEY REFERENCES observations(id),
  retention      TEXT NOT NULL,
  payload_json   TEXT NOT NULL,
  fetched_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);
CREATE INDEX ephemeral_payloads_expires ON ephemeral_payloads(expires_at);

ALTER TABLE features ADD COLUMN expires_at TEXT;          -- set when the value read CoinGecko data
CREATE INDEX features_expires ON features(expires_at) WHERE expires_at IS NOT NULL;
DROP TRIGGER features_no_delete;

-- Stores created before this migration hold CoinGecko data without an expiry. Bring it under the same rule:
--   cg-pool / cg-discovery payloads move to ephemeral_payloads (24 h from the fetch; blob-stored ones are dropped now);
--   values of features that declare a CoinGecko input are deleted (backfill recomputes the chain-only ones);
--   CoinGecko figures in baseline summaries are removed; report rows become pointers into the committed report.
DROP TRIGGER observations_no_update;
DROP TRIGGER blobs_no_delete;
INSERT INTO ephemeral_payloads (observation_id, retention, payload_json, fetched_at, expires_at)
  SELECT id, 'coingecko', payload_json, observed_at, strftime('%Y-%m-%dT%H:%M:%fZ', observed_at, '+1 day')
  FROM observations WHERE kind IN ('cg-pool', 'cg-discovery') AND payload_json IS NOT NULL;
UPDATE observations SET retention = 'coingecko', expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', observed_at, '+1 day'), payload_json = NULL, blob_sha256 = NULL
  WHERE kind IN ('cg-pool', 'cg-discovery');
DELETE FROM blobs WHERE sha256 NOT IN (SELECT blob_sha256 FROM observations WHERE blob_sha256 IS NOT NULL);
UPDATE observations SET summary_json = json_remove(summary_json, '$.reported')
  WHERE kind = 'pool-snapshot' AND json_type(summary_json, '$.reported') IS NOT NULL;
UPDATE observations SET payload_json = NULL,
  payload_ref = source_ref || '#/' || CASE json_extract(summary_json, '$.path') WHEN '$' THEN '' ELSE replace(json_extract(summary_json, '$.path'), '.', '/') || '/' END || json_extract(summary_json, '$.index')
  WHERE kind = 'report-row' AND payload_json IS NOT NULL AND source_ref IS NOT NULL;
DELETE FROM features WHERE (name, version) IN (SELECT name, version FROM feature_registry WHERE inputs_json LIKE '%"coingecko"%');
CREATE TRIGGER observations_no_update BEFORE UPDATE ON observations BEGIN SELECT RAISE(ABORT, 'observations is append-only'); END;
CREATE TRIGGER blobs_no_delete BEFORE DELETE ON blobs BEGIN SELECT RAISE(ABORT, 'blobs is append-only'); END;

CREATE TRIGGER features_no_delete BEFORE DELETE ON features WHEN OLD.expires_at IS NULL
  BEGIN SELECT RAISE(ABORT, 'features is append-only (only values with an expiry can be purged)'); END;

CREATE TABLE purges (
  id               INTEGER PRIMARY KEY,
  at               TEXT NOT NULL,
  scope            TEXT NOT NULL,                       -- expired | all-coingecko
  cutoff           TEXT,
  payloads_deleted INTEGER NOT NULL,
  features_deleted INTEGER NOT NULL,
  run_id           TEXT,
  code_commit      TEXT NOT NULL
);
-- tombstones: which observation payloads were purged, and by which purge
CREATE TABLE purged_payloads (
  observation_id INTEGER PRIMARY KEY REFERENCES observations(id),
  purge_id       INTEGER NOT NULL REFERENCES purges(id),
  purged_at      TEXT NOT NULL
);

-- per-UTC-day usage across runs and processes (gpa, rpc-other, coingecko)
CREATE TABLE budget_ledger (
  day        TEXT NOT NULL,
  counter    TEXT NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, counter)
);

-- hash chain over audit rows; digest_json covers the append-only rows a batch wrote
ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
ALTER TABLE audit_log ADD COLUMN hash TEXT;
ALTER TABLE audit_log ADD COLUMN digest_json TEXT;

CREATE VIEW snapshot_quality AS
  SELECT id, pool, observed_at, available_at, slot, quality_tier,
         json_extract(summary_json, '$.quality.flags') AS flags, json_extract(summary_json, '$.quality.reasons') AS reasons
  FROM observations WHERE kind = 'pool-snapshot';
${["purges", "purged_payloads"].map(guards).join("\n")}
`,
  },
  {
    version: 3,
    name: "feature contracts, value quality flags",
    sql: `
-- The contract of each feature version (agent/observe/contract.ts): source class, invariants, null policy, staleness,
-- the observation tier a value needs to count as research-valid, the expiry rule, and a hash of the compute source.
-- One row per (name, version), written with the registration; a different contract for the same version is refused.
CREATE TABLE feature_contracts (
  name          TEXT NOT NULL,
  version       INTEGER NOT NULL,
  contract_hash TEXT NOT NULL,
  contract_json TEXT NOT NULL,
  ${PROV},
  PRIMARY KEY (name, version)
);
-- invariant violations found when the value was written (the value is kept, flagged, never silently fixed)
ALTER TABLE features ADD COLUMN quality_flags TEXT;

-- each value with the tier of the read it came from and whether it counts as research-valid under its contract
CREATE VIEW feature_tiers AS
  SELECT f.id, f.name, f.version, f.params_key, f.pool, f.inputs_at, f.available_at, f.quality_flags,
         o.quality_tier AS obs_tier, json_extract(c.contract_json, '$.tierRequired') AS tier_required,
         json_extract(c.contract_json, '$.sourceClass') AS source_class,
         CASE WHEN f.quality_flags IS NOT NULL THEN 0
              WHEN c.contract_json IS NULL THEN NULL
              WHEN json_extract(c.contract_json, '$.tierRequired') = 'any' THEN 1
              WHEN o.quality_tier IS NULL THEN NULL
              ELSE (CASE o.quality_tier WHEN 'research-valid' THEN 3 WHEN 'sensitivity-only' THEN 2 WHEN 'rejected' THEN 1 ELSE 0 END)
                >= (CASE json_extract(c.contract_json, '$.tierRequired') WHEN 'research-valid' THEN 3 WHEN 'sensitivity-only' THEN 2 WHEN 'rejected' THEN 1 ELSE 0 END)
         END AS research_valid
  FROM features f
  LEFT JOIN observations o ON o.id = f.observation_id
  LEFT JOIN feature_contracts c ON c.name = f.name AND c.version = f.version;
${guards("feature_contracts")}
`,
  },
  {
    version: 4,
    name: "experiment ledger: ticks, decisions, gated rejections, outcomes",
    sql: `
-- Undertow experiment runner (agent/runner, spec §7). A tick decides once for every (strategy, candidate): taken, or
-- rejected by the first failing §7.3 gate. The marker later writes the outcome: a branch set (taken decisions and a
-- seeded sample of rejected ones, "would-have") or "unavailable". Paper only. Everything here is append-only and
-- covered by the audit chain; paper_trades stay mutable through Store.update (audited).
CREATE TABLE ticks (
  id              TEXT PRIMARY KEY,
  tick_at         TEXT NOT NULL,
  candidates_json TEXT NOT NULL,           -- candidate keys, in order
  strategies_json TEXT NOT NULL,           -- strategy ids as id@version, in order
  kill_switch     INTEGER NOT NULL CHECK (kill_switch IN (0,1)),
  ${PROV},
  CHECK (run_id IS NOT NULL)
);
CREATE INDEX ticks_at ON ticks(tick_at);

CREATE TABLE decisions (
  id              TEXT PRIMARY KEY,
  tick_id         TEXT NOT NULL REFERENCES ticks(id),
  experiment_id   TEXT REFERENCES experiments(id),
  strategy        TEXT NOT NULL,           -- id@version
  candidate_key   TEXT NOT NULL,
  pool            TEXT NOT NULL,
  decided_at      TEXT NOT NULL,
  observation_id  INTEGER REFERENCES observations(id),  -- the observation the inputs came from (null: none usable)
  action          TEXT NOT NULL CHECK (action IN ('taken','rejected')),
  policy_rule     TEXT,                    -- exit rule the policy chose (null when rejected before it ran)
  logged_rule     TEXT,                    -- exit rule logged: the policy's, or the randomized draw's
  randomized      INTEGER NOT NULL CHECK (randomized IN (0,1)),
  propensity      REAL,                    -- P(logging policy picks logged_rule); every taken decision has one
  seed            TEXT NOT NULL,
  inputs_json     TEXT NOT NULL,
  input_hash      TEXT NOT NULL,
  ${PROV},
  UNIQUE (tick_id, strategy, candidate_key),
  CHECK (action = 'rejected' OR (propensity IS NOT NULL AND propensity > 0 AND propensity <= 1 AND logged_rule IS NOT NULL)),
  CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1)),
  CHECK (randomized = 0 OR (propensity IS NOT NULL AND propensity < 1))
);
CREATE INDEX decisions_last ON decisions(strategy, candidate_key, decided_at);
CREATE INDEX decisions_day ON decisions(strategy, pool, decided_at);

-- a rejected decision's gate (old rows keep NULL; Store.addDecision requires all of them for new ones)
ALTER TABLE rejections ADD COLUMN decision_id TEXT REFERENCES decisions(id);
ALTER TABLE rejections ADD COLUMN gate TEXT CHECK (gate IS NULL OR gate IN ('kill-switch','data-quality','duplicate','holdout-seal','budget','risk-limit','liquidity','exit-quorum'));
ALTER TABLE rejections ADD COLUMN failing_json TEXT;   -- every gate that would have failed, in check order
ALTER TABLE rejections ADD COLUMN marked INTEGER CHECK (marked IS NULL OR marked IN (0,1));  -- gets a would-have branch set
CREATE UNIQUE INDEX rejections_decision ON rejections(decision_id) WHERE decision_id IS NOT NULL;

ALTER TABLE opportunities ADD COLUMN decision_id TEXT REFERENCES decisions(id);
ALTER TABLE opportunities ADD COLUMN would_have INTEGER CHECK (would_have IS NULL OR would_have IN (0,1));
CREATE UNIQUE INDEX opportunities_decision ON opportunities(decision_id) WHERE decision_id IS NOT NULL;

-- the §7.2 kind next to the older coarse kind, and its variant (e.g. "0.5x")
ALTER TABLE branches ADD COLUMN branch_kind TEXT CHECK (branch_kind IS NULL OR branch_kind IN ('taken','no-trade-control','cf-size','cf-delay','cf-exit-rule','cf-worst-k'));
ALTER TABLE branches ADD COLUMN variant TEXT;
CREATE INDEX branches_opportunity ON branches(opportunity_id);
-- a no-trade-control branch is always the control
CREATE TRIGGER branches_control_kind BEFORE INSERT ON branches
  WHEN NEW.branch_kind = 'no-trade-control' AND NEW.is_control <> 1
  BEGIN SELECT RAISE(ABORT, 'a no-trade-control branch must have is_control = 1'); END;

-- one outcome per decision: a branch set ("filled") or "unavailable", written by the marker
CREATE TABLE decision_outcomes (
  decision_id        TEXT PRIMARY KEY REFERENCES decisions(id),
  status             TEXT NOT NULL CHECK (status IN ('filled','unavailable')),
  would_have         INTEGER NOT NULL CHECK (would_have IN (0,1)),
  marked_at          TEXT NOT NULL,
  reason             TEXT,
  following_obs_json TEXT NOT NULL,
  opportunity_id     TEXT REFERENCES opportunities(id),
  quorum_json        TEXT,
  ${PROV},
  CHECK ((status = 'filled') = (opportunity_id IS NOT NULL))
);

-- acceptance views (spec §13, Phase 4): each should return no rows
CREATE VIEW ledger_tick_gaps AS        -- ticks without exactly |strategies| × |candidates| decisions
  SELECT t.id, t.tick_at, json_array_length(t.strategies_json) * json_array_length(t.candidates_json) AS expected,
         (SELECT count(*) FROM decisions d WHERE d.tick_id = t.id) AS written
  FROM ticks t WHERE expected <> written;
CREATE VIEW ledger_control_gaps AS     -- ledger branch sets without exactly one no-trade-control control
  SELECT o.id AS opportunity_id, o.decision_id,
         (SELECT count(*) FROM branches b WHERE b.opportunity_id = o.id AND b.branch_kind = 'no-trade-control' AND b.is_control = 1) AS controls
  FROM opportunities o WHERE o.decision_id IS NOT NULL AND controls <> 1;
CREATE VIEW ledger_rejection_gaps AS   -- rejected decisions without a gated rejection row
  SELECT d.id, d.decided_at FROM decisions d LEFT JOIN rejections r ON r.decision_id = d.id
  WHERE d.action = 'rejected' AND (r.id IS NULL OR r.gate IS NULL);
CREATE VIEW ledger_propensity_gaps AS  -- taken decisions without a propensity
  SELECT d.id, d.decided_at FROM decisions d WHERE d.action = 'taken' AND d.propensity IS NULL;

${APPEND_ONLY_LEDGER.map(guards).join("\n")}
`,
  },
  {
    version: 5,
    name: "sell-now-control",
    sql: `
-- The seller-execution control is an immediate sale of the whole size on the decision observation, not a no-trade
-- arm (audit P1). From here on its §7.2 kind is 'sell-now-control'. SQLite cannot widen the CHECK on
-- branches.branch_kind in place, and the store neither rebuilds append-only tables nor rewrites their rows, so new
-- rows carry the §7.2 kind in a new column, arm. Rows written under migration 4 keep branch_kind as written
-- ('no-trade-control' for their control); ledger_branches reads both under the current names.
ALTER TABLE branches ADD COLUMN arm TEXT CHECK (arm IS NULL OR arm IN ('taken','sell-now-control','cf-size','cf-delay','cf-exit-rule','cf-worst-k'));
-- new rows name their §7.2 kind in arm only
CREATE TRIGGER branches_arm_only BEFORE INSERT ON branches
  WHEN NEW.branch_kind IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'branches.branch_kind is closed since migration 5: write the §7.2 kind to branches.arm'); END;
-- a sell-now-control branch is always the control
CREATE TRIGGER branches_control_arm BEFORE INSERT ON branches
  WHEN NEW.arm = 'sell-now-control' AND NEW.is_control <> 1
  BEGIN SELECT RAISE(ABORT, 'a sell-now-control branch must have is_control = 1'); END;

-- every ledger branch under its current §7.2 name; stored_branch_kind is what a migration-4 row holds
CREATE VIEW ledger_branches AS
  SELECT b.id, b.opportunity_id, b.dependence_group, b.kind, b.is_control, b.variant, b.params_json,
         COALESCE(b.arm, CASE b.branch_kind WHEN 'no-trade-control' THEN 'sell-now-control' ELSE b.branch_kind END) AS arm,
         b.branch_kind AS stored_branch_kind
  FROM branches b WHERE b.arm IS NOT NULL OR b.branch_kind IS NOT NULL;

DROP VIEW ledger_control_gaps;
CREATE VIEW ledger_control_gaps AS     -- ledger branch sets without exactly one sell-now-control control
  SELECT o.id AS opportunity_id, o.decision_id,
         (SELECT count(*) FROM ledger_branches b WHERE b.opportunity_id = o.id AND b.arm = 'sell-now-control' AND b.is_control = 1) AS controls
  FROM opportunities o WHERE o.decision_id IS NOT NULL AND controls <> 1;
`,
  },
  {
    version: 6,
    name: "hypothesis registry, anomalies",
    sql: `
-- Undertow Phase 5 (spec §4.3, §13): detector hits, hypothesis drafts with the rule checker's verdict, frozen
-- pre-registrations and lifecycle events (agent/hypotheses). Everything is append-only and digested by the audit chain.
-- A hypothesis's status is never a column: it is its latest event (hypothesis_status). Migration 1's mutable
-- 'hypotheses' table is superseded and left as it is (no code writes it).

-- one row per detector hit: a deterministic detector over stored features, read point in time (Store.featuresAsOf)
CREATE TABLE anomalies (
  id             TEXT PRIMARY KEY,         -- 'A-' + hash of (detector, pool, observation or inputs_at)
  detector       TEXT NOT NULL,            -- name@version
  detector_hash  TEXT NOT NULL,            -- sha256 of the detector's constants and code
  pool           TEXT NOT NULL,
  observation_id INTEGER REFERENCES observations(id),  -- the read the latest input came from
  as_of          TEXT NOT NULL,            -- detection time: every input had available_at <= as_of
  inputs_at      TEXT NOT NULL,            -- latest available_at among the feature values used
  score          REAL NOT NULL,            -- the detector's own statistic (its unit is in details_json)
  tier           TEXT NOT NULL CHECK (tier IN ('unusual','significant')),
  direction      TEXT,                     -- up | down | null
  summary        TEXT NOT NULL,
  inputs_json    TEXT NOT NULL,            -- feature rows used: id, name@version, params, value, available_at
  details_json   TEXT NOT NULL,
  ${PROV},
  CHECK (inputs_at <= as_of)
);
CREATE INDEX anomalies_pool_time ON anomalies(pool, as_of);
CREATE INDEX anomalies_detector_time ON anomalies(detector, as_of);

-- every proposed hypothesis, with the rule checker's verdict (agent/hypotheses/checker.ts)
CREATE TABLE hypothesis_drafts (
  id             TEXT PRIMARY KEY,         -- 'D-' + draft_hash prefix
  family         TEXT NOT NULL,            -- experiment family whose trials it counts against (F1.seller-execution, F2.signals, …)
  origin         TEXT NOT NULL CHECK (origin IN ('detector','template','research-note','llm','human')),
  template       TEXT,                     -- template id@version, when drawn from one
  anomalies_json TEXT NOT NULL DEFAULT '[]', -- anomaly ids that prompted it
  statement      TEXT NOT NULL,
  draft_json     TEXT NOT NULL,            -- the canonical draft
  draft_hash     TEXT NOT NULL UNIQUE,     -- sha256 of draft_json
  content_hash   TEXT NOT NULL,            -- sha256 of the testable content only (duplicates share it)
  proposed_at    TEXT NOT NULL,
  checker        TEXT NOT NULL,            -- rule checker version
  verdict        TEXT NOT NULL CHECK (verdict IN ('pass','fail')),
  errors_json    TEXT NOT NULL,            -- [] when the verdict is pass
  llm_json       TEXT,                     -- LLM drafts only: model, tokens in and out (drafting is off)
  ${PROV},
  CHECK ((verdict = 'pass') = (errors_json = '[]')),
  CHECK (origin <> 'llm' OR llm_json IS NOT NULL)
);
CREATE INDEX hypothesis_drafts_content ON hypothesis_drafts(content_hash);

-- frozen pre-registrations: one per registered hypothesis, written before its first outcome window opens
CREATE TABLE hypothesis_registry (
  id             TEXT PRIMARY KEY,         -- H-<family prefix>-<trial_no>
  draft_id       TEXT NOT NULL UNIQUE REFERENCES hypothesis_drafts(id),
  family         TEXT NOT NULL,
  trial_no       INTEGER NOT NULL,         -- 1, 2, … within the family: the trial counter (§8.2 DSR)
  content_hash   TEXT NOT NULL,
  prereg_json    TEXT NOT NULL,            -- the frozen registration document (draft + design)
  prereg_hash    TEXT NOT NULL,            -- sha256 of prereg_json
  registered_at  TEXT NOT NULL,
  outcome_from   TEXT NOT NULL,            -- the first outcome window opens here; no outcome before it is used
  holdout_from   TEXT NOT NULL,            -- sealed holdout starts here
  ${PROV},
  UNIQUE (family, trial_no),
  CHECK (length(prereg_hash) = 64),
  CHECK (registered_at < outcome_from),
  CHECK (outcome_from <= holdout_from)
);

-- lifecycle events (§4.3); the latest one per draft is its status
CREATE TABLE hypothesis_events (
  id             INTEGER PRIMARY KEY,
  draft_id       TEXT NOT NULL REFERENCES hypothesis_drafts(id),
  hypothesis_id  TEXT REFERENCES hypothesis_registry(id),
  from_status    TEXT,
  to_status      TEXT NOT NULL CHECK (to_status IN ('proposed','rejected','registered','testing','supported','retired')),
  at             TEXT NOT NULL,
  reason         TEXT NOT NULL,
  evidence_json  TEXT,
  ${PROV}
);
CREATE INDEX hypothesis_events_draft ON hypothesis_events(draft_id, id);

-- a registration needs a draft that passed the checker and is still 'proposed', the family's next trial number, and the
-- store's own clock before the first outcome window
CREATE TRIGGER hypothesis_registry_rules BEFORE INSERT ON hypothesis_registry
  WHEN NOT EXISTS (SELECT 1 FROM hypothesis_drafts d WHERE d.id = NEW.draft_id AND d.verdict = 'pass' AND d.family = NEW.family AND d.content_hash = NEW.content_hash)
    OR (SELECT e.to_status FROM hypothesis_events e WHERE e.draft_id = NEW.draft_id ORDER BY e.id DESC LIMIT 1) IS NOT 'proposed'
    OR NEW.trial_no <> (SELECT count(*) FROM hypothesis_registry r WHERE r.family = NEW.family) + 1
    OR NEW.ingested_at >= NEW.outcome_from
  BEGIN SELECT RAISE(ABORT, 'hypothesis_registry: needs a passing proposed draft of the same family and content, the next trial number, and registration before the first outcome window'); END;

CREATE TRIGGER hypothesis_events_transition BEFORE INSERT ON hypothesis_events
  WHEN NOT (${transitionSql})
    OR NEW.from_status IS NOT (SELECT e.to_status FROM hypothesis_events e WHERE e.draft_id = NEW.draft_id ORDER BY e.id DESC LIMIT 1)
  BEGIN SELECT RAISE(ABORT, 'hypothesis_events: not a §4.3 transition from the current status'); END;
CREATE TRIGGER hypothesis_events_registered BEFORE INSERT ON hypothesis_events
  WHEN (NEW.to_status IN ('registered','testing','supported','retired') OR NEW.from_status IN ('testing','supported'))
    AND NOT EXISTS (SELECT 1 FROM hypothesis_registry r WHERE r.draft_id = NEW.draft_id AND r.id IS NEW.hypothesis_id)
  BEGIN SELECT RAISE(ABORT, 'hypothesis_events: this status needs the hypothesis registration of this draft'); END;
CREATE TRIGGER hypothesis_events_unregistered BEFORE INSERT ON hypothesis_events
  WHEN NEW.to_status IN ('proposed','rejected') AND NEW.from_status IS NOT 'testing' AND NEW.hypothesis_id IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'hypothesis_events: a draft that was never registered has no hypothesis id'); END;
CREATE TRIGGER hypothesis_events_checker BEFORE INSERT ON hypothesis_events
  WHEN NEW.to_status = 'registered' AND (SELECT verdict FROM hypothesis_drafts WHERE id = NEW.draft_id) <> 'pass'
  BEGIN SELECT RAISE(ABORT, 'hypothesis_events: a draft the rule checker failed cannot be registered'); END;
CREATE TRIGGER hypothesis_events_window BEFORE INSERT ON hypothesis_events
  WHEN NEW.to_status = 'testing' AND NEW.at < (SELECT outcome_from FROM hypothesis_registry WHERE id = NEW.hypothesis_id)
  BEGIN SELECT RAISE(ABORT, 'hypothesis_events: testing starts when the first outcome window opens, not before'); END;

-- every draft with its registration and current status (the latest event)
CREATE VIEW hypothesis_status AS
  SELECT d.id AS draft_id, d.family, d.origin, d.template, d.statement, d.verdict, d.errors_json, d.proposed_at, d.anomalies_json, d.content_hash,
         r.id AS hypothesis_id, r.trial_no, r.prereg_hash, r.registered_at, r.outcome_from, r.holdout_from,
         e.to_status AS status, e.at AS status_at, e.reason AS status_reason
  FROM hypothesis_drafts d
  LEFT JOIN hypothesis_registry r ON r.draft_id = d.id
  LEFT JOIN hypothesis_events e ON e.id = (SELECT max(x.id) FROM hypothesis_events x WHERE x.draft_id = d.id);

-- Phase 5 acceptance (spec §13): every registered hypothesis has a prereg hash written before its first outcome
-- window. Should return no rows. Agent/hypotheses/registry.ts preregChecks() adds what SQL cannot (the hash recomputes,
-- and the audit link covering the registration is dated before the window).
CREATE VIEW hypothesis_prereg_gaps AS
  SELECT r.id AS hypothesis_id, 'prereg hash missing or not sha256 hex' AS problem FROM hypothesis_registry r
    WHERE r.prereg_hash IS NULL OR length(r.prereg_hash) <> 64 OR r.prereg_hash GLOB '*[^0-9a-f]*'
  UNION ALL SELECT r.id, 'written at or after its first outcome window opened' FROM hypothesis_registry r
    WHERE r.ingested_at >= r.outcome_from OR r.registered_at >= r.outcome_from
  UNION ALL SELECT r.id, 'testing began before the first outcome window' FROM hypothesis_registry r
    JOIN hypothesis_events e ON e.hypothesis_id = r.id AND e.to_status = 'testing' WHERE e.at < r.outcome_from
  UNION ALL SELECT s.draft_id, 'in an outcome state without a registration' FROM hypothesis_status s
    WHERE s.status IN ('registered','testing','supported','retired') AND s.hypothesis_id IS NULL;

-- the trial counter per family (§8.2: N for the deflated Sharpe ratio is a ledger query, never typed in)
CREATE VIEW family_trials AS
  SELECT r.family, count(*) AS trials, max(r.trial_no) AS last_trial_no,
         sum(s.status = 'registered') AS registered, sum(s.status = 'testing') AS testing, sum(s.status = 'supported') AS supported,
         sum(s.status = 'rejected') AS rejected, sum(s.status = 'retired') AS retired,
         min(r.registered_at) AS first_registered_at, max(r.registered_at) AS last_registered_at
  FROM hypothesis_registry r JOIN hypothesis_status s ON s.hypothesis_id = r.id
  GROUP BY r.family;

${APPEND_ONLY_RESEARCH.map(guards).join("\n")}
`,
  },
];
