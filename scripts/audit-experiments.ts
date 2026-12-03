/**
 * Audit experiments on a live CoinGecko-discovered cohort.
 *
 *  X1  Incremental value vs simple baselines: exact Q vs (a) largest-by-value removal,
 *      (b) greedy marginal removal, (c) top-LP share / HHI screens.
 *  X2  Greedy optimality gap: how often does greedy marginal removal miss the exact worst case?
 *  X3  Fee-model ablation: SDK quote error when per-bin variable fees are replaced by a flat fee.
 *  X4  Attribution sensitivity: address-level vs linked/withdrawable partitions.
 *  X5  Data-condition census: locks, Token-2022, limit orders, program-owned controllers, price gaps.
 *  X6  Short-horizon stability: re-snapshot a subset and compare Q.
 *
 *   npx tsx scripts/audit-experiments.ts [cohortSize=40] [stabilityCount=12]
 */
import "dotenv/config";
import fs from "node:fs";
import { createConnection } from "../src/data/rpc.js";
import { loadPoolSnapshot, type PoolSnapshot } from "../src/data/meteora.js";
import { CoinGecko, type PoolSummary } from "../src/data/coingecko.js";
import { buildMarket, type BuiltMarket } from "../src/model/build.js";
import {
  dualCurve, largestByValueCurve, quorumFromCurve, totalCapacity, depth, proceeds, hhi, type Market,
} from "../src/engine/quorum.js";
import { baselineChecks } from "../src/validate/sdk.js";

const COHORT = Number(process.argv[2] ?? 40);
const STABILITY = Number(process.argv[3] ?? 12);
const EPS = [0.02, 0.05, 0.1];
const REL_SIZES = [0.1, 0.25, 0.5, 0.75];
const KMAX = 40;

/** Greedy marginal removal: each step removes the controller whose exit lowers depth most. */
function greedyCurve(m: Market, tau: number, kMax: number): number[] {
  const cap = totalCapacity(m);
  const removed = new Set<number>();
  const out = [depth(cap, m.prices, tau)];
  const tmp = new Float64Array(cap.length);
  for (let k = 1; k <= Math.min(kMax, m.controllers.length); k++) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < m.controllers.length; i++) {
      if (removed.has(i)) continue;
      const a = m.controllers[i].alloc;
      if (!a.bins.length) continue;
      tmp.set(cap);
      for (let t = 0; t < a.bins.length; t++) tmp[a.bins[t]] = Math.max(0, tmp[a.bins[t]] - a.caps[t]);
      const d = depth(tmp, m.prices, tau);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) break;
    removed.add(best);
    const a = m.controllers[best].alloc;
    for (let t = 0; t < a.bins.length; t++) cap[a.bins[t]] = Math.max(0, cap[a.bins[t]] - a.caps[t]);
    out.push(bestD);
  }
  return out;
}

function q(curve: ArrayLike<number>, size: number): number | null {
  return quorumFromCurve(Float64Array.from(curve as number[]), size);
}

function topShare(b: BuiltMarket) {
  const vals = b.controllers.map((c) => c.quoteValue).sort((x, y) => y - x);
  const tot = vals.reduce((s, v) => s + v, 0);
  return tot > 0 ? vals[0] / tot : 0;
}

function spearman(x: number[], y: number[]) {
  const rank = (a: number[]) => {
    const idx = a.map((v, i) => [v, i] as const).sort((p, r) => p[0] - r[0]);
    const r = new Array(a.length);
    for (let i = 0; i < idx.length;) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      for (let t = i; t <= j; t++) r[idx[t][1]] = (i + j) / 2;
      i = j + 1;
    }
    return r as number[];
  };
  const rx = rank(x), ry = rank(y);
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length, my = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < rx.length; i++) { num += (rx[i] - mx) * (ry[i] - my); dx += (rx[i] - mx) ** 2; dy += (ry[i] - my) ** 2; }
  return num / Math.sqrt(dx * dy);
}

function analyzePool(snap: PoolSnapshot, meta: PoolSummary | undefined) {
  const side = meta && meta.baseToken === snap.tokenY.mint ? "sellY" : "sellX";
  const nowSec = Date.now() / 1000;
  const prim = buildMarket(snap, { side, partition: "address", unknown: "fixed", nowSec });
  const low = buildMarket(snap, { side, partition: "linked", unknown: "withdrawable", nowSec });
  const ref = prim.spotPrice;
  const cases: any[] = [];
  const t0 = performance.now();
  let dualMs = 0, greedyMs = 0;
  for (const eps of EPS) {
    const tau = ref * (1 - eps);
    let t = performance.now();
    const exact = dualCurve(prim.market, tau).worstDepth;
    dualMs += performance.now() - t;
    const lowCurve = dualCurve(low.market, tau).worstDepth;
    const naive = largestByValueCurve(prim.market, tau, KMAX);
    t = performance.now();
    const greedy = greedyCurve(prim.market, tau, KMAX);
    greedyMs += performance.now() - t;
    const base = exact[0];
    if (!(base > 0)) continue;
    // per-k gaps (k = 1..5)
    const kGaps = [1, 2, 3, 5].filter((k) => k < exact.length && k < naive.length && k < greedy.length).map((k) => ({
      k, exact: exact[k], naiveRel: exact[k] > 0 ? naive[k] / exact[k] - 1 : null, greedyRel: exact[k] > 0 ? greedy[k] / exact[k] - 1 : null,
    }));
    for (const rel of REL_SIZES) {
      const size = base * rel;
      const qe = q(exact, size);
      const qn = q(naive, size);
      const qg = q(greedy, size);
      const ql = q(lowCurve, size);
      cases.push({ eps, rel, qExact: qe, qNaive: naive.length > KMAX && qn === null ? ">KMAX" : qn, qGreedy: qg, qLow: ql, truncated: prim.market.controllers.length > KMAX });
    }
    cases.push({ eps, kGaps, kind: "gaps" });
  }
  // X3 fee ablation: flat active-bin fee vs exact per-bin fee, against SDK
  const sdk = baselineChecks(snap, prim);
  const gross = Float64Array.from(prim.bins.map((b) => b.grossPrice));
  const cap = totalCapacity(prim.market);
  const flat = gross.map((g) => g * (1 - prim.activeFee));
  const ablation = sdk.filter((c) => c.sdkOut && c.engineOut).map((c) => {
    const pf = proceeds(cap, flat, c.amountIn);
    return { amountIn: c.amountIn, exactErr: c.relError, flatFeeErr: pf === null ? null : Math.abs(pf - c.sdkOut!) / c.sdkOut! };
  });
  return {
    side,
    controllers: prim.market.controllers.length,
    bins: prim.bins.length,
    topShare: topShare(prim),
    hhi: hhi(prim.market),
    programOwnedShare: prim.controllers.filter((c) => c.programOwned).reduce((s, c) => s + c.quoteValue, 0) / Math.max(1e-18, prim.controllers.reduce((s, c) => s + c.quoteValue, 0)),
    lockedPositions: prim.coverage.lockedPositions,
    lockedShare: prim.coverage.quoteTotal > 0 ? prim.coverage.locked / prim.coverage.quoteTotal : 0,
    limitOrders: snap.limitOrders.length,
    limitOrderShare: prim.coverage.quoteTotal > 0 ? prim.coverage.attributedLimitOrders / prim.coverage.quoteTotal : 0,
    token2022: prim.coverage.token2022, transferFee: prim.coverage.transferFee,
    attributed: prim.coverage.attributedFraction,
    reconMismatch: prim.coverage.shareReconciliation.mismatchedBins,
    activeFee: prim.activeFee,
    linkedControllers: low.market.controllers.length,
    cases,
    ablation,
    timing: { totalMs: performance.now() - t0, dualMs, greedyMs },
  };
}

async function main() {
  const { conn, stats } = createConnection(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com");
  const cg = new CoinGecko();
  console.log("CoinGecko tier:", await cg.getTier());
  const cohort = await cg.discoverCohort({ minReserve: 10_000, maxReserve: 2_000_000, limit: COHORT, maxPages: 10 });
  console.log(`cohort: ${cohort.length} pools`);
  const meta = new Map(cohort.map((p) => [p.address, p]));
  const results: any[] = [];
  const firstQ = new Map<string, any>();
  for (const [i, p] of cohort.entries()) {
    const t = Date.now();
    try {
      const snap = await loadPoolSnapshot(conn, p.address);
      const r = analyzePool(snap, p);
      results.push({ pool: p.address, name: p.name, reserveUsd: p.reserveUsd, volume24hUsd: p.volume24hUsd, snapshotMs: Date.now() - t, slot: snap.slots.binArrays, ...r });
      firstQ.set(p.address, r.cases.filter((c: any) => c.kind !== "gaps"));
      console.log(`[${i + 1}/${cohort.length}] ${p.name} n=${r.controllers} top=${(r.topShare * 100).toFixed(1)}% ${Date.now() - t}ms`);
    } catch (e) {
      results.push({ pool: p.address, name: p.name, error: (e as Error).message.slice(0, 200) });
      console.log(`[${i + 1}/${cohort.length}] ${p.name} ERROR ${(e as Error).message.slice(0, 120)}`);
    }
  }

  // X6 stability: re-snapshot a subset, compare quorums at identical (eps, rel) using the *first* baseline depth as size
  const stability: any[] = [];
  const ok = results.filter((r) => !r.error).slice(0, STABILITY);
  for (const r of ok) {
    try {
      const snap = await loadPoolSnapshot(conn, r.pool);
      const side = r.side;
      const b = buildMarket(snap, { side, partition: "address", unknown: "fixed" });
      const ref = b.spotPrice;
      const rows = [];
      for (const eps of EPS) {
        const exact = dualCurve(b.market, ref * (1 - eps)).worstDepth;
        for (const rel of REL_SIZES) {
          const c0 = r.cases.find((c: any) => c.kind !== "gaps" && c.eps === eps && c.rel === rel);
          if (!c0) continue;
          rows.push({ eps, rel, q0: c0.qExact, q1: q(exact, exact[0] * rel) });
        }
      }
      stability.push({ pool: r.pool, name: r.name, slotDelta: snap.slots.binArrays - r.slot, rows });
    } catch (e) {
      stability.push({ pool: r.pool, error: (e as Error).message.slice(0, 120) });
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.mkdirSync("reports", { recursive: true });
  const file = `reports/audit-${stamp}.json`;
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), cohort: cohort.length, eps: EPS, relSizes: REL_SIZES, kmax: KMAX, rpc: stats, coingeckoCalls: cg.calls, results, stability }, null, 2));
  console.log("wrote", file);
  summarize(results, stability);
}

function summarize(results: any[], stability: any[]) {
  const ok = results.filter((r) => !r.error);
  const cases = ok.flatMap((r) => r.cases.filter((c: any) => c.kind !== "gaps").map((c: any) => ({ ...c, pool: r.pool, topShare: r.topShare, hhi: r.hhi })));
  const num = (x: any) => (typeof x === "number" ? x : x === null ? Infinity : NaN);
  const finite = cases.filter((c) => c.qExact !== null && c.qExact > 0);
  const naiveOver = finite.filter((c) => c.qNaive === ">KMAX" || num(c.qNaive) > num(c.qExact));
  const greedyOver = finite.filter((c) => num(c.qGreedy) > num(c.qExact));
  const lowDiff = finite.filter((c) => num(c.qLow) < num(c.qExact));
  console.log("\n=== SUMMARY ===");
  console.log(`pools ok ${ok.length}/${results.length}; cases ${cases.length}; finite positive Q cases ${finite.length}`);
  console.log(`X1 naive (largest-by-value) quorum > exact: ${naiveOver.length}/${finite.length} (${(100 * naiveOver.length / Math.max(1, finite.length)).toFixed(1)}%)`);
  console.log(`X2 greedy quorum > exact: ${greedyOver.length}/${finite.length}`);
  const gaps = ok.flatMap((r) => r.cases.filter((c: any) => c.kind === "gaps").flatMap((c: any) => c.kGaps.map((g: any) => ({ ...g, eps: c.eps, pool: r.pool }))));
  for (const k of [1, 2, 3, 5]) {
    const g = gaps.filter((x: any) => x.k === k && x.naiveRel !== null);
    const nPos = g.filter((x: any) => x.naiveRel > 1e-6).length;
    const gPos = g.filter((x: any) => x.greedyRel > 1e-6).length;
    const maxN = Math.max(0, ...g.map((x: any) => x.naiveRel));
    const maxG = Math.max(0, ...g.map((x: any) => x.greedyRel ?? 0));
    console.log(`  k=${k}: naive overstates depth in ${nPos}/${g.length} (max +${(100 * maxN).toFixed(1)}%), greedy in ${gPos}/${g.length} (max +${(100 * maxG).toFixed(2)}%)`);
  }
  console.log(`X4 linked/withdrawable lowers Q: ${lowDiff.length}/${finite.length}`);
  // X1c screens: does top share > 50% flag every Q=1 case?
  const q1 = cases.filter((c) => c.qExact === 1);
  const q1unflagged = q1.filter((c) => c.topShare < 0.5);
  console.log(`X1c Q=1 cases ${q1.length}; with top share < 50%: ${q1unflagged.length}`);
  for (const eps of EPS) for (const rel of [0.25, 0.5]) {
    const sel = cases.filter((c) => c.eps === eps && c.rel === rel && c.qExact !== null);
    if (sel.length < 5) continue;
    const qv = sel.map((c) => c.qExact as number);
    console.log(`  eps=${eps} rel=${rel}: n=${sel.length} spearman(Q, 1-topShare)=${spearman(qv, sel.map((c) => 1 - c.topShare)).toFixed(3)} spearman(Q, -HHI)=${spearman(qv, sel.map((c) => -c.hhi)).toFixed(3)}`);
  }
  const abl = ok.flatMap((r) => r.ablation);
  const ex = abl.map((a: any) => a.exactErr).filter((x: any) => x !== null);
  const fl = abl.map((a: any) => a.flatFeeErr).filter((x: any) => x !== null);
  const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? NaN; };
  console.log(`X3 fee ablation: exact per-bin fee max err ${Math.max(...ex).toExponential(2)} median ${med(ex).toExponential(2)}; flat fee max err ${Math.max(...fl).toExponential(2)} median ${med(fl).toExponential(2)} over ${ex.length} quotes`);
  console.log(`X5 census: locked positions in ${ok.filter((r) => r.lockedPositions > 0).length} pools; token2022 ${ok.filter((r) => r.token2022).length}; transfer fee ${ok.filter((r) => r.transferFee).length}; limit orders in ${ok.filter((r) => r.limitOrders > 0).length}; program-owned share >10% in ${ok.filter((r) => r.programOwnedShare > 0.1).length}; recon mismatches ${ok.filter((r) => r.reconMismatch > 0).length}; min attributed ${Math.min(...ok.map((r) => r.attributed)).toFixed(6)}`);
  const st = stability.filter((s) => !s.error);
  const rows = st.flatMap((s) => s.rows);
  const changed = rows.filter((r: any) => r.q0 !== r.q1);
  console.log(`X6 stability: ${st.length} pools re-read (median slot delta ${med(st.map((s) => s.slotDelta))}); Q changed in ${changed.length}/${rows.length} cells; |dQ|>1 in ${changed.filter((r: any) => Math.abs(num(r.q0) - num(r.q1)) > 1).length}`);
  const t = ok.map((r) => r.timing);
  console.log(`timing: dual total per pool median ${med(t.map((x: any) => x.dualMs)).toFixed(1)}ms, greedy median ${med(t.map((x: any) => x.greedyMs)).toFixed(1)}ms, snapshot median ${med(ok.map((r) => r.snapshotMs))}ms`);
}

main();
