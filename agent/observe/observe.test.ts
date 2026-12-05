import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { loadSnapshotFile } from "../../src/history.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { computeFeatures } from "./engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "./registry.js";
import { runObserver, type Sources } from "./loop.js";
import { define } from "./features/types.js";

const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const OTHER = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL";
const dir = (p: string) => path.resolve(__dirname, "../../baselines", p);
const load = (p: string) => fs.readdirSync(dir(p)).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(dir(p), f)));

let A: PoolSnapshot, B: PoolSnapshot, C: PoolSnapshot, defs: RegisteredFeature[];
beforeAll(async () => {
  [A, B] = load(DIY8);
  [C] = load(OTHER);
  defs = await loadFeatures();
});

const cgFor = (s: PoolSnapshot, quoteUsd = 150): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5, volume24hUsd: 1e4,
  baseTokenPriceUsd: 0.02, quoteTokenPriceUsd: quoteUsd, priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
});
const mem = () => new Store(":memory:", { commit: "test-commit" });

describe("registry", () => {
  test("features are discovered from agent/observe/features with full definitions", () => {
    expect(defs.length).toBeGreaterThan(30);
    for (const d of defs) {
      expect(d.definition.length, d.name).toBeGreaterThan(10);
      expect(d.unit, d.name).toBeTruthy();
      expect(d.inputs.length, d.name).toBeGreaterThan(0);
      expect(d.module).toMatch(/^agent\/observe\/features\//);
    }
    for (const n of ["eq.worst_depth", "eq.quorum", "chg.attribution", "anat.failing_fraction_q", "lp.owners", "cohort.shared_owners", "cg.reserve_usd"]) expect(defs.map((d) => d.name)).toContain(n);
  });
  test("registering twice adds nothing", () => {
    const s = mem();
    expect(registerAll(s, defs, { source: "test" }).added).toBe(defs.length);
    expect(registerAll(s, defs, { source: "test" }).added).toBe(0);
  });
});

describe("engine", () => {
  const ins = () => ({ pool: DIY8, snapshot: { at: B.fetchedAt, value: B }, "prev-snapshot": { at: A.fetchedAt, value: A }, coingecko: { at: new Date(Date.parse(B.fetchedAt) + 5_000).toISOString(), value: cgFor(B) } });

  test("a feature cannot read an input it did not declare", () => {
    const sneaky = { ...define({ name: "t.sneaky", version: 1, unit: "u", definition: "reads coingecko without declaring it", inputs: ["snapshot"], latencyMs: 0, cost: "cheap", compute: (c) => c.coingecko?.reserveUsd }), module: "t" };
    const r = computeFeatures([sneaky], ins(), { mode: "live" });
    expect(r.values).toHaveLength(0);
    expect(r.errors[0].error).toMatch(/undeclared input "coingecko"/);
  });
  test("nor through a memo filled by a feature that did declare it", () => {
    const filler = { ...define({ name: "t.a", version: 1, unit: "u", definition: "fills a memo from coingecko", inputs: ["snapshot", "coingecko"], latencyMs: 0, cost: "cheap", compute: (c) => c.memo("px", () => c.coingecko!.quoteTokenPriceUsd) }), module: "t" };
    const reader = { ...define({ name: "t.b", version: 1, unit: "u", definition: "reads that memo with snapshot only", inputs: ["snapshot"], latencyMs: 0, cost: "cheap", compute: (c) => c.memo("px", () => 0) }), module: "t" };
    const r = computeFeatures([filler, reader], ins(), { mode: "live" });
    expect(r.values.map((v) => v.def.name)).toEqual(["t.a"]);
    expect(r.errors[0].error).toMatch(/through memo "px"/);
  });
  test("inputs_at is the latest declared input; available_at follows the mode", () => {
    const live = computeFeatures(defs, ins(), { mode: "live" });
    const back = computeFeatures(defs, ins(), { mode: "backfill" });
    expect(live.errors).toEqual([]);
    const cgAt = ins().coingecko.at;
    const by = (r: typeof live, n: string) => r.values.find((v) => v.def.name === n)!;
    expect(by(live, "eq.depth0").inputsAt).toBe(B.fetchedAt); // snapshot only
    expect(by(live, "eq.quorum").inputsAt).toBe(cgAt); // snapshot + coingecko, CoinGecko later
    for (const v of live.values) expect(Date.parse(v.availableAt)).toBeGreaterThanOrEqual(Date.parse(v.inputsAt));
    const d = by(back, "eq.depth0");
    expect(Date.parse(d.availableAt) - Date.parse(d.inputsAt)).toBe(d.def.latencyMs);
  });
  test("worst-case depth falls with k, and the change split adds up (Shapley efficiency)", () => {
    const r = computeFeatures(defs, ins(), { mode: "backfill" });
    const v = (n: string, pk?: string) => r.values.find((x) => x.def.name === n && (pk === undefined || x.paramsKey === pk))!.value as any;
    const R = v("eq.worst_depth", "eps=0.05") as number[];
    for (let k = 1; k < R.length; k++) expect(R[k]).toBeLessThanOrEqual(R[k - 1] * (1 + 1e-9));
    expect(v("eq.depth0", "eps=0.05")).toBe(R[0]);
    const att = v("chg.attribution", "eps=0.05;rel=0.25");
    for (let k = 0; k < att.delta.length; k++) {
      const sum = att.shapley.market[k] + att.shapley.fees[k] + att.shapley.lps[k];
      expect(Math.abs(sum - att.delta[k])).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(att.delta[k])) + 1e-3);
    }
    expect(v("chg.lps_part_k1", "eps=0.05;rel=0.25")).toBe(att.shapley.lps[1]);
    expect(v("lp.owners")).toBe(new Set(B.positions.map((p) => p.owner)).size);
  });
  test("no CoinGecko input: USD features are skipped, not guessed", () => {
    const r = computeFeatures(defs, { pool: DIY8, snapshot: { at: B.fetchedAt, value: B } }, { mode: "backfill" });
    expect(r.errors).toEqual([]);
    const names = new Set(r.values.map((v) => v.def.name));
    expect(names.has("eq.depth0")).toBe(true);
    expect(names.has("eq.quorum")).toBe(false);
    expect(names.has("cg.reserve_usd")).toBe(false);
    expect(names.has("chg.attribution")).toBe(false);
  });
  test("cost cap skips expensive features", () => {
    const r = computeFeatures(defs, ins(), { mode: "live", maxCost: "cheap" });
    expect(r.values.every((v) => v.def.cost === "cheap")).toBe(true);
  });
});

/** fake sources: serve committed snapshots in order, count calls like the real clients */
function fakeSources(series: Record<string, PoolSnapshot[]>, opts: { onSnapshot?: (pool: string, n: number) => void; rpcPerRead?: number } = {}): Sources & { reads: number } {
  const idx: Record<string, number> = {};
  let rpc = 0, cg = 0;
  const src = {
    reads: 0,
    async snapshot(pool: string) {
      src.reads++;
      rpc += opts.rpcPerRead ?? 6;
      opts.onSnapshot?.(pool, src.reads);
      const s = series[pool];
      if (!s) throw new Error("pool not found");
      const i = idx[pool] = (idx[pool] ?? -1) + 1;
      return s[Math.min(i, s.length - 1)];
    },
    async coingecko(pools: string[]) {
      cg++;
      const at = new Date(Math.max(...pools.map((p) => Date.parse(series[p]?.[idx[p] + 1 >= series[p].length ? series[p].length - 1 : (idx[p] ?? -1) + 1]?.fetchedAt ?? 0)))).toISOString();
      return { at, pools: pools.filter((p) => series[p]).map((p) => cgFor(series[p][0])) };
    },
    // a pool read is mostly getProgramAccounts: count 4 of 6 as gPA
    usage: () => ({ gpa: Math.round(rpc * 4 / 6), rpcOther: rpc - Math.round(rpc * 4 / 6), cg }),
    describe: () => ({ fake: true }),
  };
  return src;
}

describe("observation loop", () => {
  const tmpKill = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "undertow-")), "KILL");
  const clock = () => { let t = Date.parse("2026-12-05T00:00:00Z"); return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };

  test("two cycles: snapshots, features, What changed on cycle 2, cohort features, provenance", async () => {
    const s = mem();
    const ck = clock();
    const sum = await runObserver({ store: s, pools: [DIY8, OTHER], cadenceSec: 120, caps: { maxCycles: 2 }, sources: fakeSources({ [DIY8]: [A, B], [OTHER]: [C] }), features: defs, killFile: tmpKill(), log: () => {}, ...ck });
    expect(sum.status).toBe("ok");
    expect(sum.cycles).toBe(2);
    expect(sum.snapshots).toBe(4);
    expect(sum.featureErrors).toBe(0);
    // OTHER is served the same snapshot twice: one observation (idempotent), Diy8 two
    const snaps = s.db.prepare("SELECT pool, count(*) AS n FROM observations WHERE kind = 'pool-snapshot' GROUP BY pool ORDER BY pool").all() as any[];
    expect(Object.fromEntries(snaps.map((r) => [r.pool, r.n]))).toEqual({ [DIY8]: 2, [OTHER]: 1 });
    const chg = s.db.prepare("SELECT count(*) AS n FROM features WHERE pool = ? AND name = 'chg.attribution'").get(DIY8) as any;
    expect(chg.n).toBeGreaterThan(0);
    // one per pool per cycle: a cohort value's inputs_at is the cycle's latest read, which differs between the cycles
    expect((s.db.prepare("SELECT count(*) AS n FROM features WHERE name = 'cohort.shared_owners'").get() as any).n).toBe(4);
    const bad = s.db.prepare("SELECT count(*) AS n FROM features WHERE available_at < inputs_at OR run_id IS NULL OR code_commit != 'test-commit'").get() as any;
    expect(bad.n).toBe(0);
    const run = s.db.prepare("SELECT status, summary_json FROM runs WHERE id = ?").get(sum.runId) as any;
    expect(run.status).toBe("ok");
    // the cohort feature waits for the whole cycle
    const coh = s.db.prepare("SELECT inputs_at FROM features WHERE name = 'cohort.shared_owners' AND pool = ? ORDER BY inputs_at LIMIT 1").get(OTHER) as any;
    expect(Date.parse(coh.inputs_at)).toBe(Math.max(Date.parse(A.fetchedAt), Date.parse(C.fetchedAt)));
  });

  test("kill switch before the run: nothing is read", async () => {
    const s = mem();
    const kill = tmpKill();
    fs.writeFileSync(kill, "");
    const src = fakeSources({ [DIY8]: [A] });
    const sum = await runObserver({ store: s, pools: [DIY8], cadenceSec: 60, sources: src, features: defs, killFile: kill, log: () => {}, ...clock() });
    expect(sum.status).toBe("killed");
    expect(src.reads).toBe(0);
  });

  test("kill switch mid-cycle stops before the next pool", async () => {
    const s = mem();
    const kill = tmpKill();
    const src = fakeSources({ [DIY8]: [A], [OTHER]: [C] }, { onSnapshot: () => fs.writeFileSync(kill, "") });
    const sum = await runObserver({ store: s, pools: [DIY8, OTHER], cadenceSec: 60, sources: src, features: defs, killFile: kill, log: () => {}, ...clock() });
    expect(sum.status).toBe("killed");
    expect(src.reads).toBe(1);
    expect((s.db.prepare("SELECT status FROM runs").get() as any).status).toBe("killed");
  });

  test("abort signal and RPC cap end the run cleanly", async () => {
    const ac = new AbortController();
    const src = fakeSources({ [DIY8]: [A, B] }, { onSnapshot: () => ac.abort() });
    const a = await runObserver({ store: mem(), pools: [DIY8], cadenceSec: 60, caps: { maxCycles: 3 }, sources: src, features: defs, killFile: tmpKill(), signal: ac.signal, log: () => {}, ...clock() });
    expect(a.status).toBe("killed");
    const b = await runObserver({ store: mem(), pools: [DIY8, OTHER], cadenceSec: 60, caps: { maxRpcRequests: 6 }, sources: fakeSources({ [DIY8]: [A], [OTHER]: [C] }), features: defs, killFile: tmpKill(), log: () => {}, ...clock() });
    expect(b.status).toBe("stopped");
    expect(b.reason).toMatch(/RPC request cap/);
    expect(b.snapshots).toBe(1);
  });

  test("a failed read is stored as such and the cycle goes on", async () => {
    const s = mem();
    const sum = await runObserver({ store: s, pools: ["MissingPoo1111111111111111111111111111111111", DIY8], cadenceSec: 60, sources: fakeSources({ [DIY8]: [A] }), features: defs, killFile: tmpKill(), log: () => {}, ...clock() });
    expect(sum.readErrors).toBe(1);
    expect(sum.snapshots).toBe(1);
    expect((s.db.prepare("SELECT count(*) AS n FROM observations WHERE kind = 'pool-read-error'").get() as any).n).toBe(1);
  });

  test("caps above the ceilings are refused", async () => {
    await expect(runObserver({ store: mem(), pools: [DIY8], cadenceSec: 60, caps: { maxPools: 1000 }, sources: fakeSources({}), features: defs, log: () => {} })).rejects.toThrow(/ceiling/);
    await expect(runObserver({ store: mem(), pools: [DIY8], cadenceSec: 5, caps: { maxCycles: 3 }, sources: fakeSources({}), features: defs, log: () => {} })).rejects.toThrow(/floor/);
  });
});
