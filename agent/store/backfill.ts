/**
 * Backfill the experiment store from what TailDrop already has, read-only, with provenance on every row:
 *
 *   baselines/<pool>/<stamp>.json.gz   full pool snapshots → pool-snapshot observations (payload_ref = the committed
 *                                      file, not a copy) + every snapshot-only feature, computed in backfill mode
 *                                      (available_at = read time + the feature's declared latency)
 *   examples/<name>/*.json             recorded examples → one observation per file (available when recorded)
 *   reports/*.json                     study outputs → one "report" observation per file, plus one "report-row"
 *                                      per row that names a pool (available when the report was generated)
 *   data/collector/*.jsonl             only when explicitly passed (ask the user first): one collector-row
 *                                      observation per row + the collector's own figures as col.* features
 *
 * Idempotent: running it twice adds nothing. Nothing outside the store is written.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { cgExpiry, type Prov, type Store } from "./db.js";
import { canonicalJson, REPO_ROOT, repoPath, sha256 } from "./provenance.js";
import { computeFeatures, persistFeatures } from "../observe/engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "../observe/registry.js";
import { MAX_GAP_MIN } from "../observe/features/change.js";

const isPool = (s: unknown): s is string => typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const iso = (x: unknown): string | null => { if (typeof x !== "string") return null; const t = Date.parse(x); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const maxIso = (...xs: Array<string | null>) => xs.filter((x): x is string => !!x).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

/** commit that last changed a committed file, and when (null for untracked files) */
function fileCommit(abs: string): { commit: string; at: string } | null {
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%H %cI", "--", abs], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (!out) return null;
    const [commit, at] = out.split(" ");
    return { commit, at: new Date(at).toISOString() };
  } catch { return null; }
}

export interface BackfillCounts { files: number; observations: number; inserted: number; features: number; featureErrors: number; expiredSkipped: number; skippedFiles: string[] }
const counts = (): BackfillCounts => ({ files: 0, observations: 0, inserted: 0, features: 0, featureErrors: 0, expiredSkipped: 0, skippedFiles: [] });

/* ---------------- baselines ---------------- */

export async function backfillBaselines(store: Store, runId: string, opts: { dir?: string; features?: RegisteredFeature[] } = {}) {
  const dir = opts.dir ?? path.join(REPO_ROOT, "baselines");
  const c = counts();
  if (!fs.existsSync(dir)) return c;
  const defs = opts.features ?? (await loadFeatures());
  registerAll(store, defs, { source: "baseline", run_id: runId });
  const perPool = defs.filter((d) => !d.inputs.includes("cohort"));
  for (const pool of fs.readdirSync(dir).filter(isPool).sort()) {
    const pdir = path.join(dir, pool);
    let prev: PoolSnapshot | null = null, prevObs: number | null = null;
    for (const f of fs.readdirSync(pdir).filter((x) => x.endsWith(".json.gz")).sort()) {
      const file = path.join(pdir, f);
      const metaFile = file.replace(/\.json\.gz$/, ".meta.json");
      c.files++;
      if (!fs.existsSync(metaFile)) { c.skippedFiles.push(`${repoPath(file)}: no meta file`); continue; }
      const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
      const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
      const snap = decodeSnapshot(raw);
      const at = iso(meta.fetchedAt) ?? snap.fetchedAt;
      const slot = Math.max(...Object.values(meta.slots ?? snap.slots).map(Number));
      const fc = fileCommit(file);
      const prov: Prov = { source: "baseline", source_ref: repoPath(file), read_at: at, slot, run_id: runId };
      const obs = store.insertObservation({
        ...prov, kind: "pool-snapshot", pool, observed_at: at, available_at: at, payload_ref: repoPath(file), content_hash: sha256(canonicalJson(raw)),
        summary: { slots: meta.slots, positions: snap.positions.length, limitOrders: snap.limitOrders.length, bins: snap.bins.size, activeId: snap.activeId, fileCommit: fc?.commit ?? null, fileCommittedAt: fc?.at ?? null, reportedAt: iso(meta.reported?.at) },
      });
      c.observations++; if (obs.inserted) c.inserted++;
      // CoinGecko figures recorded at capture time (newer baselines), knowable when CoinGecko returned them. Values
      // derived from them carry a 24 h expiry from that time (CoinGecko API Terms 6.1.1), so for old baselines they
      // are computed, found expired and not stored (counted in expiredSkipped).
      const rep = meta.reported;
      const cg = rep && iso(rep.at) ? { at: iso(rep.at)!, value: { address: pool, name: "", dex: "meteora", baseToken: rep.baseToken, quoteToken: rep.quoteToken, baseTokenPriceUsd: rep.baseTokenPriceUsd, quoteTokenPriceUsd: rep.quoteTokenPriceUsd, reserveUsd: rep.reserveUsd, volume24hUsd: null, priceChange24h: null, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: null } as PoolSummary } : null;
      const usePrev = prev && Date.parse(at) - Date.parse(prev.fetchedAt) <= MAX_GAP_MIN * 60_000 ? prev : null;
      const res = computeFeatures(perPool, { pool, snapshot: { at, value: snap }, "prev-snapshot": usePrev ? { at: usePrev.fetchedAt, value: usePrev } : null, coingecko: cg }, { mode: "backfill" });
      // lineage for replay: the previous read when it was used (CoinGecko figures here live in the meta file, not in an
      // observation, so values derived from them are not replayable; they expire 24 h after capture anyway)
      const w = persistFeatures(store, pool, res.values, prov, { observationId: obs.id, inputObs: [obs.id, ...(usePrev && prevObs !== null ? [prevObs] : [])] });
      c.features += w.inserted; c.expiredSkipped += w.expired;
      c.featureErrors += res.errors.length;
      prev = snap; prevObs = obs.id;
    }
  }
  return c;
}

/* ---------------- examples ---------------- */

export function backfillExamples(store: Store, runId: string, dir = path.join(REPO_ROOT, "examples")) {
  const c = counts();
  if (!fs.existsSync(dir)) return c;
  for (const name of fs.readdirSync(dir).sort()) {
    const edir = path.join(dir, name);
    const mfile = path.join(edir, "manifest.json");
    if (!fs.existsSync(mfile)) continue;
    const m = JSON.parse(fs.readFileSync(mfile, "utf8"));
    const readAt = iso(m.read?.fetchedAt);
    const recordedAt = iso(m.recordedAt);
    if (!readAt || !recordedAt || !isPool(m.pool)) { c.skippedFiles.push(`${repoPath(mfile)}: no pool, read time or record time`); continue; }
    for (const f of fs.readdirSync(edir).filter((x) => x.endsWith(".json")).sort()) {
      const file = path.join(edir, f);
      const bytes = fs.readFileSync(file);
      const j = JSON.parse(bytes.toString("utf8"));
      c.files++;
      const generated = iso(j.generatedAt);
      const fc = fileCommit(file);
      // a file with its own generation time is knowable from then; one without it (some are rewritten by later
      // tooling after recordedAt) only from the commit that last changed it, which is never too early
      const available = generated ? maxIso(readAt, generated) : maxIso(recordedAt, fc?.at ?? null);
      const kind = `example:${f.replace(/\.json$/, "")}`;
      const r = store.insertObservation({
        source: "example", source_ref: repoPath(file), read_at: readAt, slot: Number(m.read?.slot) || null, run_id: runId,
        kind, pool: m.pool, observed_at: readAt, available_at: available, key: name, payload_ref: repoPath(file), content_hash: sha256(bytes),
        summary: { example: name, scenario: m.scenario ?? null, quorum: typeof j.quorum === "number" || j.quorum === null ? j.quorum : (j.claim?.quorum ?? null), builtFrom: m.build?.gitCommit ?? null, fileCommit: fc?.commit ?? null, fileCommittedAt: fc?.at ?? null },
      });
      c.observations++; if (r.inserted) c.inserted++;
    }
  }
  return c;
}

/* ---------------- reports ---------------- */

/** "2026-12-03T16-43-43-432Z" (file-name stamps) or any ISO time */
export function stampIso(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const m = x.match(/(\d{4}-\d{2}-\d{2})T(\d{2})[-:]?(\d{2})(?:[-:](\d{2})(?:[-.](\d{3}))?)?Z?/);
  if (m) { const t = iso(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}.${m[5] ?? "000"}Z`); if (t) return t; }
  return iso(x);
}

/**
 * When a report was knowable (available) and what state it describes (observed). Only an explicit generation time
 * (generatedAt, at) or a generation stamp in the file name counts as "available"; data stamps (stamp, latestCycle,
 * cycle) are only "observed". Without a generation time, the commit that last changed the file is used: it is never
 * earlier than the real generation, so it cannot leak a report into a backtest before it existed.
 */
export function reportTimes(j: any, file: string, lastCommitAt: string | null): { observed: string; available: string; how: string } | null {
  let available: string | null = null, how = "";
  for (const k of ["generatedAt", "at"]) { const t = iso(j?.[k]); if (t) { available = t; how = k; break; } }
  if (!available) { const t = stampIso(path.basename(file)); if (t) { available = t; how = "file name"; } }
  if (!available && lastCommitAt) { available = lastCommitAt; how = "last commit"; }
  if (!available) return null;
  let observed: string | null = null;
  for (const k of ["stamp", "latestCycle", "cycle"]) { const t = stampIso(j?.[k]); if (t) { observed = t; break; } }
  if (!observed || Date.parse(observed) > Date.parse(available)) observed = available;
  return { observed, available, how };
}

const ROW_TIME_KEYS = ["captureCompletedAt", "fetchedAt", "ts", "at"];

/** rows (in top-level arrays, or arrays one level down) that name a pool */
function poolRows(j: any): Array<{ path: string; i: number; row: any; pool: string }> {
  const out: Array<{ path: string; i: number; row: any; pool: string }> = [];
  const visit = (arr: unknown, p: string) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((row, i) => {
      const pool = [row?.pool, row?.address, row?.panelPool].find(isPool);
      if (pool) out.push({ path: p, i, row, pool });
    });
  };
  if (Array.isArray(j)) visit(j, "$");
  else if (j && typeof j === "object") for (const [k, v] of Object.entries(j)) {
    if (Array.isArray(v)) visit(v, k);
    else if (v && typeof v === "object") for (const [k2, v2] of Object.entries(v)) visit(v2, `${k}.${k2}`);
  }
  return out;
}

export function backfillReports(store: Store, runId: string, dir = path.join(REPO_ROOT, "reports")) {
  const c = counts();
  if (!fs.existsSync(dir)) return c;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const file = path.join(dir, f);
    const bytes = fs.readFileSync(file);
    let j: any;
    try { j = JSON.parse(bytes.toString("utf8")); } catch { c.skippedFiles.push(`${repoPath(file)}: not JSON`); continue; }
    c.files++;
    const fc = fileCommit(file);
    const t = reportTimes(j, file, fc?.at ?? null);
    if (!t) { c.skippedFiles.push(`${repoPath(file)}: no generation time`); continue; }
    const name = f.replace(/\.json$/, "");
    const prov: Prov = { source: "report", source_ref: repoPath(file), read_at: null, slot: null, run_id: runId };
    const rows = poolRows(j);
    const r = store.insertObservation({
      ...prov, kind: "report", pool: null, observed_at: t.observed, available_at: t.available, key: name, payload_ref: repoPath(file), content_hash: sha256(bytes),
      summary: { report: name, availableFrom: t.how, poolRows: rows.length, fileCommit: fc?.commit ?? null, fileCommittedAt: fc?.at ?? null },
    });
    c.observations++; if (r.inserted) c.inserted++;
    store.tx(() => {
      for (const x of rows) {
        const rowAt = ROW_TIME_KEYS.map((k) => iso(x.row?.[k])).find(Boolean) ?? null;
        // the row describes state at rowAt (when it says so) but was knowable only when the report was generated
        const observed = rowAt && Date.parse(rowAt) <= Date.parse(t.available) ? rowAt : t.observed;
        // a pointer into the committed report, not a copy (rows may carry CoinGecko figures, which the store must
        // not keep past 24 h); the hash is the canonical row's, checked when the pointer is resolved
        const pointer = [...(x.path === "$" ? [] : x.path.split(".")), String(x.i)].join("/");
        const rr = store.insertObservation({
          ...prov, read_at: rowAt, kind: "report-row", pool: x.pool, observed_at: observed, available_at: t.available, key: `${name}:${x.path}:${x.i}`,
          payload_ref: `${repoPath(file)}#/${pointer}`, content_hash: sha256(canonicalJson(x.row)),
          summary: { report: name, path: x.path, index: x.i },
        });
        c.observations++; if (rr.inserted) c.inserted++;
      }
    });
  }
  return c;
}

/* ---------------- collector history (only with the user's permission) ---------------- */

const COL_FEATURES = [
  { name: "col.quorum", unit: "wallets", definition: "Exit Quorum Q as recorded by scripts/collector.ts (row.eps[].q[].Q): sale of `usd` dollars at loss tolerance eps; null = no finite quorum.", params: "eps,usd", coingecko: true },
  { name: "col.worst_depth", unit: "sold units (vector k=0..10)", definition: "R_k for k = 0..10 as recorded by scripts/collector.ts (row.eps[].Rk).", params: "eps" },
  { name: "col.sold_usd", unit: "USD per sold unit", definition: "Sold-token USD price as recorded by scripts/collector.ts (row.chain.soldUsd).", params: "", coingecko: true },
  { name: "col.hhi", unit: "0-10000", definition: "Sale-side HHI as recorded by scripts/collector.ts (row.chain.hhi).", params: "" },
  { name: "col.controllers", unit: "count", definition: "Sale-side controllers as recorded by scripts/collector.ts (row.chain.controllers).", params: "" },
  { name: "col.top1_share", unit: "fraction", definition: "Largest controller's share as recorded by scripts/collector.ts (row.chain.top1).", params: "" },
  { name: "col.reserve_usd", unit: "USD", definition: "CoinGecko reserve as recorded by scripts/collector.ts (row.cg.reserveUsd), read in the same cycle.", params: "", coingecko: true },
];

/**
 * Collector rows, read-only. A row's values were written when the capture completed, so available_at =
 * captureCompletedAt (older schemas: ts + ms, else ts). Partial last lines (the collector may be writing) are skipped.
 */
export async function backfillCollector(store: Store, runId: string, dir: string) {
  const c = counts();
  if (!fs.existsSync(dir)) return c;
  const prov0: Prov = { source: "collector", run_id: runId };
  for (const f of COL_FEATURES) {
    store.registerFeature({ name: f.name, version: 1, definition: f.definition, unit: f.unit, inputs: ["collector-row"], params: f.params ? [f.params] : [{}], availability: "available_at = the row's captureCompletedAt (else ts + ms, else ts)", latencyMs: 0, computeSource: `copied from scripts/collector.ts rows: ${f.definition}`, module: "agent/store/backfill.ts" }, prov0);
  }
  const files = fs.readdirSync(dir).filter((x) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(x)).sort();
  for (const f of files) {
    const file = path.join(dir, f);
    c.files++;
    const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
    let line = 0;
    let batch: Array<() => void> = [];
    const flush = () => { if (batch.length) store.tx(() => { for (const b of batch) b(); }); batch = []; };
    for await (const text of rl) {
      line++;
      if (!text.trim()) continue;
      let row: any;
      try { row = JSON.parse(text); } catch { c.skippedFiles.push(`${f}:${line}: unparsable (partial line?)`); continue; }
      if (!isPool(row.pool) || !iso(row.ts)) continue;
      const ts = iso(row.ts)!;
      const done = iso(row.captureCompletedAt) ?? (typeof row.ms === "number" ? new Date(Date.parse(ts) + row.ms).toISOString() : ts);
      const slot = typeof row.chain?.slot === "number" ? row.chain.slot : null;
      const prov: Prov = { source: "collector", source_ref: `data/collector/${f}:${line}`, read_at: ts, slot, run_id: runId };
      // a collector row mixes chain figures with CoinGecko ones (row.cg, USD prices): the row and the USD figures are
      // kept 24 h from the CoinGecko fetch at most; the observation keeps its hash, and the chain-only figures stay
      const cgAt = iso(row.cg?.fetchedAt) ?? iso(row.cgFetchedAt) ?? ts;
      const expires = cgExpiry(cgAt);
      const now = Date.now();
      batch.push(() => {
        const obs = store.insertObservation({ ...prov, kind: "collector-row", pool: row.pool, observed_at: ts, available_at: done, key: String(row.cycle ?? ""), payload: row, retention: { kind: "coingecko", fetchedAt: cgAt, expiresAt: expires }, summary: { schema: row.schema ?? null, cycle: row.cycle ?? null, flags: row.qualityFlags ?? null, error: row.error ?? null, solverCommit: row.solverCommit ?? null } }, now);
        c.observations++; if (obs.inserted) c.inserted++;
        const put = (name: string, params_key: string, value: unknown) => {
          if (value === undefined) return;
          const cg = COL_FEATURES.find((x) => x.name === name)?.coingecko;
          if (cg && Date.parse(expires) <= now) { c.expiredSkipped++; return; }
          const r = store.insertFeature({ ...prov, name, version: 1, params_key, pool: row.pool, observation_id: obs.id, value, inputs_at: done, available_at: done, input_obs: [obs.id], expires_at: cg ? expires : null }, now);
          if (r.inserted) c.features++;
        };
        if (row.chain) {
          put("col.sold_usd", "", row.chain.soldUsd ?? null);
          put("col.hhi", "", row.chain.hhi ?? null);
          put("col.controllers", "", row.chain.controllers ?? null);
          put("col.top1_share", "", row.chain.top1 ?? null);
        }
        if (row.cg) put("col.reserve_usd", "", row.cg.reserveUsd ?? null);
        for (const e of Array.isArray(row.eps) ? row.eps : []) {
          if (Array.isArray(e.Rk)) put("col.worst_depth", `eps=${e.eps}`, e.Rk);
          for (const q of Array.isArray(e.q) ? e.q : []) put("col.quorum", `eps=${e.eps};usd=${q.usd}`, q.Q ?? null);
        }
      });
      if (batch.length >= 500) flush();
    }
    flush();
    store.auditBatch("backfill-collector", { run_id: runId, summary: { file: f } });
  }
  return c;
}

/* ---------------- all ---------------- */

export async function backfillAll(store: Store, opts: { collectorDir?: string } = {}) {
  const runId = store.beginRun("backfill", { collectorDir: opts.collectorDir ?? null });
  try {
    const baselines = await backfillBaselines(store, runId);
    store.auditBatch("backfill-baselines", { run_id: runId });
    const examples = backfillExamples(store, runId);
    store.auditBatch("backfill-examples", { run_id: runId });
    const reports = backfillReports(store, runId);
    store.auditBatch("backfill-reports", { run_id: runId });
    const collector = opts.collectorDir ? await backfillCollector(store, runId, opts.collectorDir) : null;
    const summary = { baselines, examples, reports, collector };
    store.endRun(runId, "ok", summary);
    return { runId, ...summary };
  } catch (e) {
    store.endRun(runId, "failed", { error: (e as Error).message });
    throw e;
  }
}
