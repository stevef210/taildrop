/**
 * Undertow observation loop: point-in-time feature snapshots of a small pool cohort.
 *
 * Each cycle: one batched CoinGecko read for the cohort, then each pool's chain snapshot (TailDrop's
 * loadPoolSnapshot through the shared, method-aware RPC limiter at background priority), then every registered
 * feature, then cohort-level features once the whole cycle is read. Everything goes to the experiment store
 * with provenance. Reads only: no wallet, no signing, no transaction.
 *
 * Kill switch: the file `killFile` (default agent/data/KILL) or UNDERTOW_KILL=1 stops the loop before the next
 * pool and during sleeps; so does the AbortSignal (SIGINT in the CLI). Resource caps end the run cleanly
 * (status "stopped", the reason in runs.summary_json).
 */
import fs from "node:fs";
import path from "node:path";
import type { Connection } from "@solana/web3.js";
import { createConnection, withRpcPriority, type RpcStats } from "../../src/data/rpc.js";
import { loadPoolSnapshot, poolPrograms, DLMM_PROGRAM_ID, type PoolSnapshot } from "../../src/data/meteora.js";
import { CoinGecko, type PoolSummary } from "../../src/data/coingecko.js";
import { encodeSnapshot, decodeSnapshot } from "../../src/fixture.js";
import type { Store } from "../store/db.js";
import { canonicalJson, REPO_ROOT, sha256 } from "../store/provenance.js";
import { computeFeatures, persistFeatures } from "./engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "./registry.js";
import type { Cost, FeatureInputs } from "./features/types.js";
import { MAX_GAP_MIN } from "./features/change.js";

export const DEFAULT_KILL_FILE = path.join(REPO_ROOT, "agent", "data", "KILL");

/** Hard ceilings: options above these are refused, not clamped silently. */
export const LIMITS = { maxPools: 25, minCadenceSec: 60, maxCycles: 500 };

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

export interface Sources {
  /** one pool's chain snapshot */
  snapshot(pool: string): Promise<PoolSnapshot>;
  /** CoinGecko records for these pools, with the time the response arrived */
  coingecko(pools: string[]): Promise<{ at: string | null; pools: PoolSummary[] }>;
  /** discover a cohort (DLMM only) */
  discover?(n: number): Promise<PoolSummary[]>;
  rpcRequests(): number;
  cgCalls(): number;
  describe(): Record<string, unknown>;
}

export interface ObserverOptions {
  store: Store;
  pools?: string[];
  discover?: number;
  cadenceSec: number;
  caps?: Partial<ObserverCaps>;
  killFile?: string;
  signal?: AbortSignal;
  /** keep each full snapshot (gzip blob) in the store; needed to compute "what changed" across runs */
  keepSnapshots?: boolean;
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
  observations: number;
  rpcRequests: number;
  cgCalls: number;
  ms: number;
}

/** Live sources: TailDrop's RPC client (profile from RPC_URL, src/data/rpc.ts) and CoinGecko client. */
export function liveSources(rpcUrl = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com"): Sources {
  const { conn, stats } = createConnection(rpcUrl);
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
    rpcRequests: () => stats.requests,
    cgCalls: () => cg.calls,
    // the host only: RPC_URL may carry an API key in its query string, which must never be logged or stored
    describe: () => ({ rpcHost: new URL(rpcUrl).host, rpcProfile: stats.profile, rpc: rpcStats(stats), cgTier: (cg as any).tier ?? null }),
  };
}

const rpcStats = (s: RpcStats) => ({ requests: s.requests, retries: s.retries, rateLimited: s.rateLimited, failures: s.failures });

export function killRequested(killFile: string, signal?: AbortSignal) {
  return !!signal?.aborted || process.env.UNDERTOW_KILL === "1" || fs.existsSync(killFile);
}

/** Latest stored snapshot of a pool (for "what changed" across runs), if recent enough and kept. */
function lastStoredSnapshot(store: Store, pool: string, before: number): PoolSnapshot | null {
  const r = store.db.prepare(`SELECT id, observed_at FROM observations WHERE kind = 'pool-snapshot' AND pool = ? AND (blob_sha256 IS NOT NULL OR payload_ref IS NOT NULL) ORDER BY observed_at DESC LIMIT 1`).get(pool) as any;
  if (!r || before - Date.parse(r.observed_at) > MAX_GAP_MIN * 60_000) return null;
  try { const p = store.observationPayload(r.id); return p ? decodeSnapshot(p) : null; } catch { return null; }
}

export async function runObserver(o: ObserverOptions): Promise<ObserverSummary> {
  const caps = { ...DEFAULT_CAPS, ...o.caps };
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

  const runId = store.beginRun("observe", { pools: o.pools ?? null, discover: o.discover ?? null, cadenceSec: o.cadenceSec, caps, keepSnapshots: keep, sources: src.describe() });
  const prov = { source: "observer", run_id: runId };
  registerAll(store, defs, prov);
  const sum: ObserverSummary = { runId, status: "ok", reason: null, cycles: 0, pools: [], snapshots: 0, readErrors: 0, features: 0, featureErrors: 0, observations: 0, rpcRequests: 0, cgCalls: 0, ms: 0 };

  const stopReason = (): { status: "killed" | "stopped"; reason: string } | null => {
    if (killRequested(killFile, o.signal)) return { status: "killed", reason: o.signal?.aborted ? "signal" : "kill switch" };
    if (now() - t0 > caps.maxRunMs) return { status: "stopped", reason: `run time cap ${caps.maxRunMs} ms` };
    if (src.rpcRequests() >= caps.maxRpcRequests) return { status: "stopped", reason: `RPC request cap ${caps.maxRpcRequests}` };
    if (src.cgCalls() >= caps.maxCgCalls) return { status: "stopped", reason: `CoinGecko call cap ${caps.maxCgCalls}` };
    if (process.memoryUsage().heapUsed / 2 ** 20 > caps.maxHeapMb) return { status: "stopped", reason: `heap cap ${caps.maxHeapMb} MB` };
    return null;
  };

  try {
    let pools = o.pools ?? [];
    if (!pools.length && o.discover) {
      if (!src.discover) throw new Error("these sources cannot discover pools");
      const found = await src.discover(Math.min(o.discover, caps.maxPools));
      const at = new Date(now()).toISOString();
      store.insertObservation({ ...prov, kind: "cg-discovery", pool: null, observed_at: at, available_at: at, payload: found, summary: { pools: found.length } });
      sum.observations++;
      pools = found.map((p) => p.address);
    }
    if (!pools.length) throw new Error("no pools: pass pools or discover");
    if (pools.length > caps.maxPools) throw new Error(`${pools.length} pools is above maxPools ${caps.maxPools}`);
    sum.pools = pools;
    log(`run ${runId}: ${pools.length} pools, ${defs.length} features, cadence ${o.cadenceSec}s, up to ${caps.maxCycles} cycles`);

    const prev = new Map<string, PoolSnapshot>();
    for (const p of pools) { const s = lastStoredSnapshot(store, p, now()); if (s) prev.set(p, s); }
    const perPool = defs.filter((d) => !d.inputs.includes("cohort"));
    const cohortDefs = defs.filter((d) => d.inputs.includes("cohort"));

    cycles: for (let cycle = 0; cycle < caps.maxCycles; cycle++) {
      const cycleStart = now();
      let stop = stopReason();
      if (stop) { sum.status = stop.status; sum.reason = stop.reason; break; }

      // 1. CoinGecko, one batched read for the cohort
      const cg = new Map<string, { at: string; value: PoolSummary }>();
      try {
        const r = await src.coingecko(pools);
        const at = r.at ?? new Date(now()).toISOString();
        for (const p of r.pools) {
          cg.set(p.address, { at, value: p });
          store.insertObservation({ ...prov, kind: "cg-pool", pool: p.address, observed_at: at, available_at: at, payload: p, summary: { reserveUsd: p.reserveUsd, volume24hUsd: p.volume24hUsd } });
          sum.observations++;
        }
      } catch (e) {
        log(`coingecko read failed: ${(e as Error).message.slice(0, 160)}`);
      }

      // 2. each pool: chain read, store, features
      const cohort: Array<{ pool: string; snapshot: PoolSnapshot; obsId: number }> = [];
      for (const pool of pools) {
        stop = stopReason();
        if (stop) { sum.status = stop.status; sum.reason = stop.reason; break cycles; }
        const startedAt = new Date(now()).toISOString();
        let snap: PoolSnapshot;
        try {
          snap = await src.snapshot(pool);
        } catch (e) {
          const msg = (e as Error).message.slice(0, 300);
          log(`${pool}: read failed: ${msg}`);
          store.insertObservation({ ...prov, kind: "pool-read-error", pool, observed_at: startedAt, available_at: new Date(now()).toISOString(), payload: { error: msg } });
          sum.readErrors++; sum.observations++;
          continue;
        }
        const slot = Math.max(snap.slots.pair, snap.slots.binArrays, snap.slots.positions);
        const encoded = encodeSnapshot(snap);
        const obs = store.insertObservation({
          ...prov, kind: "pool-snapshot", pool, slot, read_at: snap.fetchedAt, observed_at: snap.fetchedAt, available_at: snap.fetchedAt,
          ...(keep ? { payload: encoded } : { content_hash: hashOf(encoded), payload_ref: null }),
          summary: { slots: snap.slots, attempts: snap.attempts, positions: snap.positions.length, limitOrders: snap.limitOrders.length, bins: snap.bins.size, activeId: snap.activeId, captureStartedAt: startedAt },
        });
        sum.snapshots++; sum.observations++;
        const g = cg.get(pool) ?? null;
        const inputs: FeatureInputs = {
          pool,
          snapshot: { at: snap.fetchedAt, value: snap },
          "prev-snapshot": prev.has(pool) ? { at: prev.get(pool)!.fetchedAt, value: prev.get(pool)! } : null,
          coingecko: g,
        };
        const res = computeFeatures(perPool, inputs, { mode: "live", maxCost: caps.maxCost, budgetMs: caps.poolFeatureBudgetMs, now });
        sum.features += persistFeatures(store, pool, res.values, { ...prov, slot, read_at: snap.fetchedAt }, { observationId: obs.id, inputObs: [obs.id] });
        sum.featureErrors += res.errors.length;
        for (const e of res.errors) log(`${pool}: feature ${e.name} ${e.params}: ${e.error}`);
        log(`${pool}: slot ${slot}, ${snap.positions.length} positions, ${res.values.length} feature values, ${res.skipped.length} skipped, ${res.errors.length} errors`);
        prev.set(pool, snap);
        cohort.push({ pool, snapshot: snap, obsId: obs.id });
      }

      // 3. cohort-level features: knowable only once every pool of the cycle is read
      if (cohort.length) {
        const at = cohort.map((c) => c.snapshot.fetchedAt).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
        const all = cohort.map((c) => ({ pool: c.pool, snapshot: c.snapshot }));
        for (const c of cohort) {
          const res = computeFeatures(cohortDefs, { pool: c.pool, snapshot: { at: c.snapshot.fetchedAt, value: c.snapshot }, cohort: { at, value: all } }, { mode: "live", now });
          sum.features += persistFeatures(store, c.pool, res.values, { ...prov, read_at: at }, { observationId: c.obsId, inputObs: cohort.map((x) => x.obsId) });
          sum.featureErrors += res.errors.length;
        }
      }
      sum.cycles++;
      log(`cycle ${cycle + 1}: ${cohort.length}/${pools.length} pools read in ${((now() - cycleStart) / 1000).toFixed(1)} s; rpc ${src.rpcRequests()} requests, CoinGecko ${src.cgCalls()} calls`);

      // 4. sleep to the next cycle, waking for the kill switch
      if (cycle + 1 < caps.maxCycles) {
        const until = cycleStart + o.cadenceSec * 1000;
        while (now() < until) {
          stop = stopReason();
          if (stop) { sum.status = stop.status; sum.reason = stop.reason; break cycles; }
          await sleep(Math.min(1000, Math.max(0, until - now())));
        }
      }
    }
  } catch (e) {
    sum.status = "failed";
    sum.reason = (e as Error).message.slice(0, 300);
    log(`run failed: ${sum.reason}`);
  } finally {
    sum.rpcRequests = src.rpcRequests();
    sum.cgCalls = src.cgCalls();
    sum.ms = now() - t0;
    store.endRun(runId, sum.status, { ...sum, sources: src.describe() });
  }
  return sum;
}

const hashOf = (x: unknown) => sha256(canonicalJson(x));
