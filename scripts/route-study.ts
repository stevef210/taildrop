/**
 * Panel study, part 4: quote asset dependency. For every collector-panel pool quoted in a token
 * that is not SOL, USDC or USDT, the exit of a $2,000 sale (5 %) runs through two legs: this
 * pool, then the quote token's own markets to SOL / USDC / USDT (src/route.ts). Compares the
 * pool's Exit Quorum treating the quote token as cash with the route's conservative quorum.
 *
 *   npx tsx scripts/route-study.ts [--stamp 2026-12-03-b] [--usd 2000] [--eps 0.05]
 *
 * Leg 1 uses the cached panel snapshot; leg 2 reads the quote token's venues live (CoinGecko +
 * chain). Writes reports/route-study.{json,md}.
 */
import "dotenv/config";
import fs from "node:fs";
import { createConnection } from "../src/data/rpc.js";
import { CoinGecko } from "../src/data/coingecko.js";
import { loadPoolSnapshot, type PoolSnapshot } from "../src/data/meteora.js";
import { curvesAt } from "../src/token.js";
import { quoteRoute, SETTLEMENT } from "../src/route.js";
import { loadPanel, loadStudy } from "./snapshot-cache.js";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const STAMP = arg("stamp", "2026-12-03-b"), USD = Number(arg("usd", "2000")), EPS = Number(arg("eps", "0.05"));
const qS = (q: number | null | undefined) => (q === undefined ? "—" : q === null ? "> 5" : String(q));
const usdS = (x: number | null) => (x === null || !Number.isFinite(x) ? "—" : `$${Math.abs(x) >= 1000 ? `${(x / 1000).toFixed(1)}K` : x.toFixed(0)}`);

async function main() {
  const t0 = Date.now();
  const panel = loadPanel().filter((p) => !(p.quoteToken in SETTLEMENT));
  const { cached } = await loadStudy(STAMP, panel, { offline: true, quiet: true });
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const cg = new CoinGecko(undefined, undefined, 30_000);
  const snaps = new Map<string, Promise<PoolSnapshot>>();
  const loadSnapshot = (pool: string) => snaps.get(pool) ?? snaps.set(pool, loadPoolSnapshot(conn, pool)).get(pool)!;
  const prices = new Map((await cg.poolsMulti(panel.map((p) => p.address))).map((p) => [p.address, p]));

  const rows: any[] = [];
  for (const p of panel) {
    const c = cached.get(p.address), g = prices.get(p.address);
    if (!c || !g?.baseTokenPriceUsd) { rows.push({ address: p.address, name: p.name, error: "no cached snapshot or price" }); continue; }
    const side = p.baseToken === c.snap.tokenY.mint ? "sellY" : "sellX";
    try {
      const r = await quoteRoute({ cg, conn, loadSnapshot, curves: async (a) => curvesAt(a) }, {
        pool: p.address, snap: c.snap, side, eps: EPS, size: USD / g.baseTokenPriceUsd, soldUsd: g.baseTokenPriceUsd, quoteUsd: g.quoteTokenPriceUsd, nowSec: c.at / 1000,
      });
      if (r.settled) { rows.push({ address: p.address, name: p.name, settled: true }); continue; }
      const u = (x: number) => x * g.baseTokenPriceUsd!;
      rows.push({
        address: p.address, name: p.name, quote: p.name.split(" / ")[1],
        directQ: r.direct.quorum, routeQ: r.scenarios.allVenues.quorum, routeQdlmm: r.scenarios.dlmm.quorum,
        direct: r.direct.worstDepth.map(u), route: r.scenarios.allVenues.depth.map(u), routeDlmm: r.scenarios.dlmm.depth.map(u),
        bindingAt: r.scenarios.allVenues.steps.map((s) => s.binding), bestEps1: r.scenarios.allVenues.steps.map((s) => s.eps1),
        shared: r.shared.length, venues: r.venues.length, modeled: r.venues.filter((v) => v.model !== "excluded").length,
        leg2Reserve: r.leg2?.reserveUsd ?? null, leg2DepthUsd: r.leg2 ? r.leg2.allVenues[0] * (r.ref2 ?? 0) : 0,
      });
      console.log(`  ${p.name}: Q ${qS(r.direct.quorum)} → route ${qS(r.scenarios.allVenues.quorum)} (DLMM only ${qS(r.scenarios.dlmm.quorum)}), ${r.venues.length} leg-2 venues`);
    } catch (e) {
      rows.push({ address: p.address, name: p.name, error: (e as Error).message.slice(0, 160) });
      console.log(`  ${p.name}: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  const ok = rows.filter((r) => !r.error && !r.settled);
  const rank = (q: number | null) => (q === null ? 6 : q);
  const lower = ok.filter((r) => rank(r.routeQ) < rank(r.directQ));
  const lowerDlmm = ok.filter((r) => rank(r.routeQdlmm) < rank(r.directQ));
  const depthCut = ok.filter((r) => r.route[0] < r.direct[0] * 0.9);
  const leg2Binds = ok.filter((r) => r.bindingAt.slice(0, 2).includes("leg2"));
  const sharedAny = ok.filter((r) => r.shared > 0);
  fs.writeFileSync("reports/route-study.json", JSON.stringify({ stamp: STAMP, usd: USD, eps: EPS, rows }, null, 1));

  const L: string[] = [];
  L.push(`# Route study: pools quoted in a token that is not cash`, "");
  L.push(`**Exploratory.** Leg 2 is modelled partly from approximations (other AMMs as constant-product curves from CoinGecko balances; concentrated-liquidity venues left out) and redemption or unwrapping of the quote token is not modelled, so a route quorum here is an indicative conservative bound, not a finding about any pool.`, "");
  L.push(`${panel.length} of the collector panel's pools are quoted in something other than SOL, USDC or USDT. A seller there receives the quote token and still has to sell it. For a $${USD.toLocaleString()} sale of the base token within ${EPS * 100}%, the route runs through this pool, then the quote token's own markets to SOL / USDC / USDT; the seller splits the tolerance between the legs, and k withdrawals can hit either leg (LPs in both legs hit both). The route's quorum is a conservative bound (\`src/route.ts\`). Leg 1 from snapshot set \`${STAMP}\`, leg 2 read live.`, "");
  L.push(`- Analyzed: ${ok.length} (${rows.filter((r) => r.error).length} failed, ${rows.filter((r) => r.settled).length} settled).`);
  L.push(`- Route quorum lower than the pool's own: **${lower.length}** of ${ok.length} with every modeled venue for leg 2, ${lowerDlmm.length} with Meteora DLMM only.`);
  L.push(`- Depth with no withdrawals cut by more than 10% by the second leg: ${depthCut.length}. The second leg binds within the worst single exit in ${leg2Binds.length}.`);
  L.push(`- LPs present in both legs: ${sharedAny.length} pools.`, "");
  L.push(`| Pool | Q as cash | Q route (all venues) | Q route (DLMM only) | Depth as cash → route | After worst exit: as cash → route | Binds at k=1 | Leg-2 venues modeled |`, `|---|---:|---:|---:|---|---|---|---:|`);
  for (const r of ok.sort((a, b) => rank(a.routeQ) - rank(a.directQ) - (rank(b.routeQ) - rank(b.directQ))))
    L.push(`| ${r.name} \`${r.address.slice(0, 4)}\` | ${qS(r.directQ)} | ${qS(r.routeQ)} | ${qS(r.routeQdlmm)} | ${usdS(r.direct[0])} → ${usdS(r.route[0])} | ${usdS(r.direct[1])} → ${usdS(r.route[1])} | ${r.bindingAt[1]} | ${r.modeled}/${r.venues} |`);
  for (const r of rows.filter((x) => x.error)) L.push(`| ${r.name} \`${r.address.slice(0, 4)}\` | ${r.error} | | | | | | |`);
  L.push("", `"Q as cash" treats the quote token as already settled, as every pool-level number does. Quorums above 5 are shown as "> 5". Constant-product approximations of other AMMs whose balance ratio is off CoinGecko's price (concentrated-liquidity venues) are left out. Redemption is not modeled: liquid-staking tokens (JitoSOL, INF, JupSOL), lending receipts (jlUSDC), wrapped or tokenized assets and stablecoins can often be redeemed or unwrapped outside any AMM, so for them the route bound can understate the real exit (the largest drops here, JupSOL / INF and USDe / USDG, are such cases). Generated by \`scripts/route-study.ts\` in ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
  fs.writeFileSync("reports/route-study.md", L.join("\n") + "\n");
  console.log(L.slice(0, 8).join("\n"));
}

main().catch((e) => { console.error(e); process.exit(1); });
