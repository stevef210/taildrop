/**
 * The committed recorded pools (examples/<dir>/, written by scripts/record-example.ts) that the
 * web app opens without Solana RPC or CoinGecko: every file comes from one chain read, the
 * passport carries this certificate, and the certificate re-derives offline.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { verifyCertificate } from "../src/verify/certificate.js";
import { certificateDigest } from "../src/certificate.js";

const root = path.resolve("examples");
const dirs = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "manifest.json"))).sort();

it("records BTC/SOL and the demo pools, each pool once", () => {
  expect(dirs).toContain("btc-sol");
  const pools = dirs.map((d) => JSON.parse(fs.readFileSync(path.join(root, d, "manifest.json"), "utf8")).pool);
  expect(new Set(pools).size).toBe(pools.length);
});

describe.each(dirs)("recorded pool %s", (d) => {
  const dir = path.join(root, d);
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"));
  const m = read("manifest");
  const pool = read("pool"), cert = read("certificate"), passport = read("passport");

  it("has every file the manifest lists", () => {
    expect(m.format).toBe("taildrop-recorded-example/1");
    for (const f of m.files) expect(fs.existsSync(path.join(dir, `${f}.json`)), f).toBe(true);
  });

  it("comes from one chain read of the pool it names", () => {
    expect(pool.pool).toBe(m.pool);
    expect(cert.pool.address).toBe(m.pool);
    expect(pool.fetchedAt).toBe(m.read.fetchedAt);
    expect(cert.snapshotRead.fetchedAt).toBe(m.read.fetchedAt);
    expect(cert.snapshotRead.slots.pair).toBe(m.read.slot);
    expect(pool.tokens.sold.mint).toBe(m.soldMint);
    expect(pool.quorum).toBe(m.quorum);
    for (const name of ["architect", "changes"]) {
      const r = read(name);
      expect(r.pool, name).toBe(m.pool);
      expect(Math.abs(r.soldUsd - pool.market.soldUsd)).toBeLessThanOrEqual(1e-9 * pool.market.soldUsd);
    }
  });

  it("a recorded cost curve and history series belong to this read (recordings since Dec 4)", () => {
    const arch = read("architect");
    // the Strengthen tab hides the curve section when a recording lacks it: every recording with a
    // finite Q carries one (scripts/recorded-add-curve.ts, from the certificate's own snapshot)
    if (pool.quorum !== null) expect(Array.isArray(arch.curve) && arch.curve.length > 0).toBe(true);
    // the +5% capacity buffer: the same budgets, re-optimised for the larger sale
    if (pool.quorum !== null) {
      expect(arch.buffered.rate).toBe(0.05);
      expect(arch.buffered.size).toBeCloseTo(arch.size * 1.05, 6);
      expect(arch.buffered.targets.map((t: { k: number }) => t.k)).toEqual(arch.targets.map((t: { k: number }) => t.k));
    }
    if (Array.isArray(arch.curve) && arch.curve.length) {
      const ks = arch.curve.map((p: { k: number }) => p.k);
      expect(ks).toEqual(ks.map((_: number, i: number) => ks[0] + i)); // every k, in order
      if (pool.quorum !== null) expect(ks[0]).toBeLessThanOrEqual(Math.max(0, pool.quorum - 1));
      // A(k) never falls as k grows
      const A = arch.curve.map((p: { status: string; quote: number | null }) => (p.status === "already-met" ? 0 : p.quote));
      for (let i = 1; i < A.length; i++) if (A[i] !== null && A[i - 1] !== null) expect(A[i]).toBeGreaterThanOrEqual(A[i - 1] * (1 - 1e-9));
    }
    if (fs.existsSync(path.join(dir, "series.json"))) {
      const series = read("series");
      for (const p of series.points) expect(Date.parse(p.at)).toBeLessThan(Date.parse(m.read.fetchedAt));
    }
  });

  it("passport carries this certificate, and neither was edited", () => {
    expect(cert.digest).toBe(m.certificateDigest);
    expect(certificateDigest(cert)).toBe(cert.digest);
    expect(passport.verification.certificate.digest).toBe(cert.digest);
  });

  it("certificate verifies offline", () => {
    const { ok, checks } = verifyCertificate(cert);
    expect(checks.filter((c) => c.pass === false).map((c) => c.name)).toEqual([]);
    expect(ok).toBe(true);
  });
});
