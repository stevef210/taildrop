/**
 * Exit Anatomy (src/engine/failure-compiler.ts, stream-cert.ts, union-estimator.ts, src/anatomy.ts):
 *   - the census, Q, participation, common wallets, D(H) and protection against brute force on hundreds of
 *     seeded random small markets, with an independent exact primal check (integer best-price-first fill),
 *     including markets that already fail, never fail, and tie exactly at the threshold;
 *   - exact Q against the floating-point engine on random markets;
 *   - the two-market counterexample: identical robust envelopes, different failure counts;
 *   - the four recorded certificates;
 *   - streaming certificates against full recomputes (zero wrong certifications allowed);
 *   - the Karp–Luby estimator: blocks partition each condition, the expectation is the union, seeded means.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  binom, census, censusLevel, compileFailure, exactQuorum, fails, largestInventoryCoalition, minProtection, protectionSweep, substitutionDistance,
  type FailureSystem, type PlainBinMarket,
} from "../src/engine/failure-compiler.js";
import { baseSurvives, certifyDeltaNaive, certifyTransition, sparseExtremeSum, streamBase } from "../src/engine/stream-cert.js";
import { conditionBlocks, conditionCounts, karpLuby, mulberry32 } from "../src/engine/union-estimator.js";
import { buildEnvelope, envelopeDepth, worstProceeds } from "../src/engine/envelope.js";
import { dualCurve, quorumFromCurve, type Market } from "../src/engine/quorum.js";
import { anatomyFromCertificate } from "../src/anatomy.js";

/* ---------------- random integer markets (values in hundredths, so every decision has an exact answer) ---------------- */

interface IntMarket { P: number[]; F: number[]; A: number[][]; q: number; tau: number; label: string }

const toPlain = (m: IntMarket): PlainBinMarket => ({
  prices: m.P.map((x) => x / 100), fixed: m.F.map((x) => x / 100),
  controllers: m.A.map((row, i) => ({ id: `w${i}`, bins: row.map((_, j) => j).filter((j) => row[j] > 0), caps: row.filter((x) => x > 0).map((x) => x / 100) })),
});

/** Independent exact primal check: sell q best-price-first on what S leaves; fails iff not enough capacity or average < τ. */
function primalFails(m: IntMarket, S: Set<number>): boolean {
  const order = m.P.map((_, j) => j).sort((x, y) => m.P[y] - m.P[x]);
  let rem = m.q, proceeds = 0; // proceeds in hundredths² of quote
  for (const j of order) {
    let c = m.F[j];
    m.A.forEach((row, i) => { if (!S.has(i)) c += row[j]; });
    const take = Math.min(c, rem);
    proceeds += take * m.P[j];
    rem -= take;
    if (rem === 0) break;
  }
  if (rem > 0) return true;
  return proceeds < m.q * m.tau;
}

function subsetsOfSize(n: number, k: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  const rec = (s: number) => {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = s; i <= n - (k - cur.length); i++) { cur.push(i); rec(i + 1); cur.pop(); }
  };
  rec(0);
  return out;
}

function randomIntMarket(seed: number): IntMarket {
  const r = mulberry32(seed);
  const ri = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const n = ri(1, 8), nb = ri(1, 6);
  const P = Array.from({ length: nb }, () => ri(50, 400)).sort((a, b) => b - a);
  const F = P.map(() => (r() < 0.3 ? ri(1, 300) : 0));
  const A = Array.from({ length: n }, () => P.map(() => (r() < 0.6 ? ri(1, 500) : 0)));
  const total = F.reduce((a, b) => a + b, 0) + A.flat().reduce((a, b) => a + b, 0);
  let q = Math.max(1, ri(1, Math.max(1, Math.floor(total * 0.8))));
  let tau = ri(Math.floor(P[nb - 1] * 0.9), P[0]);
  let label = "random";
  const mode = seed % 8;
  if (mode === 1) { tau = P[ri(0, nb - 1)]; label = "tau at a bin price"; } // ties: fills exactly at τ
  if (mode === 2) { // q exactly the capacity some coalition leaves
    const S = new Set(Array.from({ length: n }, (_, i) => i).filter(() => r() < 0.4));
    q = Math.max(1, F.reduce((a, b) => a + b, 0) + A.filter((_, i) => !S.has(i)).flat().reduce((a, b) => a + b, 0));
    tau = P[nb - 1]; label = "q at a coalition's capacity";
  }
  if (mode === 3) { tau = P[0] + 1; label = "already fails (τ above every price)"; }
  if (mode === 4) { q = total + 1; label = "already fails (q above capacity)"; }
  if (mode === 5) { F[0] += 100_000; q = Math.min(q, 50); tau = Math.min(tau, P[0]); label = "never fails (fixed depth)"; }
  return { P, F, A, q, tau, label };
}

const sys0 = (m: IntMarket) => compileFailure(toPlain(m), m.q / 100, m.tau / 100);

describe("failure compiler against brute force on random small markets", () => {
  const SEEDS = Array.from({ length: 400 }, (_, i) => 1000 + i);

  it("every coalition's verdict, Q, N_k, participation and common wallets agree with the exact primal", () => {
    let comparisons = 0, coalitions = 0;
    const labels = new Map<string, number>();
    for (const seed of SEEDS) {
      const m = randomIntMarket(seed);
      labels.set(m.label, (labels.get(m.label) ?? 0) + 1);
      const sys = sys0(m);
      const n = m.A.length;
      let bruteQ: number | null = null;
      for (let k = 0; k <= n; k++) {
        const failing = subsetsOfSize(n, k).filter((S) => primalFails(m, new Set(S)));
        for (const S of subsetsOfSize(n, k)) { expect(fails(sys, S), `seed ${seed} S=${S}`).toBe(primalFails(m, new Set(S))); coalitions++; }
        if (failing.length && bruteQ === null) bruteQ = k;
        const lv = censusLevel(sys, k, { nodesLeft: 1e9, deadline: Date.now() + 60_000 }, 1000);
        expect(lv.status).toBe("exact");
        expect(lv.failing, `seed ${seed} k=${k}`).toBe(BigInt(failing.length));
        expect(lv.total).toBe(binom(n, k));
        const part = Array.from({ length: n }, (_, i) => BigInt(failing.filter((S) => S.includes(i)).length));
        expect(lv.participation).toEqual(part);
        const common = failing.length ? Array.from({ length: n }, (_, i) => i).filter((i) => failing.every((S) => S.includes(i))) : [];
        expect([...(lv.common ?? [])].sort((a, b) => a - b)).toEqual(common);
        expect(lv.coalitions).toEqual(failing);
        comparisons++;
      }
      expect(exactQuorum(sys).Q, `seed ${seed} (${m.label})`).toBe(bruteQ);
    }
    // every edge case was generated
    for (const l of ["random", "tau at a bin price", "q at a coalition's capacity", "already fails (τ above every price)", "already fails (q above capacity)", "never fails (fixed depth)"]) expect(labels.get(l) ?? 0, l).toBeGreaterThan(10);
    expect(comparisons).toBeGreaterThan(1500);
    expect(coalitions).toBeGreaterThan(20_000);
    console.log(`[census] ${comparisons} (market, k) levels and ${coalitions} coalitions checked against the primal`);
  });

  it("the witness of exact Q fails and has Q members", () => {
    for (const seed of SEEDS) {
      const sys = sys0(randomIntMarket(seed));
      const e = exactQuorum(sys);
      if (e.Q === null) continue;
      expect(e.witness.length).toBe(e.Q);
      if (e.Q > 0) expect(fails(sys, e.witness)).toBe(true);
    }
  });

  it("D(H) equals the brute-force minimum |H \\ S| over failing S of the same size, and the witness fails", () => {
    let compared = 0, maxD = 0;
    for (const seed of SEEDS) {
      const m = randomIntMarket(seed);
      const sys = sys0(m);
      const n = m.A.length;
      const r = mulberry32(seed * 7 + 3);
      for (let k = 1; k <= n; k++) {
        const failing = subsetsOfSize(n, k).filter((S) => primalFails(m, new Set(S)));
        // the largest-LP pick and a random k-set
        const Hs = [largestInventoryCoalition(toPlain(m), k), Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5).slice(0, k)];
        for (const H of Hs) {
          const d = substitutionDistance(sys, H);
          const brute = failing.length ? Math.min(...failing.map((S) => H.filter((i) => !S.includes(i)).length)) : null;
          expect(d.D, `seed ${seed} k=${k} H=${H}`).toBe(brute);
          if (d.D !== null) {
            expect(d.witness!.length).toBe(k);
            expect(fails(sys, d.witness!)).toBe(true);
            expect(H.filter((i) => !d.witness!.includes(i)).length).toBe(d.D);
            maxD = Math.max(maxD, d.D);
          }
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(2000);
    expect(maxD).toBeGreaterThanOrEqual(2);
    console.log(`[D(H)] ${compared} comparisons against brute force, largest D = ${maxD}`);
  });

  it("the protection sweep and the minimum protection set agree with brute force", () => {
    let checked = 0;
    for (const seed of SEEDS.slice(0, 250)) {
      const m = randomIntMarket(seed);
      const sys = sys0(m);
      const n = m.A.length;
      const qWith = (P: number[]) => {
        // brute: smallest failing coalition among the unprotected
        const free = Array.from({ length: n }, (_, i) => i).filter((i) => !P.includes(i));
        for (let k = 0; k <= free.length; k++) for (const S of subsetsOfSize(free.length, k)) if (primalFails(m, new Set(S.map((u) => free[u])))) return k;
        return null;
      };
      const sweep = protectionSweep(sys);
      for (let i = 0; i < n; i++) { expect(sweep[i].Q, `seed ${seed} protect ${i}`).toBe(qWith([i])); expect(exactQuorum(sys, new Set([i])).Q).toBe(sweep[i].Q); }
      for (let k = 0; k <= n; k++) {
        const ok = (P: number[]) => { const Q = qWith(P); return Q === null || Q > k; };
        let best: number | null = null;
        for (let size = 0; size <= n && best === null; size++) if (subsetsOfSize(n, size).some(ok)) best = size;
        const mp = minProtection(sys, k);
        if (best === null) expect(mp.status, `seed ${seed} k=${k}`).toBe("infeasible");
        else { expect(mp.status, `seed ${seed} k=${k} cuts ${mp.cuts.length} iters ${mp.iterations}`).toBe("optimal"); expect(mp.protect.length, `seed ${seed} k=${k}`).toBe(best); expect(ok(mp.protect)).toBe(true); }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(800);
  });

  it("over budget a level is unresolved, its bounds contain the exact count, and it never reports a count", () => {
    let unresolved = 0;
    for (const seed of SEEDS) {
      const m = randomIntMarket(seed);
      const sys = sys0(m);
      for (let k = 1; k <= m.A.length; k++) {
        const exact = censusLevel(sys, k, { nodesLeft: 1e9, deadline: Date.now() + 60_000 });
        const tight = censusLevel(sys, k, { nodesLeft: 2, deadline: Date.now() + 60_000 });
        if (tight.status === "unresolved") {
          unresolved++;
          expect(tight.failing).toBeNull();
          expect(tight.common).toBeNull();
          expect(tight.participation).toBeNull();
          expect(tight.lower <= exact.failing! && exact.failing! <= tight.upper).toBe(true);
        } else expect(tight.failing).toBe(exact.failing);
      }
    }
    expect(unresolved).toBeGreaterThan(50);
  });
});

/* ---------------- the floating-point engine's Q ---------------- */

function randomFloatMarket(seed: number): { plain: PlainBinMarket; market: Market; q: number; tau: number } {
  const r = mulberry32(seed);
  const n = 2 + Math.floor(r() * 14), nb = 2 + Math.floor(r() * 30);
  const prices = Array.from({ length: nb }, () => 0.5 + r() * 2).sort((a, b) => b - a);
  const fixed = prices.map(() => (r() < 0.3 ? r() * 50 : 0));
  const controllers = Array.from({ length: n }, (_, i) => {
    const bins: number[] = [], caps: number[] = [];
    for (let j = 0; j < nb; j++) if (r() < 0.4) { bins.push(j); caps.push(r() * 100); }
    return { id: `c${i}`, bins, caps };
  });
  const plain = { prices, fixed, controllers };
  const market: Market = { prices: Float64Array.from(prices), fixed: Float64Array.from(fixed), controllers: controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins), caps: Float64Array.from(c.caps) } })) };
  const total = fixed.reduce((a, b) => a + b, 0) + controllers.reduce((a, c) => a + c.caps.reduce((x, y) => x + y, 0), 0);
  return { plain, market, q: total * (0.05 + r() * 0.5), tau: prices[0] * (0.7 + r() * 0.3) };
}

it("exact Q equals the floating-point engine's Q on 300 random markets", () => {
  let finite = 0;
  for (let s = 0; s < 300; s++) {
    const { plain, market, q, tau } = randomFloatMarket(5000 + s);
    const sys = compileFailure(plain, q, tau);
    const engineQ = quorumFromCurve(dualCurve(market, tau).worstDepth, q);
    expect(exactQuorum(sys).Q, `seed ${5000 + s}`).toBe(engineQ);
    if (engineQ !== null && engineQ > 0) finite++;
  }
  expect(finite).toBeGreaterThan(100);
});

/* ---------------- the envelope is a lossy summary ---------------- */

describe("two markets with identical robust envelopes and different failure counts (brief §5)", () => {
  const mk = (a: number[], b: number[]): PlainBinMarket => ({ prices: [3, 2, 1], fixed: [0, 0, 0], controllers: [{ id: "A", bins: [0, 1, 2], caps: a }, { id: "B", bins: [0, 1, 2], caps: b }] });
  const MA = mk([1, 5, 4], [3, 3, 4]), MB = mk([1, 7, 2], [3, 1, 6]);
  const toM = (p: PlainBinMarket): Market => ({ prices: Float64Array.from(p.prices as number[]), fixed: Float64Array.from(p.fixed as number[]), controllers: p.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins as number[]), caps: Float64Array.from(c.caps as number[]) } })) });
  const eA = buildEnvelope(toM(MA)), eB = buildEnvelope(toM(MB));

  it("the envelopes match: same hull, worst proceeds for every q, worst depth for every τ", () => {
    expect(Array.from(eA.C)).toEqual(Array.from(eB.C));
    expect(Array.from(eA.hullStart)).toEqual(Array.from(eB.hullStart));
    expect(Array.from(eA.hullG)).toEqual(Array.from(eB.hullG));
    expect(Array.from(eA.hullH)).toEqual(Array.from(eB.hullH));
    for (let q = 0.25; q <= 20; q += 0.25) expect(worstProceeds(eA, q)).toEqual(worstProceeds(eB, q));
    for (let tau = 0.8; tau <= 3.2; tau += 0.05) {
      expect(Array.from(envelopeDepth(eA, tau))).toEqual(Array.from(envelopeDepth(eB, tau)));
      const dA = dualCurve(toM(MA), tau).worstDepth, dB = dualCurve(toM(MB), tau).worstDepth;
      dA.forEach((x, k) => expect(Math.abs(x - dB[k])).toBeLessThanOrEqual(1e-12 * Math.max(1, x))); // equal up to float rounding
    }
  });

  it("selling 5 at an average ≥ 2.5: Q = 1 in both, but 1 of 2 single exits fails in A and 2 of 2 in B", () => {
    const sA = compileFailure(MA, 5, 2.5), sB = compileFailure(MB, 5, 2.5);
    expect(exactQuorum(sA).Q).toBe(1);
    expect(exactQuorum(sB).Q).toBe(1);
    expect(worstProceeds(eA, 5)[1]).toBe(11);
    expect(worstProceeds(eB, 5)[1]).toBe(11);
    const cA = census(sA, { extra: 1 }), cB = census(sB, { extra: 1 });
    expect(cA.levels[0].failing).toBe(1n);
    expect(cB.levels[0].failing).toBe(2n);
    expect(fails(sA, [0])).toBe(false); // A leaves: 13 ≥ 12.5
    expect(fails(sA, [1])).toBe(true); // B leaves: 11
    expect(fails(sB, [0])).toBe(true); // 12 < 12.5
    expect(fails(sB, [1])).toBe(true); // 11
  });
});

/* ---------------- the recorded certificates ---------------- */

const examples = path.resolve("examples");
const cert = (d: string) => JSON.parse(fs.readFileSync(path.join(examples, d, "certificate.json"), "utf8"));
const toMarket = (m: PlainBinMarket): Market => ({ prices: Float64Array.from(m.prices as number[]), fixed: Float64Array.from(m.fixed as number[]), controllers: m.controllers.map((c) => ({ id: c.id, alloc: { bins: Int32Array.from(c.bins as number[]), caps: Float64Array.from(c.caps as number[]) } })) });

describe.each(["btc-sol", "kled-sol", "openai-usdc", "wnear-usdc"])("recorded certificate %s", (d) => {
  const c = cert(d);
  const sys = compileFailure(c.market, c.claim.saleSize, c.claim.tau);
  it("exact Q equals the certificate's Q and the engine's", () => {
    const e = exactQuorum(sys);
    expect(e.Q).toBe(c.claim.quorum);
    expect(quorumFromCurve(dualCurve(toMarket(c.market), c.claim.tau).worstDepth, c.claim.saleSize)).toBe(e.Q);
    // the certificate's own witness fails exactly
    expect(fails(sys, c.claim.witness.map((w: { index: number }) => w.index))).toBe(true);
    // and nothing smaller does: Q − 1 has no failing coalition
    if (e.Q! >= 1) expect(censusLevel(sys, e.Q! - 1, { nodesLeft: 1e7, deadline: Date.now() + 60_000 }).failing).toBe(0n);
  });
});

describe("recorded KLED / SOL ($2,000 within 5%)", () => {
  const c = cert("kled-sol");
  const sys = compileFailure(c.market, c.claim.saleSize, c.claim.tau);
  const cen = census(sys, { extra: 3, maxNodes: 5_000_000, maxMs: 120_000, listLimit: 100 });

  it("N_8..N_11 = 29, 1,647, 46,755, 857,601 out of C(60, k)", () => {
    expect(cen.Q).toBe(8);
    expect(cen.levels.map((l) => l.status)).toEqual(["exact", "exact", "exact", "exact"]);
    expect(cen.levels.map((l) => l.failing)).toEqual([29n, 1647n, 46755n, 857601n]);
    expect(cen.levels[0].total).toBe(2_558_620_845n);
  });

  it("five wallets are in every failing 8-coalition; the listed coalitions all fail and are the only ones", () => {
    const l8 = cen.levels[0];
    expect(l8.common!.length).toBe(5);
    expect(l8.coalitions!.length).toBe(29);
    for (const S of l8.coalitions!) { expect(fails(sys, S)).toBe(true); for (const i of l8.common!) expect(S).toContain(i); }
    expect(new Set(l8.coalitions!.map((S) => S.join(","))).size).toBe(29);
  });

  it("D = 4 for the largest-LP 8-coalition, confirmed against all 29 failing coalitions", () => {
    const H = largestInventoryCoalition(c.market, 8);
    expect(fails(sys, H)).toBe(false);
    const d = substitutionDistance(sys, H);
    expect(d.D).toBe(4);
    expect(fails(sys, d.witness!)).toBe(true);
    expect(Math.min(...cen.levels[0].coalitions!.map((S) => H.filter((i) => !S.includes(i)).length))).toBe(4);
  });

  it("protecting one provider: 55 change nothing, the others give Q = 9, 10, 11, 13 and ∞", () => {
    const sweep = protectionSweep(sys);
    const qs = sweep.map((r) => r.Q);
    expect(qs.filter((q) => q === 8).length).toBe(55);
    expect(qs.filter((q) => q !== 8).map((q) => (q === null ? Infinity : q)).sort((a, b) => a - b)).toEqual([9, 10, 11, 13, Infinity]);
    // the five that change Q are exactly the five common wallets
    expect(sweep.filter((r) => r.Q !== 8).map((r) => r.index).sort((a, b) => a - b)).toEqual([...cen.levels[0].common!].sort((a, b) => a - b));
    for (const k of [8, 9, 10]) { const mp = minProtection(sys, k); expect(mp.status).toBe("optimal"); expect(mp.protect.length).toBe(1); }
  });

  it("the anatomy service reports the same numbers, exact arithmetic agreeing with the engine", () => {
    const a = anatomyFromCertificate(c);
    expect(a.quorum).toMatchObject({ Q: 8, engineQ: 8, agrees: true });
    expect(a.census!.levels.map((l) => l.failing)).toEqual(["29", "1647", "46755", "857601"]);
    expect(a.substitution!.D).toBe(4);
    const inf = a.protection!.rows.find((r) => r.quorumAfter === null)!;
    expect(inf.aloneAfterOthersLeave!.proceeds! / c.claim.saleSize).toBeGreaterThanOrEqual(c.claim.tau);
    expect(a.wording).toMatch(/not probabilities/);
  });
});

it("recorded BTC/SOL, OPENAI/USDC, wNEAR/USDC: failing at Q", () => {
  const expectQ: Record<string, [number, bigint, bigint]> = { "btc-sol": [1, 9n, 74n], "openai-usdc": [1, 5n, 18n], "wnear-usdc": [4, 1n, 1820n] };
  for (const [d, [Q, N, C]] of Object.entries(expectQ)) {
    const c = cert(d);
    const cen = census(compileFailure(c.market, c.claim.saleSize, c.claim.tau), { extra: 0 });
    expect(cen.Q).toBe(Q);
    expect(cen.levels[0].failing).toBe(N);
    expect(cen.levels[0].total).toBe(C);
  }
});

/* ---------------- streaming certificates ---------------- */

describe("streaming certificates", () => {
  it("sparse top/bottom sums count the unchanged entries as zeros", () => {
    expect(sparseExtremeSum([5n, -3n], 4, 2, "top")).toBe(5n);
    expect(sparseExtremeSum([5n, -3n], 4, 2, "bottom")).toBe(-3n);
    expect(sparseExtremeSum([5n, -3n], 2, 2, "bottom")).toBe(2n);
    expect(sparseExtremeSum([-1n, -2n, -3n], 3, 2, "top")).toBe(-3n);
    expect(sparseExtremeSum([1n, 2n, 3n], 3, 2, "bottom")).toBe(3n);
  });

  it("never certifies a wrong verdict on 3,000 random transitions, and decides most of them", () => {
    let certified = 0, naive = 0, total = 0, survives = 0, failsN = 0;
    for (let s = 0; s < 300; s++) {
      const r = mulberry32(90_000 + s);
      const m = randomIntMarket(20_000 + s);
      const n = m.A.length;
      const plain0 = toPlain(m);
      const scale = { price: 2, cap: 2 };
      const sys = compileFailure(plain0, m.q / 100, m.tau / 100, { keepAll: true, scale });
      for (let t = 0; t < 10; t++) {
        const k = Math.floor(r() * (n + 1));
        const base = streamBase(sys, k);
        expect(baseSurvives(base)).toBe(((Q) => Q === null || Q > k)(exactQuorum(sys).Q));
        // a sparse change: a few capacities move, sometimes fixed liquidity, sometimes a wallet leaves or joins
        const A2 = m.A.map((row) => row.slice()), F2 = m.F.slice();
        const changes = 1 + Math.floor(r() * 3);
        for (let c = 0; c < changes; c++) {
          const i = Math.floor(r() * n), j = Math.floor(r() * m.P.length);
          A2[i][j] = Math.max(0, A2[i][j] + Math.floor((r() - 0.5) * 120));
        }
        if (r() < 0.2) F2[Math.floor(r() * F2.length)] += Math.floor((r() - 0.4) * 80);
        F2.forEach((x, j) => { if (x < 0) F2[j] = 0; });
        const mid: IntMarket = { ...m, A: A2, F: F2 };
        let plain1 = toPlain(mid);
        if (r() < 0.1) plain1 = { ...plain1, controllers: plain1.controllers.slice(1) }; // a wallet left entirely
        if (r() < 0.1) plain1 = { ...plain1, controllers: [...plain1.controllers, { id: "new", bins: [0], caps: [1.5] }] }; // a new wallet
        const v = certifyTransition(base, plain1, m.q / 100, m.tau / 100);
        const truthSys = compileFailure(plain1, m.q / 100, m.tau / 100);
        const Q1 = exactQuorum(truthSys).Q;
        const truth = Q1 === null || Q1 > k ? "survives" : "fails";
        if (v.status !== "recompute") { expect(v.status, `seed ${s} t ${t}`).toBe(truth); certified++; if (truth === "survives") survives++; else failsN++; }
        // naive bound: same guarantee, fewer decisions
        const db = v.nextSystem!.conditions.map((c, l) => c.b - base.b[l]);
        const ids = v.nextSystem!.ids;
        const index = new Map(base.ids.map((id, i) => [id, i]));
        const extra = ids.filter((id) => !index.has(id));
        extra.forEach((id, j) => index.set(id, base.ids.length + j));
        const dw = v.nextSystem!.conditions.map((c, l) => {
          const mm = new Map<number, bigint>();
          const seen = new Set<number>();
          c.w.forEach((x, i) => { const u = index.get(ids[i])!; seen.add(u); const old = u < base.ids.length ? base.w[l][u] : 0n; if (x !== old) mm.set(u, x - old); });
          base.w[l].forEach((x, u) => { if (!seen.has(u) && x !== 0n) mm.set(u, -x); });
          return mm;
        });
        const nv = certifyDeltaNaive(base, db, dw, base.ids.length + extra.length);
        if (nv !== "recompute") { expect(nv).toBe(truth); naive++; }
        total++;
      }
    }
    expect(total).toBe(3000);
    expect(certified).toBeGreaterThan(naive);
    expect(certified / total).toBeGreaterThan(0.5);
    expect(survives).toBeGreaterThan(0);
    expect(failsN).toBeGreaterThan(0);
    // for the record (docs/research/FAILURE-ANATOMY.md, V7 synthetic)
    console.log(`[stream-cert] ${total} transitions: signed bounds certified ${certified} (${(100 * certified / total).toFixed(1)}%), naive ${naive} (${(100 * naive / total).toFixed(1)}%), 0 wrong`);
  });

  it("a new bin price or a different sale means recompute", () => {
    const m = randomIntMarket(1234);
    const plain = toPlain(m);
    const sys = compileFailure(plain, m.q / 100, m.tau / 100, { keepAll: true, scale: { price: 2, cap: 2 } });
    const base = streamBase(sys, 1);
    const grid = { ...plain, prices: [...(plain.prices as number[]), 0.01], fixed: [...(plain.fixed as number[]), 0] };
    expect(certifyTransition(base, grid, m.q / 100, m.tau / 100).status).toBe("recompute");
    expect(certifyTransition(base, plain, m.q / 100 + 1, m.tau / 100).status).toBe("recompute");
  });
});

/* ---------------- Karp–Luby ---------------- */

describe("Karp–Luby union estimator (fallback only)", () => {
  it("each condition's blocks are exactly its failing k-sets, without overlap", () => {
    let checked = 0;
    for (let s = 0; s < 150; s++) {
      const m = randomIntMarket(40_000 + s);
      const sys = sys0(m);
      const n = m.A.length;
      for (let k = 0; k <= n; k++) for (const c of sys.conditions) {
        const cc = conditionBlocks(c.w, c.b, k);
        const fromBlocks: string[] = [];
        for (const bl of cc.blocks) for (const T of subsetsOfSize(n - bl.t, bl.r)) fromBlocks.push([...bl.prefix, ...T.map((u) => bl.order[bl.t + u])].sort((a, b) => a - b).join(","));
        const brute = subsetsOfSize(n, k).filter((S) => S.reduce((a, i) => a + c.w[i], 0n) > c.b).map((S) => S.join(","));
        expect(fromBlocks.length).toBe(Number(cc.count));
        expect(new Set(fromBlocks).size).toBe(fromBlocks.length);
        expect(fromBlocks.sort()).toEqual(brute.sort());
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("its expectation is the exact union count (Σ_ℓ Σ_{S∈A_ℓ} 1/d(S) = N_k)", () => {
    let checked = 0;
    for (let s = 0; s < 150; s++) {
      const m = randomIntMarket(60_000 + s);
      const sys = sys0(m);
      const n = m.A.length;
      for (let k = 1; k <= n; k++) {
        const { counts } = conditionCounts(sys, k);
        const d = (S: number[]) => counts.filter((e) => S.reduce((a, i) => a + sys.conditions[e.l].w[i], 0n) > sys.conditions[e.l].b).length;
        let expectation = 0;
        for (const e of counts) for (const bl of e.cc.blocks) for (const T of subsetsOfSize(n - bl.t, bl.r)) expectation += 1 / d([...bl.prefix, ...T.map((u) => bl.order[bl.t + u])]);
        const exact = censusLevel(sys, k, { nodesLeft: 1e9, deadline: Date.now() + 60_000 }).failing!;
        expect(expectation).toBeCloseTo(Number(exact), 9);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("seeded estimates are unbiased: the mean of 40 runs is within 4 standard errors of the exact count", () => {
    const c = cert("kled-sol");
    const sys = compileFailure(c.market, c.claim.saleSize, c.claim.tau);
    for (const [k, exact] of [[8, 29], [9, 1647]] as const) {
      const runs = Array.from({ length: 40 }, (_, i) => karpLuby(sys, k, { samples: 2000, seed: 100 + i }));
      const vals = runs.map((r) => (r.status === "estimate" ? r.estimate : NaN));
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length - 1));
      expect(Math.abs(mean - exact)).toBeLessThan(4 * sd / Math.sqrt(vals.length) + 1e-9);
      const r0 = runs[0];
      if (r0.status !== "estimate") throw new Error("unavailable");
      expect(r0.maxCount <= BigInt(exact) && BigInt(exact) <= r0.sumCounts).toBe(true);
    }
  });

  it("the anatomy labels an over-budget level as unresolved, with proven bounds and a separate estimate", () => {
    const a = anatomyFromCertificate(cert("kled-sol"), { maxNodes: 300 });
    const l9 = a.census!.levels.find((l) => l.k === 9)!;
    expect(l9.status).toBe("unresolved");
    expect(l9.failing).toBeNull();
    expect(BigInt(l9.lower) <= 1647n && 1647n <= BigInt(l9.upper)).toBe(true);
    expect(l9.estimate && "value" in l9.estimate && l9.estimate.method).toMatch(/Karp/);
  });
});

/* ---------------- helpers used above stay honest ---------------- */

it("binomials are exact", () => {
  expect(binom(60, 8)).toBe(2_558_620_845n);
  expect(binom(5, 0)).toBe(1n);
  expect(binom(5, 6)).toBe(0n);
  expect(binom(100, 50)).toBe(100891344545564193334812497256n);
});

export type { FailureSystem };
