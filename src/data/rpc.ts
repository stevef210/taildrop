/**
 * Solana connection with one shared, method-aware rate limiter per process.
 *
 * Every request (cohort scan, pool page, /api/context, /api/status) goes through the same limiter:
 *   - a global token bucket and a concurrency cap;
 *   - a token bucket per JSON-RPC method, with a much smaller budget for getProgramAccounts
 *     (the public endpoint limits each method separately: "Too many requests for a specific RPC call");
 *   - two priority lanes: interactive calls are started before background (cohort scan) calls;
 *   - on 429 the Retry-After header is honoured by blocking the bucket, so every queued caller
 *     pauses, not only the one that was refused; without Retry-After, exponential backoff with jitter;
 *   - x-ratelimit-*-remaining headers (public endpoint) drain our bucket when another process on
 *     the same IP has spent the shared budget.
 * Identical snapshot reads are already coalesced one level up (ExitQuorumService.snapshot caches the promise).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { Connection } from "@solana/web3.js";

export type RpcPriority = "interactive" | "background";
const lane = new AsyncLocalStorage<RpcPriority>();
/** Run fn so that every RPC call it makes (however deep) uses the given priority. */
export const withRpcPriority = <T>(p: RpcPriority, fn: () => Promise<T>): Promise<T> => lane.run(p, fn);

export interface Budget { perWindow: number; windowMs: number }
export interface RpcProfile { name: string; concurrency: number; global: Budget; methods: Record<string, Budget>; defaultMethod: Budget }

/** Public endpoint: limits read from its x-ratelimit-* headers on 2026-12-02 (gPA 10, other methods 50, rps 250; Retry-After 10), with headroom. */
export const PUBLIC_PROFILE: RpcProfile = {
  name: "public",
  concurrency: 4,
  global: { perWindow: 200, windowMs: 10_000 },
  methods: { getProgramAccounts: { perWindow: 8, windowMs: 10_000 } },
  defaultMethod: { perWindow: 40, windowMs: 10_000 },
};
/** Helius Free: 10 RPC req/s, getProgramAccounts 5/s (helius.dev/docs/billing/rate-limits). */
export const HELIUS_FREE_PROFILE: RpcProfile = {
  name: "helius-free",
  concurrency: 8,
  global: { perWindow: 8, windowMs: 1_000 },
  methods: { getProgramAccounts: { perWindow: 4, windowMs: 1_000 } },
  defaultMethod: { perWindow: 8, windowMs: 1_000 },
};
/** Anything else: conservative; QuickNode documents getProgramAccounts at 3/s. Override with RPC_RPS / RPC_GPA_RPS. */
export const GENERIC_PROFILE: RpcProfile = {
  name: "generic",
  concurrency: 8,
  global: { perWindow: 15, windowMs: 1_000 },
  methods: { getProgramAccounts: { perWindow: 3, windowMs: 1_000 } },
  defaultMethod: { perWindow: 15, windowMs: 1_000 },
};

export function profileFor(url: string, env: NodeJS.ProcessEnv = process.env): RpcProfile {
  const host = new URL(url).host;
  let p = /(^|\.)api\.mainnet(-beta)?\.solana\.com$/.test(host) ? PUBLIC_PROFILE : host.includes("helius") ? HELIUS_FREE_PROFILE : GENERIC_PROFILE;
  const rps = Number(env.RPC_RPS), gpa = Number(env.RPC_GPA_RPS);
  if (rps > 0) p = { ...p, name: p.name + "+env", global: { perWindow: rps, windowMs: 1_000 }, defaultMethod: { perWindow: rps, windowMs: 1_000 } };
  if (gpa > 0) p = { ...p, name: p.name + "+env", methods: { ...p.methods, getProgramAccounts: { perWindow: gpa, windowMs: 1_000 } } };
  return p;
}

/**
 * Sliding-window log: at most perWindow starts in any windowMs, the way the server counts.
 * (A token bucket with burst = perWindow allows up to 2x perWindow in one window and draws 429s.)
 * The window is padded a little because the server stamps arrival, not our send time.
 */
class Bucket {
  private starts: number[] = [];
  private blockedUntil = 0;
  private readonly span: number;
  constructor(readonly budget: Budget) { this.span = budget.windowMs * 1.05 + 100; }
  private prune(now: number) {
    while (this.starts.length && now - this.starts[0] >= this.span) this.starts.shift();
  }
  /** ms until a start is allowed; 0 means now */
  waitMs(now: number) {
    this.prune(now);
    if (now < this.blockedUntil) return this.blockedUntil - now;
    if (this.starts.length < this.budget.perWindow) return 0;
    return this.starts[0] + this.span - now;
  }
  take(now = Date.now()) { this.starts.push(now); }
  /** server said stop (429): nobody starts before `until` */
  block(until: number) { this.blockedUntil = Math.max(this.blockedUntil, until); }
  /** server says fewer calls remain than we think (another process on the same IP spent them): count them as just used */
  clamp(remaining: number, now = Date.now()) {
    this.prune(now);
    const extra = this.budget.perWindow - this.starts.length - Math.max(0, remaining);
    for (let i = 0; i < extra; i++) this.starts.push(now);
  }
}

interface Waiter { method: string; prio: RpcPriority; go: () => void }

class Limiter {
  active = 0;
  readonly queue: Waiter[] = [];
  readonly global: Bucket;
  private readonly buckets = new Map<string, Bucket>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(readonly profile: RpcProfile) { this.global = new Bucket(profile.global); }

  bucket(method: string) {
    let b = this.buckets.get(method);
    if (!b) this.buckets.set(method, (b = new Bucket(this.profile.methods[method] ?? this.profile.defaultMethod)));
    return b;
  }
  hasOwnBudget(method: string) { return method in this.profile.methods; }

  acquire(method: string, prio: RpcPriority) {
    return new Promise<void>((go) => { this.queue.push({ method, prio, go }); this.pump(); });
  }
  release() { this.active--; this.pump(); }
  /** re-run the scheduler, e.g. after a bucket was blocked */
  kick() { this.pump(); }

  private pump = () => {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const now = Date.now();
    let soonest = Infinity;
    const order = [...this.queue.filter((w) => w.prio === "interactive"), ...this.queue.filter((w) => w.prio !== "interactive")];
    for (const w of order) {
      if (this.active >= this.profile.concurrency) return; // release() pumps again
      const g = this.global.waitMs(now);
      if (g > 0) { soonest = Math.min(soonest, g); break; }
      const m = this.bucket(w.method).waitMs(now);
      if (m > 0) { soonest = Math.min(soonest, m); continue; } // other methods may still go (no head-of-line blocking)
      this.global.take();
      this.bucket(w.method).take();
      this.active++;
      this.queue.splice(this.queue.indexOf(w), 1);
      w.go();
    }
    if (this.queue.length && soonest < Infinity) this.timer = setTimeout(this.pump, soonest);
  };
}

export interface RpcStats {
  requests: number;
  retries: number;
  failures: number;
  rateLimited: number;
  profile: string;
  queued: number;
  byMethod: Record<string, { requests: number; rateLimited: number }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** exponential backoff with equal jitter, capped */
const backoff = (attempt: number, baseMs = 500, capMs = 20_000) => {
  const d = Math.min(capMs, baseMs * 2 ** attempt);
  return d / 2 + Math.random() * (d / 2);
};
function retryAfterMs(h: Headers): number | null {
  const v = h.get("retry-after");
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : null;
}
/** an HTML error or challenge page where JSON was expected */
export const looksLikeHtml = (body: string) => /^\s*</.test(body);
const num = (h: Headers, k: string) => { const v = h.get(k); return v === null || v === "" ? null : Number(v); };
function methodOf(body: unknown): string {
  if (typeof body !== "string") return "?";
  try {
    const j = JSON.parse(body);
    return Array.isArray(j) ? `batch:${j[0]?.method ?? "?"}` : String(j.method ?? "?");
  } catch { return "?"; }
}

export function createConnection(url: string, opts: { profile?: RpcProfile; maxRetries?: number; timeoutMs?: number } = {}) {
  const profile = opts.profile ?? profileFor(url);
  const maxRetries = opts.maxRetries ?? 6;
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const limiter = new Limiter(profile);
  const byMethod: RpcStats["byMethod"] = {};
  const stats: RpcStats = {
    requests: 0, retries: 0, failures: 0, rateLimited: 0, profile: profile.name, byMethod,
    get queued() { return limiter.queue.length; },
  };
  const per = (m: string) => (byMethod[m] ??= { requests: 0, rateLimited: 0 });

  const politeFetch = async (input: any, init?: any): Promise<Response> => {
    const method = methodOf(init?.body);
    const prio = lane.getStore() ?? "interactive";
    for (let attempt = 0; ; attempt++) {
      await limiter.acquire(method, prio);
      stats.requests++;
      per(method).requests++;
      let res: Response;
      try {
        res = await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        limiter.release();
        if (attempt >= maxRetries) { stats.failures++; throw e; }
        stats.retries++;
        await sleep(backoff(attempt));
        continue;
      }
      limiter.release();

      // another process on this IP may have spent the shared budget
      const methodLeft = num(res.headers, "x-ratelimit-method-remaining");
      const globalLeft = num(res.headers, "x-ratelimit-rps-remaining");
      if (methodLeft !== null) limiter.bucket(method).clamp(methodLeft);
      if (globalLeft !== null) limiter.global.clamp(globalLeft);

      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxRetries) { stats.failures++; return res; }
        stats.retries++;
        await res.arrayBuffer().catch(() => undefined); // free the socket
        if (res.status === 429) {
          stats.rateLimited++;
          per(method).rateLimited++;
          const wait = (retryAfterMs(res.headers) ?? backoff(attempt, 1_000)) + Math.random() * 250;
          // per-method limit (public endpoint says so in its headers) or a method with its own budget: pause that method only
          const methodScoped = (methodLeft !== null && methodLeft <= 0) || limiter.hasOwnBudget(method);
          (methodScoped ? limiter.bucket(method) : limiter.global).block(Date.now() + wait);
          limiter.kick();
          continue; // acquire() waits until the block ends
        }
        await sleep(backoff(attempt));
        continue;
      }
      // A busy endpoint (or a CDN in front of it) can answer 2xx with an HTML page. web3.js would
      // JSON.parse it and fail with "Unexpected token '<'": retry it like a 5xx instead.
      if (res.ok) {
        const text = await res.text();
        if (looksLikeHtml(text)) {
          if (attempt >= maxRetries) {
            stats.failures++;
            throw new Error(`Solana RPC returned a web page instead of JSON (HTTP ${res.status}) ${attempt + 1} times for ${method}: the endpoint is overloaded. Retry shortly${profile.name === "public" ? ", or set RPC_URL to a dedicated endpoint" : ""}.`);
          }
          stats.retries++;
          await sleep(backoff(attempt, 1_000));
          continue;
        }
        return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      return res;
    }
  };

  const conn = new Connection(url, { commitment: "confirmed", fetch: politeFetch as any, disableRetryOnRateLimit: true });
  return { conn, stats };
}
