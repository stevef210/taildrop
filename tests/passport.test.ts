/**
 * Liquidity Passport (src/passport.ts): every passport built from a fixture certificate conforms
 * to docs/passport.schema.json, carries the certificate's numbers unchanged, and its digest
 * detects edits.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { buildMarket } from "../src/model/build.js";
import { dualCurve } from "../src/engine/quorum.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { exitCertificate } from "../src/certificate.js";
import { liquidityPassport, passportDigest, PASSPORT_FORMAT, PROVENANCE_ANCHOR, snapshotId } from "../src/passport.js";
import { createHash } from "node:crypto";
import { fixtures } from "./load-fixtures.js";
import { validateSchema } from "./schema-lite.js";

const schema = JSON.parse(fs.readFileSync("docs/passport.schema.json", "utf8"));

const validate = (v: unknown, s: any) => validateSchema(v, s, schema);

const roundTrip = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** the passport keeps 6 significant figures */
const near = (x: number | null | undefined, y: number) => expect(Math.abs((x ?? NaN) - y)).toBeLessThanOrEqual(Math.abs(y) * 1e-5 + 1e-12);

function build(f: (typeof fixtures)[number], usd: boolean) {
  const side = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec }).market.prices.length ? "sellX" : "sellY";
  const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
  const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
  const size = (R[1] + R[2]) / 2 || R[0] / 2;
  const a = analyzeSnapshot(f.snap, { side, eps: 0.05, size, nowSec: f.nowSec });
  const soldUsd = usd ? 2 : null, quoteUsd = usd ? 2 / b.spotPrice : null;
  const cert = exitCertificate(f.snap, a, { sizeUsd: soldUsd ? size * soldUsd : null, soldUsd, quoteUsd, referenceUsed: "pool", soldSymbol: "AAA", quoteSymbol: "BBB", poolName: f.name });
  return { a, cert, soldUsd };
}

describe("liquidity passport", () => {
  for (const f of fixtures) {
    it(`${f.name}: conforms to the schema and repeats the certificate (no USD prices)`, () => {
      const { a, cert } = build(f, false);
      const p = roundTrip(liquidityPassport(cert, a));
      expect(validate(p, schema)).toEqual([]);
      expect(p.format).toBe(PASSPORT_FORMAT);
      expect(p.exitQuorum.quorum).toBe(cert.claim.quorum);
      expect(p.verification.certificate.digest).toBe(cert.digest);
      expect(p.state.slots).toEqual(cert.snapshotRead.slots);
      for (let k = 1; k <= 3; k++) near(p.depth.afterWorstWithdrawals[k - 1], cert.claim.worstDepth[Math.min(k, cert.claim.worstDepth.length - 1)]);
      expect(passportDigest(p)).toBe(p.digest);
    });

    it(`${f.name}: with USD prices and live context`, () => {
      const { a, cert, soldUsd } = build(f, true);
      const p = roundTrip(liquidityPassport(cert, a, {
        reported: { reserveUsd: 250_000, volume24hUsd: 40_000 },
        venues: { pools: 4, totalReserveUsd: 1_000_000, poolReserveUsd: 250_000 },
        change: { since: "2026-12-01T00:00:00.000Z", minutes: 30, quorumBefore: 3, quorumAfter: 2, depthAfterWorstExitBefore: 5000, depthAfterWorstExitAfter: 4000, largestPart: "lps" },
        route: { quoteIsCash: false, computed: true, quorum: 1, quorumDlmmOnly: 1, kMax: 5 },
        certificateUrl: "/api/certificate/x?eps=0.05",
      }));
      expect(validate(p, schema)).toEqual([]);
      near(p.depth.noWithdrawals.atSaleTolerance, cert.claim.worstDepth[0] * soldUsd!);
      expect(p.venueCoverage!.thisPoolShare).toBeCloseTo(0.25, 9);
      expect(p.caveats.some((c) => c.includes("routeDependency"))).toBe(true);
      if (cert.strengthen && cert.strengthen.status === "optimal") near(p.strengthen!.lockedQuote, (cert.strengthen as any).quote);
    });
  }

  it("route quorums carry typed results; a null route quorum is beyond budget, not infinite", () => {
    const { a, cert } = build(fixtures[0], true);
    const p = roundTrip(liquidityPassport(cert, a, {
      route: { quoteIsCash: false, computed: true, noSettlementRoute: false, quorum: null, quorumDlmmOnly: 3, kMax: 5, bound: "conservative",
        quorumResult: { kind: "beyond-budget", evaluatedThrough: 5 }, quorumDlmmOnlyResult: { kind: "finite", value: 3 } },
    }));
    expect(validate(p, schema)).toEqual([]);
    expect(p.routeDependency!.quorumResult).toEqual({ kind: "beyond-budget", evaluatedThrough: 5 });
    expect(p.caveats.some((c) => c.includes("quorumDlmmOnly") && c.includes("conservative bound") && c.includes("approximate scenario"))).toBe(true);
    expect(p.caveats.some((c) => c.includes("at most 5 withdrawals") && c.includes("beyond-budget"))).toBe(true);
    expect(p.caveats.some((c) => c.includes("The route-to-cash quorum is a conservative bound"))).toBe(false);
    // the schema rejects an unknown kind and the route definition no longer reads null as "no set stops the sale"
    const bad: any = roundTrip(p); bad.routeDependency.quorumResult = { kind: "unbounded" };
    expect(validate(bad, schema).some((e) => e.includes("not in enum"))).toBe(true);
    expect(schema.$defs.routeQuorum.description).toContain("not that no set of withdrawals stops the sale");
  });

  it("a route with no settlement venue validates and is not evaluated", () => {
    const { a, cert } = build(fixtures[0], true);
    const p = roundTrip(liquidityPassport(cert, a, {
      route: { quoteIsCash: false, computed: true, noSettlementRoute: true, quorum: null, quorumDlmmOnly: null, kMax: 5, bound: "conservative",
        quorumResult: { kind: "not-evaluated", reason: "no supported settlement venue for the quote token" }, quorumDlmmOnlyResult: { kind: "not-evaluated", reason: "no supported settlement venue for the quote token" } },
    }));
    expect(validate(p, schema)).toEqual([]);
    expect(p.caveats.some((c) => c.includes("not a quorum of 0"))).toBe(true);
    expect(p.caveats.some((c) => c.includes("beyond-budget"))).toBe(false);
  });

  it("gives each section its own provenance, and says the digest anchors the document, not one market state", () => {
    const { a, cert } = build(fixtures[0], true);
    const p = roundTrip(liquidityPassport(cert, a, {
      reported: { reserveUsd: 250_000, volume24hUsd: 40_000 },
      venues: { pools: 4, totalReserveUsd: 1_000_000, poolReserveUsd: 250_000 },
      change: { since: "2026-12-01T00:00:00.000Z", minutes: 30, quorumBefore: 3, quorumAfter: 2, depthAfterWorstExitBefore: 5000, depthAfterWorstExitAfter: 4000, largestPart: "lps" },
      route: { quoteIsCash: false, computed: true, quorum: 1, quorumDlmmOnly: 1, kMax: 5 },
      provenance: {
        reportedObservedAt: "2026-12-04T10:00:00.000Z", pricesObservedAt: "2026-12-04T10:00:01.000Z",
        venuesObservedAt: { oldest: "2026-12-04T09:30:00.000Z", newest: "2026-12-04T10:00:00.000Z" },
        change: { earlier: { fetchedAt: "2026-12-01T00:00:00.000Z", slot: 100, source: "live" }, later: { fetchedAt: cert.snapshotRead.fetchedAt, slot: cert.snapshotRead.slots.pair } },
      },
    }));
    expect(validate(p, schema)).toEqual([]);
    const pv = p.provenance;
    expect(pv.anchor).toBe(PROVENANCE_ANCHOR);
    expect(pv.anchor).toMatch(/not describe one atomic market state/);
    expect(p.caveats.some((c) => c.includes("not one atomic market state"))).toBe(true);
    // the claim: its snapshot, scenario and certificate
    expect(pv.claim.snapshot.id).toBe(snapshotId(cert.pool.address, cert.snapshotRead.slots.pair, cert.snapshotRead.fetchedAt));
    expect(pv.claim.snapshot.contentSha256).toBe(createHash("sha256").update(JSON.stringify(cert.snapshot)).digest("hex"));
    expect(pv.claim.certificate).toEqual({ digest: cert.digest, generatedAt: cert.generatedAt });
    expect(pv.claim.scenario).toMatchObject({ side: cert.claim.side, eps: cert.claim.eps, reference: cert.claim.reference });
    expect(pv.claim.method).toMatch(/exact worst case under the modeled withdrawal assumptions/i);
    // market context: CoinGecko's observation times
    expect(pv.marketContext).toMatchObject({ source: "CoinGecko", reportedObservedAt: "2026-12-04T10:00:00.000Z", pricesObservedAt: "2026-12-04T10:00:01.000Z" });
    // history: the earlier and later snapshot ids and the method
    expect(pv.history!.earlier).toEqual({ id: snapshotId(cert.pool.address, 100, "2026-12-01T00:00:00.000Z"), fetchedAt: "2026-12-01T00:00:00.000Z", slot: 100, source: "live" });
    expect(pv.history!.later!.id).toBe(pv.claim.snapshot.id);
    expect(pv.history!.method).toMatch(/Shapley/);
    // venues: per-venue time, exact vs approximate
    const v = Object.fromEntries(pv.venues.map((x) => [x.section, x]));
    expect(v["depth, exitQuorum"]).toMatchObject({ exact: true, observedAt: cert.snapshotRead.fetchedAt });
    expect(v.venueCoverage).toMatchObject({ exact: false, observedAt: "2026-12-04T09:30:00.000Z" });
    expect(v["routeDependency.quorumDlmmOnly"].exact).toBe(true);
    expect(v["routeDependency.quorum"].exact).toBe(false);
  });

  it("without context, provenance still names the claim and leaves the rest empty", () => {
    const { a, cert } = build(fixtures[0], false);
    const p = roundTrip(liquidityPassport(cert, a));
    expect(validate(p, schema)).toEqual([]);
    expect(p.format).toBe("taildrop-liquidity-passport/1");
    expect(p.provenance.history).toBeNull();
    expect(p.provenance.marketContext).toMatchObject({ reportedObservedAt: null, pricesObservedAt: null });
    expect(p.provenance.venues).toHaveLength(1);
    // a /1.1 consumer that ignores provenance reads every other field unchanged
    const { provenance: _p, ...rest } = p;
    expect(validate(rest, schema)).toEqual([]);
  });

  it("the digest catches an edited number", () => {
    const { a, cert } = build(fixtures[0], true);
    const p = roundTrip(liquidityPassport(cert, a));
    const bad = { ...p, exitQuorum: { ...p.exitQuorum, quorum: (p.exitQuorum.quorum ?? 0) + 1 } };
    expect(passportDigest(bad)).not.toBe(p.digest);
  });

  it("the schema check rejects a missing or unexpected field", () => {
    const { a, cert } = build(fixtures[0], false);
    const p: any = roundTrip(liquidityPassport(cert, a));
    const { depth: _d, ...missing } = p;
    expect(validate(missing, schema).some((e) => e.includes("missing depth"))).toBe(true);
    expect(validate({ ...p, extra: 1 }, schema).some((e) => e.includes("unexpected extra"))).toBe(true);
    expect(validate({ ...p, format: "taildrop-liquidity-passport/2" }, schema).length).toBeGreaterThan(0);
  });
});
