/**
 * What kind of asset a pool's token is, from CoinGecko's own coin record (core /coins/solana/contract/{mint}):
 * a tokenized stock, another tokenized asset, a coin from another chain, or a Solana token.
 *
 * It matters for reading Exit Quorum: the number measures selling through this Solana pool. A tokenized stock
 * can also be redeemed with its issuer or sold on an exchange, and a bridged coin can be moved back to its home
 * chain, so for those the pool is not the only way to cash. Those other exits are not modeled.
 */
import type { CoinGecko, CoinFacts, PoolSummary } from "./data/coingecko.js";

export type AssetKind = "tokenized-stock" | "tokenized-asset" | "bridged" | "solana" | "unlisted";
export interface AssetTag {
  kind: AssetKind;
  /** short text for the tag */
  label: string;
  /** why: the CoinGecko field the kind comes from */
  why: string;
  coinId: string | null;
}

/** categories that mark a share of a company (public or pre-IPO), most descriptive first: the first present names the tag */
const STOCK_CATEGORIES = ["Tokenized Stocks", "Tokenized Pre-IPO Stocks", "Backpack Securities Ecosystem", "PreStocks Ecosystem"];
const BRIDGED_CATEGORIES = ["Bridged-Tokens", "Wormhole Assets"];
/** CoinGecko ids of coins their issuer mints natively on Solana (Circle's USDC and EURC, Tether's USDT, Paxos' PYUSD) */
const NATIVE_MULTICHAIN = new Set(["usd-coin", "euro-coin", "tether", "paypal-usd"]);

export function classifyAsset(coin: CoinFacts | null, token: { name?: string | null; symbol?: string | null } = {}): AssetTag {
  if (coin) {
    const cats = coin.categories;
    const stock = STOCK_CATEGORIES.find((c) => cats.includes(c));
    if (stock) return { kind: "tokenized-stock", label: "Tokenized stock", why: `CoinGecko category: ${stock}`, coinId: coin.id };
    // ETFs, commodities and other tokenized products; "Tokenized Assets" alone is too broad to name
    const asset = cats.find((c) => /^Tokenized /.test(c) && c !== "Tokenized Assets") ?? cats.find((c) => /xStocks Ecosystem$/.test(c));
    if (asset) return { kind: "tokenized-asset", label: "Tokenized asset", why: `CoinGecko category: ${asset}`, coinId: coin.id };
    const bridged = BRIDGED_CATEGORIES.find((c) => cats.includes(c)) ?? (/(^|-)bridged(-|$)/.test(coin.id) ? `coin id ${coin.id}` : null);
    if (bridged) return { kind: "bridged", label: "From another chain", why: bridged.startsWith("coin id") ? `CoinGecko ${bridged}` : `CoinGecko category: ${bridged}`, coinId: coin.id };
    // multi-chain coins whose issuer mints them on Solana itself: CoinGecko's platform is their first chain, not a bridge
    if (NATIVE_MULTICHAIN.has(coin.id)) return { kind: "solana", label: "Solana token", why: "Issued natively on Solana by its issuer (CoinGecko lists another chain first)", coinId: coin.id };
    if (coin.assetPlatformId !== "solana") {
      const why = coin.assetPlatformId ? `CoinGecko lists it as issued on ${coin.assetPlatformId}` : "CoinGecko lists it as another chain's own coin";
      return { kind: "bridged", label: "From another chain", why, coinId: coin.id };
    }
    return { kind: "solana", label: "Solana token", why: "CoinGecko lists it as issued on Solana", coinId: coin.id };
  }
  // not on CoinGecko: only the token's own name can say it is wrapped (wNEAR is "Wrapped NEAR fungible token")
  if (/^wrapped\s/i.test(token.name ?? "") && !/\bSOL$/i.test(token.symbol ?? "")) {
    return { kind: "bridged", label: "From another chain", why: "Not listed on CoinGecko; the token's name says it is wrapped", coinId: null };
  }
  return { kind: "unlisted", label: "Not on CoinGecko", why: "No CoinGecko coin for this mint", coinId: null };
}

/** kinds whose holders have an exit outside Solana pools, so the tag carries a note */
export const hasOtherExits = (k: AssetKind) => k === "tokenized-stock" || k === "tokenized-asset" || k === "bridged";

export interface PoolAssetTags { base: { symbol: string | null; tag: AssetTag }; quote: { symbol: string | null; tag: AssetTag } }

/**
 * Tags for both tokens of each pool. Pool tokens come from one CoinGecko pools/multi call per 50 pools, then one
 * core coin lookup per distinct mint (cached on disk by the client, at most 24 h). Pools CoinGecko does not
 * return are left out.
 */
export async function poolAssetTags(cg: CoinGecko, pools: string[], coinFor: (mint: string) => Promise<CoinFacts | null> = (m) => cg.coinForMint(m)): Promise<Record<string, PoolAssetTags>> {
  const summaries: PoolSummary[] = await cg.poolsMulti(pools);
  const tokens = new Map<string, { name?: string; symbol?: string }>();
  for (const p of summaries) {
    tokens.set(p.baseToken, { name: p.baseName, symbol: p.baseSymbol });
    tokens.set(p.quoteToken, { name: p.quoteName, symbol: p.quoteSymbol });
  }
  const tags = new Map<string, AssetTag>();
  for (const [mint, t] of tokens) {
    let coin: CoinFacts | null = null;
    try { coin = await coinFor(mint); } catch (e) {
      console.warn(`[asset-tags] CoinGecko coin lookup failed for ${mint}: ${(e as Error).message}`);
      continue;
    }
    tags.set(mint, classifyAsset(coin, t));
  }
  const out: Record<string, PoolAssetTags> = {};
  for (const p of summaries) {
    const b = tags.get(p.baseToken), q = tags.get(p.quoteToken);
    if (b && q) out[p.address] = { base: { symbol: p.baseSymbol ?? null, tag: b }, quote: { symbol: p.quoteSymbol ?? null, tag: q } };
  }
  return out;
}
