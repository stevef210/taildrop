import { describe, expect, it } from "vitest";
import { nextSlot } from "./live.js";

const ms = (iso: string) => Date.parse(iso);
const iso = (t: number) => new Date(t).toISOString();
const G = 20 * 60_000;

describe("live runner slots (:20 and :50 UTC)", () => {
  it("waits for the next slot, and catches up the current one only within the grace period", () => {
    expect(iso(nextSlot(ms("2026-12-12T16:15:00Z"), null, 20, G))).toBe("2026-12-12T16:20:00.000Z"); // 15:50 is 25 min old: skipped
    expect(iso(nextSlot(ms("2026-12-12T16:05:00Z"), null, 20, G))).toBe("2026-12-12T15:50:00.000Z"); // 15 min late: caught up
    expect(iso(nextSlot(ms("2026-12-12T16:25:00Z"), null, 20, G))).toBe("2026-12-12T16:20:00.000Z"); // 5 min late: run it now
    expect(iso(nextSlot(ms("2026-12-12T16:45:00Z"), null, 20, G))).toBe("2026-12-12T16:50:00.000Z"); // 25 min late: skip it
    expect(iso(nextSlot(ms("2026-12-12T16:50:00Z"), null, 20, G))).toBe("2026-12-12T16:50:00.000Z");
    expect(iso(nextSlot(ms("2026-12-12T23:55:00Z"), null, 20, G))).toBe("2026-12-12T23:50:00.000Z");
    expect(iso(nextSlot(ms("2026-12-13T00:15:00Z"), null, 20, G))).toBe("2026-12-13T00:20:00.000Z");
  });

  it("never decides a slot the store already has a tick for (restart after a crash)", () => {
    expect(iso(nextSlot(ms("2026-12-12T16:25:00Z"), "2026-12-12T16:20:00.000Z", 20, G))).toBe("2026-12-12T16:50:00.000Z");
    // a clock behind the store (or a tick written by a later slot) moves past the stored tick
    expect(iso(nextSlot(ms("2026-12-12T16:25:00Z"), "2026-12-12T17:20:00.000Z", 20, G))).toBe("2026-12-12T17:50:00.000Z");
  });
});
