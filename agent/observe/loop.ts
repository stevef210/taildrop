/**
 * Undertow observation loop: point-in-time feature snapshots of a small pool cohort.
 *
 * Each cycle:
 *   0. purge CoinGecko payloads and CoinGecko-derived values past their 24 h retention;
 *   1. one batched CoinGecko read for the cohort (payloads kept 24 h at most);
 *   2. each pool: chain snapshot (TailDrop's loadPoolSnapshot through the shared, method-aware RPC limiter at
 *      background priority, behind the read-only RPC guard), quality tier, storage as a keyframe or a delta on the
 *      previous read, then every registered feature;
 *   3. cohort-level features once the whole cycle is read;
 *   4. one audit-chain link with a digest of every append-only row the cycle wrote.
 * Reads only: no wallet, no signing, no transaction.
 *
 * Kill switch: the file `killFile` (default agent/data/KILL) or UNDERTOW_KILL=1 stops the loop before the next
 * pool and during sleeps; so does the AbortSignal (SIGINT in the CLI). Per-run caps end the run cleanly: status
 * "stopped", the reason in runs.summary_json. Per-UTC-day caps (a ledger in the store, shared by every run and process)
 * either stop the run (default) or, with onDailyCap "skip", record each pool the cap keeps from being read as
 * pool-skipped and wait for the next cycle.
 *
 * Long runs: `align` starts cycles on multiples of the cadence (UTC; :00 and :30 for 30 min) and records slots that
 * were missed (host asleep, process down) as schedule-gap observations; `until` ends the run at a fixed time, so a
 * restarted run keeps the same schedule and end. Every delta stored is rebuilt from the store and compared with the
 * full snapshot. The day's counts (reads, errors, skips, missed pool slots, delta checks, 429s and the longest run of
 * consecutive 429s) go to the per-day ledger.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { Connection } from "@solana/web3.js";
import { createConnection, withRpcPriority, type RpcStats } from "../../src/data/rpc.js";
import { loadPoolSnapshot, poolPrograms, DLMM_PROGRAM_ID, type PoolSnapshot } from "../../src/data/meteora.js";
import { CoinGecko, type PoolSummary } from "../../src/data/coingecko.js";
import { encodeSnapshot, decodeSnapshot } from "../../src/fixture.js";
import { cgExpiry, type Store } from "../store/db.js";
import { canonicalJson, REPO_ROOT, sha256 } from "../store/provenance.js";
import { canonicalize, DELTA_CODEC, diffSnapshots, KEYFRAME_MS } from "../store/snapshot-codec.js";
import { computeFeatures, persistFeatures } from "./engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "./registry.js";
import type { Cost, FeatureInputs } from "./features/types.js";
import { MAX_GAP_MIN } from "./features/change.js";
import { guardConnection } from "./rpc-guard.js";
import { snapshotQuality } from "./quality.js";

export const DEFAULT_KILL_FILE = path.join(REPO_ROOT, "agent", "data", "KILL");

/** Hard ceilings: options above these are refused, not clamped silently. */
export const LIMITS = { maxPools: 25, minCadenceSec: 60, maxCycles: 500 };
/** Worst case getProgramAccounts calls for one pool read (3 reconciliation attempts × 2). */
export const GPA_PER_POOL_MAX = 6;

export interface ObserverCaps {
  maxPools: number;
  maxCycles: number;
  /** wall time for the whole run */
  maxRunMs: number;
  /** Solana JSON-RPC requests for the whole run (retries included) */
  maxRpcRequests: number;
  /** CoinGecko HTTP calls for the whole run */
  maxCgCalls: number;
  /** V8 heap; checked before each pool */
  maxHeapMb: number;
  /** feature compute time per pool before the remaining features are skipped */
  poolFeatureBudgetMs: number;
  /** most expensive feature tier computed */
  maxCost: Cost;
}

export const DEFAULT_CAPS: ObserverCaps = {
  maxPools: 8, maxCycles: 1, maxRunMs: 30 * 60_000, maxRpcRequests: 400, maxCgCalls: 60, maxHeapMb: 1536, poolFeatureBudgetMs: 20_000, maxCost: "expensive",
};

/**
 * Per-UTC-day caps across runs and processes (budget_ledger). The public endpoint allows about 69k
 * getProgramAccounts per IP per day and the TailDrop collector already uses about 18k of them.
 */
export interface DailyCaps { gpa: number; rpcOther: number; cg: number }
export const DEFAULT_DAILY_CAPS: DailyCaps = { gpa: 10_000, rpcOther: 50_000, cg: 5_000 };

export interface Usage { gpa: number; rpcOther: number; cg: number }

export interface RpcHealth {
  rateLimited: number;
  /** longest run of consecutive 429s since the sources were created */
  longestStreak: number;
  currentStreak: number;
  /** longest run since the last takeWindow() (per-day ledger) */
  windowLongest: number;
}

export interface Sources {
  /** one pool's chain snapshot */
  snapshot(pool: string): Promise<PoolSnapshot>;
  /** CoinGecko records for these pools, with the time the response arrived */
  coingecko(pools: string[]): Promise<{ at: string | null; pools: PoolSummary[] }>;
  /** discover a cohort (DLMM only) */
  discover?(n: number): Promise<PoolSummary[]>;
  /** cumulative calls that reached the network (retries included) */
  usage(): Usage;
  /** HTTP 429 answers from the RPC endpoint, and the longest run of consecutive ones */
  rpcHealth?(): RpcHealth;
  /** the longest run of consecutive 429s since the last call, then start a new window */
  takeRpcWindow?(): number;
  describe(): Record<string, unknown>;
}

export interface ObserverOptions {
  store: Store;
  pools?: string[];
  discover?: number;
  cadenceSec: number;
  caps?: Partial<ObserverCaps>;
  dailyCaps?: Partial<DailyCaps>;
  killFile?: string;
  signal?: AbortSignal;
  /** keep each snapshot (keyframe or delta) in the store; needed for "what changed" across runs and for replay */
  keepSnapshots?: boolean;
  /** start cycles on multiples of the cadence (UTC) and record missed slots */
  align?: boolean;
  /** aligned runs: slots start this many seconds after each multiple of the cadence (900 with 1800 s: :15 and :45) */
  offsetSec?: number;
  /** end the run (status ok) at this time, epoch ms */
  until?: number;
  /** at a per-day cap: stop the run (default) or skip pools until the day's budget allows reads again */
  onDailyCap?: "stop" | "skip";
  sources?: Sources;
  features?: RegisteredFeature[];
  log?: (msg: string) => void;
  now?: () => number;
  /** wait (tests pass a fake clock) */
  sleep?: (ms: number) => Promise<void>;
}

export interface ObserverSummary {
  runId: string;
  status: "ok" | "stopped" | "killed" | "failed";
  reason: string | null;
  cycles: number;
  pools: string[];
  snapshots: number;
  readErrors: number;
  features: number;
  featureErrors: number;
  /** CoinGecko-derived values not stored because their data was already past retention */
  expiredSkipped: number;
  observations: number;
  rpcRequests: number;
  cgCalls: number;
  purged: { payloads: number; features: number };
  tiers: Record<string, number>;
  /** pool reads not made because a per-day cap was reached (onDailyCap "skip") */
  skippedByBudget: number;
  /** whole cycles missed (aligned runs: host asleep, process down) */
  missedSlots: number;
  /** stored deltas rebuilt from the store and compared with the full snapshot */
  deltaChecks: { ok: number; failed: number };
  rpc429: { count: number; longestStreak: number } | null;
  storage: { keyframes: number; deltas: number; medianFullBytesGz: number | null; medianDeltaBytesGz: number | null; medianChangedPositions: number | null; medianChangedBins: number | null };
  /** today's ledger after the run */
  day: { date: string; usage: Record<string, number>; caps: DailyCaps };
  ms: number;
}

/**
 * 429 tracking per RPC host. TailDrop's limiter (src/data/rpc.ts) calls the global fetch for every attempt, retries
 * included, so a wrapper around it sees each answer in order.
 */
const health = new Map<string, RpcHealth>();
function trackRpcHealth(host: string): RpcHealth {
  let h = health.get(host);
  if (h) return h;
  health.set(host, (h = { rateLimited: 0, longestStreak: 0, currentStreak: 0, windowLongest: 0 }));
  const g = globalThis as any;
  if (!g.fetch.__undertowHealth) {
    const orig = g.fetch;
    const wrapped = async (input: any, init?: any) => {
      const res: Response = await orig(input, init);
      try {
        const x = health.get(new URL(typeof input === "string" ? input : input?.url ?? String(input)).host);
        if (x) {
          if (res.status === 429) { x.rateLimited++; x.currentStreak++; x.longestStreak = Math.max(x.longestStreak, x.currentStreak); x.windowLongest = Math.max(x.windowLongest, x.currentStreak); }
          else x.currentStreak = 0;
        }
      } catch { /* not a URL we track */ }
      return res;
    };
    wrapped.__undertowHealth = true;
    g.fetch = wrapped;
  }
  return h;
}

/** Live sources: TailDrop's RPC client (profile from RPC_URL, src/data/rpc.ts) behind the read-only guard, and CoinGecko client. */
export function liveSources(rpcUrl = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com"): Sources {
  const { conn: raw, stats } = createConnection(rpcUrl);
  const conn = guardConnection(raw);
  const rpcH = trackRpcHealth(new URL(rpcUrl).host);
  const cg = new CoinGecko(undefined, undefined, 30_000);
  return {
    snapshot: (pool) => withRpcPriority("background", () => loadPoolSnapshot(conn, pool)),
    async coingecko(pools) {
      const r = await cg.observe(() => cg.poolsMulti(pools));
      return { at: r.observedAt.newest, pools: r.value };
    },
    async discover(n) {
      const found = await cg.discoverCohort({ minReserve: 10_000, maxReserve: 2_000_000, limit: n * 3, maxPages: 2 });
      const owners = await withRpcPriority("background", () => poolPrograms(conn as Connection, found.map((p) => p.address)));
      return found.filter((p) => owners.get(p.address) === DLMM_PROGRAM_ID).slice(0, n);
    },
    rpcHealth: () => ({ ...rpcH }),
    takeRpcWindow: () => { const n = rpcH.windowLongest; rpcH.windowLongest = rpcH.currentStreak; return n; },
    usage: () => { const gpa = stats.byMethod.getProgramAccounts?.requests ?? 0; return { gpa, rpcOther: stats.requests - gpa, cg: cg.calls }; },
    // the host only: RPC_URL may carry an API key in its query string, which must never be logged or stored
    describe: () => ({ rpcHost: new URL(rpcUrl).host, rpcProfile: stats.profile, rpc: rpcStats(stats), cgTier: (cg as any).tier ?? null, readOnlyGuard: true }),
  };
}

const rpcStats = (s: RpcStats) => ({ requests: s.requests, retries: s.retries, rateLimited: s.rateLimited, failures: s.failures, gpa: s.byMethod.getProgramAccounts?.requests ?? 0 });

export function killRequested(killFile: string, signal?: AbortSignal) {
  return !!signal?.aborted || process.env.UNDERTOW_KILL === "1" || fs.existsSync(killFile);
}

const HAS_PAYLOAD = "(blob_sha256 IS NOT NULL OR payload_ref IS NOT NULL OR payload_json IS NOT NULL)";

/** Latest stored snapshot of a pool (for "what changed" across runs), if recent enough and kept. */
function lastStoredSnapshot(store: Store, pool: string, before: number): { snap: PoolSnapshot; obsId: number } | null {
  const r = store.db.prepare(`SELECT id, observed_at FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND ${HAS_PAYLOAD} ORDER BY observed_at DESC LIMIT 1`).get(pool) as any;
  if (!r || before - Date.parse(r.observed_at) > MAX_GAP_MIN * 60_000) return null;
  try { const p = store.observationPayload(r.id); return p ? { snap: decodeSnapshot(p), obsId: r.id } : null; } catch { return null; }
}

/** Delta base for a pool: the observer's latest stored read and its latest keyframe time. */
interface DeltaBase { obsId: number; encoded: any; keyframeAt: number }
function lastObserverBase(store: Store, pool: string): DeltaBase | null {
  const r = store.db.prepare(`SELECT id FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND source = 'observer' AND ${HAS_PAYLOAD} ORDER BY observed_at DESC LIMIT 1`).get(pool) as any;
  const k = store.db.prepare(`SELECT observed_at FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND source = 'observer' AND payload_codec IS NULL AND ${HAS_PAYLOAD} ORDER BY observed_at DESC LIMIT 1`).get(pool) as any;
  if (!r || !k) return null;
  try {
    const encoded = store.observationPayload(r.id);
    return encoded ? { obsId: r.id, encoded, keyframeAt: Date.parse(k.observed_at) } : null;
  } catch { return null; }
}

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export async function runObserver(o: ObserverOptions): Promise<ObserverSummary> {
  const caps = { ...DEFAULT_CAPS, ...o.caps };
  const daily = { ...DEFAULT_DAILY_CAPS, ...o.dailyCaps };
  if (caps.maxPools > LIMITS.maxPools) throw new Error(`maxPools ${caps.maxPools} is above the ceiling ${LIMITS.maxPools}`);
  if (caps.maxCycles > LIMITS.maxCycles) throw new Error(`maxCycles ${caps.maxCycles} is above the ceiling ${LIMITS.maxCycles}`);
  if (caps.maxCycles > 1 && o.cadenceSec < LIMITS.minCadenceSec) throw new Error(`cadence ${o.cadenceSec}s is below the floor ${LIMITS.minCadenceSec}s`);
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = o.log ?? ((m: string) => console.log(`${new Date().toISOString()} [observe] ${m}`));
  const killFile = o.killFile ?? DEFAULT_KILL_FILE;
  const store = o.store;
  const src = o.sources ?? liveSources();
  const defs = o.features ?? (await loadFeatures());
  const keep = o.keepSnapshots ?? true;
  const t0 = now();

  const C = o.cadenceSec * 1000;
  const onDaily = o.onDailyCap ?? "stop";
  const runId = store.beginRun("observe", { pools: o.pools ?? null, discover: o.discover ?? null, cadenceSec: o.cadenceSec, align: !!o.align, offsetSec: o.offsetSec ?? 0, until: o.until ? new Date(o.until).toISOString() : null, onDailyCap: onDaily, caps, dailyCaps: daily, keepSnapshots: keep, sources: src.describe() });
  const prov = { source: "observer", run_id: runId };
  registerAll(store, defs, prov);
  store.auditBatch("observe-start", { run_id: runId });
  const sum: ObserverSummary = {
    runId, status: "ok", reason: null, cycles: 0, pools: [], snapshots: 0, readErrors: 0, features: 0, featureErrors: 0, expiredSkipped: 0, observations: 0,
    rpcRequests: 0, cgCalls: 0, purged: { payloads: 0, features: 0 }, tiers: {}, skippedByBudget: 0, missedSlots: 0, deltaChecks: { ok: 0, failed: 0 }, rpc429: null,
    storage: { keyframes: 0, deltas: 0, medianFullBytesGz: null, medianDeltaBytesGz: null, medianChangedPositions: null, medianChangedBins: null },
    day: { date: utcDay(t0), usage: {}, caps: daily }, ms: 0,
  };
  const sizes = { full: [] as number[], delta: [] as number[], pos: [] as number[], bins: [] as number[] };

  // usage → per-UTC-day ledger (shared by every run and process using this store)
  let last: Usage = src.usage();
  let lastH: RpcHealth | null = src.rpcHealth?.() ?? null;
  const h0 = lastH ? { ...lastH } : null;
  const syncLedger = () => {
    const u = src.usage(), day = utcDay(now());
    store.ledgerAdd(day, "gpa", u.gpa - last.gpa);
    store.ledgerAdd(day, "rpc-other", u.rpcOther - last.rpcOther);
    store.ledgerAdd(day, "coingecko", u.cg - last.cg);
    last = u;
    const h = src.rpcHealth?.();
    if (h && lastH) {
      store.ledgerAdd(day, "rpc-429", h.rateLimited - lastH.rateLimited);
      store.ledgerMax(day, "rpc-429-longest-streak", src.takeRpcWindow?.() ?? 0);
      lastH = h;
    }
  };
  const count = (counter: string, n = 1) => store.ledgerAdd(utcDay(now()), counter, n);
  const used = () => { const u = src.usage(); return { rpc: u.gpa + u.rpcOther, cg: u.cg }; };

  type Stop = { status: "ok" | "killed" | "stopped"; reason: string };
  /** kill switch, end time and per-run caps: these always end the run */
  const hardStop = (): Stop | null => {
    if (killRequested(killFile, o.signal)) return { status: "killed", reason: o.signal?.aborted ? "signal" : "kill switch" };
    if (o.until !== undefined && now() >= o.until) return { status: "ok", reason: `end time ${new Date(o.until).toISOString()} reached` };
    if (now() - t0 > caps.maxRunMs) return { status: "stopped", reason: `run time cap ${caps.maxRunMs} ms` };
    if (used().rpc >= caps.maxRpcRequests) return { status: "stopped", reason: `RPC request cap ${caps.maxRpcRequests}` };
    if (used().cg >= caps.maxCgCalls) return { status: "stopped", reason: `CoinGecko call cap ${caps.maxCgCalls}` };
    if (process.memoryUsage().heapUsed / 2 ** 20 > caps.maxHeapMb) return { status: "stopped", reason: `heap cap ${caps.maxHeapMb} MB` };
    return null;
  };
  /** per-UTC-day caps: the reason a read of this kind may not start today, or null */
  const dailyCap = (next: "pool" | "coingecko"): string | null => {
    const d = store.ledger(utcDay(now()));
    if (next === "pool" && (d.gpa ?? 0) + GPA_PER_POOL_MAX > daily.gpa) return `daily getProgramAccounts cap ${daily.gpa} (${d.gpa ?? 0} used today, UTC)`;
    if (next === "pool" && (d["rpc-other"] ?? 0) >= daily.rpcOther) return `daily RPC cap ${daily.rpcOther} (UTC)`;
    if (next === "coingecko" && (d.coingecko ?? 0) >= daily.cg) return `daily CoinGecko cap ${daily.cg} (UTC)`;
    return null;
  };
  const stopReason = (next: "pool" | "cycle"): Stop | null => {
    const h = hardStop();
    if (h) return h;
    const d = dailyCap("pool");
    return d && onDaily === "stop" ? { status: "stopped", reason: d } : null;
  };
  /** wait until t, waking every second for the kill switch, the end time and the run caps */
  const waitUntil = async (t: number): Promise<Stop | null> => {
    while (now() < t) {
      const h = hardStop();
      if (h) return h;
      await sleep(Math.min(1000, Math.max(0, t - now())));
    }
    return null;
  };
  /** aligned runs: the last scheduled slot this observer filled (from the store, so restarts continue the schedule) */
  const off = ((o.offsetSec ?? 0) * 1000) % C;
  if (off < 0) throw new Error("offsetSec must be ≥ 0");
  const slotOf = (t: number) => Math.floor((t - off) / C) * C + off;
  let lastSlot: number | null = null;

  try {
    let pools = o.pools ?? [];
    if (!pools.length && o.discover) {
      if (!src.discover) throw new Error("these sources cannot discover pools");
      const stop = hardStop() ?? (dailyCap("pool") ? { status: "stopped" as const, reason: dailyCap("pool")! } : null);
      if (stop) throw Object.assign(new Error(stop.reason), { stop });
      const found = await src.discover(Math.min(o.discover, caps.maxPools));
      syncLedger();
      const at = new Date(now()).toISOString();
      store.insertObservation({ ...prov, kind: "cg-discovery", pool: null, observed_at: at, available_at: at, payload: found, retention: { kind: "coingecko", fetchedAt: at, expiresAt: cgExpiry(at) }, summary: { pools: found.length } }, now());
      sum.observations++;
      pools = found.map((p) => p.address);
    }
    if (!pools.length) throw new Error("no pools: pass pools or discover");
    if (pools.length > caps.maxPools) throw new Error(`${pools.length} pools is above maxPools ${caps.maxPools}`);
    sum.pools = pools;
    log(`run ${runId}: ${pools.length} pools, ${defs.length} features, cadence ${o.cadenceSec}s, up to ${caps.maxCycles} cycles`);

    // the previous read of each pool and its observation id (recorded in input_obs, so every value's inputs are traceable)
    const prev = new Map<string, { snap: PoolSnapshot; obsId: number }>();
    for (const p of pools) { const s = lastStoredSnapshot(store, p, now()); if (s) prev.set(p, s); }
    const bases = new Map<string, DeltaBase | null>();
    const perPool = defs.filter((d) => !d.inputs.includes("cohort"));
    const cohortDefs = defs.filter((d) => d.inputs.includes("cohort"));
    const end = (s: Stop) => { sum.status = s.status === "ok" ? "ok" : s.status; sum.reason = s.reason; };

    if (o.align) {
      const r = store.db.prepare(`SELECT max(observed_at) AS t FROM observations WHERE source = 'observer' AND kind IN ('pool-snapshot', 'pool-read-error', 'pool-skipped')
        AND pool IN (${pools.map(() => "?").join(", ")})`).get(...pools) as any;
      if (r?.t) lastSlot = slotOf(Date.parse(r.t));
      // the first cycle waits for the next slot unless this one has not been filled yet
      const cur = slotOf(now());
      if (lastSlot !== null && cur <= lastSlot) {
        const s = await waitUntil(cur + C);
        if (s) { end(s); throw Object.assign(new Error(s.reason), { stop: s, quiet: true }); }
      }
    }

    cycles: for (let cycle = 0; cycle < caps.maxCycles; cycle++) {
      const cycleStart = now();
      let stop = stopReason("cycle");
      if (stop) { end(stop); break; }
      const slotAt = o.align ? slotOf(cycleStart) : null;
      let missed = 0;
      if (slotAt !== null) {
        if (lastSlot !== null && slotAt - lastSlot > C) {
          missed = Math.round((slotAt - lastSlot) / C) - 1;
          const from = new Date(lastSlot + C).toISOString(), at = new Date(now()).toISOString();
          store.insertObservation({ ...prov, kind: "schedule-gap", pool: null, observed_at: from, available_at: at, payload: { from, to: new Date(slotAt - C).toISOString(), missedSlots: missed, pools: pools.length, cadenceSec: o.cadenceSec } });
          sum.missedSlots += missed; sum.observations++;
          count("missed-pool-slots", missed * pools.length);
          log(`schedule gap: ${missed} slot(s) missed since ${new Date(lastSlot).toISOString()}`);
        }
        lastSlot = slotAt;
      }
      count("scheduled-pool-slots", pools.length);
      const skip = (pool: string, reason: string) => {
        const at = new Date(now()).toISOString();
        store.insertObservation({ ...prov, kind: "pool-skipped", pool, observed_at: at, available_at: at, key: "budget", payload: { reason, slot: slotAt !== null ? new Date(slotAt).toISOString() : null } });
        sum.skippedByBudget++; sum.observations++;
        count("pool-skipped-by-budget");
      };

      // 0. CoinGecko retention (Terms 6.1.1): nothing CoinGecko-derived older than 24 h survives a cycle
      const pr = store.purge({ now: now(), run_id: runId });
      sum.purged.payloads += pr.payloads; sum.purged.features += pr.features;

      // 1. CoinGecko, one batched read for the cohort (kept 24 h at most)
      const cg = new Map<string, { at: string; value: PoolSummary; obsId: number }>();
      if (!dailyCap("coingecko")) {
        try {
          const r = await src.coingecko(pools);
          const at = r.at ?? new Date(now()).toISOString();
          for (const p of r.pools) {
            const o = store.insertObservation({ ...prov, kind: "cg-pool", pool: p.address, observed_at: at, available_at: at, payload: p, retention: { kind: "coingecko", fetchedAt: at, expiresAt: cgExpiry(at) } }, now());
            cg.set(p.address, { at, value: p, obsId: o.id });
            sum.observations++;
          }
        } catch (e) {
          log(`coingecko read failed: ${(e as Error).message.slice(0, 160)}`);
        }
        syncLedger();
      }

      // 2. each pool: chain read, quality, storage, features
      const cohort: Array<{ pool: string; snapshot: PoolSnapshot; obsId: number }> = [];
      for (const pool of pools) {
        stop = stopReason("pool");
        if (stop) { end(stop); break cycles; }
        const capped = dailyCap("pool");
        if (capped) { skip(pool, capped); continue; }
        const startedAt = new Date(now()).toISOString();
        let snap: PoolSnapshot;
        try {
          snap = await src.snapshot(pool);
        } catch (e) {
          syncLedger();
          const msg = (e as Error).message.slice(0, 300);
          log(`${pool}: read failed: ${msg}`);
          const q = snapshotQuality(null, store.commit, msg);
          store.insertObservation({ ...prov, kind: "pool-read-error", pool, observed_at: startedAt, available_at: new Date(now()).toISOString(), payload: { error: msg }, quality_tier: q.tier, summary: { quality: q } });
          count("pool-read-errors");
          sum.readErrors++; sum.observations++; sum.tiers[q.tier] = (sum.tiers[q.tier] ?? 0) + 1;
          continue;
        }
        syncLedger();
        const slot = Math.max(snap.slots.pair, snap.slots.binArrays, snap.slots.positions);
        const quality = snapshotQuality(snap, store.commit);
        sum.tiers[quality.tier] = (sum.tiers[quality.tier] ?? 0) + 1;

        // keyframe every KEYFRAME_MS, deltas on the previous stored read in between; the delta is verified to rebuild
        // the full snapshot byte for byte (canonical JSON) before it is used
        const encoded = canonicalize(encodeSnapshot(snap));
        // features see the read as it is stored (canonical key order, no SDK objects), never the live object: a value
        // then recomputes bit for bit from the store, and a live read compares with a stored one like with like
        // (src/attribution.ts compares limit-order bins as JSON, which depends on key order)
        const view = decodeSnapshot(encoded);
        const fullJson = canonicalJson(encoded);
        const contentHash = sha256(fullJson);
        if (!bases.has(pool)) bases.set(pool, keep ? lastObserverBase(store, pool) : null);
        const base = bases.get(pool) ?? null;
        const delta = base ? diffSnapshots(base.encoded, encoded) : null;
        const fullGz = zlib.gzipSync(fullJson).length;
        const asDelta = keep && base && delta && Date.parse(snap.fetchedAt) - base.keyframeAt < KEYFRAME_MS;
        const deltaPayload = asDelta ? { base: base!.obsId, delta } : null;
        const deltaGz = deltaPayload ? zlib.gzipSync(canonicalJson(deltaPayload)).length : null;
        const storage = {
          storage: !keep ? "none" : asDelta ? "delta" : "keyframe", fullBytesGz: fullGz, deltaBytesGz: deltaGz,
          changedPositions: delta?.stats.changedPositions ?? null, changedLimitOrders: delta?.stats.changedLimitOrders ?? null, changedBins: delta?.stats.changedBins ?? null,
        };
        const obs = store.insertObservation({
          ...prov, kind: "pool-snapshot", pool, slot, read_at: snap.fetchedAt, observed_at: snap.fetchedAt, available_at: snap.fetchedAt,
          content_hash: contentHash, quality_tier: quality.tier,
          ...(!keep ? { payload_ref: null } : asDelta ? { payload: deltaPayload, payload_codec: DELTA_CODEC } : { payload: encoded }),
          summary: { slots: snap.slots, attempts: snap.attempts, positions: snap.positions.length, limitOrders: snap.limitOrders.length, bins: snap.bins.size, activeId: snap.activeId, captureStartedAt: startedAt, quality, ...storage },
        });
        count("pool-reads");
        sizes.full.push(fullGz);
        if (keep) {
          if (asDelta) { sum.storage.deltas++; sizes.delta.push(deltaGz!); } else { sum.storage.keyframes++; }
          bases.set(pool, { obsId: obs.id, encoded, keyframeAt: asDelta ? base!.keyframeAt : Date.parse(snap.fetchedAt) });
        }
        // rebuild the stored delta from the store (the whole chain back to its keyframe) and compare byte for byte
        if (asDelta && obs.inserted) {
          let ok = false, err = "";
          try { ok = canonicalJson(store.observationPayload(obs.id)) === fullJson; } catch (e) { err = (e as Error).message; }
          if (ok) sum.deltaChecks.ok++; else { sum.deltaChecks.failed++; log(`${pool}: delta check FAILED for observation ${obs.id} ${err}`); }
          count(ok ? "delta-checks-ok" : "delta-checks-failed");
        }
        if (delta) { sizes.pos.push(delta.stats.changedPositions); sizes.bins.push(delta.stats.changedBins); }
        sum.snapshots++; sum.observations++;

        const g = cg.get(pool) ?? null;
        const pv = prev.get(pool) ?? null;
        const inputs: FeatureInputs = {
          pool,
          snapshot: { at: view.fetchedAt, value: view },
          "prev-snapshot": pv ? { at: pv.snap.fetchedAt, value: pv.snap } : null,
          coingecko: g,
        };
        const res = computeFeatures(perPool, inputs, { mode: "live", maxCost: caps.maxCost, budgetMs: caps.poolFeatureBudgetMs, now });
        const w = persistFeatures(store, pool, res.values, { ...prov, slot, read_at: snap.fetchedAt }, { observationId: obs.id, inputObs: [obs.id, ...(pv ? [pv.obsId] : []), ...(g ? [g.obsId] : [])] }, now());
        sum.features += w.inserted; sum.expiredSkipped += w.expired;
        sum.featureErrors += res.errors.length;
        for (const e of res.errors) log(`${pool}: feature ${e.name} ${e.params}: ${e.error}`);
        log(`${pool}: slot ${slot}, ${quality.tier}, ${storage.storage}${deltaGz !== null ? ` ${deltaGz} B gz vs ${fullGz} B full` : ""}, ${res.values.length} feature values, ${res.skipped.length} skipped, ${res.errors.length} errors`);
        prev.set(pool, { snap: view, obsId: obs.id });
        cohort.push({ pool, snapshot: view, obsId: obs.id });
      }

      // 3. cohort-level features: knowable only once every pool of the cycle is read
      if (cohort.length) {
        const at = cohort.map((c) => c.snapshot.fetchedAt).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
        const all = cohort.map((c) => ({ pool: c.pool, snapshot: c.snapshot }));
        for (const c of cohort) {
          const res = computeFeatures(cohortDefs, { pool: c.pool, snapshot: { at: c.snapshot.fetchedAt, value: c.snapshot }, cohort: { at, value: all } }, { mode: "live", now });
          const w = persistFeatures(store, c.pool, res.values, { ...prov, read_at: at }, { observationId: c.obsId, inputObs: cohort.map((x) => x.obsId) }, now());
          sum.features += w.inserted; sum.expiredSkipped += w.expired;
          sum.featureErrors += res.errors.length;
        }
      }
      sum.cycles++;
      syncLedger();
      // 4. one audit link for the cycle, with a digest of the rows it wrote
      const h = src.rpcHealth?.();
      store.auditBatch("observe-cycle", { run_id: runId, summary: { cycle: cycle + 1, slot: slotAt !== null ? new Date(slotAt).toISOString() : null, missedSlots: missed, read: cohort.length, pools: pools.length, rpc429: h ? { count: h.rateLimited - (h0?.rateLimited ?? 0), longestStreak: h.longestStreak } : null } });
      const u = used();
      log(`cycle ${cycle + 1}: ${cohort.length}/${pools.length} pools read in ${((now() - cycleStart) / 1000).toFixed(1)} s; rpc ${u.rpc} requests, CoinGecko ${u.cg} calls${h ? `, 429s ${h.rateLimited} (longest run ${h.longestStreak})` : ""}`);

      // 5. sleep to the next cycle (the next aligned slot, or one cadence after this start), waking for the kill switch
      if (cycle + 1 < caps.maxCycles) {
        const s = await waitUntil(o.align ? slotOf(now()) + C : cycleStart + C);
        if (s) { end(s); break cycles; }
      }
    }
  } catch (e) {
    const stop = (e as any).stop;
    sum.status = stop ? stop.status : "failed";
    sum.reason = (e as Error).message.slice(0, 300);
    log(`run ${sum.status}: ${sum.reason}`);
  } finally {
    const h = src.rpcHealth?.();
    if (h) sum.rpc429 = { count: h.rateLimited - (h0?.rateLimited ?? 0), longestStreak: h.longestStreak };
    syncLedger();
    const u = used();
    sum.rpcRequests = u.rpc;
    sum.cgCalls = u.cg;
    sum.storage.medianFullBytesGz = median(sizes.full);
    sum.storage.medianDeltaBytesGz = median(sizes.delta);
    sum.storage.medianChangedPositions = median(sizes.pos);
    sum.storage.medianChangedBins = median(sizes.bins);
    sum.day = { date: utcDay(now()), usage: store.ledger(utcDay(now())), caps: daily };
    sum.ms = now() - t0;
    store.endRun(runId, sum.status, { ...sum, sources: src.describe() });
  }
  return sum;
}
