/**
 * Commit reference snapshots for the showcase and demo pools (baselines/<pool>/), so the What changed
 * tab has an earlier state to compare with on a fresh deploy, before the server has kept any history
 * (Render's disk is wiped on every deploy and restart).
 *
 *   npx tsx scripts/make-baselines.ts --stamp 2026-12-03-panel [pool …]   from a cached panel study
 *   npx tsx scripts/make-baselines.ts --from-history [pool …]             the oldest snapshot this machine's
 *                                                                          server kept (data/history)
 *   npx tsx scripts/make-baselines.ts --live [pool …]                      a fresh read from Solana (RPC_URL)
 *
 * Without pools, --from-history and --live use DEMO (docs/DEMO-MARKETS.md). A baseline holds chain state
 * and slots only: no CoinGecko data.
 */
import "dotenv/config";
import fs from "node:fs";
import { decodeSnapshot } from "../src/fixture.js";
import { SnapshotHistory } from "../src/history.js";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";

const args = process.argv.slice(2);
const si = args.indexOf("--stamp");
const stamp = si >= 0 ? args[si + 1] : "2026-12-03-panel";
const named = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--stamp");
const SHOWCASE = [
  "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL", // BTC/SOL
  "2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY", // tOpenAI/USDC
  "CcXK5ixHDZ4uxCYqrgKx6VBUR4wACu6fw7KfKUvaZdMY", // BMT/USDC
];
/** the demo pools of docs/DEMO-MARKETS.md */
const DEMO = [
  "4HTy7aTjPm5PTSEws2yWRDPX6gjWM6sC2dV5mv9u8JsH", // OPENAI/USDC (hero)
  "Cgnuirsk5dQ9Ka1Grnru7J8YW1sYncYUjiXvYxT7G4iZ", // TROLL/SOL (backup hero)
  "Diy8bJcVUqwEtXaRXBADEKBYSpH8MJNwmJ9vodMsHyKv", // KLED/SOL (What changed)
  "FhdW3Y6Ea6hXKbkGkt5YSAVtDNd5qJ8USevMaPyEr45S", // wNEAR/USDC (Strengthen)
  "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt", // ANT/USDC
];

const h = new SnapshotHistory();

if (args.includes("--from-history") || args.includes("--live")) {
  const pools = named.length ? named : DEMO;
  const fromHistory = args.includes("--from-history");
  const conn = fromHistory ? null : createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com").conn;
  for (const pool of pools) {
    try {
      let snap;
      if (fromHistory) {
        const oldest = h.list(pool).find((e) => e.source === "history");
        if (!oldest) { console.log(`${pool}: no kept history on this machine, skipped`); continue; }
        snap = h.load(oldest);
      } else {
        snap = await loadPoolSnapshot(conn!, pool);
      }
      h.writeBaseline(snap);
      console.log(`${pool}: baseline ${snap.fetchedAt} (slot ${snap.slots.pair})`);
    } catch (e) {
      console.log(`${pool}: failed (${(e as Error).message})`);
    }
  }
} else {
  const want = new Set(named.length ? named : SHOWCASE);
  try {
    const m = JSON.parse(fs.readFileSync("reports/matched-markets.json", "utf8"));
    if (!named.length) for (const p of (m.pairs ?? []).slice(0, 1)) { want.add(p.fragile.pool ?? p.fragile.address); want.add(p.resilient.pool ?? p.resilient.address); }
  } catch { /* optional */ }
  let n = 0;
  for (const line of fs.readFileSync(`data/study/${stamp}/snapshots.jsonl`, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    if (j.error || !want.has(j.address)) continue;
    h.writeBaseline(decodeSnapshot(j));
    n++;
  }
  console.log(`wrote ${n} baselines from ${stamp} (wanted ${[...want].filter(Boolean).length})`);
}
