/**
 * Probe every CoinGecko endpoint Exit Quorum could use with the configured key:
 * HTTP status + top-level attribute keys (never prints the key). Writes reports/coingecko-probe.json.
 *   npx tsx scripts/cg-probe.ts [pool] [tokenMint]
 */
import "dotenv/config";
import fs from "node:fs";
import { CoinGecko } from "../src/data/coingecko.js";

const POOL = process.argv[2] ?? "FJs4LN9SpSUW5gdePMbBitncsLfh7ZvE7r4XaVUQ7LXt"; // ANT/USDC (Meteora DLMM)
const TOKEN = process.argv[3] ?? "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const N = "/networks/solana";
const now = Math.floor(Date.now() / 1000);

const onchain: [string, string, Record<string, any>?][] = [
  ["simple token price", `/simple${N}/token_price/${TOKEN}`, { include_market_cap: true, include_24hr_vol: true, include_24hr_price_change: true, include_total_reserve_in_usd: true }],
  ["networks", `/networks`],
  ["dexes", `${N}/dexes`],
  ["search pools", `/search/pools`, { query: TOKEN, network: "solana" }],
  ["pool", `${N}/pools/${POOL}`, { include: "base_token,quote_token,dex", include_volume_breakdown: true, include_composition: true }],
  ["pools multi", `${N}/pools/multi/${POOL}`, { include_composition: true }],
  ["pool info", `${N}/pools/${POOL}/info`],
  ["top pools network", `${N}/pools`],
  ["top pools dex", `${N}/dexes/meteora/pools`],
  ["token pools", `${N}/tokens/${TOKEN}/pools`],
  ["megafilter", `/pools/megafilter`, { networks: "solana", dexes: "meteora" }],
  ["new pools", `${N}/new_pools`],
  ["trending pools", `${N}/trending_pools`],
  ["trending search pools", `/pools/trending_search`],
  ["token", `${N}/tokens/${TOKEN}`],
  ["tokens multi", `${N}/tokens/multi/${TOKEN}`, { include: "top_pools" }],
  ["token info", `${N}/tokens/${TOKEN}/info`],
  ["recently updated info", `/tokens/info_recently_updated`],
  ["pool ohlcv hour", `${N}/pools/${POOL}/ohlcv/hour`, { limit: 5 }],
  ["token ohlcv hour", `${N}/tokens/${TOKEN}/ohlcv/hour`, { limit: 5 }],
  ["pool trades", `${N}/pools/${POOL}/trades`],
  ["pool trades range", `${N}/pools/${POOL}/trades/range`, { from_timestamp: now - 3600, to_timestamp: now }],
  ["pool liquidity events", `${N}/pools/${POOL}/liquidity_events`],
  ["token trades", `${N}/tokens/${TOKEN}/trades`],
  ["top traders", `${N}/tokens/${TOKEN}/top_traders`],
  ["top holders", `${N}/tokens/${TOKEN}/top_holders`],
  ["holders chart", `${N}/tokens/${TOKEN}/holders_chart`],
  ["categories", `/categories`],
];

function shape(d: any) {
  const data = d?.data;
  const first = Array.isArray(data) ? data[0] : data;
  return {
    items: Array.isArray(data) ? data.length : data ? 1 : 0,
    keys: first?.attributes ? Object.keys(first.attributes) : first ? Object.keys(first) : Object.keys(d ?? {}),
    sample: first?.attributes ? Object.fromEntries(Object.entries(first.attributes).slice(0, 40).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v)?.slice(0, 160) : v])) : undefined,
  };
}

async function main() {
  const cg = new CoinGecko(undefined, undefined, 0);
  const tier = await cg.getTier();
  const out: any = { at: new Date().toISOString(), tier, pool: POOL, token: TOKEN, onchain: {}, core: {} };
  for (const [name, path, params] of onchain) {
    try { out.onchain[name] = { path, ok: true, ...shape(await cg.get(path, params)) }; }
    catch (e) { out.onchain[name] = { path, ok: false, error: (e as Error).message.slice(0, 160) }; }
    console.log(`${out.onchain[name].ok ? "OK  " : "FAIL"} ${name}`);
  }
  // core API (not under /onchain)
  const core: [string, string, Record<string, any>?][] = [
    ["coin by contract", `/coins/solana/contract/${TOKEN}`],
  ];
  for (const [name, path, params] of core) {
    try { const d = await cg.getCore(path, params); out.core[name] = { path, ok: true, keys: Object.keys(d), id: d.id, tickers: d.tickers?.length }; }
    catch (e) { out.core[name] = { path, ok: false, error: (e as Error).message.slice(0, 160) }; }
    console.log(`${out.core[name].ok ? "OK  " : "FAIL"} ${name}`);
  }
  const id = out.core["coin by contract"]?.id;
  if (id) {
    try { const d = await cg.getCore(`/coins/${id}/tickers`, { depth: true, order: "volume_desc" }); out.core["coin tickers"] = { ok: true, n: d.tickers?.length, sample: d.tickers?.slice(0, 5).map((t: any) => ({ market: t.market?.identifier, target: t.target, spread: t.bid_ask_spread_percentage, up: t.cost_to_move_up_usd, down: t.cost_to_move_down_usd, vol: t.converted_volume?.usd })) }; }
    catch (e) { out.core["coin tickers"] = { ok: false, error: (e as Error).message.slice(0, 160) }; }
    console.log(`${out.core["coin tickers"].ok ? "OK  " : "FAIL"} coin tickers`);
  }
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/coingecko-probe.json", JSON.stringify(out, null, 2));
  console.log(`tier ${tier}; calls ${cg.calls}; wrote reports/coingecko-probe.json`);
}
main();
