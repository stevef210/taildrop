/**
 * CoinGecko data retention for committed files (recorded pools, collector tables), applied when they are served.
 *
 * CoinGecko API Terms (version of 5 Sept 2025): cached Data must be refreshed "at least every 24 hours" (6.1.1),
 * and Data may not be redistributed (4.1.6, 6.2). The live paths already keep CoinGecko responses at most 24 h
 * (src/data/coingecko.ts, the ticker). Committed files are different: a recording or a collector table read on
 * Dec 3 would otherwise be served for as long as the build runs.
 *
 * Rule: a CoinGecko value shown as CoinGecko reported it (reserve, volume, price change, FDV, market cap, trade
 * counts, GT score, holder counts and distribution, top holders with their USD value, CEX/DEX tickers, the
 * indexed pool balances, the venue list's market fields) is served only while its read is under 24 h old. After
 * that it is withheld and the response says why. TailDrop's own results stay: exit depth, Q, curves, coalitions,
 * certificates, ratios and shares computed by TailDrop (a venue's reserve share, how far two reserves are apart),
 * trade-size percentiles and volatility computed from CoinGecko trades and OHLCV,
 * and the USD prices a result was computed at (the sale size in tokens depends on them, and the certificate binds them).
 *
 * The committed files are not changed; only what is served. Set COINGECKO_RETENTION=off to serve them as committed.
 */
import { passportDigest } from "./passport.js";

export const CG_MAX_AGE_MS = 24 * 60 * 60_000;
export const WITHHELD = "CoinGecko data older than 24 h is not served (CoinGecko API Terms 6.1.1). Analyze the pool live for current values.";

/** whether retention is enforced (default on) */
export const retentionOn = (env: NodeJS.ProcessEnv = process.env) => (env.COINGECKO_RETENTION ?? "").toLowerCase() !== "off";

/** a CoinGecko read at `at` (ISO) is past retention at `now`; an unknown time counts as expired */
export function cgExpired(at: string | null | undefined, now: number): boolean {
  const t = at ? Date.parse(at) : NaN;
  return !Number.isFinite(t) || now - t >= CG_MAX_AGE_MS;
}

type J = Record<string, any>;
const isObj = (x: unknown): x is J => typeof x === "object" && x !== null && !Array.isArray(x);
const withheld = () => ({ error: WITHHELD });

/** CoinGecko pool record: keep identity (address, name, dex, tokens, symbols), withhold every market figure */
const MARKET_FIELDS = ["reserveUsd", "volume24hUsd", "baseTokenPriceUsd", "quoteTokenPriceUsd", "priceChange24h", "createdAt", "fdvUsd", "marketCapUsd", "transactions24h"] as const;
export function redactPoolRecord<T extends J | null | undefined>(p: T): T {
  if (!isObj(p)) return p;
  const out: J = { ...p };
  for (const k of MARKET_FIELDS) if (k in out) out[k] = null;
  if ("ext" in out) out.ext = null;
  return out as T;
}

/**
 * One recorded file (examples/<dir>/<name>.json) as served once its CoinGecko read is past retention.
 * Files without CoinGecko figures (architect, certificate, wallets, series, manifest) come back unchanged.
 */
export function redactRecorded(name: string, body: J): J {
  const b: J = structuredClone(body);
  switch (name) {
    case "pool":
      if (isObj(b.market)) b.market.coingecko = redactPoolRecord(b.market.coingecko);
      break;
    case "context":
      // raw or near-raw sections: token record and GT score, top holders with USD values, holder trend, tickers, indexed balances
      for (const k of ["risk", "pressure", "holdersTrend", "otherExits", "composition"]) if (k in b) b[k] = withheld();
      if (isObj(b.flow) && isObj(b.flow.buySell24h)) b.flow.buySell24h = { buy: null, sell: null };
      if (isObj(b.volatility) && "lastClose" in b.volatility) b.volatility.lastClose = null;
      b.retention = WITHHELD;
      break;
    case "venues":
      if ("totalReserveUsd" in b) b.totalReserveUsd = null;
      if (Array.isArray(b.pools)) b.pools = b.pools.map(redactPoolRecord);
      b.retention = WITHHELD;
      break;
    case "token":
      if (Array.isArray(b.venues)) b.venues = b.venues.map((v: J) => (isObj(v) && "reserveUsd" in v ? { ...v, reserveUsd: null } : v));
      break;
    case "changes":
      if ("reportedNow" in b) b.reportedNow = null;
      if (isObj(b.from) && "reported" in b.from) b.from.reported = null;
      if (Array.isArray(b.available)) b.available = b.available.map((a: J) => (isObj(a) && "reported" in a ? { ...a, reported: null } : a));
      b.retention = WITHHELD;
      break;
    case "passport":
      if ("reported" in b) b.reported = null;
      if (isObj(b.venueCoverage) && "totalReserveUsd" in b.venueCoverage) b.venueCoverage.totalReserveUsd = null;
      // the digest anchors the document as served: recompute it for the withheld version
      if (typeof b.digest === "string") b.digest = passportDigest(b);
      break;
  }
  return b;
}

/** reports/panel-latest.json as served: CoinGecko reserves withheld once the cycle is past retention */
export function redactPanel<P extends { cycle: string; pools: Array<{ reserveUsd?: number | null }> }>(panel: P, now: number): P & { reserveWithheld?: string } {
  if (!cgExpired(panel.cycle, now)) return panel;
  return { ...panel, pools: panel.pools.map((p) => ({ ...p, reserveUsd: null })), reserveWithheld: WITHHELD };
}

/**
 * /api/featured's pair (reports/matched-markets.json) as served: the two CoinGecko reserves are replaced, once the
 * cycle is past retention, by how far apart they were (a TailDrop comparison, not a CoinGecko figure).
 */
export function redactFeaturedPair<S extends { reserve?: number | null }>(pair: { fragile: S; resilient: S } | null, cycle: string, now: number) {
  if (!pair) return pair;
  const a = pair.fragile.reserve, b = pair.resilient.reserve;
  const reserveGap = typeof a === "number" && typeof b === "number" && Math.max(a, b) > 0 ? Math.abs(a - b) / Math.max(a, b) : null;
  if (!cgExpired(cycle, now)) return { ...pair, reserveGap };
  return { ...pair, fragile: { ...pair.fragile, reserve: null }, resilient: { ...pair.resilient, reserve: null }, reserveGap, reserveWithheld: WITHHELD };
}

/**
 * A discovery (src/discovery.ts) as served: its "CoinGecko reserve" evidence (wherever a { label, value } item names
 * CoinGecko) is withheld once the recording's CoinGecko read is past retention. Peer statistics stay: they are TailDrop's.
 */
export function redactDiscovery<D>(d: D): D {
  const money = String.raw`\$[0-9][0-9.,]*[KMB]?`;
  const text = (s: string) => s
    // "CoinGecko reports $213.9K in reserves; the largest …" → "The largest …"
    .replace(new RegExp(String.raw`CoinGecko reports ${money} in reserves?; (\w)`, "g"), (_m, c: string) => c.toUpperCase())
    // the peer band names the reserve (½× to 2×): keep the rule, not the figures
    .replace(new RegExp(String.raw`with reserve ${money}–${money}`, "g"), "with reserve within a factor of 2 of this pool's");
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") return text(x);
    if (Array.isArray(x)) return x.map(walk);
    if (!isObj(x)) return x;
    if (typeof x.label === "string" && "value" in x && /coingecko/i.test(x.label)) return { ...x, value: "withheld (CoinGecko data over 24 h old)" };
    const out: J = {};
    for (const [k, v] of Object.entries(x)) out[k] = walk(v);
    return out;
  };
  return walk(d) as D;
}
