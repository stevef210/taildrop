import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  poolFacts, cohortFacts, historicalFacts, shareText, evidenceHash, percentile, novelty, largestLpQuorum, cpmmDepthShare,
  factInputFromAnalysis, factInputFromCompareRow, factInputFromPanelPool, panelInputs, analysisConfidence,
  fmtUsd, fmtPct, fmtUtc, fmtSpan, FACT_TYPES, HISTORICAL_FACTS_ENABLED, MIN_REFERENCE,
  type PoolFactInput, type TailFact, type AnalysisLike, type HistoryPoint,
} from "../src/tailfacts.js";

/** An ordinary pool: nothing about it should produce a fact. */
let seq = 0;
const addr = (tag: string) => (tag + "1".repeat(44)).slice(0, 44);
const pool = (o: Partial<PoolFactInput> = {}): PoolFactInput => ({
  pool: addr(`P${++seq}x`), name: "AAA / USDC", source: "scan", at: "2026-12-03T19:30:00.000Z",
  sizeUsd: 2000, eps: 0.05, reserveUsd: 100_000, depthUsd: 10_000, worstUsd: [10_000, 6_000, 4_000], naiveUsd: [10_000, 6_000],
  quorum: 4, quorumRange: { low: 4, high: 4 }, controllers: 20, quality: "model", ...o,
});
const types = (f: TailFact[]) => f.map((x) => x.type);
const one = (i: PoolFactInput, t: string, opts = {}) => poolFacts(i, opts).find((f) => f.type === t);

const BANNED = /\b(safe|safer|safety|unsafe|risk|risky|rug|rugpull|scam|fraud|fraudulent|manipulat\w*|whale|attack\w*|dump\w*|exploit\w*|guarantee\w*|honeypot|malicious|insider)\b/i;

describe("formatting", () => {
  it("prints USD like the web app", () => {
    expect(fmtUsd(440_700)).toBe("$440.7K");
    expect(fmtUsd(4179.4)).toBe("$4,179");
    expect(fmtUsd(2_500_000)).toBe("$2.5M");
    expect(fmtUsd(0.001)).toBe("$0");
    expect(fmtUsd(null)).toBe("—");
  });
  it("prints percentages with the digits they need", () => {
    expect(fmtPct(0.05)).toBe("5%");
    expect(fmtPct(0.025)).toBe("2.5%");
    expect(fmtPct(0.0095)).toBe("0.95%");
    expect(fmtPct(0.7712)).toBe("77%");
    expect(fmtPct(2 / 439_900)).toBe("<0.01%");
    expect(fmtPct(0)).toBe("0%");
  });
  it("prints UTC times without the local zone", () => {
    expect(fmtUtc("2026-12-03T19:30:00.000Z")).toBe("Dec 3, 19:30 UTC");
    expect(fmtUtc(null)).toBe("time not recorded");
  });
});

describe("no fact when nothing is unusual", () => {
  it("an ordinary pool has none", () => {
    expect(poolFacts(pool())).toEqual([]);
  });
  it("a cohort of ordinary pools has none", () => {
    const c = Array.from({ length: 12 }, () => pool());
    expect(cohortFacts(c)).toEqual([]);
  });
  it("a pool without a computed quorum or depth has none", () => {
    expect(poolFacts(pool({ quorum: undefined, reserveUsd: 1e9 }))).toEqual([]);
    expect(poolFacts(pool({ depthUsd: null, reserveUsd: 1e9 }))).toEqual([]);
  });
});

describe("1 · reserve vs executable depth", () => {
  const b = cpmmDepthShare(0.05);
  it("fires below half the constant-product benchmark, with the numbers in the text", () => {
    const f = one(pool({ reserveUsd: 440_700, depthUsd: 4_179, worstUsd: [4_179, 3_000, 2_500], naiveUsd: [4_179, 3_000] }), "reserve-gap")!;
    expect(f).toBeDefined();
    expect(f.headline).toContain("$440.7K");
    expect(f.headline).toContain("$4,179");
    expect(f.headline).toContain("0.95%");
    expect(f.values.depthShare).toBeCloseTo(4179 / 440_700, 12);
    expect(f.evidence.tab).toBe("overview");
  });
  it("fires exactly at the threshold and not just above it", () => {
    const R = 1_000_000;
    expect(one(pool({ reserveUsd: R, depthUsd: (R * b) / 2, worstUsd: [(R * b) / 2, 9000] }), "reserve-gap")).toBeDefined();
    expect(one(pool({ reserveUsd: R, depthUsd: (R * b) / 2 * 1.001, worstUsd: [(R * b) / 2 * 1.001, 9000] }), "reserve-gap")).toBeUndefined();
  });
  it("needs a reserve at least 20× the sale", () => {
    expect(one(pool({ reserveUsd: 39_999, depthUsd: 100, worstUsd: [100, 50], quorum: 0 }), "reserve-gap")).toBeUndefined();
    expect(one(pool({ reserveUsd: 40_000, depthUsd: 100, worstUsd: [100, 50], quorum: 0 }), "reserve-gap")).toBeDefined();
  });
  it("needs a reserve", () => {
    expect(one(pool({ reserveUsd: null, depthUsd: 1 }), "reserve-gap")).toBeUndefined();
    expect(one(pool({ reserveUsd: 0, depthUsd: 1 }), "reserve-gap")).toBeUndefined();
  });
});

describe("2 · largest LP is not the worst exit", () => {
  it("fires when the largest-LP removal overstates depth by >10% and ≥5% of depth", () => {
    const f = one(pool({ worstUsd: [10_000, 3_000, 2_100], naiveUsd: [10_000, 6_000], worst1Member: "Wa11etAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAZZ" }), "hidden-dependency")!;
    expect(f.magnitudeUsd).toBe(3_000);
    expect(f.magnitudePct).toBeCloseTo(1, 12);
    expect(f.headline).toContain("$6,000");
    expect(f.headline).toContain("$3,000");
    expect(f.detail).toContain("Wa11…AAZZ");
  });
  it("needs strictly more than 10%", () => {
    expect(one(pool({ worstUsd: [10_000, 5_000, 4_000], naiveUsd: [10_000, 5_500] }), "hidden-dependency")).toBeUndefined();
    expect(one(pool({ worstUsd: [10_000, 5_000, 4_000], naiveUsd: [10_000, 5_501] }), "hidden-dependency")).toBeDefined();
  });
  it("needs a gap of at least 5% of depth", () => {
    expect(one(pool({ worstUsd: [100_000, 4_000, 3_000], depthUsd: 100_000, naiveUsd: [100_000, 8_999] }), "hidden-dependency")).toBeUndefined();
  });
  it("yields to the decision type when the two disagree about the sale at one withdrawal", () => {
    const i = pool({ quorum: 1, worstUsd: [10_000, 1_000], naiveUsd: [10_000, 6_000] });
    const t = types(poolFacts(i));
    expect(t).not.toContain("hidden-dependency");
    expect(t).toContain("benchmark-decision");
  });
});

describe("3 · concentration paradox (cohort)", () => {
  const A = pool({ name: "ANT / USDC", depthUsd: 20_000, worstUsd: [20_000, 4_600], naiveUsd: null, quorum: 3 });
  const B = pool({ name: "STONK / SOL", depthUsd: 2_000, worstUsd: [2_000, 1_680], naiveUsd: null, quorum: 2 });
  it("states it against the peer that keeps the larger share but fewer dollars", () => {
    const f = one(A, "concentration-paradox", { cohort: [A, B] })!;
    expect(f.peers).toEqual([{ pool: B.pool, name: "STONK / SOL" }]);
    expect(f.headline).toContain("77%");
    expect(f.headline).toContain("$4,600");
    expect(f.headline).toContain("84%");
    expect(f.headline).toContain("2.7×");
  });
  it("is not stated without a cohort", () => {
    expect(one(A, "concentration-paradox")).toBeUndefined();
  });
  it("needs a 30-point share gap and a 2× dollar gap", () => {
    const B2 = pool({ depthUsd: 2_000, worstUsd: [2_000, 1_062] }); // 53.1% − 23% ≥ 30 points
    expect(one(A, "concentration-paradox", { cohort: [A, B2] })).toBeDefined();
    const B3 = pool({ depthUsd: 2_000, worstUsd: [2_000, 1_050] });
    expect(one(A, "concentration-paradox", { cohort: [A, B3] })).toBeUndefined();
    const B4 = pool({ depthUsd: 3_000, worstUsd: [3_000, 2_400] }); // 4600 < 2 × 2400
    expect(one(A, "concentration-paradox", { cohort: [A, B4] })).toBeUndefined();
    const tiny = pool({ depthUsd: 1_100, worstUsd: [1_100, 999] }); // keeps less than half the sale
    expect(one(A, "concentration-paradox", { cohort: [A, tiny] })).toBeUndefined();
    const thin = pool({ depthUsd: 9_000, worstUsd: [9_000, 1_999] }); // A-like pool that no longer takes the sale
    expect(one(thin, "concentration-paradox", { cohort: [thin, B] })).toBeUndefined();
  });
  it("breaks ties between equal peers the same way whatever the cohort order", () => {
    const p1 = pool({ pool: addr("Zpeer"), depthUsd: 2_000, worstUsd: [2_000, 1_600] });
    const p2 = pool({ pool: addr("Apeer"), depthUsd: 2_000, worstUsd: [2_000, 1_600] });
    const x = one(A, "concentration-paradox", { cohort: [A, p1, p2] })!;
    const y = one(A, "concentration-paradox", { cohort: [p2, A, p1] })!;
    expect(x.peers![0].pool).toBe(p2.pool);
    expect(y).toEqual(x);
  });
  it("only compares pools with the same sale and tolerance", () => {
    expect(one(A, "concentration-paradox", { cohort: [A, { ...B, sizeUsd: 5000 }] })).toBeUndefined();
  });
});

describe("5 · one withdrawal stops the sale", () => {
  it("fires on Q = 1 only", () => {
    const f = one(pool({ quorum: 1, depthUsd: 50_000, worstUsd: [50_000, 500], naiveUsd: [50_000, 500], quorumRange: { low: 1, high: 1 } }), "single-withdrawal")!;
    expect(f.headline).toContain("$500");
    expect(f.headline).toContain("$50.0K");
    expect(f.confidence).toBe("model");
    expect(f.evidence.tab).toBe("holders");
    expect(one(pool({ quorum: 2 }), "single-withdrawal")).toBeUndefined();
    expect(one(pool({ quorum: 0, depthUsd: 1000, worstUsd: [1000, 500] }), "single-withdrawal")).toBeUndefined();
  });
  it("is reduced, and says so, when the attribution scenarios disagree", () => {
    const f = one(pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500], quorumRange: { low: 1, high: 2 } }), "single-withdrawal")!;
    expect(f.confidence).toBe("reduced");
    expect(f.detail).toMatch(/Bound, not exact: Exit Quorum is 1–2/);
  });
});

describe("6 · withdrawal tolerance", () => {
  it("states a large Q from Q − 1 ≥ 10", () => {
    expect(one(pool({ quorum: 10 }), "withdrawal-tolerance")).toBeUndefined();
    const f = one(pool({ quorum: 11, quorumRange: { low: 11, high: 11 } }), "withdrawal-tolerance")!;
    expect(f.headline).toContain("after any 10 LP withdrawals");
    const g = one(pool({ quorum: 77, quorumRange: { low: 77, high: 77 } }), "withdrawal-tolerance")!;
    expect(g.headline).toContain("any 76");
    expect(g.score.magnitude).toBeGreaterThan(f.score.magnitude);
  });
  it("states a locked floor only when every attribution scenario agrees Q is unbounded", () => {
    const f = one(pool({ quorum: null, quorumRange: { low: null, high: null } }), "withdrawal-tolerance")!;
    expect(f.values.quorum).toBeNull();
    expect(f.headline).toContain("No combination of LP withdrawals");
    const g = one(pool({ quorum: null, quorumRange: { low: 3, high: null } }), "withdrawal-tolerance");
    expect(g?.headline ?? "").not.toContain("No combination");
  });
  it("states distributed depth at ≥ 80% kept, when the sale still fits after the worst exit", () => {
    const f = one(pool({ depthUsd: 10_000, worstUsd: [10_000, 8_400] }), "withdrawal-tolerance")!;
    expect(f.headline).toContain("84%");
    expect(one(pool({ depthUsd: 10_000, worstUsd: [10_000, 7_999] }), "withdrawal-tolerance")).toBeUndefined();
    expect(one(pool({ depthUsd: 2_200, worstUsd: [2_200, 1_900], quorum: 1 }), "withdrawal-tolerance")).toBeUndefined();
  });
});

describe("11 · same wallet, several pools (cohort)", () => {
  const W = "SharedWa11et1111111111111111111111111111111";
  it("names the other pools whose worst single withdrawal is the same controller", () => {
    const a = pool({ name: "AAA / SOL", worst1Member: W, worstUsd: [10_000, 3_000] });
    const b = pool({ name: "BBB / SOL", worst1Member: W, worstUsd: [10_000, 2_000] });
    const c = pool({ name: "CCC / SOL", worst1Member: W, worstUsd: [10_000, 5_000] });
    const f = one(a, "shared-lifeline", { cohort: [a, b, c] })!;
    expect(f.peers!.map((p) => p.name)).toEqual(["BBB / SOL", "CCC / SOL"]);
    expect(f.headline).toContain("2 other pools");
    expect(f.headline).toContain("Shar…1111");
  });
  it("ignores unattributed liquidity and withdrawals that remove less than 20% of depth", () => {
    const a = pool({ worst1Member: "UNATTRIBUTED", worstUsd: [10_000, 3_000] }), b = pool({ worst1Member: "UNATTRIBUTED", worstUsd: [10_000, 3_000] });
    expect(one(a, "shared-lifeline", { cohort: [a, b] })).toBeUndefined();
    const c = pool({ worst1Member: W, worstUsd: [10_000, 8_100] }), d = pool({ worst1Member: W, worstUsd: [10_000, 3_000] });
    expect(one(c, "shared-lifeline", { cohort: [c, d] })).toBeUndefined();
    expect(one(d, "shared-lifeline", { cohort: [c, d] })).toBeDefined();
  });
});

describe("21 · value and depth diverge (two snapshots of one pool)", () => {
  const ch = (o: Partial<NonNullable<PoolFactInput["change"]>>) =>
    ({ fromAt: "2026-12-03T18:00:00Z", minutes: 960, k: 4, dDepth: 0, dValue: 0, valueBasis: "onchain" as const, ...o });
  const f21 = (o: Partial<NonNullable<PoolFactInput["change"]>>, extra: Partial<PoolFactInput> = {}) => one(pool({ change: ch(o), ...extra }), "value-depth-divergence");
  it("opposite directions (both at least 2%, 10 points apart)", () => {
    const f = f21({ k: 8, dDepth: -0.395, dValue: 0.402, minutes: 1344, valueBasis: "onchain" })!;
    expect(f.headline).toBe("Over 22.4 h, executable depth after the worst 8 withdrawals moved −40% while the pool's on-chain value moved +40%.");
    expect(f.evidence.tab).toBe("changes");
    expect(f.detail).toContain("not why");
    expect(f21({ dDepth: -0.05, dValue: 0.04 })).toBeUndefined(); // 9 points apart
    expect(f21({ dDepth: -0.15, dValue: 0.015 })).toBeDefined(); // value under 2%: one-sided, 10× → still a divergence
  });
  it("depth moves at least twice as much (KLED-like)", () => {
    const f = f21({ k: 11, dDepth: 12.95, dValue: 0.248, quorumBefore: 5, quorumAfter: 12, valueBasis: "reported" })!;
    expect(f.headline).toBe("Over 16 h, executable depth after the worst 11 withdrawals moved +1,295% while the reported reserve moved +25%.");
    expect(f.numbers).toContainEqual({ label: "Exit Quorum", value: "5 → 12" });
    expect(f.score.relevance).toBe(1);
    expect(f.score.magnitude).toBe(1);
    expect(f21({ dDepth: -0.15, dValue: -0.1 })).toBeUndefined(); // 1.5×, 5 points
    expect(f21({ dDepth: -0.3, dValue: -0.18 })).toBeUndefined(); // 12 points but under 2×
  });
  it("value moves while depth does not: value is named first", () => {
    const f = f21({ k: 1, dDepth: 0.01, dValue: -0.35, dPrice: -0.02 })!;
    expect(f.headline).toBe("Over 16 h, the pool's on-chain value moved −35% while executable depth after the worst single withdrawal moved +1%.");
    expect(f.detail).toContain("price moved −2%");
    expect(f.score.relevance).toBe(0.8);
  });
  it("k = 0 reads as depth with every LP present", () => {
    expect(f21({ k: 0, dDepth: -0.5, dValue: 0 })!.headline).toContain("executable depth with every LP present moved −50%");
  });
  it("no fact without both changes or a positive interval", () => {
    expect(f21({ dDepth: null, dValue: 0.5 })).toBeUndefined();
    expect(f21({ dDepth: 0.5, dValue: null })).toBeUndefined();
    expect(f21({ dDepth: 0.5, dValue: 0, minutes: 0 })).toBeUndefined();
    expect(one(pool(), "value-depth-divergence")).toBeUndefined();
  });
  it("formats the interval", () => {
    expect([45, 960, 1344, 4320].map(fmtSpan)).toEqual(["45 min", "16 h", "22.4 h", "3 days"]);
  });
});

describe("13/14 · reinforcement cost", () => {
  const st = (o: Partial<NonNullable<PoolFactInput["strengthen"]>>) => ({ k: 4, status: "optimal", costUsd: 900, quorumBefore: 4, quorumAfter: 5, bins: 3, ...o });
  it("small: at most half the sale", () => {
    const f = one(pool({ strengthen: st({}) }), "cheap-fix")!;
    expect(f.headline).toContain("$900");
    expect(f.headline).toContain("4 → 5");
    expect(f.evidence.tab).toBe("strengthen");
    expect(one(pool({ strengthen: st({ costUsd: 1000 }) }), "cheap-fix")).toBeDefined();
    expect(one(pool({ strengthen: st({ costUsd: 1001 }) }), "cheap-fix")).toBeUndefined();
    expect(one(pool({ strengthen: st({ quorumAfter: 4 }) }), "cheap-fix")).toBeUndefined();
  });
  it("costly: at least 10× the sale, or infeasible", () => {
    expect(one(pool({ strengthen: st({ costUsd: 19_999 }) }), "expensive-fix")).toBeUndefined();
    const f = one(pool({ strengthen: st({ costUsd: 25_000 }) }), "expensive-fix")!;
    expect(f.headline).toContain("13×");
    const g = one(pool({ strengthen: st({ status: "infeasible", costUsd: null }) }), "expensive-fix")!;
    expect(g.headline).toContain("No amount of protected quote inventory across the permitted bins");
    expect(g.score.magnitude).toBe(1);
  });
  it("says \"minimum\" only when the dual bound proves it, and names the permitted bins", () => {
    const p = one(pool({ strengthen: st({ candidates: 12, proven: true }) }), "cheap-fix")!;
    expect(p.headline).toMatch(/^A minimum of \$900 of protected quote inventory across the 12 permitted bins would let the \$2,000 sale survive any 4 withdrawals/);
    expect(p.detail).toContain("Proven minimum within the permitted bins");
    const u = one(pool({ strengthen: st({ candidates: 12, proven: false }) }), "cheap-fix")!;
    expect(u.headline).not.toMatch(/minimum/i);
    expect(u.detail).toContain("not proven");
    const old = one(pool({ strengthen: st({}) }), "cheap-fix")!;
    expect(old.headline).not.toMatch(/minimum/i);
    expect(old.headline).toContain("across the permitted bins");
    for (const f of [p, u, old]) expect(f.headline).not.toMatch(/capital/i);
  });
  it("k = 0 (the sale does not fit with every LP present) reads as fitting the sale", () => {
    const f = one(pool({ quorum: 0, strengthen: st({ k: 0, quorumBefore: 0, quorumAfter: 1, costUsd: 108, proven: true }) }), "cheap-fix")!;
    expect(f.headline).toContain("would fit the $2,000 sale within 5% at all");
    expect(f.headline).not.toContain("any 0 withdrawals");
  });
  it("nothing without a Strengthen result, or when already met", () => {
    expect(one(pool(), "cheap-fix")).toBeUndefined();
    expect(one(pool({ strengthen: st({ status: "already-met", costUsd: 0 }) }), "cheap-fix")).toBeUndefined();
  });
});

describe("15 · lock expiry", () => {
  const now = Date.parse("2026-12-04T00:00:00Z") / 1000;
  const locks = (events: NonNullable<PoolFactInput["locks"]>["events"]) => ({ nowSec: now, nowQuorum: 4, nowWorst1Usd: 6_000, events });
  it("fires on the first release within 7 days that lowers Q", () => {
    const f = one(pool({ locks: locks([{ atSec: now + 3 * 86_400, approximate: true, positionsReleased: 2, quorum: 1, worst1Usd: 900 }]) }), "expiry-cliff")!;
    expect(f.headline).toContain("around Dec 7, 00:00 UTC");
    expect(f.headline).toContain("within 5% would go from 4 to 1");
    expect(f.score.magnitude).toBe(1);
    expect(f.detail).toContain("Not a forecast");
  });
  it("or cuts the worst single exit by a quarter", () => {
    expect(one(pool({ locks: locks([{ atSec: now + 86_400, approximate: false, positionsReleased: 1, quorum: 4, worst1Usd: 4_500 }]) }), "expiry-cliff")).toBeDefined();
    expect(one(pool({ locks: locks([{ atSec: now + 86_400, approximate: false, positionsReleased: 1, quorum: 4, worst1Usd: 4_501 }]) }), "expiry-cliff")).toBeUndefined();
  });
  it("ignores releases after 7 days or in the past", () => {
    expect(one(pool({ locks: locks([{ atSec: now + 8 * 86_400, approximate: false, positionsReleased: 1, quorum: 1, worst1Usd: 0 }]) }), "expiry-cliff")).toBeUndefined();
    expect(one(pool({ locks: locks([{ atSec: now - 10, approximate: false, positionsReleased: 1, quorum: 1, worst1Usd: 0 }]) }), "expiry-cliff")).toBeUndefined();
  });
});

describe("16 · the largest-LP test reaches a different decision", () => {
  it("fires when it puts the break later than the exact quorum", () => {
    const f = one(pool({ quorum: 2, largestLpQ: 3, largestLpKMax: 10 }), "benchmark-decision")!;
    expect(f.headline).toContain("says 3 withdrawals stop");
    expect(f.headline).toContain("needs 2");
    expect(one(pool({ quorum: 2, largestLpQ: 2, largestLpKMax: 10 }), "benchmark-decision")).toBeUndefined();
    expect(one(pool({ quorum: 2, largestLpQ: 1, largestLpKMax: 10 }), "benchmark-decision")).toBeUndefined();
  });
  it("treats 'no break within kMax' as a disagreement only if kMax reaches Q", () => {
    expect(one(pool({ quorum: 4, largestLpQ: null, largestLpKMax: 5 }), "benchmark-decision")!.headline).toContain("no break within 5 withdrawals");
    expect(one(pool({ quorum: 4, largestLpQ: null, largestLpKMax: 3 }), "benchmark-decision")).toBeUndefined();
  });
  it("derives the largest-LP quorum from the curve on a live analysis", () => {
    const i = pool({ quorum: 2, worstUsd: [10_000, 2_500, 1_500, 900], naiveUsd: [10_000, 6_000, 4_000, 1_000] });
    expect(largestLpQuorum(i)).toEqual({ q: 3, kMax: 3 });
    const f = one(i, "benchmark-decision")!;
    expect(f.detail).toContain("leaves $4,000");
    expect(f.detail).toContain("leave $1,500");
    expect(f.magnitudeUsd).toBe(2_500);
  });
  it("needs a finite exact quorum of at least 1", () => {
    expect(one(pool({ quorum: 0, largestLpQ: null, largestLpKMax: 5 }), "benchmark-decision")).toBeUndefined();
    expect(one(pool({ quorum: null, largestLpQ: null, largestLpKMax: 5 }), "benchmark-decision")).toBeUndefined();
  });
});

describe("18 · near a threshold", () => {
  const rb = (o: Partial<NonNullable<PoolFactInput["robustness"]>>) => ({ holdsFromUsd: 1_500, holdsToUsd: 2_060, margin: 0.03, qEpsDown: 4, qEpsUp: 4, epsDown: 0.04, epsUp: 0.06, ...o });
  it("fires under a 5% margin and names the nearer side", () => {
    const f = one(pool({ robustness: rb({}) }), "fragile-threshold")!;
    expect(f.headline).toContain("within 5% is 3% from changing");
    expect(f.headline).toContain("a sale 3% larger could be stopped by 3 or fewer withdrawals");
    expect(f.evidence.tab).toBe("sensitivity");
    const g = one(pool({ robustness: rb({ holdsFromUsd: 1_960, holdsToUsd: 3_000, margin: 0.02 }) }), "fragile-threshold")!;
    expect(g.headline).toContain("2% smaller would survive at least one more withdrawal (Exit Quorum 5 or more)");
  });
  it("not at 5%", () => {
    expect(one(pool({ robustness: rb({ margin: 0.05 }) }), "fragile-threshold")).toBeUndefined();
    expect(one(pool({ robustness: rb({ margin: null }) }), "fragile-threshold")).toBeUndefined();
  });
  it("Q = 1 and Q = 0 read correctly", () => {
    expect(one(pool({ quorum: 1, worstUsd: [2_060, 500], robustness: rb({ holdsFromUsd: 500 }) }), "fragile-threshold")!.headline).toContain("would not fit within 5% even with every LP present");
    expect(one(pool({ quorum: 0, depthUsd: 1_960, worstUsd: [1_960, 500], robustness: rb({ holdsFromUsd: 1_960, holdsToUsd: null, margin: 0.02 }) }), "fragile-threshold")!.headline).toContain("smaller would fit with every LP present");
  });
  it("is reduced when the margin is within the measured quote error", () => {
    expect(one(pool({ robustness: rb({ numericallyStable: false }) }), "fragile-threshold")!.confidence).toBe("reduced");
  });
});

describe("20 · outlier among similar reserves (cohort)", () => {
  const peers = () => [90_000, 95_000, 100_000, 110_000, 120_000].map((r) => pool({ reserveUsd: r, worstUsd: [10_000, 6_000] }));
  it("fires at a third of the peer median or less", () => {
    const x = pool({ reserveUsd: 100_000, worstUsd: [10_000, 1_000] });
    const f = one(x, "peer-outlier", { cohort: [x, ...peers()] })!;
    expect(f.headline).toContain("median of 5 pools");
    expect(f.headline).toContain("$6,000");
    expect(f.score.relevance).toBe(1); // the median peer takes the sale after its worst exit; this pool does not
  });
  it("needs four peers and a gap of at least half the sale", () => {
    const x = pool({ reserveUsd: 100_000, worstUsd: [10_000, 1_000] });
    expect(one(x, "peer-outlier", { cohort: [x, ...peers().slice(0, 3)] })).toBeUndefined();
    const small = [1, 2, 3, 4, 5].map(() => pool({ reserveUsd: 100_000, worstUsd: [1_000, 900] }));
    const y = pool({ reserveUsd: 100_000, worstUsd: [1_000, 200] });
    expect(one(y, "peer-outlier", { cohort: [y, ...small] })).toBeUndefined();
  });
  it("leaves out pools outside ×/÷1.5 of the reserve", () => {
    const far = [10_000, 20_000, 500_000, 900_000, 1e6].map((r) => pool({ reserveUsd: r, worstUsd: [10_000, 6_000] }));
    const x = pool({ reserveUsd: 100_000, worstUsd: [10_000, 1_000] });
    expect(one(x, "peer-outlier", { cohort: [x, ...far] })).toBeUndefined();
  });
});

describe("ranking", () => {
  it("percentile counts ties as half", () => {
    expect(percentile([1, 2, 3, 4], 3)).toBeCloseTo(0.625, 12);
    expect(percentile([-Infinity, -Infinity, 5, 5], 5)).toBeCloseTo(0.75, 12);
  });
  it("uses the reference population for surprise when it has enough values, else the prior", () => {
    const x = pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500] });
    const few = Array.from({ length: MIN_REFERENCE - 2 }, () => pool());
    expect(one(x, "single-withdrawal", { reference: [x, ...few] })!.score.surpriseBasis).toBe("prior");
    const many = Array.from({ length: 19 }, () => pool());
    const f = one(x, "single-withdrawal", { reference: [x, ...many] })!;
    expect(f.score.surpriseBasis).toBe("reference");
    expect(f.score.referenceSize).toBe(20);
    expect(f.score.surprise).toBeCloseTo(19.5 / 20, 12);
  });
  it("ignores reference pools at another sale size or tolerance", () => {
    const x = pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500] });
    const other = Array.from({ length: 20 }, () => pool({ eps: 0.02 }));
    expect(one(x, "single-withdrawal", { reference: other })!.score.surpriseBasis).toBe("prior");
  });
  it("base = (surprise + magnitude) / 2 × confidence × relevance", () => {
    const f = one(pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500] }), "single-withdrawal")!;
    const s = f.score;
    expect(s.base).toBeCloseTo(((s.surprise + s.magnitude) / 2) * s.confidence * s.relevance, 12);
    expect(s.confidence).toBe(0.85);
  });
  it("verified ranks above model above reduced, all else equal", () => {
    const mk = (q: PoolFactInput["quality"]) => one(pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500], quality: q }), "single-withdrawal")!.score.base;
    expect(mk("verified")).toBeGreaterThan(mk("model"));
    expect(mk("model")).toBeGreaterThan(mk("reduced"));
  });
  it("novelty falls with each fact of the same type in a feed", () => {
    expect(novelty(0)).toBe(1);
    expect(novelty(1)).toBeCloseTo(2 / 3, 12);
    const c = Array.from({ length: 4 }, (_, k) => pool({ quorum: 1, worstUsd: [10_000 + k, 500], naiveUsd: [10_000 + k, 500] }));
    const feed = cohortFacts(c);
    expect(feed).toHaveLength(4);
    expect(feed.map((f) => f.score.novelty)).toEqual([1, novelty(1), novelty(2), novelty(3)]);
  });
  it("novelty lets a different type through ahead of a repeated one", () => {
    const repeated = Array.from({ length: 3 }, () => pool({ quorum: 1, depthUsd: 200_000, worstUsd: [200_000, 0], naiveUsd: [200_000, 0] }));
    const other = pool({ quorum: 51, quorumRange: { low: 51, high: 51 } });
    const feed = cohortFacts([...repeated, other]);
    expect(feed[0].type).toBe("single-withdrawal");
    expect(feed.findIndex((f) => f.type === "withdrawal-tolerance")).toBeLessThan(3);
  });
  it("one fact per pool, and reduced facts stay out of feeds", () => {
    const x = pool({ quorum: 1, reserveUsd: 5e6, depthUsd: 50_000, worstUsd: [50_000, 500], naiveUsd: [50_000, 500] });
    expect(poolFacts(x).length).toBeGreaterThan(1);
    expect(cohortFacts([x])).toHaveLength(1);
    expect(cohortFacts([{ ...x, quality: "reduced" }])).toEqual([]);
    expect(cohortFacts([{ ...x, quality: "reduced" }], { minConfidence: "reduced" })).toHaveLength(1);
  });
  it("is deterministic: same input, same output, whatever the order", () => {
    const W = "SharedWa11et1111111111111111111111111111111";
    const c = [
      pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500], worst1Member: W }),
      pool({ quorum: 2, largestLpQ: 4, largestLpKMax: 10, worst1Member: W, worstUsd: [10_000, 3_000] }),
      pool({ reserveUsd: 900_000, depthUsd: 3_000, worstUsd: [3_000, 2_100] }),
      pool({ quorum: 30, quorumRange: { low: 30, high: 30 } }),
      pool({ depthUsd: 20_000, worstUsd: [20_000, 4_600] }),
      pool({ depthUsd: 2_000, worstUsd: [2_000, 1_680] }),
    ];
    const a = cohortFacts(c), b = cohortFacts([...c].reverse()), d = cohortFacts([c[3], c[0], c[5], c[1], c[4], c[2]]);
    expect(a.length).toBeGreaterThan(3);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(d)).toBe(JSON.stringify(a));
    expect(JSON.stringify(poolFacts(c[0], { cohort: c }))).toBe(JSON.stringify(poolFacts(c[0], { cohort: [...c].reverse() })));
  });
  it("respects a feed limit", () => {
    const c = Array.from({ length: 6 }, () => pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 500] }));
    expect(cohortFacts(c, { limit: 2 })).toHaveLength(2);
  });
});

describe("wording, evidence and sharing", () => {
  const W = "SharedWa11et1111111111111111111111111111111";
  const now = Date.parse("2026-12-04T00:00:00Z") / 1000;
  const zoo: PoolFactInput[] = [
    pool({ reserveUsd: 440_700, depthUsd: 4_179, worstUsd: [4_179, 3_000], naiveUsd: [4_179, 3_000], worst1Member: W }),
    pool({ worstUsd: [10_000, 3_000, 2_100], naiveUsd: [10_000, 6_000], worst1Member: W }),
    pool({ quorum: 1, worstUsd: [10_000, 500], naiveUsd: [10_000, 6_000], worst1Member: W }),
    pool({ quorum: null, quorumRange: { low: null, high: null } }),
    pool({ quorum: 77, quorumRange: { low: 77, high: 77 } }),
    pool({ depthUsd: 10_000, worstUsd: [10_000, 8_400] }),
    pool({ strengthen: { k: 4, status: "optimal", costUsd: 800, quorumBefore: 4, quorumAfter: 5, bins: 2 } }),
    pool({ strengthen: { k: 4, status: "optimal", costUsd: 80_000, quorumBefore: 4, quorumAfter: 5, bins: 40 } }),
    pool({ strengthen: { k: 4, status: "infeasible", costUsd: null, quorumBefore: 4, quorumAfter: null, bins: 0 } }),
    pool({ locks: { nowSec: now, nowQuorum: 4, nowWorst1Usd: 6_000, events: [{ atSec: now + 3600, approximate: true, positionsReleased: 3, quorum: 2, worst1Usd: 2_000 }] } }),
    pool({ quorum: 3, largestLpQ: null, largestLpKMax: 10 }),
    pool({ robustness: { holdsFromUsd: 1_500, holdsToUsd: 2_040, margin: 0.02, qEpsDown: 3, qEpsUp: 5, epsDown: 0.04, epsUp: 0.06 } }),
    pool({ name: "LONGNAMETOKEN / ANOTHERLONGNAME", depthUsd: 20_000, worstUsd: [20_000, 4_600] }),
    pool({ depthUsd: 2_000, worstUsd: [2_000, 1_680] }),
    pool({ change: { fromAt: null, minutes: 600, k: 2, dDepth: -0.4, dValue: 0.3, valueBasis: "reported", dPrice: 0.05, quorumBefore: 4, quorumAfter: 2 } }),
    pool({ change: { fromAt: "2026-12-04T00:00:00Z", minutes: 90, k: 0, dDepth: 0, dValue: -0.5, valueBasis: "onchain" } }),
  ];
  const all = zoo.flatMap((i) => poolFacts(i, { cohort: zoo }));
  it("covers every non-historical type in this zoo", () => {
    const got = new Set(all.map((f) => f.type));
    for (const [t, info] of Object.entries(FACT_TYPES)) if (!info.historical && t !== "peer-outlier") expect(got.has(t as never), t).toBe(true);
  });
  it("uses neutral, structural language", () => {
    for (const f of all) {
      expect(f.headline, f.id).not.toMatch(BANNED);
      expect(f.detail, f.id).not.toMatch(BANNED);
      expect(f.kicker, f.id).not.toMatch(BANNED);
    }
  });
  it("every headline carries a number and every fact states the tolerance", () => {
    for (const f of all) {
      expect(f.headline, f.id).toMatch(/\d/);
      expect(`${f.headline} ${f.detail}`, f.id).toMatch(/5%/);
      expect(f.numbers.length, f.id).toBeGreaterThan(0);
      expect(f.headline.length, f.id).toBeLessThanOrEqual(240);
    }
  });
  it("links to the pool page tab that shows the evidence, with the same scenario", () => {
    for (const f of all) {
      expect(f.evidence.hash, f.id).toMatch(new RegExp(`^#/pool/${f.pool}\\?(tab=\\w+&)?sizeUsd=2000&eps=0.05$`));
      expect(f.evidence.hash.includes("tab=")).toBe(f.evidence.tab !== "overview");
    }
    expect(evidenceHash({ pool: "X", sizeUsd: 2000, eps: 0.05, link: { recorded: true, sell: "M", ref: "market", basis: "impact" } }, "holders"))
      .toBe("#/pool/X?recorded=1&tab=holders&sizeUsd=2000&eps=0.05&sell=M&ref=market&basis=impact");
  });
  it("share text fits X (links count 23) and keeps the pair and the link", () => {
    for (const f of all) {
      const t = shareText(f, "https://taildrop-vlsp.onrender.com/");
      const url = `https://taildrop-vlsp.onrender.com/${f.evidence.hash}`;
      expect(t.endsWith(url)).toBe(true);
      expect(t.startsWith(f.name)).toBe(true);
      expect(t.length - url.length + 23).toBeLessThanOrEqual(280);
    }
  });
});

describe("historical facts (off until T1 is done)", () => {
  const P = { pool: addr("Hist"), name: "HHH / SOL", sizeUsd: 2000, eps: 0.05, source: "panel" as const };
  const series = (n: number, f: (k: number) => Partial<HistoryPoint>, stepH = 1): HistoryPoint[] =>
    Array.from({ length: n }, (_, k) => ({ at: new Date(Date.UTC(2026, 10, 1) + k * stepH * 3_600_000).toISOString(), reserveUsd: 100_000, depthUsd: 10_000, worst1Usd: 6_000, quorum: 3, ...f(k) }));
  it("the flag is off", () => {
    expect(HISTORICAL_FACTS_ENABLED).toBe(false);
  });
  it("returns nothing unless enabled", () => {
    expect(historicalFacts(P, series(10, (k) => ({ depthUsd: 10_000 - 900 * k })), { enabled: false })).toEqual([]);
  });
  it("7 · depth fell ≥ 40% with reserve within 10%", () => {
    const f = historicalFacts(P, series(10, (k) => ({ depthUsd: 10_000 - 700 * k })), { enabled: true });
    expect(types(f)).toContain("silent-collapse");
    expect(types(historicalFacts(P, series(10, (k) => ({ depthUsd: k === 9 ? 6_000 : 10_000 })), { enabled: true }))).toContain("silent-collapse");
    expect(types(historicalFacts(P, series(10, (k) => ({ depthUsd: k === 9 ? 6_100 : 10_000 })), { enabled: true }))).not.toContain("silent-collapse");
    expect(types(historicalFacts(P, series(10, (k) => ({ depthUsd: 10_000 - 700 * k, reserveUsd: 100_000 - 3_000 * k })), { enabled: true }))).not.toContain("silent-collapse");
  });
  it("8 · depth up ≥ 60% or Q up by 2 with reserve flat", () => {
    expect(types(historicalFacts(P, series(8, (k) => ({ depthUsd: 10_000 + 1_000 * k })), { enabled: true }))).toContain("invisible-improvement");
    expect(types(historicalFacts(P, series(8, (k) => ({ quorum: k === 7 ? 5 : 3 })), { enabled: true }))).toContain("invisible-improvement");
  });
  it("9 · depth varies (CV ≥ 0.5) while reserve does not", () => {
    expect(types(historicalFacts(P, series(8, (k) => ({ depthUsd: k % 2 ? 2_000 : 18_000 })), { enabled: true }))).toContain("fleeting-depth");
    expect(types(historicalFacts(P, series(8, (k) => ({ depthUsd: k % 2 ? 9_000 : 11_000 })), { enabled: true }))).not.toContain("fleeting-depth");
  });
  it("10 · Q ≥ 2 in every read over ≥ 3 days, and says it describes those reads only", () => {
    const f = historicalFacts(P, series(13, () => ({}), 6), { enabled: true }).find((x) => x.type === "persistent-quorum")!;
    expect(f.headline).toContain("In each of 13 recorded reads");
    expect(f.detail).toContain("says nothing about later ones");
    expect(types(historicalFacts(P, series(13, (k) => ({ quorum: k === 5 ? 1 : 3 }), 6), { enabled: true }))).not.toContain("persistent-quorum");
    expect(types(historicalFacts(P, series(13, () => ({}), 5), { enabled: true }))).not.toContain("persistent-quorum");
  });
  it("is deterministic and order-independent", () => {
    const s = series(10, (k) => ({ depthUsd: 10_000 - 700 * k }));
    expect(historicalFacts(P, [...s].reverse(), { enabled: true })).toEqual(historicalFacts(P, s, { enabled: true }));
  });
});

describe("adapters", () => {
  const analysis = (o: Partial<AnalysisLike> = {}): AnalysisLike => ({
    pool: addr("Live"), fetchedAt: "2026-12-04T10:00:00.000Z",
    params: { eps: 0.05, size: 20, nowSec: Date.parse("2026-12-04T10:00:00Z") / 1000 },
    baselineDepth: 500, worstDepth: [500, 30, 10], naiveDepth: [500, 300, 100],
    quorum: 1, bounds: { low: 1, high: 1 }, scenarioSpread: { low: 1, high: 1, allAgree: true },
    robustness: { holdsFrom: 30, holdsTo: 500, margin: 0.5, qEpsDown: 1, qEpsUp: 1, epsDown: 0.04, epsUp: 0.06 },
    lockSchedule: null,
    coalitions: [{ k: 1, members: [{ id: "Worst1111111111111111111111111111111111111" }] }],
    controllers: { count: 12 },
    coverage: { attributedFraction: 1, shareReconciliation: { mismatchedBins: 0 }, traversalViolations: 0 },
    status: { modelExact: true, sdkVerified: true, decisiveConfirmed: true, transferFeeCapBinds: false, numericallyStable: true },
    market: { coingecko: { name: "XYZ / SOL", reserveUsd: 250_000 }, soldUsd: 100, quoteUsd: 200 },
    tokens: { sold: { mint: "m1", symbol: "XYZ" }, quote: { mint: "m2", symbol: "SOL" } },
    ...o,
  });
  it("converts a live analysis to USD and keeps its verification level", () => {
    const i = factInputFromAnalysis(analysis())!;
    expect(i.sizeUsd).toBe(2000);
    expect(i.depthUsd).toBe(50_000);
    expect(i.worstUsd).toEqual([50_000, 3_000, 1_000]);
    expect(i.quality).toBe("verified");
    expect(i.worst1Member).toBe("Worst1111111111111111111111111111111111111");
    expect(i.robustness!.holdsToUsd).toBe(50_000);
    const f = poolFacts(i);
    expect(types(f)).toContain("benchmark-decision"); // 300 × 100 = $30K left after removing the largest; worst leaves $3K
  });
  it("Infinity bounds (server) and null bounds (JSON) mean the same", () => {
    const a = factInputFromAnalysis(analysis({ quorum: null, bounds: { low: Infinity, high: Infinity }, scenarioSpread: { low: Infinity, high: Infinity, allAgree: true } }))!;
    expect(a.quorumRange).toEqual({ low: null, high: null });
    expect(types(poolFacts(a))).toContain("withdrawal-tolerance");
  });
  it("reduces confidence on incomplete attribution or a failed check", () => {
    expect(analysisConfidence(analysis({ coverage: { attributedFraction: 0.9, shareReconciliation: { mismatchedBins: 0 } } })).quality).toBe("reduced");
    expect(analysisConfidence(analysis({ status: { modelExact: true, sdkVerified: false } })).quality).toBe("reduced");
    expect(analysisConfidence(analysis({ status: { modelExact: true, sdkVerified: null } })).quality).toBe("model");
  });
  const step = (k: number, o: Record<string, unknown> = {}) => ({ k, status: k < 7 ? "already-met" : "optimal", quote: k < 7 ? 0 : k, quorumBefore: 7, quorumAfter: k < 7 ? 7 : k + 1, allocation: [{}, {}], ...o });
  it("reads targets[k = Q] when the architect sends targets (the frontier stops at 5 and says \"already holds\" for Q > 5)", () => {
    const i = factInputFromAnalysis(analysis({ quorum: 7 }), {
      architect: {
        quoteUsd: 200, quorum: 7, candidates: 14,
        frontier: [1, 2, 3, 4, 5].map((k) => step(k)),
        targets: [6, 7, 8, 10, 22].map((k) => step(k, { optimality: { proven: k === 7 } })),
      },
    })!;
    expect(i.strengthen).toEqual({ k: 7, status: "optimal", costUsd: 1400, quorumBefore: 7, quorumAfter: 8, bins: 2, candidates: 14, proven: true });
  });
  it("no Strengthen input when targets lack k = Q, or Q is null", () => {
    const arch = { quoteUsd: 200, quorum: 7, frontier: [], targets: [step(8)] };
    expect(factInputFromAnalysis(analysis({ quorum: 7 }), { architect: arch })!.strengthen).toBeNull();
    expect(factInputFromAnalysis(analysis({ quorum: null }), { architect: { ...arch, quorum: null } })!.strengthen).toBeNull();
  });
  it("older responses without targets fall back to the frontier step k = min(5, Q)", () => {
    const i = factInputFromAnalysis(analysis({ quorum: 7 }), {
      architect: { quoteUsd: 200, frontier: [1, 2, 3, 4, 5].map((k) => ({ k, status: "optimal", quote: k, quorumBefore: 7, quorumAfter: 8, allocation: [{}, {}] })) },
    })!;
    expect(i.strengthen).toEqual({ k: 5, status: "optimal", costUsd: 1000, quorumBefore: 7, quorumAfter: 8, bins: 2, candidates: null, proven: null });
  });
  it("needs a USD price", () => {
    expect(factInputFromAnalysis(analysis({ market: { coingecko: null, soldUsd: null, quoteUsd: null } }))).toBeNull();
  });
  it("reads scan rows, and skips failed ones", () => {
    expect(factInputFromCompareRow({ pool: "p", error: "x" }, { sizeUsd: 2000, eps: 0.05 })).toBeNull();
    const i = factInputFromCompareRow({ pool: "p", sold: "A", quote: "B", baselineDepthUsd: 10_000, worst1DepthUsd: 500, naive1DepthUsd: 9_000, quorum: 1, reconciled: true, attributedFraction: 1 }, { sizeUsd: 2000, eps: 0.05, at: "2026-12-04T10:00:00Z" })!;
    expect(i.name).toBe("A / B");
    expect(largestLpQuorum(i)).toEqual({ q: null, kMax: 1 });
    expect(types(poolFacts(i))).toContain("benchmark-decision");
    expect(factInputFromCompareRow({ pool: "p", baselineDepthUsd: 1, quorum: 1, reconciled: false }, { sizeUsd: 2000, eps: 0.05 })!.quality).toBe("reduced");
  });
  it("reads panel rows", () => {
    const i = factInputFromPanelPool({ pool: "p", name: "A / B", reserveUsd: 1e5, depthUsd: 900, worst1Usd: 300, q: 0, kMax: 5, largestLpQ: 0, controllers: 6 }, { cycle: "2026-12-03T19:30:00.000Z", sizeUsd: 2000, eps: 0.05 })!;
    expect(i.source).toBe("panel");
    expect(i.worstUsd).toEqual([900, 300]);
    expect(factInputFromPanelPool({ pool: "p", name: "x", reserveUsd: null, error: "e" }, { cycle: "c", sizeUsd: 2000, eps: 0.05 })).toBeNull();
  });
});

describe("the committed panel (reports/panel-latest.json, the cross-section already served by /api/panel-latest)", () => {
  const file = "reports/panel-latest.json";
  it.runIf(fs.existsSync(file))("every fact's numbers are the row's numbers", () => {
    const panel = JSON.parse(fs.readFileSync(file, "utf8"));
    const inputs = panelInputs(panel);
    const feed = cohortFacts(inputs);
    expect(feed.length).toBeGreaterThan(0);
    expect(new Set(feed.map((f) => f.pool)).size).toBe(feed.length);
    const byPool = new Map(panel.pools.map((p: { pool: string }) => [p.pool, p]));
    for (const f of feed) {
      const row = byPool.get(f.pool) as { depthUsd: number; worst1Usd: number; reserveUsd: number; q: number };
      if ("depthUsd" in f.values) expect(f.values.depthUsd).toBe(row.depthUsd);
      if ("worst1Usd" in f.values) expect(f.values.worst1Usd).toBe(row.worst1Usd);
      if ("reserveUsd" in f.values) expect(f.values.reserveUsd).toBe(row.reserveUsd);
      if ("quorum" in f.values) expect(f.values.quorum).toBe(row.q);
      expect(f.confidence).toBe("model");
      expect(f.scenario.at).toBe(panel.cycle);
    }
    expect(JSON.stringify(cohortFacts([...inputs].reverse()))).toBe(JSON.stringify(feed));
  });
});
