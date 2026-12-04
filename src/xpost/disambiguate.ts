/**
 * Ticker disambiguation for posts and stat cards. A long-tail Solana token may carry the symbol of a
 * well-known coin or company: the demo pool "BTC / SOL" sells a pump.fun token
 * (C5xph2yL6gMdxmuLGxJBkGpmuDFfyi5fqkBNhvL6pump), not Bitcoin. A post that says "$BTC" would also be
 * linked by X to Bitcoin's cashtag page.
 *
 * When the sold symbol collides with a well-known asset or company and the token's asset tag
 * (src/asset-kind.ts, from CoinGecko's coin record) does not confirm it is that asset, the post and the
 * card say so ("Solana token named BTC — not Bitcoin") and the symbol is written without a cashtag.
 * - Confirmed: for a coin, CoinGecko's coin id is the asset or a wrapped / bridged form of it; for a
 *   company, CoinGecko files the token under a tokenized-stock category (which still implies no
 *   redemption right: see NO_REDEMPTION_IMPLIED).
 * - Contradicted: CoinGecko has a coin record for the mint and it is something else, or has none.
 * - Unknown: no tag was available (no CoinGecko lookup was made); the line says "not verified as".
 */
import type { AssetTag } from "../asset-kind.js";

interface Known {
  /** what the symbol usually means */
  name: string;
  kind: "coin" | "company";
  /** CoinGecko coin ids that are that asset (or a wrapped / bridged form of it) */
  ids?: RegExp;
}

/** symbols (upper case) that a reader would take for a well-known asset or company */
export const KNOWN_SYMBOLS: Record<string, Known> = {
  BTC: { name: "Bitcoin", kind: "coin", ids: /^(bitcoin|wrapped-bitcoin|coinbase-wrapped-btc|[a-z0-9-]*-bridged-w?btc[a-z0-9-]*)$/ },
  ETH: { name: "Ether", kind: "coin", ids: /^(ethereum|weth|wrapped-eth[a-z0-9-]*|ethereum-wormhole|[a-z0-9-]*-bridged-w?eth[a-z0-9-]*)$/ },
  SOL: { name: "Solana's SOL", kind: "coin", ids: /^(solana|wrapped-solana)$/ },
  USDC: { name: "Circle USDC", kind: "coin", ids: /^(usd-coin|[a-z0-9-]*-bridged-usdc[a-z0-9-]*)$/ },
  USDT: { name: "Tether USDT", kind: "coin", ids: /^(tether|[a-z0-9-]*-bridged-usdt[a-z0-9-]*)$/ },
  BNB: { name: "BNB", kind: "coin", ids: /^(binancecoin|[a-z0-9-]*-bridged-bnb[a-z0-9-]*)$/ },
  XRP: { name: "XRP", kind: "coin", ids: /^(ripple|[a-z0-9-]*-bridged-xrp[a-z0-9-]*)$/ },
  DOGE: { name: "Dogecoin", kind: "coin", ids: /^(dogecoin|[a-z0-9-]*-bridged-doge[a-z0-9-]*)$/ },
  ADA: { name: "Cardano", kind: "coin", ids: /^cardano$/ },
  TRX: { name: "TRON", kind: "coin", ids: /^tron$/ },
  TON: { name: "Toncoin", kind: "coin", ids: /^the-open-network$/ },
  LINK: { name: "Chainlink", kind: "coin", ids: /^(chainlink|[a-z0-9-]*-bridged-link[a-z0-9-]*)$/ },
  AVAX: { name: "Avalanche", kind: "coin", ids: /^(avalanche-2|[a-z0-9-]*-bridged-avax[a-z0-9-]*)$/ },
  DOT: { name: "Polkadot", kind: "coin", ids: /^polkadot$/ },
  LTC: { name: "Litecoin", kind: "coin", ids: /^litecoin$/ },
  BCH: { name: "Bitcoin Cash", kind: "coin", ids: /^bitcoin-cash$/ },
  SUI: { name: "Sui", kind: "coin", ids: /^(sui|[a-z0-9-]*-bridged-sui[a-z0-9-]*)$/ },
  HYPE: { name: "Hyperliquid", kind: "coin", ids: /^(hyperliquid|[a-z0-9-]*-bridged-hype[a-z0-9-]*)$/ },
  OPENAI: { name: "OpenAI", kind: "company" },
  ANTHROPIC: { name: "Anthropic", kind: "company" },
  SPACEX: { name: "SpaceX", kind: "company" },
  SPCX: { name: "SpaceX", kind: "company" },
  TSLA: { name: "Tesla", kind: "company" },
  NVDA: { name: "Nvidia", kind: "company" },
  AAPL: { name: "Apple", kind: "company" },
  MSFT: { name: "Microsoft", kind: "company" },
  GOOGL: { name: "Alphabet", kind: "company" },
  GOOG: { name: "Alphabet", kind: "company" },
  AMZN: { name: "Amazon", kind: "company" },
  META: { name: "Meta", kind: "company" },
  NFLX: { name: "Netflix", kind: "company" },
  COIN: { name: "Coinbase", kind: "company" },
  MSTR: { name: "Strategy (MicroStrategy)", kind: "company" },
};

export interface Disambiguation {
  symbol: string;
  /** what the symbol is usually taken for */
  knownAs: string;
  /** "contradicted": CoinGecko's record says it is something else; "unverified": no tag to check */
  status: "contradicted" | "unverified";
  /** one line for the post and the card, e.g. "Solana token named BTC — not Bitcoin" */
  line: string;
}

/** Whether the tag confirms the token is the well-known asset its symbol names. */
function confirms(k: Known, tag: AssetTag): boolean {
  if (k.kind === "company") return tag.kind === "tokenized-stock" && tag.evidence === "CoinGecko category";
  return !!tag.coinId && !!k.ids && k.ids.test(tag.coinId);
}

/**
 * The disambiguation line for a sold symbol, or null when the symbol does not collide or the tag
 * confirms it. `tag` undefined or null: no CoinGecko record was looked up.
 */
export function disambiguate(symbol: string, tag?: AssetTag | null): Disambiguation | null {
  const sym = symbol.trim();
  const k = KNOWN_SYMBOLS[sym.toUpperCase()];
  if (!k) return null;
  if (tag && confirms(k, tag)) return null;
  const what = k.kind === "company" ? `${k.name} stock` : k.name;
  // a token CoinGecko records as from another chain is not called a Solana token
  const noun = tag?.kind === "bridged" ? "Token" : "Solana token";
  if (!tag) return { symbol: sym, knownAs: k.name, status: "unverified", line: `${noun} named ${sym} — not verified as ${what}` };
  return { symbol: sym, knownAs: k.name, status: "contradicted", line: `${noun} named ${sym} — not ${what}` };
}

/** The sold token's tag of a pool, matched by symbol as the scan table does (web/src/ScanParts.tsx soldTag). */
export function soldTagOf(sold: string, tags: { base: { symbol: string | null; tag: AssetTag }; quote: { symbol: string | null; tag: AssetTag } } | null | undefined): AssetTag | null {
  if (!tags) return null;
  const s = sold.trim().toUpperCase(), b = tags.base.symbol?.toUpperCase(), q = tags.quote.symbol?.toUpperCase();
  return q === s && b !== s ? tags.quote.tag : tags.base.tag;
}
