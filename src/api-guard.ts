/**
 * Request hardening for the public server (src/server.ts):
 * - QueryCheck: one place that validates every query parameter (scenario: sizeUsd, size, eps, kMax, at,
 *   sell, ref, basis; and the rest), collecting every problem and throwing one structured 400 before any
 *   Solana RPC or CoinGecko call. Replaces the old `Number(v)`, which let NaN, negative and huge values
 *   through to the engine.
 * - RateBudget: a per-key (client IP) budget per minute, used for /api and, separately, for the share
 *   routes (/og, /p, /x/preview), which sit outside /api.
 * - InflightDedupe: identical concurrent requests share one computation.
 */
import { BadRequestError } from "./errors.js";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isAddress = (v: unknown): v is string => typeof v === "string" && BASE58.test(v);

/** Largest USD sale a scenario may ask for. */
export const MAX_SIZE_USD = 1e9;
/** Largest sale in sold-token units. */
export const MAX_SIZE = 1e18;
/** Architect budgets: the service supports 1…8. */
export const KMAX_RANGE = [1, 8] as const;

type Q = Record<string, unknown>;

export class QueryCheck {
  readonly issues: Array<{ field: string; message: string }> = [];
  constructor(private q: Q) {}

  private raw(name: string): string | undefined {
    const v = this.q[name];
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string") { this.fail(name, `${name} must be given once.`); return undefined; }
    return v;
  }
  fail(field: string, message: string) { this.issues.push({ field, message }); }

  /** A finite number in [min, max] (or (min, max) with exclusive bounds); integers only with int. */
  num(name: string, o: { min?: number; max?: number; gt?: number; lt?: number; int?: boolean; def?: number } = {}): number | undefined {
    const s = this.raw(name);
    if (s === undefined) return o.def;
    // plain decimal or exponent notation only: no hex, no "Infinity", no whitespace tricks
    const x = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s.trim()) ? Number(s) : NaN;
    const range = [
      o.gt !== undefined ? `greater than ${o.gt}` : o.min !== undefined ? `at least ${o.min}` : null,
      o.lt !== undefined ? `less than ${o.lt}` : o.max !== undefined ? `at most ${o.max}` : null,
    ].filter(Boolean).join(" and ");
    const bad = !Number.isFinite(x) || (o.int && !Number.isInteger(x)) || (o.min !== undefined && x < o.min) || (o.max !== undefined && x > o.max)
      || (o.gt !== undefined && !(x > o.gt)) || (o.lt !== undefined && !(x < o.lt));
    if (bad) { this.fail(name, `${name} must be ${o.int ? "an integer" : "a number"}${range ? ` ${range}` : ""} (got "${s.slice(0, 40)}").`); return undefined; }
    return x;
  }
  /** One of the allowed values, or the default when absent. */
  oneOf<T extends string>(name: string, allowed: readonly T[], def: T): T {
    const s = this.raw(name);
    if (s === undefined) return def;
    if (!(allowed as readonly string[]).includes(s)) { this.fail(name, `${name} must be one of ${allowed.join(", ")} (got "${s.slice(0, 40)}").`); return def; }
    return s as T;
  }
  /** A base58 Solana address. */
  address(name: string): string | undefined {
    const s = this.raw(name);
    if (s === undefined) return undefined;
    if (!BASE58.test(s)) { this.fail(name, `${name} must be a Solana address (base58, 32-44 characters).`); return undefined; }
    return s;
  }
  /** An ISO time (the `fetchedAt` of an earlier answer). */
  time(name: string): string | undefined {
    const s = this.raw(name);
    if (s === undefined) return undefined;
    if (s.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(s) || !Number.isFinite(Date.parse(s))) { this.fail(name, `${name} must be an ISO time such as 2026-12-04T15:00:00.000Z.`); return undefined; }
    return s;
  }
  /** "1" → true, absent or "0" → false. */
  flag(name: string): boolean {
    const s = this.raw(name);
    if (s === undefined || s === "0") return false;
    if (s !== "1") { this.fail(name, `${name} must be 1 or 0.`); return false; }
    return true;
  }
  /** Comma-separated integers in [min, max], at most maxItems. */
  intList(name: string, o: { min: number; max: number; maxItems: number }): number[] | undefined {
    const s = this.raw(name);
    if (s === undefined) return undefined;
    const parts = s.split(",").filter((x) => x !== "");
    const xs = parts.map((x) => (/^\d+$/.test(x) ? Number(x) : NaN));
    if (!parts.length || parts.length > o.maxItems || xs.some((x) => !Number.isInteger(x) || x < o.min || x > o.max)) {
      this.fail(name, `${name} must be up to ${o.maxItems} comma-separated integers from ${o.min} to ${o.max}.`);
      return undefined;
    }
    return xs;
  }
  /** Comma-separated Solana addresses, at most maxItems, deduplicated. */
  addressList(name: string, maxItems: number): string[] | undefined {
    const s = this.raw(name);
    if (s === undefined) return undefined;
    const xs = [...new Set(s.split(",").filter(Boolean))];
    if (!xs.length || xs.length > maxItems || xs.some((x) => !BASE58.test(x))) { this.fail(name, `${name} must be up to ${maxItems} comma-separated Solana addresses.`); return undefined; }
    return xs;
  }

  /** Throws one 400 listing every problem found. */
  done() { if (this.issues.length) throw new BadRequestError(this.issues); }
}

export interface Scenario {
  sell?: string;
  eps: number;
  size?: number;
  sizeUsd?: number;
  reference: "pool" | "market";
  epsBasis: "all-in" | "impact";
  at?: string;
}

/**
 * The sale scenario every pool route shares. `sizeUsdDefault`: used when neither size nor sizeUsd is
 * given (the passport and certificate default to a $2,000 sale). `fixed`: routes that always use the pool
 * reference and the all-in basis reject the other values instead of ignoring them.
 */
export function scenario(c: QueryCheck, o: { sizeUsdDefault?: number; fixed?: boolean } = {}): Scenario {
  const size = c.num("size", { gt: 0, max: MAX_SIZE });
  const sizeUsd = c.num("sizeUsd", { gt: 0, max: MAX_SIZE_USD });
  const eps = c.num("eps", { gt: 0, lt: 1, def: 0.05 })!;
  const reference = c.oneOf("ref", o.fixed ? ["pool"] as const : ["pool", "market"] as const, "pool");
  const epsBasis = c.oneOf("basis", o.fixed ? ["all-in"] as const : ["all-in", "impact"] as const, "all-in");
  return {
    sell: c.address("sell"), eps, size,
    sizeUsd: sizeUsd ?? (size === undefined && c.issues.every((i) => i.field !== "size") ? o.sizeUsdDefault : undefined),
    reference, epsBasis, at: c.time("at"),
  };
}

/** Parses a query with fn and throws one structured 400 if anything is wrong. */
export function checked<T>(q: Q, fn: (c: QueryCheck) => T): T {
  const c = new QueryCheck(q);
  const out = fn(c);
  c.done();
  return out;
}

/* ---------------- rate budget ---------------- */

/** A per-key budget of `perMin` units in a fixed one-minute window. */
export class RateBudget {
  private usage = new Map<string, { start: number; used: number }>();
  constructor(readonly perMin: number, private now: () => number = Date.now) {}

  /** Spends `cost` units of key's budget, or says how long until it resets. */
  take(key: string, cost = 1): { ok: true } | { ok: false; retryAfterSec: number } {
    if (!(this.perMin > 0)) return { ok: true };
    const t = this.now();
    let u = this.usage.get(key);
    if (!u || t - u.start > 60_000) this.usage.set(key, (u = { start: t, used: 0 }));
    if (u.used + cost > this.perMin) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((u.start + 60_000 - t) / 1000)) };
    u.used += cost;
    return { ok: true };
  }
  /** Drops expired windows (call every minute). */
  prune() { const t = this.now(); for (const [k, v] of this.usage) if (t - v.start > 60_000) this.usage.delete(k); }
  size() { return this.usage.size; }
}

/* ---------------- in-flight dedupe ---------------- */

/**
 * Identical requests that arrive while one is computing share its promise (and its result or error).
 * Only for idempotent reads whose answer depends on nothing but the key.
 */
export class InflightDedupe {
  private running = new Map<string, Promise<unknown>>();
  shared = 0;
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = this.running.get(key);
    if (hit) { this.shared++; return hit as Promise<T>; }
    const p = fn().finally(() => { if (this.running.get(key) === p) this.running.delete(key); });
    this.running.set(key, p);
    return p;
  }
  has(key: string) { return this.running.has(key); }
  size() { return this.running.size; }
}

/** A stable key for a route and its parsed parameters (undefined values dropped, keys sorted). */
export const dedupeKey = (route: string, params: Record<string, unknown>) =>
  `${route}?${Object.keys(params).sort().filter((k) => params[k] !== undefined).map((k) => `${k}=${JSON.stringify(params[k])}`).join("&")}`;
