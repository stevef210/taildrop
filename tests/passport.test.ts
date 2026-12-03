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
import { liquidityPassport, passportDigest, PASSPORT_FORMAT } from "../src/passport.js";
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
