/**
 * "Ask the panel" (web/src/scenario-parse.ts): the deterministic phrase parser, its reporting of
 * every word it did not use, and the three-valued answers it gives from the $2,000 / 5 % panel.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { answerFromPanel, parseScenario, survives } from "../web/src/scenario-parse.js";
import type { PanelLatest, PanelPool } from "../web/src/api.js";

describe("parseScenario", () => {
  it("reads a sale size, a discount and a number of withdrawals to survive", () => {
    const p = parseScenario("sell $5k within 3% surviving 2 withdrawals");
    expect(p.sizeUsd).toBe(5000);
    expect(p.eps).toBeCloseTo(0.03, 12);
    expect(p.mode).toEqual({ kind: "survive", k: 2 });
    expect(p.understood.map((u) => u.text)).toEqual(["sell $5k", "within 3%", "surviving 2 withdrawals"]);
    expect(p.ignored).toEqual([]);
    expect(p.defaults).toEqual([]);
  });

  it("reads 'one wallet breaks' as exactly one withdrawal breaking the sale (Q = 1)", () => {
    const p = parseScenario("pools where one wallet breaks a $2k sale");
    expect(p.mode).toEqual({ kind: "breaks-exactly", k: 1 });
    expect(p.sizeUsd).toBe(2000);
    expect(p.filler).toEqual(["pools", "where", "a"]);
    expect(p.ignored).toEqual([]);
    expect(p.defaults).toEqual([expect.stringContaining("5 %")]);
  });

  it("lists every word it did not use, as filler or ignored, never dropping one", () => {
    const p = parseScenario("show me deep pools with moonshot vibes surviving 1 withdrawal");
    expect(p.mode).toEqual({ kind: "survive", k: 1 });
    expect(p.filler).toEqual(["show", "me", "pools", "with"]);
    expect(p.ignored).toEqual(["deep", "moonshot", "vibes"]);
    // every input word is accounted for exactly once
    const words = "show me deep pools with moonshot vibes".split(" ");
    expect([...p.filler, ...p.ignored].sort()).toEqual(words.sort());
  });

  it("states the defaults it used when the phrase says nothing", () => {
    const p = parseScenario("");
    expect(p.sizeUsd).toBe(2000);
    expect(p.eps).toBe(0.05);
    expect(p.mode).toEqual({ kind: "survive", k: 0 });
    expect(p.defaults).toHaveLength(3);
    expect(p.understood).toEqual([]);
  });

  it("reads reserve bounds, LP counts, quote tokens and 'fails now'", () => {
    const p = parseScenario("USDC pools over $100k liquidity with fewer than 5 LPs that fail now");
    expect(p.reserveMin).toBe(100_000);
    expect(p.lpMax).toBe(4);
    expect(p.quote).toBe("USDC");
    expect(p.mode).toEqual({ kind: "fails-now" });
    expect(p.sizeUsd).toBe(2000); // the $100k is the reserve, not the sale
    expect(p.ignored).toEqual([]);
  });

  it("reads 'N wallets or fewer can break' as breaking within N", () => {
    const p = parseScenario("2 wallets or fewer can break a $1,000 sale");
    expect(p.mode).toEqual({ kind: "breaks-within", k: 2 });
    expect(p.sizeUsd).toBe(1000);
  });

  it("reads basis points and plain amounts", () => {
    const p = parseScenario("10k within 150 bps");
    expect(p.sizeUsd).toBe(10_000);
    expect(p.eps).toBeCloseTo(0.015, 12);
  });

  it("does not read a number word inside another word", () => {
    // "via wallets" must not read as "a wallet"
    const p = parseScenario("via wallets");
    expect(p.mode).toEqual({ kind: "survive", k: 0 });
    expect(p.ignored).toEqual(["via", "wallets"]);
  });

  it("warns when a phrase gives two sale sizes or an unusable discount", () => {
    expect(parseScenario("sell $5k then sell $2k").warnings.join(" ")).toMatch(/Two sale sizes/);
    const bad = parseScenario("within 150%");
    expect(bad.eps).toBe(0.05);
    expect(bad.warnings.join(" ")).toMatch(/not a usable discount/);
  });
});

const panel = { sizeUsd: 2000, eps: 0.05 };
const row = (o: Partial<PanelPool>): PanelPool => ({ pool: "P", name: "A / USDC", reserveUsd: 100_000, depthUsd: 10_000, worst1Usd: 3_000, q: 4, controllers: 6, kMax: 10, ...o });

describe("survives (bounds from one panel row)", () => {
  it("is exact at the panel's own scenario", () => {
    expect(survives(row({ q: 4 }), panel, 2000, 0.05, 3)).toBe(true);
    expect(survives(row({ q: 4 }), panel, 2000, 0.05, 4)).toBe(false);
    expect(survives(row({ q: 0, depthUsd: 900 }), panel, 2000, 0.05, 0)).toBe(false);
    expect(survives(row({ q: null }), panel, 2000, 0.05, 25)).toBe(true);
  });
  it("uses R₀ and R₁ for any size at the panel's discount", () => {
    expect(survives(row({}), panel, 9_000, 0.05, 0)).toBe(true);
    expect(survives(row({}), panel, 11_000, 0.05, 0)).toBe(false);
    expect(survives(row({}), panel, 2_900, 0.05, 1)).toBe(true);
    expect(survives(row({}), panel, 3_100, 0.05, 1)).toBe(false);
  });
  it("settles a larger discount only from below and a smaller one only from above", () => {
    // a looser discount can only add depth
    expect(survives(row({}), panel, 2_900, 0.08, 1)).toBe(true);
    expect(survives(row({}), panel, 3_100, 0.08, 1)).toBe(null);
    // a tighter one can only remove it
    expect(survives(row({}), panel, 3_100, 0.03, 1)).toBe(false);
    expect(survives(row({}), panel, 2_900, 0.03, 1)).toBe(null);
  });
  it("bounds k ≥ 2 by the quorum at $2,000 and by R₁", () => {
    expect(survives(row({ q: 4 }), panel, 1_500, 0.05, 3)).toBe(true); // R₃ ≥ 2,000 ≥ 1,500
    expect(survives(row({ q: 2 }), panel, 2_500, 0.05, 2)).toBe(false); // R₂ < 2,000
    expect(survives(row({ q: 4 }), panel, 2_500, 0.05, 2)).toBe(null); // R₂ ∈ [2,000, 3,000]
    expect(survives(row({ q: 4 }), panel, 3_500, 0.05, 2)).toBe(false); // R₂ ≤ R₁ = 3,000
  });
});

describe("answerFromPanel", () => {
  const P: PanelLatest = {
    cycle: "c", sizeUsd: 2000, eps: 0.05, generatedAt: "g",
    pools: [
      row({ pool: "A", name: "A / USDC", q: 1, depthUsd: 5_000, worst1Usd: 500, reserveUsd: 200_000 }),
      row({ pool: "B", name: "B / SOL", q: 3 }),
      row({ pool: "C", name: "C / USDC", q: 0, depthUsd: 1_000, worst1Usd: 0 }),
      { pool: "E", name: "E / USDC", reserveUsd: 1, error: "read failed" },
    ],
  };
  it("answers the panel's own scenario exactly", () => {
    const a = answerFromPanel(parseScenario("one wallet breaks a $2k sale"), P);
    expect(a.panelScenario).toBe(true);
    expect(a.matches.map((m) => m.row.pool)).toEqual(["A"]);
    expect(a.undetermined).toEqual([]);
    expect(a.errors).toBe(1);
  });
  it("separates what the panel settles from what needs a live read", () => {
    const a = answerFromPanel(parseScenario("sell $2,500 surviving 2 withdrawals"), P);
    expect(a.panelScenario).toBe(false);
    expect(a.matches).toEqual([]);
    expect(a.undetermined.map((m) => m.row.pool)).toEqual(["B"]); // A and C are settled as no
  });
  it("applies reserve and quote filters exactly", () => {
    const a = answerFromPanel(parseScenario("USDC pools over $150k liquidity that fail now"), P);
    expect(a.matches).toEqual([]);
    expect(a.filteredOut).toBe(2);
  });
  it("runs on the committed panel, and every pool is answered or counted", () => {
    const real = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8")) as PanelLatest;
    const a = answerFromPanel(parseScenario("pools where one wallet breaks a $2k sale"), real);
    expect(a.matches.length).toBe(real.pools.filter((p) => p.q === 1).length);
    expect(a.undetermined).toEqual([]);
    const b = answerFromPanel(parseScenario("sell $5k within 3% surviving 2 withdrawals"), real);
    const settledNo = real.pools.length - b.matches.length - b.undetermined.length - b.errors - b.filteredOut;
    expect(settledNo).toBeGreaterThan(0);
  });
});
