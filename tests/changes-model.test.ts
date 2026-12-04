/** "What changed": the margin card's state and the history plot's time axis (web/src/changes-model.ts). */
import { describe, expect, it } from "vitest";
import { marginState, tickLabel, timeAxis } from "../web/src/changes-model.js";

describe("marginState", () => {
  it("KLED: −$1,235 → +$103 crosses into passing, an improvement", () => {
    expect(marginState(-1235, 103, 2000)).toBe("crossed-better");
  });
  it("fits → fails is a crossing for the worse", () => {
    expect(marginState(300, -5, 2000)).toBe("crossed-worse");
  });
  it("near within 10% of the sale without crossing, else none", () => {
    expect(marginState(150, 500, 2000)).toBe("near");
    expect(marginState(-150, -900, 2000)).toBe("near");
    expect(marginState(500, 900, 2000)).toBe("none");
  });
});

describe("timeAxis", () => {
  const H = 3_600_000;
  const t = (h: number) => Date.UTC(2026, 11, 3, 0) + h * H;
  it("places ticks on round UTC steps within the range", () => {
    const ax = timeAxis([t(1), t(2), t(3), t(40)], 6);
    expect(ax.step).toBe(12 * H);
    expect(ax.ticks).toEqual([t(12), t(24), t(36)]);
  });
  it("marks a collection gap far longer than the usual interval", () => {
    const ax = timeAxis([t(0), t(1), t(2), t(3), t(30), t(31)], 6);
    expect(ax.gaps).toEqual([{ from: t(3), to: t(30), i: 3 }]);
  });
  it("evenly kept snapshots have no gap, and short ones never count", () => {
    expect(timeAxis([t(0), t(8), t(16), t(24)], 6).gaps).toEqual([]);
    expect(timeAxis([t(0), t(0.1), t(0.2), t(2)], 6).gaps).toEqual([]);
  });
  it("one point still gives a usable range", () => {
    const ax = timeAxis([t(5)], 4);
    expect(ax.t1).toBeGreaterThan(ax.t0);
  });
});

describe("tickLabel", () => {
  it("names the day on day steps and at midnight, else only the time", () => {
    const d = Date.UTC(2026, 11, 4, 0);
    expect(tickLabel(d, 24 * 3_600_000, false)).toBe("Dec 4");
    expect(tickLabel(d, 6 * 3_600_000, false)).toBe("Dec 4 00:00");
    expect(tickLabel(d + 6 * 3_600_000, 6 * 3_600_000, false)).toBe("06:00");
    expect(tickLabel(d + 6 * 3_600_000, 6 * 3_600_000, true)).toBe("Dec 4 06:00");
  });
});
