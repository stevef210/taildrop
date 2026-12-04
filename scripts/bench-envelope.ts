/**
 * Robust Execution Envelope benchmark: on the largest captured fixtures (and one synthetic larger
 * market), time 100 dualCurve calls (one per τ) against buildEnvelope + 100 envelopeDepth
 * queries, and 100 worstProceeds queries. Median of several runs; also the envelope's size.
 *
 *   npx tsx scripts/bench-envelope.ts [--runs 7]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeSnapshot } from "../src/fixture.js";
import { buildMarket } from "../src/model/build.js";
import { type Market, sparse, dualCurve } from "../src/engine/quorum.js";
import { buildEnvelope, envelopeDepth, worstProceeds, envelopeBytes } from "../src/engine/envelope.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg("runs", "7"));
const NQ = 100;

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const time = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t; };

function synthetic(n: number, nb: number, perCtrl: number, seed = 1): { market: Market; spot: number } {
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const prices = Float64Array.from({ length: nb }, (_, j) => 100 * Math.pow(1 - 0.0005, j));
  const fixed = Float64Array.from({ length: nb }, () => (r() < 0.2 ? r() * 5 : 0));
  const controllers = Array.from({ length: n }, (_, i) => {
    const centre = Math.floor(r() * nb), width = 1 + Math.floor(r() * perCtrl);
    const e: Array<[number, number]> = [];
    for (let j = Math.max(0, centre - width); j < Math.min(nb, centre + width); j++) e.push([j, r() * 10]);
    return { id: `s${i}`, alloc: sparse(e) };
  });
  return { market: { prices, fixed, controllers }, spot: prices[0] };
}

function bench(name: string, m: Market, spot: number, runs: number) {
  const taus = Array.from({ length: NQ }, (_, i) => spot * (1 - (0.001 + (0.3 * i) / (NQ - 1))));
  const nnz = m.controllers.reduce((s, c) => s + c.alloc.bins.length, 0);
  const tDual: number[] = [], tBuild: number[] = [], tDepth: number[] = [], tProc: number[] = [];
  let bytes = 0, verts = 0, sink = 0;
  for (let run = 0; run < runs; run++) {
    tDual.push(time(() => { for (const tau of taus) sink += dualCurve(m, tau).worstDepth[0]; }));
    let env!: ReturnType<typeof buildEnvelope>;
    tBuild.push(time(() => { env = buildEnvelope(m); }));
    tDepth.push(time(() => { for (const tau of taus) sink += envelopeDepth(env, tau)[0]; }));
    const qs = Array.from({ length: NQ }, (_, i) => env.C[0] * (i + 1) / NQ);
    tProc.push(time(() => { for (const q of qs) sink += worstProceeds(env, q)[0] ?? 0; }));
    bytes = envelopeBytes(env);
    verts = env.hullG.length;
  }
  const d = median(tDual), b = median(tBuild), q = median(tDepth), p = median(tProc);
  console.log(
    `${name.padEnd(26)} n=${String(m.controllers.length).padStart(4)} m=${String(m.prices.length).padStart(5)} nnz=${String(nnz).padStart(6)} | ` +
    `dualCurve×${NQ} ${d.toFixed(1).padStart(8)} ms | build ${b.toFixed(1).padStart(7)} ms + depth×${NQ} ${q.toFixed(2).padStart(6)} ms = ${(b + q).toFixed(1).padStart(7)} ms ` +
    `(${(d / (b + q)).toFixed(1)}×) | proceeds×${NQ} ${p.toFixed(2).padStart(6)} ms | envelope ${(bytes / 1024).toFixed(0)} KiB, ${verts} hull vertices` + (sink === -1 ? "!" : ""),
  );
}

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, "../tests/fixtures");
const markets: Array<{ name: string; m: Market; spot: number; size: number }> = [];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const snap = decodeSnapshot(j);
  for (const side of ["sellX", "sellY"] as const) {
    const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: j.nowSec });
    const nnz = b.market.controllers.reduce((s, c) => s + c.alloc.bins.length, 0);
    markets.push({ name: `${f.replace(".json", "")} ${side}`, m: b.market, spot: b.spotPrice, size: b.market.prices.length * (b.market.controllers.length + 1) + nnz });
  }
}
markets.sort((a, b) => b.size - a.size);
console.log(`median of ${RUNS} runs; ${NQ} τ values with ε in [0.001, 0.301]; ${NQ} sale sizes up to the full capacity\n`);
for (const x of markets.slice(0, 4)) bench(x.name, x.m, x.spot, RUNS);
const s = synthetic(400, 1500, 40);
bench("synthetic (n=400,m=1500)", s.market, s.spot, Math.min(RUNS, 3));
