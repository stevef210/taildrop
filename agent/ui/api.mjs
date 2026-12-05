// Read-only JSON API over an Undertow store, for the local control-centre GUI (agent/ui/serve.mjs).
// Plain ESM with no dependencies, so `node agent/ui/serve.mjs` runs without a build step. Types: api.d.mts.
//
// Read-only by construction: the database is opened with { readOnly: true } and `PRAGMA query_only`, one
// connection per request, closed straight after. Every query is a plain SELECT. In WAL mode (the store's mode) a
// reader never blocks the writer, and a read-only connection never checkpoints or deletes the WAL. The kill switch is
// only tested with existsSync, and the verify-audit record (a small JSON file) is only read. Nothing here writes a
// file, a row or a lock beyond SQLite's shared read lock.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The soak store this GUI watches by default (the 7-day Phase 1 run, pinned checkout). */
export const DEFAULT_DB = 'C:\\exit quorum\\.claude\\worktrees\\undertow-soak\\agent\\data\\undertow-soak-r2.sqlite';
/** The observer's kill file sits at <repo>/agent/data/KILL, which is the store's own folder for both default paths. */
export const defaultKillFile = (dbFile) => join(dirname(dbFile), 'KILL');
/**
 * Where `npx tsx agent/observe/verify-audit-record.ts --db <store>` writes its result for a store: this checkout's
 * agent/data/verify-audit/<store file name>.json (gitignored; never next to the live store).
 */
export const defaultVerifyFile = (dbFile) => join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'verify-audit', basename(dbFile) + '.json');
export const VERIFY_FORMAT = 'undertow-verify-audit/1';

/**
 * Which roadmap phase (docs/agent/UNDERTOW-ARCHITECTURE.md §13) fills each table or view that is still empty.
 * The GUI shows these instead of numbers until the table has rows.
 */
export const ROADMAP = {
  hypotheses: { phase: 5, name: 'Hypotheses and detectors', fills: 'nothing: migration 1\'s mutable table, superseded by hypothesis_drafts and hypothesis_registry (migration 6)' },
  anomalies: { phase: 5, name: 'Hypotheses and detectors', fills: 'detector hits over stored features, read point in time (tier: unusual)' },
  hypothesis_drafts: { phase: 5, name: 'Hypotheses and detectors', fills: 'hypothesis drafts from templates and detectors, each with the rule checker\'s verdict' },
  hypothesis_registry: { phase: 5, name: 'Hypotheses and detectors', fills: 'pre-registrations: a prereg hash written before the first outcome window, a trial number per family' },
  strategies: { phase: 4, name: 'Experiment ledger', fills: 'strategies under test, each tied to a hypothesis' },
  experiments: { phase: 4, name: 'Experiment ledger', fills: 'decisions, branches, no-trade controls and randomization' },
  opportunities: { phase: 4, name: 'Experiment ledger', fills: 'one decision per (strategy, candidate) every tick' },
  branches: { phase: 4, name: 'Experiment ledger', fills: 'counterfactual branches, with a no-trade control on every decision' },
  paper_trades: { phase: 4, name: 'Experiment ledger', fills: 'simulated fills from the Phase 3 simulator on each trading branch' },
  rejections: { phase: 4, name: 'Experiment ledger', fills: 'every opportunity not taken, with the gate that rejected it' },
  evaluations: { phase: 6, name: 'Independent evaluator and gates', fills: 'effect estimates with intervals over dependence groups, and the edge after costs' },
  model_versions: { phase: 6, name: 'Independent evaluator and gates', fills: 'detector, ranker and policy versions with their offline gate results' },
  promotions: { phase: 7, name: 'Shadow, drift, rollback', fills: 'champion / challenger promotions and rollbacks (paper only; there is no live stage)' },
};
export const RESEARCH_TABLES = ['anomalies', 'hypothesis_drafts', 'hypothesis_registry', 'hypotheses', 'strategies', 'experiments', 'opportunities', 'branches', 'paper_trades', 'rejections', 'evaluations', 'model_versions', 'promotions'];
export const DATA_TABLES = ['runs', 'observations', 'features', 'feature_registry', 'feature_contracts', 'audit_log', 'budget_ledger', 'blobs', 'purges', 'purged_payloads', 'ephemeral_payloads', 'schema_migrations'];

/** Features shown as columns in the pool view (the rest are listed per pool). Params are the store's params_key. */
export const KEY_FEATURES = [
  { key: 'q', name: 'eq.quorum', params: 'eps=0.05;usd=2000', label: 'Q @ $2,000, 5 %', unit: 'wallets' },
  { key: 'r0', name: 'eq.depth0', params: 'eps=0.05', label: 'R₀ @ 5 %', unit: 'sold units' },
  { key: 'floor', name: 'eq.floor', params: 'eps=0.05', label: 'Floor @ 5 %', unit: 'sold units' },
  { key: 'owners', name: 'lp.owners', params: '', label: 'LP owners', unit: 'wallets' },
  { key: 'top1', name: 'pool.top1_share', params: '', label: 'Top-1 share', unit: 'fraction' },
  { key: 'common', name: 'anat.common_wallets', params: 'eps=0.05;usd=2000', label: 'Wallets in every failure', unit: 'wallets' },
  { key: 'dq', name: 'chg.quorum_delta', params: 'eps=0.05;usd=2000', label: 'ΔQ since last read', unit: 'wallets' },
];

/**
 * What is already built for a research table that is still empty, and what would fill it: an empty table under a
 * built phase is not the same as one waiting for a phase. Shown after the ROADMAP line in the empty states.
 */
export const BUILT = {
  strategies: 'Nothing writes this table yet: the Phase 4 runner keeps its strategies in code (agent/runner/strategies.ts).',
  experiments: 'Phase 4 is built (agent/runner): this fills when the runner runs against this store, as agent/runner/replay.ts --ledger store does on a copy.',
  opportunities: 'Phase 4 is built (agent/runner): this fills when the runner runs against this store.',
  branches: 'Phase 4 is built (agent/runner): this fills when the runner marks its decisions.',
  paper_trades: 'Phase 4 is built (agent/runner): this fills when the runner marks its decisions, with fills from the Phase 3 simulator.',
  rejections: 'Phase 4 is built (agent/runner): this fills when the runner runs against this store.',
  evaluations: 'The Phase 6 evaluator is built (agent/evaluator), but it writes its records to its own file (--records), never to this store, and this GUI does not read that file.',
  model_versions: 'Nothing writes this table yet.',
};

/** Open a store for reading only. Throws if the file does not exist (SQLite would otherwise create nothing, but say so). */
export function openReadOnly(file) {
  if (!existsSync(file)) throw new Error(`store not found: ${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;');
  return db;
}

/** Run fn on a fresh read-only connection and close it, whatever happens. */
export function withStore(file, fn) {
  const db = openReadOnly(file);
  try { return fn(db); } finally { db.close(); }
}

const all = (db, sql, ...a) => db.prepare(sql).all(...a);
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const parse = (s) => { if (s == null) return null; try { return JSON.parse(s); } catch { return null; } };
const objects = (db) => new Map(all(db, "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')").map((r) => [r.name, r.type]));
const columns = (db, t) => new Set(all(db, `PRAGMA table_info(${JSON.stringify(t)})`).map((r) => r.name));
const iso = (ms) => new Date(ms).toISOString();
const short = (s, n = 12) => (s ? String(s).slice(0, n) : null);

/** Row counts of every known table; null for a table this store's schema does not have. */
export function tableCounts(db) {
  const have = objects(db);
  const out = {};
  for (const t of [...DATA_TABLES, ...RESEARCH_TABLES]) out[t] = have.get(t) === 'table' ? Number(one(db, `SELECT count(*) AS n FROM "${t}"`).n) : null;
  return out;
}

function runRow(r) {
  const c = parse(r.config_json) || {};
  const s = parse(r.summary_json);
  return {
    id: r.id, kind: r.kind, status: r.status, started_at: r.started_at, ended_at: r.ended_at, code_commit: short(r.code_commit),
    cadenceSec: c.cadenceSec ?? null, offsetSec: c.offsetSec ?? 0, align: !!c.align, until: c.until ?? null,
    pools: Array.isArray(c.pools) ? c.pools.length : null, dailyCaps: c.dailyCaps ?? null,
    rpc: c.sources ? { host: c.sources.rpcHost ?? null, profile: c.sources.rpcProfile ?? null, readOnlyGuard: c.sources.readOnlyGuard ?? null } : null,
    summary: s && {
      reason: s.reason ?? null, cycles: s.cycles ?? null, observations: s.observations ?? null, features: s.features ?? null,
      snapshots: s.snapshots ?? null, readErrors: s.readErrors ?? null, skippedByBudget: s.skippedByBudget ?? null, missedSlots: s.missedSlots ?? null,
      rpc429: s.rpc429 ?? null, rpcRequests: s.rpcRequests ?? null, tiers: s.tiers ?? null, storage: s.storage ?? null, ms: s.ms ?? null,
    },
  };
}

/** All runs, newest first, with the fields of config_json and summary_json the GUI uses. */
export function getRuns(db) {
  if (!objects(db).has('runs')) return [];
  return all(db, 'SELECT * FROM runs ORDER BY started_at DESC').map(runRow);
}

function currentRun(db, now = Date.now()) {
  // the observer's run: a runner replay (kind 'runner') or any other kind of run in the same store is not the observer,
  // and must not take its place in the health view (a store with no observer run at all falls back to any run)
  const r = one(db, "SELECT * FROM runs WHERE kind = 'observe' AND status = 'running' ORDER BY started_at DESC LIMIT 1")
    ?? one(db, "SELECT * FROM runs WHERE kind = 'observe' ORDER BY started_at DESC LIMIT 1")
    ?? one(db, "SELECT * FROM runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1") ?? one(db, 'SELECT * FROM runs ORDER BY started_at DESC LIMIT 1');
  if (!r) return null;
  const cur = { row: r, run: runRow(r), config: parse(r.config_json) || {} };
  // a process that dies (reboot, power loss) never closes its run: the row says 'running' forever. The store cannot
  // tell a live process from a dead one, so a 'running' run with no completed cycle for two cadences and 5 min is
  // shown as 'stalled', with the slots it has missed since its last cycle.
  if (cur.run.status === 'running') {
    const lastAt = cycles(db, cur.run.id).at(-1)?.at ?? cur.run.started_at;
    const quietSec = lastAt ? (now - Date.parse(lastAt)) / 1000 : null;
    if (quietSec !== null && quietSec > staleAfterSec(cur)) {
      cur.run.status = 'stalled';
      cur.run.stalled = { lastActivity: lastAt, quietSec: Math.round(quietSec), missedSlots: slotsBetween(cur.run, Date.parse(lastAt), now) };
    }
  }
  return cur;
}

/** Aligned schedule slots in (fromMs, toMs], never past the run's --until; null for an unaligned run. */
export function slotsBetween(run, fromMs, toMs) {
  if (!run?.align || !run.cadenceSec) return null;
  const cad = run.cadenceSec * 1000, off = (run.offsetSec || 0) * 1000;
  const end = run.until ? Math.min(toMs, Date.parse(run.until)) : toMs;
  return Math.max(0, Math.floor((end - off) / cad) - Math.floor((fromMs - off) / cad));
}

/** Cycle summaries from the observer's per-cycle audit batches ({ cycle, slot, pools, read, missedSlots, rpc429 }). */
function cycles(db, runId) {
  const rows = runId
    ? all(db, "SELECT id, at, run_id, digest_json FROM audit_log WHERE action = 'batch' AND row_key = 'observe-cycle' AND run_id = ? ORDER BY id", runId)
    : all(db, "SELECT id, at, run_id, digest_json FROM audit_log WHERE action = 'batch' AND row_key = 'observe-cycle' ORDER BY id");
  return rows.map((r) => {
    const d = parse(r.digest_json) || {};
    return { audit_id: Number(r.id), at: r.at, run_id: r.run_id, ...(d.summary || {}), tables: d.tables || {} };
  });
}

/** The next aligned slot of a run's schedule after `now` (null when the run is not running or has passed its end). */
export function nextSlot(run, now) {
  if (!run || run.status !== 'running' || !run.cadenceSec) return null;
  const cad = run.cadenceSec * 1000, off = (run.offsetSec || 0) * 1000;
  const t = run.align ? Math.floor((now - off) / cad) * cad + cad + off : null;
  if (t === null) return null;
  if (run.until && t > Date.parse(run.until)) return null;
  return iso(t);
}

const utcTime = (t) => (t ? `${t.slice(0, 10)} ${t.slice(11, 16)} UTC` : '—');

/**
 * What a recorded verify-audit says about this store's chain. The record names the link it verified through (id and
 * hash); it counts for this store only if this store has that link with that hash. Links appended since then are
 * linkage-checked only.
 */
export function readVerification(db, file) {
  const base = { file: file ?? null, recorded: false, matches: null, ok: null, at: null, throughId: null, throughHead: null, linksSince: null, problems: null, uncovered: null, error: null };
  if (!file || !existsSync(file)) return base;
  let rec;
  try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { ...base, error: 'unreadable record' }; }
  if (!rec || rec.format !== VERIFY_FORMAT || !rec.sourceHead) return { ...base, error: 'not a verify-audit record' };
  const row = rec.sourceHead.id == null ? null : one(db, 'SELECT id, hash FROM audit_log WHERE id = ?', rec.sourceHead.id);
  const matches = !!row && row.hash === rec.sourceHead.hash;
  return {
    ...base, recorded: true, matches, ok: !!rec.result?.ok, at: rec.verifiedAt ?? null, throughId: Number(rec.sourceHead.id),
    throughHead: rec.sourceHead.hash ? `${rec.sourceHead.hash.slice(0, 4)}…${rec.sourceHead.hash.slice(-4)}` : null,
    linksSince: matches ? Number(one(db, 'SELECT count(*) AS n FROM audit_log WHERE id > ?', rec.sourceHead.id).n) : null,
    problems: rec.result?.problemCount ?? (rec.result?.problems?.length ?? null), uncovered: rec.result?.uncovered ?? null,
  };
}

/** The two integrity levels, in words the GUI shows as they are: what was checked, by what, and when. */
export function integrityLabels(audit, v) {
  const linkage = audit.ok ? `linkage checked (${audit.linked.toLocaleString('en-US')} links)` : `linkage BROKEN at link ${audit.breaks.join(', ')}`;
  let content, contentState;
  if (!v || !v.recorded) { content = 'content not verified: no verify-audit record'; contentState = 'none'; }
  else if (!v.matches) { content = `content not verified: the verify-audit record (${utcTime(v.at)}) is for another chain`; contentState = 'mismatch'; }
  else if (!v.ok) { content = `verify-audit FAILED at ${utcTime(v.at)}: ${v.problems ?? '?'} problems`; contentState = 'failed'; }
  else {
    content = `content verified at ${utcTime(v.at)}, by verify-audit`;
    contentState = 'verified';
  }
  const since = contentState === 'verified' ? (v.linksSince ? `through link ${v.throughId}; ${v.linksSince} newer links linkage-checked only` : `through link ${v.throughId}, the head`) : null;
  return { linkage, content, contentState, since };
}

/** Audit chain head and a linkage check (each link's prev_hash is the previous link's hash). Digests are not recomputed here. */
export function auditInfo(db) {
  const rows = all(db, 'SELECT id, at, action, prev_hash, hash FROM audit_log ORDER BY id');
  let prev = 'undertow-audit-genesis', linked = 0, legacy = 0;
  const breaks = [];
  for (const r of rows) {
    if (r.hash == null) { legacy++; continue; }
    if (r.prev_hash !== prev) breaks.push(Number(r.id)); else linked++;
    prev = r.hash;
  }
  const last = rows.at(-1);
  return {
    links: rows.length, linked, legacy, breaks, ok: breaks.length === 0,
    head: last?.hash ?? null, headShort: last?.hash ? `${last.hash.slice(0, 4)}…${last.hash.slice(-4)}` : null, lastAt: last?.at ?? null,
    level: 'linkage',
    checked: 'here: prev_hash linkage only. Hashes and batch digests are recomputed by verify-audit: `npx tsx agent/observe/verify-audit-record.ts --db <store>` runs it on a VACUUM INTO copy and records the result for this view',
  };
}

/**
 * The current run's watchlist: its configured pools, plus pools it read itself (a discovering run has no list). Pools
 * that only an earlier run watched are not on it: they would read as stale forever once a watchlist changes. With no
 * run at all, every pool the store has read.
 */
function watchlist(db, cur) {
  const read = (runId) => all(db, `SELECT DISTINCT pool FROM observations WHERE kind IN ('pool-snapshot', 'pool-read-error') AND pool IS NOT NULL${runId ? ' AND run_id = ?' : ''}`, ...(runId ? [runId] : [])).map((r) => r.pool);
  if (!cur) return read(null);
  const fromRun = Array.isArray(cur.config?.pools) ? cur.config.pools : [];
  return [...new Set([...fromRun, ...read(cur.run.id)])];
}

function latestSnapshot(db, pool) {
  const r = one(db, "SELECT id, observed_at, available_at, slot, quality_tier, summary_json, payload_codec, run_id FROM observations WHERE pool = ? AND kind = 'pool-snapshot' ORDER BY observed_at DESC, id DESC LIMIT 1", pool);
  if (!r) return null;
  const s = parse(r.summary_json) || {};
  return {
    id: Number(r.id), observed_at: r.observed_at, slot: r.slot == null ? null : Number(r.slot), tier: r.quality_tier ?? s.quality?.tier ?? null,
    flags: s.quality?.flags ?? [], reasons: s.quality?.reasons ?? [], positions: s.positions ?? null, bins: s.bins ?? null,
    limitOrders: s.limitOrders ?? null, activeId: s.activeId ?? null, storage: s.storage ?? (r.payload_codec ? 'delta' : 'keyframe'), run_id: r.run_id,
  };
}

/** Pair name from the pool's latest CoinGecko record, while that record is still inside its 24 h retention. */
function pairName(db, pool, have) {
  if (!have.has('ephemeral_payloads')) return null;
  const r = one(db, `SELECT json_extract(e.payload_json, '$.baseSymbol') AS b, json_extract(e.payload_json, '$.quoteSymbol') AS q
    FROM observations o JOIN ephemeral_payloads e ON e.observation_id = o.id
    WHERE o.pool = ? AND o.kind = 'cg-pool' ORDER BY o.observed_at DESC LIMIT 1`, pool);
  return r && r.b && r.q ? `${r.b}/${r.q}` : null;
}

/**
 * The current observer run on its own: its completed cycles' scheduled reads, reads captured and skipped by budget,
 * and its 429s. The day ledger mixes every run of the day; the Phase 1 criteria are judged per run.
 */
function runStats(db, cur) {
  if (!cur) return null;
  const cyc = cycles(db, cur.run.id);
  let scheduled = 0, captured = 0, count = 0, longest = 0;
  // the first cycle's missedSlots are the slots between the store's previous read and this run's first slot: all of
  // them before this run started (a restart's gap, or another campaign's). They are not this run's; the per-day
  // figure and agent/observe/acceptance.ts count them for the campaign.
  const gapBeforeRun = Number(cyc[0]?.missedSlots ?? 0);
  for (const [i, c] of cyc.entries()) {
    scheduled += Number(c.pools ?? 0) * (1 + (i === 0 ? 0 : Number(c.missedSlots ?? 0)));
    captured += Number(c.read ?? 0);
    if (c.rpc429) { count = Math.max(count, Number(c.rpc429.count ?? 0)); longest = Math.max(longest, Number(c.rpc429.longestStreak ?? 0)); }
  }
  const s = cur.run.summary;
  if (s?.rpc429) { count = Math.max(count, Number(s.rpc429.count ?? 0)); longest = Math.max(longest, Number(s.rpc429.longestStreak ?? 0)); }
  const lastAt = cyc.at(-1)?.at ?? null;
  const missedSinceLast = cur.run.stalled?.missedSlots ?? 0;
  scheduled += missedSinceLast * Number(cur.run.pools ?? 0);
  const skipped = lastAt ? Number(one(db, "SELECT count(*) AS n FROM observations WHERE run_id = ? AND kind = 'pool-skipped' AND available_at <= ?", cur.run.id, lastAt).n) : 0;
  return {
    runId: cur.run.id, cycles: cyc.length, since: cyc[0]?.slot ?? cyc[0]?.at ?? cur.run.started_at,
    scheduled, captured, skipped, captureRate: scheduled ? (captured + skipped) / scheduled : null, gapBeforeRun,
    rpc429: { count, longestStreak: longest },
  };
}

/** Which runs reached the day ledger's longest 429 streak (each run's streak is the longest of its process). */
function dayStreakRuns(db, day, dayLongest) {
  if (!day || !dayLongest) return [];
  const best = new Map();
  for (const c of cycles(db, null)) {
    if (!c.at || c.at.slice(0, 10) !== day || !c.rpc429) continue;
    best.set(c.run_id, Math.max(best.get(c.run_id) ?? 0, Number(c.rpc429.longestStreak ?? 0)));
  }
  return [...best].filter(([, n]) => n >= dayLongest).map(([run]) => run);
}

function staleAfterSec(cur) { return cur?.run?.cadenceSec ? cur.run.cadenceSec * 2 + 300 : 3900; }

/** Data health: runs, daily budget against caps, RPC reads and 429s, capture rate, audit head, stale pools, kill switch, retention. */
export function getHealth(db, { now = Date.now(), dbFile = null, killFile = null, verifyFile = null } = {}) {
  const have = objects(db);
  const cur = currentRun(db, now);
  const today = iso(now).slice(0, 10);
  const days = all(db, 'SELECT day, counter, n, updated_at FROM budget_ledger ORDER BY day DESC');
  const byDay = {};
  for (const r of days) (byDay[r.day] ??= {})[r.counter] = Number(r.n);
  const latestDay = days[0]?.day ?? null;
  const day = byDay[today] ? today : latestDay;
  const L = (day && byDay[day]) || {};
  const caps = cur?.run?.dailyCaps || {};
  const budget = [
    { counter: 'gpa', label: 'getProgramAccounts', n: L.gpa ?? 0, cap: caps.gpa ?? null },
    { counter: 'rpc-other', label: 'other RPC requests', n: L['rpc-other'] ?? 0, cap: caps.rpcOther ?? null },
    { counter: 'coingecko', label: 'CoinGecko calls', n: L.coingecko ?? 0, cap: caps.cg ?? null },
  ];
  // the Phase 1 capture criterion (agent/observe/acceptance.ts): reads captured or skipped by budget, over reads due.
  // Due = the cycles' scheduled reads plus the reads of slots a restart found missed ('missed-pool-slots', booked on the
  // day of the restart). Slots missed while no observer runs are not in the ledger until one starts again.
  const slots = L['scheduled-pool-slots'] ?? null, reads = L['pool-reads'] ?? null;
  const missedReads = L['missed-pool-slots'] ?? 0, skippedReads = L['pool-skipped-by-budget'] ?? 0;
  const due = slots == null ? null : slots + missedReads;
  const rpc = {
    day, poolReads: reads, scheduledSlots: slots, missedReads, skippedReads, dueReads: due, captureRate: due ? ((reads ?? 0) + skippedReads) / due : null,
    rpc429: L['rpc-429'] ?? 0, longest429Streak: L['rpc-429-longest-streak'] ?? 0,
    deltaChecksOk: L['delta-checks-ok'] ?? 0, deltaChecksFailed: L['delta-checks-failed'] ?? 0,
    readErrors24h: Number(one(db, "SELECT count(*) AS n FROM observations WHERE kind = 'pool-read-error' AND observed_at >= ?", iso(now - 86_400_000)).n),
  };
  rpc.longest429StreakRuns = dayStreakRuns(db, day, rpc.longest429Streak);
  const staleSec = staleAfterSec(cur);
  const pools = watchlist(db, cur).map((p) => {
    const s = latestSnapshot(db, p);
    const age = s ? Math.round((now - Date.parse(s.observed_at)) / 1000) : null;
    return { pool: p, lastRead: s?.observed_at ?? null, ageSec: age, tier: s?.tier ?? null, stale: !s || age > staleSec };
  });
  const tiers = Object.fromEntries(all(db, "SELECT ifnull(quality_tier, 'none') AS t, count(*) AS n FROM observations WHERE kind IN ('pool-snapshot', 'pool-read-error') GROUP BY 1").map((r) => [r.t, Number(r.n)]));
  const lastPurge = have.has('purges') ? one(db, 'SELECT at, scope, payloads_deleted, features_deleted FROM purges ORDER BY id DESC LIMIT 1') : null;
  // The observer purges at the start of each cycle, so a CoinGecko row lives up to one cadence past its 24 h expiry by
  // design. It is overdue only once a cycle should have purged it: expired more than one cadence and 5 min ago.
  const purgeGraceSec = (cur?.run?.cadenceSec ?? 1800) + 300;
  const overdueAt = iso(now - purgeGraceSec * 1000);
  const ret = (t) => (have.has(t) ? one(db, `SELECT count(*) AS n, ifnull(sum(expires_at <= ?), 0) AS late FROM "${t}" WHERE expires_at IS NOT NULL AND expires_at <= ?`, overdueAt, iso(now)) : { n: 0, late: 0 });
  const pay = ret('ephemeral_payloads'), fv = ret('features');
  const overdue = Number(pay.late), overdueFeatures = Number(fv.late);
  const awaitingPurge = { payloads: Number(pay.n) - overdue, features: Number(fv.n) - overdueFeatures };
  const blobs = have.has('blobs') ? one(db, 'SELECT count(*) AS n, ifnull(sum(size), 0) AS raw, ifnull(sum(length(bytes)), 0) AS gz FROM blobs') : null;
  const kf = killFile ?? (dbFile ? defaultKillFile(dbFile) : null);
  let file = null;
  if (dbFile) {
    const size = (f) => { try { return statSync(f).size; } catch { return null; } };
    file = { path: dbFile, bytes: size(dbFile), walBytes: size(dbFile + '-wal') };
  }
  const audit = auditInfo(db);
  const vf = verifyFile ?? (dbFile ? defaultVerifyFile(dbFile) : null);
  audit.content = readVerification(db, vf);
  audit.labels = integrityLabels(audit, audit.content);
  return {
    now: iso(now), run: cur?.run ?? null, budget, rpc, thisRun: runStats(db, cur), staleAfterSec: staleSec,
    pools, stalePools: pools.filter((p) => p.stale).map((p) => p.pool), tiers,
    audit,
    kill: { file: kf, present: kf ? existsSync(kf) : null, note: 'the observer also stops on UNDERTOW_KILL=1 in its own environment, which this GUI cannot see' },
    retention: { lastPurge: lastPurge ?? null, overduePayloads: overdue, overdueFeatures, awaitingPurge, purgeGraceSec },
    blobs: blobs && { n: Number(blobs.n), rawBytes: Number(blobs.raw), storedBytes: Number(blobs.gz) },
    store: file,
  };
}

/**
 * Ebb's mood: a research state, never a market or P&L state (agent/ui/mascot/EBB.md, "Moods"). In order:
 *   fail   an experiment rejected (status 'abandoned') or a model invalidated (promoted to 'retired'), last 7 days
 *   warn   insufficient evidence (a hypothesis 'inconclusive') or a data-quality concern in the observer's own record
 *   party  a pre-registered validation criterion met, last 7 days: a registered hypothesis 'supported', or 'rejected' after
 *          testing (its falsifier met); in the legacy table, 'supported' or 'refuted'
 *   think  a hypothesis under evaluation (registered or testing; legacy 'active'), or an experiment registered or running
 *   idle   observing (drafts the rule checker rejected, or that wait for registration, do not count)
 * It reads the hypothesis registry (migration 6), the legacy hypotheses table, experiments, promotions and the health record. It never reads paper_trades, evaluations or any
 * P&L, so simulated profit going up or down cannot move it.
 */
export const MOODS = {
  idle: 'observing', think: 'a hypothesis under evaluation', warn: 'insufficient evidence or a data-quality concern',
  fail: 'an experiment rejected or a model invalidated', party: 'a pre-registered validation criterion met',
};
export function researchMood(db, health, now = Date.now()) {
  const have = objects(db);
  const since = iso(now - 7 * 86_400_000);
  const count = (t, where, ...a) => (have.get(t) === 'table' ? Number(one(db, `SELECT count(*) AS n FROM "${t}" WHERE ${where}`, ...a).n) : 0);
  const out = (mood, reason, evidence = []) => ({ mood, meaning: MOODS[mood], reason, evidence });
  // hypotheses and experiments are mutable: when one reached a status is the audit link that wrote it
  const reached = (t, statuses) => Number(one(db, `SELECT count(DISTINCT row_key) AS n FROM audit_log WHERE tbl = ? AND action IN ('insert', 'update') AND at >= ?
    AND json_extract(after_json, '$.status') IN (${statuses.map(() => '?').join(', ')})`, t, since, ...statuses).n);
  const rejected = count('experiments', "status = 'abandoned'") ? reached('experiments', ['abandoned']) : 0;
  const retired = count('promotions', "to_stage = 'retired' AND decided_at >= ?", since);
  if (rejected || retired) {
    return out('fail', [rejected && `${rejected} experiment${rejected > 1 ? 's' : ''} rejected`, retired && `${retired} model version${retired > 1 ? 's' : ''} invalidated`].filter(Boolean).join(' and ') + ' in the last 7 days.');
  }
  const concerns = [];
  const H = health, T = H.thisRun;
  if (H.run?.status === 'stalled') concerns.push(`the observer run has stalled: no cycle since ${utcTime(H.run.stalled.lastActivity)}, and its process is probably gone (reboot, sleep or crash)`);
  else if (!H.run || H.run.status !== 'running') concerns.push('no observer run is going');
  if (T && T.rpc429.longestStreak > 3) concerns.push(`this run hit ${T.rpc429.longestStreak} consecutive 429s (the Phase 1 limit is 3)`);
  if (T && T.captureRate != null && T.captureRate < 0.95) concerns.push(`this run captured ${(T.captureRate * 100).toFixed(1)} % of its scheduled reads (target 95 %)`);
  if (H.rpc.deltaChecksFailed) concerns.push(`${H.rpc.deltaChecksFailed} delta reconstructions failed today`);
  if (H.stalePools.length) concerns.push(`${H.stalePools.length} pool${H.stalePools.length > 1 ? 's have' : ' has'} no fresh read`);
  if (!H.audit.ok) concerns.push('the audit chain linkage is broken');
  if (H.audit.labels && (H.audit.labels.contentState === 'failed' || H.audit.labels.contentState === 'mismatch')) concerns.push(H.audit.labels.content);
  if (H.retention.overduePayloads || H.retention.overdueFeatures) concerns.push('CoinGecko data is past its 24 h retention');
  if (H.kill.present) concerns.push('the KILL file is present');
  const inconclusive = count('hypotheses', "status = 'inconclusive'");
  if (inconclusive) concerns.push(`${inconclusive} hypothesis${inconclusive > 1 ? 'es are' : ' is'} inconclusive (not enough evidence)`);
  if (concerns.length) return out('warn', concerns[0].charAt(0).toUpperCase() + concerns[0].slice(1) + '.', concerns);
  const reg = have.has('hypothesis_status');
  const metReg = reg ? Number(one(db, "SELECT count(DISTINCT hypothesis_id) AS n FROM hypothesis_events WHERE at >= ? AND (to_status = 'supported' OR (to_status = 'rejected' AND from_status = 'testing'))", since).n) : 0;
  const met = metReg + (count('hypotheses', "status IN ('supported', 'refuted')") ? reached('hypotheses', ['supported', 'refuted']) : 0);
  if (met) return out('party', `${met} hypothesis${met > 1 ? 'es' : ''} met a pre-registered criterion (supported, or refuted by its falsifier) in the last 7 days.`);
  const active = (reg ? Number(one(db, "SELECT count(*) AS n FROM hypothesis_status WHERE status IN ('registered', 'testing')").n) : 0)
    + count('hypotheses', "status = 'active'") + count('experiments', "status IN ('registered', 'running')");
  if (active) return out('think', `${active} hypothes${active > 1 ? 'es and experiments are' : 'is or experiment is'} under evaluation.`);
  return out('idle', 'Observing. Nothing is under evaluation yet.');
}

/** Everything the status bar and the empty states need, in one call. */
export function getState(db, opts = {}) {
  const now = opts.now ?? Date.now();
  const cur = currentRun(db, now);
  const cyc = cycles(db, cur?.run?.id);
  const allCycles = cycles(db, null);
  const last = cyc.at(-1) ?? null;
  const counts = tableCounts(db);
  const mig = one(db, 'SELECT max(version) AS v FROM schema_migrations');
  const lastRead = one(db, "SELECT max(observed_at) AS t FROM observations WHERE kind = 'pool-snapshot'")?.t ?? null;
  const health = getHealth(db, { ...opts, now });
  const empty = {};
  for (const t of RESEARCH_TABLES) if (!counts[t]) empty[t] = ROADMAP[t];
  return {
    now: iso(now), mode: 'PAPER ONLY',
    store: { ...(health.store || {}), schemaVersion: mig ? Number(mig.v) : null, sqlite: one(db, 'SELECT sqlite_version() AS v').v, readOnly: true },
    // the current run as the health view sees it (a 'running' row whose process died shows as stalled here too)
    run: cur?.run ?? null, runs: getRuns(db).map((r) => (cur && r.id === cur.run.id ? cur.run : r)),
    cycle: last && { n: last.cycle ?? cyc.length, slot: last.slot ?? null, at: last.at, pools: last.pools ?? null, read: last.read ?? null, missedSlots: last.missedSlots ?? null, rpc429: last.rpc429 ?? null },
    cyclesTotal: allCycles.length, lastRead, next: nextSlot(cur?.run, now),
    audit: health.audit, kill: health.kill, counts, empty, roadmap: ROADMAP, built: BUILT, ebb: researchMood(db, health, now),
    champion: counts.promotions ? one(db, "SELECT model_version_id FROM promotions WHERE to_stage = 'paper' ORDER BY rowid DESC LIMIT 1")?.model_version_id ?? null : null,
    health,
  };
}

const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));

/** One log line per audit link (run start/end, batches with what they wrote, purges) and per read error, newest first. */
export function getLogs(db, { limit = 200 } = {}) {
  const lim = Math.max(1, Math.min(2000, Number(limit) || 200));
  const lines = [];
  for (const r of all(db, 'SELECT id, at, tbl, row_key, action, reason, run_id, digest_json, after_json, hash FROM audit_log ORDER BY id DESC LIMIT ?', lim)) {
    const d = parse(r.digest_json) || {};
    let tag = 'AUDIT', text;
    if (r.tbl === 'runs') {
      tag = 'RUN';
      const a = parse(r.after_json) || {};
      const s = parse(a.summary_json);
      text = r.action === 'insert' ? `start ${a.id ?? r.run_id} (${a.kind ?? 'run'}, code ${short(a.code_commit, 7) ?? '?'})`
        : `${a.status ?? r.reason ?? 'update'} ${a.id ?? r.run_id}${s?.reason ? `: ${s.reason}` : ''}${s?.cycles != null ? ` after ${s.cycles} cycles` : ''}`;
    } else if (r.action === 'purge') {
      tag = 'PURGE';
      const pay = (d.payloads || []).reduce((n, [a, b]) => n + (b - a + 1), 0);
      text = `${r.reason ?? 'purge'}: ${pay} CoinGecko payloads, ${fmtN(d.features ?? 0)} feature values deleted`;
    } else if (r.action === 'batch') {
      const s = d.summary || {};
      const tb = Object.entries(d.tables || {}).map(([t, v]) => `${t} +${fmtN(v.count)}${v.expiring ? ` (${fmtN(v.expiring)} expire in 24 h)` : ''}`).join(', ');
      if (r.row_key === 'observe-cycle') {
        tag = 'CYCLE';
        text = `cycle ${s.cycle ?? '?'} slot ${String(s.slot ?? '').slice(11, 16)}: ${s.read ?? '?'}/${s.pools ?? '?'} pools read` +
          `${s.missedSlots ? `, ${s.missedSlots} missed` : ''}${s.rpc429 ? `, 429s ${s.rpc429.count} (streak ${s.rpc429.longestStreak})` : ''}${tb ? `; ${tb}` : ''}`;
      } else text = `batch ${r.row_key}${r.reason ? ` (${r.reason})` : ''}${tb ? `: ${tb}` : ': no rows'}`;
    } else text = `${r.action} ${r.tbl} ${r.row_key}${r.reason ? ` (${r.reason})` : ''}`;
    lines.push({ at: r.at, src: 'audit_log', id: Number(r.id), tag, run_id: r.run_id, text, hash: short(r.hash, 8) });
  }
  for (const r of all(db, "SELECT id, observed_at, pool, summary_json FROM observations WHERE kind = 'pool-read-error' ORDER BY observed_at DESC LIMIT ?", lim)) {
    const s = parse(r.summary_json) || {};
    lines.push({ at: r.observed_at, src: 'observations', id: Number(r.id), tag: 'ERROR', run_id: null, text: `read failed ${short(r.pool, 8)}…${s.error ? `: ${String(s.error).slice(0, 160)}` : ''}`, hash: null });
  }
  lines.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id));
  return { lines: lines.slice(0, lim), limit: lim };
}

/** A value for display: numbers as they are, small structures parsed, large ones cut to a preview string. */
export const PREVIEW_CHARS = 240;
function featureValue(r) {
  if (r.value_num != null) return { value: Number(r.value_num), truncated: false };
  if (r.value_json == null) return { value: null, truncated: false };
  if (r.value_json.length > PREVIEW_CHARS) return { value: r.value_json.slice(0, PREVIEW_CHARS) + '…', truncated: true };
  const v = parse(r.value_json);
  return { value: v === null ? r.value_json : v, truncated: false };
}

/**
 * Latest read of every watchlist pool with its quality tier and the feature values computed on that read.
 * No anomaly tiers or edges here: detector hits are served by getAnomalies, and edges need the evaluator (ROADMAP.evaluations).
 */
export function getPools(db, { now = Date.now() } = {}) {
  const have = objects(db);
  const cur = currentRun(db, now);
  const fcols = columns(db, 'features');
  const hasFlags = fcols.has('quality_flags');
  const hasTiers = have.has('feature_tiers');
  const reg = new Map(all(db, 'SELECT name, version, unit, definition FROM feature_registry').map((r) => [`${r.name}@${r.version}`, r]));
  const contracts = have.has('feature_contracts')
    ? new Map(all(db, 'SELECT name, version, contract_json FROM feature_contracts').map((r) => [`${r.name}@${r.version}`, parse(r.contract_json) || {}]))
    : null;
  const staleSec = staleAfterSec(cur);
  const pools = watchlist(db, cur).map((pool) => {
    const snap = latestSnapshot(db, pool);
    const age = snap ? Math.round((now - Date.parse(snap.observed_at)) / 1000) : null;
    let features = [];
    if (snap) {
      const rows = all(db, `SELECT f.id, f.name, f.version, f.params_key, f.value_num, f.value_json, f.inputs_at, f.available_at, f.expires_at
          ${hasFlags ? ', f.quality_flags' : ''}${hasTiers ? ', t.research_valid' : ''}
        FROM features f ${hasTiers ? 'LEFT JOIN feature_tiers t ON t.id = f.id' : ''}
        WHERE f.pool = ? AND f.available_at >= ? AND f.observation_id = ? ORDER BY f.name, f.version, f.params_key`, pool, snap.observed_at, snap.id);
      features = rows.map((r) => {
        const k = `${r.name}@${r.version}`;
        const c = contracts?.get(k);
        const v = featureValue(r);
        return {
          name: r.name, version: Number(r.version), params: r.params_key, value: v.value, truncated: v.truncated, unit: reg.get(k)?.unit ?? null,
          inputs_at: r.inputs_at, available_at: r.available_at,
          coingecko: r.expires_at != null, expires_at: r.expires_at,
          flags: hasFlags ? parse(r.quality_flags) : null,
          researchValid: hasTiers ? (r.research_valid == null ? null : !!r.research_valid) : null,
          sourceClass: c?.sourceClass ?? null, tierRequired: c?.tierRequired ?? null,
        };
      });
    }
    const key = {};
    for (const k of KEY_FEATURES) {
      const f = features.find((x) => x.name === k.name && x.params === k.params);
      key[k.key] = f ? f.value : undefined;
    }
    return { pool, pair: pairName(db, pool, have), snapshot: snap, ageSec: age, stale: !snap || age > staleSec, key, features };
  });
  return {
    now: iso(now), keyFeatures: KEY_FEATURES, staleAfterSec: staleSec, pools,
    contracts: contracts ? 'Feature contracts present: research-valid comes from the feature_tiers view' : 'This store predates feature contracts (migration 3): tiers are the snapshot quality tier only',
    notBuilt: { anomalies: ROADMAP.anomalies, edges: ROADMAP.evaluations },
  };
}

const parseIssues = (s) => (parse(s) || []).map((i) => ({ code: i.code, message: i.message, feature: i.feature ?? null }));
const schemaOf = (db) => { const m = one(db, 'SELECT max(version) AS v FROM schema_migrations'); return m ? Number(m.v) : null; };

/**
 * The hypothesis registry (migration 6, agent/hypotheses): every draft with the rule checker's verdict and its current
 * status (the latest lifecycle event), registrations with their prereg hash, the trial counter per family, and the
 * Phase 5 prereg check (the hypothesis_prereg_gaps view, plus the hash recomputed from the stored document).
 * available = false when the store predates migration 6.
 */
export const HYPOTHESIS_STATUSES = ['proposed', 'rejected', 'registered', 'testing', 'supported', 'retired'];
export function getHypotheses(db) {
  const have = objects(db);
  const notBuilt = {
    llm: 'LLM drafting is off: no API key, and the daily LLM token cap is 0 (spec §9). Drafts come from templates and detectors only.',
    verdicts: 'Supported / rejected-by-test need an evaluator verdict. The F1 evaluator is built (agent/evaluator); the F2 signal estimands are defined (ESTIMANDS.md §9) but not computed yet.',
  };
  if (!have.has('hypothesis_status')) return { available: false, schemaVersion: schemaOf(db), drafts: [], lifecycle: null, families: [], prereg: null, notBuilt };
  const drafts = all(db, `SELECT s.*, (SELECT prereg_json FROM hypothesis_registry r WHERE r.id = s.hypothesis_id) AS prereg_json
      FROM hypothesis_status s ORDER BY s.proposed_at DESC, s.draft_id`).map((r) => {
    const ev = parse(r.anomalies_json) || [];
    return {
      draft: r.draft_id, hypothesis: r.hypothesis_id, family: r.family, origin: r.origin, template: r.template, statement: r.statement,
      verdict: r.verdict, issues: parseIssues(r.errors_json), status: r.status, statusAt: r.status_at, statusReason: r.status_reason,
      trialNo: r.trial_no == null ? null : Number(r.trial_no), preregHash: r.prereg_hash, preregHashShort: short(r.prereg_hash, 12),
      preregHashOk: r.prereg_json == null ? null : createHash('sha256').update(r.prereg_json).digest('hex') === r.prereg_hash,
      registeredAt: r.registered_at, outcomeFrom: r.outcome_from, holdoutFrom: r.holdout_from, anomalies: ev.length, proposedAt: r.proposed_at,
    };
  });
  const lifecycle = Object.fromEntries(HYPOTHESIS_STATUSES.map((k) => [k, drafts.filter((d) => d.status === k).length]));
  lifecycle.rejectedByChecker = drafts.filter((d) => d.status === 'rejected' && d.verdict === 'fail').length;
  lifecycle.rejectedByTest = drafts.filter((d) => d.status === 'rejected' && d.hypothesis).length;
  const gaps = all(db, 'SELECT hypothesis_id, problem FROM hypothesis_prereg_gaps').map((r) => ({ hypothesis: r.hypothesis_id, problem: r.problem }));
  const registered = drafts.filter((d) => d.hypothesis);
  return {
    available: true, schemaVersion: schemaOf(db), drafts, lifecycle,
    families: all(db, 'SELECT * FROM family_trials ORDER BY family').map((r) => ({ ...r })),
    prereg: {
      registered: registered.length, gaps, hashMismatch: registered.filter((d) => d.preregHashOk === false).map((d) => d.hypothesis),
      ok: !gaps.length && registered.every((d) => d.preregHashOk !== false),
      checked: 'hypothesis_prereg_gaps view and the sha256 of each stored prereg document; the audit-link date is checked by `npx tsx agent/hypotheses/cli.ts check`',
    },
    notBuilt,
  };
}

/**
 * Detector hits, newest first (agent/hypotheses/detectors.ts): deterministic rules over stored chain features, read
 * point in time. Each with its pool, score, the template it proposes and the drafts that cite it. Only the 'unusual'
 * tier exists: significance needs a registered test.
 */
export function getAnomalies(db, { limit = 200 } = {}) {
  const lim = Math.max(1, Math.min(2000, Number(limit) || 200));
  const have = objects(db);
  const notBuilt = {
    significant: 'No significant tier yet: a hit becomes significant only through a registered hypothesis and an evaluator verdict (the F2 signal estimands are not computed yet).',
    ladder: 'Actionable and executable tiers come from the evaluator and edges after costs (Phase 6), not from detectors.',
  };
  if (!have.has('anomalies')) return { available: false, schemaVersion: schemaOf(db), total: 0, limit: lim, rows: [], byDetector: [], notBuilt };
  const cites = new Map();
  if (have.has('hypothesis_drafts')) {
    for (const r of all(db, 'SELECT d.id AS draft, j.value AS anomaly FROM hypothesis_drafts d, json_each(d.anomalies_json) j')) {
      const l = cites.get(r.anomaly) || []; l.push(r.draft); cites.set(r.anomaly, l);
    }
  }
  const pairs = new Map();
  const pairOf = (pool) => { if (!pairs.has(pool)) pairs.set(pool, pairName(db, pool, have)); return pairs.get(pool); };
  const rows = all(db, 'SELECT id, detector, pool, observation_id, as_of, inputs_at, score, tier, direction, summary, details_json FROM anomalies ORDER BY as_of DESC, id LIMIT ?', lim).map((r) => {
    const d = parse(r.details_json) || {};
    return {
      id: r.id, detector: r.detector, pool: r.pool, pair: pairOf(r.pool), observationId: r.observation_id, asOf: r.as_of, inputsAt: r.inputs_at,
      score: Number(r.score), scoreUnit: d.unit ?? null, tier: r.tier, direction: r.direction, summary: r.summary, template: d.template ?? null, drafts: cites.get(r.id) || [],
    };
  });
  return {
    available: true, schemaVersion: schemaOf(db), total: Number(one(db, 'SELECT count(*) AS n FROM anomalies').n), limit: lim, rows,
    byDetector: all(db, 'SELECT detector, count(*) AS n, count(DISTINCT pool) AS pools, max(as_of) AS last FROM anomalies GROUP BY detector ORDER BY detector').map((r) => ({ detector: r.detector, n: Number(r.n), pools: Number(r.pools), last: r.last })),
    notBuilt,
  };
}

/** Feature definitions, newest version per name, for the pool view's legend. */
export function getRegistry(db) {
  return all(db, 'SELECT name, version, unit, definition, inputs_json, module FROM feature_registry ORDER BY name, version')
    .map((r) => ({ name: r.name, version: Number(r.version), unit: r.unit, definition: r.definition, inputs: parse(r.inputs_json), module: r.module }));
}

/**
 * Route one API request. Returns { status, body } (body is JSON-serialisable). GET only; unknown paths are 404.
 * opts: { dbFile, killFile, now }
 */
export function handleApi(method, url, opts) {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, body: { error: 'read-only API: GET only' } };
  const u = new URL(url, 'http://127.0.0.1');
  const routes = {
    '/api/state': (db) => getState(db, opts),
    '/api/health': (db) => getHealth(db, opts),
    '/api/runs': (db) => ({ runs: getRuns(db) }),
    '/api/logs': (db) => getLogs(db, { limit: u.searchParams.get('limit') }),
    '/api/pools': (db) => getPools(db, opts),
    '/api/registry': (db) => ({ features: getRegistry(db) }),
    '/api/hypotheses': (db) => getHypotheses(db),
    '/api/anomalies': (db) => getAnomalies(db, { limit: u.searchParams.get('limit') }),
  };
  const fn = routes[u.pathname];
  if (!fn) return { status: 404, body: { error: 'unknown endpoint', endpoints: Object.keys(routes) } };
  try {
    return { status: 200, body: withStore(opts.dbFile, fn) };
  } catch (e) {
    return { status: 503, body: { error: String(e?.message ?? e), store: opts.dbFile } };
  }
}
