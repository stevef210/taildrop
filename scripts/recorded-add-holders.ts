/**
 * Adds the "Who holds the exit" block (`holders`) to the committed recorded example's pool.json,
 * computed from the certificate's own snapshot with the recorded scenario. Nothing else in pool.json
 * changes, and the script refuses to write unless the recomputed curve and Exit Quorum match the
 * recorded ones (same chain read, same model).
 *
 *   npx tsx scripts/recorded-add-holders.ts
 */
import fs from "node:fs";
import path from "node:path";
import { decodeSnapshot } from "../src/fixture.js";
import { analyzeSnapshot } from "../src/analysis.js";

const dir = path.resolve("examples/btc-sol");
const poolFile = path.join(dir, "pool.json");
const pool = JSON.parse(fs.readFileSync(poolFile, "utf8"));
const cert = JSON.parse(fs.readFileSync(path.join(dir, "certificate.json"), "utf8"));
const snap = decodeSnapshot(cert.snapshot);
const p = pool.params;
const a = analyzeSnapshot(snap, { side: pool.side, eps: p.eps, size: p.size ?? undefined, refPrice: p.refPrice, epsBasis: p.epsBasis, nowSec: p.nowSec });

const rel = (x: number, y: number) => Math.abs(x - y) / Math.max(Math.abs(y), 1e-300);
const curveOk = a.worstDepth.length === pool.worstDepth.length && a.worstDepth.every((v: number, k: number) => rel(v, pool.worstDepth[k]) <= 1e-12);
if (!curveOk || a.quorum !== pool.quorum) {
  console.error(`Recomputed analysis differs from the recorded one (Q ${a.quorum} vs ${pool.quorum}); pool.json left as is.`);
  process.exit(1);
}
pool.holders = a.holders;
fs.writeFileSync(poolFile, JSON.stringify(pool));
console.log(`pool.json: holders added (k ≤ ${a.holders.kMax}, ${a.holders.owners.length} wallets listed)`);
