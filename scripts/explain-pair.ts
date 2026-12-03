/**
 * Why do two pools with the same reserve and depth have different Exit Quorums?
 * For each pool: each controller's share of all liquidity on the sale side vs its share
 * of the capacity inside the sale's price band (net price ≥ τ), and the worst coalition.
 *
 *   npx tsx scripts/explain-pair.ts <poolA> <poolB> [--size 2000] [--eps 0.05]
 */
import "dotenv/config";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot } from "../src/data/meteora.js";
import { CoinGecko } from "../src/data/coingecko.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { buildMarket } from "../src/model/build.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SIZE = Number(arg("size", "2000")), EPS = Number(arg("eps", "0.05"));

async function main() {
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const cg = new CoinGecko();
  const pools = process.argv.slice(2).filter((a) => !a.startsWith("--") && a.length > 30);
  const meta = new Map((await cg.poolsMulti(pools)).map((p) => [p.address, p]));
  for (const pool of pools) {
    const snap = await loadPoolSnapshot(conn, pool);
    const m = meta.get(pool)!;
    const sell = m.baseToken;
    const side = snap.tokenX.mint === sell ? "sellX" : "sellY";
    const usdPerSold = m.baseTokenPriceUsd!;
    const a = analyzeSnapshot(snap, { side, eps: EPS, size: SIZE / usdPerSold });
    const b = buildMarket(snap, { side, partition: "address", unknown: "fixed" });
    const tau = b.spotPrice * (1 - EPS);
    const total = new Map<string, number>(), band = new Map<string, number>();
    let all = 0, inBand = 0;
    for (const c of b.market.controllers) c.alloc.bins.forEach((j, t) => {
      const cap = c.alloc.caps[t];
      total.set(c.id, (total.get(c.id) ?? 0) + cap); all += cap;
      if (b.market.prices[j] >= tau) { band.set(c.id, (band.get(c.id) ?? 0) + cap); inBand += cap; }
    });
    const top = [...band.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
    const byTotal = [...total.entries()].sort((x, y) => y[1] - x[1]);
    console.log(`\n${m.name} ${pool}`);
    console.log(`  Exit Quorum for $${SIZE} within ${EPS * 100}%: ${a.quorum ?? "∞"} · controllers ${b.market.controllers.length} · depth now ${(a.baselineDepth * usdPerSold).toFixed(0)} USD`);
    console.log(`  sale-side liquidity inside the price band (net ≥ τ): ${(inBand / all * 100).toFixed(1)}% of all`);
    for (const [id, v] of top) {
      const rankAll = byTotal.findIndex(([x]) => x === id) + 1;
      console.log(`  ${id.slice(0, 8)}…  ${(v / inBand * 100).toFixed(1)}% of the in-band capacity · ${((total.get(id) ?? 0) / all * 100).toFixed(1)}% of all (rank ${rankAll} by size)`);
    }
    const worst = a.coalitions?.[0];
    if (worst) console.log(`  worst coalitions: ${JSON.stringify(a.coalitions.slice(0, 2).map((c: any) => ({ k: c.k, members: (c.members ?? c.controllers ?? []).map((x: any) => (x.id ?? x).slice?.(0, 8) ?? x) })))}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
