/**
 * Feature contracts (Phase 2): one test per feature. Each contract is complete, and each feature computes on the
 * committed snapshots (10 baselines of 9 pools and the 4 example certificates) with no error and no value that
 * breaks its contract's invariants. Plus the contract rules themselves: refusal of a changed contract without a
 * version bump, stale CoinGecko inputs counted as absent, and the invariant checks.
 *
 * Value pins (agent/checks/golden/feature-values.json): a hash per feature version of every value it computes on those
 * snapshots. A feature version names one function of its inputs, but its definition hash covers only the compute
 * closure, not the helpers and TailDrop engine code it calls; engine edits changed chg.attribution@1 and anat.summary@1
 * values that way without anyone deciding to. A changed pin fails here: bump the version, or, when the definition is
 * meant to stay as it is, regenerate the pins with UNDERTOW_UPDATE_PINS=1 and say why in the commit.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { decodeSnapshot } from "../../src/fixture.js";
import { loadSnapshotFile } from "../../src/history.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";
import type { PoolSummary } from "../../src/data/coingecko.js";
import { Store } from "../store/db.js";
import { canonicalJson, sha256 } from "../store/provenance.js";
import { checkValue, contractHash, contractOf, inferSourceClass } from "./contract.js";
import { computeFeatures, type ComputeResult } from "./engine.js";
import { loadFeatures, registerAll, type RegisteredFeature } from "./registry.js";
import type { FeatureInputs } from "./features/types.js";

const ROOT = path.resolve(__dirname, "../..");
const STABLES = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const SOL = "So11111111111111111111111111111111111111112";

/** CoinGecko figures in the shape the client returns, fetched at the read time (test values, not market data) */
const cgFor = (s: PoolSnapshot): PoolSummary => ({
  address: s.pool, name: "test", dex: "meteora", baseToken: s.tokenX.mint, quoteToken: s.tokenY.mint, reserveUsd: 1e5, volume24hUsd: 1e4,
  baseTokenPriceUsd: STABLES.has(s.tokenX.mint) ? 1 : s.tokenX.mint === SOL ? 150 : 0.02,
  quoteTokenPriceUsd: STABLES.has(s.tokenY.mint) ? 1 : s.tokenY.mint === SOL ? 150 : 0.02,
  priceChange24h: 1, createdAt: null, fdvUsd: null, marketCapUsd: null, transactions24h: 10,
  ext: { lockedLiquidityPct: 0, poolFeePct: 0.5, baseBalance: null, quoteBalance: null, baseLiquidityUsd: null, quoteLiquidityUsd: null, buyVolume24hUsd: 6e3, sellVolume24hUsd: 4e3, volumeUsd: {}, priceChangePct: {}, tx: {} } as any,
});

function committed(): Array<{ id: string; snap: PoolSnapshot }> {
  const out: Array<{ id: string; snap: PoolSnapshot }> = [];
  for (const d of fs.readdirSync(path.join(ROOT, "examples")).sort()) {
    const f = path.join(ROOT, "examples", d, "certificate.json");
    if (fs.existsSync(f)) out.push({ id: `examples/${d}`, snap: decodeSnapshot(JSON.parse(fs.readFileSync(f, "utf8")).snapshot) });
  }
  for (const p of fs.readdirSync(path.join(ROOT, "baselines")).sort()) {
    for (const f of fs.readdirSync(path.join(ROOT, "baselines", p)).filter((x) => x.endsWith(".json.gz")).sort()) out.push({ id: `baselines/${p}/${f}`, snap: loadSnapshotFile(path.join(ROOT, "baselines", p, f)) });
  }
  return out;
}

// loaded at collection time so each feature gets its own named test
const defs: RegisteredFeature[] = await loadFeatures();
/** per feature: values and errors over every committed snapshot (each with its previous read of the pool, CoinGecko, the cohort) */
const results = new Map<string, { values: number; nulls: number; flags: string[]; errors: string[] }>();
/** per feature version: every computed value as [snapshot id, params, value] */
const computed = new Map<string, Array<[string, string, unknown]>>();
const PINS = path.join(ROOT, "agent", "checks", "golden", "feature-values.json");
beforeAll(async () => {
  for (const d of defs) results.set(d.name, { values: 0, nulls: 0, flags: [], errors: [] });
  const all = committed();
  const cohortValue = all.filter((x) => x.id.startsWith("baselines/")).map((x) => ({ pool: x.snap.pool, snapshot: x.snap }));
  const cohortAt = cohortValue.map((x) => x.snapshot.fetchedAt).sort().at(-1)!;
  const prevOf = new Map<string, PoolSnapshot>();
  for (const { id, snap } of all) {
    const prev = id.startsWith("baselines/") ? prevOf.get(snap.pool) ?? null : null;
    const inputs: FeatureInputs = {
      pool: snap.pool, snapshot: { at: snap.fetchedAt, value: snap }, "prev-snapshot": prev ? { at: prev.fetchedAt, value: prev } : null,
      coingecko: { at: snap.fetchedAt, value: cgFor(snap) }, cohort: id.startsWith("baselines/") ? { at: cohortAt, value: cohortValue } : null,
    };
    const r: ComputeResult = computeFeatures(defs, inputs, { mode: "backfill" });
    for (const v of r.values) {
      const x = results.get(v.def.name)!;
      x.values++; if (v.value === null) x.nulls++;
      const key = `${v.def.name}@${v.def.version}`;
      if (!computed.has(key)) computed.set(key, []);
      computed.get(key)!.push([id, v.paramsKey, v.value]);
      for (const f of v.flags) x.flags.push(`${id} ${v.paramsKey}: ${f}`);
    }
    for (const e of r.errors) results.get(e.name)!.errors.push(`${id} ${e.params}: ${e.error}`);
    if (id.startsWith("baselines/")) prevOf.set(snap.pool, snap);
  }
}, 300_000);

describe("every feature has a complete contract and computes within it", () => {
  test("at least 30 chain features (chain or chain-derived)", () => {
    const chain = new Set(defs.filter((d) => ["chain", "chain-derived"].includes(contractOf(d).sourceClass)).map((d) => d.name));
    expect(chain.size).toBeGreaterThanOrEqual(30);
  });

  test.each(defs.map((d) => [`${d.name}@${d.version}`, d] as const))("%s", (_, d) => {
    const c = contractOf(d);
    expect(c.sourceClass, d.name).toBe(inferSourceClass(d.inputs));
    expect(c.codeHash, d.name).toMatch(/^[0-9a-f]{64}$/);
    expect(c.nullPolicy.length, d.name).toBeGreaterThan(10);
    expect(c.availability, d.name).toContain("t_avail");
    expect(["any", "research-valid", "sensitivity-only"]).toContain(c.tierRequired);
    const cg = d.inputs.includes("coingecko");
    expect(c.expires !== null, d.name).toBe(cg);
    expect(c.maxStalenessSec !== null, d.name).toBe(cg);
    if (d.unit !== "structure") expect(c.range, `${d.name} declares no range`).not.toBeNull();
    const r = results.get(d.name)!;
    expect(r.errors, d.name).toEqual([]);
    expect(r.flags, d.name).toEqual([]);
    expect(r.values, `${d.name} computed no value on the committed snapshots`).toBeGreaterThan(0);
  });
});

describe("value pins", () => {
  test("every feature version computes the values pinned for it on the committed snapshots", () => {
    const now: Record<string, { values: number; hash: string }> = {};
    for (const [k, rows] of [...computed].sort(([a], [b]) => a.localeCompare(b))) now[k] = { values: rows.length, hash: sha256(canonicalJson(rows)) };
    if (process.env.UNDERTOW_UPDATE_PINS === "1") {
      const doc = { format: "undertow-feature-pins/1", rule: "sha256 of canonical JSON [[snapshot id, params, value], ...] per feature version, over the committed snapshots as agent/observe/contracts.test.ts computes them", pins: now };
      fs.writeFileSync(PINS, JSON.stringify(doc, null, 1) + "\n");
    }
    const pinned: Record<string, { values: number; hash: string }> = JSON.parse(fs.readFileSync(PINS, "utf8")).pins;
    const changed = Object.keys(now).filter((k) => pinned[k] && (pinned[k].hash !== now[k].hash || pinned[k].values !== now[k].values));
    const unpinned = Object.keys(now).filter((k) => !pinned[k]);
    expect(changed, "values changed under the same feature version: bump the version (see the header)").toEqual([]);
    expect(unpinned, "new feature versions: pin them with UNDERTOW_UPDATE_PINS=1").toEqual([]);
  });
});

describe("contract rules", () => {
  test("a changed contract for the same version is refused", () => {
    const s = new Store(":memory:", { commit: "test" });
    registerAll(s, defs, { source: "test" });
    const d = defs.find((x) => x.name === "pool.depth_h")!;
    const changed = { ...d, range: { ...d.range!, max: 1 } };
    expect(contractHash(contractOf(changed))).not.toBe(contractHash(contractOf(d)));
    expect(() => registerAll(s, [changed], { source: "test" })).toThrow(/contract changed without a version bump/);
    expect(registerAll(s, [{ ...changed, version: 2 }], { source: "test" }).added).toBe(1);
    expect((s.db.prepare("SELECT count(*) AS n FROM feature_contracts WHERE name = 'pool.depth_h'").get() as any).n).toBe(2);
  });

  test("a CoinGecko input older than maxStalenessSec counts as absent", () => {
    const snap = loadSnapshotFile(path.join(ROOT, "baselines", "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv", fs.readdirSync(path.join(ROOT, "baselines", "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv")).filter((f) => f.endsWith(".json.gz")).sort()[0]));
    const only = defs.filter((d) => d.name === "eq.quorum" || d.name === "cg.reserve_usd" || d.name === "pool.spot");
    const at = (ms: number) => new Date(Date.parse(snap.fetchedAt) - ms).toISOString();
    const fresh = computeFeatures(only, { pool: snap.pool, snapshot: { at: snap.fetchedAt, value: snap }, coingecko: { at: at(60_000), value: cgFor(snap) } }, { mode: "backfill" });
    const stale = computeFeatures(only, { pool: snap.pool, snapshot: { at: snap.fetchedAt, value: snap }, coingecko: { at: at(2 * 3_600_000), value: cgFor(snap) } }, { mode: "backfill" });
    const names = (r: ComputeResult) => new Set(r.values.map((v) => v.def.name));
    expect(names(fresh)).toEqual(new Set(["eq.quorum", "cg.reserve_usd", "pool.spot"]));
    expect(names(stale)).toEqual(new Set(["pool.spot"]));
  });

  test("invariant checks flag, never fix", () => {
    const c = (range: any) => ({ range });
    expect(checkValue(c({ min: 0 }), -1)).toEqual(["below-min: -1 < 0"]);
    expect(checkValue(c({ max: 1 }), 1 + 1e-12)).toEqual([]);
    expect(checkValue(c({ max: 1 }), 1.1)).toEqual(["above-max: 1.1 > 1"]);
    expect(checkValue(c({ integer: true }), 2.5)).toEqual(["not-integer: 2.5"]);
    expect(checkValue(c({ nullable: false }), null)).toEqual(["null-not-allowed"]);
    expect(checkValue(c({ min: 0 }), Infinity)).toEqual(["not-finite"]);
    expect(checkValue(c({ min: 0, allowInfinite: true }), Infinity)).toEqual([]);
    expect(checkValue(c({ min: 0, nonIncreasing: true }), [3, 2, 2.5])).toEqual(["increases-at[2]: 2.5 > 2"]);
    expect(checkValue(c({ min: 0, nonIncreasing: true }), [3, null, 1])).toEqual([]);
    expect(checkValue(c(null), "anything")).toEqual([]);
  });

  test("flags are stored with the value", () => {
    const s = new Store(":memory:", { commit: "test" });
    const d = defs.find((x) => x.name === "pool.spot")!;
    registerAll(s, [d], { source: "test" });
    s.insertFeature({ source: "test", name: d.name, version: d.version, pool: "P", value: -1, inputs_at: "2026-12-05T00:00:00.000Z", available_at: "2026-12-05T00:00:01.000Z", quality_flags: checkValue(contractOf(d), -1) });
    expect(JSON.parse((s.db.prepare("SELECT quality_flags FROM features").get() as any).quality_flags)).toEqual(["below-min: -1 < 0"]);
  });
});
