/**
 * Jupiter public quote API client, and "routed depth": the largest sale of a token that Jupiter's
 * router can fill within an average discount ε of a small-size reference price.
 *
 *   GET https://lite-api.jup.ag/swap/v1/quote
 *     ?inputMint&outputMint&amount (raw units)&slippageBps[&dexes=Label,..][&excludeDexes=..][&onlyDirectRoutes=true]
 *   → { inAmount, outAmount (strings, raw), priceImpactPct, routePlan: [{ swapInfo: { label, ammKey, inputMint,
 *        outputMint, inAmount, outAmount }, percent }], contextSlot, swapUsdValue, ... }
 *   400 { error: "No routes found", errorCode: "NO_ROUTES_FOUND" } when nothing can fill the request.
 *   GET /swap/v1/program-id-to-label → { [programId]: label }   (DLMM: LBUZKhRx… → "Meteora DLMM")
 *   GET /tokens/v2/search?query=<mint,mint,..> → [{ id, symbol, decimals, usdPrice, ... }]
 *
 * The client is polite: one request at a time, at least `minIntervalMs` apart, retries 429 / 5xx /
 * network errors with backoff (honouring Retry-After), and times out each request.
 *
 * routedDepth() is pure apart from the quote function it is given, so it is unit-tested with a mock.
 */

export const JUPITER_BASE = "https://lite-api.jup.ag";
export const DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
/** Jupiter's label for the DLMM program above (checked against /program-id-to-label at run time) */
export const DLMM_LABEL = "Meteora DLMM";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** the largest raw amount the quote API accepts (u64) */
const U64_MAX = (1n << 64n) - 1n;

export interface RouteLeg {
  label: string;
  ammKey: string;
  inputMint: string;
  outputMint: string;
  inAmount: bigint;
  outAmount: bigint;
  percent: number | null;
}

export interface Quote {
  inAmount: bigint;
  outAmount: bigint;
  priceImpactPct: number | null;
  /** Jupiter's USD value of the input (amount × its price), when given */
  swapUsdValue: number | null;
  contextSlot: number | null;
  route: RouteLeg[];
}

export interface QuoteParams {
  inputMint: string;
  outputMint: string;
  amount: bigint;
  slippageBps?: number;
  /** restrict routing to these venue labels (Jupiter's `dexes`) */
  dexes?: string[];
  /** exclude these venue labels (Jupiter's `excludeDexes`) */
  excludeDexes?: string[];
  onlyDirectRoutes?: boolean;
}

/** A quote request Jupiter answered with "no route" (or another refusal carrying an errorCode). */
export interface NoRoute { noRoute: true; code: string; message: string }

export interface TokenInfoLite { mint: string; symbol: string | null; decimals: number | null; usdPrice: number | null }

export interface JupiterClientOptions {
  base?: string;
  /** minimum gap between request starts (ms); default 1000 (≤ 1 request/s) */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  /** called on retries (status or error text) — never with headers or secrets */
  onRetry?: (info: { attempt: number; status: number | string; waitMs: number; path: string }) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const big = (v: unknown): bigint => {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return BigInt(v.trim());
  throw new Error(`not an integer amount: ${String(v)}`);
};
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Parse a /swap/v1/quote body into a Quote, tolerating missing optional fields. */
export function parseQuote(j: any): Quote {
  if (!j || typeof j !== "object") throw new Error("quote: not an object");
  const plan: any[] = Array.isArray(j.routePlan) ? j.routePlan : [];
  return {
    inAmount: big(j.inAmount),
    outAmount: big(j.outAmount),
    priceImpactPct: numOrNull(j.priceImpactPct),
    swapUsdValue: numOrNull(j.swapUsdValue),
    contextSlot: numOrNull(j.contextSlot),
    route: plan.map((p) => {
      const s = p?.swapInfo ?? {};
      return {
        label: String(s.label ?? "?"),
        ammKey: String(s.ammKey ?? ""),
        inputMint: String(s.inputMint ?? ""),
        outputMint: String(s.outputMint ?? ""),
        inAmount: (() => { try { return big(s.inAmount); } catch { return 0n; } })(),
        outAmount: (() => { try { return big(s.outAmount); } catch { return 0n; } })(),
        percent: numOrNull(p?.percent),
      };
    }),
  };
}

export class JupiterClient {
  readonly base: string;
  private readonly minIntervalMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onRetry?: JupiterClientOptions["onRetry"];
  private chain: Promise<unknown> = Promise.resolve();
  private lastStart = 0;
  readonly stats = { requests: 0, retries: 0, rateLimited: 0, noRoute: 0, failures: 0 };

  constructor(o: JupiterClientOptions = {}) {
    this.base = (o.base ?? JUPITER_BASE).replace(/\/$/, "");
    this.minIntervalMs = o.minIntervalMs ?? 1000;
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.maxRetries = o.maxRetries ?? 6;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.onRetry = o.onRetry;
  }

  /** Serialised, throttled GET returning { status, body } (body parsed as JSON when possible). */
  private get(path: string): Promise<{ status: number; body: any }> {
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        const wait = this.lastStart + this.minIntervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        this.lastStart = Date.now();
        this.stats.requests++;
        let status: number | string;
        let retryAfterMs: number | null = null;
        try {
          const res = await this.fetchImpl(this.base + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
          const text = await res.text();
          let body: any = text;
          try { body = JSON.parse(text); } catch { /* not JSON */ }
          if (res.status !== 429 && res.status < 500) return { status: res.status, body };
          status = res.status;
          if (res.status === 429) {
            this.stats.rateLimited++;
            const ra = res.headers.get("retry-after");
            if (ra !== null && ra !== "" && Number.isFinite(Number(ra))) retryAfterMs = Number(ra) * 1000;
          }
        } catch (e) {
          status = e instanceof Error ? e.name : "error";
        }
        if (attempt >= this.maxRetries) {
          this.stats.failures++;
          throw new Error(`Jupiter ${path.split("?")[0]}: gave up after ${attempt + 1} attempts (last: ${status})`);
        }
        this.stats.retries++;
        const backoff = Math.min(60_000, (status === 429 ? 2_000 : 1_000) * 2 ** attempt) + Math.random() * 500;
        const waitMs = Math.max(backoff, retryAfterMs ?? 0);
        this.onRetry?.({ attempt: attempt + 1, status, waitMs, path: path.split("?")[0] });
        await sleep(waitMs);
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  /** One quote; a "no route" style refusal (HTTP 4xx with an errorCode) comes back as NoRoute. */
  async quote(p: QuoteParams): Promise<Quote | NoRoute> {
    if (p.amount <= 0n) return { noRoute: true, code: "ZERO_AMOUNT", message: "amount must be positive" };
    if (p.amount > U64_MAX) return { noRoute: true, code: "AMOUNT_TOO_LARGE", message: "amount exceeds u64" };
    const q = new URLSearchParams({
      inputMint: p.inputMint,
      outputMint: p.outputMint,
      amount: p.amount.toString(),
      slippageBps: String(p.slippageBps ?? 50),
      swapMode: "ExactIn",
    });
    if (p.dexes?.length) q.set("dexes", p.dexes.join(","));
    if (p.excludeDexes?.length) q.set("excludeDexes", p.excludeDexes.join(","));
    if (p.onlyDirectRoutes) q.set("onlyDirectRoutes", "true");
    const { status, body } = await this.get(`/swap/v1/quote?${q}`);
    if (status === 200 && body && typeof body === "object" && body.outAmount !== undefined) return parseQuote(body);
    if (status >= 400 && status < 500) {
      this.stats.noRoute++;
      const code = typeof body === "object" && body ? String(body.errorCode ?? body.error ?? status) : String(status);
      const message = typeof body === "object" && body ? String(body.error ?? body.message ?? "") : String(body).slice(0, 200);
      return { noRoute: true, code, message };
    }
    throw new Error(`Jupiter quote: unexpected HTTP ${status}`);
  }

  /** Jupiter's program id → venue label map. */
  async labels(): Promise<Record<string, string>> {
    const { status, body } = await this.get("/swap/v1/program-id-to-label");
    if (status !== 200 || !body || typeof body !== "object") throw new Error(`Jupiter labels: HTTP ${status}`);
    return body as Record<string, string>;
  }

  /** Symbol, decimals and Jupiter USD price for up to ~100 mints per call (tokens v2 search). */
  async tokens(mints: string[]): Promise<Map<string, TokenInfoLite>> {
    const out = new Map<string, TokenInfoLite>();
    for (let i = 0; i < mints.length; i += 50) {
      const chunk = mints.slice(i, i + 50);
      const { status, body } = await this.get(`/tokens/v2/search?query=${encodeURIComponent(chunk.join(","))}`);
      if (status !== 200 || !Array.isArray(body)) continue;
      for (const t of body) {
        if (!t || typeof t.id !== "string" || !chunk.includes(t.id)) continue;
        out.set(t.id, {
          mint: t.id,
          symbol: typeof t.symbol === "string" ? t.symbol : null,
          decimals: Number.isInteger(t.decimals) ? t.decimals : null,
          usdPrice: numOrNull(t.usdPrice),
        });
      }
    }
    return out;
  }
}

export const isNoRoute = (q: Quote | NoRoute | null): q is NoRoute => !!q && (q as NoRoute).noRoute === true;

// ---------------------------------------------------------------------------------------------
// Routed depth

/** What the bisection needs from a quote: amounts in, out (raw), and the venues used. */
export interface QuoteLike { inAmount: bigint; outAmount: bigint; labels?: string[]; ammKeys?: string[]; contextSlot?: number | null; swapUsdValue?: number | null }
/** Quote `amount` raw units of the sold token; null when no route fills it. */
export type QuoteFn = (amountRaw: bigint) => Promise<QuoteLike | null>;

export interface RoutedDepthOptions {
  eps: number;
  /** decimals of the sold (input) and quote (output) tokens, to report UI prices */
  decimalsIn: number;
  decimalsOut: number;
  /** size of the reference quote, raw input units (~$10 worth) */
  refAmountRaw: bigint;
  /** first size to test (raw); default refAmountRaw × 100 */
  startRaw?: bigint;
  /** a reference price (UI quote per UI sold) to use instead of the reference quote's own price;
   *  the reference quote is still made, to check a route exists and to record its price */
  fixedRefPrice?: number;
  /** total quotes including the reference (default 14) */
  maxQuotes?: number;
  /** stop when upper/lower bracket ≤ 1 + relTol (default 0.03) */
  relTol?: number;
  /** bracket growth factor (default 8) */
  growth?: number;
  /** largest size to try (raw); default refAmountRaw × 10^7 (≈ $100M for a $10 reference) */
  maxRaw?: bigint;
}

export interface DepthSample { amountRaw: string; amountUi: number; avgPrice: number | null; within: boolean; labels: string[]; ammKeys: string[] }

export type RoutedDepthStatus =
  | "ok" // bracket narrowed to relTol
  | "budget" // quote budget spent before the bracket narrowed; depth is the verified lower end
  | "at-cap" // still within ε at maxRaw: depth ≥ maxRaw
  | "below-ref" // even the reference-size sale is outside ε (only with fixedRefPrice): depth < ref size
  | "no-route"; // no route for the reference quote

export interface RoutedDepthResult {
  status: RoutedDepthStatus;
  eps: number;
  refAmountRaw: string;
  refAmountUi: number;
  /** price of the reference quote (UI quote per UI sold), all fees in */
  refQuotePrice: number | null;
  /** the reference ε is measured against (= refQuotePrice unless fixedRefPrice was given) */
  refPrice: number | null;
  floorPrice: number | null;
  refLabels: string[];
  refSwapUsdValue: number | null;
  refContextSlot: number | null;
  /** largest size verified within ε (raw / UI); null when status is no-route or below-ref */
  depthRaw: string | null;
  depthUi: number | null;
  /** smallest size verified outside ε; null if none was found (at-cap) */
  upperRaw: string | null;
  upperUi: number | null;
  /** upper / depth: the precision of the answer (≤ 1 + relTol when status is ok) */
  bracketRatio: number | null;
  quotes: number;
  samples: DepthSample[];
  /** venues (labels) and pools (ammKeys) used by the largest within-ε quote */
  depthLabels: string[];
  depthAmmKeys: string[];
  /** a size verified within ε that is larger than one verified outside it (router non-monotonic) */
  nonMonotonic: boolean;
}

const ui = (raw: bigint, dec: number) => Number(raw) / 10 ** dec;
const mulBig = (a: bigint, f: number) => {
  // a × f for a positive float factor, rounded down, at least 1 raw unit
  const r = BigInt(Math.floor(Number(a) * f));
  return r < 1n ? 1n : r;
};
const geoMid = (lo: bigint, hi: bigint) => {
  const m = BigInt(Math.floor(Math.sqrt(Number(lo)) * Math.sqrt(Number(hi))));
  return m <= lo ? lo + 1n : m >= hi ? hi - 1n : m;
};

/**
 * Largest sale (raw input units) whose average execution price, out/in, is ≥ refPrice × (1 − ε), where
 * refPrice is the price of a small reference quote through the same route set. Search: bracket upward
 * (or downward) by `growth` from `startRaw`, then bisect geometrically until upper/lower ≤ 1 + relTol or
 * the quote budget is spent. Assumes within-ε is monotone in size (records violations it sees).
 * Returns the largest size actually quoted within ε, so the answer is a verified lower bound.
 */
export async function routedDepth(quote: QuoteFn, o: RoutedDepthOptions): Promise<RoutedDepthResult> {
  const maxQuotes = Math.max(2, o.maxQuotes ?? 14);
  const relTol = o.relTol ?? 0.03;
  const growth = Math.max(1.5, o.growth ?? 8);
  const ref = o.refAmountRaw > 0n ? o.refAmountRaw : 1n;
  const maxRaw = (() => {
    const m = o.maxRaw ?? ref * 10_000_000n;
    return m > U64_MAX ? U64_MAX : m < ref ? ref : m;
  })();
  const scale = 10 ** (o.decimalsIn - o.decimalsOut); // raw out/in → UI quote per UI sold
  const samples: DepthSample[] = [];
  let quotes = 0;

  const base = {
    eps: o.eps,
    refAmountRaw: ref.toString(),
    refAmountUi: ui(ref, o.decimalsIn),
  };
  const r0 = await quote(ref);
  quotes++;
  const refQuotePrice = r0 && r0.inAmount > 0n && r0.outAmount > 0n ? (Number(r0.outAmount) / Number(r0.inAmount)) * scale : null;
  samples.push({ amountRaw: ref.toString(), amountUi: base.refAmountUi, avgPrice: refQuotePrice, within: refQuotePrice !== null, labels: r0?.labels ?? [], ammKeys: r0?.ammKeys ?? [] });
  const empty = {
    ...base, refLabels: r0?.labels ?? [], refSwapUsdValue: r0?.swapUsdValue ?? null, refContextSlot: r0?.contextSlot ?? null,
    depthRaw: null, depthUi: null, upperRaw: null, upperUi: null, bracketRatio: null, depthLabels: [] as string[], depthAmmKeys: [] as string[], nonMonotonic: false,
  };
  if (refQuotePrice === null) {
    return { ...empty, status: "no-route", refQuotePrice: null, refPrice: o.fixedRefPrice ?? null, floorPrice: o.fixedRefPrice ? o.fixedRefPrice * (1 - o.eps) : null, quotes, samples };
  }
  const refPrice = o.fixedRefPrice ?? refQuotePrice;
  const floor = refPrice * (1 - o.eps);
  // a relative tolerance on the comparison so the reference quote itself (avg = ref) counts as within
  const isWithin = (p: number | null) => p !== null && p >= floor * (1 - 1e-12);

  const test = async (amt: bigint) => {
    const q = await quote(amt);
    quotes++;
    const p = q && q.inAmount > 0n ? (Number(q.outAmount) / Number(q.inAmount)) * scale : null;
    const within = isWithin(p);
    samples.push({ amountRaw: amt.toString(), amountUi: ui(amt, o.decimalsIn), avgPrice: p, within, labels: q?.labels ?? [], ammKeys: q?.ammKeys ?? [] });
    return within;
  };

  if (!isWithin(refQuotePrice)) {
    return { ...empty, status: "below-ref", refQuotePrice, refPrice, floorPrice: floor, quotes, samples };
  }
  let lo = ref; // largest size known within
  let hi: bigint | null = null; // smallest size known outside
  let x = o.startRaw && o.startRaw > ref ? (o.startRaw > maxRaw ? maxRaw : o.startRaw) : mulBig(ref, 100) > maxRaw ? maxRaw : mulBig(ref, 100);

  // bracket
  while (hi === null && quotes < maxQuotes) {
    if (x <= lo) break;
    if (await test(x)) {
      lo = x;
      if (x >= maxRaw) break;
      const nx = mulBig(x, growth);
      x = nx > maxRaw ? maxRaw : nx;
    } else {
      hi = x;
    }
  }
  // if the first probe was outside, walk down until something is within (or we reach the reference)
  while (hi !== null && quotes < maxQuotes && Number(hi) / Number(lo) > growth * 1.0001) {
    const down = mulBig(hi, 1 / growth);
    if (down <= lo) break;
    if (await test(down)) { lo = down; break; }
    hi = down;
  }
  // bisect
  while (hi !== null && quotes < maxQuotes && Number(hi) / Number(lo) > 1 + relTol && hi - lo > 1n) {
    const m = geoMid(lo, hi);
    if (await test(m)) lo = m; else hi = m;
  }

  const atCap = hi === null && lo >= maxRaw;
  const narrowed = hi !== null && (Number(hi) / Number(lo) <= 1 + relTol || hi - lo <= 1n);
  const status: RoutedDepthStatus = atCap ? "at-cap" : narrowed ? "ok" : "budget";
  let nonMonotonic = false;
  for (const a of samples) for (const b of samples) if (a.within && !b.within && BigInt(a.amountRaw) > BigInt(b.amountRaw)) nonMonotonic = true;
  const best = samples.find((s) => s.amountRaw === lo.toString() && s.within);
  return {
    ...empty,
    status,
    refQuotePrice,
    refPrice,
    floorPrice: floor,
    depthRaw: lo.toString(),
    depthUi: ui(lo, o.decimalsIn),
    upperRaw: hi?.toString() ?? null,
    upperUi: hi === null ? null : ui(hi, o.decimalsIn),
    bracketRatio: hi === null ? null : Number(hi) / Number(lo),
    quotes,
    samples,
    depthLabels: best?.labels ?? [],
    depthAmmKeys: best?.ammKeys ?? [],
    nonMonotonic,
  };
}

/** A QuoteFn over the client: sell `mint` for `quoteMint`, optionally restricted to/excluding venues. */
export function jupiterQuoteFn(client: JupiterClient, p: { mint: string; quoteMint: string; dexes?: string[]; excludeDexes?: string[]; slippageBps?: number; onError?: (e: unknown) => void }): QuoteFn {
  return async (amount) => {
    let q: Quote | NoRoute;
    try {
      q = await client.quote({ inputMint: p.mint, outputMint: p.quoteMint, amount, dexes: p.dexes, excludeDexes: p.excludeDexes, slippageBps: p.slippageBps });
    } catch (e) {
      p.onError?.(e);
      throw e;
    }
    if (isNoRoute(q)) return null;
    return {
      inAmount: q.inAmount,
      outAmount: q.outAmount,
      labels: [...new Set(q.route.map((r) => r.label))],
      ammKeys: [...new Set(q.route.map((r) => r.ammKey))],
      contextSlot: q.contextSlot,
      swapUsdValue: q.swapUsdValue,
    };
  };
}
