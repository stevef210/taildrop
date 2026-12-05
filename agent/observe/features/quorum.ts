/**
 * Exit Quorum features (src/engine/quorum.ts dualCurve, the exact worst-case depth curve of the bin model).
 * Sold-unit curves need only the snapshot; USD-sized quorums also need CoinGecko's quote-token price.
 * Q = min{k : R_k < q}; null means no finite quorum (liquidity no controller can withdraw covers the sale).
 */
import { quorumFromCurve } from "../../../src/engine/quorum.js";
import { builtOf, curveOf, EPS_GRID, KMAX, r8, soldUsdOf, USD_GRID } from "./common.js";
import { define } from "./types.js";

const epsGrid = EPS_GRID.map((eps) => ({ eps }));
const epsUsdGrid = EPS_GRID.flatMap((eps) => USD_GRID.map((usd) => ({ eps, usd })));

export const FEATURES = [
  define<{ eps: number }>({
    name: "eq.worst_depth", version: 1, range: { min: 0, nonIncreasing: true, nullable: false }, unit: "sold units (vector k=0..10)", inputs: ["snapshot"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_k for k = 0..10: the largest sale whose average net price stays at or above spot·(1−eps) after the worst k controllers withdraw (exact for the bin model).",
    compute: (c, p) => { const R = curveOf(c, p.eps)!; return Array.from(R.slice(0, KMAX + 1), r8); },
  }),
  define<{ eps: number }>({
    name: "eq.depth0", version: 1, range: { min: 0, nullable: false }, unit: "sold units", inputs: ["snapshot"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_0: the largest sale at average net price ≥ spot·(1−eps) with every LP present.",
    compute: (c, p) => r8(curveOf(c, p.eps)![0]),
  }),
  define<{ eps: number }>({
    name: "eq.worst1", version: 1, range: { min: 0, nullable: false }, unit: "sold units", inputs: ["snapshot"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_1: depth left after the single worst controller withdraws.",
    compute: (c, p) => { const R = curveOf(c, p.eps)!; return r8(R[Math.min(1, R.length - 1)]); },
  }),
  define<{ eps: number }>({
    name: "eq.floor", version: 1, range: { min: 0, nullable: false }, unit: "sold units", inputs: ["snapshot"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_n: depth left when every controller withdraws (locked and unattributed liquidity only).",
    compute: (c, p) => { const R = curveOf(c, p.eps)!; return r8(R[R.length - 1]); },
  }),
  define({
    name: "eq.sold_usd", version: 1, range: { min: 0, nullable: false }, unit: "USD per sold unit", inputs: ["snapshot", "coingecko"], latencyMs: 2_000, cost: "cheap",
    definition: "USD price of the sold token: pool spot × CoinGecko's USD price of the quote token.",
    compute: (c) => { const v = soldUsdOf(builtOf(c)!, c.coingecko); return v === null ? undefined : r8(v); },
  }),
  define<{ eps: number; usd: number }>({
    name: "eq.quorum", version: 1, range: { min: 0, integer: true }, unit: "wallets", inputs: ["snapshot", "coingecko"], params: epsUsdGrid, latencyMs: 5_000, cost: "medium",
    definition: "Exit Quorum Q for a sale of `usd` dollars at loss tolerance eps: the fewest controllers whose withdrawal makes the sale fail. null = no finite quorum.",
    compute: (c, p) => { const s = soldUsdOf(builtOf(c)!, c.coingecko); if (s === null) return undefined; return quorumFromCurve(curveOf(c, p.eps)!, p.usd / s); },
  }),
  define<{ eps: number; usd: number }>({
    name: "eq.quorum_margin", version: 1, range: { min: 0 }, unit: "fraction of sale", inputs: ["snapshot", "coingecko"], params: epsUsdGrid, latencyMs: 5_000, cost: "medium",
    definition: "Distance from the sale size to the nearer of R_{Q−1} and R_Q, as a fraction of the sale (small = Q would change with a small size change).",
    compute: (c, p) => {
      const s = soldUsdOf(builtOf(c)!, c.coingecko); if (s === null) return undefined;
      const R = curveOf(c, p.eps)!, q = p.usd / s, Q = quorumFromCurve(R, q);
      return Q === null || Q === 0 ? null : r8(Math.min(Math.abs(R[Q - 1] - q), Math.abs(q - R[Q])) / q);
    },
  }),
  define<{ eps: number }>({
    name: "eq.depth0_usd", version: 1, range: { min: 0, nullable: false }, unit: "USD", inputs: ["snapshot", "coingecko"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_0 in USD at the sold token's USD price.",
    compute: (c, p) => { const s = soldUsdOf(builtOf(c)!, c.coingecko); return s === null ? undefined : r8(curveOf(c, p.eps)![0] * s); },
  }),
  define<{ eps: number }>({
    name: "eq.worst1_usd", version: 1, range: { min: 0, nullable: false }, unit: "USD", inputs: ["snapshot", "coingecko"], params: epsGrid, latencyMs: 5_000, cost: "medium",
    definition: "R_1 in USD at the sold token's USD price.",
    compute: (c, p) => { const s = soldUsdOf(builtOf(c)!, c.coingecko); if (s === null) return undefined; const R = curveOf(c, p.eps)!; return r8(R[Math.min(1, R.length - 1)] * s); },
  }),
];
