/**
 * TD-14: unverified pool analyses run on a worker thread from an encoded snapshot. The result must
 * be the same as analyzing the live snapshot on the main thread, and must survive structured clone
 * (postMessage) unchanged.
 */
import { describe, it, expect } from "vitest";
import { analyzeSnapshot } from "../src/analysis.js";
import { encodeSnapshot, decodeSnapshot } from "../src/fixture.js";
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
    const wire = structuredClone(encodeSnapshot(f.snap));
    const off = structuredClone(analyzeSnapshot(decodeSnapshot(wire), params));
    expect(off).toEqual(main);
  });
});
