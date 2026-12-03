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
  reserveUsd: number | null;
  volume24hUsd: number | null;
  baseTokenPriceUsd: number | null;
  quoteTokenPriceUsd: number | null;
  priceChange24h: number | null;
  createdAt: string | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  transactions24h: number | null;
}

const BASES: Record<Tier, string> = {
  pro: "https://pro-api.coingecko.com/api/v3/onchain",
  demo: "https://api.coingecko.com/api/v3/onchain",
  public: "https://api.geckoterminal.com/api/v2",
};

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

const num = (x: unknown) => (x === null || x === undefined || x === "" ? null : Number(x));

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

  async getTier(): Promise<Tier> {
    if (this.tier) return this.tier;
    for (const t of ["pro", "demo"] as const) {
      const res = await fetch(`${BASES[t]}/networks?page=1`, { headers: this.headers(t) });
      this.calls++;
      if (res.ok) return (this.tier = t);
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

  async get(path: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
    const tier = await this.getTier();
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    const url = `${BASES[tier]}${path}${qs.size ? `?${qs}` : ""}`;
    const hit = this.cache.get(url) ?? this.diskGet(url);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.data;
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
      if (!res.ok) throw new Error(`CoinGecko ${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      const entry = { at: Date.now(), data };
      this.cache.set(url, entry);
      this.diskPut(url, entry);
      return data;
    }
    // Serve stale data rather than failing outright, and say so in logs.
    if (hit) {
      console.warn(`[coingecko] rate limited, serving cached response from ${new Date(hit.at).toISOString()} for ${path}`);
      return hit.data;
    }
    throw new Error(`CoinGecko rate limited (${tier} tier): ${path}. Add COINGECKO_API_KEY to .env for higher limits.`);
  }

  private diskKey(url: string) {
    // never include the API key in the cache key file name (it is not in the URL anyway)
    return path.join(this.cacheDir, crypto.createHash("sha1").update(url).digest("hex") + ".json");
  }
  private diskGet(url: string): { at: number; data: any } | undefined {
    try {
      const e = JSON.parse(fs.readFileSync(this.diskKey(url), "utf8"));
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
        reserveUsd: num(a.reserve_in_usd),
        volume24hUsd: num(a.volume_usd?.h24),
        baseTokenPriceUsd: num(a.base_token_price_usd),
        quoteTokenPriceUsd: num(a.quote_token_price_usd),
        priceChange24h: num(a.price_change_percentage?.h24),
        createdAt: a.pool_created_at ?? null,
        fdvUsd: num(a.fdv_usd),
        marketCapUsd: num(a.market_cap_usd),
        transactions24h: a.transactions?.h24 ? Number(a.transactions.h24.buys ?? 0) + Number(a.transactions.h24.sells ?? 0) : null,
      } satisfies PoolSummary;
    });
  }

  /** Meteora DLMM pools on Solana ("meteora" is the DLMM dex id on CoinGecko onchain). */
  async meteoraPools(page = 1, sort: "h24_volume_usd_desc" | "h24_tx_count_desc" = "h24_volume_usd_desc") {
    return CoinGecko.parsePools(await this.get("/networks/solana/dexes/meteora/pools", { page, sort, include: "base_token,quote_token" }));
  }

  async pool(address: string) {
    const pools = CoinGecko.parsePools(await this.get(`/networks/solana/pools/${address}`, { include: "base_token,quote_token" }).then((j) => ({ ...j, data: [j.data] })));
    return pools[0] ?? null;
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
