/**
 * Undertow experiment store on Node's built-in SQLite (node:sqlite, Node ≥ 22.13; this repo needs ≥ 24).
 * No dependency is added. One file, WAL mode, foreign keys on, migrations checked on every open.
 *
 * Guarantees (see SCHEMA.md):
 *   - every data row carries provenance (source, source_ref, read_at, slot, code_commit, run_id, ingested_at);
 *   - ingest is idempotent: storing the same read, feature value or report row again changes nothing;
 *   - fact tables are append-only (SQLite triggers); mutable rows change only through `update`, which logs
 *     the old and new values to audit_log;
 *   - `featuresAsOf` returns only values whose available_at is at or before the asked time.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MIGRATIONS, type Migration } from "./migrations.js";
import { canonicalJson, codeCommit, newRunId, REPO_ROOT, sha256 } from "./provenance.js";

export const DEFAULT_DB = path.join(REPO_ROOT, "agent", "data", "undertow.sqlite");
export const defaultDbPath = () => process.env.UNDERTOW_DB ?? DEFAULT_DB;

/** Provenance a caller supplies; code_commit and ingested_at are filled in. */
export interface Prov { source: string; source_ref?: string | null; read_at?: string | null; slot?: number | null; run_id?: string | null }

export interface ObservationInput extends Prov {
  kind: string;
  pool?: string | null;
  observed_at: string;
  available_at: string;
  key?: string;
  /** stored inline when small, else as a gzip blob; ignored when payload_ref is given */
  payload?: unknown;
  /** a committed file holding the payload (repo-relative) instead of a copy */
  payload_ref?: string | null;
  /** hash of the payload when it is not passed (e.g. sha256 of the referenced file) */
  content_hash?: string;
  summary?: Record<string, unknown> | null;
}

export interface FeatureRegistration {
  name: string;
  version: number;
  definition: string;
  unit: string;
  inputs: string[];
  params: unknown[];
  availability: string;
  latencyMs: number;
  /** source text of the compute function, hashed so a silent change of meaning is caught */
  computeSource: string;
  module: string;
}

export interface FeatureValueInput extends Prov {
  name: string;
  version: number;
  params_key?: string;
  pool?: string | null;
  observation_id?: number | null;
  value: number | null | unknown;
  inputs_at: string;
  available_at: string;
  computed_at?: string;
  input_obs?: number[];
}

/** Tables with rows that may change (status, exit fields). Every change goes through Store.update. */
const MUTABLE: Record<string, string[]> = {
  runs: ["id"], hypotheses: ["id", "version"], strategies: ["id", "version"], experiments: ["id"], paper_trades: ["id"],
};

const INLINE_MAX = 16_384;
const nowIso = () => new Date().toISOString();

function bindable(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || typeof v === "bigint" || v instanceof Uint8Array) return v;
  return canonicalJson(v);
}

export class Store {
  readonly db: DatabaseSync;
  readonly commit: string;
  private cols = new Map<string, Set<string>>();

  constructor(readonly file: string, opts: { commit?: string } = {}) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    if (file !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.commit = opts.commit ?? codeCommit();
    this.migrate(MIGRATIONS);
  }

  close() { this.db.close(); }

  /** Apply pending migrations; refuse to open if an applied one was edited. */
  migrate(migrations: Migration[]) {
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, code_commit TEXT NOT NULL)`);
    const applied = new Map((this.db.prepare("SELECT version, checksum FROM schema_migrations").all() as any[]).map((r) => [r.version, r.checksum]));
    for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
      // line endings normalized: a CRLF checkout (git autocrlf) must not look like an edited migration
      const sum = sha256(m.sql.replace(/\r\n/g, "\n"));
      if (applied.has(m.version)) {
        if (applied.get(m.version) !== sum) throw new Error(`migration ${m.version} (${m.name}) was edited after it was applied; add a new migration instead`);
        continue;
      }
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?, ?, ?)").run(m.version, m.name, sum, nowIso(), this.commit);
      });
    }
    this.cols.clear();
  }

  schemaVersion(): number {
    return (this.db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as any).v ?? 0;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private columns(table: string): Set<string> {
    let c = this.cols.get(table);
    if (!c) {
      c = new Set((this.db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as any[]).map((r) => r.name));
      if (!c.size) throw new Error(`no table ${table}`);
      this.cols.set(table, c);
    }
    return c;
  }

  private prov(p: Prov) {
    if (!p.source) throw new Error("provenance: source is required");
    return { source: p.source, source_ref: p.source_ref ?? null, read_at: p.read_at ?? null, slot: p.slot ?? null, code_commit: this.commit, run_id: p.run_id ?? null, ingested_at: nowIso() };
  }

  /**
   * Insert one row. Provenance columns are filled from `prov` when the table has them. With `ignoreDuplicate`
   * a uniqueness conflict leaves the existing row alone (idempotent ingest); other constraint failures still throw.
   */
  insert(table: string, row: Record<string, unknown>, prov?: Prov, opts: { ignoreDuplicate?: boolean } = {}) {
    const cols = this.columns(table);
    const full: Record<string, unknown> = { ...row, ...(prov && cols.has("code_commit") ? this.prov(prov) : {}) };
    for (const k of Object.keys(full)) if (!cols.has(k)) throw new Error(`${table} has no column ${k}`);
    const keys = Object.keys(full);
    const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})${opts.ignoreDuplicate ? " ON CONFLICT DO NOTHING" : ""}`;
    const r = this.db.prepare(sql).run(...keys.map((k) => bindable(full[k])));
    return { inserted: Number(r.changes) > 0, rowid: Number(r.lastInsertRowid) };
  }

  /** Change a mutable row; the old and new values go to audit_log in the same transaction. */
  update(table: keyof typeof MUTABLE, key: Record<string, string | number>, patch: Record<string, unknown>, reason: string, runId?: string) {
    const pk = MUTABLE[table];
    if (!pk) throw new Error(`${table} is not mutable`);
    const cols = this.columns(table);
    for (const k of Object.keys(patch)) if (!cols.has(k) || pk.includes(k)) throw new Error(`cannot update ${table}.${k}`);
    const where = pk.map((k) => `${k} = ?`).join(" AND ");
    const keyVals = pk.map((k) => { if (key[k] === undefined) throw new Error(`missing key ${k}`); return key[k]; });
    return this.tx(() => {
      const before = this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(...keyVals);
      if (!before) throw new Error(`${table} ${JSON.stringify(key)} not found`);
      const sets = Object.keys(patch);
      this.db.prepare(`UPDATE ${table} SET ${sets.map((k) => `${k} = ?`).join(", ")} WHERE ${where}`).run(...sets.map((k) => bindable(patch[k])), ...keyVals);
      const after = this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(...keyVals);
      this.insert("audit_log", { at: nowIso(), tbl: table, row_key: canonicalJson(key), action: "update", before_json: canonicalJson(before), after_json: canonicalJson(after), reason, run_id: runId ?? null, code_commit: this.commit });
      return after;
    });
  }

  /* ---------------- runs ---------------- */

  beginRun(kind: string, config: unknown = null, id = newRunId(kind)): string {
    this.insert("runs", { id, kind, started_at: nowIso(), status: "running", code_commit: this.commit, config_json: config === null ? null : canonicalJson(config) });
    return id;
  }

  endRun(id: string, status: "ok" | "stopped" | "killed" | "failed", summary: unknown = null) {
    this.update("runs", { id }, { status, ended_at: nowIso(), summary_json: summary === null ? null : canonicalJson(summary) }, `run ${status}`, id);
  }

  /* ---------------- blobs ---------------- */

  putBlob(value: unknown): string {
    const json = canonicalJson(value);
    const sha = sha256(json);
    this.insert("blobs", { sha256: sha, encoding: "gzip+json", bytes: zlib.gzipSync(json), size: Buffer.byteLength(json), created_at: nowIso() }, undefined, { ignoreDuplicate: true });
    return sha;
  }

  getBlob<T = any>(sha: string): T | null {
    const r = this.db.prepare("SELECT bytes FROM blobs WHERE sha256 = ?").get(sha) as any;
    return r ? JSON.parse(zlib.gunzipSync(r.bytes).toString("utf8")) : null;
  }

  /* ---------------- observations ---------------- */

  /** Store one read. Idempotent on (kind, pool, slot, observed_at, key). Returns the row id either way. */
  insertObservation(o: ObservationInput): { id: number; inserted: boolean } {
    if (Date.parse(o.available_at) < Date.parse(o.observed_at)) throw new Error("observation: available_at before observed_at");
    let payload_json: string | null = null, blob: string | null = null, hash = o.content_hash ?? null;
    if (!o.payload_ref && o.payload !== undefined) {
      const json = canonicalJson(o.payload);
      hash ??= sha256(json);
      if (json.length <= INLINE_MAX) payload_json = json;
      else blob = this.putBlob(o.payload);
    }
    if (!hash) throw new Error("observation: payload, or payload_ref with content_hash, is required");
    const row = {
      kind: o.kind, pool: o.pool ?? null, observed_at: o.observed_at, available_at: o.available_at, key: o.key ?? "",
      content_hash: hash, payload_json, blob_sha256: blob, payload_ref: o.payload_ref ?? null, summary_json: o.summary ?? null,
    };
    const r = this.insert("observations", row, o, { ignoreDuplicate: true });
    if (r.inserted) return { id: r.rowid, inserted: true };
    const existing = this.db.prepare(`SELECT id, content_hash FROM observations WHERE kind = ? AND ifnull(pool, '') = ? AND ifnull(slot, -1) = ? AND observed_at = ? AND key = ?`)
      .get(o.kind, o.pool ?? "", o.slot ?? -1, o.observed_at, o.key ?? "") as any;
    if (existing.content_hash !== hash) throw new Error(`observation ${existing.id} already stored with different content (${o.kind} ${o.pool ?? ""} ${o.observed_at})`);
    return { id: existing.id, inserted: false };
  }

  observationPayload<T = any>(id: number): T | null {
    const r = this.db.prepare("SELECT payload_json, blob_sha256, payload_ref FROM observations WHERE id = ?").get(id) as any;
    if (!r) return null;
    if (r.payload_json) return JSON.parse(r.payload_json);
    if (r.blob_sha256) return this.getBlob(r.blob_sha256);
    if (r.payload_ref) {
      const f = path.join(REPO_ROOT, r.payload_ref);
      const buf = fs.readFileSync(f);
      return JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(buf) : buf).toString("utf8"));
    }
    return null;
  }

  /* ---------------- features ---------------- */

  /**
   * Register a feature definition. Same name and version with the same definition hash: no-op. Same name and
   * version with a different hash: refused (bump the version). Returns the definition hash.
   */
  registerFeature(f: FeatureRegistration, prov: Prov): { hash: string; inserted: boolean } {
    const hash = sha256(canonicalJson({ definition: f.definition, unit: f.unit, inputs: f.inputs, params: f.params, availability: f.availability, latencyMs: f.latencyMs, compute: f.computeSource.replace(/\s+/g, " ") }));
    const ex = this.db.prepare("SELECT definition_hash FROM feature_registry WHERE name = ? AND version = ?").get(f.name, f.version) as any;
    if (ex) {
      if (ex.definition_hash !== hash) throw new Error(`feature ${f.name}@${f.version} changed without a version bump`);
      return { hash, inserted: false };
    }
    this.insert("feature_registry", {
      name: f.name, version: f.version, definition: f.definition, unit: f.unit, inputs_json: f.inputs, params_json: f.params,
      availability: f.availability, latency_ms: f.latencyMs, definition_hash: hash, module: f.module, registered_at: nowIso(),
    }, prov);
    return { hash, inserted: true };
  }

  insertFeature(v: FeatureValueInput): { id: number; inserted: boolean } {
    if (Date.parse(v.available_at) < Date.parse(v.inputs_at)) throw new Error(`feature ${v.name}: available_at before inputs_at`);
    const isNum = typeof v.value === "number" || v.value === null;
    const num = isNum ? (v.value as number | null) : null;
    const row = {
      name: v.name, version: v.version, params_key: v.params_key ?? "", pool: v.pool ?? null, observation_id: v.observation_id ?? null,
      value_num: num !== null && Number.isFinite(num) ? num : null, value_json: isNum ? (num !== null && !Number.isFinite(num) ? String(num) : null) : canonicalJson(v.value),
      inputs_at: v.inputs_at, available_at: v.available_at, computed_at: v.computed_at ?? nowIso(), input_obs_json: v.input_obs ?? null,
    };
    const r = this.insert("features", row, v, { ignoreDuplicate: true });
    if (r.inserted) return { id: r.rowid, inserted: true };
    const ex = this.db.prepare("SELECT id FROM features WHERE name = ? AND version = ? AND params_key = ? AND ifnull(pool, '') = ? AND inputs_at = ?")
      .get(v.name, v.version, v.params_key ?? "", v.pool ?? "", v.inputs_at) as any;
    return { id: ex.id, inserted: false };
  }

  /**
   * Point-in-time read: for each (name, version, params) the latest value of `pool` whose available_at ≤ asOf.
   * Nothing that became knowable after asOf is returned, whatever its inputs_at.
   */
  featuresAsOf(pool: string | null, asOf: string, names?: string[]) {
    const rows = this.db.prepare(`
      SELECT f.* FROM features f
      JOIN (SELECT name, version, params_key, max(available_at) AS at FROM features
            WHERE ifnull(pool, '') = ? AND available_at <= ? GROUP BY name, version, params_key) last
        ON f.name = last.name AND f.version = last.version AND f.params_key = last.params_key AND f.available_at = last.at
      WHERE ifnull(f.pool, '') = ? ORDER BY f.name, f.params_key`).all(pool ?? "", asOf, pool ?? "") as any[];
    return rows.filter((r) => !names || names.includes(r.name)).map((r) => ({
      ...r, value: r.value_num ?? (r.value_json === null ? null : r.value_json === "Infinity" || r.value_json === "-Infinity" || r.value_json === "NaN" ? Number(r.value_json) : JSON.parse(r.value_json)),
    }));
  }

  /* ---------------- experiments ---------------- */

  /**
   * Record one decision point and its counterfactual branches in one transaction. All branches share a
   * dependence group (the opportunity id unless given): they are one sample, not several.
   */
  addOpportunity(o: { id: string; experiment_id?: string | null; pool: string; decided_at: string; features: unknown; dependence_group?: string },
    branches: Array<{ id: string; kind: "immediate" | "delayed" | "no-trade" | "exit-variant"; params: unknown; is_control?: boolean }>, prov: Prov) {
    if (!branches.length) throw new Error("an opportunity needs at least one branch");
    return this.tx(() => {
      this.insert("opportunities", { id: o.id, experiment_id: o.experiment_id ?? null, pool: o.pool, decided_at: o.decided_at, features_json: o.features }, prov);
      for (const b of branches) {
        this.insert("branches", { id: b.id, opportunity_id: o.id, dependence_group: o.dependence_group ?? o.id, kind: b.kind, is_control: b.is_control ?? b.kind === "no-trade", params_json: b.params }, prov);
      }
      return { opportunity: o.id, branches: branches.length };
    });
  }

  /** Sample size of an experiment: independent dependence groups, and the dependent branches behind them. */
  sampleSize(experimentId: string): { groups: number; branches: number } {
    const r = this.db.prepare("SELECT count(*) AS groups, ifnull(sum(branches), 0) AS branches FROM branch_groups WHERE experiment_id = ?").get(experimentId) as any;
    return { groups: Number(r.groups), branches: Number(r.branches) };
  }

  /** Store an evaluation; n_groups and n_branches are taken from the experiment's branches, never from the caller. */
  addEvaluation(e: { experiment_id: string; model_version_id?: string | null; metric: string; value: number | null; ci_low?: number | null; ci_high?: number | null; method: string; window_start: string; window_end: string; notes?: string }, prov: Prov) {
    const n = this.sampleSize(e.experiment_id);
    return this.insert("evaluations", { ...e, model_version_id: e.model_version_id ?? null, ci_low: e.ci_low ?? null, ci_high: e.ci_high ?? null, notes: e.notes ?? null, n_groups: n.groups, n_branches: n.branches }, prov);
  }

  counts(): Record<string, number> {
    const tables = (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((r) => r.name);
    return Object.fromEntries(tables.map((t) => [t, Number((this.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as any).n)]));
  }
}

export const openStore = (file = defaultDbPath(), opts: { commit?: string } = {}) => new Store(file, opts);
