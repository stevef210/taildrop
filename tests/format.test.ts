import { describe, expect, it } from "vitest";
import { usd, usdTick } from "../web/src/format.js";

describe("usdTick (chart axis labels)", () => {
  it("drops a trailing .0 before K, M and B", () => {
    expect(usdTick(600_000)).toBe("$600K");
    expect(usdTick(1_000_000)).toBe("$1M");
    expect(usdTick(2_000_000_000)).toBe("$2B");
    expect(usdTick(500_000)).toBe("$500K");
  });

  it("keeps real decimals and small values exactly as usd() writes them", () => {
    expect(usdTick(12_500)).toBe("$12.5K");
    expect(usdTick(2_500_000)).toBe("$2.5M");
    expect(usdTick(7_500)).toBe(usd(7_500));
    expect(usdTick(0)).toBe("$0");
    expect(usdTick(250)).toBe("$250");
  });
});
