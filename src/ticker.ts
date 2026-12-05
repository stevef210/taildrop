/**
 * TailDrop ticker: the paged bottom line on every page. One short line per TailFact (at most
 * TICKER_MAX characters, built from the fact's own values, never by cutting its headline), plus
 * CoinGecko market context for the pool (base token price, 24 h change, pool volume).
 *
 * Pure: no I/O. The server (GET /api/ticker) supplies the facts from reports/panel-latest.json and
 * the market rows from one cached CoinGecko call; web/src/Ticker.tsx renders the result.
 */
import { fmtPct, fmtUsd, type FactType, type TailFact } from "./tailfacts.js";

export const TICKER_VERSION = 1;
/** longest line the bar shows, pool name included */
export const TICKER_MAX = 64;
/** pools (one fact each) the bar pages through */
export const TICKER_ITEMS = 16;

/** short label shown before the line on wide screens */
export const TICKER_KICKER: Record<FactType, string> = {
  "reserve-gap": "Reserve gap",
  "hidden-dependency": "Hidden dependency",
  "concentration-paradox": "Concentrated, deeper",
  "single-withdrawal": "One exit stops it",
  "withdrawal-tolerance": "Tolerance",
  "shared-lifeline": "Shared wallet",
  "cheap-fix": "Cheap fix",
  "expensive-fix": "Costly fix",
  "expiry-cliff": "Lock expiry",
  "benchmark-decision": "Stress test misses",
  "fragile-threshold": "Near a threshold",
  "peer-outlier": "Outlier",
  "value-depth-divergence": "Value vs depth",
  "silent-collapse": "Silent collapse",
  "invisible-improvement": "Quiet improvement",
  "fleeting-depth": "Fleeting depth",
  "persistent-quorum": "Held every read",
};

/**
 * The price chip's freshness, by the viewer's clock (web/src/Ticker.tsx): a client that fails to poll
 * keeps its last body, so the label must age with marketAt rather than say "Live" forever.
 * "live" under LIVE_MS, "aged" (shown with its time) under STALE_MS, else "stale"; no time is stale.
 */
export const LIVE_MS = 15 * 60_000;
export const STALE_MS = 60 * 60_000;
export type PriceFreshness = "live" | "aged" | "stale";
export function priceFreshness(at: string | null, now: number): PriceFreshness {
  const t = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return "stale";
  const age = now - t;
  return age < LIVE_MS ? "live" : age < STALE_MS ? "aged" : "stale";
}

export interface TickerMarket {
  /** base token symbol as CoinGecko lists it */
  symbol: string | null;
  priceUsd: number | null;
  /** 24 h price change, percent (5.2 = +5.2 %) */
  change24hPct: number | null;
  volume24hUsd: number | null;
  /** the symbol names a well-known asset the token is not (src/xpost/disambiguate.ts), e.g. "not Bitcoin" */
  notAsset?: string | null;
}

export interface TickerItem {
  pool: string;
  name: string;
  type: FactType;
  kicker: string;
  /** "tOpenAI / USDC · Q 1 · one wallet: $60.8K → $0" */
  text: string;
  /** the fact's full sentence, for the tooltip and screen readers */
  headline: string;
  /** pool-page link that opens the fact's evidence tab */
  hash: string;
  market: TickerMarket | null;
}

export interface TickerBody {
  version: number;
  /** collector cycle the facts come from (Recorded) */
  cycle: string | null;
  sizeUsd: number | null;
  eps: number | null;
  /** when the market rows were fetched from CoinGecko (Live); null when there are none */
  marketAt: string | null;
  items: TickerItem[];
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const num = (x: unknown) => (isNum(x) ? x : null);
const usd = (x: unknown) => fmtUsd(num(x));
const q = (x: unknown) => (x === null ? "∞" : isNum(x) ? String(x) : "–");
const signed = (x: unknown) => (isNum(x) ? `${x >= 0 ? "+" : "−"}${fmtPct(Math.abs(x))}` : "–");

/** Candidate endings for the line, best first; the first that fits next to the pool name wins. */
function rests(f: TailFact): string[] {
  const v = f.values;
  const eps = fmtPct(f.scenario.eps);
  switch (f.type) {
    case "reserve-gap":
      return [`${usd(v.reserveUsd)} reserve, ${usd(v.depthUsd)} sellable within ${eps}`, `${usd(v.reserveUsd)} reserve, ${usd(v.depthUsd)} sellable`];
    case "hidden-dependency":
      return [`largest LP leaves ${usd(v.naive1Usd)}, worst exit ${usd(v.worst1Usd)}`, `worst exit leaves ${usd(v.worst1Usd)}`];
    case "concentration-paradox": {
      const peer = f.peers?.[0]?.name;
      const ratio = isNum(v.worst1Usd) && isNum(v.peerWorst1Usd) && v.peerWorst1Usd > 0 ? v.worst1Usd / v.peerWorst1Usd : null;
      return [
        ...(peer ? [`worst exit leaves ${usd(v.worst1Usd)} vs ${usd(v.peerWorst1Usd)} at ${peer}`] : []),
        ...(ratio !== null && ratio >= 1.05 ? [`worst exit leaves ${usd(v.worst1Usd)}, ${ratio.toFixed(1)}× its peer`] : []),
        `worst exit still leaves ${usd(v.worst1Usd)}`,
      ];
    }
    case "single-withdrawal":
      return [`Q 1 · one wallet: ${usd(v.depthUsd)} → ${usd(v.worst1Usd)}`];
    case "withdrawal-tolerance":
      if (v.quorum === null) return [`no set of withdrawals stops the ${fmtUsd(f.scenario.sizeUsd)} sale`, `no withdrawals stop the sale`];
      if (isNum(v.quorum)) return [`Q ${v.quorum} · survives any ${v.quorum - 1} exit${v.quorum === 2 ? "" : "s"}`];
      return [`keeps ${fmtPct(num(v.keptShare))} of depth after the worst exit`];
    case "shared-lifeline":
      return [`same worst-exit wallet in ${isNum(v.otherPools) ? v.otherPools + 1 : "several"} pools`];
    case "cheap-fix":
      return [`${usd(v.costUsd)} protected liquidity lifts Q ${q(v.quorumBefore)} → ${q(v.quorumAfter)}`, `${usd(v.costUsd)} lifts Q ${q(v.quorumBefore)} → ${q(v.quorumAfter)}`];
    case "expensive-fix":
      if (v.status === "infeasible") return [`no protected liquidity fixes the exit`];
      return [`${usd(v.costUsd)} to lift Q ${q(v.quorumBefore)} → ${q(v.quorumAfter)}`];
    case "expiry-cliff":
      return [`when locks release, Q ${q(v.quorumNow)} → ${q(v.quorumAfter)}`, `locks release: Q ${q(v.quorumNow)} → ${q(v.quorumAfter)}`];
    case "benchmark-decision":
      return [`Q ${q(v.quorum)}, stress test says ${v.largestLpQ === null ? `> ${q(v.largestLpKMax)}` : q(v.largestLpQ)}`];
    case "fragile-threshold":
      return [`Q ${q(v.quorum)} is ${fmtPct(num(v.margin))} from changing`];
    case "peer-outlier":
      return [`keeps ${usd(v.worst1Usd)} after worst exit; peers ${usd(v.peerMedianUsd)}`, `worst exit leaves ${usd(v.worst1Usd)}, peers ${usd(v.peerMedianUsd)}`];
    case "value-depth-divergence":
      return [`depth ${signed(v.dDepth)}, reported value ${signed(v.dValue)}`, `depth ${signed(v.dDepth)}, value ${signed(v.dValue)}`];
    case "silent-collapse":
      return [`depth ${usd(v.depthBeforeUsd)} → ${usd(v.depthAfterUsd)}, reserve flat`];
    case "invisible-improvement":
      return [`depth ${usd(v.depthBeforeUsd)} → ${usd(v.depthAfterUsd)}, reserve flat`];
    case "fleeting-depth":
      return [`depth swings, reserve steady over ${isNum(v.reads) ? v.reads : "several"} reads`, `depth swings, reserve steady`];
    case "persistent-quorum":
      return [`Q ≥ ${q(v.minQuorum)} in all ${isNum(v.reads) ? v.reads : ""} reads`.replace("  ", " ")];
    default:
      return [TICKER_KICKER[f.type as FactType] ?? f.kicker];
  }
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…`);

/**
 * One ticker line for a fact, at most `max` characters. The pool's name gives way first: the full
 * pair with the best ending, then the pair with a shorter ending, then the sold token alone
 * ("tOpenAI"), and only then the sold token cut with an ellipsis.
 */
export function tickerLine(f: TailFact, max = TICKER_MAX): string {
  const sep = " · ";
  const endings = rests(f);
  const sold = f.name.split(" / ")[0].trim();
  for (const name of [f.name, sold]) {
    for (const rest of endings) if (name.length + sep.length + rest.length <= max) return `${name}${sep}${rest}`;
  }
  const rest = endings.reduce((a, b) => (b.length < a.length ? b : a));
  const room = max - sep.length - rest.length;
  return room >= 5 ? `${clip(sold, room)}${sep}${rest}` : clip(`${sold}${sep}${rest}`, max);
}

/** Pools whose market rows the ticker needs: one per item, in feed order. */
export const tickerPools = (facts: TailFact[], limit = TICKER_ITEMS) => [...new Set(facts.map((f) => f.pool))].slice(0, limit);

/** The bar's items: the first fact per pool (facts come best first from cohortFacts), with market rows joined by pool. */
export function tickerItems(facts: TailFact[], market: Map<string, TickerMarket> | null, limit = TICKER_ITEMS): TickerItem[] {
  const seen = new Set<string>();
  const out: TickerItem[] = [];
  for (const f of facts) {
    if (seen.has(f.pool)) continue;
    seen.add(f.pool);
    out.push({
      pool: f.pool, name: f.name, type: f.type,
      kicker: TICKER_KICKER[f.type] ?? f.kicker,
      text: tickerLine(f), headline: f.headline, hash: f.evidence.hash,
      market: market?.get(f.pool) ?? null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** CoinGecko onchain pool rows (CoinGecko.poolsMulti) to market rows keyed by pool address. */
export function marketFromPools(rows: Array<{ address: string; baseSymbol?: string | null; baseTokenPriceUsd: number | null; priceChange24h: number | null; volume24hUsd: number | null }>): Map<string, TickerMarket> {
  const m = new Map<string, TickerMarket>();
  for (const r of rows) {
    if (!r?.address) continue;
    m.set(r.address, { symbol: r.baseSymbol ?? null, priceUsd: num(r.baseTokenPriceUsd), change24hPct: num(r.priceChange24h), volume24hUsd: num(r.volume24hUsd) });
  }
  return m;
}
