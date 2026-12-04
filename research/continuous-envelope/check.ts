/**
 * Checks for the continuous envelope (docs/research/CONTINUOUS-ENVELOPE.md):
 *  1. the review's counterexample (L = 1 on [0.25, 1], sale 0.5: V = 1/3, endpoints-only 0.375);
 *  2. the region algorithm against brute force (every coalition × exact swap maths) on random markets;
 *  3. how far endpoints-only is off on the same markets;
 *  4. the conservative bin discretisation fed to the product's engine (src/engine/envelope.ts) brackets V_k;
 *  5. scaling on larger synthetic markets.
 * Run: npx tsx research/continuous-envelope/check.ts   (writes results.json next to this file)
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bruteDepth, bruteProceeds, coalitionAt, continuousEnvelope, discretise, endpointsOnlyProceeds,
  proceedsBySwap, type ClmmMarket, type Pos,
} from "./clmm.js";
import { buildEnvelope, envelopeDepth, worstProceeds } from "../../src/engine/envelope.js";
import { sparse, type Market } from "../../src/engine/quorum.js";

function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMarket(r: () => number, nMax = 6): ClmmMarket {
  const n = 1 + Math.floor(r() * nMax);
  const nLevels = 4 + Math.floor(r() * 9);
  const levels = Array.from({ length: nLevels }, () => 0.15 + r() * 1.05).sort((a, b) => a - b);
  const pick = () => levels[Math.floor(r() * levels.length)];
  const positions: Pos[] = [];
  const add = (owner: number) => {
    let a = pick(), b = pick();
    while (a === b) b = pick();
    if (a > b) [a, b] = [b, a];
    positions.push({ owner, L: Math.exp(r() * 4 - 2), lo: a, hi: b });
  };
  for (let i = 0; i < n; i++) { const np = 1 + Math.floor(r() * 3); for (let t = 0; t < np; t++) add(i); }
  if (r() < 0.4) add(-1);
  return { P0: 1, n, positions };
}

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));

const results: Record<string, unknown> = {};

// 1. counterexample
{
  const m: ClmmMarket = { P0: 1, n: 1, positions: [{ owner: 0, L: 1, lo: 0.25, hi: 1 }] };
  const env = continuousEnvelope(m, 0.5, 0.5);
  const swap = proceedsBySwap(m, new Set(), 0.5)!;
  const ends = endpointsOnlyProceeds(m, 0.5);
  results.counterexample = {
    exactBySwap: swap, envelopeV0: env.proceeds[0], minimiserZ: env.argS[0] ** 2,
    endpointsOnlyV0: ends[0], overstatement: ends[0] / swap - 1,
  };
  console.log("counterexample", results.counterexample);
}

// 2–4. random markets
{
  const r = rng(20261204);
  const N = 1000;
  let compsV = 0, okV = 0, compsR = 0, okR = 0, nullAgree = 0, maxErrV = 0, maxErrR = 0, depthPositive = 0;
  let witnessOk = 0, witnessChecked = 0;
  let endsOver = 0, endsComps = 0, endsMax = 0, endsMaxAt = -1;
  let bracketOk = 0, bracketComps = 0, gapMax = 0, depthBracketOk = 0, depthBracketComps = 0;
  let regionsTotal = 0, crossTotal = 0;
  for (let t = 0; t < N; t++) {
    const m = randomMarket(r);
    const env0 = continuousEnvelope(m, 0, 0.5);
    const C0 = env0.depth.length ? (() => { let c = 0; for (const p of m.positions) { const sa = Math.sqrt(p.lo), sb = Math.sqrt(Math.min(p.hi, m.P0)); if (sb > sa) c += p.L * (1 / sa - 1 / sb); } return c; })() : 0;
    if (!(C0 > 0)) continue;
    const q = C0 * (0.02 + r() * 0.7);
    const tau = 0.3 + r() * 0.7;
    const env = continuousEnvelope(m, q, tau);
    regionsTotal += env.regions; crossTotal += env.crossings;
    const ends = endpointsOnlyProceeds(m, q);
    for (let k = 0; k <= m.n; k++) {
      const bv = bruteProceeds(m, q, k);
      compsV++;
      if (bv === null || env.proceeds[k] === null) {
        if (bv === null && env.proceeds[k] === null) { okV++; nullAgree++; }
      } else {
        const e = rel(env.proceeds[k]!, bv);
        maxErrV = Math.max(maxErrV, e);
        if (e < 1e-9) okV++;
        // witness: the top-k coalition at the minimiser attains V_k
        witnessChecked++;
        const w = proceedsBySwap(m, new Set(coalitionAt(m, env.argS[k], k)), q);
        if (w !== null && rel(w, bv) < 1e-9) witnessOk++;
        endsComps++;
        const over = ends[k] / bv - 1;
        if (over > 1e-9) endsOver++;
        if (over > endsMax) { endsMax = over; endsMaxAt = t; }
      }
      const bd = bruteDepth(m, tau, k);
      compsR++;
      const eR = Math.abs(env.depth[k] - bd) / Math.max(1e-9, C0);
      maxErrR = Math.max(maxErrR, eR);
      if (eR < 1e-9) okR++;
      if (bd > 1e-9 * C0) depthPositive++;
    }
    // 4. bracket with the product engine on a discretisation (M = 16 sub-bins per interval)
    const toMarket = (side: "low" | "high"): Market => {
      const d = discretise(m, 16, side);
      return {
        prices: Float64Array.from(d.prices),
        fixed: Float64Array.from(d.caps[m.n]),
        controllers: Array.from({ length: m.n }, (_, i) => ({ id: String(i), alloc: sparse(d.caps[i].map((c, j) => [j, c] as [number, number])) })),
      };
    };
    const lowEnv = buildEnvelope(toMarket("low")), highEnv = buildEnvelope(toMarket("high"));
    const lowV = worstProceeds(lowEnv, q);
    const highV = worstProceeds(highEnv, q);
    const lowR = envelopeDepth(lowEnv, tau), highR = envelopeDepth(highEnv, tau);
    for (let k = 0; k <= m.n; k++) {
      depthBracketComps++;
      const tol = 1e-9 * C0;
      if (lowR[k] <= env.depth[k] + tol && env.depth[k] <= highR[k] + tol) depthBracketOk++;
    }
    for (let k = 0; k <= m.n; k++) {
      const v = env.proceeds[k];
      if (v === null || lowV[k] === null || highV[k] === null) continue;
      bracketComps++;
      if (lowV[k]! <= v * (1 + 1e-9) && v <= highV[k]! * (1 + 1e-9)) bracketOk++;
      gapMax = Math.max(gapMax, (highV[k]! - lowV[k]!) / v);
    }
  }
  results.random = {
    markets: N, seed: 20261204,
    proceeds: { comparisons: compsV, match: okV, bothInfeasible: nullAgree, maxRelErr: maxErrV },
    depth: { comparisons: compsR, match: okR, positive: depthPositive, maxErrRelToCapacity: maxErrR },
    witnesses: { checked: witnessChecked, attainV: witnessOk },
    endpointsOnly: { comparisons: endsComps, overstated: endsOver, maxOverstatement: endsMax, worstMarketIndex: endsMaxAt },
    discretisationBracket: { subBinsPerInterval: 16, comparisons: bracketComps, lowLEexactLEhigh: bracketOk, maxRelGap: gapMax, depthComparisons: depthBracketComps, depthLowLEexactLEhigh: depthBracketOk },
    regionsTotal, crossingsTotal: crossTotal,
  };
  console.log("random", JSON.stringify(results.random, null, 2));
}

// 5. scaling
{
  const r = rng(7);
  const rows: unknown[] = [];
  for (const [n, perCtrl, levelsN] of [[20, 3, 60], [50, 3, 150], [100, 3, 300], [200, 2, 400]] as const) {
    const levels = Array.from({ length: levelsN }, () => 0.3 + r() * 0.9).sort((a, b) => a - b);
    const positions: Pos[] = [];
    for (let i = 0; i < n; i++) for (let t = 0; t < perCtrl; t++) {
      let a = levels[Math.floor(r() * levelsN)], b = levels[Math.floor(r() * levelsN)];
      if (a === b) continue;
      if (a > b) [a, b] = [b, a];
      positions.push({ owner: i, L: Math.exp(r() * 6 - 3), lo: a, hi: b });
    }
    const m: ClmmMarket = { P0: 1, n, positions };
    const t0 = performance.now();
    const env = continuousEnvelope(m, 1, 0.95);
    const ms = performance.now() - t0;
    rows.push({ controllers: n, positions: positions.length, regions: env.regions, crossings: env.crossings, ms: Math.round(ms) });
  }
  results.scaling = rows;
  console.log("scaling", rows);
}

const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, "results.json"), JSON.stringify(results, null, 2) + "\n");
