/**
 * Persistence study (scripts/persistence-study.ts) on SYNTHETIC rows only: Q missing vs ∞, bands,
 * exact-cycle pairing and missing-read accounting, transition matrix, stay / entry rates, the
 * pool-clustered bootstrap, Spearman with ties and ∞, and the complete-cycle cut.
 */
import { describe, it, expect } from "vitest";
import type { CollectorRow } from "../scripts/lib/collector-dataset.js";
import {
  bandOf, qOf, qReads, pairsAt, transitionMatrix, sameBandShare, independenceShare, stayLow, enterLow, condShare, lowQ,
  clusterBootstrap, spearman, ranks, rankStability, lastCompleteCycle, analyseLag, study, type QRead, type Pair,
} from "../scripts/persistence-study.js";

const C = 30 * 60_000, H = 3.6e6;
const T0 = Date.parse("2026-12-01T00:00:00Z");

function row(pool: string, cycle: number, Q: number | null, o: { soldUsd?: number | null; noEntry?: boolean } = {}): CollectorRow {
  const t = T0 + cycle * C;
  return {
    schema: 4, pool, cycle: new Date(t).toISOString(), ts: new Date(t + 60_000).toISOString(), t: t + 60_000, cycleT: t,
    chain: { soldUsd: o.soldUsd === undefined ? 1 : o.soldUsd },
    eps: [{ eps: 0.05, Rk: [1], q: o.noEntry ? [] : [{ usd: 2000, Q }, { usd: 500, Q: 99 }] }, { eps: 0.02, Rk: [1], q: [{ usd: 2000, Q: 77 }] }],
  };
}
const read = (pool: string, cycle: number, q: number | null): QRead => ({ pool, cycleT: T0 + cycle * C, q });
const pair = (pool: string, start: number, a: number | null, b: number | null): Pair => ({ pool, start, a, b });

describe("Q and bands", () => {
  it("reads Q at ε = 5 %, $2,000; Q = null with a price is ∞, without a price it is missing", () => {
    expect(qOf(row("A", 0, 3))).toBe(3);
    expect(qOf(row("A", 0, null))).toBeNull();
    expect(qOf(row("A", 0, null, { soldUsd: null }))).toBeUndefined();
    expect(qOf(row("A", 0, 2, { soldUsd: 0 }))).toBeUndefined();
    expect(qOf(row("A", 0, 2, { noEntry: true }))).toBeUndefined();
    const { reads, missing } = qReads([row("A", 0, 1), row("B", 0, null, { soldUsd: null }), row("C", 0, null)]);
    expect(missing).toBe(1);
    expect(reads.map((r) => r.q)).toEqual([1, null]);
  });
  it("bands 0 | 1 | 2–3 | 4–9 | 10+ with ∞ in 10+", () => {
    expect([0, 1, 2, 3, 4, 9, 10, 50, null].map(bandOf)).toEqual([0, 1, 2, 2, 3, 3, 4, 4, 4]);
  });
});

describe("pairing", () => {
  it("pairs by exact cycle id and classifies starts without an end read", () => {
    const lag = 2 * C;
    const reads = [
      read("A", 0, 1), read("A", 2, 1), read("A", 4, 5),   // A: 0→2, 2→4 paired
      read("B", 0, 0), read("B", 3, 0),                    // B: 0→2 missing (pool-specific: A has cycle 2); 3→5 beyond data
      read("A", 1, 2),                                      // A: 1→3: cycle 3 only has B → pool-specific missing
      read("C", 4, 2),                                      // C: 4→6 beyond data
    ];
    const r = pairsAt(reads, lag);
    expect(r.pairs.map((p) => [p.pool, (p.start - T0) / C, p.a, p.b])).toEqual([["A", 0, 1, 1], ["A", 2, 1, 5]]);
    expect(r.missingPool).toBe(2);
    expect(r.beyondData).toBe(3); // A@4, B@3, C@4 end after the last cycle (4)
  });
  it("counts an end cycle with no read from any pool as a panel-wide gap", () => {
    const r = pairsAt([read("A", 0, 1), read("B", 0, 1), read("A", 4, 1), read("A", 2, 3)], 2 * C);
    // cycle 2 has a read (A) → B@0 is pool-specific; A@2 → 4 paired; A@0 → 2 paired; A@4 beyond
    expect(r.pairs.length).toBe(2);
    expect(r.missingPool).toBe(1);
    const g = pairsAt([read("A", 0, 1), read("A", 6, 1), read("A", 3, 1)], 3 * C);
    // A@0 → 3 paired; A@3 → 6 paired; A@6 beyond. Now drop cycle 3: gap
    expect(g.pairs.length).toBe(2);
    const gap = pairsAt([read("A", 0, 1), read("B", 0, 2), read("A", 6, 1)], 3 * C);
    expect(gap.missingPanelGap).toBe(2);
    expect(gap.pairs.length).toBe(0);
  });
});

describe("transition statistics", () => {
  const pairs = [
    pair("A", 0, 1, 1), pair("A", 1, 1, 1), pair("A", 2, 1, 2),
    pair("B", 0, 0, 1), pair("B", 1, 5, 5),
    pair("C", 0, null, 12), pair("C", 1, 3, 0),
  ];
  it("builds the band matrix, same-band share and the independence benchmark", () => {
    const m = transitionMatrix(pairs);
    expect(m[1]).toEqual([0, 2, 1, 0, 0]);
    expect(m[0]).toEqual([0, 1, 0, 0, 0]);
    expect(m[4][4]).toBe(1);
    expect(m[2][0]).toBe(1);
    expect(m.flat().reduce((a, b) => a + b, 0)).toBe(pairs.length);
    // same band: A0, A1, B1 (4–9), C0 (10+) = 4 of 7
    expect(sameBandShare(pairs)).toBeCloseTo(4 / 7);
    // marginals at t: 0:1, 1:3, 2–3:1, 4–9:1, 10+:1 ; at t+lag: 0:1, 1:3, 2–3:1, 4–9:1, 10+:1
    expect(independenceShare(pairs)).toBeCloseTo((1 + 9 + 1 + 1 + 1) / 49);
  });
  it("stay and entry rates for Q ≤ 1 (∞ counts as ≥ 2)", () => {
    // from Q ≤ 1: A0 A1 A2 B0 → stay: A0, A1, B0 = 3/4
    expect(stayLow(pairs)).toBeCloseTo(3 / 4);
    // from Q ≥ 2: B1(5→5), C0(∞→12), C1(3→0) → enter 1/3
    expect(enterLow(pairs)).toBeCloseTo(1 / 3);
    expect(lowQ(null)).toBe(false);
    expect(condShare([], lowQ, lowQ)).toBeNaN();
  });
});

describe("pool-clustered bootstrap", () => {
  it("is deterministic, brackets the point estimate and resamples whole pools", () => {
    const pairs: Pair[] = [];
    for (let p = 0; p < 40; p++) for (let s = 0; s < 10; s++) pairs.push(pair(`P${p}`, s, 1, p % 4 === 0 ? 3 : 1)); // 30 pools always stay, 10 always leave
    const a = clusterBootstrap(pairs, stayLow, 500, 1), b = clusterBootstrap(pairs, stayLow, 500, 1);
    expect(a).toEqual(b);
    expect(a.clusters).toBe(40);
    expect(a.lo).toBeLessThanOrEqual(0.75);
    expect(a.hi).toBeGreaterThanOrEqual(0.75);
    // a pair-level (unclustered) bootstrap would give a far narrower interval; clustered by pool the
    // width reflects 40 independent units, roughly ± 2·sqrt(.75·.25/40) ≈ ± 0.14
    expect(a.hi - a.lo).toBeGreaterThan(0.15);
    expect(a.hi - a.lo).toBeLessThan(0.45);
  });
  it("a single pool gives a degenerate interval; draws without a defined statistic are skipped", () => {
    const one = clusterBootstrap([pair("A", 0, 1, 1), pair("A", 1, 1, 2)], stayLow, 200, 3);
    expect(one.lo).toBeCloseTo(0.5);
    expect(one.hi).toBeCloseTo(0.5);
    const mixed = clusterBootstrap([pair("A", 0, 1, 1), pair("B", 0, 5, 5)], stayLow, 400, 3);
    expect(mixed.valid).toBeLessThan(400); // draws with only B have no Q ≤ 1 start
    expect(mixed.lo).toBe(1);
  });
});

describe("rank stability", () => {
  it("average ranks for ties, ∞ above every finite value", () => {
    expect(ranks([3, 1, Infinity, 1])).toEqual([3, 1.5, 4, 1.5]);
    expect(spearman([1, 2, 3, Infinity], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNaN();
  });
  it("one Spearman per start cycle with enough pools, median over start cycles", () => {
    const pairs: Pair[] = [];
    for (let i = 0; i < 40; i++) {
      pairs.push(pair(`P${i}`, 0, i, i));          // start 0: identical ranks → 1
      pairs.push(pair(`P${i}`, 1, i, 40 - i));     // start 1: reversed → −1
      pairs.push(pair(`P${i}`, 2, i, i % 2 ? i : i + 0.5)); // start 2: near 1
    }
    for (let i = 0; i < 5; i++) pairs.push(pair(`P${i}`, 3, i, i)); // too few pools
    const r = rankStability(pairs, 30);
    expect(r.starts).toBe(3);
    expect(r.skippedFew).toBe(1);
    expect(r.max).toBeCloseTo(1);
    expect(r.min).toBeCloseTo(-1);
    expect(r.median).toBeGreaterThan(0.99);
  });
});

describe("cycle range and end-to-end", () => {
  it("the last complete cycle ignores a cycle still being collected", () => {
    const rows = [];
    for (let c = 0; c < 3; c++) for (let p = 0; p < 20; p++) rows.push({ pool: `P${p}`, cycleT: T0 + c * C });
    for (let p = 0; p < 5; p++) rows.push({ pool: `P${p}`, cycleT: T0 + 3 * C });
    expect(lastCompleteCycle(rows)).toBe(T0 + 2 * C);
  });
  it("a perfectly persistent synthetic panel gives 100 % same band and Spearman 1; a reshuffled one does not", () => {
    const rows: CollectorRow[] = [];
    const lagCycles = 48;
    for (let c = 0; c <= lagCycles + 4; c++) for (let p = 0; p < 40; p++) rows.push(row(`P${p}`, c, p % 5 === 4 ? null : p % 12));
    const s = study(rows, Infinity);
    const l24 = s.lags.find((l) => l.lagH === 24)!;
    expect(l24.pairs).toBe(5 * 40);
    expect(l24.sameBand.value).toBe(1);
    expect(l24.stayLow.value).toBe(1);
    expect(l24.rank.median).toBeCloseTo(1);
    expect(s.lags.find((l) => l.lagH === 48)!.pairs).toBe(0);
    // reshuffle: Q at a cycle is a permutation of pools that changes every cycle
    const shuffled: CollectorRow[] = [];
    for (let c = 0; c <= lagCycles + 4; c++) for (let p = 0; p < 40; p++) shuffled.push(row(`P${p}`, c, ((p * 7 + c * 13) % 40) % 12));
    const l = analyseLag(qReads(shuffled).reads, 24);
    expect(l.sameBand.value).toBeLessThan(0.6);
    expect(Math.abs(l.rank.median)).toBeLessThan(0.6);
    void H;
  });
});
