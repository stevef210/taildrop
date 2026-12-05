/**
 * Token-level, multi-venue Exit Quorum (audit test T3).
 *
 * A seller of token T can split the sale across every pool T trades in. The token's
 * executable depth is the same LP as for one pool, over the union of all venues'
 * price levels valued in USD (CoinGecko quote-token prices), and the quorum counts
 * controllers across venues: the same address providing liquidity in several pools
 * is one controller. The dual reduction applies unchanged.
 *
 * Routing is adaptive: the depth after the worst k withdrawals is the merged market's depth without
 * them, so the seller is assumed to route after seeing which LPs left (min over withdrawals of max over
 * routings). A split fixed in advance can get less (max-min ≤ min-max; tests/routing-order.test.ts):
 * two venues of 100 and one LP who may empty either one give 100 adaptively, 50 for a fixed 50/50 split.
 *
 * Venues:
 *  - Meteora DLMM pools (owner program checked on chain): exact, from chain state.
 *  - Other AMMs (Raydium, Orca, PumpSwap, Meteora DAMM, …): approximated as constant-product
 *    pools from CoinGecko's reported balances (include_composition) and fee. This is an
 *    approximation: a concentrated-liquidity venue can be deeper or shallower near the
 *    price than a constant-product pool holding the same balances. Their LP ownership is
 *    not read, so each venue is either fixed (cannot leave) or one withdrawable
 *    controller; both scenarios are reported.
 *  - Launchpad bonding curves (pump.fun, LaunchLab, DBC, …) are excluded, and so are
 *    proprietary oracle-priced AMMs (HumidiFi, ZeroFi, SolFi, …), whose quotes do not
 *    follow from their balances.
 */
import type { CoinGecko, PoolSummary } from "./data/coingecko.js";
import { poolPrograms, DLMM_PROGRAM_ID, type PoolSnapshot } from "./data/meteora.js";
import { buildMarket } from "./model/build.js";
import { dualCurve, dualDepth, quorumFromCurve, type Market, type Controller } from "./engine/quorum.js";
import type { Connection } from "@solana/web3.js";

const LAUNCHPAD = /pump-fun|launchlab|dbc|letsbonk|stonkfun|moonshot|boop|bags/i;
const PROP_AMM = /humidifi|zerofi|solfi|tessera|goonfi|obric|hadron/i;
const DEFAULT_FEE = 0.0025;
/** how far a constant-product approximation's first net price may sit from the token's CoinGecko price */
export const CPMM_BAND = { above: 0.005, below: 0.03 };

/**
 * One price level and where its capacity comes from (TD-03: provenance is explicit, not inferred
 * from a null owner):
 *  - position: an LP position (or the pool's unattributed share); `owner` can withdraw it
 *  - locked: cannot be withdrawn by anyone (locked positions, unattributed liquidity held fixed);
 *    stays in every scenario, including "every venue withdrawable"
 *  - venue: an approximated AMM whose LP ownership is not read; fixed or one withdrawable
 *    controller per venue, depending on the scenario
 */
export type LevelKind = "position" | "locked" | "venue";
export interface Level { usdPrice: number; cap: number; owner: string | null; venue: string; kind: LevelKind }

export interface TokenQuorumOptions {
  eps: number;
  sizeUsd: number;
  /** most DLMM pools to read from chain (by reserve) */
  maxDlmm?: number;
  /** DLMM pools to read whatever their rank (e.g. the pool the user is looking at) */
  include?: string[];
  /** pools to leave out (e.g. the pool a route starts from) */
  exclude?: string[];
  /** keep only venues whose other token passes (e.g. settlement assets for a route's second leg) */
  counterpart?: (mint: string) => boolean;
  /** where merged markets are solved; the server passes a worker thread so its event loop stays free */
  solve?: (a: SolveArgs) => Promise<Summary | null>;
}

/** A pool market's price levels in USD; controller ids are kept so they merge across pools. */
export function marketLevels(m: Market, quoteUsd: number, venue: string): Level[] {
  const levels: Level[] = [];
  m.prices.forEach((px, j) => { if (m.fixed[j] > 0) levels.push({ usdPrice: px * quoteUsd, cap: m.fixed[j], owner: null, venue, kind: "locked" }); });
  for (const ctl of m.controllers) {
    const id = ctl.id === "UNATTRIBUTED" ? `unattributed:${venue}` : ctl.id;
    ctl.alloc.bins.forEach((j, t) => levels.push({ usdPrice: m.prices[j] * quoteUsd, cap: ctl.alloc.caps[t], owner: id, venue, kind: "position" }));
  }
  return levels;
}

export function cpmmLevels(venue: string, x: number, y: number, fee: number, quoteUsd: number, floorRatio = 0.4, steps = 300): Level[] {
  // selling Δ of the token into reserves (x token, y quote), fee on input:
  // out(Δ) = y·Δ(1−f) / (x + Δ(1−f)). Slice by marginal-price levels down to floorRatio of spot.
  if (!(x > 0 && y > 0)) return [];
  const out = (d: number) => (y * d * (1 - fee)) / (x + d * (1 - fee));
  const levels: Level[] = [];
  let prev = 0;
  for (let i = 1; i <= steps; i++) {
    const ratio = 1 - ((1 - floorRatio) * i) / steps; // marginal price / spot
    const d = (x * (1 / Math.sqrt(ratio) - 1)) / (1 - fee);
    const amount = d - prev;
    if (amount > 0) levels.push({ usdPrice: ((out(d) - out(prev)) / amount) * quoteUsd, cap: amount, owner: null, venue, kind: "venue" });
    prev = d;
  }
  return levels;
}

export interface Coarsen {
  /** discount threshold price (USD) */
  tau: number;
  /** levels priced above tau·(1 − exactBelow) are kept exact (default 10%) */
  exactBelow?: number;
  /** relative width of the grid that lower levels are rounded down onto (default 0.1%) */
  grid?: number;
}

/** Round a price down onto the geometric grid below tau·(1 − exactBelow); higher prices are unchanged. */
export function coarsenPrice(p: number, c: Coarsen): number {
  const edge = c.tau * (1 - (c.exactBelow ?? 0.1));
  if (p >= edge || !(p > 0)) return p;
  const g = Math.log(1 - (c.grid ?? 0.001));
  return edge * Math.exp(Math.ceil(Math.log(p / edge) / g) * g);
}

/**
 * Merge USD price levels into one market. Equal prices share one index, and an owner's
 * capacity at one index is summed. With `coarsen`, levels well below the discount
 * threshold are rounded down onto a coarse price grid first: lowering a price can only
 * lower executable depth for every coalition, so the result is a conservative bound
 * (Q can only be understated), and it keeps merged multi-pool markets small enough to
 * solve on a small server.
 */
export function marketFrom(levels: Level[], venueMode: "fixed" | "withdrawable", coarsen?: Coarsen): { market: Market; ids: string[] } {
  const priced = levels.map((l) => ({ l, p: coarsen ? coarsenPrice(l.usdPrice, coarsen) : l.usdPrice }));
  priced.sort((a, b) => b.p - a.p);
  const prices: number[] = [];
  const index: number[] = [];
  for (const x of priced) {
    if (!prices.length || prices[prices.length - 1] !== x.p) prices.push(x.p);
    index.push(prices.length - 1);
  }
  const fixed = new Float64Array(prices.length);
  const byOwner = new Map<string, Map<number, number>>();
  priced.forEach(({ l }, i) => {
    const j = index[i];
    // locked capacity never leaves; an approximated venue leaves as one controller only in "withdrawable"
    const owner = l.kind === "locked" ? null : l.kind === "venue" ? (venueMode === "withdrawable" ? `venue:${l.venue}` : null) : l.owner;
    if (owner === null) { fixed[j] += l.cap; return; }
    const m = byOwner.get(owner) ?? byOwner.set(owner, new Map()).get(owner)!;
    m.set(j, (m.get(j) ?? 0) + l.cap);
  });
  const controllers: Controller[] = [...byOwner.entries()].map(([id, m]) => ({ id, alloc: { bins: Int32Array.from(m.keys()), caps: Float64Array.from(m.values()) } }));
  return { market: { prices: Float64Array.from(prices), fixed, controllers }, ids: controllers.map((c) => c.id) };
}

export interface SolveArgs { levels: Level[]; mode: "fixed" | "withdrawable"; tau: number; size: number; refUsd: number }
export interface Summary {
  depthUsd: number; worst1Usd: number; quorum: number | null; controllers: number; coalition: string[];
  /** worst-case depth R_0..R_5 in USD (robust position capacity; differences between scopes give the redundancy premium) */
  curveUsd: number[];
}

/** Merge levels into one market (coarsened below the threshold) and solve its worst-case depth curve. */
export function solveLevels({ levels, mode, tau, size, refUsd }: SolveArgs): Summary | null {
  if (!levels.length) return null;
  const { market } = marketFrom(levels, mode, { tau });
  const d = dualCurve(market, tau);
  const Q = quorumFromCurve(d.worstDepth, size);
  const coalition = Q && Q > 0 && d.coalitions[Q] ? d.coalitions[Q].map((i) => market.controllers[i].id) : [];
  return { depthUsd: d.worstDepth[0] * refUsd, worst1Usd: (d.worstDepth[1] ?? d.worstDepth[0]) * refUsd, quorum: Q, controllers: market.controllers.length, coalition: coalition.slice(0, 10), curveUsd: Array.from(d.worstDepth.slice(0, 6), (x) => x * refUsd) };
}

export interface CurvesArgs { kind: "curves"; levels: Level[]; mode: "fixed" | "withdrawable"; taus: number[]; kMax: number }

/**
 * Worst-case depth R_0..R_kMax of one merged market at several thresholds. Levels are coarsened
 * once, below the lowest threshold, so the same market serves every threshold (conservative, as in
 * solveLevels). Depth is in token units.
 */
export function curvesAt({ levels, mode, taus, kMax }: Omit<CurvesArgs, "kind">): { curves: number[][]; controllers: string[] } {
  if (!levels.length) return { curves: taus.map(() => new Array(kMax + 1).fill(0)), controllers: [] };
  const { market, ids } = marketFrom(levels, mode, { tau: Math.min(...taus) });
  const curves = taus.map((t) => {
    const w = dualDepth(market, t);
    return Array.from({ length: kMax + 1 }, (_, k) => w[Math.min(k, w.length - 1)]);
  });
  return { curves, controllers: ids };
}

/**
 * Every venue token `mint` can be sold into, as USD price levels: DLMM pools exact from chain
 * state (the largest maxDlmm, plus `include`), other AMMs as constant-product approximations from
 * CoinGecko balances; launchpads and proprietary AMMs excluded. Each DLMM pool is also solved on
 * its own (same USD reference and sale) when `tau`/`size` are given.
 */
export async function collectVenues(
  cg: CoinGecko, conn: Connection, loadSnapshot: (pool: string) => Promise<PoolSnapshot>, mint: string,
  o: Omit<TokenQuorumOptions, "eps" | "sizeUsd"> & { eps?: number; sizeUsd?: number },
) {
  const maxDlmm = o.maxDlmm ?? 6;
  const solve = o.solve ?? (async (a: SolveArgs) => solveLevels(a));
  const exclude = new Set(o.exclude ?? []);
  const listed = (await cg.tokenPools(mint)).filter((p) => (p.baseToken === mint || p.quoteToken === mint) && !exclude.has(p.address)
    && (!o.counterpart || o.counterpart(p.baseToken === mint ? p.quoteToken : p.baseToken)));
  const owners = listed.length ? await poolPrograms(conn, listed.map((p) => p.address)) : new Map<string, string>();
  // CoinGecko composition (balances) for every venue, one batched call
  const comp = new Map((listed.length ? await cg.poolsMulti(listed.map((p) => p.address)) : []).map((p) => [p.address, p]));
  const usdOf = (p: PoolSummary, tokenMint: string) => (p.baseToken === tokenMint ? p.baseTokenPriceUsd : p.quoteTokenPriceUsd);
  const refUsd = listed.map((p) => usdOf(p, mint)).find((v) => v && v > 0) ?? null;
  const size = refUsd && o.sizeUsd !== undefined ? o.sizeUsd / refUsd : undefined;
  const tau = refUsd && o.eps !== undefined ? refUsd * (1 - o.eps) : undefined;

  const venues: any[] = [];
  const dlmmLevels: Level[] = [];
  const otherLevels: Level[] = [];
  const perPool: any[] = [];
  const dlmmPools = listed.filter((p) => owners.get(p.address) === DLMM_PROGRAM_ID).sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));
  const loadDlmm = new Set(dlmmPools.slice(0, maxDlmm).map((p) => p.address));
  for (const a of o.include ?? []) if (dlmmPools.some((p) => p.address === a)) loadDlmm.add(a);
  for (const p of listed) {
    const c = comp.get(p.address) ?? p;
    const isDlmm = owners.get(p.address) === DLMM_PROGRAM_ID;
    const quoteMint = p.baseToken === mint ? p.quoteToken : p.baseToken;
    const quoteUsd = usdOf(c, quoteMint);
    // dlmm: the pool account's owner program, so a recording says which pools are DLMM (src/venues.ts)
    const v = { pool: p.address, name: p.name, dex: p.dex, reserveUsd: c.reserveUsd ?? p.reserveUsd, model: "", note: "" as string | undefined, dlmm: isDlmm };
    if (LAUNCHPAD.test(p.dex)) { v.model = "excluded"; v.note = "launchpad bonding curve"; venues.push(v); continue; }
    if (PROP_AMM.test(p.dex)) { v.model = "excluded"; v.note = "proprietary AMM, quotes not derivable from balances"; venues.push(v); continue; }
    if (!quoteUsd) { v.model = "excluded"; v.note = "no quote USD price"; venues.push(v); continue; }
    if (isDlmm && loadDlmm.has(p.address)) {
      try {
        const snap = await loadSnapshot(p.address);
        await new Promise((r) => setImmediate(r)); // let health checks and other requests through between pools
        const side = snap.tokenX.mint === mint ? "sellX" : "sellY";
        const b = buildMarket(snap, { side, partition: "address", unknown: "fixed" });
        const levels = marketLevels(b.market, quoteUsd, p.address);
        dlmmLevels.push(...levels);
        // the pool on its own, same USD reference and sale
        if (tau !== undefined && size !== undefined && refUsd) {
          const own = (await solve({ levels, mode: "fixed", tau, size, refUsd }))!;
          perPool.push({ pool: p.address, name: p.name, depthUsd: own.depthUsd, quorum: own.quorum, controllers: own.controllers, curveUsd: own.curveUsd });
        }
        v.model = "dlmm-exact";
      } catch (e) {
        v.model = "excluded"; v.note = `snapshot failed: ${(e as Error).message.slice(0, 80)}`;
      }
      venues.push(v);
      continue;
    }
    if (isDlmm) { v.model = "excluded"; v.note = `DLMM pool beyond the ${maxDlmm} largest read`; venues.push(v); continue; }
    // constant-product approximation from CoinGecko balances
    const e = c.ext;
    const tokenBal = e ? (p.baseToken === mint ? e.baseBalance : e.quoteBalance) : null;
    const quoteBal = e ? (p.baseToken === mint ? e.quoteBalance : e.baseBalance) : null;
    if (!tokenBal || !quoteBal) { v.model = "excluded"; v.note = "no CoinGecko composition"; venues.push(v); continue; }
    const fee = e?.poolFeePct != null ? e.poolFeePct / 100 : DEFAULT_FEE;
    // A constant-product pool's price is its balance ratio. Concentrated-liquidity venues (Raydium
    // CLMM, Orca, …) hold balances whose ratio is not their price, so their approximation can sit
    // far from the market and, above it, add depth that does not exist. Keep only approximations
    // whose first net price is within CPMM_BAND of the token's CoinGecko price.
    const implied = (quoteBal / tokenBal) * (1 - fee) * quoteUsd;
    if (refUsd && (implied > refUsd * (1 + CPMM_BAND.above) || implied < refUsd * (1 - CPMM_BAND.below))) {
      v.model = "excluded"; v.note = `balance ratio implies a price ${((implied / refUsd - 1) * 100).toFixed(1)}% from the market: constant-product approximation not valid (concentrated liquidity?)`;
      venues.push(v); continue;
    }
    otherLevels.push(...cpmmLevels(p.address, tokenBal, quoteBal, fee, quoteUsd));
    v.model = "cpmm-approx";
    venues.push(v);
  }

  return { listed, refUsd, size, tau, venues, dlmmLevels, otherLevels, perPool, maxDlmm };
}

export async function tokenQuorum(
  cg: CoinGecko, conn: Connection, loadSnapshot: (pool: string) => Promise<PoolSnapshot>, mint: string, o: TokenQuorumOptions,
) {
  const solve = o.solve ?? (async (a: SolveArgs) => solveLevels(a));
  const { refUsd, size, tau, venues, dlmmLevels, otherLevels, perPool } = await collectVenues(cg, conn, loadSnapshot, mint, o);
  if (!refUsd || size === undefined || tau === undefined) throw new Error("no CoinGecko USD price for token");
  const summarize = (levels: Level[], mode: "fixed" | "withdrawable") => solve({ levels, mode, tau, size, refUsd });

  // controllers that provide liquidity in more than one DLMM pool
  const poolsByOwner = new Map<string, Set<string>>();
  for (const l of dlmmLevels) if (l.owner && !l.owner.startsWith("unattributed:")) (poolsByOwner.get(l.owner) ?? poolsByOwner.set(l.owner, new Set()).get(l.owner)!).add(l.venue);
  const shared = [...poolsByOwner.values()].filter((s) => s.size > 1).length;

  const dlmm = await summarize(dlmmLevels, "fixed");
  const allVenuesFixed = await summarize([...dlmmLevels, ...otherLevels], "fixed");
  const allVenuesWithdrawable = await summarize([...dlmmLevels, ...otherLevels], "withdrawable");

  const totalReserve = venues.reduce((s, v) => s + (v.reserveUsd ?? 0), 0);
  const share = (m: string) => venues.filter((v) => v.model === m).reduce((s, v) => s + (v.reserveUsd ?? 0), 0) / Math.max(1e-9, totalReserve);
  const largest = perPool.slice().sort((a, b) => b.depthUsd - a.depthUsd)[0] ?? null;
  return {
    mint, refUsd, eps: o.eps, sizeUsd: o.sizeUsd,
    perPool,
    largestPool: largest,
    sharedControllers: shared,
    token: {
      /** all DLMM pools read, exact, controllers merged across pools */
      dlmm,
      /** plus other AMMs (constant-product approximation) that cannot leave */
      allVenuesFixed,
      /** plus other AMMs, each venue's liquidity withdrawable by one controller (pessimistic) */
      allVenuesWithdrawable,
    },
    coverage: { venues: venues.length, reserveShare: { dlmmExact: share("dlmm-exact"), cpmmApprox: share("cpmm-approx"), excluded: share("excluded") } },
    venues,
  };
}

export type TokenQuorum = Awaited<ReturnType<typeof tokenQuorum>>;
