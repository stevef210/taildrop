/**
 * Audit part 2 (run after audit-experiments.ts):
 *  X7  Independent real-data check of the dual algorithm: brute-force k = 1 and k = 2
 *      worst depth on live pools vs dualCurve.
 *  X8  Overlooked simple baseline: remove the controllers with the most capacity
 *      *inside the baseline execution range* (bins the full-depth sale touches).
 *  X9  Threshold fragility: how close each quorum is to flipping (relative margin to q).
 *
 *   npx tsx scripts/audit-experiments-2.ts reports/audit-<stamp>.json [maxPools=20]
 */
import "dotenv/config";
import fs from "node:fs";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, depth, totalCapacity, quorumFromCurve, type Market } from "../src/engine/quorum.js";

const file = process.argv[2];
const MAX = Number(process.argv[3] ?? 20);
const EPS = [0.02, 0.05, 0.1];
const REL = [0.1, 0.25, 0.5, 0.75];

function bruteK2(m: Market, tau: number) {
  const cap = totalCapacity(m);
  const idx = m.controllers.map((c, i) => [i, c] as const).filter(([, c]) => c.alloc.bins.length > 0).map(([i]) => i);
  const tmp = new Float64Array(cap.length);
  let best1 = depth(cap, m.prices, tau), best2 = best1;
  const sub = (i: number) => {
    const a = m.controllers[i].alloc;
    for (let t = 0; t < a.bins.length; t++) tmp[a.bins[t]] = Math.max(0, tmp[a.bins[t]] - a.caps[t]);
  };
  for (let x = 0; x < idx.length; x++) {
    tmp.set(cap); sub(idx[x]);
    best1 = Math.min(best1, depth(tmp, m.prices, tau));
    for (let y = x + 1; y < idx.length; y++) {
      tmp.set(cap); sub(idx[x]); sub(idx[y]);
      best2 = Math.min(best2, depth(tmp, m.prices, tau));
    }
  }
  return { best1, best2, pairs: (idx.length * (idx.length - 1)) / 2 };
}

/** Remove top-k controllers ranked by capacity within the bins a full-depth sale touches. */
function inRangeCurve(m: Market, tau: number, kMax: number) {
  const cap = totalCapacity(m);
  const d0 = depth(cap, m.prices, tau);
  // bins touched: walk the fill until cumulative capacity reaches d0
  let acc = 0, lastBin = -1;
  for (let j = 0; j < cap.length && acc < d0 * (1 - 1e-12); j++) { acc += cap[j]; lastBin = j; }
  const score = m.controllers.map((c, i) => {
    let s = 0;
    for (let t = 0; t < c.alloc.bins.length; t++) if (c.alloc.bins[t] <= lastBin) s += c.alloc.caps[t];
    return [i, s] as const;
  }).sort((a, b) => b[1] - a[1]);
  const out = [d0];
  for (let k = 1; k <= Math.min(kMax, score.length); k++) {
    const a = m.controllers[score[k - 1][0]].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out.push(depth(cap, m.prices, tau));
  }
  return out;
}

async function main() {
  const prior = JSON.parse(fs.readFileSync(file, "utf8"));
  const pools = prior.results.filter((r: any) => !r.error).slice(0, MAX);
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const out: any[] = [];
  for (const r of pools) {
    try {
      const snap = await loadPoolSnapshot(conn, r.pool);
      const b = buildMarket(snap, { side: r.side, partition: "address", unknown: "fixed" });
      const ref = b.spotPrice;
      const row: any = { pool: r.pool, name: r.name, n: b.market.controllers.length, eps: [] };
      for (const eps of EPS) {
        const tau = ref * (1 - eps);
        const exact = dualCurve(b.market, tau).worstDepth;
        if (!(exact[0] > 0)) continue;
        const brute = b.market.controllers.length <= 350 ? bruteK2(b.market, tau) : null;
        const inr = inRangeCurve(b.market, tau, 40);
        const cells = REL.map((rel) => {
          const size = exact[0] * rel;
          const qe = quorumFromCurve(exact, size);
          const qi = quorumFromCurve(Float64Array.from(inr), size);
          // margin: how far q sits from the two curve values that bracket the quorum
          const margin = qe === null || qe === 0 ? null : Math.min(Math.abs(exact[qe - 1] - size), Math.abs(size - exact[qe])) / size;
          return { rel, qExact: qe, qInRange: qi === null && inr.length <= 40 ? ">40" : qi, margin };
        });
        row.eps.push({
          eps,
          dual1: exact[1], dual2: exact[2],
          brute1: brute?.best1 ?? null, brute2: brute?.best2 ?? null, pairs: brute?.pairs ?? null,
          inRange1: inr[1], inRange2: inr[2],
          cells,
        });
      }
      out.push(row);
      console.log(`${r.name} n=${row.n} done`);
    } catch (e) {
      out.push({ pool: r.pool, error: (e as Error).message.slice(0, 120) });
    }
  }
  const outFile = file.replace(".json", "-part2.json");
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log("wrote", outFile);

  // summary
  const e = out.filter((x) => !x.error).flatMap((x) => x.eps);
  const checked = e.filter((x) => x.brute1 !== null);
  const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1e-18, Math.abs(b));
  const maxErr1 = Math.max(0, ...checked.map((x) => rel(x.dual1, x.brute1)));
  const maxErr2 = Math.max(0, ...checked.map((x) => rel(x.dual2, x.brute2)));
  console.log(`\nX7 dual vs brute force on live pools: ${checked.length} (pool, eps) cases, ${checked.reduce((s, x) => s + x.pairs, 0).toLocaleString()} pairs; max rel err k=1 ${maxErr1.toExponential(2)}, k=2 ${maxErr2.toExponential(2)}`);
  const ir1 = e.filter((x) => x.inRange1 > x.dual1 * (1 + 1e-6)).length;
  const ir2 = e.filter((x) => x.inRange2 > x.dual2 * (1 + 1e-6)).length;
  const maxIr2 = Math.max(0, ...e.map((x) => x.inRange2 / x.dual2 - 1).filter(Number.isFinite));
  console.log(`X8 in-range baseline overstates worst depth: k=1 ${ir1}/${e.length}, k=2 ${ir2}/${e.length} (max +${(100 * maxIr2).toFixed(2)}%)`);
  const cells = e.flatMap((x) => x.cells);
  const pos = cells.filter((c: any) => typeof c.qExact === "number" && c.qExact > 0);
  const qDiff = pos.filter((c: any) => c.qInRange !== c.qExact).length;
  console.log(`X8 in-range quorum differs from exact: ${qDiff}/${pos.length}`);
  const fragile = pos.filter((c: any) => c.margin !== null && c.margin < 0.01).length;
  const veryFragile = pos.filter((c: any) => c.margin !== null && c.margin < 1e-4).length;
  console.log(`X9 quorum within 1% of flipping: ${fragile}/${pos.length}; within 1bp (model error scale): ${veryFragile}/${pos.length}`);
}

main();
