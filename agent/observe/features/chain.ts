/**
 * Chain-only features added in Phase 2 (no CoinGecko input). Sale sizes are set from the pool's own depth (a fraction
 * f of R_0 at the same eps, in sold units) or, for pools quoted in a USD stablecoin, in quote units at $1 per coin.
 * USD sizing for SOL-quoted pools needs an on-chain SOL/USD reference read in the same cycle: not done yet.
 *
 *   pool.bin_step, pool.base_fee, pool.variable_fee, pool.volatility_accumulator   pair parameters and fee state
 *   pool.reserve_x, pool.reserve_y                                                 tokens in the pool's bins (LP + limit orders)
 *   pool.depth_h                                                                   D(H): sale-side quote within H bins of the active bin
 *   eq.largest_lp_gap, eq.greedy_gap                                               worst case vs naive removal orders
 *   eq.quorum_rel, eq.min_capital_rel, eq.worst_proceeds_rel                       Q, cheapest blocking coalition, V_k(q) at q = f·R_0
 *   eq.quorum_margin_rel, eq.depth0_quote, eq.worst1_quote                       chain-only versions of the USD-sized eq.* features
 *   eq.worst_proceeds_usd_stable, eq.min_capital_usd_stable                       V_k(q) and least blocking capital at USD sizes, stablecoin-quoted pools only
 *   eq.quorum_usd_stable                                                           Q for USD sizes, stablecoin-quoted pools only
 */
import { getBaseFee } from "@meteora-ag/dlmm";
import { greedyCurve, largestByValueCurve, quorumFromCurve } from "../../../src/engine/quorum.js";
import { minWithdrawnCapital } from "../../../src/engine/capital.js";
import { buildEnvelope, worstProceeds } from "../../../src/engine/envelope.js";
import { builtOf, curveOf, EPS_GRID, KMAX, r8, USD_GRID } from "./common.js";
import { define, type FeatureCtx } from "./types.js";

/** USD stablecoins valued at $1 (a peg assumption, stated in the definitions that use it) */
const USD_STABLES = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);
const REL = [0.25, 0.5, 0.9];
const snapOnly = { inputs: ["snapshot" as const], latencyMs: 2_000, cost: "cheap" as const };
const b = (c: FeatureCtx) => builtOf(c)!;
const lbPair = (c: FeatureCtx): any => (c.snapshot!.dlmm as any).lbPair;
const sellX = (c: FeatureCtx) => b(c).side === "sellX";
const tokens = (x: bigint, dec: number) => Number(x) / 10 ** dec;
/** float noise from dividing two solver outputs; below this a gap is 0 */
const GAP_TOL = 1e-9;
const gap = (g: number) => r8(g < GAP_TOL ? 0 : g);
const tauOf = (c: FeatureCtx, eps: number) => b(c).spotPrice * (1 - eps);

export const FEATURES = [
  define({ ...snapOnly, name: "pool.bin_step", version: 1, range: { min: 1, integer: true, nullable: false }, unit: "basis points", definition: "Bin step of the pair: each bin's price is (1 + binStep/10000) times the one below.", compute: (c) => c.snapshot!.binStep }),
  define({
    ...snapOnly, name: "pool.base_fee", version: 1, range: { min: 0, max: 1, nullable: false }, unit: "fraction",
    definition: "Base fee rate of the pair (baseFactor · binStep · 10 · 10^baseFeePowerFactor / 1e9, the program's rule).",
    compute: (c) => r8(Number(getBaseFee(c.snapshot!.binStep, lbPair(c).parameters).toString()) / 1e9),
  }),
  define({
    ...snapOnly, name: "pool.variable_fee", version: 1, range: { min: 0, max: 1, nullable: false }, unit: "fraction",
    definition: "Variable (volatility) fee at the active bin at read time: total active fee minus the base fee, with the volatility state decayed to the read time.",
    compute: (c) => r8(Math.max(0, b(c).activeFee - Number(getBaseFee(c.snapshot!.binStep, lbPair(c).parameters).toString()) / 1e9)),
  }),
  define({
    ...snapOnly, name: "pool.volatility_accumulator", version: 1, range: { min: 0, nullable: false }, unit: "program units (bins × 10000)",
    definition: "volatilityAccumulator of the pair's vParameters as stored on chain (the state left by the last swap, not decayed to the read time).",
    compute: (c) => Number(lbPair(c).vParameters.volatilityAccumulator.toString()),
  }),
  define({
    ...snapOnly, name: "pool.reserve_x", version: 1, range: { min: 0, nullable: false }, unit: "token X",
    definition: "Token X held in the pair's bins (LP liquidity plus resting limit orders), in whole tokens.",
    compute: (c) => { let s = 0n; for (const x of c.snapshot!.bins.values()) s += x.amountX + x.orderAmountX; return r8(tokens(s, c.snapshot!.tokenX.decimals)); },
  }),
  define({
    ...snapOnly, name: "pool.reserve_y", version: 1, range: { min: 0, nullable: false }, unit: "token Y",
    definition: "Token Y held in the pair's bins (LP liquidity plus resting limit orders), in whole tokens.",
    compute: (c) => { let s = 0n; for (const x of c.snapshot!.bins.values()) s += x.amountY + x.orderAmountY; return r8(tokens(s, c.snapshot!.tokenY.decimals)); },
  }),
  define<{ h: number }>({
    ...snapOnly, name: "pool.depth_h", version: 1, range: { min: 0, nullable: false }, params: [{ h: 5 }, { h: 20 }], unit: "quote tokens",
    definition: "D(H): quote-token inventory a seller of the long-tail token can reach within H bins of the active bin (active bin included; LP liquidity plus resting limit orders), in whole quote tokens.",
    compute: (c, p) => {
      const s = c.snapshot!, a = s.activeId, sx = sellX(c);
      let t = 0n;
      for (const x of s.bins.values()) {
        if (sx ? x.binId <= a && x.binId >= a - p.h : x.binId >= a && x.binId <= a + p.h) t += sx ? x.amountY + x.orderAmountY : x.amountX + x.orderAmountX;
      }
      return r8(tokens(t, sx ? s.tokenY.decimals : s.tokenX.decimals));
    },
  }),
  define<{ eps: number }>({
    name: "eq.largest_lp_gap", version: 1, range: { min: 0 }, inputs: ["snapshot"], params: EPS_GRID.map((eps) => ({ eps })), latencyMs: 5_000, cost: "medium", unit: "fraction",
    definition: "How much the naive stress test overstates depth: R after removing the largest controller by quote value, divided by R_1 (the exact worst single withdrawal), minus 1. 0 = the largest LP is the worst one. null when R_1 = 0.",
    nullPolicy: "null when R_1 = 0 (no depth left after the worst withdrawal), so the ratio is undefined",
    compute: (c, p) => {
      const m = b(c).market; if (!m.prices.length || m.controllers.length < 1) return undefined;
      const R1 = curveOf(c, p.eps)![1]; if (!(R1 > 0)) return null;
      return gap(largestByValueCurve(m, tauOf(c, p.eps), 1)[1] / R1 - 1);
    },
  }),
  define<{ eps: number }>({
    name: "eq.greedy_gap", version: 1, range: { min: 0 }, inputs: ["snapshot"], params: [{ eps: 0.05 }], latencyMs: 5_000, cost: "medium", unit: "fraction",
    definition: "Largest relative overstatement of depth by greedy removal (remove the controller that cuts depth most, one at a time) vs the exact worst case, over k = 1..10: max_k (greedy_k / R_k − 1), R_k > 0.",
    compute: (c, p) => {
      const m = b(c).market; if (!m.prices.length) return undefined;
      const R = curveOf(c, p.eps)!, G = greedyCurve(m, tauOf(c, p.eps), Math.min(KMAX, m.controllers.length));
      let g = 0; for (let k = 1; k < Math.min(R.length, G.length); k++) if (R[k] > 0) g = Math.max(g, G[k] / R[k] - 1);
      return gap(g);
    },
  }),
  define<{ eps: number; f: number }>({
    name: "eq.quorum_rel", version: 1, range: { min: 0, integer: true }, inputs: ["snapshot"], params: EPS_GRID.flatMap((eps) => REL.map((f) => ({ eps, f }))), latencyMs: 5_000, cost: "medium", unit: "wallets",
    definition: "Exit Quorum Q for a sale of f·R_0 sold units (f of the depth with every LP present) at loss tolerance eps: the fewest controllers whose withdrawal makes it fail. Chain-only sizing; null = no finite quorum.",
    nullPolicy: "null when no coalition of controllers can make the sale fail (locked or unattributed liquidity covers it)",
    compute: (c, p) => { const R = curveOf(c, p.eps)!; return R[0] > 0 ? quorumFromCurve(R, p.f * R[0]) : undefined; },
  }),
  define<{ eps: number; f: number }>({
    name: "eq.min_capital_rel", version: 1, range: { min: 0 }, inputs: ["snapshot"], params: [{ eps: 0.05, f: 0.5 }], latencyMs: 5_000, cost: "expensive", unit: "quote tokens",
    definition: "Least quote-token value a coalition must withdraw to make a sale of f·R_0 fail at eps (src/engine/capital.ts, exact branch and bound, 200k-node budget).",
    nullPolicy: "null when no coalition can make the sale fail, or when the search did not finish within its node budget (then it is a bracket, not a value)",
    compute: (c, p) => {
      const bb = b(c), m = bb.market, R = curveOf(c, p.eps)!; if (!(R[0] > 0)) return undefined;
      const byId = new Map(bb.controllers.map((x) => [x.id, x.quoteValue]));
      const r = minWithdrawnCapital(m, tauOf(c, p.eps), p.f * R[0], m.controllers.map((x) => byId.get(x.id) ?? 0), { nodeLimit: 200_000 });
      return r.exact && Number.isFinite(r.capital) ? r8(r.capital) : null;
    },
  }),
  define<{ eps: number; f: number }>({
    name: "eq.worst_proceeds_rel", version: 1, range: { min: 0, nonIncreasing: true }, inputs: ["snapshot"], params: [{ eps: 0.05, f: 0.5 }], latencyMs: 5_000, cost: "expensive", unit: "quote tokens (vector k=0..10)",
    definition: "V_k(q): the least proceeds any k-controller withdrawal leaves a sale of q = f·R_0(eps) sold units, k = 0..10 (Robust Execution Envelope, src/engine/envelope.ts). null at k = some coalition leaves too little liquidity to fill the sale.",
    compute: (c, p) => {
      const m = b(c).market, R = curveOf(c, p.eps)!; if (!(R[0] > 0) || !m.prices.length) return undefined;
      const env = c.memo("envelope", () => buildEnvelope(m, { maxK: Math.min(KMAX, m.controllers.length) }));
      return worstProceeds(env, p.f * R[0]).map((v) => (v === null ? null : r8(v)));
    },
  }),
  define<{ eps: number; usd: number }>({
    name: "eq.quorum_usd_stable", version: 1, range: { min: 0, integer: true }, inputs: ["snapshot"], params: EPS_GRID.flatMap((eps) => USD_GRID.map((usd) => ({ eps, usd }))), latencyMs: 5_000, cost: "medium", unit: "wallets",
    definition: "Exit Quorum Q for a sale of `usd` dollars, for pools quoted in USDC or USDT only, valuing the stablecoin at $1 (a peg assumption) and the sold token at the pool's spot. Chain-only; not computed for other quote tokens.",
    nullPolicy: "null = no finite quorum; no value when the quote token is not a USD stablecoin",
    compute: (c, p) => {
      const bb = b(c); if (!USD_STABLES.has(bb.quoteToken.mint) || !(bb.spotPrice > 0)) return undefined;
      return quorumFromCurve(curveOf(c, p.eps)!, p.usd / bb.spotPrice);
    },
  }),
  define<{ eps: number; f: number }>({
    name: "eq.quorum_margin_rel", version: 1, range: { min: 0 }, inputs: ["snapshot"], params: [{ eps: 0.05, f: 0.25 }, { eps: 0.05, f: 0.5 }], latencyMs: 5_000, cost: "medium", unit: "fraction of sale",
    definition: "Chain-only eq.quorum_margin for a sale of f·R_0 sold units: distance from the sale size to the nearer of R_{Q−1} and R_Q, as a fraction of the sale. null when Q is null or 0.",
    compute: (c, p) => {
      const R = curveOf(c, p.eps)!; if (!(R[0] > 0)) return undefined;
      const q = p.f * R[0], Q = quorumFromCurve(R, q);
      return Q === null || Q === 0 ? null : r8(Math.min(Math.abs(R[Q - 1] - q), Math.abs(q - R[Q])) / q);
    },
  }),
  define<{ eps: number }>({
    name: "eq.depth0_quote", version: 1, range: { min: 0, nullable: false }, inputs: ["snapshot"], params: EPS_GRID.map((eps) => ({ eps })), latencyMs: 5_000, cost: "medium", unit: "quote tokens",
    definition: "Chain-only eq.depth0_usd: R_0 valued at the pool's spot price, in quote tokens (R_0 · spot; an upper bound on the sale's proceeds).",
    compute: (c, p) => r8(curveOf(c, p.eps)![0] * b(c).spotPrice),
  }),
  define<{ eps: number }>({
    name: "eq.worst1_quote", version: 1, range: { min: 0, nullable: false }, inputs: ["snapshot"], params: EPS_GRID.map((eps) => ({ eps })), latencyMs: 5_000, cost: "medium", unit: "quote tokens",
    definition: "Chain-only eq.worst1_usd: R_1 valued at the pool's spot price, in quote tokens.",
    compute: (c, p) => { const R = curveOf(c, p.eps)!; return r8(R[Math.min(1, R.length - 1)] * b(c).spotPrice); },
  }),
  define<{ eps: number; usd: number }>({
    name: "eq.worst_proceeds_usd_stable", version: 1, range: { min: 0, nonIncreasing: true }, inputs: ["snapshot"], params: USD_GRID.map((usd) => ({ eps: 0.05, usd })), latencyMs: 5_000, cost: "expensive", unit: "quote tokens (vector k=0..10)",
    definition: "V_k(q) for a sale of `usd` dollars, k = 0..10 (src/engine/envelope.ts), for pools quoted in USDC or USDT only, at $1 a coin and the pool's spot. null at k = some coalition leaves too little liquidity to fill the sale.",
    nullPolicy: "null entries: some k-coalition leaves too little liquidity to fill the sale; no value when the quote token is not a USD stablecoin",
    compute: (c, p) => {
      const bb = b(c), m = bb.market; if (!USD_STABLES.has(bb.quoteToken.mint) || !(bb.spotPrice > 0) || !m.prices.length) return undefined;
      const env = c.memo("envelope", () => buildEnvelope(m, { maxK: Math.min(KMAX, m.controllers.length) }));
      return worstProceeds(env, p.usd / bb.spotPrice).map((v) => (v === null ? null : r8(v)));
    },
  }),
  define<{ eps: number; usd: number }>({
    name: "eq.min_capital_usd_stable", version: 1, range: { min: 0 }, inputs: ["snapshot"], params: [{ eps: 0.05, usd: 2_000 }], latencyMs: 5_000, cost: "expensive", unit: "quote tokens",
    definition: "Least quote-token value a coalition must withdraw to make a sale of `usd` dollars fail at eps (src/engine/capital.ts, exact, 200k-node budget), for USDC- or USDT-quoted pools only, at $1 a coin.",
    nullPolicy: "null when no coalition can make the sale fail, or when the search did not finish within its node budget; no value when the quote token is not a USD stablecoin",
    compute: (c, p) => {
      const bb = b(c), m = bb.market; if (!USD_STABLES.has(bb.quoteToken.mint) || !(bb.spotPrice > 0) || !m.prices.length) return undefined;
      const byId = new Map(bb.controllers.map((x) => [x.id, x.quoteValue]));
      const r = minWithdrawnCapital(m, tauOf(c, p.eps), p.usd / bb.spotPrice, m.controllers.map((x) => byId.get(x.id) ?? 0), { nodeLimit: 200_000 });
      return r.exact && Number.isFinite(r.capital) ? r8(r.capital) : null;
    },
  }),
];
