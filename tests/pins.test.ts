/**
 * Cross-tab consistency (P0): every tab of one page view reads one snapshot, valued at one instant.
 *  - SnapshotPins keeps recent reads per pool, bounded, and finds them by fetchedAt;
 *  - for the same snapshot, the pool analysis (header, Overview), the change attribution's
 *    "now" state (What changed) and the architect's starting point (Strengthen) agree exactly.
 */
import { describe, it, expect } from "vitest";
import { SnapshotPins, evalSec } from "../src/pins.js";
import { analyzeSnapshot, thresholdFor } from "../src/analysis.js";
import { attributeChange, stateDepth } from "../src/attribution.js";
import { designReinforcement } from "../src/architect.js";
import { buildMarket } from "../src/model/build.js";
import { ExitQuorumService } from "../src/service.js";
import { fixtures } from "./load-fixtures.js";
import type { PoolSnapshot } from "../src/data/meteora.js";

const read = (pool: string, minutes: number) => ({ pool, fetchedAt: new Date(Date.parse("2026-12-04T16:00:00Z") + minutes * 60_000).toISOString() });

describe("SnapshotPins", () => {
  it("finds a read by pool and fetchedAt, keeps the newest per pool, and expires unused reads", () => {
    let t = 0;
    const pins = new SnapshotPins(2, 60_000, 10, () => t);
    const a = read("P", 0), b = read("P", 1), c = read("P", 2);
    pins.add(a); pins.add(b);
    expect(pins.get("P", a.fetchedAt)).toBe(a);
    pins.add(c);
    expect(pins.get("P", a.fetchedAt)).toBeNull(); // only the newest 2 per pool
    expect(pins.get("P", c.fetchedAt)).toBe(c);
    t = 50_000;
    expect(pins.get("P", b.fetchedAt)).toBe(b); // a hit extends its lifetime
    t = 100_000;
    expect(pins.get("P", c.fetchedAt)).toBeNull(); // unused for 100 s > 60 s
    expect(pins.get("P", b.fetchedAt)).toBe(b);
  });

  it("drops the least recently used read when over the total cap", () => {
    let t = 0;
    const pins = new SnapshotPins(3, 60_000, 2, () => t);
    const a = read("A", 0), b = read("B", 0), c = read("C", 0);
    pins.add(a); t = 1; pins.add(b); t = 2;
    pins.get("A", a.fetchedAt); t = 3;
    pins.add(c);
    expect(pins.size()).toBe(2);
    expect(pins.get("B", b.fetchedAt)).toBeNull();
    expect(pins.get("A", a.fetchedAt)).toBe(a);
  });

  it("the service answers a request pinned by `at` from that read, without a new chain read", async () => {
    const svc = new ExitQuorumService("http://127.0.0.1:1");
    const snap = fixtures[0].snap as PoolSnapshot;
    svc.pins.add(snap);
    const r = await svc.read(snap.pool, snap.fetchedAt);
    expect(r.snap).toBe(snap);
  });
});

describe("one snapshot, one answer on every tab", () => {
  for (const f of fixtures) {
    it(`${f.name}: analysis, What changed "now" and Strengthen's start agree`, () => {
      const B = f.snap as PoolSnapshot;
      const A: PoolSnapshot = { ...B, fetchedAt: new Date(Date.parse(B.fetchedAt) - 3 * 60_000).toISOString() };
      const nowSec = evalSec(B);
      const side = buildMarket(B, { side: "sellX", partition: "address", unknown: "fixed", nowSec }).market.prices.length ? "sellX" : "sellY";
      const built = buildMarket(B, { side, partition: "address", unknown: "fixed", nowSec });
      const R0 = built.market.prices.length ? analyzeSnapshot(B, { side, eps: 0.05, nowSec }).baselineDepth : 0;
      const size = R0 * 0.3 || 1;
      const a = analyzeSnapshot(B, { side, eps: 0.05, size, nowSec });
      const t = attributeChange(A, B, { side, eps: 0.05, size, kMaxAuto: 64, ownersMax: 0 });
      const s = stateDepth(B, { side, eps: 0.05, size, kMax: 64 });
      const rel = (x: number, y: number) => Math.abs(x - y) / Math.max(1e-12, Math.abs(x), Math.abs(y));

      expect(t.after.fetchedAt).toBe(a.fetchedAt);
      expect(rel(t.after.tau, a.params.tau)).toBeLessThan(1e-12);
      expect(rel(t.after.worstDepth[0], a.baselineDepth)).toBeLessThan(1e-9);
      const n = Math.min(a.worstDepth.length, t.after.worstDepth.length);
      expect(n).toBeGreaterThan(1);
      for (let k = 0; k < n; k++) {
        expect(rel(t.after.worstDepth[k], a.worstDepth[k])).toBeLessThan(1e-9);
        expect(rel(s.worstDepth[k], a.worstDepth[k])).toBeLessThan(1e-9);
      }
      expect(t.after.quorum).toBe(a.quorum);
      expect(s.quorum).toBe(a.quorum);
      // the budgets reach Q (Q − 1 and Q can be picked) when Q is within the 64 computed
      if (a.quorum !== null && a.quorum <= 64) expect(t.params.kMax).toBeGreaterThanOrEqual(a.quorum);

      // Strengthen starts from the same R_1 (same read, same clock, same threshold)
      const tau = thresholdFor(built, { eps: 0.05 });
      expect(rel(tau, a.params.tau)).toBeLessThan(1e-12);
      const arch = designReinforcement(built, tau, size, 1);
      if (arch.frontier[0]) expect(rel(arch.frontier[0].before, a.worstDepth[1])).toBeLessThan(1e-9);
    });
  }
});
