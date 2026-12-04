/**
 * Price-aware one-shot baselines (src/engine/quorum.ts) on the committed recordings. The Dec 4 audit
 * ranked KLED/SOL's wallets three simple ways and compared the depth left after 8 withdrawals:
 * (a) in-band quote value $1,864, (b) in-band token capacity $1,821.93, (c) solo impact $1,821.93;
 * exact $1,821.93, largest-LP $4,059.53. (b) and (c) recover the exact Q on all four recordings.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dualCurve, inBandCapacityCurve, inBandValueCurve, largestByValueCurve, quorumFromCurve, soloImpactCurve, type Market } from "../src/engine/quorum.js";
import type { PlainMarket } from "../src/verify/independent.js";

const root = path.resolve("examples");
const dirs = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "certificate.json"))).sort();
const cert = (d: string) => JSON.parse(fs.readFileSync(path.join(root, d, "certificate.json"), "utf8"));
const toMarket = (p: PlainMarket): Market => ({
  prices: Float64Array.from(p.prices), fixed: Float64Array.from(p.fixed),
  controllers: p.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins), caps: Float64Array.from(c.caps) } })),
});

describe("price-aware baselines", () => {
  it("reproduce the audit's KLED/SOL numbers after 8 withdrawals", () => {
    const c = cert("kled-sol"), m = toMarket(c.market), tau = c.claim.tau, px = c.tokens.sold.usd;
    const at8 = (f: (m: Market, t: number, k?: number) => Float64Array) => f(m, tau, 8)[8] * px;
    expect(c.claim.quorum).toBe(8);
    expect(dualCurve(m, tau).worstDepth[8] * px).toBeCloseTo(1821.93, 2);
    expect(at8(inBandCapacityCurve)).toBeCloseTo(1821.93, 2);
    expect(at8(soloImpactCurve)).toBeCloseTo(1821.93, 2);
    expect(Math.round(at8(inBandValueCurve))).toBe(1864);
    expect(at8(largestByValueCurve)).toBeCloseTo(4059.53, 2);
  });

  it("(b) and (c) recover the exact Q on every recording; none goes below the exact curve", () => {
    for (const d of dirs) {
      const c = cert(d), m = toMarket(c.market), tau = c.claim.tau, q = c.claim.saleSize;
      const exact = dualCurve(m, tau).worstDepth;
      for (const f of [inBandCapacityCurve, soloImpactCurve, inBandValueCurve, largestByValueCurve]) {
        const curve = f(m, tau);
        curve.forEach((x, k) => expect(x, `${d} ${f.name} k=${k}`).toBeGreaterThanOrEqual(exact[k] * (1 - 1e-9) - 1e-9));
      }
      expect(quorumFromCurve(inBandCapacityCurve(m, tau), q), d).toBe(c.claim.quorum);
      expect(quorumFromCurve(soloImpactCurve(m, tau), q), d).toBe(c.claim.quorum);
    }
  });
});
