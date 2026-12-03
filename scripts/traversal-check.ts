/**
 * Review item B: is the engine's best-price-first fill the same as the sequential fill the
 * DLMM program executes? It is when net price never rises along the swap's traversal
 * order. Checks that on live panel pools, both sale directions.
 *
 *   npx tsx scripts/traversal-check.ts [--n 60]
 */
import "dotenv/config";
import fs from "node:fs";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { buildMarket } from "../src/model/build.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg("n", "60"));

async function main() {
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const panel = JSON.parse(fs.readFileSync("data/collector/panel.json", "utf8")).pools as Array<{ address: string; name: string }>;
  let pools = 0, sides = 0, bins = 0, violating = 0, failed = 0;
  const bad: string[] = [];
  for (const p of panel) {
    if (pools >= N) break;
    try {
      const snap = await loadPoolSnapshot(conn, p.address);
      pools++;
      for (const side of ["sellX", "sellY"] as const) {
        const b = buildMarket(snap, { side, partition: "address", unknown: "fixed" });
        sides++; bins += b.bins.length;
        if (b.coverage.traversalViolations > 0) { violating++; bad.push(`${p.name} ${p.address} ${side}: ${b.coverage.traversalViolations}`); }
      }
    } catch (e) {
      const msg = (e as Error).message;
      if (/discriminator/i.test(msg)) continue; // not a DLMM pool (CoinGecko's meteora id also covers DAMM)
      failed++;
    }
  }
  const out = { at: new Date().toISOString(), pools, sides, bins, sidesWithViolations: violating, failed, bad };
  fs.writeFileSync("reports/traversal-check.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
