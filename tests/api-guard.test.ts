/**
 * API hardening (src/api-guard.ts, src/errors.ts, src/cert-store.ts): one validator for every query
 * parameter with a structured 400, per-key rate budgets (the /api one and the share routes' own), in-flight
 * dedupe, the worker-queue 503, the pool-size refusal, the certificate store behind digest links, and
 * CoinGecko observation times.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { QueryCheck, checked, scenario, RateBudget, InflightDedupe, dedupeKey, MAX_SIZE_USD } from "../src/api-guard.js";
import { BadRequestError, BusyError, PoolTooLargeError, HttpError, maxPoolAccounts } from "../src/errors.js";
import { CertificateStore } from "../src/cert-store.js";

const POOL = "2tFYCTqYJ2pyrb7CeA824o2Ybq3jq7agvr3Qpv2uVDmL";
const MINT = "C5xph2yL6gMdxmuLGxJBkGpmuDFfyi5fqkBNhvL6pump";
const issuesOf = (fn: () => unknown) => { try { fn(); } catch (e) { if (e instanceof BadRequestError) return e.issues.map((i) => i.field); throw e; } return []; };

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("scenario validation", () => {
  it("accepts what the web app sends and fills the defaults", () => {
    expect(checked({ sizeUsd: "2000", eps: "0.05", sell: MINT, ref: "market", basis: "impact", at: "2026-12-04T15:00:00.123Z" }, (c) => scenario(c)))
      .toEqual({ sizeUsd: 2000, eps: 0.05, sell: MINT, reference: "market", epsBasis: "impact", at: "2026-12-04T15:00:00.123Z", size: undefined });
    expect(checked({}, (c) => scenario(c))).toMatchObject({ eps: 0.05, reference: "pool", epsBasis: "all-in", sizeUsd: undefined });
    // the passport and certificate default to a $2,000 sale, unless a token size is given
    expect(checked({}, (c) => scenario(c, { sizeUsdDefault: 2000 })).sizeUsd).toBe(2000);
    expect(checked({ size: "1e6" }, (c) => scenario(c, { sizeUsdDefault: 2000 }))).toMatchObject({ size: 1e6, sizeUsd: undefined });
  });
  it("rejects bad numbers that Number(v) used to let through", () => {
    for (const [k, v] of [["sizeUsd", "abc"], ["sizeUsd", "-5"], ["sizeUsd", "0"], ["sizeUsd", "Infinity"], ["sizeUsd", "0x10"], ["sizeUsd", String(MAX_SIZE_USD * 10)],
      ["eps", "0"], ["eps", "1"], ["eps", "5"], ["eps", "NaN"], ["size", "-1"], ["size", "1e400"]] as const) {
      expect(issuesOf(() => checked({ [k]: v }, (c) => scenario(c))), `${k}=${v}`).toEqual([k]);
    }
  });
  it("rejects a bad sell mint, reference, basis or snapshot time", () => {
    expect(issuesOf(() => checked({ sell: "not-a-mint" }, (c) => scenario(c)))).toEqual(["sell"]);
    expect(issuesOf(() => checked({ ref: "coingecko" }, (c) => scenario(c)))).toEqual(["ref"]);
    expect(issuesOf(() => checked({ basis: "net" }, (c) => scenario(c)))).toEqual(["basis"]);
    for (const at of ["yesterday", "1733324400000", "2026-13-45T00:00:00Z", "x".repeat(50)]) expect(issuesOf(() => checked({ at }, (c) => scenario(c))), at).toEqual(["at"]);
  });
  it("reports every problem at once, as a structured 400", () => {
    let err: unknown;
    try { checked({ sizeUsd: "-1", eps: "2", kMax: "99" }, (c) => ({ ...scenario(c), kMax: c.num("kMax", { min: 1, max: 8, int: true, def: 5 }) })); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(BadRequestError);
    const e = err as BadRequestError;
    expect(e.status).toBe(400);
    expect(e.body()).toMatchObject({ code: "bad_request", issues: [{ field: "sizeUsd" }, { field: "eps" }, { field: "kMax" }] });
    expect(e.message).toMatch(/kMax must be an integer at least 1 and at most 8/);
  });
  it("validates kMax, lists, flags and repeated parameters", () => {
    const kMax = (v: string) => issuesOf(() => checked({ kMax: v }, (c) => c.num("kMax", { min: 1, max: 8, int: true })));
    expect(kMax("5")).toEqual([]);
    for (const v of ["0", "9", "2.5", "-1", "five"]) expect(kMax(v), v).toEqual(["kMax"]);
    expect(checked({ ks: "12,15" }, (c) => c.intList("ks", { min: 0, max: 10_000, maxItems: 12 }))).toEqual([12, 15]);
    expect(issuesOf(() => checked({ ks: "1,x" }, (c) => c.intList("ks", { min: 0, max: 10_000, maxItems: 12 })))).toEqual(["ks"]);
    expect(issuesOf(() => checked({ ks: Array.from({ length: 13 }, (_, i) => i).join(",") }, (c) => c.intList("ks", { min: 0, max: 10_000, maxItems: 12 })))).toEqual(["ks"]);
    expect(checked({ curve: "1" }, (c) => c.flag("curve"))).toBe(true);
    expect(issuesOf(() => checked({ curve: "yes" }, (c) => c.flag("curve")))).toEqual(["curve"]);
    // ?eps=0.05&eps=0.1 arrives as an array: rejected, not silently coerced
    expect(issuesOf(() => checked({ eps: ["0.05", "0.1"] }, (c) => scenario(c)))).toEqual(["eps"]);
    expect(checked({ pools: `${POOL},${POOL}` }, (c) => c.addressList("pools", 25))).toEqual([POOL]);
    expect(issuesOf(() => checked({ pools: `${POOL},bad` }, (c) => c.addressList("pools", 25)))).toEqual(["pools"]);
  });
  it("runs before any work: a 400 is thrown synchronously, so no RPC is reached", () => {
    const rpc = vi.fn();
    const handler = (q: Record<string, unknown>) => { const p = checked(q, (c) => scenario(c)); rpc(p); };
    expect(() => handler({ eps: "-1" })).toThrow(BadRequestError);
    expect(rpc).not.toHaveBeenCalled();
    handler({ eps: "0.02" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("rate budgets", () => {
  it("spends per key within a minute window and says when to retry", () => {
    let t = 0;
    const b = new RateBudget(60, () => t);
    for (let k = 0; k < 6; k++) expect(b.take("1.2.3.4", 10).ok).toBe(true);
    const r = b.take("1.2.3.4", 1);
    expect(r).toEqual({ ok: false, retryAfterSec: 60 });
    expect(b.take("5.6.7.8", 10).ok).toBe(true);
    t = 45_000;
    expect(b.take("1.2.3.4", 1)).toEqual({ ok: false, retryAfterSec: 15 });
    t = 60_001;
    expect(b.take("1.2.3.4", 10).ok).toBe(true);
    t = 200_000; b.prune();
    expect(b.size()).toBe(0);
  });
  it("the share routes' budget is separate from the /api budget", () => {
    const api = new RateBudget(60), share = new RateBudget(60);
    for (let k = 0; k < 6; k++) api.take("ip", 10);
    expect(api.take("ip", 1).ok).toBe(false);
    expect(share.take("ip", 1).ok).toBe(true);
    for (let k = 0; k < 59; k++) share.take("ip", 1);
    expect(share.take("ip", 1).ok).toBe(false);
  });
  it("0 disables a budget", () => {
    expect(new RateBudget(0).take("ip", 1000).ok).toBe(true);
  });
});

describe("in-flight dedupe", () => {
  it("identical concurrent requests share one computation; different ones do not", async () => {
    const d = new InflightDedupe();
    let release!: (v: number) => void;
    const fn = vi.fn(() => new Promise<number>((r) => { release = r; }));
    const k = dedupeKey("pool", { pool: POOL, eps: 0.05, sizeUsd: 2000, at: undefined });
    expect(dedupeKey("pool", { sizeUsd: 2000, eps: 0.05, pool: POOL })).toBe(k);
    const a = d.run(k, fn), b = d.run(k, fn);
    expect(d.has(k)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
    release(7);
    expect(await Promise.all([a, b])).toEqual([7, 7]);
    expect(d.shared).toBe(1);
    expect(d.has(k)).toBe(false);
    // after it settles, the next request computes again
    const c = d.run(k, async () => 8);
    expect(await c).toBe(8);
    expect(dedupeKey("pool", { pool: POOL, eps: 0.1, sizeUsd: 2000 })).not.toBe(k);
  });
  it("an error is shared too, then forgotten", async () => {
    const d = new InflightDedupe();
    const fn = vi.fn(async () => { throw new Error("rpc down"); });
    await expect(Promise.all([d.run("k", fn), d.run("k", fn)])).rejects.toThrow("rpc down");
    expect(fn).toHaveBeenCalledTimes(1);
    await expect(d.run("k", fn)).rejects.toThrow("rpc down");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("worker queue and pool size", () => {
  it("BusyError is a 503 with Retry-After", () => {
    const e = new BusyError(12, 12);
    expect(e).toBeInstanceOf(HttpError);
    expect(e.status).toBe(503);
    expect(e.retryAfterSec).toBeGreaterThan(0);
    expect(e.body()).toMatchObject({ code: "busy", queued: 12, limit: 12 });
  });
  it("the service refuses new work when its worker queue is full, and never runs it on the main thread instead", async () => {
    vi.stubEnv("MAX_WORKER_QUEUE", "2");
    const { ExitQuorumService } = await import("../src/service.js");
    const svc = new ExitQuorumService("http://127.0.0.1:9");
    expect(svc.busy()).toBeNull();
    const jobs = (svc as any).jobs as Map<number, unknown>;
    jobs.set(-1, {}); jobs.set(-2, {});
    expect(svc.busy()).toBeInstanceOf(BusyError);
    expect(svc.workerQueue()).toEqual({ queued: 2, limit: 2 });
    // past the hard cap (2 × limit) a job is rejected before it reaches the worker
    jobs.set(-3, {}); jobs.set(-4, {});
    await expect((svc as any).solveInWorker({ kind: "certificate" })).rejects.toBeInstanceOf(BusyError);
    const inline = vi.fn(() => 1);
    await expect((svc as any).offThread({ kind: "certificate" }, inline)).rejects.toBeInstanceOf(BusyError);
    expect(inline).not.toHaveBeenCalled();
    jobs.clear();
  });
  it("PoolTooLargeError is an explicit 422 with the counts", () => {
    vi.stubEnv("MAX_POOL_ACCOUNTS", "");
    expect(maxPoolAccounts()).toBe(5000);
    vi.stubEnv("MAX_POOL_ACCOUNTS", "300");
    expect(maxPoolAccounts()).toBe(300);
    const e = new PoolTooLargeError(POOL, 12_345, 5000);
    expect(e.status).toBe(422);
    expect(e.body()).toMatchObject({ code: "pool_too_large", accounts: 12_345, limit: 5000 });
    expect(e.message).toMatch(/12,345 position and limit-order accounts/);
  });
  it("the snapshot loader refuses a pool past the limit before decoding it", async () => {
    vi.stubEnv("MAX_POOL_ACCOUNTS", "3");
    vi.resetModules();
    vi.doMock("../src/data/dlmm.js", () => ({ DLMM: { create: async () => ({ program: { programId: new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo") } }) } }));
    const { loadPoolSnapshot } = await import("../src/data/meteora.js");
    const acct = { pubkey: MINT, account: { data: [Buffer.alloc(16).toString("base64"), "base64"] } };
    const calls: string[] = [];
    const conn = {
      _rpcRequest: async (method: string) => { calls.push(method); return { result: { context: { slot: 1 }, value: Array.from({ length: 4 }, () => acct) } }; },
      getAccountInfoAndContext: async () => { throw new Error("decoding started"); },
      getAccountInfo: async () => { throw new Error("decoding started"); },
    };
    // fresh modules: match the error by its code rather than by class identity
    await expect(loadPoolSnapshot(conn as any, POOL)).rejects.toMatchObject({ name: "PoolTooLargeError", code: "pool_too_large", status: 422, details: { accounts: 4, limit: 3 } });
    expect(calls).toEqual(["getProgramAccounts", "getProgramAccounts"]);
    vi.doUnmock("../src/data/dlmm.js");
    vi.resetModules();
  });
  it("a pool refused as too large is not read again for a while", async () => {
    vi.resetModules();
    const { PoolTooLargeError: Fresh } = await import("../src/errors.js");
    const err = new Fresh(POOL, 9000, 5000);
    const load = vi.fn(async () => { throw err; });
    vi.doMock("../src/data/meteora.js", async (orig) => ({ ...(await orig<typeof import("../src/data/meteora.js")>()), loadPoolSnapshot: load }));
    const { ExitQuorumService } = await import("../src/service.js");
    const svc = new ExitQuorumService("http://127.0.0.1:9");
    await expect(svc.snapshot(POOL)).rejects.toBe(err);
    await expect(svc.snapshot(POOL)).rejects.toBe(err);
    await expect(svc.snapshot(POOL, true)).rejects.toBe(err);
    expect(load).toHaveBeenCalledTimes(1);
    vi.doUnmock("../src/data/meteora.js");
    vi.resetModules();
  });
});

describe("certificate store (digest links)", () => {
  it("returns the exact certificate for its pool and digest, bounded by count and size", () => {
    const s = new CertificateStore(2, 100);
    s.put("a".repeat(64), POOL, '{"n":1}');
    expect(s.get(POOL, "a".repeat(64))).toBe('{"n":1}');
    expect(s.get(MINT, "a".repeat(64))).toBeNull();
    s.put("b".repeat(64), POOL, '{"n":2}');
    s.get(POOL, "a".repeat(64)); // a is now the most recent
    s.put("c".repeat(64), POOL, '{"n":3}');
    expect(s.get(POOL, "b".repeat(64))).toBeNull();
    expect(s.get(POOL, "a".repeat(64))).toBe('{"n":1}');
    s.put("d".repeat(64), POOL, "x".repeat(90));
    expect(s.size().bytes).toBeLessThanOrEqual(100);
    s.put("e".repeat(64), POOL, "x".repeat(101)); // larger than the whole store: not kept
    expect(s.get(POOL, "e".repeat(64))).toBeNull();
  });

  // review Dec 5: the page's "Download Exit Certificate" and its passport each generated a certificate for the
  // same read; they differed only in generatedAt, so the passport named a digest the downloaded file did not have
  it("serves one certificate per read and scenario, so a passport's digest matches the downloaded file", () => {
    const s = new CertificateStore();
    const cert = (at: string, q: number) => ({ q, generatedAt: at, digest: `${at}|${q}`.padEnd(64, "0") });
    const first = s.settle("read1|2000|0.05", POOL, cert("2026-12-05T15:22:05.544Z", 4));
    const again = s.settle("read1|2000|0.05", POOL, cert("2026-12-05T15:22:17.913Z", 4));
    expect(again.cert.digest).toBe(first.cert.digest);
    expect(again.json).toBe(first.json);
    expect(s.get(POOL, first.cert.digest)).toBe(first.json);
    // different content for the same key (never expected on one read): the new certificate, not the old file
    const changed = s.settle("read1|2000|0.05", POOL, cert("2026-12-05T15:23:00.000Z", 5));
    expect(changed.cert.q).toBe(5);
    expect(changed.cert.digest).not.toBe(first.cert.digest);
    // another scenario on the same read: its own certificate
    expect(s.settle("read1|5000|0.05", POOL, cert("2026-12-05T15:24:00.000Z", 2)).cert.q).toBe(2);
  });
});

describe("CoinGecko observation times", () => {
  it("reports when the data a call used was fetched, keeping a cached response's first fetch time", async () => {
    const { CoinGecko } = await import("../src/data/coingecko.js");
    const cg = new CoinGecko("", "demo" as any, 60_000);
    let t = Date.parse("2026-12-04T10:00:00Z");
    vi.spyOn(Date, "now").mockImplementation(() => t);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 })));
    (cg as any).diskGet = () => undefined; (cg as any).diskPut = () => {};
    const first = await cg.observe(() => (cg as any).fetchJson("demo", "https://x.test", "/a", {}));
    expect(first.observedAt).toEqual({ oldest: "2026-12-04T10:00:00.000Z", newest: "2026-12-04T10:00:00.000Z" });
    t += 30_000;
    const both = await cg.observe(async () => { await (cg as any).fetchJson("demo", "https://x.test", "/a", {}); return (cg as any).fetchJson("demo", "https://x.test", "/b", {}); });
    expect(both.observedAt).toEqual({ oldest: "2026-12-04T10:00:00.000Z", newest: "2026-12-04T10:00:30.000Z" });
    expect((await cg.observe(async () => 1)).observedAt).toEqual({ oldest: null, newest: null });
    vi.unstubAllGlobals();
  });
});
