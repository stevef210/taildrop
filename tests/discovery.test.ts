/**
 * Discoveries (src/discovery.ts): certificate-backed claims about the committed recordings. The
 * explanation is computed with the independent checker's code on the certificate's bin market, so it
 * must reproduce the engine's own curves in the recorded pool answer.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { allDiscoveries, explainDisagreement, mad, median, peerContext, recordingDiscoveries, robustZ, DISCOVERY_FORMAT, type RecordingFiles } from "../src/discovery.js";

const root = path.resolve("examples");
const read = (d: string, n: string) => JSON.parse(fs.readFileSync(path.join(root, d, `${n}.json`), "utf8"));
const dirs = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "manifest.json"))).sort();
const recs: RecordingFiles[] = dirs.map((d) => ({ dir: d, manifest: read(d, "manifest"), pool: read(d, "pool"), architect: read(d, "architect"), certificate: read(d, "certificate") }));
const panel = JSON.parse(fs.readFileSync(path.resolve("reports/panel-latest.json"), "utf8"));
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));

describe("robust statistics", () => {
  it("median and MAD", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(mad([1, 2, 3, 4, 100])).toBe(1);
  });
  it("robust z: (x − median) / (1.4826 · MAD), outliers do not move it", () => {
    const peers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(robustZ(5, peers)).toBeCloseTo(0, 12);
    expect(robustZ(9, peers)).toBeCloseTo(4 / (1.4826 * 2), 12);
    expect(robustZ(9, [...peers, 1e9])).toBeCloseTo(robustZ(9, [...peers, 10])!, 12);
  });
  it("is null with too few peers or peers that do not vary", () => {
    expect(robustZ(1, [1, 2, 3])).toBeNull();
    expect(robustZ(1, Array(10).fill(2))).toBeNull();
  });
});

describe("peer context", () => {
  it("only compares the same sale and tolerance", () => {
    const self = { pool: "x", name: "A / SOL", reserveUsd: 100_000, depthUsd: 5000, worst1Usd: 1000, q: 2 };
    expect(peerContext(self, { ...panel, sizeUsd: panel.sizeUsd * 2 }, { sizeUsd: panel.sizeUsd, eps: panel.eps })).toBeNull();
    const p = peerContext(self, panel, { sizeUsd: panel.sizeUsd, eps: panel.eps });
    expect(p).not.toBeNull();
    expect(p!.n).toBeGreaterThanOrEqual(8);
    expect(p!.metrics.map((m) => m.key)).toContain("retained");
  });
});

describe("recorded discoveries", () => {
  const all = allDiscoveries(recs, panel);

  it("are deterministic, uniquely named and exactly one is featured", () => {
    expect(allDiscoveries(recs, panel)).toEqual(all);
    expect(new Set(all.map((d) => d.id)).size).toBe(all.length);
    expect(all.filter((d) => d.featured)).toHaveLength(1);
    expect(all[0].featured).toBe(true);
    for (const d of all) {
      expect(d.format).toBe(DISCOVERY_FORMAT);
      expect(d.id).toBe(`${d.recording}/${d.kind}`);
    }
  });

  it("carry the recording's provenance and certificate", () => {
    for (const d of all) {
      const r = recs.find((x) => x.dir === d.recording)!;
      expect(d.pool).toBe(r.manifest.pool);
      expect(d.provenance.fetchedAt).toBe(r.manifest.read.fetchedAt);
      expect(d.provenance.slot).toBe(r.manifest.read.slot);
      expect(d.provenance.gitCommit).toBe(r.manifest.build.gitCommit);
      expect(d.verification.certificateDigest).toBe(r.manifest.certificateDigest);
      expect(d.verification.certificateDigest).toBe(r.certificate!.digest);
      expect(d.verification.command).toContain(`examples/${d.recording}/certificate.json`);
      expect(d.links.snapshot).toBe(`#/pool/${d.pool}?recorded=1`);
      expect(d.limitations.length).toBeGreaterThan(0);
    }
  });

  it("the featured discovery is a recording where the largest-LP test gives the opposite answer", () => {
    const f = all[0];
    expect(f.kind).toBe("opposite-answer");
    const r = recs.find((x) => x.dir === f.recording)!;
    const c = f.counterfactual!;
    const px = r.pool.market.soldUsd!;
    expect(c.k).toBe(r.pool.quorum);
    expect(c.disagrees).toBe(true);
    expect(c.exact.fails).toBe(true);
    expect(c.conventional.fails).toBe(false);
    expect(rel(c.exact.depthUsd!, r.pool.worstDepth[c.k] * px)).toBeLessThan(1e-12);
    expect(rel(c.conventional.depthUsd!, r.pool.naiveDepth[c.k] * px)).toBeLessThan(1e-12);
    expect(c.overstatement!).toBeGreaterThan(1);
    expect(f.explanation!.facts.length).toBeGreaterThan(1);
  });

  it("the explanation reproduces the engine's curves with the independent checker", () => {
    for (const r of recs) {
      const Q = r.pool.quorum;
      const cert = r.certificate!;
      if (Q === null || Q < 1 || Q > r.pool.naiveDepth.length - 1 || cert.claim.witness?.length !== Q) continue;
      const e = explainDisagreement(cert, Q, cert.claim.witness.map((w) => w.index), { sold: "x", eps: r.manifest.scenario.eps });
      const px = cert.tokens.sold.usd;
      expect(rel(e.exactDepthUsd, r.pool.worstDepth[Q] * px), r.dir).toBeLessThan(1e-9);
      expect(rel(e.conventionalDepthUsd, r.pool.naiveDepth[Q] * px), r.dir).toBeLessThan(1e-9);
      expect(e.exactOnly.length).toBe(e.conventionalOnly.length);
      expect(e.shared + e.exactOnly.length).toBe(Q);
      for (const m of [...e.exactOnly, ...e.conventionalOnly]) {
        expect(m.inBand).toBeGreaterThanOrEqual(0);
        expect(m.inBand).toBeLessThanOrEqual(1 + 1e-12);
        expect(m.aloneUsd).toBeGreaterThanOrEqual(-1e-6);
      }
    }
  });

  it("does not repeat the benchmark TailFact next to the opposite-answer discovery", () => {
    const ds = recordingDiscoveries(recs.find((r) => r.dir === all[0].recording)!, panel);
    expect(ds.some((d) => d.kind === "benchmark-decision" || d.kind === "hidden-dependency")).toBe(false);
  });

  it("a recording without a certificate still yields claims, without an explanation", () => {
    const r = { ...recs.find((x) => x.dir === all[0].recording)!, certificate: null };
    const ds = recordingDiscoveries(r, null);
    expect(ds.length).toBeGreaterThan(0);
    expect(ds.every((d) => d.explanation === null && d.peers === null)).toBe(true);
  });
});
