/**
 * Commit reference snapshots for the showcase pools (baselines/<pool>/), taken from a cached panel
 * study, so the change view works on a fresh deploy before the server has kept any history.
 *
 *   npx tsx scripts/make-baselines.ts --stamp 2026-12-03-panel [pool …]
 */
import fs from "node:fs";
import { decodeSnapshot } from "../src/fixture.js";
import { SnapshotHistory } from "../src/history.js";

const args = process.argv.slice(2);
const si = args.indexOf("--stamp");
const stamp = si >= 0 ? args[si + 1] : "2026-12-03-panel";
const named = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--stamp");
const SHOWCASE = [
  "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL", // BTC/SOL
  "2ZWxT3niYjyudmDMDVar9ajNE42RkwYdzZBh6TiMuKQY", // tOpenAI/USDC
  "CcXK5ixHDZ4uxCYqrgKx6VBUR4wACu6fw7KfKUvaZdMY", // BMT/USDC
];
const want = new Set(named.length ? named : SHOWCASE);
try {
  const m = JSON.parse(fs.readFileSync("reports/matched-markets.json", "utf8"));
  if (!named.length) for (const p of (m.pairs ?? []).slice(0, 1)) { want.add(p.fragile.pool ?? p.fragile.address); want.add(p.resilient.pool ?? p.resilient.address); }
} catch { /* optional */ }

const h = new SnapshotHistory();
let n = 0;
for (const line of fs.readFileSync(`data/study/${stamp}/snapshots.jsonl`, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const j = JSON.parse(line);
  if (j.error || !want.has(j.address)) continue;
  h.writeBaseline(decodeSnapshot(j));
  n++;
}
console.log(`wrote ${n} baselines from ${stamp} (wanted ${[...want].filter(Boolean).length})`);
