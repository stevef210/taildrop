/**
 * Turn a raw DLMM snapshot into an Exit Quorum market for one sale direction.
 *
 * Units: capacities are in UI units of the asset being sold; prices are net
 * quote received per unit sold (pool fee included, per-bin variable fee
 * replicated exactly as the SDK quote computes it).
 */
import { PublicKey } from "@solana/web3.js";
import { getTotalFee } from "@meteora-ag/dlmm";
import { DLMM } from "../data/dlmm.js";
import type { Market, Controller } from "../engine/quorum.js";
import { sparse } from "../engine/quorum.js";
import { reconcileShares, type PoolSnapshot } from "../data/meteora.js";

export type Side = "sellX" | "sellY";
export type Partition = "address" | "linked";
export type UnknownPolicy = "fixed" | "withdrawable";

export interface BuildOptions {
  side: Side;
  partition: Partition;
  unknown: UnknownPolicy;
  /** unix seconds used for the fee reference update (defaults to now) */
  nowSec?: number;
}

export interface ControllerMeta {
  id: string;
  addresses: string[];
  positions: number;
  limitOrders: number;
  /** quote-asset value (UI) this controller can withdraw on the modeled side */
  quoteValue: number;
  /** base-unit capacity (UI of sold asset) */
  capacity: number;
  programOwned: boolean;
  kind: "lp" | "limit-order" | "mixed" | "unattributed";
  /**
   * The latest lastUpdatedAt (unix seconds) over this controller's positions: when it last touched one of them, as
   * the DLMM program recorded it. null when no position carries it (older stored reads, limit orders only).
   */
  lastUpdatedAt: number | null;
}

export interface BinRow {
  binId: number;
  grossPrice: number;
  fee: number;
  netPrice: number;
  quoteTotal: number;
  capacity: number;
  lockedCapacity: number;
  unattributedCapacity: number;
  limitOrderCapacity: number;
  topControllerShare: number;
}

/** A bin a seller can reach, empty or not: the candidate positions for added liquidity. */
export interface GridBin {
  binId: number;
  grossPrice: number;
  fee: number;
  netPrice: number;
  /** quote units (UI) that must sit in this bin for one unit (UI) of sold-asset capacity */
  quotePerCapacity: number;
  /** index into market.prices when the bin already holds liquidity on this side, else -1 */
  marketIndex: number;
  /**
   * The bin holds LP shares but none of the quote token (in practice an active bin holding only the sold
   * token). A deposit there mints shares by value, so quote added to it would be partly owned, and
   * withdrawable, by the bin's existing LPs; and no deposit in the bin's own ratio adds quote at all.
   */
  quoteDepositShared: boolean;
}

export interface BuiltMarket {
  market: Market;
  /** bins from the active bin outward on the seller's side, `count` of them, empty ones included */
  grid: (count: number) => GridBin[];
  side: Side;
  /** the time (unix seconds) the variable fee was decayed to; SDK quotes are pinned to it */
  nowSec: number;
  soldToken: { mint: string; decimals: number };
  quoteToken: { mint: string; decimals: number };
  /** gross price (quote per sold unit) at the active bin — default reference */
  spotPrice: number;
  activeFee: number;
  bins: BinRow[];
  controllers: ControllerMeta[];
  coverage: {
    quoteTotal: number;
    attributedLp: number;
    attributedLimitOrders: number;
    locked: number;
    unattributed: number;
    /** fraction of side liquidity whose controller is identified (LP or LO), locked included */
    attributedFraction: number;
    shareReconciliation: ReturnType<typeof reconcileShares>;
    unknownAccounts: number;
    lockedPositions: number;
    token2022: boolean;
    transferFee: boolean;
    transferFeeBps: { sold: number; quote: number };
    slotSpread: number;
    /**
     * Bins where the net price is higher than in the bin the swap crosses before it. 0 means
     * net price never rises along the swap's traversal order, so the best-price-first
     * optimum the engine solves is exactly the sequential fill the program executes
     * (no bin can be used before the bins the swap must cross first).
     */
    traversalViolations: number;
  };
}

const DEFAULT_KEY = PublicKey.default.toBase58();

function ui(x: bigint, decimals: number) {
  return Number(x) / 10 ** decimals;
}

class UnionFind {
  parent = new Map<string, string>();
  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r)!;
    let c = x;
    while (this.parent.get(c) !== r) {
      const n = this.parent.get(c)!;
      this.parent.set(c, r);
      c = n;
    }
    return r;
  }
  union(a: string, b: string) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra);
  }
}

// The on-curve test is an ed25519 point decompression (~0.1 ms each; four scenario builds per
// analysis repeat it for the same owners), and its answer depends only on the address.
const programOwnedCache = new Map<string, boolean>();
export function isProgramOwned(addr: string): boolean {
  const hit = programOwnedCache.get(addr);
  if (hit !== undefined) return hit;
  let owned: boolean;
  try {
    owned = !PublicKey.isOnCurve(new PublicKey(addr).toBytes());
  } catch {
    owned = false;
  }
  if (programOwnedCache.size >= 50_000) programOwnedCache.clear();
  programOwnedCache.set(addr, owned);
  return owned;
}

export function buildMarket(snap: PoolSnapshot, opts: BuildOptions): BuiltMarket {
  const { side } = opts;
  const sellX = side === "sellX";
  const decX = snap.tokenX.decimals, decY = snap.tokenY.decimals;
  const quoteDec = sellX ? decY : decX;
  const lbPair: any = (snap.dlmm as any).lbPair;
  const sParams = lbPair.parameters;
  const vClone = { ...lbPair.vParameters };
  const nowSec = opts.nowSec ?? Date.now() / 1000;
  DLMM.updateReference(snap.activeId, vClone, sParams, nowSec);
  const feeOnInput = sellX ? snap.feeOnInputSellX : snap.feeOnInputSellY;
  // Token-2022 transfer fees: charged on the seller's input transfer and on the proceeds transfer.
  // Modeled proportionally; the per-transfer maximum fee is ignored, which understates proceeds
  // for very large sales (conservative for depth).
  const soldInfo = sellX ? snap.tokenX : snap.tokenY;
  const quoteInfo = sellX ? snap.tokenY : snap.tokenX;
  const rIn = soldInfo.transferFeeBps / 10_000;
  const rOut = quoteInfo.transferFeeBps / 10_000;
  const logStep = Math.log1p(snap.binStep / 10_000);
  const decAdj = 10 ** (decX - decY);
  const priceYperX = (binId: number) => Math.exp(binId * logStep) * decAdj;
  const feeAt = (binId: number) => {
    DLMM.updateVolatilityAccumulator(vClone, sParams, binId);
    return Number(getTotalFee(snap.binStep, sParams, vClone).toString()) / 1e9;
  };

  // Side bins, ordered by descending net price for the seller.
  const sideBins = [...snap.bins.values()]
    .filter((b) => (sellX ? b.binId <= snap.activeId : b.binId >= snap.activeId))
    .filter((b) => (sellX ? b.amountY + b.orderAmountY : b.amountX + b.orderAmountX) > 0n)
    .sort((a, b) => (sellX ? b.binId - a.binId : a.binId - b.binId));
  const binIndex = new Map(sideBins.map((b, i) => [b.binId, i]));
  const nb = sideBins.length;

  const gross = new Float64Array(nb), fee = new Float64Array(nb), net = new Float64Array(nb), unitQuote = new Float64Array(nb);
  sideBins.forEach((b, j) => {
    const pyx = priceYperX(b.binId);
    gross[j] = sellX ? pyx : 1 / pyx;
    fee[j] = feeAt(b.binId);
    const poolFeeNet = gross[j] * (1 - fee[j]);
    net[j] = poolFeeNet * (1 - rIn) * (1 - rOut);
    // base units of sold asset absorbed per 1 UI of quote liquidity consumed
    // pool-side input per unit of quote consumed, grossed up for the input transfer fee
    unitQuote[j] = 1 / ((feeOnInput ? poolFeeNet : gross[j]) * (1 - rIn));
  });

  // Controller keys
  const uf = new UnionFind();
  const keyOf = (owner: string) => (opts.partition === "linked" ? uf.find(owner) : owner);
  if (opts.partition === "linked") {
    for (const p of snap.positions) {
      uf.find(p.owner);
      if (p.operator !== DEFAULT_KEY && p.operator !== p.owner) uf.union(p.owner, p.operator);
      if (p.feeOwner !== DEFAULT_KEY && p.feeOwner !== p.owner) uf.union(p.owner, p.feeOwner);
    }
  }

  // per-controller per-bin quote amounts (raw bigint)
  const ctrlBins = new Map<string, Map<number, bigint>>();
  const ctrlMeta = new Map<string, { addresses: Set<string>; positions: number; limitOrders: number; lastUpdatedAt: number | null }>();
  const touch = (key: string, addr: string) => {
    if (!ctrlMeta.has(key)) ctrlMeta.set(key, { addresses: new Set(), positions: 0, limitOrders: 0, lastUpdatedAt: null });
    ctrlMeta.get(key)!.addresses.add(addr);
    return ctrlMeta.get(key)!;
  };
  const add = (key: string, j: number, amt: bigint) => {
    if (amt <= 0n) return;
    if (!ctrlBins.has(key)) ctrlBins.set(key, new Map());
    const m = ctrlBins.get(key)!;
    m.set(j, (m.get(j) ?? 0n) + amt);
  };
  const lockedRaw = new Array<bigint>(nb).fill(0n);
  const lpAttributed = new Array<bigint>(nb).fill(0n);
  const loAttributed = new Array<bigint>(nb).fill(0n);
  let lockedPositions = 0;

  // Per-bin share denominator: the bin's supply, or the sum of position shares if a torn read left
  // the shares above it (TD-04). Attribution then never exceeds the bin's reserve.
  const shareSum = new Map<number, bigint>();
  for (const p of snap.positions) p.shares.forEach((s, i) => { if (s > 0n) shareSum.set(p.lowerBinId + i, (shareSum.get(p.lowerBinId + i) ?? 0n) + s); });

  for (const p of snap.positions) {
    const locked = p.lockReleasePoint > snap.currentPoint;
    if (locked) lockedPositions++;
    const key = keyOf(p.owner);
    let touched = false;
    p.shares.forEach((s, i) => {
      if (s === 0n) return;
      const binId = p.lowerBinId + i;
      const j = binIndex.get(binId);
      if (j === undefined) return;
      const b = sideBins[j];
      if (b.liquiditySupply === 0n) return;
      const reserve = sellX ? b.amountY : b.amountX;
      const sum = shareSum.get(binId) ?? 0n;
      const denom = sum > b.liquiditySupply ? sum : b.liquiditySupply;
      const amt = (s * reserve) / denom; // protocol withdraw rounds down
      lpAttributed[j] += amt;
      touched = true;
      if (locked) lockedRaw[j] += amt;
      else add(key, j, amt);
    });
    if (touched || !locked) {
      const meta = touch(key, p.owner);
      meta.positions++;
      if (p.lastUpdatedAt !== undefined && (meta.lastUpdatedAt === null || p.lastUpdatedAt > meta.lastUpdatedAt)) meta.lastUpdatedAt = p.lastUpdatedAt;
    }
  }

  // Limit orders: attribute each bin's resting order liquidity pro rata to orders on the matching side.
  const loByBin = new Map<number, Array<{ key: string; amount: bigint }>>();
  for (const lo of snap.limitOrders) {
    const key = keyOf(lo.owner);
    for (const b of lo.bins) {
      const wantAsk = !sellX; // selling X consumes bid-side (Y) orders; selling Y consumes ask-side (X) orders
      if (b.isAsk !== wantAsk || b.amount === 0n) continue;
      if (!binIndex.has(b.binId)) continue;
      if (!loByBin.has(b.binId)) loByBin.set(b.binId, []);
      loByBin.get(b.binId)!.push({ key, amount: b.amount });
    }
    touch(key, lo.owner).limitOrders++;
  }
  for (const [binId, orders] of loByBin) {
    const j = binIndex.get(binId)!;
    const b = sideBins[j];
    const resting = sellX ? b.orderAmountY : b.orderAmountX;
    const claimed = orders.reduce((a, o) => a + o.amount, 0n);
    if (resting === 0n || claimed === 0n) continue;
    for (const o of orders) {
      const amt = claimed <= resting ? o.amount : (o.amount * resting) / claimed;
      add(o.key, j, amt);
      loAttributed[j] += amt;
    }
  }

  // Residual liquidity not attributable to a position or limit order
  const unattrRaw = sideBins.map((b, j) => {
    const total = (sellX ? b.amountY + b.orderAmountY : b.amountX + b.orderAmountX);
    const r = total - lpAttributed[j] - loAttributed[j];
    return r > 0n ? r : 0n;
  });

  const fixed = new Float64Array(nb);
  sideBins.forEach((_, j) => {
    fixed[j] = ui(lockedRaw[j], quoteDec) * unitQuote[j];
    if (opts.unknown === "fixed") fixed[j] += ui(unattrRaw[j], quoteDec) * unitQuote[j];
  });

  const controllers: Controller[] = [];
  const metas: ControllerMeta[] = [];
  for (const [key, bins] of ctrlBins) {
    const entries: Array<[number, number]> = [];
    let qv = 0, cap = 0;
    for (const [j, amt] of bins) {
      const qUi = ui(amt, quoteDec);
      const c = qUi * unitQuote[j];
      entries.push([j, c]);
      qv += qUi;
      cap += c;
    }
    entries.sort((a, b) => a[0] - b[0]);
    controllers.push({ id: key, alloc: sparse(entries) });
    const m = ctrlMeta.get(key)!;
    const addresses = [...m.addresses];
    metas.push({
      id: key,
      addresses,
      positions: m.positions,
      limitOrders: m.limitOrders,
      quoteValue: qv,
      capacity: cap,
      programOwned: addresses.some(isProgramOwned),
      kind: m.positions && m.limitOrders ? "mixed" : m.limitOrders ? "limit-order" : "lp",
      lastUpdatedAt: m.lastUpdatedAt,
    });
  }
  if (opts.unknown === "withdrawable" && unattrRaw.some((x) => x > 0n)) {
    const entries: Array<[number, number]> = [];
    let qv = 0, cap = 0;
    unattrRaw.forEach((amt, j) => {
      if (amt <= 0n) return;
      const qUi = ui(amt, quoteDec);
      entries.push([j, qUi * unitQuote[j]]);
      qv += qUi;
      cap += qUi * unitQuote[j];
    });
    controllers.push({ id: "UNATTRIBUTED", alloc: sparse(entries) });
    metas.push({ id: "UNATTRIBUTED", addresses: [], positions: 0, limitOrders: 0, quoteValue: qv, capacity: cap, programOwned: false, kind: "unattributed", lastUpdatedAt: null });
  }

  // Per-bin rows for visualization
  const perBinTop = new Float64Array(nb);
  const perBinTotalCtrl = new Float64Array(nb);
  for (const c of controllers) {
    for (let t = 0; t < c.alloc.bins.length; t++) {
      const j = c.alloc.bins[t];
      perBinTotalCtrl[j] += c.alloc.caps[t];
      if (c.alloc.caps[t] > perBinTop[j]) perBinTop[j] = c.alloc.caps[t];
    }
  }
  const bins: BinRow[] = sideBins.map((b, j) => {
    const quoteTotal = ui(sellX ? b.amountY + b.orderAmountY : b.amountX + b.orderAmountX, quoteDec);
    const capacity = quoteTotal * unitQuote[j];
    return {
      binId: b.binId,
      grossPrice: gross[j],
      fee: fee[j],
      netPrice: net[j],
      quoteTotal,
      capacity,
      lockedCapacity: ui(lockedRaw[j], quoteDec) * unitQuote[j],
      unattributedCapacity: ui(unattrRaw[j], quoteDec) * unitQuote[j],
      limitOrderCapacity: ui(sellX ? b.orderAmountY : b.orderAmountX, quoteDec) * unitQuote[j],
      topControllerShare: capacity > 0 ? perBinTop[j] / capacity : 0,
    };
  });

  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const quoteTotal = bins.reduce((a, b) => a + b.quoteTotal, 0);
  const attributedLp = ui(sum(lpAttributed), quoteDec);
  const attributedLimitOrders = ui(sum(loAttributed), quoteDec);
  const unattributed = ui(sum(unattrRaw), quoteDec);
  const activePyx = priceYperX(snap.activeId);
  const slots = Object.values(snap.slots);

  const grid = (count: number): GridBin[] => {
    const out: GridBin[] = [];
    for (let t = 0; t < count; t++) {
      const binId = sellX ? snap.activeId - t : snap.activeId + t;
      const pyx = priceYperX(binId);
      const g = sellX ? pyx : 1 / pyx;
      const f = feeAt(binId);
      const poolFeeNet = g * (1 - f);
      const raw = snap.bins.get(binId);
      const quoteDepositShared = !!raw && raw.liquiditySupply > 0n && (sellX ? raw.amountY : raw.amountX) === 0n;
      out.push({ binId, grossPrice: g, fee: f, netPrice: poolFeeNet * (1 - rIn) * (1 - rOut), quotePerCapacity: (feeOnInput ? poolFeeNet : g) * (1 - rIn), marketIndex: binIndex.get(binId) ?? -1, quoteDepositShared });
    }
    return out;
  };

  return {
    market: { prices: net, fixed, controllers },
    grid,
    side,
    nowSec,
    soldToken: sellX ? { mint: snap.tokenX.mint, decimals: decX } : { mint: snap.tokenY.mint, decimals: decY },
    quoteToken: sellX ? { mint: snap.tokenY.mint, decimals: decY } : { mint: snap.tokenX.mint, decimals: decX },
    spotPrice: sellX ? activePyx : 1 / activePyx,
    activeFee: feeAt(snap.activeId),
    bins,
    controllers: metas,
    coverage: {
      quoteTotal,
      attributedLp,
      attributedLimitOrders,
      locked: ui(sum(lockedRaw), quoteDec),
      unattributed,
      attributedFraction: quoteTotal > 0 ? (attributedLp + attributedLimitOrders) / quoteTotal : 1,
      shareReconciliation: reconcileShares(snap.bins, snap.positions),
      unknownAccounts: snap.unknownAccounts,
      lockedPositions,
      token2022: snap.tokenX.isToken2022 || snap.tokenY.isToken2022,
      transferFee: snap.tokenX.hasTransferFee || snap.tokenY.hasTransferFee,
      transferFeeBps: { sold: soldInfo.transferFeeBps, quote: quoteInfo.transferFeeBps },
      slotSpread: Math.max(...slots) - Math.min(...slots),
      traversalViolations: net.reduce((n, p, j) => n + (j > 0 && p > net[j - 1] * (1 + 1e-12) ? 1 : 0), 0),
    },
  };
}
