import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { cohortFacts, panelInputs, FACT_TYPES, type FactType, type TailFact } from "../src/tailfacts.js";
import { tickerLine, tickerItems, tickerPools, marketFromPools, priceFreshness, TICKER_MAX, TICKER_ITEMS, TICKER_KICKER } from "../src/ticker.js";

const fact = (type: FactType, values: TailFact["values"], o: Partial<TailFact> = {}): TailFact => ({
  id: `${type}-x`, type, n: FACT_TYPES[type].n, kicker: FACT_TYPES[type].kicker, pool: "P".repeat(44), name: "tOpenAI / USDC",
  headline: "A full sentence.", detail: "", numbers: [], values, magnitudeUsd: null, magnitudePct: null, confidence: "model",
  score: { surprise: 0, magnitude: 0, confidence: 1, relevance: 1, novelty: 1, base: 0, total: 0, surpriseBasis: "prior", referenceSize: 0 },
  evidence: { tab: "overview", hash: `#/pool/${"P".repeat(44)}?sizeUsd=2000&eps=0.05`, label: "Overview" },
  scenario: { sizeUsd: 2000, eps: 0.05, at: "2026-12-03T19:30:00.000Z", source: "panel" },
  ...o,
});

/** one representative fact per type, values as the engine writes them */
const SAMPLES: Array<[FactType, TailFact["values"], Partial<TailFact>?]> = [
  ["reserve-gap", { reserveUsd: 1_800_000, depthUsd: 4672, depthShare: 0.0025, benchmarkShare: 0.026 }],
  ["hidden-dependency", { depthUsd: 9000, naive1Usd: 7200, worst1Usd: 310 }],
  ["concentration-paradox", { keptShare: 0.11, worst1Usd: 5246, peerKeptShare: 0.91, peerWorst1Usd: 1028, peer: "Q".repeat(44) }, { peers: [{ pool: "Q".repeat(44), name: "STANK / SOL" }] }],
  ["single-withdrawal", { quorum: 1, depthUsd: 60_800, worst1Usd: 0 }],
  ["withdrawal-tolerance", { quorum: 199, depthUsd: 678_700, worst1Usd: 533_100 }],
  ["shared-lifeline", { member: "W".repeat(44), otherPools: 3, depthUsd: 9000, worst1Usd: 100 }],
  ["cheap-fix", { costUsd: 412, k: 1, quorumBefore: 1, quorumAfter: 2, bins: 3 }],
  ["expensive-fix", { costUsd: 88_000, k: 2, quorumBefore: 2, quorumAfter: 3, bins: 9 }],
  ["expiry-cliff", { atSec: 1_800_000_000, quorumNow: 4, quorumAfter: 1, worst1NowUsd: 900, worst1AfterUsd: 0, positionsReleased: 2 }],
  ["benchmark-decision", { quorum: 3, largestLpQ: null, largestLpKMax: 10 }],
  ["fragile-threshold", { quorum: 2, holdsFromUsd: 1500, holdsToUsd: 2040, margin: 0.02 }],
  ["peer-outlier", { worst1Usd: 1, peerMedianUsd: 3409, peers: 34, reserveUsd: 71_000 }],
  ["value-depth-divergence", { dDepth: -0.62, dValue: 0.04, valueBasis: "reported", k: 1, minutes: 240, kind: "depth" }],
  ["silent-collapse", { depthBeforeUsd: 40_000, depthAfterUsd: 9000, reserveBeforeUsd: 100_000, reserveAfterUsd: 99_000 }],
  ["invisible-improvement", { depthBeforeUsd: 9000, depthAfterUsd: 40_000, quorumBefore: 1, quorumAfter: 4 }],
  ["fleeting-depth", { reads: 12, depthCv: 0.8, reserveCv: 0.02 }],
  ["persistent-quorum", { reads: 12, minQuorum: 5 }],
];

describe("tickerLine", () => {
  it("covers every fact type", () => {
    expect(new Set(SAMPLES.map(([t]) => t))).toEqual(new Set(Object.keys(FACT_TYPES)));
    expect(new Set(Object.keys(TICKER_KICKER))).toEqual(new Set(Object.keys(FACT_TYPES)));
  });

  it.each(SAMPLES)("%s: fits the bar and names the pool", (type, values, o) => {
    const line = tickerLine(fact(type, values, o));
    expect(line.length).toBeLessThanOrEqual(TICKER_MAX);
    expect(line.startsWith("tOpenAI")).toBe(true);
    expect(line).not.toMatch(/undefined|NaN|null/);
  });

  it.each(SAMPLES)("%s: still fits with a very long pool name", (type, values, o) => {
    const line = tickerLine(fact(type, values, { ...o, name: "SUPERLONGTOKENNAMEFORTESTING / WRAPPEDSOLANA" }));
    expect(line.length).toBeLessThanOrEqual(TICKER_MAX);
    expect(line).toContain(" · ");
  });

  it("prints the facts the mockup shows", () => {
    expect(tickerLine(fact("single-withdrawal", { quorum: 1, depthUsd: 60_800, worst1Usd: 0 }))).toBe("tOpenAI / USDC · Q 1 · one wallet: $60.8K → $0");
    expect(tickerLine(fact("benchmark-decision", { quorum: 3, largestLpQ: null, largestLpKMax: 10 }), 64)).toBe("tOpenAI / USDC · Q 3, stress test says > 10");
    expect(tickerLine(fact("benchmark-decision", { quorum: 1, largestLpQ: 3, largestLpKMax: 10 }))).toBe("tOpenAI / USDC · Q 1, stress test says 3");
    expect(tickerLine(fact("withdrawal-tolerance", { quorum: 2, depthUsd: 1, worst1Usd: 1 }))).toBe("tOpenAI / USDC · Q 2 · survives any 1 exit");
  });

  it("drops the quote token before cutting the sold token", () => {
    const f = fact("reserve-gap", { reserveUsd: 1_800_000, depthUsd: 4672 }, { name: "LONGERNAME / USDC" });
    const line = tickerLine(f, 45);
    expect(line.length).toBeLessThanOrEqual(45);
    expect(line).toBe("LONGERNAME · $1.8M reserve, $4,672 sellable");
  });

  it("handles the other withdrawal-tolerance variants and an infeasible fix", () => {
    expect(tickerLine(fact("withdrawal-tolerance", { quorum: null, depthUsd: 9000 }))).toBe("tOpenAI / USDC · no set of withdrawals stops the $2,000 sale");
    expect(tickerLine(fact("withdrawal-tolerance", { depthUsd: 9000, worst1Usd: 8000, keptShare: 0.89 }))).toContain("keeps 89%");
    expect(tickerLine(fact("expensive-fix", { k: 2, status: "infeasible", quorumBefore: 2 }))).toContain("no protected liquidity");
  });
});

describe("tickerItems and market rows", () => {
  const a = fact("single-withdrawal", { quorum: 1, depthUsd: 60_800, worst1Usd: 0 }, { pool: "A".repeat(44) });
  const a2 = fact("reserve-gap", { reserveUsd: 1e6, depthUsd: 900 }, { pool: "A".repeat(44) });
  const b = fact("peer-outlier", { worst1Usd: 1, peerMedianUsd: 3409 }, { pool: "B".repeat(44), name: "CRIME / USDC" });

  it("keeps one item per pool, in feed order, and joins market rows by pool", () => {
    const market = marketFromPools([{ address: "B".repeat(44), baseSymbol: "CRIME", baseTokenPriceUsd: 0.0042, priceChange24h: 0.24, volume24hUsd: 20_196 }]);
    const items = tickerItems([a, a2, b], market);
    expect(items.map((i) => i.pool)).toEqual(["A".repeat(44), "B".repeat(44)]);
    expect(items[0].market).toBeNull();
    expect(items[1].market).toEqual({ symbol: "CRIME", priceUsd: 0.0042, change24hPct: 0.24, volume24hUsd: 20_196 });
    expect(items[1].hash).toBe(b.evidence.hash);
    expect(items[0].kicker).toBe("One exit stops it");
  });

  it("works without market data and respects the limit", () => {
    expect(tickerItems([a, b], null, 1)).toHaveLength(1);
    expect(tickerPools([a, a2, b])).toEqual(["A".repeat(44), "B".repeat(44)]);
  });

  it("maps missing CoinGecko numbers to null", () => {
    const m = marketFromPools([{ address: "C".repeat(44), baseTokenPriceUsd: null, priceChange24h: Number.NaN, volume24hUsd: null }]);
    expect(m.get("C".repeat(44))).toEqual({ symbol: null, priceUsd: null, change24hPct: null, volume24hUsd: null });
  });
});

describe("the committed panel (reports/panel-latest.json)", () => {
  const file = "reports/panel-latest.json";
  it.skipIf(!fs.existsSync(file))("gives a full bar of short, distinct lines", () => {
    const panel = JSON.parse(fs.readFileSync(file, "utf8"));
    const items = tickerItems(cohortFacts(panelInputs(panel)), null);
    expect(items.length).toBe(TICKER_ITEMS);
    expect(new Set(items.map((i) => i.pool)).size).toBe(items.length);
    for (const i of items) {
      expect(i.text.length).toBeLessThanOrEqual(TICKER_MAX);
      expect(i.text).not.toMatch(/undefined|NaN|null|—/);
      expect(i.hash.startsWith(`#/pool/${i.pool}`)).toBe(true);
    }
  });
});

describe("ticker price freshness", () => {
  const at = "2026-12-04T12:00:00.000Z", t0 = Date.parse(at), min = 60_000;
  it("says Live only while the CoinGecko fetch is under 15 minutes old", () => {
    expect(priceFreshness(at, t0 + 14 * min)).toBe("live");
    expect(priceFreshness(at, t0 + 15 * min)).toBe("aged");
    expect(priceFreshness(at, t0 + 59 * min)).toBe("aged");
    expect(priceFreshness(at, t0 + 60 * min)).toBe("stale");
  });
  it("is stale without a fetch time", () => {
    expect(priceFreshness(null, t0)).toBe("stale");
    expect(priceFreshness("not a date", t0)).toBe("stale");
  });
});
