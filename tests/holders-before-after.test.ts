/** "Who holds the exit" before/after rows (web/src/holders-model.ts beforeAfterRows). */
import { describe, expect, it } from "vitest";
import { beforeAfterRows, type BABucket } from "../web/src/holders-model.js";

const B = (priceHigh: number, total: number, locked = 0, unattributed = 0): BABucket => ({ priceHigh, priceLow: priceHigh - 1, total, locked, unattributed });

describe("beforeAfterRows", () => {
  const buckets = [B(100, 10), B(99, 20, 5), B(98, 30, 0, 10), B(97, 40)];
  it("removes only the coalition's own liquidity and keeps locked / unattributed", () => {
    const { rows } = beforeAfterRows(buckets, [4, 20, 25, 0], 98.5, 97.5);
    expect(rows.map((r) => r.removed)).toEqual([4, 15, 20, 0]);
    expect(rows.map((r) => r.after)).toEqual([6, 5, 10, 40]);
  });
  it("marks the buckets within tolerance before and after, and sums them", () => {
    const { rows, within } = beforeAfterRows(buckets, [4, 20, 25, 0], 97.5, 98.5);
    expect(rows.map((r) => [r.inBefore, r.inAfter])).toEqual([[true, true], [true, true], [true, false], [false, false]]);
    expect(within).toEqual({ before: 60, after: 11 });
  });
  it("no executable depth (null end) means nothing within tolerance", () => {
    expect(beforeAfterRows(buckets, [0, 0, 0, 0], null, null).within).toEqual({ before: 0, after: 0 });
  });
  it("merges g buckets like the chart does on a phone", () => {
    const { rows } = beforeAfterRows(buckets, [4, 20, 25, 0], 0, 0, 2);
    expect(rows.map((r) => [r.priceHigh, r.priceLow, r.before, r.removed])).toEqual([[100, 98, 30, 19], [98, 96, 70, 20]]);
  });
});
