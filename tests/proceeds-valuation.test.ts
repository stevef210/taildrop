/**
 * Audit Dec 4, P0: the Overview's worst-case proceeds are the quote token received, marked at the
 * recorded quote-token USD price, not a reference-normalised notional (proceeds / ref × sold USD).
 * The audit's three examples at Q, from the recorded demo pools.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { proceedsRows } from "../web/src/overview-model.js";

const load = (dir: string) => JSON.parse(readFileSync(new URL(`../examples/${dir}/pool.json`, import.meta.url), "utf8"));

describe("worst-case proceeds are marked at the quote token's price", () => {
  const cases = [
    { dir: "kled-sol", quote: 29.364, marked: 1891.26, notional: 1889.27, discount: 0.0554 },
    { dir: "openai-usdc", quote: 1896.287, marked: 1898.96, notional: 1874.43, discount: 0.0628 },
    { dir: "wnear-usdc", quote: 1853.428, marked: 1856.81, notional: 1853.03, discount: 0.0735 },
  ];
  for (const c of cases) {
    it(`${c.dir}: at Q, ${c.quote} quote units marked $${c.marked}, not the $${c.notional} notional`, () => {
      const a = load(c.dir);
      const row = proceedsRows(a).find((r) => r.k === a.quorum)!;
      expect(row.quote).toBeCloseTo(c.quote, 3);
      expect(row.markedUsd).toBeCloseTo(c.marked, 2);
      expect(row.discount).toBeCloseTo(c.discount, 4);
      // the old valuation: back to sold units at the reference price, then the sold token's USD price
      const ref = a.params.tau / (1 - a.params.eps);
      expect((row.quote! / ref) * a.market.soldUsd).toBeCloseTo(c.notional, 2);
    });
  }
  it("no quote price: no marked value, proceeds still shown in quote units", () => {
    const rows = proceedsRows({ worstExecution: [{ k: 0, proceeds: 5, discount: 0.01, fits: true }], market: { quoteUsd: null } });
    expect(rows[0]).toMatchObject({ quote: 5, markedUsd: null });
  });
});
