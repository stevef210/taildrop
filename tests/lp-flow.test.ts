/**
 * Per-bin LP flow (scripts/lib/lp-flow.ts): swaps leave bin liquidity at bin price unchanged, so they
 * write no flow; adds and removals are measured exactly, inside and outside the sale band; anchors and
 * flows rebuild later profiles.
 */
import { describe, expect, it } from "vitest";
import { applyFlow, binPrice, deltaDecode, deltaEncode, flowBetween, inBand, isAnchorCycle, lpFlowField, profileFromAnchor, profileOf, type SnapLike } from "../scripts/lib/lp-flow.js";

const DX = 6, DY = 9, STEP = 25, ACTIVE = 100;
const units = (x: number, d: number) => BigInt(Math.round(x * 10 ** d));
function snap(bins: Record<number, [number, number]>, activeId = ACTIVE): SnapLike {
  return {
    binStep: STEP, activeId, tokenX: { decimals: DX }, tokenY: { decimals: DY },
    bins: new Map(Object.entries(bins).map(([id, [x, y]]) => [Number(id), { amountX: units(x, DX), amountY: units(y, DY) }])),
  };
}
const p = (id: number) => binPrice(STEP, id, DX, DY);
// quote (Y) below the active bin, base (X) above, both in the active bin
const base: Record<number, [number, number]> = { 96: [0, 40], 97: [0, 50], 98: [0, 60], 99: [0, 70], 100: [3, 30], 101: [5, 0], 102: [6, 0], 103: [7, 0] };

describe("lp flow", () => {
  it("writes no flow for a swap through several bins", () => {
    // a sell of X walks down from bin 100 to 98: bins 100 and 99 turn fully into X and 98 partly,
    // each conversion at that bin's own price
    const a = profileOf(snap(base));
    const after = { ...base };
    after[100] = [3 + 30 / p(100), 0];
    after[99] = [70 / p(99), 0];
    after[98] = [20 / p(98), 40];
    const b = profileOf(snap(after, 98));
    const f = flowBetween(a, b, 98, "sellX");
    expect(f.n).toBe(0);
    expect(f.in).toBe(0);
    expect(f.out).toBe(0);
    expect(Math.abs(b.total - a.total) / a.total).toBeLessThan(1e-9);
    expect(f.w1!).toBeLessThan(1e-9); // integer rounding of token amounts only
  });

  it("measures adds and removals exactly, and splits the sale band", () => {
    const a = profileOf(snap(base));
    const after = { ...base, 97: [0, 50 + 25] as [number, number], 102: [0, 0] as [number, number], 90: [0, 10] as [number, number] };
    const b = profileOf(snap(after));
    const f = flowBetween(a, b, ACTIVE, "sellX");
    expect(f.n).toBe(3);
    expect(deltaDecode(f.ids)).toEqual([90, 97, 102]);
    expect(f.in!).toBeCloseTo(35, 5);
    expect(f.out!).toBeCloseTo(6 * p(102), 5);
    // 5 % band at 25 bps bins: ln(1/0.95)/ln(1.0025) = 20.5 bins, so 90 and 97 are in, 102 (above) is not
    expect(inBand(90, ACTIVE, STEP, "sellX", 0.05)).toBe(true);
    expect(inBand(102, ACTIVE, STEP, "sellX", 0.05)).toBe(false);
    expect(f.band["0.05"]!).toBeCloseTo(35, 5);
    // 2 % band is 8.1 bins wide: 97 in, 90 out
    expect(f.band["0.02"]!).toBeCloseTo(25, 5);
    expect(f.w1!).toBeGreaterThan(0);
  });

  it("selling Y uses the bins above the active bin", () => {
    expect(inBand(105, ACTIVE, STEP, "sellY", 0.05)).toBe(true);
    expect(inBand(95, ACTIVE, STEP, "sellY", 0.05)).toBe(false);
  });

  it("anchors and flows rebuild the later profile", () => {
    const a = profileOf(snap(base));
    const after = { ...base, 97: [0, 75] as [number, number], 103: [2, 0] as [number, number] };
    const b = profileOf(snap(after));
    const first = lpFlowField(a, undefined, { cycleId: "2026-12-05T03:30:00.000Z", activeId: ACTIVE, side: "sellX", yUsd: 150 });
    expect(first.flow).toBeNull();
    expect(first.anchor).toBeDefined();
    const second = lpFlowField(b, { cycle: "2026-12-05T03:30:00.000Z", slot: 1, profile: a }, { cycleId: "2026-12-05T04:00:00.000Z", activeId: ACTIVE, side: "sellX", yUsd: 150 });
    expect(second.anchor).toBeUndefined();
    const rebuilt = applyFlow(profileFromAnchor(STEP, first.anchor!), second.flow!);
    expect(rebuilt.ids).toEqual(b.ids);
    rebuilt.m.forEach((v, i) => expect(Math.abs(v - b.m[i]) / b.m[i]).toBeLessThan(1e-6));
  });

  it("writes anchors at 00/06/12/18 UTC and round-trips bin ids", () => {
    expect(isAnchorCycle("2026-12-05T06:00:00.000Z")).toBe(true);
    expect(isAnchorCycle("2026-12-05T06:30:00.000Z")).toBe(false);
    expect(isAnchorCycle("2026-12-05T07:00:00.000Z")).toBe(false);
    const ids = [-5000, -4999, -12, 0, 3, 4400];
    expect(deltaDecode(deltaEncode(ids))).toEqual(ids);
  });
});
