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
