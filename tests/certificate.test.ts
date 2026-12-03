/**
 * Exit Certificates: the independent re-derivation (src/verify/independent.ts) agrees with the
 * engine on captured live pools, a certificate built offline from a fixture verifies, and any
 * edit to its claim or market fails verification.
 */
import { describe, it, expect } from "vitest";
import { buildMarket } from "../src/model/build.js";
import { dualCurve, depth, totalCapacity } from "../src/engine/quorum.js";
import { analyzeSnapshot } from "../src/analysis.js";
import { exitCertificate, certificateDigest } from "../src/certificate.js";
import { verifyCertificate } from "../src/verify/certificate.js";
import { exactCurve, bruteForce, fillDepth, quorumOf, type PlainMarket } from "../src/verify/independent.js";
import { fixtures } from "./load-fixtures.js";

const plain = (b: ReturnType<typeof buildMarket>): PlainMarket => ({
  prices: Array.from(b.market.prices),
  fixed: Array.from(b.market.fixed),
  controllers: b.market.controllers.map((c) => ({ id: c.id, bins: Array.from(c.alloc.bins), caps: Array.from(c.alloc.caps) })),
});

describe("independent dual agrees with the engine", () => {
  for (const f of fixtures) for (const side of ["sellX", "sellY"] as const) for (const eps of [0.01, 0.05, 0.2]) {
    it(`${f.name} ${side} ε=${eps}`, () => {
      const b = buildMarket(f.snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      const tau = b.spotPrice * (1 - eps);
      const engine = dualCurve(b.market, tau).worstDepth;
      const m = plain(b);
      const { R } = exactCurve(m, tau);
      const scale = Math.max(1e-30, R[0]);
      expect(R.length).toBe(engine.length);
      for (let k = 0; k < R.length; k++) expect(Math.abs(R[k] - engine[k]) / scale).toBeLessThan(1e-9);
      expect(Math.abs(fillDepth(totalCapacity(b.market), m.prices, tau) - depth(totalCapacity(b.market), b.market.prices, tau)) / scale).toBeLessThan(1e-9);
      if (m.controllers.length <= 100) expect(Math.abs(bruteForce(m, tau, 1) - R[1]) / scale).toBeLessThan(1e-9);
      if (m.controllers.length <= 30) expect(Math.abs(bruteForce(m, tau, 2) - R[2]) / scale).toBeLessThan(1e-9);
    });
  }
});

describe("certificate round trip", () => {
  const f = fixtures.find((x: any) => x.name === "si-sol") ?? fixtures[0];
  const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
  // a sale sized so the quorum is small but not zero
  const R = dualCurve(b.market, b.spotPrice * 0.95).worstDepth;
  const size = (R[1] + R[2]) / 2;
  const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size, nowSec: f.nowSec });
  const cert = JSON.parse(JSON.stringify(exitCertificate(f.snap, a, { sizeUsd: null, soldUsd: null, quoteUsd: null, referenceUsed: "pool" })));

  it("verifies", () => {
    expect(cert.claim.quorum).toBe(quorumOf(R, size));
    const v = verifyCertificate(cert);
    const failed = v.checks.filter((c) => c.pass === false);
    expect(failed).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.checks.find((c) => c.name.startsWith("witness"))?.pass).toBe(true);
  });

  it("fails when the claimed quorum is edited (digest refreshed)", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.claim.quorum = cert.claim.quorum + 1;
    bad.digest = certificateDigest(bad);
    const v = verifyCertificate(bad);
    expect(v.ok).toBe(false);
    expect(v.checks.find((c) => c.name === "Exit Quorum recomputed independently")?.pass).toBe(false);
  });

  it("fails when the market is edited", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.market.controllers[0].caps[0] *= 0.5;
    bad.digest = certificateDigest(bad);
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("bin market rebuilt"))?.pass).toBe(false);
  });

  it("fails the digest when anything is edited without refreshing it", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.claim.saleSize *= 1.01;
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("digest"))?.pass).toBe(false);
  });
});
