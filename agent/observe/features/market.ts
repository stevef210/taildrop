/** CoinGecko market features (input: coingecko). Knowable when CoinGecko's response arrived, not when its figures were computed. */
import { define } from "./types.js";

const cg = { inputs: ["coingecko" as const], latencyMs: 500, cost: "cheap" as const };

export const FEATURES = [
  define({ ...cg, name: "cg.reserve_usd", version: 1, range: { min: 0 }, unit: "USD", definition: "CoinGecko's reported pool reserve.", compute: (c) => c.coingecko?.reserveUsd ?? undefined }),
  define({ ...cg, name: "cg.volume_24h_usd", version: 1, range: { min: 0 }, unit: "USD", definition: "CoinGecko's 24 h pool volume.", compute: (c) => c.coingecko?.volume24hUsd ?? undefined }),
  define({ ...cg, name: "cg.price_change_24h", version: 1, range: {}, unit: "percent", definition: "CoinGecko's 24 h base-token price change in this pool.", compute: (c) => c.coingecko?.priceChange24h ?? undefined }),
  define({ ...cg, name: "cg.tx_24h", version: 1, range: { min: 0, integer: true }, unit: "count", definition: "CoinGecko's 24 h transaction count in this pool.", compute: (c) => c.coingecko?.transactions24h ?? undefined }),
  define({ ...cg, name: "cg.base_usd", version: 1, range: { min: 0 }, unit: "USD", definition: "CoinGecko's USD price of the pool's base token.", compute: (c) => c.coingecko?.baseTokenPriceUsd ?? undefined }),
  define({ ...cg, name: "cg.quote_usd", version: 1, range: { min: 0 }, unit: "USD", definition: "CoinGecko's USD price of the pool's quote token.", compute: (c) => c.coingecko?.quoteTokenPriceUsd ?? undefined }),
  define({
    ...cg, name: "cg.sell_share_24h", version: 1, range: { min: 0, max: 1 }, unit: "fraction", definition: "Sell volume ÷ (buy + sell volume) over 24 h, from CoinGecko's volume breakdown.",
    compute: (c) => { const e = c.coingecko?.ext; if (!e || e.buyVolume24hUsd === null || e.sellVolume24hUsd === null) return undefined; const t = e.buyVolume24hUsd + e.sellVolume24hUsd; return t > 0 ? e.sellVolume24hUsd / t : null; },
  }),
  define({ ...cg, name: "cg.locked_liquidity_pct", version: 1, range: { min: 0, max: 100 }, unit: "percent", definition: "CoinGecko's locked-liquidity percentage for the pool.", compute: (c) => c.coingecko?.ext?.lockedLiquidityPct ?? undefined }),
];
