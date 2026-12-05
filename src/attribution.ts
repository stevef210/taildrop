/**
 * State-change attribution: which part of the state moved worst-case depth and Exit Quorum between two
 * snapshots of one pool. Descriptive, not causal.
 *
 * A pool's state is split into three factors:
 *  - market: the active bin and each bin's reserves per liquidity share (moved by trades)
 *  - fees:   the fee parameters and volatility state (and the clock they decay with)
 *  - LPs:    who holds which shares in which bins, limit orders, and lock state
 * Mixed states (for example today's market with yesterday's LPs) use a DLMM invariant: a bin's
 * value per share, price·x + y, is conserved by swaps, so trades only move the active bin and change
 * its mix. Each LP's shares keep their value and take the mix the market snapshot implies: quote
 * only below its active bin, base only above it, and that snapshot's own ratio in its active bin. The change in each R_k is then split exactly
 * among the three factors with Shapley values over the 8 mixed states, and each LP's own change
 * is measured alone against today's market and fees.
 *
 * Static and descriptive: it explains the difference between two states; it says nothing about
 * what caused the trades or the LP actions.
 */
import type { PoolSnapshot, RawBin, RawPosition, RawLimitOrder } from "./data/meteora.js";
import { buildMarket, type Side } from "./model/build.js";
import { dualCurve, quorumFromCurve } from "./engine/quorum.js";
import { thresholdFor } from "./analysis.js";

export type Factor = "market" | "fees" | "lps";
export const FACTORS: Factor[] = ["market", "fees", "lps"];
type Pick = Record<Factor, "a" | "b">;

const rawPrice = (binStep: number, binId: number) => Math.pow(1 + binStep / 10_000, binId);

/** A state with each factor taken from snapshot a or b (same pool). */
export function composeSnapshot(A: PoolSnapshot, B: PoolSnapshot, pick: Pick): { snap: PoolSnapshot; nowSec: number } {
  const M = pick.market === "a" ? A : B, F = pick.fees === "a" ? A : B, L = pick.lps === "a" ? A : B;
  const nowSec = Date.parse(F.fetchedAt) / 1000;
  if (M === F && F === L) return { snap: M, nowSec };
  const supplyL = new Map<number, bigint>();
  for (const p of L.positions) p.shares.forEach((s, i) => { if (s > 0n) supplyL.set(p.lowerBinId + i, (supplyL.get(p.lowerBinId + i) ?? 0n) + s); });
  const ids = new Set<number>([...supplyL.keys()]);
  for (const b of L.bins.values()) if (b.orderAmountX > 0n || b.orderAmountY > 0n) ids.add(b.binId);
  const bins = new Map<number, RawBin>();
  for (const id of ids) {
    const sup = supplyL.get(id) ?? 0n;
    const lb = L.bins.get(id), mb = M.bins.get(id);
    let amountX = 0n, amountY = 0n;
    if (sup > 0n && mb && mb.liquiditySupply >= sup) {
      // the market snapshot holds at least as much of this bin: its own per-share reserves, exact
      amountX = (sup * mb.amountX) / mb.liquiditySupply;
      amountY = (sup * mb.amountY) / mb.liquiditySupply;
    } else if (sup > 0n) {
      // Value per share, P·x + y (quote raw units), is conserved by swaps: trades only move the
      // active bin and change its mix. Take it from whichever snapshot holds more of the bin (a small
      // remainder would amplify rounding), and the mix from the market snapshot's own ratio in this
      // bin, or, if it has none, from the side of its active bin (quote below, base above).
      const src = [mb, lb].filter((x): x is RawBin => !!x && x.liquiditySupply > 0n).sort((x, y) => (y.liquiditySupply > x.liquiditySupply ? 1 : -1))[0];
      if (src) {
        const P = rawPrice(M.binStep, id);
        const v = (P * Number(src.amountX) + Number(src.amountY)) / Number(src.liquiditySupply);
        const total = Number(sup) * v;
        const mixOf = (x: RawBin | undefined) => { if (!x) return null; const vx = P * Number(x.amountX), vy = Number(x.amountY); return vx + vy > 0 ? vx / (vx + vy) : null; };
        const fx = mixOf(mb) ?? (id < M.activeId ? 0 : id > M.activeId ? 1 : mixOf(lb) ?? 0);
        amountX = BigInt(Math.floor((total * fx) / P));
        amountY = BigInt(Math.floor(total * (1 - fx)));
      }
    }
    bins.set(id, {
      binId: id, amountX, amountY, liquiditySupply: sup,
      orderAmountX: lb?.orderAmountX ?? 0n, orderAmountY: lb?.orderAmountY ?? 0n,
      orderAge: lb?.orderAge ?? 0, limitOrderAskSide: lb?.limitOrderAskSide ?? false,
    });
  }
  const snap = {
    ...M,
    fetchedAt: F.fetchedAt,
    bins,
    positions: L.positions,
    limitOrders: L.limitOrders,
    currentPoint: L.currentPoint,
    dlmm: { lbPair: (F.dlmm as any).lbPair } as any,
    binArrayAccounts: [],
  } as PoolSnapshot;
  return { snap, nowSec };
}

/** LP state `base` with one owner's positions and limit orders taken from `withOwner` (bins are rebuilt by composeSnapshot). */
function swapOwner(base: PoolSnapshot, withOwner: PoolSnapshot, owner: string): PoolSnapshot {
  const pos: RawPosition[] = [...base.positions.filter((p) => p.owner !== owner), ...withOwner.positions.filter((p) => p.owner === owner)];
  const los: RawLimitOrder[] = [...base.limitOrders.filter((o) => o.owner !== owner), ...withOwner.limitOrders.filter((o) => o.owner === owner)];
  return { ...base, positions: pos, limitOrders: los };
}

export interface AttributionParams {
  side: Side;
  eps: number;
  /** sale size in sold-token units (held fixed across states) */
  size: number;
  /** "pool": τ follows each state's active bin; a number: fixed reference price for every state */
  reference?: "pool" | number;
  /** how ε is measured, as in analyzeSnapshot: "impact" multiplies τ by each state's active-bin fee factor */
  epsBasis?: "all-in" | "impact";
  kMax?: number;
  /** instead of kMax: every budget up to the longer of the two curves, at most this many (so Q − 1 and Q can be shown) */
  kMaxAuto?: number;
  /** how many LPs to measure individually (largest change in sale-side capacity first) */
  ownersMax?: number;
}

const padCurve = (c: Float64Array, n: number) => Array.from({ length: n + 1 }, (_, k) => c[Math.min(k, c.length - 1)]);

function evaluate(snap: PoolSnapshot, nowSec: number, p: AttributionParams) {
  const b = buildMarket(snap, { side: p.side, partition: "address", unknown: "fixed", nowSec });
  const spot = b.spotPrice;
  // same τ rule as the pool page (TD-08): with the impact basis, a state's own active-bin fees are excluded
  const tau = thresholdFor(b, { eps: p.eps, refPrice: p.reference === undefined || p.reference === "pool" ? undefined : p.reference, epsBasis: p.epsBasis });
  const curve = b.market.prices.length ? dualCurve(b.market, tau).worstDepth : new Float64Array([0]);
  return { built: b, spot, tau, curve, quorum: quorumFromCurve(curve, p.size) };
}

/** Value of everything in the pool in quote units (base marked at the active bin price). */
function poolValueQuote(snap: PoolSnapshot, side: Side) {
  let x = 0n, y = 0n;
  for (const b of snap.bins.values()) { x += b.amountX + b.orderAmountX; y += b.amountY + b.orderAmountY; }
  const P = rawPrice(snap.binStep, snap.activeId); // Y raw per X raw
  const dx = 10 ** snap.tokenX.decimals, dy = 10 ** snap.tokenY.decimals;
  return side === "sellX" ? (Number(x) * P + Number(y)) / dy : (Number(y) / P + Number(x)) / dx;
}

/**
 * One snapshot's worst-case depth curve R_0…R_kMax and Exit Quorum, evaluated exactly as
 * attributeChange evaluates its before and after states (at the snapshot's own read time).
 */
export function stateDepth(snap: PoolSnapshot, p: AttributionParams & { kMax: number }) {
  const e = evaluate(snap, Date.parse(snap.fetchedAt) / 1000, p);
  return { worstDepth: padCurve(e.curve, Math.min(p.kMax, e.curve.length - 1)), quorum: e.quorum, spot: e.spot, tau: e.tau, sideQuote: e.built.coverage.quoteTotal, controllers: e.built.market.controllers.length };
}

/**
 * How one owner's holding changed between two reads. "exited": no position left in the pool. "left-sale-side":
 * positions remain, but sale-side capacity went from positive to zero. "added" / "reduced": sale-side capacity
 * up / down by more than 5 %. Otherwise "moved" (under half of its bins kept) or "rebalanced". "locked" / "unlocked":
 * the same shares and limit orders, but a position's lock state changed (a new lock, or a lock that ended), which moves
 * its liquidity between what its owner can withdraw and what stays.
 */
export type OwnerChange = "new" | "exited" | "left-sale-side" | "added" | "reduced" | "moved" | "rebalanced" | "locked" | "unlocked";

/**
 * A limit order's bins in a canonical form (sorted by bin, explicit fields, amounts as decimal strings), so that two
 * reads of the same order compare equal whatever key order their objects were built or decoded with.
 */
export function limitOrderKey(o: { bins: RawLimitOrder["bins"] }): string {
  return o.bins
    .map((b) => ({ binId: Number(b.binId), s: `${Number(b.binId)}:${BigInt(b.amount).toString()}:${Number(b.age)}:${b.isAsk ? 1 : 0}` }))
    .sort((x, y) => x.binId - y.binId || (x.s < y.s ? -1 : x.s > y.s ? 1 : 0))
    .map((x) => x.s)
    .join(",");
}

export function attributeChange(A: PoolSnapshot, B: PoolSnapshot, p: AttributionParams) {
  if (A.pool !== B.pool) throw new Error("snapshots are of different pools");
  const key = (q: Pick) => `${q.market}${q.fees}${q.lps}`;
  const states = new Map<string, ReturnType<typeof evaluate> & { pick: Pick }>();
  for (const m of ["a", "b"] as const) for (const f of ["a", "b"] as const) for (const l of ["a", "b"] as const) {
    const pick = { market: m, fees: f, lps: l };
    const { snap, nowSec } = composeSnapshot(A, B, pick);
    states.set(key(pick), { ...evaluate(snap, nowSec, p), pick });
  }
  const kMax = p.kMax ?? (p.kMaxAuto !== undefined
    ? Math.max(1, Math.min(p.kMaxAuto, Math.max(states.get("aaa")!.curve.length, states.get("bbb")!.curve.length) - 1))
    : 5);
  const R = (q: Pick) => padCurve(states.get(key(q))!.curve, kMax);
  const at = (set: Set<Factor>): Pick => ({ market: set.has("market") ? "b" : "a", fees: set.has("fees") ? "b" : "a", lps: set.has("lps") ? "b" : "a" });
  // Shapley over three factors: weights 1/3 (empty / full coalitions) and 1/6 (singletons)
  const shapley = {} as Record<Factor, number[]>;
  for (const f of FACTORS) {
    const others = FACTORS.filter((x) => x !== f);
    const subsets: Factor[][] = [[], [others[0]], [others[1]], others];
    const w = [1 / 3, 1 / 6, 1 / 6, 1 / 3];
    shapley[f] = Array.from({ length: kMax + 1 }, (_, k) => subsets.reduce((s, S, i) => {
      const without = new Set<Factor>(S), withF = new Set<Factor>([...S, f]);
      return s + w[i] * (R(at(withF))[k] - R(at(without))[k]);
    }, 0));
  }
  const ra = R(at(new Set())), rb = R(at(new Set(FACTORS)));
  const delta = rb.map((x, k) => x - ra[k]);

  // each LP's own change, alone, against today's market and fees
  const baseEval = states.get("bba")!;
  const capOf = (e: ReturnType<typeof evaluate>) => new Map(e.built.controllers.map((c) => [c.id, c]));
  const capA = capOf(baseEval), capB = capOf(states.get("bbb")!);
  const ownersA = new Set([...A.positions.map((x) => x.owner), ...A.limitOrders.map((x) => x.owner)]);
  const ownersB = new Set([...B.positions.map((x) => x.owner), ...B.limitOrders.map((x) => x.owner)]);
  const binsOf = (s: PoolSnapshot, o: string) => new Set(s.positions.filter((x) => x.owner === o).flatMap((x) => x.shares.map((sh, i) => (sh > 0n ? x.lowerBinId + i : null)).filter((v): v is number => v !== null)));
  const changed = [...new Set([...ownersA, ...ownersB])].map((o) => {
    const ca = capA.get(o)?.capacity ?? 0, cb = capB.get(o)?.capacity ?? 0;
    const va = capA.get(o)?.quoteValue ?? 0, vb = capB.get(o)?.quoteValue ?? 0;
    const sharesA = A.positions.filter((x) => x.owner === o).map((x) => `${x.address}:${x.lowerBinId}:${x.shares.join(",")}`).sort().join("|");
    const sharesB = B.positions.filter((x) => x.owner === o).map((x) => `${x.address}:${x.lowerBinId}:${x.shares.join(",")}`).sort().join("|");
    const loA = A.limitOrders.filter((x) => x.owner === o).map(limitOrderKey).sort().join("|");
    const loB = B.limitOrders.filter((x) => x.owner === o).map(limitOrderKey).sort().join("|");
    // lock state as each read saw it (a lock that ended between the reads counts, like a new one)
    const lockedA = A.positions.filter((x) => x.owner === o && x.lockReleasePoint > A.currentPoint).map((x) => x.address).sort();
    const lockedB = B.positions.filter((x) => x.owner === o && x.lockReleasePoint > B.currentPoint).map((x) => x.address).sort();
    const holdings = sharesA === sharesB && loA === loB, lockSame = lockedA.join("|") === lockedB.join("|");
    return { owner: o, ca, cb, va, vb, same: holdings && lockSame, lockOnly: holdings && !lockSame, lockDelta: lockedB.length - lockedA.length };
  }).filter((x) => !x.same).sort((x, y) => Math.abs(y.cb - y.ca) - Math.abs(x.cb - x.ca));
  const owners = changed.slice(0, p.ownersMax ?? 15).map((x) => {
    // today's market and fees, yesterday's LPs except this owner, who is as today
    const mixed = composeSnapshot(B, swapOwner(A, B, x.owner), { market: "a", fees: "a", lps: "b" });
    const e = evaluate(mixed.snap, mixed.nowSec, p);
    const eff = padCurve(e.curve, kMax).map((v, k) => v - padCurve(baseEval.curve, kMax)[k]);
    let change: OwnerChange;
    if (!ownersA.has(x.owner)) change = "new";
    else if (!ownersB.has(x.owner)) change = "exited";
    // nothing held changed but the lock state: locking takes liquidity out of what the owner can withdraw
    else if (x.lockOnly) change = x.lockDelta > 0 || (x.lockDelta === 0 && x.cb < x.ca) ? "locked" : "unlocked";
    // still holds a position, but none of it is on the side this sale draws on: for the sale, an exit.
    // Both capacities are read on today's market, so trades cannot cause this; only the owner's own shares can.
    else if (x.ca > 0 && x.cb <= x.ca * 1e-9) change = "left-sale-side";
    else if (x.cb > x.ca * 1.05 + 1e-12) change = "added";
    else if (x.cb < x.ca * 0.95 - 1e-12) change = "reduced";
    else {
      const a = binsOf(A, x.owner), b = binsOf(B, x.owner);
      const inter = [...a].filter((v) => b.has(v)).length, uni = new Set([...a, ...b]).size;
      change = uni && inter / uni < 0.5 ? "moved" : "rebalanced";
    }
    return { owner: x.owner, change, capacityBefore: x.ca, capacityAfter: x.cb, quoteBefore: x.va, quoteAfter: x.vb, effect: eff };
  });

  const sa = states.get("aaa")!, sb = states.get("bbb")!;
  const observed = {
    minutes: (Date.parse(B.fetchedAt) - Date.parse(A.fetchedAt)) / 60_000,
    spotBefore: sa.spot, spotAfter: sb.spot,
    poolValueQuoteBefore: poolValueQuote(A, p.side), poolValueQuoteAfter: poolValueQuote(B, p.side),
    sideQuoteBefore: sa.built.coverage.quoteTotal, sideQuoteAfter: sb.built.coverage.quoteTotal,
    controllersBefore: sa.built.market.controllers.length, controllersAfter: sb.built.market.controllers.length,
    positionsBefore: A.positions.length, positionsAfter: B.positions.length,
    activeBefore: A.activeId, activeAfter: B.activeId,
    ownersChanged: changed.length,
  };
  const rel = (x: number, y: number) => (x > 0 ? y / x - 1 : y > 0 ? Infinity : 0);
  const patterns = changePatterns({
    poolValue: rel(observed.poolValueQuoteBefore, observed.poolValueQuoteAfter), depth0: rel(ra[0], rb[0]), depth1: rel(ra[1], rb[1]),
    price: rel(observed.spotBefore, observed.spotAfter), quorumBefore: sa.quorum, quorumAfter: sb.quorum,
    controllersBefore: observed.controllersBefore, controllersAfter: observed.controllersAfter,
  });

  const pickOut = (s: typeof sa) => ({ worstDepth: padCurve(s.curve, kMax), quorum: s.quorum, spot: s.spot, tau: s.tau });
  return {
    params: { ...p, kMax },
    before: { fetchedAt: A.fetchedAt, slots: A.slots, ...pickOut(sa) },
    after: { fetchedAt: B.fetchedAt, slots: B.slots, ...pickOut(sb) },
    delta,
    shapley,
    /** Q with only one factor changed (others as before) */
    quorumOnly: {
      market: states.get("baa")!.quorum, fees: states.get("aba")!.quorum, lps: states.get("aab")!.quorum,
    },
    /** Q with only one factor still as before (others as after) */
    quorumAllBut: {
      market: states.get("abb")!.quorum, fees: states.get("bab")!.quorum, lps: states.get("bba")!.quorum,
    },
    states: [...states.values()].map((s) => ({ pick: s.pick, quorum: s.quorum, worstDepth: padCurve(s.curve, kMax) })),
    owners,
    observed,
    patterns,
    note: "Static decomposition of the difference between two snapshots. Mixed states keep each share's value (price·x + y, conserved by swaps) and take the token mix from the market snapshot's active bin; limit orders and lock state go with the LPs. It does not say why anyone traded or moved liquidity.",
  };
}

export type ChangeAttribution = ReturnType<typeof attributeChange>;

/** Relative changes between two states of one pool (after / before − 1); price in quote per sold token. */
export interface ChangeSignals {
  poolValue: number; depth0: number; depth1: number; price: number;
  quorumBefore: number | null; quorumAfter: number | null; controllersBefore: number; controllersAfter: number;
}

export const PATTERNS: Array<{ key: string; text: string; test: (c: ChangeSignals) => boolean }> = [
  { key: "tvl-flat-depth-falls", text: "Pool value about unchanged, but executable depth fell: liquidity moved out of the sale's price range or was traded through", test: (c) => Math.abs(c.poolValue) < 0.05 && c.depth0 < -0.05 },
  { key: "tvl-falls-depth-rises", text: "Pool value fell, yet executable depth rose: the liquidity that left was not where the sale executes", test: (c) => c.poolValue < -0.05 && c.depth0 > 0.05 },
  { key: "tvl-rises-quorum-falls", text: "Pool value rose, yet fewer withdrawals now break the sale: new liquidity is concentrated in fewer hands where the sale executes", test: (c) => c.poolValue > 0.05 && c.quorumBefore !== null && c.quorumAfter !== null && c.quorumAfter < c.quorumBefore },
  { key: "price-rises-depth-falls", text: "Price rose and executable depth fell: the sale's liquidity is now further from the price", test: (c) => c.price > 0.01 && c.depth0 < -0.05 },
  { key: "price-falls-depth-falls", text: "Price fell through the bins the sale would use: trades consumed the exit", test: (c) => c.price < -0.01 && c.depth0 < -0.05 },
  { key: "more-lps-same-resilience", text: "More LPs, about the same depth after the worst exit: the new positions add little where it matters", test: (c) => c.controllersAfter > c.controllersBefore && Math.abs(c.depth1) < 0.05 },
];

/** The research patterns a change shows (thresholds: 5 % for value and depth, 1 % for price). */
export function changePatterns(c: ChangeSignals): Array<{ key: string; text: string }> {
  return PATTERNS.filter((p) => p.test(c)).map(({ key, text }) => ({ key, text }));
}
