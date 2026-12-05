/**
 * Undertow experiment store on Node's built-in SQLite (node:sqlite, Node ≥ 22.13; this repo needs ≥ 24).
 * No dependency is added. One file, WAL mode, foreign keys on, migrations checked on every open.
 *
 * Guarantees (see SCHEMA.md):
 *   - every data row carries provenance (source, source_ref, read_at, slot, code_commit, run_id, ingested_at);
 *   - ingest is idempotent: storing the same read, feature value or report row again changes nothing;
 *   - fact tables are append-only (SQLite triggers); mutable rows change only through `update`;
 *   - audit_log is a sha256 hash chain: every update, run start and end, purge, and batch of append-only rows
 *     (with a digest of those rows) is one link; `verifyAudit` checks the chain and the digests;
 *   - CoinGecko data and values derived from it are kept at most 24 h (API Terms 6.1.1, 6.2, 6.1.4) and `purge`
 *     deletes them; the observation keeps its identity, hash and a tombstone;
 *   - `featuresAsOf` returns only values whose available_at is at or before the asked time.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { MIGRATIONS, type Migration } from "./migrations.js";
import { canonicalJson, codeCommit, newRunId, REPO_ROOT, sha256 } from "./provenance.js";
import { applyDelta, DELTA_CODEC, type SnapshotDelta } from "./snapshot-codec.js";
import { BRANCH_KINDS, CONTROL_KIND, GATES, type BranchKind, type LedgerDecision, type LedgerOutcome, type LedgerRejection, type LedgerTick } from "./ledger.js";

export const DEFAULT_DB = path.join(REPO_ROOT, "agent", "data", "undertow.sqlite");
export const defaultDbPath = () => process.env.UNDERTOW_DB ?? DEFAULT_DB;

/** CoinGecko API Terms 6.1.1: cached CoinGecko data is refreshed (here: deleted) at least every 24 h. */
export const CG_RETENTION_MS = 24 * 3_600_000;
export const cgExpiry = (fetchedAt: string) => new Date(Date.parse(fetchedAt) + CG_RETENTION_MS).toISOString();

/** Provenance a caller supplies; code_commit and ingested_at are filled in. */
export interface Prov { source: string; source_ref?: string | null; read_at?: string | null; slot?: number | null; run_id?: string | null }

/** Payload kept only until expiresAt, in a deletable table. */
export interface Retention { kind: "coingecko"; fetchedAt: string; expiresAt: string }

export interface ObservationInput extends Prov {
  kind: string;
  pool?: string | null;
  observed_at: string;
  available_at: string;
  key?: string;
  /** stored inline when small, else as a gzip blob; ignored when payload_ref is given */
  payload?: unknown;
  /** a committed file holding the payload (repo-relative, optionally "#/json/pointer") instead of a copy */
  payload_ref?: string | null;
  /** hash of the payload when it is not passed, or of the full payload when payload is a delta */
  content_hash?: string;
  summary?: Record<string, unknown> | null;
  /** CoinGecko data: the payload goes to ephemeral_payloads (not at all if already expired) */
  retention?: Retention | null;
  /** "snapshot-delta/1": payload is { base: observation id, delta } */
  payload_codec?: string | null;
  quality_tier?: string | null;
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
  /** the feature's contract (agent/observe/contract.ts); stored once per version in feature_contracts */
  contract?: Record<string, unknown>;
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
  /** set for values that read CoinGecko data: deleted by purge after this time */
  expires_at?: string | null;
  /** contract invariants the value broke (kept with the value, never silently fixed) */
  quality_flags?: string[] | null;
}

/** Tables with rows that may change (status, exit fields). Every change goes through Store.update. */
const MUTABLE: Record<string, string[]> = {
  runs: ["id"], hypotheses: ["id", "version"], strategies: ["id", "version"], experiments: ["id"], paper_trades: ["id"],
};
/** Append-only tables whose new rows are covered by an audit batch digest. */
export const DIGESTED = ["observations", "features", "feature_registry", "feature_contracts", "rejections", "evaluations", "promotions",
  "ticks", "decisions", "decision_outcomes", "opportunities", "branches",
  "anomalies", "hypothesis_drafts", "hypothesis_registry", "hypothesis_events"] as const;
/** rows written before the migration that put a table under the audit chain: adopted by one batch at that migration */
const ADOPT_AT: Record<number, readonly string[]> = { 2: DIGESTED, 4: ["opportunities", "branches"] };

const INLINE_MAX = 16_384;
const nowIso = () => new Date().toISOString();
const GENESIS = "undertow-audit-genesis";

function bindable(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || typeof v === "bigint" || v instanceof Uint8Array) return v;
  return canonicalJson(v);
}

/** [[a, b], …] inclusive ranges of sorted ids */
export function toRanges(ids: number[]): Array<[number, number]> {
  const s = [...new Set(ids)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const id of s) { const last = out.at(-1); if (last && id === last[1] + 1) last[1] = id; else out.push([id, id]); }
  return out;
}
const fromRanges = (r: Array<[number, number]>) => r.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));

export interface AuditEntry { tbl: string; row_key: string; action: string; before?: unknown; after?: unknown; reason?: string | null; run_id?: string | null; digest?: unknown }

export class Store {
  readonly db: DatabaseSync;
  readonly commit: string;
  private cols = new Map<string, Set<string>>();
  /** rowids of append-only rows written since the last audit batch */
  private pending = new Map<string, number[]>();

  /** `migrations` is for tests that need an older schema (default: all of them) */
  constructor(readonly file: string, opts: { commit?: string; migrations?: Migration[] } = {}) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // recursive_triggers: SQLite fires DELETE triggers on rows that INSERT OR REPLACE removes only with it on; without
    // it a REPLACE would silently rewrite an append-only row (audit_log included) past its no-delete guard
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA recursive_triggers = ON;");
    if (file !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.commit = opts.commit ?? codeCommit();
    this.migrate(opts.migrations ?? MIGRATIONS);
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
        if (ADOPT_AT[m.version]) {
          // 2: the audit chain starts here, its first link covers every append-only row written before it.
          // 4: opportunities and branches become append-only and digested; their earlier rows are adopted.
          this.cols.clear();
          for (const t of ADOPT_AT[m.version]) {
            if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue; // added by a later migration
            if (m.version === 2 && ADOPT_AT[4].includes(t)) continue; // digested from migration 4 on
            const ids = (this.db.prepare(`SELECT rowid AS id FROM ${t}`).all() as any[]).map((x) => x.id as number);
            if (ids.length) this.pending.set(t, ids);
          }
          if (this.pending.size) this.auditBatch(`migration-${m.version}-adopt`, { reason: m.version === 2 ? "rows written before the audit chain existed" : "rows written before these tables were digested" });
        }
      });
    }
    this.cols.clear();
  }

  schemaVersion(): number {
    return (this.db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as any).v ?? 0;
  }

  private depth = 0;
  /** Transaction; nested calls join the outer one. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) { this.depth++; try { return fn(); } finally { this.depth--; } }
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    const saved = new Map([...this.pending].map(([k, v]) => [k, [...v]]));
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      this.pending = saved;
      throw e;
    } finally {
      this.depth = 0;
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
    const inserted = Number(r.changes) > 0;
    const rowid = Number(r.lastInsertRowid);
    if (inserted && (DIGESTED as readonly string[]).includes(table)) {
      let l = this.pending.get(table);
      if (!l) this.pending.set(table, (l = []));
      l.push(rowid);
    }
    if (inserted && table in MUTABLE) {
      const pk = MUTABLE[table];
      this.appendAudit({ tbl: table, row_key: canonicalJson(Object.fromEntries(pk.map((k) => [k, full[k]]))), action: "insert", after: full, run_id: (full.run_id as string) ?? (table === "runs" ? (full.id as string) : null) });
    }
    return { inserted, rowid };
  }

  /** Change a mutable row; the old and new values go to the audit chain in the same transaction. */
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
      this.appendAudit({ tbl: table, row_key: canonicalJson(key), action: "update", before, after, reason, run_id: runId ?? null });
      return after;
    });
  }

  /* ---------------- audit chain ---------------- */

  private static auditHash(prev: string, r: Record<string, unknown>) {
    return sha256(prev + "\n" + canonicalJson({ at: r.at, tbl: r.tbl, row_key: r.row_key, action: r.action, before_json: r.before_json, after_json: r.after_json, reason: r.reason, run_id: r.run_id, code_commit: r.code_commit, digest_json: r.digest_json }));
  }

  /** Append one link to the audit hash chain. */
  appendAudit(e: AuditEntry): string {
    // under the write lock: two processes must not both extend the chain from the same link
    return this.tx(() => this.appendAuditLocked(e));
  }

  private appendAuditLocked(e: AuditEntry): string {
    const prev = (this.db.prepare("SELECT hash FROM audit_log WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1").get() as any)?.hash ?? GENESIS;
    const row: Record<string, unknown> = {
      at: nowIso(), tbl: e.tbl, row_key: e.row_key, action: e.action,
      before_json: e.before === undefined ? null : canonicalJson(e.before), after_json: e.after === undefined ? null : canonicalJson(e.after),
      reason: e.reason ?? null, run_id: e.run_id ?? null, code_commit: this.commit, digest_json: e.digest === undefined ? null : canonicalJson(e.digest),
    };
    row.prev_hash = prev;
    row.hash = Store.auditHash(prev, row);
    const keys = Object.keys(row);
    this.db.prepare(`INSERT INTO audit_log (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...keys.map((k) => bindable(row[k])));
    return row.hash as string;
  }

  /** Digest of append-only rows by rowid. Features with an expiry (purgeable) are counted, not hashed. */
  private digestRows(table: string, ids: number[]) {
    const ranges = toRanges(ids);
    const rows = fromRanges(ranges).map((id) => this.db.prepare(`SELECT * FROM ${table} WHERE rowid = ?`).get(id) as any).filter(Boolean);
    const permanent = table === "features" ? rows.filter((r) => r.expires_at === null) : rows;
    // null columns are left out, so a later migration adding a nullable column does not change old digests
    const rowHash = (r: any) => sha256(canonicalJson(Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null))));
    return { ranges, count: ids.length, expiring: rows.length - permanent.length, digest: sha256(permanent.map(rowHash).join("\n")) };
  }

  /** Close the current write batch: one audit link with a digest of every append-only row written since the last one. */
  auditBatch(action: string, info: { run_id?: string | null; reason?: string; summary?: unknown } = {}) {
    return this.tx(() => {
      const tables: Record<string, unknown> = {};
      for (const [t, ids] of this.pending) if (ids.length) tables[t] = this.digestRows(t, ids);
      this.pending.clear();
      return this.appendAudit({ tbl: "*", row_key: action, action: "batch", reason: info.reason ?? null, run_id: info.run_id ?? null, digest: { tables, summary: info.summary ?? null } });
    });
  }

  /**
   * Check the audit chain: every link's prev_hash is the previous link's hash, every hash recomputes, and every
   * batch digest still matches the rows it covers (purged features excepted: they are counted, not hashed).
   * Also reports append-only rows not covered by any batch (e.g. a run that died mid-cycle).
   */
  verifyAudit() {
    const problems: string[] = [];
    let prev = GENESIS, links = 0, legacy = 0, digests = 0;
    const covered = new Map<string, Set<number>>();
    for (const r of this.db.prepare("SELECT * FROM audit_log ORDER BY id").all() as any[]) {
      if (r.hash === null) {
        // rows from before migration 2 have no hash; one after the chain started would hide a link (e.g. the head)
        if (links) problems.push(`audit ${r.id}: link without a hash after the chain started`);
        legacy++; continue;
      }
      links++;
      if (r.prev_hash !== prev) problems.push(`audit ${r.id}: prev_hash does not match link before it`);
      if (Store.auditHash(r.prev_hash, r) !== r.hash) problems.push(`audit ${r.id}: hash does not recompute (row edited)`);
      prev = r.hash;
      if (r.action === "batch" && r.digest_json) {
        const d = JSON.parse(r.digest_json);
        for (const [t, x] of Object.entries<any>(d.tables ?? {})) {
          digests++;
          const ids = fromRanges(x.ranges);
          let set = covered.get(t); if (!set) covered.set(t, (set = new Set())); for (const id of ids) set.add(id);
          const now = this.digestRows(t, ids);
          if (now.digest !== x.digest) problems.push(`audit ${r.id}: ${t} rows ${JSON.stringify(x.ranges)} changed since the batch`);
          if (now.expiring > x.expiring) problems.push(`audit ${r.id}: ${t} has more expiring rows than recorded`);
        }
      }
    }
    const uncovered: Record<string, number> = {};
    for (const t of DIGESTED) {
      if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) continue; // a store opened at an older migration
      const set = covered.get(t) ?? new Set();
      const all = (this.db.prepare(`SELECT rowid AS id FROM ${t}`).all() as any[]).map((x) => x.id);
      const n = all.filter((id) => !set.has(id)).length;
      if (n) uncovered[t] = n;
    }
    return { ok: problems.length === 0, links, legacyRows: legacy, digests, problems, uncovered, head: prev };
  }

  /* ---------------- runs ---------------- */

  beginRun(kind: string, config: unknown = null, id = newRunId(kind)): string {
    this.insert("runs", { id, kind, started_at: nowIso(), status: "running", code_commit: this.commit, config_json: config === null ? null : canonicalJson(config) });
    return id;
  }

  endRun(id: string, status: "ok" | "stopped" | "killed" | "failed", summary: unknown = null) {
    this.auditBatch("run-end", { run_id: id, reason: status });
    this.update("runs", { id }, { status, ended_at: nowIso(), summary_json: summary === null ? null : canonicalJson(summary) }, `run ${status}`, id);
  }

  /* ---------------- daily budget ledger ---------------- */

  ledgerAdd(day: string, counter: string, n: number) {
    if (!(n > 0)) return;
    this.db.prepare(`INSERT INTO budget_ledger (day, counter, n, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (day, counter) DO UPDATE SET n = n + excluded.n, updated_at = excluded.updated_at`).run(day, counter, n, nowIso());
  }

  /** Keep the day's maximum of a counter (e.g. the longest run of consecutive 429s). */
  ledgerMax(day: string, counter: string, n: number) {
    if (!(n > 0)) return;
    this.db.prepare(`INSERT INTO budget_ledger (day, counter, n, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (day, counter) DO UPDATE SET n = max(n, excluded.n), updated_at = excluded.updated_at`).run(day, counter, n, nowIso());
  }

  ledger(day: string): Record<string, number> {
    return Object.fromEntries((this.db.prepare("SELECT counter, n FROM budget_ledger WHERE day = ?").all(day) as any[]).map((r) => [r.counter, Number(r.n)]));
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
  insertObservation(o: ObservationInput, now = Date.now()): { id: number; inserted: boolean } {
    if (Date.parse(o.available_at) < Date.parse(o.observed_at)) throw new Error("observation: available_at before observed_at");
    if (o.payload_codec && o.payload_codec !== DELTA_CODEC) throw new Error(`unknown payload codec ${o.payload_codec}`);
    if (o.payload_codec && !o.content_hash) throw new Error("a delta observation needs the full payload's content_hash");
    let payload_json: string | null = null, blob: string | null = null, hash = o.content_hash ?? null, ephemeral: string | null = null;
    if (!o.payload_ref && o.payload !== undefined) {
      const json = canonicalJson(o.payload);
      hash ??= sha256(json);
      if (o.retention) ephemeral = Date.parse(o.retention.expiresAt) > now ? json : null;
      else if (json.length <= INLINE_MAX) payload_json = json;
      else blob = this.putBlob(o.payload);
    }
    if (!hash) throw new Error("observation: payload, or payload_ref with content_hash, is required");
    const row = {
      kind: o.kind, pool: o.pool ?? null, observed_at: o.observed_at, available_at: o.available_at, key: o.key ?? "",
      content_hash: hash, payload_json, blob_sha256: blob, payload_ref: o.payload_ref ?? null, summary_json: o.summary ?? null,
      retention: o.retention?.kind ?? null, expires_at: o.retention?.expiresAt ?? null, payload_codec: o.payload_codec ?? null, quality_tier: o.quality_tier ?? null,
    };
    return this.tx(() => {
      const r = this.insert("observations", row, o, { ignoreDuplicate: true });
      if (r.inserted) {
        if (ephemeral !== null) this.insert("ephemeral_payloads", { observation_id: r.rowid, retention: o.retention!.kind, payload_json: ephemeral, fetched_at: o.retention!.fetchedAt, expires_at: o.retention!.expiresAt });
        return { id: r.rowid, inserted: true };
      }
      const existing = this.db.prepare(`SELECT id, content_hash FROM observations WHERE kind = ? AND ifnull(pool, '') = ? AND ifnull(slot, -1) = ? AND observed_at = ? AND key = ?`)
        .get(o.kind, o.pool ?? "", o.slot ?? -1, o.observed_at, o.key ?? "") as any;
      if (existing.content_hash !== hash) throw new Error(`observation ${existing.id} already stored with different content (${o.kind} ${o.pool ?? ""} ${o.observed_at})`);
      return { id: existing.id as number, inserted: false };
    });
  }

  /**
   * The observation's payload: inline, blob, committed file (optionally a "#/a/0/b" pointer into it), ephemeral
   * (null once purged), or a snapshot rebuilt from its keyframe and deltas (checked against content_hash).
   */
  observationPayload<T = any>(id: number): T | null {
    const r = this.db.prepare("SELECT payload_json, blob_sha256, payload_ref, retention, payload_codec, content_hash FROM observations WHERE id = ?").get(id) as any;
    if (!r) return null;
    let p: any = null;
    if (r.retention) {
      const e = this.db.prepare("SELECT payload_json FROM ephemeral_payloads WHERE observation_id = ?").get(id) as any;
      return e ? JSON.parse(e.payload_json) : null;
    }
    if (r.payload_json) p = JSON.parse(r.payload_json);
    else if (r.blob_sha256) p = this.getBlob(r.blob_sha256);
    else if (r.payload_ref) {
      const [file, pointer] = String(r.payload_ref).split("#");
      const f = path.join(REPO_ROOT, file);
      const buf = fs.readFileSync(f);
      p = JSON.parse((f.endsWith(".gz") ? zlib.gunzipSync(buf) : buf).toString("utf8"));
      if (pointer) for (const seg of pointer.split("/").filter(Boolean)) p = p?.[/^\d+$/.test(seg) && Array.isArray(p) ? Number(seg) : seg];
    }
    if (p && r.payload_codec === DELTA_CODEC) {
      const base = this.observationPayload(p.base);
      if (!base) throw new Error(`observation ${id}: delta base ${p.base} has no payload`);
      p = applyDelta(base, p.delta as SnapshotDelta);
      if (sha256(canonicalJson(p)) !== r.content_hash) throw new Error(`observation ${id}: rebuilt snapshot does not match its content hash`);
    }
    return p;
  }

  /* ---------------- CoinGecko retention ---------------- */

  /**
   * Delete CoinGecko payloads and CoinGecko-derived feature values past their expiry (or all of them with
   * `all`, for the end of API access, Terms 6.1.4). Leaves a purges row, a tombstone per payload and an audit link.
   */
  purge(opts: { now?: number; all?: boolean; run_id?: string | null } = {}) {
    // the purge's own time (its `now`): purges.at and the tombstones' purged_at say when it ran, so purge latency
    // (purged_at - expires_at) reads on one clock in production and in tests that pass a clock
    const cutoff = new Date(opts.now ?? Date.now()).toISOString();
    return this.tx(() => {
      const where = opts.all ? "1 = 1" : "expires_at <= ?";
      const args = opts.all ? [] : [cutoff];
      const payloads = (this.db.prepare(`SELECT observation_id FROM ephemeral_payloads WHERE ${where}`).all(...args) as any[]).map((x) => x.observation_id as number);
      const features = Number((this.db.prepare(`SELECT count(*) AS n FROM features WHERE expires_at IS NOT NULL AND ${where}`).get(...args) as any).n);
      const scope = opts.all ? "all-coingecko" : "expired";
      const p = this.insert("purges", { at: cutoff, scope, cutoff: opts.all ? null : cutoff, payloads_deleted: payloads.length, features_deleted: features, run_id: opts.run_id ?? null, code_commit: this.commit });
      const at = cutoff;
      for (const id of payloads) {
        this.insert("purged_payloads", { observation_id: id, purge_id: p.rowid, purged_at: at }, undefined, { ignoreDuplicate: true });
        this.db.prepare("DELETE FROM ephemeral_payloads WHERE observation_id = ?").run(id);
      }
      this.db.prepare(`DELETE FROM features WHERE expires_at IS NOT NULL AND ${where}`).run(...args);
      this.appendAudit({ tbl: "*", row_key: `purge-${p.rowid}`, action: "purge", reason: scope, run_id: opts.run_id ?? null, digest: { cutoff: opts.all ? null : cutoff, payloads: toRanges(payloads), features } });
      return { purgeId: p.rowid, scope, payloads: payloads.length, features };
    });
  }

  /* ---------------- features ---------------- */

  /**
   * Register a feature definition. Same name and version with the same definition hash: no-op. Same name and
   * version with a different hash: refused (bump the version). Returns the definition hash.
   */
  registerFeature(f: FeatureRegistration, prov: Prov): { hash: string; inserted: boolean } {
    const hash = sha256(canonicalJson({ definition: f.definition, unit: f.unit, inputs: f.inputs, params: f.params, availability: f.availability, latencyMs: f.latencyMs, compute: f.computeSource.replace(/\s+/g, " ") }));
    const ex = this.db.prepare("SELECT definition_hash FROM feature_registry WHERE name = ? AND version = ?").get(f.name, f.version) as any;
    if (ex && ex.definition_hash !== hash) throw new Error(`feature ${f.name}@${f.version} changed without a version bump`);
    return this.tx(() => {
      if (!ex) {
        this.insert("feature_registry", {
          name: f.name, version: f.version, definition: f.definition, unit: f.unit, inputs_json: f.inputs, params_json: f.params,
          availability: f.availability, latency_ms: f.latencyMs, definition_hash: hash, module: f.module, registered_at: nowIso(),
        }, prov);
      }
      if (f.contract) {
        // versions registered before contracts existed get theirs on first registration; a changed contract needs a new version
        const ch = sha256(canonicalJson(f.contract));
        const c = this.db.prepare("SELECT contract_hash FROM feature_contracts WHERE name = ? AND version = ?").get(f.name, f.version) as any;
        if (c && c.contract_hash !== ch) throw new Error(`feature ${f.name}@${f.version}: contract changed without a version bump`);
        if (!c) this.insert("feature_contracts", { name: f.name, version: f.version, contract_hash: ch, contract_json: canonicalJson(f.contract) }, prov);
      }
      return { hash, inserted: !ex };
    });
  }

  insertFeature(v: FeatureValueInput, now = Date.now()): { id: number; inserted: boolean } {
    if (Date.parse(v.available_at) < Date.parse(v.inputs_at)) throw new Error(`feature ${v.name}: available_at before inputs_at`);
    if (v.expires_at && Date.parse(v.expires_at) <= now) throw new Error(`feature ${v.name}: already past its CoinGecko retention (${v.expires_at})`);
    const isNum = typeof v.value === "number" || v.value === null;
    const num = isNum ? (v.value as number | null) : null;
    const row = {
      name: v.name, version: v.version, params_key: v.params_key ?? "", pool: v.pool ?? null, observation_id: v.observation_id ?? null,
      value_num: num !== null && Number.isFinite(num) ? num : null, value_json: isNum ? (num !== null && !Number.isFinite(num) ? String(num) : null) : canonicalJson(v.value),
      inputs_at: v.inputs_at, available_at: v.available_at, computed_at: v.computed_at ?? nowIso(), input_obs_json: v.input_obs ?? null, expires_at: v.expires_at ?? null,
      quality_flags: v.quality_flags?.length ? canonicalJson(v.quality_flags) : null,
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

  /* ---------------- experiment ledger (migration 4) ---------------- */

  /**
   * Pre-register an experiment (idempotent). The same id with a different design is refused: a design changes by a
   * new experiment id, never in place.
   */
  registerExperiment(e: { id: string; design: unknown; hypothesis_id?: string | null; hypothesis_version?: number | null; strategy_id?: string | null; strategy_version?: number | null }, prov: Prov) {
    const hash = sha256(canonicalJson(e.design));
    const ex = this.db.prepare("SELECT design_hash FROM experiments WHERE id = ?").get(e.id) as any;
    if (ex) { if (ex.design_hash !== hash) throw new Error(`experiment ${e.id} is registered with a different design`); return { inserted: false }; }
    this.insert("experiments", {
      id: e.id, hypothesis_id: e.hypothesis_id ?? null, hypothesis_version: e.hypothesis_version ?? null, strategy_id: e.strategy_id ?? null, strategy_version: e.strategy_version ?? null,
      design_json: canonicalJson(e.design), design_hash: hash, status: "registered", registered_at: nowIso(),
    }, prov);
    return { inserted: true };
  }

  /** One runner tick: the ordered candidates and strategies it decides for. */
  addTick(t: LedgerTick, prov: Prov) {
    if (!t.run_id) throw new Error(`tick ${t.id}: run_id is required`);
    this.insert("ticks", { id: t.id, tick_at: t.tick_at, candidates_json: canonicalJson(t.candidates), strategies_json: canonicalJson(t.strategies), kill_switch: t.kill_switch }, { ...prov, run_id: t.run_id });
  }

  /**
   * One decision, in one transaction with its rejection (rejected decisions only, gate = failing[0]) and, optionally,
   * its outcome. The (tick, strategy, candidate) is decided once: a second decision is refused by the store.
   */
  addDecision(d: LedgerDecision, extra: { rejection?: LedgerRejection | null; outcome?: LedgerOutcome | null } = {}, prov: Prov) {
    const r = extra.rejection ?? null;
    if ((d.action === "rejected") !== (r !== null)) throw new Error(`decision ${d.id}: a rejection row goes with, and only with, a rejected decision`);
    if (r) {
      if (r.decision_id !== d.id) throw new Error(`decision ${d.id}: rejection is for ${r.decision_id}`);
      if (!r.failing.length || r.failing.some((g) => !(GATES as readonly string[]).includes(g))) throw new Error(`decision ${d.id}: failing gates must be §7.3 gates, at least one`);
      if (r.gate !== r.failing[0]) throw new Error(`decision ${d.id}: gate ${r.gate} is not the first failing gate ${r.failing[0]}`);
    }
    if (d.action === "taken" && !(d.propensity !== null && d.propensity > 0 && d.propensity <= 1)) throw new Error(`decision ${d.id}: a taken decision needs a propensity in (0, 1]`);
    // the pair must be one its tick decides for: with UNIQUE (tick, strategy, candidate) this makes ledger_tick_gaps'
    // count check exact (a full count can only be the tick's own pairs)
    const tk = this.db.prepare("SELECT strategies_json, candidates_json FROM ticks WHERE id = ?").get(d.tick_id) as any;
    if (tk && (!(JSON.parse(tk.strategies_json) as string[]).includes(d.strategy) || !(JSON.parse(tk.candidates_json) as string[]).includes(d.candidate_key)))
      throw new Error(`decision ${d.id}: (${d.strategy}, ${d.candidate_key}) is not one of tick ${d.tick_id}'s strategies × candidates`);
    const [sid, sver] = splitStrategy(d.strategy);
    return this.tx(() => {
      this.insert("decisions", {
        id: d.id, tick_id: d.tick_id, experiment_id: d.experiment_id ?? null, strategy: d.strategy, candidate_key: d.candidate_key, pool: d.pool,
        decided_at: d.decided_at, observation_id: d.inputs?.observationId ?? null, action: d.action, policy_rule: d.policy_rule, logged_rule: d.logged_rule,
        randomized: d.randomized, propensity: d.propensity, seed: d.seed, inputs_json: canonicalJson(d.inputs), input_hash: d.input_hash,
      }, prov);
      if (r) {
        this.insert("rejections", {
          experiment_id: d.experiment_id ?? null, strategy_id: sid, strategy_version: sver, pool: d.pool, seen_at: d.decided_at,
          reason_code: r.gate, reason_detail: r.detail, features_json: canonicalJson({ inputHash: d.input_hash }),
          decision_id: d.id, gate: r.gate, failing_json: canonicalJson(r.failing), marked: r.marked,
        }, prov);
      }
      if (extra.outcome) this.addOutcome(extra.outcome, prov);
      return { decision: d.id };
    });
  }

  /**
   * The marker's outcome for one decision, in one transaction: "filled" (opportunity, branches with exactly one
   * sell-now-control control, paper trades of those branches) or "unavailable" (nothing else). A second outcome for
   * the same decision is refused, and so is an outcome for a rejection the marker did not sample.
   */
  addOutcome(o: LedgerOutcome, prov: Prov) {
    const d = this.db.prepare("SELECT d.action, d.pool, d.experiment_id, r.marked FROM decisions d LEFT JOIN rejections r ON r.decision_id = d.id WHERE d.id = ?").get(o.decision_id) as any;
    if (!d) throw new Error(`outcome: no decision ${o.decision_id}`);
    if (d.action === "rejected" && d.marked !== 1) throw new Error(`outcome: decision ${o.decision_id} is a rejection the marker did not sample`);
    if (o.would_have !== (d.action === "rejected")) throw new Error(`outcome: would_have must be ${d.action === "rejected"} for a ${d.action} decision`);
    if (this.db.prepare("SELECT 1 FROM decision_outcomes WHERE decision_id = ?").get(o.decision_id)) throw new Error(`outcome: decision ${o.decision_id} already has one`);
    const kindOf = (b: LedgerOutcome["branches"][number]): BranchKind | undefined => b.arm ?? b.params?.kind;
    if (o.status === "unavailable") {
      if (o.opportunity || o.branches.length || o.paperTrades.length) throw new Error(`outcome ${o.decision_id}: "unavailable" carries no branch set`);
    } else {
      if (!o.opportunity) throw new Error(`outcome ${o.decision_id}: "filled" needs an opportunity`);
      if (o.opportunity.pool !== d.pool) throw new Error(`outcome ${o.decision_id}: opportunity pool ${o.opportunity.pool} is not the decision's ${d.pool}`);
      for (const b of o.branches) if (!(BRANCH_KINDS as readonly string[]).includes(kindOf(b) as string)) throw new Error(`outcome ${o.decision_id}: branch ${b.id} has no §7.2 kind`);
      const controls = o.branches.filter((b) => kindOf(b) === CONTROL_KIND);
      if (controls.length !== 1 || !controls[0].is_control || o.branches.some((b) => b.is_control && kindOf(b) !== CONTROL_KIND))
        throw new Error(`outcome ${o.decision_id}: a branch set needs exactly one ${CONTROL_KIND} branch, and it is the only control`);
      const ids = new Set(o.branches.map((b) => b.id));
      for (const t of o.paperTrades) if (!ids.has(t.branch_id)) throw new Error(`outcome ${o.decision_id}: paper trade ${t.id} is not on one of its branches`);
    }
    return this.tx(() => {
      if (o.opportunity) {
        const op = o.opportunity;
        this.insert("opportunities", { id: op.id, experiment_id: op.experiment_id ?? null, pool: op.pool, decided_at: op.decided_at, features_json: op.features, decision_id: o.decision_id, would_have: o.would_have }, prov);
        for (const b of o.branches) {
          this.insert("branches", {
            id: b.id, opportunity_id: op.id, dependence_group: op.dependence_group ?? op.id, kind: b.kind, is_control: b.is_control, params_json: b.params,
            arm: kindOf(b), variant: b.variant ?? b.params?.variant ?? "",
          }, prov);
        }
        for (const t of o.paperTrades) this.insert("paper_trades", { ...t }, prov);
      }
      this.insert("decision_outcomes", {
        decision_id: o.decision_id, status: o.status, would_have: o.would_have, marked_at: o.marked_at, reason: o.reason,
        following_obs_json: canonicalJson(o.following_observation_ids), opportunity_id: o.opportunity?.id ?? null, quorum_json: o.quorum === null || o.quorum === undefined ? null : canonicalJson(o.quorum),
      }, prov);
      return { decision: o.decision_id, status: o.status, branches: o.branches.length, paperTrades: o.paperTrades.length };
    });
  }

  private decisionRow(r: any): LedgerDecision | null {
    if (!r) return null;
    return {
      id: r.id, tick_id: r.tick_id, experiment_id: r.experiment_id, strategy: r.strategy, candidate_key: r.candidate_key, pool: r.pool, decided_at: r.decided_at,
      action: r.action, policy_rule: r.policy_rule, logged_rule: r.logged_rule, randomized: r.randomized === 1, propensity: r.propensity, seed: r.seed,
      inputs: JSON.parse(r.inputs_json), input_hash: r.input_hash,
    };
  }

  /** The latest decision of this strategy for this candidate (the runner asks before it writes the current tick). */
  lastDecision(strategy: string, candidateKey: string): LedgerDecision | null {
    return this.decisionRow(this.db.prepare("SELECT * FROM decisions WHERE strategy = ? AND candidate_key = ? ORDER BY decided_at DESC, rowid DESC LIMIT 1").get(strategy, candidateKey));
  }

  /** Taken decisions of this strategy on this pool on this UTC day (YYYY-MM-DD). */
  takenOnDay(strategy: string, pool: string, day: string): number {
    return (this.db.prepare("SELECT count(*) AS n FROM decisions WHERE strategy = ? AND pool = ? AND action = 'taken' AND decided_at >= ? AND decided_at < ?")
      .get(strategy, pool, `${day}T00:00:00.000Z`, `${day}T99`) as any).n;
  }

  /** Decisions waiting for the marker: taken ones and sampled rejections without an outcome, oldest first. */
  pendingOutcomes(): LedgerDecision[] {
    return (this.db.prepare(`SELECT d.* FROM decisions d LEFT JOIN rejections r ON r.decision_id = d.id
      WHERE NOT EXISTS (SELECT 1 FROM decision_outcomes o WHERE o.decision_id = d.id) AND (d.action = 'taken' OR r.marked = 1)
      ORDER BY d.decided_at, d.rowid`).all() as any[]).map((r) => this.decisionRow(r)!);
  }

  /** The Phase 4 acceptance views (each should be empty) and counts. */
  ledgerChecks() {
    const n = (sql: string) => (this.db.prepare(sql).get() as any).n as number;
    return {
      ticks: n("SELECT count(*) AS n FROM ticks"), decisions: n("SELECT count(*) AS n FROM decisions"), outcomes: n("SELECT count(*) AS n FROM decision_outcomes"),
      tickGaps: n("SELECT count(*) AS n FROM ledger_tick_gaps"), controlGaps: n("SELECT count(*) AS n FROM ledger_control_gaps"),
      rejectionGaps: n("SELECT count(*) AS n FROM ledger_rejection_gaps"), propensityGaps: n("SELECT count(*) AS n FROM ledger_propensity_gaps"),
      // not views (a view would need a migration): decisions outside their tick's strategies × candidates (a count can
      // hide them in ledger_tick_gaps), and branch sets with a control other than the sell-now control
      foreignDecisions: n(`SELECT count(*) AS n FROM decisions d JOIN ticks t ON t.id = d.tick_id
        WHERE d.strategy NOT IN (SELECT value FROM json_each(t.strategies_json)) OR d.candidate_key NOT IN (SELECT value FROM json_each(t.candidates_json))`),
      extraControls: this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = 'ledger_branches'").get() ? n(`SELECT count(*) AS n
        FROM ledger_branches b JOIN opportunities o ON o.id = b.opportunity_id WHERE o.decision_id IS NOT NULL AND b.is_control = 1 AND b.arm <> 'sell-now-control'`) : 0,
    };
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

/** "id@version" → [id, version] (version null when absent or not an integer) */
function splitStrategy(s: string): [string, number | null] {
  const i = s.lastIndexOf("@");
  if (i < 0) return [s, null];
  const v = Number(s.slice(i + 1));
  return Number.isInteger(v) ? [s.slice(0, i), v] : [s, null];
}
