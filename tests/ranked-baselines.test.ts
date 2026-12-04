/**
 * The study-side one-shot baselines (scripts/lib/ranked-baselines.ts) on the committed recordings:
 * (b) in-band capacity and (c) solo impact recover the exact Q on every recording, never fall below
 * the exact worst-case curve, and reproduce the Dec 4 audit's KLED/SOL depth after 8 withdrawals
 * ($1,821.93 for both, exact $1,821.93, largest-LP $4,059.53). The same pins hold for the engine copy
 * on claude/audit-claims-b52418 (091ea96), so the two can be deduplicated without a behaviour change.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dualCurve, largestByValueCurve, quorumFromCurve, type Market } from "../src/engine/quorum.js";
import { inBandCapacityCurve, soloImpactCurve, rankedRemovalCurve } from "../scripts/lib/ranked-baselines.js";

const root = path.resolve("examples");
const dirs = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "certificate.json"))).sort();
const cert = (d: string) => JSON.parse(fs.readFileSync(path.join(root, d, "certificate.json"), "utf8"));
const toMarket = (p: { prices: number[]; fixed: number[]; controllers: Array<{ id: string; bins: number[]; caps: number[] }> }): Market => ({
  prices: Float64Array.from(p.prices), fixed: Float64Array.from(p.fixed),
  controllers: p.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins), caps: Float64Array.from(c.caps) } })),
} as Market);

describe("study baselines (b) in-band capacity and (c) solo impact", () => {
  it("reproduce the audit's KLED/SOL numbers after 8 withdrawals", () => {
    const c = cert("kled-sol"), m = toMarket(c.market), tau = c.claim.tau, px = c.tokens.sold.usd;
    expect(c.claim.quorum).toBe(8);
    expect(dualCurve(m, tau).worstDepth[8] * px).toBeCloseTo(1821.93, 2);
    expect(inBandCapacityCurve(m, tau, 8)[8] * px).toBeCloseTo(1821.93, 2);
    expect(soloImpactCurve(m, tau, 8)[8] * px).toBeCloseTo(1821.93, 2);
    expect(largestByValueCurve(m, tau, 8)[8] * px).toBeCloseTo(4059.53, 2);
  });

  it("recover the exact Q on every recording and never go below the exact curve", () => {
    expect(dirs.length).toBeGreaterThanOrEqual(4);
    for (const d of dirs) {
      const c = cert(d), m = toMarket(c.market), tau = c.claim.tau, q = c.claim.saleSize;
      const exact = dualCurve(m, tau).worstDepth;
      for (const f of [inBandCapacityCurve, soloImpactCurve]) {
        const curve = f(m, tau);
        curve.forEach((x, k) => expect(x, `${d} ${f.name} k=${k}`).toBeGreaterThanOrEqual(exact[k] * (1 - 1e-9) - 1e-9));
        expect(quorumFromCurve(curve, q), `${d} ${f.name}`).toBe(c.claim.quorum);
      }
    }
  });

  it("rank once: a fixed order, ties by index, depth recorded after each removal", () => {
    const m = toMarket({ prices: [2, 1], fixed: [0, 0], controllers: [{ id: "a", bins: [0], caps: [1] }, { id: "b", bins: [0], caps: [3] }, { id: "c", bins: [1], caps: [2] }] });
    // τ = 1: every bin is in band; removing b (score 3), then c (2), then a (1)
    expect(Array.from(rankedRemovalCurve(m, 1, [1, 3, 2]))).toEqual([6, 3, 1, 0]);
    expect(Array.from(rankedRemovalCurve(m, 1, [1, 1, 1], 1))).toEqual([6, 5]);
  });
});
