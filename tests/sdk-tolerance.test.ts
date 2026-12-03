/**
 * SDK quote tolerance (src/validate/sdk.ts, src/verify/independent.ts). The program moves whole raw
 * token units in every bin, the engine continuous amounts, so once the worst LPs are removed a pool
 * can be left with dust where the two differ by tens of percent. A quote passes within 1e-4 or within
 * its integer-rounding allowance; dust quotes are counted apart and kept out of the max error.
 * The numbers in "the MET/JUP case" are the live ones that prompted this (pool EoFt…, k = 3 removed).
 */
import { describe, it, expect } from "vitest";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, totalCapacity, proceeds } from "../src/engine/quorum.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { exitCertificate, certificateDigest } from "../src/certificate.js";
import { verifyCertificate } from "../src/verify/certificate.js";
import { roundingAllowance, QUOTE_REL_TOL } from "../src/validate/sdk.js";
import { quoteRoundingAllowance, priceOrder } from "../src/verify/independent.js";
import { fixtures } from "./load-fixtures.js";

const within = (engine: number, sdk: number, allowance: number) => Math.abs(engine - sdk) <= Math.max(QUOTE_REL_TOL * sdk, allowance);

describe("integer-rounding allowance", () => {
  it("the MET/JUP case: 99 bins of under 1.5 raw units each, the SDK pays 121 raw units, well under the continuous fill", () => {
    // 6 decimals on both sides; bins hold 0.71–1.48 raw sold units at net prices 1.41 → 1.35
    const n = 99, cap = new Float64Array(n), prices = new Float64Array(n);
    for (let j = 0; j < n; j++) { prices[j] = 1.4117 - j * 0.0007; cap[j] = (j < 12 ? 0.71 : 1.45) * 1e-6; }
    const amountIn = cap.reduce((a, b) => a + b, 0);
    const engine = proceeds(cap, prices, amountIn)!, sdk = 121e-6;
    expect(Math.abs(engine - sdk) / sdk).toBeGreaterThan(0.2); // fails a plain 1e-4 test
    const allow = roundingAllowance(cap, prices, amountIn, 6, 6);
    expect(allow).toBeGreaterThan(QUOTE_REL_TOL * sdk); // dust: not resolvable to 1e-4
    expect(within(engine, sdk, allow)).toBe(true);
  });

  it("a normal-size quote is still held to 1e-4", () => {
    const cap = Float64Array.from([1000, 1000, 1000, 1000, 1000]), prices = Float64Array.from([1.41, 1.4, 1.39, 1.38, 1.37]);
    const engine = proceeds(cap, prices, 2500)!;
    const allow = roundingAllowance(cap, prices, 2500, 6, 6);
    expect(allow).toBeLessThan(QUOTE_REL_TOL * engine * 1e-3);
    expect(within(engine, engine * (1 - 5e-5), allow)).toBe(true);
    expect(within(engine, engine * (1 - 2e-4), allow)).toBe(false);
  });

  it("grows with the bins crossed and with the raw unit size, and is zero for no sale", () => {
    const cap = new Float64Array(10).fill(1e-6), prices = new Float64Array(10).fill(1);
    expect(roundingAllowance(cap, prices, 0, 6, 6)).toBe(0);
    expect(roundingAllowance(cap, prices, 5e-6, 6, 6)).toBeGreaterThan(roundingAllowance(cap, prices, 1e-6, 6, 6));
    expect(roundingAllowance(cap, prices, 1e-6, 6, 6)).toBeGreaterThan(roundingAllowance(cap, prices, 1e-6, 9, 9));
  });

  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) {
    it(`${f.name} ${side}: the verifier's own allowance equals the engine's`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const cap = totalCapacity(b.market), prices = Array.from(b.market.prices), order = priceOrder(prices);
      const total = cap.reduce((a, x) => a + x, 0);
      for (const frac of [1e-6, 0.01, 0.3, 0.9]) {
        const x = total * frac;
        const e = roundingAllowance(cap, b.market.prices, x, b.soldToken.decimals, b.quoteToken.decimals);
        const v = quoteRoundingAllowance(cap, prices, x, b.soldToken.decimals, b.quoteToken.decimals, order);
        expect(Math.abs(e - v)).toBeLessThanOrEqual(1e-12 * Math.max(e, 1e-30));
      }
    });
  }
});

describe("certificate verifier: recorded SDK quotes", () => {
  const f = fixtures.find((x: any) => x.name === "si-sol") ?? fixtures[0];
  const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
  const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
  const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size: (R[1] + R[2]) / 2, nowSec: f.nowSec, verify: true });
  const base = JSON.parse(JSON.stringify(exitCertificate(f.snap, a, { sizeUsd: null, soldUsd: null, quoteUsd: null, referenceUsed: "pool" })));
  const cap = totalCapacity(b.market), total = cap.reduce((s, x) => s + x, 0);
  const rawS = 10 ** -b.soldToken.decimals;
  const name = "recorded Meteora SDK quotes agree";
  /** a certificate whose only recorded SDK quotes are `quotes` (live state) */
  const withQuotes = (quotes: Array<{ amountIn: number; sdkOut: number }>) => {
    const c = JSON.parse(JSON.stringify(base));
    c.evidence.sdkQuotes.baseline = quotes.map((q) => ({ ...q, sdkConsumedIn: q.amountIn, engineOut: null, relError: null }));
    c.evidence.sdkQuotes.counterfactual = [];
    c.evidence.sdkQuotes.decisive = [];
    c.digest = certificateDigest(c);
    return verifyCertificate(c).checks.find((x) => x.name.startsWith(name))!;
  };
  const exact = (x: number) => proceeds(cap, b.market.prices, x)!;

  it("accepts quotes that match to 1e-4", () => {
    const xs = [total * 0.01, total * 0.3];
    expect(withQuotes(xs.map((x) => ({ amountIn: x, sdkOut: exact(x) * (1 - 3e-5) }))).pass).toBe(true);
  });

  it("rejects a normal-size quote 1e-3 off", () => {
    const x = total * 0.3;
    const r = withQuotes([{ amountIn: x, sdkOut: exact(x) * (1 - 1e-3) }]);
    expect(r.pass).toBe(false);
    expect(r.detail).toContain("outside tolerance");
  });

  it("accepts a dust quote off by whole-unit rounding, and says so", () => {
    const x = 3 * rawS; // a few raw units: the program's rounding dominates
    const r = withQuotes([{ amountIn: total * 0.3, sdkOut: exact(total * 0.3) }, { amountIn: x, sdkOut: exact(x) * 0.7 }]);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain("1 dust-sized");
  });

  it("rejects a dust quote far beyond its rounding allowance", () => {
    const x = 3 * rawS;
    expect(withQuotes([{ amountIn: x, sdkOut: exact(x) + 1e3 * rawS * b.spotPrice + 1 }]).pass).toBe(false);
  });
});
