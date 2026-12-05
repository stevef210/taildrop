/**
 * The evaluator's own store: evaluation records and holdout seals/reads, in a SQLite file separate from the
 * ledger (the evaluator never writes the ledger). Every table is append-only (triggers), like the store's I1.
 *
 *   evaluations     one row per (policy, window, as-of): the full record as canonical JSON plus key columns
 *   holdout_seals   a window sealed at registration, before any outcome in it exists
 *   holdout_reads   the single read of a sealed window: PRIMARY KEY (holdout_id), so a second read is refused
 *                   by the database itself, not only by code (spec §8.4, Phase 6 "each holdout read exactly once")
 */
import { DatabaseSync } from "node:sqlite";
import { canonicalJson } from "./hash.js";
import type { EvaluationRecord, SealedHoldout } from "./evaluate.js";

const appendOnly = (t: string) => `
CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS evaluations (
  id            TEXT PRIMARY KEY,           -- eval:<hash of the record body>
  experiment_id TEXT NOT NULL,
  policy        TEXT NOT NULL,
  placebo       INTEGER NOT NULL CHECK (placebo IN (0,1)),
  window_kind   TEXT NOT NULL CHECK (window_kind IN ('development','holdout')),
  window_id     TEXT NOT NULL,
  window_start  TEXT NOT NULL,
  window_end    TEXT NOT NULL,
  as_of         TEXT NOT NULL,
  unit_kind     TEXT NOT NULL,
  n_units       INTEGER NOT NULL,           -- complete independence units: the sample size
  n_tasks       INTEGER NOT NULL,           -- tasks behind them (dependent)
  estimate_bps  REAL,
  cs_lo         REAL,
  cs_hi         REAL,
  coverage      REAL,
  verdict       TEXT NOT NULL,
  row_set_hash  TEXT NOT NULL,
  code_hash     TEXT NOT NULL,
  record_json   TEXT NOT NULL,
  written_at    TEXT NOT NULL,              -- wall clock of the write (not part of the record or its id)
  CHECK (n_units <= n_tasks OR n_tasks = 0)
);
CREATE TABLE IF NOT EXISTS holdout_seals (
  holdout_id    TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL,
  window_start  TEXT NOT NULL,
  window_end    TEXT NOT NULL,
  sealed_at     TEXT NOT NULL,              -- must be before window_start: sealed before any outcome exists
  CHECK (sealed_at <= window_start AND window_start < window_end)
);
CREATE TABLE IF NOT EXISTS holdout_reads (
  holdout_id    TEXT PRIMARY KEY REFERENCES holdout_seals(holdout_id),
  read_at       TEXT NOT NULL,              -- the evaluation's as-of time
  code_hash     TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('read','failed')),
  written_at    TEXT NOT NULL
);
${["evaluations", "holdout_seals", "holdout_reads"].map(appendOnly).join("\n")}
`;

export class HoldoutAlreadyRead extends Error {}

export class RecordStore {
  readonly db: DatabaseSync;
  constructor(file: string, private readonly now: () => string = () => new Date().toISOString()) {
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }

  /** Write one evaluation record. The same record (same id) twice is a no-op; anything else is append-only. */
  write(r: EvaluationRecord): boolean {
    const exists = this.db.prepare("SELECT 1 FROM evaluations WHERE id = ?").get(r.id);
    if (exists) return false;
    this.db.prepare(`INSERT INTO evaluations (id, experiment_id, policy, placebo, window_kind, window_id, window_start, window_end, as_of, unit_kind,
      n_units, n_tasks, estimate_bps, cs_lo, cs_hi, coverage, verdict, row_set_hash, code_hash, record_json, written_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      r.id, r.experimentId, r.policy, r.placebo ? 1 : 0, r.window.kind, r.window.id, r.window.start, r.window.end, r.asOf, r.units.kind,
      r.units.complete, r.units.tasks, r.estimate.unitWeightedBps, finite(r.intervals.cs?.lo), finite(r.intervals.cs?.hi), r.missing.coverage,
      r.verdict, r.rowSetHash, r.codeHash, canonicalJson(r), this.now());
    return true;
  }

  /** Seal a holdout window. It must be sealed before it starts. */
  seal(h: SealedHoldout, sealedAt: string) {
    this.db.prepare("INSERT INTO holdout_seals (holdout_id, experiment_id, window_start, window_end, sealed_at) VALUES (?,?,?,?,?)").run(h.id, h.experimentId, h.start, h.end, sealedAt);
  }
  seals(): SealedHoldout[] {
    return (this.db.prepare("SELECT holdout_id, experiment_id, window_start, window_end FROM holdout_seals ORDER BY holdout_id").all() as any[])
      .map((r) => ({ id: r.holdout_id, experimentId: r.experiment_id, start: r.window_start, end: r.window_end }));
  }
  reads(): Array<{ holdout_id: string; read_at: string; code_hash: string; status: string }> {
    return this.db.prepare("SELECT holdout_id, read_at, code_hash, status FROM holdout_reads ORDER BY holdout_id").all() as any;
  }

  /**
   * Open a sealed holdout for its one reading. Logs the read first (in a transaction with `evaluate`), so a crash
   * mid-evaluation still counts as the read. A second call throws HoldoutAlreadyRead.
   */
  readHoldoutOnce<T>(holdoutId: string, asOf: string, codeHash: string, evaluate: (h: SealedHoldout) => T): T {
    const h = this.seals().find((s) => s.id === holdoutId);
    if (!h) throw new Error(`holdout ${holdoutId} is not sealed`);
    if (asOf < h.end) throw new Error(`holdout ${holdoutId} ends ${h.end}; it cannot be read at ${asOf}`);
    if (this.db.prepare("SELECT 1 FROM holdout_reads WHERE holdout_id = ?").get(holdoutId)) throw new HoldoutAlreadyRead(`holdout ${holdoutId} has already been read`);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("INSERT INTO holdout_reads (holdout_id, read_at, code_hash, status, written_at) VALUES (?,?,?,?,?)").run(holdoutId, asOf, codeHash, "read", this.now());
      const result = evaluate(h);
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      // the read row is committed even if the evaluation fails: an attempted read is a read
      this.db.exec("ROLLBACK");
      this.db.prepare("INSERT INTO holdout_reads (holdout_id, read_at, code_hash, status, written_at) VALUES (?,?,?,?,?)").run(holdoutId, asOf, codeHash, "failed", this.now());
      throw e;
    }
  }
}

const finite = (x: number | undefined | null) => (x === undefined || x === null || !Number.isFinite(x) ? null : x);
