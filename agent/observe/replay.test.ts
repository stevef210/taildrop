/**
 * Phase 2 leakage and determinism checks on a 3-day fake run (committed snapshots served on a fake clock, 6-hourly).
 *   replay      every stored value recomputes bit for bit from the observations it names; no input knowable after it
 *   leakage     for cutoffs every 12 h: delete everything knowable after the cutoff, recompute what is left: 100 % identical,
 *               and the truncated store's values equal the full store's values as of the cutoff
 *   determinism two runs of the same inputs give the same value hash
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loadSnapshotFile } from "../../src/history.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { loadFeatures, type RegisteredFeature } from "./registry.js";
import { runObserver, type Sources } from "./loop.js";
import { replayFeatures, truncatedCopy, valueHash } from "./replay.js";

const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const OTHER = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL";
const dir = (p: string) => path.resolve(__dirname, "../../baselines", p);
const load = (p: string) => fs.readdirSync(dir(p)).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(dir(p), f)));
const START = Date.parse("2026-12-05T00:00:00Z"), DAY = 86_400_000, CADENCE_SEC = 6 * 3600;

let defs: RegisteredFeature[], series: Record<string, PoolSnapshot[]>, tmp: string;
beforeAll(async () => {
  defs = await loadFeatures();
  const [A, B] = load(DIY8), [C] = load(OTHER);
  series = { [DIY8]: [A, B], [OTHER]: [C] };
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "undertow-replay-"));
});
// best effort: on Windows a store the test left open keeps its file locked, and the OS temp cleanup gets it later
afterAll(() => { try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* still open */ } });

const cgFor = (s: PoolSnapshot, i: number): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5 + i, volume24hUsd: 1e4,
  baseTokenPriceUsd: 0.02, quoteTokenPriceUsd: 150 + i, priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
});

/**
 * A pool's committed snapshots in turn, re-stamped at the fake clock's time; CoinGecko at the same time. Two runs of
 * 6 cycles on one store: the first cycle of the second run compares a fresh read with one read back from the store.
 */
async function run(file: string) {
  let t = START, n = 0;
  const idx: Record<string, number> = {};
  const src: Sources = {
    async snapshot(pool) { const s = series[pool]; const i = idx[pool] = (idx[pool] ?? -1) + 1; t += 1_000; return { ...s[i % s.length], fetchedAt: new Date(t).toISOString() }; },
    async coingecko(pools) { n++; return { at: new Date(t).toISOString(), pools: pools.map((p) => cgFor(series[p][0], n)) }; },
    usage: () => ({ gpa: 0, rpcOther: 0, cg: n }),
    describe: () => ({ fake: true }),
  };
  const store = new Store(file, { commit: "test-commit" });
  const once = () => runObserver({
    store, pools: [DIY8, OTHER], cadenceSec: CADENCE_SEC, caps: { maxCycles: 6, maxRunMs: 4 * DAY }, sources: src, features: defs,
    killFile: path.join(tmp, "KILL"), log: () => {}, now: () => t, sleep: async (ms) => { t += ms; },
  });
  const a = await once();
  t += CADENCE_SEC * 1000;
  const b = await once();
  return { store, sums: [a, b] };
}

describe("replay, leakage, determinism (3 fake days)", () => {
  let store: Store;
  beforeAll(async () => {
    const r = await run(path.join(tmp, "a.sqlite"));
    for (const x of r.sums) { expect(x.status).toBe("ok"); expect(x.cycles).toBe(6); }
    store = r.store;
  }, 300_000);

  test("every stored value recomputes bit for bit from its own inputs; no input is knowable after the value", () => {
    const r = replayFeatures(store, defs);
    expect(r.mismatches).toEqual([]);
    expect(r.mismatched).toBe(0);
    expect(r.leaks).toEqual([]);
    expect(r.skipped.unknownDefinition).toBe(0);
    expect(r.checked).toBe(r.identical);
    // chain, chain-derived (prev-snapshot, cohort) and CoinGecko-backed values are all covered
    const names = new Set((store.db.prepare("SELECT DISTINCT name FROM features").all() as any[]).map((x) => x.name));
    for (const n of ["pool.depth_h", "eq.quorum_rel", "chg.quorum_delta_rel", "cohort.shared_owners", "eq.quorum"]) expect(names.has(n), n).toBe(true);
    expect(r.checked).toBeGreaterThan(1000);
  }, 300_000);

  test("delete everything knowable after the cutoff, recompute: 100 % identical (cutoffs every 12 h)", () => {
    let total = 0;
    for (let k = 1; k <= 5; k++) { // 12 h … 60 h; the last cycle starts at 66 h
      const t = new Date(START + k * DAY / 2).toISOString();
      const file = path.join(tmp, `cut-${k}.sqlite`);
      const del = truncatedCopy(store, file, t);
      expect(del.features).toBeGreaterThan(0);
      const cut = new Store(file, { commit: "test-commit" });
      const r = replayFeatures(cut, defs);
      expect(r.mismatches, t).toEqual([]);
      expect(r.leaks, t).toEqual([]);
      expect(r.checked).toBe(r.identical);
      expect(r.checked).toBeGreaterThan(0);
      total += r.checked;
      // nothing the cutoff removed was needed by what is left, and what is left is the full store's view as of t
      expect(valueHash(cut)).toEqual(valueHash(store, t));
      cut.db.close();
    }
    expect(total).toBeGreaterThan(1000);
  }, 300_000);

  test("a value that used a later observation is reported (negative control)", () => {
    const file = path.join(tmp, "planted.sqlite");
    truncatedCopy(store, file, "9999-12-31T00:00:00.000Z");
    const s = new Store(file, { commit: "test-commit" });
    const early = s.db.prepare("SELECT id, observation_id, input_obs_json, available_at FROM features WHERE name = 'pool.spot' ORDER BY available_at LIMIT 1").get() as any;
    const late = s.db.prepare("SELECT id FROM observations WHERE kind = 'pool-snapshot' AND available_at > ? ORDER BY available_at DESC LIMIT 1").get(early.available_at) as any;
    s.db.prepare("UPDATE features SET input_obs_json = ? WHERE id = ?").run(JSON.stringify([...JSON.parse(early.input_obs_json), late.id]), early.id);
    const r = replayFeatures(s, defs);
    expect(r.leaks.map((x) => x.id)).toContain(early.id);
    s.db.close();
  }, 300_000);

  test("two runs of the same inputs give the same value hash", async () => {
    const b = await run(path.join(tmp, "b.sqlite"));
    const h1 = valueHash(store), h2 = valueHash(b.store);
    expect(h1.values).toBeGreaterThan(1000);
    expect(h2).toEqual(h1);
    b.store.db.close();
  }, 300_000);
});
