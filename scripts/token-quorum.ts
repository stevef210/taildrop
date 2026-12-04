/**
 * T3: does the single-pool Exit Quorum misstate a token's exit resilience once every
 * venue is counted? For distinct tokens in the collector panel that trade on more than
 * one venue, compare the panel pool's Q with the token-level Q (DLMM pools merged with
 * controllers shared across pools; plus other AMMs as fixed or as one controller each).
 *
 *   npx tsx scripts/token-quorum.ts [--n 25] [--eps 0.05] [--sizes 2000,10000]
 * Writes reports/token-quorum.json and reports/token-quorum.md.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { CoinGecko } from "../src/data/coingecko.js";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot, type PoolSnapshot } from "../src/data/meteora.js";
import { tokenQuorum } from "../src/token.js";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg("n", "25"));
const EPS = Number(arg("eps", "0.05"));
const SIZES = arg("sizes", "2000,10000").split(",").map(Number);
const QUOTES = new Set(["So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const rank = (q: number | null | undefined) => (q === undefined ? NaN : q === null ? Infinity : q);
const fmtQ = (q: number | null | undefined) => (q === undefined ? "–" : q === null ? "∞" : String(q));
const usd = (v: number | null | undefined) => (v == null ? "–" : `$${Math.round(v).toLocaleString("en-US")}`);

async function main() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("COINGECKO_API_KEY missing");
  const cg = new CoinGecko(key);
  const { conn } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const panel = JSON.parse(fs.readFileSync("data/collector/panel.json", "utf8")).pools as any[];
  const seen = new Set<string>();
  const picks: Array<{ mint: string; pool: string; name: string }> = [];
  for (const p of panel) {
    const mint = QUOTES.has(p.baseToken) ? p.quoteToken : p.baseToken;
    if (QUOTES.has(mint) || seen.has(mint)) continue;
    seen.add(mint);
    picks.push({ mint, pool: p.address, name: p.name });
  }

  const cache = new Map<string, Promise<PoolSnapshot>>();
  const load = (pool: string) => cache.get(pool) ?? (cache.set(pool, loadPoolSnapshot(conn, pool)), cache.get(pool)!);
  const rows: any[] = [];
  for (const t of picks) {
    if (rows.length >= N) break;
    const t0 = Date.now();
    try {
      const perSize: any[] = [];
      let first: any = null;
      for (const sizeUsd of SIZES) {
        const r = await tokenQuorum(cg, conn, load, t.mint, { eps: EPS, sizeUsd, maxDlmm: 6, include: [t.pool] });
        first ??= r;
        const own = r.perPool.find((p: any) => p.pool === t.pool);
        perSize.push({
          sizeUsd,
          panelPool: own ? { quorum: own.quorum, depthUsd: own.depthUsd } : null,
          dlmm: r.token.dlmm, fixed: r.token.allVenuesFixed, withdrawable: r.token.allVenuesWithdrawable,
        });
      }
      const modeled = first.venues.filter((v: any) => v.model !== "excluded").length;
      if (modeled < 2) { console.log(`${t.name}: single modeled venue, skipped`); continue; }
      rows.push({
        mint: t.mint, panelPool: t.pool, name: t.name, refUsd: first.refUsd,
        venues: first.venues.length, modeledVenues: modeled, dlmmPools: first.perPool.length,
        sharedControllers: first.sharedControllers, coverage: first.coverage.reserveShare,
        dexes: [...new Set(first.venues.map((v: any) => v.dex))],
        perSize,
      });
      const s = perSize[0];
      console.log(`${t.name.padEnd(22)} venues ${first.venues.length} (dlmm ${first.perPool.length}, shared ctl ${first.sharedControllers}) Q@$${SIZES[0]}: pool ${fmtQ(s.panelPool?.quorum)} dlmm ${fmtQ(s.dlmm?.quorum)} fixed ${fmtQ(s.fixed?.quorum)} wd ${fmtQ(s.withdrawable?.quorum)}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    } catch (e) {
      console.log(`${t.name}: failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  const summary = SIZES.map((sizeUsd, i) => {
    const xs = rows.map((r) => r.perSize[i]).filter((s) => s.panelPool);
    const cmp = (f: (s: any) => any) => {
      let higher = 0, equal = 0, lower = 0;
      for (const s of xs) {
        const a = rank(s.panelPool.quorum), b = rank(f(s)?.quorum);
        if (Number.isNaN(b)) continue;
        if (b > a) higher++; else if (b === a) equal++; else lower++;
      }
      return { higher, equal, lower };
    };
    const depthRatio = xs.map((s) => (s.fixed?.depthUsd ?? 0) / Math.max(1e-9, s.panelPool.depthUsd)).sort((a, b) => a - b);
    return {
      sizeUsd, tokens: xs.length,
      tokenVsPool: { dlmmMerged: cmp((s) => s.dlmm), allVenuesFixed: cmp((s) => s.fixed), allVenuesWithdrawable: cmp((s) => s.withdrawable) },
      medianDepthRatioAllVenuesVsPool: depthRatio.length ? depthRatio[Math.floor(depthRatio.length / 2)] : null,
    };
  });
  const out = { generatedAt: new Date().toISOString(), eps: EPS, sizes: SIZES, summary, rows };
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/token-quorum.json", JSON.stringify(out, null, 2));

  const md: string[] = [
    "# T3 — token-level vs pool-level Exit Quorum", "",
    "**Exploratory.** Only the DLMM venues are exact; every other venue is a constant-product approximation from CoinGecko balances, at most 20 venues per token are read (so part of each token's reserve is not modelled; see \"Reserve modeled\"), and redemption or unwrapping is not modelled. The comparison is indicative, not a measured token-level exit.", "",
    `Generated ${out.generatedAt}. ε = ${EPS * 100}% (all-in, vs CoinGecko USD price). ${rows.length} panel tokens with ≥ 2 modeled venues.`, "",
    "Token Q merges every venue the seller can route to. DLMM pools are exact from chain state, and an address providing liquidity in several pools counts once. Other AMMs are constant-product approximations from CoinGecko balances: either liquidity that cannot leave (*fixed*), or each venue as one controller that can withdraw (*withdrawable*). Launchpad bonding curves are excluded.", "",
    "| Sale | Tokens | DLMM merged: higher / same / lower than pool Q | All venues, fixed | All venues, withdrawable | Median depth, all venues ÷ pool |",
    "|---|---|---|---|---|---|",
    ...summary.map((s) => `| ${usd(s.sizeUsd)} | ${s.tokens} | ${Object.values(s.tokenVsPool.dlmmMerged).join(" / ")} | ${Object.values(s.tokenVsPool.allVenuesFixed).join(" / ")} | ${Object.values(s.tokenVsPool.allVenuesWithdrawable).join(" / ")} | ${s.medianDepthRatioAllVenuesVsPool?.toFixed(2) ?? "–"}× |`),
    "", "## Per token", "",
    `| Token (panel pool) | Venues (DLMM) | Shared LPs | Reserve modeled | Pool depth | Pool Q@${usd(SIZES[0])} | DLMM merged | All, fixed | All, withdrawable |`,
    "|---|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => {
      const s = r.perSize[0];
      const cov = (r.coverage.dlmmExact + r.coverage.cpmmApprox) * 100;
      return `| ${r.name} | ${r.venues} (${r.dlmmPools}) | ${r.sharedControllers} | ${cov.toFixed(0)}% | ${usd(s.panelPool?.depthUsd)} | ${fmtQ(s.panelPool?.quorum)} | ${fmtQ(s.dlmm?.quorum)} | ${fmtQ(s.fixed?.quorum)} | ${fmtQ(s.withdrawable?.quorum)} |`;
    }),
    "", "Q = ∞: no coalition can push depth below the sale. Q = 0: depth is below the sale already.", "",
  ];
  fs.writeFileSync("reports/token-quorum.md", md.join("\n"));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
