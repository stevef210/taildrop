/** The Sensitivity tab's reference-price swing (web/src/sensitivity-model.ts). */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { referenceSwing, refShiftText } from "../web/src/sensitivity-model.js";

describe("referenceSwing", () => {
  it("finds the recorded KLED swing: Q 10 at −2% to Q 5 at +2%", () => {
    const a = JSON.parse(readFileSync(new URL("../examples/kled-sol/pool.json", import.meta.url), "utf8"));
    const s = referenceSwing(a.referenceSensitivity)!;
    expect(s.changes).toBe(true);
    expect(s.used.quorum).toBe(8);
    expect([s.high.quorum, s.high.label]).toEqual([10, "−2%"]);
    expect([s.low.quorum, s.low.label]).toEqual([5, "+2%"]);
  });
  it("reports no change when every reference gives the used Q", () => {
    const s = referenceSwing([{ label: "−1%", relToRef: -0.01, quorum: 3 }, { label: "used", relToRef: 0, quorum: 3 }, { label: "+1%", relToRef: 0.01, quorum: 3 }])!;
    expect(s.changes).toBe(false);
  });
  it("treats ∞ (null) as the most withdrawals", () => {
    const s = referenceSwing([{ label: "−1%", relToRef: -0.01, quorum: null }, { label: "used", relToRef: 0, quorum: 4 }])!;
    expect(s.high.quorum).toBeNull();
    expect(s.low.quorum).toBe(4);
  });
  it("is null without a used row or with one row", () => {
    expect(referenceSwing([{ label: "used", relToRef: 0, quorum: 1 }])).toBeNull();
    expect(referenceSwing([{ label: "a", relToRef: 0, quorum: 1 }, { label: "b", relToRef: 0.01, quorum: 2 }])).toBeNull();
    expect(referenceSwing(null)).toBeNull();
  });
  it("words the shift", () => {
    expect(refShiftText({ label: "−2%", relToRef: -0.02000000001, quorum: 1 })).toBe("−2% from the reference");
    expect(refShiftText({ label: "+1%", relToRef: 0.01, quorum: 1 })).toBe("+1% from the reference");
  });
});
