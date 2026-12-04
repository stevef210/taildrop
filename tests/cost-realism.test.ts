/** Cost realism (web/src/cost-realism.ts): a fixed per-trade cost against the modelled discount. */
import { describe, expect, it } from "vitest";
import { costRealism, legText } from "../web/src/cost-realism.js";

describe("costRealism", () => {
  it("compares on the same basis: slippage + fee all-in, slippage only for price impact", () => {
    expect(costRealism({ discountNow: 0.01, discountK: null, fillsK: null, basis: "all-in" }, 0, 2000).fixed).toBeCloseTo(0.0075, 12);
    expect(costRealism({ discountNow: 0.01, discountK: null, fillsK: null, basis: "impact" }, 0, 2000).fixed).toBeCloseTo(0.005, 12);
  });
  it("says how far the fixed assumption is from the model, now and after the worst k withdrawals", () => {
    const c = costRealism({ discountNow: 0.0072, discountK: 0.031, fillsK: true, basis: "all-in" }, 2, 2000);
    expect(c.now.verdict).toBe("close");
    expect(c.afterK.verdict).toBe("understates");
    expect(c.afterK.ratio).toBeCloseTo(0.031 / 0.0075, 9);
    expect(c.afterK.gapUsd).toBeCloseTo((0.031 - 0.0075) * 2000, 9);
    expect(legText(c.afterK, c.fixed, 2000)).toMatch(/4\.1× the fixed 0\.75 % \(\$47 more on \$2,000\)/);
  });
  it("reports a sale that does not fill instead of a percentage", () => {
    const c = costRealism({ discountNow: 0.004, discountK: null, fillsK: false, basis: "all-in" }, 1, 5000);
    expect(c.now.verdict).toBe("overstates");
    expect(c.afterK.verdict).toBe("no-fill");
    expect(legText(c.afterK, c.fixed, 5000)).toMatch(/does not fill/);
  });
  it("uses the modelled discount now for k = 0 and marks missing numbers unknown", () => {
    const c = costRealism({ discountNow: null, discountK: null, fillsK: null, basis: "all-in" }, 0, 2000);
    expect(c.now.verdict).toBe("unknown");
    expect(c.afterK.verdict).toBe("unknown");
  });
});
