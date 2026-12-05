import { describe, expect, it } from "vitest";
import { fractionText, linkedOf } from "../web/src/anatomy-model.js";

describe("fractionText (Exit Anatomy fractions of modeled coalitions)", () => {
  it("says 'all of them' only when every coalition fails", () => {
    expect(fractionText("18", "18")).toBe("all of them");
    // OPENAI/USDC recording, k = 3 and k = 4: most fail, not all (was shown as "all of them")
    expect(fractionText("594", "816")).toBe("73%");
    expect(fractionText("2638", "3060")).toBe("86%");
    expect(fractionText("2999", "3000")).toBe("over 99%");
  });
  it("uses a percentage down to one in ten, so 81 of 153 is not '1 in 2' and 5 of 18 not '1 in 4'", () => {
    expect(fractionText("81", "153")).toBe("53%");
    expect(fractionText("5", "18")).toBe("28%");
    expect(fractionText("1", "10")).toBe("1 in 10");
    // BTC/SOL recording, k = 1
    expect(fractionText("9", "74")).toBe("12%");
  });
  it("keeps '1 in N' for rare failures (the KLED recording)", () => {
    expect(fractionText("29", "2558620845")).toBe("1 in 88.2 million");
    expect(fractionText("857601", "342700125300")).toBe("1 in 399,603");
    expect(fractionText("29", "377348994")).toBe("1 in 13 million");
  });
  it("is null when nothing fails or a count is missing", () => {
    expect(fractionText("0", "100")).toBeNull();
    expect(fractionText(null, "100")).toBeNull();
    expect(fractionText("3", undefined)).toBeNull();
  });
});

describe("linkedOf (wallet-links heading)", () => {
  it("names how many of the wallets the table shows when it cannot show them all", () => {
    expect(linkedOf(5, 5)).toBe("");
    expect(linkedOf(5, 3)).toBe("");
    expect(linkedOf(5, null)).toBe("");
    // Q = 1 with 20 single wallets that stop the sale: the census count, not the 12 participants kept
    expect(linkedOf(5, 20)).toBe(" (5 of 20)");
    expect(linkedOf(5, 1647)).toBe(" (5 of 1,647)");
  });
});
