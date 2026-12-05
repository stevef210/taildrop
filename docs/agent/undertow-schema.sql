-- Undertow reference schema, version 1 (2026-12-04). SQLite dialect (node:sqlite, SQLite 3.53).
-- This is the architecture's contract for agent/store; that session owns the implementation and may
-- rename columns, but every table and every invariant below must survive.
--
-- Invariants:
--   I1  Append-only: observations, decisions, fills, evaluations and the audit log are never updated or
--       deleted (triggers below). Corrections are new rows that point at the row they supersede.
--   I2  Every row that could feed a decision carries t_avail, the earliest time it could have been known.
--       A decision at time t may read only rows with t_avail <= t (point-in-time correctness).
--   I3  CoinGecko data lives only in cg_observation, with an expiry. It is purged by a job, never joined
--       into durable tables except as derived features that name their source and expire with it.
--   I4  Every decision, including "no trade" and "rejected", is recorded with the features it saw.
--   I5  Every model, strategy and feature definition is versioned by content hash; nothing is edited in place.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO schema_meta VALUES ('schema_version', '1');

-- One process lifetime of the agent (or of a batch job). Everything it writes names it.
CREATE TABLE IF NOT EXISTS run (
  run_id        TEXT PRIMARY KEY,
  started_at    TEXT NOT NULL,
  ended_at      TEXT,
  git_commit    TEXT NOT NULL,
  git_dirty     INTEGER NOT NULL,
  config_hash   TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('observe','paper','replay','evaluate'))
);

-- Content-addressed blobs (full snapshots and deltas) live on disk under blobs/<sha256>; this is the index.
CREATE TABLE IF NOT EXISTS blob (
  hash          TEXT PRIMARY KEY,           -- sha256 of the stored bytes
  kind          TEXT NOT NULL CHECK (kind IN ('snapshot-full','snapshot-delta','certificate','artifact')),
  base_hash     TEXT REFERENCES blob(hash), -- for a delta: the keyframe it applies to
  bytes         INTEGER NOT NULL,
  created_at    TEXT NOT NULL
);

-- Every external read: chain or CoinGecko. Budget accounting and provenance hang off this.
CREATE TABLE IF NOT EXISTS source_read (
  read_id       TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES run(run_id),
  source        TEXT NOT NULL CHECK (source IN ('chain','coingecko')),
  endpoint      TEXT NOT NULL,              -- method or path, never a URL with a key
  requested_at  TEXT NOT NULL,
  completed_at  TEXT,
  slot          INTEGER,
  status        TEXT NOT NULL CHECK (status IN ('ok','error','rate-limited','skipped-budget')),
  bytes         INTEGER,
  cost_units    REAL,                       -- provider credits or 1 per call
  error         TEXT
);

-- One pool state observation, built from chain reads only.
CREATE TABLE IF NOT EXISTS observation (
  obs_id        TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES run(run_id),
  pool          TEXT NOT NULL,
  t_obs         TEXT NOT NULL,              -- read started (economic time of the state)
  t_avail       TEXT NOT NULL,              -- read completed: usable from here on
  slot_min      INTEGER NOT NULL,
  slot_max      INTEGER NOT NULL,
  snapshot_hash TEXT REFERENCES blob(hash),
  model_version TEXT NOT NULL,              -- e.g. 'dlmm-static-bin/1 partition=address unknown=fixed'
  solver_commit TEXT NOT NULL,
  quality_flags TEXT NOT NULL,              -- JSON array, collector vocabulary (share-mismatch, ...)
  tier          TEXT NOT NULL CHECK (tier IN ('research-valid','sensitivity-only','rejected','capture-error')),
  supersedes    TEXT REFERENCES observation(obs_id)
);
CREATE INDEX IF NOT EXISTS observation_pool_t ON observation(pool, t_avail);

-- CoinGecko data: ephemeral by design (API Terms 6.1.1 refresh within 24 h; 6.1.4 delete when access ends).
CREATE TABLE IF NOT EXISTS cg_observation (
  cg_id         TEXT PRIMARY KEY,
  read_id       TEXT NOT NULL REFERENCES source_read(read_id),
  subject       TEXT NOT NULL,              -- pool address or mint
  fetched_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,              -- fetched_at + 24 h at most
  payload       TEXT NOT NULL               -- JSON
);
CREATE INDEX IF NOT EXISTS cg_expiry ON cg_observation(expires_at);

-- Feature contracts (docs/agent/UNDERTOW-ARCHITECTURE.md §6). A definition never changes; a new version is a new row.
CREATE TABLE IF NOT EXISTS feature_def (
  feature_id    TEXT PRIMARY KEY,           -- name@version
  name          TEXT NOT NULL,
  version       INTEGER NOT NULL,
  code_hash     TEXT NOT NULL,
  contract      TEXT NOT NULL,              -- JSON: unit, source, availability rule, max staleness, range, null policy
  source_class  TEXT NOT NULL CHECK (source_class IN ('chain','derived','coingecko')),
  created_at    TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('active','deprecated')),
  UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS feature_value (
  obs_id        TEXT NOT NULL REFERENCES observation(obs_id),
  feature_id    TEXT NOT NULL REFERENCES feature_def(feature_id),
  value         REAL,
  missing       INTEGER NOT NULL DEFAULT 0, -- missing is a value, never silently 0
  t_avail       TEXT NOT NULL,              -- max of its inputs' t_avail
  expires_at    TEXT,                       -- set when any input is CoinGecko data
  PRIMARY KEY (obs_id, feature_id)
) WITHOUT ROWID;

-- Deterministic detectors flag anomalies; anomalies seed hypotheses.
CREATE TABLE IF NOT EXISTS anomaly (
  anomaly_id    TEXT PRIMARY KEY,
  detector      TEXT NOT NULL,              -- detector@version (a model_version row)
  pool          TEXT NOT NULL,
  obs_id        TEXT NOT NULL REFERENCES observation(obs_id),
  t_avail       TEXT NOT NULL,
  score         REAL NOT NULL,
  details       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hypothesis (
  hyp_id        TEXT PRIMARY KEY,
  created_at    TEXT NOT NULL,
  origin        TEXT NOT NULL CHECK (origin IN ('detector','llm-proposal','human','research-note')),
  anomaly_id    TEXT REFERENCES anomaly(anomaly_id),
  statement     TEXT NOT NULL,              -- plain sentence
  mechanism     TEXT NOT NULL,              -- why it might hold
  prediction    TEXT NOT NULL,              -- JSON: outcome variable, horizon, direction, minimum effect
  falsifier     TEXT NOT NULL,              -- what result rejects it
  prereg_hash   TEXT,                       -- sha256 of the frozen registration document
  status        TEXT NOT NULL CHECK (status IN ('proposed','registered','testing','rejected','supported','retired')),
  parent_hyp    TEXT REFERENCES hypothesis(hyp_id)
);

CREATE TABLE IF NOT EXISTS strategy (
  strategy_id   TEXT PRIMARY KEY,           -- name@version
  hyp_id        TEXT NOT NULL REFERENCES hypothesis(hyp_id),
  spec          TEXT NOT NULL,              -- JSON: universe, entry, exit, sizing, parameters
  code_hash     TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experiment (
  exp_id        TEXT PRIMARY KEY,
  hyp_id        TEXT NOT NULL REFERENCES hypothesis(hyp_id),
  design        TEXT NOT NULL,              -- JSON: arms, assignment rule, target n, stop rule, holdout window
  prereg_hash   TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  holdout_from  TEXT NOT NULL,              -- chronological holdout: rows with t_avail >= this are sealed
  status        TEXT NOT NULL CHECK (status IN ('registered','running','stopped','concluded','void'))
);

-- Every opportunity the policy considered, including the ones it did not take.
CREATE TABLE IF NOT EXISTS decision (
  decision_id   TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL REFERENCES run(run_id),
  exp_id        TEXT REFERENCES experiment(exp_id),
  strategy_id   TEXT REFERENCES strategy(strategy_id),
  obs_id        TEXT NOT NULL REFERENCES observation(obs_id),
  t_decision    TEXT NOT NULL,
  pool          TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('buy','sell')),
  size_quote    REAL NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('trade','no-trade','rejected')),
  propensity    REAL,                       -- probability the policy would trade here (for off-policy evaluation)
  features_hash TEXT NOT NULL,              -- hash of the exact feature vector used
  policy_id     TEXT NOT NULL               -- model_version that decided
);
CREATE INDEX IF NOT EXISTS decision_exp ON decision(exp_id, t_decision);

CREATE TABLE IF NOT EXISTS rejection (
  decision_id   TEXT PRIMARY KEY REFERENCES decision(decision_id),
  gate          TEXT NOT NULL CHECK (gate IN ('data-quality','liquidity','exit-quorum','risk-limit','budget','kill-switch','holdout-seal','duplicate')),
  detail        TEXT NOT NULL
);

-- Each decision fans out into simulated branches: the taken action, the sell-now control and counterfactuals.
-- For a seller task the control is an immediate sale of the whole size on the decision observation, not a
-- no-trade arm (agent/store migration 5 renamed it from 'no-trade-control').
CREATE TABLE IF NOT EXISTS branch (
  branch_id     TEXT PRIMARY KEY,
  decision_id   TEXT NOT NULL REFERENCES decision(decision_id),
  kind          TEXT NOT NULL CHECK (kind IN ('taken','sell-now-control','cf-size','cf-delay','cf-exit-rule','cf-worst-k')),
  params        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_fill (
  fill_id       TEXT PRIMARY KEY,
  branch_id     TEXT NOT NULL REFERENCES branch(branch_id),
  t_sim         TEXT NOT NULL,
  obs_id        TEXT NOT NULL REFERENCES observation(obs_id), -- the state it was filled against
  direction     TEXT NOT NULL CHECK (direction IN ('buy','sell')),
  qty_in        REAL NOT NULL,
  qty_out       REAL NOT NULL,
  avg_price     REAL NOT NULL,
  fee_paid      REAL NOT NULL,
  impact_bps    REAL NOT NULL,
  latency_ms    INTEGER NOT NULL,
  sim_version   TEXT NOT NULL,              -- agent/sim model and version
  stress        TEXT NOT NULL               -- JSON: withdrawals applied (k, which), or {}
);

CREATE TABLE IF NOT EXISTS paper_position (
  position_id   TEXT PRIMARY KEY,
  branch_id     TEXT NOT NULL REFERENCES branch(branch_id),
  opened_at     TEXT NOT NULL,
  closed_at     TEXT,
  pnl_quote     REAL,
  pnl_vs_control REAL,                      -- versus the decision's sell-now-control branch
  close_reason  TEXT
);

CREATE TABLE IF NOT EXISTS model_version (
  model_id      TEXT PRIMARY KEY,           -- name@version
  kind          TEXT NOT NULL CHECK (kind IN ('detector','ranker','policy','sim','feature-pipeline')),
  parent        TEXT REFERENCES model_version(model_id),
  artifact_hash TEXT NOT NULL,
  trained_from  TEXT,                       -- training window (t_avail)
  trained_to    TEXT,
  created_at    TEXT NOT NULL
);

-- Status is derived from promotion events, never stored on model_version (I5).
CREATE TABLE IF NOT EXISTS promotion (
  promotion_id  TEXT PRIMARY KEY,
  model_id      TEXT NOT NULL REFERENCES model_version(model_id),
  to_status     TEXT NOT NULL CHECK (to_status IN ('candidate','challenger','champion','retired','rolled-back')),
  criteria      TEXT NOT NULL,              -- promotion-criteria version
  eval_ids      TEXT NOT NULL,              -- JSON array
  decided_at    TEXT NOT NULL,
  decided_by    TEXT NOT NULL CHECK (decided_by IN ('gate','human')),
  replaces      TEXT REFERENCES model_version(model_id)
);

CREATE TABLE IF NOT EXISTS evaluation (
  eval_id       TEXT PRIMARY KEY,
  subject       TEXT NOT NULL,              -- model_id, strategy_id or exp_id
  kind          TEXT NOT NULL CHECK (kind IN ('walk-forward','cpcv','holdout','shadow','ope','sim-calibration')),
  window_from   TEXT NOT NULL,
  window_to     TEXT NOT NULL,
  data_hash     TEXT NOT NULL,              -- hash of the row set evaluated
  evaluator     TEXT NOT NULL,              -- evaluator code hash
  metrics       TEXT NOT NULL,              -- JSON: n, mean, sharpe, dsr, pbo, ...
  verdict       TEXT NOT NULL CHECK (verdict IN ('pass','fail','inconclusive')),
  created_at    TEXT NOT NULL
);

-- Kill switch and budgets.
CREATE TABLE IF NOT EXISTS control (key TEXT PRIMARY KEY, value TEXT NOT NULL, set_at TEXT NOT NULL, set_by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS budget_ledger (
  day           TEXT NOT NULL,
  resource      TEXT NOT NULL,              -- rpc-gpa, rpc-other, cg-calls, llm-tokens, cpu-ms, disk-bytes
  used          REAL NOT NULL,
  cap           REAL NOT NULL,
  PRIMARY KEY (day, resource)
);

-- Hash-chained audit log. hash = sha256(prev_hash || at || actor || action || entity || entity_id || payload_hash).
CREATE TABLE IF NOT EXISTS audit_log (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  actor         TEXT NOT NULL,
  action        TEXT NOT NULL,
  entity        TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  payload_hash  TEXT NOT NULL,
  prev_hash     TEXT NOT NULL,
  hash          TEXT NOT NULL
);

-- I1: append-only tables.
CREATE TRIGGER IF NOT EXISTS observation_no_update BEFORE UPDATE ON observation BEGIN SELECT RAISE(ABORT, 'observation is append-only'); END;
CREATE TRIGGER IF NOT EXISTS observation_no_delete BEFORE DELETE ON observation BEGIN SELECT RAISE(ABORT, 'observation is append-only'); END;
CREATE TRIGGER IF NOT EXISTS decision_no_update BEFORE UPDATE ON decision BEGIN SELECT RAISE(ABORT, 'decision is append-only'); END;
CREATE TRIGGER IF NOT EXISTS decision_no_delete BEFORE DELETE ON decision BEGIN SELECT RAISE(ABORT, 'decision is append-only'); END;
CREATE TRIGGER IF NOT EXISTS fill_no_update BEFORE UPDATE ON paper_fill BEGIN SELECT RAISE(ABORT, 'paper_fill is append-only'); END;
CREATE TRIGGER IF NOT EXISTS fill_no_delete BEFORE DELETE ON paper_fill BEGIN SELECT RAISE(ABORT, 'paper_fill is append-only'); END;
CREATE TRIGGER IF NOT EXISTS evaluation_no_update BEFORE UPDATE ON evaluation BEGIN SELECT RAISE(ABORT, 'evaluation is append-only'); END;
CREATE TRIGGER IF NOT EXISTS evaluation_no_delete BEFORE DELETE ON evaluation BEGIN SELECT RAISE(ABORT, 'evaluation is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS promotion_no_update BEFORE UPDATE ON promotion BEGIN SELECT RAISE(ABORT, 'promotion is append-only'); END;

-- I2 helper: the latest research-valid observation per pool as of a time (bind :as_of).
CREATE VIEW IF NOT EXISTS v_latest_valid AS
  SELECT o.* FROM observation o
  WHERE o.tier = 'research-valid'
    AND o.t_avail = (SELECT MAX(t_avail) FROM observation o2 WHERE o2.pool = o.pool AND o2.tier = 'research-valid');
