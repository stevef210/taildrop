/**
 * "Ask the panel" (web/src/scenario-parse.ts): the deterministic phrase parser, its reporting of
 * every word it did not use, and the three-valued answers it gives from the $2,000 / 5 % panel.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { EXAMPLES, answerFromPanel, modeText, parseScenario, rangeVerdict, survives } from "../web/src/scenario-parse.js";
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

  it("reads 'one wallet breaks' as at most one (Q ≤ 1), and offers exactly one", () => {
    const p = parseScenario("pools where one wallet breaks a $2k sale");
    expect(p.mode).toEqual({ kind: "at-most", k: 1 });
    expect([p.qMin, p.qMax]).toEqual([0, 1]);
    expect(p.understood[0].reading).toBe("at most 1 (Q ≤ 1)");
    expect(p.understood[0].alt?.input).toBe("pools where exactly one wallet breaks a $2k sale");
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

  it("reads 'N wallets or fewer can break' as at most N, with no alternative offered", () => {
    const p = parseScenario("2 wallets or fewer can break a $1,000 sale");
    expect(p.mode).toEqual({ kind: "at-most", k: 2 });
    expect(p.understood.find((u) => u.reading)?.alt).toBeUndefined();
    expect(p.warnings).toEqual([]);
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
    // Q ≤ 1: A (Q = 1) and C (Q = 0, it already fails)
    const a = answerFromPanel(parseScenario("one wallet breaks a $2k sale"), P);
    expect(a.panelScenario).toBe(true);
    expect(a.matches.map((m) => m.row.pool)).toEqual(["A", "C"]);
    expect(a.undetermined).toEqual([]);
    expect(a.errors).toBe(1);
    const b = answerFromPanel(parseScenario("exactly one wallet breaks a $2k sale"), P);
    expect(b.matches.map((m) => m.row.pool)).toEqual(["A"]);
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
    expect(a.matches.length).toBe(real.pools.filter((p) => !p.error && typeof p.q === "number" && p.q <= 1).length);
    expect(a.undetermined).toEqual([]);
    const x = answerFromPanel(parseScenario(parseScenario("pools where one wallet breaks a $2k sale").understood[0].alt!.input), real);
    expect(x.matches.length).toBe(real.pools.filter((p) => !p.error && p.q === 1).length);
    const b = answerFromPanel(parseScenario("sell $5k within 3% surviving 2 withdrawals"), real);
    const settledNo = real.pools.length - b.matches.length - b.undetermined.length - b.errors - b.filteredOut;
    expect(settledNo).toBeGreaterThan(0);
  });
});

describe("readings of conditions on withdrawals: at most k, exactly k, survives k", () => {
  const range = (phrase: string) => { const p = parseScenario(phrase); return [p.qMin, p.qMax]; };
  it.each([
    // at most k: some coalition of at most k breaks it (Q ≤ k)
    ["2 wallets can break it", 0, 2],
    ["two withdrawals break a $2k sale", 0, 2],
    ["pools where one wallet breaks a $2k sale", 0, 1],
    ["broken by 3 wallets", 0, 3],
    ["it fails after two withdrawals", 0, 2],
    ["at most 2 wallets can break it", 0, 2],
    ["up to three wallets could break it", 0, 3],
    ["2 wallets or fewer can break it", 0, 2],
    ["2 or fewer wallets can break it", 0, 2],
    ["breaks within 2 withdrawals", 0, 2],
    // exactly k: Q = k
    ["exactly two withdrawals break it", 2, 2],
    ["exactly 2 wallets", 2, 2],
    ["broken by exactly 3 wallets", 3, 3],
    ["the minimum is two wallets", 2, 2],
    ["the minimum number of withdrawals is 3", 3, 3],
    ["it takes two", 2, 2],
    ["it takes two wallets to break it", 2, 2],
    ["takes exactly 4 withdrawals", 4, 4],
    ["Q = 2", 2, 2],
    ["survives one but fails after two", 2, 2],
    ["fails now", 0, 0],
    // survives k: Q > k
    ["surviving 2 withdrawals", 3, null],
    ["survives one", 2, null],
    ["survives any single withdrawal", 2, null],
    ["needs at least two withdrawals to break it", 2, null],
    ["fits now", 1, null],
    ["", 1, null],
    // together
    ["fits now and 2 wallets can break it", 1, 2],
    ["survives one but fails after three", 2, 3],
  ])("%s → Q ∈ [%s, %s]", (phrase, lo, hi) => {
    expect(range(phrase)).toEqual([lo, hi]);
  });

  it("states each reading in the chip", () => {
    const r = (phrase: string) => parseScenario(phrase).understood.filter((u) => u.reading).map((u) => u.reading);
    expect(r("2 wallets can break it")).toEqual(["at most 2 (Q ≤ 2)"]);
    expect(r("exactly two withdrawals")).toEqual(["exactly 2 (Q = 2)"]);
    expect(r("surviving 2 withdrawals")).toEqual(["survives 2 (Q > 2)"]);
    expect(r("fails now")).toEqual(["fails now (Q = 0)"]);
    expect(r("survives one but fails after two")).toEqual(["survives 1 (Q > 1)", "at most 2 (Q ≤ 2)"]);
  });

  it("offers exactly k for an ambiguous phrase only when it changes the query, and the offer parses as exactly k", () => {
    const p = parseScenario("sell $5k where 2 wallets can break it");
    const u = p.understood.find((x) => x.reading)!;
    expect(u.alt).toEqual({ label: "Read as exactly 2 instead", input: "sell $5k where exactly 2 wallets can break it" });
    expect(u.meaning).toMatch(/could also mean exactly 2; read as at most 2/);
    const q = parseScenario(u.alt!.input);
    expect(q.mode).toEqual({ kind: "exactly", k: 2 });
    expect(q.sizeUsd).toBe(5000);
    expect(q.ignored).toEqual([]);
    expect(parseScenario(parseScenario("broken by 3 wallets").understood[0].alt!.input).mode).toEqual({ kind: "exactly", k: 3 });
    // "fails after two" next to "survives one" is already Q = 2: nothing to offer
    expect(parseScenario("survives one but fails after two").understood.some((x) => x.alt)).toBe(false);
    // said outright, at most is not ambiguous
    expect(parseScenario("at most 2 wallets can break it").understood.some((x) => x.alt)).toBe(false);
  });

  it("does not read an amount or a percentage as a count", () => {
    expect(parseScenario("the minimum is 3%").conditions).toEqual([]);
    expect(parseScenario("it takes a $5k sale").conditions).toEqual([]);
    expect(parseScenario("breaks at 5k").sizeUsd).toBe(5000);
  });

  it("warns when the conditions contradict each other, and then matches nothing", () => {
    const p = parseScenario("surviving 2 withdrawals where 2 wallets can break it");
    expect(p.mode).toEqual({ kind: "none" });
    expect(p.warnings.join(" ")).toMatch(/contradict/);
    expect(rangeVerdict(row({ q: 2 }), panel, p)).toBe(false);
    expect(rangeVerdict(row({ q: 3 }), panel, p)).toBe(false);
  });

  it("a Q = 1 pool matches '2 wallets can break it' but not 'exactly 2'", () => {
    const q1 = row({ q: 1, depthUsd: 5_000, worst1Usd: 500 });
    const q2 = row({ q: 2, depthUsd: 5_000, worst1Usd: 2_500 });
    const q0 = row({ q: 0, depthUsd: 1_000, worst1Usd: 0 });
    const at2 = parseScenario("2 wallets can break it");
    const ex2 = parseScenario("exactly 2 wallets can break it");
    expect(rangeVerdict(q1, panel, at2)).toBe(true);
    expect(rangeVerdict(q1, panel, ex2)).toBe(false);
    expect(rangeVerdict(q2, panel, at2)).toBe(true);
    expect(rangeVerdict(q2, panel, ex2)).toBe(true);
    expect(rangeVerdict(q0, panel, at2)).toBe(true); // it already fails: some (empty) coalition of ≤ 2 breaks it
    expect(rangeVerdict(q0, panel, ex2)).toBe(false);
    expect(rangeVerdict(row({ q: 4 }), panel, at2)).toBe(false);
  });

  it("keeps the three-valued answer off the panel's scenario", () => {
    // $2,500: R₂ ∈ [2,000, R₁ = 3,000] for a Q = 4 pool, so "2 wallets can break it" is not settled
    const p = parseScenario("2 wallets can break a $2,500 sale");
    expect(rangeVerdict(row({ q: 4 }), panel, p)).toBe(null);
    // a Q = 2 pool: R₂ < 2,000 < 2,500, settled yes for at most 2
    expect(rangeVerdict(row({ q: 2 }), panel, p)).toBe(true);
    // a tighter discount can only remove depth, so a no at 5 % stays a no
    expect(rangeVerdict(row({ q: 1, depthUsd: 5_000, worst1Usd: 500 }), panel, parseScenario("exactly 2 wallets break a $2k sale within 3%"))).toBe(false);
  });
});

describe("'or' is refused visibly, never dropped", () => {
  it("reads only the part before a free-standing 'or' and says so", () => {
    const p = parseScenario("USDC pools that fail now or surviving 2 withdrawals");
    expect(p.mode).toEqual({ kind: "fails-now" });
    expect(p.quote).toBe("USDC");
    expect(p.notRead).toBe("or surviving 2 withdrawals");
    expect(p.warnings.join(" ")).toMatch(/"or" is not supported, so only the first condition is read/);
    expect(p.filler).not.toContain("or");
  });
  it("does not let a second alternative replace the first", () => {
    const p = parseScenario("USDC or SOL pools");
    expect(p.quote).toBeNull(); // "USDC" alone is not a quote filter, and "SOL pools" is not read
    expect(p.ignored).toEqual(["USDC"]);
    expect(p.notRead).toBe("or SOL pools");
  });
  it("still reads 'N wallets or fewer' as one condition", () => {
    const p = parseScenario("2 wallets or fewer can break it");
    expect(p.notRead).toBe("");
    expect(p.warnings).toEqual([]);
  });
});

describe("the example chips", () => {
  it("each reads as its comment says, with nothing ignored", () => {
    const modes = EXAMPLES.map((x) => parseScenario(x).mode);
    expect(modes).toEqual([
      { kind: "at-most", k: 1 },
      { kind: "survive", k: 3 },
      { kind: "exactly", k: 2 },
      { kind: "fails-now" },
      { kind: "at-most", k: 2 },
    ]);
    for (const x of EXAMPLES) {
      const p = parseScenario(x);
      expect(p.ignored).toEqual([]);
      expect(p.warnings).toEqual([]);
      expect(modeText(p.mode)).not.toMatch(/undefined/);
    }
  });
  it("each matches pools in the committed panel (an example chip never answers 0 of 0)", () => {
    const real = JSON.parse(fs.readFileSync("reports/panel-latest.json", "utf8")) as PanelLatest;
    for (const x of EXAMPLES) expect(answerFromPanel(parseScenario(x), real).matches.length, x).toBeGreaterThan(0);
  });
});
