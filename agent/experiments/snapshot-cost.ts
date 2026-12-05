/**
 * Feasibility experiment E1: what does one full pool observation cost Undertow to store and compute?
 *
 * Reads every committed or locally kept full snapshot (baselines/<pool>/*.json.gz, data/history/<pool>/*.json.gz;
 * decoded Solana program state, no CoinGecko fields), and for each one measures:
 *   - stored size (gzip JSON, as src/history.ts writes it) and raw JSON size;
 *   - decode time, buildMarket time (both sides), dualCurve time for ε ∈ {2, 5, 10 %} (both sides);
 *   - the size of a derived feature row shaped like a collector row's `eps` block (k ≤ 10, 4 sale sizes);
 *   - for consecutive snapshots of the same pool: how many positions and bins changed (delta-storage potential).
 *
 * Read-only. Touches no network, no .env, no data/collector.
 *   npx tsx agent/experiments/snapshot-cost.ts [--json out.json]
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";
import { decodeSnapshot } from "../../src/fixture.js";
import { buildMarket } from "../../src/model/build.js";
import { dualCurve, quorumFromCurve } from "../../src/engine/quorum.js";
import type { PoolSnapshot } from "../../src/data/meteora.js";

const EPS = [0.02, 0.05, 0.1];
const KMAX = 10;
const ROOTS = ["baselines", "data/history"];

function files(): string[] {
  const out: string[] = [];
  for (const root of ROOTS) {
    if (!fs.existsSync(root)) continue;
    for (const pool of fs.readdirSync(root)) {
      const dir = path.join(root, pool);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".json.gz")) out.push(path.join(dir, f));
    }
  }
  return out;
}

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
const r = (x: number, d = 6) => Number(x.toPrecision(d));

interface Row { file: string; pool: string; gzBytes: number; jsonBytes: number; positions: number; bins: number; controllersX: number; decodeMs: number; buildMs: number; curveMs: number; featureRowBytes: number }
const rows: Row[] = [];
const prevByPool = new Map<string, PoolSnapshot>();
const deltas: Array<{ pool: string; minutes: number; positions: number; positionsChanged: number; bins: number; binsChanged: number }> = [];

for (const file of files()) {
  const gz = fs.readFileSync(file);
  const t0 = performance.now();
  const json = zlib.gunzipSync(gz).toString("utf8");
  const snap = decodeSnapshot(JSON.parse(json));
  const t1 = performance.now();
  let buildMs = 0, curveMs = 0, controllersX = 0, featureRowBytes = 0;
  for (const side of ["sellX", "sellY"] as const) {
    const b0 = performance.now();
    const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: Date.parse(snap.fetchedAt) / 1000 });
    const b1 = performance.now();
    buildMs += b1 - b0;
    if (side === "sellX") controllersX = b.market.controllers.length;
    const epsBlock = EPS.map((eps) => {
      const tau = b.spotPrice * (1 - eps);
      const c0 = performance.now();
      const R = dualCurve(b.market, tau).worstDepth;
      curveMs += performance.now() - c0;
      const Rk = Array.from(R.slice(0, KMAX + 1)).map((x) => r(x));
      // collector-shaped derived row: six k-curves (Rk, RkUsd, naive, greedy, capacity, solo) + quorum at 4 sizes
      return { eps, Rk, RkUsd: Rk, naiveK: Rk, greedyK: Rk, capacityK: Rk, soloK: Rk, floor: r(R[R.length - 1]),
        q: [500, 2000, 10000, 50000].map((usd) => ({ usd, Q: quorumFromCurve(R, usd / Math.max(1e-12, b.spotPrice)), margin: 0.1234 })) };
    });
    if (side === "sellX") featureRowBytes = JSON.stringify({ schema: 4, cycle: snap.fetchedAt, ts: snap.fetchedAt, pool: snap.pool, eps: epsBlock, chain: { slot: snap.slots.binArrays, activeId: snap.activeId, binStep: snap.binStep, spot: b.spotPrice, controllers: controllersX, positions: snap.positions.length } }).length;
  }
  rows.push({ file, pool: snap.pool, gzBytes: gz.length, jsonBytes: json.length, positions: snap.positions.length, bins: snap.bins.size, controllersX, decodeMs: r(t1 - t0, 4), buildMs: r(buildMs, 4), curveMs: r(curveMs, 4), featureRowBytes });

  const prev = prevByPool.get(snap.pool);
  if (prev) {
    const key = (p: PoolSnapshot["positions"][number]) => `${p.address}:${p.lowerBinId}:${p.upperBinId}:${p.shares.join(",")}`;
    const before = new Set(prev.positions.map(key));
    const positionsChanged = snap.positions.filter((p) => !before.has(key(p))).length + Math.max(0, prev.positions.length - snap.positions.length);
    let binsChanged = 0;
    for (const [id, bin] of snap.bins) { const o = prev.bins.get(id); if (!o || o.amountX !== bin.amountX || o.amountY !== bin.amountY || o.liquiditySupply !== bin.liquiditySupply) binsChanged++; }
    deltas.push({ pool: snap.pool, minutes: r((Date.parse(snap.fetchedAt) - Date.parse(prev.fetchedAt)) / 60000, 4), positions: snap.positions.length, positionsChanged, bins: snap.bins.size, binsChanged });
  }
  prevByPool.set(snap.pool, snap);
}

const col = (k: keyof Row) => rows.map((x) => x[k] as number);
const summary = {
  snapshots: rows.length,
  pools: new Set(rows.map((x) => x.pool)).size,
  gzBytes: { median: q(col("gzBytes"), 0.5), p90: q(col("gzBytes"), 0.9), max: Math.max(...col("gzBytes")) },
  jsonBytes: { median: q(col("jsonBytes"), 0.5), max: Math.max(...col("jsonBytes")) },
  positions: { median: q(col("positions"), 0.5), max: Math.max(...col("positions")) },
  bins: { median: q(col("bins"), 0.5), max: Math.max(...col("bins")) },
  decodeMs: { median: q(col("decodeMs"), 0.5), max: Math.max(...col("decodeMs")) },
  buildMsBothSides: { median: q(col("buildMs"), 0.5), max: Math.max(...col("buildMs")) },
  curveMs6: { median: q(col("curveMs"), 0.5), max: Math.max(...col("curveMs")) },
  featureRowBytes: { median: q(col("featureRowBytes"), 0.5), max: Math.max(...col("featureRowBytes")) },
  deltas,
};
console.table(rows.map(({ file, pool, ...x }) => ({ pool: pool.slice(0, 8), ...x })));
console.log(JSON.stringify(summary, null, 2));
const i = process.argv.indexOf("--json");
if (i > 0) fs.mkdirSync(path.dirname(process.argv[i + 1]), { recursive: true });
if (i > 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ generatedAt: new Date().toISOString(), node: process.version, summary, rows }, null, 2));
