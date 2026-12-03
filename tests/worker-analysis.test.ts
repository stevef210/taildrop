/**
 * TD-14: unverified pool analyses run on a worker thread from an encoded snapshot. The result must
 * be the same as analyzing the live snapshot on the main thread, and must survive structured clone
 * (postMessage) unchanged.
 */
import { describe, it, expect } from "vitest";
import { analyzeSnapshot } from "../src/analysis.js";
import { toWire, fromWire } from "../src/fixture.js";
import { buildMarket } from "../src/model/build.js";
import { dualCurve } from "../src/engine/quorum.js";
import { fixtures } from "./load-fixtures.js";

describe("analysis from an encoded snapshot (worker path)", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) it(`${f.name} ${side}`, () => {
    const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
    const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
    const params = { side, eps: 0.05, size: (R[1] + (R[2] ?? R[1])) / 2 || R[0] / 2 || 1, nowSec: f.nowSec, verify: false };
    const main = analyzeSnapshot(f.snap, params);
    // what crosses the thread boundary: the encoded snapshot in, the analysis out
    const wire = structuredClone(toWire(f.snap));
    const off = structuredClone(analyzeSnapshot(fromWire(wire), params));
    expect(off).toEqual(main);
  });
});

// Verified analyses: the engine runs on the worker (planVerify), the SDK checks on the main thread in
// slices (verifyAnalysis). The result must equal the one-shot analyzeSnapshot(verify: true).
describe("verified analysis split across threads", async () => {
  const { verifyAnalysis } = await import("../src/analysis.js");
  const { drive } = await import("../src/validate/sdk.js");
  const BNlike = (n: bigint) => ({ toString: () => n.toString() });
  /** deterministic stand-in for the SDK: pays 99% of the input, fills it all */
  const withMockSdk = (snap: any) => ({ ...snap, binArrayAccounts: [], dlmm: { ...snap.dlmm, swapQuote: (amt: any) => ({ outAmount: BNlike((BigInt(amt.toString()) * 99n) / 100n), consumedInAmount: amt }) } });

  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) it(`${f.name} ${side}`, async () => {
    const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
    const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
    const params = { side, eps: 0.05, size: (R[1] + (R[2] ?? R[1])) / 2 || R[0] / 2 || 1, nowSec: f.nowSec };
    const snap = withMockSdk(f.snap);
    const oneShot = analyzeSnapshot(snap, { ...params, verify: true });
    const planned = structuredClone(analyzeSnapshot(fromWire(structuredClone(toWire(f.snap))), { ...params, verify: false, planVerify: true }));
    expect((planned as any).verifyPlan.market.market.prices).toBeInstanceOf(Float64Array); // the worker's market crossed the clone
    const split = await verifyAnalysis(snap, planned, params);
    expect(split).toEqual(oneShot);
    expect((split as any).verifyPlan).toBeUndefined();
    expect(split.status.quotesChecked).toBeGreaterThan(0);
    // a plan without the market (older form) rebuilds it from the snapshot, with the same result
    const noMarket: any = structuredClone(planned);
    delete noMarket.verifyPlan.market;
    expect(await verifyAnalysis(snap, noMarket, params)).toEqual(oneShot);
  });

  it("drive hands the event loop back while the steps run", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    function* busy() { for (let i = 0; i < 20; i++) { const t = performance.now(); while (performance.now() - t < 10); yield; } return "done"; }
    const r = await drive(busy(), 15);
    clearInterval(timer);
    expect(r).toBe("done");
    expect(ticks).toBeGreaterThan(3); // timers fired during the ~200 ms of work
  });
});
