/**
 * High-level analysis: snapshot -> markets under several attribution
 * scenarios -> Exit Quorum curves, bounds, coalitions and protocol checks.
 */
import type { PoolSnapshot } from "./data/meteora.js";
import { buildMarket, type BuiltMarket, type Side } from "./model/build.js";
import { dualCurve, dualDepth, type DualResult, quorumFromCurve, largestByValueCurve, greedyCurve, totalCapacity, capacityWithout, depth, executionCurve, hhi } from "./engine/quorum.js";
import { minWithdrawnCapital } from "./engine/capital.js";
import { buildEnvelope, worstProceeds } from "./engine/envelope.js";
import { lockSchedule } from "./locks.js";
import { buildQuorumMap } from "./quorum-map.js";
import { baselineChecksSteps, counterfactualChecksSteps, decisiveChecksSteps, drain, drive, quotePasses, type DecisiveCheck, type QuoteCheck, type Steps } from "./validate/sdk.js";

export interface AnalyzeParams {
  side: Side;
  /** max all-in average discount vs reference, e.g. 0.05 */
  eps: number;
  /** sale size in sold-asset UI units */
  size?: number;
  /** reference price (quote per sold unit); defaults to the pool's active-bin price */
  refPrice?: number;
  /** run SDK protocol checks (slower) */
  verify?: boolean;
  /** return the coalitions SDK verification would check (`verifyPlan`), without running it; the
   *  server computes the analysis on its worker thread and verifies on the main thread (verifyAnalysis) */
  planVerify?: boolean;
  /** max k returned in curves */
  maxK?: number;
  /**
   * What ε measures. "all-in" (default): average proceeds vs the reference price, so pool
   * and transfer fees count toward the discount. "impact": vs the reference price net of the
   * active bin's fees, so ε measures price impact only.
   */
  epsBasis?: "all-in" | "impact";
  /** unix seconds for the fee reference update; defaults to now (pass it to make a result reproducible) */
  nowSec?: number;
  /** other reference prices to compare against (e.g. CoinGecko market price), same units as refPrice */
  altRefs?: Array<{ label: string; price: number }>;
}

const SCENARIOS = [
  { key: "address/fixed", partition: "address", unknown: "fixed", label: "Address-level owners, unattributed liquidity stays" },
  { key: "address/withdrawable", partition: "address", unknown: "withdrawable", label: "Address-level owners, unattributed liquidity can leave" },
  { key: "linked/fixed", partition: "linked", unknown: "fixed", label: "Owners merged via operator / fee-owner links" },
  { key: "linked/withdrawable", partition: "linked", unknown: "withdrawable", label: "Linked owners, unattributed liquidity can leave" },
] as const;

function curveSummary(built: BuiltMarket, tau: number, size: number | undefined, maxK: number, known?: DualResult) {
  const dual = known ?? dualCurve(built.market, tau);
  return { dual, ...depthSummary(dual.worstDepth, built.market.controllers.length, size, maxK) };
}

function depthSummary(R: Float64Array, n: number, size: number | undefined, maxK: number) {
  const kMax = Math.min(n, maxK);
  return {
    worstDepth: Array.from(R.slice(0, kMax + 1)),
    floorDepth: R[n],
    quorum: size === undefined ? undefined : quorumFromCurve(R, size),
  };
}

/** Whether a flat-rate transfer fee on a sale of `size` (sold units) would exceed a token's per-transfer cap. */
export function transferFeeCapBinds(snap: PoolSnapshot, built: BuiltMarket, size: number): boolean {
  const sellX = built.side === "sellX";
  const sold = sellX ? snap.tokenX : snap.tokenY, quote = sellX ? snap.tokenY : snap.tokenX;
  const binds = (t: typeof sold, uiAmount: number) =>
    t.hasTransferFee && t.maxTransferFee > 0n && (t.transferFeeBps / 10_000) * uiAmount * 10 ** t.decimals > Number(t.maxTransferFee);
  return binds(sold, size) || binds(quote, size * built.spotPrice);
}

/** τ = reference × (1 − ε), with the active-bin fee factor when ε measures price impact only (same rule as analyzeSnapshot). */
export function thresholdFor(built: BuiltMarket, p: { eps: number; refPrice?: number; epsBasis?: "all-in" | "impact" }): number {
  const ref = p.refPrice ?? built.spotPrice;
  const feeFactor = built.bins.length && built.bins[0].grossPrice > 0 ? built.bins[0].netPrice / built.bins[0].grossPrice : 1 - built.activeFee;
  return ref * ((p.epsBasis ?? "all-in") === "impact" ? feeFactor : 1) * (1 - p.eps);
}

/** Sale sizes around the decision: the requested size, and just inside / outside this state's depth. */
function sizesAround(depthK: number, size: number): number[] {
  return [size, depthK * 0.999, depthK * 1.001, depthK * 0.5, depthK * 0.05].filter((x) => x > 0);
}

export function analyzeSnapshot(snap: PoolSnapshot, p: AnalyzeParams) {
  const maxK = p.maxK ?? 25;
  const nowSec = p.nowSec ?? Date.now() / 1000;
  const builds = Object.fromEntries(
    SCENARIOS.map((s) => [s.key, buildMarket(snap, { side: p.side, partition: s.partition, unknown: s.unknown, nowSec })]),
  ) as Record<(typeof SCENARIOS)[number]["key"], BuiltMarket>;
  const primary = builds["address/fixed"];
  const ref = p.refPrice ?? primary.spotPrice;
  // fee factor at the active bin (pool fee × transfer fees), for the price-impact-only basis
  const feeFactor = primary.bins.length && primary.bins[0].grossPrice > 0 ? primary.bins[0].netPrice / primary.bins[0].grossPrice : 1 - primary.activeFee;
  const epsBasis = p.epsBasis ?? "all-in";
  const tauFor = (e: number) => ref * (epsBasis === "impact" ? feeFactor : 1) * (1 - e);
  const tau = tauFor(p.eps);
  // One dual curve per distinct τ on the primary market: the scenario row, the headline, the "used"
  // reference row and the ε grid's matching row all ask for τ itself (same float, same result).
  const dualMemo = new Map<number, DualResult>();
  const dualAt = (t: number) => {
    let d = dualMemo.get(t);
    if (!d) { d = dualCurve(primary.market, t); dualMemo.set(t, d); }
    return d;
  };
  // Every other threshold only needs R_k (and Q from it): the faster coalition-free solver, which
  // agrees with dualCurve to float rounding (engine/quorum.ts dualDepth). τ itself stays exact.
  const depthMemo = new Map<number, Float64Array>();
  const depthAt = (t: number) => {
    if (t === tau) return dualAt(tau).worstDepth;
    let d = depthMemo.get(t);
    if (!d) { d = dualDepth(primary.market, t); depthMemo.set(t, d); }
    return d;
  };

  const scen = SCENARIOS.map((s) => {
    const b = builds[s.key];
    const c = b === primary ? curveSummary(b, tau, p.size, maxK, dualAt(tau)) : depthSummary(dualDepth(b.market, tau), b.market.controllers.length, p.size, maxK);
    return { key: s.key, label: s.label, controllers: b.market.controllers.length, worstDepth: c.worstDepth, floorDepth: c.floorDepth, quorum: c.quorum };
  });
  const prim = curveSummary(primary, tau, p.size, maxK, dualAt(tau));
  const naive = Array.from(largestByValueCurve(primary.market, tau, maxK));
  const cap = totalCapacity(primary.market);
  const baselineDepth = depth(cap, primary.market.prices, tau);

  const quorums = scen.map((s) => s.quorum).filter((q) => q !== undefined) as Array<number | null>;
  const asNum = (q: number | null) => (q === null ? Infinity : q);
  // Range of Exit Quorum across the four attribution scenarios (kept as `bounds` for API compatibility).
  const bounds = p.size === undefined ? null : {
    low: Math.min(...quorums.map(asNum)),
    high: Math.max(...quorums.map(asNum)),
  };
  const scenarioSpread = bounds && { ...bounds, allAgree: bounds.low === bounds.high };

  // How robust is Q? Q = min{k : R_k < q} holds for sale sizes in (R_Q, R_{Q-1}].
  const R = prim.dual.worstDepth;
  const Q = prim.quorum;
  let robustness: null | { holdsFrom: number | null; holdsTo: number | null; margin: number | null; qEpsDown: number | null; qEpsUp: number | null; epsDown: number; epsUp: number } = null;
  if (p.size !== undefined) {
    const q = p.size;
    const n = R.length - 1;
    // Q = 0: sale infeasible even with everyone present, holds for sizes > R_0.
    // Q = ∞ (null): every coalition leaves ≥ q, holds for sizes ≤ R_n.
    // Q = k ≥ 1: holds for sizes in (R_k, R_{k-1}].
    const holdsFrom = Q === 0 ? R[0] : Q === null || Q === undefined ? null : R[Q];
    const holdsTo = Q === 0 ? null : Q === null || Q === undefined ? R[n] : R[Q - 1];
    const gaps = [holdsTo === null ? Infinity : holdsTo - q, holdsFrom === null ? Infinity : q - holdsFrom];
    const margin = Math.min(...gaps) / q;
    const epsDown = Math.max(0.001, p.eps - 0.01), epsUp = p.eps + 0.01;
    robustness = {
      holdsFrom, holdsTo, margin: Number.isFinite(margin) ? margin : null, epsDown, epsUp,
      qEpsDown: quorumFromCurve(depthAt(tauFor(epsDown)), q),
      qEpsUp: quorumFromCurve(depthAt(tauFor(epsUp)), q),
    };
  }

  // Worst-case execution of the sale itself after the worst k exits: the least proceeds any
  // k-coalition leaves the sale (Robust Execution Envelope, src/engine/envelope.ts; tested equal to the
  // dual curve and to enumeration). The discount is against τ's reference, so it passes ε exactly
  // where Q does; null proceeds = some k-coalition leaves too little liquidity to fill the sale.
  let worstExecution: null | Array<{ k: number; proceeds: number | null; avgPrice: number | null; discount: number | null; fits: boolean }> = null;
  if (p.size !== undefined && p.size > 0) {
    const q = p.size;
    const nCtrl = primary.market.controllers.length;
    const maxK = Math.min(nCtrl, Math.max(5, (Q ?? 0) + 1));
    try {
      const V = worstProceeds(buildEnvelope(primary.market, { maxK }), q);
      const refNet = tau / (1 - p.eps);
      worstExecution = V.map((v, k) => ({
        k,
        proceeds: v,
        avgPrice: v === null ? null : v / q,
        discount: v === null ? null : 1 - v / q / refNet,
        fits: Q === null || Q === undefined || k < Q,
      }));
    } catch {
      worstExecution = null; // envelope size guard on a very large market: the panel is simply omitted
    }
  }

  // Reference-price sensitivity: same sale quantity and ε, only the reference price moves.
  // Liquidity, ownership and bin capacities are identical in every row.
  let referenceSensitivity: null | Array<{ label: string; refPrice: number; relToRef: number; quorum: number | null; worstAtQ: number | null; depth: number }> = null;
  if (p.size !== undefined) {
    const q = p.size;
    const rows: Array<{ label: string; price: number }> = [
      ...[-0.02, -0.01, 0, 0.01, 0.02].map((d) => ({ label: d === 0 ? "used" : `${d > 0 ? "+" : "−"}${Math.abs(d * 100)}%`, price: ref * (1 + d) })),
      ...(p.altRefs ?? []).filter((x) => Number.isFinite(x.price) && x.price > 0),
      ...(p.refPrice !== undefined ? [{ label: "pool spot", price: primary.spotPrice }] : []),
    ];
    referenceSensitivity = rows.map(({ label, price }) => {
      const t = price * (epsBasis === "impact" ? feeFactor : 1) * (1 - p.eps);
      const d = depthAt(t);
      const qq = quorumFromCurve(d, q);
      return { label, refPrice: price, relToRef: price / ref - 1, quorum: qq, worstAtQ: Q === null || Q === undefined || Q >= d.length ? null : d[Q], depth: d[0] };
    });
  }

  // Minimum withdrawn capital: the cheapest set of controllers (by the quote value of the
  // liquidity they hold on the side this sale consumes) whose withdrawal stops the sale.
  let capital: null | { quote: number | null; lower: number | null; exact: boolean; nodes: number; members: Array<{ id: string; quoteValue: number; capacity: number; kind: string }> } = null;
  if (p.size !== undefined) {
    const byId = new Map(primary.controllers.map((c) => [c.id, c]));
    const values = primary.market.controllers.map((c) => byId.get(c.id)?.quoteValue ?? 0);
    // work budget sized for a 0.1-CPU host (runs on the request thread); beyond it the result is a stated bracket
    const cap = minWithdrawnCapital(primary.market, tau, p.size, values, { nodeLimit: 4_000_000 });
    capital = {
      quote: Number.isFinite(cap.capital) ? cap.capital : null,
      lower: Number.isFinite(cap.lower) ? cap.lower : null,
      exact: cap.exact,
      nodes: cap.nodes,
      members: cap.coalition.map((i) => { const m = byId.get(primary.market.controllers[i].id)!; return { id: m.id, quoteValue: m.quoteValue, capacity: m.capacity, kind: m.kind }; }),
    };
  }

  // Greedy cross-check: does "repeatedly remove the most damaging controller" find the same quorum?
  const greedy = Array.from(greedyCurve(primary.market, tau, maxK));
  const greedyQ = p.size === undefined ? undefined : quorumFromCurve(Float64Array.from(greedy), p.size); // same tolerance as the exact quorum
  const greedyCheck = p.size === undefined ? null : {
    quorum: greedyQ ?? null,
    /** null when Q exceeds the curve length computed (maxK) */
    agrees: (() => {
      const complete = greedy.length > primary.market.controllers.length; // greedy ran through every controller
      if (Q === null || Q === undefined) return greedyQ === null ? (complete ? true : null) : false;
      if (greedyQ === null) return complete ? false : Q > maxK ? null : false;
      return greedyQ === Q;
    })(),
    worstGapAtK: greedy.map((g, k) => (R[k] > 0 ? g / R[k] - 1 : 0)).reduce((m, v) => Math.max(m, v), 0),
  };

  const metaById = new Map(primary.controllers.map((c) => [c.id, c]));
  const coalitions = prim.dual.coalitions.slice(1, Math.min(6, prim.dual.coalitions.length)).map((idx, i) => ({
    k: i + 1,
    worstDepth: prim.dual.worstDepth[i + 1],
    members: idx.map((j) => {
      const m = metaById.get(primary.market.controllers[j].id)!;
      return { id: m.id, quoteValue: m.quoteValue, capacity: m.capacity, programOwned: m.programOwned, kind: m.kind, positions: m.positions, lastUpdatedAt: m.lastUpdatedAt };
    }),
  }));

  // The worst coalition's member ids for every budget on the curve (k = 0…maxK), for the depth chart's
  // hover. dualCurve already holds them; this only maps indices to ids (k ≤ 25, a few KB at most).
  const coalitionIds = prim.worstDepth.map((_, k) => (k === 0 ? [] : (prim.dual.coalitions[k] ?? []).map((j) => primary.market.controllers[j].id)));

  // Quorum map: ε grid × size grid (primary scenario), plus the selected ε row and sale-size column
  // when they are not grid points (src/quorum-map.ts). The selected ε reuses τ's exact curve.
  const quorumMap = buildQuorumMap({
    totalCap: cap.reduce((a, b) => a + b, 0),
    controllers: primary.market.controllers.length,
    prices: primary.market.prices,
    tauFor, depthAt,
    selected: { eps: p.eps, size: p.size },
  });

  const plan = p.verify || p.planVerify ? verifyPlanOf(prim.dual, Q, p.size) : null;
  const verification: Verification | null = p.verify && plan
    ? drain(verifySteps(snap, primary, plan, tau, p.size, (id) => metaById.get(id)?.addresses ?? []))
    : null;

  // verification levels: see verificationStatus below
  const status = {
    modelExact: primary.coverage.traversalViolations === 0,
    /** TD-13: a Token-2022 transfer fee is modeled as a flat rate; when the fee on this sale (input
     *  or proceeds) would exceed the token's per-transfer maximum, the real fee is lower, so depth and
     *  Q here are conservative bounds (Q can only be understated), not exact. null: no sale size. */
    transferFeeCapBinds: p.size === undefined ? null : transferFeeCapBinds(snap, primary, p.size),
    /** positions, bin arrays and pair reconcile share-for-share in every bin; when false, bins whose
     *  shares exceed supply are capped at supply (never over-attributed) and the read is flagged */
    snapshotConsistent: primary.coverage.shareReconciliation.mismatchedBins === 0,
    ...verificationStatus(verification, robustness),
    protocolCertified: false as const,
  };

  // Liquidity map: bucket bins by net price between ref and ref*(1-0.5), split by who controls them.
  const coalitionSets = [1, 2, 3].map((k) => new Set(prim.dual.coalitions[k] ?? []));
  const nb = primary.market.prices.length;
  const perBin = Array.from({ length: nb }, () => ({ c1: 0, c2: 0, c3: 0 }));
  primary.market.controllers.forEach((c, i) => {
    const which = coalitionSets[0].has(i) ? "c1" : coalitionSets[1].has(i) ? "c2" : coalitionSets[2].has(i) ? "c3" : null;
    if (!which) return;
    for (let t = 0; t < c.alloc.bins.length; t++) perBin[c.alloc.bins[t]][which] += c.alloc.caps[t];
  });
  const pHi = ref, pLo = ref * 0.5, B = 60;
  const buckets = Array.from({ length: B }, (_, b) => ({
    priceHigh: pHi - ((pHi - pLo) * b) / B, priceLow: pHi - ((pHi - pLo) * (b + 1)) / B,
    total: 0, worst1: 0, worst2: 0, worst3: 0, locked: 0, unattributed: 0, limitOrders: 0, bins: 0,
  }));
  let aboveRef = 0;
  primary.bins.forEach((row, j) => {
    if (row.netPrice > pHi) { aboveRef += row.capacity; return; }
    if (row.netPrice < pLo) return;
    const b = Math.min(B - 1, Math.floor(((pHi - row.netPrice) / (pHi - pLo)) * B));
    const k = buckets[b];
    k.total += row.capacity; k.locked += row.lockedCapacity; k.unattributed += row.unattributedCapacity; k.limitOrders += row.limitOrderCapacity; k.bins++;
    k.worst1 += perBin[j].c1; k.worst2 += perBin[j].c2; k.worst3 += perBin[j].c3;
  });

  const holders = holdersOf(snap, primary, prim.dual, Q, p.size, (j) => {
    const np = primary.bins[j].netPrice;
    return np > pHi || np < pLo ? -1 : Math.min(B - 1, Math.floor(((pHi - np) / (pHi - pLo)) * B));
  });

  const curve = executionCurve(cap, primary.market.prices);
  const stride = Math.max(1, Math.ceil(curve.length / 300));
  const curveDs = curve.filter((_, i) => i % stride === 0 || i === curve.length - 1);

  const topControllers = [...primary.controllers].sort((a, b) => b.quoteValue - a.quoteValue).slice(0, 20);
  const totalQuoteCtrl = primary.controllers.reduce((a, c) => a + c.quoteValue, 0);

  return {
    pool: snap.pool,
    fetchedAt: snap.fetchedAt,
    slots: snap.slots,
    side: p.side,
    soldToken: primary.soldToken,
    quoteToken: primary.quoteToken,
    params: { nowSec, eps: p.eps, epsBasis, feeFactor, size: p.size ?? null, refPrice: ref, spotPrice: primary.spotPrice, tau, activeFee: primary.activeFee },
    pair: { binStep: snap.binStep, activeId: snap.activeId, supportLimitOrder: snap.supportLimitOrder },
    baselineDepth,
    worstDepth: prim.worstDepth,
    naiveDepth: naive,
    greedyDepth: greedy,
    quorum: prim.quorum ?? null,
    bounds,
    scenarioSpread,
    robustness,
    worstExecution,
    referenceSensitivity,
    lockSchedule: primary.coverage.lockedPositions > 0 ? lockSchedule(snap, { side: p.side, tau, size: p.size, nowSec }) : null,
    capital,
    greedyCheck,
    scenarios: scen,
    coalitions,
    coalitionIds,
    quorumMap,
    executionCurve: curveDs,
    liquidityMap: { aboveReference: aboveRef, buckets },
    holders,
    binCount: primary.bins.length,
    controllers: {
      count: primary.controllers.length,
      hhi: hhi(primary.market),
      top: topControllers.map((c) => ({ ...c, share: totalQuoteCtrl > 0 ? c.quoteValue / totalQuoteCtrl : 0 })),
    },
    coverage: primary.coverage,
    breakpoints: prim.dual.breakpoints,
    verification,
    status,
    ...(p.planVerify && plan ? { verifyPlan: { ...plan, market: verifyMarketOf(primary, plan, (id) => metaById.get(id)?.addresses ?? []) } } : {}),
  };
}

/** Marginal net price of the last unit when `q` is sold best-price-first; null when the bins hold less than q. */
function fillEndPrice(cap: ArrayLike<number>, prices: ArrayLike<number>, q: number): number | null {
  if (!(q > 0)) return null;
  let acc = 0;
  for (let j = 0; j < prices.length; j++) {
    if (!(cap[j] > 0)) continue;
    acc += cap[j];
    if (acc >= q * (1 - 1e-12)) return prices[j];
  }
  return null;
}

/**
 * "Who holds the exit": the worst coalition of every budget k = 1..kMax, each solved on its own
 * (they need not be nested), where the sale and the executable depth end after it exits, and each
 * listed wallet's own exit: the depth lost if that wallet alone withdraws, next to its share of the
 * sell-side inventory. Owners listed: the 20 whose lone exit costs the most depth, the 20 largest by
 * inventory, and every member of a listed coalition. Cost: one O(bins) depth pass per controller.
 */
function holdersOf(snap: PoolSnapshot, primary: BuiltMarket, dual: DualResult, Q: number | null | undefined, size: number | undefined, bucketOf: (j: number) => number) {
  const m = primary.market;
  const n = m.controllers.length;
  const tau = dual.tau;
  const kMax = Math.min(n, 20, Math.max(3, Q === null || Q === undefined ? 10 : Q));
  const full = totalCapacity(m);
  const R0 = depth(full, m.prices, tau);
  const ends = (cap: Float64Array, d: number) => ({ saleEndPrice: size === undefined ? null : fillEndPrice(cap, m.prices, size), depthEndPrice: fillEndPrice(cap, m.prices, d) });
  const ids = m.controllers.map((c) => c.id);
  const coalitions = [];
  for (let k = 0; k <= kMax; k++) {
    const idx = k === 0 ? [] : dual.coalitions[k] ?? [];
    const d = dual.worstDepth[k];
    coalitions.push({ k, worstDepth: d, members: idx.map((i) => ids[i]), ...ends(k === 0 ? full : capacityWithout(m, idx), d) });
  }
  // depth left when each controller alone withdraws
  const tmp = new Float64Array(full.length);
  const without = m.controllers.map((c) => {
    tmp.set(full);
    const a = c.alloc;
    for (let t = 0; t < a.bins.length; t++) tmp[a.bins[t]] = Math.max(0, tmp[a.bins[t]] - a.caps[t]);
    return depth(tmp, m.prices, tau);
  });
  const metaById = new Map(primary.controllers.map((c) => [c.id, c]));
  const sideQuote = primary.coverage.quoteTotal;
  const byLoss = ids.map((_, i) => i).sort((x, y) => without[x] - without[y]);
  const byValue = ids.map((_, i) => i).sort((x, y) => (metaById.get(ids[y])?.quoteValue ?? 0) - (metaById.get(ids[x])?.quoteValue ?? 0));
  const pick = new Set<number>([...byLoss.slice(0, 20), ...byValue.slice(0, 20)]);
  const inCoalition = new Set(coalitions.flatMap((c) => c.members));
  ids.forEach((id, i) => { if (inCoalition.has(id)) pick.add(i); });
  // locked positions per owner (address-level owners): their liquidity is modeled as fixed, not the owner's
  const lockedByOwner = new Map<string, number>();
  for (const pos of snap.positions) if (pos.lockReleasePoint > snap.currentPoint) lockedByOwner.set(pos.owner, (lockedByOwner.get(pos.owner) ?? 0) + 1);
  const owners = [...pick].map((i) => {
    const meta = metaById.get(ids[i])!;
    const perBucket = new Map<number, number>();
    const a = m.controllers[i].alloc;
    for (let t = 0; t < a.bins.length; t++) {
      const b = bucketOf(a.bins[t]);
      if (b >= 0) perBucket.set(b, (perBucket.get(b) ?? 0) + a.caps[t]);
    }
    const bk = [...perBucket.keys()].sort((x, y) => x - y);
    return {
      id: ids[i], positions: meta.positions, limitOrders: meta.limitOrders, programOwned: meta.programOwned, kind: meta.kind, lastUpdatedAt: meta.lastUpdatedAt,
      lockedPositions: meta.addresses.reduce((s, ad) => s + (lockedByOwner.get(ad) ?? 0), 0),
      quoteValue: meta.quoteValue, capacity: meta.capacity,
      inventoryShare: sideQuote > 0 ? meta.quoteValue / sideQuote : 0,
      depthWithout: without[i], depthLost: Math.max(0, R0 - without[i]),
      buckets: bk, bucketCaps: bk.map((b) => perBucket.get(b)!),
    };
  }).sort((x, y) => y.depthLost - x.depthLost || y.quoteValue - x.quoteValue);
  return {
    tau, baselineDepth: R0, kMax, controllers: n, sideQuoteTotal: sideQuote,
    lockedQuote: primary.coverage.locked, unattributedQuote: primary.coverage.unattributed,
    coalitions, owners,
  };
}

export type Verification = { baseline: QuoteCheck[]; counterfactual: Array<{ k: number; checks: QuoteCheck[] }>; decisive: DecisiveCheck[] };
/** Which coalitions SDK verification removes: the first three budgets, plus Q−1 and Q (where the answer changes). */
export type VerifyPlan = {
  counterfactual: Array<{ k: number; idx: number[]; worstDepth: number }>;
  decisive: Array<{ k: number; idx: number[]; modelDepth: number }>;
  /** the analysis's own market, so the main thread need not rebuild it (tens of ms on a desktop) */
  market?: VerifyMarket;
};
/** The part of the built market SDK verification reads, in a form that survives postMessage. */
export type VerifyMarket = Pick<BuiltMarket, "market" | "side" | "nowSec" | "soldToken" | "quoteToken"> & {
  /** the addresses behind each controller a planned coalition removes */
  addresses: Record<string, string[]>;
};

function verifyMarketOf(b: BuiltMarket, plan: VerifyPlan, addressesOf: (id: string) => string[]): VerifyMarket {
  const addresses: Record<string, string[]> = {};
  for (const s of [...plan.counterfactual, ...plan.decisive]) for (const i of s.idx) {
    const id = b.market.controllers[i].id;
    addresses[id] ??= addressesOf(id);
  }
  return { market: b.market, side: b.side, nowSec: b.nowSec, soldToken: b.soldToken, quoteToken: b.quoteToken, addresses };
}

function verifyPlanOf(dual: { coalitions: number[][]; worstDepth: Float64Array }, Q: number | null | undefined, size: number | undefined): VerifyPlan {
  const nCoal = dual.coalitions.length;
  const ks = [...new Set([1, 2, 3, ...(Q !== null && Q !== undefined && Q >= 1 ? [Q - 1, Q] : [])])].filter((k) => k >= 1 && k < nCoal).sort((x, y) => x - y);
  return {
    counterfactual: ks.map((k) => ({ k, idx: dual.coalitions[k], worstDepth: dual.worstDepth[k] })),
    decisive: size === undefined || Q === null || Q === undefined || Q < 1 ? []
      : [Q - 1, Q].filter((k) => k < nCoal).map((k) => ({ k, idx: k === 0 ? [] : dual.coalitions[k], modelDepth: dual.worstDepth[k] })),
  };
}

function* verifySteps(snap: PoolSnapshot, primary: BuiltMarket, plan: VerifyPlan, tau: number, size: number | undefined, addressesOf: (id: string) => string[]): Steps<Verification> {
  const baseline = yield* baselineChecksSteps(snap, primary);
  const counterfactual: Verification["counterfactual"] = [];
  for (const c of plan.counterfactual) {
    counterfactual.push({ k: c.k, checks: yield* counterfactualChecksSteps(snap, primary, c.idx, addressesOf, size === undefined ? undefined : sizesAround(c.worstDepth, size)) });
  }
  const decisive = size === undefined ? [] : yield* decisiveChecksSteps(snap, primary, tau, size, plan.decisive, addressesOf);
  return { baseline, counterfactual, decisive };
}

// Three levels of verification (stated separately, never merged into one "exact" claim):
//  - modelExact: the dual solves the bin model exactly, and net price never rises along the swap's
//    traversal order, so the best-first optimum is the program's sequential fill
//  - sdkVerified: Meteora's SDK reproduces the quotes, live and with the worst coalitions removed
//  - protocolCertified: independent on-chain execution; not claimed
// A quote passes when engine and SDK agree to QUOTE_REL_TOL or within its integer-rounding
// allowance. Dust quotes (allowance above QUOTE_REL_TOL) are held to the allowance only and kept
// out of maxQuoteRelError, which reports the model's accuracy where it can be measured.
// Every quote counts toward sdkVerified through its explicit verdict (TD-02): a fill/no-fill
// disagreement or an SDK error is a failure, not a footnote. `compared` (both filled) feeds the error stats.
function verificationStatus(verification: Verification | null, robustness: { margin: number | null } | null) {
  const allChecks = verification ? [...verification.baseline, ...verification.counterfactual.flatMap((c) => c.checks), ...verification.decisive.map((d) => d.sale)] : [];
  const compared = allChecks.filter((c) => !c.note && c.relError !== null);
  const resolvable = compared.filter((c) => c.resolvable !== false);
  const maxQuoteRelError = resolvable.length ? Math.max(...resolvable.map((c) => c.relError!)) : null;
  return {
    sdkVerified: verification ? allChecks.length > 0 && compared.length > 0 && allChecks.every(quotePasses) : null,
    quotesChecked: allChecks.length,
    /** quotes where engine and SDK disagree beyond tolerance, including one filling and the other not */
    quoteDisagreements: allChecks.filter((c) => !quotePasses(c) && c.verdict !== "error").length,
    /** quotes the SDK could not produce */
    quoteErrors: allChecks.filter((c) => c.verdict === "error").length,
    /** fill/no-fill differences within integer rounding of the capacity edge (counted as agreeing) */
    boundaryQuotes: allChecks.filter((c) => c.verdict === "boundary").length,
    /** quotes too small to check to QUOTE_REL_TOL (integer resolution); held to their rounding allowance */
    dustQuotes: compared.length - resolvable.length,
    maxQuoteRelError,
    /** Q is further from flipping than 10× the largest observed quote error. A numerical
     *  diagnostic at the tested quotes, not a proof that rounding cannot change Q. */
    numericallyStable: robustness && maxQuoteRelError !== null ? robustness.margin === null || robustness.margin > 10 * maxQuoteRelError : null,
    /** kept for API compatibility; same value as numericallyStable */
    roundingSafe: robustness && maxQuoteRelError !== null ? robustness.margin === null || robustness.margin > 10 * maxQuoteRelError : null,
    /** the SDK, on the states with the worst Q−1 and Q coalitions removed, agrees the sale fits and fails */
    decisiveConfirmed: verification && verification.decisive.length ? (verification.decisive.some((d) => d.agree === null) ? null : verification.decisive.every((d) => d.agree === true)) : null,
  };
}

/**
 * SDK verification of an analysis computed elsewhere (the worker thread, with planVerify), on this
 * thread: it needs the live SDK object. Runs the checks in slices so the event loop stays free.
 * The plan carries the analysis's own market (the coalition indices refer to its controllers); a
 * plan without one has the market rebuilt from the same snapshot at the analysis's time.
 */
export async function verifyAnalysis(snap: PoolSnapshot, a: Analysis, p: Pick<AnalyzeParams, "side">): Promise<Analysis> {
  const { verifyPlan: plan, ...rest } = a as Analysis & { verifyPlan?: VerifyPlan };
  if (!plan) throw new Error("verifyAnalysis needs an analysis computed with planVerify");
  let primary: BuiltMarket, addressesOf: (id: string) => string[];
  if (plan.market) {
    const m = plan.market;
    primary = m as unknown as BuiltMarket; // verification reads only the VerifyMarket fields
    addressesOf = (id) => m.addresses[id] ?? [];
  } else {
    const built = buildMarket(snap, { side: p.side, partition: "address", unknown: "fixed", nowSec: a.params.nowSec });
    const metaById = new Map(built.controllers.map((c) => [c.id, c]));
    primary = built;
    addressesOf = (id) => metaById.get(id)?.addresses ?? [];
  }
  const verification = await drive(verifySteps(snap, primary, plan, a.params.tau, a.params.size ?? undefined, addressesOf));
  return { ...rest, verification, status: { ...a.status, ...verificationStatus(verification, a.robustness) } } as Analysis;
}

export type Analysis = ReturnType<typeof analyzeSnapshot>;
