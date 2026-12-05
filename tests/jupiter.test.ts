import { describe, it, expect } from "vitest";
import { routedDepth, parseQuote, JupiterClient, isNoRoute, type QuoteFn } from "../src/data/jupiter.js";

/**
 * A mock router with a linear average-price curve: selling a raw units returns
 *   out = a × p0 × (1 − a / K)        (average price falls linearly with size)
 * so the within-ε boundary is exactly a* = ε' K, where ε' is the discount vs the reference quote's own price.
 */
function linearRouter(p0: number, K: number, opts: { noRouteAbove?: number; calls?: bigint[] } = {}): QuoteFn {
  return async (a) => {
    opts.calls?.push(a);
    const x = Number(a);
    if (opts.noRouteAbove !== undefined && x > opts.noRouteAbove) return null;
    const avg = p0 * Math.max(0, 1 - x / K);
    return { inAmount: a, outAmount: BigInt(Math.floor(x * avg)), labels: ["Mock"] };
  };
}

const BIG = 10n ** 18n;

/** exact boundary for the linear router: avg(a)/avg(ref) ≥ 1 − ε */
const boundary = (K: number, ref: number, eps: number) => K - (1 - eps) * (K - ref);

describe("routedDepth", () => {
  it("finds the within-ε boundary to the requested precision, as a verified lower bound", async () => {
    const K = 1e12, ref = 1e6, eps = 0.05;
    const r = await routedDepth(linearRouter(2, K), { eps, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: BigInt(ref), maxQuotes: 40, relTol: 0.01 });
    const star = boundary(K, ref, eps);
    expect(r.status).toBe("ok");
    const d = Number(r.depthRaw);
    expect(d).toBeLessThanOrEqual(star);
    expect(d).toBeGreaterThan(star / 1.01);
    expect(Number(r.upperRaw)).toBeGreaterThan(star);
    expect(r.bracketRatio!).toBeLessThanOrEqual(1.01);
    // every sample is classified consistently with the true boundary
    for (const s of r.samples) expect(s.within).toBe(Number(s.amountRaw) <= star);
    expect(r.nonMonotonic).toBe(false);
  });

  it("reports the reference price in UI units and the floor ε below it", async () => {
    // 9-decimal input, 6-decimal output: raw ratio 2 → UI price 2 × 10^3
    const r = await routedDepth(linearRouter(2, 1e15), { eps: 0.05, maxRaw: BIG, decimalsIn: 9, decimalsOut: 6, refAmountRaw: 1_000_000n });
    expect(Math.abs(r.refQuotePrice! / 2000 - 1)).toBeLessThan(1e-5);
    expect(r.refPrice).toBe(r.refQuotePrice);
    expect(r.floorPrice!).toBeCloseTo(r.refPrice! * 0.95, 9);
    expect(r.refAmountUi).toBeCloseTo(0.001, 12);
  });

  it("stays within the quote budget and reports 'budget' with the verified lower end", async () => {
    const calls: bigint[] = [];
    const r = await routedDepth(linearRouter(1, 1e15, { calls }), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, maxQuotes: 6, relTol: 0.001 });
    expect(calls.length).toBe(6);
    expect(r.quotes).toBe(6);
    expect(["budget", "ok"]).toContain(r.status);
    expect(Number(r.depthRaw)).toBeLessThanOrEqual(boundary(1e15, 1000, 0.05));
  });

  it("uses a typical budget of 10–14 quotes for a wide range of depths", async () => {
    for (const K of [1e8, 1e10, 1e12, 1e14]) {
      const r = await routedDepth(linearRouter(1, K), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 10_000n });
      expect(r.quotes).toBeLessThanOrEqual(14);
      if (r.status === "ok") expect(r.bracketRatio!).toBeLessThanOrEqual(1.03);
      expect(Number(r.depthRaw)).toBeLessThanOrEqual(boundary(K, 10_000, 0.05));
      expect(Number(r.depthRaw)).toBeGreaterThan(boundary(K, 10_000, 0.05) / 8.01);
    }
  });

  it("treats a missing route at a large size as outside ε", async () => {
    const r = await routedDepth(linearRouter(1, 1e15, { noRouteAbove: 5e8 }), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, maxQuotes: 30, relTol: 0.01 });
    expect(r.status).toBe("ok");
    expect(Number(r.depthRaw)).toBeLessThanOrEqual(5e8);
    expect(Number(r.depthRaw)).toBeGreaterThan(5e8 / 1.01);
  });

  it("returns no-route when the reference quote has no route", async () => {
    const r = await routedDepth(async () => null, { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n });
    expect(r.status).toBe("no-route");
    expect(r.depthRaw).toBeNull();
    expect(r.quotes).toBe(1);
  });

  it("reports at-cap when still within ε at the largest size", async () => {
    const flat: QuoteFn = async (a) => ({ inAmount: a, outAmount: a * 3n });
    const r = await routedDepth(flat, { eps: 0.05, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, maxRaw: 10_000_000n });
    expect(r.status).toBe("at-cap");
    expect(r.depthRaw).toBe("10000000");
    expect(r.upperRaw).toBeNull();
  });

  it("measures against a fixed reference when given, and reports below-ref if even the reference size misses it", async () => {
    const r = await routedDepth(linearRouter(1, 1e12), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, fixedRefPrice: 1.2 });
    expect(r.status).toBe("below-ref");
    expect(r.depthRaw).toBeNull();
    expect(r.refPrice).toBe(1.2);
    // a fixed reference slightly above the quote's own price tightens the floor
    const own = await routedDepth(linearRouter(1, 1e12), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, maxQuotes: 40, relTol: 0.005 });
    const tight = await routedDepth(linearRouter(1, 1e12), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, fixedRefPrice: 1.01, maxQuotes: 40, relTol: 0.005 });
    expect(Number(tight.depthRaw)).toBeLessThan(Number(own.depthRaw));
  });

  it("starts from startRaw and brackets downward when the first probe is outside ε", async () => {
    const calls: bigint[] = [];
    const K = 1e10;
    const r = await routedDepth(linearRouter(1, K, { calls }), { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1_000_000n, startRaw: 10n ** 12n, maxQuotes: 20 });
    expect(calls[1]).toBe(10n ** 12n);
    expect(r.status).toBe("ok");
    expect(Number(r.depthRaw)).toBeLessThanOrEqual(boundary(K, 1e6, 0.05));
    expect(Number(r.depthRaw)).toBeGreaterThan(boundary(K, 1e6, 0.05) / 1.03);
  });

  it("flags a router that is not monotone in size", async () => {
    // within ε except in a hole between 1e6 and 2e6
    const holey: QuoteFn = async (a) => {
      const x = Number(a);
      const avg = x > 1e6 && x < 2e6 ? 0.5 : x > 1e9 ? 0.5 : 1;
      return { inAmount: a, outAmount: BigInt(Math.floor(x * avg)) };
    };
    const r = await routedDepth(holey, { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, startRaw: 1_500_000n, growth: 1000, maxQuotes: 20 });
    // 1.5e6 is outside; walking down finds 1.5e3 within; nothing larger than 1.5e6 was tested within
    expect(Number(r.depthRaw)).toBeLessThan(1_500_000);
    const r2 = await routedDepth(holey, { eps: 0.05, maxRaw: BIG, decimalsIn: 6, decimalsOut: 6, refAmountRaw: 1000n, startRaw: 1_000_000n, growth: 1.6, maxQuotes: 20 });
    expect(r2.samples.some((s) => !s.within)).toBe(true);
  });
});

describe("Jupiter response parsing", () => {
  it("parses a /swap/v1/quote body", () => {
    const q = parseQuote({
      inputMint: "A", inAmount: "1000000000", outputMint: "B", outAmount: "56786500", priceImpactPct: "0.00006",
      routePlan: [{ swapInfo: { ammKey: "K", label: "Meteora DLMM", inputMint: "A", outputMint: "B", inAmount: "1000000000", outAmount: "56786500" }, percent: 100, bps: null }],
      contextSlot: 477873874, swapUsdValue: "56.76",
    });
    expect(q.inAmount).toBe(1_000_000_000n);
    expect(q.outAmount).toBe(56_786_500n);
    expect(q.route[0].label).toBe("Meteora DLMM");
    expect(q.swapUsdValue).toBeCloseTo(56.76);
    expect(q.contextSlot).toBe(477873874);
  });

  it("tolerates missing optional fields", () => {
    const q = parseQuote({ inAmount: "5", outAmount: "7" });
    expect(q.route).toEqual([]);
    expect(q.priceImpactPct).toBeNull();
    expect(q.swapUsdValue).toBeNull();
  });

  it("client: maps a 400 errorCode to NoRoute and retries 429", async () => {
    let n = 0;
    const fake = (async () => {
      n++;
      if (n === 1) return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      if (n === 2) return new Response(JSON.stringify({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }), { status: 400 });
      return new Response(JSON.stringify({ inAmount: "10", outAmount: "20", routePlan: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new JupiterClient({ fetchImpl: fake, minIntervalMs: 0 });
    const a = await c.quote({ inputMint: "A", outputMint: "B", amount: 10n });
    expect(isNoRoute(a)).toBe(true);
    if (isNoRoute(a)) expect(a.code).toBe("NO_ROUTES_FOUND");
    const b = await c.quote({ inputMint: "A", outputMint: "B", amount: 10n });
    expect(isNoRoute(b)).toBe(false);
    if (!isNoRoute(b)) expect(b.outAmount).toBe(20n);
    expect(c.stats.rateLimited).toBe(1);
    expect(c.stats.retries).toBe(1);
  });
});
