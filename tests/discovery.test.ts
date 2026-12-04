/**
 * Discoveries (src/discovery.ts): certificate-backed claims about the committed recordings. The
 * explanation is computed with the independent checker's code on the certificate's bin market, so it
 * must reproduce the engine's own curves in the recorded pool answer.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { allDiscoveries, explainDisagreement, mad, median, peerContext, peerSummary, recordingDiscoveries, robustZ, DISCOVERY_FORMAT, type RecordingFiles } from "../src/discovery.js";
import { parseDiscoveryPath, resolveDiscovery } from "../src/discovery-id.js";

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
    expect(p!.compared).toBe(p!.metrics.filter((m) => m.z !== null).length);
  });
  it("a missing z-score is no comparison, never 'close to the median'", () => {
    expect(peerSummary([{ label: "A", z: null }, { label: "B", z: null }])).toEqual({ compared: 0, close: false, noComparison: ["A", "B"] });
    expect(peerSummary([{ label: "A", z: 0.2 }, { label: "B", z: null }])).toEqual({ compared: 1, close: true, noComparison: ["B"] });
    expect(peerSummary([{ label: "A", z: 0.2 }, { label: "B", z: -1.5 }]).close).toBe(false);
    expect(peerSummary([]).close).toBe(false);
  });
});

describe("discovery links", () => {
  it("parse permanent, latest and the older two-part form", () => {
    const p = parseDiscoveryPath("kled-Diy8bJcV/477460877/c007c8bc/opposite-answer/c39a0510");
    expect(p).toEqual({ type: "permanent", id: "kled-Diy8bJcV/477460877/c007c8bc/opposite-answer/c39a0510", parts: { slug: "kled", poolPrefix: "Diy8bJcV", slot: 477460877, scenario: "c007c8bc", kind: "opposite-answer", digest: "c39a0510" } });
    expect(parseDiscoveryPath("latest/kled-sol/opposite-answer")).toMatchObject({ type: "latest", latestId: "kled-sol/opposite-answer" });
    expect(parseDiscoveryPath("kled-sol/opposite-answer")).toMatchObject({ type: "latest", latestId: "kled-sol/opposite-answer" });
    expect(parseDiscoveryPath("kled/1/x").type).toBe("invalid");
    expect(parseDiscoveryPath("kled-Diy8bJcV/notaslot/c007c8bc/opposite-answer/c39a0510").type).toBe("invalid");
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
      expect(d.latestId).toBe(`${d.recording}/${d.kind}`);
    }
  });

  it("permanent ids carry pool, slot, scenario hash, kind and certificate digest, and resolve only to that evidence", () => {
    for (const d of all) {
      const ref = parseDiscoveryPath(d.id);
      expect(ref.type).toBe("permanent");
      if (ref.type !== "permanent") continue;
      expect(d.pool.startsWith(ref.parts.poolPrefix)).toBe(true);
      expect(ref.parts.slot).toBe(d.provenance.slot);
      expect(ref.parts.scenario).toBe(d.scenarioHash.slice(0, 8));
      expect(ref.parts.kind).toBe(d.kind);
      expect(d.verification.certificateDigest.startsWith(ref.parts.digest)).toBe(true);
      expect(resolveDiscovery(all, ref).found).toBe(d);
      expect(resolveDiscovery(all, parseDiscoveryPath(d.links.latest.replace("#/discoveries/", ""))).found).toBe(d);
      expect(d.links.permanent).toBe(`#/discoveries/${d.id}`);
    }
    // the same pool and kind, but another certificate (a replaced recording): gone, with the current one offered
    const f = all[0], parts = f.id.split("/");
    const stale = parseDiscoveryPath([...parts.slice(0, 4), "00000000"].join("/"));
    const r = resolveDiscovery(all, stale);
    expect(r.found).toBeNull();
    expect(r.current).toBe(f);
    // another slot or another scenario is not the same evidence either
    expect(resolveDiscovery(all, parseDiscoveryPath([parts[0], "1", ...parts.slice(2)].join("/"))).found).toBeNull();
    expect(resolveDiscovery(all, parseDiscoveryPath([parts[0], parts[1], "ffffffff", ...parts.slice(3)].join("/"))).found).toBeNull();
  });

  it("the scenario hash changes with the sale", () => {
    const r = recs.find((x) => x.dir === all[0].recording)!;
    const other = recordingDiscoveries({ ...r, manifest: { ...r.manifest, scenario: { ...r.manifest.scenario, sizeUsd: 2001 } } }, null);
    expect(other[0].scenarioHash).not.toBe(all[0].scenarioHash);
    expect(other[0].id).not.toBe(all[0].id);
  });

  it("the badge covers the execution model only; every discovery lists the other statuses separately", () => {
    for (const d of all) {
      expect(d.verification.badge).toMatch(/^Underlying execution model: /);
      const keys = d.statuses.map((s) => s.key);
      for (const k of ["model", "optimization", "coverage", "history", "reinforcement", "deployment"]) expect(keys, d.id).toContain(k);
      expect(d.statuses.find((s) => s.key === "deployment")!.state).toBe("not-claimed");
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

  it("KLED/SOL: the audit's figures, the price-aware baselines next to the largest-LP test, and an honest claim", () => {
    const f = all.find((d) => d.recording === "kled-sol" && d.kind === "opposite-answer")!;
    const c = f.counterfactual!;
    expect(c.k).toBe(8);
    expect(c.conventional.quorum).toBe(19);
    expect(c.conventional.depthUsd!).toBeCloseTo(4059.53, 2);
    expect(c.exact.depthUsd!).toBeCloseTo(1821.93, 2);
    expect(c.baselines.map((b) => b.key)).toEqual(["in-band-capacity", "solo-impact"]);
    for (const b of c.baselines) {
      expect(b.depthUsd!).toBeCloseTo(1821.93, 2);
      expect(b.quorum).toBe(8);
      expect(b.recoversExact).toBe(true);
    }
    expect(f.reinforcement!.costUsd!).toBeCloseTo(100.34, 2);
    expect(f.kicker).toContain("largest-LP");
    const text = [f.claim, f.plain, f.detail, ...f.limitations].join(" ");
    expect(text).toMatch(/in-band capacity ranking and solo-impact ranking/);
    expect(text).not.toMatch(/only the exact/i);
    expect(text).not.toMatch(/every (ordinary )?measure/i);
  });

  it("price-aware baselines recover the exact Q on every recording", () => {
    for (const r of recs) {
      const d = recordingDiscoveries(r, null).find((x) => x.counterfactual);
      if (!d) continue;
      for (const b of d.counterfactual!.baselines) expect(b.quorum, `${r.dir} ${b.key}`).toBe(r.pool.quorum);
    }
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
