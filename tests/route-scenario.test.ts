/**
 * Audit Dec 4, P0: the route to settlement follows the page's scenario (reference price, fee basis,
 * pinned evaluation time) on its first leg, says where it cannot (the second leg), and labels each
 * result for what it is: DLMM-only a conditional bound, all venues approximate, no route not
 * evaluated, and no failure within the withdrawals tried only that.
 */
import { describe, expect, it } from "vitest";
import { quoteRoute, SETTLEMENT } from "../src/route.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { buildMarket } from "../src/model/build.js";
import { fixtures } from "./load-fixtures.js";
import { routeVerdicts } from "../web/src/route-model.js";
import type { RouteResult } from "../web/src/api.js";

const deps = { cg: { tokenPools: async () => [], poolsMulti: async () => [] } as any, conn: {} as any, loadSnapshot: async () => { throw new Error("unused"); }, curves: async () => ({ curves: [], controllers: [] }) };
const kMax = 5;

describe("the route's first leg is the page's threshold", () => {
  // si-sol: the variable fee decays over the hour after the read, so the evaluation time changes depth
  const mk = (x: any, t: number) => buildMarket(x.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: t });
  const f = fixtures.find((x) => mk(x, x.nowSec).quoteToken.mint in SETTLEMENT && mk(x, x.nowSec).activeFee !== mk(x, x.nowSec + 3600).activeFee);
  const side = "sellX" as const;
  const at = (nowSec: number, o: { refPrice?: number; epsBasis?: "all-in" | "impact" } = {}) => {
    const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec });
    const size = b.market.prices.length ? analyzeSnapshot(f.snap, { side, eps: 0.05, nowSec, ...o }).worstDepth[1] * 0.98 : 1;
    return { size };
  };

  it("fixture has a time-dependent fee", () => {
    const fee = (t: number) => buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: t }).activeFee;
    expect(fee(f.nowSec)).not.toBe(fee(f.nowSec + 3600));
  });

  for (const o of [{}, { epsBasis: "impact" as const }, { refPrice: "shifted" as const }, { refPrice: "shifted" as const, epsBasis: "impact" as const }]) {
    for (const dt of [0, 3600]) {
      it(`matches the analysis at the pinned time (+${dt}s), ${JSON.stringify(o)}`, async () => {
        const nowSec = f.nowSec + dt;
        const spot = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec }).spotPrice;
        const opts = { epsBasis: o.epsBasis, refPrice: o.refPrice ? spot * 0.97 : undefined };
        const { size } = at(f.nowSec, opts);
        const a = analyzeSnapshot(f.snap, { side, eps: 0.05, size, nowSec, maxK: kMax, ...opts });
        const r: any = await quoteRoute(deps, { pool: f.snap.pool, snap: f.snap, side, eps: 0.05, size, soldUsd: 1, quoteUsd: 1, kMax, nowSec, ...opts });
        expect(r.settled).toBe(true);
        r.direct.worstDepth.forEach((d: number, k: number) => expect(d).toBeCloseTo(a.worstDepth[k], 9));
        expect(r.direct.quorum).toBe(a.quorum);
        expect(r.scenario).toMatchObject({ reference: opts.refPrice ? "market" : "pool", epsBasis: opts.epsBasis ?? "all-in", evaluatedAtSec: nowSec, matchesPage: true });
      });
    }
  }

  it("a different evaluation time gives a different first leg (fee decay is not ignored)", async () => {
    const { size } = at(f.nowSec);
    const r0: any = await quoteRoute(deps, { pool: f.snap.pool, snap: f.snap, side, eps: 0.05, size, soldUsd: 1, quoteUsd: 1, kMax, nowSec: f.nowSec });
    const r1: any = await quoteRoute(deps, { pool: f.snap.pool, snap: f.snap, side, eps: 0.05, size, soldUsd: 1, quoteUsd: 1, kMax, nowSec: f.nowSec + 3600 });
    expect(r0.direct.worstDepth[0]).not.toBeCloseTo(r1.direct.worstDepth[0], 9);
  });
});

describe("a two-leg route is labelled as its own scenario", () => {
  const g = fixtures.find((x) => !(buildMarket(x.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: x.nowSec }).quoteToken.mint in SETTLEMENT));
  it.skipIf(!g)("leg 2 is read live, all-in against CoinGecko: matchesPage false, with the differences", async () => {
    const r: any = await quoteRoute(deps, { pool: g!.snap.pool, snap: g!.snap, side: "sellX", eps: 0.05, size: 1, soldUsd: 1, quoteUsd: 1, nowSec: g!.nowSec, epsBasis: "impact" });
    expect(r.scenario.matchesPage).toBe(false);
    expect(r.scenario.leg2).toMatchObject({ reference: "coingecko", epsBasis: "all-in" });
    expect(r.scenario.differences.join(" ")).toContain("read live");
    expect(r.scenario.differences.join(" ")).toContain("price impact only");
  });
});

describe("route verdict labels", () => {
  const base = { pool: "p", name: null, side: "sellX", eps: 0.05, size: 1, kMax: 5, soldMint: "a", quoteMint: "b", quoteSymbol: null, ref1: 1, soldUsd: 1, quoteUsd: 1, settled: false,
    direct: { worstDepth: [], quorum: 3, quorumResult: { kind: "finite", value: 3 } } } as unknown as RouteResult;
  const sc = (q: any) => ({ depth: [], steps: [], quorum: q.kind === "finite" ? q.value : null, quorumResult: q });

  it("DLMM only is a bound (≤), all venues approximate (≈), never both called a bound", () => {
    const v = routeVerdicts({ ...base, scenarios: { dlmm: sc({ kind: "finite", value: 1 }), allVenues: sc({ kind: "finite", value: 2 }) } }, "JUP");
    const dl = v.find((x) => x.key === "dlmm")!, al = v.find((x) => x.key === "all")!;
    expect(dl.value).toBe("≤ 1");
    expect(dl.label).toContain("bound");
    expect(dl.sub).toContain("conditional lower bound");
    expect(al.value).toBe("≈ 2");
    expect(al.label).toContain("approximate");
    expect(al.label).not.toContain("bound");
    expect(al.sub).toContain("not a bound");
    expect(v.every((x) => !/to cash/i.test(x.label + x.sub))).toBe(true);
  });

  it("beyond the withdrawals tried: no failure found within the budget, not ∞", () => {
    const v = routeVerdicts({ ...base, scenarios: { dlmm: sc({ kind: "beyond-budget", evaluatedThrough: 5 }), allVenues: sc({ kind: "beyond-budget", evaluatedThrough: 5 }) } }, "JUP");
    for (const x of v.filter((y) => y.key !== "direct")) {
      expect(x.value).toBe("> 5");
      expect(x.sub).toContain("no failure found within the 5 withdrawals tried");
    }
  });

  it("no supported route: not evaluated, not a quorum of 0", () => {
    const nr = sc({ kind: "not-evaluated", reason: "x" });
    const v = routeVerdicts({ ...base, noSettlementRoute: true, scenarios: { dlmm: nr, allVenues: nr } }, "JUP");
    expect(v.map((x) => x.key)).toEqual(["direct", "none"]);
    expect(v[1].value).toBe("not evaluated");
    expect(v[1].sub).toContain("not a quorum of 0");
  });
});
