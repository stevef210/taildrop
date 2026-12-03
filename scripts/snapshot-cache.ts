/**
 * Panel snapshot cache shared by the study scripts: one full snapshot per collector-panel DLMM pool
 * plus one batched CoinGecko price read, stored under data/study/<stamp>/ so later runs are offline
 * and reproducible.
 *
 *   npx tsx scripts/snapshot-cache.ts [--stamp <dir name>] [--limit N]     (fetch only)
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot, poolPrograms, DLMM_PROGRAM_ID, type PoolSnapshot } from "../src/data/meteora.js";
import { CoinGecko, type PoolSummary } from "../src/data/coingecko.js";
import { encodeSnapshot, decodeSnapshot } from "../src/fixture.js";

export type Panel = { pools: PoolSummary[] };
export const defaultStamp = () => new Date().toISOString().slice(0, 13).replace(/[:T]/g, "-");

export function loadPanel(limit = Infinity): PoolSummary[] {
  return (JSON.parse(fs.readFileSync("data/collector/panel.json", "utf8")) as Panel).pools.slice(0, limit);
}

/** Read what is cached for `stamp`; fetch anything missing (snapshots from Solana, prices from CoinGecko) unless `offline`. */
export async function loadStudy(stamp: string, panel: PoolSummary[], opts: { offline?: boolean; quiet?: boolean } = {}) {
  const dir = path.resolve("data/study", stamp);
  const snaps = path.join(dir, "snapshots.jsonl"), pricesFile = path.join(dir, "coingecko.json");
  fs.mkdirSync(dir, { recursive: true });
  const cached = new Map<string, { at: number; snap: PoolSnapshot }>();
  if (fs.existsSync(snaps)) {
    for (const line of fs.readFileSync(snaps, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const j = JSON.parse(line);
      if (j.error) continue;
      cached.set(j.address, { at: j.at, snap: decodeSnapshot(j) });
    }
  }
  let prices: PoolSummary[] = [];
  if (fs.existsSync(pricesFile)) prices = JSON.parse(fs.readFileSync(pricesFile, "utf8"));
  else if (!opts.offline) {
    const cg = new CoinGecko(undefined, undefined, 30_000);
    prices = await cg.poolsMulti(panel.map((p) => p.address));
    fs.writeFileSync(pricesFile, JSON.stringify(prices));
  }
  const missing = panel.filter((p) => !cached.has(p.address));
  if (missing.length && !opts.offline) {
    const rpcUrl = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";
    const { conn } = createConnection(rpcUrl);
    const owners = await poolPrograms(conn, missing.map((p) => p.address));
    let i = 0;
    for (const p of missing) {
      i++;
      if (owners.get(p.address) !== DLMM_PROGRAM_ID) continue;
      const at = Date.now();
      try {
        const snap = await loadPoolSnapshot(conn, p.address);
        const enc = encodeSnapshot(snap);
        fs.appendFileSync(snaps, JSON.stringify({ address: p.address, at, ...enc }) + "\n");
        cached.set(p.address, { at, snap: decodeSnapshot(JSON.parse(JSON.stringify(enc))) });
        if (!opts.quiet) process.stdout.write(`\r  snapshots ${i}/${missing.length}   `);
      } catch (e) {
        fs.appendFileSync(snaps, JSON.stringify({ address: p.address, at, error: (e as Error).message.slice(0, 200) }) + "\n");
      }
    }
    if (!opts.quiet) process.stdout.write("\n");
  }
  return { dir, cached, prices: new Map(prices.map((p) => [p.address, p])) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
  const stamp = arg("stamp", defaultStamp());
  const t0 = Date.now();
  loadStudy(stamp, loadPanel(Number(arg("limit", "100000")))).then((r) => {
    console.log(`stamp ${stamp}: ${r.cached.size} snapshots, ${r.prices.size} CoinGecko prices, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }).catch((e) => { console.error(e); process.exit(1); });
}
