/**
 * Replay: recompute stored feature values from the observations they name (features.input_obs_json), and check that
 * nothing they used became knowable after the value itself (Phase 2 leakage and determinism checks).
 *
 *   replayFeatures(store, defs)      recompute every stored value from its own input observations and compare it bit for
 *                                    bit (as stored: value_num / value_json); report inputs knowable after the value (leaks)
 *   truncatedCopy(store, file, t)    a copy of the store with every observation and feature knowable after t deleted
 *                                    (append-only triggers dropped in the copy only), for "delete the future, recompute"
 *   valueHash(store, asOf?)          sha256 over the stored values (identity + value, no wall-clock columns): two runs of the
 *                                    same inputs and code must give the same hash
 *
 * Input roles are read back from the observation kinds, as the loop writes them:
 *   observation_id                                   → snapshot
 *   another pool-snapshot of the same pool           → prev-snapshot (per-pool features)
 *   cg-pool                                          → coingecko
 *   every pool-snapshot in input_obs (cohort defs)   → cohort, in stored order
 * A value that read CoinGecko data (expires_at set) whose payload has been purged, or was never stored as an
 * observation, cannot be replayed: counted as "retention", never as a match.
 */
import { DatabaseSync } from "node:sqlite";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import type { Store } from "../store/db.js";
import { canonicalJson, sha256 } from "../store/provenance.js";
import { computeFeatures } from "./engine.js";
import type { RegisteredFeature } from "./registry.js";
import type { FeatureInputs } from "./features/types.js";

export interface ReplayMismatch { id: number; name: string; version: number; params: string; pool: string | null; reason: string; stored?: string; recomputed?: string }
export interface ReplayLeak { id: number; name: string; params: string; pool: string | null; input: number; inputAvailableAt: string; availableAt: string }
export interface ReplayResult {
  checked: number;
  identical: number;
  /** values that did not recompute identically (the list below keeps the first maxMismatches) */
  mismatched: number;
  mismatches: ReplayMismatch[];
  /** legacyLineage only: per-pool groups whose previous read was inferred by the loop's rule */
  inferredPrev: number;
  leaks: ReplayLeak[];
  skipped: { retention: number; unknownDefinition: number; noInputs: number };
}

interface ObsRow { id: number; kind: string; pool: string | null; observed_at: string; available_at: string }

/** the stored encoding of a value (as Store.insertFeature writes it) */
function encode(v: unknown): { num: number | null; json: string | null } {
  const isNum = typeof v === "number" || v === null;
  const num = isNum ? (v as number | null) : null;
  return { num: num !== null && Number.isFinite(num) ? num : null, json: isNum ? (num !== null && !Number.isFinite(num) ? String(num) : null) : canonicalJson(v) };
}
const shown = (num: number | null, json: string | null) => (json ?? String(num)).slice(0, 200);

/** the loop's own gap rule for "what changed" (agent/observe/features/change.ts MAX_GAP_MIN) */
const MAX_PREV_GAP_MS = 24 * 60 * 60_000;
const HAS_PAYLOAD = "(blob_sha256 IS NOT NULL OR payload_ref IS NOT NULL OR payload_json IS NOT NULL)";

/**
 * legacyLineage: stores written before Phase 2 name only the snapshot in input_obs. With this option a per-pool group
 * whose input list is just its snapshot gets the previous read inferred by the rule the loop used (the latest stored
 * read of the same pool before this one, at most 24 h earlier), counted in inferredPrev. CoinGecko inputs are not
 * inferred (their values are counted as "retention").
 */
export function replayFeatures(store: Store, defs: RegisteredFeature[], opts: { asOf?: string; maxMismatches?: number; legacyLineage?: boolean } = {}): ReplayResult {
  const byId = new Map(defs.map((d) => [`${d.name}@${d.version}`, d]));
  const res: ReplayResult = { checked: 0, identical: 0, mismatched: 0, mismatches: [], inferredPrev: 0, leaks: [], skipped: { retention: 0, unknownDefinition: 0, noInputs: 0 } };
  const maxMis = opts.maxMismatches ?? 200;
  const rows = store.db.prepare(`SELECT id, name, version, params_key, pool, observation_id, value_num, value_json, available_at, input_obs_json, expires_at
    FROM features ${opts.asOf ? "WHERE available_at <= ?" : ""} ORDER BY observation_id, input_obs_json, id`).all(...(opts.asOf ? [opts.asOf] : [])) as any[];

  const obsStmt = store.db.prepare("SELECT id, kind, pool, observed_at, available_at FROM observations WHERE id = ?");
  const obsCache = new Map<number, ObsRow | null>();
  const obsRow = (id: number) => { if (!obsCache.has(id)) obsCache.set(id, (obsStmt.get(id) as unknown as ObsRow) ?? null); return obsCache.get(id)!; };
  // decoded payloads, small LRU (a long store holds thousands of snapshots)
  const payloads = new Map<number, unknown>();
  const payload = (id: number) => {
    if (payloads.has(id)) { const p = payloads.get(id); payloads.delete(id); payloads.set(id, p); return p; }
    const raw = store.observationPayload(id);
    const p = raw === null ? null : obsRow(id)?.kind === "pool-snapshot" ? decodeSnapshot(raw) : raw;
    payloads.set(id, p);
    if (payloads.size > 64) payloads.delete(payloads.keys().next().value!);
    return p;
  };
  const mismatch = (m: ReplayMismatch) => { res.mismatched++; if (res.mismatches.length < maxMis) res.mismatches.push(m); };
  const prevStmt = store.db.prepare(`SELECT id, observed_at FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND observed_at < ? AND ${HAS_PAYLOAD} ORDER BY observed_at DESC LIMIT 1`);

  // one group = one engine call in the loop: same primary observation and same input list
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const d = byId.get(`${r.name}@${r.version}`);
    if (!d) { res.skipped.unknownDefinition++; continue; }
    const cohort = d.inputs.includes("cohort");
    const k = `${r.observation_id}|${r.input_obs_json}|${cohort ? "cohort" : "pool"}`;
    let g = groups.get(k); if (!g) groups.set(k, (g = [])); g.push(r);
  }

  for (const [, g] of groups) {
    const head = g[0];
    const ids: number[] = head.input_obs_json ? JSON.parse(head.input_obs_json) : head.observation_id !== null ? [head.observation_id] : [];
    if (head.observation_id === null || !ids.length) { res.skipped.noInputs += g.length; continue; }
    const cohortGroup = byId.get(`${head.name}@${head.version}`)!.inputs.includes("cohort");
    const obs = ids.map((id) => ({ id, row: obsRow(id) }));
    if (opts.legacyLineage && !cohortGroup && ids.length === 1) {
      const m = obsRow(ids[0]);
      const p = m?.pool ? (prevStmt.get(m.pool, m.observed_at) as any) : null;
      if (p && Date.parse(m!.observed_at) - Date.parse(p.observed_at) <= MAX_PREV_GAP_MS) { obs.push({ id: p.id, row: obsRow(p.id) }); res.inferredPrev++; }
    }

    // leak check: every input knowable no later than the value
    for (const r of g) for (const o of obs) {
      if (o.row && o.row.available_at > r.available_at) res.leaks.push({ id: r.id, name: r.name, params: r.params_key, pool: r.pool, input: o.id, inputAvailableAt: o.row.available_at, availableAt: r.available_at });
    }
    const missing = obs.filter((o) => !o.row).map((o) => o.id);
    if (missing.length) { for (const r of g) { res.checked++; mismatch({ id: r.id, name: r.name, version: r.version, params: r.params_key, pool: r.pool, reason: `input observation(s) ${missing.join(", ")} not in the store` }); } continue; }

    const main = obsRow(head.observation_id)!;
    const snap = payload(main.id) as PoolSnapshot | null;
    if (!snap) { for (const r of g) { res.checked++; mismatch({ id: r.id, name: r.name, version: r.version, params: r.params_key, pool: r.pool, reason: `snapshot ${main.id} has no payload` }); } continue; }
    const inputs: FeatureInputs = { pool: head.pool ?? main.pool ?? "", snapshot: { at: snap.fetchedAt, value: snap } };
    let cgPurged = false;
    if (cohortGroup) {
      const all = obs.filter((o) => o.row!.kind === "pool-snapshot").map((o) => ({ pool: o.row!.pool!, snapshot: payload(o.id) as PoolSnapshot }));
      const at = all.map((x) => x.snapshot.fetchedAt).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
      inputs.cohort = { at, value: all };
    } else {
      for (const o of obs) {
        if (o.id === main.id) continue;
        if (o.row!.kind === "pool-snapshot" && o.row!.pool === main.pool) { const p = payload(o.id) as PoolSnapshot; inputs["prev-snapshot"] = { at: p.fetchedAt, value: p }; }
        else if (o.row!.kind === "cg-pool") { const p = payload(o.id) as PoolSummary | null; if (p) inputs.coingecko = { at: o.row!.observed_at, value: p }; else cgPurged = true; }
      }
    }

    const names = new Set(g.map((r) => `${r.name}@${r.version}`));
    const out = computeFeatures(defs.filter((d) => names.has(`${d.name}@${d.version}`)), inputs, { mode: "backfill" });
    const got = new Map(out.values.map((v) => [`${v.def.name}@${v.def.version}|${v.paramsKey}`, v]));
    for (const r of g) {
      // read CoinGecko data that is no longer (or never was) in an observation: not replayable, never counted as a match
      if (r.expires_at && (cgPurged || !inputs.coingecko)) { res.skipped.retention++; continue; }
      res.checked++;
      const v = got.get(`${r.name}@${r.version}|${r.params_key}`);
      if (!v) { mismatch({ id: r.id, name: r.name, version: r.version, params: r.params_key, pool: r.pool, reason: "not recomputed (no value from these inputs)", stored: shown(r.value_num, r.value_json) }); continue; }
      const e = encode(v.value);
      if (e.num === r.value_num && e.json === r.value_json) res.identical++;
      else mismatch({ id: r.id, name: r.name, version: r.version, params: r.params_key, pool: r.pool, reason: "value differs", stored: shown(r.value_num, r.value_json), recomputed: shown(e.num, e.json) });
    }
  }
  return res;
}

/**
 * Copy the store to `file` and delete from the copy every observation and feature value knowable after `t`
 * (available_at > t). The append-only triggers are dropped in the copy only; the source store is not touched.
 */
export function truncatedCopy(store: { db: DatabaseSync }, file: string, t: string): { observations: number; features: number } {
  store.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys = OFF");
    for (const tr of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as any[]) db.exec(`DROP TRIGGER "${String(tr.name).replace(/"/g, '""')}"`);
    const f = db.prepare("DELETE FROM features WHERE available_at > ?").run(t).changes;
    db.prepare("DELETE FROM ephemeral_payloads WHERE observation_id IN (SELECT id FROM observations WHERE available_at > ?)").run(t);
    const o = db.prepare("DELETE FROM observations WHERE available_at > ?").run(t).changes;
    return { observations: Number(o), features: Number(f) };
  } finally {
    db.close();
  }
}

/** sha256 of the stored values: identity (name, version, params, pool, inputs_at) and value, no wall-clock columns */
export function valueHash(store: Store, asOf?: string): { hash: string; values: number } {
  const rows = store.db.prepare(`SELECT name, version, params_key, ifnull(pool, '') AS pool, inputs_at, value_num, value_json, quality_flags FROM features
    ${asOf ? "WHERE available_at <= ?" : ""} ORDER BY name, version, params_key, pool, inputs_at`).all(...(asOf ? [asOf] : [])) as any[];
  return { hash: sha256(canonicalJson(rows.map((r) => [r.name, r.version, r.params_key, r.pool, r.inputs_at, r.value_num, r.value_json, r.quality_flags]))), values: rows.length };
}
