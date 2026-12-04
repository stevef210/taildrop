/**
 * Post text for one TailFact: a hook line with the coin, the one best stat, the coin address, the
 * scenario, and a link that opens the pool page in its current state (labeled so, since the fact comes from
 * an earlier collector read). Every number comes from the fact's own `values` (the same figures as its
 * headline), and each template keeps the fact's caveats: the sale and tolerance, "exact worst case under the
 * modeled withdrawal assumptions" (the engine solves a worst case; it does not list coalitions), "not a
 * forecast", "not a claim about who controls it".
 *
 * A symbol that names a well-known asset or company (BTC, OPENAI, ...) gets a disambiguation line unless the
 * token's CoinGecko asset tag confirms it (src/xpost/disambiguate.ts), and loses its cashtag.
 *
 * Length is X's weighted length (twitter-text v3): most Latin characters count 1, other characters 2,
 * every URL 23, limit 280.
 */
import { fmtUsd, fmtPct, fmtTimes, fmtUtc, fmtSpan, shortAddr, type TailFact } from "../tailfacts.js";
import type { AssetTag } from "../asset-kind.js";
import { disambiguate } from "./disambiguate.js";

export const X_MAX = 280;
export const X_URL = 23;

/** twitter-text v3 weights: these code point ranges count 1, everything else 2 */
const LIGHT: Array<[number, number]> = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
/** a token X would turn into a link (scheme, or domain-like name.tld) */
const URL_RE = /\b(?:https?:\/\/\S+|[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|xyz|app|fun|ai|co|me|gg|so|dev|finance|exchange|trade|market|money|cash|meme|sol)\b\S*)/gi;

/** X's weighted length of a post (URLs count 23). */
export function weightedLength(text: string): number {
  const s = text.normalize("NFC");
  let urls = 0;
  const rest = s.replace(URL_RE, () => { urls++; return ""; });
  let w = 0;
  for (const ch of rest) {
    const cp = ch.codePointAt(0)!;
    w += LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2;
  }
  return w + urls * X_URL;
}

export const hasUrl = (text: string) => { URL_RE.lastIndex = 0; const r = URL_RE.test(text); URL_RE.lastIndex = 0; return r; };

/**
 * "$HYPE" when X would make it a cashtag (1–6 letters), else the bare symbol. `plain`: never a cashtag
 * (a symbol that collides with a well-known asset would be linked by X to that asset's cashtag page).
 */
export function cashtag(sym: string, plain = false): string {
  return !plain && /^[A-Za-z]{1,6}$/.test(sym) ? `$${sym}` : sym;
}

/** the phrase every "exact" claim carries: a worst case solved under the model, not an enumeration */
export const EXACT_UNDER_MODEL = "exact worst case under the modeled withdrawal assumptions";

export function pairOf(name: string): { sold: string; quote: string } {
  const [a, b] = name.split("/").map((s) => s.trim());
  return { sold: a || "token", quote: b || "" };
}

export type LinkMode = "share" | "hash" | "none";

/**
 * The link in a post. "share": /p/<pool>?… on the site, which serves an og:image for this pool and then
 * opens the pool page at the fact's evidence hash; "hash": the pool page hash directly (as "Copy for X");
 * "none": no link (X charges far more for a post with a URL, see docs/X_AUTOPOST.md).
 */
export function postUrl(f: TailFact, origin: string, mode: LinkMode): string | null {
  const o = origin.replace(/\/$/, "");
  if (mode === "none") return null;
  if (mode === "hash") return `${o}/${f.evidence.hash}`;
  const m = /^#\/pool\/([^?]+)\?(.*)$/.exec(f.evidence.hash);
  return m ? `${o}/p/${m[1]}?${m[2]}` : `${o}/${f.evidence.hash}`;
}

export interface PostContext {
  /** the sold token's mint, when known; otherwise the pool address is shown */
  mint?: string | null;
  /** the sold token's asset tag (src/asset-kind.ts); undefined or null = not looked up */
  tag?: AssetTag | null;
  origin: string;
  link: LinkMode;
}

/** label of the link line: the link opens the pool now, not the read the fact came from */
export const LINK_LABEL = "Current state:";

interface Parts { hook: string; stats: string[]; /** disambiguation line, never dropped */ note: string | null }

const v = (f: TailFact, k: string) => (typeof f.values[k] === "number" ? (f.values[k] as number) : null);

/** The hook and the stat lines for each type. Only the fact's own values are used. */
export function parts(f: TailFact, tag?: AssetTag | null): Parts {
  const d = disambiguate(pairOf(f.name).sold, tag);
  return { ...typeParts(f, d !== null), note: d ? `${d.line}.` : null };
}

function typeParts(f: TailFact, plain: boolean): Omit<Parts, "note"> {
  const { sold, quote } = pairOf(f.name);
  const T = cashtag(sold, plain);
  const S = fmtUsd(f.scenario.sizeUsd), E = fmtPct(f.scenario.eps);
  switch (f.type) {
    case "single-withdrawal": {
      const D = v(f, "depthUsd"), W1 = v(f, "worst1Usd");
      return {
        hook: `One LP wallet can stop a ${S} ${T} sale.`,
        stats: [
          `${sold}/${quote}: with every LP present it takes sales up to ${fmtUsd(D)} within a ${E} average discount. After its worst single withdrawal: ${fmtUsd(W1)}.`,
          `Exit Quorum: 1.`,
        ],
      };
    }
    case "reserve-gap": {
      const R = v(f, "reserveUsd"), D = v(f, "depthUsd"), rho = v(f, "depthShare");
      return {
        hook: `${T} shows ${fmtUsd(R)} in reserves. The largest sale that stays within a ${E} average discount: ${fmtUsd(D)}.`,
        stats: [`That's ${fmtPct(rho)} of the reported reserve (${sold}/${quote}, reserve per CoinGecko).`],
      };
    }
    case "benchmark-decision": {
      const Q = v(f, "quorum"), lp = f.values.largestLpQ, kMax = v(f, "largestLpKMax");
      return lp === null
        ? {
          hook: `Largest-LP stress test: no break within ${kMax} withdrawals for a ${S} ${T} sale. Exact worst case: ${Q} stop it.`,
          stats: [`Exit Quorum ${Q}: the ${EXACT_UNDER_MODEL} (${sold}/${quote}, within a ${E} average discount).`],
        }
        : {
          hook: `Largest-LP stress test: ${lp} LP withdrawals stop a ${S} ${T} sale. Exact worst case: ${Q}.`,
          stats: [`Exit Quorum ${Q}: the ${EXACT_UNDER_MODEL} (${sold}/${quote}, within a ${E} average discount).`],
        };
    }
    case "withdrawal-tolerance": {
      const Q = f.values.quorum, kept = v(f, "keptShare"), D = v(f, "depthUsd"), W1 = v(f, "worst1Usd");
      if (Q === null) return {
        hook: `No combination of LP withdrawals stops a ${S} ${T} sale within ${E}: locked liquidity covers it on its own.`,
        stats: [`Exit Quorum: unbounded in every attribution scenario (${sold}/${quote}). Locks expire.`],
      };
      if (typeof Q === "number" && Q >= 11) return {
        hook: `It takes ${Q} LP withdrawals to stop a ${S} ${T} sale.`,
        stats: [`The sale stays within a ${E} average discount after any ${Q - 1} (${sold}/${quote}, ${EXACT_UNDER_MODEL}).`],
      };
      return {
        hook: `${T} keeps ${fmtPct(kept)} of its executable depth after the worst single LP withdrawal.`,
        stats: [`${fmtUsd(W1)} of ${fmtUsd(D)} within a ${E} average discount (${sold}/${quote}).`],
      };
    }
    case "peer-outlier": {
      const W1 = v(f, "worst1Usd")!, med = v(f, "peerMedianUsd")!, n = v(f, "peers");
      const low = W1 < med;
      const ratio = low ? med / Math.max(W1, 1e-9) : W1 / med;
      return {
        hook: low
          ? `${T} keeps ${fmtUsd(W1)} of executable depth after its worst LP withdrawal. ${n} pools with similar reserves: median ${fmtUsd(med)}.`
          : `${T} keeps ${fmtUsd(W1)} of executable depth after its worst LP withdrawal, ${fmtTimes(ratio)} the median of ${n} pools with similar reserves.`,
        stats: [`${low ? `${fmtTimes(ratio)} less than comparable reserves suggest` : `Their median: ${fmtUsd(med)}`} (${sold}/${quote}, ${S} sale within ${E}).`],
      };
    }
    case "concentration-paradox": {
      const kept = v(f, "keptShare")!, W1 = v(f, "worst1Usd")!, pk = v(f, "peerKeptShare")!, pW = v(f, "peerWorst1Usd")!;
      const peer = f.peers?.[0]?.name ?? "a peer pool";
      return {
        hook: `${T} loses ${fmtPct(1 - kept)} of its executable depth to its worst LP withdrawal, and still keeps ${fmtTimes(W1 / pW)} more than ${peer}, which keeps ${fmtPct(pk)}.`,
        stats: [`${fmtUsd(W1)} vs ${fmtUsd(pW)} left for a ${S} sale within ${E}.`],
      };
    }
    case "hidden-dependency": {
      const N1 = v(f, "naive1Usd"), W1 = v(f, "worst1Usd");
      return {
        hook: `In ${T}, the worst single LP withdrawal is not the largest LP.`,
        stats: [`Largest LP out: ${fmtUsd(N1)} still sells within ${E}. Worst single withdrawal, by a different wallet: ${fmtUsd(W1)} (${sold}/${quote}).`],
      };
    }
    case "shared-lifeline": {
      const n = v(f, "otherPools"), m = String(f.values.member ?? ""), D = v(f, "depthUsd"), W1 = v(f, "worst1Usd");
      const share = D !== null && W1 !== null && D > 0 ? fmtPct(1 - W1 / D) : null;
      return {
        hook: `One LP wallet is the worst single withdrawal in ${(n ?? 0) + 1} pools of the same scan, ${T} among them.`,
        stats: [`Wallet ${shortAddr(m)}${share ? `; in ${sold}/${quote} its exit removes ${share} of the depth sellable within ${E}` : ` (${S} sale within ${E})`}. A shared address, not a claim about who controls it.`],
      };
    }
    case "expiry-cliff": {
      const at = v(f, "atSec"), qa = f.values.quorumAfter, qn = f.values.quorumNow;
      return {
        hook: `Locked ${T} liquidity releases ${fmtUtc(at)}. Holding prices at this read, Exit Quorum for a ${S} sale goes from ${qn ?? "unbounded"} to ${qa ?? "unbounded"}.`,
        stats: [`Not a forecast: only the lock state changes in the recomputation (${sold}/${quote}, within ${E}).`],
      };
    }
    case "value-depth-divergence": {
      const a = v(f, "dDepth")!, b = v(f, "dValue")!, mins = v(f, "minutes") ?? 0;
      const sg = (x: number) => (x >= 0 ? "+" : "-") + fmtPct(Math.abs(x));
      return {
        hook: `Over ${fmtSpan(mins)}, ${T}'s executable depth moved ${sg(a)} while its ${f.values.valueBasis === "reported" ? "reported reserve" : "on-chain pool value"} moved ${sg(b)}.`,
        stats: [`This states what moved, not why (${sold}/${quote}, ${S} sale within ${E}).`],
      };
    }
    default:
      return { hook: `${T}: ${f.headline}`, stats: [] };
  }
}

export interface ComposedPost {
  text: string;
  length: number;
  url: string | null;
  /** X's pay-per-use price for this create request (with a URL it is far higher) */
  priceUsd: number;
}

/** X pay-per-use prices for POST /2/tweets (docs.x.com/x-api/getting-started/pricing, read 2026-12-04) */
export const X_PRICE = { post: 0.015, postWithUrl: 0.2 };

/** In "none" link mode the post points to the profile instead (a URL in the text would cost $0.20). */
export const NO_LINK_LINE = "Current pool state and method: link in bio";

/**
 * Builds the post and fits it in 280 weighted characters. Dropped in this order until it fits: the
 * "link in bio" line (no-link mode), the scenario line, the second stat line, the full coin address
 * (shortened instead), the first stat line. The hook alone always fits (a fallback cuts at a word).
 */
export function composePost(f: TailFact, ctx: PostContext): ComposedPost {
  const p = parts(f, ctx.tag);
  const url = postUrl(f, ctx.origin, ctx.link);
  const head = p.note ? [p.hook, p.note] : [p.hook];
  const linkLine = url ? `${LINK_LABEL} ${url}` : null;
  const addrFull = ctx.mint ? `CA: ${ctx.mint}` : `Pool: ${f.pool}`;
  const addrShort = ctx.mint ? `CA: ${shortAddr(ctx.mint)}` : `Pool: ${shortAddr(f.pool)}`;
  const scen = `Sell ${fmtUsd(f.scenario.sizeUsd)} within ${fmtPct(f.scenario.eps)} avg discount · Solana state ${fmtUtc(f.scenario.at)}`;
  const build = (stats: string[], addr: string, withScen: boolean, bio = false) =>
    [...head, "", ...stats, ...(stats.length ? [""] : []), addr, ...(withScen ? [scen] : []), ...(linkLine ? [linkLine] : bio ? [NO_LINK_LINE] : [])].join("\n");
  // when even the first stat line does not fit, the sale and tolerance still go out on a line of their own
  const scenShort = `${fmtUsd(f.scenario.sizeUsd)} sale within ${fmtPct(f.scenario.eps)} avg. discount`;
  const s1 = p.stats.slice(0, 1);
  const tries = [
    ...(url ? [] : [build(p.stats, addrFull, true, true), build(p.stats, addrFull, false, true), build(s1, addrFull, false, true)]),
    build(p.stats, addrFull, true),
    build(p.stats, addrFull, false),
    build(s1, addrFull, false),
    build(s1, addrShort, false),
    build([scenShort], addrFull, false),
    build([scenShort], addrShort, false),
    build([], addrFull, false),
    build([], addrShort, false),
  ];
  let text = tries.find((t) => weightedLength(t) <= X_MAX);
  if (!text) {
    const tail = [...(p.note ? ["", p.note] : []), "", scenShort, addrShort, ...(linkLine ? [linkLine] : [])].join("\n");
    let hook = p.hook;
    while (hook.length > 20 && weightedLength(`${hook}…${tail}`) > X_MAX) hook = hook.replace(/\s+\S*$/, "");
    text = `${hook}…${tail}`;
  }
  return { text, length: weightedLength(text), url, priceUsd: hasUrl(text) ? X_PRICE.postWithUrl : X_PRICE.post };
}
