/**
 * CoinGecko market context for one pool: everything CoinGecko knows about the
 * token and its other exits, set against the pool's executable state.
 *
 *  - risk:        GeckoTerminal token info (GT score, holders, mint/freeze authority, honeypot)
 *  - pressure:    top holders (CoinGecko) vs executable depth — how many single holders could
 *                 not exit through this pool within ε even with every LP present
 *  - composition: CoinGecko's pool balances vs the balances read from chain (independent check)
 *  - flow:        recent trades (CoinGecko) — realized sell sizes vs depth
 *  - volatility:  hourly OHLCV (CoinGecko) — 24h realized volatility, 7d drawdown
 *  - holdersTrend: holder-count history (CoinGecko)
 *  - otherExits:  CoinGecko tickers with ±2 % depth on every CEX / DEX listing the coin
 *
 * Every section is best-effort: a failing endpoint yields { error } for that section only.
 */
import type { CoinGecko, PoolSummary, TopHolder } from "./data/coingecko.js";
import type { PoolSnapshot } from "./data/meteora.js";
import type { BuiltMarket } from "./model/build.js";

export interface ContextInput {
  pool: string;
  snap: PoolSnapshot;
  built: BuiltMarket;
  cgPool: PoolSummary | null;
  soldUsd: number | null;
  /** executable depth with every controller present, sold-token units, at ε = 5 % (average discount) */
  depth5: number;
  /** worst-case depth after the single most damaging exit, same units */
  worst1Depth5: number;
}

type Section<T> = T | { error: string };
async function section<T>(f: () => Promise<T>): Promise<Section<T>> {
  try { return await f(); } catch (e) { return { error: (e as Error).message.slice(0, 200) }; }
}
const quantile = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null; };

/** Sold-token amount that moves the marginal price down 2 % (comparable to CoinGecko's cost_to_move_down_usd). */
export function marginalDepth(built: BuiltMarket, move = 0.02) {
  const floor = built.spotPrice * (1 - move);
  let s = 0;
  for (const b of built.bins) if (b.grossPrice >= floor) s += b.capacity;
  return s;
}

export async function marketContext(cg: CoinGecko, x: ContextInput, opts: { tickers?: boolean; ohlcv?: boolean; trades?: boolean } = {}) {
  const sold = x.built.soldToken.mint;
  const usd = (v: number) => (x.soldUsd === null ? null : v * x.soldUsd);
  const depthUsd = usd(x.depth5);
  const worst1Usd = usd(x.worst1Depth5);
  const poolVaults = new Set([x.pool, x.snap.dlmm?.lbPair?.reserveX?.toBase58?.(), x.snap.dlmm?.lbPair?.reserveY?.toBase58?.()].filter(Boolean) as string[]);

  const risk = section(() => cg.tokenRisk(sold));

  const pressure = section(async () => {
    const th = await cg.topHolders(sold);
    const nonLp = th.holders.filter((h: TopHolder) => h.label !== "LP" && !poolVaults.has(h.address));
    const vals = nonLp.map((h) => h.valueUsd ?? 0);
    return {
      updatedAt: th.updatedAt,
      listed: th.holders.length,
      lpLabeled: th.holders.length - nonLp.length,
      depthUsd, worst1Usd,
      /** non-LP top holders whose position alone exceeds executable depth (all LPs present) */
      holdersAboveDepth: depthUsd === null ? null : vals.filter((v) => v > depthUsd).length,
      /** … and exceeds depth after the worst single LP exit */
      holdersAboveWorst1: worst1Usd === null ? null : vals.filter((v) => v > worst1Usd).length,
      topNonLpUsd: vals.reduce((s, v) => s + v, 0),
      /** how many times the top non-LP holders' combined value oversubscribes the exit */
      oversubscription: depthUsd ? vals.reduce((s, v) => s + v, 0) / depthUsd : null,
      top: nonLp.slice(0, 10).map((h) => ({ rank: h.rank, address: h.address, label: h.label, valueUsd: h.valueUsd, pct: h.pct })),
    };
  });

  const composition = section(async () => {
    const e = x.cgPool?.ext;
    if (!e || e.baseBalance === null) throw new Error("CoinGecko composition not available");
    let ax = 0n, ay = 0n;
    for (const b of x.snap.bins.values()) { ax += b.amountX; ay += b.amountY; }
    const chainX = Number(ax) / 10 ** x.snap.tokenX.decimals, chainY = Number(ay) / 10 ** x.snap.tokenY.decimals;
    const baseIsX = x.cgPool!.baseToken === x.snap.tokenX.mint;
    const chainBase = baseIsX ? chainX : chainY, chainQuote = baseIsX ? chainY : chainX;
    return {
      coingecko: { base: e.baseBalance, quote: e.quoteBalance, baseUsd: e.baseLiquidityUsd, quoteUsd: e.quoteLiquidityUsd },
      chain: { base: chainBase, quote: chainQuote, slot: x.snap.slots.binArrays },
      relDiff: { base: e.baseBalance ? chainBase / e.baseBalance - 1 : null, quote: e.quoteBalance ? chainQuote / e.quoteBalance! - 1 : null },
      lockedLiquidityPct: e.lockedLiquidityPct,
    };
  });

  const flow = opts.trades === false ? Promise.resolve(null) : section(async () => {
    const trades = (await cg.poolTrades(x.pool, 10)).filter((t) => !t.anomalous);
    const sells = trades.filter((t) => t.from === sold).map((t) => t.volumeUsd); // trades selling the analysed token
    const span = trades.length ? (Date.parse(trades[0].ts) - Date.parse(trades[trades.length - 1].ts)) / 3.6e6 : 0;
    return {
      trades: trades.length, spanHours: span, sells: sells.length,
      sellUsd: { p50: quantile(sells, 0.5), p90: quantile(sells, 0.9), max: sells.length ? Math.max(...sells) : null },
      /** recent sells larger than the worst-case depth after one LP exit */
      sellsAboveWorst1: worst1Usd === null ? null : sells.filter((v) => v > worst1Usd).length,
      buySell24h: { buy: x.cgPool?.ext?.buyVolume24hUsd ?? null, sell: x.cgPool?.ext?.sellVolume24hUsd ?? null },
    };
  });

  const volatility = opts.ohlcv === false ? Promise.resolve(null) : section(async () => {
    const rows = await cg.poolOhlcv(x.pool, "hour", { limit: 168 });
    const closes = rows.map((r) => r[4]).filter((v) => v > 0);
    const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
    const last24 = rets.slice(-24);
    const sd = (a: number[]) => { const m = a.reduce((s, v) => s + v, 0) / Math.max(1, a.length); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, a.length - 1)); };
    let peak = 0, dd = 0;
    for (const c of closes) { peak = Math.max(peak, c); dd = Math.min(dd, c / peak - 1); }
    return { hours: rows.length, vol24hHourly: last24.length > 2 ? sd(last24) : null, vol7dHourly: rets.length > 2 ? sd(rets) : null, maxDrawdown7d: dd, lastClose: closes.at(-1) ?? null };
  });

  const holdersTrend = section(async () => {
    const h = await cg.holdersChart(sold);
    if (!h.length) return { points: 0 };
    const last = h[h.length - 1];
    const at = (hours: number) => { const t = Date.parse(last[0]) - hours * 3.6e6; let best = h[0]; for (const p of h) if (Date.parse(p[0]) <= t) best = p; return best[1]; };
    return { points: h.length, count: last[1], change24h: last[1] - at(24), change7d: last[1] - at(168) };
  });

  const otherExits = opts.tickers === false ? Promise.resolve(null) : section(async () => {
    const id = await cg.coinIdForMint(sold);
    if (!id) return { listed: false as const, coinId: null };
    const t = (await cg.coinTickers(id, 2)).filter((k) => !k.stale && !k.anomaly);
    const cex = t.filter((k) => !k.isDex), dex = t.filter((k) => k.isDex);
    const sum = (a: typeof t) => a.reduce((s, k) => s + (k.costToMoveDownUsd ?? 0), 0);
    return {
      listed: true as const, coinId: id,
      cexTickers: cex.length, dexTickers: dex.length,
      cexDown2pctUsd: sum(cex), dexDown2pctUsd: sum(dex),
      /** this pool's own −2 % depth from chain, for comparison with CoinGecko's ticker depth */
      poolDown2pctUsd: usd(marginalDepth(x.built)),
      topCex: cex.sort((a, b) => (b.costToMoveDownUsd ?? 0) - (a.costToMoveDownUsd ?? 0)).slice(0, 5).map((k) => ({ market: k.marketName, target: k.target, down2pctUsd: k.costToMoveDownUsd, spreadPct: k.spreadPct, volumeUsd: k.volumeUsd })),
    };
  });

  const [r, p, c, f, v, h, o] = await Promise.all([risk, pressure, composition, flow, volatility, holdersTrend, otherExits]);
  return { token: sold, risk: r, pressure: p, composition: c, flow: f, volatility: v, holdersTrend: h, otherExits: o };
}

export type MarketContext = Awaited<ReturnType<typeof marketContext>>;
