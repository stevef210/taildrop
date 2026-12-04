/**
 * The full Nexus owner index from a cached panel read, without the reinforcement study: every owner address with
 * M ≥ 1 % in some pool, with every such pool (reports/nexus.json keeps only the summary and the top 25 shared owners).
 *
 *   npx tsx scripts/nexus-index.ts [--stamp 2026-12-03-panel] [--data <dir holding study/>] [--out reports/nexus-owners.json]
 *
 * Reads <data>/study/<stamp>/{snapshots.jsonl, coingecko.json} and nothing else; never fetches and never writes
 * under <data> (unlike scripts/snapshot-cache.ts loadStudy), so it can read a cache kept in another checkout.
 * The pools are those of the cache with a snapshot and a CoinGecko price, as in scripts/reinforcement-study.ts, and
 * the maths is the same function (scripts/lib/nexus.ts), so the summary and the top 25 match reports/nexus.json for
 * the same stamp; the script checks that when reports/nexus.json is for that stamp.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { PoolSummary } from "../src/data/coingecko.js";
import type { PoolSnapshot } from "../src/data/meteora.js";
import { decodeSnapshot } from "../src/fixture.js";
import { buildMarket } from "../src/model/build.js";
import { nexusOwners, nexusSummary, poolNexus, writeNexusIndex, type NexusPool } from "./lib/nexus.js";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const STAMP = arg("stamp", "2026-12-03-panel");
const DATA = path.resolve(arg("data", "data"));
const OUT = arg("out", "reports/nexus-owners.json");
const EPS = 0.05;

async function main() {
  const t0 = Date.now();
  const dir = path.join(DATA, "study", STAMP);
  const prices: PoolSummary[] = JSON.parse(fs.readFileSync(path.join(dir, "coingecko.json"), "utf8"));
  const wanted = new Map(prices.map((p) => [p.address, p]));
  const snaps = new Map<string, { at: number; snap: PoolSnapshot }>();
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, "snapshots.jsonl"), "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const j = JSON.parse(line);
    if (j.error || !wanted.has(j.address)) continue;
    snaps.set(j.address, { at: j.at, snap: decodeSnapshot(j) });
  }
  const results: NexusPool[] = [];
  let skipped = 0;
  for (const g of prices) {
    const c = snaps.get(g.address);
    if (!c) { skipped++; continue; }
    const side = g.baseToken === c.snap.tokenY.mint ? "sellY" : "sellX";
    const b = buildMarket(c.snap, { side, partition: "address", unknown: "fixed", nowSec: c.at / 1000 });
    if (!b.market.prices.length) { skipped++; continue; }
    const quoteUsd = (b.quoteToken.mint === g.quoteToken ? g.quoteTokenPriceUsd : g.baseTokenPriceUsd) ?? 0;
    if (!(quoteUsd > 0)) { skipped++; continue; }
    results.push({ address: g.address, name: g.name, at: c.at, nexus: poolNexus(b, EPS, b.spotPrice * quoteUsd, quoteUsd) });
  }
  const owners = nexusOwners(results);
  const sum = nexusSummary(results, owners);
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  writeNexusIndex(OUT, { generatedAt: new Date().toISOString(), stamp: STAMP, eps: EPS }, results, owners);
  console.log(`${OUT}: ${sum.pools} pools (skipped ${skipped}), ${sum.owners} owners, ${sum.sharedOwners} in 2+ pools, ${sum.sharedOwnersAbove25In2Plus} ≥ 25 % in 2+ pools, ${sum.poolsWithAShared25PctOwner} pools with such an owner; ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  // the committed summary, when it is for the same stamp, must be reproduced exactly
  if (fs.existsSync("reports/nexus.json")) {
    const ref = JSON.parse(fs.readFileSync("reports/nexus.json", "utf8"));
    if (ref.stamp === STAMP) {
      const diffs = (["pools", "owners", "sharedOwners", "sharedOwnersAbove25In2Plus", "poolsWithAShared25PctOwner"] as const).filter((k) => ref[k] !== sum[k]).map((k) => `${k} ${ref[k]} vs ${sum[k]}`);
      const shared = owners.filter((o) => o.poolsTouched >= 2).slice(0, ref.top.length);
      const key = (o: { owner: string; pools: Array<{ address: string; share: number }> }) => `${o.owner}:${o.pools.map((p) => `${p.address}=${p.share}`).join(",")}`;
      const topSame = ref.top.every((o: { owner: string; pools: Array<{ address: string; share: number }> }, i: number) => shared[i] && key(o) === key(shared[i]));
      console.log(`reports/nexus.json (${STAMP}): summary ${diffs.length ? `DIFFERS: ${diffs.join("; ")}` : "matches"}; top ${ref.top.length} ${topSame ? "match" : "DIFFER"}`);
      if (diffs.length || !topSame) process.exitCode = 1;
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
