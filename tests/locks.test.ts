/**
 * Lock-expiry schedule (src/locks.ts): when locks release, capacity moves from fixed to
 * withdrawable, so R_0 is unchanged and R_k (k ≥ 1) can only fall; the schedule is ordered and
 * ends with nothing locked.
 */
import { describe, it, expect } from "vitest";
import { lockSchedule } from "../src/locks.js";
import { buildMarket } from "../src/model/build.js";
import { fixtures } from "./load-fixtures.js";
import type { PoolSnapshot } from "../src/data/meteora.js";
type Pos = PoolSnapshot["positions"][number];

describe("lock-expiry schedule", () => {
  for (const f of fixtures) {
    it(`${f.name}: synthetic locks on the largest positions release in order`, () => {
      const total = (p: Pos) => p.shares.reduce((s: bigint, x: bigint) => s + x, 0n);
      const positions = [...(f.snap.positions as Pos[])].sort((a, b) => Number(total(b) - total(a)));
      const pick = new Set(positions.slice(0, 4).map((p) => p.address));
      let step = 0n;
      const snap = {
        ...f.snap,
        positions: (f.snap.positions as Pos[]).map((p) => (pick.has(p.address) ? { ...p, lockReleasePoint: f.snap.currentPoint + 1000n * ++step } : { ...p, lockReleasePoint: 0n })),
      };
      const side = "sellX" as const;
      const b = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec: f.nowSec });
      if (!b.market.prices.length) return;
      const tau = b.spotPrice * 0.95;
      const s = lockSchedule(snap, { side, tau, nowSec: f.nowSec });
      expect(s.lockedPositions).toBe(4);
      expect(s.distinctReleases).toBe(4);
      expect(s.events.length).toBe(4);
      for (let i = 1; i < s.events.length; i++) expect(s.events[i].atSec).toBeGreaterThan(s.events[i - 1].atSec);
      expect(s.events.at(-1)!.lockedCapacityAfter).toBe(0);
      expect(s.events.at(-1)!.positionsReleased).toBe(4);
      let prev = s.now;
      for (const e of s.events) {
        expect(Math.abs(e.worstDepth[0] - s.now.worstDepth[0])).toBeLessThanOrEqual(1e-9 * Math.max(1, s.now.worstDepth[0]));
        // a released lock can add a controller, so the earlier curve may be shorter: past its end it stays at its last value
        const at = (w: number[], k: number) => w[Math.min(k, w.length - 1)];
        for (let k = 1; k < e.worstDepth.length; k++) expect(e.worstDepth[k]).toBeLessThanOrEqual(at(prev.worstDepth, k) * (1 + 1e-9) + 1e-12);
        expect(e.lockedCapacityAfter).toBeLessThanOrEqual(prev.lockedCapacityAfter + 1e-12);
        prev = e;
      }
    });
  }

  it("no locks: empty schedule", () => {
    const f = fixtures[0];
    const snap = { ...f.snap, positions: (f.snap.positions as Pos[]).map((p) => ({ ...p, lockReleasePoint: 0n })) };
    const b = buildMarket(snap, { side: "sellX", partition: "address", unknown: "fixed", nowSec: f.nowSec });
    const s = lockSchedule(snap, { side: "sellX", tau: b.spotPrice * 0.95, nowSec: f.nowSec });
    expect(s.events).toEqual([]);
    expect(s.lockedPositions).toBe(0);
  });
});
