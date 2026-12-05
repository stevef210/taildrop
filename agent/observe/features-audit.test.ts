/**
 * Observer and feature-math audit (ua-features-math): regressions for what the audit found.
 *   - the pool time budget cuts the expensive tail, never the cheap state features (features used to run in name order,
 *     which put anat.* first);
 *   - Exit Anatomy values do not depend on how fast or busy the host is (work budgets only, no wall-clock deadline),
 *     and anat.summary carries no wall-clock time (v1 stored `ms`, so no replay could match it);
 *   - "what changed" is the same whether the previous read came from this run or back from the store after a restart,
 *     whatever key order the live read's limit orders have.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { loadSnapshotFile } from "../../src/history.js";
import { decodeSnapshot } from "../../src/fixture.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { computeFeatures } from "./engine.js";
import { loadFeatures, type RegisteredFeature } from "./registry.js";
import { runObserver, type Sources } from "./loop.js";
import { define, type FeatureInputs } from "./features/types.js";
import { ANATOMY_LIMITS } from "./features/anatomy.js";

const ROOT = path.resolve(__dirname, "../..");
const DIY8 = "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv";
const FJS4 = "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt";
const baseline = (p: string) => fs.readdirSync(path.join(ROOT, "baselines", p)).filter((f) => f.endsWith(".json.gz")).sort().map((f) => loadSnapshotFile(path.join(ROOT, "baselines", p, f)));
const example = (d: string) => decodeSnapshot(JSON.parse(fs.readFileSync(path.join(ROOT, "examples", d, "certificate.json"), "utf8")).snapshot);
const cgFor = (s: PoolSnapshot, quoteUsd: number): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5, volume24hUsd: 1e4,
  baseTokenPriceUsd: 0.02, quoteTokenPriceUsd: quoteUsd, priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
});

let defs: RegisteredFeature[];
beforeAll(async () => { defs = await loadFeatures(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("engine: pool time budget", () => {
  test("cheap features run first, so a spent budget skips the expensive tail and not the state features", () => {
    let t = 0;
    const mk = (name: string, cost: "cheap" | "medium" | "expensive", ms: number) =>
      ({ ...define({ name, version: 1, unit: "u", definition: `${cost} test feature`, inputs: ["snapshot"], latencyMs: 0, cost, compute: () => { t += ms; return 1; } }), module: "t" });
    const [A] = baseline(DIY8);
    // name order puts the expensive one first, as anat.* sorts before eq.* and pool.*
    const r = computeFeatures([mk("a.slow", "expensive", 50), mk("b.mid", "medium", 5), mk("p.state", "cheap", 1)], { pool: DIY8, snapshot: { at: A.fetchedAt, value: A } }, { mode: "live", budgetMs: 3, now: () => t });
    expect(r.values.map((v) => v.def.name)).toEqual(["p.state", "b.mid"]);
    expect(r.skipped).toEqual([{ name: "a.slow", params: "*", reason: "pool time budget spent" }]);
  });
});

describe("Exit Anatomy features: deterministic", () => {
  const anat = () => defs.filter((d) => d.name.startsWith("anat."));
  const cases = (): Array<[string, FeatureInputs]> => {
    const w = example("wnear-usdc"), [f] = baseline(FJS4);
    return [
      ["examples/wnear-usdc (Q = 4 at $2,000)", { pool: w.pool, snapshot: { at: w.fetchedAt, value: w }, coingecko: { at: w.fetchedAt, value: cgFor(w, 1) } }],
      ["baselines/FJs4 (the slowest committed anatomy)", { pool: f.pool, snapshot: { at: f.fetchedAt, value: f }, coingecko: { at: f.fetchedAt, value: cgFor(f, 150) } }],
    ];
  };
  const values = (ins: FeatureInputs) => {
    const r = computeFeatures(anat(), ins, { mode: "backfill" });
    expect(r.errors).toEqual([]);
    return Object.fromEntries(r.values.map((v) => [`${v.def.name}@${v.def.version}|${v.paramsKey}`, v.value]));
  };

  test("anat.summary has no wall-clock field, and two computations are identical", () => {
    for (const [, ins] of cases()) {
      const a = values(ins), b = values(ins);
      expect(Object.keys(a).length).toBeGreaterThan(0);
      expect(b).toEqual(a);
      for (const [k, v] of Object.entries(a)) if (k.startsWith("anat.summary")) {
        expect(JSON.stringify(v)).not.toMatch(/"ms"/);
        expect(v).toMatchObject({ status: "complete", unfinished: [] });
      }
    }
  });

  test("no wall clock: a clock that jumps an hour at every reading gives the same values", () => {
    for (const [name, ins] of cases()) {
      const normal = values(ins);
      // the slowest host imaginable as the anatomy's clocks see it: every Date.now() is an hour after the last. Any
      // finite deadline is passed at once (a 10 s one failed this way under full-suite load with only a 10x clock),
      // so equal values mean nothing in the anatomy stops on time; only work budgets do.
      let t = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => (t += 3_600_000));
      const slow = values(ins);
      vi.restoreAllMocks();
      expect(slow, name).toEqual(normal);
      for (const [k, v] of Object.entries(slow)) if (k.startsWith("anat.summary")) expect(v, name).toMatchObject({ status: "complete", unfinished: [] });
    }
    expect(ANATOMY_LIMITS.maxMs).toBe(Infinity);
  });
});

describe("what changed across a restart", () => {
  /** the same read with every limit order's bins built in another key order (as a live decode may produce) */
  const shuffledKeys = (s: PoolSnapshot): PoolSnapshot => ({
    ...s,
    limitOrders: s.limitOrders.map((o) => ({ ...o, bins: o.bins.map((b) => Object.fromEntries(Object.entries(b).reverse()) as typeof b) })),
  });
  const sources = (series: PoolSnapshot[], t: () => number): Sources => {
    let i = 0;
    return {
      async snapshot() { const s = series[Math.min(i++, series.length - 1)]; return { ...s, fetchedAt: new Date(t()).toISOString() }; },
      async coingecko(pools) { return { at: new Date(t()).toISOString(), pools: pools.map(() => cgFor(series[0], 150)) }; },
      usage: () => ({ gpa: 0, rpcOther: 0, cg: 0 }),
      describe: () => ({ fake: true }),
    };
  };
  const chg = (s: Store) => (s.db.prepare("SELECT name, version, params_key, value_num, value_json FROM features WHERE name LIKE 'chg.%' OR name LIKE 'lp.%' ORDER BY name, params_key").all() as any[])
    .map((r) => `${r.name}@${r.version}|${r.params_key}=${r.value_json ?? r.value_num}`);

  test("one run of two cycles and a restart between the cycles store the same change values", async () => {
    const [A, B] = baseline(DIY8);
    expect(A.limitOrders.length + B.limitOrders.length).toBeGreaterThan(0);
    const series = [shuffledKeys(A), shuffledKeys(B)];
    const feats = defs.filter((d) => d.name.startsWith("chg.") || d.name.startsWith("lp."));
    const kill = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "undertow-")), "KILL");
    const run = async (restart: boolean) => {
      const s = new Store(":memory:", { commit: "test-commit" });
      let t = Date.parse("2026-12-05T00:00:00Z");
      const src = sources(series, () => t);
      const opts = { store: s, pools: [DIY8], cadenceSec: 1800, sources: src, features: feats, killFile: kill, log: () => {}, now: () => t, sleep: async (ms: number) => { t += ms; } };
      if (!restart) await runObserver({ ...opts, caps: { maxCycles: 2 } });
      else { await runObserver({ ...opts, caps: { maxCycles: 1 } }); t += 1800_000; await runObserver({ ...opts, caps: { maxCycles: 1 } }); }
      return s;
    };
    const one = chg(await run(false)), two = chg(await run(true));
    expect(one.some((x) => x.startsWith("chg.attribution@2"))).toBe(true);
    expect(two).toEqual(one);
  }, 120_000);
});
