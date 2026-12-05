/**
 * CoinGecko onchain (GeckoTerminal) client.
 *
 * Tiers:
 *   pro    — https://pro-api.coingecko.com/api/v3/onchain   header x-cg-pro-api-key
 *   demo   — https://api.coingecko.com/api/v3/onchain       header x-cg-demo-api-key
 *   public — https://api.geckoterminal.com/api/v2            no key (low rate limit)
 *
 * COINGECKO_API_TIER may be set explicitly; otherwise a key is tried as pro,
 * then demo. Without a key the public GeckoTerminal API is used.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { looksLikeHtml } from "./rpc.js";

export type Tier = "pro" | "demo" | "public";

/** Minimum spacing between requests per tier (public GeckoTerminal allows ~30/min). */
const SPACING_MS: Record<Tier, number> = { pro: 130, demo: 2100, public: 2100 };

export interface PoolSummary {
  address: string;
  name: string;
  dex: string;
  baseToken: string;
  quoteToken: string;
  baseSymbol?: string;
  quoteSymbol?: string;
  baseName?: string;
  quoteName?: string;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  baseTokenPriceUsd: number | null;
  quoteTokenPriceUsd: number | null;
  priceChange24h: number | null;
  createdAt: string | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  transactions24h: number | null;
  /** Fields only present when requested (composition / volume breakdown) or on pool endpoints. */
  ext?: PoolExtras;
}

export interface PoolExtras {
  lockedLiquidityPct: number | null;
  poolFeePct: number | null;
  /** include_composition: CoinGecko's own view of the pool's token balances */
  baseBalance: number | null;
  quoteBalance: number | null;
  baseLiquidityUsd: number | null;
  quoteLiquidityUsd: number | null;
  /** include_volume_breakdown */
  buyVolume24hUsd: number | null;
  sellVolume24hUsd: number | null;
  volumeUsd: Record<string, number | null>;
  priceChangePct: Record<string, number | null>;
  tx: Record<string, { buys: number; sells: number; buyers: number | null; sellers: number | null }>;
}

/** GeckoTerminal token info: CoinGecko's own risk/quality signals for a token. */
export interface TokenRiskInfo {
  mint: string;
  symbol: string | null;
  name: string | null;
  coingeckoCoinId: string | null;
  gtScore: number | null;
  gtScoreDetails: Record<string, number> | null;
  gtVerified: boolean | null;
  holdersCount: number | null;
  /** % of supply held by holder rank buckets (top_10, 11_20, 21_40, rest) */
  holdersDistribution: Record<string, number> | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isHoneypot: string | null;
  developerHoldingPct: number | null;
  categories: string[];
}

/** What CoinGecko says a listed coin is: its categories and the platform it is issued on (null: a chain's own coin). */
export interface CoinFacts { id: string; assetPlatformId: string | null; categories: string[] }

export interface TopHolder { rank: number; address: string; label: string | null; amount: number; pct: number | null; valueUsd: number | null }
export interface Trade { ts: string; kind: "buy" | "sell"; volumeUsd: number; from: string; fromAmount: number; toAmount: number; tx: string; anomalous: boolean }
export interface Ticker { market: string; marketName: string; base: string; target: string; isDex: boolean; volumeUsd: number | null; spreadPct: number | null; costToMoveUpUsd: number | null; costToMoveDownUsd: number | null; trustScore: string | null; stale: boolean; anomaly: boolean }

const BASES: Record<Tier, string> = {
  pro: "https://pro-api.coingecko.com/api/v3/onchain",
  demo: "https://api.coingecko.com/api/v3/onchain",
  public: "https://api.geckoterminal.com/api/v2",
};
/** Core (non-onchain) CoinGecko API; there is no keyless public equivalent. */
const CORE_BASES: Record<Tier, string | null> = {
  pro: "https://pro-api.coingecko.com/api/v3",
  demo: "https://api.coingecko.com/api/v3",
  public: null,
};
type Params = Record<string, string | number | boolean | undefined>;

/** Large-cap / stable assets excluded from "long-tail" cohorts when they are the pool's base token. */
export const MAJOR_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
]);

const num = (x: unknown) => {
  if (x === null || x === undefined || x === "" || x === "null") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};
const mapNum = (o: any): Record<string, number | null> => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, num(v)]));
const str = (x: unknown) => (x === null || x === undefined || x === "null" ? null : String(x));
/** mint/freeze authority: null when none; CoinGecko writes "no" for none and "yes" (or an address) when present */
const authority = (x: unknown) => { const v = str(x); return v === null || /^(no|none|false|)$/i.test(v.trim()) ? null : v; };

/** times (ms) of the CoinGecko responses used inside CoinGecko.observe(), per async context */
const observing = new AsyncLocalStorage<number[]>();

/** Oldest cached CoinGecko response ever served (API Terms 6.1.1: refresh at least every 24 h). */
export const MAX_CACHE_AGE_MS = 24 * 3600_000;

export class CoinGecko {
  private tier: Tier | null = null;
  private cache = new Map<string, { at: number; data: any }>();
  private nextSlot = 0;
  private cacheDir = path.resolve(process.env.CACHE_DIR ?? "cache/coingecko");
  calls = 0;

  constructor(private apiKey = process.env.COINGECKO_API_KEY ?? "", tier = process.env.COINGECKO_API_TIER as Tier | undefined, private ttlMs = 60_000) {
    if (!apiKey) this.tier = "public";
    else if (tier) this.tier = tier;
  }

  /** tiers whose endpoint answered the key with a definite refusal (4xx other than 429) */
  private rejectedTiers = new Set<Tier>();
  /** after a probe that could not decide (429, 5xx, network error): use the public API until then, and probe again after */
  private probeAgainAt = 0;

  /**
   * The key's tier. Only a definite refusal rules a tier out: a probe that was rate limited or failed
   * says nothing about the key, so it is not remembered (before, one 429 at startup put the whole
   * process on the keyless API, without the core endpoints, until a restart).
   */
  async getTier(): Promise<Tier> {
    if (this.tier) return this.tier;
    if (Date.now() < this.probeAgainAt) return "public";
    let undecided: string | null = null;
    for (const t of ["pro", "demo"] as const) {
      if (this.rejectedTiers.has(t)) continue;
      let res: Response;
      try {
        res = await fetch(`${BASES[t]}/networks?page=1`, { headers: this.headers(t) });
      } catch (e) {
        undecided = (e as Error).message;
        continue;
      }
      this.calls++;
      if (res.ok) return (this.tier = t);
      if (res.status === 429 || res.status >= 500) { undecided = `HTTP ${res.status}`; continue; }
      this.rejectedTiers.add(t);
    }
    if (undecided) {
      this.probeAgainAt = Date.now() + 60_000;
      console.warn(`[coingecko] could not check the API key (${undecided}); using the public GeckoTerminal API for a minute, then checking again`);
      return "public";
    }
    console.warn("[coingecko] API key rejected by pro and demo endpoints; falling back to public GeckoTerminal API");
    return (this.tier = "public");
  }

  private headers(t: Tier): Record<string, string> {
    const h: Record<string, string> = { accept: "application/json" };
    if (t === "pro") h["x-cg-pro-api-key"] = this.apiKey;
    if (t === "demo") h["x-cg-demo-api-key"] = this.apiKey;
    return h;
  }

  /** Onchain (GeckoTerminal) endpoint, path relative to /onchain. */
  async get(path: string, params: Params = {}): Promise<any> {
    const tier = await this.getTier();
    return this.fetchJson(tier, BASES[tier], path, params);
  }

  /** Core CoinGecko endpoint (coins, tickers, …). Requires a demo or pro key. */
  async getCore(path: string, params: Params = {}): Promise<any> {
    const tier = await this.getTier();
    const base = CORE_BASES[tier];
    if (!base) throw new Error(`CoinGecko core API needs an API key: ${path}`);
    return this.fetchJson(tier, base, path, params);
  }

  private async fetchJson(tier: Tier, base: string, path: string, params: Params): Promise<any> {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const url = `${base}${path}${qs.size ? `?${qs}` : ""}`;
    const hit = this.cache.get(url) ?? this.diskGet(url);
    if (hit && Date.now() - hit.at < this.ttlMs) { observing.getStore()?.push(hit.at); return hit.data; }
    let lastTransient: string | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      // client-side throttle so we stay under the tier's rate limit
      const wait = this.nextSlot - Date.now();
      this.nextSlot = Math.max(Date.now(), this.nextSlot) + SPACING_MS[tier];
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const res = await fetch(url, { headers: this.headers(tier) });
      this.calls++;
      if (res.status === 429) {
        this.nextSlot = Date.now() + 5000 * (attempt + 1);
        continue;
      }
      // a 5xx or an HTML page (CDN error or challenge) where JSON was expected is transient: retry
      const body = await res.text();
      if (res.status >= 500 || (res.ok && looksLikeHtml(body))) {
        lastTransient = `HTTP ${res.status}${looksLikeHtml(body) ? ", a web page instead of JSON" : ""}`;
        this.nextSlot = Date.now() + 1000 * 2 ** attempt;
        continue;
      }
      if (!res.ok) throw new Error(`CoinGecko ${res.status} ${path}: ${looksLikeHtml(body) ? "error page" : body.slice(0, 200)}`);
      const data = JSON.parse(body);
      const entry = { at: Date.now(), data };
      this.cache.set(url, entry);
      this.diskPut(url, entry);
      observing.getStore()?.push(entry.at);
      return data;
    }
    // Serve stale data rather than failing outright, and say so in logs; never data older than
    // 24 h (CoinGecko API Terms 6.1.1: cached Data is refreshed at least every 24 hours).
    if (hit && Date.now() - hit.at < MAX_CACHE_AGE_MS) {
      console.warn(`[coingecko] ${lastTransient ? `unavailable (${lastTransient})` : "rate limited"}, serving cached response from ${new Date(hit.at).toISOString()} for ${path}`);
      observing.getStore()?.push(hit.at);
      return hit.data;
    }
    if (lastTransient) throw new Error(`CoinGecko unavailable (${lastTransient}) after 5 tries: ${path}. Retry shortly.`);
    throw new Error(`CoinGecko rate limited (${tier} tier): ${path}. Add COINGECKO_API_KEY to .env for higher limits.`);
  }

  private diskKey(url: string) {
    // never include the API key in the cache key file name (it is not in the URL anyway)
    return path.join(this.cacheDir, crypto.createHash("sha1").update(url).digest("hex") + ".json");
  }
  private diskGet(url: string): { at: number; data: any } | undefined {
    const file = this.diskKey(url);
    try {
      const e = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!(Date.now() - e.at < MAX_CACHE_AGE_MS)) { fs.rmSync(file, { force: true }); return undefined; }
      this.cache.set(url, e);
      return e;
    } catch {
      return undefined;
    }
  }
  private diskPut(url: string, entry: { at: number; data: any }) {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.diskKey(url), JSON.stringify(entry));
    } catch { /* cache is best-effort */ }
  }

  static parsePools(json: any): PoolSummary[] {
    const included = new Map<string, any>((json.included ?? []).map((x: any) => [x.id, x]));
    return (json.data ?? []).map((p: any) => {
      const a = p.attributes ?? {};
      const rel = p.relationships ?? {};
      const baseId = rel.base_token?.data?.id ?? "";
      const quoteId = rel.quote_token?.data?.id ?? "";
      const strip = (id: string) => id.replace(/^solana_/, "");
      return {
        address: a.address,
        name: a.name,
        dex: rel.dex?.data?.id ?? "",
        baseToken: strip(baseId),
        quoteToken: strip(quoteId),
        baseSymbol: included.get(baseId)?.attributes?.symbol,
        quoteSymbol: included.get(quoteId)?.attributes?.symbol,
        baseName: included.get(baseId)?.attributes?.name,
        quoteName: included.get(quoteId)?.attributes?.name,
        reserveUsd: num(a.reserve_in_usd),
        volume24hUsd: num(a.volume_usd?.h24),
        baseTokenPriceUsd: num(a.base_token_price_usd),
        quoteTokenPriceUsd: num(a.quote_token_price_usd),
        priceChange24h: num(a.price_change_percentage?.h24),
        createdAt: a.pool_created_at ?? null,
        fdvUsd: num(a.fdv_usd),
        marketCapUsd: num(a.market_cap_usd),
        transactions24h: a.transactions?.h24 ? Number(a.transactions.h24.buys ?? 0) + Number(a.transactions.h24.sells ?? 0) : null,
        ext: {
          lockedLiquidityPct: num(a.locked_liquidity_percentage),
          poolFeePct: num(a.pool_fee_percentage),
          baseBalance: num(a.base_token_balance),
          quoteBalance: num(a.quote_token_balance),
          baseLiquidityUsd: num(a.base_token_liquidity_usd),
          quoteLiquidityUsd: num(a.quote_token_liquidity_usd),
          buyVolume24hUsd: num(a.buy_volume_usd?.h24),
          sellVolume24hUsd: num(a.sell_volume_usd?.h24),
          volumeUsd: mapNum(a.volume_usd),
          priceChangePct: mapNum(a.price_change_percentage),
          tx: Object.fromEntries(Object.entries(a.transactions ?? {}).map(([k, v]: [string, any]) => [k, { buys: Number(v?.buys ?? 0), sells: Number(v?.sells ?? 0), buyers: num(v?.buyers), sellers: num(v?.sellers) }])),
        },
      } satisfies PoolSummary;
    });
  }

  /** Meteora DLMM pools on Solana ("meteora" is the DLMM dex id on CoinGecko onchain). */
  async meteoraPools(page = 1, sort: "h24_volume_usd_desc" | "h24_tx_count_desc" = "h24_volume_usd_desc") {
    return CoinGecko.parsePools(await this.get("/networks/solana/dexes/meteora/pools", { page, sort, include: "base_token,quote_token" }));
  }

  /**
   * Runs fn and reports when the CoinGecko data it used was observed: a cached response keeps the time it
   * was first fetched, so `oldest` can be up to 24 h back. Both null when fn used no CoinGecko response.
   */
  async observe<T>(fn: () => Promise<T>): Promise<{ value: T; observedAt: { oldest: string | null; newest: string | null } }> {
    const seen: number[] = [];
    const value = await observing.run(seen, fn);
    const iso = (t: number) => new Date(t).toISOString();
    return { value, observedAt: seen.length ? { oldest: iso(Math.min(...seen)), newest: iso(Math.max(...seen)) } : { oldest: null, newest: null } };
  }

  async pool(address: string) {
    const pools = CoinGecko.parsePools(await this.get(`/networks/solana/pools/${address}`, { include: "base_token,quote_token" }).then((j) => ({ ...j, data: [j.data] })));
    return pools[0] ?? null;
  }

  /**
   * Batch pool lookup with CoinGecko's composition (token balances) and buy/sell volume
   * breakdown. Up to 50 addresses per call on paid plans, 30 otherwise.
   */
  async poolsMulti(addresses: string[]): Promise<PoolSummary[]> {
    const tier = await this.getTier();
    const per = tier === "public" ? 30 : 50;
    const out: PoolSummary[] = [];
    for (let i = 0; i < addresses.length; i += per) {
      const chunk = addresses.slice(i, i + per);
      out.push(...CoinGecko.parsePools(await this.get(`/networks/solana/pools/multi/${chunk.join(",")}`, {
        include: "base_token,quote_token", include_composition: true, include_volume_breakdown: true,
      })));
    }
    return out;
  }

  /** GeckoTerminal token info: GT score, holder count/distribution, mint/freeze authority, honeypot flag. */
  async tokenRisk(mint: string): Promise<TokenRiskInfo> {
    const a = (await this.get(`/networks/solana/tokens/${mint}/info`)).data?.attributes ?? {};
    const dist = a.holders?.distribution_percentage;
    return {
      mint,
      symbol: str(a.symbol), name: str(a.name), coingeckoCoinId: str(a.coingecko_coin_id),
      gtScore: num(a.gt_score),
      gtScoreDetails: a.gt_score_details ? (mapNum(a.gt_score_details) as Record<string, number>) : null,
      gtVerified: typeof a.gt_verified === "boolean" ? a.gt_verified : null,
      holdersCount: num(a.holders?.count),
      holdersDistribution: dist ? (mapNum(dist) as Record<string, number>) : null,
      // CoinGecko reports a renounced authority as the string "no"; keep null for none
      mintAuthority: authority(a.mint_authority), freezeAuthority: authority(a.freeze_authority),
      isHoneypot: str(a.is_honeypot), developerHoldingPct: num(a.developer_holding_percentage),
      categories: Array.isArray(a.categories) ? a.categories : [],
    };
  }

  /** Largest token holders (paid plans). Labels include "LP" for pool vaults. */
  async topHolders(mint: string): Promise<{ updatedAt: string | null; holders: TopHolder[] }> {
    const a = (await this.get(`/networks/solana/tokens/${mint}/top_holders`)).data?.attributes ?? {};
    return {
      updatedAt: str(a.last_updated_at),
      holders: (a.holders ?? []).map((h: any) => ({ rank: Number(h.rank), address: h.address, label: str(h.label), amount: num(h.amount) ?? 0, pct: num(h.percentage), valueUsd: num(h.value) })),
    };
  }

  /** Holder-count history (paid plans): [[iso, count], …]. */
  async holdersChart(mint: string): Promise<[string, number][]> {
    const a = (await this.get(`/networks/solana/tokens/${mint}/holders_chart`)).data?.attributes ?? {};
    return (a.token_holders_list ?? []).map((x: any) => [String(x[0]), Number(x[1])]);
  }

  /** Pool OHLCV in USD: rows [unixSec, open, high, low, close, volumeUsd], oldest first. */
  async poolOhlcv(pool: string, timeframe: "day" | "hour" | "minute" = "hour", opts: { aggregate?: number; limit?: number; beforeTimestamp?: number; token?: "base" | "quote" } = {}): Promise<number[][]> {
    const j = await this.get(`/networks/solana/pools/${pool}/ohlcv/${timeframe}`, {
      aggregate: opts.aggregate, limit: opts.limit ?? 1000, before_timestamp: opts.beforeTimestamp, currency: "usd", token: opts.token ?? "base",
    });
    return ((j.data?.attributes?.ohlcv_list ?? []) as number[][]).map((r) => r.map(Number)).sort((a, b) => a[0] - b[0]);
  }

  /** Last trades of a pool (up to 300 within 24h); minVolumeUsd filters small trades server-side. */
  async poolTrades(pool: string, minVolumeUsd?: number): Promise<Trade[]> {
    const j = await this.get(`/networks/solana/pools/${pool}/trades`, { trade_volume_in_usd_greater_than: minVolumeUsd });
    return (j.data ?? []).map((t: any) => {
      const a = t.attributes ?? {};
      return { ts: a.block_timestamp, kind: a.kind, volumeUsd: num(a.volume_in_usd) ?? 0, from: a.from_token_address, fromAmount: num(a.from_token_amount) ?? 0, toAmount: num(a.to_token_amount) ?? 0, tx: a.tx_hash, anomalous: !!a.is_anomalous };
    });
  }

  /** Trending / new Solana pools (discovery beyond the volume-sorted megafilter). */
  async trendingPools(duration: "5m" | "1h" | "6h" | "24h" = "24h", page = 1) {
    return CoinGecko.parsePools(await this.get(`/networks/solana/trending_pools`, { duration, page, include: "base_token,quote_token,dex" }));
  }
  async newPools(page = 1) {
    return CoinGecko.parsePools(await this.get(`/networks/solana/new_pools`, { page, include: "base_token,quote_token,dex" }));
  }
  async searchPools(query: string) {
    return CoinGecko.parsePools(await this.get(`/search/pools`, { query, network: "solana", include: "base_token,quote_token,dex" }));
  }

  private coinIdMemo = new Map<string, string | null>();
  /** CoinGecko coin id for a Solana mint via the core API; null if the token is not listed. */
  async coinIdForMint(mint: string): Promise<string | null> {
    if (this.coinIdMemo.has(mint)) return this.coinIdMemo.get(mint)!;
    const id = (await this.coinForMint(mint))?.id ?? null;
    this.coinIdMemo.set(mint, id);
    return id;
  }

  /**
   * The CoinGecko coin a Solana mint belongs to, with its categories and home platform (core
   * /coins/solana/contract/{mint}, the same call as coinIdForMint); null if the token is not listed.
   */
  async coinForMint(mint: string): Promise<CoinFacts | null> {
    try {
      const c = await this.getCore(`/coins/solana/contract/${mint}`, { localization: false, tickers: false, community_data: false, developer_data: false });
      if (!c?.id) return null;
      return { id: String(c.id), assetPlatformId: str(c.asset_platform_id), categories: Array.isArray(c.categories) ? c.categories.filter((x: unknown) => typeof x === "string") : [] };
    } catch (e) {
      if (/404|not found/i.test((e as Error).message)) return null;
      throw e;
    }
  }

  /**
   * Every exchange ticker CoinGecko tracks for a listed coin (CEX and DEX), with
   * CoinGecko's ±2 % depth (cost_to_move_up/down_usd) and bid-ask spread.
   */
  async coinTickers(coinId: string, pages = 2): Promise<Ticker[]> {
    const out: Ticker[] = [];
    for (let page = 1; page <= pages; page++) {
      const j = await this.getCore(`/coins/${coinId}/tickers`, { depth: true, order: "volume_desc", page, dex_pair_format: "contract_address" });
      const ts = j.tickers ?? [];
      for (const t of ts) {
        const id = t.market?.identifier ?? "";
        out.push({
          market: id, marketName: t.market?.name ?? id, base: t.base, target: t.target,
          isDex: String(t.target ?? "").length >= 32, // DEX tickers quote a contract address, CEX tickers a symbol
          volumeUsd: num(t.converted_volume?.usd), spreadPct: num(t.bid_ask_spread_percentage),
          costToMoveUpUsd: num(t.cost_to_move_up_usd), costToMoveDownUsd: num(t.cost_to_move_down_usd),
          trustScore: str(t.trust_score), stale: !!t.is_stale, anomaly: !!t.is_anomaly,
        });
      }
      if (ts.length < 100) break;
    }
    return out;
  }

  /** Every pool CoinGecko indexes for a token, across all Solana venues. */
  async tokenPools(mint: string, page = 1) {
    return CoinGecko.parsePools(await this.get(`/networks/solana/tokens/${mint}/pools`, { page, include: "base_token,quote_token" }));
  }

  async tokenPrices(mints: string[]): Promise<Record<string, number | null>> {
    if (!mints.length) return {};
    const j = await this.get(`/simple/networks/solana/token_price/${mints.join(",")}`);
    const prices = j.data?.attributes?.token_prices ?? {};
    return Object.fromEntries(mints.map((m) => [m, num(prices[m])]));
  }

  async tokenInfo(mint: string) {
    const j = await this.get(`/networks/solana/tokens/${mint}`);
    const a = j.data?.attributes ?? {};
    return { mint, symbol: a.symbol as string | undefined, name: a.name as string | undefined, imageUrl: a.image_url as string | undefined, priceUsd: num(a.price_usd), fdvUsd: num(a.fdv_usd), marketCapUsd: num(a.market_cap_usd), totalReserveUsd: num(a.total_reserve_in_usd), volume24hUsd: num(a.volume_usd?.h24) };
  }

  /**
   * Long-tail discovery cohort: Meteora DLMM pools whose CoinGecko-reported
   * reserves lie in [minReserve, maxReserve]. Uses the pro megafilter when
   * available, otherwise pages through the dex pool list.
   */
  async discoverCohort(opts: { minReserve: number; maxReserve: number; limit: number; maxPages?: number; includeMajors?: boolean }) {
    const keep = (p: PoolSummary) => opts.includeMajors || !MAJOR_MINTS.has(p.baseToken);
    const out: PoolSummary[] = [];
    const seen = new Set<string>();
    const tier = await this.getTier();
    if (tier === "pro") {
      try {
        for (let page = 1; page <= (opts.maxPages ?? 5) && out.length < opts.limit; page++) {
          const j = await this.get("/pools/megafilter", {
            networks: "solana", dexes: "meteora", page, sort: "h24_volume_usd_desc",
            reserve_in_usd_min: opts.minReserve, reserve_in_usd_max: opts.maxReserve, include: "base_token,quote_token",
          });
          const pools = CoinGecko.parsePools(j);
          if (!pools.length) break;
          for (const p of pools) if (!seen.has(p.address) && keep(p)) { seen.add(p.address); out.push(p); }
        }
        if (out.length) return out.slice(0, opts.limit);
      } catch (e) {
        console.warn("[coingecko] megafilter unavailable, falling back:", (e as Error).message);
      }
    }
    const pages = opts.maxPages ?? (tier === "pro" ? 10 : 3);
    for (let page = 1; page <= pages && out.length < opts.limit; page++) {
      const pools = await this.meteoraPools(page);
      if (!pools.length) break;
      for (const p of pools) {
        if (seen.has(p.address)) continue;
        seen.add(p.address);
        if (keep(p) && p.reserveUsd !== null && p.reserveUsd >= opts.minReserve && p.reserveUsd <= opts.maxReserve) out.push(p);
      }
    }
    return out.slice(0, opts.limit);
  }
}
