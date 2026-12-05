/**
 * Fetch 15-minute pool OHLCV (USD, base token) for every pool in the collector rows, through the
 * project's own CoinGecko client. Used only to measure forward price moves around and after the
 * collector window (the collector's own ohlcv/ files stop on 2026-12-03 00:00).
 *
 *   npx tsx research/quant/fetch-ohlcv.ts [envPath]
 *
 * The API key is loaded by dotenv from envPath (default ./.env) and is never printed.
 * Writes data/src/ohlcv15/<pool>.json (gitignored).
 */
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { CoinGecko } from "../../src/data/coingecko.js";

dotenv.config({ path: process.argv[2] ?? ".env", quiet: true } as any);

const dir = "data/src/collector";
const pools = new Set<string>();
for (const f of fs.readdirSync(dir).filter((f) => /^20\d\d-\d\d-\d\d\.jsonl$/.test(f))) {
  for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.pool) pools.add(r.pool);
  }
}
const out = "data/src/ohlcv15";
fs.mkdirSync(out, { recursive: true });
const cg = new CoinGecko(undefined, undefined, 0);
let ok = 0, fail = 0;
for (const p of pools) {
  try {
    const rows = await cg.poolOhlcv(p, "minute", { aggregate: 15, limit: 1000 });
    fs.writeFileSync(path.join(out, `${p}.json`), JSON.stringify(rows));
    ok++;
  } catch (e: any) {
    fail++;
    console.error(p.slice(0, 6), String(e?.message ?? e).slice(0, 120));
  }
}
console.log(`pools ${pools.size}, written ${ok}, failed ${fail}, at ${new Date().toISOString()}`);
