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
import { exactCurve, bruteForce, fillDepth, quorumOf, priceOrder, capacityWithout, type PlainMarket } from "../src/verify/independent.js";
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
    // Q = 2 here, so the certificate carries a least-cost reinforcement for any 2 withdrawals
    expect(cert.strengthen?.status).toBe("optimal");
    expect(cert.strengthen.k).toBe(2);
    expect(cert.strengthen.quorumAfter === null || cert.strengthen.quorumAfter > 2).toBe(true);
    expect(v.checks.filter((c) => c.name.startsWith("strengthen")).map((c) => c.pass)).toEqual([true, true, true]);
  });

  it("fails when the claimed quorum is edited (digest refreshed)", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.claim.quorum = cert.claim.quorum + 1;
    bad.digest = certificateDigest(bad);
    const v = verifyCertificate(bad);
    expect(v.ok).toBe(false);
    expect(v.checks.find((c) => c.name === "Exit Quorum recomputed independently")?.pass).toBe(false);
  });

  // TD-12: a witness that repeats one controller must not count as Q withdrawals
  it("fails when the witness repeats a controller", () => {
    expect(cert.claim.quorum).toBeGreaterThanOrEqual(2);
    const bad = JSON.parse(JSON.stringify(cert));
    bad.claim.witness = Array.from({ length: bad.claim.quorum }, () => ({ ...cert.claim.witness[0] }));
    bad.digest = certificateDigest(bad);
    const v = verifyCertificate(bad);
    expect(v.ok).toBe(false);
    expect(v.checks.find((c) => c.name.startsWith("witness"))?.pass).toBe(false);
  });

  it("fails on non-finite or negative numbers instead of comparing them", () => {
    for (const edit of [(x: any) => { x.claim.saleSize = null; }, (x: any) => { x.market.prices[0] = -1; }, (x: any) => { x.market.controllers[0].caps[0] = -5; }, (x: any) => { x.claim.worstDepth[1] = null; }, (x: any) => { x.market.controllers[0].bins[0] = 1e9; }]) {
      const bad = JSON.parse(JSON.stringify(cert));
      edit(bad);
      bad.digest = certificateDigest(bad);
      const v = verifyCertificate(bad);
      expect(v.ok).toBe(false);
      expect(v.checks.find((c) => c.name.startsWith("every number is finite"))?.pass).toBe(false);
    }
  });

  it("fails when the market is edited", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.market.controllers[0].caps[0] *= 0.5;
    bad.digest = certificateDigest(bad);
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("bin market rebuilt"))?.pass).toBe(false);
  });

  it("strengthen: the reinforcement verifies on every fixture, side and tolerance", () => {
    let n = 0;
    for (const g of fixtures) for (const side of ["sellX", "sellY"] as const) for (const eps of [0.02, 0.05, 0.1]) {
      const bb = buildMarket(g.snap, { side, partition: "address", unknown: "fixed", nowSec: g.nowSec });
      if (!bb.market.prices.length) continue;
      const RR = dualCurve(bb.market, bb.spotPrice * (1 - eps)).worstDepth;
      for (const k of [1, 2]) {
        if (RR.length <= k || !(RR[k] > 0)) continue;
        const sz = (RR[k - 1] + RR[k]) / 2; // Q = k
        const aa = analyzeSnapshot(g.snap, { side, eps, size: sz, nowSec: g.nowSec });
        const cc = JSON.parse(JSON.stringify(exitCertificate(g.snap, aa, { sizeUsd: null, soldUsd: null, quoteUsd: null, referenceUsed: "pool" })));
        if (!cc.strengthen || cc.strengthen.status !== "optimal") continue;
        const v = verifyCertificate(cc, { bruteForceLimit: 0 });
        const st = v.checks.filter((c) => c.name.startsWith("strengthen"));
        expect(st.length, `${g.name} ${side} ${eps} k=${k}`).toBe(3);
        expect(st.filter((c) => c.pass !== true), `${g.name} ${side} ${eps} k=${k}`).toEqual([]);
        n++;
      }
    }
    expect(n).toBeGreaterThan(6);
  });

  it("strengthen: less liquidity than claimed fails the reinforced-market check", () => {
    if (!cert.strengthen || cert.strengthen.status !== "optimal") return;
    const bad = JSON.parse(JSON.stringify(cert));
    for (const x of bad.strengthen.allocation) { x.capacity *= 0.98; x.quote *= 0.98; }
    bad.strengthen.quote *= 0.98;
    bad.digest = certificateDigest(bad);
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("strengthen: with the added"))?.pass).toBe(false);
  });

  it("strengthen: an inflated cost fails the least-cost check", () => {
    if (!cert.strengthen || cert.strengthen.status !== "optimal") return;
    const bad = JSON.parse(JSON.stringify(cert));
    // same placement claimed at a higher cost per unit: the dual bound no longer reaches it
    for (const x of bad.strengthen.allocation) { x.capacity *= 1.5; x.quote *= 1.5; }
    bad.strengthen.quote *= 1.5;
    bad.digest = certificateDigest(bad);
    const v = verifyCertificate(bad);
    expect(v.checks.find((c) => c.name.startsWith("strengthen: least cost"))?.pass).toBe(false);
    expect(v.ok).toBe(false);
  });

  it("strengthen: a candidate bin priced below τ is rejected", () => {
    if (!cert.strengthen || cert.strengthen.status !== "optimal") return;
    const bad = JSON.parse(JSON.stringify(cert));
    bad.strengthen.candidates[0].netPrice = bad.claim.tau * 0.9;
    bad.digest = certificateDigest(bad);
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("strengthen: candidate"))?.pass).toBe(false);
  });

  it("fails the digest when anything is edited without refreshing it", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.claim.saleSize *= 1.01;
    expect(verifyCertificate(bad).checks.find((c) => c.name.startsWith("digest"))?.pass).toBe(false);
  });
});

describe("SDK at the decisive coalitions (Q−1 and Q)", () => {
  // Fixtures carry decoded state but no live SDK instance, so SDK quotes cannot run offline here
  // (the live BTC/SOL certificate exercises them). These tests pin which states are quoted, that a
  // missing quote is never reported as confirmed, and the verifier's logic on recorded results.
  const f = fixtures.find((x: any) => x.name === "si-sol") ?? fixtures[0];
  const b = buildMarket(f.snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
  const tau = b.spotPrice * 0.95;
  const R = dualCurve(b.market, tau).worstDepth;
  const size = (R[1] + R[2]) / 2; // Q = 2
  const a = analyzeSnapshot(f.snap, { side: "sellX", eps: 0.05, size, nowSec: f.nowSec, verify: true });

  it("quotes the worst Q−1 and Q states, plus k = 1…3", () => {
    expect(a.quorum).toBe(2);
    expect(a.verification!.decisive.map((x) => x.k)).toEqual([1, 2]);
    expect(a.verification!.decisive.map((x) => x.modelDepth)).toEqual([R[1], R[2]]);
    expect(a.verification!.counterfactual.map((c) => c.k)).toEqual([1, 2, 3]);
  });

  it("a missing SDK quote is not reported as confirmed", () => {
    expect(a.verification!.decisive.every((x) => x.agree === null)).toBe(true);
    expect(a.status.decisiveConfirmed).toBe(null);
  });

  // recorded results as a working SDK would report them: its depth equals the market's fill
  const cert = JSON.parse(JSON.stringify(exitCertificate(f.snap, a, { sizeUsd: null, soldUsd: null, quoteUsd: null, referenceUsed: "pool" })));
  const m: PlainMarket = cert.market;
  const order = priceOrder(m.prices);
  for (const d of cert.evidence.sdkQuotes.decisive) {
    const idx = d.removed.map((id: string) => m.controllers.findIndex((c) => c.id === id));
    d.sdkDepth = fillDepth(capacityWithout(m, idx), m.prices, tau, order) * (1 + 1e-9);
    d.sdkFeasible = d.sdkDepth >= size;
  }
  const withSdk = (c: any) => { c.digest = certificateDigest(c); return c; };

  it("the verifier accepts recorded decisive results that match the market", () => {
    const v = verifyCertificate(withSdk(JSON.parse(JSON.stringify(cert))));
    expect(v.checks.find((c) => c.name.startsWith("Meteora SDK at the decisive"))?.pass).toBe(true);
  });

  it("fails when a decisive SDK verdict is edited", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.evidence.sdkQuotes.decisive[1].sdkFeasible = true;
    expect(verifyCertificate(withSdk(bad)).checks.find((c) => c.name.startsWith("Meteora SDK at the decisive"))?.pass).toBe(false);
  });

  it("fails when a decisive SDK depth is edited", () => {
    const bad = JSON.parse(JSON.stringify(cert));
    bad.evidence.sdkQuotes.decisive[0].sdkDepth *= 1.001;
    expect(verifyCertificate(withSdk(bad)).checks.find((c) => c.name.startsWith("Meteora SDK at the decisive"))?.pass).toBe(false);
  });

  // MET/JUP, Dec 4: with the worst controller removed the depth was 20.44 tokens and the SDK's was
  // 146 raw units short (its sequential withdrawal empties bins the engine keeps floor residue in),
  // 7e-6 relative but well inside 2 raw units per bin over the 96 bins the depth spans
  it("a depth gap within the bins' integer rounding passes; one beyond it fails", () => {
    // a recorded state with every controller removed: only fixed liquidity is left, so the depth is
    // small and the rounding allowance, not the 1e-6 relative tolerance, is what decides
    const rawS = 10 ** -b.soldToken.decimals;
    const idx = m.controllers.map((_c, i) => i);
    const capD = capacityWithout(m, idx);
    const dep = fillDepth(capD, m.prices, tau, order);
    const allow = (2 * Array.from(capD).filter((c) => c > 0).length + 1) * rawS;
    expect(allow).toBeGreaterThan(1e-6 * dep * 2);
    expect(dep).toBeLessThan(size);
    const decisive = (sdkDepth: number) => {
      const c = JSON.parse(JSON.stringify(cert));
      // the sale itself does not fit there; recorded as the SDK reports it (fills nothing)
      const sale = { amountIn: size, sdkOut: 0, sdkConsumedIn: 0, engineOut: null, relError: 0, verdict: "agree" };
      c.evidence.sdkQuotes.decisive.push({ k: m.controllers.length, removed: m.controllers.map((x) => x.id), sdkDepth, sdkFeasible: false, sale });
      return verifyCertificate(withSdk(c)).checks.find((x) => x.name.startsWith("Meteora SDK at the decisive"))!;
    };
    const near = decisive(dep - allow * 0.75);
    expect(near.pass).toBe(true);
    expect(near.detail).toContain("-bin rounding");
    expect(decisive(dep - allow * 1.5).pass).toBe(false);
  });

  it("reference sensitivity: the used row is Q, and a higher reference price never raises Q", () => {
    const rows = a.referenceSensitivity!;
    expect(rows.find((r) => r.label === "used")!.quorum).toBe(a.quorum);
    const grid = rows.filter((r) => !r.label.includes(" ")).sort((x, y) => x.relToRef - y.relToRef).map((r) => (r.quorum === null ? Infinity : r.quorum));
    expect(grid.length).toBe(5);
    for (let i = 1; i < grid.length; i++) expect(grid[i]).toBeLessThanOrEqual(grid[i - 1]);
  });
});
