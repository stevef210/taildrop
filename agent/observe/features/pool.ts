/** Pool state features from one chain read (input: snapshot). */
import { hhi } from "../../../src/engine/quorum.js";
import { marginalDepth } from "../../../src/context.js";
import { builtOf, r8 } from "./common.js";
import { define, type FeatureCtx } from "./types.js";

const snapOnly = { inputs: ["snapshot" as const], latencyMs: 2_000, cost: "cheap" as const };
const b = (ctx: FeatureCtx) => builtOf(ctx)!;
const attributedValues = (ctx: FeatureCtx) => b(ctx).controllers.filter((c) => c.kind !== "unattributed").map((c) => c.quoteValue).sort((x, y) => y - x);

export const FEATURES = [
  define({ ...snapOnly, name: "pool.active_id", version: 1, range: { integer: true, nullable: false }, unit: "bin id", definition: "Active bin id of the pair.", compute: (c) => c.snapshot!.activeId }),
  define({ ...snapOnly, name: "pool.spot", version: 1, range: { min: 0, nullable: false }, unit: "quote per sold unit", definition: "Gross price at the active bin, selling the long-tail token (the non-major one).", compute: (c) => r8(b(c).spotPrice) }),
  define({ ...snapOnly, name: "pool.active_fee", version: 1, range: { min: 0, max: 1, nullable: false }, unit: "fraction", definition: "Total fee rate at the active bin at read time (base + variable fee decayed to the read time).", compute: (c) => r8(b(c).activeFee) }),
  define({ ...snapOnly, name: "pool.positions", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "count", definition: "PositionV2 accounts of the pool.", compute: (c) => c.snapshot!.positions.length }),
  define({ ...snapOnly, name: "pool.limit_orders", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "count", definition: "LimitOrder accounts of the pool.", compute: (c) => c.snapshot!.limitOrders.length }),
  define({ ...snapOnly, name: "pool.side_quote", version: 1, range: { min: 0, nullable: false }, unit: "quote units", definition: "Quote-token inventory on the sale side (what sellers of the long-tail token can receive).", compute: (c) => r8(b(c).coverage.quoteTotal) }),
  define({ ...snapOnly, name: "pool.controllers", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "count", definition: "Withdrawal controllers on the sale side (address-level owners).", compute: (c) => b(c).market.controllers.length }),
  define({ ...snapOnly, name: "pool.hhi", version: 1, range: { min: 0, max: 10000, nullable: false }, unit: "0-10000", definition: "Herfindahl index of sale-side inventory across controllers.", compute: (c) => r8(hhi(b(c).market)) }),
  define({ ...snapOnly, name: "pool.top1_share", version: 1, range: { min: 0, max: 1 }, unit: "fraction", definition: "Largest controller's share of attributed sale-side inventory.", compute: (c) => { const v = attributedValues(c); const t = v.reduce((s, x) => s + x, 0); return t > 0 ? r8(v[0] / t) : null; } }),
  define({ ...snapOnly, name: "pool.top3_share", version: 1, range: { min: 0, max: 1 }, unit: "fraction", definition: "Three largest controllers' share of attributed sale-side inventory.", compute: (c) => { const v = attributedValues(c); const t = v.reduce((s, x) => s + x, 0); return t > 0 ? r8(v.slice(0, 3).reduce((s, x) => s + x, 0) / t) : null; } }),
  define({ ...snapOnly, name: "pool.attributed_fraction", version: 1, range: { min: 0, max: 1, nullable: false }, unit: "fraction", definition: "Share of sale-side liquidity whose controller is identified (LP or limit order, locked included).", compute: (c) => r8(b(c).coverage.attributedFraction) }),
  define({ ...snapOnly, name: "pool.locked_quote", version: 1, range: { min: 0, nullable: false }, unit: "quote units", definition: "Sale-side quote inventory in positions locked at read time.", compute: (c) => r8(b(c).coverage.locked) }),
  define({ ...snapOnly, name: "pool.program_owned_share", version: 1, range: { min: 0, max: 1 }, unit: "fraction", definition: "Share of attributed sale-side inventory controlled by program-owned (PDA) addresses.", compute: (c) => { const cs = b(c).controllers.filter((x) => x.kind !== "unattributed"); const t = cs.reduce((s, x) => s + x.quoteValue, 0); return t > 0 ? r8(cs.filter((x) => x.programOwned).reduce((s, x) => s + x.quoteValue, 0) / t) : null; } }),
  define({ ...snapOnly, name: "pool.down2pct", version: 1, range: { min: 0, nullable: false }, unit: "sold units", definition: "Sold-token amount the pool absorbs before the gross price falls 2% (bins within 2% of spot, all LPs present).", compute: (c) => r8(marginalDepth(b(c), 0.02)) }),
  define({ ...snapOnly, name: "quality.share_mismatch_bins", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "count", definition: "Bins where position shares do not reconcile with bin supply (state moved between reads).", compute: (c) => b(c).coverage.shareReconciliation.mismatchedBins }),
  define({ ...snapOnly, name: "quality.slot_spread", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "slots", definition: "Slots between the earliest and latest account read of the snapshot.", compute: (c) => b(c).coverage.slotSpread }),
  define({ ...snapOnly, name: "quality.traversal_violations", version: 1, range: { min: 0, integer: true, nullable: false }, unit: "count", definition: "Bins where the net price rises along the swap order (best-first fill differs from the program's fill).", compute: (c) => b(c).coverage.traversalViolations }),
];
